import { z } from 'zod'

const key = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/)
const small = z.int().min(0).max(1000)
const amount = z.int().min(0).max(1000000)
const line = z.string().trim().min(1).max(4096)

const test = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('done'), key }),
  z.strictObject({ op: z.literal('rank'), min: small }),
  z.strictObject({ op: z.literal('watch'), value: small }),
  z.strictObject({ op: z.literal('has'), item: key, min: amount.min(1) }),
])

// An empty conjunction means always. Each list has a fixed, shallow upper bound.
const when = z.array(test).max(8)

const effect = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('give'), item: key, count: amount.min(1) }),
  z.strictObject({ op: z.literal('show'), scene: key }),
  z.strictObject({ op: z.literal('decide'), vote: key }),
  z.strictObject({ op: z.literal('trust'), delta: z.int().min(-10).max(10) }),
  z.strictObject({ op: z.literal('log'), text: line }),
])

const actions = z.array(effect).max(12)

const crossing = z.strictObject({
  key,
  from: key,
  to: key,
  direction: z.enum(['forward', 'both']),
  cost: small.min(1),
  when,
  blocked: line,
})

const stat = z.strictObject({
  hp: small.optional(),
  power: small.optional(),
  work: small.optional(),
  lift: small.optional(),
  med: small.optional(),
  armor: small.optional(),
  guard: small.optional(),
  pierce: small.optional(),
})

const choice = z.strictObject({ key, label: line, effects: actions })
const event = z.strictObject({ key, at: key, when, win: actions })

const skill = z.strictObject({
  name: line,
  cost: small,
  action: z.enum([
    'pierce-crush',
    'sweep',
    'restore-team',
    'guard-team',
    'sleep',
    'work-strike',
    'strip-strike',
  ]),
  power: small,
})

const fighter = z.strictObject({ key, hp: small.min(1), power: small, skill })

const foe = z.strictObject({
  key,
  hp: small.min(1),
  attack: small,
  plate: small,
  pattern: z.string().regex(/^[FMRAXDHWS]{1,32}$/),
  boss: z.boolean(),
})

const fight = event.extend({
  slots: z
    .array(z.strictObject({ key, foe: key }))
    .min(1)
    .max(8),
  terrain: z.enum(['quiet', 'draft', 'tide', 'fog', 'heat', 'spark']),
  work: small,
  bonus: z.enum([
    'none',
    'guard',
    'interrupt',
    'heal',
    'strip',
    'lift-guard',
    'breach',
    'blast',
    'inspire',
  ]),
  bonusPower: small,
  enemyRank: z.union([z.literal('party'), small]),
  exit: z.literal('no-enemies-and-work'),
  optional: z.boolean(),
})

const puzzle = event.extend({
  hint: line,
  clue: line,
  buttons: z.array(line).min(1).max(8),
  rule: z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('machine'),
      states: z
        .array(
          z.strictObject({ text: line, next: z.array(z.int().min(-2).max(255)).min(1).max(8) }),
        )
        .min(1)
        .max(256),
    }),
    z.strictObject({
      type: z.literal('sequence'),
      order: z.array(small).min(1).max(8),
      wrong: z.literal('reset'),
    }),
    z.strictObject({
      type: z.literal('balance'),
      initial: z.tuple([small, small]),
      goal: z.tuple([small, small]),
      transfer: z.array(z.int().min(-100).max(100)).min(1).max(8),
    }),
  ]),
})

const activities = z.strictObject({
  towns: z.array(key).max(64),
  currency: key,
  stock: z.array(z.strictObject({ item: key, price: amount.min(1) })).max(64),
  observations: z
    .array(z.strictObject({ key, at: key, watch: small, clue: line, story: line, drop: key }))
    .max(64),
  recruits: z.array(z.strictObject({ key, at: key, rank: small, text: line })).max(16),
  jobs: z
    .array(
      z.strictObject({
        key,
        steps: z
          .array(z.strictObject({ key, at: key, label: line, text: line }))
          .min(2)
          .max(24),
        endings: z.array(choice).length(2),
      }),
    )
    .max(32),
})

