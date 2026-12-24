// otherwhere-rpg 2.0.0, journey profile 1. Portable structural and reference contract.
import { z } from 'zod'

export const journeyFeatures = { travel: 1, encounter: 1, effects: 1, panels: 1 }
const uid = z.uuid().regex(/^[0-9a-f-]+$/)
const key = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/)

const label = z
  .string()
  .min(1)
  .max(200)
  .refine((t) => Boolean(t.trim()))

const value = z.int().min(-1000000).max(1000000)
const positive = z.int().min(1).max(1000000)
const sha = z.string().regex(/^[a-f0-9]{64}$/)
const test = z.strictObject({ target: key, op: z.enum(['eq', 'lt', 'gte']), value })

// Disjunction of conjunctions. No unbounded expression tree or executable operator.
const condition = z.array(z.array(test).min(1).max(8)).min(1).max(8)

const effect = z.discriminatedUnion('op', [
  z.strictObject({ op: z.enum(['set', 'add']), target: key, value }),
  z.strictObject({ op: z.literal('grant'), item: uid }),
  z.strictObject({ op: z.literal('show'), text: label }),
])

const actions = z.array(effect).min(1).max(32)
const branch = z.strictObject({ key, label, effects: actions })
const slot = z.strictObject({ key, foe: uid })
const kind = z.enum(['start', 'place', 'crossing', 'foe', 'fight', 'vote', 'item', 'panel'])

const data = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('definition'), role: kind }),
  z.strictObject({
    kind: z.literal('start'),
    at: uid,
    state: z
      .array(z.strictObject({ key, initial: value }))
      .min(1)
      .max(128),
  }),
  z.strictObject({ kind: z.literal('place'), title: label }),
  z.strictObject({
    kind: z.literal('crossing'),
    from: uid,
    to: uid,
    direction: z.enum(['both', 'forward']),
    cost: positive,
    gate: condition,
    blocked: label,
  }),
  z.strictObject({ kind: z.literal('foe'), title: label, health: positive }),
  z.strictObject({
    kind: z.literal('fight'),
    at: uid,
    slots: z.array(slot).min(1).max(8),
    work: value.min(0),
    win: actions,
  }),
  z.strictObject({
    kind: z.literal('vote'),
    at: uid,
    when: condition,
    choices: z.array(branch).min(2).max(8),
  }),
  z.strictObject({ kind: z.literal('item'), title: label, unique: z.boolean() }),
  z.strictObject({
    kind: z.literal('panel'),
    at: uid,
    alt: label,
    sha256: sha,
    bytes: z.int().min(1).max(16777216),
    mime: z.enum(['image/png', 'image/webp', 'image/jpeg']),
  }),
])

const record = z.strictObject({
  id: uid,
  revision: uid,
  definition: uid.nullable(),
  select: z.array(key).min(1).max(32),
  data,
})

export const campaignSchema = z.strictObject({
  format: z.literal('otherwhere-rpg'),
  version: z.literal(2),
  schema: z.literal('2.0.0'),
  profile: z.strictObject({ name: z.literal('journey'), version: z.literal(1) }),
  requires: z.record(key, positive),
  archive: uid,
  game: uid,
  edition: uid,
  records: z.array(record).min(1).max(2000),
  digest: sha,
})

export type Campaign = z.infer<typeof campaignSchema>

export type CampaignProblem = { id: string; field: string; reason: string }

export type EditionPins = Pick<Campaign, 'archive' | 'game' | 'edition'> & {
  approved: ReadonlyMap<string, string>
}

