import {
  mapSightBlockers,
  getMapTerrainCostMs,
  getMapMovementCostMs,
  isBlockingMapObject,
  mapDirections,
  resolveMapObject,
  type GameSave,
  type MapDefinition,
  type MapObject,
  type MapObjectStateReader,
  type MapPosition,
} from '@ancadeba/schemas'
import type { IMonotonicClock, ITaskScheduler } from '@ancadeba/utilities'
import type { MapDirection } from './mapMovement.js'

import type { MapExploration } from './mapExploration.js'

type SavedObjects = NonNullable<GameSave['mapObjectPositions']>

type ObjectState = SavedObjects[string][string] & {
  due?: number | undefined
  engaged?: boolean
}

function distance(a: MapPosition, b: MapPosition): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
}

function sameTile(a: MapPosition, b: MapPosition): boolean {
  return a.x === b.x && a.y === b.y
}

/** Owns map-object positions and one gameplay alarm shared by all active patrols. */
export class MapObjectMovement {
  private readonly states = new Map<MapObject, ObjectState>()
  private active = new Set<MapDefinition>()
  private lastGameplayMaps = this.active
  private readonly guardOwners = new Map<MapObject, MapObject>()
  private alarmDue: number | undefined
  private cancel: (() => void) | undefined
  private disposed = false

  constructor(
    private readonly maps: ReadonlyMap<string, MapDefinition>,
    private readonly exploration: MapExploration,
    private readonly timing: IMonotonicClock & ITaskScheduler,
    private readonly read: MapObjectStateReader,
    private readonly playerOccupies: (
      map: MapDefinition,
      point: MapPosition,
      moving?: MapObject,
    ) => boolean,
    private readonly playersOn: (map: MapDefinition) => readonly MapPosition[],
    private readonly requestSighting: (action: string, patrol: string) => boolean,
    private readonly notify: () => void,
    private readonly leader: () => MapObject | undefined,
    private readonly follow: (from: MapPosition) => void,
  ) {
    for (const map of maps.values()) {
      for (const owner of map.objects ?? []) {
        const approach = owner.patrol?.approach

        if (!approach) continue
        const guard = map.objects?.find((object) => object.id === approach.guard)

        if (guard) this.guardOwners.set(guard, owner)
      }
    }
  }

  present(object: MapObject, states = this.states): boolean {
    const owner = this.guardOwners.get(object)

    return owner ? Boolean(states.get(owner)?.guardPosition) : !states.get(object)?.departed
  }

  position(object: MapObject, states = this.states): MapPosition {
    const owner = this.guardOwners.get(object)

    return (owner ? states.get(owner)?.guardPosition : states.get(object)?.position) ?? object
  }

  canLead(object: MapObject, states = this.states): boolean {
    return (
      !this.guardOwners.has(object) &&
      this.present(object, states) &&
      resolveMapObject(object, this.read).visible !== false
    )
  }

  tileCost(map: MapDefinition, point: MapPosition, read = this.read, moving?: MapObject) {
    return getMapMovementCostMs(
      map,
      point,
      (object) =>
        object !== moving &&
        this.present(object) &&
        isBlockingMapObject(resolveMapObject(object, read)),
      (object) => this.position(object),
    )
  }

  visibleBlockers(map: MapDefinition) {
    const tiles = new Set<number>()

    for (const object of map.objects ?? []) {
      const { x, y } = this.position(object)

      if (
        this.present(object) &&
        this.exploration.tile(map, x, y) === 'visible' &&
        isBlockingMapObject(resolveMapObject(object, this.read))
      )
        tiles.add(y * map.width + x)
    }

    return tiles
  }

  preparePatrolWarning(mapId: string, patrol: string) {
    const map = this.maps.get(mapId)
    const owner = map?.objects?.find((entry) => entry.id === patrol)
    const state = owner && this.states.get(owner)

    if (!map || !this.active.has(map) || !state?.guardPosition) return
    const guard = state.guardPosition

    return () => {
      if (state.guardPosition === guard) state.warning ??= 'armed'
    }
  }

  prepareWarnedApproaches(map: MapDefinition, from: MapPosition, to: MapPosition) {
    return (map.objects ?? []).flatMap((owner) => {
      const action = owner.patrol?.approach?.onWarnedApproach

      if (!action) return []
      const state = this.state(owner)
      const wagonAtDeparture = state.position

      return [
        {
          action,
          patrol: owner.id,
          consume: () => {
            if (
              state.warning !== 'armed' ||
              distance(to, wagonAtDeparture) >= distance(from, wagonAtDeparture)
            )
              return false
            state.warning = 'fired'

            return true
          },
        },
      ]
    })
  }

