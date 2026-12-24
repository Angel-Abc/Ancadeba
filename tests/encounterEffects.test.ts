import { describe, expect, it } from 'vite-plus/test'
import { EncounterActions, simulateEncounter } from '@ancadeba/game-runtime'
import {
  encounterSetupSchema,
  type EncounterSetup,
  type EncounterEffect,
  type EncounterExpression,
} from '@ancadeba/schemas'

const balance = { scope: 'state', field: 'balance' } as const
const reserve = { scope: 'state', field: 'reserve' } as const
const divisor = { scope: 'arg', field: 'divisor' } as const
const set = (value: EncounterExpression): EncounterEffect => ({ type: 'set', to: balance, value })
const debit: EncounterEffect = set({ op: 'subtract', left: balance, right: 1 })
const emit: EncounterEffect = { type: 'emit', event: 'settled' }
const transfer: EncounterEffect = { type: 'move', from: 'draw', to: 'hand' }

function fixture(effects: EncounterEffect[]): EncounterSetup {
  return {
    definition: {
      'schema-version': '1.0.0',
      id: 'exchange',
      inputs: { start: 'number' },
      state: {
        balance: { type: 'number', initial: { input: 'start' }, bounds: { min: 0, max: 10 } },
        reserve: { type: 'number', initial: 1 },
        draw: { type: 'ids', initial: ['sole'], private: true },
        hand: { type: 'ids', initial: [] },
      },
      actions: { pay: { effects: [debit] }, test: { args: { divisor: 'number' }, effects } },
      outcomes: { ended: { fields: {} } },
    },
    instance: {
      'schema-version': '1.0.0',
      definition: 'exchange',
      id: 'market',
      inputs: { start: 10 },
      routes: { ended: null },
    },
    catalog: { presentations: [], effects: {} },
  }
}

const request = { action: 'test', args: { divisor: 0 } }

