import { describe, expect, it } from 'vite-plus/test'
import { type ProjectView, pageInputSchema } from '@ancadeba/editor-core'
import { inspectPage } from '../apps/editor-server/src/projectPage.js'

const view: ProjectView = {
  revision: 'v1',
  game: null,
  scenes: [],
  diagnostics: [],
  stylesheets: { 'a.css': '🧅'.repeat(80000), 'b.css': '🍵'.repeat(80000), 'c.css': 'paper' },
  ruleFiles: {
    journey: {
      state: [{ path: ['beat'], value: 1 }],
      actions: { work: [{ when: [], effects: [{ type: 'set-state', path: ['beat'], value: 0 }] }] },
    },
  },
}

const query = { expectedRevision: 'v1', section: 'stylesheets' } as const

describe('paged project inspection', () => {
  it('limits serialized UTF-8 bytes and resumes without dropping or duplicating entries', () => {
    const first = inspectPage(view, query)
    expect(first.nextOffset).toBe(1)
    const next = inspectPage(view, { ...query, offset: 1 })
    expect(next.nextOffset).toBeNull()
    expect([...first.items, ...next.items].map((i) => i.key)).toEqual(['a.css', 'b.css', 'c.css'])

    for (const page of [first, next])
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(512 * 1024)
  })

  it('indexes rule files and allows individual actions, branches and scalar values', () => {
    const read = (...path: (number | string)[]) =>
      inspectPage(view, { ...query, section: 'ruleFiles', path })

    expect(read().items).toEqual([{ key: 'journey', value: { stateCount: 1, actionCount: 1 } }])
    expect(read('journey', 'actions').items[0]?.key).toBe('work')
    expect(read('journey', 'actions', 'work', 0, 'effects', 0, 'value').items).toEqual([
      { key: 0, value: 0 },
    ])
    expect(read('journey', 'actions', 'work', 0, 'when').items).toEqual([])
  })

  it('rejects invalid selectors before paging and refuses to mix revisions', () => {
    for (const invalid of [
      { limit: 0 },
      { limit: 101 },
      { offset: -1 },
      { section: 'private' },
      { path: [-1] },
      { gamePath: 'other' },
    ]) {
      expect(pageInputSchema.safeParse({ ...query, ...invalid }).success).toBe(false)
    }

    for (const path of [['__proto__'], ['constructor'], ['a.css', 'length'], [1]]) {
      expect(() => inspectPage(view, { ...query, path })).toThrow('existing field')
    }

    expect(() => inspectPage(view, { ...query, expectedRevision: 'v2' })).toThrow('restart')
    expect(() => inspectPage(view, { ...query, offset: 4 })).toThrow('offset')
    expect(() => inspectPage(view, { ...query, section: 'inventory' })).toThrow('section')
  })
})
