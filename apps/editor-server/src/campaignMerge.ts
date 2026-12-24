import { createHash } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { z } from 'zod'
import { EditorError } from '@ancadeba/editor-core'
import { sameBytes } from './historyFiles.js'

type Files = Record<string, Uint8Array>

const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')

const read = (data?: Uint8Array): unknown =>
  data === undefined ? undefined : JSON.parse(Buffer.from(data).toString())

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

const field = (v: unknown, k: string) => (isObj(v) && Object.hasOwn(v, k) ? v[k] : undefined)
const keys = (v: unknown) => (isObj(v) ? Object.keys(v).sort() : [])

const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : isObj(v)
      ? Object.fromEntries(keys(v).map((k) => [k, sorted(v[k])]))
      : v

const encode = (v: unknown) => JSON.stringify(sorted(v))

const fail = (message: string): never => {
  throw new EditorError(409, 'campaign_conflict', message)
}

// Only generated JSON belongs in the private baseline. Images and styles are atomic.
export const baselineSchema = z.record(
  z.string(),
  z.strictObject({ hash: z.string().regex(/^[a-f0-9]{64}$/), json: z.string().optional() }),
)

type Baseline = z.infer<typeof baselineSchema>

export function captureCampaign(files: Files): Baseline {
  return Object.fromEntries(
    Object.entries(files).map(([file, bytes]) => [
      file,
      {
        hash: sha(bytes),
        ...(file.endsWith('.json') ? { json: deflateRawSync(bytes).toString('base64') } : {}),
      },
    ]),
  )
}

function unpack(b: Baseline) {
  const out: Files = Object.create(null)
  let remaining = 64 * 1024 * 1024

  for (const [file, row] of Object.entries(b)) {
    if (row.json === undefined) continue

    if (remaining <= 0) fail('Campaign baseline too large.')
    const value = inflateRawSync(Buffer.from(row.json, 'base64'), { maxOutputLength: remaining })
    remaining -= value.length

    if (sha(value) !== row.hash) fail('Invalid campaign baseline.')
    out[file] = value
  }

  return out
}

function identity(row: unknown) {
  const id = field(row, 'id') ?? field(row, 'key')

  if (typeof id === 'string') return id
  const path = field(row, 'path')

  return Array.isArray(path) ? JSON.stringify(path) : undefined
}

function members(v: unknown[]) {
  const map = new Map<string, unknown>()

  for (const row of v) {
    const key = identity(row)

    if (!key || map.has(key)) return
    map.set(key, row)
  }

  return map
}

function savedShape(files: Files) {
  const game = read(files['game.json']),
    rules = read(files['rules/journey.json']),
    encounters = read(files['encounters/journey.json'])

  const state = field(rules, 'state')
  const schema = (v: unknown) => keys(v).map((k) => [k, typeof field(v, k)])
  const instances = field(encounters, 'instances')

  return encode([
    field(game, 'id'),
    field(game, 'version'),
    field(game, 'saveCompatibility'),
    Array.isArray(state)
      ? state
          .map((r) => [identity(r), typeof field(r, 'value')])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      : [],
    keys(instances).map((k) => {
      const r = field(instances, k)

      return [
        k,
        field(r, 'definition'),
        schema(field(r, 'inputs')),
        field(field(r, 'campaign'), 'completion'),
      ]
    }),
    keys(field(encounters, 'definitions')),
    Object.keys(files)
      .filter((k) => k.startsWith('scenes/') || k.startsWith('quests/'))
      .sort(),
  ])
}

type Picks = Record<string, 'local' | 'incoming'>

type Row = {
  file: string
  path: string
  token: string
  local: string
  incoming: string
  choice?: 'local' | 'incoming'
}

export function mergeCampaign(base: Baseline, local: Files, incoming: Files, picks: Picks) {
  const original = unpack(base)
  const files: Files = Object.create(null)
  const review: Row[] = []
  const counts = { unchanged: 0, incoming: 0, local: 0, combined: 0, conflict: 0, removed: 0 }
  const seen = new Set<string>()
  const all = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(incoming)])

  for (const file of [...all].sort()) {
    const old = base[file],
      left = local[file],
      right = incoming[file]

    const l = left ? sha(left) : undefined,
      r = right ? sha(right) : undefined,
      b = old?.hash

    let result: Uint8Array | undefined
    const prior = review.length

    const pick = (path: string, before: unknown, a: unknown, c: unknown) => {
      const token = sha(encode([file, path, before, a, c])),
        choice = picks[token]

      seen.add(token)
      const show = (v: unknown) => (encode(v) ?? '(deleted)').slice(0, 160)
      review.push({
        file,
        path,
        token,
        local: show(a),
        incoming: show(c),
        ...(choice ? { choice } : {}),
      })

      return choice === 'incoming'
    }

    function merge(path: string, prev: unknown, a: unknown, c: unknown, depth: number): unknown {
      if (depth > 70) return fail('Campaign nesting too deep.')

      const av = encode(a),
        cv = encode(c),
        bv = encode(prev)

      if (av === cv || cv === bv) return a

      if (av === bv && c !== undefined) return c
      const at = (k: string) => path + '/' + k.replaceAll('~', '~0').replaceAll('/', '~1')

      if (isObj(prev) && isObj(a) && isObj(c)) {
        const rows = new Map<string, unknown>()

        for (const k of new Set([...Object.keys(a), ...Object.keys(c)])) {
          const v = merge(at(k), field(prev, k), field(a, k), field(c, k), depth + 1)

          if (v !== undefined) rows.set(k, v)
        }

        return Object.fromEntries(rows)
      }

      if (Array.isArray(prev) && Array.isArray(a) && Array.isArray(c)) {
        const bm = members(prev),
          am = members(a),
          cm = members(c)

        if (bm && am && cm) {
          const order = (m: Map<string, unknown>) =>
            [...m.keys()].filter((k) => bm.has(k) && am.has(k) && cm.has(k))

          const localOrder = encode(order(am)),
            baseOrder = encode(order(bm)),
            theirOrder = encode(order(cm))

          const theirs =
            localOrder === baseOrder ||
            (theirOrder !== baseOrder &&
              localOrder !== theirOrder &&
              pick(at('@order'), order(bm), order(am), order(cm)))

          const ids = theirs
            ? new Set([...cm.keys(), ...am.keys()])
            : new Set([...am.keys(), ...cm.keys()])

          return [...ids]
            .map((k) => merge(at(k), bm.get(k), am.get(k), cm.get(k), depth + 1))
            .filter((v) => v !== undefined)
        }
      }

      return pick(path, prev, a, c) ? c : a
    }

    if (l === r || r === b) {
      result = left

      if (l === r && l === b) counts.unchanged++
      else if (r === b) counts.local++
      else counts.incoming++
    } else if (l === b && right) {
      result = right
      counts.incoming++
    } else if (left && right && original[file]) {
      const a = read(left),
        c = read(right),
        merged = merge('', read(original[file]), a, c, 0)

      result =
        encode(merged) === encode(a)
          ? left
          : encode(merged) === encode(c)
            ? right
            : Buffer.from(JSON.stringify(merged))

      if (review.length === prior) counts.combined++
      else counts.conflict++
    } else {
      result = pick('', b, l, r) ? right : left

      if (!right) counts.removed++
      else counts.conflict++
    }

    if (result) files[file] = sameBytes(result, left) ? left! : result
  }

  if (Object.keys(picks).some((k) => !seen.has(k))) fail('Stale campaign decision. Preview again.')

  return { files, counts, review, breaking: savedShape(original) !== savedShape(files) }
}
