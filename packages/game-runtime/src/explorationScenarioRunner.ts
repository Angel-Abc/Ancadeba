import {
  explorationScenarioSchema,
  mapDirections,
  type ExplorationCommand,
  type ExplorationExpectation,
  type ExplorationScenario,
  type MapPosition,
} from '@ancadeba/schemas'
import { MessageBus } from '@ancadeba/utilities'
import { Engine } from './engine.js'
import type { GameData } from './gameData.js'
import type { IGameLifecycle } from './gameLifecycle.js'
import { ExplorationReplayClock } from './explorationReplayClock.js'

export interface ExplorationCheckResult {
  check: ExplorationExpectation
  expected: unknown
  actual: unknown
  passed: boolean
}

export interface ExplorationStepResult {
  id: string
  elapsedMs: number
  checks: ExplorationCheckResult[]
  error?: string
}

export interface ExplorationReplayResult {
  status: 'passed' | 'failed' | 'error'
  elapsedMs: number
  steps: ExplorationStepResult[]
  error?: string
}

function context(lifecycle: IGameLifecycle, view: string) {
  const scene = lifecycle.activeScene
  const movement = scene?.type === 'game' && scene.game.mapMovement
  const component = scene?.data.components.find(({ id }) => id === view)

  if (!scene || scene.type !== 'game' || !movement || component?.type !== 'map-view')
    throw new Error('Unavailable map view: ' + view)
  const map = movement.getMap(scene, view)

  if (!map || !movement.getPosition(scene, view)) throw new Error('No player on map view: ' + view)
  const mapId = component.followPlayer ? (movement.playerMap ?? component.mapId) : component.mapId

  return { scene, movement, map, mapId, view }
}

type ReplayContext = ReturnType<typeof context>

function runCommand(
  command: ExplorationCommand,
  ctx: ReplayContext,
  clock: ExplorationReplayClock,
) {
  const { scene, movement, map, view } = ctx

  switch (command.type) {
    case 'advance-time':
      clock.advance(command.ms)

      return
    case 'interact':
      if (!scene.game.mapObjects?.interact(scene, view, command.object))
        throw new Error('Cannot interact with object: ' + command.object)
      break
    case 'activate-slot': {
      const bar = scene.game.actionBar

      if (!bar?.isEnabled(scene, command.bar, command.slot))
        throw new Error('Unavailable action bar slot: ' + command.bar + '/' + command.slot)
      bar.activate(scene, command.bar, command.slot)
      clock.advance(0)
      const action = bar.getSlot(scene, command.bar, command.slot)?.action

      if (action?.type === 'move-map')
        clock.finishMovement(() => movement.isMoving(scene, action.mapView))
      break
    }

    case 'move':
    case 'walk-to': {
      const origin = movement.getPosition(scene, view)!

      const destination =
        command.type === 'walk-to'
          ? command.position
          : {
              x: origin.x + mapDirections[command.direction].x,
              y: origin.y + mapDirections[command.direction].y,
            }

      // Entry triggers can replace the map immediately after arrival. Observe the committed
      // tile so a gate at the destination succeeds and an earlier gate interrupts the walk.
      let last = origin

      const observe = movement.subscribeChanges(() => {
        if (movement.getMap(scene, view) === map) last = movement.getPosition(scene, view) ?? last
      })

      try {
        if (command.type === 'move') {
          if (!movement.move(scene, view, command.direction))
            throw new Error('Cannot move ' + command.direction)
        } else if (!movement.walkTo(scene, view, destination))
          throw new Error('Cannot walk to ' + JSON.stringify(destination))
        clock.finishMovement(
          () => movement.isMoving(scene, view) && movement.getMap(scene, view) === map,
        )

        if (last.x !== destination.x || last.y !== destination.y)
          throw new Error(
            'Movement stopped at ' +
              JSON.stringify(last) +
              ' before reaching ' +
              JSON.stringify(destination),
          )
      } finally {
        observe()
      }

      return
    }
  }

  clock.advance(0)
}

function coordinates({ x, y }: MapPosition) {
  return { x, y }
}

