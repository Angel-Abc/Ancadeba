import { describe, expect, it } from 'vite-plus/test'
import {
  encounterOrigins,
  encounterProjectSchema,
  resolveEncounterProject,
  type EncounterProject,
} from '@ancadeba/schemas'
import { GameEncounters } from '@ancadeba/game-runtime'

function project(): EncounterProject {
  return {
    'schema-version': '1.0.0',
    catalog: { presentations: [], effects: {} },
    libraries: {
      guards: {
        templates: {
          guard: { role: 'guard', fields: { stunned: false } },
          visitor: { role: 'visitor', fields: { tagged: false } },
        },
        rules: {
          inputs: { penalty: 'number' },
          roles: {
            visitor: { min: 1, max: 4, fields: { tagged: 'boolean' } },
            guard: { min: 1, max: 4, fields: { stunned: 'boolean' } },
          },
          state: { alarm: { type: 'number', initial: 0, bounds: { min: 0, max: 10 } } },
          selectors: {
            unmarked: {
              role: 'visitor',
              when: { op: 'not', value: { scope: 'target', field: 'tagged' } },
            },
          },
          namedEffects: {
            tag: {
              actor: 'guard',
              target: 'visitor',
              effects: [
                { type: 'set', to: { scope: 'target', field: 'tagged' }, value: true },
                { type: 'emit', event: 'spotted' },
              ],
            },
          },
          triggers: {
            spotted: [
              {
                effects: [
                  {
                    type: 'set',
                    to: { scope: 'state', field: 'alarm' },
                    value: {
                      op: 'add',
                      left: { scope: 'state', field: 'alarm' },
                      right: { scope: 'input', field: 'penalty' },
                    },
                  },
                ],
              },
            ],
          },
          policies: {
            patrol: [
              {
                effect: 'tag',
                selector: 'unmarked',
                when: { op: 'not', value: { scope: 'actor', field: 'stunned' } },
              },
            ],
          },
          actions: {
            patrol: { policy: 'patrol' },
            hide: {
              target: 'visitor',
              selector: 'unmarked',
              effects: [{ type: 'set', to: { scope: 'target', field: 'tagged' }, value: true }],
            },
          },
          outcomes: { escape: { fields: {} } },
        },
        defaults: { penalty: 2 },
      },
    },
    definitions: { gate: { uses: ['guards'] } },
    instances: {
      crossing: {
        definition: 'gate',
        participants: {
          b: { template: 'visitor' },
          a: { template: 'visitor' },
          west: { template: 'guard' },
          east: { template: 'guard', overrides: { stunned: true } },
        },
        routes: { escape: null },
      },
    },
  }
}

function start(data: EncounterProject) {
  const game = new GameEncounters(resolveEncounterProject(data))
  expect(game.enter('crossing', 'morning')).toBe(true)

  return game
}

