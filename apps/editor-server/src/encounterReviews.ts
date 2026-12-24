import { simulateEncounter } from '@ancadeba/game-runtime'
import { randomUUID } from 'node:crypto'
import {
  previewChangesSchema,
  previewPageSchema,
  commitChangesSchema,
  previewEncounterChanges,
  EditorError,
  type PreviewChanges,
  type EncounterPreview,
} from '@ancadeba/editor-core'
import type { EditorProjectRepository } from './editorProjectRepository.js'
import type { EditorHistory } from './editorHistory.js'
import { encodeProjectDocument } from './projectDocumentEncoding.js'
import { sameBytes } from './historyFiles.js'

interface Review {
  request: PreviewChanges
  expires: number
  bytes: number
}

export class EncounterReviews {
  private readonly reviews = new Map<string, Review>()

  constructor(
    private readonly repository: EditorProjectRepository,
    private readonly history: EditorHistory,
  ) {}

  private async prepare(request: PreviewChanges, offset = 0, limit = 100) {
    const { path, expectedRevision, commands } = request
    const current = await this.repository.load(path)

    if (current.revision !== expectedRevision)
      throw new EditorError(409, 'revision_conflict', 'Project changed. Reload and preview again.')
    const { preview, documents, graph } = previewEncounterChanges(current, commands, offset, limit)

    // Preview work stays bounded. Leave state-space proofs to explicit simulation requests.
    if (graph && !preview.diagnostics.length) {
      let budget = 1000

      for (const id of preview.scenarios) {
        const scenario = graph.source.scenarios?.[id]

        if (
          !scenario ||
          scenario.proof ||
          scenario.steps.length > budget ||
          preview.checks.length >= 64
        )
          continue
        budget -= scenario.steps.length
        const run = simulateEncounter(graph.setups.get(scenario.instance)!, scenario, graph.setups)
        preview.checks.push({
          id,
          status: run.summary.status,
          messages: run.diagnostics
            .filter((d) => d.severity === 'error' || d.code === 'conflicting_outcomes')
            .slice(0, 3)
            .map((d) => d.code + ' · ' + d.path.join('.') + ' · ' + d.message),
        })
      }
    }

    if (
      !this.repository.capabilities.encounterChanges ||
      !this.repository.publishEncounterFiles ||
      !this.repository.readHistoryFiles
    )
      throw new EditorError(
        503,
        'unsupported_encounter_changes',
        'Coordinated changes are unavailable',
      )
    const files = preview.changedFiles
    const before = await this.repository.readHistoryFiles(path, files)
    const after: Record<string, Uint8Array> = {}
    let size = 0

    if (!preview.diagnostics.length)
      for (const file of files) {
        const text = current.sourceTexts?.[file]

        if (text === undefined && before[file] !== undefined) {
          preview.diagnostics.push({
            code: 'definition_exists',
            file,
            path: [],
            message: 'A file outside the manifest already exists here',
          })
          break
        }

        if (!sameBytes(before[file], text == null ? undefined : Buffer.from(text)))
          throw new EditorError(409, 'revision_conflict', 'Source changed during preview')
        after[file] = await encodeProjectDocument(file, documents[file])
        size += (before[file]?.byteLength ?? 0) + after[file].byteLength
      }

    if (!this.history.fits(size))
      preview.diagnostics.push({
        code: 'history_capacity',
        file: '',
        path: [],
        message: 'This change exceeds the undo history capacity',
      })

    return { preview, before, after }
  }

  async preview(input: unknown): Promise<EncounterPreview> {
    if (input && typeof input === 'object' && 'previewId' in input) {
      const parsedPage = previewPageSchema.safeParse(input)

      if (!parsedPage.success)
        throw new EditorError(
          400,
          'invalid_request',
          'Use a preview ID, revision, offset and a limit from 1 to 100',
        )
      const { previewId, expectedRevision, offset, limit } = parsedPage.data

      const path =
        (await this.repository.resolvePath?.(parsedPage.data.path)) ?? parsedPage.data.path

      const prior = this.reviews.get(previewId)

      if (
        !prior ||
        prior.expires <= Date.now() ||
        prior.request.path !== path ||
        prior.request.expectedRevision !== expectedRevision
      )
        throw new EditorError(
          409,
          'invalid_preview',
          'Reload the project and create a fresh preview.',
        )
      // Recompute only from the pinned input. Reading never refreshes or consumes the commit token.
      const { preview } = await this.prepare(prior.request, offset, limit)

      if (offset > preview.changeCount)
        throw new EditorError(400, 'invalid_request', 'Offset exceeds change count')

      return { ...preview, previewId }
    }

    const parsed = previewChangesSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorError(
        400,
        'invalid_request',
        'Invalid encounter changes',
        parsed.error.issues.map((issue) => ({
          code: 'invalid_request',
          file: '',
          path: issue.path.map((key) => (typeof key === 'number' ? key : String(key))),
          message: issue.message,
        })),
      )
    const request = parsed.data
    request.path = (await this.repository.resolvePath?.(request.path)) ?? request.path
    const { preview } = await this.prepare(request)

    if (!preview.changedFiles.length || preview.diagnostics.length) return preview
    const now = Date.now()
    const bytes = Buffer.byteLength(JSON.stringify(request))
    let used = bytes

    for (const [id, review] of this.reviews) {
      if (review.expires <= now) this.reviews.delete(id)
      else used += review.bytes
    }

    for (const [id, review] of this.reviews) {
      if (this.reviews.size < 32 && used <= 32 * 1024 * 1024) break
      this.reviews.delete(id)
      used -= review.bytes
    }

    const previewId = randomUUID()
    this.reviews.set(previewId, { request, expires: now + 10 * 60 * 1000, bytes })

    return { ...preview, previewId }
  }

  async commit(input: unknown) {
    const parsed = commitChangesSchema.safeParse(input)

    if (!parsed.success)
      throw new EditorError(400, 'invalid_request', 'Supply the reviewed revision and preview ID')
    const { previewId, expectedRevision } = parsed.data
    const path = (await this.repository.resolvePath?.(parsed.data.path)) ?? parsed.data.path
    const review = this.reviews.get(previewId)

    if (
      !review ||
      review.expires <= Date.now() ||
      review.request.path !== path ||
      review.request.expectedRevision !== expectedRevision
    )
      throw new EditorError(
        409,
        'invalid_preview',
        'Preview is unavailable for this project and revision. Preview again.',
      )
    this.reviews.delete(previewId)
    const { preview, before, after } = await this.prepare(review.request)

    if (preview.diagnostics.length || !preview.changedFiles.length)
      throw new EditorError(
        422,
        'invalid_project',
        'Cannot publish encounter changes',
        preview.diagnostics,
      )
    const changedFiles = preview.changedFiles
    const files = changedFiles.map((file) => ({ file, before: before[file], after: after[file] }))
    const saved = await this.repository.publishEncounterFiles!(path, files, expectedRevision)

    const summary =
      'Encounter changes · ' +
      changedFiles.length +
      ' files · ' +
      preview.affected.length +
      ' instances'

    this.history.record(path, expectedRevision, saved.revision, summary, before, after, true)

    return { path, saved, summary, changedFiles }
  }
}
