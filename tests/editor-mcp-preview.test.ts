import { describe, expect, it, onTestFinished } from 'vite-plus/test'
import { gameSchema, sceneSchema, gameRulesSchema } from '@ancadeba/schemas'
import { Engine, assembleGameData, type EngineMessages } from '@ancadeba/game-runtime'
import { MessageBus } from '@ancadeba/utilities'
import { runPreviewSchema, startPreviewSchema } from '../apps/editor-mcp/src/previewSchema.js'
import { changedValues, mismatch, type Snapshot } from '../apps/editor-mcp/src/previewDom.js'

describe('Gameplay previews', () => {
  const sessionId = 'f108487a-40de-45f2-98ac-33f906c4e234'

  const view: Snapshot = {
    canSave: true,
    canLoadAutosave: false,
    warnings: [],
    trace: [],
    state: [{ path: ['hp'], value: 0 }],
    scene: 'fight',
    components: [
      {
        id: 'foe0',
        visible: true,
        text: 'A hit 4',
        enabled: true,
        reachable: true,
        image: true,
        artId: 'mite',
        fingerprint: 'a'.repeat(64),
      },
    ],
  }

  it('accepts a bounded script of typed controls and forbids external navigation and scripts', () => {
    const move = {
      type: 'press',
      scene: 'fight',
      id: 'hit',
      expect: { state: [{ path: ['hp'], value: 0 }] },
    }

    expect(
      runPreviewSchema.safeParse({
        sessionId,
        steps: [move, { type: 'save', slot: '2' }, { type: 'reload', slot: 'autosave' }],
      }).success,
    ).toBe(true)
    expect(
      startPreviewSchema.safeParse({ expectedRevision: 'one', url: 'https://example.com' }).success,
    ).toBe(false)

    for (const steps of [
      [{ ...move, script: 'go()' }],
      [{ ...move, id: '[data-test]' }],
      [{ type: 'assert', expect: {} }],
      [{ type: 'save', slot: '6' }],
      [{ type: 'viewport', width: 320, height: 9000 }],
      Array(101).fill(move),
    ]) {
      expect(runPreviewSchema.safeParse({ sessionId, steps }).success).toBe(false)
    }
  })

  it('checks component identity, forecast text, warnings and state independently', () => {
    expect(
      mismatch(view, {
        scene: 'fight',
        state: view.state,
        components: [{ id: 'foe0', image: true, artId: 'mite', contains: 'hit' }],
        noWarnings: true,
      }),
    ).toBeUndefined()
    expect(mismatch(view, { components: [{ id: 'foe0', image: true, artId: 'pot' }] })).toContain(
      'foe0.artId',
    )
    expect(mismatch(view, { components: [{ id: 'foe0', excludes: 'hit' }] })).toContain(
      'unexpectedly contains',
    )
    expect(mismatch(view, { components: [{ id: 'foe1' }] })).toContain('missing component')
    expect(mismatch(view, { state: [{ path: ['hp'], value: false }] })).toContain('got 0')
    expect(mismatch({ ...view, warnings: ['foe0: clipped'] }, { noWarnings: true })).toBe(
      'foe0: clipped',
    )
  })

  it('addresses slots separately from the bar and distinguishes disabled from empty', () => {
    const slot = {
      slot: 2,
      text: 'Matchhead',
      empty: false,
      keys: ['Digit2'],
      reason: 'spent',
      enabled: false,
      reachable: false,
      visible: true,
    }

    const snap = { ...view, components: view.components.map((c) => ({ ...c, slots: [slot] })) }
    const press = { type: 'press', scene: 'fight', id: 'actions', slot: 2, via: 'keyboard' }
    expect(runPreviewSchema.safeParse({ sessionId, steps: [press] }).success).toBe(true)
    expect(runPreviewSchema.safeParse({ sessionId, steps: [{ ...press, slot: 0 }] }).success).toBe(
      false,
    )
    expect(
      mismatch(snap, {
        components: [
          {
            id: 'foe0',
            slot: 2,
            text: 'Matchhead',
            key: 'Digit2',
            enabled: false,
            reason: 'spent',
            empty: false,
          },
        ],
      }),
    ).toBeUndefined()
    expect(mismatch(snap, { components: [{ id: 'foe0', slot: 2, empty: true }] })).toContain(
      'got false',
    )
  })

  it('distinguishes nested paths and keeps false and zero in changes', () => {
    const before = { ...view, state: [...view.state, { path: ['one.two'], value: false }] }

    const after = {
      ...view,
      state: [
        { path: ['hp'], value: 1 },
        { path: ['one', 'two'], value: false },
      ],
    }

    expect(changedValues(before, after)).toEqual([
      { path: ['hp'], before: 0, after: 1 },
      { path: ['one.two'], before: false, after: null },
      { path: ['one', 'two'], before: null, after: false },
    ])
  })

  it('traces failed conditions and the actual branch even when an observer throws', async () => {
    const game = gameSchema.parse({
      'schema-version': '1.0.0',
      id: 'trace',
      title: 'Trace',
      version: '1',
      scenes: ['hall'],
      'initial-scene': 'hall',
      rules: ['logic'],
    })

    const scene = sceneSchema.parse({
      'schema-version': '1.0.0',
      id: 'hall',
      title: 'Hall',
      type: 'game',
      screen: { type: 'grid', grid: { rows: 1, columns: 1 } },
      components: [],
    })

    const rules = gameRulesSchema.parse({
      state: [{ path: ['beat'], value: 0 }],
      actions: {
        tap: [
          {
            when: [{ type: 'state-is', path: ['beat'], value: 2 }],
            effects: [{ type: 'set-state', path: ['beat'], value: 9 }],
          },
          { when: [], effects: [{ type: 'set-state', path: ['beat'], value: 1 }] },
        ],
      },
    })

    const data = assembleGameData(
      game,
      new Map([['hall', scene]]),
      undefined,
      undefined,
      new Map(),
      new Map(),
      undefined,
      new Map([['logic', rules]]),
    )

    const events: unknown[] = []

    const engine = new Engine(
      { load: async () => data },
      { mount: () => () => {} },
      { debug: () => '', info: () => '', warn: () => '', error: () => '' },
      () => new MessageBus<EngineMessages>(),
      {
        clock: { now: () => 0 },
        scheduler: { schedule: () => () => {} },
        traceRule: (event) => {
          events.push(event)
          throw Error('preview observer')
        },
      },
    )

    onTestFinished(() => engine.stop())
    await engine.start()
    const current = engine.lifecycle!.currentGame!
    current.actions!.request('tap')

    for (let i = 0; i < 8; i++) engine.flushMessages()
    expect(events).toMatchObject([
      {
        action: 'tap',
        branch: 1,
        rejectedCount: 1,
        rejected: [{ branch: 0, condition: { type: 'state-is', path: ['beat'], value: 2 } }],
      },
    ])
    expect(current.bindings?.read({ source: 'game.state', path: ['beat'] })).toMatchObject({
      status: 'resolved',
      value: 1,
    })
  })
})
