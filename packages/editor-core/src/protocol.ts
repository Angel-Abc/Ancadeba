import {
  choiceSchema,
  formSchema,
  dialogueSchema,
  questSchema,
  levelingProfileSchema,
} from '@ancadeba/schemas'
import { z } from 'zod'
import {
  gameSchema,
  sceneSchema,
  assetCatalogSchema,
  inventorySchema,
  gameRulesSchema,
  gameIdSchema,
  inputSchema,
  encounterProjectSchema,
  combatDefinitionSchema,
  combatSourceSchema,
  combatLibrarySchema,
  combatOriginsSchema,
  languageCatalogSchema,
  languageTagSchema,
  mapDefinitionSchema,
} from '@ancadeba/schemas'

export const diagnosticSchema = z.object({
  code: z.string(),
  file: z.string(),
  path: z.array(z.union([z.string(), z.number()])),
  message: z.string(),
})

export const projectViewSchema = z.object({
  storageKey: z.string().optional(),
  recoveryManifest: z.string().optional(),
  repairFiles: z.record(z.string(), z.string().nullable()).optional(),
  history: z
    .object({
      canUndo: z.boolean(),
      canRedo: z.boolean(),
      undoLabel: z.string().optional(),
      redoLabel: z.string().optional(),
    })
    .optional(),
  choices: z.record(gameIdSchema, choiceSchema).optional(),
  forms: z.record(gameIdSchema, formSchema).optional(),
  dialogues: z.record(gameIdSchema, dialogueSchema).optional(),
  quests: z.record(gameIdSchema, questSchema).optional(),
  leveling: z.record(gameIdSchema, levelingProfileSchema).optional(),
  encounters: encounterProjectSchema.optional(),
  combat: z.record(gameIdSchema, combatDefinitionSchema).optional(),
  combatSources: z.record(gameIdSchema, combatSourceSchema).optional(),
  combatLibraries: z.record(gameIdSchema, combatLibrarySchema).optional(),
  combatOrigins: z.record(gameIdSchema, combatOriginsSchema).optional(),
  input: inputSchema.optional(),
  rules: gameRulesSchema.optional(),
  ruleFiles: z.record(gameIdSchema, gameRulesSchema).optional(),
  assets: assetCatalogSchema.optional(),
  inventory: inventorySchema.optional(),
  translationKeys: z.array(z.string()).optional(),
  translations: languageCatalogSchema.optional(),
  languageCatalogs: z.record(languageTagSchema, languageCatalogSchema).optional(),
  maps: z.record(gameIdSchema, mapDefinitionSchema).optional(),
  inventoryFiles: z.record(gameIdSchema, inventorySchema).optional(),
  stylesheets: z.record(z.string(), z.string()).optional(),
  revision: z.string().min(1),
  game: gameSchema.nullable(),
  scenes: z.array(sceneSchema),
  diagnostics: z.array(diagnosticSchema),
})

export const maxPageBytes = 512 * 1024

// Leave room for the MCP response envelope and text fallback.
export const pageBudget = maxPageBytes - 16 * 1024

export const pageInputSchema = z.strictObject({
  expectedRevision: z.string().min(1),
  section: z.enum([
    ...projectViewSchema.omit({ revision: true }).keyof().options,
    'resolvedEncounters',
    'encounterOrigins',
    'encounterSimulation',
  ]),
  path: z
    .array(z.union([z.string().max(4096), z.int().nonnegative()]))
    .max(32)
    .optional(),
  offset: z.int().nonnegative().optional(),
  limit: z.int().min(1).max(100).optional(),
  keysOnly: z.boolean().optional(),
})

export const projectPageRequestSchema = z.strictObject({ path: z.string(), page: pageInputSchema })

const workPath = z.array(z.union([z.string(), z.int()]))

export const simulationSummarySchema = z.object({
  status: z.enum(['passed', 'failed', 'invalid', 'inconclusive']),
  instance: z.string(),
  seed: z.uint32(),
  steps: z.int().nonnegative(),
  diagnostics: z.int().nonnegative(),
  peakWork: z
    .object({
      step: z.int(),
      used: z.int(),
      budget: z.int(),
      hottest: z.object({ path: workPath, units: z.int() }).optional(),
      rejectedAt: workPath.optional(),
    })
    .optional(),
  diagnosticCodes: z.array(z.string()).optional(),
  conflictCount: z.int().nonnegative().optional(),
  conflicts: z
    .array(
      z.object({ step: z.int().positive(), selected: z.string(), matched: z.array(z.string()) }),
    )
    .optional(),
  outcome: z.string().nullable(),
  replay: z.object({ saveAfter: z.int().nonnegative(), matched: z.boolean() }).nullable(),
  proof: z.enum(['impossible', 'inconclusive']).nullable(),
})

export const pageResultSchema = z.object({
  simulation: simulationSummarySchema.optional(),
  revision: z.string(),
  section: pageInputSchema.shape.section,
  total: z.int(),
  items: z.array(z.object({ key: z.union([z.string(), z.int()]), value: z.unknown().optional() })),
  nextOffset: z.int().nullable(),
})

export type ProjectPageInput = z.infer<typeof pageInputSchema>

export type ProjectPage = z.infer<typeof pageResultSchema>

export const projectListSchema = z.object({
  projects: z.array(
    z.object({ path: z.string(), title: z.string(), missingManifest: z.boolean().optional() }),
  ),
})

export type ProjectChoice = z.infer<typeof projectListSchema>['projects'][number]

export const historyRequestSchema = z.strictObject({
  path: z.string(),
  expectedRevision: z.string().min(1),
  direction: z.enum(['undo', 'redo']),
})

export type HistoryRequest = z.infer<typeof historyRequestSchema>

export const projectRepairRequestSchema = z.strictObject({
  path: z.string(),
  expectedRevision: z.string().min(1),
  file: z.string().min(1),
  text: z.string().max(4 * 1024 * 1024),
})

export const projectRepairCheckSchema = z.object({
  revision: z.string().min(1),
  diagnostics: z.array(diagnosticSchema),
})

export type ProjectRepairRequest = z.infer<typeof projectRepairRequestSchema>

export type ProjectRepairCheck = z.infer<typeof projectRepairCheckSchema>

export const apiErrorSchema = z.object({
  error: z.string(),
  code: z.string(),
  diagnostics: z.array(diagnosticSchema),
  outcome: z.enum(['not_applied', 'unknown']),
})