describe('Atomic encounter execution', () => {
  const faults: [string, EncounterEffect, string][] = [
    ['remainder by zero', set({ op: 'remainder', left: balance, right: divisor }), 'arithmetic'],
    ['division by zero', set({ op: 'divide', left: balance, right: divisor }), 'arithmetic'],
    ['numeric overflow', set({ op: 'multiply', left: Number.MAX_VALUE, right: 2 }), 'arithmetic'],
    ['invalid write', set(-1), 'bounds'],
    ['inverted clamp', set({ op: 'clamp', value: 1, min: reserve, max: 0 }), 'bounds'],
    ['failed assertion', { type: 'require', condition: false }, 'condition'],
    ['empty collection', transfer, 'collection'],
  ]

  it.each(faults)('preserves the prior state and history after %s', (_, fault, code) => {
    const setup = fixture([debit, transfer, emit])
    setup.definition.triggers = {
      settled: [
        { effects: [{ type: 'set', to: reserve, value: 7 }] },
        { args: { divisor: 'number' }, effects: [fault] },
      ],
    }
    const session = new EncounterActions(setup)
    expect(session.apply({ action: 'pay' })).toEqual({ ok: true })
    const before = session.snapshot()
    expect(before.history).toHaveLength(1)
    expect(session.check(request)).toMatchObject({ ok: false, code })
    expect(session.apply(request)).toMatchObject({
      ok: false,
      code,
      path: ['triggers', 'settled', 1, 'effects', 0],
    })
    expect(session.snapshot()).toEqual(before)
    expect(session.apply({ action: 'pay' }).ok).toBe(true)
    expect(session.publicState()).toEqual({ balance: 8, reserve: 1, hand: [] })
  })

  it('rejects indirect recursive events without publishing their writes or event history', () => {
    const setup = fixture([transfer, emit])
    setup.definition.triggers = {
      settled: [{ effects: [debit, { type: 'emit', event: 'again' }] }],
      again: [{ when: { op: 'gt', left: balance, right: 0 }, effects: [emit] }],
    }
    const session = new EncounterActions(setup)
    expect(session.apply({ action: 'pay' }).ok).toBe(true)
    const before = session.snapshot()
    expect(session.apply(request)).toMatchObject({ ok: false, code: 'recursive_event' })
    expect(session.snapshot()).toEqual(before)
  })

  it('measures bounded nested work without committing an over-budget action', () => {
    const setup = fixture([{ type: 'use', name: 'outer' }])
    setup.definition.namedEffects = {
      outer: { effects: Array.from({ length: 15 }, () => ({ type: 'use', name: 'inner' })) },
      inner: { effects: Array.from({ length: 64 }, () => set(1)) },
    }
    const simulate = () => simulateEncounter(setup, { instance: 'market', steps: [{ request }] })
    const near = simulate()
    expect(near.summary.peakWork).toMatchObject({ step: 1, used: 1936, budget: 2048 })
    expect(near.summary.replay?.matched).toBe(true)
    setup.definition.namedEffects.outer!.effects.push({ type: 'use', name: 'inner' })
    const over = simulate()
    expect(over.summary.peakWork).toMatchObject({
      step: 1,
      used: 2049,
      budget: 2048,
      hottest: { path: ['namedEffects', 'inner', 'effects', 0] },
      rejectedAt: ['namedEffects', 'inner', 'effects', 55],
    })
    expect(over.summary.status).toBe('failed')
    expect(over.trace[0]!.changes).toEqual({})
    expect(over.summary.replay?.matched).toBe(true)
    const bad = encounterSetupSchema.safeParse(fixture(Array.from({ length: 129 }, () => debit)))
    expect(bad.error?.issues[0]?.message).toContain('128')
  })
  it('rounds damage down, keeps the dividend sign and repeats every three moves', () => {
    const floor = (left: number): EncounterExpression => ({
      op: 'floor',
      value: { op: 'multiply', left, right: 13 },
    })

    for (const [expr, result] of [
      [floor(1.8), 23],
      [floor(0.65), 8],
      [floor(-0.1), -2],
      [{ op: 'remainder', left: -5, right: 3 }, -2],
      [{ op: 'divide', left: 5, right: 2 }, 2.5],
    ] as const) {
      const session = new EncounterActions(fixture([{ type: 'set', to: reserve, value: expr }]))
      expect(session.apply(request).ok).toBe(true)
      expect(session.publicState().reserve).toBe(result)
    }

    const setup = fixture([
      set({ op: 'remainder', left: { op: 'add', left: balance, right: 1 }, right: 3 }),
    ])

    const run = simulateEncounter(setup, {
      instance: 'market',
      saveAfter: 1,
      steps: [2, 0, 1].map((n) => ({ request, expect: { state: { balance: n } } })),
    })

    expect(run.summary).toMatchObject({ status: 'passed', replay: { matched: true } })
    const invalid = encounterSetupSchema.safeParse(fixture([set({ op: 'floor', value: 'text' })]))
    expect(invalid.error?.issues[0]?.path).toEqual([
      'definition',
      'actions',
      'test',
      'effects',
      0,
      'value',
      'value',
    ])
  })
  it('counts nested work across a broad acyclic graph and discards the draft', () => {
    const setup = fixture([debit, { type: 'use', name: 'outer' }])
    setup.definition.namedEffects = {
      outer: { effects: Array.from({ length: 64 }, () => ({ type: 'use', name: 'inner' })) },
      inner: { effects: Array.from({ length: 64 }, () => set(1)) },
    }
    const session = new EncounterActions(setup)
    const before = session.snapshot()
    expect(session.apply(request)).toMatchObject({ ok: false, code: 'limit' })
    expect(session.snapshot()).toEqual(before)
  })

  it('locates a rejected nested guard and keeps the previous balance and history intact', () => {
    const setup = fixture([debit, { type: 'use', name: 'tax' }])
    setup.definition.namedEffects = {
      tax: {
        args: { divisor: 'number' },
        effects: [
          { type: 'require', condition: { op: 'neq', left: divisor, right: 0 } },
          set({ op: 'divide', left: balance, right: divisor }),
        ],
      },
    }
    const session = new EncounterActions(setup)
    const before = session.snapshot()
    expect(session.apply(request)).toMatchObject({
      ok: false,
      code: 'condition',
      path: ['namedEffects', 'tax', 'effects', 0],
    })
    expect(session.snapshot()).toEqual(before)
    expect(session.apply({ action: 'test', args: { divisor: 3 } }).ok).toBe(true)
    expect(session.publicState().balance).toBe(3)
  })

  it('evaluates only the selected branch and uses the latest write in nested calls', () => {
    const unsafe: EncounterExpression = { op: 'divide', left: 1, right: divisor }
    const unreachable: EncounterExpression = { op: 'gt', left: unsafe, right: 0 }

    const setup = fixture([
      { type: 'require', condition: { op: 'or', left: true, right: unreachable } },
      {
        type: 'set',
        to: reserve,
        value: {
          op: 'if',
          condition: { op: 'and', left: false, right: unreachable },
          then: unsafe,
          else: 2,
        },
      },
      { type: 'use', name: 'exchange' },
      emit,
      emit,
    ])

    setup.definition.namedEffects = {
      exchange: { effects: [set({ op: 'divide', left: balance, right: reserve })] },
    }
    setup.definition.triggers = {
      settled: [
        { when: { op: 'not', value: { op: 'lt', left: balance, right: 4 } }, effects: [debit] },
        {
          when: { op: 'lte', left: balance, right: 3 },
          effects: [set({ op: 'multiply', left: reserve, right: 3 })],
        },
      ],
    }
    const session = new EncounterActions(setup)
    expect(session.apply(request)).toEqual({ ok: true })
    expect(session.publicState().balance).toBe(6)
    expect(session.snapshot().history).toEqual([{ request, events: ['settled', 'settled'] }])
  })

  it('detaches inputs, actor fields, request arguments and returned snapshots', () => {
    const setup = fixture([
      {
        type: 'set',
        to: { scope: 'actor', field: 'pocket' },
        value: { scope: 'arg', field: 'items' },
      },
      debit,
    ])

    setup.definition.roles = { trader: { min: 1, max: 1, fields: { pocket: 'ids' } } }
    setup.instance.participants = { one: { role: 'trader', fields: { pocket: [] } } }
    const action = setup.definition.actions.test!
    action.actor = 'trader'
    action.args = { items: 'ids' }
    const session = new EncounterActions(setup)
    action.effects = [set(0)]
    const supplied = { action: 'test', actor: 'one', args: { items: ['token'] } }
    expect(session.apply(supplied).ok).toBe(true)
    const copy = session.snapshot()
    supplied.args.items.push('other')
    copy.history[0]!.request.args!.items = []
    copy.participants.one!.fields.pocket = []
    expect(session.snapshot().participants.one!.fields.pocket).toEqual(['token'])
    expect(session.snapshot().history[0]!.request.args!.items).toEqual(['token'])
    expect(session.publicState().balance).toBe(9)
  })

  it('rejects invalid requests and actions without executable effects', () => {
    const setup = fixture([debit])
    setup.definition.actions.unimplemented = {}
    const session = new EncounterActions(setup)

    for (const args of [
      { divisor: NaN },
      { divisor: Infinity },
      { divisor: '3' },
      { divisor: 2, extra: true },
    ]) {
      expect(session.apply({ action: 'test', args })).toMatchObject({
        ok: false,
        code: 'invalid_request',
      })
    }

    expect(session.apply({ action: 'unimplemented' })).toMatchObject({
      ok: false,
      code: 'undefined_effects',
    })
    expect(session.snapshot().history).toEqual([])
  })
})

