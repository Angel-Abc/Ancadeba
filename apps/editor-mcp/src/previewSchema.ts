import { z } from 'zod'
import { gameIdSchema } from '@ancadeba/schemas'

const id = gameIdSchema
const slot = z.enum(['1', '2', '3', '4', '5'])
const actionSlot = z.int().positive().max(4096)
const scalar = z.union([z.boolean(), z.string().max(4096), z.number().finite()])

const viewport = z.strictObject({
  width: z.int().min(240).max(2048),
  height: z.int().min(240).max(2048),
})

const assertion = z
  .strictObject({
    scene: id.optional(),
    remainingMs: z.int().nonnegative().max(3600000).optional(),
    state: z
      .array(z.strictObject({ path: z.array(z.string()).min(1).max(32), value: scalar }))
      .max(100)
      .optional(),
    components: z
      .array(
        z.strictObject({
          id,
          slot: actionSlot.optional(),
          empty: z.boolean().optional(),
          key: z.string().optional(),
          reason: z.string().optional(),
          text: z.string().optional(),
          contains: z.string().min(1).optional(),
          excludes: z.string().min(1).optional(),
          visible: z.boolean().optional(),
          enabled: z.boolean().optional(),
          reachable: z.boolean().optional(),
          image: z.boolean().optional(),
          artId: z.string().optional(),
        }),
      )
      .max(100)
      .optional(),
    noWarnings: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.scene !== undefined ||
      value.remainingMs !== undefined ||
      value.state?.length ||
      value.components?.length ||
      value.noWarnings,
    'Supply an assertion',
  )

export const startPreviewSchema = z.strictObject({
  playable: z
    .strictObject({ transferId: z.uuid(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })
    .optional(),
  expectedRevision: z.string().min(1),
  format: z.enum(['html', 'zip']).optional(),
  viewport: viewport.optional(),
  touch: z.boolean().optional(),
  clock: z.enum(['live', 'manual']).optional(),
  frameMs: z.int().min(4).max(1000).optional(),
  artwork: z.record(id, z.string().regex(/^[a-f0-9]{64}$/)).optional(),
})

export const closePreviewSchema = z.strictObject({ sessionId: z.uuid() })

export const runPreviewSchema = closePreviewSchema.extend({
  stepOffset: z.int().min(0).max(10000000).optional(),
  steps: z
    .array(
      z.discriminatedUnion('type', [
        z.strictObject({
          type: z.literal('press'),
          atMs: z.int().min(0).max(3600000).optional(),
          id,
          scene: id,
          slot: actionSlot.optional(),
          via: z.enum(['pointer', 'touch', 'keyboard']).optional(),
          expect: assertion.optional(),
        }),
        z.strictObject({
          type: z.literal('advance'),
          atMs: z.int().min(0).max(3600000),
          expect: assertion.optional(),
        }),
        z.strictObject({ type: z.literal('background'), hidden: z.boolean() }),
        z.strictObject({ type: z.literal('assert'), expect: assertion }),
        z.strictObject({ type: z.literal('save'), slot, expect: assertion.optional() }),
        z.strictObject({
          type: z.literal('reload'),
          expect: assertion.optional(),
          slot: z.union([slot, z.literal('autosave')]).optional(),
        }),
        z.strictObject({ type: z.literal('viewport'), ...viewport.shape }),
      ]),
    )
    .min(1)
    .max(100)
    .optional(),
  capture: z.boolean().optional(),
})

export type StartPreview = z.infer<typeof startPreviewSchema>

export type RunPreview = z.infer<typeof runPreviewSchema>

export type PreviewAssertion = z.infer<typeof assertion>

const stateValue = z.union([z.boolean(), z.string(), z.number()])

export const previewResultSchema = z.object({
  sessionId: z.string(),
  gamePath: z.string(),
  revision: z.string(),
  scene: z.string(),
  completed: z.int(),
  settled: z.boolean(),
  nextStepOffset: z.int().optional(),
  stepsCompleted: z
    .array(z.object({ step: z.int(), scene: z.string(), changes: z.int() }))
    .optional(),
  timeMs: z.int().optional(),
  background: z.boolean().optional(),
  timer: z
    .object({
      elapsedMs: z.int(),
      durationMs: z.int(),
      remainingMs: z.int(),
      nextAtMs: z.int().optional(),
      stepMode: z.boolean(),
      failed: z.string().optional(),
    })
    .optional(),
  viewport,
  canSave: z.boolean(),
  canLoadAutosave: z.boolean(),
  components: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      visible: z.boolean(),
      enabled: z.boolean(),
      reachable: z.boolean(),
      image: z.boolean(),
      artId: z.string().optional(),
      fingerprint: z.string().optional(),
      slots: z
        .array(
          z.object({
            slot: actionSlot,
            empty: z.boolean(),
            text: z.string(),
            keys: z.array(z.string()),
            reason: z.string(),
            visible: z.boolean(),
            enabled: z.boolean(),
            reachable: z.boolean(),
          }),
        )
        .optional(),
    }),
  ),
  state: z.array(z.object({ path: z.array(z.string()), value: stateValue })),
  trace: z.array(
    z.object({
      action: z.string(),
      branch: z.int().nullable(),
      rejectedCount: z.int(),
      rejected: z.array(
        z.object({ branch: z.int(), condition: z.looseObject({ type: z.string() }) }),
      ),
    }),
  ),
  changes: z.array(
    z.object({
      path: z.array(z.string()),
      before: stateValue.nullable(),
      after: stateValue.nullable(),
    }),
  ),
  warnings: z.array(z.string()),
  stepWarnings: z
    .array(z.object({ step: z.int(), scene: z.string(), warning: z.string() }))
    .optional(),
})