const expansion = z.strictObject({
  title: line,
  destination: key,
  finale: key,
  afterword: z
    .strictObject({
      completeCollection: line,
      trust: z
        .array(z.strictObject({ min: z.int(), text: line }))
        .min(1)
        .max(8),
      otherwise: line,
    })
    .optional(),
  recipes: z
    .array(z.strictObject({ item: key, cost: amount, need: z.array(key).min(1).max(16) }))
    .max(32),
  residents: z
    .array(z.strictObject({ key, at: key, line, reply: line, rank: small, returning: line }))
    .max(64),
  guide: z.array(z.strictObject({ key, title: line, text: line, at: key.optional() })).max(384),
  finds: z.array(z.strictObject({ fight: key, text: line })).max(64),
  endings: z
    .array(
      z.strictObject({
        key,
        rank: small,
        trust: z.int().optional(),
        finds: small,
        jobs: z.array(key).max(32),
        label: line,
        text: line,
        year: line,
      }),
    )
    .min(1)
    .max(16),
  echoes: z
    .array(
      z.strictObject({ key, unresolved: line.optional(), choices: z.array(line).min(1).max(8) }),
    )
    .max(128),
  samples: z
    .array(
      z.strictObject({
        key,
        title: line,
        pitch: line,
        at: key,
        vote: key.optional(),
        watch: amount,
        done: z.array(key).max(256),
        decisions: z.array(z.strictObject({ vote: key, choice: key })).max(32),
        jobs: z.array(z.strictObject({ job: key, choice: key })).max(32),
        bag: z.array(z.strictObject({ item: key, count: amount })).max(128),
        roster: z.array(key).max(16),
        answers: z.array(z.strictObject({ scene: key, choice: key })).max(64),
        observations: z.array(key).max(64),
      }),
    )
    .max(16),
})

const schema = z.strictObject({
  expansion: expansion.optional(),
  activities: activities.optional(),
  version: z.literal(1),
  scope: z.enum(['pilot', 'full']),
  sources: z
    .array(z.strictObject({ key, id: z.uuid() }))
    .min(1)
    .max(256),
  start: z.strictObject({
    at: key,
    watch: amount,
    period: small.min(1),
    mode: z.enum(['standard', 'gentle']),
    party: z.array(key).min(1).max(8),
    scene: key,
  }),
  places: z
    .array(z.strictObject({ key, boundary: z.boolean() }))
    .min(1)
    .max(256),
  items: z
    .array(z.strictObject({ key, initial: amount, unique: z.boolean(), mods: stat }))
    .max(128),
  crew: z.array(fighter).min(1).max(16),
  foes: z.array(foe).max(128),
  scaling: z.strictObject({
    crewHealth: small,
    powerInterval: small.min(1),
    foeHealthPerThousand: small,
    foeAttackInterval: small.min(1),
    gentlePercent: small.max(100),
    gentleReduction: small,
    lift: small,
    liftCap: small,
    healEvery: small.min(1),
    healItem: key,
  }),
  roads: z.array(crossing).max(512),
  fights: z.array(fight).max(128),
  puzzles: z.array(puzzle).max(64),
  votes: z
    .array(z.strictObject({ key, at: key, question: line, choices: z.array(choice).length(2) }))
    .max(64),
  scenes: z
    .array(
      z.strictObject({ key, setting: key, text: line, choices: z.array(choice).min(1).max(8) }),
    )
    .min(1)
    .max(64),
  triggers: z.array(z.strictObject({ key, rank: small.min(1), scene: key })).max(64),
  required: z.strictObject({
    triggers: z.array(key).max(64),
    opponents: z.array(z.strictObject({ fight: key, slot: key, foe: key })).max(1024),
  }),
  panels: z.array(z.strictObject({ sheet: key, key, role: key, at: key })).max(256),
})

