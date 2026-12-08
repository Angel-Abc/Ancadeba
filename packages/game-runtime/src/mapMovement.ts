import {
  mapDirections,
  type MapObject,
  getMapPotentialMovementCostMs,
  getMapTerrainCostMs,
  type MapDefinition,
  type MapObjectStateReader,
  type MapPosition,
  type ButtonComponentDefinition,
  type GameSave,
  type MapEntryTrigger,
  type RuleEffect,
  type MapMovementEffect,
} from '@ancadeba/schemas'
import type { IMonotonicClock, ITaskScheduler } from '@ancadeba/utilities'
import type { GameInstance, IGameLifecycle, SceneInstance } from './gameLifecycle.js'
import { GameSaveError } from './gameSaves.js'
import type { GameData } from './gameData.js'
import type { PreparedProgression } from './progression.js'
import { MapObjectMovement } from './mapObjectMovement.js'
import { MapDistanceMap } from './mapDistanceMap.js'

import { MapExploration, type MapTileVisibility } from './mapExploration.js'

export type MapDirection = Extract<
  NonNullable<ButtonComponentDefinition['action']>,
  { type: 'move-map' }
>['direction']

export interface IGameMapMovement {
  tileVisibility(map: MapDefinition, x: number, y: number): MapTileVisibility
  readonly playerMap: string | undefined
  getMap(scene: SceneInstance, mapView: string): MapDefinition | undefined
  objectPosition(object: MapObject): Readonly<MapPosition>
  objectPresent(object: MapObject): boolean
  leashTarget(scene: SceneInstance, mapView: string): MapObject | undefined
  prepareMapEffect(effect: MapMovementEffect): PreparedMapEffect | undefined
  preparePatrolWarning(map: string, patrol: string): (() => void) | undefined
  prepareObjectStep(
    map: string,
    object: string,
    direction: MapDirection,
  ): PreparedMapEffect | undefined
  getTileCost(
    map: MapDefinition,
    position: MapPosition,
    read?: MapObjectStateReader,
  ): number | undefined
  getPosition(scene: SceneInstance, mapView: string): Readonly<MapPosition> | undefined
  canMove(scene: SceneInstance, mapView: string, direction: MapDirection): boolean
  isMoving(scene: SceneInstance, mapView: string): boolean
  distanceMap(scene: SceneInstance, mapView: string): MapDistanceMap | undefined
  walkingTo(scene: SceneInstance, mapView: string): Readonly<MapPosition> | undefined
  walkTo(scene: SceneInstance, mapView: string, destination: MapPosition): boolean
  stopWalking(scene: SceneInstance, mapView: string): void
  move(scene: SceneInstance, mapView: string, direction: MapDirection): boolean
  place(scene: SceneInstance, mapView: string, position: Readonly<MapPosition>, map?: string): void
  subscribeChanges(listener: () => void): () => void
}

interface PreparedMapEffect {
  isCurrent(): boolean
  commit(): void
  notify(): void
}

type SavedLeash = NonNullable<GameSave['playerLeash']>

type SavedLocations = Pick<
  GameSave,
  'mapPositions' | 'playerLocation' | 'mapObjectPositions' | 'exploredTiles' | 'playerLeash'
>

interface PlayerLeash {
  target: SavedLeash
  leader: MapObject
  state: MapState
  scene: string
}

interface MapState {
  position: Readonly<MapPosition>
  walk?: DestinationWalk | undefined
  pending?: object | undefined
  cancel?: (() => void) | undefined
}

interface DestinationWalk {
  destination: Readonly<MapPosition>
  route: MapPosition[]
  index: number
}

interface DistanceCache {
  revision: number
  origin: Readonly<MapPosition>
  map: MapDefinition
  known: number
  blockers: Set<number>
  distances: MapDistanceMap
}

function cancelStep(state: MapState) {
  state.walk = undefined
  state.pending = undefined
  const cancel = state.cancel
  state.cancel = undefined
  cancel?.()
}

