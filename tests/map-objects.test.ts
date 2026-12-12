import { describe, expect, it, onTestFinished } from 'vite-plus/test'
import {
  gameSchema,
  inputSchema,
  sceneSchema,
  mapDefinitionSchema,
  gameRulesSchema,
  getMapMovementCostMs,
  resolveMapObject,
  type MapDefinition,
  type MapObject,
  type GameRulesDefinition,
} from '@ancadeba/schemas'
import {
  assembleGameData,
  canEnterScene,
  Engine,
  type EngineMessages,
  type GameSaveStore,
  type MapDirection,
} from '@ancadeba/game-runtime'
import { MessageBus } from '@ancadeba/utilities'
import { inspectProject } from '@ancadeba/editor-core'

const manifest = gameSchema.parse({
  'schema-version': '1.0.0',
  id: 'objects',
  title: 'Objects',
  version: '1',
  scenes: ['first', 'second', 'pause'],
  maps: ['world'],
  rules: ['objects'],
  input: 'keys',
  'initial-scene': 'first',
})

const input = inputSchema.parse({
  'schema-version': '1.0.0',
  'virtual-keys': ['interact'],
  keyboard: { KeyE: 'interact' },
  contexts: { explore: { interact: 'interact' } },
  'initial-context': 'explore',
})

const map = mapDefinitionSchema.parse({
  'schema-version': '1.0.0',
  type: 'square-grid',
  width: 5,
  height: 4,
  terrain: {
    ground: { color: '#ffffff' },
    road: { color: '#aaaaaa', movementCostMs: 100 },
    wall: { color: '#000000', walkable: false },
  },
  tiles: [
    ['ground', 'ground', 'ground', 'ground', 'ground'],
    ['ground', 'ground', 'ground', 'ground', 'ground'],
    ['ground', 'road', 'ground', 'ground', 'ground'],
    ['ground', 'ground', 'ground', 'ground', 'ground'],
  ],
  objects: [
    { id: 'sign', label: 'Signpost', x: 2, y: 1, terrain: 'wall', action: 'read' },
    { id: 'chest', label: 'Chest', x: 4, y: 3, terrain: 'wall', action: 'travel' },
    { id: 'rug', label: 'Rug', x: 1, y: 3, terrain: 'wall', action: 'read', blocking: false },
  ],
})

const rules = gameRulesSchema.parse({
  state: [{ path: ['read'], value: false }],
  actions: {
    read: [
      {
        when: [{ type: 'payload-is-target', target: 'sign' }],
        effects: [{ type: 'set-state', path: ['read'], value: true }],
      },
    ],
    travel: [{ when: [], effects: [{ type: 'enter-scene', scene: 'second' }] }],
  },
})

const scenes = new Map(
  ['first', 'second'].map((id) => [
    id,
    sceneSchema.parse({
      'schema-version': '1.0.0',
      id,
      title: id,
      type: 'game',
      screen: { type: 'grid', grid: { rows: 2, columns: 1 } },
      components: [
        {
          id: 'map',
          type: 'map-view',
          label: 'World',
          map: 'world',
          viewport: { columns: 5, rows: 4 },
          playerSpawn: { x: 1, y: 1 },
          placement: { row: 1, column: 1 },
        },
        {
          id: 'other-map',
          type: 'map-view',
          label: 'Other',
          map: 'world',
          viewport: { columns: 5, rows: 4 },
          playerSpawn: { x: 0, y: 0 },
          placement: { row: 1, column: 1 },
        },
        {
          id: 'actions',
          type: 'action-bar',
          placement: { row: 2, column: 1 },
          slots: {
            '1': {
              label: 'Interact',
              action: { type: 'interact-map', mapView: 'map' },
              inputBinding: { context: 'explore', input: 'interact' },
            },
            '2': {
              label: 'Read sign',
              action: { type: 'interact-map', mapView: 'map', object: 'sign' },
            },
          },
        },
        {
          id: 'interact',
          type: 'button',
          label: 'Interact',
          action: { type: 'interact-map', mapView: 'map' },
          placement: { row: 2, column: 1 },
        },
      ],
    }),
  ]),
)

scenes.set(
  'pause',
  sceneSchema.parse({
    'schema-version': '1.0.0',
    id: 'pause',
    title: 'Pause',
    type: 'stand-alone',
    screen: { type: 'grid', grid: { rows: 1, columns: 1 } },
    components: [],
  }),
)

async function setup(
  candidate: MapDefinition = map,
  authoredRules: GameRulesDefinition = rules,
  saveStore?: GameSaveStore,
  now = () => 0,
) {
  const data = assembleGameData(
    manifest,
    scenes,
    input,
    undefined,
    new Map([['world', candidate]]),
    undefined,
    undefined,
    new Map([['objects', authoredRules]]),
  )

  const tasks: (() => void)[] = []
  const messages = new MessageBus<EngineMessages>()
  const applied: string[] = []
  messages.subscribe('action.applied', ({ request }) => {
    applied.push(request.action)
  })

  const engine = new Engine(
    { load: async () => data },
    { mount: () => () => {} },
    { debug: () => '', info: () => '', warn: () => '', error: () => '' },
    () => messages,
    {
      clock: { now },
      ...(saveStore && { saveStore }),
      scheduler: {
        schedule(callback, delay) {
          if (delay) tasks.push(callback)

          return () => {}
        },
      },
    },
  )

  onTestFinished(() => engine.stop())
  await engine.start()
  const lifecycle = engine.lifecycle!
  const game = lifecycle.currentGame!
  const scene = lifecycle.activeScene!

  const flush = () => {
    for (let i = 0; i < 6; i++) engine.flushMessages()
  }

  flush()

  return {
    data,
    engine,
    lifecycle,
    game,
    scene,
    objects: game.mapObjects!,
    movement: game.mapMovement!,
    bar: game.actionBar!,
    tasks,
    applied,
    flush,
  }
}

