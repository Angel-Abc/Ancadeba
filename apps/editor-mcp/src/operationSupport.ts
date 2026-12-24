import { exportFormatSchema } from '@ancadeba/schemas'
import { editorFeaturesSchema } from '@ancadeba/editor-core'
import {
  assetImportMetadataSchema,
  historyRequestSchema,
  pageInputSchema,
  maxPageBytes,
  createProjectRequestSchema,
  duplicateProjectRequestSchema,
  renameProjectFieldsSchema,
  deleteProjectRequestSchema,
  restoreProjectRequestSchema,
  maxDuplicateProjectBytes,
  maxDuplicateProjectFiles,
  projectImportRequestSchema,
  maxProjectArchiveBytes,
  projectExportRequestSchema,
} from '@ancadeba/editor-core'
import { startPreviewSchema, runPreviewSchema, closePreviewSchema } from './previewSchema.js'
import { z } from 'zod'
import { workspaceProjectPathSchema } from './projectPath.js'

// The existing editor import endpoint limits the entire multipart request to 10 MiB.
export const maxUploadBytes = 10 * 1024 * 1024
export const maxBase64UploadCharacters = Math.ceil(maxUploadBytes / 3) * 4
export const maxMcpMessageBytes = maxBase64UploadCharacters + 64 * 1024
export const maxControlBytes = 64 * 1024

export { pageInputSchema } from '@ancadeba/editor-core'

export const gameInputSchema = z.strictObject({ detail: z.enum(['overview', 'full']).optional() })

export const historyInputSchema = historyRequestSchema.omit({ path: true, direction: true })
export const listProjectsInputSchema = z.strictObject({})
export const createProjectInputSchema = createProjectRequestSchema
export const duplicateProjectInputSchema = duplicateProjectRequestSchema.omit({ path: true })

export const renameProjectInputSchema = renameProjectFieldsSchema
  .omit({ path: true })
  .refine(
    ({ title, folderName }) => title !== undefined || folderName !== undefined,
    'Provide a new title or folder name',
  )

export const deleteProjectInputSchema = deleteProjectRequestSchema.omit({ path: true })
export const restoreProjectInputSchema = restoreProjectRequestSchema
export const switchProjectInputSchema = z.strictObject({ path: workspaceProjectPathSchema })

// A base64 archive plus its envelope must fit clients' default 10 MiB MCP message limit.
export const maxExportBytes = 6 * 1024 * 1024
export const maxPlayableBytes = 128 * 1024 * 1024
export const defaultExportTimeoutMs = 120_000

export const exportGameInputSchema = z.strictObject({
  expectedRevision: projectExportRequestSchema.shape.expectedRevision.optional(),
  format: exportFormatSchema.optional(),
  timeoutMs: z.number().int().min(1).max(300_000).default(defaultExportTimeoutMs),
})

export const assetUploadInputSchema = assetImportMetadataSchema.omit({ path: true }).extend({
  dataBase64: z
    .string()
    .min(4)
    .max(maxBase64UploadCharacters)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/)
    .refine(
      (value) =>
        value.length <= maxBase64UploadCharacters &&
        value.length % 4 === 0 &&
        Buffer.from(value, 'base64').toString('base64') === value,
      'Provide canonical padded base64 without a data URL prefix or whitespace',
    ),
})

export const importProjectInputSchema = projectImportRequestSchema.extend({
  dataBase64: assetUploadInputSchema.shape.dataBase64.max(Math.ceil(maxExportBytes / 3) * 4),
})

export const exportProjectInputSchema = projectExportRequestSchema.omit({ path: true }).extend({
  timeoutMs: exportGameInputSchema.shape.timeoutMs,
})

export const chunkBytes = 192 * 1024
const transferId = z.uuid()
const offset = z.int().nonnegative().max(maxProjectArchiveBytes)

const integrity = {
  size: z.int().positive().max(maxProjectArchiveBytes),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}