export function preparePatrolWarnings(effects: readonly RuleEffect[], movement?: IGameMapMovement) {
  const warnings = effects.flatMap((effect) =>
    effect.type === 'warn-patrol'
      ? (movement?.preparePatrolWarning(effect.map, effect.patrol) ?? [])
      : [],
  )

  return () => {
    for (const warn of warnings) warn()
  }
}

/** Owns each scene's map-view positions for the lifetime of a playthrough. */
export class GameMapMovement implements IGameMapMovement {
  private readonly exploration: MapExploration
  private readonly objects: MapObjectMovement
  private readonly distanceCaches = new WeakMap<MapState, DistanceCache>()
  private revision = 0
  private paused = false
  private started = false
  private player: (MapState & { map: string }) | undefined
  private leash: PlayerLeash | undefined
  private scene: SceneInstance | undefined
  private readonly maps = new Map<string, Map<string, MapState>>()
  private readonly listeners = new Set<() => void>()
  private readonly unsubscribe: () => void
  private readonly unsubscribeState: (() => void) | undefined
  private disposed = false

  /** Paused menus may capture committed tiles without changing the unfinished live step. */
  saveLocations(allowPending = false): SavedLocations {
    if (
      !allowPending &&
      (this.player?.pending ||
        this.player?.walk ||
        [...this.maps.values()].some((maps) =>
          [...maps.values()].some((state) => state.pending || state.walk),
        ))
    )
      throw new GameSaveError('busy')

    const mapPositions = Object.fromEntries(
      [...this.maps].map(([scene, maps]) => [
        scene,
        Object.fromEntries([...maps].map(([id, state]) => [id, { ...state.position }])),
      ]),
    )

    return {
      mapPositions,
      exploredTiles: this.exploration.save(),
      mapObjectPositions: this.objects.save(),
      ...(this.leash && { playerLeash: { ...this.leash.target } }),
      ...(this.player && {
        playerLocation: { map: this.player.map, position: { ...this.player.position } },
      }),
    }
  }

  /** Validate all locations before publishing them, including scenes that are not active. */
  restoreLocations(
    data: GameData,
    {
      mapPositions,
      playerLocation,
      mapObjectPositions,
      exploredTiles,
      playerLeash,
      scene,
    }: SavedLocations & Pick<GameSave, 'scene'>,
  ): void {
    const objects = this.objects.prepareRestore(mapObjectPositions ?? {})

    if (playerLocation) {
      const map = data.maps?.get(playerLocation.map)

      if (!map || this.potentialCost(map, playerLocation.position, objects) === undefined)
        throw new Error('Invalid saved player location')
    }

    const restored = new Map<string, Map<string, MapState>>()

    for (const [sceneId, maps] of Object.entries(mapPositions)) {
      const scene = data.scenes.get(sceneId)

      if (scene?.type !== 'game') throw new Error('Invalid saved map scene')
      const states = new Map<string, MapState>()

      for (const [id, position] of Object.entries(maps)) {
        const component = scene.components.find((component) => component.id === id)

        if (
          component?.type !== 'map-view' ||
          component.followPlayer ||
          !component.playerSpawn ||
          component.interactive === false ||
          this.potentialCost(component.map, position, objects) === undefined
        )
          throw new Error('Invalid saved map position')
        states.set(id, { position: Object.freeze({ ...position }) })
      }

      restored.set(sceneId, states)
    }

    const player = playerLocation && {
      map: playerLocation.map,
      position: Object.freeze({ ...playerLocation.position }),
    }

    let leash: PlayerLeash | undefined

    if (playerLeash) {
      const view = data.scenes.get(scene)?.components.find(({ id }) => id === playerLeash.mapView)

      if (view?.type !== 'map-view' || !view.playerSpawn || view.interactive === false)
        throw new Error('Invalid saved leash map view')
      const state = view.followPlayer ? player : restored.get(scene)?.get(view.id)
      const mapId = view.followPlayer ? player?.map : view.mapId

      const leader = data.maps
        ?.get(playerLeash.map)
        ?.objects?.find(({ id }) => id === playerLeash.object)

      if (mapId !== playerLeash.map || !state || !leader || !this.canAttach(leader, state, objects))
        throw new Error('Invalid saved player leash')
      leash = { target: { ...playerLeash }, leader, state, scene }
    }

    this.exploration.restore(exploredTiles)
    objects.commit()
    this.cancelSteps()
    this.maps.clear()
    this.player = player
    this.leash = leash

    for (const [scene, maps] of restored) this.maps.set(scene, maps)
  }

