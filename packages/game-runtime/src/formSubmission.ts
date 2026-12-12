import {
  isMapMovementEffect,
  formField,
  validFormValue,
  type FormValue,
  type RuleCondition,
  type SceneTransition,
  type RuntimeTextKey,
} from '@ancadeba/schemas'
import type { AuthoredPlaythrough } from './authoredRules.js'
import type { GameInstance, IGameLifecycle, SceneInstance } from './gameLifecycle.js'
import { prepareInventoryCollection } from './inventoryCollection.js'
import type { GameActionRuntime } from './gameActionRuntime.js'
import { sceneEntranceCost } from './sceneNavigation.js'
import { runtimeText } from './runtimeText.js'
import { preparePatrolWarnings } from './mapMovement.js'
import { matchesConditions, notifyStory } from './storyConditions.js'

type Placement = Extract<SceneInstance['data']['components'][number], { type: 'form' }>

export type SubmitForm = (
  origin: SceneInstance,
  componentId: string,
  answers: ReadonlyMap<string, FormValue>,
) => string | undefined

function prepareSubmission(
  game: GameInstance,
  scene: SceneInstance,
  component: Placement,
  submitted: ReadonlyMap<string, FormValue>,
  state: AuthoredPlaythrough,
  runtime: GameActionRuntime,
  current: () => boolean,
) {
  const text = (key: RuntimeTextKey, values?: Record<string, string>) =>
    runtimeText(game.data, key, values)

  const definition = game.data.forms?.get(component.form)

  if (!definition) throw new Error(text('form.unavailable'))

  const fields = definition.rows
    .flat(2)
    .flatMap((element) => formField(element, game.data.choices) ?? [])

  if (fields.length !== submitted.size) throw new Error(text('form.incomplete'))

  const answers = new Map<string, FormValue>()

  const writes = fields.map((field) => {
    const key = JSON.stringify(field.path)
    const answer = submitted.get(key)

    if (!validFormValue(field, answer))
      throw new Error(text('form.invalidField', { field: field.label }))

    const value =
      field.type === 'text' && field.trim && typeof answer === 'string' ? answer.trim() : answer

    answers.set(key, value)

    return { type: 'set-state' as const, path: field.path, value }
  })

  const branches = component.action ? game.data.rules?.actions[component.action] : undefined

  const matches = (condition: RuleCondition) =>
    condition.type !== 'payload-is-item' &&
    condition.type !== 'payload-is-target' &&
    matchesConditions([condition], { game, scene, values: answers })

  const branch = branches?.find((entry) => entry.when.every(matches))

  if (component.action && !branch) {
    for (const entry of branches ?? []) {
      const unmet = entry.when.filter((condition) => !matches(condition))

      if (
        !unmet.every(
          (condition) =>
            (condition.type === 'state-is' || condition.type === 'state-compare') &&
            answers.has(JSON.stringify(condition.path)),
        )
      )
        continue
      const condition = unmet[0]

      if (condition?.type !== 'state-is' && condition?.type !== 'state-compare') continue

      const field = fields.find(
        (item) => JSON.stringify(item.path) === JSON.stringify(condition.path),
      )!

      if (field.type === 'checkbox')
        throw new Error(
          text(condition.value ? 'form.check' : 'form.uncheck', { field: field.label }),
        )

      const operator =
        condition.type === 'state-compare'
          ? { eq: '=', gte: '≥', lte: '≤', gt: '>', lt: '<' }[condition.operator]
          : '='

      const expected =
        field.type === 'choice'
          ? field.options.find((option) => option.id === condition.value)?.label
          : undefined

      throw new Error(
        text('form.requirement', {
          field: field.label,
          requirement: operator + ' ' + (expected ?? String(condition.value)),
        }),
      )
    }

    throw new Error(text('form.rejected'))
  }

  const effects = branch?.effects ?? []
  const menu = effects.find((effect) => effect.type === 'open-menu')

  if (menu && game.data.scenes.get(menu.scene)?.type !== 'stand-alone')
    throw new Error(text('form.destination'))

  const warnPatrols = preparePatrolWarnings(effects, game.mapMovement)

  const destination: SceneTransition | undefined =
    effects.find((effect) => effect.type === 'enter-scene') ??
    (component.continueScene ? { type: 'enter-scene', scene: component.continueScene } : undefined)

  const move = effects.find(
    (effect) =>
      effect.type === 'move-item' ||
      effect.type === 'collect-items' ||
      effect.type === 'grant-loot',
  )

  const transfer =
    move?.type === 'grant-loot'
      ? game.loot?.prepareRule(game.inventory, move.table, component.action!, move.owner)
      : move?.type === 'collect-items'
        ? prepareInventoryCollection(game.inventory, move.items, move.owner)
        : move &&
            game.inventory?.snapshot.find((item) => item.id === move.item)?.placement.type ===
              'carried'
          ? game.inventory?.prepareTransfer?.(move.item, { type: 'carried', owner: move.owner })
          : undefined

  if (move && !transfer?.isCurrent()) throw new Error(text('form.items'))

  const moveObject = effects.find(isMapMovementEffect)
  const step = moveObject && game.mapMovement?.prepareMapEffect(moveObject)

  if (moveObject && !step?.isCurrent()) throw new Error(text('form.destination'))

  const storyEffects = effects.filter(
    (effect) =>
      !isMapMovementEffect(effect) &&
      effect.type !== 'warn-patrol' &&
      effect.type !== 'move-item' &&
      effect.type !== 'collect-items' &&
      effect.type !== 'grant-loot' &&
      effect.type !== 'open-menu' &&
      effect.type !== 'enter-scene',
  )

  const hasQuest = storyEffects.some(
    (effect) => effect.type === 'start-quest' || effect.type === 'complete-quest',
  )

  const quest = hasQuest
    ? game.quests?.prepareEffects(
        scene,
        storyEffects.filter((effect) => effect.type !== 'append-log'),
        { answers, pendingStart: current },
      )
    : undefined

  if (hasQuest && (!quest?.isCurrent() || move)) throw new Error(text('form.quest'))

  const batch = state.prepareStateEffects(
    quest
      ? [
          ...writes.filter((write) => quest.values.get(JSON.stringify(write.path)) === write.value),
          ...storyEffects.filter((effect) => effect.type === 'append-log'),
        ]
      : [...writes, ...storyEffects],
  )

  if (!batch) throw new Error(text('form.arithmetic'))

  if (!quest && !runtime.combatStats.acceptsState(batch.values))
    throw new Error(text('form.rejected'))

  const proposedState = (path: readonly string[]) => {
    const key = JSON.stringify(path)
    const value = quest?.values.get(key) ?? batch.values.get(key)

    if (value !== undefined) return value
    const result = game.bindings?.read({ source: 'game.state', path })

    return result?.status === 'resolved' ? result.value : undefined
  }

  const entranceCost = destination
    ? sceneEntranceCost(game.data, destination, game.mapMovement, proposedState)
    : 0

  if (entranceCost === undefined) throw new Error(text('form.destination'))
  const cost = entranceCost + (branch?.worldTimeCostMs ?? 0)

  if (!Number.isSafeInteger(runtime.actions.progression.worldTimeMs + cost))
    throw new Error(text('form.destination'))

  const action = component.action
    ? runtime.actions.prepareFormAction(component.action, cost, branch?.spendsPlayerTurn)
    : undefined

  const time = action?.progression.worldTimeMs ?? runtime.actions.progression.worldTimeMs

  return {
    destination,
    menu,
    commit() {
      if (
        !current() ||
        (step && !step.isCurrent()) ||
        (transfer && !transfer.isCurrent()) ||
        (quest && !quest.isCurrent()) ||
        (action && !action.isCurrent())
      )
        throw new Error(text('form.changed'))
      step?.commit()
      quest?.commit()
      transfer?.commit()
      warnPatrols()
      batch.commit(time)
      action?.commit()

      if (action) state.updateClock(time)
    },
    notify() {
      notifyStory([
        () => action?.notify(),
        () => quest?.notify(),
        () => transfer?.notify(),
        () => step?.notify(),
        () => runtime.bindings.invalidate(),
      ])
    },
  }
}

