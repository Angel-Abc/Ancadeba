import { createHash } from 'node:crypto'
import { inspectCampaign, type EditionPins, type Campaign } from './campaignContract.js'

function ordered(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(ordered).join(',') + ']'

  if (value === null || typeof value !== 'object') return JSON.stringify(value)

  const pairs = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

  return '{' + pairs.map(([key, item]) => JSON.stringify(key) + ':' + ordered(item)).join(',') + '}'
}

export function campaignDigest(manifest: Campaign) {
  const fields = Object.entries(manifest).filter(([key]) => key !== 'digest')

  return createHash('sha256')
    .update(ordered(Object.fromEntries(fields)))
    .digest('hex')
}

// Supply pins from the separately verified transfer receipt, never from input.
export function validateCampaign(
  input: unknown,
  pins: EditionPins,
  media: ReadonlyMap<string, Uint8Array>,
) {
  const { campaign, issues } = inspectCampaign(input, pins)

  if (!campaign) return { issues }

  if (campaign.digest !== campaignDigest(campaign)) {
    issues.push({
      id: pins.edition,
      field: 'digest',
      reason: 'Manifest does not match the edition digest',
    })
  }

  const expected = new Set<string>()

  for (const { id, data } of campaign.records) {
    if (data.kind !== 'panel') continue

    const bytes = media.get(data.sha256)

    expected.add(data.sha256)

    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== data.sha256) {
      issues.push({ id, field: 'data.sha256', reason: 'Missing or invalid media' })
    } else if (bytes.byteLength !== data.bytes) {
      issues.push({ id, field: 'data.bytes', reason: 'Incorrect file size' })
    }
  }

  for (const key of media.keys()) {
    if (!expected.has(key))
      issues.push({ id: pins.edition, field: 'media', reason: 'Unlisted file' })
  }

  return issues.length ? { issues } : { campaign, issues }
}