function checkValue(
  check: ExplorationExpectation,
  lifecycle: IGameLifecycle,
  view: string,
  applied: Map<string, number>,
) {
  if (check.type === 'state') {
    const binding = lifecycle.currentGame?.bindings?.read({
      source: 'game.state',
      path: check.path,
    })

    if (binding?.status !== 'resolved')
      throw new Error('Unavailable state: ' + check.path.join('.'))

    return [check.value, binding.value]
  }

  if (check.type === 'action-count') {
    if (!Object.hasOwn(lifecycle.currentGame?.data.rules?.actions ?? {}, check.action))
      throw new Error('Unknown authored action: ' + check.action)

    return [check.value, applied.get(check.action) ?? 0]
  }

  const { scene, map, mapId, movement } = context(lifecycle, view)

  switch (check.type) {
    case 'location':
      return [
        { map: check.map, position: coordinates(check.position) },
        { map: mapId, position: coordinates(movement.getPosition(scene, view)!) },
      ]
    case 'object-position': {
      const object = map.objects?.find(({ id }) => id === check.object)

      if (!object) throw new Error('Unknown map object: ' + check.object)

      return [
        coordinates(check.position),
        movement.objectPresent(object) ? coordinates(movement.objectPosition(object)) : null,
      ]
    }

    case 'route': {
      const distances = movement.distanceMap(scene, view)

      if (!distances) throw new Error('Destination movement is unavailable on ' + view)

      return [{ timeMs: check.timeMs, steps: check.steps }, distances.distanceTo(check.to) ?? null]
    }

    case 'visibility': {
      const { x, y } = check.position

      if (x >= map.width || y >= map.height) throw new Error('Visibility tile is outside the map')

      return [check.value, movement.tileVisibility(map, x, y)]
    }
  }
}

/** Each run owns its engine, message bus, clock and playthrough. */
export async function runExplorationScenario(
  game: GameData,
  sceneId: string,
  input: ExplorationScenario,
): Promise<ExplorationReplayResult> {
  const parsed = explorationScenarioSchema.safeParse(input)

  if (!parsed.success)
    return { status: 'error', elapsedMs: 0, steps: [], error: parsed.error.message }
  const scenario = parsed.data
  const clock = new ExplorationReplayClock()
  const applied = new Map<string, number>()
  const result: ExplorationReplayResult = { status: 'passed', elapsedMs: 0, steps: [] }
  let failure: string | undefined

  const engine = new Engine(
    {
      load: async () => {
        const data = { ...game }
        delete data.initialScene

        return data
      },
    },
    {
      mount(_game, { messages, lifecycle }) {
        messages.subscribe('action.applied', ({ request }) =>
          applied.set(request.action, (applied.get(request.action) ?? 0) + 1),
        )
        messages.subscribe('action.rejected', ({ request, reason }) => {
          failure ??= request.action + ': ' + reason
        })
        messages.subscribe('action.failed', ({ request, error }) => {
          failure ??= request.action + ': ' + String(error)
        })

        lifecycle.startGame()

        if (scenario.start) {
          const { map, position } = scenario.start

          const component = game.scenes
            .get(sceneId)
            ?.components.find(({ id }) => id === scenario.mapView)

          if (
            component?.type !== 'map-view' ||
            (map && !component.followPlayer && component.mapId !== map)
          )
            throw new Error('Invalid starting map or map view: ' + scenario.mapView)
          lifecycle.enterScene(sceneId, {
            mapView: scenario.mapView,
            position,
            ...(map && component.followPlayer && { map }),
          })
        } else lifecycle.enterScene(sceneId)

        return () => {}
      },
    },
    {
      debug: () => '',
      info: () => '',
      warn: () => '',
      error: (_category, message, ...details) => (failure ??= [message, ...details].join(' ')),
    },
    () => new MessageBus(),
    { clock, scheduler: clock, createLootSeed: () => 1 },
  )

  let current: ExplorationStepResult | undefined

  try {
    await engine.start()
    const lifecycle = engine.lifecycle!
    clock.advance(0)
    context(lifecycle, scenario.mapView)

    if (failure) throw new Error(failure)

    for (const step of scenario.steps) {
      current = { id: step.id, elapsedMs: clock.now(), checks: [] }
      result.steps.push(current)
      const view = step.mapView ?? scenario.mapView

      if (step.command) runCommand(step.command, context(lifecycle, view), clock)

      if (failure) throw new Error(failure)

      for (const check of step.expect ?? []) {
        const [expected, actual] = checkValue(check, lifecycle, view, applied)
        const passed = JSON.stringify(expected) === JSON.stringify(actual)
        current.checks.push({ check, expected, actual, passed })

        if (!passed) result.status = 'failed'
      }

      current.elapsedMs = clock.now()

      if (result.status === 'failed') break
    }
  } catch (error) {
    result.status = 'error'
    result.error = error instanceof Error ? error.message : String(error)

    if (current) {
      current.error = result.error
      current.elapsedMs = clock.now()
    }
  } finally {
    engine.stop()
    result.elapsedMs = clock.now()
  }

  return result
}
