import { describe, it, expect } from 'vite-plus/test'
import { randomUUID, createHash } from 'node:crypto'
import { CampaignStage, stageCampaignInput } from '../apps/editor-mcp/src/campaignStage.js'

const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')

describe('Unpublished Journey 2 staging', () => {
  it('isolates connections, verifies retries and expires abandoned transfers', () => {
    let now = 1000
    const a = new CampaignStage(() => now)
    const b = new CampaignStage(() => now)

    try {
      const bytes = Buffer.from('untrusted')

      const source = {
        transfer: randomUUID(),
        edition: randomUUID(),
        expires: 1100,
        sha256: hash(bytes),
        digest: hash(bytes),
        bytes: bytes.length,
        partSize: 163840 as const,
      }

      const begin = { action: 'begin' as const, source }
      const started = a.run(begin)
      expect(a.run(begin)).toEqual(started)
      const binding = { stage: started.stage, transfer: source.transfer, sha256: source.sha256 }
      const status = { action: 'status' as const, ...binding }
      expect(() => b.run(status)).toThrow()
      expect(() => a.run({ ...status, action: 'verify' })).toThrow()

      const part = {
        ...binding,
        action: 'part' as const,
        offset: 0,
        partSha256: hash(bytes),
        dataBase64: bytes.toString('base64'),
      }

      expect(() => a.run({ ...part, offset: 1 })).toThrow()
      expect(() => a.run({ ...part, dataBase64: 'AAAA' })).toThrow()
      expect(a.run(status)).toEqual(started)
      const received = a.run(part)
      expect(received.nextOffset).toBe(bytes.length)
      expect(a.run(part)).toEqual(received)
      expect(() => a.run({ ...binding, action: 'verify' })).toThrow(/Invalid Journey/)
      expect(() => a.verified(started.stage, source.digest)).toThrow()
      now = source.expires
      expect(() => a.run(status)).toThrow()
      expect(() => a.run(begin)).toThrow()
    } finally {
      a.dispose()
      b.dispose()
    }
  })
  it('bounds allocations before reserving staging memory', () => {
    const source = {
      transfer: randomUUID(),
      edition: randomUUID(),
      expires: Date.now() + 1000,
      sha256: '0'.repeat(64),
      digest: '0'.repeat(64),
      partSize: 163840,
    }

    const allowed = (bytes: number) =>
      stageCampaignInput.safeParse({ request: { action: 'begin', source: { ...source, bytes } } })
        .success

    const limit = 96 * 1024 * 1024
    expect([0, limit - 1, limit, limit + 1].map(allowed)).toEqual([false, true, true, false])
  })
})