export function formSubmission(
  lifecycle: IGameLifecycle,
  playthroughFor: (game: GameInstance) => AuthoredPlaythrough | undefined,
  settle: () => boolean,
  runtimeFor: (game: GameInstance) => GameActionRuntime | undefined,
  report: (error: unknown) => void,
  data: GameInstance['data'],
): SubmitForm {
  const text = (key: RuntimeTextKey) => runtimeText(data, key)
  let submitting = false

  return (origin, id, answers) => {
    if (submitting) return text('form.busy')
    submitting = true

    try {
      if (!settle() || lifecycle.activeScene !== origin) return text('form.expired')
      const component = origin.data.components.find((entry) => entry.id === id)

      if (component?.type !== 'form') return text('form.unavailable')
      let prepared: ReturnType<typeof prepareSubmission> | undefined

      const active = lifecycle.currentGame

      if (origin.type === 'game' && active !== origin.game) return text('form.inactive')

      if (origin.type === 'stand-alone' && active) return text('form.paused')

      if (!lifecycle.applyGameChange) return text('form.unsupported')
      let committed: GameInstance | undefined

      try {
        lifecycle.applyGameChange((game) => {
          const playthrough = playthroughFor(game)
          const runtime = runtimeFor(game)

          if (!playthrough || !runtime) throw new Error(text('form.unsupported'))

          const submission = prepareSubmission(
            game,
            origin,
            component,
            answers,
            playthrough,
            runtime,
            () =>
              lifecycle.activeScene === origin &&
              !game.disposed &&
              lifecycle.currentGame === active,
          )

          prepared = submission

          if (submission.menu && !lifecycle.openMenu) throw new Error(text('form.unsupported'))

          return {
            destination: submission.destination,
            commit() {
              submission.commit()
              committed = game
            },
          }
        })
      } catch (error) {
        if (
          !committed ||
          committed !== lifecycle.currentGame ||
          (prepared?.destination && lifecycle.activeScene?.data.id !== prepared.destination.scene)
        )
          throw error
        report(error)
      }

      const gameplay = lifecycle.activeScene

      try {
        prepared?.notify()
      } catch (error) {
        report(error)
      }

      if (
        prepared?.menu &&
        gameplay?.type === 'game' &&
        gameplay.game === committed &&
        gameplay === lifecycle.activeScene
      )
        lifecycle.openMenu?.(prepared.menu.scene)

      return undefined
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    } finally {
      submitting = false
    }
  }
}
