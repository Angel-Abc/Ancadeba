import { GameEncounters, type EncounterRules } from './gameEncounters.js'
import { GameQuests } from './quests.js'
import { GameDialogue } from './dialogue.js'
import type { GameMessageHistory } from './messageHistory.js'
import type { IStoryStateTransactions } from './storyState.js'
import { GameItemUse } from './itemUse.js'
import { GameLeveling } from './leveling.js'
import { GameCombatStats } from './combatStats.js'
import { GameCombatRewards } from './combatRewards.js'
import {
  runCleanups,
  type ILogger,
  type IMonotonicClock,
  type ITaskScheduler,
} from '@ancadeba/utilities'
import { ActionProcessor } from './actionProcessor.js'
import type { GameRules } from './actions.js'
import { gameplayLifecycle } from './gameplayLifecycle.js'
import type { GameInstance, IGameRuntime, IGameLifecycle, SceneInstance } from './gameLifecycle.js'
import { GameActionBar } from './actionBar.js'
import { GameMapMovement } from './mapMovement.js'
import { GameMapObjects } from './mapObjects.js'
import { GameNearbyContext } from './nearbyContext.js'
import { GameInventoryContext } from './inventoryContext.js'
import { GameEquipment } from './equipment.js'
import { GameTrading } from './trading.js'
import type { IStateTransactions } from './stateTransactions.js'
import { GameCombat } from './combat.js'
import { GameBindings } from './gameBindings.js'
import type { GameMessageScope } from './gameMessageScope.js'
import { TimerService, type TimerId } from './timers.js'
import type { GameSave } from '@ancadeba/schemas'
import type { PreparedProgression } from './progression.js'
import { GameTiming } from './gameTiming.js'
import { GameLoot } from './lootTables.js'

import { bindEncounterCampaign } from './encounterCampaign.js'

/** Owns actions, bindings, and private host timers for one playthrough. */
export class GameActionRuntime implements IGameRuntime {
  readonly encounters: GameEncounters | undefined
  readonly loot: GameLoot | undefined
  readonly quests: GameQuests | undefined
  readonly dialogue: GameDialogue | undefined
  readonly actions: ActionProcessor
  readonly bindings: GameBindings
  readonly actionBar: GameActionBar | undefined
  readonly mapMovement: GameMapMovement | undefined
  readonly mapObjects: GameMapObjects | undefined
  readonly nearby: GameNearbyContext | undefined
  readonly inventorySelection: GameInventoryContext | undefined
  readonly equipment: GameEquipment | undefined
  readonly trading: GameTrading | undefined
  readonly combatRewards: GameCombatRewards | undefined
  readonly leveling: GameLeveling
  readonly combatStats: GameCombatStats
  readonly itemUse: GameItemUse | undefined
  readonly combat: GameCombat | undefined
  private readonly timers: TimerService
  private started = false
  private disposed = false
  private paused = false
  private readonly timing: GameTiming

  get messageHistory() {
    return this.history?.entries
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    this.encounters?.suspend(paused)
    this.timing.setPaused(paused)
    this.messages.setPaused(paused)
    this.mapMovement?.setPaused(paused)
  }

  save(): Pick<
    GameSave,
    | 'encounters'
    | 'combat'
    | 'rewards'
    | 'quests'
    | 'dialogue'
    | 'mapObjectPositions'
    | 'mapPositions'
    | 'exploredTiles'
    | 'playerLocation'
    | 'playerLeash'
    | 'leveling'
    | 'messageHistory'
    | 'worldActions'
    | 'worldSchedules'
    | 'loot'
  > {
    return {
      ...this.actions.saveWorldSchedules(),
      ...(this.encounters && { encounters: this.encounters.save() }),
      loot: this.loot?.save(),
      combat: this.combat?.save() ?? {},
      rewards: this.combatRewards?.save() ?? {},
      quests: this.quests?.save() ?? { records: {} },
      dialogue: this.dialogue?.save() ?? {},
      messageHistory: this.history?.entries.slice() ?? [],
      ...(this.mapMovement?.saveLocations(this.paused) ?? { mapPositions: {} }),
      leveling: this.leveling.save(),
    }
  }

