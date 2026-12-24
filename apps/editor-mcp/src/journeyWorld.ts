import type { Journey, Action } from './journey-rules.js'
import { crewFields } from './journeyTurns.js'

type Data = Record<string, unknown>

type Scalar = string | boolean | number

type Expansion = NonNullable<Journey['expansion']>

type Build = {
  g: Journey
  allocate: (key: string, role: string) => string
  title: (key: string) => string
  screen: (id: string, title: string, widgets: Data[], menuOnly?: boolean) => void
  actions: Record<string, unknown[]>
  variable: (key: string, value: Scalar) => void
  effects: (steps: Action[]) => Data[]
  art: Map<string, Data>
}

const set = (key: string, value: Scalar) => ({ type: 'set-state', path: [key], value })

const add = (key: string, value: number) => ({
  type: 'adjust-state',
  path: [key],
  operation: 'add',
  value,
})

const eq = (key: string, value: Scalar) => ({ type: 'state-is', path: [key], value })

const min = (key: string, value: number) => ({
  type: 'state-compare',
  path: [key],
  operator: 'gte',
  value,
})

const scene = (scene: string) => ({ type: 'enter-scene', scene })
const text = (id: string, text: string) => ({ type: 'text', id, text })

const line = (key: string, label = '') => ({
  ...text(key, label + '{{value}}'),
  bindings: { value: { source: 'game.state', path: [key] } },
})

const button = (
  id: string,
  label: string,
  action: Data = { type: 'request-action', action: id },
) => ({ id, label, type: 'button', action })

const note = (message: string) => set('message', message)
const lobby = 'temporaryJourneys'
export const slots = () => ({ type: 'save-slots', id: 'slots', label: 'Journey saves' })

export function titleOptions() {
  return [
    button('examples', 'Practice or try a sample journey', { type: 'new-game', scene: lobby }),
    slots(),
    button('continue', 'Load selected save', { type: 'load-game' }),
    button('resume', 'Continue autosave', { type: 'load-autosave' }),
    button('import', 'Import a save file', { type: 'import-save' }),
  ]
}

