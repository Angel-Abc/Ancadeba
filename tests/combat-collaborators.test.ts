import { describe, expect, it, vi } from 'vite-plus/test'
import {
  combatDefinitionSchema,
  inventorySchema,
  type CombatDefinition,
  gameSchema,
  sceneSchema,
  gameRulesSchema,
  levelingProfileSchema,
} from '@ancadeba/schemas'
import {
  GameCombat,
  GameInventory,
  CombatSimulation,
  chooseEnemyAction,
  enemyDecisionState,
  GameLifecycle,
  MapStateTransactions,
  assembleGameData,
  type CombatRewardService,
  type CombatLevelingService,
  type CombatStatsService,
  type IGameBindings,
  type EngineMessages,
} from '@ancadeba/game-runtime'
import { MessageBus } from '@ancadeba/utilities'

function fixture(configure?: (definition: CombatDefinition) => void) {
  const definition = combatDefinitionSchema.parse({
    'schema-version': '1.0.0',
    id: 'fight',
    label: 'Fight',
    seed: 1,
    player: {
      id: 'player',
      label: 'Player',
      health: { source: 'game.state', path: ['hp'] },
      maximumHealth: 10,
      moves: ['attack'],
      leveling: 'hero',
    },
    enemies: [
      {
        id: 'enemy',
        label: 'Enemy',
        health: { source: 'game.state', path: ['enemyHp'] },
        maximumHealth: 2,
        moves: ['guard'],
        rotation: ['guard'],
      },
    ],
    moves: {
      attack: { type: 'attack', label: 'Attack', damage: { min: 10, max: 10 }, apCost: 1 },
      guard: { type: 'guard', label: 'Guard', guard: 1, apCost: 1 },
    },
    outcomes: { victory: 'fight', defeat: 'fight', escaped: 'fight' },
  })

  const scene = sceneSchema.parse({
    'schema-version': '1.0.0',
    id: 'fight',
    title: 'Fight',
    type: 'game',
    screen: { type: 'grid', grid: { rows: 1, columns: 1 } },
    components: [
      { type: 'combat', id: 'combat', encounter: 'fight', placement: { row: 1, column: 1 } },
    ],
  })

  const assembled = assembleGameData(
    gameSchema.parse({
      'schema-version': '1.0.0',
      id: 'game',
      title: 'Game',
      version: '1',
      rules: ['values'],
      scenes: ['fight'],
      combat: ['fight'],
      leveling: ['hero'],
      'initial-scene': 'fight',
    }),
    new Map([['fight', scene]]),
    undefined,
    undefined,
    new Map(),
    new Map(),
    undefined,
    new Map([
      [
        'values',
        gameRulesSchema.parse({
          state: [
            { path: ['hp'], value: 10 },
            { path: ['enemyHp'], value: 2 },
            { path: ['xp'], value: 0 },
            { path: ['level'], value: 1 },
          ],
          actions: {},
        }),
      ],
    ]),
    new Map([['fight', definition]]),
    new Map([
      [
        'hero',
        levelingProfileSchema.parse({
          'schema-version': '1.0.0',
          id: 'hero',
          label: 'Hero',
          xp: { source: 'game.state', path: ['xp'] },
          level: { source: 'game.state', path: ['level'] },
          levels: [{ xp: 0 }],
        }),
      ],
    ]),
  )

  configure?.(definition)
  const data = configure ? { ...assembled, combat: new Map([['fight', definition]]) } : assembled

  const lifecycle = new GameLifecycle(data, {
    createGameState: () => undefined,
    createSceneState: () => undefined,
  })

  lifecycle.startGame()
  const active = lifecycle.enterScene('fight')

  const values = new Map([
    ['hp', 10],
    ['enemyHp', 2],
  ])

  const releaseBindings = vi.fn()

  const bindings: IGameBindings = {
    read: ({ path }) => ({ status: 'resolved', value: values.get(String(path[0])) ?? 0 }),
    subscribeChanges: () => releaseBindings,
  }

  const rewardNotification = vi.fn()
  const releaseRewards = vi.fn()

  const complete = vi.fn(() => rewardNotification)

  const rewards: CombatRewardService = {
    capture: vi.fn(),
    canCommand: vi.fn(() => true),
    execute: vi.fn(),
    prepareVictory: () => complete,
    text: () => '',
    subscribeChanges: () => releaseRewards,
  }

  const releaseLeveling = vi.fn()
  let levelVersion = {}

  const leveling: CombatLevelingService = {
    version: vi.fn(() => levelVersion),
    moveAvailable: vi.fn(() => true),
    text: () => '',
    subscribeChanges: () => releaseLeveling,
  }

  const releaseTemporary = vi.fn()
  let statsVersion = {}

  const acquire = vi.fn(() => true)
  const release = vi.fn()

  const stats: CombatStatsService = {
    setTemporaryEffects: vi.fn(() => releaseTemporary),
    baseSnapshot: vi.fn(),
    encounterIssue: vi.fn(),
    encounterVersion: vi.fn(() => statsVersion),
    acquire,
    release,
  }

  const messages = new MessageBus<EngineMessages>()

  const createCombat = (inventory?: GameInventory) =>
    new GameCombat(
      lifecycle,
      bindings,
      new MapStateTransactions(values, [['hp'], ['enemyHp']]),
      messages,
      () => ({
        progression: { turn: 1, worldTimeMs: 0 },
        isCurrent: () => true,
        commit: () => {},
        notify: () => {},
      }),
      () => {},
      rewards,
      leveling,
      stats,
      inventory,
    )

  const combat = createCombat()

  return {
    data,
    createCombat,
    combat,
    acquire,
    release,
    complete,
    active,
    lifecycle,
    messages,
    definition: data.combat!.get('fight')!,
    rewards,
    leveling,
    stats,
    values,
    rewardNotification,
    releaseBindings,
    releaseRewards,
    releaseLeveling,
    releaseTemporary,
    changeStats: () => {
      statsVersion = {}
    },
    changeLeveling: () => {
      levelVersion = {}
    },
    request: (command: Parameters<GameCombat['request']>[2]) => {
      combat.request(active, 'combat', command)
      messages.flush()
    },
  }
}

