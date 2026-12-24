import type { EncounterSetup } from './encounter.js'
import type { LanguageCatalog } from './languages.js'
import {
  getMapMovementCostMs,
  getMapTerrainCostMs,
  getMapPotentialMovementCostMs,
  resolveMapObject,
  isBlockingMapObject,
  isMapEncounterGuard,
  type MapDefinition,
  type MapObject,
} from './map.js'
import type { InventoryDefinition } from './inventory.js'
import type { SceneDefinition } from './scene.js'
import {
  worldDayMs,
  ruleStateType,
  ruleValueType,
  type GameRulesDefinition,
  type RuleBranch,
  type RuleValue,
} from './rules.js'
import { sceneTransitionIssues } from './sceneTransition.js'

export interface RuleSource {
  file: string
  rules: GameRulesDefinition
}

export interface RuleIssue {
  file: string
  path: (string | number)[]
  message: string
}

interface MergedRules {
  rules: GameRulesDefinition
  issues: RuleIssue[]
}

export function mergeRuleSources(sources: readonly RuleSource[]): MergedRules {
  const issues: RuleIssue[] = []
  const state: GameRulesDefinition['state'] = []
  const actions = new Map<string, GameRulesDefinition['actions'][string]>()
  const schedules: NonNullable<GameRulesDefinition['schedules']> = []
  const scheduleIds = new Set<string>()
  const declared = new Set<string>()
  let clock: GameRulesDefinition['clock']
  let log: GameRulesDefinition['log']

  const addPath = (file: string, path: string[], source: RuleIssue['path']) => {
    const key = path.join('.')

    if (
      [...declared].some(
        (other) => key === other || key.startsWith(other + '.') || other.startsWith(key + '.'),
      )
    )
      issues.push({
        file,
        path: source,
        message: 'State paths must be distinct and cannot contain one another',
      })
    declared.add(key)
  }

  for (const { file, rules } of sources) {
    rules.state.forEach((field, index) => {
      addPath(file, field.path, ['state', index, 'path'])
      state.push(field)
    })

    for (const [id, branches] of Object.entries(rules.actions)) {
      if (actions.has(id))
        issues.push({ file, path: ['actions', id], message: `Duplicate rule action: ${id}` })
      else actions.set(id, branches)
    }

    rules.schedules?.forEach((schedule, index) => {
      if (scheduleIds.has(schedule.id))
        issues.push({
          file,
          path: ['schedules', index, 'id'],
          message: `Duplicate schedule: ${schedule.id}`,
        })
      else {
        scheduleIds.add(schedule.id)
        schedules.push(schedule)
      }
    })

    if (rules.clock) {
      addPath(file, rules.clock.path, ['clock', 'path'])

      if (clock)
        issues.push({
          file,
          path: ['clock'],
          message: 'Only one rule file may define the game clock',
        })
      else clock = rules.clock
    }

    if (rules.log) {
      addPath(file, rules.log.path, ['log', 'path'])

      if (log)
        issues.push({
          file,
          path: ['log'],
          message: 'Only one rule file may define the activity log',
        })
      else log = rules.log
    }
  }

  return {
    rules: {
      state,
      actions: Object.fromEntries(actions),
      ...(schedules.length && { schedules }),
      clock,
      log,
    },
    issues,
  }
}

/** A scripted object can vacate an authored entrance or tile-entry trigger. */
export function scriptedMapObjects(
  sources: readonly Pick<RuleSource, 'rules'>[],
  maps: ReadonlyMap<string, MapDefinition>,
) {
  const moving = new Set<MapObject>()

  for (const { rules } of sources)
    for (const branches of Object.values(rules.actions))
      for (const branch of branches)
        for (const effect of branch.effects) {
          if (effect.type !== 'move-map-object') continue
          const object = maps.get(effect.map)?.objects?.find((entry) => entry.id === effect.object)

          if (object) moving.add(object)
        }

  return moving
}

function scheduledBranchCost(
  branch: RuleBranch,
  scenes: ReadonlyMap<string, SceneDefinition>,
  maps: ReadonlyMap<string, MapDefinition>,
) {
  const cost = branch.worldTimeCostMs ?? 0
  const travel = branch.effects.find((effect) => effect.type === 'enter-scene')

  if (!travel?.mapView) return cost

  const view = scenes.get(travel.scene)?.components.find(({ id }) => id === travel.mapView)

  if (view?.type !== 'map-view' || !view.playerSpawn) return cost

  const map = maps.get(travel.map ?? view.map)

  return cost + (map ? (getMapTerrainCostMs(map, travel.position ?? view.playerSpawn) ?? 0) : 0)
}

