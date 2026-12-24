import { allows, type Journey, type Gate } from './journey-rules.js'

// Prove access under permanent, once-only gains. Skill and battle outcomes still need gameplay tests.
export function reachJourney(g: Journey) {
  const reached = new Set([g.start.at]),
    done = new Set<string>(),
    items = new Map(g.items.map((i) => [i.key, i.initial]))

  const events = [...g.fights, ...g.puzzles]

  const witness = new Set<string>(),
    paths = new Map([[g.start.at, [g.start.at]]])

  const state = { done, items, watch: g.start.watch % g.start.period, rank: 0 }
  const boundary = new Set(g.places.filter((p) => p.boundary).map((p) => p.key))
  const monotone = (when: Gate) => !when.some((t) => t.op === 'watch')

  const detail = (when: Gate) =>
    when
      .filter((t) => !allows([t], state))
      .map((t) => {
        if (t.op === 'rank') return 'rank ' + t.min

        if (t.op === 'watch') return 'watch ' + t.value

        const source =
          t.op === 'done'
            ? events.find(
                (e) => e.key === t.key || e.win.some((a) => a.op === 'decide' && a.vote === t.key),
              )
            : events.find((e) => e.win.some((a) => a.op === 'give' && a.item === t.item))

        return (t.op === 'done' ? t.key : t.item) + (source ? ' at ' + source.at : '')
      })
      .join(', ')

  let progress = true

  while (progress) {
    progress = false

    for (const e of events) {
      if (done.has(e.key) || !reached.has(e.at)) continue

      if (!monotone(e.when)) {
        witness.add(e.key)
        continue
      }

      if (!allows(e.when, state)) continue
      done.add(e.key)
      progress = true

      for (const a of e.win) {
        if (a.op === 'give')
          items.set(a.item, Math.min(1000000, (items.get(a.item) ?? 0) + a.count))

        if (a.op === 'decide') {
          done.add(a.vote)
          state.rank++
        }
      }
    }

    for (const r of g.roads) {
      if (!monotone(r.when) || r.direction !== 'both') {
        witness.add(r.key)
        continue
      }

      if (!allows(r.when, state)) continue
      const [a, b] = reached.has(r.from) ? [r.from, r.to] : [r.to, r.from]

      if (!reached.has(a) || reached.has(b) || boundary.has(b)) continue
      paths.set(b, [...paths.get(a)!, r.key, b])
      reached.add(b)
      progress = true
    }
  }

  const issues: string[] = []

  for (const r of g.roads) {
    const [a, b] = reached.has(r.from) ? [r.from, r.to] : [r.to, r.from]

    if (!reached.has(a) || boundary.has(b) || reached.has(b)) continue
    const path = [...(paths.get(a) ?? []), r.key, b].join(' → ')
    issues.push(path + ' requires ' + (detail(r.when) || 'a scenario witness'))
  }

  for (const p of g.places)
    if (!boundary.has(p.key) && !reached.has(p.key)) issues.push('Unproved destination ' + p.key)

  for (const e of events)
    if (!done.has(e.key))
      issues.push(
        'Unproved event ' +
          e.key +
          ' at ' +
          e.at +
          ' requires ' +
          (detail(e.when) || 'a scenario witness'),
      )

  for (const k of witness) issues.push('Scenario witness required for ' + k)

  return {
    paths: Object.fromEntries(paths),
    done: [...done],
    rank: state.rank,
    witness: [...witness],
    issues,
  }
}