describe('combat collaborator ports', () => {
  it('accepts structural collaborators, releases encounter locks and completes rewards once', () => {
    const game = fixture()

    try {
      expect(game.combat.snapshot(game.active, 'combat')?.phase).toBe('planning')
      expect(game.acquire).toHaveBeenCalled()
      game.request({ type: 'queue-move', move: 'attack' })
      game.request({ type: 'end-turn' })
      expect(game.values.get('enemyHp')).toBe(0)
      expect(game.release).toHaveBeenCalledWith('fight')
      expect(game.complete).toHaveBeenCalledOnce()
      expect(game.rewardNotification).toHaveBeenCalledOnce()
      game.request({ type: 'end-turn' })
      expect(game.complete).toHaveBeenCalledOnce()
    } finally {
      game.combat.dispose()
      game.lifecycle.dispose()
    }
  })

  it('validates every encounter before acquiring locks and rolls back a failed reservation batch', () => {
    const game = fixture()
    const saved = game.combat.save().fight!
    game.lifecycle.leaveScene()
    game.combat.dispose()
    game.acquire.mockClear()

    const inventory = new GameInventory(
      inventorySchema.parse({
        'schema-version': '1.0.0',
        owners: { player: { label: 'Player' } },
        itemTypes: { scroll: { label: 'Scroll' } },
        items: {
          first: { itemType: 'scroll', placement: { type: 'carried', owner: 'player' } },
          second: { itemType: 'scroll', placement: { type: 'carried', owner: 'player' } },
        },
      }),
    )

    const candidate = game.createCombat(inventory)

    const plan = ['first', 'second'].map((item) => ({
      move: 'attack',
      target: 'enemy',
      item,
      itemType: 'scroll',
      consume: true,
    }))

    const fight = { ...saved, plan }
    const reserve = vi.spyOn(inventory, 'reserveItem')

    try {
      expect(() =>
        candidate.restore({ fight: { ...fight, outcome: 'escaped' } }, game.data),
      ).toThrow('Invalid saved combat plan')
      expect(() => candidate.restore({ fight, missing: saved }, game.data)).toThrow(
        'Unknown saved encounter',
      )
      expect(() =>
        candidate.restore({ fight: { ...fight, plan: [plan[0]!, plan[0]!] } }, game.data),
      ).toThrow('Invalid saved item reservation')
      expect(candidate.save()).toEqual({})
      expect(game.acquire).not.toHaveBeenCalled()
      expect(reserve).not.toHaveBeenCalled()

      const reserveItem = GameInventory.prototype.reserveItem.bind(inventory)
      reserve.mockImplementationOnce(reserveItem).mockReturnValueOnce('already reserved')

      expect(() => candidate.restore({ fight }, game.data)).toThrow(
        'Invalid saved item reservation',
      )
      expect(candidate.save()).toEqual({})
      expect(game.release).toHaveBeenCalledWith('fight')
      expect(inventory.isReserved('first')).toBe(false)
      expect(inventory.isReserved('second')).toBe(false)

      candidate.restore({ fight }, game.data)
      expect(candidate.save().fight?.plan).toEqual(plan)
      expect(inventory.isReserved('first')).toBe(true)
      expect(inventory.isReserved('second')).toBe(true)
    } finally {
      candidate.dispose()
      game.lifecycle.dispose()
    }
  })

  it('keeps a winning turn retryable when reward preparation fails', () => {
    const game = fixture()

    try {
      vi.spyOn(game.rewards, 'prepareVictory').mockImplementationOnce(() => {
        throw new Error('reward unavailable')
      })
      game.request({ type: 'queue-move', move: 'attack' })
      game.request({ type: 'end-turn' })
      expect(game.values.get('enemyHp')).toBe(2)
      expect(game.combat.outcome('fight')).toBeUndefined()
      expect(game.complete).not.toHaveBeenCalled()
      game.request({ type: 'end-turn' })
      expect(game.combat.outcome('fight')).toBe('victory')
      expect(game.complete).toHaveBeenCalledOnce()
    } finally {
      game.combat.dispose()
      game.lifecycle.dispose()
    }
  })

  it('reads combat state without acquiring locks or recording an outcome', () => {
    const game = fixture()

    try {
      expect(game.acquire).toHaveBeenCalledOnce()
      game.values.set('enemyHp', 0)
      const before = game.combat.save()
      game.combat.snapshot(game.active, 'combat')
      game.combat.canCommand(game.active, 'combat', { type: 'end-turn' })
      expect(game.combat.save()).toEqual(before)
      expect(game.release).not.toHaveBeenCalled()
    } finally {
      game.combat.dispose()
      game.lifecycle.dispose()
    }
  })

  it.each(['stats', 'leveling'])(
    'rejects a queued command when %s changes before delivery',
    (changed) => {
      const game = fixture()

      try {
        game.combat.snapshot(game.active, 'combat')
        game.combat.request(game.active, 'combat', { type: 'queue-move', move: 'attack' })

        if (changed === 'stats') game.changeStats()
        else game.changeLeveling()
        game.messages.flush()
        expect(game.combat.snapshot(game.active, 'combat')?.plan).toEqual([])
        expect(game.values.get('enemyHp')).toBe(2)
      } finally {
        game.combat.dispose()
        game.lifecycle.dispose()
      }
    },
  )

  it('releases collaborator subscriptions and temporary-effect hooks exactly once', () => {
    const game = fixture()
    game.combat.dispose()
    game.combat.dispose()
    expect(game.releaseBindings).toHaveBeenCalledOnce()
    expect(game.releaseRewards).toHaveBeenCalledOnce()
    expect(game.releaseLeveling).toHaveBeenCalledOnce()
    expect(game.releaseTemporary).toHaveBeenCalledOnce()
    game.lifecycle.dispose()
  })
})

