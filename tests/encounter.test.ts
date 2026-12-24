import {
  EncounterActions,
  simulateEncounter,
  presentEncounter,
  GameEncounters,
  MapStoryState,
  type EncounterRules,
} from '@ancadeba/game-runtime'
import { readFileSync, writeFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { describe, expect, it } from 'vite-plus/test'
import {
  encounterSetupSchema,
  encounterViewSchema,
  encounterViewIssues,
  encounterViewComponentSchema,
  gameplaySaveDefinition,
  type EncounterCell,
  encounterOrigins,
  resolveEncounterProject,
  encounterProjectSchema,
  type EncounterLibrary,
  type EncounterScenario,
  type EncounterProject,
  resolvedEncounterSchema,
  encounterActionSchemaFor,
  encounterResultSchemaFor,
  publicEncounterState,
  gameRulesSchema,
  sceneSchema,
  type EncounterSetup,
  type EncounterActionRequest,
  type EncounterDefinition,
  type EncounterExpression,
} from '@ancadeba/schemas'

const version = '1.0.0'

const state = (field: string) => ({ scope: 'state', field }) as const
const input = (field: string) => ({ scope: 'input', field }) as const
const actor = (field: string) => ({ scope: 'actor', field }) as const
const target = (field: string) => ({ scope: 'target', field }) as const
const arg = (field: string) => ({ scope: 'arg', field }) as const

const add = (left: EncounterExpression, right: EncounterExpression) =>
  ({ op: 'add', left, right }) as const

const minus = (left: EncounterExpression, right: EncounterExpression) =>
  ({ op: 'subtract', left, right }) as const

const positive = (left: EncounterExpression) => ({ op: 'gt', left, right: 0 }) as const

const bonus = (condition: EncounterExpression) =>
  ({ op: 'if', condition, then: 1, else: 0 }) as const

const power = add(
  actor('attack'),
  add(bonus(input('spoon')), bonus({ op: 'gte', left: input('rank'), right: 5 })),
)

const party = {
  'schema-version': version,
  id: 'crew',
  inputs: {
    mode: 'string',
    rank: 'number',
    spoon: 'boolean',
    limit: 'number',
    jobs: 'number',
    workAvailable: 'boolean',
    stamina: 'number',
    beat: 'number',
    hazardInterval: 'number',
    hazardDamage: 'number',
  },
  state: {
    stamina: { type: 'number', initial: { input: 'stamina' } },
    beat: { type: 'number', initial: { input: 'beat' }, bounds: { min: 0, max: 6 } },
    jobsLeft: { type: 'number', initial: { input: 'jobs' } },
    canWork: { type: 'boolean', initial: { input: 'workAvailable' } },
    round: { type: 'number', initial: 1 },
    supplyAvailable: { type: 'boolean', initial: true },
  },
  roles: {
    hero: { min: 3, max: 3, fields: { ready: 'boolean', attack: 'number' } },
    foe: { min: 1, max: 3, fields: { creature: 'string', hp: 'number' } },
  },
  phases: ['choose', 'respond', 'resolve'],
  namedEffects: {
    spendMove: { actor: 'hero', effects: [{ type: 'set', to: actor('ready'), value: false }] },
  },
  actions: {
    hit: {
      actor: 'hero',
      target: 'foe',
      phase: 'choose',
      requires: { op: 'and', left: actor('ready'), right: positive(target('hp')) },
      effects: [
        {
          type: 'set',
          to: target('hp'),
          value: { op: 'max', left: 0, right: minus(target('hp'), power) },
        },
        {
          type: 'set',
          to: state('beat'),
          value: { op: 'min', left: 6, right: add(state('beat'), 1) },
        },
        { type: 'use', name: 'spendMove' },
      ],
    },
    work: {
      actor: 'hero',
      phase: 'choose',
      when: { state: 'canWork', equals: true },
      requires: { op: 'and', left: actor('ready'), right: positive(state('jobsLeft')) },
      effects: [
        { type: 'set', to: state('beat'), value: minus(state('beat'), 1) },
        { type: 'set', to: state('jobsLeft'), value: minus(state('jobsLeft'), 1) },
        { type: 'set', to: state('canWork'), value: false },
        { type: 'use', name: 'spendMove' },
      ],
    },
    endRound: { phase: 'choose' },
    retreat: { phase: 'choose' },
  },
  outcomes: {
    victory: { fields: { marks: 'number', rounds: 'number' } },
    defeat: { fields: { reason: 'string' } },
    retreat: { fields: {} },
  },
} satisfies EncounterDefinition

const hero = (attack: number) => ({ role: 'hero', fields: { ready: true, attack } })
const foe = (creature: string, hp: number) => ({ role: 'foe', fields: { creature, hp } })

const battles = [
  {
    id: 'b12',
    mode: 'rescue',
    limit: 5,
    jobs: 3,
    enemies: [foe('hare', 14), foe('mite', 10), foe('hare', 14)],
    hazardInterval: 0,
    hazardDamage: 0,
  },
  {
    id: 'b13',
    mode: 'clear',
    limit: 8,
    jobs: 1,
    enemies: [foe('ram', 38), foe('mite', 10)],
    hazardInterval: 0,
    hazardDamage: 0,
  },
  {
    id: 'b22',
    mode: 'hold',
    limit: 5,
    jobs: 0,
    enemies: [foe('pot', 22), foe('fox', 18), foe('eel', 19)],
    hazardInterval: 3,
    hazardDamage: 3,
  },
]

function brindle({
  id,
  mode,
  limit,
  jobs,
  enemies,
  hazardInterval,
  hazardDamage,
}: (typeof battles)[number]): EncounterSetup {
  return {
    definition: party,
    instance: {
      'schema-version': version,
      id,
      definition: 'crew',
      presentation: 'battle',
      inputs: {
        mode,
        rank: 1,
        spoon: false,
        limit,
        jobs,
        workAvailable: jobs > 0,
        stamina: 35,
        beat: 1,
        hazardInterval,
        hazardDamage,
      },
      participants: {
        pip: hero(4),
        vey: hero(3),
        ori: hero(3),
        ...Object.fromEntries(enemies.map((enemy, i) => ['foe' + i, structuredClone(enemy)])),
      },
      routes: {
        victory: { effect: 'pay', bindings: { cash: 'marks' } },
        defeat: { effect: 'fallen', bindings: {} },
        retreat: null,
      },
    },
    catalog: { presentations: ['battle'], effects: { pay: { cash: 'number' }, fallen: {} } },
  }
}

const debate = {
  definition: {
    'schema-version': version,
    id: 'debate',
    inputs: { audience: 'number', proof: 'boolean' },
    state: {
      influence: { type: 'number', initial: { input: 'audience' } },
      credibility: { type: 'number', initial: 10 },
      patience: { type: 'number', initial: 6 },
      hasEvidence: { type: 'boolean', initial: { input: 'proof' } },
    },
    triggers: {
      argued: [
        { effects: [{ type: 'set', to: state('patience'), value: minus(state('patience'), 1) }] },
        {
          when: { op: 'eq', left: state('patience'), right: 0 },
          effects: [{ type: 'set', to: state('hasEvidence'), value: false }],
        },
      ],
    },
    actions: {
      appeal: {
        requires: positive(state('patience')),
        effects: [{ type: 'emit', event: 'argued' }],
      },
      presentEvidence: {
        when: { state: 'hasEvidence', equals: true },
        requires: {
          op: 'and',
          left: positive(state('patience')),
          right: { op: 'gte', left: state('credibility'), right: 2 },
        },
        effects: [
          { type: 'set', to: state('credibility'), value: minus(state('credibility'), 2) },
          {
            type: 'set',
            to: state('influence'),
            value: {
              op: 'clamp',
              min: 0,
              max: 100,
              value: add(state('influence'), add(10, state('credibility'))),
            },
          },
          { type: 'emit', event: 'argued' },
        ],
      },
    },
    outcomes: {
      convinced: { fields: {} },
      compromise: { fields: { trustChange: 'number', promise: 'string' } },
      expelled: { fields: {} },
    },
  },
  instance: {
    'schema-version': version,
    id: 'council',
    definition: 'debate',
    inputs: { audience: 50, proof: false },
    presentation: 'chamber',
    routes: {
      convinced: { effect: 'admit', bindings: {} },
      compromise: {
        effect: 'recordDeal',
        bindings: { delta: 'trustChange', obligation: 'promise' },
      },
      expelled: null,
    },
  },
  catalog: {
    presentations: ['chamber'],
    effects: { admit: {}, recordDeal: { delta: 'number', obligation: 'string' } },
  },
} satisfies EncounterSetup

const lock = {
  definition: {
    'schema-version': version,
    id: 'lockpicking',
    inputs: { attempts: 'number' },
    state: {
      remaining: { type: 'number', initial: { input: 'attempts' } },
      tension: { type: 'boolean', initial: false },
      pinsSet: { type: 'ids', initial: [] },
      pinsLeft: { type: 'ids', initial: ['outer', 'inner'], private: true },
    },
    actions: {
      applyTension: {
        requires: positive(state('remaining')),
        effects: [{ type: 'set', to: state('tension'), value: true }],
      },
      lift: {
        args: { pin: 'number' },
        when: { state: 'tension', equals: true },
        effects: [
          { type: 'set', to: state('remaining'), value: minus(state('remaining'), 1) },
          { type: 'set', to: state('tension'), value: false },
          {
            type: 'move',
            from: 'pinsLeft',
            to: 'pinsSet',
            item: { op: 'at', left: state('pinsLeft'), right: arg('pin') },
          },
        ],
      },
    },
    outcomes: { opened: { fields: {} }, jammed: { fields: { toolBroken: 'boolean' } } },
  },
  instance: {
    'schema-version': version,
    id: 'cellar',
    definition: 'lockpicking',
    inputs: { attempts: 3 },
    presentation: 'pins',
    routes: {
      opened: { effect: 'unlock', bindings: {} },
      jammed: { effect: 'wear', bindings: { consume: 'toolBroken' } },
    },
  },
  catalog: { presentations: ['pins'], effects: { unlock: {}, wear: { consume: 'boolean' } } },
} satisfies EncounterSetup

const duel = {
  definition: {
    'schema-version': version,
    id: 'duel',
    inputs: { seed: 'number', deck: 'ids', hand: 'ids', opponentHand: 'ids' },
    roles: { player: { min: 2, max: 2, fields: { controlsHand: 'boolean' } } },
    state: {
      drawPile: { type: 'ids', initial: { input: 'deck' }, private: true },
      hand: { type: 'ids', initial: { input: 'hand' } },
      otherHand: { type: 'ids', initial: { input: 'opponentHand' }, private: true },
      discard: { type: 'ids', initial: [] },
      selected: { type: 'ids', initial: [], private: true },
    },
    phases: ['choose', 'reveal'],
    actions: {
      draw: {
        actor: 'player',
        phase: 'choose',
        requires: {
          op: 'and',
          left: actor('controlsHand'),
          right: positive({ op: 'count', value: state('drawPile') }),
        },
        effects: [{ type: 'move', from: 'drawPile', to: 'hand' }],
      },
      select: {
        actor: 'player',
        phase: 'choose',
        args: { card: 'string' },
        requires: {
          op: 'and',
          left: actor('controlsHand'),
          right: { op: 'contains', left: state('hand'), right: arg('card') },
        },
        effects: [{ type: 'move', from: 'hand', to: 'selected', item: arg('card') }],
      },
      reveal: { phase: 'reveal' },
    },
    outcomes: {
      scored: { phase: 'reveal', fields: { score: 'number', cards: 'ids' } },
      draw: { fields: {} },
    },
  },
  instance: {
    'schema-version': version,
    id: 'dock',
    definition: 'duel',
    presentation: 'table',
    inputs: { seed: 71, deck: ['reed', 'bell'], hand: ['anchor'], opponentHand: ['salt'] },
    participants: {
      north: { role: 'player', fields: { controlsHand: true } },
      south: { role: 'player', fields: { controlsHand: false } },
    },
    routes: { scored: { effect: 'tally', bindings: { points: 'score' } }, draw: null },
  },
  catalog: { presentations: ['table'], effects: { tally: { points: 'number' } } },
} satisfies EncounterSetup

describe('Encounter authoring contracts', () => {
  it.each([...battles.map(brindle), debate, lock, duel])(
    'keeps the authored source separate for $instance.id',
    (setup) => {
      const json = JSON.stringify(setup)
      const view = resolvedEncounterSchema.parse(JSON.parse(json))
      expect(view.definitionId).toBe(setup.definition.id)
      expect(view.presentation).toBe(setup.instance.presentation)
      expect(encounterSetupSchema.parse(setup)).toEqual(setup)
      expect(resolvedEncounterSchema.safeParse(view).success).toBe(false)
      expect(encounterSetupSchema.safeParse({ ...setup, instance: view }).success).toBe(false)
      expect(JSON.stringify(setup)).toBe(json)
    },
  )

  it('keeps both B12 hares distinct and checks roles before accepting a move', () => {
    const setup = brindle(battles[0]!)
    const view = resolvedEncounterSchema.parse(setup)
    expect(view.state).toMatchObject({ stamina: 35, beat: 1, jobsLeft: 3, round: 1 })
    const request = encounterActionSchemaFor(view)

    for (const target of ['foe0', 'foe2'])
      expect(request.safeParse({ action: 'hit', actor: 'pip', target }).success).toBe(true)
    expect(request.safeParse({ action: 'hit', actor: 'pip', target: 'vey' }).success).toBe(false)
    expect(request.safeParse({ action: 'hit', actor: 'foe0', target: 'pip' }).success).toBe(false)
    expect(request.safeParse({ action: 'hit', actor: 'pip' }).success).toBe(false)
    view.participants.foe0!.fields.hp = 0
    expect(view.participants.foe2!.fields.hp).toBe(14)
    expect(resolvedEncounterSchema.parse(setup).participants.foe0!.fields.hp).toBe(14)
    const victory = { outcome: 'victory', fields: { marks: 3, rounds: 3 } }
    expect(encounterResultSchemaFor(view).parse(victory).campaign).toEqual({
      effect: 'pay',
      args: { cash: 3 },
    })
  })

  it.each(battles)('binds distinct objective inputs and Work eligibility in $id', (battle) => {
    const view = resolvedEncounterSchema.parse(brindle(battle))
    expect(view.inputs).toMatchObject({ mode: battle.mode, limit: battle.limit })
    expect(view.state.jobsLeft).toBe(battle.jobs)
    expect(encounterActionSchemaFor(view).safeParse({ action: 'work', actor: 'vey' }).success).toBe(
      battle.jobs > 0,
    )
  })

  it('routes a compromise without campaign writes or a binary winner', () => {
    const view = resolvedEncounterSchema.parse(debate)
    const action = encounterActionSchemaFor(view)
    expect(action.safeParse({ action: 'appeal' }).success).toBe(true)
    expect(action.safeParse({ action: 'presentEvidence' }).success).toBe(false)
    const result = encounterResultSchemaFor(view)
    expect(
      result.parse({ outcome: 'compromise', fields: { trustChange: -2, promise: 'escort' } })
        .campaign,
    ).toEqual({ effect: 'recordDeal', args: { delta: -2, obligation: 'escort' } })
    expect(result.parse({ outcome: 'expelled', fields: {} }).campaign).toBeNull()
    expect(result.safeParse({ outcome: 'victory', fields: {} }).success).toBe(false)
    expect(
      result.safeParse({ outcome: 'compromise', fields: { trustChange: '-2', promise: 'escort' } })
        .success,
    ).toBe(false)
    expect(view.state.influence).toBe(50)
  })

  it('admits a lock without actors or phases and checks free actions', () => {
    const view = resolvedEncounterSchema.parse(lock)
    expect(view.phase).toBeUndefined()
    expect(view.participants).toEqual({})
    expect(publicEncounterState(view)).toEqual({ remaining: 3, tension: false, pinsSet: [] })
    const request = encounterActionSchemaFor(view)
    expect(request.safeParse({ action: 'applyTension' }).success).toBe(true)
    expect(request.safeParse({ action: 'applyTension', actor: 'ghost' }).success).toBe(false)
    expect(request.safeParse({ action: 'lift', args: { pin: 1 } }).success).toBe(false)
    const taut = encounterActionSchemaFor({ ...view, state: { ...view.state, tension: true } })
    expect(taut.safeParse({ action: 'lift', args: { pin: 1 } }).success).toBe(true)
    expect(taut.safeParse({ action: 'lift', args: { pin: '1' } }).success).toBe(false)
    expect(taut.safeParse({ action: 'lift' }).success).toBe(false)
    expect(
      encounterResultSchemaFor(view).parse({ outcome: 'jammed', fields: { toolBroken: false } })
        .campaign,
    ).toEqual({ effect: 'wear', args: { consume: false } })
  })

  it('separates hidden cards from the public locals and checks reveal boundaries', () => {
    const view = resolvedEncounterSchema.parse(duel)
    expect(view.phase).toBe('choose')
    view.state.unlisted = ['hidden']
    const visible = publicEncounterState(view)
    expect(visible).toEqual({ hand: ['anchor'], discard: [] })
    expect(view.state.otherHand).toEqual(['salt'])
    expect(view.state.drawPile).toEqual(['reed', 'bell'])
    expect(view.state.drawPile).not.toBe(view.inputs.deck)
    expect(visible.hand).not.toBe(view.state.hand)
    const action = encounterActionSchemaFor(view)
    expect(
      action.safeParse({ action: 'select', actor: 'north', args: { card: 'anchor' } }).success,
    ).toBe(true)
    expect(action.safeParse({ action: 'reveal' }).success).toBe(false)
    const score = { outcome: 'scored', fields: { score: 1, cards: ['anchor'] } }
    expect(encounterResultSchemaFor(view).safeParse(score).success).toBe(false)
    const revealed = { ...view, phase: 'reveal' }
    expect(encounterActionSchemaFor(revealed).safeParse({ action: 'reveal' }).success).toBe(true)
    expect(encounterResultSchemaFor(revealed).parse(score).campaign).toEqual({
      effect: 'tally',
      args: { points: 1 },
    })
  })
})

describe('Ordered effects across the four pilots', () => {
  it('changes damage with gear and rank, spends one action and keeps both hare targets separate', () => {
    const setup = brindle(battles[0]!)
    const plain = new EncounterActions(setup)
    const hit = { action: 'hit', actor: 'pip', target: 'foe2' }
    const before = plain.snapshot()
    expect(plain.check(hit)).toEqual({ ok: true })
    expect(plain.snapshot()).toEqual(before)
    expect(plain.apply(hit)).toEqual({ ok: true })
    expect(plain.snapshot().participants.foe2!.fields.hp).toBe(10)
    expect(plain.snapshot().participants.foe0!.fields.hp).toBe(14)
    expect(plain.snapshot().participants.pip!.fields.ready).toBe(false)
    expect(plain.apply(hit)).toMatchObject({ ok: false, code: 'condition' })
    expect(plain.snapshot().history).toHaveLength(1)
    Object.assign(setup.instance.inputs, { rank: 5, spoon: true, beat: 6 })
    const equipped = new EncounterActions(setup)
    expect(equipped.apply(hit).ok).toBe(true)
    expect(equipped.snapshot().participants.foe2!.fields.hp).toBe(8)
    expect(equipped.publicState().beat).toBe(6)
    expect(equipped.apply({ action: 'work', actor: 'vey' }).ok).toBe(true)
    expect(equipped.publicState()).toMatchObject({ beat: 5, jobsLeft: 2, canWork: false })
    const worked = equipped.snapshot()
    expect(equipped.apply({ action: 'work', actor: 'ori' }).ok).toBe(false)
    expect(equipped.snapshot()).toEqual(worked)
  })
  it('rolls back a completed strike and a nested readiness write on a later rejected effect', () => {
    const setup = structuredClone(brindle(battles[0]!))
    setup.definition.actions.hit!.effects!.push({ type: 'require', condition: false })
    const fight = new EncounterActions(setup)
    expect(fight.apply({ action: 'work', actor: 'vey' }).ok).toBe(true)
    const before = fight.snapshot()
    expect(fight.apply({ action: 'hit', actor: 'pip', target: 'foe2' })).toMatchObject({
      ok: false,
      code: 'condition',
    })
    expect(fight.snapshot()).toEqual(before)
  })
  it('stops at zero HP and refuses an already defeated target', () => {
    const setup = brindle(battles[1]!)
    setup.instance.participants!.foe1!.fields.hp = 1
    const fight = new EncounterActions(setup)
    expect(fight.apply({ action: 'hit', actor: 'pip', target: 'foe1' }).ok).toBe(true)
    expect(fight.snapshot().participants.foe1!.fields.hp).toBe(0)
    expect(fight.apply({ action: 'hit', actor: 'vey', target: 'foe1' }).ok).toBe(false)
    expect(fight.snapshot().participants.vey!.fields.ready).toBe(true)
  })
  it('requires proof and charges credibility before calculating influence and firing the listeners in order', () => {
    const proof = { action: 'presentEvidence' }
    expect(new EncounterActions(debate).apply(proof).ok).toBe(false)
    const setup: EncounterSetup = structuredClone(debate)
    setup.instance.inputs.proof = true
    const council = new EncounterActions(setup)
    expect(council.apply(proof).ok).toBe(true)
    expect(council.publicState()).toMatchObject({ credibility: 8, influence: 68, patience: 5 })

    for (let i = 0; i < 4; i++) expect(council.apply(proof).ok).toBe(true)
    expect(council.publicState()).toMatchObject({
      credibility: 0,
      influence: 100,
      patience: 1,
      hasEvidence: true,
    })
    const spent = council.snapshot()
    expect(council.apply(proof).ok).toBe(false)
    expect(council.snapshot()).toEqual(spent)
    expect(council.apply({ action: 'appeal' }).ok).toBe(true)
    expect(council.publicState()).toMatchObject({ patience: 0, hasEvidence: false })
    expect(council.snapshot().history.at(-1)?.events).toEqual(['argued'])
  })
  it('refunds the attempt and restores tension when a later pin lookup fails', () => {
    const puzzle = new EncounterActions(lock)
    expect(puzzle.apply({ action: 'applyTension' }).ok).toBe(true)
    const before = puzzle.snapshot()
    const lift = (pin: number) => puzzle.apply({ action: 'lift', args: { pin } })

    for (const pin of [-1, 0.5, 2])
      expect(lift(pin)).toMatchObject({ ok: false, code: 'collection' })
    expect(puzzle.snapshot()).toEqual(before)
    expect(lift(1).ok).toBe(true)
    expect(puzzle.publicState()).toEqual({ remaining: 2, tension: false, pinsSet: ['inner'] })
    expect(lift(0).ok).toBe(false)
  })
  it('consumes a finite deck once and keeps selected cards private', () => {
    const game = new EncounterActions(duel)
    const draw = { action: 'draw', actor: 'north' }

    for (let i = 0; i < 2; i++) expect(game.apply(draw).ok).toBe(true)
    expect(game.publicState().hand).toEqual(['anchor', 'reed', 'bell'])
    const empty = game.snapshot()
    expect(game.apply(draw).ok).toBe(false)

    const play = (actor: string, card: string) =>
      game.apply({ action: 'select', actor, args: { card } })

    expect(play('north', 'salt').ok).toBe(false)
    expect(play('south', 'anchor').ok).toBe(false)
    expect(game.snapshot()).toEqual(empty)
    expect(play('north', 'bell').ok).toBe(true)
    expect(play('north', 'bell').ok).toBe(false)
    expect(game.publicState()).toEqual({ hand: ['anchor', 'reed'], discard: [] })
    const { state: cards } = game.snapshot()
    expect(cards.selected).toEqual(['bell'])
    expect(
      Object.values(cards)
        .flat()
        .sort((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(['anchor', 'bell', 'reed', 'salt'])
  })
})

// Each malformed fixture must identify the exact author field to correct.
const invalid: [string, (setup: EncounterSetup) => void, string][] = [
  [
    'instance.definition',
    (s) => {
      s.instance.definition = 'lost'
    },
    'Unknown definition lost',
  ],
  [
    'instance.presentation',
    (s) => {
      s.instance.presentation = 'missing'
    },
    'Unknown presentation missing',
  ],
  [
    'instance.inputs.beat',
    (s) => {
      s.instance.inputs.beat = '1'
    },
    'Expected number, received string',
  ],
  [
    'instance.inputs.limit',
    (s) => {
      delete s.instance.inputs.limit
    },
    'Missing number field',
  ],
  [
    'instance.inputs.extra',
    (s) => {
      s.instance.inputs.extra = false
    },
    'Unknown field',
  ],
  [
    'instance.participants.foe0.role',
    (s) => {
      s.instance.participants!.foe0!.role = 'spectator'
    },
    'Unknown role spectator',
  ],
  [
    'instance.participants.foe1.fields.hp',
    (s) => {
      s.instance.participants!.foe1!.fields.hp = false
    },
    'Expected number, received boolean',
  ],
  [
    'instance.participants',
    (s) => {
      delete s.instance.participants!.ori
    },
    'Role hero requires 3 to 3 participants',
  ],
  [
    'definition.actions.hit.target',
    (s) => {
      s.definition.actions.hit!.target = 'ghost'
    },
    'Unknown role ghost',
  ],
  [
    'definition.actions.work.when.state',
    (s) => {
      s.definition.actions.work!.when!.state = 'unknown'
    },
    'Unknown state unknown',
  ],
  [
    'definition.actions.work.when.equals',
    (s) => {
      s.definition.actions.work!.when!.equals = 1
    },
    'Expected boolean',
  ],
  [
    'definition.state.beat.initial',
    (s) => {
      s.definition.state.beat!.initial = { input: 'missing' }
    },
    'Unknown input',
  ],
  [
    'definition.state.stamina.initial',
    (s) => {
      s.definition.state.stamina!.initial = { input: 'mode' }
    },
    'Expected number, received string',
  ],
  [
    'definition.outcomes.victory.phase',
    (s) => {
      s.definition.outcomes.victory!.phase = 'missing'
    },
    'Unknown phase missing',
  ],
  [
    'definition.phases',
    (s) => {
      s.definition.phases = ['choose', 'choose']
    },
    'IDs must be unique',
  ],
  [
    'instance.routes.victory',
    (s) => {
      delete s.instance.routes.victory
    },
    'Missing outcome route',
  ],
  [
    'instance.routes.unknown',
    (s) => {
      s.instance.routes.unknown = null
    },
    'Unknown outcome unknown',
  ],
  [
    'instance.routes.victory.effect',
    (s) => {
      s.instance.routes.victory!.effect = 'lost'
    },
    'Unknown campaign effect lost',
  ],
  [
    'instance.routes.victory.bindings.cash',
    (s) => {
      s.instance.routes.victory!.bindings.cash = 'missing'
    },
    'Unknown result field missing',
  ],
  [
    'instance.routes.victory.bindings.cash',
    (s) => {
      s.catalog.effects.pay!.cash = 'boolean'
    },
    'Expected boolean, received number',
  ],
  [
    'instance.routes.victory.bindings.cash',
    (s) => {
      s.instance.routes.victory!.bindings = {}
    },
    'Missing effect argument',
  ],
  [
    'instance.routes.victory.bindings.surplus',
    (s) => {
      s.instance.routes.victory!.bindings.surplus = 'marks'
    },
    'Unknown effect argument',
  ],
]

describe('Encounter diagnostics', () => {
  it.each(invalid)('reports %s (case %#)', (path, breakSetup, message) => {
    const setup = structuredClone(brindle(battles[0]!))
    breakSetup(setup)
    const parsed = resolvedEncounterSchema.safeParse(setup)
    expect(parsed.error?.issues).toContainEqual(
      expect.objectContaining({ message, path: path.split('.') }),
    )
  })

  it('rejects executable properties, unsafe IDs and undeclared members', () => {
    const view = resolvedEncounterSchema.parse(lock)
    expect(encounterActionSchemaFor(view).safeParse({ action: 'toString' }).success).toBe(false)
    expect(
      encounterActionSchemaFor(view).safeParse({ action: 'applyTension', script: 'fire()' })
        .success,
    ).toBe(false)
    expect(
      encounterResultSchemaFor(view).safeParse({ outcome: 'opened', fields: { unused: 1 } })
        .success,
    ).toBe(false)

    for (const key of ['constructor', 'prototype', '__proto__', 'bad/key']) {
      const definition = { ...lock.definition, actions: { ...lock.definition.actions, [key]: {} } }
      expect(encounterSetupSchema.safeParse({ ...lock, definition }).success).toBe(false)
    }
  })
})

// Lifecycle pilots extend the A4.2 actions. No battle, card or conversation rule lives in the runtime.
const equals = (left: EncounterExpression, right: EncounterExpression) =>
  ({ op: 'eq', left, right }) as const

const and = (left: EncounterExpression, right: EncounterExpression) =>
  ({ op: 'and', left, right }) as const

const or = (left: EncounterExpression, right: EncounterExpression) =>
  ({ op: 'or', left, right }) as const

const set = (key: string, value: EncounterExpression) =>
  ({ type: 'set', to: state(key), value }) as const

const count = (field: string) => ({ op: 'count', value: state(field) }) as const

function play(setup: EncounterSetup) {
  const progress = new Map<string, unknown>([
    ['cash', 12],
    ['trust', 9],
    ['door', false],
    ['picks', 2],
    ['points', 0],
    ['camp', 'rested'],
  ])

  const transactions = new MapStoryState(
    progress,
    [...progress.keys()].map((key) => [key]),
  )

  const rules: EncounterRules = {
    receipts: new Set(),
    setups: new Map([[setup.instance.id, setup]]),
    prepare: ({ effect, args }) => {
      const update = (key: string, value: string | number | boolean) => {
        const expected = progress.get(key)

        if (
          typeof expected === 'number' ||
          typeof expected === 'string' ||
          typeof expected === 'boolean'
        )
          return transactions.prepare([{ path: [key], expected, value }], [])

        return undefined
      }

      switch (effect) {
        case 'pay':
          return update('cash', Number(progress.get('cash')) + Number(args.cash))
        case 'unlock':
          return update('door', true)
        case 'wear':
          return update('picks', Number(progress.get('picks')) - Number(args.consume))
        case 'recordDeal':
          return update('trust', Number(progress.get('trust')) + Number(args.delta))
        case 'tally':
          return update('points', Number(progress.get('points')) + Number(args.points))
        case 'admit':
        case 'fallen':
          return transactions.prepare([], [])
        default:
          return undefined
      }
    },
  }

  const game = new GameEncounters(rules)
  expect(game.enter(setup.instance.id, 'visit')).toBe(true)

  function load(save: unknown = game.save()) {
    const restored = new GameEncounters(rules)
    restored.restore(JSON.parse(JSON.stringify(save)))

    return restored
  }

  return { game, progress, load }
}

function act(
  game: GameEncounters,
  action: string,
  options: Omit<EncounterActionRequest, 'action'> = {},
) {
  expect(game.act({ action, ...options })).toEqual({ ok: true })
}

function council() {
  const setup: EncounterSetup = structuredClone(debate)
  setup.instance.inputs.proof = true

  const checkpoints: NonNullable<EncounterDefinition['actions'][string]['resolve']> = [
    { when: { op: 'gte', left: state('influence'), right: 80 }, outcome: 'convinced', fields: {} },
    {
      when: and(equals(state('patience'), 0), { op: 'gte', left: state('influence'), right: 60 }),
      outcome: 'compromise',
      fields: { trustChange: minus(state('credibility'), 6), promise: 'escort' },
    },
    { when: equals(state('patience'), 0), outcome: 'expelled', fields: {} },
  ]

  for (const action of Object.values(setup.definition.actions)) action.resolve = checkpoints

  return setup
}

function cellar(attempts: number) {
  const setup: EncounterSetup = structuredClone(lock)
  setup.instance.inputs.attempts = attempts
  setup.definition.actions.lift!.resolve = [
    { when: equals(count('pinsLeft'), 0), outcome: 'opened', fields: {} },
    { when: equals(state('remaining'), 0), outcome: 'jammed', fields: { toolBroken: true } },
  ]

  return setup
}

function table() {
  const setup: EncounterSetup = structuredClone(duel)
  setup.definition.seedInput = 'seed'
  setup.instance.inputs.deck = ['reed', 'bell', 'sun', 'moon', 'boat']
  setup.instance.turnOrder = ['north', 'south']
  const actions = setup.definition.actions
  actions.draw!.effects!.unshift({ type: 'shuffle', list: 'drawPile' })
  actions.select!.endTurn = true
  actions.answer = {
    actor: 'player',
    phase: 'choose',
    endTurn: true,
    advancePhase: true,
    requires: { op: 'not', value: actor('controlsHand') },
    effects: [{ type: 'move', from: 'otherHand', to: 'selected' }],
  }
  actions.reveal = {
    phase: 'reveal',
    effects: [
      { type: 'move', from: 'selected', to: 'discard' },
      { type: 'move', from: 'selected', to: 'discard' },
    ],
    resolve: [
      {
        when: true,
        outcome: 'scored',
        fields: { score: count('discard'), cards: state('discard') },
      },
    ],
  }

  return setup
}

describe('Encounter recovery', () => {
  it('rejects invalid turn orders, phase transitions, seeds and result programs before play', () => {
    const setup = table()
    setup.instance.turnOrder = ['north', 'ghost']
    setup.instance.inputs.seed = -1
    setup.definition.actions.draw!.effects = [{ type: 'shuffle', list: 'missing' }]
    setup.definition.actions.select!.resolve = [
      { when: 123, outcome: 'scored', fields: { score: false, extra: 0 } },
    ]
    const parsed = encounterSetupSchema.safeParse(setup)

    if (parsed.success) throw Error('Incorrectly accepted an invalid encounter')
    const paths = parsed.error.issues.map((issue) => issue.path.join('.'))
    expect(paths).toEqual(
      expect.arrayContaining([
        'definition.actions.draw.effects.0.list',
        'definition.actions.select.resolve.0.when',
        'definition.actions.select.resolve.0.outcome',
        'definition.actions.select.resolve.0.fields.score',
        'definition.actions.select.resolve.0.fields.cards',
        'definition.actions.select.resolve.0.fields.extra',
      ]),
    )
    const invalid = table()
    invalid.instance.turnOrder = ['north', 'ghost']
    invalid.instance.inputs.seed = -1
    expect(encounterSetupSchema.safeParse(invalid).success).toBe(false)
    invalid.instance.inputs.seed = 0
    expect(encounterSetupSchema.safeParse(invalid).success).toBe(false)
    const phase = cellar(1)
    phase.definition.actions.lift!.advancePhase = true
    expect(encounterSetupSchema.safeParse(phase).success).toBe(false)
  })

  it('rolls back a shuffled draw, turn, phase, outcome and history on a failing checkpoint', () => {
    const setup = table()
    const draw = setup.definition.actions.draw!
    draw.advancePhase = true
    draw.endTurn = true
    draw.resolve = [
      {
        when: equals({ op: 'at', left: state('hand'), right: 77 }, 'anchor'),
        outcome: 'draw',
        fields: {},
      },
    ]
    const { game } = play(setup)
    const before = game.save()
    expect(game.act({ action: 'draw', actor: 'north' })).toMatchObject({
      ok: false,
      code: 'collection',
      path: ['actions', 'draw', 'resolve', 0, 'when'],
    })
    expect(game.save()).toEqual(before)
  })

  it('rejects damaged entry, frame, history, caller, version and changed reward bindings without publishing', () => {
    const setup = table()
    const { game, load } = play(setup)
    act(game, 'draw', { actor: 'north' })
    const saved = game.save()
    const run = saved.current!

    for (const bad of [
      { ...run, entry: { ...run.entry, randomState: 99 } },
      { ...run, frame: { ...run.frame, turn: 'south' } },
      { ...run, requests: [{ action: 'answer', actor: 'south' }] },
      { ...run, callers: [{}] },
      {
        ...run,
        frame: { ...run.frame, state: { ...run.frame.state, otherHand: ['counterfeit'] } },
      },
    ])
      expect(() => load({ ...saved, current: bad })).toThrow()
    expect(() => load({ ...saved, version: 2 })).toThrow()
    expect(() => load({ ...saved, closed: ['visit'] })).toThrow()
    setup.instance.routes.scored = null
    expect(() => load()).toThrow('Encounter content has changed')
    expect(game.save()).toEqual(saved)
    expect(game.retry()).toBe(true)
    expect(game.save().current!.frame).toEqual(run.entry)
  })

  it('keeps an uncommitted outcome after stale preparation and blocks reentrant payment', () => {
    let valid = false
    let paid = 0

    const game = new GameEncounters({
      setups: new Map([['cellar', cellar(1)]]),
      prepare: () => ({
        isCurrent: () => valid,
        commit: () => {
          paid++
        },
      }),
    })

    expect(game.enter('cellar', 'run')).toBe(true)
    expect(game.finish()).toBe(false)
    act(game, 'applyTension')
    act(game, 'lift', { args: { pin: 0 } })
    const saved = game.save()
    expect(game.finish()).toBe(false)
    expect(game.save()).toEqual(saved)
    valid = true
    game.subscribeChanges(() => {
      expect(game.finish()).toBe(false)
    })
    expect(game.finish()).toBe(true)
    expect(paid).toBe(1)
  })

  it('settles the council tie in declaration order and applies the compromise once', () => {
    const { game, progress, load } = play(council())

    for (let i = 0; i < 5; i++) act(game, 'appeal')
    const restored = load()
    act(restored, 'presentEvidence')
    expect(restored.result).toEqual({
      outcome: 'compromise',
      fields: { promise: 'escort', trustChange: 2 },
    })
    expect(restored.act({ action: 'appeal' }).ok).toBe(false)
    expect(progress.get('trust')).toBe(9)
    const pending = restored.save()
    const paid = load(pending)
    expect(paid.finish()).toBe(true)
    expect(paid.finish()).toBe(false)
    expect(() => paid.restore(pending)).toThrow()
    expect(() => load(pending)).toThrow()
    expect(restored.finish()).toBe(false)
    expect(progress.get('trust')).toBe(11)
    const after = load(paid.save())
    expect(after.enter('council', 'visit')).toBe(false)
    expect(after.finish()).toBe(false)
    expect(progress.get('trust')).toBe(11)
  })

  it('can instead exhaust patience or convince the council after retry', () => {
    const { game } = play(council())

    for (let i = 0; i < 6; i++) act(game, 'appeal')
    expect(game.result?.outcome).toBe('expelled')
    expect(game.retry()).toBe(true)
    act(game, 'presentEvidence')
    act(game, 'presentEvidence')
    expect(game.result?.outcome).toBe('convinced')
  })

  it('restores a partially picked lock, rejects an illegal lift and opens on the last attempt', () => {
    const { game, load, progress } = play(cellar(2))
    act(game, 'applyTension')
    act(game, 'lift', { args: { pin: 1 } })
    act(game, 'applyTension')
    expect(game.pause()).toBe(true)
    const restored = load()
    expect(restored.status).toBe('paused')
    expect(restored.act({ action: 'lift', args: { pin: 0 } }).ok).toBe(false)
    expect(restored.resume()).toBe(true)
    const before = restored.save()
    expect(restored.act({ action: 'lift', args: { pin: 1 } }).ok).toBe(false)
    expect(restored.save()).toEqual(before)
    act(restored, 'lift', { args: { pin: 0 } })
    expect(restored.result?.outcome).toBe('opened')
    expect(restored.finish()).toBe(true)
    expect(progress.get('door')).toBe(true)
    expect(progress.get('picks')).toBe(2)
  })

  it('charges a broken pick once on finish and never on cancellation', () => {
    const { game, progress, load } = play(cellar(1))

    for (const cancel of [true, false]) {
      act(game, 'applyTension')
      act(game, 'lift', { args: { pin: 0 } })
      expect(game.result?.outcome).toBe('jammed')
      expect(progress.get('picks')).toBe(2)

      if (cancel) {
        expect(game.abandon()).toBe(true)
        expect(game.finish()).toBe(false)
        expect(game.enter('cellar', 'visit')).toBe(false)
        expect(game.enter('cellar', 'return')).toBe(true)
      } else expect(game.finish()).toBe(true)
    }

    expect(load().finish()).toBe(false)
    expect(progress.get('picks')).toBe(1)
  })

  it('replays the next shuffled draw, preserves actor turns and reveals both choices together', () => {
    const { game, load, progress } = play(table())
    const before = game.save()
    expect(game.check({ action: 'draw', actor: 'north' })).toEqual({ ok: true })
    expect(game.save()).toEqual(before)
    act(game, 'draw', { actor: 'north' })
    const restored = load()
    expect(restored.save().current!.frame.randomState).not.toBe(71)
    expect(restored.publicState()).toEqual(game.publicState())
    act(game, 'draw', { actor: 'north' })
    act(restored, 'draw', { actor: 'north' })
    expect(restored.save()).toEqual(game.save())
    const hand = restored.publicState()!.state.hand

    if (!Array.isArray(hand)) throw Error('Expected cards')
    const card = hand[1]!
    act(restored, 'select', { actor: 'north', args: { card } })
    const south = load(restored.save())
    expect(south.publicState()!.turn).toBe('south')
    expect(south.act({ action: 'draw', actor: 'north' }).ok).toBe(false)
    expect(south.act({ action: 'reveal' }).ok).toBe(false)
    act(south, 'answer', { actor: 'south' })
    expect(south.publicState()!.state).toEqual({ hand: ['anchor', hand[2]], discard: [] })
    const reveal = load(south.save())
    expect(reveal.publicState()).toMatchObject({ phase: 'reveal', turn: 'north' })
    act(reveal, 'reveal')
    expect(reveal.result?.fields).toEqual({ score: 2, cards: [card, 'salt'] })

    const all = Object.values(reveal.save().current!.frame.state)
      .flat()
      .sort((a, b) => String(a).localeCompare(String(b)))

    expect(all).toEqual(['anchor', 'bell', 'boat', 'moon', 'reed', 'salt', 'sun'])
    expect(game.retry()).toBe(true)
    expect(game.save()).toEqual(before)
    expect(reveal.finish()).toBe(true)
    expect(progress.get('points')).toBe(2)
  })
})

// Three-turn cycles from Brindle. B22's third response also has an independent hazard.
const cycles = new Map([
  ['hare', [5, 5, 0]],
  ['mite', [4, 0, 5]],
  ['ram', [9, 0, 10]],
  ['pot', [8, 0, 9]],
  ['fox', [0, 7, 6]],
  ['eel', [8, 7, 0]],
])

const onRound = (n: number) => equals(state('round'), n)
const first = or(onRound(1), or(onRound(4), onRound(7)))
const second = or(onRound(2), or(onRound(5), onRound(8)))

function crew(battle: (typeof battles)[number]) {
  const setup = structuredClone(brindle(battle))
  const { definition: d, instance } = setup
  const actions = d.actions
  Object.assign(d.roles!.hero!.fields, { heal: 'number' })
  Object.assign(d.roles!.foe!.fields, {
    ready: 'boolean',
    first: 'number',
    second: 'number',
    third: 'number',
    drain: 'number',
  })

  for (const [id, p] of Object.entries(instance.participants!)) {
    if (p.role === 'hero') p.fields.heal = id === 'vey' ? 6 : 4
    else {
      const cycle = cycles.get(String(p.fields.creature))!
      Object.assign(p.fields, {
        ready: true,
        first: cycle[0],
        second: cycle[1],
        third: cycle[2],
        drain: p.fields.creature === 'fox' ? 2 : 0,
      })
    }
  }

  d.entryRequires = { op: 'lte', left: input('jobs'), right: input('limit') }
  d.inputs.enemies = 'number'
  instance.inputs.enemies = battle.enemies.length
  d.state.alive = { type: 'number', initial: { input: 'enemies' } }
  d.state.moves = { type: 'number', initial: 3 }
  d.state.pending = { type: 'number', initial: 0 }
  d.namedEffects!.spendMove!.effects.push(set('moves', minus(state('moves'), 1)))
  actions.hit!.effects!.push(set('alive', minus(state('alive'), bonus(equals(target('hp'), 0)))))
  actions.rally = {
    phase: 'choose',
    actor: 'hero',
    requires: actor('ready'),
    effects: [
      set('stamina', { op: 'min', left: 70, right: add(state('stamina'), actor('heal')) }),
      set('beat', { op: 'min', left: 6, right: add(state('beat'), 1) }),
      { type: 'use', name: 'spendMove' },
    ],
  }

  const objective = and(
    equals(state('jobsLeft'), 0),
    or(
      equals(input('mode'), 'rescue'),
      and(equals(input('mode'), 'clear'), equals(state('alive'), 0)),
    ),
  )

  const deadline = equals(state('round'), input('limit'))
  const victory = { outcome: 'victory', fields: { marks: 3, rounds: state('round') } }
  actions.endRound = {
    phase: 'choose',
    requires: or(objective, equals(state('moves'), 0)),
    effects: [set('pending', state('alive'))],
    advancePhase: true,
    resolve: [
      { when: objective, ...victory },
      {
        when: and(deadline, { op: 'neq', left: input('mode'), right: 'hold' }),
        outcome: 'defeat',
        fields: { reason: 'deadline' },
      },
    ],
  }
  actions.respond = {
    phase: 'respond',
    actor: 'foe',
    requires: and(positive(actor('hp')), actor('ready')),
    effects: [
      set(
        'stamina',
        minus(state('stamina'), {
          op: 'if',
          condition: first,
          then: actor('first'),
          else: { op: 'if', condition: second, then: actor('second'), else: actor('third') },
        }),
      ),
      set('beat', {
        op: 'max',
        left: 0,
        right: minus(state('beat'), { op: 'if', condition: first, then: actor('drain'), else: 0 }),
      }),
      { type: 'set', to: actor('ready'), value: false },
      set('pending', minus(state('pending'), 1)),
    ],
  }
  actions.settle = {
    phase: 'respond',
    requires: equals(state('pending'), 0),
    advancePhase: true,
    effects: [
      set(
        'stamina',
        minus(state('stamina'), {
          op: 'if',
          condition: equals(state('round'), input('hazardInterval')),
          then: input('hazardDamage'),
          else: 0,
        }),
      ),
    ],
  }
  actions.resolve = {
    phase: 'resolve',
    resolve: [
      {
        when: { op: 'lte', left: state('stamina'), right: 0 },
        outcome: 'defeat',
        fields: { reason: 'stamina' },
      },
      { when: and(deadline, equals(input('mode'), 'hold')), ...victory },
    ],
  }
  actions.next = {
    phase: 'resolve',
    advancePhase: true,
    requires: and(positive(state('stamina')), { op: 'not', value: deadline }),
    effects: [
      set('moves', 3),
      set('round', add(state('round'), 1)),
      set('canWork', positive(state('jobsLeft'))),
      { type: 'setEach', role: 'hero', field: 'ready', value: true },
      { type: 'setEach', role: 'foe', field: 'ready', value: true },
    ],
  }
  actions.retreat = { phase: 'choose', resolve: [{ when: true, outcome: 'retreat', fields: {} }] }

  return setup
}

function endRound(game: GameEncounters) {
  act(game, 'endRound')

  if (game.result) return

  for (const [actor, p] of Object.entries(game.save().current!.frame.participants)) {
    if (p.role !== 'foe') continue

    if (p.fields.hp === 0) expect(game.act({ action: 'respond', actor }).ok).toBe(false)
    else act(game, 'respond', { actor })
  }

  act(game, 'settle')
  act(game, 'resolve')

  if (!game.result) act(game, 'next')
}

function fold(win: boolean) {
  const run = play(crew(battles[1]!))
  const { game } = run

  for (const actor of ['ori', 'pip', 'vey']) act(game, 'hit', { actor, target: 'foe1' })
  endRound(game)
  expect(game.publicState()?.state.stamina).toBe(26)

  for (let round = 2; round <= 7; round++) {
    act(game, 'rally', { actor: 'vey' })

    for (const actor of ['pip', 'ori']) {
      if (round < 7) act(game, 'hit', { actor, target: 'foe0' })
      else act(game, 'rally', { actor })
    }

    endRound(game)
  }

  expect(game.publicState()?.state.round).toBe(8)
  act(game, 'work', { actor: 'pip' })
  act(game, 'rally', { actor: 'vey' })

  if (win) act(game, 'hit', { actor: 'ori', target: 'foe0' })
  else act(game, 'rally', { actor: 'ori' })
  const before = game.save().current!.frame
  endRound(game)

  return { ...run, before }
}

function hold(stamina: number) {
  const setup = crew(battles[2]!)
  setup.instance.inputs.stamina = stamina
  const run = play(setup)
  let { game } = run
  let before = game.save().current!.frame

  for (let round = 1; round <= 5; round++) {
    act(game, 'hit', { actor: 'pip', target: 'foe0' })
    act(game, 'rally', { actor: 'vey' })
    act(game, 'hit', { actor: 'ori', target: 'foe1' })

    if (round === 5) {
      before = game.save().current!.frame
      expect(game.publicState()?.state.stamina).toBe(stamina - 34)
      act(game, 'endRound')
      act(game, 'respond', { actor: 'foe1' })
      game = run.load()
      expect(game.act({ action: 'respond', actor: 'foe1' }).ok).toBe(false)
      expect(game.act({ action: 'settle' }).ok).toBe(false)
      act(game, 'respond', { actor: 'foe0' })
      act(game, 'respond', { actor: 'foe2' })
      act(game, 'settle')
      act(game, 'resolve')
    } else endRound(game)
  }

  return { ...run, game, before }
}

function rescue() {
  const { game, load, progress } = play(crew(battles[0]!))
  act(game, 'hit', { actor: 'ori', target: 'foe2' })
  act(game, 'work', { actor: 'pip' })
  expect(game.check({ action: 'work', actor: 'vey' }).ok).toBe(false)
  const resumed = load()
  expect(resumed.save()).toEqual(game.save())
  expect(resumed.act({ action: 'hit', actor: 'ori', target: 'foe0' }).ok).toBe(false)
  expect(resumed.act({ action: 'endRound' }).ok).toBe(false)
  act(resumed, 'rally', { actor: 'vey' })
  endRound(resumed)
  act(resumed, 'work', { actor: 'ori' })
  act(resumed, 'rally', { actor: 'vey' })
  act(resumed, 'rally', { actor: 'pip' })
  endRound(resumed)
  act(resumed, 'work', { actor: 'vey' })
  const before = resumed.save().current!.frame
  endRound(resumed)
  expect(resumed.result).toEqual({ outcome: 'victory', fields: { marks: 3, rounds: 3 } })
  const actors = resumed.save().current!.frame.participants
  expect(actors.foe0!.fields.hp).toBe(14)
  expect(actors.foe2!.fields.hp).toBe(11)

  return { game: resumed, load, progress, before }
}

describe('A Feast for Brindle lifecycle', () => {
  it('rejects six required jobs in five rounds before spending a move', () => {
    const setup = crew(battles[0]!)
    setup.instance.inputs.jobs = 6
    expect(() => play(setup)).toThrow('Entry condition failed')
  })
  it('resumes B12 heroes mid-round and wins three jobs while both hares survive', () => {
    const { game: resumed, load, progress } = rescue()
    const pending = load(resumed.save())
    expect(pending.finish()).toBe(true)
    expect(pending.finish()).toBe(false)
    expect(load(pending.save()).finish()).toBe(false)
    expect(progress.get('cash')).toBe(15)
  })
  it('chooses a B13 clear over timeout on round eight, and loses with one enemy left', () => {
    expect(fold(true).game.result).toEqual({ outcome: 'victory', fields: { marks: 3, rounds: 8 } })
    expect(fold(false).game.result).toEqual({ outcome: 'defeat', fields: { reason: 'deadline' } })
  })
  it('settles B22 damage before survival, restores camp progress on retry and pays nothing on retreat', () => {
    const { game, progress, load } = hold(48)
    expect(game.publicState()?.state.stamina).toBe(0)
    expect(game.result).toEqual({ outcome: 'defeat', fields: { reason: 'stamina' } })
    const entry = game.save().current!.entry
    const retry = load(game.save())
    expect(retry.retry()).toBe(true)
    expect(retry.save().current!.frame).toEqual(entry)
    expect(retry.save().current!.requests).toEqual([])
    expect(progress.get('camp')).toBe('rested')
    act(retry, 'retreat')
    expect(retry.finish()).toBe(true)
    expect(retry.retry()).toBe(false)
    expect(load(retry.save()).enter('b22', 'visit')).toBe(false)
    expect(progress.get('cash')).toBe(12)
    const survived = hold(49)
    expect(survived.game.result?.outcome).toBe('victory')
    expect(survived.game.publicState()?.state.stamina).toBe(1)
    expect(survived.game.finish()).toBe(true)
    expect(survived.progress.get('cash')).toBe(15)
  })
})

// Preserve the A4.3 pilots as independent references. Serialize one editable library project.
function pilotProject(): EncounterProject {
  const pilot: EncounterProject = {
    'schema-version': version,
    libraries: {},
    definitions: {},
    instances: {},
    catalog: { effects: {}, presentations: [] },
  }

  const { libraries, definitions, instances, catalog } = pilot
  const fixtures = [...battles.map(crew), council(), cellar(2), table()]

  for (const { catalog: available } of fixtures) {
    Object.assign(catalog.effects, available.effects)

    for (const id of available.presentations)
      if (!catalog.presentations.includes(id)) catalog.presentations.push(id)
  }

  const d = fixtures[0]!.definition
  libraries.tempo = {
    rules: {
      inputs: { beat: 'number', gain: 'number' },
      state: { beat: d.state.beat! },
      namedEffects: {
        earn: {
          effects: [set('beat', { op: 'min', left: 6, right: add(state('beat'), input('gain')) })],
        },
      },
    },
    defaults: { beat: 1, gain: 1 },
  }
  delete d.inputs.beat
  delete d.state.beat
  const { respond, settle, ...actions } = d.actions
  delete d.state.pending
  delete actions.endRound!.effects
  actions.hit!.selector = 'standing'
  actions.hit!.requires = actor('ready')

  for (const key of ['hit', 'rally']) {
    const effects = actions[key]!.effects!
    effects[1] = { type: 'use', name: 'earn' }
  }

  // One response action consumes all live opponents in stable slot order, then the hazard.
  actions.wave = { phase: 'respond', policy: 'incoming', advancePhase: true }
  libraries.responses = {
    uses: ['tempo'],
    rules: {
      selectors: { standing: { role: 'foe', when: positive(target('hp')) } },
      namedEffects: {
        counter: { actor: 'foe', effects: respond!.effects!.slice(0, -1) },
        hazard: { effects: settle!.effects! },
      },
      policies: {
        incoming: [
          { effect: 'counter', when: respond!.requires! },
          { effect: 'hazard', when: equals(state('round'), input('hazardInterval')) },
        ],
      },
    },
  }
  const templates: NonNullable<EncounterLibrary['templates']> = {}
  libraries.crew = {
    uses: ['tempo', 'responses'],
    templates,
    rules: {
      inputs: d.inputs,
      state: d.state,
      roles: d.roles,
      actions,
      namedEffects: d.namedEffects,
      outcomes: d.outcomes,
    },
  }
  definitions.crew = { uses: ['crew'], phases: d.phases, entryRequires: d.entryRequires }

  for (const { instance } of fixtures.slice(0, 3)) {
    const participants: NonNullable<EncounterProject['instances'][string]['participants']> = {}

    for (const [key, p] of Object.entries(instance.participants!)) {
      const template = p.role === 'hero' ? key : String(p.fields.creature)
      templates[template] ??= p
      participants[key] = { template }
    }

    const inputs = { ...instance.inputs }
    delete inputs.beat
    instances[instance.id] = {
      definition: 'crew',
      presentation: 'battle',
      inputs,
      participants,
      routes: instance.routes,
    }
  }

  for (const { definition: rules, instance } of fixtures.slice(3)) {
    libraries[rules.id] = {
      rules: {
        inputs: rules.inputs,
        state: rules.state,
        roles: rules.roles,
        actions: rules.actions,
        triggers: rules.triggers,
        outcomes: rules.outcomes,
      },
      defaults: instance.inputs,
    }
    definitions[rules.id] = { uses: [rules.id], phases: rules.phases, seedInput: rules.seedInput }
    instances[instance.id] = {
      definition: rules.id,
      participants: instance.participants,
      turnOrder: instance.turnOrder,
      presentation: instance.presentation,
      routes: instance.routes,
    }
  }

  return encounterProjectSchema.parse(JSON.parse(JSON.stringify(pilot)))
}

function startPilot(source: EncounterProject, id: string) {
  const game = new GameEncounters(resolveEncounterProject(source))
  expect(game.enter(id, 'visit')).toBe(true)

  return game
}

function forecast(game: GameEncounters) {
  const result = game.forecast('incoming')

  if (!result.ok) throw Error(result.message)

  return result
}

const exportExample = process.env.ANCADEBA_ENCOUNTER_EXPORT

if (exportExample) {
  it('exports an editable project and reopens it without losing library references', () => {
    const source = pilotProject()
    writeFileSync(exportExample, JSON.stringify(source, null, 2) + '\n', { flag: 'wx' })
    const reopened = resolveEncounterProject(JSON.parse(readFileSync(exportExample, 'utf8')))
    expect(reopened.source).toEqual(source)
    expect(reopened.setups.size).toBe(6)
  })
}

describe('Reusable pilot mechanics', () => {
  it('saves one Beat edit for three battles and a separate one-field B12 deadline change', () => {
    const source = pilotProject()
    const original = JSON.stringify(source)
    const baseline = resolveEncounterProject(source)
    expect(baseline.setups.size).toBe(6)
    expect(baseline.inspections.get('b12')!.libraries).toEqual(['tempo', 'responses', 'crew'])
    expect(JSON.stringify(source)).toBe(original)
    const edited = encounterProjectSchema.parse(JSON.parse(original))
    edited.libraries.tempo!.defaults!.gain = 2
    const saved = JSON.stringify(encounterProjectSchema.parse(edited))
    expect(saved).toBe(original.replace('"gain":1', '"gain":2'))
    const local = encounterProjectSchema.parse(JSON.parse(saved))
    local.instances.b12!.inputs!.limit = 4
    const savedLocal = JSON.stringify(encounterProjectSchema.parse(local))
    expect(savedLocal).toBe(saved.replace('"limit":5', '"limit":4'))
    const compiled = resolveEncounterProject(JSON.parse(savedLocal))

    for (const { id, limit } of battles) {
      const game = new GameEncounters(compiled)
      expect(game.enter(id, 'visit')).toBe(true)
      act(game, 'hit', { actor: 'pip', target: 'foe0' })
      expect(game.publicState()?.state.beat).toBe(3)
      expect(game.save().current!.inputs.limit).toBe(id === 'b12' ? 4 : limit)
      const info = compiled.inspections.get(id)!
      expect(encounterOrigins(info, 'instance.inputs.gain')).toEqual([
        'libraries.tempo.defaults.gain',
      ])
      expect(encounterOrigins(info, 'instance.inputs.limit')).toEqual([
        'instances.' + id + '.inputs.limit',
      ])
      expect(encounterOrigins(info, 'state.beat')).toEqual([
        'libraries.tempo.rules.state.beat.initial',
        'libraries.tempo.defaults.beat',
      ])
    }

    for (const id of ['council', 'cellar', 'dock'])
      expect(compiled.setups.get(id)).toEqual(baseline.setups.get(id))
    expect(original).toBe(JSON.stringify(source))
  })

  it('times out at the overridden deadline while the unedited B12 continues', () => {
    for (const local of [false, true]) {
      const project = pilotProject()

      if (local) project.instances.b12!.inputs!.limit = 4
      const game = startPilot(project, 'b12')

      for (let round = 1; round <= 4; round++) {
        for (const actor of ['ori', 'vey', 'pip']) act(game, 'rally', { actor })
        act(game, 'endRound')

        if (round === 4) break
        const plan = forecast(game)
        expect(game.act({ action: 'wave' })).toEqual({ ok: true, steps: plan.steps })
        act(game, 'resolve')
        act(game, 'next')
      }

      if (local) expect(game.result).toEqual({ outcome: 'defeat', fields: { reason: 'deadline' } })
      else expect(game.publicState()?.phase).toBe('respond')
    }
  })

  it('uses the same optional one-use hint across all four interaction types', () => {
    const source = pilotProject()
    source.libraries.help = {
      rules: {
        state: { hintUsed: { type: 'boolean', initial: false } },
        actions: {
          hint: {
            when: { state: 'hintUsed', equals: false },
            effects: [{ type: 'emit', event: 'helped' }],
          },
        },
        triggers: { helped: [{ effects: [set('hintUsed', true)] }] },
      },
    }

    for (const definition of Object.values(source.definitions)) definition.uses!.push('help')
    const project = resolveEncounterProject(source)

    for (const id of ['b12', 'council', 'cellar', 'dock']) {
      const game = new GameEncounters(project)
      expect(game.enter(id, 'visit')).toBe(true)
      act(game, 'hint')
      const resumed = new GameEncounters(project)
      resumed.restore(game.save())
      expect(resumed.check({ action: 'hint' }).ok).toBe(false)
      expect(resumed.retry()).toBe(true)
      expect(resumed.check({ action: 'hint' }).ok).toBe(true)
    }
  })

  it('keeps both hare slots independent through template changes and local field overrides', () => {
    const source = pilotProject()
    const b12 = source.instances.b12!
    b12.participants!.foe2 = { template: 'hare', overrides: { hp: 12 } }
    source.libraries.crew!.templates!.hare!.fields.hp = 16
    const resolved = resolveEncounterProject(JSON.parse(JSON.stringify(source)))
    const game = new GameEncounters(resolved)
    expect(game.enter('b12', 'visit')).toBe(true)
    expect(game.targets('standing')).toEqual(['foe0', 'foe1', 'foe2'])
    act(game, 'hit', { actor: 'pip', target: 'foe2' })
    act(game, 'hit', { actor: 'ori', target: 'foe0' })
    const participants = game.save().current!.frame.participants
    expect(participants.foe0!.fields.hp).toBe(13)
    expect(participants.foe2!.fields.hp).toBe(8)
    expect(
      encounterOrigins(resolved.inspections.get('b12')!, 'instance.participants.foe2.fields.hp'),
    ).toEqual([
      'libraries.crew.templates.hare.fields.hp',
      'instances.b12.participants.foe2.overrides.hp',
    ])
  })

  it('drops the knocked-out B13 mite from the prepared response and reproduces it after reload', () => {
    const source = pilotProject()
    const game = startPilot(source, 'b13')
    const entry = game.save()
    const first = forecast(game)
    expect(first.steps.map((s) => s.actor)).toEqual(['foe0', 'foe1'])
    expect(first.state.stamina).toBe(22)
    expect(game.save()).toEqual(entry)

    for (const actor of ['ori', 'pip', 'vey']) act(game, 'hit', { actor, target: 'foe1' })
    expect(game.targets('standing')).toEqual(['foe0'])
    expect(forecast(game).state.stamina).toBe(26)
    act(game, 'endRound')
    const saved = game.save()
    const resumed = new GameEncounters(resolveEncounterProject(source))
    resumed.restore(JSON.parse(JSON.stringify(saved)))
    const pending = forecast(resumed)
    expect(pending.steps).toEqual([{ effect: 'counter', actor: 'foe0' }])
    expect(pending).toEqual(forecast(game))
    const preview = forecast(resumed)
    preview.steps[0]!.actor = 'foe1'
    preview.state.stamina = 999
    expect(resumed.act({ action: 'wave' })).toEqual({ ok: true, steps: pending.steps })
    expect(resumed.publicState()?.state).toEqual(pending.state)
    expect(resumed.publicState()?.state.stamina).toBe(26)
    expect(resumed.act({ action: 'wave' }).ok).toBe(false)
    const replay = new GameEncounters(resolveEncounterProject(source))
    replay.restore(JSON.parse(JSON.stringify(resumed.save())))
    expect(replay.save()).toEqual(resumed.save())
  })

  it('keeps the third-round B22 hazard after every opposing actor is defeated', () => {
    const source = pilotProject()
    const foes = source.instances.b22!.participants!

    for (const [key, template] of [
      ['foe0', 'pot'],
      ['foe1', 'fox'],
      ['foe2', 'eel'],
    ] as const)
      foes[key] = { template, overrides: { hp: 1 } }
    source.instances.b22!.overrides = { state: { round: { type: 'number', initial: 3 } } }
    const game = startPilot(source, 'b22')

    for (const [i, actor] of ['pip', 'vey', 'ori'].entries())
      act(game, 'hit', { actor, target: 'foe' + i })
    act(game, 'endRound')
    const pending = forecast(game)
    expect(pending.steps).toEqual([{ effect: 'hazard' }])
    expect(pending.state.stamina).toBe(32)
    expect(game.act({ action: 'wave' })).toEqual({ ok: true, steps: pending.steps })
    expect(game.publicState()?.state).toEqual(pending.state)
  })

  it('preserves local council triggers, tool costs and card privacy through an editable round trip', () => {
    const source = pilotProject()
    source.instances.council!.overrides = {
      triggers: { argued: [{ effects: [set('patience', minus(state('patience'), 3))] }] },
    }
    source.instances.cellar!.inputs = { attempts: 1 }
    source.instances.dock!.inputs = { seed: 123 }

    const data = resolveEncounterProject(
      JSON.parse(JSON.stringify(encounterProjectSchema.parse(source))),
    )

    expect(data.source).toEqual(source)
    expect(
      encounterOrigins(data.inspections.get('council')!, 'definition.triggers.argued'),
    ).toEqual([
      'libraries.debate.rules.triggers.argued',
      'instances.council.overrides.triggers.argued',
    ])
    const council = new GameEncounters(data)
    expect(council.enter('council', 'trial')).toBe(true)
    act(council, 'appeal')
    act(council, 'presentEvidence')
    expect(council.result?.outcome).toBe('compromise')
    const puzzle = play(data.setups.get('cellar')!)
    act(puzzle.game, 'applyTension')
    act(puzzle.game, 'lift', { args: { pin: 0 } })
    expect(puzzle.game.result?.outcome).toBe('jammed')
    expect(puzzle.game.finish()).toBe(true)
    expect(puzzle.progress.get('picks')).toBe(1)
    const cards = play(data.setups.get('dock')!)
    expect(cards.game.save().current!.entry.randomState).toBe(123)
    act(cards.game, 'draw', { actor: 'north' })
    act(cards.game, 'select', { actor: 'north', args: { card: 'anchor' } })
    const duel = cards.load()
    act(duel, 'answer', { actor: 'south' })
    expect(duel.publicState()?.state).not.toHaveProperty('selected')
    expect(duel.publicState()?.state).not.toHaveProperty('otherHand')
    act(duel, 'reveal')
    expect(duel.result?.fields.cards).toEqual(['anchor', 'salt'])
  })

  it('preserves compatible saves across unrelated edits and refuses a changed effective definition', () => {
    const source = pilotProject()
    const saved = startPilot(source, 'b13').save()
    source.instances.b12!.inputs!.limit = 4
    source.catalog.presentations.push('compact')
    source.instances.b13!.presentation = 'compact'
    new GameEncounters(resolveEncounterProject(source)).restore(saved)
    source.libraries.tempo!.defaults!.gain = 2
    expect(() => new GameEncounters(resolveEncounterProject(source)).restore(saved)).toThrow(
      'Encounter content has changed',
    )
  })
})

// Obtain independent expected frames from the original per-foe A4.3 sequences.
// The reusable A4.4 mechanic collapses the response and hazard into one policy.
function battleScenario(game: GameEncounters): EncounterScenario {
  const { instance, frame, requests, inputs, result } = game.save().current!
  const state = { ...frame.state }
  delete state.pending

  const steps = requests
    .filter((r) => r.action !== 'respond')
    .map((request) => ({ request: request.action === 'settle' ? { action: 'wave' } : request }))

  return {
    instance,
    inputs: { stamina: inputs.stamina! },
    steps,
    saveAfter: instance === 'b12' ? 2 : steps.length - 2,
    expect: {
      state,
      participants: Object.fromEntries(
        Object.entries(frame.participants).map(([id, p]) => [id, p.fields]),
      ),
      phase: frame.phase,
      turn: frame.turn,
      outcome: result!.outcome,
      fields: result!.fields,
    },
  }
}

function regressionScenarios(): NonNullable<EncounterProject['scenarios']> {
  const appeal = { request: { action: 'appeal' } }
  const lift = { request: { action: 'lift', args: { pin: 0 } } }
  const tension = { request: { action: 'applyTension' } }
  const draw = { request: { action: 'draw', actor: 'north' } }
  const proof = { outcome: 'victory', track: ['round', 'canWork', 'jobsLeft'] }

  return {
    rescue: battleScenario(rescue().game),
    clear: battleScenario(fold(true).game),
    deadline: battleScenario(fold(false).game),
    hold: battleScenario(hold(49).game),
    lethal: battleScenario(hold(48).game),
    impossible: { instance: 'b12', inputs: { jobs: 6 }, steps: [], proof },
    limited: { instance: 'b12', inputs: { jobs: 6 }, steps: [], proof: { ...proof, maxStates: 2 } },
    compromise: {
      instance: 'council',
      steps: [
        {
          request: { action: 'presentEvidence' },
          expect: { state: { influence: 68, credibility: 8 } },
        },
        appeal,
        appeal,
        appeal,
        appeal,
        appeal,
      ],
      expect: {
        outcome: 'compromise',
        fields: { trustChange: 2, promise: 'escort' },
        state: { patience: 0 },
      },
    },
    expelled: {
      instance: 'council',
      steps: Array.from({ length: 6 }, () => appeal),
      expect: { outcome: 'expelled', state: { patience: 0, influence: 50 } },
    },
    opened: {
      instance: 'cellar',
      steps: [{ ...lift, reject: 'invalid_request' }, tension, lift, tension, lift],
      expect: { state: { remaining: 0, pinsSet: ['outer', 'inner'] }, outcome: 'opened' },
    },
    jammed: {
      instance: 'cellar',
      inputs: { attempts: 1 },
      steps: [tension, lift],
      expect: { outcome: 'jammed', fields: { toolBroken: true } },
    },
    scored: {
      instance: 'dock',
      inputs: { seed: 71 },
      saveAfter: 2,
      steps: [
        draw,
        draw,
        draw,
        draw,
        {
          ...draw,
          expect: {
            state: { hand: ['anchor', 'moon', 'reed', 'boat', 'bell', 'sun'], drawPile: [] },
          },
        },
        { ...draw, reject: 'condition' },
        {
          request: { action: 'select', actor: 'north', args: { card: 'anchor' } },
          expect: { turn: 'south' },
        },
        {
          request: { action: 'answer', actor: 'south' },
          expect: { phase: 'reveal', state: { selected: ['anchor', 'salt'] } },
        },
        { request: { action: 'reveal' } },
      ],
      expect: {
        state: {
          hand: ['moon', 'reed', 'boat', 'bell', 'sun'],
          discard: ['anchor', 'salt'],
          otherHand: [],
          selected: [],
        },
        outcome: 'scored',
        fields: { score: 2, cards: ['anchor', 'salt'] },
      },
    },
  }
}

describe('encounter-view bindings', () => {
  const viewOf = (...cells: EncounterCell[]) =>
    encounterViewSchema.parse({ title: 'Training', rows: [{ cells }] })

  const selected = { selected: true } as const

  const foe = (slot: string): EncounterCell => ({
    kind: 'participant',
    slot,
    id: slot,
    label: slot,
    select: 'target',
    fields: { hp: 'HP' },
  })

  const action = (id: string): EncounterCell => ({ kind: 'action', id, label: id, action: id })

  const hit: EncounterCell = {
    kind: 'action',
    id: 'strike',
    label: 'Strike',
    action: 'hit',
    actor: selected,
    target: selected,
  }

  const hero: EncounterCell = {
    kind: 'participant',
    id: 'ori',
    label: 'Ori',
    slot: 'ori',
    select: 'actor',
  }

  const wave: EncounterCell = {
    kind: 'forecast',
    id: 'wave',
    label: 'Wave',
    policy: 'incoming',
    changes: { stamina: 'Stamina' },
  }

  const hand: EncounterCell = {
    kind: 'cards',
    id: 'hand',
    field: 'hand',
    label: 'Hand',
    play: { action: 'select', actor: 'north', argument: 'card' },
  }

  const pins: EncounterCell = {
    kind: 'board',
    id: 'pins',
    field: 'pinsSet',
    label: 'Pins',
    send: 'remainingIndex',
    positions: [
      { value: 'outer', label: 'Outer' },
      { value: 'inner', label: 'Inner' },
    ],
    play: { action: 'lift', argument: 'pin' },
  }

  const compiled = resolveEncounterProject(pilotProject())

  it('validates instances, roles, collection argument types, duplicate IDs and reserved controls', () => {
    const rules = compiled.setups
    const complete = viewOf(foe('foe0'), hero, hit, wave)
    expect(encounterViewIssues(complete, rules.get('b12'))).toEqual([])
    expect(encounterViewIssues(complete, undefined)[0]?.path).toEqual(['encounter'])
    expect(encounterViewIssues(viewOf(hit), rules.get('b12')).map((i) => i.path.at(-1))).toEqual([
      'actor',
      'target',
    ])
    expect(
      encounterViewIssues(viewOf({ ...pins, send: 'value' }), rules.get('cellar'))[0]?.path.at(-1),
    ).toBe('pin')
    expect(encounterViewIssues(viewOf(action('magic')), rules.get('cellar'))[0]?.path.at(-1)).toBe(
      'action',
    )
    expect(() => viewOf(hand, hand)).toThrow('Duplicate encounter control ID')
    expect(() => viewOf(action('start'))).toThrow('Reserved encounter control ID')
  })

  it('rejects private sources including visibility checks and never exposes a selected card in feedback data', () => {
    for (const field of ['drawPile', 'selected', 'otherHand']) {
      const bad = viewOf({ ...hand, field, visibleWhen: { field, equals: 'salt' } })
      expect(
        encounterViewIssues(bad, compiled.setups.get('dock')).filter((i) =>
          i.message.includes('public encounter field'),
        ),
      ).toHaveLength(2)
    }

    const game = startPilot(pilotProject(), 'dock')
    const cards = viewOf(hand, { kind: 'cards', label: 'Shown', id: 'shown', field: 'discard' })
    const first = presentEncounter(cards, game)!.rows[0]!.cells[0]!.children![0]!
    expect(first.request).toEqual({ action: 'select', actor: 'north', args: { card: 'anchor' } })
    expect(game.act(first.request).ok).toBe(true)
    act(game, 'answer', { actor: 'south' })
    expect(JSON.stringify(presentEncounter(cards, game))).not.toMatch(
      /anchor|salt|otherHand|drawPile/,
    )
    act(game, 'reveal')
    expect(presentEncounter(cards, game)?.rows[0]?.cells[1]?.children?.map((c) => c.label)).toEqual(
      ['anchor', 'salt'],
    )
  })

  it('pages public cards with stable indices and keeps presentation state out of saves', () => {
    const project = pilotProject()
    project.instances.dock!.inputs = { hand: Array.from({ length: 14 }, (_, i) => 'token' + i) }
    const game = startPilot(project, 'dock')
    const saved = game.save()

    const page = presentEncounter(viewOf(hand), game, {}, new Map([['hand', 1]]))!.rows[0]!
      .cells[0]!

    expect(page.page).toEqual({ index: 1, count: 2 })
    expect(page.children?.map((c) => c.id)).toEqual(['hand--12', 'hand--13'])
    expect(page.children?.[1]?.request?.args?.card).toBe('token13')
    expect(game.save()).toEqual(saved)
  })

  it('targets either copy of an opponent independently and discards a spent actor selection', () => {
    const game = startPilot(pilotProject(), 'b12')
    const view = viewOf(foe('foe0'), foe('foe2'), hero, hit, wave)
    const start = game.save()
    const cells = presentEncounter(view, game, { target: 'foe2' })!.rows[0]!.cells
    expect(cells[3]?.request).toEqual({ action: 'hit', actor: 'ori', target: 'foe2' })
    expect(cells[4]?.detail).toContain('Stamina 35 → 21')
    expect(game.save()).toEqual(start)
    expect(game.act(cells[3]!.request).ok).toBe(true)
    const next = presentEncounter(view, game)!
    expect(next.rows[0]!.cells.map((c) => c.detail).slice(0, 2)).toEqual(['HP 14', 'HP 11'])
    expect(next.selection.actor).toBeUndefined()
    expect(next.rows[0]!.cells[3]?.disabled).toBe(true)
  })

  it('retains the independent hazard after the last knockout', () => {
    const source = pilotProject()

    for (const p of Object.values(source.instances.b22!.participants!))
      if ('template' in p && ['pot', 'fox', 'eel'].includes(p.template)) p.overrides = { hp: 1 }
    source.instances.b22!.overrides = { state: { round: { type: 'number', initial: 3 } } }
    const game = startPilot(source, 'b22')

    for (const [index, actor] of ['ori', 'pip', 'vey'].entries())
      act(game, 'hit', { actor, target: 'foe' + index })
    const view = viewOf(wave)
    expect(presentEncounter(view, game)?.rows[0]!.cells[0]!.detail).toBe('hazard · Stamina 35 → 32')
  })

  it('separates visibility from eligibility and maps remaining pin indexes after recovery', () => {
    const game = startPilot(pilotProject(), 'cellar')

    const view = viewOf(pins, {
      ...action('applyTension'),
      visibleWhen: { field: 'tension', equals: false },
    })

    expect(encounterViewIssues(view, compiled.setups.get('cellar'))).toEqual([])
    expect(
      presentEncounter(view, game)?.rows[0]!.cells[0]!.children!.map((c) => c.disabled),
    ).toEqual([true, true])
    act(game, 'applyTension')
    const row = presentEncounter(view, game)!.rows[0]!
    expect(row.cells).toHaveLength(1)
    expect(game.act(row.cells[0]!.children![0]!.request).ok).toBe(true)
    const resumed = new GameEncounters(compiled)
    resumed.restore(game.save())
    act(resumed, 'applyTension')
    const board = presentEncounter(view, resumed)!.rows[0]!.cells[0]!.children!
    expect(board[0]).toMatchObject({ pressed: true, disabled: true })
    expect(board[1]).toMatchObject({
      pressed: false,
      disabled: false,
      request: { args: { pin: 0 } },
    })
    expect(resumed.act(board[1]!.request).ok).toBe(true)
    expect(resumed.result?.outcome).toBe('opened')
  })

  it('excludes the council layout from compatibility while retaining the instance and visit identity', () => {
    const view = viewOf(action('appeal'), action('presentEvidence'))

    const saved = (encounter: string) =>
      gameplaySaveDefinition(encounterViewComponentSchema, {
        type: 'encounter-view',
        encounter,
        id: 'arena',
        view,
      })

    const before = saved('council')
    view.rows[0]!.cells.reverse()
    view.rows[0]!.columns = 1
    expect(saved('council')).toEqual(before)
    expect(saved('cellar')).not.toEqual(before)
    const game = new GameEncounters(compiled)
    expect(game.begin('council')).toBe(true)
    const original = game.save().current!.run
    expect(game.abandon()).toBe(true)
    expect(game.begin('council')).toBe(true)
    expect(game.save().current!.run).not.toBe(original)
  })
})

describe('Nested encounter recovery', () => {
  function nestedProject() {
    const source = pilotProject()

    for (const id of ['b12', 'council', 'dock']) {
      const placement = source.instances[id]!
      const definition = source.definitions[placement.definition]!
      definition.rules = {
        state: {
          opened: { type: 'boolean', initial: false },
          broken: { type: 'boolean', initial: false },
          picks: { type: 'number', initial: 2, bounds: { min: 0, max: 2 } },
          coins: { type: 'number', initial: 0 },
        },
        actions: {
          inspect: {
            ...(id === 'b12'
              ? { phase: 'choose', actor: 'hero', target: 'foe' }
              : id === 'dock'
                ? { phase: 'choose', actor: 'player' }
                : {}),
            args: { tries: 'number' },
            requires: positive(state('picks')),
            effects: [
              set('picks', minus(state('picks'), 1)),
              set('coins', add(state('coins'), bonus(state('opened')))),
            ],
          },
        },
      }
      placement.calls = {
        inspect: {
          instance: 'cellar',
          inputs: { attempts: { arg: 'tries' } },
          outcomes: {
            opened: { opened: { value: true }, broken: { value: false } },
            jammed: { opened: { value: false }, broken: { field: 'toolBroken' } },
          },
        },
      }
    }

    return source
  }

  const open = { action: 'inspect', args: { tries: 2 } }

  function lift(game: GameEncounters) {
    act(game, 'applyTension')
    act(game, 'lift', { args: { pin: 0 } })
  }

  function reload(game: GameEncounters, rules: EncounterRules) {
    const next = new GameEncounters(rules)
    next.restore(JSON.parse(JSON.stringify(game.save())))
    expect(next.save()).toEqual(game.save())

    return next
  }

  for (const id of ['b12', 'council', 'dock']) {
    it.each(['opened', 'jammed', 'cancel'])(
      'returns %s to ' + id + ' with the same pending action, frame and next move',
      (outcome) => {
        const rules = resolveEncounterProject(nestedProject())
        const direct = new GameEncounters(rules)
        expect(direct.enter(id, 'visit')).toBe(true)

        if (id === 'dock') act(direct, 'draw', { actor: 'north' })

        if (id === 'council') act(direct, 'appeal')

        if (id === 'b12') act(direct, 'hit', { actor: 'ori', target: 'foe2' })

        const request = {
          action: 'inspect',
          args: { tries: outcome === 'jammed' ? 1 : 2 },
          ...(id === 'b12'
            ? { actor: 'pip', target: 'foe0' }
            : id === 'dock'
              ? { actor: 'north' }
              : {}),
        }

        const frozen = direct.save().current!
        expect(direct.check(request).ok).toBe(true)
        expect(direct.save().current).toEqual(frozen)
        expect(direct.act(request).ok).toBe(true)
        request.args.tries = 0
        const token = direct.child!.token
        const caller = direct.save().current!.callers[0]!
        expect(caller.frame).toEqual(frozen.frame)
        expect(caller.pending.args!.tries).toBe(outcome === 'jammed' ? 1 : 2)
        expect(direct.returnChild(token)).toBe(false)
        expect(direct.retry()).toBe(false)
        expect(direct.act({ action: 'appeal' }).ok).toBe(false)
        act(direct, 'applyTension')
        const restored = reload(direct, rules)

        const next =
          id === 'b12'
            ? { action: 'work', actor: 'pip' }
            : id === 'dock'
              ? { action: 'draw', actor: 'north' }
              : { action: 'presentEvidence' }

        for (const run of [direct, restored]) {
          if (outcome === 'cancel') {
            expect(run.cancelChild(token)).toBe(true)
            expect(run.save().current!.frame).toEqual(frozen.frame)
          } else {
            act(run, 'lift', { args: { pin: 0 } })

            if (outcome === 'opened') lift(run)
            expect(run.result?.outcome).toBe(outcome)
            expect(run.finish()).toBe(false)
            expect(run.pendingCampaignEffect).toBeNull()
            expect(run.cancelChild(token)).toBe(false)
            expect(run.returnChild(token + 'stale')).toBe(false)
            expect(run.returnChild(token)).toBe(true)
          }

          const consumed = run.save()
          expect(run.returnChild(token)).toBe(false)
          expect(run.cancelChild(token)).toBe(false)
          expect(run.save()).toEqual(consumed)
          expect(run.publicState()).toMatchObject({
            instance: id,
            state: {
              picks: outcome === 'cancel' ? 2 : 1,
              coins: outcome === 'opened' ? 1 : 0,
              broken: outcome === 'jammed',
            },
          })
          expect(run.check(next).ok).toBe(true)
          expect(run.act(next).ok).toBe(true)
        }

        expect(restored.save()).toEqual(direct.save())
        const again = reload(restored, rules)
        expect(again.returnChild(token)).toBe(false)

        if (id === 'dock')
          expect(again.publicState()?.state.hand).toEqual(['anchor', 'moon', 'reed'])
      },
    )
  }

  it('resumes a resolved child once across shared recovery candidates and only pays the root', () => {
    let paid = 0

    const rules: EncounterRules = {
      ...resolveEncounterProject(nestedProject()),
      receipts: new Set(),
      prepare: ({ effect }) => {
        expect(effect).toBe('recordDeal')

        return {
          isCurrent: () => true,
          commit: () => {
            paid++
          },
        }
      },
    }

    const game = new GameEncounters(rules)
    game.enter('council', 'case')
    game.act(open)
    const token = game.child!.token
    lift(game)
    lift(game)
    const saved = game.save()
    const candidate = reload(game, rules)
    let duplicate: boolean | undefined
    candidate.subscribeChanges(() => {
      duplicate = candidate.returnChild(token)
    })
    expect(candidate.returnChild(token)).toBe(true)
    expect(duplicate).toBe(false)
    expect(game.returnChild(token)).toBe(false)
    expect(() => new GameEncounters(rules).restore(saved)).toThrow('Stale')
    expect(paid).toBe(0)
    act(candidate, 'presentEvidence')

    for (let i = 0; i < 5; i++) act(candidate, 'appeal')
    expect(candidate.finish()).toBe(true)
    expect(candidate.finish()).toBe(false)
    expect(paid).toBe(1)
  })

  it('rejects partial, stale or fabricated caller state and validates completed child history', () => {
    const rules = resolveEncounterProject(nestedProject())
    const game = new GameEncounters(rules)
    game.enter('council', 'case')
    game.act(open)
    lift(game)
    const saved = game.save()
    const run = saved.current!

    for (const change of [
      { callers: [] },
      { callers: [{ ...run.callers[0]!, pending: { action: 'appeal' } }] },
      { journal: run.journal!.slice(1) },
      { journal: [...run.journal!, { type: 'return', token: run.run }] },
      { callers: [{ ...run.callers[0]!, frame: { ...run.callers[0]!.frame, randomState: 99 } }] },
    ]) {
      const copy = new GameEncounters(rules)
      expect(() => copy.restore({ ...saved, current: { ...run, ...change } })).toThrow()
      expect(copy.status).toBe('idle')
    }

    lift(game)
    expect(game.returnChild(run.run)).toBe(true)
    const paid = game.save()
    expect(() => new GameEncounters(rules).restore({ ...paid, closed: [] })).toThrow()
    const changed = nestedProject()
    changed.instances.cellar!.routes.opened = null
    expect(() => new GameEncounters(resolveEncounterProject(changed)).restore(paid)).toThrow()
  })

  it('validates, simulates and replays nested requests at a child checkpoint', () => {
    const source = nestedProject()

    const scenario: EncounterScenario = {
      instance: 'council',
      saveAfter: 3,
      steps: [
        open,
        { action: 'applyTension' },
        { action: 'lift', args: { pin: 0 } },
        { action: 'applyTension' },
        { action: 'lift', args: { pin: 0 } },
        { action: '$return' },
        { action: 'appeal' },
      ].map((request) => ({ request })),
      expect: { state: { coins: 1, picks: 1, patience: 5 } },
    }

    source.scenarios = { nested: scenario }
    const { setups } = resolveEncounterProject(source)
    const result = simulateEncounter(setups.get('council')!, scenario, setups)
    expect(result.summary).toMatchObject({
      status: 'passed',
      replay: { matched: true, saveAfter: 3 },
    })
    expect(result.trace[5]).toMatchObject({
      pendingAction: 'inspect',
      nextInstance: 'council',
      effects: [{ type: 'set' }, { type: 'set' }],
      campaign: null,
    })
    expect(() =>
      resolveEncounterProject({
        ...source,
        scenarios: { bad: { instance: 'council', steps: [{ request: { action: '$return' } }] } },
      }),
    ).toThrow('No suspended')
  })

  it('keeps the active child paused and rejects stale tokens on a later visit', () => {
    const rules = resolveEncounterProject(nestedProject())
    const game = new GameEncounters(rules)
    game.enter('council', 'case')
    game.act(open)
    const first = game.child!.token
    game.pause()
    const again = reload(game, rules)
    expect(again.cancelChild(first)).toBe(false)
    expect(again.status).toBe('paused')
    again.resume()
    expect(again.cancelChild(first)).toBe(true)
    again.act(open)
    const second = again.child!.token
    expect(second).not.toBe(first)
    expect(again.cancelChild(first)).toBe(false)
    lift(again)
    lift(again)
    expect(again.returnChild(first)).toBe(false)
    expect(again.returnChild(second)).toBe(true)
    expect(again.retry()).toBe(true)
    expect(again.publicState()?.state).toMatchObject({ picks: 2, coins: 0 })
    again.act(open)
    expect(again.child!.token).not.toBe(first)
    expect(again.child!.token).not.toBe(second)
    reload(again, rules)
  })

  it('makes a failed continuation atomic and abandons the entire stack without payment', () => {
    const source = nestedProject()
    source.definitions.debate!.rules!.actions!.inspect!.effects!.push(set('picks', -1))
    const game = startPilot(source, 'council')
    game.act(open)
    lift(game)
    lift(game)
    const saved = game.save()
    expect(game.returnChild(game.child!.token)).toBe(false)
    expect(game.save()).toEqual(saved)
    expect(game.abandon()).toBe(true)
    expect(game.status).toBe('idle')
    expect(game.enter('council', 'visit')).toBe(false)
    expect(game.begin('council')).toBe(true)
  })

  it('rejects invalid input and outcome mappings and direct recursion during composition', () => {
    for (const bad of [
      { inputs: { attempts: { state: 'broken' } } },
      { outcomes: { opened: {} } },
      { outcomes: { opened: {}, jammed: { coins: { field: 'toolBroken' } } } },
      { instance: 'missing' },
    ]) {
      const source = nestedProject()
      Object.assign(source.instances.council!.calls!.inspect!, bad)
      expect(encounterProjectSchema.safeParse(source).success).toBe(false)
    }

    const recursive = nestedProject()
    recursive.instances.council!.calls = {
      inspect: { instance: 'council', outcomes: { convinced: {}, compromise: {}, expelled: {} } },
    }
    expect(() => resolveEncounterProject(recursive)).toThrow('Recursive')
  })

  it('checks a four-frame stack, refuses a fifth frame, and cancels in reverse order', () => {
    const source = nestedProject()
    source.instances.b12!.calls!.inspect = {
      instance: 'council',
      outcomes: { convinced: {}, compromise: {}, expelled: {} },
    }
    source.instances.council!.calls!.inspect = {
      instance: 'dock',
      outcomes: { scored: { coins: { field: 'score' } }, draw: {} },
    }
    const rules = resolveEncounterProject(source)
    source.instances.cellar!.calls = {
      applyTension: { instance: 'b13', outcomes: { victory: {}, defeat: {}, retreat: {} } },
    }
    expect(() => resolveEncounterProject(source)).toThrow('depth')
    // A host can supply already-composed setups, so runtime guards are necessary too.
    rules.setups.get('cellar')!.instance.calls = source.instances.cellar!.calls
    const root = new GameEncounters(rules)
    root.enter('b12', 'case')
    expect(root.act({ ...open, actor: 'pip', target: 'foe2' }).ok).toBe(true)
    const first = root.child!.token
    root.act(open)
    act(root, 'draw', { actor: 'north' })
    root.act({ ...open, actor: 'north' })
    expect(root.child?.depth).toBe(4)
    const game = reload(root, rules)
    const frozen = game.save()
    expect(game.cancelChild(first)).toBe(false)
    expect(game.act({ action: 'applyTension' })).toMatchObject({ ok: false, code: 'limit' })
    expect(game.save()).toEqual(frozen)

    for (const parent of ['dock', 'council', 'b12']) {
      expect(game.cancelChild(game.child!.token)).toBe(true)
      expect(game.publicState()?.instance).toBe(parent)
    }

    expect(game.child).toBeUndefined()
    expect(game.publicState()?.state.picks).toBe(2)
  })
})

describe('Stored encounter scenarios', () => {
  it('runs all four mechanics and checks complete private replay against independent expectations', () => {
    const scenarios = regressionScenarios()
    const source = { ...pilotProject(), scenarios }
    const before = JSON.stringify(source)
    const { setups } = resolveEncounterProject(source)

    for (const [name, scenario] of Object.entries(scenarios)) {
      const report = simulateEncounter(setups.get(scenario.instance)!, scenario)
      expect(report.summary.status, name + JSON.stringify(report.diagnostics)).toBe(
        name === 'limited' ? 'inconclusive' : 'passed',
      )

      if (scenario.proof) {
        expect(report.analysis?.status).toBe(name === 'limited' ? 'inconclusive' : 'impossible')

        if (name === 'impossible')
          expect(report.analysis?.ranges).toMatchObject({
            jobsLeft: { min: 1, max: 6 },
            round: { min: 1, max: 5 },
          })
      } else {
        expect(report.summary.replay?.matched).toBe(true)
        expect(report.summary.outcome).toBe(scenario.expect!.outcome)
      }

      if (name === 'compromise' || name === 'opened' || name === 'clear')
        expect(report.diagnostics.some((row) => row.code === 'conflicting_outcomes')).toBe(true)

      if (name === 'compromise') {
        expect(report.summary.diagnosticCodes).toContain('conflicting_outcomes')
        const conflict = report.summary.conflicts![0]!
        expect(conflict.step).toBeGreaterThan(0)
        expect(conflict.matched.length).toBeGreaterThan(1)
        expect(conflict.selected).toBe(conflict.matched[0])

        const strict = simulateEncounter(setups.get(scenario.instance)!, {
          ...scenario,
          strictOutcomes: true,
        })

        expect(strict.summary.status).toBe('failed')
        expect(strict.summary.replay?.matched).toBe(true)
        expect(strict.final).toEqual(report.final)
      }

      if (name === 'compromise')
        expect(report.final.campaign).toEqual({
          effect: 'recordDeal',
          args: { delta: 2, obligation: 'escort' },
        })

      if (name === 'scored') {
        expect(JSON.stringify(report)).not.toMatch(/"(drawPile|otherHand|selected|randomState)"/)
        expect(
          report.trace.slice(0, -1).some((row) => JSON.stringify(row).includes('"salt"')),
        ).toBe(false)
        expect(report).toEqual(simulateEncounter(setups.get('dock')!, scenario))
      }
    }

    expect(JSON.stringify(source)).toBe(before)
    const output = process.env.ANCADEBA_SCENARIO_EXPORT

    if (output) writeFileSync(output, JSON.stringify(scenarios, null, 2) + '\n', { flag: 'wx' })
  }, 30000)

  it('does not trust an entry guard, a small search or a changed rule as an impossibility proof', () => {
    const scenario = regressionScenarios().impossible!
    const project = pilotProject()
    delete project.definitions.crew!.entryRequires
    const setup = () => resolveEncounterProject(project).setups.get('b12')!
    expect(simulateEncounter(setup(), scenario).summary.proof).toBe('impossible')
    expect(simulateEncounter(setup(), { ...scenario, inputs: { jobs: 5 } }).summary.proof).toBe(
      'inconclusive',
    )
    project.libraries.crew!.rules!.actions!.work!.effects![1] = set(
      'jobsLeft',
      minus(state('jobsLeft'), 2),
    )
    expect(simulateEncounter(setup(), scenario).summary.proof).toBe('inconclusive')
  })

  it('reports invalid requests, exhausted choices and mismatched expectations separately', () => {
    const setups = resolveEncounterProject(pilotProject()).setups
    const setup = setups.get('council')!

    const run = (steps: unknown[], inputs = {}) =>
      simulateEncounter(setup, { instance: 'council', steps, inputs })

    expect(run([{ request: { action: 'missing' } }]).summary.status).toBe('invalid')
    expect(run([], { audience: 'bad' }).summary.status).toBe('invalid')
    expect(
      run([{ request: { action: 'appeal' }, expect: { state: { patience: 100 } } }]).diagnostics[0]
        ?.path,
    ).toEqual(['steps', 0, 'expect', 'state', 'patience'])
    setup.definition.state.patience!.initial = 0
    expect(run([]).diagnostics).toContainEqual(expect.objectContaining({ code: 'no_legal_moves' }))
    const lock = setups.get('cellar')!

    const sample = simulateEncounter(lock, {
      instance: 'cellar',
      inputs: { attempts: 0 },
      steps: [],
    })

    expect(sample.summary.status).toBe('inconclusive')
    expect(sample.final.exhaustive).toBe(false)
    expect(sample.diagnostics[0]?.code).toBe('incomplete_choices')
  })
  it('keeps bounded and recursive effects atomic and shows the failed path', () => {
    const setups = resolveEncounterProject(pilotProject()).setups

    const crew = simulateEncounter(setups.get('b12')!, {
      instance: 'b12',
      inputs: { beat: 0 },
      steps: [{ request: { action: 'work', actor: 'pip' }, reject: 'bounds' }],
    })

    expect(crew.trace[0]).toMatchObject({
      changes: {},
      result: { ok: false, code: 'bounds', path: ['actions', 'work', 'effects', 0] },
    })
    const debate = setups.get('council')!
    debate.definition.triggers!.argued![0]!.effects.push({ type: 'emit', event: 'argued' })

    const result = simulateEncounter(debate, {
      instance: 'council',
      steps: [{ request: { action: 'appeal' } }],
    })

    expect(result.trace[0]).toMatchObject({
      changes: {},
      result: { ok: false, code: 'recursive_event' },
    })
    debate.definition.triggers!.argued = Array.from({ length: 24 }, () => ({
      effects: Array.from({ length: 100 }, () => set('patience', 1)),
    }))

    const exhausted = simulateEncounter(debate, {
      instance: 'council',
      steps: [{ request: { action: 'appeal' }, reject: 'limit' }],
    })

    expect(exhausted.trace[0]).toMatchObject({
      changes: {},
      truncated: true,
      result: { ok: false, code: 'limit' },
    })
    expect(exhausted.final.state?.patience).toBe(6)
  })
})

// The standalone repository does not ship the Hub's private project.
// Supply the original archive to compare our declarations with the saved game.
const archive = process.env.ANCADEBA_BRINDLE_PROJECT

if (archive) {
  describe('A Feast for Brindle project archive', () => {
    const files = unzipSync(readFileSync(archive))
    const read = (name: string): unknown => JSON.parse(strFromU8(files[name]!))
    const rules = gameRulesSchema.parse(read('rules/journey.json'))

    function originalResponse(id: string, values: Map<string, boolean | number>) {
      return rules.actions['resolve-' + id]!.find((candidate) =>
        candidate.when.every((c) => {
          if (c.type === 'state-is') return values.get(c.path[0]!) === c.value

          if (c.type === 'state-compare') {
            const n = values.get(c.path[0]!)

            if (typeof n === 'number' && c.operator === 'gte') return n >= c.value

            if (typeof n === 'number' && c.operator === 'lte') return n <= c.value
          }

          throw Error('Unexpected condition in Brindle resolution')
        }),
      )
    }

    // Match every living-slot mask on every round where the original rules reach a response.
    it.each(battles)(
      'matches $id policy forecasts and damage against the original response branches',
      (battle) => {
        const source = resolveEncounterProject(pilotProject()).setups.get(battle.id)!
        const last = battle.mode === 'hold' ? battle.limit : battle.limit - 1
        const masks = 2 ** battle.enemies.length
        let comparisons = 0

        for (let round = 1; round <= last; round++)
          for (let mask = 0; mask < masks; mask++) {
            const setup = structuredClone(source)
            setup.definition.state.round!.initial = round
            setup.definition.state.moves!.initial = 0

            const values = new Map<string, boolean | number>([
              ['turn', round],
              ['work', 0],
              ['hp', 0],
              ['beat', 1],
              ['p', false],
              ['v', false],
              ['o', false],
              ['singer', false],
            ])

            battle.enemies.forEach((enemy, i) => {
              const hp = mask & (1 << i) ? enemy.fields.hp : 0
              setup.instance.participants!['foe' + i]!.fields.hp = hp
              values.set('foe' + (i + 1), hp)
            })
            const branch = originalResponse(battle.id, values)

            if (!branch) throw Error('Missing Brindle response')

            // The first branch at zero stamina carries the exact lethal threshold, or has no damage.
            const threshold = branch.when.find(
              (c) => c.type === 'state-compare' && c.path[0] === 'hp' && c.operator === 'lte',
            )

            const damage = threshold?.type === 'state-compare' ? threshold.value : 0
            const game = play(setup).game
            act(game, 'endRound')
            const pending = forecast(game)
            expect(pending.state.stamina).toBe(35 - damage)
            const result = game.act({ action: 'wave' })
            expect(result.ok).toBe(true)
            expect(game.publicState()?.state).toEqual(pending.state)
            comparisons++
          }

        expect(comparisons).toBe(last * masks)
      },
    )

    it.each([
      { id: 'b12', play: rescue, outcome: 'victory' },
      { id: 'b13', play: () => fold(true), outcome: 'victory' },
      { id: 'b13', play: () => fold(false), outcome: 'defeat' },
      { id: 'b22', play: () => hold(48), outcome: 'defeat' },
      { id: 'b22', play: () => hold(49), outcome: 'victory' },
    ])(
      'selects the shipped $id $outcome branch from the played final round',
      ({ id, play, outcome }) => {
        const {
          game,
          before: { state, participants },
        } = play()

        const battle = battles.find((entry) => entry.id === id)!

        const values = new Map<string, boolean | number>([
          ['turn', Number(state.round)],
          ['hp', Number(state.stamina)],
          ['work', battle.jobs - Number(state.jobsLeft)],
          ['p', Boolean(participants.pip!.fields.ready)],
          ['v', Boolean(participants.vey!.fields.ready)],
          ['o', Boolean(participants.ori!.fields.ready)],
          ['singer', false],
        ])

        battle.enemies.forEach((_, i) =>
          values.set('foe' + (i + 1), Number(participants['foe' + i]!.fields.hp)),
        )

        const branch = originalResponse(id, values)

        expect(branch?.effects).toContainEqual({
          type: 'enter-scene',
          scene: outcome === 'victory' ? 'win-' + id : 'fallen',
        })
        expect(game.result?.outcome).toBe(outcome)
      },
    )

    // Independent oracle from the original first-match branches. Only the shipped strike
    // vocabulary is accepted here so a new condition cannot silently pass.
    it.each(battles)(
      'compares $id strikes against the shipped rules across gear, rank and Beat',
      (battle) => {
        let comparisons = 0

        for (const [actorId, code] of [
          ['pip', 'p'],
          ['vey', 'v'],
          ['ori', 'o'],
        ] as const) {
          for (const [slot, enemy] of battle.enemies.entries()) {
            for (const spoon of [false, true])
              for (const rank of [1, 5])
                for (const beat of [1, 6]) {
                  const setup = brindle(battle)
                  Object.assign(setup.instance.inputs, { spoon, rank, beat })
                  const foe = 'foe' + (slot + 1)

                  const values = new Map<string, boolean | number>([
                    ['rank', rank],
                    ['spoon', spoon],
                    ['beat', beat],
                    [code, true],
                    [foe, enemy.fields.hp],
                  ])

                  const branch = rules.actions[code + 'hit' + slot]!.find((candidate) =>
                    candidate.when.every((c) => {
                      if (c.type === 'state-is') return values.get(c.path[0]!) === c.value

                      if (c.type === 'state-compare') {
                        const value = values.get(c.path[0]!)

                        if (typeof value === 'number' && c.operator === 'gte')
                          return value >= c.value

                        if (typeof value === 'number' && c.operator === 'lte')
                          return value <= c.value
                      }

                      throw Error('Unexpected condition in shipped strike')
                    }),
                  )

                  expect(branch).toBeDefined()

                  for (const e of branch!.effects) {
                    if (e.type === 'adjust-state' && e.operation === 'add')
                      values.set(e.path[0]!, Number(values.get(e.path[0]!)) + e.value)

                    if (
                      e.type === 'set-state' &&
                      (typeof e.value === 'boolean' || typeof e.value === 'number')
                    )
                      values.set(e.path[0]!, e.value)
                  }

                  const fight = new EncounterActions(setup)
                  const targetId = 'foe' + slot
                  expect(fight.apply({ action: 'hit', actor: actorId, target: targetId })).toEqual({
                    ok: true,
                  })
                  const actual = fight.snapshot()
                  expect(actual.participants[targetId]!.fields.hp).toBe(values.get(foe))
                  expect(actual.participants[actorId]!.fields.ready).toBe(values.get(code))
                  expect(actual.state.beat).toBe(values.get('beat'))
                  comparisons++
                }
          }
        }

        expect(comparisons).toBe(24 * battle.enemies.length)
      },
    )

    const names = new Map(
      Object.entries({
        hare: 'Salt hare',
        mite: 'Glass mite',
        ram: 'Bread Ram',
        pot: 'Marching pot',
        fox: 'Choir fox',
        eel: 'Lamp eel',
      }),
    )

    it.each(battles)(
      'matches the $id scene, initial values and resolution conditions',
      (battle) => {
        const view = resolvedEncounterSchema.parse(brindle(battle))
        const scene = sceneSchema.parse(read('scenes/fight-' + view.id + '.json'))

        const text = (key: string) => {
          const component = scene.components.find((c) => c.id === key)

          if (component?.type !== 'text') throw Error('Missing text ' + key)

          return component.text
        }

        const begin = rules.actions['begin-' + view.id]![0]!.effects

        const initial = (key: string) =>
          begin.flatMap((e) => (e.type === 'set-state' && e.path[0] === key ? [e.value] : []))

        expect(initial('battle')).toEqual([view.id])
        expect(initial('objectiveCount')).toEqual([view.state.jobsLeft])
        expect(initial('turn')).toEqual([view.state.round])
        expect(text('clock')).toContain('ROUND  {{turn}} / ' + battle.limit)
        expect(scene.components.some((c) => c.id === 'pwork')).toBe(view.state.canWork)
        expect(scene.components.filter((c) => /^foe\d+$/.test(c.id))).toHaveLength(
          battle.enemies.length,
        )
        battle.enemies.forEach(({ fields }, index) => {
          expect(initial('foe' + (index + 1))).toEqual([fields.hp])
          expect(text('foe' + index)).toContain(names.get(fields.creature)!)
          expect(text('foe' + index)).toContain('{{foe' + (index + 1) + '}}')
        })
        const resolve = rules.actions['resolve-' + view.id]!

        const wins = resolve.filter((b) =>
          b.effects.some((e) => e.type === 'enter-scene' && e.scene === 'win-' + view.id),
        )

        expect(wins.length).toBeGreaterThan(0)

        for (const branch of wins) {
          expect(branch.effects).toContainEqual(
            expect.objectContaining({
              type: 'adjust-state',
              path: ['cash'],
              operation: 'add',
              value: 3,
            }),
          )

          if (battle.mode === 'hold') {
            expect(branch.when).toContainEqual({
              type: 'state-is',
              path: ['turn'],
              value: battle.limit,
            })
          } else {
            const cleared =
              battle.mode === 'clear'
                ? battle.enemies.map((_, i) => ({
                    type: 'state-is',
                    path: ['foe' + (i + 1)],
                    value: 0,
                  }))
                : []

            expect(branch.when).toEqual([
              ...cleared,
              { type: 'state-compare', path: ['work'], operator: 'gte', value: battle.jobs },
            ])
          }
        }

        if (battle.mode === 'hold') {
          const lastWin = wins.at(-1)!
          const lethal = resolve[resolve.indexOf(lastWin) - 1]!
          expect(lethal.when.slice(0, -1)).toEqual(lastWin.when)
          expect(lethal.when.at(-1)).toMatchObject({
            type: 'state-compare',
            path: ['hp'],
            operator: 'lte',
          })
          expect(lethal.effects).toContainEqual({ type: 'enter-scene', scene: 'fallen' })

          // With no enemies left the round-three hazard still costs three stamina.
          const empty = battle.enemies.map((_, i) => ({
            type: 'state-is',
            path: ['foe' + (i + 1)],
            value: 0,
          }))

          const hazard = resolve.find(
            (b) =>
              b.when.length === 1 + empty.length &&
              b.when.some(
                (c) =>
                  c.type === 'state-is' &&
                  c.path[0] === 'turn' &&
                  c.value === battle.hazardInterval,
              ) &&
              empty.every(({ path }) =>
                b.when.some((c) => c.type === 'state-is' && c.path[0] === path[0] && c.value === 0),
              ),
          )

          expect(hazard?.effects).toContainEqual(
            expect.objectContaining({
              type: 'adjust-state',
              path: ['hp'],
              value: -battle.hazardDamage,
            }),
          )
        }
      },
    )
  })
}
