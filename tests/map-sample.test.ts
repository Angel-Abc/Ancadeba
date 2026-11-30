import { readFile } from 'node:fs/promises'
import { describe, expect, it, onTestFinished, vi } from 'vite-plus/test'
import {
  Engine,
  GameLoader,
  type EngineMessages,
  type GameSaveStore,
  type GameRules,
} from '@ancadeba/game-runtime'
import { JsonResourceLoader, MessageBus } from '@ancadeba/utilities'

class SampleSaves implements GameSaveStore {
  readonly slots = new Map<string, string>()
  read(id: string) {
    return this.slots.get(id)
  }
  write(id: string, save: string) {
    this.slots.set(id, save)
  }
}

const playerBerries = (engine: Engine) =>
  engine.lifecycle!.currentGame!.inventory!.snapshot.filter(
    (item) =>
      item.itemType === 'berry' &&
      item.placement.type === 'carried' &&
      item.placement.owner === 'player',
  )

async function launch(store: GameSaveStore = new SampleSaves(), customRules?: GameRules) {
  let time = 0
  const tasks = new Set<{ due: number; callback: () => void }>()
  const logger = { debug: () => '', info: () => '', warn: () => '', error: () => '' }
  const applied: string[] = []
  const messages = new MessageBus<EngineMessages>()
  messages.subscribe('action.applied', ({ request }) => {
    applied.push(request.action)
  })

  const engine = new Engine(
    new GameLoader(
      new JsonResourceLoader(
        {
          readText: (path) =>
            readFile(new URL(`../sample-games/square-map/${path}`, import.meta.url), 'utf8'),
          readBytes: async (path) =>
            new Uint8Array(
              await readFile(new URL(`../sample-games/square-map/${path}`, import.meta.url)),
            ),
        },
        logger,
      ),
    ),
    { mount: () => () => {} },
    logger,
    () => messages,
    {
      saveStore: store,
      ...(customRules && { createGameRules: () => customRules }),
      clock: { now: () => time },
      scheduler: {
        schedule(callback, delay) {
          const task = { due: time + delay, callback }
          tasks.add(task)

          return () => {
            tasks.delete(task)
          }
        },
      },
    },
  )

  onTestFinished(() => engine.stop())

  const advance = (milliseconds = 0) => {
    time += milliseconds

    for (let i = 0; i < 1000; i++) {
      const task = [...tasks].find((task) => task.due <= time)

      if (!task) return
      tasks.delete(task)
      task.callback()
    }

    throw new Error('Sample messages did not settle')
  }

  await engine.start()
  advance()

  const press = (code: string) => {
    engine.input!.pressKey(code)
    engine.input!.releaseKey(code)
    advance()
  }

  const walk = (code: string) => {
    press(code)
    advance(150)
  }

  const read = (field: string) =>
    engine.lifecycle!.currentGame!.bindings!.read({ source: 'game.state', path: [field] })

  const visitVillage = () => {
    for (const code of ['KeyA', 'KeyW', 'KeyW']) walk(code)
  }

  const appearance = (id: string) =>
    engine.lifecycle!.currentGame!.mapObjects!.getAppearance(
      engine.lifecycle!.activeScene!,
      'world-map',
      id,
    )

  const place = (map: string, x: number, y: number) =>
    engine.lifecycle!.enterScene('exploration', { mapView: 'world-map', map, position: { x, y } })

  return { engine, advance, press, walk, read, visitVillage, applied, appearance, place }
}

describe('Coast Guide escort', () => {
  it('follows the guide around corners and through a reversal, resumes from a paused save, and releases in place', async () => {
    const { engine, walk, press, advance, appearance } = await launch()
    const life = engine.lifecycle!
    const view = 'world-map'
    const movement = () => life.currentGame!.mapMovement!
    const position = () => movement().getPosition(life.activeScene!, view)
    walk('KeyD')
    walk('KeyD')
    press('KeyE')
    expect(movement().leashTarget(life.activeScene!, view)?.id).toBe('coast-guide')
    expect(movement().canMove(life.activeScene!, view, 'west')).toBe(false)
    expect(movement().walkTo(life.activeScene!, view, { x: 9, y: 4 })).toBe(false)
    press('KeyA')
    advance(1200)
    expect(position()).toEqual({ x: 11, y: 5 })
    expect(appearance('coast-guide')).toMatchObject({ x: 12, y: 5 })
    advance(500)
    life.openMenu!('field-book')
    advance(6000)
    expect(engine.saves!.save()).toBe(true)
    expect(engine.saves!.load()).toBe(true)
    advance(999)
    expect(position()).toEqual({ x: 11, y: 5 })
    advance(1)
    expect(position()).toEqual({ x: 12, y: 5 })

    for (let i = 0; i < 3; i++) advance(1500)
    expect(position()).toEqual({ x: 13, y: 7 })
    expect(appearance('coast-guide')).toMatchObject({ x: 13, y: 6 })
    life.currentGame!.actionBar!.activate(life.activeScene!, 'movement-bar', '3')
    advance()
    expect(movement().leashTarget(life.activeScene!, view)).toBeUndefined()
    expect(position()).toEqual({ x: 13, y: 7 })
    advance(1500)
    expect(position()).toEqual({ x: 13, y: 7 })
    expect(movement().move(life.activeScene!, view, 'south')).toBe(true)
  })
})