export type Journey = z.infer<typeof schema>

export type Gate = z.infer<typeof when>

export type Action = z.infer<typeof effect>

export type StateView = {
  done: ReadonlySet<string>
  rank: number
  watch: number
  items: ReadonlyMap<string, number>
}

export function allows(conditions: Gate, s: StateView) {
  return conditions.every((t) => {
    switch (t.op) {
      case 'done':
        return s.done.has(t.key)
      case 'rank':
        return s.rank >= t.min
      case 'watch':
        return s.watch === t.value
      case 'has':
        return (s.items.get(t.item) ?? 0) >= t.min
    }
  })
}

export function checkJourney(g: Journey) {
  const errors: string[] = []
  const fail = (field: string, msg: string) => errors.push(field + ' · ' + msg)

  function unique(values: (string | number)[], field: string) {
    if (new Set(values).size !== values.length) fail(field, 'Duplicate identity')
  }

  const keys = (rows: { key: string }[]) => rows.map((r) => r.key)
  const source = new Set(keys(g.sources))

  const need = (set: ReadonlySet<string>, field: string, k: string) => {
    if (!set.has(k)) fail(field, 'Unresolved ' + k)
  }

  const refs = (rows: { key: string }[], field: string) => {
    const a = keys(rows)
    unique(a, field)

    for (const k of a) need(source, field, k)

    return new Set(a)
  }

  unique(keys(g.sources), 'sources')
  unique(
    g.sources.map((r) => r.id),
    'sources.id',
  )

  const places = refs(g.places, 'places'),
    items = refs(g.items, 'items'),
    crew = refs(g.crew, 'crew'),
    foes = refs(g.foes, 'foes')

  const events = [...g.fights, ...g.puzzles]

  const done = refs([...events, ...g.votes], 'events'),
    scenes = refs(g.scenes, 'scenes'),
    votes = new Set(keys(g.votes))

  need(places, 'start.at', g.start.at)
  need(scenes, 'start.scene', g.start.scene)
  need(items, 'scaling.healItem', g.scaling.healItem)
  unique(g.start.party, 'start.party')

  for (const k of g.start.party) need(crew, 'start.party', k)

  if (g.scaling.lift > g.scaling.liftCap) fail('scaling', 'Initial Lift exceeds cap')

  for (const item of g.items)
    if (item.unique && item.initial > 1) fail(item.key, 'Unique item duplicated')
  const endpoints = new Set<string>()

  const test = (when: Gate, k: string) => {
    for (const t of when) {
      if (t.op === 'done') need(done, k, t.key)

      if (t.op === 'watch' && t.value >= g.start.period) fail(k, 'Watch outside period')

      if (t.op === 'has') need(items, k, t.item)
    }
  }

  unique(keys(g.roads), 'roads')

  for (const r of g.roads) {
    need(places, r.key, r.from)
    need(places, r.key, r.to)
    test(r.when, r.key)
    const pair = [r.from, r.to].sort().join('/')

    if (r.from === r.to || endpoints.has(pair)) fail(r.key, 'Duplicate or self crossing')
    endpoints.add(pair)
  }

  const voted = new Map<string, string>()

  function effects(list: Action[], k: string, at?: string) {
    for (const a of list) {
      if (a.op === 'give') need(items, k, a.item)

      if (a.op === 'show') need(scenes, k, a.scene)

      if (a.op === 'decide') {
        need(votes, k, a.vote)

        if (!at || g.votes.find((v) => v.key === a.vote)?.at !== at || voted.has(a.vote))
          fail(k, 'Invalid or repeated vote trigger')
        voted.set(a.vote, k)
      }
    }

    if (list.filter((a) => a.op === 'show' || a.op === 'decide').length > 1)
      fail(k, 'Conflicting transitions')
  }

  const extra = g.activities

  if (extra) {
    unique(extra.towns, 'towns')

    for (const town of extra.towns) need(places, 'town', town)
    need(items, 'currency', extra.currency)

    if (g.items.some((i) => i.key === extra.currency && i.unique))
      fail('currency', 'Currency must be stackable')
    unique(
      extra.stock.map((s) => s.item),
      'stock',
    )

    for (const stock of extra.stock) {
      need(items, 'stock', stock.item)

      if (stock.item === extra.currency) fail('stock', 'Cannot buy currency')
    }

    refs(extra.recruits, 'recruits')
    refs(extra.jobs, 'jobs')
    refs(extra.observations, 'observations')

    for (const recruit of extra.recruits) {
      need(places, recruit.key, recruit.at)
      need(crew, recruit.key, recruit.key)

      if (g.start.party.includes(recruit.key)) fail(recruit.key, 'Already in starting crew')
    }

    for (const obs of extra.observations) {
      need(places, obs.key, obs.at)
      need(items, obs.key, obs.drop)

      if (obs.watch >= g.start.period) fail(obs.key, 'Observation outside period')
    }

    for (const job of extra.jobs) {
      unique(keys(job.steps), job.key)
      unique(keys(job.endings), job.key)

      for (const step of job.steps) need(places, job.key, step.at)

      for (const ending of job.endings) effects(ending.effects, job.key)
    }
  }

  if (g.expansion) {
    const x = g.expansion
    need(places, 'destination', x.destination)

    const battles = new Set(keys(g.fights)),
      jobs = new Set(keys(extra?.jobs ?? []))

    need(battles, 'finale', x.finale)

    if (!extra) fail('activities', 'Required by expansion')
    unique(keys(x.residents), 'residents')
    unique(keys(x.guide), 'guide')
    unique(keys(x.endings), 'endings')
    unique(keys(x.samples), 'samples')
    unique(keys(x.echoes), 'echoes')
    unique(
      x.recipes.map((r) => r.item),
      'recipes',
    )
    unique(
      x.finds.map((r) => r.fight),
      'finds',
    )

    for (const entry of x.guide) if (entry.at) need(places, entry.key, entry.at)

    for (const r of x.residents) {
      need(source, 'residents', r.key)
      need(places, r.key, r.at)
    }

    for (const f of x.finds) need(battles, 'finds', f.fight)

    for (const recipe of x.recipes) {
      need(items, 'recipes', recipe.item)

      if (!g.items.find((i) => i.key === recipe.item)?.unique)
        fail('recipes', 'Crafted items must be unique')

      for (const i of recipe.need) {
        need(items, recipe.item, i)

        if (i === extra?.currency || i === recipe.item) fail(recipe.item, 'Invalid ingredient')
      }
    }

    for (const end of x.endings) {
      need(source, 'endings', end.key)

      for (const job of end.jobs) need(jobs, end.key, job)

      if (end.rank > g.votes.length || end.finds > x.finds.length)
        fail(end.key, 'Unreachable ending threshold')
    }

    const choices = new Map([...g.scenes, ...g.votes].map((v) => [v.key, keys(v.choices)]))

    for (const job of extra?.jobs ?? []) choices.set(job.key, keys(job.endings))

    for (const echo of x.echoes)
      if (choices.get(echo.key)?.length !== echo.choices.length)
        fail(echo.key, 'Incomplete consequence choices')

    for (const sample of x.samples) {
      need(places, sample.key, sample.at)

      if (sample.vote) need(votes, sample.key, sample.vote)
      unique(sample.done, sample.key)
      const solved = new Set(keys(events))

      for (const k of sample.done) need(solved, sample.key, k)

      for (const k of sample.roster) need(crew, sample.key, k)

      for (const k of sample.observations)
        need(new Set(keys(extra?.observations ?? [])), sample.key, k)

      for (const row of sample.bag) need(items, sample.key, row.item)
      const picks = [...sample.decisions, ...sample.jobs, ...sample.answers]
      unique(
        picks.map((r) => ('vote' in r ? r.vote : 'job' in r ? r.job : r.scene)),
        sample.key,
      )

      for (const pick of picks) {
        const name = 'vote' in pick ? pick.vote : 'job' in pick ? pick.job : pick.scene
        need('vote' in pick ? votes : 'job' in pick ? jobs : scenes, sample.key, name)

        if (!choices.get(name)?.includes(pick.choice)) fail(sample.key, 'Unknown choice')
      }
    }
  }

  for (const e of events) {
    need(places, e.key, e.at)
    test(e.when, e.key)
    effects(e.win, e.key, e.at)
  }

  const actual: string[] = []

  for (const f of g.fights) {
    unique(keys(f.slots), f.key + '.slots')

    for (const s of f.slots) {
      need(foes, f.key, s.foe)
      actual.push([f.key, s.key, s.foe].join('/'))
    }
  }

  const compare = (a: string[], b: string[], field: string) => {
    const left = new Set(a),
      right = new Set(b)

    unique(b, field)

    for (const k of left) if (!right.has(k)) fail(field, 'Unexpected ' + k)

    for (const k of right) if (!left.has(k)) fail(field, 'Missing ' + k)
  }

  compare(
    actual,
    g.required.opponents.map((r) => [r.fight, r.slot, r.foe].join('/')),
    'required.opponents',
  )

  for (const p of g.puzzles) {
    const r = p.rule

    if (r.type === 'machine') {
      const reached = new Set([0])
      let goal = false

      for (const n of reached) {
        const row = r.states[n]

        if (!row || row.next.length !== p.buttons.length) {
          fail(p.key, 'Incomplete machine')
          continue
        }

        for (const target of row.next) {
          if (target === -1) goal = true
          else if (target >= 0) reached.add(target)
        }
      }

      if (!goal || reached.size !== r.states.length)
        fail(p.key, 'Unreachable machine state or solution')
    } else if (r.type === 'sequence') {
      unique(r.order, p.key)

      if (r.order.some((i) => i >= p.buttons.length)) fail(p.key, 'Unknown sequence input')
    } else if (
      r.initial[0] + r.initial[1] !== r.goal[0] + r.goal[1] ||
      r.transfer.length !== p.buttons.length ||
      r.transfer.includes(0)
    )
      fail(p.key, 'Invalid transfer')
  }

  for (const v of [...g.votes, ...g.scenes]) {
    if ('setting' in v) need(places, v.key, v.setting)
    else {
      need(places, v.key, v.at)

      if (!voted.has(v.key)) fail(v.key, 'Missing decision trigger')
    }

    unique(keys(v.choices), v.key)

    for (const c of v.choices) effects(c.effects, c.key)
  }

  unique(keys(g.triggers), 'triggers')
  unique(
    g.triggers.map((t) => t.rank),
    'triggers.rank',
  )
  compare(keys(g.triggers), g.required.triggers, 'required.triggers')

  for (let i = 1; i <= g.votes.length; i++)
    if (!g.triggers.some((t) => t.rank === i)) fail('triggers', 'Missing release ' + i)

  for (const t of g.triggers) need(scenes, t.key, t.scene)

  if (g.scope === 'full' && g.places.some((p) => p.boundary))
    fail('places', 'Release cannot omit destinations')
  unique(
    g.panels.map((p) => p.role + '/' + p.at),
    'panels',
  )

  for (const p of g.panels) {
    need(source, 'panels', p.sheet)
    need(source, 'panels', p.at)
  }

  return errors
}

export const mechanicSchema = schema.superRefine((g, ctx) => {
  for (const reason of checkJourney(g).slice(0, 40))
    ctx.addIssue({ code: 'custom', message: reason })
})

export function missingPin(
  g: Journey,
  links: readonly { id: string; relation: string }[],
  address: (id: string) => string,
) {
  const visible = new Set(
    links
      .filter((l) => l.relation === 'references' || l.relation === 'uses')
      .map((l) => address(l.id)),
  )

  return g.sources.find((s) => !visible.has(s.id))?.key
}