  restore(save: GameSave, game: GameInstance): void {
    const scene = game.data.scenes.get(save.scene)

    if (scene?.type !== 'game') throw new Error('Invalid saved scene')

    // Validate the candidate playthrough before the lifecycle releases current progress.
    for (const [id, owner] of Object.entries(game.data.inventory?.owners ?? {}))
      if (owner.combatStats && !this.combatStats.baseSnapshot(id))
        throw new Error('Invalid saved equipment stats')

    for (const id of game.data.leveling?.keys() ?? [])
      if (!this.leveling.snapshot(id)?.available)
        throw new Error('Invalid saved character progression')

    if (save.encounters) {
      if (!this.encounters) throw new Error('Missing encounter library')
      this.encounters.restore(save.encounters)
    }

    this.mapMovement?.restoreLocations(game.data, save)

    if (
      (!this.quests && (Object.keys(save.quests.records).length || save.quests.tracked)) ||
      (!this.dialogue && Object.keys(save.dialogue).length)
    )
      throw new Error('Incompatible saved story')
    this.actions.restoreProgression(save.progression, save.worldSchedules, save.worldActions)

    if (Boolean(this.loot) !== Boolean(save.loot)) throw new Error('Incompatible saved loot state')

    if (save.loot) this.loot!.restore(save.loot)
    this.leveling.restore(save.leveling)
    this.quests?.restore(save.quests)
    this.dialogue?.restore(save.dialogue)
    this.history?.restore(save.messageHistory)
    this.combatRewards?.restore(save.rewards)
    this.combat?.restore(save.combat, game.data)
  }