describe('Encounter program diagnostics', () => {
  const invalid: [string, EncounterEffect][] = [
    ['a missing field', set({ scope: 'state', field: 'lost' })],
    ['an absent actor', set({ scope: 'actor', field: 'hp' })],
    ['a missing argument', set({ scope: 'arg', field: 'missing' })],
    ['a boolean in a numeric expression', set({ op: 'add', left: true, right: 1 })],
    ['an incompatible unselected arm', set({ op: 'if', condition: true, then: 1, else: 'text' })],
    ['a missing group', { type: 'use', name: 'unknown' }],
    ['a missing event', emit],
    ['a scalar transfer', { type: 'move', from: 'hand', to: 'reserve' }],
    ['a self transfer', { type: 'move', from: 'hand', to: 'hand' }],
    ['a non-boolean guard', { type: 'require', condition: 1 }],
  ]

  it.each(invalid)('rejects %s at the authored effect', (_, effect) => {
    const check = encounterSetupSchema.safeParse(fixture([effect]))
    expect(check.error?.issues[0]?.path.slice(0, 5)).toEqual([
      'definition',
      'actions',
      'test',
      'effects',
      0,
    ])
  })
  it('prevents writes to inputs and arguments, even in JSON', () => {
    for (const scope of ['input', 'arg']) {
      const setup = fixture([debit])
      Object.assign(setup.definition.actions.test!, {
        effects: [{ type: 'set', to: { scope, field: 'start' }, value: 0 }],
      })
      expect(encounterSetupSchema.safeParse(setup).success).toBe(false)
    }
  })
  it('validates named effect scopes and cycles before play, including unused groups', () => {
    const setup = fixture([{ type: 'use', name: 'shared' }])
    setup.definition.namedEffects = { shared: { args: { divisor: 'string' }, effects: [debit] } }
    expect(encounterSetupSchema.safeParse(setup).error?.issues[0]?.message).toContain(
      'Requires string argument',
    )
    setup.definition.namedEffects = {
      shared: { effects: [debit] },
      first: { effects: [{ type: 'use', name: 'second' }] },
      second: { effects: [{ type: 'use', name: 'first' }] },
    }
    expect(encounterSetupSchema.safeParse(setup).error?.issues[0]?.message).toContain(
      'Recursive named effect',
    )
  })
  it('checks the named call limit even when leaf groups are declared first', () => {
    const setup = fixture([{ type: 'use', name: 'group32' }])
    setup.definition.namedEffects = { group0: { effects: [debit] } }

    for (let i = 1; i <= 32; i++)
      setup.definition.namedEffects['group' + i] = {
        effects: [{ type: 'use', name: 'group' + (i - 1) }],
      }
    expect(encounterSetupSchema.safeParse(setup).error?.issues[0]?.message).toContain('depth limit')
  })
  it('checks bounds on input-backed and literal starting values', () => {
    const setup = fixture([debit])
    setup.instance.inputs.start = 11
    expect(encounterSetupSchema.safeParse(setup).error?.issues[0]?.path).toEqual([
      'instance',
      'inputs',
      'start',
    ])
    setup.definition.state.balance!.initial = -1
    expect(encounterSetupSchema.safeParse(setup).error?.issues[0]?.path).toEqual([
      'definition',
      'state',
      'balance',
      'initial',
    ])
  })
  it('bounds expanded lists at setup and rejects oversized writes without a partial debit', () => {
    const setup = fixture([
      debit,
      {
        type: 'set',
        to: { scope: 'state', field: 'hand' },
        value: { scope: 'input', field: 'cards' },
      },
    ])

    setup.definition.inputs.cards = 'ids'
    setup.instance.inputs.cards = Array.from({ length: 18000 }, () => 'token')
    const shared = { type: 'ids', initial: { input: 'cards' } } as const
    setup.definition.state.draw = shared
    setup.definition.state.backup = shared
    const session = new EncounterActions(setup)
    expect(session.apply(request)).toMatchObject({ ok: false, code: 'limit' })
    expect(session.publicState().balance).toBe(10)
    expect(session.snapshot().history).toHaveLength(0)
    setup.definition.state.hand = shared
    expect(encounterSetupSchema.safeParse(setup).success).toBe(false)
  })

  it('rejects deep or cyclic source before recursive descent', () => {
    let value: EncounterExpression = 1

    for (let i = 0; i < 1000; i++) value = { op: 'add', left: value, right: 1 }
    expect(encounterSetupSchema.safeParse(fixture([set(value)])).success).toBe(false)
    const cyclic = fixture([debit])
    Object.assign(cyclic, { self: cyclic })
    expect(encounterSetupSchema.safeParse(cyclic).success).toBe(false)
  })
})