describe('Pine Village supply rewards', () => {
  it('restores each source before and after its draw, independently of collection order', async () => {
    const initial = new SampleSaves()
    const setup = await launch(initial)
    setup.place('village', 4, 4)
    setup.press('KeyE')
    setup.place('village', 7, 4)
    setup.press('KeyE')
    expect(setup.engine.lifecycle!.currentGame!.quests!.snapshot('ranger-berries')?.status).toBe(
      'ready',
    )
    expect(setup.engine.saves!.save()).toBe(true)
    setup.engine.stop()

    type Source = 'chest' | 'ranger'

    const play = async (order: Source[]) => {
      const store = new SampleSaves()
      store.write('square-map', initial.read('square-map')!)
      let run = await launch(store)
      expect(run.engine.saves!.load()).toBe(true)
      const game = () => run.engine.lifecycle!.currentGame!

      const awarded = () =>
        game().inventory!.snapshot.filter(({ id }) => id.startsWith('loot-draw-'))

      const grants = new Map<Source, ReturnType<typeof awarded>>()

      for (const source of order) {
        run.place('village', source === 'chest' ? 2 : 7, 4)
        const before = awarded()
        const lootState = game().loot!.save()

        // A rejected creation or hand-in must leave the draw, payment and quest eligible for retry.
        const blocked = vi
          .spyOn(game().inventory!, source === 'chest' ? 'prepareCreate' : 'prepareTransaction')
          .mockReturnValue(undefined)

        run.press('KeyE')
        expect(awarded()).toEqual(before)
        expect(game().loot!.save()).toEqual(lootState)

        if (source === 'chest') expect(run.read('coins')).toMatchObject({ value: 0 })
        else expect(playerBerries(run.engine)).toHaveLength(4)
        blocked.mockRestore()
        run.press('KeyE')
        const items = awarded().filter((item) => !before.some((old) => old.id === item.id))
        const type = items[0]?.itemType
        expect(['trail-biscuit', 'beeswax-candle', 'fox-charm']).toContain(type)
        expect(items).toHaveLength(type === 'trail-biscuit' ? 2 : 1)
        expect(
          items.every(
            (item) =>
              item.itemType === type &&
              item.placement.type === 'carried' &&
              item.placement.owner === 'player',
          ),
        ).toBe(true)
        grants.set(source, items)

        const after = awarded()
        const savedDraws = game().loot!.save()
        expect(run.engine.saves!.save()).toBe(true)
        run.engine.stop()
        run = await launch(store)
        expect(run.engine.saves!.load()).toBe(true)
        run.press('KeyE')
        expect(awarded()).toEqual(after)
        expect(game().loot!.save()).toEqual(savedDraws)
      }

      expect(run.read('coins')).toMatchObject({ value: 25 })
      expect(playerBerries(run.engine).map((item) => item.id)).toEqual(['berry-4'])
      expect(game().quests!.snapshot('ranger-berries')?.status).toBe('completed')
      expect(Object.values(game().loot!.save().counts)).toEqual([1, 1])
      run.engine.stop()

      return grants
    }

    const chestFirst = await play(['chest', 'ranger'])
    const rangerFirst = await play(['ranger', 'chest'])
    expect(rangerFirst.get('chest')).toEqual(chestFirst.get('chest'))
    expect(rangerFirst.get('ranger')).toEqual(chestFirst.get('ranger'))
  })
})

describe('Pine Village morning market', () => {
  it('opens from the Coast Road every third morning and trades only during market hours', async () => {
    const store = new SampleSaves()
    let run = await launch(store)

    const rest = () => {
      const life = run.engine.lifecycle!
      life.currentGame!.actionBar!.activate(life.activeScene!, 'movement-bar', '11')
      run.advance()
    }

    const clock = (time: string) => expect(run.read('villageClock')).toMatchObject({ value: time })
    clock('Day 1 · 06:00')
    run.place('village', 2, 4)
    run.press('KeyE')
    run.place('village', 1, 6)
    run.press('KeyE')
    expect(run.read('interactionMessage')).toMatchObject({
      value: expect.stringContaining('closed'),
    })
    expect(run.read('coins')).toMatchObject({ value: 25 })
    run.place('coast', 9, 4)

    for (let i = 0; i < 8; i++) rest()
    clock('Day 3 · 06:00')
    expect(run.applied.filter((action) => action === 'open-market')).toHaveLength(1)
    run.place('village', 1, 6)
    expect(run.appearance('market-stall')?.label).toContain('5 coins')
    run.press('KeyE')
    expect(run.read('coins')).toMatchObject({ value: 20 })
    expect(run.engine.saves!.save()).toBe(true)
    run.engine.stop()
    run = await launch(store)
    expect(run.engine.saves!.load()).toBe(true)
    run.press('KeyE')
    expect(run.read('interactionMessage')).toMatchObject({
      value: expect.stringContaining('recognizes'),
    })
    expect(run.read('coins')).toMatchObject({ value: 20 })
    rest()
    clock('Day 3 · 12:00')
    run.press('KeyE')
    expect(run.read('interactionMessage')).toMatchObject({
      value: expect.stringContaining('closed'),
    })
    run.place('coast', 9, 4)

    for (let i = 0; i < 10; i++) {
      rest()
      expect(run.read('marketOpen')).toMatchObject({ value: false })
    }

    rest()
    clock('Day 6 · 06:00')
    run.place('village', 1, 6)
    expect(run.appearance('market-stall')?.label).toContain('5 coins')
    expect(
      run.applied.filter((action) => ['open-market', 'close-market'].includes(action)),
    ).toEqual(['close-market', 'open-market'])
  })
})

