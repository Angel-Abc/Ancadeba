import { z } from 'zod'

export const exportFormatSchema = z.enum(['zip', 'html'])

export type ExportFormat = z.infer<typeof exportFormatSchema>

const request = z.strictObject({
  path: z.string(),
  format: exportFormatSchema.optional(),
  maxBytes: z.int().positive().optional(),
})

export type EditorExportRequest = z.infer<typeof request>

export function parseEditorExportRequest(value: unknown): EditorExportRequest {
  return request.parse(value)
}