describe('placeable map objects', () => {
  it('reveals the tile behind a door on opening and remembers it when the door closes', async () => {
    const candidate = structuredClone(map)
    candidate.sightRadius = 2
    const door = candidate.objects![0]!
    door.blocksSight = true
    door.states = [{ id: 'open', when: { path: ['read'], value: true }, blocksSight: false }]
    const actions = structuredClone(rules)
    actions.actions.close = [
      { when: [], effects: [{ type: 'set-state', path: ['read'], value: false }] },
    ]
    const { game, scene, movement, flush } = await setup(candidate, actions)
    const world = movement.getMap(scene, 'map')!
    expect(movement.tileVisibility(world, 2, 1)).toBe('visible')
    expect(movement.tileVisibility(world, 3, 1)).toBe('unexplored')
    game.actions!.request('read', 'sign')
    flush()
    expect(movement.tileVisibility(world, 3, 1)).toBe('visible')
    game.actions!.request('close')
    flush()
    expect(movement.tileVisibility(world, 3, 1)).toBe('explored')
  })

  it('checks initial object overrides before a playthrough and live overrides during play', async () => {
    const candidate = structuredClone(map)
    candidate.objects![0]!.states = [
      { id: 'open', when: { path: ['read'], value: false }, blocking: false },
    ]
    const { data, game, movement, flush } = await setup(candidate)

    const action = {
      type: 'enter-scene' as const,
      scene: 'second',
      mapView: 'map',
      position: { x: 2, y: 1 },
    }

    expect(canEnterScene(data, action)).toBe(true)
    expect(canEnterScene(data, action, movement)).toBe(true)
    game.actions!.request('read', 'sign')
    flush()
    expect(canEnterScene(data, action, movement)).toBe(false)
    expect(canEnterScene(data, action)).toBe(true)
  })

  const statefulMap = () => {
    const candidate = structuredClone(map)
    candidate.objects![0]!.states = [
      {
        id: 'open',
        when: { path: ['read'], value: true },
        terrain: 'ground',
        label: 'Open sign',
        blocking: false,
      },
    ]

    return candidate
  }

  it.each([true, false])(
    'checks an entrance against the gate state written by the same rule (%s)',
    async (open) => {
      const changes = structuredClone(rules)
      changes.state[0]!.value = !open
      changes.actions.travel = [
        {
          when: [],
          effects: [
            { type: 'set-state', path: ['read'], value: open },
            { type: 'enter-scene', scene: 'second', mapView: 'map', position: { x: 2, y: 1 } },
          ],
        },
      ]
      const { game, movement, lifecycle, applied, flush } = await setup(statefulMap(), changes)
      game.actions!.request('travel')
      flush()
      const active = lifecycle.activeScene!
      expect(active.data.id).toBe(open ? 'second' : 'first')
      expect(applied.includes('travel')).toBe(open)
      expect(movement.getPosition(active, 'map')).toMatchObject(
        open ? { x: 2, y: 1 } : { x: 1, y: 1 },
      )
      expect(game.bindings!.read({ source: 'game.state', path: ['read'] })).toMatchObject({
        value: true,
      })
    },
  )

  it('updates appearance, collision and entrances from authored state while preserving the interaction target', async () => {
    const { scene, objects, movement, lifecycle, flush } = await setup(statefulMap())
    const target = objects.getTarget(scene, 'map', 'sign')!
    expect(objects.getAppearance(scene, 'map', 'sign')).toBe(target)
    expect(movement.canMove(scene, 'map', 'east')).toBe(false)
    expect(() =>
      lifecycle.enterScene('second', { mapView: 'map', position: { x: 2, y: 1 } }),
    ).toThrow('Invalid destination')
    let updates = 0
    const unsubscribe = objects.subscribeChanges(() => updates++)
    objects.interact(scene, 'map', 'sign')
    flush()
    expect(updates).toBeGreaterThan(0)
    expect(objects.getAppearance(scene, 'map', 'sign')).toMatchObject({
      terrain: 'ground',
      label: 'Open sign',
      blocking: false,
    })
    expect(objects.getTarget(scene, 'map', 'sign')).toBe(target)
    expect(target.label).toBe('Signpost')
    expect(movement.canMove(scene, 'map', 'east')).toBe(true)
    expect(objects.interact(scene, 'map', 'sign')).toBe(true)
    flush()
    lifecycle.enterScene('second', { mapView: 'map', position: { x: 2, y: 1 } })
    expect(movement.getPosition(lifecycle.activeScene!, 'map')).toEqual({ x: 2, y: 1 })
    unsubscribe()
  })

  it('uses only the first matching state and inherits unspecified overrides from the base object', () => {
    const object = statefulMap().objects![0]!
    object.states!.unshift({
      id: 'label-only',
      when: { path: ['read'], value: true },
      label: 'First match',
    })
    expect(resolveMapObject(object, () => true)).toMatchObject({
      label: 'First match',
      terrain: 'wall',
      blocking: undefined,
    })
    expect(resolveMapObject(object, () => undefined)).toBe(object)
    expect(resolveMapObject(object, () => false)).toBe(object)
    expect(resolveMapObject(object)).toBe(object)
  })

  it('hides collected objects from explicit and automatic targets, drops queued repeats and removes blocking', async () => {
    const candidate = structuredClone(map)
    candidate.objects![0]!.states = [
      { id: 'collected', when: { path: ['read'], value: true }, visible: false },
    ]
    const { scene, objects, movement, bar, applied, flush, lifecycle } = await setup(candidate)
    expect(objects.getAppearance(scene, 'map', 'sign')?.visible).toBeUndefined()
    expect(movement.canMove(scene, 'map', 'east')).toBe(false)
    expect(objects.interact(scene, 'map', 'sign')).toBe(true)
    expect(objects.interact(scene, 'map', 'sign')).toBe(true)
    flush()
    expect(applied).toEqual(['read'])
    expect(objects.getAppearance(scene, 'map', 'sign')).toMatchObject({
      visible: false,
      terrain: 'wall',
    })
    expect(objects.getTarget(scene, 'map')).toBeUndefined()
    expect(objects.getTarget(scene, 'map', 'sign')).toBeUndefined()
    expect(objects.interact(scene, 'map', 'sign')).toBe(false)
    expect(bar.isEnabled(scene, 'actions', '1')).toBe(false)
    expect(bar.isEnabled(scene, 'actions', '2')).toBe(false)
    expect(movement.canMove(scene, 'map', 'east')).toBe(true)
    lifecycle.enterScene('second', { mapView: 'map', position: { x: 2, y: 1 } })
    expect(movement.getPosition(lifecycle.activeScene!, 'map')).toEqual({ x: 2, y: 1 })
  })

  it('ignores hidden neighbors when automatically targeting and supports revealing initially hidden objects', async () => {
    const candidate = structuredClone(map)
    candidate.objects!.push({
      id: 'north',
      label: 'Hidden neighbor',
      x: 1,
      y: 0,
      terrain: 'wall',
      action: 'travel',
      visible: false,
      states: [{ id: 'reveal', when: { path: ['read'], value: true }, visible: true }],
    })
    expect(getMapMovementCostMs(candidate, { x: 1, y: 0 })).toBe(0)
    const { scene, objects, movement, flush } = await setup(candidate)
    expect(objects.getTarget(scene, 'map')?.id).toBe('sign')
    expect(objects.interact(scene, 'map', 'north')).toBe(false)
    expect(movement.canMove(scene, 'map', 'north')).toBe(true)
    objects.interact(scene, 'map')
    flush()
    expect(objects.getAppearance(scene, 'map', 'north')?.visible).toBe(true)
    expect(objects.getTarget(scene, 'map')).toBeUndefined()
    expect(objects.getTarget(scene, 'map', 'north')?.id).toBe('north')
    expect(movement.canMove(scene, 'map', 'north')).toBe(false)
    candidate.tiles[0]![1] = 'wall'
    expect(getMapMovementCostMs(candidate, { x: 1, y: 0 })).toBeUndefined()
  })

  it('inherits base visibility and uses only the first matching visibility override, including false-valued flags', () => {
    const object = {
      ...map.objects![0]!,
      visible: false,
      states: [
        { id: 'first', when: { path: ['read'], value: false }, label: 'Still hidden' },
        { id: 'second', when: { path: ['read'], value: false }, visible: true },
      ],
    }

    expect(mapDefinitionSchema.safeParse({ ...map, objects: [object] }).success).toBe(true)
    expect(resolveMapObject(object, () => false)).toMatchObject({
      visible: false,
      label: 'Still hidden',
    })
    object.states.reverse()
    expect(resolveMapObject(object, () => false).visible).toBe(true)
    expect(resolveMapObject(object, () => undefined).visible).toBe(false)
  })

  it.each(['blocking', 'visibility'])(
    'cancels arrival onto a newly blocked tile via %s, without firing its entry trigger, and lets an occupant leave',
    async (mode) => {
      const candidate = statefulMap()

      if (mode === 'visibility') {
        delete candidate.objects![0]!.states![0]!.blocking
        candidate.objects![0]!.states![0]!.visible = false
      }

      candidate.tiles[1]![2] = 'road'
      candidate.entryTriggers = [{ id: 'entry', x: 2, y: 1, action: 'travel' }]
      const authoredRules = structuredClone(rules)
      authoredRules.actions.close = [
        { when: [], effects: [{ type: 'set-state', path: ['read'], value: false }] },
      ]

      const { scene, objects, movement, game, tasks, flush, lifecycle, applied } = await setup(
        candidate,
        authoredRules,
      )

      objects.interact(scene, 'map', 'sign')
      flush()
      expect(movement.move(scene, 'map', 'east')).toBe(true)
      game.actions!.request('close')
      flush()
      tasks[0]!()
      flush()
      expect(movement.getPosition(scene, 'map')).toEqual({ x: 1, y: 1 })
      expect(movement.isMoving(scene, 'map')).toBe(false)
      expect(game.actions!.progression).toEqual({ turn: 0, worldTimeMs: 0 })
      expect(lifecycle.activeScene).toBe(scene)
      expect(applied).not.toContain('travel')
      objects.interact(scene, 'map', 'sign')
      flush()
      movement.place(scene, 'map', { x: 2, y: 1 })
      game.actions!.request('close')
      flush()
      expect(movement.getPosition(scene, 'map')).toEqual({ x: 2, y: 1 })
      expect(movement.move(scene, 'map', 'west')).toBe(true)
      expect(movement.getPosition(scene, 'map')).toEqual({ x: 1, y: 1 })
      expect(game.actions!.progression).toEqual({ turn: 1, worldTimeMs: 0 })
    },
  )

  it('runs the authored action with its object ID from a cardinally adjacent tile', async () => {
    const { scene, objects, applied, flush, game, movement } = await setup()
    expect(objects.interact(scene, 'map')).toBe(true)
    flush()
    expect(applied).toEqual(['read'])
    expect(game.state).toEqual(new Map([['read', true]]))
    expect(movement.canMove(scene, 'map', 'east')).toBe(false)
    expect(objects.getTarget(scene, 'other-map', 'sign')).toBeUndefined()
  })

  it('routes mapped Interact keys and specific action-bar targets through the same adjacency checks', async () => {
    const { engine, scene, bar, movement, applied, flush } = await setup()
    expect(bar.isEnabled(scene, 'actions', '1')).toBe(true)
    engine.input!.pressKey('KeyE')
    engine.input!.releaseKey('KeyE')
    flush()
    bar.activate(scene, 'actions', '2')
    flush()
    expect(applied).toEqual(['read', 'read'])
    movement.place(scene, 'map', { x: 0, y: 0 })
    expect(bar.isEnabled(scene, 'actions', '1')).toBe(false)
    bar.activate(scene, 'actions', '2')
    flush()
    expect(applied).toEqual(['read', 'read'])
  })

  it('rejects diagonal, distant, same-tile, stale-scene and invalid-view targets', async () => {
    const { lifecycle, scene, objects, movement, applied, flush } = await setup()
    movement.place(scene, 'map', { x: 1, y: 0 })
    expect(objects.interact(scene, 'map', 'sign')).toBe(false)
    movement.place(scene, 'map', { x: 1, y: 3 })
    expect(objects.interact(scene, 'map', 'rug')).toBe(false)
    expect(objects.interact(scene, 'map', 'chest')).toBe(false)
    expect(objects.interact(scene, 'missing', 'sign')).toBe(false)
    lifecycle.enterScene('second')
    expect(objects.interact(scene, 'map', 'sign')).toBe(false)
    flush()
    expect(applied).toEqual([])
  })

  it('disables interaction during a timed step and drops actions queued before walking away', async () => {
    const { scene, objects, movement, tasks, applied, flush } = await setup()
    expect(objects.interact(scene, 'map', 'sign')).toBe(true)
    movement.move(scene, 'map', 'south')
    expect(objects.interact(scene, 'map', 'sign')).toBe(false)
    flush()
    expect(applied).toEqual([])
    tasks[0]!()
    flush()
    expect(objects.interact(scene, 'map', 'sign')).toBe(false)
  })

  it('does not deliver old interactions after leaving and returning to a scene or ending a game', async () => {
    const { lifecycle, scene, objects, applied, flush } = await setup()
    objects.interact(scene, 'map', 'sign')
    lifecycle.enterScene('second')
    lifecycle.enterScene('first')
    flush()
    expect(applied).toEqual([])
    objects.interact(lifecycle.activeScene!, 'map', 'sign')
    lifecycle.startGame()
    lifecycle.enterScene('first')
    flush()
    expect(applied).toEqual([])
    expect(objects.interact(lifecycle.activeScene!, 'map', 'sign')).toBe(false)
  })

  it('requires an explicit choice when multiple objects are adjacent', async () => {
    const candidate = structuredClone(map)
    candidate.objects!.push({
      id: 'north',
      label: 'North sign',
      x: 1,
      y: 0,
      terrain: 'ground',
      action: 'travel',
    })
    const { scene, objects, bar, applied, flush } = await setup(candidate)
    expect(objects.getTarget(scene, 'map')).toBeUndefined()
    expect(bar.isEnabled(scene, 'actions', '1')).toBe(false)
    expect(objects.interact(scene, 'map', 'sign')).toBe(true)
    flush()
    expect(applied).toEqual(['read'])
  })

  it('captures the original keyboard target rather than retargeting before queued delivery', async () => {
    const { engine, scene, lifecycle, movement, applied, flush } = await setup()
    engine.input!.pressKey('KeyE')
    engine.input!.releaseKey('KeyE')
    movement.place(scene, 'map', { x: 3, y: 3 })
    flush()
    expect(applied).toEqual([])
    expect(lifecycle.activeScene).toBe(scene)
  })

  it('allows passable object tiles while keeping blocking objects unavailable as entrances', async () => {
    expect(getMapMovementCostMs(map, { x: 1, y: 3 })).toBe(0)
    expect(getMapMovementCostMs(map, { x: 2, y: 1 })).toBeUndefined()
    const { lifecycle, scene } = await setup()
    expect(() =>
      lifecycle.enterScene('second', { mapView: 'map', position: { x: 2, y: 1 } }),
    ).toThrow('Invalid destination map position')
    expect(lifecycle.activeScene).toBe(scene)
  })
})

