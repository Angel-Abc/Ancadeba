import { z } from 'zod'
import { sceneSchema } from '@ancadeba/schemas'
import {
  pageResultSchema as projectPageSchema,
  diagnosticSchema,
  projectViewSchema,
  projectListSchema,
} from '@ancadeba/editor-core'
import { commandSchemaTool, commandTool } from './commandSupport.js'
import { editorFeaturesSchema, operationsSchema } from './operationSupport.js'

export { apiErrorSchema, projectViewSchema } from '@ancadeba/editor-core'

export { projectListSchema } from '@ancadeba/editor-core'

const selectionPath = z.string().nullable()

const connectionSchema = z
  .object({
    endpoint: z.string(),
    workspace: z.string().nullable(),
    selectedProject: selectionPath,
    selection: z.enum(['none', 'root', 'folder']),
    nextAction: z.string(),
  })
  .optional()

export const projectDiscoveryResultSchema = projectListSchema.extend({
  gamePath: selectionPath,
  connection: connectionSchema,
})

const receiptSchema = z.object({
  revision: z.string().min(1),
  game: z.object({ id: z.string().nullable(), title: z.string() }).nullable(),
  sceneCount: z.int().nonnegative(),
  encounterCounts: z
    .object({ libraries: z.int(), definitions: z.int(), instances: z.int() })
    .optional(),
  ruleFileCount: z.int().nonnegative(),
  diagnosticCount: z.int().nonnegative(),
  diagnostics: z.array(diagnosticSchema),
  history: projectViewSchema.shape.history,
  gamePath: z.string(),
})

export const projectCreationResultSchema = receiptSchema.extend({
  configuredGamePath: selectionPath,
  connection: connectionSchema,
})

export const transferReceiptSchema = receiptSchema.partial().extend({
  transferId: z.uuid(),
  direction: z.enum(['import', 'export']),
  status: z.enum(['pending', 'complete', 'cancelled']),
  fileName: z.string(),
  size: z.int(),
  sha256: z.string(),
  chunkBytes: z.int(),
  playableRevision: z.string().optional(),
  mimeType: z.enum(['text/html', 'application/zip']).optional(),
  partSha256: z.string().optional(),
  nextOffset: z.int(),
  options: z.array(z.enum(['inline', 'chunked'])),
  offset: z.int().optional(),
  dataBase64: z.string().optional(),
  gamePath: selectionPath,
  configuredGamePath: selectionPath,
  connection: connectionSchema,
})

export const projectSwitchResultSchema = receiptSchema.extend({
  previousGamePath: selectionPath,
  connection: connectionSchema,
})

export const gameExportResultSchema = z.object({
  gamePath: z.string(),
  fileName: z.string(),
  mimeType: z.enum(['application/zip', 'text/html']),
  size: z.number().int().positive(),
  resourceUri: z.string(),
})

export const sceneViewSchema = z.object({
  revision: z.string().min(1),
  scene: sceneSchema,
  diagnostics: z.array(diagnosticSchema),
})

export const capabilitiesSchema = z.object({
  workspace: z
    .string()
    .regex(/^[^/\\\p{Cc}]+$/u)
    .optional()
    .catch(undefined),
  version: z.number().int(),
  requestSchema: z.record(z.string(), z.unknown()),
  commands: z.array(z.object({ type: z.string(), example: z.record(z.string(), z.unknown()) })),
  features: editorFeaturesSchema,
})

export const mcpCapabilitiesSchema = capabilitiesSchema.extend({
  connection: connectionSchema,
  gamePath: selectionPath,
  commandTool: z.literal(commandTool),
  commandSchemaTool: z.literal(commandSchemaTool),
  operations: operationsSchema,
  encounters: z
    .object({
      schemaVersion: z.literal('1.0.0'),
      inspectionTool: z.literal('ancadeba_inspect_page'),
      previewTool: z.literal('ancadeba_preview_encounter_changes').optional(),
      commitTool: z.literal('ancadeba_commit_encounter_changes').optional(),
      simulationTool: z.literal('ancadeba_simulate_encounter').optional(),
      simulationExample: z
        .object({ scenario: z.string(), view: z.string(), limit: z.int() })
        .optional(),
      examples: z.array(
        z.object({
          section: z.string(),
          path: z.array(z.string()),
          keysOnly: z.boolean().optional(),
        }),
      ),
    })
    .optional(),
})

export const commandDetailSchema = z.object({
  gamePath: selectionPath,
  type: z.string(),
  commandTool: z.literal(commandTool),
  schema: z.record(z.string(), z.unknown()),
  example: z.record(z.string(), z.unknown()),
})

/*
 * Advertised tool output schemas outline project views instead of repeating every definition
 * schema. Complete definition schemas would add megabytes to tool discovery; the editor client
 * already validates server responses with the precise schemas above.
 */
const definition = z.looseObject({})

export const gameSummarySchema = receiptSchema.extend({ sections: z.array(z.string()) })

export const advertisedGameSummarySchema = z.union([
  gameSummarySchema,
  z.looseObject({
    gamePath: z.string(),
    revision: z.string(),
    game: definition.nullable(),
    scenes: z.array(definition),
    diagnostics: z.array(diagnosticSchema),
  }),
])

export const pageResultSchema = projectPageSchema.extend({ gamePath: z.string() })

export const advertisedSceneViewSchema = z.object({
  gamePath: z.string(),
  revision: z.string(),
  scene: definition,
  diagnosticCount: z.int(),
  diagnostics: z.array(diagnosticSchema),
})

export const appliedChangeSchema = projectViewSchema.extend({
  changedFiles: z.array(z.string()),
  summary: z.string(),
})

export const toolErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  status: z.number().optional(),
  // Validate complete diagnostic objects, but describe only the shared summary on every tool.
  diagnostics: z.array(
    z
      .looseObject({ code: z.string(), message: z.string() })
      .refine((value) => diagnosticSchema.safeParse(value).success, 'Invalid diagnostic'),
  ),
  diagnosticCount: z.int().optional(),
  outcome: z.enum(['not_applied', 'unknown']),
  recovery: z.string(),
})

export const fullGameSummarySchema = projectViewSchema.extend({
  gamePath: z.string(),
  scenes: z.array(
    z.object({
      id: sceneSchema.shape.id,
      title: sceneSchema.shape.title,
      type: sceneSchema.shape.type,
      screen: sceneSchema.shape.screen,
    }),
  ),
})

export const changeSummarySchema = appliedChangeSchema
  .pick({
    revision: true,
    changedFiles: true,
    summary: true,
    diagnostics: true,
  })
  .extend({ gamePath: z.string(), diagnosticCount: z.int() })

export const historyResultSchema = projectViewSchema
  .pick({ revision: true, history: true, diagnostics: true })
  .extend({ gamePath: z.string(), diagnosticCount: z.int(), direction: z.enum(['undo', 'redo']) })

export function resultSchema<T extends z.ZodType>(data: T) {
  return z.object({ ok: z.boolean(), data: data.optional(), error: toolErrorSchema.optional() })
}
