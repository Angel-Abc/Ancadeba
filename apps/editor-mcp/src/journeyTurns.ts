import type { Journey } from './journey-rules.js'
import { EditorApiError } from './editorApiError.js'

// One native library for the placements. State is provisional until the outcome route commits.
type Fight = Journey['fights'][number]

type Puzzle = Journey['puzzles'][number]

type Fields = Record<string, unknown>

type Entry = Record<string, string | boolean | number | string[]>

type X = string | number | boolean | Fields

const op = (op: string, left: X, right: X) => ({ op, left, right })

const add = (a: X, b: X) => op('add', a, b),
  sub = (a: X, b: X) => op('subtract', a, b)

const mul = (a: X, b: X) => op('multiply', a, b),
  mod = (a: X, b: X) => op('remainder', a, b)

const eq = (a: X, b: X) => op('eq', a, b),
  gt = (a: X, b: X) => op('gt', a, b)

const max = (a: X, b: X) => op('max', a, b),
  min = (a: X, b: X) => op('min', a, b)

const loss = (a: X, b: X) => max(0, sub(a, b))
const and = (...terms: X[]) => terms.reduce((a, b) => op('and', a, b))
const or = (...terms: X[]) => terms.reduce((a, b) => op('or', a, b))
const iff = (condition: X, yes: X, no: X) => ({ op: 'if', condition, then: yes, else: no })
const floor = (value: X) => ({ op: 'floor', value })
const s = (field: string) => ({ scope: 'state', field })
const input = (field: string) => ({ scope: 'input', field })
const set = (key: string, value: X) => ({ type: 'set', to: s(key), value })
const use = (name: string) => ({ type: 'use', name })

const team = [0, 1, 2],
  mob = [0, 1, 2]

const health = (i: number) => s('health' + i),
  foe = (i: number) => s('foe' + i)

const alive = (i: number) => gt(health(i), 0),
  live = (i: number) => gt(foe(i), 0)

const guard = (i: number) => s('guard' + i)
const ready = s('ready')
const lane = (i: number) => s('lane' + i)
const intent = (t: number) => s('intent' + t)
const act = (action: string, label: string) => ({ kind: 'action', id: action, action, label })
const value = (field: string, label: string) => ({ kind: 'value', id: field, field, label })
const row = (columns: number, ...cells: Fields[]) => ({ columns, cells })
const range = (key: string, i: number) => key + i
const mods = ['hp', 'med', 'work', 'armor', 'lift', 'power', 'guard', 'pierce'] as const
const participant = (g: Journey, i: number) => g.crew.find((r) => r.key === g.start.party[i])!

export function equipmentFields(g: Journey) {
  return g.start.party.flatMap((member, i) =>
    mods.map((mod) => ({ member, mod, field: range('kit' + mod, i) })),
  )
}

export function crewFields(member: Journey['crew'][number], i: number, name: string) {
  return {
    ['member' + i]: name,
    ['baseHp' + i]: member.hp,
    ['basePower' + i]: member.power,
    ['ability' + i]: member.skill.action,
    ['skillCost' + i]: member.skill.cost,
    ['skillPower' + i]: member.skill.power,
    ['skillName' + i]: member.skill.name,
  }
}

export function fightInputs(g: Journey, f: Fight) {
  if (g.start.party.length !== 3 || f.slots.length > 3)
    throw new EditorApiError(
      'campaign_compile',
      'This turn library supports three active crew and one to three opponents.',
    )

  const values: Entry = {}
  Object.assign(values, {
    rank: 0,
    mode: g.start.mode,
    need: f.work,
    terrain: f.terrain,
    bonus: f.bonus,
    amount: f.bonusPower,
    enemyRank: f.enemyRank === 'party' ? -1 : f.enemyRank,
    tea: g.items.find((x) => x.key === 'tea')?.initial ?? 0,
    salve: g.items.find((x) => x.key === g.scaling.healItem)?.initial ?? 0,
    cleared: 0,
  })

  for (const { field } of equipmentFields(g)) values[field] = 0

  if (g.expansion)
    for (const i of team)
      Object.assign(values, crewFields(participant(g, i), i, participant(g, i).key))

  for (const t of mob) {
    const x = g.foes.find((entry) => entry.key === f.slots[t]?.foe)
    const pattern = x?.pattern ?? 'F'
    Object.assign(values, {
      ['enemy' + t]: x?.hp ?? 0,
      ['strength' + t]: x?.attack ?? 0,
      ['boss' + t]: x?.boss ?? false,
      ['plate' + t]: x?.plate ?? 0,
      ['order' + t]: pattern.split(''),
    })
  }

  return values
}

