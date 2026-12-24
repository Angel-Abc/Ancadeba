import { it, expect } from 'vite-plus/test'
import { captureCampaign, mergeCampaign } from '../apps/editor-server/src/campaignMerge.js'

const file = 'encounters/journey.json'
const raw = (x: unknown) => Buffer.from(JSON.stringify(x))
const battle = { id: 'boss', label: 'Capstn', strength: 2, reward: 7 }

const src = {
  rows: [battle, { id: 'exit', label: 'Done' }],
  layout: { width: 190 },
  shared: { heal: 9 },
}

const original = captureCampaign({ [file]: raw(src) })

// SAFETY: Each fixture below serializes the same rows, layout and shared fields.
const read = (files: Record<string, Uint8Array>) =>
  JSON.parse(Buffer.from(files[file]!).toString()) as typeof src

it('keeps independent local presentation through spelling, shared skill and enemy changes', () => {
  const local = { [file]: raw({ ...src, layout: { width: 210 } }) }

  const incoming = {
    ...src,
    rows: [src.rows[1], { ...battle, label: 'Capstan', strength: 4 }],
    shared: { heal: 10 },
  }

  const change = mergeCampaign(original, local, { [file]: raw(incoming) }, {})
  expect(change.review).toEqual([])
  expect(change.breaking).toBe(false)
  expect(change.counts.combined).toBe(1)
  expect(read(change.files)).toEqual({ ...incoming, layout: { width: 210 } })
})

it('binds conflict choices to values and preserves overrides on subsequent regeneration', () => {
  const edit = (reward: number) => ({
    [file]: raw({ ...src, rows: [{ ...battle, reward }, src.rows[1]] }),
  })

  const later = edit(11),
    local = edit(9)

  const preview = mergeCampaign(original, local, later, {})
  expect(preview.review[0]?.path).toBe('/rows/boss/reward')
  const token = preview.review[0]!.token
  const kept = mergeCampaign(original, local, later, { [token]: 'local' })
  expect(read(kept.files).rows[0]).toMatchObject({ reward: 9 })
  expect(read(mergeCampaign(captureCampaign(later), kept.files, later, {}).files)).toEqual(
    read(local),
  )
  expect(read(mergeCampaign(original, local, later, { [token]: 'incoming' }).files)).toEqual(
    read(later),
  )
  expect(() => mergeCampaign(original, local, edit(12), { [token]: 'local' })).toThrow(/Stale/)
})

it('blocks lost progress fields and requires explicit choices for modified or referenced deletions', () => {
  const old = {
    'quests/active.json': raw({ id: 'repair' }),
    'rules/journey.json': raw({ state: [{ path: ['progress'], value: 1 }] }),
  }

  const local = { ...old, 'quests/active.json': raw({ id: 'repair', title: 'Mine' }) }
  const incoming = { 'rules/journey.json': raw({ state: [] }) }

  for (const copy of [local, old]) {
    const m = mergeCampaign(captureCampaign(old), copy, incoming, {})
    expect(m.breaking).toBe(true)
    expect(m.counts.removed).toBe(1)
    expect(m.review[0]?.file).toBe('quests/active.json')
    expect(m.files['quests/active.json']).toEqual(copy['quests/active.json'])
  }
})
