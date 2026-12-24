import { z } from 'zod'
import { mechanicSchema } from './journey-rules.js'
import { reachJourney } from './journey-reach.js'

const id = z.uuid().regex(/^[0-9a-f-]+$/)
const sha = z.string().regex(/^[0-9a-f]{64}$/)
const key = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/)
const side = z.int().min(1).max(8192)
const pin = z.strictObject({ id, revision: id, definition: id.optional() })
const label = z.string().min(1).max(240)

const image = z.strictObject({
  sha256: sha,
  mime: z.enum(['image/png', 'image/webp']),
  width: side,
  height: side,
  bytes: z.int().min(1).max(6291456),
})

const panel = z.strictObject({
  key,
  role: key,
  alt: label,
  x: z.int().nonnegative(),
  y: z.int().nonnegative(),
  width: side,
  height: side,
})

const manifest = z.strictObject({
  format: z.literal('otherwhere-rpg'),
  version: z.literal(2),
  schema: z.literal('2.1.0'),
  profile: z.strictObject({ name: z.literal('journey'), version: z.literal(2) }),
  requires: z.strictObject({
    travel: z.literal(2),
    effects: z.literal(2),
    encounter: z.literal(2),
    panels: z.literal(2),
  }),
  archive: id,
  edition: id,
  game: id,
  pins: z.array(pin).min(1).max(2000),
  labels: z
    .array(z.strictObject({ id, title: label }))
    .min(1)
    .max(256),
  rules: mechanicSchema,
  panels: z.array(z.strictObject({ id, revisionId: id, panel, display: image })).max(256),
})

export const journeyPackage = z.strictObject({
  manifest,
  digest: sha,
  files: z
    .array(
      z.strictObject({
        path: z.string().regex(/^media\/[a-f0-9]{64}$/),
        data: z.string().min(4).max(8388608),
      }),
    )
    .max(256),
})

export type JourneyManifest = z.infer<typeof manifest>

export type JourneyPackage = z.infer<typeof journeyPackage>

export function canonical(value: unknown) {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
}

export function checkManifest(m: JourneyManifest) {
  const issues = reachJourney(m.rules).issues
  const pins = new Map(m.pins.map((r) => [r.id, r]))
  const labels = new Map(m.labels.map((l) => [l.id, l.title]))
  const ids = new Map(m.rules.sources.map((s) => [s.key, s.id]))

  if (
    pins.size !== m.pins.length ||
    new Set(m.pins.map((p) => p.revision)).size !== pins.size ||
    !pins.has(m.edition)
  )
    issues.push('Missing entry pin or duplicate selection')

  for (const p of m.pins)
    if (p.definition && (!pins.has(p.definition) || p.definition === p.id))
      issues.push('Missing definition for ' + p.id)

  if (labels.size !== m.labels.length || labels.size !== ids.size)
    issues.push('Unexpected or duplicate titles')

  for (const id of ids.values())
    if (!pins.has(id) || !labels.has(id)) issues.push('Missing selected source ' + id)
  const expected = new Map(m.rules.panels.map((p) => [ids.get(p.sheet) + '/' + p.key, p.role]))

  if (expected.size !== m.panels.length) issues.push('Incomplete panel selection')

  for (const { id, revisionId, panel: p, display: d } of m.panels) {
    const k = id + '/' + p.key

    if (
      pins.get(id)?.revision !== revisionId ||
      expected.get(k) !== p.role ||
      p.x + p.width > d.width ||
      p.y + p.height > d.height ||
      d.width * d.height > 16000000
    )
      issues.push('Invalid approved panel ' + k)
    expected.delete(k)
  }

  return issues
}