describe('Square Map destination walking', () => {
  const view = 'world-map'
  const gate = { x: 8, y: 2 }

  it('previews the gate without advancing play and arrives with the same progression and events as manual steps', async () => {
    const auto = await launch()
    const manual = await launch()
    const lifecycle = auto.engine.lifecycle!
    const scene = lifecycle.activeScene!
    const game = lifecycle.currentGame!
    const movement = game.mapMovement!
    const distances = movement.distanceMap(scene, view)!
    expect(distances.distanceTo(gate)).toEqual({ timeMs: 450, steps: 3 })
    expect(distances.routeTo(gate)).toEqual([{ x: 8, y: 4 }, { x: 8, y: 3 }, gate])
    expect(movement.distanceMap(scene, view)).toBe(distances)
    expect(movement.getPosition(scene, view)).toEqual({ x: 9, y: 4 })
    expect(movement.walkTo(scene, view, gate)).toBe(true)
    auto.advance(149)
    expect(movement.getPosition(scene, view)).toEqual({ x: 9, y: 4 })
    auto.advance(1)
    expect(movement.getPosition(scene, view)).toEqual({ x: 8, y: 4 })
    auto.advance(150)
    auto.advance(150)
    manual.visitVillage()
    expect(movement.playerMap).toBe('village')
    expect(movement.getPosition(lifecycle.activeScene!, view)).toEqual({ x: 1, y: 4 })
    expect(movement.walkingTo(lifecycle.activeScene!, view)).toBeUndefined()
    expect(game.actions!.progression).toEqual(
      manual.engine.lifecycle!.currentGame!.actions!.progression,
    )
    expect(auto.applied).toEqual(manual.applied)
  })

  it('stops and accepts a manual direction without charging or restoring an unfinished step', async () => {
    const { engine, advance, press } = await launch()
    const life = engine.lifecycle!
    const scene = life.activeScene!
    const game = life.currentGame!
    const movement = game.mapMovement!
    movement.walkTo(scene, view, gate)
    advance(150)
    advance(75)
    movement.stopWalking(scene, view)
    advance(500)
    expect(movement.getPosition(scene, view)).toEqual({ x: 8, y: 4 })
    expect(game.actions!.progression).toMatchObject({ turn: 1, worldTimeMs: 150 })
    expect(engine.saves!.save()).toBe(true)
    movement.walkTo(scene, view, gate)
    press('KeyD')
    advance(150)
    expect(movement.getPosition(scene, view)).toEqual({ x: 9, y: 4 })
    expect(game.actions!.progression).toMatchObject({ turn: 2, worldTimeMs: 300 })
    movement.walkTo(scene, view, gate)
    expect(engine.saves!.load()).toBe(true)
    advance(1000)
    const restored = life.currentGame!.mapMovement!
    expect(restored.getPosition(life.activeScene!, view)).toEqual({ x: 8, y: 4 })
    expect(restored.walkingTo(life.activeScene!, view)).toBeUndefined()
  })

  it('stops if a live blocker cuts off the gate before a delayed step commits', async () => {
    const { engine, advance } = await launch()
    const scene = engine.lifecycle!.activeScene!
    const game = engine.lifecycle!.currentGame!
    const movement = game.mapMovement!
    movement.walkTo(scene, view, gate)
    advance(150)
    const shift = movement.prepareObjectStep('coast', 'coast-signpost', 'west')!
    shift.commit()
    shift.notify()
    advance(150)
    expect(movement.getPosition(scene, view)).toEqual({ x: 8, y: 4 })
    expect(movement.walkingTo(scene, view)).toBeUndefined()
    expect(movement.distanceMap(scene, view)?.distanceTo(gate)).toBeUndefined()
    expect(game.actions!.progression.turn).toBe(1)
  })

  it('uses known ground under fog and reroutes around a newly visible obstruction', async () => {
    const { engine, visitVillage, advance } = await launch()
    visitVillage()
    const scene = engine.lifecycle!.activeScene!
    const movement = engine.lifecycle!.currentGame!.mapMovement!
    const distances = movement.distanceMap(scene, view)!
    expect(distances.distanceTo({ x: 11, y: 4 })).toBeUndefined()
    const wagon = movement.prepareObjectStep('village', 'caravan', 'west')!
    wagon.commit()
    wagon.notify()
    expect(movement.distanceMap(scene, view)).toBe(distances)
    const target = { x: 3, y: 4 }
    expect(movement.walkTo(scene, view, target)).toBe(true)
    const chest = movement.prepareObjectStep('village', 'village-chest', 'south')!
    chest.commit()
    chest.notify()
    advance(150)
    expect(movement.getPosition(scene, view)).toEqual({ x: 1, y: 4 })

    for (let i = 0; i < 5; i++) advance(200)
    expect(movement.getPosition(scene, view)).toEqual(target)
    expect(movement.walkingTo(scene, view)).toBeUndefined()
  })

  it('previews routes to remembered tiles even when an unseen wagon occupies one', async () => {
    const { engine, visitVillage, place } = await launch()
    visitVillage()
    place('village', 8, 4)
    place('village', 1, 4)
    const scene = engine.lifecycle!.activeScene!
    const movement = engine.lifecycle!.currentGame!.mapMovement!
    const village = movement.getMap(scene, view)!
    const wagon = { x: 11, y: 4 }
    expect(movement.tileVisibility(village, wagon.x, wagon.y)).toBe('explored')
    expect(movement.getTileCost(village, wagon)).toBeUndefined()
    expect(movement.distanceMap(scene, view)!.distanceTo(wagon)).toEqual({
      steps: 10,
      timeMs: 1500,
    })
  })
})

