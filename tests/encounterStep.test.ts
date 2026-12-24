import { describe, expect, it } from 'vite-plus/test'
import {
  encounterSetupSchema,
  gameRulesSchema,
  validateRuleSources,
  type EncounterSetup,
  type EncounterStep,
} from '@ancadeba/schemas'
import { encounterStepEffects } from '@ancadeba/game-runtime'

function sample(): EncounterSetup {
  return {
    definition: {
      'schema-version': '1.0.0',
      id: 'counter',
      inputs: { cycle: 'ids', limit: 'number', jobs: 'number' },
      state: {
        required: {
          type: 'number',
          initial: { input: 'jobs' },
          bounds: { min: 0, max: { input: 'limit' } },
        },
      },
      actions: {
        count: {
          args: { index: 'number', prefix: 'string' },
          resolve: [
            {
              when: { op: 'gte', left: { scope: 'arg', field: 'index' }, right: 0 },
              outcome: 'total',
              fields: {
                value: {
                  op: 'cycleNumber',
                  left: { scope: 'input', field: 'cycle' },
                  right: { scope: 'arg', field: 'index' },
                },
                message: {
                  op: 'concat',
                  left: { scope: 'arg', field: 'prefix' },
                  right: { scope: 'state', field: 'required' },
                },
              },
            },
          ],
        },
      },
      outcomes: { total: { fields: { value: 'number', message: 'string' } } },
    },
    instance: {
      'schema-version': '1.0.0',
      id: 'one',
      definition: 'counter',
      inputs: { cycle: ['3', '-2', '0'], jobs: 3, limit: 5 },
      routes: { total: null },
    },
    catalog: { presentations: [], effects: {} },
  }
}

const step: EncounterStep = {
  instance: 'one',
  action: 'count',
  paths: { index: ['round'], value: ['crew', 'hit'] },
  constants: { prefix: 'Jobs ' },
}

const setups = (setup: EncounterSetup) => new Map([['one', setup]])

function validate(binding: EncounterStep, setup = sample()) {
  const rules = gameRulesSchema.parse({
    state: [
      { path: ['round'], value: 1 },
      { path: ['crew', 'hit'], value: 0 },
      { path: ['message'], value: '' },
    ],
    actions: { start: [{ when: [], effects: [], encounter: binding }] },
  })

  return validateRuleSources(
    [{ file: 'rules/steps.json', rules }],
    new Map(),
    new Map(),
    undefined,
    undefined,
    undefined,
    setups(setup),
  ).issues
}

describe('Campaign encounter steps', () => {
  it('expands one result against the current campaign without mutating its template', () => {
    const source = sample()
    expect(validate(step, source)).toEqual([])
    expect(
      encounterStepEffects(setups(source), { ...step, destinations: { total: 'won' } }, (path) => {
        expect(path).toEqual(['round'])

        return 4
      }),
    ).toEqual([
      { type: 'set-state', path: ['crew', 'hit'], value: -2 },
      { type: 'set-state', path: ['message'], value: 'Jobs 3' },
      { type: 'enter-scene', scene: 'won' },
    ])
    expect(source).toEqual(sample())
  })
  it('rejects invalid limits at instance validation and validates expression operand types', () => {
    const setup = sample()
    setup.instance.inputs.jobs = 6
    const invalid = encounterSetupSchema.safeParse(setup)
    expect(invalid.error?.issues[0]?.path).toEqual(['instance', 'inputs', 'jobs'])
    setup.instance.inputs.jobs = 5
    expect(encounterSetupSchema.safeParse(setup).success).toBe(true)
    setup.definition.inputs.cycle = 'string'
    setup.instance.inputs.cycle = 'string'
    expect(encounterSetupSchema.safeParse(setup).success).toBe(false)
  })
  it('rejects unresolved steps, invalid cycles and oversized text before writing any state', () => {
    const setup = sample()
    const run = (index: number) => encounterStepEffects(setups(setup), step, () => index)
    expect(run(-1)).toBeUndefined()
    expect(run(0.5)).toBeUndefined()

    for (const cycle of [[], ['foo'], ['9007199254740992']]) {
      setup.instance.inputs.cycle = cycle
      expect(run(0)).toBeUndefined()
    }

    expect(
      encounterStepEffects(
        setups(sample()),
        { ...step, constants: { prefix: 'x'.repeat(4096) } },
        () => 1,
      ),
    ).toBeUndefined()
  })
  it('rejects two owners for the same result or write path', () => {
    const setup = sample()
    setup.catalog.effects.grant = {}
    setup.instance.routes.total = { effect: 'grant', bindings: {} }
    expect(validate(step, setup)[0]?.message).toContain('unrouted')
    expect(encounterStepEffects(setups(setup), step, () => 1)).toBeUndefined()
    const duplicate = sample()
    duplicate.definition.outcomes.total!.fields.extra = 'number'
    duplicate.definition.actions.count!.resolve![0]!.fields.extra = 0
    expect(
      validate({ ...step, paths: { ...step.paths, extra: ['crew', 'hit'] } }, duplicate)[0]
        ?.message,
    ).toContain('Duplicate')
    expect(
      gameRulesSchema.safeParse({
        state: [],
        actions: {
          start: [
            {
              when: [],
              encounter: step,
              effects: [{ type: 'set-state', path: ['hit'], value: 1 }],
            },
          ],
        },
      }).success,
    ).toBe(false)
  })
  it('reports missing, unused and mistyped bindings at the action branch', () => {
    for (const bad of [
      { instance: 'absent' },
      { action: 'missing' },
      { paths: { ...step.paths, typo: ['round'] } },
      { paths: { ...step.paths, value: ['message'] } },
      { constants: { prefix: 42 } },
      { constants: { typo: 1 } },
      { destinations: { total: 'missing' } },
      { destinations: { other: 'missing' } },
    ]) {
      expect(validate({ ...step, ...bad })[0]?.path.slice(0, 4)).toEqual([
        'actions',
        'start',
        0,
        'encounter',
      ])
    }
  })
})