export function inspectCampaign(
  input: unknown,
  pins: EditionPins,
  features: Readonly<Record<string, number>> = journeyFeatures,
) {
  const issues: CampaignProblem[] = []

  function issue(id: string, field: string, reason: string) {
    issues.push({ id, field, reason })
  }

  const parsed = campaignSchema.safeParse(input)

  if (!parsed.success) {
    const source = z.looseObject({ records: z.array(z.unknown()) }).safeParse(input)

    for (const e of parsed.error.issues) {
      const row = e.path[0] === 'records' && typeof e.path[1] === 'number' ? e.path[1] : undefined
      const origin = row === undefined || !source.success ? undefined : source.data.records[row]
      const id = z.looseObject({ id: uid }).safeParse(origin)
      const path = e.path.slice(row === undefined ? 0 : 2)

      for (const suffix of e.code === 'unrecognized_keys' ? e.keys : ['']) {
        issue(
          id.success ? id.data.id : pins.edition,
          [...path, suffix].filter((p) => p !== '').join('.') || 'manifest',
          e.message,
        )
      }
    }

    return { issues }
  }

  const campaign = parsed.data
  const rows = new Map(campaign.records.map((r) => [r.id, r]))
  const start = rows.get(campaign.edition)?.data
  const state = new Set(start?.kind === 'start' ? start.state.map((s) => s.key) : [])
  const revisions = new Set<string>()

  for (const name of ['archive', 'game', 'edition'] as const) {
    if (campaign[name] !== pins[name]) issue(pins.edition, name, 'Selection changed')
  }

  if (
    start?.kind !== 'start' ||
    campaign.records.filter((r) => r.data.kind === 'start').length !== 1
  ) {
    issue(pins.edition, 'edition', 'Select exactly one start record')
  } else if (state.size !== start.state.length) {
    issue(pins.edition, 'data.state', 'State names must be distinct')
  }

  for (const [name, n] of Object.entries(journeyFeatures)) {
    if (campaign.requires[name] !== n)
      issue(pins.edition, 'requires.' + name, 'Missing or incompatible profile requirement')
  }

  for (const [name, n] of Object.entries(campaign.requires)) {
    if (
      !Object.hasOwn(journeyFeatures, name) ||
      !Object.hasOwn(features, name) ||
      features[name] !== n
    ) {
      issue(pins.edition, 'requires.' + name, 'Unsupported feature version')
    }
  }

  for (const row of campaign.records) {
    const { id, revision, select, data: d, definition } = row
    const approved = pins.approved.get(id)

    if (rows.get(id) !== row) issue(id, 'id', 'Duplicate source')

    if (revisions.has(revision)) issue(id, 'revision', 'Revision reused')
    revisions.add(revision)

    if (approved !== revision) issue(id, 'revision', approved ? 'Stale pin' : 'Missing approval')

    const fields = Object.keys(d)
      .filter((k) => k !== 'kind')
      .sort()

    if (fields.join(',') !== select.join(','))
      issue(id, 'select', 'Select exactly the public fields in sorted order')

    const def = definition && rows.get(definition)?.data

    if (
      d.kind === 'definition'
        ? definition !== null
        : !def || def.kind !== 'definition' || def.role !== d.kind
    ) {
      issue(id, 'definition', 'Resolve the definition for this role')
    }

    function ref(target: string, role: z.infer<typeof kind>, field: string) {
      if (rows.get(target)?.data.kind !== role)
        issue(id, 'data.' + field, 'Expected ' + role + ' reference')
    }

    function checkState(target: string, field: string) {
      if (!state.has(target)) issue(id, 'data.' + field + '.target', 'Undeclared state')
    }

    function effects(list: z.infer<typeof actions>, field: string) {
      list.forEach((op, i) => {
        if ('target' in op) checkState(op.target, field + '.' + i)

        if (op.op === 'grant') ref(op.item, 'item', field + '.' + i + '.item')
      })
    }

    if ('at' in d) ref(d.at, 'place', 'at')

    if (d.kind === 'crossing' || d.kind === 'vote') {
      const field = d.kind === 'crossing' ? 'gate' : 'when'
      const clauses = d.kind === 'crossing' ? d.gate : d.when

      clauses.forEach((clause, i) =>
        clause.forEach((t, j) => checkState(t.target, field + '.' + i + '.' + j)),
      )
    }

    if (d.kind === 'crossing') {
      ref(d.from, 'place', 'from')
      ref(d.to, 'place', 'to')

      if (d.from === d.to) issue(id, 'data.to', 'Same endpoint')
    }

    if (d.kind === 'fight') {
      if (new Set(d.slots.map((s) => s.key)).size !== d.slots.length)
        issue(id, 'data.slots', 'Duplicate slot')
      d.slots.forEach((s, i) => ref(s.foe, 'foe', 'slots.' + i + '.foe'))
      effects(d.win, 'win')
    }

    if (d.kind === 'vote') {
      if (new Set(d.choices.map((b) => b.key)).size !== d.choices.length)
        issue(id, 'data.choices', 'Duplicate choice')
      d.choices.forEach((b, i) => effects(b.effects, 'choices.' + i + '.effects'))
    }
  }

  return { campaign, issues }
}
