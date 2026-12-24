import {
  campaignResultSchema,
  type CampaignResult,
  type CampaignPlan,
  commitChangesSchema,
  maxProjectArchiveBytes,
  projectImportRequestSchema,
  encounterPreviewSchema,
  previewChangesSchema,
  previewPageSchema,
  type EncounterPreview,
  commandRequestSchema,
  pageResultSchema,
  type ProjectPageInput,
  type ProjectPage,
  type EditorCommand,
  projectLocationSchema,
  deletedProjectSchema,
  deletedProjectListSchema,
} from '@ancadeba/editor-core'
import type { z } from 'zod'
import type { AdapterConfig } from './config.js'
import { workspaceProjectPathSchema } from './projectPath.js'
import {
  assetUploadInputSchema,
  historyInputSchema,
  maxUploadBytes,
  createProjectInputSchema,
  duplicateProjectInputSchema,
  renameProjectInputSchema,
  deleteProjectInputSchema,
  restoreProjectInputSchema,
  exportGameInputSchema,
  maxExportBytes,
  maxPlayableBytes,
  importProjectInputSchema,
  exportProjectInputSchema,
} from './operationSupport.js'
import { EditorApiError } from './editorApiError.js'
import { readArchiveBytes, type ExportArchive } from './exportArchive.js'
import {
  apiErrorSchema,
  appliedChangeSchema,
  capabilitiesSchema,
  projectViewSchema,
  sceneViewSchema,
  projectListSchema,
} from './protocol.js'

export { EditorApiError } from './editorApiError.js'

interface RequestBody {
  body: string | ArrayBuffer
  headers: Record<string, string>
}

const jsonBody = (value: unknown): RequestBody => ({
  body: JSON.stringify(value),
  headers: { 'Content-Type': 'application/json' },
})