export function turnLibrary(g: Journey) {
  const cfg = g.scaling

  const inputs = Object.fromEntries(
    Object.entries(fightInputs(g, g.fights[0]!)).map(([k, v]) => [
      k,
      Array.isArray(v) ? 'ids' : typeof v,
    ]),
  )

  const triggers: Fields = {}

  const state: Fields = {},
    actions: Fields = {},
    namedEffects: Fields = {}

  const init = (key: string, initial: X) => {
    state[key] = { initial, type: typeof initial }
  }

  for (const [k, v] of Object.entries({
    round: 1,
    lift: 0,
    work: 0,
    free: true,
    ready: false,
    target: 0,
    chosen: 0,
    damage: 0,
    old: 0,
    bonus: false,
    level: 0,
    tea: 0,
    salve: 0,
    solo: 0,
  }))
    init(k, v)
  const lift = (n: X) => set('lift', min(cfg.liftCap, max(0, add(s('lift'), n))))
  const gentle = eq(input('mode'), 'gentle')
  const level = s('level')

  const prepare: Fields[] = [
    set('level', iff(eq(input('enemyRank'), -1), input('rank'), input('enemyRank'))),
    set('ready', true),
    set('tea', input('tea')),
    set('salve', input('salve')),
    lift(cfg.lift),
  ]

  const damage = (i: number, n: X) => [
    set('damage', loss(n, input('kitarmor' + i))),
    set('health' + i, loss(health(i), loss(s('damage'), guard(i)))),
    set('guard' + i, loss(guard(i), s('damage'))),
  ]

  const won = and(...mob.map((t) => eq(foe(t), 0)), eq(s('work'), input('need')))

  init('won', false)
  init('supplies', 0)
  namedEffects.judge = {
    effects: [
      set('won', won),
      set(
        'supplies',
        add(s('salve'), iff(eq(mod(add(input('cleared'), 1), cfg.healEvery), 0), 1, 0)),
      ),
    ],
  }

  const victory = [
    {
      when: s('won'),
      outcome: 'victory',
      fields: {
        tea: s('tea'),
        salve: s('supplies'),
      },
    },
  ]

  const heal = (i: number, n: X, test: X = true) =>
    set('health' + i, iff(and(alive(i), test), min(s('cap' + i), add(health(i), n)), health(i)))

  const protect = (i: number, n: X) => set('guard' + i, add(guard(i), iff(alive(i), n, 0)))
  const hasTargets = or(...mob.map(live))
  const hurt = (i: number) => and(alive(i), gt(s('cap' + i), health(i)))
  const injured = or(...team.map(hurt))
  const forecast: Fields[] = []

  for (const t of mob) {
    for (const k of ['foe', 'max', 'attack', 'plate', 'shell']) init(k + t, 0)
    init('skip' + t, false)
    init('soft' + t, false)
    init('intent' + t, '')
    const base = mul(input('enemy' + t), add(1, mul(level, cfg.foeHealthPerThousand / 1000)))
    const hp = floor(add(0.5, mul(base, iff(gentle, cfg.gentlePercent / 100, 1))))
    prepare.push(
      set('foe' + t, hp),
      set('max' + t, foe(t)),
      set('plate' + t, input('plate' + t)),
      set(
        'attack' + t,
        max(
          1,
          sub(
            add(input('strength' + t), floor(op('divide', level, cfg.foeAttackInterval))),
            iff(gentle, cfg.gentleReduction, 0),
          ),
        ),
      ),
    )
    const order = input('order' + t)
    forecast.push(
      set(
        'intent' + t,
        iff(
          live(t),
          op('at', order, mod(sub(s('round'), 1), { op: 'count', value: order })),
          'down',
        ),
      ),
    )
  }

  namedEffects.forecast = { effects: forecast }
  actions.prepare = { requires: eq(ready, false), effects: prepare }

  // Select without changing lane order. Lower lane wins ties between equal health totals.
  function choose(filter: (i: number) => X, score: (i: number) => X, tie: (i: number) => X) {
    const effects: Fields[] = [set('target', -1), set('old', 10000000), set('chosen', 10)]

    for (const i of team) {
      effects.push(
        set(
          'target',
          iff(
            and(
              filter(i),
              or(gt(s('old'), score(i)), and(eq(s('old'), score(i)), gt(s('chosen'), tie(i)))),
            ),
            i,
            s('target'),
          ),
        ),
        set('old', iff(eq(s('target'), i), score(i), s('old'))),
        set('chosen', iff(eq(s('target'), i), tie(i), s('chosen'))),
      )
    }

    return effects
  }

  namedEffects.lowest = { effects: choose(hurt, health, lane) }
  const bonus = (kind: string) => and(s('bonus'), eq(input('bonus'), kind))

  const work: Fields[] = [
    set('bonus', and(eq(s('work'), input('need')), eq(s('bonus'), false))),
    set('target', iff(live(0), 0, iff(live(1), 1, 2))),
  ]

  for (const t of mob)
    work.push(
      set('skip' + t, or(s('skip' + t), bonus('interrupt'))),
      set('plate' + t, iff(bonus('strip'), 0, s('plate' + t))),
      set(
        'foe' + t,
        loss(
          foe(t),
          iff(or(bonus('blast'), and(bonus('breach'), eq(s('target'), t))), input('amount'), 0),
        ),
      ),
    )

  for (const i of team)
    work.push(
      heal(i, input('amount'), bonus('heal')),
      set(
        'power' + i,
        add(s('power' + i), iff(and(alive(i), bonus('inspire')), input('amount'), 0)),
      ),
      protect(i, iff(or(bonus('guard'), bonus('lift-guard')), input('amount'), 0)),
    )
  work.push(lift(iff(bonus('breach'), 3, iff(bonus('lift-guard'), 4, 0))))
  namedEffects.complete = { effects: work }
  namedEffects.last = {
    effects: [
      set(
        'solo',
        iff(eq(add(add(iff(alive(0), 1, 0), iff(alive(1), 1, 0)), iff(alive(2), 1, 0)), 1), 3, 0),
      ),
    ],
  }

  for (const i of team) {
    const member = participant(g, i),
      skill = member.skill

    const power = s('power' + i)

    if (g.expansion)
      for (const k of ['member', 'skillName', 'skillCost', 'ability'])
        state[k + i] = { type: k === 'skillCost' ? 'number' : 'string', initial: { input: k + i } }

    for (const k of ['health', 'cap', 'power', 'guard']) init(k + i, 0)
    init('spent' + i, false)
    init('lane' + i, i)
    prepare.push(
      set(
        'cap' + i,
        add(
          add(g.expansion ? input('baseHp' + i) : member.hp, mul(input('rank'), cfg.crewHealth)),
          input('kithp' + i),
        ),
      ),
      set('health' + i, s('cap' + i)),
      set(
        'power' + i,
        add(
          add(
            g.expansion ? input('basePower' + i) : member.power,
            floor(op('divide', add(input('rank'), 1), cfg.powerInterval)),
          ),
          input('kitpower' + i),
        ),
      ),
      lift(input('kitlift' + i)),
    )

    const move = (name: string, when: X, steps: Fields[]) => {
      actions[name + i] = {
        requires: and(ready, alive(i), eq(s('spent' + i), false), when),
        effects: [...steps, set('spent' + i, true), use('judge')],
        resolve: victory,
      }
    }

    const strike = (t: number, n: X) =>
      set(
        'foe' + t,
        loss(
          foe(t),
          max(
            1,
            sub(
              add(n, s('solo')),
              loss(add(s('plate' + t), s('shell' + t)), input('kitpierce' + i)),
            ),
          ),
        ),
      )

    if (g.expansion) {
      const amount = input('skillPower' + i),
        kind = (k: string) => eq(input('ability' + i), k)

      const pay = lift(sub(0, input('skillCost' + i)))
      const can = op('gte', s('lift'), input('skillCost' + i))

      const guardTeam = kind('guard-team'),
        restoreTeam = kind('restore-team'),
        sweep = kind('sweep')

      const targetSkill = or(
        kind('work-strike'),
        kind('strip-strike'),
        kind('pierce-crush'),
        kind('sleep'),
      )

      for (const t of mob) {
        move('hit' + t, live(t), [use('last'), strike(t, power), lift(1)])
        const once = 'special' + i + t
        const work = kind('work-strike')
        const strip = kind('strip-strike')
        const asleep = kind('sleep')
        const pierce = kind('pierce-crush')

        const steps = [
          pay,
          use('last'),
          set('plate' + t, iff(strip, 0, s('plate' + t))),
          set('shell' + t, iff(strip, 0, s('shell' + t))),
          set(
            'foe' + t,
            loss(
              foe(t),
              iff(
                asleep,
                amount,
                iff(
                  pierce,
                  add(power, amount),
                  max(
                    1,
                    sub(
                      add(add(power, amount), s('solo')),
                      loss(add(s('plate' + t), s('shell' + t)), input('kitpierce' + i)),
                    ),
                  ),
                ),
              ),
            ),
          ),
          set(
            'skip' + t,
            or(
              s('skip' + t),
              and(pierce, eq(intent(t), 'X')),
              and(asleep, eq(input('boss' + t), false)),
            ),
          ),
          set('soft' + t, or(s('soft' + t), and(asleep, input('boss' + t)))),
          { type: 'emit', event: once },
        ]

        triggers[once] = [
          {
            when: and(work, gt(input('need'), s('work'))),
            effects: [set('work', min(input('need'), add(s('work'), 2))), use('complete')],
          },
        ]
        move('skill' + t, and(can, live(t), targetSkill), steps)
      }

      triggers['team' + i] = [
        { when: sweep, effects: [use('last'), ...mob.map((t) => strike(t, add(power, amount)))] },
        { when: restoreTeam, effects: team.map((j) => heal(j, add(amount, input('kitmed' + i)))) },
        { when: guardTeam, effects: team.map((j) => protect(j, amount)) },
      ]
      move('skill', and(can, or(guardTeam, and(sweep, hasTargets), and(restoreTeam, injured))), [
        pay,
        { type: 'emit', event: 'team' + i },
      ])
    } else {
      const can = op('gte', s('lift'), skill.cost)

      for (const t of mob) {
        move('hit' + t, live(t), [use('last'), strike(t, power), lift(1)])

        if (skill.action === 'pierce-crush')
          move('skill' + t, and(live(t), can), [
            lift(-skill.cost),
            set('foe' + t, loss(foe(t), add(power, skill.power))),
            set('skip' + t, or(s('skip' + t), eq(intent(t), 'X'))),
          ])
      }

      if (skill.action === 'sweep')
        move('skill', and(hasTargets, can), [
          lift(-skill.cost),
          use('last'),
          ...mob.map((t) => strike(t, add(power, skill.power))),
        ])
      else if (skill.action === 'restore-team')
        move('skill', and(injured, can), [
          lift(-skill.cost),
          ...team.map((j) => heal(j, add(skill.power, input('kitmed' + i)))),
        ])
      else if (skill.action !== 'pierce-crush')
        throw new EditorApiError('campaign_compile', 'Unsupported crew skill ' + skill.action)
    }

    move('work', gt(input('need'), s('work')), [
      set('work', min(input('need'), add(s('work'), add(2, input('kitwork' + i))))),
      use('complete'),
      protect(i, 5),
      lift(1),
    ])
    move('brace', true, [protect(i, add(15, input('kitguard' + i))), lift(2)])
    move('tea', gt(s('tea'), 0), [
      set('tea', sub(s('tea'), 1)),
      lift(5),
      ...team.map((j) => protect(j, 4)),
    ])
    move('salve', and(gt(s('salve'), 0), injured), [
      set('salve', sub(s('salve'), 1)),
      use('lowest'),
      ...team.map((j) => heal(j, add(18, input('kitmed' + i)), eq(s('target'), j))),
    ])

    for (const j of team)
      if (j > i)
        actions['swap' + i + j] = {
          requires: and(ready, s('free')),
          effects: [
            set('old', lane(i)),
            set('lane' + i, lane(j)),
            set('lane' + j, s('old')),
            set('free', false),
          ],
        }
  }

  prepare.push(use('forecast'))
  const resolve: Fields[] = []

  const any = or(...team.map(alive))

  // Evaluate the shared response only for a standing, uninterrupted opponent.
  init('code', '')
  init('force', 0)
  init('aim', 0)
  const event = (symbol: string) => eq(s('code'), symbol)
  const atk = s('force')
  const score = (i: number) => iff(event('W'), health(i), iff(eq(lane(i), s('aim')), 0, 1))

  const attack = iff(
    event('A'),
    floor(add(mul(atk, 0.61), 0.999)),
    iff(event('D'), floor(add(mul(atk, 0.6), 0.999)), iff(event('X'), add(atk, 6), atk)),
  )

  const enemy: Fields[] = [
    set('aim', iff(event('M'), 1, iff(or(event('D'), event('R')), 2, 0))),
    ...choose(alive, score, lane),
    lift(iff(event('D'), -2, 0)),
    set('force', attack),
  ]

  for (const i of team)
    enemy.push(...damage(i, iff(or(event('A'), eq(s('target'), i)), s('force'), 0)))
  const restore = choose(live, foe, (i) => i)

  for (const j of mob)
    restore.push(set('foe' + j, iff(eq(s('target'), j), min(s('max' + j), add(foe(j), 8)), foe(j))))
  triggers.response = [
    { when: event('H'), effects: restore },
    { when: and(eq(event('H'), false), eq(event('S'), false)), effects: enemy },
  ]

  for (const t of mob) {
    const active = and(live(t), eq(s('skip' + t), false), any)
    triggers['turn' + t] = [
      {
        when: active,
        effects: [
          set(
            'force',
            iff(s('soft' + t), floor(op('divide', add(s('attack' + t), 1), 2)), s('attack' + t)),
          ),
          set('code', intent(t)),
          { type: 'emit', event: 'response' },
        ],
      },
    ]
    resolve.push(
      set('shell' + t, iff(and(active, eq(intent(t), 'S')), 4, 0)),
      { type: 'emit', event: 'turn' + t },
      set('skip' + t, false),
      set('soft' + t, false),
    )
  }

  const even = eq(mod(s('round'), 2), 0)
  const terrain = (k: string) => eq(input('terrain'), k)
  resolve.push(lift(iff(terrain('fog'), -1, 0)), set('target', iff(live(0), 0, iff(live(1), 1, 2))))

  for (const t of mob)
    resolve.push(
      set(
        'foe' + t,
        iff(
          and(terrain('tide'), even, gt(input('need'), s('work')), eq(s('target'), t)),
          min(s('max' + t), add(foe(t), 5)),
          foe(t),
        ),
      ),
    )

  for (const i of team) {
    resolve.push(
      ...damage(
        i,
        iff(
          and(terrain('heat'), even),
          3,
          iff(and(terrain('spark'), eq(mod(s('round'), 3), 0), eq(lane(i), 1)), 9, 0),
        ),
      ),
      set('lane' + i, iff(and(terrain('draft'), even), sub(2, lane(i)), lane(i))),
      set('guard' + i, 0),
      set('spent' + i, false),
      set(
        'power' + i,
        add(s('power' + i), iff(and(alive(i), gt(s('round'), 8), gt(14, s('round'))), 1, 0)),
      ),
    )
  }

  resolve.push(set('round', add(s('round'), 1)), set('free', true), use('forecast'))
  actions.respond = {
    requires: and(ready, ...team.map((i) => or(s('spent' + i), eq(health(i), 0)))),
    effects: resolve,
    resolve: [{ when: eq(any, false), outcome: 'loss', fields: {} }],
  }

  return {
    inputs,
    state,
    namedEffects,
    triggers,
    actions,
    outcomes: { victory: { fields: { tea: 'number', salve: 'number' } }, loss: { fields: {} } },
  }
}