  private state(object: MapObject): ObjectState {
    let state = this.states.get(object)

    if (!state) {
      const trigger = object.patrol?.trigger
      state = {
        position: Object.freeze({ x: object.x, y: object.y }),
        routeIndex: object.patrol ? 0 : -1,
        direction: 1,
        ...(trigger?.type === 'timer' && { remainingMs: trigger.intervalMs }),
      }
      this.states.set(object, state)
    }

    return state
  }

  prepareStep(mapId: string, id: string, direction: MapDirection) {
    const map = this.maps.get(mapId)
    const object = map?.objects?.find((entry) => entry.id === id)

    if (this.disposed || !map || !object) return
    const from = this.position(object)
    const offset = mapDirections[direction]
    const to = { x: from.x + offset.x, y: from.y + offset.y }

    const isCurrent = () =>
      !this.disposed &&
      this.present(object) &&
      !this.guardOwners.has(object) &&
      !this.states.get(object)?.engaged &&
      sameTile(this.position(object), from) &&
      this.canStep(map, object, to)

    if (!isCurrent()) return

    return {
      isCurrent,
      commit: () => {
        const state = this.state(object)

        if (!isCurrent()) throw new Error('Map object step is no longer available')
        this.commitStep(
          object,
          state,
          to,
          object.patrol?.route.findIndex((point) => sameTile(point, to)) ?? -1,
        )
        this.refresh()
      },
      notify: this.notify,
    }
  }

  private canStep(map: MapDefinition, object: MapObject, to: MapPosition): boolean {
    return (
      !this.playerOccupies(map, to, object) &&
      this.tileCost(map, to, this.read, object) !== undefined &&
      (object !== this.leader() ||
        this.tileCost(map, this.position(object), this.read, object) !== undefined)
    )
  }

  private commitStep(object: MapObject, state: ObjectState, to: MapPosition, routeIndex: number) {
    const from = state.position
    state.position = Object.freeze({ ...to })
    state.routeIndex = routeIndex
    this.finishRoute(object, state)

    if (object === this.leader()) this.follow(from)
  }

  private advance(map: MapDefinition, object: MapObject): boolean {
    const patrol = object.patrol

    if (!patrol) return false
    const state = this.state(object)

    if (state.routeIndex < 0 || state.departed || state.engaged) return false
    const interval = patrol.trigger.type === 'player-turn' ? (patrol.trigger.intervalTurns ?? 1) : 1

    if (interval > 1) {
      const elapsed = (state.turnsElapsed ?? 0) + 1

      if (elapsed < interval) {
        state.turnsElapsed = elapsed

        return true
      }

      delete state.turnsElapsed
    }

    let direction = state.direction

    if (patrol.mode === 'reverse') {
      if (state.routeIndex === patrol.route.length - 1) direction = -1
      else if (state.routeIndex === 0) direction = 1
    }

    const next = (state.routeIndex + direction + patrol.route.length) % patrol.route.length
    const to = patrol.route[next]!

    if (!this.canStep(map, object, to)) return interval > 1
    state.direction = direction
    this.commitStep(object, state, to, next)
    this.updateEncounter(map, object, state)

    return true
  }

  private finishRoute(object: MapObject, state: ObjectState): void {
    const patrol = object.patrol

    if (patrol?.mode !== 'one-way' || state.routeIndex !== patrol.route.length - 1) return
    state.departed = true
    state.due = undefined
    state.remainingMs = patrol.returnDelayMs
    delete state.guardPosition
    delete state.encounterComplete
    delete state.turnsElapsed
    delete state.warning
    delete state.engaged
  }

  private openTile(map: MapDefinition, point: MapPosition): boolean {
    return (
      getMapTerrainCostMs(map, point) !== undefined &&
      !this.playerOccupies(map, point) &&
      !map.objects?.some(
        (object) =>
          this.present(object) &&
          sameTile(this.position(object), point) &&
          resolveMapObject(object, this.read).visible !== false,
      )
    )
  }

  private checkFirstSighting(map: MapDefinition, object: MapObject): void {
    const sighting = object.patrol?.firstSighting

    if (!sighting) return
    const state = this.state(object)

    if (state.sighted || state.departed || resolveMapObject(object, this.read).visible === false)
      return

    const seen = map.sightRadius
      ? this.exploration.seesWithin(map, state.position, sighting.radius)
      : this.playersOn(map).some((player) => distance(player, state.position) <= sighting.radius)

    if (seen && this.requestSighting(sighting.action, object.id)) state.sighted = true
  }

  private dismissGuard(state: ObjectState): boolean {
    delete state.engaged
    delete state.warning

    if (!state.guardPosition) return false
    delete state.guardPosition
    state.encounterComplete = true

    return true
  }