it.each([
  ['ready', true],
  ['insufficient AP', false],
  ['insufficient resource', false],
  ['unmet requirement', false],
  ['blocked move category', false],
  ['stun', false],
  ['cooldown', false],
  ['queued cooldown move', false],
  ['equipment unavailable', false],
] as const)(
  'agrees on move eligibility for live combat, simulation and enemy AI with %s',
  (scenario, expected) => {
    const game = fixture((definition) => {
      const move = definition.moves.attack!
      definition.player.ap = 2
      const enemy = definition.enemies[0]!
      enemy.ap = 2
      enemy.moves = ['attack']
      enemy.rotation = ['attack']

      if (scenario === 'insufficient AP') move.apCost = 3

      if (scenario === 'insufficient resource') {
        definition.mechanics = {
          resources: { energy: { maximum: 2, initial: 1, label: 'Energy', description: '' } },
          phases: {},
          triggers: {},
          victory: 'enemies-defeated',
        }
        move.resourceCosts = { energy: 2 }
      }

      if (scenario === 'unmet requirement')
        move.requirements = [{ type: 'health', actor: 'self', operator: 'lt', value: 1 }]

      if (scenario === 'blocked move category') {
        move.categories = ['melee']
        definition.player.blockedMoveCategories = ['melee']
        enemy.blockedMoveCategories = ['melee']
      }

      if (scenario === 'stun')
        definition.statuses = {
          stun: { type: 'stun', label: 'Stun', description: '', duration: 2 },
        }

      if (scenario === 'queued cooldown move' || scenario === 'cooldown') move.cooldown = 2

      if (scenario === 'equipment unavailable') {
        for (const actor of [definition.player, enemy]) {
          actor.moves = ['guard']
          actor.equipmentMoves = ['attack']
        }
      }
    })

    const saved = game.combat.save().fight!
    game.lifecycle.leaveScene()
    game.combat.dispose()
    const live = game.createCombat()

    const statuses =
      scenario === 'stun'
        ? Object.fromEntries(
            ['player', 'enemy'].map((id) => [id, [{ id: 'stun', source: id, remaining: 2 }]]),
          )
        : {}

    const cooldowns = scenario === 'cooldown' ? { player: { attack: 3 }, enemy: { attack: 3 } } : {}
    const health = { player: 10, enemy: 2 }
    const definition = game.definition

    try {
      live.restore({ fight: { ...saved, statuses, cooldowns } }, game.data)
      const scene = game.lifecycle.enterScene('fight')

      const simulation = new CombatSimulation(definition, {
        health,
        maximumHealth: health,
        statuses,
        cooldowns,
      })

      const memory = enemyDecisionState()
      const command = { type: 'queue-move', move: 'attack' } as const

      if (scenario === 'queued cooldown move') {
        live.request(scene, 'combat', command)
        game.messages.flush()
        simulation.queue('attack', 'enemy')
        memory.reserved.add('attack')
      }

      const enemy = definition.enemies[0]!

      const choice = chooseEnemyAction(
        definition,
        enemy,
        {
          health,
          maximumHealth: health,
          statuses,
          cooldowns,
          round: 1,
          resources: saved.mechanics?.resources ?? {},
          phase: undefined,
        },
        memory,
        scenario === 'queued cooldown move' ? 1 : 0,
      )

      expect(live.canCommand(scene, 'combat', command)).toBe(expected)
      expect(simulation.queueIssue('attack', 'enemy') === undefined).toBe(expected)
      expect(choice?.move === 'attack').toBe(expected)
    } finally {
      live.dispose()
      game.lifecycle.dispose()
    }
  },
)

it('uses the injected leveling eligibility policy', () => {
  const game = fixture()

  try {
    game.leveling.moveAvailable = () => false
    expect(
      game.combat.canCommand(game.active, 'combat', { type: 'queue-move', move: 'attack' }),
    ).toBe(false)
    game.leveling.moveAvailable = () => true
    expect(
      game.combat.canCommand(game.active, 'combat', { type: 'queue-move', move: 'attack' }),
    ).toBe(true)
  } finally {
    game.combat.dispose()
    game.lifecycle.dispose()
  }
})
