import { describe, expect, it } from 'vite-plus/test'
import { createPlayerTiming } from '@ancadeba/ui-components'
import { GameEncounters, GameTiming, ReplayClock, simulateEncounter } from '@ancadeba/game-runtime'
import { encounterSetupSchema, type EncounterSetup } from '@ancadeba/schemas'
import { startPreviewSchema, runPreviewSchema } from '../apps/editor-mcp/src/previewSchema.js'

const field = { scope: 'state', field: 'line' } as const
const set = (value: string) => ({ type: 'set' as const, to: field, value })
const outcome = (outcome: string) => [{ when: true, outcome, fields: {} }]
const cast = { action: 'cast' }
const hook = { action: 'hook' }
const reel = { action: 'reel' }

function fishing(): EncounterSetup {
  return {
    definition: {
      'schema-version': '1.0.0',
      id: 'angling',
      seedInput: 'seed',
      inputs: { seed: 'number' },
      timing: {
        events: [
          { atMs: 301, action: 'draw' },
          { atMs: 301, action: 'bite' },
          { atMs: 1000, action: 'escape' },
        ],
      },
      state: {
        line: { type: 'string', initial: 'waiting' },
        shoal: { type: 'ids', private: true, initial: ['perch', 'carp', 'bream'] },
      },
      actions: {
        draw: { effects: [{ type: 'shuffle', list: 'shoal' }, set('drawn')] },
        bite: {
          effects: [
            { type: 'require', condition: { op: 'eq', left: field, right: 'drawn' } },
            set('bite'),
          ],
        },
        hook: { when: { state: 'line', equals: 'bite' }, effects: [set('hooked')] },
        reel: { when: { state: 'line', equals: 'hooked' }, resolve: outcome('caught') },
        haul: { when: { state: 'line', equals: 'hooked' }, resolve: outcome('broken') },
        escape: { resolve: outcome('escaped') },
      },
      outcomes: { caught: { fields: {} }, escaped: { fields: {} }, broken: { fields: {} } },
    },
    instance: {
      'schema-version': '1.0.0',
      id: 'fish',
      definition: 'angling',
      inputs: { seed: 4721 },
      routes: { caught: null, escaped: null, broken: null },
    },
    catalog: { effects: {}, presentations: [] },
  }
}

function parent(): EncounterSetup {
  return {
    definition: {
      'schema-version': '1.0.0',
      id: 'crew',
      inputs: {},
      state: { line: { type: 'string', initial: 'ready' } },
      actions: { cast: { when: { state: 'line', equals: 'ready' } } },
      outcomes: { done: { fields: {} } },
    },
    instance: {
      'schema-version': '1.0.0',
      id: 'crew',
      definition: 'crew',
      inputs: {},
      routes: { done: null },
      calls: {
        cast: {
          instance: 'fish',
          outcomes: {
            caught: { line: { value: 'supper' } },
            escaped: { line: { value: 'empty' } },
            broken: { line: { value: 'broken' } },
          },
        },
      },
    },
    catalog: { effects: {}, presentations: [] },
  }
}

function fixture(child = fishing(), crew = parent()) {
  const setups = new Map([
    ['fish', child],
    ['crew', crew],
  ])

  const time = new ReplayClock()
  const game = new GameEncounters({ setups, time })

  return { game, time, setups }
}