describe('Pine Village trade caravan', () => {
  it('discovers the caravan once when it clears the house, and remembers explored ground across travel and saves', async () => {
    const store = new SampleSaves()
    const first = await launch(store)
    first.visitVillage()
    const movement = first.engine.lifecycle!.currentGame!.mapMovement!
    const village = movement.getMap(first.engine.lifecycle!.activeScene!, 'world-map')!
    const seen = (x: number, y: number) => movement.tileVisibility(village, x, y)
    expect(seen(6, 4)).toBe('visible')
    expect(seen(11, 4)).toBe('unexplored')
    first.press('KeyD')
    first.advance(149)
    expect(seen(7, 4)).toBe('unexplored')
    first.place('village', 6, 2)

    for (let step = 0; step < 4; step++) first.advance(1500)
    expect(first.appearance('caravan')).toMatchObject({ x: 7, y: 4 })
    expect(seen(7, 4)).not.toBe('visible')
    expect(first.applied).not.toContain('discover-caravan')
    first.advance(1500)
    expect(first.appearance('caravan')).toMatchObject({ x: 6, y: 4 })
    expect(seen(6, 4)).toBe('visible')
    expect(first.applied.filter((action) => action === 'discover-caravan')).toHaveLength(1)
    expect(first.read('interactionMessage')).toMatchObject({
      value: expect.stringContaining('discovered the trade caravan'),
    })
    first.place('coast', 8, 3)
    expect(seen(6, 4)).toBe('explored')
    expect(first.engine.saves!.save()).toBe(true)
    const saved = JSON.parse([...store.slots.values()][0]!)
    expect(saved.exploredTiles.village).toContain(2 * village.width + 6)

    for (const exploredTiles of [
      { village: [village.width * village.height] },
      { coast: [0] },
      { village: [1, 1] },
    ]) {
      expect(first.engine.saves!.importFile(JSON.stringify({ ...saved, exploredTiles }))).toBe(
        false,
      )
    }

    first.engine.stop()
    const next = await launch(store)
    expect(next.engine.saves!.load()).toBe(true)
    next.place('village', 1, 4)
    const restored = next.engine.lifecycle!.currentGame!.mapMovement!
    const map = restored.getMap(next.engine.lifecycle!.activeScene!, 'world-map')!
    expect(restored.tileVisibility(map, 6, 2)).toBe('explored')
    expect(restored.tileVisibility(map, 1, 4)).toBe('visible')
    next.place('village', 6, 2)
    next.advance()
    expect(next.applied).not.toContain('discover-caravan')
    expect(restored.tileVisibility(map, 6, 2)).toBe('visible')
  })

  it('stops for a guard encounter, restores it on load, and resumes on the step out of range', async () => {
    const store = new SampleSaves()
    const first = await launch(store)
    first.visitVillage()
    expect(first.appearance('caravan-guard')?.visible).toBe(false)
    first.advance(600)
    first.place('village', 10, 5)
    expect(first.appearance('caravan-guard')).toMatchObject({ x: 10, y: 4 })
    first.press('KeyE')
    expect(first.read('interactionMessage')).toMatchObject({
      value: 'Caravan guard: We carry grain to the coast. Safe travels, friend.',
    })
    first.advance(6000)
    expect(first.appearance('caravan')).toMatchObject({ x: 11, y: 4 })
    expect(first.engine.saves!.save()).toBe(true)
    first.engine.stop()

    const next = await launch(store)
    expect(next.engine.saves!.load()).toBe(true)
    const lifecycle = next.engine.lifecycle!
    const game = lifecycle.currentGame!
    const scene = lifecycle.activeScene!
    expect(game.mapObjects!.getTarget(scene, 'world-map', 'caravan-guard')).toMatchObject({
      x: 10,
      y: 4,
    })
    expect(game.mapMovement!.canMove(scene, 'world-map', 'north')).toBe(false)
    next.press('KeyA')
    next.advance(199)
    expect(next.appearance('caravan-guard')?.visible).not.toBe(false)
    next.advance(1)
    expect(next.appearance('caravan-guard')?.visible).toBe(false)
    next.advance(899)
    expect(next.appearance('caravan')).toMatchObject({ x: 11, y: 4 })
    next.advance(1)
    expect(next.appearance('caravan')).toMatchObject({ x: 10, y: 4 })
    next.place('village', 10, 5)
    expect(next.appearance('caravan-guard')?.visible).toBe(false)
    expect(game.mapObjects!.getTarget(scene, 'world-map', 'caravan-guard')).toBeUndefined()
  })

  it('leaves at the south gate, saves the return delay off-map, and waits for a clear entrance', async () => {
    const store = new SampleSaves()
    const first = await launch(store)
    first.visitVillage()

    for (let step = 0; step < 7; step++) first.advance(1500)
    expect(first.appearance('caravan')).toMatchObject({ x: 6, y: 6 })
    first.advance(1500)
    expect(first.appearance('caravan')).toMatchObject({ x: 6, y: 7, visible: false })
    first.place('village', 6, 7)
    first.advance(3000)
    first.place('coast', 8, 3)
    first.advance(25000)
    expect(first.engine.saves!.save()).toBe(true)
    first.engine.stop()

    const next = await launch(store)
    expect(next.engine.saves!.load()).toBe(true)
    next.place('village', 1, 4)
    next.advance(4999)
    expect(next.appearance('caravan')?.visible).toBe(false)
    next.place('village', 11, 4)
    next.advance(1)
    expect(next.appearance('caravan')?.visible).toBe(false)
    next.walk('KeyA')
    expect(next.appearance('caravan')).toMatchObject({ x: 11, y: 4 })
    expect(next.appearance('caravan')?.visible).not.toBe(false)
    // The player occupies the wagon's only open neighboring tile.
    expect(next.appearance('caravan-guard')?.visible).toBe(false)
    next.press('KeyS')
    next.advance(200)
    expect(next.appearance('caravan-guard')).toMatchObject({ x: 10, y: 4 })
    expect(next.appearance('caravan-guard')?.visible).not.toBe(false)
  })

  it('stops when its timed route brings the caravan within range of a stationary player', async () => {
    const sample = await launch()
    sample.place('village', 8, 5)
    sample.advance(1500)
    expect(sample.appearance('caravan')).toMatchObject({ x: 10, y: 4 })
    expect(sample.appearance('caravan-guard')?.visible).toBe(false)
    sample.advance(1500)
    expect(sample.appearance('caravan')).toMatchObject({ x: 9, y: 4 })
    expect(sample.appearance('caravan-guard')?.visible).not.toBe(false)
    sample.advance(5000)
    expect(sample.appearance('caravan')).toMatchObject({ x: 9, y: 4 })
  })
})

