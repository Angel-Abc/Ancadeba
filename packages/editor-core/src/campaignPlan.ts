import { z } from 'zod'
import { projectImportRequestSchema } from './projectTransfer.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)

export const campaignTargetSchema = projectImportRequestSchema.extend({
  requestId: z.uuid(),
  expectedRevision: z.string().min(1).nullable(),
  digest,
  compiler: z.literal('journey-1'),
})

export const campaignPlanSchema = campaignTargetSchema.extend({
  previewId: digest.optional(),
  decisions: z
    .record(digest, z.enum(['local', 'incoming']))
    .refine((v) => Object.keys(v).length <= 96)
    .optional(),
  fork: z.boolean().optional(),
  offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(50).default(25),
  commit: z.boolean().default(false),
})

export const campaignResultSchema = z.object({
  destination: z.string(),
  previewId: digest,
  digest,
  compiler: z.string(),
  requestId: z.uuid(),
  status: z.enum(['preview', 'saved', 'unchanged', 'recovered']),
  revision: z.string().nullable(),
  gameId: z.string(),
  total: z.int(),
  nextOffset: z.int().nullable(),
  changes: z.array(
    z.object({
      file: z.string(),
      action: z.enum(['create', 'replace', 'remove']),
      before: digest.nullable(),
      after: digest.nullable(),
    }),
  ),
  review: z
    .array(
      z.object({
        file: z.string(),
        path: z.string(),
        token: digest,
        local: z.string(),
        incoming: z.string(),
        choice: z.enum(['local', 'incoming']).optional(),
      }),
    )
    .optional(),
  counts: z.record(z.string(), z.number()).optional(),
  unresolved: z.number().optional(),
  breaking: z.boolean().optional(),
  checks: z.array(z.string()),
  scenarios: z.array(z.string()),
})

export type CampaignPlan = z.infer<typeof campaignPlanSchema>

export type CampaignResult = z.infer<typeof campaignResultSchema>