export const archiveTransferInputSchema = z.strictObject({
  transfer: z.discriminatedUnion('action', [
    exportProjectInputSchema.extend({ action: z.literal('beginExport') }),
    exportGameInputSchema
      .required({ expectedRevision: true })
      .extend({ action: z.literal('beginPlayable') }),
    projectImportRequestSchema.extend({ action: z.literal('beginImport'), ...integrity }),
    z.strictObject({ action: z.literal('read'), transferId, offset }),
    z.strictObject({
      action: z.literal('append'),
      transferId,
      offset,
      dataBase64: assetUploadInputSchema.shape.dataBase64.max((chunkBytes / 3) * 4),
    }),
    z.strictObject({ action: z.literal('finish'), transferId, ...integrity }),
    z.strictObject({ action: z.literal('status'), transferId: transferId.optional() }),
    z.strictObject({ action: z.literal('cancel'), transferId }),
  ]),
})

export type TransferRequest = z.infer<typeof archiveTransferInputSchema>['transfer']

export { editorFeaturesSchema } from '@ancadeba/editor-core'

const toolOperation = <T extends string>(tool: T) =>
  z.object({
    tool: z.literal(tool),
    supported: z.boolean(),
    requestSchema: z.record(z.string(), z.unknown()),
  })

export const operationsSchema = z.object({
  archiveTransfer: toolOperation('ancadeba_archive_transfer').extend({
    maxArchiveBytes: z.int(),
    chunkBytes: z.int(),
    inlineBytes: z.int(),
    maxPlayableBytes: z.int(),
  }),
  previewStart: toolOperation('ancadeba_start_preview'),
  preview: toolOperation('ancadeba_preview'),
  previewClose: toolOperation('ancadeba_close_preview'),
  gameInspection: toolOperation('ancadeba_inspect_game').extend({ maxControlBytes: z.int() }),
  pageInspection: toolOperation('ancadeba_inspect_page').extend({ maxPageBytes: z.int() }),
  projectImport: toolOperation('ancadeba_import_project').extend({
    maxArchiveBytes: z.number().int().positive(),
  }),
  projectExport: toolOperation('ancadeba_export_project').extend({
    maxArchiveBytes: z.number().int().positive(),
  }),
  gameExport: toolOperation('ancadeba_export_game').extend({
    formats: z.array(exportFormatSchema),
    maxArchiveBytes: z.number().int().positive(),
    defaultTimeoutMs: z.number().int().positive(),
  }),
  undo: toolOperation('ancadeba_undo'),
  redo: toolOperation('ancadeba_redo'),
  projectDiscovery: toolOperation('ancadeba_list_projects'),
  projectCreation: toolOperation('ancadeba_create_project'),
  projectDuplication: toolOperation('ancadeba_duplicate_project').extend({
    maxProjectBytes: z.number().int().positive(),
    maxFiles: z.number().int().positive(),
  }),
  projectSwitching: toolOperation('ancadeba_switch_project'),
  projectRenaming: toolOperation('ancadeba_rename_project'),
  projectDeletion: toolOperation('ancadeba_delete_project'),
  deletedProjects: toolOperation('ancadeba_list_deleted_projects'),
  projectRestoration: toolOperation('ancadeba_restore_project'),
  assetUpload: z.object({
    tool: z.literal('ancadeba_upload_asset'),
    supported: z.boolean(),
    requestSchema: z.record(z.string(), z.unknown()),
    maxMultipartBytes: z.number().int().positive(),
  }),
})

