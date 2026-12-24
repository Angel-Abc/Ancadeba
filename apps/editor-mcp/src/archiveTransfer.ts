import { createHash, randomUUID } from 'node:crypto'
import { maxProjectArchiveBytes } from '@ancadeba/editor-core'
import type { IEditorApi } from './editorApiClient.js'
import { EditorApiError } from './editorApiError.js'
import { projectReceipt } from './inspection.js'
import {
  chunkBytes,
  maxExportBytes,
  maxPlayableBytes,
  type TransferRequest,
} from './operationSupport.js'

interface Transfer {
  transferId: string
  gamePath: string | null
  sha256: string
  fileName: string
  playableRevision?: string
  mimeType?: 'text/html' | 'application/zip'
  nextOffset: number
  archive:
    | { direction: 'import'; destination: string; bytes: Uint8Array<ArrayBuffer> }
    | { direction: 'export'; bytes: Buffer }
}

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const idleMs = 10 * 60 * 1000

// Concurrent HTTP clients share a process. Reserve before downloading or allocating.
let reservedBytes = 0

function receipt(state: Transfer) {
  const size = state.archive.bytes.length

  return {
    transferId: state.transferId,
    direction: state.archive.direction,
    fileName: state.fileName,
    ...(state.playableRevision && {
      playableRevision: state.playableRevision,
      mimeType: state.mimeType,
    }),
    size,
    sha256: state.sha256,
    chunkBytes,
    nextOffset: state.nextOffset,
    options: size <= maxExportBytes ? ['inline', 'chunked'] : ['chunked'],
    configuredGamePath: state.gamePath,
    gamePath: state.archive.direction === 'import' ? state.archive.destination : state.gamePath,
    status: 'pending',
  }
}

/** Exactly one revision-pinned download or unpublished upload per MCP connection. */
export class ArchiveTransfer {
  private active?: Transfer | undefined
  private busy = false
  private closed = false
  private timer?: NodeJS.Timeout
  private reserved = 0

  playable(
    gamePath: string,
    revision: string,
    format: 'html' | 'zip',
    pin: { transferId: string; sha256: string },
  ) {
    const t = this.active

    if (
      this.busy ||
      this.closed ||
      !t ||
      t.transferId !== pin.transferId ||
      t.gamePath !== gamePath ||
      t.playableRevision !== revision ||
      t.archive.direction !== 'export' ||
      t.sha256 !== pin.sha256 ||
      t.mimeType !== (format === 'html' ? 'text/html' : 'application/zip') ||
      digest(t.archive.bytes) !== t.sha256
    )
      throw new EditorApiError(
        'transfer_integrity',
        'Expected an open playable transfer for the selected revision, format and digest.',
      )

    return { bytes: t.archive.bytes, mimeType: t.mimeType }
  }
  private release() {
    clearTimeout(this.timer)
    this.active = undefined
    reservedBytes -= this.reserved
    this.reserved = 0
  }

  dispose() {
    this.closed = true

    if (!this.busy) this.release()
  }

