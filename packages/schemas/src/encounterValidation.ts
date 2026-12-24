import type { z } from 'zod'
import type { EncounterDefinition } from './encounter.js'
import type {
  EncounterEffect,
  EncounterExpression,
  EncounterFieldType,
  EncounterReference,
  EncounterScope,
} from './encounterProgram.js'

type Path = (string | number)[]

type Kind = EncounterFieldType | undefined

function own<T>(record: Record<string, T> | undefined, key: string) {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

/** Check every block, including unused definitions and both arms of conditionals. */
export function checkEncounterProgram(definition: EncounterDefinition, ctx: z.RefinementCtx) {
  const { namedEffects, triggers } = definition

  function fail(path: Path, message: string) {
    ctx.addIssue({ code: 'custom', path, message })
  }

  function checkScope(scope: EncounterScope, path: Path) {
    for (const key of ['actor', 'target'] as const) {
      const role = scope[key]

      if (role !== undefined && !own(definition.roles, role))
        fail([...path, key], 'Unknown role ' + role)
    }
  }

  function checkCaller(scope: EncounterScope, required: EncounterScope, path: Path) {
    for (const key of ['actor', 'target'] as const) {
      if (required[key] !== undefined && scope[key] !== required[key])
        fail(path, 'Requires ' + key + ' role ' + required[key])
    }

    for (const [key, type] of Object.entries(required.args ?? {})) {
      if (own(scope.args, key) !== type) fail(path, 'Requires ' + type + ' argument ' + key)
    }
  }

  function reference(ref: EncounterReference, scope: EncounterScope, path: Path): Kind {
    const { field, scope: source } = ref
    let type: Kind

    switch (source) {
      case 'state':
        type = own(definition.state, field)?.type
        break
      case 'input':
        type = own(definition.inputs, field)
        break
      case 'arg':
        type = own(scope.args, field)
        break
      case 'actor':
      case 'target': {
        const role = scope[source]

        if (role) type = own(own(definition.roles, role)?.fields, field)
        break
      }
    }

    if (!type) fail(path, 'Unknown ' + source + ' field ' + field)

    return type
  }

  function infer(expr: EncounterExpression, scope: EncounterScope, path: Path): Kind {
    if (typeof expr !== 'object') {
      if (typeof expr === 'number') return 'number'

      return typeof expr === 'boolean' ? 'boolean' : 'string'
    }

    if ('scope' in expr) return reference(expr, scope, path)

    const operand = (key: string, child: EncounterExpression, expected?: Kind) =>
      check(child, scope, [...path, key], expected)

    switch (expr.op) {
      case 'not':
        operand('value', expr.value, 'boolean')

        return 'boolean'
      case 'floor':
        operand('value', expr.value, 'number')

        return 'number'
      case 'count':
        operand('value', expr.value, 'ids')

        return 'number'
      case 'if': {
        operand('condition', expr.condition, 'boolean')
        const result = operand('then', expr.then)
        operand('else', expr.else, result)

        return result
      }

      case 'clamp':
        operand('value', expr.value, 'number')
        operand('min', expr.min, 'number')
        operand('max', expr.max, 'number')

        return 'number'
      case 'and':
      case 'or':
        operand('left', expr.left, 'boolean')
        operand('right', expr.right, 'boolean')

        return 'boolean'
      case 'concat':
        if (operand('left', expr.left) === 'ids' || operand('right', expr.right) === 'ids')
          fail(path, 'Concatenate scalar values only')

        return 'string'
      case 'cycleNumber':
        operand('left', expr.left, 'ids')
        operand('right', expr.right, 'number')

        return 'number'
      case 'contains':
      case 'at':
        operand('left', expr.left, 'ids')
        operand('right', expr.right, expr.op === 'contains' ? 'string' : 'number')

        return expr.op === 'contains' ? 'boolean' : 'string'
      case 'eq':
      case 'neq': {
        const left = operand('left', expr.left)

        if (left === 'ids') fail(path, 'Compare scalar values or use contains')
        operand('right', expr.right, left)

        return 'boolean'
      }

      default:
        operand('left', expr.left, 'number')
        operand('right', expr.right, 'number')

        return ['lt', 'lte', 'gt', 'gte'].includes(expr.op) ? 'boolean' : 'number'
    }
  }

  function check(
    expr: EncounterExpression,
    scope: EncounterScope,
    path: Path,
    expected?: Kind,
  ): Kind {
    const type = infer(expr, scope, path)

    if (type && expected && type !== expected)
      fail(path, 'Expected ' + expected + ', received ' + type)

    return type
  }

  function checkEffects(effects: EncounterEffect[], scope: EncounterScope, base: Path) {
    effects.forEach((effect, index) => {
      const path = [...base, 'effects', index]

      switch (effect.type) {
        case 'set': {
          const type = reference(effect.to, scope, [...path, 'to'])
          check(effect.value, scope, [...path, 'value'], type)
          break
        }

        case 'shuffle':
          if (own(definition.state, effect.list)?.type !== 'ids')
            fail([...path, 'list'], 'Expected a local ID list')
          break
        case 'setEach': {
          const type = own(own(definition.roles, effect.role)?.fields, effect.field)

          if (!type) fail([...path, 'field'], 'Unknown participant field')
          check(effect.value, scope, [...path, 'value'], type)
          break
        }

        case 'move':
          for (const key of ['from', 'to'] as const) {
            if (own(definition.state, effect[key])?.type !== 'ids')
              fail([...path, key], 'Expected a local ID list')
          }

          if (effect.from === effect.to) fail([...path, 'to'], 'Choose a different destination')

          if (effect.item !== undefined) check(effect.item, scope, [...path, 'item'], 'string')
          break
        case 'require':
          check(effect.condition, scope, [...path, 'condition'], 'boolean')
          break
        case 'use': {
          const group = own(namedEffects, effect.name)

          if (!group) fail([...path, 'name'], 'Unknown named effect ' + effect.name)
          else checkCaller(scope, group, path)
          break
        }

        case 'emit': {
          const listeners = own(triggers, effect.event)

          if (!listeners) fail([...path, 'event'], 'Unknown event ' + effect.event)
          else for (const listener of listeners) checkCaller(scope, listener, path)
          break
        }
      }
    })
  }

  function checkSelector(name: string | undefined, target: string | undefined, path: Path) {
    if (name === undefined) {
      if (target) fail(path, 'A targeted policy effect needs a selector')

      return
    }

    const selector = own(definition.selectors, name)

    if (!selector) fail(path, 'Unknown selector ' + name)
    else if (selector.role !== target) fail(path, 'Selector requires target role ' + selector.role)
  }

  for (const [name, selector] of Object.entries(definition.selectors ?? {})) {
    const path = ['selectors', name]

    if (!own(definition.roles, selector.role))
      fail([...path, 'role'], 'Unknown role ' + selector.role)
    check(selector.when, { target: selector.role }, [...path, 'when'], 'boolean')
  }

  for (const [name, steps] of Object.entries(definition.policies ?? {})) {
    steps.forEach((step, i) => {
      const base = ['policies', name, i]
      const group = own(namedEffects, step.effect)

      if (!group) {
        fail([...base, 'effect'], 'Unknown named effect ' + step.effect)

        return
      }

      if (Object.keys(group.args ?? {}).length)
        fail([...base, 'effect'], 'Policy effects cannot require arguments')
      checkSelector(step.selector, group.target, [...base, 'selector'])

      if (step.when !== undefined) check(step.when, group, [...base, 'when'], 'boolean')
    })
  }

  if (definition.entryRequires !== undefined)
    check(definition.entryRequires, {}, ['entryRequires'], 'boolean')

  if (definition.seedInput && own(definition.inputs, definition.seedInput) !== 'number')
    fail(['seedInput'], 'Expected a numeric seed input')

  for (const [name, move] of Object.entries(definition.actions)) {
    const path = ['actions', name]
    checkScope(move, path)

    if (move.selector) checkSelector(move.selector, move.target, [...path, 'selector'])

    if (move.policy) {
      if (!own(definition.policies, move.policy))
        fail([...path, 'policy'], 'Unknown policy ' + move.policy)

      if (move.effects) fail([...path, 'effects'], 'Use either a policy or inline effects')
    }

    if (move.advancePhase && !definition.phases)
      fail([...path, 'advancePhase'], 'Declare phases before advancing')

    if (move.endTurn && !move.actor) fail([...path, 'endTurn'], 'A turn requires an actor')
    move.resolve?.forEach((rule, index) => {
      const base = [...path, 'resolve', index]
      check(rule.when, move, [...base, 'when'], 'boolean')
      const outcome = own(definition.outcomes, rule.outcome)

      if (!outcome) {
        fail([...base, 'outcome'], 'Unknown outcome ' + rule.outcome)

        return
      }

      if (outcome.phase && outcome.phase !== move.phase)
        fail([...base, 'outcome'], 'Requires phase ' + outcome.phase)

      for (const [name, type] of Object.entries(outcome.fields)) {
        const value = own(rule.fields, name)

        if (value === undefined) fail([...base, 'fields', name], 'Missing result field')
        else check(value, move, [...base, 'fields', name], type)
      }

      for (const name of Object.keys(rule.fields))
        if (!own(outcome.fields, name)) fail([...base, 'fields', name], 'Unknown result field')
    })

    if (move.requires !== undefined) check(move.requires, move, [...path, 'requires'], 'boolean')
    checkEffects(move.effects ?? [], move, path)
  }

  for (const [name, group] of Object.entries(namedEffects ?? {})) {
    const path = ['namedEffects', name]
    checkScope(group, path)
    checkEffects(group.effects, group, path)
  }

  for (const [name, listeners] of Object.entries(triggers ?? {})) {
    listeners.forEach((listener, index) => {
      const path = ['triggers', name, index]
      checkScope(listener, path)

      if (listener.when !== undefined) check(listener.when, listener, [...path, 'when'], 'boolean')
      checkEffects(listener.effects, listener, path)
    })
  }

  // Named calls are unconditional. Event handlers may be guarded and are checked at execution.
  const visiting = new Set<string>()
  const depths = new Map<string, number>()

  function visit(name: string): number {
    const cached = depths.get(name)

    if (cached !== undefined) return cached
    const group = own(namedEffects, name)

    if (!group) return 0
    let depth = 1
    visiting.add(name)
    group.effects.forEach((effect, index) => {
      if (effect.type !== 'use') return
      const path = ['namedEffects', name, 'effects', index, 'name']

      if (visiting.has(effect.name)) fail(path, 'Recursive named effect ' + effect.name)
      else if (visiting.size >= 32) fail(path, 'Named effects exceed the call depth limit')
      else {
        depth = Math.max(depth, 1 + visit(effect.name))

        if (depth > 32) fail(path, 'Named effects exceed the call depth limit')
      }
    })
    visiting.delete(name)
    depths.set(name, depth)

    return depth
  }

  for (const name of Object.keys(namedEffects ?? {})) visit(name)
}