export function mcpOperations(features: z.infer<typeof editorFeaturesSchema>) {
  return {
    previewStart: {
      tool: 'ancadeba_start_preview' as const,
      supported: features.gameExport,
      requestSchema: z.toJSONSchema(startPreviewSchema),
    },
    preview: {
      tool: 'ancadeba_preview' as const,
      supported: features.gameExport,
      requestSchema: z.toJSONSchema(runPreviewSchema, { reused: 'ref' }),
    },
    previewClose: {
      tool: 'ancadeba_close_preview' as const,
      supported: features.gameExport,
      requestSchema: z.toJSONSchema(closePreviewSchema),
    },
    gameInspection: {
      tool: 'ancadeba_inspect_game' as const,
      supported: true,
      requestSchema: z.toJSONSchema(gameInputSchema),
      maxControlBytes,
    },
    pageInspection: {
      tool: 'ancadeba_inspect_page' as const,
      supported: true,
      requestSchema: z.toJSONSchema(pageInputSchema),
      maxPageBytes,
    },
    archiveTransfer: {
      tool: 'ancadeba_archive_transfer' as const,
      supported: features.projectImport || features.projectExport || features.gameExport,
      requestSchema: z.toJSONSchema(archiveTransferInputSchema, { io: 'input' }),
      maxArchiveBytes: maxProjectArchiveBytes,
      chunkBytes,
      inlineBytes: maxExportBytes,
      maxPlayableBytes: features.gameExport ? maxPlayableBytes : 0,
    },
    projectImport: {
      tool: 'ancadeba_import_project' as const,
      supported: features.projectImport,
      requestSchema: z.toJSONSchema(importProjectInputSchema),
      maxArchiveBytes: maxExportBytes,
    },
    projectExport: {
      tool: 'ancadeba_export_project' as const,
      supported: features.projectExport,
      requestSchema: z.toJSONSchema(exportProjectInputSchema, { io: 'input' }),
      maxArchiveBytes: maxExportBytes,
    },
    projectRenaming: {
      tool: 'ancadeba_rename_project' as const,
      supported: features.projectRenaming,
      requestSchema: z.toJSONSchema(renameProjectInputSchema),
    },
    projectDeletion: {
      tool: 'ancadeba_delete_project' as const,
      supported: features.projectDeletion,
      requestSchema: z.toJSONSchema(deleteProjectInputSchema),
    },
    deletedProjects: {
      tool: 'ancadeba_list_deleted_projects' as const,
      supported: features.projectRestoration,
      requestSchema: z.toJSONSchema(listProjectsInputSchema),
    },
    projectRestoration: {
      tool: 'ancadeba_restore_project' as const,
      supported: features.projectRestoration,
      requestSchema: z.toJSONSchema(restoreProjectInputSchema),
    },
    gameExport: {
      tool: 'ancadeba_export_game' as const,
      supported: features.gameExport,
      formats: features.gameExport
        ? features.offlineExport
          ? (['zip', 'html'] as const)
          : (['zip'] as const)
        : [],
      requestSchema: z.toJSONSchema(exportGameInputSchema, { io: 'input' }),
      maxArchiveBytes: maxExportBytes,
      defaultTimeoutMs: defaultExportTimeoutMs,
    },
    projectSwitching: {
      tool: 'ancadeba_switch_project' as const,
      supported: features.projectDiscovery,
      requestSchema: z.toJSONSchema(switchProjectInputSchema),
    },
    projectDiscovery: {
      tool: 'ancadeba_list_projects' as const,
      supported: features.projectDiscovery,
      requestSchema: z.toJSONSchema(listProjectsInputSchema),
    },
    projectCreation: {
      tool: 'ancadeba_create_project' as const,
      supported: features.projectCreation,
      requestSchema: z.toJSONSchema(createProjectInputSchema),
    },
    projectDuplication: {
      tool: 'ancadeba_duplicate_project' as const,
      supported: features.projectDuplication,
      requestSchema: z.toJSONSchema(duplicateProjectInputSchema),
      maxProjectBytes: maxDuplicateProjectBytes,
      maxFiles: maxDuplicateProjectFiles,
    },
    undo: {
      tool: 'ancadeba_undo' as const,
      supported: features.history,
      requestSchema: z.toJSONSchema(historyInputSchema),
    },
    redo: {
      tool: 'ancadeba_redo' as const,
      supported: features.history,
      requestSchema: z.toJSONSchema(historyInputSchema),
    },
    assetUpload: {
      tool: 'ancadeba_upload_asset' as const,
      supported: features.assetImport,
      requestSchema: z.toJSONSchema(assetUploadInputSchema),
      maxMultipartBytes: maxUploadBytes,
    },
  }
}