describe('map object patrol validation', () => {
  it('keeps the destination active when a queued action changes scenes before a pause', async () => {
    const { game, lifecycle } = await setup()
    game.actions!.request('travel')
    lifecycle.openMenu!('pause')
    expect(lifecycle.activeScene?.data.id).toBe('second')
    expect(lifecycle.suspendedScene).toBeUndefined()
  })

  it.each([undefined, 5])(
    'saves a first sighting exactly once when paused immediately after the patrol moves away (sight radius %s)',
    async (sightRadius) => {
      const candidate = structuredClone(map)

      if (sightRadius) candidate.sightRadius = sightRadius
      const wagon = candidate.objects![0]!
      candidate.objects = [wagon]
      Object.assign(wagon, { x: 4, y: 2 })
      wagon.patrol = {
        mode: 'reverse',
        trigger: { type: 'player-step' },
        route: [
          { x: 4, y: 2 },
          { x: 4, y: 3 },
        ],
        firstSighting: { radius: 3, action: 'read' },
      }
      let saved: string | undefined

      const { scene, movement, objects, applied, flush, lifecycle, engine } = await setup(
        candidate,
        rules,
        {
          read: () => saved,
          write: (_id, value) => {
            saved = value
          },
        },
      )

      expect(applied).toEqual([])
      expect(movement.move(scene, 'map', 'east')).toBe(true)
      expect(objects.getAppearance(scene, 'map', wagon.id)).toMatchObject({ x: 4, y: 3 })
      lifecycle.openMenu!('pause')
      expect(lifecycle.suspendedScene).toBe(scene)
      expect(engine.saves!.save()).toBe(true)
      expect(engine.saves!.load()).toBe(true)
      flush()
      expect(
        lifecycle.currentGame!.bindings!.read({ source: 'game.state', path: ['read'] }),
      ).toMatchObject({ value: true })
      expect(lifecycle.currentGame!.mapMovement!.move(lifecycle.activeScene!, 'map', 'east')).toBe(
        true,
      )
      flush()
      expect(applied).toEqual(['read'])
    },
  )

  it('remembers the first sighting across reloads, retreats and later crossings independently of the guard', async () => {
    const candidate = structuredClone(map)
    candidate.width = 10
    candidate.tiles = candidate.tiles.map(() => Array<string>(10).fill('ground'))
    const wagon = candidate.objects![0]!
    const guard = candidate.objects![1]!
    wagon.x = 9
    wagon.patrol = {
      mode: 'one-way',
      trigger: { type: 'player-turn', intervalTurns: 2 },
      route: [9, 8, 7, 6].map((x) => ({ x, y: 1 })),
      returnDelayMs: 100,
      firstSighting: { radius: 5, action: 'sight' },
      approach: { guard: guard.id, radius: 3, onWarnedApproach: 'travel' },
    }
    let saved: string | undefined
    let time = 0

    const { engine, lifecycle, tasks, flush } = await setup(
      candidate,
      {
        ...rules,
        log: { path: ['history'], capacity: 10, initial: [] },
        actions: {
          ...rules.actions,
          sight: [
            {
              when: [{ type: 'payload-is-target', target: wagon.id }],
              effects: [{ type: 'append-log', text: 'The wagon appears.' }],
            },
          ],
        },
      },
      {
        read: () => saved,
        write: (_id, value) => {
          saved = value
        },
      },
      () => time,
    )

    const game = () => lifecycle.currentGame!
    const scene = () => lifecycle.activeScene!
    const log = () => game().bindings!.read({ source: 'game.state', path: ['history'] })
    const appearance = (id: string) => game().mapObjects!.getAppearance(scene(), 'map', id)!

    const step = (direction: MapDirection) => {
      expect(game().mapMovement!.move(scene(), 'map', direction)).toBe(true)
      flush()
    }

    const reload = () => {
      expect(engine.saves!.save()).toBe(true)
      expect(engine.saves!.load()).toBe(true)
      flush()
    }

    step('east')
    reload()
    expect(log()).toMatchObject({ value: '' })
    step('east')
    // The player arrives six tiles away, then the wagon advances into sight.
    expect(appearance(wagon.id)).toMatchObject({ x: 8, y: 1 })
    expect(game().mapMovement!.getPosition(scene(), 'map')).toEqual({ x: 3, y: 1 })
    expect(log()).toMatchObject({ value: 'The wagon appears.' })
    expect(appearance(guard.id).visible).toBe(false)
    reload()
    step('east')
    expect(appearance(guard.id).visible).toBe(false)
    step('east')
    expect(appearance(guard.id).visible).not.toBe(false)

    for (const direction of ['west', 'west', 'west', 'west', 'north', 'south'] as const)
      step(direction)
    expect(appearance(wagon.id).visible).toBe(false)
    expect(appearance(guard.id).visible).toBe(false)
    reload()
    time += 100
    tasks.at(-1)!()
    expect(appearance(wagon.id)).toMatchObject({ x: 9, y: 1 })
    expect(appearance(wagon.id).visible).not.toBe(false)

    for (let i = 0; i < 4; i++) step('east')
    expect(appearance(guard.id).visible).not.toBe(false)
    expect(log()).toMatchObject({ value: 'The wagon appears.' })
  })

  it('uses the wagon tile at departure for a delayed step and retains a fired warning until the guard leaves', async () => {
    const candidate = structuredClone(map)
    const [wagon, guard] = candidate.objects!
    Object.assign(wagon!, { x: 4, y: 0 })
    wagon!.patrol = {
      mode: 'one-way',
      trigger: { type: 'player-step' },
      route: [
        { x: 4, y: 0 },
        { x: 4, y: 1 },
        { x: 4, y: 2 },
        { x: 3, y: 2 },
        { x: 2, y: 2 },
        { x: 1, y: 2 },
        { x: 1, y: 3 },
      ],
      approach: { guard: guard!.id, radius: 2, onWarnedApproach: 'stop' },
    }
    let saved: string | undefined

    const { engine, lifecycle, movement, scene, tasks, applied, flush } = await setup(
      candidate,
      {
        ...rules,
        actions: {
          ...rules.actions,
          warn: [{ when: [], effects: [{ type: 'warn-patrol', map: 'world', patrol: wagon!.id }] }],
          stop: [{ when: [], effects: [] }],
        },
      },
      {
        read: () => saved,
        write: (_id, text) => {
          saved = text
        },
      },
    )

    expect(movement.move(scene, 'map', 'south')).toBe(true)
    const arrive = tasks.at(-1)!

    for (const direction of ['south', 'south', 'west', 'west'] as const)
      movement.prepareObjectStep('world', wagon!.id, direction)!.commit()

    lifecycle.currentGame!.actions!.request('warn')
    flush()
    expect(movement.getPosition(scene, 'map')).toEqual({ x: 1, y: 1 })
    expect(applied).toEqual(['warn'])
    arrive()
    flush()
    expect(movement.getPosition(scene, 'map')).toEqual({ x: 1, y: 2 })
    expect(applied).toEqual(['warn'])

    // Repeat the same two steps immediately before and after restoring the fired encounter.
    const approach = () => {
      const current = lifecycle.currentGame!.mapMovement!
      expect(current.move(lifecycle.activeScene!, 'map', 'west')).toBe(true)
      expect(current.move(lifecycle.activeScene!, 'map', 'east')).toBe(true)
      tasks.at(-1)!()
      flush()
    }

    approach()
    expect(applied).toEqual(['warn', 'stop'])
    expect(engine.saves!.save()).toBe(true)
    expect(engine.saves!.load()).toBe(true)
    lifecycle.currentGame!.actions!.request('warn')
    flush()
    approach()
    expect(applied).toEqual(['warn', 'stop', 'warn'])

    const current = lifecycle.currentGame!.mapMovement!
    expect(current.move(lifecycle.activeScene!, 'map', 'west')).toBe(true)
    expect(current.move(lifecycle.activeScene!, 'map', 'south')).toBe(true)
    expect(engine.saves!.save()).toBe(true)
    const state = JSON.parse(saved!).mapObjectPositions.world[wagon!.id]
    expect(state.position).toEqual({ x: 1, y: 2 })
    expect(state.warning).toBeUndefined()
  })

  it('deploys the guard again after retreat and requires a fresh warning on the second visit', async () => {
    const candidate = structuredClone(map)
    const wagon = candidate.objects![0]!
    const guard = candidate.objects![1]!
    Object.assign(wagon, { x: 4, y: 2 })
    guard.action = 'warn'
    wagon.patrol = {
      mode: 'one-way',
      trigger: { type: 'player-turn', intervalTurns: 2 },
      route: [
        { x: 4, y: 2 },
        { x: 4, y: 3 },
        { x: 3, y: 3 },
      ],
      approach: { guard: guard.id, radius: 2, onWarnedApproach: 'stop' },
    }
    let saved: string | undefined

    const { engine, lifecycle, applied, flush } = await setup(
      candidate,
      {
        ...rules,
        actions: {
          ...rules.actions,
          warn: [{ when: [], effects: [{ type: 'warn-patrol', map: 'world', patrol: wagon.id }] }],
          stop: [{ when: [], effects: [] }],
        },
      },
      {
        read: () => saved,
        write: (_id, text) => {
          saved = text
        },
      },
    )

    const game = () => lifecycle.currentGame!
    const scene = () => lifecycle.activeScene!
    const appearance = (id: string) => game().mapObjects!.getAppearance(scene(), 'map', id)

    const step = (direction: MapDirection) => {
      expect(game().mapMovement!.move(scene(), 'map', direction)).toBe(true)
      flush()
    }

    const talk = () => {
      expect(game().mapObjects!.interact(scene(), 'map', guard.id)).toBe(true)
      flush()
    }

    step('east')
    step('east')
    talk()
    step('west')
    expect(appearance(guard.id)?.visible).toBe(false)
    expect(appearance(wagon.id)).toMatchObject({ x: 4, y: 3 })
    expect(engine.saves!.save()).toBe(true)
    expect(engine.saves!.load()).toBe(true)
    step('east')
    step('south')
    expect(game().mapObjects!.getTarget(scene(), 'map', guard.id)).toMatchObject({ x: 4, y: 2 })
    step('south')
    step('north')
    expect(applied).toEqual(['warn'])
    talk()
    expect(engine.saves!.save()).toBe(true)
    expect(engine.saves!.load()).toBe(true)
    step('south')
    step('north')
    step('south')
    expect(applied).toEqual(['warn', 'warn', 'stop'])
  })

  it.each(['walking', 'following'])(
    'fires the armed patrol warning when %s closer',
    async (mode) => {
      const candidate = structuredClone(map)
      const [wagon, guard, guide] = candidate.objects!
      Object.assign(wagon!, { x: 3, y: 2 })
      wagon!.patrol = {
        mode: 'one-way',
        trigger: { type: 'player-step' },
        route: [
          { x: 3, y: 2 },
          { x: 4, y: 2 },
        ],
        approach: { guard: guard!.id, radius: 3, onWarnedApproach: 'stop' },
      }
      Object.assign(guide!, { x: 1, y: 2 })

      const { movement, scene, game, tasks, applied, flush } = await setup(candidate, {
        ...rules,
        actions: {
          ...rules.actions,
          warn: [{ when: [], effects: [{ type: 'warn-patrol', map: 'world', patrol: wagon!.id }] }],
          stop: [{ when: [{ type: 'payload-is-target', target: wagon!.id }], effects: [] }],
          attach: [
            { when: [], effects: [{ type: 'leash-player', map: 'world', object: guide!.id }] },
          ],
        },
      })

      game.actions!.request('warn')
      flush()

      if (mode === 'walking') {
        expect(movement.move(scene, 'map', 'south')).toBe(true)
        tasks.at(-1)!()
      } else {
        game.actions!.request('attach')
        flush()
        movement.prepareObjectStep('world', guide!.id, 'south')!.commit()
      }

      flush()
      expect(movement.getPosition(scene, 'map')).toEqual({ x: 1, y: 2 })
      expect(applied.filter((action) => action === 'stop')).toHaveLength(1)
    },
  )

  const spawn = { x: 2, y: 1 }
  const east = { x: 3, y: 1 }

  it.each([false, true])(
    'round-trips an object moved by a rule off its authored position (patrol %s)',
    async (patrol) => {
      const candidate = structuredClone(map)

      if (patrol)
        candidate.objects![0]!.patrol = {
          mode: 'reverse',
          route: [spawn, { x: 2, y: 2 }],
          trigger: { type: 'player-turn' },
        }
      const actions = structuredClone(rules)
      actions.actions.shift = [
        {
          when: [],
          effects: [{ type: 'move-map-object', map: 'world', object: 'sign', direction: 'east' }],
        },
      ]
      let saved: string | undefined

      const { game, engine, lifecycle, flush } = await setup(candidate, actions, {
        read: () => saved,
        write: (_id, text) => {
          saved = text
        },
      })

      game.actions!.request('shift')
      flush()

      const position = () =>
        lifecycle.currentGame!.mapObjects!.getAppearance(lifecycle.activeScene!, 'map', 'sign')

      expect(position()).toMatchObject(east)
      expect(engine.saves!.save()).toBe(true)
      expect(engine.saves!.load()).toBe(true)
      expect(position()).toMatchObject(east)
    },
  )

  it('cancels a pending player step, follows scripted steps into entry triggers, and releases when the leader hides', async () => {
    const candidate = structuredClone(map)
    candidate.objects![0]!.states = [
      { id: 'hidden', when: { path: ['read'], value: true }, visible: false },
    ]
    candidate.entryTriggers = [{ ...spawn, id: 'arrival', action: 'arrive' }]
    const actions = structuredClone(rules)
    actions.actions.attach = [
      { when: [], effects: [{ type: 'leash-player', map: 'world', object: 'sign' }] },
    ]
    actions.actions.shift = [
      {
        when: [],
        effects: [{ type: 'move-map-object', map: 'world', object: 'sign', direction: 'east' }],
      },
    ]
    actions.actions.arrive = [
      { when: [], effects: [{ type: 'set-state', path: ['read'], value: true }] },
    ]
    const { game, movement, scene, flush, tasks, applied } = await setup(candidate, actions)
    expect(movement.move(scene, 'map', 'south')).toBe(true)
    game.actions!.request('attach')
    flush()
    expect(movement.isMoving(scene, 'map')).toBe(false)
    expect(movement.move(scene, 'map', 'north')).toBe(false)
    expect(movement.leashTarget(scene, 'other-map')).toBeUndefined()
    tasks[0]!()
    expect(movement.getPosition(scene, 'map')).toEqual({ x: 1, y: 1 })
    game.actions!.request('shift')
    flush()
    expect(applied).toEqual(['attach', 'shift', 'arrive'])
    expect(movement.getPosition(scene, 'map')).toEqual(spawn)
    expect(movement.getPosition(scene, 'other-map')).toEqual({ x: 0, y: 0 })
    expect(movement.leashTarget(scene, 'map')).toBeUndefined()
    expect(movement.move(scene, 'map', 'north')).toBe(true)
  })

  it.each(['player-step', 'player-turn'] as const)(
    'keeps a leashed %s patrol together when blocked and releases on departure',
    async (type) => {
      const candidate = structuredClone(map)
      candidate.objects![0]!.patrol = { mode: 'one-way', trigger: { type }, route: [spawn, east] }

      const { game, movement, scene, flush } = await setup(candidate, {
        ...rules,
        actions: {
          ...rules.actions,
          attach: [{ when: [], effects: [{ type: 'leash-player', map: 'world', object: 'sign' }] }],
          wait: [{ when: [], effects: [], spendsPlayerTurn: true }],
        },
      })

      movement.place(scene, 'other-map', east)
      game.actions!.request('attach')
      flush()
      // Both views are adjacent. The action must not choose a player arbitrarily.
      expect(movement.leashTarget(scene, 'map')).toBeUndefined()
      movement.place(scene, 'other-map', { x: 0, y: 0 })
      game.actions!.request('attach')
      flush()
      expect(movement.leashTarget(scene, 'map')?.id).toBe('sign')
      movement.place(scene, 'other-map', east)
      game.actions!.request('wait')
      flush()
      expect(movement.getPosition(scene, 'map')).toEqual({ x: 1, y: 1 })
      movement.place(scene, 'other-map', { x: 0, y: 0 })
      game.actions!.request('wait')
      flush()
      expect(movement.getPosition(scene, 'map')).toEqual(spawn)
      expect(movement.leashTarget(scene, 'map')).toBeUndefined()
      expect(movement.canMove(scene, 'map', 'north')).toBe(true)
    },
  )

  const routeMap = (route: { x: number; y: number }[], mode = 'reverse', intervalMs = 100) => ({
    ...map,
    objects: [
      { ...map.objects![0], patrol: { route, mode, trigger: { type: 'timer', intervalMs } } },
    ],
  })

  it('requires walkable adjacent tiles, a matching spawn, a closed loop, and a positive interval', () => {
    expect(mapDefinitionSchema.safeParse(routeMap([spawn, east])).success).toBe(true)
    expect(mapDefinitionSchema.safeParse(routeMap([spawn, east], 'loop')).success).toBe(true)

    for (const invalid of [
      routeMap([east, spawn]),
      routeMap([spawn]),
      routeMap([spawn, { x: 4, y: 1 }]),
      routeMap([spawn, east, { x: 4, y: 1 }], 'loop'),
      routeMap([spawn, east], 'reverse', 0),
      routeMap([spawn, east, { x: 4, y: 1 }, { x: 5, y: 1 }]),
      {
        ...routeMap([spawn, east]),
        layers: [
          {
            id: 'rocks',
            tiles: map.tiles.map((row, y) =>
              row.map((_, x) => (x === east.x && y === east.y ? 'wall' : null)),
            ),
          },
        ],
      },
    ])
      expect(mapDefinitionSchema.safeParse(invalid).success).toBe(false)
  })

  it('validates crossing options and exclusive guard references', () => {
    const owner = map.objects![0]!
    const guard = map.objects![1]!

    const crossing: NonNullable<MapObject['patrol']> = {
      mode: 'one-way',
      route: [spawn, east],
      trigger: { type: 'player-step' },
      approach: { guard: guard.id, radius: 2 },
    }

    const parse = (options: NonNullable<MapObject['patrol']>, others: MapObject[] = [guard]) =>
      mapDefinitionSchema.safeParse({ ...map, objects: [{ ...owner, patrol: options }, ...others] })
        .success

    expect(parse(crossing)).toBe(true)
    expect(parse({ ...crossing, returnDelayMs: 100 })).toBe(true)

    for (const options of [
      { ...crossing, mode: 'loop' },
      { ...crossing, approach: undefined, mode: 'reverse', returnDelayMs: 10 },
      { ...crossing, returnDelayMs: 0 },
      { ...crossing, trigger: { type: 'player-turn', intervalTurns: 0 } },
      { ...crossing, trigger: { type: 'player-turn', intervalTurns: 1.5 } },
      { ...crossing, approach: { guard: guard.id, radius: 0 } },
      { ...crossing, approach: { guard: 'missing', radius: 2 } },
      { ...crossing, approach: { guard: owner.id, radius: 2 } },
    ] satisfies NonNullable<MapObject['patrol']>[])
      expect(parse(options)).toBe(false)
    expect(
      parse(crossing, [
        guard,
        {
          ...map.objects![2]!,
          patrol: {
            ...crossing,
            route: [
              { x: 1, y: 3 },
              { x: 2, y: 3 },
            ],
          },
        },
      ]),
    ).toBe(false)
  })

  it('keeps a one-way object off the map after a single crossing without a return delay', async () => {
    const candidate = structuredClone(map)
    candidate.objects![0]!.patrol = {
      mode: 'one-way',
      route: [spawn, east],
      trigger: { type: 'player-step' },
    }
    const { scene, movement, objects } = await setup(candidate)
    expect(movement.move(scene, 'map', 'north')).toBe(true)
    expect(objects.getAppearance(scene, 'map', 'sign')).toMatchObject({ ...east, visible: false })
    expect(movement.move(scene, 'map', 'south')).toBe(true)
    expect(movement.prepareObjectStep('world', 'sign', 'west')).toBeUndefined()
    movement.place(scene, 'map', east)
    expect(objects.getAppearance(scene, 'map', 'sign')?.visible).toBe(false)
  })

  it('advances every second player turn and resumes a partially counted interval after loading', async () => {
    const candidate = structuredClone(map)
    candidate.objects![0]!.patrol = {
      mode: 'reverse',
      route: [spawn, east],
      trigger: { type: 'player-turn', intervalTurns: 2 },
    }
    let saved: string | undefined

    const { engine, lifecycle, scene, movement, flush } = await setup(
      candidate,
      {
        ...rules,
        actions: { ...rules.actions, wait: [{ when: [], effects: [], spendsPlayerTurn: true }] },
      },
      {
        read: () => saved,
        write: (_id, text) => {
          saved = text
        },
      },
    )

    const position = () =>
      lifecycle.currentGame!.mapObjects!.getAppearance(lifecycle.activeScene!, 'map', 'sign')

    expect(movement.move(scene, 'map', 'east')).toBe(false)
    expect(movement.move(scene, 'map', 'north')).toBe(true)
    expect(position()).toMatchObject(spawn)
    expect(engine.saves!.save()).toBe(true)
    expect(engine.saves!.load()).toBe(true)

    for (const expected of [east, east, spawn]) {
      lifecycle.currentGame!.actions!.request('wait')
      flush()
      expect(position()).toMatchObject(expected)
    }
  })

  it('resolves competing patrols in map-object order and spends a turn only for a committed rule', async () => {
    const candidate = structuredClone(map)
    const [first, second] = candidate.objects!

    for (const object of [first!, second!]) {
      object.x = object === first ? 2 : 4
      object.y = 2
      object.patrol = {
        mode: 'reverse',
        route: [
          { x: object.x, y: 2 },
          { x: 3, y: 2 },
        ],
        trigger: { type: 'player-turn' },
      }
    }

    const { game, scene, objects, flush } = await setup(candidate, {
      ...rules,
      actions: {
        ...rules.actions,
        wait: [{ when: [], effects: [], spendsPlayerTurn: true }],
        blocked: [
          {
            when: [],
            spendsPlayerTurn: true,
            effects: [
              { type: 'set-state', path: ['read'], value: true },
              { type: 'move-map-object', map: 'world', object: 'chest', direction: 'east' },
            ],
          },
        ],
      },
    })

    game.actions!.request('blocked')
    flush()
    expect(game.actions!.progression.turn).toBe(0)
    expect(game.bindings!.read({ source: 'game.state', path: ['read'] })).toMatchObject({
      value: false,
    })
    game.actions!.request('wait')
    flush()
    expect(objects.getAppearance(scene, 'map', 'sign')).toMatchObject({ x: 3, y: 2 })
    expect(objects.getAppearance(scene, 'map', 'chest')).toMatchObject({ x: 4, y: 2 })
    game.actions!.request('wait')
    flush()
    expect(objects.getAppearance(scene, 'map', 'sign')).toMatchObject({ x: 2, y: 2 })
    expect(objects.getAppearance(scene, 'map', 'chest')).toMatchObject({ x: 3, y: 2 })
  })

  it('revalidates a queued interaction and uses one live position for both views and entrances', async () => {
    const entrance = { type: 'enter-scene' as const, scene: 'second', mapView: 'map' }

    const { game, scene, objects, movement, applied, flush, data, lifecycle } = await setup(map, {
      ...rules,
      actions: {
        ...rules.actions,
        shift: [
          {
            when: [],
            effects: [{ type: 'move-map-object', map: 'world', object: 'sign', direction: 'east' }],
          },
        ],
        enter: [{ when: [], effects: [{ ...entrance, position: { x: 2, y: 1 } }] }],
      },
    })

    game.actions!.request('enter')
    flush()
    expect(lifecycle.activeScene).toBe(scene)
    game.actions!.request('shift')
    expect(objects.interact(scene, 'map', 'sign')).toBe(true)
    flush()
    expect(applied).not.toContain('read')

    for (const view of ['map', 'other-map'])
      expect(objects.getAppearance(scene, view, 'sign')).toMatchObject({ x: 3, y: 1 })
    expect(canEnterScene(data, { ...entrance, position: { x: 2, y: 1 } }, movement)).toBe(true)
    expect(canEnterScene(data, { ...entrance, position: { x: 3, y: 1 } }, movement)).toBe(false)
    expect(game.actions!.progression.turn).toBe(0)
    game.actions!.request('enter')
    flush()
    expect(movement.getPosition(lifecycle.activeScene!, 'map')).toEqual({ x: 2, y: 1 })
  })
})

