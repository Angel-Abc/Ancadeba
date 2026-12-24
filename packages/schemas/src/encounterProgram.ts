import { z } from 'zod'
import { gameIdSchema as id } from './gameId.js'
import { arithmeticOperations } from './rules.js'

export const encounterFields = z.record(id, z.enum(['number', 'string', 'boolean', 'ids']))

export type EncounterFieldType = z.infer<typeof encounterFields>[string]

export type EncounterValue = number | string | boolean | string[]

const writable = z.strictObject({ scope: z.enum(['state', 'actor', 'target']), field: id })

const reference = z.strictObject({
  scope: z.enum(['state', 'actor', 'target', 'input', 'arg']),
  field: id,
})

export type EncounterReference = z.infer<typeof reference>

const binary = z.enum([
  ...arithmeticOperations,
  'remainder',
  'min',
  'max',
  'lt',
  'lte',
  'gt',
  'gte',
  'eq',
  'neq',
  'and',
  'or',
  'concat',
  'cycleNumber',
  'contains',
  'at',
])

export type EncounterExpression =
  | number
  | boolean
  | string
  | EncounterReference
  | { op: z.infer<typeof binary>; left: EncounterExpression; right: EncounterExpression }
  | { op: 'not' | 'count' | 'floor'; value: EncounterExpression }
  | {
      op: 'if'
      condition: EncounterExpression
      then: EncounterExpression
      else: EncounterExpression
    }
  | { op: 'clamp'; value: EncounterExpression; min: EncounterExpression; max: EncounterExpression }

export const encounterExpressionSchema: z.ZodType<EncounterExpression> = z.lazy(() =>
  z.union([
    z.number(),
    z.string(),
    z.boolean(),
    reference,
    z.discriminatedUnion('op', [
      z.strictObject({
        op: binary,
        left: encounterExpressionSchema,
        right: encounterExpressionSchema,
      }),
      z.strictObject({ op: z.enum(['not', 'count', 'floor']), value: encounterExpressionSchema }),
      z.strictObject({
        op: z.literal('if'),
        condition: encounterExpressionSchema,
        then: encounterExpressionSchema,
        else: encounterExpressionSchema,
      }),
      z.strictObject({
        op: z.literal('clamp'),
        value: encounterExpressionSchema,
        min: encounterExpressionSchema,
        max: encounterExpressionSchema,
      }),
    ]),
  ]),
)

export const encounterEffectsSchema = z
  .array(
    z.discriminatedUnion('type', [
      z.strictObject({ type: z.literal('set'), to: writable, value: encounterExpressionSchema }),
      z.strictObject({
        type: z.literal('move'),
        from: id,
        to: id,
        item: encounterExpressionSchema.optional(),
      }),
      z.strictObject({ type: z.literal('shuffle'), list: id }),
      z.strictObject({
        type: z.literal('setEach'),
        role: id,
        field: id,
        value: encounterExpressionSchema,
      }),
      z.strictObject({ type: z.literal('use'), name: id }),
      z.strictObject({ type: z.literal('emit'), event: id }),
      z.strictObject({ type: z.literal('require'), condition: encounterExpressionSchema }),
    ]),
  )
  .min(1)
  .max(
    128,
    'An effects list can contain at most 128 entries. Split it into named effects. All calls still share the per-action work limit.',
  )

export type EncounterEffect = z.infer<typeof encounterEffectsSchema>[number]

export const encounterScope = {
  actor: id.optional(),
  target: id.optional(),
  args: encounterFields.optional(),
}

export const namedEffectSchema = z.strictObject({
  ...encounterScope,
  effects: encounterEffectsSchema,
})

export const triggerSchema = namedEffectSchema.extend({
  when: encounterExpressionSchema.optional(),
})

export type EncounterScope = Pick<z.infer<typeof namedEffectSchema>, 'actor' | 'target' | 'args'>

// Bound depth before a recursive Zod parser is entered, including non-JSON object cycles.
export function boundedEncounterSource(input: unknown): boolean {
  const pending = [{ node: input, depth: 0 }]
  let remaining = 50000

  while (pending.length) {
    const { node, depth } = pending.pop()!

    if (depth > 48) return false

    if (node && typeof node === 'object') {
      const children = Object.values(node)
      remaining -= children.length

      if (remaining < 0) return false

      for (const child of children) pending.push({ node: child, depth: depth + 1 })
    }
  }

  return true
}