describe('village patrols', () => {
  it('advances the step and turn patrols on arrival, and only the turn patrol on Wait', async () => {
    const { engine, advance, press, appearance, visitVillage } = await launch()
    visitVillage()
    expect(appearance('ranger')).toMatchObject({ x: 7, y: 5 })
    expect(appearance('watchman')).toMatchObject({ x: 9, y: 3 })
    press('KeyD')
    advance(149)
    expect(appearance('ranger')).toMatchObject({ x: 7, y: 5 })
    advance(1)
    expect(appearance('ranger')).toMatchObject({ x: 8, y: 5 })
    expect(appearance('watchman')).toMatchObject({ x: 9, y: 2 })
    const game = engine.lifecycle!.currentGame!
    const turn = game.actions!.progression.turn
    game.actionBar!.activate(engine.lifecycle!.activeScene!, 'movement-bar', '10')
    advance()
    expect(appearance('watchman')).toMatchObject({ x: 9, y: 1 })
    expect(appearance('ranger')).toMatchObject({ x: 8, y: 5 })
    expect(game.actions!.progression.turn).toBe(turn + 1)
    game.actions!.request('wait')
    advance()
    expect(appearance('watchman')).toMatchObject({ x: 9, y: 2 })
  })

  it('freezes the timer away from the map and restores its remaining delay in a fresh engine', async () => {
    const store = new SampleSaves()
    const first = await launch(store)
    first.visitVillage()
    first.advance(1200)
    first.walk('KeyD')
    first.advance(350)
    const game = first.engine.lifecycle!.currentGame!

    for (let index = 0; index < 2; index++) {
      game.actions!.request('wait')
      first.advance()
    }

    expect(first.appearance('watchman')).toMatchObject({ x: 9, y: 2 })
    expect(first.appearance('courier')).toMatchObject({ x: 6, y: 2 })
    first.place('coast', 8, 3)
    first.advance(9000)
    expect(first.engine.saves!.save()).toBe(true)
    first.engine.stop()
    const next = await launch(store)
    expect(next.engine.saves!.load()).toBe(true)
    next.place('village', 1, 4)
    next.advance(699)
    expect(next.appearance('courier')).toMatchObject({ x: 6, y: 2 })
    next.advance(1)
    expect(next.appearance('courier')).toMatchObject({ x: 5, y: 2 })
    expect(next.appearance('ranger')).toMatchObject({ x: 8, y: 5 })
    next.walk('KeyD')
    expect(next.appearance('watchman')).toMatchObject({ x: 9, y: 3 })
    expect(next.appearance('ranger')).toMatchObject({ x: 8, y: 6 })
    next.walk('KeyD')
    next.walk('KeyA')
    expect(next.appearance('ranger')).toMatchObject({ x: 7, y: 5 })
  })

  it('retries a blocked patrol, rejects a blocked script atomically, and resumes a scripted detour', async () => {
    const { engine, visitVillage, place, appearance, advance, press, read } = await launch()
    visitVillage()
    place('village', 6, 2)
    advance(1200)
    expect(appearance('courier')).toMatchObject({ x: 5, y: 2 })
    place('village', 5, 3)
    press('KeyE')
    expect(read('courierAside')).toMatchObject({ value: false })
    expect(appearance('courier')).toMatchObject({ x: 5, y: 2 })
    advance(1200)
    expect(appearance('courier')).toMatchObject({ x: 6, y: 2 })
    place('village', 6, 1)
    press('KeyE')
    expect(read('courierAside')).toMatchObject({ value: true })
    advance(5000)
    expect(appearance('courier')).toMatchObject({ x: 6, y: 3 })
    const game = engine.lifecycle!.currentGame!
    const scene = engine.lifecycle!.activeScene!
    expect(game.mapObjects!.getTarget(scene, 'world-map', 'courier')).toBeUndefined()
    place('village', 5, 3)
    expect(game.mapObjects!.getTarget(scene, 'world-map', 'courier')).toMatchObject({ x: 6, y: 3 })
    press('KeyE')
    expect(appearance('courier')).toMatchObject({ x: 6, y: 2 })
    advance(1200)
    expect(appearance('courier')).toMatchObject({ x: 5, y: 2 })
  })

  it('counts only the designated actor completing a turn in roster games', async () => {
    const { engine, place, appearance, advance, walk } = await launch(undefined, {
      handlers: new Map([['end', () => ({ status: 'applied', advanceTurn: true })]]),
      turns: {
        actors: ['guide', 'hero'],
        playerActorId: 'hero',
        phases: ['play'],
        actionPolicies: new Map([['end', { scope: 'actor' }]]),
      },
    })

    place('village', 1, 4)
    walk('KeyD')
    expect(appearance('ranger')).toMatchObject({ x: 8, y: 5 })
    expect(appearance('watchman')).toMatchObject({ x: 9, y: 3 })
    const actions = engine.lifecycle!.currentGame!.actions!

    for (const actorId of ['hero', 'guide']) {
      actions.request('end', undefined, { actorId })
      advance()
      expect(appearance('watchman')).toMatchObject({ x: 9, y: 3 })
    }

    actions.request('end', undefined, { actorId: 'hero' })
    advance()
    expect(appearance('watchman')).toMatchObject({ x: 9, y: 2 })
  })
})

