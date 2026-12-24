import type {
  EncounterEffect,
  EncounterExpression,
  EncounterScenario,
  ResolvedEncounter,
} from '@ancadeba/schemas'
import { EncounterEvaluator, EncounterRejection } from './encounterExpression.js'

type Scalar = number | string | boolean

type Node = { phase: string | undefined; state: Record<string, Scalar> }

/**
 * Every concrete move is represented here. Ignore entry, actor, turn, target, resource
 * and event restrictions unless a tracked guard is definitely false. Extra paths
 * can prevent a proof, but cannot eliminate a real path to the requested result.
 */
export function proveEncounterOutcome(
  view: ResolvedEncounter,
  proof: NonNullable<EncounterScenario['proof']>,
) {
  const { track, outcome, maxStates = 1024 } = proof
  const keys = new Set(track)
  const nodes: Node[] = []
  const seen = new Set<string>()
  const ranges: Record<string, { min: number; max: number }> = {}
  let transitions = 0
  let work = 100000
  const unknown = Symbol('unknown')

  function stop(reason: string) {
    return {
      status: 'inconclusive' as const,
      reason,
      outcome,
      states: nodes.length,
      transitions,
      ranges,
    }
  }

  function spend() {
    if (--work < 0) throw new EncounterRejection('limit', 'Analysis work budget exhausted')
  }

  function push(node: Node) {
    const key = JSON.stringify(node)
    work -= Math.ceil(key.length / 128)
    spend()

    if (seen.has(key)) return

    if (nodes.length >= maxStates) throw new EncounterRejection('limit', 'State budget exhausted')
    nodes.push(node)
    seen.add(key)

    for (const [name, value] of Object.entries(node.state)) {
      if (typeof value === 'number') {
        if (!Object.hasOwn(ranges, name)) ranges[name] = { min: value, max: value }
        const range = ranges[name]!
        range.min = Math.min(value, range.min)
        range.max = Math.max(value, range.max)
      }
    }
  }

  function evaluate(state: Node['state'], expr: EncounterExpression): Scalar | undefined {
    spend()

    if (typeof expr === 'object' && 'op' in expr && (expr.op === 'and' || expr.op === 'or')) {
      const a = evaluate(state, expr.left)
      const b = evaluate(state, expr.right)
      const decisive = expr.op === 'or'

      if (a === decisive || b === decisive) return decisive

      return a === undefined || b === undefined ? undefined : !decisive
    }

    try {
      const evaluator = new EncounterEvaluator((ref) => {
        spend()

        const value =
          ref.scope === 'input'
            ? view.inputs[ref.field]
            : ref.scope === 'state' && keys.has(ref.field)
              ? state[ref.field]
              : undefined

        if (value === undefined || Array.isArray(value)) throw unknown

        return value
      })

      const value = evaluator.evaluate(expr)
      work -= evaluator.used

      return Array.isArray(value) ? undefined : value
    } catch (error) {
      if (work < 0) throw new EncounterRejection('limit', 'Analysis work budget exhausted')

      if (error === unknown || error instanceof EncounterRejection) return undefined
      throw error
    }
  }

  const writes = (effect: EncounterEffect) =>
    effect.type === 'set' && effect.to.scope === 'state' && keys.has(effect.to.field)

  // A named effect or event can execute conditionally, repeatedly or via another call.
  // Without a transition model for that write, never certify impossibility.
  for (const group of [
    ...Object.values(view.namedEffects),
    ...Object.values(view.triggers).flat(),
  ]) {
    if (group.effects.some(writes)) return stop('An indirect effect can modify tracked state')
  }

  const initial: Node['state'] = {}

  for (const key of keys) {
    const value = view.state[key]

    if (value === undefined || Array.isArray(value) || !view.publicFields.includes(key))
      return stop('Track public scalar fields only')
    initial[key] = value
  }

  try {
    push({ phase: view.phase, state: initial })
    const actions = Object.values(view.actions)

    for (const node of nodes) {
      for (const action of actions) {
        spend()

        if (action.phase !== undefined && action.phase !== node.phase) continue

        if (
          action.when &&
          keys.has(action.when.state) &&
          node.state[action.when.state] !== action.when.equals
        )
          continue

        if (action.requires !== undefined && evaluate(node.state, action.requires) === false)
          continue
        const state = { ...node.state }

        for (const effect of action.effects ?? []) {
          spend()

          if (effect.type !== 'set' || !writes(effect)) continue
          const value = evaluate(state, effect.value)

          if (value === undefined) return stop('A tracked write depends on omitted data')
          state[effect.to.field] = value
        }

        transitions++
        let resolved = false

        for (const rule of action.resolve ?? []) {
          const possible = evaluate(state, rule.when)

          if (possible === false) continue

          if (rule.outcome === outcome) return stop('A projected path may reach the outcome')

          if (possible === true) {
            resolved = true
            break
          }
        }

        if (!resolved) {
          const phase = action.advancePhase
            ? view.phases[(view.phases.indexOf(node.phase!) + 1) % view.phases.length]
            : node.phase

          push({ phase, state })
        }
      }
    }

    return {
      status: 'impossible' as const,
      reason: 'Exhausted the conservative transition graph without the outcome',
      outcome,
      states: nodes.length,
      transitions,
      ranges,
    }
  } catch (error) {
    if (error instanceof EncounterRejection) return stop(error.message)
    throw error
  }
}