export interface IEditorApi {
  campaign?(plan: CampaignPlan, bytes: Uint8Array, signal?: AbortSignal): Promise<CampaignResult>
  readonly connection?: { endpoint: string; workspace: string | null }
  importProjectBytes?(
    destination: string,
    bytes: Uint8Array<ArrayBuffer>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof projectViewSchema>>
  exportProjectBytes?(
    input: z.input<typeof exportProjectInputSchema>,
    signal?: AbortSignal,
  ): ReturnType<typeof readArchiveBytes>
  previewEncounters?(
    expectedRevision: string,
    commands: unknown[] | { previewId: string; offset: number; limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<EncounterPreview>
  commitEncounters?(
    expectedRevision: string,
    previewId: string,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof appliedChangeSchema>>
  importProject?(
    input: z.infer<typeof importProjectInputSchema>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof projectViewSchema>>
  exportProject?(
    input: z.input<typeof exportProjectInputSchema>,
    signal?: AbortSignal,
  ): Promise<ExportArchive>
  renameProject?(
    input: z.infer<typeof renameProjectInputSchema>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof projectLocationSchema>>
  deleteProject?(
    input: z.infer<typeof deleteProjectInputSchema>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof deletedProjectSchema>>
  listDeletedProjects?(signal?: AbortSignal): Promise<z.infer<typeof deletedProjectListSchema>>
  restoreProject?(
    input: z.infer<typeof restoreProjectInputSchema>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof projectLocationSchema>>
  forProject(path: string): IEditorApi
  exportGameBytes?(
    input: z.input<typeof exportGameInputSchema>,
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<typeof readArchiveBytes>>>
  exportGame(
    input: z.input<typeof exportGameInputSchema>,
    signal?: AbortSignal,
  ): Promise<ExportArchive>
  listProjects(signal?: AbortSignal): Promise<z.infer<typeof projectListSchema>>
  createProject(
    input: z.infer<typeof createProjectInputSchema>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof projectViewSchema>>
  duplicateProject?(
    input: z.infer<typeof duplicateProjectInputSchema>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof projectViewSchema>>
  capabilities(signal?: AbortSignal): Promise<z.infer<typeof capabilitiesSchema>>
  inspectGame(signal?: AbortSignal): Promise<z.infer<typeof projectViewSchema>>
  inspectPage(input: ProjectPageInput, signal?: AbortSignal): Promise<ProjectPage>
  inspectScene(id: string, signal?: AbortSignal): Promise<z.infer<typeof sceneViewSchema>>
  apply(
    expectedRevision: string,
    command: EditorCommand,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof appliedChangeSchema>>
  restore(
    expectedRevision: string,
    direction: 'undo' | 'redo',
    signal?: AbortSignal,
  ): Promise<z.infer<typeof projectViewSchema>>
  uploadAsset(
    input: z.infer<typeof assetUploadInputSchema>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof appliedChangeSchema>>
}

export class EditorApiClient implements IEditorApi {
  constructor(
    private readonly config: AdapterConfig,
    private readonly fetcher: typeof fetch,
    private readonly shutdownSignal?: AbortSignal,
  ) {}

  private workspace: string | null = null
  get connection() {
    return { endpoint: new URL(this.config.editorServerUrl).origin, workspace: this.workspace }
  }

  private get projectPath(): string {
    if (this.config.game === null) throw EditorApiError.projectNotSelected()

    return this.config.game
  }

  async importProject(input: z.infer<typeof importProjectInputSchema>, signal?: AbortSignal) {
    const parsed = importProjectInputSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorApiError(
        'invalid_request',
        'Provide a new destination and canonical base64 project ZIP up to 6 MiB',
      )

    return this.importProjectBytes(
      parsed.data.destination,
      new Uint8Array(Buffer.from(parsed.data.dataBase64, 'base64')),
      signal,
    )
  }

  async campaign(plan: CampaignPlan, bytes: Uint8Array, signal?: AbortSignal) {
    if (
      bytes.length > maxProjectArchiveBytes ||
      !(await this.capabilities(signal)).features.projectImport
    )
      throw new EditorApiError(
        'campaign_unavailable',
        'Check package size and workspace import availability.',
      )
    const params = new URLSearchParams({ plan: JSON.stringify(plan) })

    return this.request(
      '/api/editor/projects/campaign?' + params.toString(),
      campaignResultSchema,
      { body: new Uint8Array(bytes).buffer, headers: { 'Content-Type': 'application/zip' } },
      signal,
    )
  }
  async importProjectBytes(
    destination: string,
    bytes: Uint8Array<ArrayBuffer>,
    signal?: AbortSignal,
  ) {
    if (
      !projectImportRequestSchema.safeParse({ destination }).success ||
      !bytes.byteLength ||
      bytes.byteLength > maxProjectArchiveBytes
    )
      throw new EditorApiError(
        'invalid_request',
        'Provide a valid project ZIP and an unused folder',
      )

    if (!(await this.capabilities(signal)).features.projectImport)
      throw new EditorApiError('unsupported_project_import', 'Project import is unavailable')

    return this.request(
      `/api/editor/projects/import?${new URLSearchParams({ destination }).toString()}`,
      projectViewSchema,
      {
        body: bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer,
        headers: { 'Content-Type': 'application/zip' },
      },
      signal,
    )
  }

  async exportProject(input: z.input<typeof exportProjectInputSchema>, signal?: AbortSignal) {
    const { bytes, ...metadata } = await this.exportProjectBytes(input, signal, maxExportBytes)

    return { ...metadata, dataBase64: bytes.toString('base64') }
  }

  async exportProjectBytes(
    input: z.input<typeof exportProjectInputSchema>,
    signal?: AbortSignal,
    limit = maxProjectArchiveBytes,
  ) {
    const path = this.projectPath
    const parsed = exportProjectInputSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorApiError(
        'invalid_request',
        'Provide the current revision and an optional timeoutMs from 1 to 300000',
      )

    if (!(await this.capabilities(signal)).features.projectExport)
      throw new EditorApiError('unsupported_project_export', 'Project export is unavailable')

    return this.request(
      '/api/editor/projects/export',
      undefined,
      jsonBody({ path, expectedRevision: parsed.data.expectedRevision }),
      signal,
      {
        readResponse: (response) => readArchiveBytes(response, 'project', limit),
        timeoutMs: parsed.data.timeoutMs,
        readOnly: true,
      },
    )
  }

  private async managementSupport(
    feature: 'projectRenaming' | 'projectFolderRenaming' | 'projectDeletion' | 'projectRestoration',
    signal?: AbortSignal,
  ) {
    if (!(await this.capabilities(signal)).features[feature])
      throw new EditorApiError(
        'unsupported_project_management',
        'The connected editor does not advertise this project operation',
      )
  }

  async renameProject(input: z.infer<typeof renameProjectInputSchema>, signal?: AbortSignal) {
    const path = this.projectPath
    const parsed = renameProjectInputSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorApiError(
        'invalid_request',
        'Provide the source revision and a new title or folder name',
      )
    await this.managementSupport('projectRenaming', signal)

    if (parsed.data.folderName !== undefined)
      await this.managementSupport('projectFolderRenaming', signal)

    return this.request(
      '/api/editor/projects/rename',
      projectLocationSchema,
      jsonBody({ ...parsed.data, path }),
      signal,
    )
  }

  async deleteProject(input: z.infer<typeof deleteProjectInputSchema>, signal?: AbortSignal) {
    const path = this.projectPath
    const parsed = deleteProjectInputSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorApiError('invalid_request', 'Provide the source revision and confirm: true')
    await this.managementSupport('projectDeletion', signal)

    return this.request(
      '/api/editor/projects/delete',
      deletedProjectSchema,
      jsonBody({ ...parsed.data, path }),
      signal,
    )
  }

  async listDeletedProjects(signal?: AbortSignal) {
    await this.managementSupport('projectRestoration', signal)

    return this.request('/api/editor/projects/trash', deletedProjectListSchema, undefined, signal)
  }

  async restoreProject(input: z.infer<typeof restoreProjectInputSchema>, signal?: AbortSignal) {
    const parsed = restoreProjectInputSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorApiError(
        'invalid_request',
        'Provide a trash ID, its revision and an optional unused destination',
      )
    await this.managementSupport('projectRestoration', signal)

    return this.request(
      '/api/editor/projects/restore',
      projectLocationSchema,
      jsonBody(parsed.data),
      signal,
    )
  }

  forProject(path: string): IEditorApi {
    const parsed = workspaceProjectPathSchema.safeParse(path)

    if (!parsed.success)
      throw new EditorApiError('invalid_request', 'Select a workspace-relative project folder')

    const selected = new EditorApiClient(
      { ...this.config, game: parsed.data },
      this.fetcher,
      this.shutdownSignal,
    )

    selected.workspace = this.workspace

    return selected
  }

  async capabilities(signal?: AbortSignal) {
    const data = await this.request(
      '/api/editor/capabilities',
      capabilitiesSchema,
      undefined,
      signal,
    )

    if (data.version !== 1)
      throw new EditorApiError('incompatible_api', 'This adapter requires editor API version 1')

    this.workspace = data.workspace ?? null

    return data
  }

  async listProjects(signal?: AbortSignal) {
    const available = await this.capabilities(signal)

    if (!available.features.projectDiscovery)
      throw new EditorApiError(
        'unsupported_discovery',
        'The connected editor does not advertise project discovery support',
      )

    return this.request('/api/editor/projects', projectListSchema, undefined, signal)
  }

  async exportGame(input: z.input<typeof exportGameInputSchema>, signal?: AbortSignal) {
    const { bytes, ...metadata } = await this.exportGameBytes(input, signal, maxExportBytes)

    return { ...metadata, dataBase64: bytes.toString('base64') }
  }
  async exportGameBytes(
    input: z.input<typeof exportGameInputSchema>,
    signal?: AbortSignal,
    limit = maxPlayableBytes,
  ) {
    const path = this.projectPath
    const parsed = exportGameInputSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorApiError(
        'invalid_request',
        'Use zip or html for format and 1 to 300000 for timeoutMs',
      )
    const available = await this.capabilities(signal)

    if (!available.features.gameExport)
      throw new EditorApiError(
        'unsupported_export',
        'The connected editor does not advertise game export support',
      )

    const html = parsed.data.format === 'html'

    if (html && !available.features.offlineExport)
      throw new EditorApiError(
        'unsupported_export',
        'This editor does not support offline HTML. Use the hosted ZIP or upgrade the editor.',
      )

    const body = jsonBody({
      path,
      ...(available.features.offlineExport && { maxBytes: limit }),
      ...(html && { format: 'html' }),
    })

    const expectedRevision = parsed.data.expectedRevision

    const check = async () => {
      if (!expectedRevision) return

      const page = await this.inspectPage(
        { section: 'scenes', keysOnly: true, limit: 1, expectedRevision },
        signal,
      )

      if (page.revision !== expectedRevision)
        throw new EditorApiError('revision_conflict', 'Refresh the saved project before exporting.')
    }

    await check()

    const result = await this.request('/api/exports', undefined, body, signal, {
      readResponse: (response) => readArchiveBytes(response, html ? 'html' : 'game', limit),
      timeoutMs: parsed.data.timeoutMs,
      readOnly: true,
    })

    await check()

    return result
  }

  async createProject(input: z.infer<typeof createProjectInputSchema>, signal?: AbortSignal) {
    const parsed = createProjectInputSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorApiError(
        'invalid_request',
        'Provide a new single-folder project path and a nonempty title',
        parsed.error.issues.map((issue) => ({
          code: 'invalid_request',
          file: '',
          path: issue.path.map((part) => (typeof part === 'number' ? part : String(part))),
          message: issue.message,
        })),
      )
    const available = await this.capabilities(signal)

    if (!available.features.projectCreation)
      throw new EditorApiError(
        'unsupported_creation',
        'The connected editor does not advertise project creation support',
      )

    return this.request('/api/editor/projects', projectViewSchema, jsonBody(parsed.data), signal)
  }

  inspectGame(signal?: AbortSignal) {
    return this.request(
      `/api/editor/project?${new URLSearchParams({ path: this.projectPath }).toString()}`,
      projectViewSchema,
      undefined,
      signal,
    )
  }

  async duplicateProject(input: z.infer<typeof duplicateProjectInputSchema>, signal?: AbortSignal) {
    const path = this.projectPath
    const parsed = duplicateProjectInputSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorApiError(
        'invalid_request',
        'Provide the source revision, a new folder name, and a title',
      )
    const available = await this.capabilities(signal)

    if (!available.features.projectDuplication)
      throw new EditorApiError(
        'unsupported_duplication',
        'The connected editor does not advertise project duplication support',
      )

    return this.request(
      '/api/editor/projects/duplicate',
      projectViewSchema,
      jsonBody({ ...parsed.data, path }),
      signal,
    )
  }

  inspectPage(input: ProjectPageInput, signal?: AbortSignal) {
    return this.request(
      '/api/editor/project/page',
      pageResultSchema,
      jsonBody({ path: this.projectPath, page: input }),
      signal,
      { readOnly: true },
    )
  }

  inspectScene(id: string, signal?: AbortSignal) {
    return this.request(
      `/api/editor/scene?${new URLSearchParams({ path: this.projectPath, id }).toString()}`,
      sceneViewSchema,
      undefined,
      signal,
    )
  }

  async previewEncounters(
    expectedRevision: string,
    commands: unknown[] | { previewId: string; offset: number; limit?: number | undefined },
    signal?: AbortSignal,
  ) {
    const request = Array.isArray(commands)
      ? previewChangesSchema.safeParse({ path: this.projectPath, expectedRevision, commands })
      : previewPageSchema.safeParse({ ...commands, path: this.projectPath, expectedRevision })

    if (!request.success)
      throw new EditorApiError(
        'invalid_request',
        'Invalid encounter changes',
        request.error.issues.map((i) => ({
          code: 'invalid_request',
          file: '',
          path: i.path.map((part) => (typeof part === 'number' ? part : String(part))),
          message: i.message,
        })),
      )

    if (!(await this.capabilities(signal)).features.encounterChanges)
      throw new EditorApiError(
        'unsupported_encounter_changes',
        'Update the editor server to preview encounter changes',
      )

    return this.request(
      '/api/editor/encounters/preview',
      encounterPreviewSchema,
      jsonBody(request.data),
      signal,
    )
  }

  async commitEncounters(expectedRevision: string, previewId: string, signal?: AbortSignal) {
    const request = commitChangesSchema.parse({
      path: this.projectPath,
      expectedRevision,
      previewId,
    })

    if (!(await this.capabilities(signal)).features.encounterChanges)
      throw new EditorApiError(
        'unsupported_encounter_changes',
        'Update the editor server to commit encounter changes',
      )

    return this.request(
      '/api/editor/encounters/commit',
      appliedChangeSchema,
      jsonBody(request),
      signal,
    )
  }

  async apply(expectedRevision: string, input: EditorCommand, signal?: AbortSignal) {
    const request = commandRequestSchema.safeParse({
      path: this.projectPath,
      expectedRevision,
      command: input,
    })

    if (!request.success) {
      throw new EditorApiError(
        'invalid_request',
        'Invalid editing request',
        request.error.issues.map((issue) => ({
          code: 'invalid_request',
          file: '',
          path: issue.path.map((part) => (typeof part === 'number' ? part : String(part))),
          message: issue.message,
        })),
      )
    }

    const { command } = request.data
    // Check every write so a restarted or upgraded server cannot silently change the contract.
    const capabilities = await this.capabilities(signal)

    if (!capabilities.commands.some((item) => item.type === command.type)) {
      throw new EditorApiError(
        'unsupported_command',
        'The connected editor does not support this command',
      )
    }

    return this.request('/api/editor/commands', appliedChangeSchema, jsonBody(request.data), signal)
  }

  async restore(expectedRevision: string, direction: 'undo' | 'redo', signal?: AbortSignal) {
    const path = this.projectPath
    const parsed = historyInputSchema.safeParse({ expectedRevision })

    if (!parsed.success || !['undo', 'redo'].includes(direction))
      throw new EditorApiError('invalid_request', 'Provide a revision and an undo/redo direction')
    const available = await this.capabilities(signal)

    if (!available.features.history)
      throw new EditorApiError(
        'unsupported_history',
        'The connected editor does not advertise undo/redo support',
      )

    return this.request(
      '/api/editor/history',
      projectViewSchema,
      jsonBody({ path, ...parsed.data, direction }),
      signal,
    )
  }

  async uploadAsset(input: z.infer<typeof assetUploadInputSchema>, signal?: AbortSignal) {
    const parsed = assetUploadInputSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorApiError(
        'invalid_request',
        'Provide a revision, image ID, format and canonical base64 image bytes',
        parsed.error.issues.map((issue) => ({
          code: 'invalid_request',
          file: '',
          path: issue.path.map((part) => (typeof part === 'number' ? part : String(part))),
          message: issue.message,
        })),
      )
    const { dataBase64, ...metadata } = parsed.data
    const bytes = Buffer.from(dataBase64, 'base64')
    const form = new FormData()
    form.set('metadata', JSON.stringify({ path: this.projectPath, ...metadata }))

    const mime = { svg: 'image/svg+xml', png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' }[
      metadata.format
    ]

    form.set(
      'file',
      new Blob([new Uint8Array(bytes)], { type: mime }),
      `${metadata.id}.${metadata.format}`,
    )
    const encoded = new Response(form)
    const body = await encoded.arrayBuffer()

    if (body.byteLength > maxUploadBytes)
      throw new EditorApiError(
        'request_too_large',
        'The complete multipart upload must fit within 10 MiB, including metadata',
        [],
        'not_applied',
        413,
      )
    const available = await this.capabilities(signal)

    if (!available.features.assetImport)
      throw new EditorApiError(
        'unsupported_import',
        'The connected editor does not advertise asset upload support',
      )

    return this.request(
      '/api/editor/assets/import',
      appliedChangeSchema,
      {
        body,
        headers: { 'Content-Type': encoded.headers.get('content-type')! },
      },
      signal,
    )
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T> | undefined,
    body?: RequestBody,
    requestSignal?: AbortSignal,
    options?: {
      readResponse?: (response: Response) => Promise<T>
      timeoutMs?: number
      readOnly: boolean
    },
  ): Promise<T> {
    const signals = [
      AbortSignal.timeout(options?.timeoutMs ?? this.config.timeoutMs),
      requestSignal,
      this.shutdownSignal,
    ].filter((signal): signal is AbortSignal => signal !== undefined)

    const signal = AbortSignal.any(signals)

    if (signal.aborted)
      throw new EditorApiError('cancelled', 'Request was cancelled before sending')
    const writing = body !== undefined && !options?.readOnly
    let sent = false

    try {
      const fetcher = this.fetcher
      sent = true

      const response = await fetcher(`${this.config.editorServerUrl}${path}`, {
        method: body ? 'POST' : 'GET',
        ...body,
        redirect: 'error',
        cache: 'no-store',
        signal,
      })

      if (response.ok && options?.readResponse) return await options.readResponse(response)

      let value: unknown

      try {
        value = await response.json()
      } catch (error) {
        if (signal.aborted) throw error
        throw new EditorApiError(
          'invalid_response',
          'Editor response was not valid JSON',
          [],
          writing ? 'unknown' : 'not_applied',
          response.status,
        )
      }

      if (!response.ok) {
        const error = apiErrorSchema.safeParse(value)

        if (!error.success)
          throw new EditorApiError(
            'invalid_response',
            'Editor error response was malformed',
            [],
            writing ? 'unknown' : 'not_applied',
            response.status,
          )

        const rejectionStatus =
          (response.status >= 400 && response.status < 500) || response.status === 503

        const outcome = rejectionStatus ? error.data.outcome : 'unknown'
        throw new EditorApiError(
          error.data.code,
          error.data.error,
          error.data.diagnostics,
          writing ? outcome : 'not_applied',
          response.status,
        )
      }

      const parsed = schema?.safeParse(value)

      if (!parsed?.success)
        throw new EditorApiError(
          'invalid_response',
          'Editor response did not match the expected API schema',
          [],
          writing ? 'unknown' : 'not_applied',
          response.status,
        )

      return parsed.data
    } catch (error) {
      if (error instanceof EditorApiError) throw error
      const cancelled = requestSignal?.aborted || this.shutdownSignal?.aborted
      throw new EditorApiError(
        cancelled ? 'cancelled' : signal.aborted ? 'timeout' : 'server_unavailable',
        cancelled
          ? 'Editor request was cancelled'
          : signal.aborted
            ? 'Editor request timed out'
            : `Could not reach the configured editor server at ${this.connection.endpoint}. Start it separately and check --editor-server-url.`,
        [],
        writing && sent ? 'unknown' : 'not_applied',
      )
    }
  }
}