describe('Timed encounters', () => {
  it('reserves scheduled actions and validates order, parameters and a closing deadline', () => {
    for (const events of [
      [],
      [{ atMs: 0, action: 'escape' }],
      [
        { atMs: 2, action: 'bite' },
        { atMs: 1, action: 'escape' },
      ],
      [{ atMs: 4, action: 'hook' }],
      [{ atMs: 5, action: 'draw' }],
      [{ atMs: 5, action: 'missing' }],
    ]) {
      const setup = fishing()
      setup.definition.timing = { events }
      expect(encounterSetupSchema.safeParse(setup).success).toBe(false)
    }

    const { game } = fixture()
    game.begin('fish')
    expect(game.check({ action: 'escape' })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(game.act({ action: 'bite' }).ok).toBe(false)
    expect(game.publicState()?.state).toEqual({ line: 'waiting' })
  })
  it.each([
    ['reel', 'caught'],
    ['haul', 'broken'],
    ['wait', 'escaped'],
  ])('matches full saves including RNG for %s and consumes one receipt', (move, expected) => {
    function run(frame: number, reload: boolean) {
      const { game, time, setups } = fixture()
      game.begin('crew')
      expect(game.act(cast).ok).toBe(true)
      const token = game.child!.token
      time.advanceFrames(300, frame)
      expect(game.act(hook).ok).toBe(false)
      time.advanceFrames(1, frame)
      expect(game.act(hook).ok).toBe(true)
      time.advanceFrames(177, frame)
      const checkpoint = game.save()
      expect(checkpoint.current?.timer).toMatchObject({ elapsedMs: 478, next: 2 })
      expect(checkpoint.current?.requests.map((r) => r.action)).toEqual(['draw', 'bite', 'hook'])
      const resumed = reload ? new GameEncounters({ setups, time }) : game

      if (reload) {
        game.dispose()
        time.advance(7000)
        resumed.restore(JSON.parse(JSON.stringify(checkpoint)))
        expect(resumed.save()).toEqual(checkpoint)
      }

      time.advanceFrames(322, frame)

      if (move !== 'wait') expect(resumed.act({ action: move }).ok).toBe(true)
      time.advanceFrames(200, frame)
      expect(resumed.result?.outcome).toBe(expected)
      const result = resumed.save()
      const restored = new GameEncounters({ setups, time })
      restored.restore(result)
      expect(restored.returnChild(token)).toBe(true)
      const delivered = restored.save()
      expect(restored.returnChild(token)).toBe(false)
      expect(restored.save()).toEqual(delivered)
      expect(delivered.current?.requests).toEqual([cast])

      return { checkpoint, result, delivered }
    }

    const baseline = run(16, false)
    expect(run(40, true)).toEqual(baseline)
    expect(run(777, false)).toEqual(baseline)
  })
  it('synchronizes before input even when the host missed a callback and ignores old wakes', () => {
    let now = 0
    const wakes: (() => void)[] = []
    const { setups } = fixture()

    const game = new GameEncounters({
      setups,
      time: {
        now: () => now,
        schedule: (cb) => {
          wakes.push(cb)

          return () => {}
        },
      },
    })

    game.begin('fish')
    now = 301
    expect(game.act(hook).ok).toBe(true)
    now = 1000
    expect(game.act(reel)).toMatchObject({ ok: false, code: 'inactive' })
    expect(game.result?.outcome).toBe('escaped')
    expect(game.retry()).toBe(true)
    now = 2000
    wakes[0]!()
    expect(game.result).toBeUndefined()
    game.dispose()

    for (const wake of wakes) wake()
    expect(game.status).toBe('idle')
  })
  it('keeps the original deadline when a clock advances during evaluation', () => {
    const { setups } = fixture()
    let now = 0

    const time = {
      now: () => {
        const read = now
        now += 7

        return read
      },
      schedule: () => () => {},
    }

    const game = new GameEncounters({ setups, time })
    game.begin('fish')
    now = 301
    expect(game.act(hook).ok).toBe(true)
    now = 1000
    expect(game.act(reel).ok).toBe(false)
    expect(game.result?.outcome).toBe('escaped')
  })
  it('freezes separately for player pause, menu and background and restores the remaining delay', () => {
    const { time, setups } = fixture()
    const timing = new GameTiming(time, time)
    const game = new GameEncounters({ setups, time: timing })
    game.begin('fish')
    time.advance(155)
    timing.setPaused(true)
    time.advance(5000)
    game.suspend(true)
    timing.setPaused(false)
    time.advance(5000)
    game.suspend(false)
    expect(game.pause()).toBe(true)
    time.advance(5000)
    const save = game.save()
    game.dispose()
    const restored = new GameEncounters({ setups, time: timing })
    restored.restore(save)
    time.advance(5000)
    expect(restored.timing?.remainingMs).toBe(845)
    expect(restored.resume()).toBe(true)
    time.advance(145)
    expect(restored.check(hook).ok).toBe(false)
    time.advance(1)
    expect(restored.act(hook).ok).toBe(true)
  })
  it('supports an untimed mode from entry, advances tied events together and resumes live time', () => {
    const child = fishing()
    child.definition.timing!.startPaused = true
    const { game, time, setups } = fixture(child)
    game.begin('fish')
    time.advance(12345)
    expect(game.timing?.remainingMs).toBe(1000)
    game.setStepMode(true)
    expect(game.step()).toBe(false)
    game.resume()
    time.advance(8765)
    expect(game.step()).toBe(true)
    const saved = game.save()
    const replay = new GameEncounters({ setups, time })
    replay.restore(saved)
    time.advance(10000)
    expect(replay.timing?.remainingMs).toBe(699)
    expect(replay.act(hook).ok).toBe(true)
    replay.setStepMode(false)
    time.advance(698)
    expect(replay.act(reel).ok).toBe(true)
    time.advance(1)
    expect(replay.result?.outcome).toBe('caught')
  })

  it('suspends a timed caller during a discrete child, including a reload', () => {
    const crew = parent()
    crew.definition.actions.end = { resolve: outcome('done') }
    crew.definition.timing = { events: [{ atMs: 800, action: 'end' }] }
    const child = fishing()
    delete child.definition.timing
    const { game, time, setups } = fixture(child, crew)
    game.begin('crew')
    time.advance(700)
    game.act(cast)
    const restored = new GameEncounters({ setups, time })
    restored.restore(game.save())
    expect(restored.timing).toBeUndefined()
    time.advance(2000)
    restored.act({ action: 'escape' })
    expect(restored.returnChild(restored.child!.token)).toBe(true)
    time.advance(99)
    expect(restored.timing?.remainingMs).toBe(1)
    time.advance(1)
    expect(restored.result?.outcome).toBe('done')
  })
  it('rejects altered cursors, modes, pauses and clock histories without publishing a candidate', () => {
    const { game, time, setups } = fixture()
    game.begin('fish')
    time.advance(350)
    const save = game.save()
    const candidate = new GameEncounters({ setups, time })

    for (const timer of [{ next: 0 }, { elapsedMs: 1 }, { stepMode: true }]) {
      const current = save.current!
      expect(() =>
        candidate.restore({
          ...save,
          current: { ...current, timer: { ...current.timer, ...timer } },
        }),
      ).toThrow()
    }

    const current = save.current!
    expect(() => candidate.restore({ ...save, current: { ...current, paused: true } })).toThrow()
    expect(() =>
      candidate.restore({
        ...save,
        current: { ...current, journal: [{ type: 'time', toMs: 300 }] },
      }),
    ).toThrow()
    expect(candidate.status).toBe('idle')
    candidate.restore(save)
    expect(candidate.save()).toEqual(save)
  })
  it('halts on a rejected event, retains prior atomic changes and never retries a failed wake', () => {
    const child = fishing()
    child.definition.actions.bite!.effects = [set('bad'), { type: 'require', condition: false }]
    const { game, time, setups } = fixture(child)
    game.begin('fish')
    time.advance(10000)
    expect(game.timing).toMatchObject({ elapsedMs: 301, failed: 'condition' })
    expect(game.publicState()?.state.line).toBe('drawn')
    expect(game.act(hook).ok).toBe(false)
    const replay = new GameEncounters({ setups, time })
    replay.restore(game.save())
    expect(replay.save()).toEqual(game.save())
    expect(game.retry()).toBe(true)
  })
  it('reports scheduled actions in traces, rejects decreasing timestamps and keeps timed waits out of deadlock checks', () => {
    const child = fishing()

    const steps = [
      { atMs: 150, request: { action: '$wait' } },
      { atMs: 301, request: hook },
      { atMs: 1000, request: reel, reject: 'inactive' },
    ]

    const scenario = {
      instance: 'fish',
      steps,
      saveAfter: 1,
      expect: { outcome: 'escaped', remainingMs: 0 },
    }

    const run = simulateEncounter(child, scenario)
    expect(run.summary).toMatchObject({ status: 'passed', replay: { matched: true } })
    expect(run.trace[1]?.due).toEqual(['draw', 'bite'])
    expect(run.trace[2]?.due).toEqual(['escape'])
    expect(simulateEncounter(child, { ...scenario, frameMs: 47 })).toEqual(run)
    expect(simulateEncounter(child, { instance: 'fish', steps: [] }).summary.status).toBe('passed')
    expect(
      simulateEncounter(child, { ...scenario, steps: [...steps].reverse() }).summary.status,
    ).toBe('invalid')
    expect(
      simulateEncounter(child, { instance: 'fish', steps: [{ request: { action: 'escape' } }] })
        .summary.status,
    ).toBe('invalid')
  })
  it('uses the same visibility listener in the editor and player and tears it down', () => {
    const source = Object.assign(new EventTarget(), { hidden: false })
    const { time, setups } = fixture()

    const adapter = createPlayerTiming(
      { performance: time, setTimeout: () => 0, clearTimeout: () => {} },
      source,
      time,
    )

    const game = new GameEncounters(
      adapter.runtime.createEncounterRules({ data: { encounterSetups: setups } })!,
    )

    game.begin('fish')
    time.advance(300)
    source.hidden = true
    source.dispatchEvent(new Event('visibilitychange'))
    time.advance(9876)
    expect(game.timing?.remainingMs).toBe(700)
    source.hidden = false
    source.dispatchEvent(new Event('visibilitychange'))
    time.advance(1)
    expect(game.act(hook).ok).toBe(true)
    adapter.dispose()
    time.advance(5000)
    expect(game.result).toBeUndefined()
    game.dispose()
  })
  it('bounds manual A3 clock values and does not accept a generic time or state injection', () => {
    const start = { expectedRevision: 'one', clock: 'manual', frameMs: 16 }
    expect(startPreviewSchema.safeParse(start).success).toBe(true)
    expect(startPreviewSchema.safeParse({ ...start, frameMs: 0 }).success).toBe(false)
    const sessionId = 'f108487a-40de-45f2-98ac-33f906c4e234'
    const press = { type: 'press', scene: 'river', id: 'hook', atMs: 301, via: 'keyboard' }
    expect(
      runPreviewSchema.safeParse({
        sessionId,
        steps: [press, { type: 'background', hidden: true }, { type: 'advance', atMs: 999 }],
      }).success,
    ).toBe(true)

    for (const step of [
      { ...press, atMs: -1 },
      { ...press, atMs: 1.2 },
      { type: 'advance', atMs: 3600001 },
      { type: 'advance', atMs: 1000, timer: {} },
    ])
      expect(runPreviewSchema.safeParse({ sessionId, steps: [step] }).success).toBe(false)
  })
})