  private updateEncounter(map: MapDefinition, object: MapObject, state: ObjectState): boolean {
    const approach = object.patrol?.approach

    if (!approach || state.departed || (state.encounterComplete && !approach.onWarnedApproach))
      return false

    if (object === this.leader()) return this.dismissGuard(state)
    const players = this.playersOn(map)

    const near = players.some(
      (player) =>
        distance(player, state.position) <= approach.radius ||
        (state.guardPosition && distance(player, state.guardPosition) <= 1),
    )

    const guard = map.objects?.find((entry) => entry.id === approach.guard)

    if (
      !near ||
      !guard ||
      resolveMapObject(guard, this.read).visible === false ||
      resolveMapObject(object, this.read).visible === false
    )
      return this.dismissGuard(state)
    state.engaged = true

    if (state.guardPosition) return false

    const nearest = (tile: MapPosition) =>
      Math.min(...players.map((player) => distance(tile, player)))

    const tiles = Object.values(mapDirections)
      .map((offset) => ({
        x: state.position.x + offset.x,
        y: state.position.y + offset.y,
      }))
      .filter((tile) => this.openTile(map, tile))

    tiles.sort((a, b) => nearest(a) - nearest(b))

    if (!tiles[0]) return false
    delete state.encounterComplete
    state.guardPosition = Object.freeze(tiles[0])

    return true
  }

  private returnToStart(map: MapDefinition, object: MapObject, state: ObjectState): boolean {
    if (!state.departed || state.remainingMs !== 0 || !this.openTile(map, object)) return false
    this.states.delete(object)
    const next = this.state(object)

    if (state.sighted) next.sighted = true
    this.updateEncounter(map, object, next)

    return true
  }

  advancePlayer(stepMap?: MapDefinition, spendsTurn = true): boolean {
    let changed = false

    for (const map of this.active) {
      if (stepMap && map !== stepMap) continue

      // Check the new player position against the patrols before any of them move away.
      if (map.objects?.some((object) => object.patrol?.firstSighting))
        changed = this.refreshSight(map) || changed

      for (const object of map.objects ?? []) {
        if (object.patrol?.approach)
          changed = this.updateEncounter(map, object, this.state(object)) || changed
        const trigger = object.patrol?.trigger.type

        if (
          (trigger === 'player-step' && (stepMap || (spendsTurn && object === this.leader()))) ||
          (trigger === 'player-turn' && spendsTurn)
        )
          changed = this.advance(map, object) || changed
      }
    }

    return this.refresh() || changed
  }

  setActive(maps: Set<MapDefinition>, menuOpen: boolean): boolean {
    if (this.disposed) return false
    let changed = false

    if (!menuOpen) {
      // A menu can lead directly to another map instead of resuming the suspended one.
      for (const map of this.lastGameplayMaps) {
        if (maps.has(map)) continue

        for (const object of map.objects ?? []) {
          const state = this.states.get(object)

          if (state?.engaged || state?.guardPosition) changed = this.dismissGuard(state) || changed
        }
      }

      this.lastGameplayMaps = maps
    }

    for (const previous of this.active)
      if (!maps.has(previous)) changed = this.exploration.leave(previous) || changed
    this.active = maps

    return this.refresh() || changed
  }

  refresh(): boolean {
    let changed = false

    for (const map of this.active) {
      for (const object of map.objects ?? []) {
        if (object.patrol?.mode === 'one-way') {
          const state = this.state(object)
          changed = this.returnToStart(map, object, state) || changed
          changed = this.updateEncounter(map, object, this.state(object)) || changed
        }
      }

      changed = this.refreshSight(map) || changed
    }

    this.syncTimers()

    return changed
  }

  private refreshSight(map: MapDefinition): boolean {
    let changed = false

    if (map.sightRadius) {
      const blocked = mapSightBlockers(map, {
        present: (object) => this.present(object),
        position: (object) => this.position(object),
        read: this.read,
      })

      changed = this.exploration.update(map, this.playersOn(map), blocked)
    }

    for (const object of map.objects ?? []) this.checkFirstSighting(map, object)

    return changed
  }

  private syncTimers(): void {
    const now = this.timing.now()
    let earliest = Infinity

    for (const map of this.maps.values()) {
      for (const object of map.objects ?? []) {
        const patrol = object.patrol

        if (!patrol || (patrol.trigger.type !== 'timer' && patrol.returnDelayMs === undefined))
          continue

        if (!this.active.has(map) && !this.states.has(object)) continue
        const state = this.state(object)

        const running = state.departed
          ? state.remainingMs !== undefined && state.remainingMs > 0
          : patrol.trigger.type === 'timer' && state.routeIndex >= 0 && !state.engaged

        if (this.active.has(map) && running) {
          state.due ??= now + state.remainingMs!
          earliest = Math.min(earliest, state.due)
        } else if (state.due !== undefined) {
          state.remainingMs = Math.max(0, state.due - now)
          state.due = undefined
        }
      }
    }

    const next = Number.isFinite(earliest) ? earliest : undefined

    if (next === this.alarmDue) return
    this.cancel?.()
    this.alarmDue = next
    this.cancel =
      next === undefined
        ? undefined
        : this.timing.schedule(() => this.tick(), Math.max(0, next - now))
  }

