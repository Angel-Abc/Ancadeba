import type { EncounterSetup, EncounterStep, RuleEffect } from '@ancadeba/schemas'
import { EncounterActions } from './encounterActions.js'

/** Prepare an isolated move. Only its resolved scalar patch enters the normal Rules transaction. */
export function encounterStepEffects(
  setups: ReadonlyMap<string, EncounterSetup> | undefined,
  step: EncounterStep,
  read: (path: readonly string[]) => string | number | boolean | undefined,
): RuleEffect[] | undefined {
  const setup = setups?.get(step.instance)

  if (!setup || !Object.hasOwn(setup.definition.actions, step.action)) return
  const move = setup.definition.actions[step.action]

  if (!move?.resolve) return
  const paths = new Map(Object.entries(step.paths ?? {}))
  const path = (key: string) => paths.get(key) ?? [key]
  const constants = new Map(Object.entries(step.constants ?? {}))

  const args = Object.fromEntries(
    Object.keys(move.args ?? {}).map((key) => [key, constants.get(key) ?? read(path(key))]),
  )

  try {
    const actions = new EncounterActions(setup)

    if (!actions.apply({ action: step.action, args }).ok) return
    const resolution = actions.resolution

    if (!resolution || resolution.campaign) return
    const effects: RuleEffect[] = []

    for (const [key, value] of Object.entries(resolution.result.fields)) {
      if (Array.isArray(value)) return
      effects.push({ type: 'set-state', path: path(key), value })
    }

    const scene = new Map(Object.entries(step.destinations ?? {})).get(resolution.result.outcome)

    if (scene) effects.push({ type: 'enter-scene', scene })

    return effects
  } catch {
    // An entry guard may reject this state before the action can run.
    return undefined
  }
}