export function battleRows(g: Journey, f: Fight, title: (k: string) => string) {
  const names = team.map((i) =>
    g.expansion ? 'Crew ' + (i + 1) : title(participant(g, i).key).slice(0, 40),
  )

  const rows: Fields[] = [
    row(
      4,
      act('prepare', 'Take positions'),
      value('round', 'Round'),
      value('lift', 'Lift'),
      value('work', 'Work / ' + f.work),
    ),
  ]

  for (const [t, slot] of f.slots.entries())
    rows.push(
      row(
        4,
        value('foe' + t, t + 1 + ' · ' + title(slot.foe).slice(0, 60)),
        value('intent' + t, 'Intent'),
        value('skip' + t, 'Interrupted'),
        value('shell' + t, 'Shell'),
      ),
    )

  for (const i of team) {
    const { skill } = participant(g, i)
    const targets = f.slots.map((_, t) => act('hit' + t + i, 'Strike ' + (t + 1)))

    const skills = g.expansion
      ? [
          act('skill' + i, 'Team ability'),
          ...f.slots.map((_, t) => act('skill' + t + i, 'Ability → ' + (t + 1))),
        ]
      : skill.action === 'pierce-crush'
        ? f.slots.map((_, t) => act('skill' + t + i, skill.name + ' ' + (t + 1)))
        : [act('skill' + i, skill.name)]

    if (g.expansion)
      rows.push(
        row(
          3,
          value('member' + i, 'Member'),
          value('skillName' + i, 'Ability'),
          value('skillCost' + i, 'Lift cost'),
        ),
      )
    rows.push(
      {
        heading: names[i],
        ...row(
          4,
          value('health' + i, 'HP'),
          value('guard' + i, 'Guard'),
          value('lane' + i, 'Lane'),
          value('spent' + i, 'Spent'),
        ),
      },
      row(3, ...targets, ...skills),
      row(
        4,
        act('brace' + i, 'Brace'),
        act('work' + i, 'Work'),
        act('tea' + i, 'Tea'),
        act('salve' + i, 'Salve'),
      ),
    )
  }

  rows.push(
    row(3, value('tea', 'Tea'), value('salve', 'Salve'), value('free', 'Free swap')),
    row(
      3,
      ...['01', '02', '12'].map((pair) =>
        act('swap' + pair, 'Swap ' + names[Number(pair[0])] + ' / ' + names[Number(pair[1])]),
      ),
    ),
    row(1, act('respond', 'Resolve enemy intents')),
  )

  return rows
}