  private tick(): void {
    this.alarmDue = undefined
    this.cancel = undefined
    const now = this.timing.now()
    let changed = false

    for (const map of this.active) {
      for (const object of map.objects ?? []) {
        const state = this.states.get(object)

        if (state?.due === undefined || state.due > now) continue
        const overdue = now - state.due
        state.due = undefined

        if (state.departed) {
          state.remainingMs = 0
          changed = this.returnToStart(map, object, state) || changed
        } else if (object.patrol?.trigger.type === 'timer') {
          const interval = object.patrol.trigger.intervalMs
          state.remainingMs = interval - (overdue % interval)
          changed = this.advance(map, object) || changed
        }
      }
    }

    if (this.refresh() || changed) this.notify()
  }

  save(): SavedObjects {
    const maps = new Map<string, SavedObjects[string]>()

    for (const [id, map] of this.maps) {
      const entries = new Map<string, SavedObjects[string][string]>()

      for (const object of map.objects ?? []) {
        const state = this.states.get(object)

        if (!state) continue
        const { position, routeIndex, direction, remainingMs, due } = state
        entries.set(object.id, {
          position: { ...position },
          routeIndex,
          direction,
          ...(state.departed && { departed: true }),
          ...(state.encounterComplete && { encounterComplete: true }),
          ...(state.sighted && { sighted: true }),
          ...(state.warning && { warning: state.warning }),
          ...(state.turnsElapsed !== undefined && { turnsElapsed: state.turnsElapsed }),
          ...(state.guardPosition && { guardPosition: { ...state.guardPosition } }),
          ...(remainingMs !== undefined && {
            remainingMs: due === undefined ? remainingMs : Math.max(0, due - this.timing.now()),
          }),
        })
      }

      if (entries.size) maps.set(id, Object.fromEntries(entries))
    }

    return Object.fromEntries(maps)
  }

  prepareRestore(saved: SavedObjects) {
    const restored = new Map<MapObject, ObjectState>()

    for (const [id, entries] of Object.entries(saved)) {
      const map = this.maps.get(id)

      if (!map) throw new Error('Unknown saved object map')

      for (const [key, state] of Object.entries(entries)) {
        const object = map.objects?.find((entry) => entry.id === key)
        const patrol = object?.patrol
        const tile = patrol?.route[state.routeIndex]
        const trigger = patrol?.trigger

        const maxRemaining = state.departed
          ? patrol?.returnDelayMs
          : trigger?.type === 'timer'
            ? trigger.intervalMs
            : undefined

        if (
          !object ||
          getMapTerrainCostMs(map, state.position) === undefined ||
          (state.routeIndex === -1
            ? patrol?.route.some((point) => sameTile(point, state.position))
            : !tile || !sameTile(tile, state.position)) ||
          (state.direction === -1 && patrol?.mode !== 'reverse') ||
          (state.turnsElapsed !== undefined &&
            (state.departed ||
              trigger?.type !== 'player-turn' ||
              state.turnsElapsed >= (trigger.intervalTurns ?? 1))) ||
          this.guardOwners.has(object) ||
          (state.sighted && !patrol?.firstSighting) ||
          Boolean(state.departed) !==
            (patrol?.mode === 'one-way' && state.routeIndex === patrol.route.length - 1) ||
          ((state.encounterComplete || state.guardPosition) &&
            (!patrol?.approach || state.departed)) ||
          (state.warning && !state.guardPosition) ||
          (state.guardPosition &&
            (state.encounterComplete ||
              distance(state.guardPosition, state.position) !== 1 ||
              getMapTerrainCostMs(map, state.guardPosition) === undefined)) ||
          (maxRemaining === undefined
            ? state.remainingMs !== undefined
            : state.remainingMs === undefined || state.remainingMs > maxRemaining)
        )
          throw new Error('Invalid saved map object movement')
        restored.set(object, { ...state, position: Object.freeze({ ...state.position }) })
      }
    }

    return {
      position: (object: MapObject) => this.position(object, restored),
      canLead: (object: MapObject) => this.canLead(object, restored),
      commit: () => {
        this.states.clear()

        for (const [object, state] of restored) this.states.set(object, state)
        this.syncTimers()
      },
    }
  }

  dispose(): void {
    this.disposed = true
    this.cancel?.()
    this.active.clear()
    this.states.clear()
  }
}