describe('map object validation', () => {
  it.each([['missing'], ['count']])(
    'rejects missing or nonboolean state fields in loading and editor diagnostics: %s',
    (path) => {
      const candidate = structuredClone(map)
      candidate.objects![0]!.states = [
        { id: 'open', when: { path: [path], value: true }, blocking: false },
      ]
      const authoredRules = { ...rules, state: [...rules.state, { path: ['count'], value: 0 }] }
      expect(() =>
        assembleGameData(
          manifest,
          scenes,
          input,
          undefined,
          new Map([['world', candidate]]),
          undefined,
          undefined,
          new Map([['objects', authoredRules]]),
        ),
      ).toThrow('existing boolean Rules state field')

      const view = inspectProject({
        revision: 'one',
        documents: {
          'game.json': manifest,
          'maps/world.json': candidate,
          'rules/objects.json': authoredRules,
          'input/keys.json': input,
          ...Object.fromEntries([...scenes].map(([id, value]) => [`scenes/${id}.json`, value])),
        },
      })

      expect(view.diagnostics).toContainEqual(
        expect.objectContaining({
          file: 'maps/world.json',
          message: 'Object states require an existing boolean Rules state field',
        }),
      )
    },
  )

  it('validates player spawns against initial state rather than the default appearance', () => {
    const candidate = structuredClone(map)
    candidate.objects![0]!.x = 1
    candidate.objects![0]!.states = [
      { id: 'open', when: { path: ['read'], value: true }, blocking: false },
    ]

    const assemble = (value: boolean) =>
      assembleGameData(
        manifest,
        scenes,
        input,
        undefined,
        new Map([['world', candidate]]),
        undefined,
        undefined,
        new Map([['objects', { ...rules, state: [{ path: ['read'], value }] }]]),
      )

    expect(() => assemble(true)).not.toThrow()
    expect(() => assemble(false)).toThrow('initial object state')
  })

  it('permits conditionally hidden objects on spawns while rejecting initial visibility that blocks them', () => {
    const candidate = structuredClone(map)
    candidate.objects![0]!.x = 1
    candidate.objects![0]!.states = [
      { id: 'hidden', when: { path: ['read'], value: true }, visible: false },
    ]

    const assemble = (value: boolean) =>
      assembleGameData(
        manifest,
        scenes,
        input,
        undefined,
        new Map([['world', candidate]]),
        undefined,
        undefined,
        new Map([['objects', { ...rules, state: [{ path: ['read'], value }] }]]),
      )

    expect(() => assemble(true)).not.toThrow()
    expect(() => assemble(false)).toThrow('initial object state')
  })

  it.each([
    [{ id: 'open', when: { path: ['read'], value: true } }],
    [{ id: 'open', when: { path: ['read'], value: 'true' }, blocking: false }],
    [{ id: 'hidden', when: { path: ['read'], value: true }, visible: 'false' }],
    [{ id: 'open', when: { path: ['read'], value: true }, terrain: 'missing' }],
    [
      { id: 'same', when: { path: ['read'], value: true }, blocking: false },
      { id: 'same', when: { path: ['read'], value: false }, blocking: true },
    ],
  ])('rejects malformed or duplicate object states %#', (...states) => {
    expect(
      mapDefinitionSchema.safeParse({ ...map, objects: [{ ...map.objects![0], states }] }).success,
    ).toBe(false)
  })

  it('rejects unknown explicit Interact targets and noninteractive map views', () => {
    const first = scenes.get('first')!
    const invalid = new Map(scenes)
    invalid.set(
      'first',
      sceneSchema.parse({
        ...first,
        components: first.components.map((component) =>
          component.type === 'button'
            ? { ...component, action: { type: 'interact-map', mapView: 'map', object: 'missing' } }
            : component,
        ),
      }),
    )
    expect(() =>
      assembleGameData(
        manifest,
        invalid,
        input,
        undefined,
        new Map([['world', map]]),
        undefined,
        undefined,
        new Map([['objects', rules]]),
      ),
    ).toThrow('Unknown map object: missing')
    expect(
      sceneSchema.safeParse({
        ...first,
        components: first.components.map((component) =>
          component.id === 'map' ? { ...component, interactive: false } : component,
        ),
      }).success,
    ).toBe(false)
    expect(() =>
      assembleGameData(
        manifest,
        scenes,
        input,
        undefined,
        new Map([
          [
            'world',
            {
              ...map,
              objects: [
                ...map.objects!,
                {
                  id: 'spawn',
                  label: 'Blocked spawn',
                  x: 1,
                  y: 1,
                  action: 'read',
                  terrain: 'wall',
                },
              ],
            },
          ],
        ]),
        undefined,
        undefined,
        new Map([['objects', rules]]),
      ),
    ).toThrow('blocked terrain')
  })

  it.each([
    [{ ...map.objects![0], x: 5 }],
    [{ ...map.objects![0], x: -1 }],
    [{ ...map.objects![0], y: 0.5 }],
    [{ ...map.objects![0], label: '' }],
    [{ ...map.objects![0], terrain: 'missing' }],
    [map.objects![0], { ...map.objects![0], x: 3 }],
    [map.objects![0], { ...map.objects![0], id: 'duplicate-tile' }],
  ])('rejects malformed or duplicate objects %#', (...objects) => {
    expect(mapDefinitionSchema.safeParse({ ...map, objects }).success).toBe(false)
  })

  it('rejects missing authored actions in both editor validation and runtime loading', () => {
    const candidate = { ...map, objects: [{ ...map.objects![0]!, action: 'missing' }] }
    expect(() =>
      assembleGameData(
        manifest,
        scenes,
        input,
        undefined,
        new Map([['world', candidate]]),
        undefined,
        undefined,
        new Map([['objects', rules]]),
      ),
    ).toThrow('Unknown map object action')

    const view = inspectProject({
      revision: 'one',
      documents: {
        'game.json': manifest,
        'maps/world.json': candidate,
        'rules/objects.json': rules,
        'input/keys.json': input,
        ...Object.fromEntries([...scenes].map(([id, value]) => [`scenes/${id}.json`, value])),
      },
    })

    expect(view.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: 'maps/world.json',
          message: 'Unknown map object action: missing',
        }),
      ]),
    )
  })
})
