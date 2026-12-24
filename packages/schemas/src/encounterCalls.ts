import { encounterDepthLimit, type EncounterSetup, type EncounterCall } from './encounter.js'
import type { EncounterValue } from './encounterProgram.js'

type Report = (path: string[], message: string) => void

function own<T>(source: Record<string, T> | undefined, key: string) {
  return source && Object.hasOwn(source, key) ? source[key] : undefined
}

const kind = (value: EncounterValue) => (Array.isArray(value) ? 'ids' : typeof value)

/** Validate each edge after library composition and per-instance overrides. */
export function checkEncounterCall(
  parent: EncounterSetup,
  action: string,
  call: EncounterCall,
  child: EncounterSetup | undefined,
  issue: Report,
) {
  const definition = parent.definition
  const move = own(definition.actions, action)

  if (!move || move.policy) issue([], 'Expected a parent action without a response policy')

  if (!child || call.instance !== child.instance.id) {
    issue(['instance'], 'Unknown child encounter')

    return
  }

  for (const [key, source] of Object.entries(call.inputs ?? {})) {
    const expected = own(child.definition.inputs, key)

    if ('state' in source && own(definition.state, source.state)?.private)
      issue(['inputs', key], 'Cannot bind private state')

    const actual =
      'value' in source
        ? kind(source.value)
        : 'state' in source
          ? own(definition.state, source.state)?.type
          : 'input' in source
            ? own(definition.inputs, source.input)
            : own(move?.args, source.arg)

    if (!expected || expected !== actual)
      issue(['inputs', key], 'Expected a matching child input and parent source')
  }

  for (const id of Object.keys(child.definition.outcomes))
    if (!own(call.outcomes, id)) issue(['outcomes', id], 'Missing child outcome mapping')

  for (const [id, mapping] of Object.entries(call.outcomes)) {
    const outcome = own(child.definition.outcomes, id)

    if (!outcome) {
      issue(['outcomes', id], 'Unknown child outcome')
      continue
    }

    for (const [local, source] of Object.entries(mapping)) {
      const expected = own(definition.state, local)?.type
      const actual = 'value' in source ? kind(source.value) : own(outcome.fields, source.field)

      if (!expected || actual !== expected)
        issue(
          ['outcomes', id, local],
          'Expected a compatible result field or literal for the parent local',
        )
    }
  }
}

export function checkEncounterCalls(setups: ReadonlyMap<string, EncounterSetup>, issue: Report) {
  const explored = new Map<string, number>()

  function visit(id: string, depth: number, ancestors: Set<string>) {
    if (depth <= (explored.get(id) ?? 0)) return
    explored.set(id, depth)
    ancestors.add(id)

    for (const [action, call] of Object.entries(setups.get(id)?.instance.calls ?? {})) {
      const path = ['instances', id, 'calls', action, 'instance']

      if (ancestors.has(call.instance)) issue(path, 'Recursive encounter call')
      else if (depth >= encounterDepthLimit)
        issue(path, 'Encounter depth exceeds ' + encounterDepthLimit)
      else visit(call.instance, depth + 1, ancestors)
    }

    ancestors.delete(id)
  }

  for (const [id, setup] of setups) {
    for (const [action, call] of Object.entries(setup.instance.calls ?? {}))
      checkEncounterCall(setup, action, call, setups.get(call.instance), (path, message) =>
        issue(['instances', id, 'calls', action, ...path], message),
      )
    visit(id, 1, new Set())
  }
}