  constructor(
    game: GameInstance,
    rules: GameRules,
    readonly messages: GameMessageScope,
    scheduler: ITaskScheduler,
    clock: IMonotonicClock,
    logger: ILogger,
    private readonly isRunning: () => boolean,
    private readonly onStart: () => void,
    allocateTimerId: () => TimerId,
    private readonly onDispose: () => void,
    sceneLifecycle?: IGameLifecycle,
    stateTransactions?: IStateTransactions,
    updateAuthoredClock?: (worldTimeMs: number) => void,
    storyState?: IStoryStateTransactions,
    private readonly history?: GameMessageHistory,
    createLootSeed = () => Math.floor(Math.random() * 0x100000000),
    encounterRules?: EncounterRules,
  ) {
    const lifecycle = sceneLifecycle && gameplayLifecycle(sceneLifecycle)
    const tables = game.data.inventory?.lootTables
    this.loot =
      tables && Object.keys(tables).length ? new GameLoot(tables, createLootSeed()) : undefined
    this.timing = new GameTiming(scheduler, clock)
    this.encounters =
      encounterRules &&
      new GameEncounters(
        bindEncounterCampaign(
          { ...encounterRules, time: encounterRules.time ?? this.timing },
          game.state,
          storyState,
        ),
      )
    scheduler = this.timing
    clock = this.timing
    this.timers = new TimerService(messages, scheduler, clock, allocateTimerId)

    try {
      this.bindings = new GameBindings(
        {
          state: () => game.state,
          quests: () => this.quests?.bindingValues,
          progression: () => this.actions.progression,
          leveling: () => this.leveling?.bindingValues,
          combatStats: () => this.combatStats?.bindingValues,
        },
        messages,
      )

      this.encounters?.subscribeChanges((changed) => {
        if (changed) this.bindings.invalidate()
      })

      const readObjectState = (path: readonly string[]) => {
        const result = this.bindings.read({ source: 'game.state', path })

        return result.status === 'resolved' ? result.value : undefined
      }

      const prepareProgression = (cost: number): PreparedProgression => {
        const prepared = this.actions.prepareProgression(cost)

        return {
          ...prepared,
          commit: () => {
            prepared.commit()
            // Clock projection is part of the commit and never notifies observers by itself.
            updateAuthoredClock?.(prepared.progression.worldTimeMs)
          },
        }
      }

      const requestMapAction = (
        scene: SceneInstance,
        mapView: string,
        action: string,
        payload: unknown,
      ) => {
        const map = this.mapMovement?.getMap(scene, mapView)
        this.actions.requestScoped(
          action,
          payload,
          () =>
            !scene.disposed &&
            lifecycle?.activeScene === scene &&
            this.mapMovement?.getMap(scene, mapView) === map,
        )
      }

      this.mapMovement = lifecycle
        ? new GameMapMovement(
            lifecycle,
            this.timing,
            game,
            rules.turns !== undefined,
            (scene, mapView, trigger) =>
              requestMapAction(
                scene,
                mapView,
                trigger.action,
                Object.freeze({
                  scene: scene.data.id,
                  mapView,
                  trigger: trigger.id,
                  x: trigger.x,
                  y: trigger.y,
                }),
              ),
            {
              read: readObjectState,
              subscribe: (listener) => this.bindings.subscribeChanges(listener),
            },
            (cost) => {
              if (!this.isRunning()) return

              try {
                return prepareProgression(cost)
              } catch (error) {
                logger.error('MapMovement', 'Movement progression could not be prepared', error)

                return undefined
              }
            },
            requestMapAction,
          )
        : undefined
      this.mapObjects =
        lifecycle && this.mapMovement
          ? new GameMapObjects(
              lifecycle,
              this.mapMovement,
              (action, payload, isCurrent) => {
                this.actions.requestScoped(action, payload, isCurrent)
              },
              readObjectState,
            )
          : undefined

      const statState: IStateTransactions | undefined = stateTransactions
        ? {
            prepare: (writes) =>
              this.combatStats
                ? this.combatStats.prepareState(writes)
                : stateTransactions.prepare(writes),
          }
        : undefined

      this.leveling = new GameLeveling(game, this.bindings, statState, () =>
        this.bindings.invalidate(),
      )
      const numericState = game.data.leveling?.size ? this.leveling : statState
      this.combatStats = new GameCombatStats(game, this.bindings, stateTransactions, () =>
        this.bindings.invalidate(),
      )
      this.leveling.setHealthBonus((path) => this.combatStats.healthBonus(path))
      this.nearby = lifecycle ? new GameNearbyContext(lifecycle, this.bindings) : undefined
      this.inventorySelection = lifecycle
        ? new GameInventoryContext(lifecycle, game.inventory)
        : undefined
      this.equipment =
        lifecycle && this.inventorySelection
          ? new GameEquipment(lifecycle, this.inventorySelection, game.inventory, this.combatStats)
          : undefined
      this.trading =
        lifecycle && this.inventorySelection
          ? new GameTrading(
              lifecycle,
              this.inventorySelection,
              game.inventory,
              this.bindings,
              numericState,
              () => this.bindings.invalidate(),
            )
          : undefined
      this.combatRewards = lifecycle
        ? new GameCombatRewards(
            game,
            lifecycle,
            this.bindings,
            numericState,
            game.inventory,
            this.inventorySelection,
            () => this.bindings.invalidate(),
          )
        : undefined
      this.itemUse =
        lifecycle &&
        this.inventorySelection &&
        Object.values(game.data.inventory?.itemTypes ?? {}).some((item) => item.use)
          ? new GameItemUse(
              lifecycle,
              this.inventorySelection,
              game.inventory,
              this.bindings,
              numericState,
              () => this.combat,
              messages,
              () => this.bindings.invalidate(),
            )
          : undefined
      this.quests =
        sceneLifecycle && (game.data.quests?.size || game.data.dialogues?.size)
          ? new GameQuests(
              game,
              sceneLifecycle,
              this.bindings,
              numericState,
              storyState,
              messages,
              () => this.bindings.invalidate(),
            )
          : undefined
      this.dialogue =
        lifecycle && this.nearby && this.quests
          ? new GameDialogue(
              game,
              lifecycle,
              this.nearby,
              this.bindings,
              this.quests,
              messages,
              history,
            )
          : undefined
      this.actionBar = sceneLifecycle
        ? new GameActionBar(
            sceneLifecycle,
            game.inventory,
            this.mapMovement,
            this.nearby,
            this.inventorySelection,
            this.equipment,
            this.trading,
            () => this.combat,
            () => this.itemUse,
            () => this.dialogue,
            () => this.quests,
            this.mapObjects,
            (action, payload) => this.actions.requestSceneAction(action, payload),
          )
        : undefined

      this.actions = new ActionProcessor(
        rules,
        messages,
        this.timers,
        clock,
        logger,
        isRunning,
        (event, request) => this.actionBar?.handleInput(event, request) ?? false,
        () => {
          try {
            this.mapMovement?.playerTurn()
          } catch (error) {
            logger.error('MapMovement', 'Player-turn patrol notification failed', error)
          }
        },
      )
      this.combat = lifecycle
        ? new GameCombat(
            lifecycle,
            this.bindings,
            numericState,
            messages,
            prepareProgression,
            () => this.bindings.invalidate(),
            this.combatRewards,
            this.leveling,
            this.combatStats,
            game.inventory,
            game,
          )
        : undefined
    } catch (error) {
      try {
        this.dispose()
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'Game runtime initialization failed')
      }

      throw error
    }
  }

  start(): void {
    if (this.disposed || this.started || !this.isRunning()) return
    this.started = true
    this.onStart()
    this.quests?.start()
    this.itemUse?.start()
    this.mapMovement?.start()
    this.actions.start()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true

    const services = [
      this.encounters,
      this.timing,
      this.dialogue,
      this.quests,
      this.itemUse,
      this.actionBar,
      this.combat,
      this.combatRewards,
      this.leveling,
      this.combatStats,
      this.trading,
      this.equipment,
      this.inventorySelection,
      this.nearby,
      this.mapMovement,
      this.mapObjects,
      this.bindings,
      this.actions,
      this.timers,
      this.messages,
    ]

    runCleanups([...services.map((service) => () => service?.dispose()), this.onDispose])
  }
}