export function validateRuleSources(
  sources: readonly RuleSource[],
  scenes: ReadonlyMap<string, SceneDefinition>,
  maps: ReadonlyMap<string, MapDefinition>,
  inventory: InventoryDefinition | undefined,
  translations: LanguageCatalog | undefined,
  scriptedObjects = scriptedMapObjects(sources, maps),
  setups?: ReadonlyMap<string, EncounterSetup>,
): MergedRules {
  const merged = mergeRuleSources(sources)

  for (const [id, map] of maps)
    map.objects?.forEach((object, index) => {
      if (!Object.hasOwn(merged.rules.actions, object.action))
        merged.issues.push({
          file: `maps/${id}.json`,
          path: ['objects', index, 'action'],
          message: `Unknown map object action: ${object.action}`,
        })
      const action = object.patrol?.approach?.onWarnedApproach

      if (action && !Object.hasOwn(merged.rules.actions, action))
        merged.issues.push({
          file: `maps/${id}.json`,
          path: ['objects', index, 'patrol', 'approach', 'onWarnedApproach'],
          message: `Unknown warned approach action: ${action}`,
        })
      const sighting = object.patrol?.firstSighting

      if (sighting && !Object.hasOwn(merged.rules.actions, sighting.action))
        merged.issues.push({
          file: `maps/${id}.json`,
          path: ['objects', index, 'patrol', 'firstSighting', 'action'],
          message: `Unknown first sighting action: ${sighting.action}`,
        })
    })

  for (const [id, scene] of scenes)
    scene.components.forEach((component, index) => {
      const actions =
        component.type === 'button' && component.action
          ? [{ action: component.action, path: ['components', index, 'action'] }]
          : component.type === 'action-bar'
            ? Object.entries(component.slots).map(([slot, value]) => ({
                action: value.action,
                path: ['components', index, 'slots', slot, 'action'],
              }))
            : []

      for (const { action, path } of actions) {
        if (action.type !== 'interact-map' || !action.object) continue
        const view = scene.components.find((component) => component.id === action.mapView)

        const candidates =
          view?.type === 'map-view' && view.followPlayer
            ? maps.values()
            : [view?.type === 'map-view' ? maps.get(view.map) : undefined]

        if (
          !Array.from(candidates).some((map) =>
            map?.objects?.some((object) => object.id === action.object),
          )
        )
          merged.issues.push({
            file: `scenes/${id}.json`,
            path: [...path, 'object'],
            message: `Unknown map object: ${action.object}`,
          })
      }
    })

  for (const [id, map] of maps)
    map.entryTriggers?.forEach((trigger, index) => {
      if (!Object.hasOwn(merged.rules.actions, trigger.action))
        merged.issues.push({
          file: `maps/${id}.json`,
          path: ['entryTriggers', index, 'action'],
          message: `Unknown tile-entry action: ${trigger.action}`,
        })

      if (getMapPotentialMovementCostMs(map, trigger, { scriptedObjects }) === undefined)
        merged.issues.push({
          file: `maps/${id}.json`,
          path: ['entryTriggers', index],
          message: 'Tile-entry triggers require a walkable tile',
        })
    })

  const fields = new Map(
    merged.rules.state.map((field) => [field.path.join('.'), ruleStateType(field)]),
  )

  const initial = (path: readonly string[]) =>
    merged.rules.state.find((field) => JSON.stringify(field.path) === JSON.stringify(path))?.value

  for (const [id, map] of maps)
    map.objects?.forEach((object, index) =>
      object.states?.forEach((state, stateIndex) => {
        if (typeof initial(state.when.path) !== 'boolean')
          merged.issues.push({
            file: `maps/${id}.json`,
            path: ['objects', index, 'states', stateIndex, 'when', 'path'],
            message: 'Object states require an existing boolean Rules state field',
          })
      }),
    )

  for (const [id, scene] of scenes)
    scene.components.forEach((component, index) => {
      if (component.type !== 'map-view' || !component.playerSpawn) return
      const map = maps.get(component.map)

      if (
        map &&
        getMapPotentialMovementCostMs(map, component.playerSpawn) !== undefined &&
        getMapMovementCostMs(
          map,
          component.playerSpawn,
          (object) =>
            !isMapEncounterGuard(map, object) &&
            isBlockingMapObject(resolveMapObject(object, initial)),
        ) === undefined
      )
        merged.issues.push({
          file: `scenes/${id}.json`,
          path: ['components', index, 'playerSpawn'],
          message: 'Player spawn is blocked by the initial object state',
        })
    })

  for (const { file, rules } of sources) {
    const report = (path: RuleIssue['path'], message: string) =>
      merged.issues.push({ file, path, message })

    rules.schedules?.forEach(({ action, everyDays }, index) => {
      const path = ['schedules', index, 'action']

      if (!Object.hasOwn(merged.rules.actions, action)) {
        report(path, `Unknown scheduled action: ${action}`)

        return
      }

      if (
        merged.rules.actions[action]!.some(
          (branch) => scheduledBranchCost(branch, scenes, maps) >= everyDays * worldDayMs,
        )
      )
        report(
          path,
          `Scheduled action ${action} must cost less world time than its repeat interval`,
        )
    })

    const checkText = (value: RuleValue, source: (string | number)[]) => {
      if (
        typeof value === 'object' &&
        (!translations || !Object.hasOwn(translations, value.textKey))
      )
        report([...source, 'textKey'], `Missing default translation: ${value.textKey}`)
    }

    rules.state.forEach(({ value }, index) => {
      if (value !== undefined) checkText(value, ['state', index, 'value'])
    })
    rules.log?.initial.forEach((value, index) => checkText(value, ['log', 'initial', index]))

    const checkField = (path: string[], value: RuleValue, source: (string | number)[]) => {
      const type = fields.get(path.join('.'))

      if (!type) report([...source, 'path'], 'Unknown state field')
      else if (type !== ruleValueType(value))
        report([...source, 'value'], `Expected a ${type} value`)
    }

    for (const [id, branches] of Object.entries(rules.actions)) {
      branches.forEach((branch, index) => {
        const root = ['actions', id, index]
        const step = branch.encounter

        if (step) {
          const source = [...root, 'encounter']
          const setup = setups?.get(step.instance)

          const move =
            setup && Object.hasOwn(setup.definition.actions, step.action)
              ? setup.definition.actions[step.action]
              : undefined

          if (!setup) report([...source, 'instance'], 'Unknown encounter instance')
          else if (
            !move?.resolve ||
            move.actor ||
            move.target ||
            setup.definition.timing ||
            setup.instance.turnOrder ||
            setup.instance.calls
          )
            report(
              [...source, 'action'],
              'Expected a resolving action without actors, targets, turns, timing or calls',
            )
          else {
            const paths = new Map(Object.entries(step.paths ?? {}))
            const constants = new Map(Object.entries(step.constants ?? {}))
            const used = new Set<string>()
            const outcomes = new Set(move.resolve.map(({ outcome }) => outcome))

            const check = (name: string, type: string) => {
              used.add(name)
              const key = (paths.get(name) ?? [name]).join('.')

              if (fields.get(key) !== type)
                report([...source, 'paths', name], 'Expected ' + type + ' campaign state at ' + key)

              return key
            }

            for (const [name, type] of Object.entries(move.args ?? {})) {
              if (!constants.has(name)) check(name, type)
              else if (typeof constants.get(name) !== type)
                report([...source, 'constants', name], 'Expected ' + type + ' argument')
            }

            for (const name of constants.keys())
              if (!Object.hasOwn(move.args ?? {}, name))
                report([...source, 'constants', name], 'Unknown action argument')

            for (const outcome of outcomes) {
              if (setup.instance.routes[outcome] !== null)
                report(source, 'Encounter steps require an unrouted outcome for ' + outcome)
              const writes = new Set<string>()

              for (const [name, type] of Object.entries(
                setup.definition.outcomes[outcome]?.fields ?? {},
              )) {
                const key = check(name, type)

                if (writes.has(key))
                  report([...source, 'paths', name], 'Duplicate campaign write to ' + key)
                writes.add(key)
              }
            }

            for (const name of paths.keys())
              if (!used.has(name)) report([...source, 'paths', name], 'Unused campaign state alias')

            for (const [outcome, scene] of Object.entries(step.destinations ?? {})) {
              const path = [...source, 'destinations', outcome]

              if (!outcomes.has(outcome)) report(path, 'Unknown action outcome')

              if (scenes.get(scene)?.type !== 'game')
                report(path, 'Expected an existing game scene')

              for (const issue of sceneTransitionIssues(
                { type: 'enter-scene', scene },
                scenes,
                maps,
                scriptedObjects,
              ))
                report(path, issue.message)
            }
          }
        }

        branch.when.forEach((condition, conditionIndex) => {
          const source = [...root, 'when', conditionIndex]

          if (condition.type === 'state-is') checkField(condition.path, condition.value, source)

          if (
            condition.type === 'payload-is-target' &&
            ![...maps.values()].some((map) =>
              map.objects?.some((object) => object.id === condition.target),
            ) &&
            ![...scenes.values()].some((scene) =>
              scene.components.some(
                (component) =>
                  component.type === 'nearby' && Object.hasOwn(component.entries, condition.target),
              ),
            )
          )
            report([...source, 'target'], 'Unknown nearby target')

          if (condition.type === 'scene-is' && !scenes.has(condition.scene))
            report([...source, 'scene'], 'Unknown scene')

          if (
            'item' in condition &&
            (!inventory || !Object.hasOwn(inventory.items, condition.item))
          )
            report([...source, 'item'], 'Unknown inventory item')

          if (
            'owner' in condition &&
            (!inventory || !Object.hasOwn(inventory.owners, condition.owner))
          )
            report([...source, 'owner'], 'Unknown inventory owner')
        })
        branch.effects.forEach((effect, effectIndex) => {
          const source = [...root, 'effects', effectIndex]

          switch (effect.type) {
            case 'warn-patrol': {
              const map = maps.get(effect.map)

              if (!map) report([...source, 'map'], 'Unknown map')
              else if (
                !map.objects?.some((entry) => entry.id === effect.patrol && entry.patrol?.approach)
              )
                report([...source, 'patrol'], 'Choose a patrol with an approach encounter')
              break
            }

            case 'set-state':
              checkField(effect.path, effect.value, source)
              checkText(effect.value, [...source, 'value'])
              break
            case 'adjust-state':
              if (fields.get(effect.path.join('.')) !== 'number')
                report([...source, 'path'], 'Choose a declared numeric state field')
              break
            case 'leash-player':
            case 'move-map-object': {
              const map = maps.get(effect.map)
              const object = map?.objects?.find((entry) => entry.id === effect.object)

              if (!map || !object) report([...source, 'object'], 'Unknown map object')
              else if (isMapEncounterGuard(map, object))
                report(
                  [...source, 'object'],
                  effect.type === 'leash-player'
                    ? 'Choose a map object that can lead the player'
                    : 'Encounter guards cannot be moved by rules',
                )
              break
            }

            case 'move-item':
              if (!inventory || !Object.hasOwn(inventory.items, effect.item))
                report([...source, 'item'], 'Unknown inventory item')

              if (!inventory || !Object.hasOwn(inventory.owners, effect.owner))
                report([...source, 'owner'], 'Unknown inventory owner')
              break
            case 'grant-loot':
              if (!Object.hasOwn(inventory?.lootTables ?? {}, effect.table))
                report([...source, 'table'], 'Unknown loot table')

              if (!Object.hasOwn(inventory?.owners ?? {}, effect.owner))
                report([...source, 'owner'], 'Unknown loot recipient')
              break
            case 'collect-items':
              effect.items.forEach((item, index) => {
                if (!inventory || !Object.hasOwn(inventory.items, item))
                  report([...source, 'items', index], 'Unknown inventory item')
              })

              if (!inventory || !Object.hasOwn(inventory.owners, effect.owner))
                report([...source, 'owner'], 'Unknown inventory owner')
              break
            case 'open-menu':
              if (scenes.get(effect.scene)?.type !== 'stand-alone')
                report([...source, 'scene'], 'Expected an existing stand-alone scene')
              break
            case 'enter-scene': {
              const scene = scenes.get(effect.scene)

              if (scene?.type !== 'game')
                report([...source, 'scene'], 'Expected an existing game scene')

              for (const issue of sceneTransitionIssues(effect, scenes, maps, scriptedObjects))
                report([...source, ...issue.path], issue.message)

              break
            }

            case 'append-log':
              if (!merged.rules.log)
                report(source, 'Configure an activity log before appending entries')
              checkText(effect.text, [...source, 'text'])
              break
          }
        })
      })
    }
  }

  return merged
}