  constructor(
    private readonly lifecycle: IGameLifecycle,
    private readonly scheduler: ITaskScheduler & IMonotonicClock,
    private readonly game: GameInstance,
    private readonly actorTurns: boolean,
    private readonly onTileEntry?: (
      scene: SceneInstance,
      mapView: string,
      trigger: MapEntryTrigger,
    ) => void,
    objectState?: {
      read: MapObjectStateReader
      subscribe(listener: () => void): () => void
    },
    private readonly prepareProgression?: (cost: number) => PreparedProgression | undefined,
    private readonly onWarnedApproach?: (
      scene: SceneInstance,
      mapView: string,
      action: string,
      patrol: string,
    ) => void,
  ) {
    const maps =
      game.data.maps ??
      new Map(
        Array.from(game.data.scenes.values()).flatMap((scene) =>
          scene.components.flatMap((view) =>
            view.type === 'map-view' ? [[view.mapId, view.map] as const] : [],
          ),
        ),
      )

    this.exploration = new MapExploration(maps)
    this.objects = new MapObjectMovement(
      maps,
      this.exploration,
      scheduler,
      objectState?.read ?? (() => undefined),
      (map, point, moving) => this.playerOccupies(map, point, moving),
      (map) => this.activePlayers(map),
      (action, patrol) => game.actions?.request(action, patrol) !== undefined,
      () => this.notify(),
      () => this.leash?.leader,
      (from) => this.followLeader(from),
    )
    this.unsubscribe = lifecycle.subscribeSceneChanges(({ previous, current }) => {
      if (
        this.leash &&
        previous?.type === 'game' &&
        previous.game === this.game &&
        current?.data.id !== this.leash.scene
      )
        this.leash = undefined

      if (current === this.scene) {
        if (this.refreshMaps()) this.notify()

        return
      }

      const changed = this.scene !== undefined
      this.cancelSteps()

      if (!this.player && current?.type === 'game' && current.game === this.game) {
        const first = current.data.components.find(
          (view) => view.type === 'map-view' && view.followPlayer,
        )

        if (first) this.resolve(current, first.id)
      }

      const objectsChanged = this.refreshMaps()

      if (changed || objectsChanged) this.notify()
    })

    if (
      Array.from(maps.values()).some((map) => map.objects?.some((object) => object.states?.length))
    )
      this.unsubscribeState = objectState?.subscribe(() => {
        if (this.leash && !this.objects.canLead(this.leash.leader)) this.leash = undefined
        this.objects.refresh()
        this.notify()
      })
  }

  getTileCost(
    map: MapDefinition,
    position: MapPosition,
    read?: MapObjectStateReader,
  ): number | undefined {
    return this.objects.tileCost(map, position, read)
  }

  private potentialCost(
    map: MapDefinition,
    point: MapPosition,
    objects: Pick<MapObjectMovement, 'position'>,
  ) {
    return getMapPotentialMovementCostMs(map, point, {
      positionOf: (object) => objects.position(object),
    })
  }

  tileVisibility(map: MapDefinition, x: number, y: number) {
    return this.exploration.tile(map, x, y)
  }

  objectPresent(object: MapObject): boolean {
    return this.objects.present(object)
  }

  preparePatrolWarning(map: string, patrol: string) {
    return this.objects.preparePatrolWarning(map, patrol)
  }

  objectPosition(object: MapObject): Readonly<MapPosition> {
    return this.objects.position(object)
  }

  prepareObjectStep(map: string, object: string, direction: MapDirection) {
    return this.objects.prepareStep(map, object, direction)
  }

  leashTarget(scene: SceneInstance, mapView: string) {
    return this.leash && this.resolve(scene, mapView)?.state === this.leash.state
      ? this.leash.leader
      : undefined
  }