export function extendedWorld({
  g,
  allocate: a,
  title,
  screen,
  actions,
  variable,
  effects,
  art,
}: Build) {
  const x = g.expansion!,
    acts = g.activities!

  const item = (k: string) => a(k, 'quantity')
  const complete = (k: string) => a(k, 'completed')
  const place = (k: string) => a(k, 'scene')
  const roster = (k: string) => a(k, 'roster')
  const echo = (k: string) => a(k, 'echo')
  const field = (k: string) => a(k, 'read')
  const money = item(acts.currency)

  const entry = (id: string, label: string, branches: Data[]) => {
    actions[id] = branches

    return button(id, label)
  }

  const request = (id: string, label: string, steps: Data[]) =>
    entry(id, label, [{ when: [], effects: steps }])

  const leave = button('home', 'Return to title', { type: 'main-menu', scene: a('', 'title') })
  const back = button('returnToPlace', 'Back to the road')

  const history: Data[] = [
    text('title', 'Journey history'),
    back,
    line('cleared', 'Battles won · '),
    line('finds', 'Field finds · '),
  ]

  const guide: Data[] = [text('title', 'Field guide'), back]
  variable('temporary', false)
  variable('practice', false)
  variable('finds', 0)
  variable('ending', '')
  variable('branch', 'Main journey')

  for (const e of x.echoes) variable(echo(e.key), e.unresolved ?? '')

  for (const e of x.residents) variable(field(e.key), false)

  for (const i of x.guide) {
    const id = a('', 'page-' + i.key)
    guide.push(request(a('', 'read-' + i.key), i.title, [scene(id)]))
    const page: Data[] = [text('title', i.title)]

    if (art.has(i.key)) page.push(art.get(i.key)!)
    page.push(text('description', i.text), button('guide', 'Field guide'), back)
    screen(id, i.title, page)
  }

  for (const v of x.echoes) history.push(line(echo(v.key), title(v.key) + ' · '))

  for (const o of acts.observations) history.push(line(complete(o.key), title(o.key) + ' · '))

  for (const f of x.finds) history.push(line(complete(f.fight), title(f.fight) + ' · '))

  for (const r of x.residents) history.push(line(field(r.key), 'Met ' + title(r.key) + ' · '))

  const map: Data[] = [
    text('title', 'Road guide'),
    back,
    text(
      'key',
      'Each crossing lists its cost in watches. The count beside a place records your visits.',
    ),
  ]

  for (const p of g.places) {
    if (p.boundary) continue

    const routes = g.roads.flatMap((r) => {
      const to =
        r.from === p.key ? r.to : r.to === p.key && r.direction === 'both' ? r.from : undefined

      return to ? [title(to) + ' · ' + r.cost + (r.when.length ? ' · ' + r.blocked : '')] : []
    })

    map.push(
      line(a(p.key, 'visits'), title(p.key) + ' · Visits '),
      text(a(p.key, 'routes'), routes.join('\n') || 'No outgoing roads'),
    )
  }

  screen('roadGuide', 'Road guide', map)
  actions.roadGuide = [{ when: [], effects: [scene('roadGuide')] }]
  screen('guide', 'Field guide', guide)
  screen('history', 'History', history)

  const extra = (key: string, choice: string) => {
    const row = x.echoes.find((v) => v.key === key)

    if (!row) return []

    const list =
      [...g.votes, ...g.scenes].find((v) => v.key === key)?.choices ??
      acts.jobs.find((j) => j.key === key)!.endings

    return [set(echo(key), row.choices[list.findIndex((c) => c.key === choice)]!)]
  }

  const home = button('guide', 'Field guide')
  actions.guide = [{ when: [], effects: [scene('guide')] }]
  actions.history = [{ when: [], effects: [scene('history')] }]

  const pack: Data[] = [
    back,
    line('branch'),
    button('roadGuide', 'Road guide'),
    home,
    button('history', 'History and decisions'),
    slots(),
    button('save', 'Save to selected slot', { type: 'save-game' }),
    button('backup', 'Download save', { type: 'export-save' }),
    leave,
  ]

  for (const [index, slot] of g.start.party.entries()) {
    const hero = g.crew.find((r) => r.key === slot)!

    for (const [key, value] of Object.entries(crewFields(hero, index, title(slot))))
      variable(key, value)
    pack.push(line('member' + index, 'Active crew ' + (index + 1) + ' · '))

    if (!index) continue

    for (const r of g.crew.filter((c) => c.key !== g.start.party[0])) {
      const member = a(r.key, 'member')
      const swap = Object.entries(crewFields(r, index, title(r.key))).map(([k, v]) => set(k, v))
      pack.push(
        entry(a(r.key, 'join-' + index), 'Crew ' + (index + 1) + ' · ' + title(r.key), [
          ...g.start.party.map((_, n) => ({
            when: [eq('position' + n, member)],
            effects: [note('Already in the active crew.')],
          })),
          {
            when: [eq(roster(r.key), true)],
            effects: [
              set('position' + index, member),
              ...swap,
              note(title(r.key) + ' took the position and its equipment.'),
            ],
          },
          { when: [], effects: [note('Meet this companion before assigning them.')] },
        ]),
      )
    }
  }

  for (const p of g.puzzles) {
    if (p.rule.type !== 'machine') continue

    const key = p.key,
      mark = a(key, 'puzzle'),
      display = a(key, 'display')

    const rows = p.rule.states
    variable(mark, 0)
    variable(display, rows[0]!.text)

    const controls: Data[] = [
      text('title', title(key)),
      text('clue', p.clue),
      line(display),
      { ...line('message'), announce: true },
    ]

    for (const [i, label] of p.buttons.entries()) {
      const branches = rows.map(({ next }, n) => {
        const to = next[i]!

        const updates: Data[] =
          to === -2
            ? [note('That move is unavailable.')]
            : to === -1
              ? [set(complete(key), true), ...effects(p.win), scene(place(p.at))]
              : [set(mark, to), set(display, rows[to]!.text), note('')]

        return { when: [eq(complete(key), false), eq(mark, n)], effects: updates }
      })

      controls.push(entry(a(key, 'input-' + i), label, branches))
    }

    controls.push(
      request(a(key, 'hint'), 'Show a hint', [note(p.hint)]),
      request(a(key, 'reset'), 'Reset', [set(mark, 0), set(display, rows[0]!.text), note('')]),
      back,
    )
    screen(place(key), title(key), controls)
  }

  if (x.afterword) {
    variable('collectionAfterword', '')
    variable('trustAfterword', '')
  }

  function finish(end: Expansion['endings'][number]) {
    const rules = [
      { ok: eq(complete(x.finale), true), why: 'Complete ' + title(x.finale) },
      { ok: min('rank', end.rank), why: 'Release ' + end.rank + ' catches' },
      ...end.jobs.map((job) => ({ ok: eq(complete(job), true), why: 'Complete ' + title(job) })),
    ]

    if (end.finds)
      rules.push({ ok: min('finds', end.finds), why: 'Collect ' + end.finds + ' finds' })

    if (end.trust !== undefined)
      rules.push({ ok: min('trust', end.trust), why: 'Reach trust ' + end.trust })
    const page = place(end.key)

    const reopen = request(a(end.key, 'again'), 'Reopen the decision', [
      set('ending', ''),
      scene(place(x.destination)),
    ])

    screen(page, title(end.key), [
      text('title', title(end.key)),
      text('story', end.text),
      text('year', end.year),
      ...(x.afterword ? [line('trustAfterword'), line('collectionAfterword')] : []),
      ...x.echoes.map((e) => line(echo(e.key), title(e.key) + ' · ')),
      reopen,
      leave,
    ])

    const base = rules.map((r) => r.ok)
    const success = [set('ending', page), scene(page)]
    const after = x.afterword

    const accepted = after
      ? [
          ...after.trust.map((r) => ({ when: [min('trust', r.min)], text: r.text })),
          { when: [], text: after.otherwise },
        ].flatMap((tier) => {
          const when = [...base, ...tier.when]
          const effects = [set('trustAfterword', tier.text), ...success]

          return [
            {
              when: [...when, ...acts.observations.map((o) => eq(complete(o.key), true))],
              effects: [set('collectionAfterword', after.completeCollection), ...effects],
            },
            { when, effects: [set('collectionAfterword', ''), ...effects] },
          ]
        })
      : [{ when: base, effects: success }]

    return entry(a(end.key, 'choose'), end.label, [
      ...accepted,
      ...rules
        .map((r, i) => ({ when: rules.slice(0, i).map((test) => test.ok), effects: [note(r.why)] }))
        .reverse(),
    ])
  }

  const endings = x.endings.map(finish)

  function atPlace(key: string, safe: Data[]) {
    const blocks: Data[] = []

    if (key === x.destination) blocks.push(...endings)

    for (const c of x.guide.filter((c) => c.at === key))
      blocks.push(button(a('', 'read-' + c.key), 'Read · ' + c.title))

    for (const r of x.residents.filter((r) => r.at === key)) {
      const required = [...safe, min('rank', r.rank)]
      const recruit = acts.recruits.find((c) => c.key === r.key)
      const update = recruit ? [set(roster(r.key), true)] : []
      blocks.push(
        entry(a(r.key, 'speak'), 'Speak with ' + title(r.key), [
          { when: [...required, eq(field(r.key), true)], effects: [note(r.returning), ...update] },
          {
            when: required,
            effects: [
              note(r.line + ' ' + r.reply + (recruit ? ' ' + recruit.text : '')),
              set(field(r.key), true),
              ...update,
            ],
          },
          { when: [], effects: [note('A safe meeting and rank ' + r.rank + ' are required.')] },
        ]),
      )
    }

    if (acts.towns.includes(key))
      for (const recipe of x.recipes) {
        const materials = [...new Set(recipe.need)].map((k) => ({
          item: k,
          n: recipe.need.filter((other) => other === k).length,
        }))

        const need =
          materials.map((r) => r.n + ' ' + title(r.item)).join(', ') +
          ' · ' +
          recipe.cost +
          ' ' +
          title(acts.currency)

        blocks.push(
          entry(a(key, 'make-' + recipe.item), 'Craft ' + title(recipe.item) + ' · ' + need, [
            {
              when: [
                ...safe,
                eq(item(recipe.item), 0),
                min(money, recipe.cost),
                ...materials.map((r) => min(item(r.item), r.n)),
              ],
              effects: [
                ...materials.map((r) => add(item(r.item), -r.n)),
                add(money, -recipe.cost),
                set(item(recipe.item), 1),
                note('Made ' + title(recipe.item)),
              ],
            },
            { when: [eq(item(recipe.item), 1)], effects: [note('Already owned.')] },
            { when: [], effects: [note('Requires ' + need)] },
          ]),
        )
      }

    blocks.push(home, button('roadGuide', 'Road guide'), button('history', 'History'))

    return blocks
  }

  const samples: Data[] = [
    text('title', 'Temporary journeys'),
    text(
      'hint',
      'Practice and sample runs never overwrite your saves. Return to the title to discard them.',
    ),
    leave,
  ]

  for (const sample of x.samples) {
    let trust = 0

    const steps: Data[] = [
      set('temporary', true),
      set('branch', 'Sample · ' + sample.title),
      set('place', place(sample.at)),
      set('watch', sample.watch),
      set('phase', sample.watch % g.start.period),
      set('rank', sample.decisions.length),
      set('cleared', g.fights.filter((f) => sample.done.includes(f.key)).length),
      set('finds', x.finds.filter((f) => sample.done.includes(f.fight)).length),
    ]

    for (const k of [...sample.done, ...sample.observations]) steps.push(set(complete(k), true))

    for (const key of sample.roster) steps.push(set(roster(key), true))

    for (const { item: k, count } of sample.bag) steps.push(set(item(k), count))

    for (const { vote, choice } of sample.decisions) {
      const option = g.votes.find((v) => v.key === vote)!.choices.find((c) => c.key === choice)!

      for (const effect of option.effects) if (effect.op === 'trust') trust += effect.delta
      steps.push(
        set(complete(vote), true),
        set(a(vote, 'decision'), a(vote, 'choice-' + choice)),
        ...extra(vote, choice),
      )
    }

    for (const { job, choice } of sample.jobs) {
      const option = acts.jobs.find((j) => j.key === job)!.endings.find((c) => c.key === choice)!

      for (const effect of option.effects) if (effect.op === 'trust') trust += effect.delta
      steps.push(
        set(complete(job), true),
        set(a(job, 'ending'), a(job, 'ending-' + choice)),
        set(a(job, 'journal'), 'Complete · ' + option.label),
        ...extra(job, choice),
      )
    }

    for (const { scene: key, choice } of sample.answers)
      steps.push(set(a(key, 'answer'), a(key, 'answer-' + choice)), ...extra(key, choice))
    steps.push(set('trust', trust), scene(place(sample.vote ?? sample.at)))
    samples.push(request(a('', 'sample-' + sample.key), sample.title + ' · ' + sample.pitch, steps))
  }

  for (const f of g.fights)
    samples.push(
      request(a(f.key, 'practice'), 'Practice · ' + title(f.key), [
        set('temporary', true),
        set('practice', true),
        set('place', place(f.at)),
        scene(place(f.key)),
      ]),
    )
  screen(lobby, 'Temporary journeys', samples)

  return {
    extra,
    pack,
    atPlace,
    leave,
    options: {
      checkpoint: {
        label: 'Before the final decision',
        captureScenes: [place(x.destination)],
        restoreScenes: [a('', 'title'), ...x.endings.map((e) => place(e.key))],
      },
      playtest: {
        controls: [a('', 'title'), a('', 'pack'), ...x.endings.map((e) => place(e.key))],
        excludedScenes: [lobby],
        fields: ['rank', 'watch', 'trust', 'finds', 'cleared'],
        milestones: [
          ...g.votes.map((v) => ({ scene: place(v.key), label: title(v.key).slice(0, 100) })),
          { scene: place(x.destination), label: 'Final choice' },
        ],
      },
    },
    policy: { temporary: { field: 'temporary', entry: [lobby] } },
  }
}
