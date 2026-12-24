import { describe, it, expect } from 'vite-plus/test'
import { maxProjectArchiveBytes } from '@ancadeba/editor-core'
import { readArchiveBytes } from '../apps/editor-mcp/src/exportArchive.js'
import {
  maxExportBytes,
  maxPlayableBytes,
  archiveTransferInputSchema,
} from '../apps/editor-mcp/src/operationSupport.js'

describe('Separate project, inline and playable byte ceilings', () => {
  it('bounds editable imports before reservation', () => {
    const accepts = (size: number) =>
      archiveTransferInputSchema.safeParse({
        transfer: { action: 'beginImport', size, sha256: '5'.repeat(64), destination: 'unused' },
      }).success

    const n = maxProjectArchiveBytes
    expect([n - 1, n, n + 1].map(accepts)).toEqual([true, true, false])
  })

  for (const [kind, limit] of [
    ['project', maxProjectArchiveBytes],
    ['html', maxExportBytes],
    ['game', maxExportBytes],
    ['html', maxPlayableBytes],
    ['game', maxPlayableBytes],
  ] as const) {
    it('handles ' + kind + ' sizes below, at and above ' + limit, async () => {
      const load = (length: number) => {
        const bytes = new Uint8Array(length)

        if (kind === 'html') {
          bytes.set(Buffer.from('<!doctype html><div id="ancadeba-game"></div>'))
          bytes.set(Buffer.from('</html>'), length - 7)
        } else bytes.set([0x50, 0x4b, 3, 4])

        const response = new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes)
              controller.close()
            },
          }),
          { headers: { 'content-type': kind === 'html' ? 'text/html' : 'application/zip' } },
        )

        return readArchiveBytes(response, kind, limit)
      }

      for (const size of [limit - 1, limit]) expect((await load(size)).size).toBe(size)
      await expect(load(limit + 1)).rejects.toMatchObject({ code: 'export_too_large' })
    })
  }
})
