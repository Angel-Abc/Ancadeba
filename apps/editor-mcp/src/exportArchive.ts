import { EditorApiError } from './editorApiError.js'
import { maxExportBytes } from './operationSupport.js'

export interface ExportArchive {
  fileName: string
  mimeType: 'application/zip' | 'text/html'
  size: number
  dataBase64: string
}

export async function readExportArchive(
  response: Response,
  kind: 'game' | 'project' | 'html' = 'game',
): Promise<ExportArchive> {
  const { bytes, ...metadata } = await readArchiveBytes(response, kind, maxExportBytes)

  return { ...metadata, dataBase64: bytes.toString('base64') }
}

export async function readArchiveBytes(
  response: Response,
  kind: 'game' | 'project' | 'html',
  limit: number,
) {
  const fail = (code: string, message: string) =>
    new EditorApiError(code, message, [], 'not_applied', response.status)

  const html = kind === 'html'
  const type: ExportArchive['mimeType'] = html ? 'text/html' : 'application/zip'
  const label = html ? 'offline HTML' : kind + ' ZIP'

  const tooLarge = () =>
    fail(
      'export_too_large',
      `The ${label} exceeds the MCP export limit of ${limit / (1024 * 1024)} MiB. ${kind === 'project' && limit === maxExportBytes ? 'Use ancadeba_archive_transfer or download in the editor.' : 'Download locally in the editor or CLI.'}${html ? ' You can also try the hosted ZIP.' : ''}`,
    )

  if (response.headers.get('content-type')?.split(';')[0]?.trim() !== type) {
    await response.body?.cancel()
    throw fail('invalid_response', `The editor did not return a ${label}`)
  }

  const declaredLength = response.headers.get('content-length')
  const length = declaredLength === null ? undefined : Number(declaredLength)

  if (length !== undefined && (!Number.isSafeInteger(length) || length < 1)) {
    await response.body?.cancel()
    throw fail('invalid_response', 'The editor returned an invalid export length')
  }

  if (length !== undefined && length > limit) {
    await response.body?.cancel()
    throw tooLarge()
  }

  const reader = response.body?.getReader()

  if (!reader) throw fail('invalid_response', 'The editor returned an empty export')
  const chunks: Uint8Array[] = []
  let size = 0

  try {
    while (true) {
      const { value, done } = await reader.read()

      if (done) break
      size += value.byteLength

      if (size > limit) throw tooLarge()
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }

  const bytes = Buffer.concat(chunks, size)

  const valid = html
    ? bytes.subarray(0, 15).toString() === '<!doctype html>' &&
      bytes.includes('id="ancadeba-game"') &&
      bytes.subarray(-32).toString().trimEnd().endsWith('</html>')
    : size >= 4 && bytes.readUInt32LE(0) === 0x04034b50

  if (!valid || (length !== undefined && size !== length))
    throw fail('invalid_response', `The editor returned an incomplete or invalid ${label}`)

  const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1]
  const safe = html ? /^[a-zA-Z0-9_-]+\.html$/ : /^[a-zA-Z0-9_-]+\.zip$/
  const fileName = name && safe.test(name) ? name : html ? 'game.html' : `${kind}.zip`

  return { fileName, mimeType: type, size, bytes }
}