  private canAttach(
    leader: MapObject,
    state: MapState,
    objects: Pick<MapObjectMovement, 'position' | 'canLead'> = this.objects,
  ) {
    const tile = objects.position(leader)

    return (
      objects.canLead(leader) &&
      Math.abs(tile.x - state.position.x) + Math.abs(tile.y - state.position.y) === 1
    )
  }

  private findLeash(
    scene: SceneInstance | undefined,
    mapId: string,
    object: string,
  ): PlayerLeash | undefined {
    if (scene?.type !== 'game' || scene.game !== this.game) return
    const map = this.game.data.maps?.get(mapId)
    const leader = map?.objects?.find(({ id }) => id === object)

    if (!leader) return
    let leash: PlayerLeash | undefined

    for (const view of scene.data.components) {
      if (view.type !== 'map-view') continue
      const resolved = this.resolve(scene, view.id)

      if (!resolved || resolved.map !== map || !this.canAttach(leader, resolved.state)) continue

      if (leash && leash.state !== resolved.state) return
      leash ??= {
        target: { map: mapId, mapView: view.id, object },
        scene: scene.data.id,
        state: resolved.state,
        leader,
      }
    }

    return leash
  }

  prepareMapEffect(effect: MapMovementEffect): PreparedMapEffect | undefined {
    if (effect.type === 'move-map-object')
      return this.prepareObjectStep(effect.map, effect.object, effect.direction)

    if (this.disposed) return
    const previous = this.leash
    const scene = this.lifecycle.activeScene

    const next =
      effect.type === 'leash-player' ? this.findLeash(scene, effect.map, effect.object) : undefined

    if (effect.type === 'leash-player' && !next) return

    const isCurrent = () =>
      !this.disposed &&
      this.leash === previous &&
      scene === this.lifecycle.activeScene &&
      (!next || this.findLeash(scene, next.target.map, next.target.object)?.state === next.state)

    return {
      isCurrent,
      commit: () => {
        if (!isCurrent()) throw new Error('Player leash is no longer available')

        if (next) cancelStep(next.state)
        this.leash = next
        this.objects.refresh()
      },
      notify: () => this.notify(),
    }
  }

  private followLeader(from: MapPosition) {
    const leash = this.leash!
    const scene = this.lifecycle.activeScene
    const map = this.game.data.maps?.get(leash.target.map)

    const checkWarnings =
      scene && map && this.preparePatrolArrival(scene, leash.target.mapView, map, leash.state, from)

    leash.state.position = from

    if (!this.objects.present(leash.leader)) this.leash = undefined

    checkWarnings?.()
    const trigger = map?.entryTriggers?.find((entry) => entry.x === from.x && entry.y === from.y)

    if (scene && trigger) this.onTileEntry?.(scene, leash.target.mapView, trigger)
  }

  playerTurn(): void {
    if (this.objects.advancePlayer()) this.notify()
  }

  start(): void {
    this.started = true

    if (this.refreshMaps()) this.notify()
  }

  private playerOccupies(map: MapDefinition, point: MapPosition, moving?: MapObject): boolean {
    const occupies = (position: MapPosition) => position.x === point.x && position.y === point.y
    // On a reversal, the follower vacates this tile in the same commit as its leader.
    const vacating = moving && moving === this.leash?.leader ? this.leash.state : undefined

    if (
      this.player &&
      this.player !== vacating &&
      this.game.data.maps?.get(this.player.map) === map &&
      occupies(this.player.position)
    )
      return true

    // A view without an explicit entrance resumes on its remembered tile or its initial spawn.
    for (const scene of this.game.data.scenes.values()) {
      if (scene.type !== 'game') continue

      for (const view of scene.components) {
        if (
          view.type !== 'map-view' ||
          view.map !== map ||
          !view.playerSpawn ||
          view.interactive === false
        )
          continue

        if (view.followPlayer && this.player) continue
        const state = this.maps.get(scene.id)?.get(view.id)

        if (vacating && state === vacating) continue
        const position = state?.position ?? view.playerSpawn

        if (occupies(position)) return true
      }
    }

    return false
  }

