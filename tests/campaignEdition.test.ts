import { test } from 'vite-plus/test'
import assert from 'node:assert/strict'
import { campaignSchema, type Campaign } from '../apps/editor-server/src/campaignContract.js'
import { validateCampaign, campaignDigest } from '../apps/editor-server/src/campaignEdition.js'

const example = {
  format: 'otherwhere-rpg',
  version: 2,
  schema: '2.0.0',
  profile: { name: 'journey', version: 1 },
  requires: { travel: 1, encounter: 1, effects: 1, panels: 1 },
  game: '9af53b2b-a653-4582-9330-000000000400',
  edition: '9af53b2b-a653-4582-9330-000000000009',
  archive: '9af53b2b-a653-4582-9330-000000000500',
  records: [
    {
      id: '9af53b2b-a653-4582-9330-000000000001',
      definition: null,
      revision: '9af53b2b-a653-4582-9330-000000000101',
      select: ['role'],
      data: { kind: 'definition', role: 'start' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000002',
      definition: null,
      revision: '9af53b2b-a653-4582-9330-000000000102',
      select: ['role'],
      data: { kind: 'definition', role: 'place' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000003',
      definition: null,
      revision: '9af53b2b-a653-4582-9330-000000000103',
      select: ['role'],
      data: { kind: 'definition', role: 'foe' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000004',
      definition: null,
      revision: '9af53b2b-a653-4582-9330-000000000104',
      select: ['role'],
      data: { kind: 'definition', role: 'crossing' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000005',
      definition: null,
      revision: '9af53b2b-a653-4582-9330-000000000105',
      select: ['role'],
      data: { kind: 'definition', role: 'fight' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000006',
      definition: null,
      revision: '9af53b2b-a653-4582-9330-000000000106',
      select: ['role'],
      data: { kind: 'definition', role: 'vote' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000007',
      definition: null,
      revision: '9af53b2b-a653-4582-9330-000000000107',
      select: ['role'],
      data: { kind: 'definition', role: 'item' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000008',
      definition: null,
      revision: '9af53b2b-a653-4582-9330-000000000108',
      select: ['role'],
      data: { kind: 'definition', role: 'panel' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000009',
      definition: '9af53b2b-a653-4582-9330-000000000001',
      revision: '9af53b2b-a653-4582-9330-000000000109',
      select: ['at', 'state'],
      data: {
        kind: 'start',
        at: '9af53b2b-a653-4582-9330-000000000010',
        state: [
          { key: 'open', initial: 0 },
          { key: 'trust', initial: 0 },
        ],
      },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000010',
      definition: '9af53b2b-a653-4582-9330-000000000002',
      revision: '9af53b2b-a653-4582-9330-000000000110',
      select: ['title'],
      data: { kind: 'place', title: 'Quay' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000011',
      definition: '9af53b2b-a653-4582-9330-000000000002',
      revision: '9af53b2b-a653-4582-9330-000000000111',
      select: ['title'],
      data: { kind: 'place', title: 'Marsh' },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000012',
      definition: '9af53b2b-a653-4582-9330-000000000004',
      revision: '9af53b2b-a653-4582-9330-000000000112',
      select: ['blocked', 'cost', 'direction', 'from', 'gate', 'to'],
      data: {
        kind: 'crossing',
        from: '9af53b2b-a653-4582-9330-000000000010',
        to: '9af53b2b-a653-4582-9330-000000000011',
        cost: 1,
        direction: 'both',
        gate: [[{ op: 'gte', target: 'open', value: 1 }]],
        blocked: 'Raise the sluice.',
      },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000013',
      definition: '9af53b2b-a653-4582-9330-000000000003',
      revision: '9af53b2b-a653-4582-9330-000000000113',
      select: ['health', 'title'],
      data: { kind: 'foe', title: 'Reed crab', health: 9 },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000014',
      definition: '9af53b2b-a653-4582-9330-000000000005',
      revision: '9af53b2b-a653-4582-9330-000000000114',
      select: ['at', 'slots', 'win', 'work'],
      data: {
        kind: 'fight',
        at: '9af53b2b-a653-4582-9330-000000000010',
        slots: [
          { key: 'port', foe: '9af53b2b-a653-4582-9330-000000000013' },
          { key: 'starboard', foe: '9af53b2b-a653-4582-9330-000000000013' },
        ],
        work: 2,
        win: [{ op: 'set', target: 'open', value: 1 }],
      },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000015',
      definition: '9af53b2b-a653-4582-9330-000000000007',
      revision: '9af53b2b-a653-4582-9330-000000000115',
      select: ['title', 'unique'],
      data: { kind: 'item', title: 'Brass key', unique: true },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000016',
      definition: '9af53b2b-a653-4582-9330-000000000006',
      revision: '9af53b2b-a653-4582-9330-000000000116',
      select: ['at', 'choices', 'when'],
      data: {
        kind: 'vote',
        at: '9af53b2b-a653-4582-9330-000000000011',
        when: [[{ op: 'eq', target: 'open', value: 1 }]],
        choices: [
          {
            key: 'lend',
            label: 'Lend the boat',
            effects: [
              { op: 'add', target: 'trust', value: 1 },
              { op: 'grant', item: '9af53b2b-a653-4582-9330-000000000015' },
              { op: 'show', text: 'The ferryman gives you his key.' },
            ],
          },
          {
            key: 'keep',
            label: 'Keep the boat',
            effects: [
              { op: 'add', target: 'trust', value: -1 },
              { op: 'show', text: 'The ferry closes.' },
            ],
          },
        ],
      },
    },
    {
      id: '9af53b2b-a653-4582-9330-000000000017',
      definition: '9af53b2b-a653-4582-9330-000000000008',
      revision: '9af53b2b-a653-4582-9330-000000000117',
      select: ['alt', 'at', 'bytes', 'mime', 'sha256'],
      data: {
        kind: 'panel',
        at: '9af53b2b-a653-4582-9330-000000000011',
        alt: 'River at dawn',
        mime: 'image/png',
        bytes: 68,
        sha256: '431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460',
      },
    },
  ],
  digest: '240a6d8fe2a096187df8346ed114dd939c6c0b0c45bda19b194294f9e96cf020',
}

const original = campaignSchema.parse(example)

const bytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

const sha = '431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460'
const media = new Map([[sha, bytes]])
const { archive, game, edition } = original
const approved = new Map(original.records.map((r) => [r.id, r.revision]))
const pins = { archive, game, edition, approved }

function select(campaign: Campaign, kind: string) {
  const row = campaign.records.find((r) => r.data.kind === kind)

  if (!row) throw Error(kind)

  return row
}

test('portable locked crossing, repeated foes, Work, choice, unique item and art', () => {
  const result = validateCampaign(original, pins, media)

  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.campaign, original)
  assert.equal(
    campaignDigest(original),
    '240a6d8fe2a096187df8346ed114dd939c6c0b0c45bda19b194294f9e96cf020',
  )
  assert.equal(
    campaignDigest({ ...original, requires: { panels: 1, travel: 1, encounter: 1, effects: 1 } }),
    original.digest,
  )

  const copy = structuredClone(original)
  const vote = select(copy, 'vote').data

  if (vote.kind !== 'vote') throw Error('vote')
  vote.choices.at(0)?.effects.reverse()
  assert.notEqual(campaignDigest(copy), original.digest)
  assert.equal(validateCampaign(copy, pins, media).issues.at(0)?.field, 'digest')
})

test('diagnoses each malformed field independently of manifest integrity', () => {
  function fails(kind: string, fields: Record<string, unknown>, field: string) {
    const copy = structuredClone(original)
    const row = select(copy, kind)

    Object.assign(row.data, fields)
    copy.digest = campaignDigest(copy)

    const result = validateCampaign(copy, pins, media)

    assert.equal(result.campaign, undefined)
    assert.ok(
      result.issues.some((e) => e.id === row.id && e.field === field),
      JSON.stringify(result.issues),
    )
  }

  fails('crossing', { to: archive }, 'data.to')
  fails('crossing', { gate: Array(9).fill([{ target: 'open', op: 'eq', value: 1 }]) }, 'data.gate')
  fails('fight', { win: [{ op: 'add', target: 'undeclared', value: 1 }] }, 'data.win.0.target')
  fails('place', { review: 'PRIVATE' }, 'data.review')
  fails('panel', { sha256: '0'.repeat(64) }, 'data.sha256')
  fails('panel', { bytes: 70 }, 'data.bytes')
  fails('fight', { slots: [{ key: 'a', foe: edition }] }, 'data.slots.0.foe')
})

test('independent source approval and feature checks fail closed', () => {
  for (const kind of ['definition', 'vote']) {
    const id = select(original, kind).id
    const external = new Map(approved)

    if (kind === 'definition') external.delete(id)
    else external.set(id, game)

    const result = validateCampaign(original, { ...pins, approved: external }, media)

    assert.ok(result.issues.some((e) => e.id === id && e.field === 'revision'))
    assert.equal(result.campaign, undefined)
  }

  const copy = structuredClone(original)

  select(copy, 'place').select = []
  assert.equal(validateCampaign(copy, pins, media).issues.at(0)?.field, 'select')
  assert.equal(
    validateCampaign(
      { ...original, requires: { ...original.requires, unknown: 1 } },
      pins,
      media,
    ).issues.at(0)?.field,
    'requires.unknown',
  )
  assert.equal(
    validateCampaign(original, pins, new Map([[sha, Buffer.alloc(bytes.length)]])).issues.at(0)
      ?.field,
    'data.sha256',
  )
  assert.equal(
    validateCampaign(original, pins, new Map([...media, ['extra', bytes]])).issues.at(0)?.field,
    'media',
  )
})
