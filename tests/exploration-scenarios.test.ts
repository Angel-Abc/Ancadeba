import { readFile, readdir } from 'node:fs/promises'
import { describe, expect, it } from 'vite-plus/test'
import { applyCommand, inspectProject } from '@ancadeba/editor-core'
import { runExplorationScenario } from '@ancadeba/game-runtime'
import { explorationScenarioSchema, gameplaySaveDefinition, sceneSchema } from '@ancadeba/schemas'
import { explorationProject } from '../apps/editor-ui/src/explorationProject.js'

async function squareMap() {
  const root = new URL('../sample-games/square-map/', import.meta.url)

  const files = (await readdir(root, { recursive: true })).filter(
    (file) => file.endsWith('.json') || file.endsWith('.svg') || file.endsWith('.css'),
  )

  const documents = Object.fromEntries(
    await Promise.all(
      files.map(async (file) => {
        const path = file.replaceAll('\\', '/')
        const source = await readFile(new URL(path, root), 'utf8')

        return [path, path.endsWith('.json') ? JSON.parse(source) : source]
      }),
    ),
  )

  const project = { revision: 'square-map', documents }
  const view = inspectProject(project)
  const scene = view.scenes[0]!
  const scenarios = scene.explorationScenarios!
  const game = explorationProject(view)

  return { project, view, scene, scenarios, game }
}