  private activePlayers(map: MapDefinition): MapPosition[] {
    const scene = this.lifecycle.activeScene

    if (scene?.type !== 'game' || scene.game !== this.game) return []

    return scene.data.components.flatMap((view) => {
      if (view.type !== 'map-view' || this.getMap(scene, view.id) !== map) return []
      const position = this.getPosition(scene, view.id)

      return position ? [position] : []
    })
  }

  private refreshMaps(): boolean {
    if (!this.started) return false
    const maps = new Set<MapDefinition>()
    const scene = this.lifecycle.activeScene

    if (scene?.type === 'game' && scene.game === this.game) {
      for (const view of scene.data.components) {
        if (view.type !== 'map-view' || !view.playerSpawn || view.interactive === false) continue
        const active = this.getMap(scene, view.id)

        if (active) maps.add(active)
      }
    }

    return this.objects.setActive(maps, Boolean(this.lifecycle.suspendedScene))
  }

  private resolve(scene: SceneInstance, mapView: string) {
    if (
      this.disposed ||
      scene.disposed ||
      scene !== this.lifecycle.activeScene ||
      scene.type !== 'game'
    )
      return
    const component = scene.data.components.find((entry) => entry.id === mapView)

    if (component?.type !== 'map-view' || !component.playerSpawn || component.interactive === false)
      return

    if (this.scene !== scene) {
      this.cancelSteps()
      this.scene = scene
    }

    if (component.followPlayer) {
      this.player ??= {
        map: component.mapId,
        position: Object.freeze({ ...component.playerSpawn }),
      }
      const map = scene.game.data.maps?.get(this.player.map)

      if (!map) return

      return { state: this.player, component, map }
    }

    let maps = this.maps.get(scene.data.id)

    if (!maps) {
      maps = new Map()
      this.maps.set(scene.data.id, maps)
    }

    let state = maps.get(mapView)

    if (!state) {
      state = { position: Object.freeze({ ...component.playerSpawn }) }
      maps.set(mapView, state)
    }

    return { component, state, map: component.map }
  }

  get playerMap(): string | undefined {
    return this.player?.map
  }

  getMap(scene: SceneInstance, mapView: string): MapDefinition | undefined {
    if (this.disposed || scene.disposed || scene !== this.lifecycle.activeScene) return
    const view = scene.data.components.find((entry) => entry.id === mapView)

    if (view?.type !== 'map-view') return

    return view.followPlayer && this.player && scene.type === 'game'
      ? scene.game.data.maps?.get(this.player.map)
      : view.map
  }

  getPosition(scene: SceneInstance, mapView: string): Readonly<MapPosition> | undefined {
    return this.resolve(scene, mapView)?.state.position
  }

  isMoving(scene: SceneInstance, mapView: string): boolean {
    const state = this.resolve(scene, mapView)?.state

    return Boolean(state?.pending || state?.walk)
  }

  distanceMap(scene: SceneInstance, mapView: string): MapDistanceMap | undefined {
    if (this.paused) return
    const resolved = this.resolve(scene, mapView)

    if (!resolved?.component.destinationMovement) return
    const { state, map } = resolved

    if (state === this.leash?.state) return
    const cache = this.distanceCaches.get(state)
    const sameOrigin = cache?.origin === state.position && cache.map === map

    if (sameOrigin && cache.revision === this.revision) return cache.distances
    const known = this.exploration.knownTileCount(map)
    const blockers = this.objects.visibleBlockers(map)

    if (
      sameOrigin &&
      known === cache.known &&
      blockers.size === cache.blockers.size &&
      [...blockers].every((tile) => cache.blockers.has(tile))
    ) {
      cache.revision = this.revision

      return cache.distances
    }

    const distances = new MapDistanceMap(map, state.position, (tile) =>
      blockers.has(tile.y * map.width + tile.x) ||
      this.tileVisibility(map, tile.x, tile.y) === 'unexplored'
        ? undefined
        : getMapTerrainCostMs(map, tile),
    )

    this.distanceCaches.set(state, {
      origin: state.position,
      map,
      known,
      blockers,
      distances,
      revision: this.revision,
    })

    return distances
  }

