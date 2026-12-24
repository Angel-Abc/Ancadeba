import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { type JourneyPackage, canonical, checkManifest, journeyPackage } from './journey-wire.js'
import { EditorApiError } from './editorApiError.js'

const sha = z.string().regex(/^[0-9a-f]{64}$/)
const maxBytes = 96 * 1024 * 1024
const align = 160 * 1024

const source = z.strictObject({
  transfer: z.uuid(),
  edition: z.uuid(),
  sha256: sha,
  digest: sha,
  bytes: z.int().min(1).max(maxBytes),
  expires: z.int().positive(),
  partSize: z.literal(align),
})

const binding = { stage: z.uuid(), transfer: z.uuid(), sha256: sha }

export const stageCampaignInput = z.strictObject({
  request: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('begin'), source }),
    z.strictObject({ action: z.literal('status'), ...binding }),
    z.strictObject({
      action: z.literal('part'),
      ...binding,
      offset: z.int().nonnegative(),
      partSha256: sha,
      dataBase64: z
        .string()
        .min(4)
        .max(4 * Math.ceil(align / 3)),
    }),
    z.strictObject({ action: z.literal('verify'), ...binding }),
    z.strictObject({ action: z.literal('discard'), ...binding }),
  ]),
})

export const stageCampaignResult = z.strictObject({
  ...binding,
  edition: z.uuid(),
  digest: sha,
  bytes: z.int(),
  nextOffset: z.int(),
  expires: z.int(),
  status: z.enum(['pending', 'verified', 'discarded']),
})

type Source = z.infer<typeof source>

type Request = z.infer<typeof stageCampaignInput>['request']

type Transfer = {
  source: Source
  stage: string
  data: Buffer
  offset: number
  payload?: JourneyPackage
}

const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')

function fail(reason: string): never {
  throw new EditorApiError('campaign_transfer', reason)
}

export function verifyPackage(bytes: Buffer, receipt: Source) {
  if (bytes.length !== receipt.bytes || bytes.length > maxBytes || hash(bytes) !== receipt.sha256)
    fail('Package checks failed.')
  let payload: JourneyPackage

  try {
    payload = journeyPackage.parse(JSON.parse(bytes.toString('utf8')))
  } catch {
    fail('Invalid Journey 2 package.')
  }

  const { manifest, digest, files } = payload

  if (
    manifest.edition !== receipt.edition ||
    digest !== receipt.digest ||
    hash(canonical(manifest)) !== digest ||
    !Buffer.from(canonical(payload)).equals(bytes) ||
    checkManifest(manifest).length
  )
    fail('Manifest, revision or dependency mismatch.')
  const images = new Map(manifest.panels.map((p) => [p.display.sha256, p.display]))

  if (files.length !== images.size) fail('Unexpected file count.')

  for (const file of files) {
    const key = file.path.slice(6)
    const image = images.get(key)
    const b = Buffer.from(file.data, 'base64')

    if (!image || b.length !== image.bytes || hash(b) !== key || b.toString('base64') !== file.data)
      fail('Unexpected or damaged display file.')
    const png = image.mime === 'image/png'

    if (
      png
        ? b.length < 33 ||
          b.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
          b.readUInt32BE(16) !== image.width ||
          b.readUInt32BE(20) !== image.height
        : b.length < 31 ||
          b.toString('ascii', 0, 4) !== 'RIFF' ||
          b.toString('ascii', 8, 16) !== 'WEBPVP8 ' ||
          b.readUInt32LE(4) !== b.length - 8 ||
          (b.readUInt16LE(26) & 16383) !== image.width ||
          (b.readUInt16LE(28) & 16383) !== image.height
    )
      fail('Invalid image header.')
    images.delete(key)
  }

  return payload
}

let reserved = 0

/** Unpublished, connection-scoped staging. Never writes a project or changes the selection. */
export class CampaignStage {
  private active: Transfer | undefined
  private expiry: NodeJS.Timeout | undefined
  private closed = false
  private readonly now: () => number
  constructor(now: () => number = Date.now) {
    this.now = now
  }
  private release() {
    if (this.active) reserved -= this.active.source.bytes
    this.active = undefined
    clearTimeout(this.expiry)
  }
  dispose() {
    this.closed = true
    this.release()
  }
  private current() {
    if (this.closed) fail('Connection closed.')

    if (this.active && this.active.source.expires <= this.now()) this.release()

    return this.active
  }
  verified(stage: string, digest: string) {
    const t = this.current()

    if (!t?.payload || t.stage !== stage || t.source.digest !== digest)
      fail('Refresh the verified campaign.')

    return t.payload
  }
  run(q: Request) {
    let t = this.current()

    if (q.action === 'begin') {
      const s = q.source
      const ttl = s.expires - this.now()

      if (ttl <= 0 || ttl > 600000) fail('Expired or invalid receipt. Obtain a fresh export.')

      if (t && canonical(t.source) !== canonical(s))
        fail('Discard the previous stage before replacing it.')

      if (!t) {
        if (reserved + s.bytes > 2 * maxBytes) fail('Temporary transfer capacity exhausted.')
        t = { source: s, data: Buffer.alloc(s.bytes), offset: 0, stage: randomUUID() }
        reserved += s.bytes
        this.active = t
        this.expiry = setTimeout(() => this.release(), ttl)
        this.expiry.unref()
      }
    } else if (
      !t ||
      q.stage !== t.stage ||
      q.transfer !== t.source.transfer ||
      q.sha256 !== t.source.sha256
    )
      fail('No matching stage on this connection. Begin again.')
    const { source: s } = t

    if (q.action === 'part') {
      const b = Buffer.from(q.dataBase64, 'base64')

      if (
        q.offset % align ||
        q.offset > t.offset ||
        b.length !== Math.min(align, s.bytes - q.offset) ||
        b.toString('base64') !== q.dataBase64 ||
        hash(b) !== q.partSha256
      )
        fail('Invalid part, digest or offset. Recheck status.')

      if (q.offset === t.offset) {
        b.copy(t.data, q.offset)
        t.offset += b.length
      } else if (!t.data.subarray(q.offset, q.offset + b.length).equals(b))
        fail('Retry conflicts with the confirmed part.')
    }

    if (q.action === 'verify' && !t.payload) {
      if (t.offset !== s.bytes) fail('Transfer incomplete. Resume from nextOffset.')
      t.payload = verifyPackage(t.data, s)
    }

    if (q.action === 'discard') this.release()

    return {
      stage: t.stage,
      transfer: s.transfer,
      edition: s.edition,
      sha256: s.sha256,
      digest: s.digest,
      bytes: s.bytes,
      expires: s.expires,
      nextOffset: t.offset,
      status: q.action === 'discard' ? 'discarded' : t.payload ? 'verified' : 'pending',
    }
  }
}