describe('Encounter libraries', () => {
  it('uses the same selector for policy targeting and direct requests and respects actor statuses', () => {
    const game = start(project())
    expect(game.targets('unmarked')).toEqual(['a', 'b'])
    expect(game.forecast('patrol')).toEqual({
      ok: true,
      state: { alarm: 2 },
      steps: [{ effect: 'tag', actor: 'west', target: 'a' }],
    })
    expect(game.act({ action: 'patrol' })).toEqual({
      ok: true,
      steps: [{ effect: 'tag', actor: 'west', target: 'a' }],
    })
    expect(game.targets('unmarked')).toEqual(['b'])
    expect(game.act({ action: 'hide', target: 'a' })).toMatchObject({
      ok: false,
      code: 'condition',
    })
    expect(game.act({ action: 'hide', target: 'b' }).ok).toBe(true)
    expect(game.forecast('patrol')).toEqual({ ok: true, steps: [], state: { alarm: 2 } })
  })

  it('reselects after each effect and rejects a late trigger failure atomically', () => {
    const data = project()
    data.instances.crossing!.participants!.east = { template: 'guard' }
    const ordered = start(data)
    expect(ordered.forecast('patrol')).toMatchObject({
      steps: [
        { effect: 'tag', actor: 'east', target: 'a' },
        { effect: 'tag', actor: 'west', target: 'b' },
      ],
      state: { alarm: 4 },
    })
    data.instances.crossing!.inputs = { penalty: 6 }
    const game = start(data)
    const before = game.save()
    expect(game.forecast('patrol')).toMatchObject({ ok: false, code: 'bounds' })
    expect(game.act({ action: 'patrol' })).toMatchObject({ ok: false, code: 'bounds' })
    expect(game.save()).toEqual(before)
    expect(game.targets('unmarked')).toEqual(['a', 'b'])
  })

  it('keeps definition and placement overrides independent of future template edits', () => {
    const data = project()
    data.definitions.gate!.overrides = { state: { alarm: { type: 'number', initial: 1 } } }
    data.instances.crossing!.overrides = { state: { alarm: { type: 'number', initial: 3 } } }
    data.instances.side = structuredClone(data.instances.crossing!)
    delete data.instances.side.overrides
    const resolved = resolveEncounterProject(data)
    const origins = encounterOrigins(resolved.inspections.get('crossing')!, 'state.alarm')
    expect(origins).toEqual([
      'libraries.guards.rules.state.alarm.initial',
      'definitions.gate.overrides.state.alarm.initial',
      'instances.crossing.overrides.state.alarm.initial',
    ])
    expect(resolved.setups.get('side')!.definition.state.alarm!.initial).toBe(1)
    resolved.setups.get('crossing')!.definition.state.alarm!.initial = 20
    expect(resolved.source).toEqual(data)
    expect(start(data).publicState()?.state.alarm).toBe(3)
  })

  const cases: [string, (source: EncounterProject) => void, string][] = [
    [
      'cycle',
      (p) => {
        p.libraries.guards!.uses = ['child']
        p.libraries.child = { uses: ['guards'] }
      },
      'libraries.child.uses.0',
    ],
    [
      'missing library',
      (p) => {
        p.definitions.gate!.uses = ['missing']
      },
      'definitions.gate.uses.0',
    ],
    [
      'collision',
      (p) => {
        p.definitions.gate!.rules = { inputs: { penalty: 'number' } }
      },
      'definitions.gate.rules.inputs.penalty',
    ],
    [
      'unknown override',
      (p) => {
        p.instances.crossing!.overrides = { actions: { missing: {} } }
      },
      'instances.crossing.overrides.actions.missing',
    ],
    [
      'type change',
      (p) => {
        p.instances.crossing!.overrides = { state: { alarm: { type: 'boolean', initial: true } } }
      },
      'instances.crossing.overrides.state.alarm.type',
    ],
    [
      'signature change',
      (p) => {
        p.instances.crossing!.overrides = { actions: { hide: {} } }
      },
      'instances.crossing.overrides.actions.hide',
    ],
    [
      'wrong parameter',
      (p) => {
        p.instances.crossing!.inputs = { penalty: 'six' }
      },
      'instances.crossing.inputs.penalty',
    ],
    [
      'bad template field',
      (p) => {
        p.instances.crossing!.participants!.east = { template: 'guard', overrides: { stunned: 1 } }
      },
      'instances.crossing.participants.east.overrides.stunned',
    ],
    [
      'missing template',
      (p) => {
        p.instances.crossing!.participants!.east = { template: 'unknown' }
      },
      'instances.crossing.participants.east.template',
    ],
    [
      'wrong default',
      (p) => {
        p.libraries.guards!.defaults!.penalty = 'heavy'
      },
      'libraries.guards.defaults.penalty',
    ],
    [
      'bad policy reference',
      (p) => {
        p.instances.crossing!.overrides = { policies: { patrol: [{ effect: 'absent' }] } }
      },
      'instances.crossing.overrides.policies.patrol.0.effect',
    ],
    [
      'mismatched selector',
      (p) => {
        p.instances.crossing!.overrides = { selectors: { unmarked: { role: 'guard', when: true } } }
      },
      'libraries.guards.rules.actions.hide.selector',
    ],
    [
      'invalid policy action',
      (p) => {
        p.instances.crossing!.overrides = { actions: { patrol: { policy: 'missing' } } }
      },
      'instances.crossing.overrides.actions.patrol.policy',
    ],
  ]

  it.each(cases)('rejects %s at the source path', (_, change, path) => {
    const data = project()
    change(data)
    const result = encounterProjectSchema.safeParse(data)

    if (result.success) throw Error('Expected invalid project')
    expect(result.error.issues.map((issue) => issue.path.join('.'))).toContain(path)
  })

  it('limits dependency depth even when earlier declarations are cached', () => {
    const data = project()

    for (let i = 1; i <= 33; i++)
      data.libraries['l' + i] = { uses: [i === 1 ? 'guards' : 'l' + (i - 1)] }
    expect(() => resolveEncounterProject(data)).toThrow('Library depth exceeds')
  })
  it('bounds total expansion when a small project repeatedly instantiates a large library', () => {
    const data = project()
    data.libraries.guards!.rules!.state!.pool = {
      type: 'ids',
      initial: Array.from({ length: 35000 }, () => 'slot'),
    }

    for (let i = 0; i < 15; i++) data.instances['gate' + i] = data.instances.crossing!
    expect(() => resolveEncounterProject(data)).toThrow('Expanded encounter project')
  })

  it('rejects reserved JSON keys and never resolves inherited members', () => {
    const data = project()
    data.definitions.gate!.uses = ['toString']
    expect(encounterProjectSchema.safeParse(data).success).toBe(false)
    expect(
      encounterProjectSchema.safeParse(
        JSON.parse(JSON.stringify(project()).replace('"guards":{', '"guards":{"__proto__":{},')),
      ).success,
    ).toBe(false)
  })
})