  walkingTo(scene: SceneInstance, mapView: string) {
    return this.resolve(scene, mapView)?.state.walk?.destination
  }

  walkTo(scene: SceneInstance, mapView: string, destination: MapPosition): boolean {
    const resolved = this.resolve(scene, mapView)

    if (!resolved || resolved.state.pending || resolved.state.walk) return false
    const route = this.distanceMap(scene, mapView)?.routeTo(destination)

    if (!route?.length) return false
    const walk = { destination: Object.freeze({ ...destination }), route, index: 0 }
    resolved.state.walk = walk
    this.notify()

    return this.advanceWalk(scene, mapView, resolved.state, resolved.map, walk)
  }

  stopWalking(scene: SceneInstance, mapView: string) {
    const state = this.resolve(scene, mapView)?.state

    if (!state?.walk) return
    cancelStep(state)
    this.notify()
  }

  setPaused(paused: boolean) {
    this.paused = paused

    if (!paused) return
    const states = [...this.maps.values()].flatMap((views) => [...views.values()])

    if (this.player) states.push(this.player)
    const walking = states.filter((state) => state.walk)

    for (const state of walking) cancelStep(state)

    if (walking.length) this.notify()
  }

  private advanceWalk(
    scene: SceneInstance,
    mapView: string,
    state: MapState,
    map: MapDefinition,
    walk: DestinationWalk,
  ) {
    if (state.walk !== walk) return false
    let position = walk.route[walk.index]!
    let duration = this.getTileCost(map, position)

    if (duration === undefined) {
      const route = this.distanceMap(scene, mapView)?.routeTo(walk.destination)

      if (route?.length) {
        walk.route = route
        walk.index = 0
        position = route[0]!
        duration = this.getTileCost(map, position)
      }
    }

    if (duration === undefined) {
      this.stopWalking(scene, mapView)

      return false
    }

    return this.step(scene, mapView, { state, map, position, duration }, walk)
  }

  /** Place an arriving player without walking, charging a delay, or firing entry triggers. */
  place(
    scene: SceneInstance,
    mapView: string,
    position: Readonly<MapPosition>,
    mapId?: string,
  ): void {
    const resolved = this.resolve(scene, mapView)

    const map =
      mapId === undefined
        ? resolved?.map
        : scene.type === 'game' &&
          resolved?.component.followPlayer &&
          scene.game.data.maps?.get(mapId)

    if (!resolved || !map || this.getTileCost(map, position) === undefined)
      throw new Error('Invalid destination map position')
    cancelStep(resolved.state)

    if (resolved.state === this.leash?.state) this.leash = undefined

    if (mapId && this.player) this.player.map = mapId
    resolved.state.position = Object.freeze({ ...position })
    this.refreshMaps()
    this.notify()
  }

  private destination(scene: SceneInstance, mapView: string, direction: MapDirection) {
    const resolved = this.resolve(scene, mapView)

    if (!resolved || resolved.state.pending || resolved.state === this.leash?.state) return
    const step = mapDirections[direction]

    const position = {
      x: resolved.state.position.x + step.x,
      y: resolved.state.position.y + step.y,
    }

    const duration = this.getTileCost(resolved.map, position)

    return duration === undefined
      ? undefined
      : { state: resolved.state, map: resolved.map, position, duration }
  }

  canMove(scene: SceneInstance, mapView: string, direction: MapDirection): boolean {
    // A direction control can always interrupt a walk, even when that direction is blocked.
    if (this.walkingTo(scene, mapView)) return true

    return this.destination(scene, mapView, direction) !== undefined
  }

  move(scene: SceneInstance, mapView: string, direction: MapDirection): boolean {
    this.stopWalking(scene, mapView)
    const destination = this.destination(scene, mapView, direction)

    if (!destination) return false

    return this.step(scene, mapView, destination)
  }

