import { z } from 'zod'
import { gameIdSchema } from './gameId.js'
import { mapPositionSchema } from './map.js'
import { storyPathSchema } from './storyConditions.js'

export const explorationScenarioIdSchema = gameIdSchema.refine(
  (id) => !['__proto__', 'constructor', 'prototype'].includes(id),
  'Reserved scenario identifier',
)

const count = z.number().int().nonnegative().safe()

const command = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('move'),
    direction: z.enum(['north', 'east', 'south', 'west']),
  }),
  z.strictObject({ type: z.literal('walk-to'), position: mapPositionSchema }),
  z.strictObject({ type: z.literal('interact'), object: gameIdSchema }),
  z.strictObject({ type: z.literal('activate-slot'), bar: gameIdSchema, slot: gameIdSchema }),
  z.strictObject({ type: z.literal('advance-time'), ms: count }),
])

const expectation = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('object-position'),
    object: gameIdSchema,
    position: mapPositionSchema,
  }),
  z.strictObject({ type: z.literal('location'), map: gameIdSchema, position: mapPositionSchema }),
  z.strictObject({ type: z.literal('route'), to: mapPositionSchema, steps: count, timeMs: count }),
  z.strictObject({
    type: z.literal('visibility'),
    position: mapPositionSchema,
    value: z.enum(['visible', 'explored', 'unexplored']),
  }),
  z.strictObject({
    type: z.literal('state'),
    path: storyPathSchema,
    value: z.union([z.string(), z.boolean(), z.number()]),
  }),
  z.strictObject({ type: z.literal('action-count'), action: gameIdSchema, value: count }),
])

export const explorationScenarioSchema = z
  .strictObject({
    label: z.string().trim().min(1),
    mapView: gameIdSchema,
    start: z.strictObject({ map: gameIdSchema.optional(), position: mapPositionSchema }).optional(),
    steps: z
      .array(
        z
          .strictObject({
            id: gameIdSchema,
            mapView: gameIdSchema.optional(),
            command: command.optional(),
            expect: z.array(expectation).max(100).optional(),
          })
          .refine((step) => step.command || step.expect?.length, 'Add a command or a checkpoint'),
      )
      .min(1)
      .max(100),
  })
  .refine(
    (scenario) => new Set(scenario.steps.map((step) => step.id)).size === scenario.steps.length,
    'Step IDs must be unique',
  )

export type ExplorationScenario = z.infer<typeof explorationScenarioSchema>

export type ExplorationCommand = z.infer<typeof command>

export type ExplorationExpectation = z.infer<typeof expectation>