describe('Coast Road and Pine Village interactions', () => {
  it('checks entrances on the destination map and cancels an unfinished step when switching', async () => {
    const { engine, advance } = await launch()
    const lifecycle = engine.lifecycle!
    const scene = lifecycle.activeScene!
    const movement = lifecycle.currentGame!.mapMovement!
    expect(movement.playerMap).toBe('coast')
    expect(movement.move(scene, 'world-map', 'east')).toBe(true)

    for (const map of ['missing', 'village']) {
      expect(() =>
        lifecycle.enterScene('exploration', {
          mapView: 'world-map',
          map,
          position: { x: 2, y: 3 },
        }),
      ).toThrow('Invalid destination map position')
      expect(movement.isMoving(scene, 'world-map')).toBe(true)
      expect(movement.playerMap).toBe('coast')
    }

    lifecycle.enterScene('exploration', {
      mapView: 'world-map',
      map: 'village',
      position: { x: 1, y: 4 },
    })
    advance(1000)
    expect(lifecycle.activeScene).toBe(scene)
    expect(movement.getPosition(scene, 'world-map')).toEqual({ x: 1, y: 4 })
    expect(movement.playerMap).toBe('village')
    expect(movement.isMoving(scene, 'world-map')).toBe(false)
  })

  it('hands three of four wild berries to the ranger once across save and load', async () => {
    const store = new SampleSaves()
    const first = await launch(store)
    const game = first.engine.lifecycle!.currentGame!
    const inventory = game.inventory!
    const quest = 'ranger-berries'
    first.place('village', 4, 4)
    first.press('KeyE')
    expect(playerBerries(first.engine)).toHaveLength(4)

    // Two berries are already owned when the ranger first asks, including one in a basket.
    inventory.move('berry-1', { type: 'inside', container: 'berry-basket' })

    for (const id of ['berry-3', 'berry-4'])
      inventory.move(id, { type: 'carried', owner: 'village' })
    first.place('village', 7, 4)
    first.press('KeyE')
    expect(game.quests!.snapshot(quest)?.status).toBe('active')
    expect(game.quests!.text(quest)).toContain('Wild berry · 2/3')
    const before = inventory.snapshot
    first.press('KeyE')
    expect(inventory.snapshot).toEqual(before)

    inventory.move('berry-3', { type: 'carried', owner: 'player' })
    expect(game.quests!.snapshot(quest)?.status).toBe('ready')
    inventory.move('berry-3', { type: 'carried', owner: 'village' })
    expect(game.quests!.snapshot(quest)?.status).toBe('active')

    for (const id of ['berry-4', 'berry-3'])
      inventory.move(id, { type: 'carried', owner: 'player' })
    first.press('KeyE')

    const checkDelivery = (engine: Engine) => {
      const current = engine.lifecycle!.currentGame!
      expect(current.quests!.snapshot(quest)?.status).toBe('completed')
      expect(playerBerries(engine).map(({ id }) => id)).toEqual(['berry-4'])
      expect(
        current
          .inventory!.snapshot.filter(
            ({ itemType, placement }) =>
              itemType === 'berry' && placement.type === 'carried' && placement.owner === 'ranger',
          )
          .map(({ id }) => id)
          .sort(),
      ).toEqual(['berry-1', 'berry-2', 'berry-3'])
    }

    checkDelivery(first.engine)
    expect(first.engine.saves!.save()).toBe(true)
    first.engine.stop()

    const restored = await launch(store)
    expect(restored.engine.saves!.load()).toBe(true)
    restored.advance()
    checkDelivery(restored.engine)
    restored.press('KeyE')
    expect(restored.read('interactionMessage')).toMatchObject({
      value: expect.stringContaining('already brought'),
    })
    checkDelivery(restored.engine)

    // A completed quest also refuses a second delivery when enough berries are available again.
    const loaded = restored.engine.lifecycle!.currentGame!

    for (const id of ['berry-1', 'berry-2'])
      loaded.inventory!.move(id, { type: 'carried', owner: 'player' })
    expect(playerBerries(restored.engine)).toHaveLength(3)
    const replenished = loaded.inventory!.snapshot
    loaded.quests!.request(restored.engine.lifecycle!.activeScene!, quest, 'turn-in')
    restored.press('KeyE')
    expect(loaded.inventory!.snapshot).toEqual(replenished)
    expect(loaded.quests!.snapshot(quest)?.status).toBe('completed')
  })

  it('collects the berry basket once, keeps it hidden across visits and save/load on its tile, and resets for a new game', async () => {
    const store = new SampleSaves()
    const first = await launch(store)
    first.visitVillage()

    for (let step = 0; step < 3; step++) first.walk('KeyD')
    const lifecycle = first.engine.lifecycle!
    const game = lifecycle.currentGame!
    const scene = lifecycle.activeScene!
    expect(playerBerries(first.engine)).toHaveLength(0)
    expect(game.mapObjects!.getTarget(scene, 'world-map')?.id).toBe('village-berries')
    expect(game.mapMovement!.canMove(scene, 'world-map', 'south')).toBe(false)
    first.press('KeyE')
    expect(playerBerries(first.engine).map(({ id }) => id)).toEqual([
      'berry-1',
      'berry-2',
      'berry-3',
      'berry-4',
    ])
    expect(first.read('berriesCollected')).toEqual({ status: 'resolved', value: true })
    expect(first.read('interactionMessage')).toEqual({
      status: 'resolved',
      value: 'You pick up the basket and four loose wild berries.',
    })
    expect(game.mapObjects!.getAppearance(scene, 'world-map', 'village-berries')?.visible).toBe(
      false,
    )
    expect(game.mapObjects!.getTarget(scene, 'world-map')).toBeUndefined()
    expect(game.actionBar!.isEnabled(scene, 'movement-bar', '12')).toBe(false)
    expect(game.mapMovement!.canMove(scene, 'world-map', 'south')).toBe(true)
    first.press('KeyE')
    expect(first.applied.filter((action) => action === 'collect-berries')).toHaveLength(1)
    first.press('KeyS')
    first.advance(200)
    expect(game.mapMovement!.getPosition(scene, 'world-map')).toEqual({ x: 4, y: 5 })
    lifecycle.enterScene('exploration', {
      map: 'coast',
      mapView: 'world-map',
      position: { x: 8, y: 3 },
    })
    lifecycle.enterScene('exploration', {
      map: 'village',
      mapView: 'world-map',
      position: { x: 4, y: 5 },
    })
    expect(
      game.mapObjects!.getAppearance(lifecycle.activeScene!, 'world-map', 'village-berries')
        ?.visible,
    ).toBe(false)
    expect(first.engine.saves!.save()).toBe(true)
    first.engine.stop()
    const restored = await launch(store)
    expect(restored.engine.saves!.load()).toBe(true)
    restored.advance()
    const loadedLifecycle = restored.engine.lifecycle!
    const loadedGame = loadedLifecycle.currentGame!
    expect(loadedGame.mapMovement!.getPosition(loadedLifecycle.activeScene!, 'world-map')).toEqual({
      x: 4,
      y: 5,
    })
    expect(
      loadedGame.mapObjects!.getAppearance(
        loadedLifecycle.activeScene!,
        'world-map',
        'village-berries',
      )?.visible,
    ).toBe(false)
    restored.walk('KeyW')
    restored.press('KeyE')
    expect(playerBerries(restored.engine)).toHaveLength(4)
    expect(restored.applied).not.toContain('collect-berries')
    loadedLifecycle.startGame()
    loadedLifecycle.enterScene('exploration', {
      map: 'village',
      mapView: 'world-map',
      position: { x: 1, y: 4 },
    })
    expect(
      loadedLifecycle.currentGame!.mapObjects!.getAppearance(
        loadedLifecycle.activeScene!,
        'world-map',
        'village-berries',
      )?.visible,
    ).not.toBe(false)
    expect(restored.read('berriesCollected')).toEqual({ status: 'resolved', value: false })
    expect(playerBerries(restored.engine)).toHaveLength(0)
    expect(
      loadedLifecycle.currentGame!.inventory!.snapshot.find(({ id }) => id === 'berry-1')
        ?.placement,
    ).toEqual({ type: 'inside', container: 'berry-basket' })
  })

  it.each(['reserved', 'missing', 'already-owned', 'stale'])(
    'rejects the entire pickup without hiding the basket or changing feedback when an item is %s',
    async (mode) => {
      const run = await launch()
      const lifecycle = run.engine.lifecycle!
      lifecycle.enterScene('exploration', {
        map: 'village',
        mapView: 'world-map',
        position: { x: 4, y: 4 },
      })
      const game = lifecycle.currentGame!
      const inventory = game.inventory!
      const token = { encounter: 'test' }

      if (mode === 'reserved') expect(inventory.reserveItem!('berry-2', token)).toBeUndefined()

      if (mode === 'missing') {
        const removal = inventory.prepareRemove!(['berry-2'])!
        removal.commit()
        removal.notify()
      }

      if (mode === 'already-owned') inventory.move('berry-2', { type: 'carried', owner: 'player' })
      const commit = vi.fn()
      const notify = vi.fn()

      const preparation =
        mode === 'stale'
          ? vi
              .spyOn(inventory, 'prepareTransfers')
              .mockReturnValue({ isCurrent: () => false, commit, notify })
          : undefined

      const before = inventory.snapshot
      run.press('KeyE')
      expect(inventory.snapshot).toEqual(before)
      expect(run.read('berriesCollected')).toEqual({ status: 'resolved', value: false })
      expect(run.read('interactionMessage')).toEqual({
        status: 'resolved',
        value: 'Press E beside an object to interact.',
      })
      expect(
        game.mapObjects!.getAppearance(lifecycle.activeScene!, 'world-map', 'village-berries')
          ?.visible,
      ).not.toBe(false)
      expect(game.mapObjects!.getTarget(lifecycle.activeScene!, 'world-map')?.id).toBe(
        'village-berries',
      )
      expect(commit).not.toHaveBeenCalled()
      expect(notify).not.toHaveBeenCalled()
      expect(run.applied).not.toContain('collect-berries')
      preparation?.mockRestore()

      if (mode === 'reserved') {
        inventory.releaseItems!(token)
        run.press('KeyE')
        expect(playerBerries(run.engine)).toHaveLength(4)
        expect(run.read('berriesCollected')).toEqual({ status: 'resolved', value: true })
      }
    },
  )

  it('commits the full pickup and collected state before notifying inventory observers, including failing observers', async () => {
    const run = await launch()
    const lifecycle = run.engine.lifecycle!
    lifecycle.enterScene('exploration', {
      map: 'village',
      mapView: 'world-map',
      position: { x: 4, y: 4 },
    })
    let notifications = 0

    const unsubscribe = lifecycle.currentGame!.inventory!.subscribeChanges(() => {
      notifications++
      expect(playerBerries(run.engine)).toHaveLength(4)
      expect(run.read('berriesCollected')).toEqual({ status: 'resolved', value: true })
      throw new Error('Inventory observer failed after commit')
    })

    run.press('KeyE')
    expect(notifications).toBe(1)
    expect(run.applied).toContain('collect-berries')
    expect(playerBerries(run.engine)).toHaveLength(4)
    run.engine.actions!.request('collect-berries', 'village-berries')
    run.advance()
    expect(notifications).toBe(1)
    expect(playerBerries(run.engine)).toHaveLength(4)
    unsubscribe()
  })

  it('reads the signpost with E only while adjacent and stationary, without breaking the exits', async () => {
    const { engine, advance, press, walk, read, visitVillage, applied } = await launch()
    const lifecycle = engine.lifecycle!
    const game = lifecycle.currentGame!
    const scene = lifecycle.activeScene!
    expect(game.mapObjects!.getTarget(scene, 'world-map')?.id).toBe('coast-signpost')
    expect(game.actionBar!.isEnabled(scene, 'movement-bar', '12')).toBe(true)
    press('KeyE')
    expect(read('signRead')).toEqual({ status: 'resolved', value: true })
    expect(read('interactionMessage')).toEqual({
      status: 'resolved',
      value: 'Signpost: Pine Village is through the gold gate at (8, 2).',
    })
    expect(read('coins')).toEqual({ status: 'resolved', value: 0 })
    expect(game.mapMovement!.canMove(scene, 'world-map', 'north')).toBe(false)
    press('KeyD')
    expect(game.mapMovement!.isMoving(scene, 'world-map')).toBe(true)
    expect(game.actionBar!.isEnabled(scene, 'movement-bar', '12')).toBe(false)
    press('KeyE')
    advance(150)
    press('KeyE')
    expect(applied).toEqual(['read-signpost'])
    expect(game.mapObjects!.getTarget(scene, 'world-map')).toBeUndefined()
    walk('KeyA')
    visitVillage()
    expect(lifecycle.currentGame!.mapMovement!.playerMap).toBe('village')
    expect(game.mapMovement!.getPosition(lifecycle.activeScene!, 'world-map')).toEqual({
      x: 1,
      y: 4,
    })
    expect(game.actionBar!.isEnabled(lifecycle.activeScene!, 'movement-bar', '12')).toBe(false)
    press('KeyE')
    expect(read('chestOpened')).toEqual({ status: 'resolved', value: false })
    walk('KeyA')
    expect(lifecycle.activeScene).toBe(scene)
    expect(game.mapMovement!.playerMap).toBe('coast')
    expect(game.mapMovement!.getPosition(lifecycle.activeScene!, 'world-map')).toEqual({
      x: 8,
      y: 3,
    })
  })

  it('awards the chest coins once, preserves the empty chest across visits and resets it for a new game', async () => {
    const { engine, press, walk, read, visitVillage } = await launch()
    visitVillage()
    walk('KeyD')
    const lifecycle = engine.lifecycle!
    const scene = lifecycle.activeScene!
    expect(lifecycle.currentGame!.mapMovement!.getPosition(scene, 'world-map')).toEqual({
      x: 2,
      y: 4,
    })
    expect(lifecycle.currentGame!.mapMovement!.canMove(scene, 'world-map', 'north')).toBe(false)
    expect(
      lifecycle.currentGame!.mapObjects!.getAppearance(scene, 'world-map', 'village-chest'),
    ).toMatchObject({ terrain: 'chest', label: 'Chest', blocking: true })
    press('KeyE')
    expect(
      lifecycle.currentGame!.mapObjects!.getAppearance(scene, 'world-map', 'village-chest'),
    ).toMatchObject({ terrain: 'chest-open', label: 'Open chest', blocking: false })
    expect(lifecycle.currentGame!.mapMovement!.canMove(scene, 'world-map', 'north')).toBe(true)
    expect(read('chestOpened')).toEqual({ status: 'resolved', value: true })
    expect(read('coins')).toEqual({ status: 'resolved', value: 25 })
    expect(read('interactionMessage')).toEqual({
      status: 'resolved',
      value: 'You open the chest and find 25 coins and a parcel of village supplies.',
    })
    press('KeyE')
    expect(read('interactionMessage')).toEqual({
      status: 'resolved',
      value: 'The chest is empty. You already collected its coins.',
    })
    expect(read('coins')).toEqual({ status: 'resolved', value: 25 })
    walk('KeyA')
    walk('KeyA')
    walk('KeyW')
    walk('KeyD')
    press('KeyE')
    expect(read('coins')).toEqual({ status: 'resolved', value: 25 })
    expect(read('chestOpened')).toEqual({ status: 'resolved', value: true })
    lifecycle.startGame()
    lifecycle.enterScene('exploration', {
      map: 'village',
      mapView: 'world-map',
      position: { x: 1, y: 4 },
    })
    expect(
      lifecycle.currentGame!.mapObjects!.getAppearance(
        lifecycle.activeScene!,
        'world-map',
        'village-chest',
      ),
    ).toMatchObject({ terrain: 'chest', blocking: true })
    expect(read('signRead')).toEqual({ status: 'resolved', value: false })
    expect(read('chestOpened')).toEqual({ status: 'resolved', value: false })
    expect(read('coins')).toEqual({ status: 'resolved', value: 0 })
  })

  it('restores the chest reward, sign state and adjacent player position in a new engine without paying twice', async () => {
    const store = new SampleSaves()
    const first = await launch(store)
    const state = first.engine.lifecycle!.currentGame!.state

    if (!(state instanceof Map)) throw new Error('Expected authored gameplay state')
    state.set('coins', 40)
    first.press('KeyE')
    first.visitVillage()
    first.walk('KeyD')
    expect(first.read('coins')).toEqual({ status: 'resolved', value: 40 })
    first.press('KeyE')
    expect(first.read('coins')).toEqual({ status: 'resolved', value: 65 })
    expect(first.engine.saves!.save()).toBe(true)
    first.engine.stop()
    const restored = await launch(store)
    expect(restored.engine.saves!.load()).toBe(true)
    restored.advance()
    const lifecycle = restored.engine.lifecycle!
    expect(lifecycle.currentGame!.mapMovement!.playerMap).toBe('village')
    expect(
      lifecycle.currentGame!.mapMovement!.getPosition(lifecycle.activeScene!, 'world-map'),
    ).toEqual({ x: 2, y: 4 })
    expect(restored.read('signRead')).toEqual({ status: 'resolved', value: true })
    expect(restored.read('chestOpened')).toEqual({ status: 'resolved', value: true })
    expect(
      lifecycle.currentGame!.mapObjects!.getAppearance(
        lifecycle.activeScene!,
        'world-map',
        'village-chest',
      ),
    ).toMatchObject({ terrain: 'chest-open', label: 'Open chest', blocking: false })
    expect(restored.read('coins')).toEqual({ status: 'resolved', value: 65 })
    restored.press('KeyE')
    expect(restored.read('coins')).toEqual({ status: 'resolved', value: 65 })
    expect(restored.read('interactionMessage')).toEqual({
      status: 'resolved',
      value: 'The chest is empty. You already collected its coins.',
    })
  })

  it('restores a player standing on the opened chest in a new engine and allows walking off it', async () => {
    const store = new SampleSaves()
    const first = await launch(store)
    first.visitVillage()
    first.walk('KeyD')
    first.press('KeyE')
    first.press('KeyW')
    first.advance(200)
    expect(
      first.engine.lifecycle!.currentGame!.mapMovement!.getPosition(
        first.engine.lifecycle!.activeScene!,
        'world-map',
      ),
    ).toEqual({ x: 2, y: 3 })
    expect(first.engine.saves!.save()).toBe(true)
    first.engine.stop()
    const restored = await launch(store)
    expect(restored.engine.saves!.load()).toBe(true)
    restored.advance()
    const lifecycle = restored.engine.lifecycle!
    expect(
      lifecycle.currentGame!.mapMovement!.getPosition(lifecycle.activeScene!, 'world-map'),
    ).toEqual({ x: 2, y: 3 })
    expect(
      lifecycle.currentGame!.mapObjects!.getAppearance(
        lifecycle.activeScene!,
        'world-map',
        'village-chest',
      )?.terrain,
    ).toBe('chest-open')
    restored.walk('KeyS')
    expect(
      lifecycle.currentGame!.mapMovement!.getPosition(lifecycle.activeScene!, 'world-map'),
    ).toEqual({ x: 2, y: 4 })
    restored.press('KeyE')
    expect(restored.read('coins')).toEqual({ status: 'resolved', value: 25 })
  })
})