  private preparePatrolArrival(
    scene: SceneInstance,
    mapView: string,
    map: MapDefinition,
    state: MapState,
    position: MapPosition,
  ) {
    const reactions = this.objects.prepareWarnedApproaches(map, state.position, position)
    const walk = state.walk

    return () => {
      for (const reaction of reactions)
        if (reaction.consume()) {
          if (state.walk === walk) state.walk = undefined
          this.onWarnedApproach?.(scene, mapView, reaction.action, reaction.patrol)
        }
    }
  }

  private step(
    scene: SceneInstance,
    mapView: string,
    destination: { state: MapState; map: MapDefinition; position: MapPosition; duration: number },
    walk?: DestinationWalk,
  ): boolean {
    const { state, map, position, duration } = destination
    const checkWarnings = this.preparePatrolArrival(scene, mapView, map, state, position)

    const arrive = () => {
      const progression = this.prepareProgression?.(duration)

      if (this.prepareProgression && !progression?.isCurrent()) {
        if (walk && state.walk === walk) state.walk = undefined
        this.notify()

        return false
      }

      state.position = Object.freeze(position)

      const trigger = map.entryTriggers?.find(
        (entry) => entry.x === position.x && entry.y === position.y,
      )

      if (walk) {
        walk.index++

        if (walk.index === walk.route.length || trigger) state.walk = undefined
      }

      progression?.commit()

      checkWarnings()

      this.objects.advancePlayer(map, !this.actorTurns)
      const errors: unknown[] = []

      for (const notify of [
        () => progression?.notify(),
        () => this.notify(),
        () => {
          if (
            !this.disposed &&
            !scene.disposed &&
            this.lifecycle.activeScene === scene &&
            state.position === position &&
            this.getMap(scene, mapView) === map
          ) {
            if (trigger) this.onTileEntry?.(scene, mapView, trigger)
          }
        },
      ]) {
        try {
          notify()
        } catch (error) {
          errors.push(error)
        }
      }

      if (errors.length) {
        if (state.walk === walk) state.walk = undefined
        throw new AggregateError(errors, 'Map arrival subscribers failed')
      }

      if (walk && state.walk === walk) {
        // Yield between committed steps, including on zero-cost terrain.
        state.cancel = this.scheduler.schedule(() => {
          if (state.walk !== walk) return
          state.cancel = undefined
          this.advanceWalk(scene, mapView, state, map, walk)
        }, 0)
      }

      return true
    }

    if (duration === 0) return arrive()
    const token = {}
    state.pending = token

    try {
      state.cancel = this.scheduler.schedule(() => {
        if (
          this.disposed ||
          scene.disposed ||
          this.lifecycle.activeScene !== scene ||
          this.scene !== scene ||
          state.pending !== token
        )
          return
        state.pending = undefined
        state.cancel = undefined

        if (this.getTileCost(map, position) === undefined) {
          this.notify()

          if (walk && state.walk === walk) this.advanceWalk(scene, mapView, state, map, walk)

          return
        }

        arrive()
      }, duration)
    } catch (error) {
      state.pending = undefined

      if (state.walk === walk) state.walk = undefined
      throw error
    }

    this.notify()

    return true
  }

  subscribeChanges(listener: () => void): () => void {
    if (this.disposed) return () => {}

    this.listeners.add(listener)

    return () => this.listeners.delete(listener)
  }

  private notify(): void {
    this.revision++
    const errors: unknown[] = []

    for (const listener of [...this.listeners]) {
      if (!this.listeners.has(listener)) continue

      try {
        listener()
      } catch (error) {
        errors.push(error)
      }
    }

    if (errors.length) throw new AggregateError(errors, 'Map movement subscribers failed')
  }

  private cancelSteps(): void {
    if (this.player) cancelStep(this.player)

    for (const maps of this.maps.values()) for (const state of maps.values()) cancelStep(state)

    this.scene = undefined
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.objects.dispose()
    this.unsubscribe()
    this.unsubscribeState?.()
    this.cancelSteps()
    this.maps.clear()
    this.player = undefined
    this.leash = undefined
    this.listeners.clear()
  }
}
