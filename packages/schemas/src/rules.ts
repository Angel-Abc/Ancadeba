import { z } from 'zod'
import { worldConditionSchema } from './storyConditions.js'
import { bindingAliasSchema } from './bindings.js'
import { translationKeySchema } from './languages.js'
import { openMenuSchema, sceneTransitionSchema } from './sceneTransition.js'

const id = bindingAliasSchema

const pathSchema = z.array(id).min(1)

export const ruleTextSchema = z.union([
  z.string(),
  z.strictObject({ textKey: translationKeySchema }),
])

export const ruleValueSchema = z.union([ruleTextSchema, z.number(), z.boolean()])

export const arithmeticOperations = ['add', 'subtract', 'multiply', 'divide'] as const

export const ruleConditionSchema = z.discriminatedUnion('type', [
  ...worldConditionSchema.options,
  z.strictObject({ type: z.literal('payload-is-item'), item: id }),
  z.strictObject({ type: z.literal('payload-is-target'), target: id }),
])

export const ruleEffectSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('warn-patrol'), map: id, patrol: id }),
  z.strictObject({ type: z.literal('leash-player'), map: id, object: id }),
  z.strictObject({ type: z.literal('release-player') }),
  z.strictObject({ type: z.literal('set-state'), path: pathSchema, value: ruleValueSchema }),
  z
    .strictObject({
      type: z.literal('adjust-state'),
      path: pathSchema,
      operation: z.enum(arithmeticOperations),
      value: z.number().finite(),
    })
    .refine((effect) => effect.operation !== 'divide' || effect.value !== 0, {
      path: ['value'],
      message: 'Cannot divide by zero',
    }),
  z.strictObject({ type: z.literal('move-item'), item: id, owner: id }),
  z.strictObject({ type: z.literal('grant-loot'), table: id, owner: id }),
  z.strictObject({
    type: z.literal('collect-items'),
    items: z
      .array(id)
      .min(1)
      .max(100)
      .refine((items) => new Set(items).size === items.length, 'Choose each pickup item only once'),
    owner: id,
  }),
  z.strictObject({
    type: z.literal('move-map-object'),
    map: id,
    object: id,
    direction: z.enum(['north', 'east', 'south', 'west']),
  }),
  sceneTransitionSchema,
  openMenuSchema,
  z.strictObject({ type: z.literal('append-log'), text: ruleTextSchema }),
  z.strictObject({ type: z.literal('start-quest'), quest: id }),
  z.strictObject({ type: z.literal('complete-quest'), quest: id, outcome: id.optional() }),
])

// Resolve one detached encounter action as a campaign transaction. Argument and result
// names default to top-level state paths. Explicit aliases let several buttons reuse one move.
const encounterStepSchema = z.strictObject({
  instance: id,
  action: id,
  paths: z.record(id, pathSchema).optional(),
  constants: z.record(id, z.union([z.string(), z.number(), z.boolean()])).optional(),
  destinations: z.record(id, id).optional(),
})

export type EncounterStep = z.infer<typeof encounterStepSchema>

const branchSchema = z
  .strictObject({
    when: z.array(ruleConditionSchema),
    encounter: encounterStepSchema.optional(),
    spendsPlayerTurn: z.boolean().optional(),
    worldTimeCostMs: z.number().int().nonnegative().optional(),
    effects: z.array(ruleEffectSchema),
  })
  .superRefine((branch, context) => {
    if (branch.encounter && branch.effects.length)
      context.addIssue({
        code: 'custom',
        path: ['effects'],
        message: 'An encounter step supplies its own effects',
      })

    if (
      branch.effects.some(({ type }) => type === 'open-menu') &&
      branch.effects.filter(({ type }) => type === 'open-menu' || type === 'enter-scene').length > 1
    )
      context.addIssue({
        code: 'custom',
        path: ['effects'],
        message: 'Choose one destination scene per branch',
      })

    if (
      branch.effects.filter(
        (effect) =>
          isMapMovementEffect(effect) ||
          effect.type === 'move-item' ||
          effect.type === 'collect-items' ||
          effect.type === 'grant-loot' ||
          effect.type === 'enter-scene',
      ).length > 1
    )
      context.addIssue({
        code: 'custom',
        path: ['effects'],
        message:
          'Use at most one map movement, inventory operation, or scene transition per branch',
      })
  })

const ruleStateSchema = z.union([
  z.strictObject({ path: pathSchema, value: ruleValueSchema }),
  z.strictObject({
    path: pathSchema,
    type: z.literal('number'),
    value: z.number().finite().optional(),
  }),
])

export const worldDayMs = 86_400_000

// Keep authored calendar dates and periods representable in whole world milliseconds.
const calendarDays = z
  .number()
  .int()
  .min(1)
  .max(Math.floor(Number.MAX_SAFE_INTEGER / worldDayMs))

const recurringScheduleSchema = z.strictObject({
  id: id,
  firstDay: calendarDays,
  at: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time (HH:MM)'),
  everyDays: calendarDays,
  action: id,
})

export const gameRulesSchema = z.strictObject({
  state: z.array(ruleStateSchema),
  actions: z.record(id, z.array(branchSchema).min(1)),
  schedules: z.array(recurringScheduleSchema).optional(),
  clock: z
    .strictObject({
      path: pathSchema,
      startMinute: z.number().int().min(0).max(1439),
      showDay: z.boolean().optional(),
    })
    .optional(),
  log: z
    .strictObject({
      path: pathSchema,
      capacity: z.number().int().positive().safe(),
      initial: z.array(ruleTextSchema),
    })
    .optional(),
})

export type GameRulesDefinition = z.infer<typeof gameRulesSchema>

export type RuleCondition = z.infer<typeof ruleConditionSchema>

export type RuleEffect = z.infer<typeof ruleEffectSchema>

export type MapMovementEffect = Extract<
  RuleEffect,
  { type: 'move-map-object' | 'leash-player' | 'release-player' }
>

export function isMapMovementEffect(effect: RuleEffect): effect is MapMovementEffect {
  return (
    effect.type === 'move-map-object' ||
    effect.type === 'leash-player' ||
    effect.type === 'release-player'
  )
}

export type RuleValue = z.infer<typeof ruleValueSchema>

export type RuleStateField = z.infer<typeof ruleStateSchema>

export type RuleText = z.infer<typeof ruleTextSchema>

export type RuleBranch = z.infer<typeof branchSchema>

export function ruleValueType(value: RuleValue): 'string' | 'number' | 'boolean' {
  if (typeof value === 'number') return 'number'

  return typeof value === 'boolean' ? 'boolean' : 'string'
}

export function ruleStateType(field: RuleStateField): 'string' | 'number' | 'boolean' {
  return 'type' in field ? field.type : ruleValueType(field.value)
}