export function mechanism(p: Puzzle) {
  const { rule } = p

  if (rule.type === 'machine')
    throw new EditorApiError('campaign_compile', 'State machines use persistent puzzle scenes.')
  const initial = rule.type === 'sequence' ? 0 : rule.initial[0]
  const actions: Fields = {}
  actions.reset = { effects: [set('step', initial)] }

  const cells = p.buttons.map((label, i) => {
    let next: X = 0,
      goal: number,
      valid: X = true

    if (rule.type === 'sequence') {
      goal = rule.order.length

      for (const [position, n] of rule.order.entries())
        if (i === n) next = iff(eq(s('step'), position), position + 1, next)
    } else {
      goal = rule.goal[0]
      next = sub(s('step'), rule.transfer[i]!)
      valid = and(op('gte', next, 0), op('lte', next, rule.initial[0] + rule.initial[1]))
    }

    actions['pull' + i] = {
      requires: valid,
      effects: [set('step', next)],
      resolve: [{ when: eq(s('step'), goal), outcome: 'solved', fields: {} }],
    }

    return act('pull' + i, label)
  })

  const rows = [
    row(
      2,
      value('step', rule.type === 'sequence' ? 'Sequence' : 'Left reservoir'),
      act('reset', 'Reset'),
    ),
    row(2, ...cells),
  ]

  return {
    rules: {
      inputs: {},
      state: { step: { type: 'number', initial } },
      actions,
      outcomes: { solved: { fields: {} } },
    },
    rows,
  }
}