describe('exploration scenario replay', () => {
  it('replays both Square Map journeys independently through the editor project snapshot', async () => {
    const { game, scene, scenarios } = await squareMap()

    const repeat = async () =>
      Promise.all(
        Object.values(scenarios).map((scenario) =>
          runExplorationScenario(game, scene.id, scenario),
        ),
      )

    const results = await repeat()
    expect(
      results.map(({ status, error, steps }) => ({
        status,
        error,
        failed: steps.flatMap((step) => step.checks.filter((check) => !check.passed)),
      })),
    ).toEqual([
      { status: 'passed', error: undefined, failed: [] },
      { status: 'passed', error: undefined, failed: [] },
    ])
    expect(results.map((result) => result.steps.map((step) => step.elapsedMs))).toEqual([
      [0, 450, 600, 600, 600],
      [6000, 7500, 7500],
    ])
    expect(await repeat()).toEqual(results)
  })

  it('checks playthrough state and action counts after entering a scene without a map', async () => {
    const { view, scene } = await squareMap()

    const room = sceneSchema.parse({
      ...scene,
      id: 'room',
      components: [],
      explorationScenarios: undefined,
    })

    view.scenes.push(room)
    view.game!.scenes.push(room.id)
    const bar = scene.components.find((component) => component.type === 'action-bar')

    if (!bar) throw new Error('Missing sample action bar')
    bar.slots['10']!.action = { type: 'enter-scene', scene: room.id }

    const result = await runExplorationScenario(explorationProject(view), scene.id, {
      label: 'Enter room',
      mapView: 'world-map',
      steps: [
        { id: 'read', command: { type: 'interact', object: 'coast-signpost' } },
        {
          id: 'enter',
          command: { type: 'activate-slot', bar: bar.id, slot: '10' },
          expect: [
            { type: 'state', path: ['coins'], value: 0 },
            { type: 'action-count', action: 'read-signpost', value: 1 },
          ],
        },
      ],
    })

    expect(result).toMatchObject({
      status: 'passed',
      steps: [
        { id: 'read' },
        {
          id: 'enter',
          checks: [
            { actual: 0, passed: true },
            { actual: 1, passed: true },
          ],
        },
      ],
    })
  })

  it('reports changed terrain cost at the route checkpoint before walking', async () => {
    const { view, scene, scenarios } = await squareMap()
    const coast = view.maps!.coast!

    for (const terrain of Object.values(coast.terrain))
      if (terrain.movementCostMs === 150) terrain.movementCostMs = 200

    const result = await runExplorationScenario(
      explorationProject(view),
      scene.id,
      scenarios['coast-gate-and-village-chest']!,
    )

    expect(result.status).toBe('failed')
    expect(result.steps).toHaveLength(1)
    expect(result.steps[0]).toMatchObject({
      id: 'preview-gate',
      elapsedMs: 0,
      checks: [
        { passed: true },
        { expected: { steps: 3, timeMs: 450 }, actual: { steps: 3, timeMs: 600 }, passed: false },
      ],
    })
  })

  it('places an explicit start before revealing the scene spawn', async () => {
    const { view, scene } = await squareMap()
    const mapView = scene.components.find(({ id }) => id === 'world-map')

    if (mapView?.type !== 'map-view') throw new Error('Missing sample map view')
    mapView.map = 'village'
    mapView.playerSpawn = { x: 1, y: 4 }

    const result = await runExplorationScenario(explorationProject(view), scene.id, {
      label: 'Remote start',
      mapView: mapView.id,
      start: { position: { x: 6, y: 2 } },
      steps: [
        {
          id: 'fog',
          expect: [{ type: 'visibility', position: { x: 0, y: 4 }, value: 'unexplored' }],
        },
      ],
    })

    expect(result.status).toBe('passed')
  })

  it('reports the last tile reached when a gate interrupts a longer route', async () => {
    const { view, scene, scenarios } = await squareMap()
    const gate = view.maps!.coast!.entryTriggers![0]!
    gate.x = 8
    gate.y = 4

    const result = await runExplorationScenario(
      explorationProject(view),
      scene.id,
      scenarios['coast-gate-and-village-chest']!,
    )

    expect(result).toMatchObject({
      status: 'error',
      elapsedMs: 150,
      steps: [
        { id: 'preview-gate' },
        { id: 'walk-to-gate', error: expect.stringContaining('before reaching') },
      ],
    })
  })

  it('identifies unusable commands, unknown references, and invalid starts', async () => {
    const { game, scene } = await squareMap()

    const replay = (step: Record<string, unknown>, start?: unknown) =>
      runExplorationScenario(
        game,
        scene.id,
        explorationScenarioSchema.parse({
          label: 'Replay',
          mapView: 'world-map',
          start,
          steps: [{ id: 'test', ...step }],
        }),
      )

    expect(await replay({ command: { type: 'interact', object: 'village-chest' } })).toMatchObject({
      status: 'error',
      steps: [{ id: 'test', error: expect.stringContaining('village-chest') }],
    })
    expect(
      await replay({ expect: [{ type: 'action-count', action: 'missing', value: 0 }] }),
    ).toMatchObject({ status: 'error', error: expect.stringContaining('missing') })
    expect(
      await replay({ command: { type: 'advance-time', ms: 0 } }, { position: { x: 99, y: 99 } }),
    ).toMatchObject({ status: 'error', steps: [] })
  })

  it('rejects unknown map views and invalid starting positions during authoring', async () => {
    const { project, scene, scenarios } = await squareMap()
    const original = scenarios['caravan-discovery']!

    for (const changes of [
      { mapView: 'missing' },
      { start: { map: 'missing', position: { x: 0, y: 0 } } },
      { start: { position: { x: 9999, y: 0 } } },
      { steps: [{ ...original.steps[0]!, mapView: 'missing' }] },
    ]) {
      expect(() =>
        applyCommand(project, {
          type: 'scene.upsertExplorationScenario',
          sceneId: scene.id,
          scenarioId: 'invalid',
          scenario: { ...original, ...changes },
        }),
      ).toThrow()
    }
  })

  it('saves and removes just the scenario and preserves gameplay save compatibility', async () => {
    const { project, scene, scenarios } = await squareMap()
    const scenario = scenarios['caravan-discovery']!
    const command = { sceneId: scene.id, scenarioId: 'another-journey' }

    const updated = applyCommand(project, {
      type: 'scene.upsertExplorationScenario',
      ...command,
      scenario,
    })

    expect(updated.changedFiles).toEqual(['scenes/exploration.json'])
    const changedScene = inspectProject(updated.project).scenes[0]!
    expect(changedScene.explorationScenarios![command.scenarioId]).toEqual(scenario)
    expect(gameplaySaveDefinition(sceneSchema, changedScene)).toEqual(
      gameplaySaveDefinition(sceneSchema, scene),
    )

    const removed = applyCommand(updated.project, {
      type: 'scene.removeExplorationScenario',
      ...command,
    })

    expect(removed.project.documents).toEqual(project.documents)
    expect(
      explorationScenarioSchema.safeParse({
        ...scenario,
        steps: [scenario.steps[0], scenario.steps[0]],
      }).success,
    ).toBe(false)
  })
})