  async run(
    request: TransferRequest,
    api: IEditorApi,
    gamePath: string | null,
    signal: AbortSignal,
  ) {
    if (this.closed || signal.aborted)
      throw new EditorApiError('cancelled', 'Transfer cancelled. Reconnect and begin again.')

    if (this.busy)
      throw new EditorApiError('transfer_busy', 'Wait for the pending request, then check status.')
    this.busy = true
    clearTimeout(this.timer)

    try {
      if (
        request.action === 'beginExport' ||
        request.action === 'beginPlayable' ||
        request.action === 'beginImport'
      ) {
        if (this.active)
          throw new EditorApiError(
            'transfer_busy',
            'Check status and finish or cancel the current transfer first.',
          )

        const size =
          request.action === 'beginPlayable'
            ? maxPlayableBytes
            : request.action === 'beginExport'
              ? maxProjectArchiveBytes
              : request.size

        if (reservedBytes + size > 2 * maxProjectArchiveBytes)
          throw new EditorApiError(
            'transfer_busy',
            'Archive capacity is in use. Finish another transfer or try again later.',
          )
        this.reserved = size
        reservedBytes += size
        const base = { transferId: randomUUID(), gamePath, nextOffset: 0 }

        if (request.action === 'beginPlayable') {
          if (gamePath === null) throw EditorApiError.projectNotSelected()

          if (!api.exportGameBytes)
            throw new EditorApiError('unsupported_export', 'Chunked game export unavailable.')
          const { action: _action, ...input } = request
          const { fileName, bytes, mimeType } = await api.exportGameBytes(input, signal)

          if (bytes.length > maxPlayableBytes)
            throw new EditorApiError(
              'export_too_large',
              'Playable is too large for chunked delivery.',
            )
          reservedBytes -= this.reserved - bytes.length
          this.reserved = bytes.length
          this.active = {
            ...base,
            fileName,
            mimeType,
            playableRevision: input.expectedRevision,
            sha256: digest(bytes),
            archive: { direction: 'export', bytes },
          }
        } else if (request.action === 'beginExport') {
          if (gamePath === null) throw EditorApiError.projectNotSelected()

          if (!api.exportProjectBytes)
            throw new EditorApiError('unsupported_project_export', 'Project export is unavailable')

          const { fileName, bytes } = await api.exportProjectBytes(
            { expectedRevision: request.expectedRevision, timeoutMs: request.timeoutMs },
            signal,
          )

          reservedBytes -= this.reserved - bytes.length
          this.reserved = bytes.length
          this.active = {
            ...base,
            fileName,
            sha256: digest(bytes),
            archive: { direction: 'export', bytes },
          }
        } else {
          if (!api.importProjectBytes || !(await api.capabilities(signal)).features.projectImport)
            throw new EditorApiError('unsupported_project_import', 'Project import is unavailable')
          this.active = {
            ...base,
            sha256: request.sha256,
            fileName: request.destination + '.zip',
            archive: {
              direction: 'import',
              destination: request.destination,
              bytes: new Uint8Array(request.size),
            },
          }
        }

        return receipt(this.active)
      }

      const state = this.active

      if (!state || (request.transferId !== undefined && request.transferId !== state.transferId))
        throw new EditorApiError(
          'transfer_missing',
          'Unknown or expired transfer. Check status on the original connection or begin again.',
        )
      const { archive } = state

      if (request.action === 'cancel') {
        this.release()

        return { ...receipt(state), status: 'cancelled' }
      }

      if (request.action === 'status') return receipt(state)

      if (state.gamePath !== gamePath)
        throw new EditorApiError(
          'transfer_scope',
          'Selection changed. Restore the original selection or cancel and begin again.',
        )

      if (request.action === 'read') {
        if (
          archive.direction !== 'export' ||
          request.offset > state.nextOffset ||
          request.offset >= archive.bytes.length
        )
          throw new EditorApiError(
            'transfer_offset',
            'Read an export at nextOffset or repeat an earlier offset.',
          )
        const data = archive.bytes.subarray(request.offset, request.offset + chunkBytes)
        state.nextOffset = Math.max(state.nextOffset, request.offset + data.length)

        return {
          ...receipt(state),
          offset: request.offset,
          partSha256: digest(data),
          dataBase64: data.toString('base64'),
        }
      }

      if (request.action === 'append') {
        const data = Buffer.from(request.dataBase64, 'base64')

        if (
          archive.direction !== 'import' ||
          request.offset !== state.nextOffset ||
          data.length > archive.bytes.length - state.nextOffset
        )
          throw new EditorApiError(
            'transfer_offset',
            'Check status and append only the remaining import bytes starting at nextOffset.',
          )
        archive.bytes.set(data, request.offset)
        state.nextOffset += data.length

        return receipt(state)
      }

      if (state.nextOffset !== archive.bytes.length)
        throw new EditorApiError(
          'transfer_incomplete',
          'Resume at byte ' + state.nextOffset + ' before finishing.',
        )

      if (
        request.size !== archive.bytes.length ||
        request.sha256 !== state.sha256 ||
        digest(archive.bytes) !== request.sha256
      ) {
        this.release()
        throw new EditorApiError(
          'transfer_integrity',
          'Archive size or SHA-256 mismatch. Begin again with the original ZIP.',
        )
      }

      const result = { ...receipt(state), status: 'complete' }

      // Never replay a possibly published import after a lost response.
      try {
        if (archive.direction === 'export') return result

        if (!api.importProjectBytes)
          throw new EditorApiError('unsupported_project_import', 'Project import is unavailable')

        return {
          ...result,
          ...projectReceipt(
            await api.importProjectBytes(archive.destination, archive.bytes, signal),
          ),
        }
      } finally {
        this.release()
      }
    } finally {
      this.busy = false

      if (this.closed || !this.active) this.release()
      else this.timer = setTimeout(() => this.release(), idleMs).unref()
    }
  }
}
