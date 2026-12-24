import { createHash } from 'node:crypto'
import { zipSync } from 'fflate'
import { extendedWorld, titleOptions } from './journeyWorld.js'
import {
  crewFields,
  battleRows,
  equipmentFields,
  fightInputs,
  mechanism,
  turnLibrary,
} from './journeyTurns.js'
import type { JourneyPackage } from './journey-wire.js'
import type { Action, Gate, Journey } from './journey-rules.js'
import { EditorApiError } from './editorApiError.js'

const version = { 'schema-version': '1.0.0' }

type Data = Record<string, unknown>

const set = (key: string, value: string | boolean | number) => ({
  type: 'set-state',
  path: [key],
  value,
})

const add = (key: string, value: number) => ({
  type: 'adjust-state',
  path: [key],
  operation: 'add',
  value,
})

const eq = (key: string, value: string | boolean | number) => ({
  type: 'state-is',
  path: [key],
  value,
})

const scene = (scene: string) => ({ type: 'enter-scene', scene })
const bind = (key: string) => ({ source: 'game.state', path: [key] })

const control = (id: string, label: string) => ({
  type: 'button',
  id,
  label,
  action: { type: 'request-action', action: id },
})

const fail = (reason: string): never => {
  throw new EditorApiError('campaign_compile', reason)
}

const idFor = (id: string, role: string) =>
  'r' +
  createHash('sha256')
    .update(id + '/' + role)
    .digest('hex')
    .slice(0, 24)

export function compileJourney(pkg: JourneyPackage) {
  const { manifest: m } = pkg,
    g = m.rules

  const files: Record<string, Uint8Array> = {}

  const save = (path: string, data: unknown) => {
    files[path] = Buffer.from(JSON.stringify(data, null, 2) + '\n')
  }

  const sources = new Map(g.sources.map((r) => [r.key, r.id]))
  const labels = new Map(m.labels.map((r) => [r.id, r.title]))
  const targets = new Map<string, { source: string; role: string; target: string }>()

  function allocate(key: string, role: string) {
    const source = key === '' ? m.edition : (sources.get(key) ?? fail('Unknown source ' + key))
    const target = idFor(source, role)
    targets.set(target, { source, role, target })

    return target
  }

  const title = (key: string) => labels.get(sources.get(key)!) ?? fail('Missing label ' + key)
  const scenes: string[] = []
  const actions: Record<string, unknown[]> = {}
  const state: { path: string[]; value: string | boolean | number }[] = []

  function variable(name: string, value: string | boolean | number) {
    state.push({ path: [name], value })
  }

  const sceneId = (key: string) => allocate(key, 'scene')
  const item = (key: string) => allocate(key, 'quantity')
  const complete = (key: string) => allocate(key, 'completed')

  const images: Data = {},
    parts: Data = {}

  for (const f of pkg.files) {
    const sha = f.path.slice(6)
    const d = m.panels.find((p) => p.display.sha256 === sha)!.display
    const format = d.mime === 'image/webp' ? 'webp' : 'png'
    const source = 'assets/' + sha + '.' + format
    files[source] = Buffer.from(f.data, 'base64')
    images['i' + sha] = { format, source, bounds: { x: 0, y: 0, width: d.width, height: d.height } }
  }

  const art = new Map<string, Data>()

  for (const p of g.panels) {
    const sheet = m.panels.find((r) => r.id === sources.get(p.sheet) && r.panel.key === p.key)!
    const { x, y, width, height, alt } = sheet.panel
    const visual = allocate(p.sheet, 'panel-' + p.key)
    parts[visual] = {
      bounds: { x, y, width, height },
      pieces: [{ id: 'piece', layer: 'base', image: 'i' + sheet.display.sha256 }],
    }
    art.set(p.at, {
      type: 'graphic',
      id: allocate(p.at, 'art-' + p.role),
      fit: 'contain',
      visual,
      alt,
    })
  }

  if (pkg.files.length) save('assets/illustrations.json', { ...version, images, parts })
  const menu = allocate('', 'title')
  const text = (id: string, text: string) => ({ type: 'text', id, text })

  const screen = (id: string, title: string, widgets: Data[], menuOnly = false) => {
    scenes.push(id)
    let row = 1

    const components = widgets.map((w) => {
      const rowSpan =
        w.type === 'encounter-view'
          ? 22
          : w.type === 'graphic'
            ? 5
            : w.type === 'text'
              ? Math.max(2, Math.ceil(String(w.text).length / 65))
              : 2

      const c = { ...w, placement: { row, column: 1, rowSpan, columnSpan: 1 } }
      row += rowSpan

      return c
    })

    save('scenes/' + id + '.json', {
      ...version,
      id,
      title,
      type: menuOnly ? 'stand-alone' : 'game',
      screen: { type: 'grid', grid: { columns: 1, rows: row - 1 } },
      components,
    })
  }

  const gameTitle = g.expansion?.title ?? title(g.start.at)
  const cover = g.panels.find((p) => p.role === 'cover')
  screen(
    menu,
    gameTitle,
    [
      ...(cover ? [art.get(cover.at)!] : []),
      text('title', gameTitle),
      {
        id: 'begin',
        type: 'button',
        label: 'Begin',
        action: { type: 'new-game', scene: sceneId(g.start.scene) },
      },
      ...(g.expansion ? titleOptions() : []),
    ],
    true,
  )
  variable('place', sceneId(g.start.at))
  variable('watch', g.start.watch)
  variable('trust', 0)
  variable('rank', 0)
  variable('message', '')
  variable('mode', g.start.mode)
  variable('cleared', 0)
  variable('pending', '')

  for (const { field } of equipmentFields(g)) variable(field, 0)

  for (const [index, key] of g.start.party.entries())
    variable('position' + index, allocate(key, 'member'))

  for (const i of g.items) variable(item(i.key), i.initial)

  for (const e of [...g.fights, ...g.puzzles, ...g.votes]) variable(complete(e.key), false)

  for (const p of g.places) variable(allocate(p.key, 'visits'), p.key === g.start.at ? 1 : 0)

  const activities = g.activities
  const phases = Array.from({ length: g.start.period }, (_, i) => i)

  if (g.start.period > 32) fail('The Journey compiler supports up to 32 watches per period.')
  variable('phase', g.start.watch % g.start.period)
  const roster = (key: string) => allocate(key, 'roster')
  const worn = (key: string) => allocate(key, 'equipment')
  const progress = (key: string) => allocate(key, 'progress')
  const journal = (key: string) => allocate(key, 'journal')

  for (const hero of g.crew) {
    variable(roster(hero.key), g.start.party.includes(hero.key))
    variable(worn(hero.key), '')
  }

  for (const entry of activities?.observations ?? []) variable(complete(entry.key), false)

  for (const job of activities?.jobs ?? []) {
    variable(complete(job.key), false)
    variable(progress(job.key), allocate(job.key, 'step-' + job.steps[0]!.key))
    variable(journal(job.key), job.steps[0]!.label + ' · ' + title(job.steps[0]!.at))
    variable(allocate(job.key, 'ending'), '')
  }

  const clock = (n: number, time: number) => [
    add('watch', n),
    set('phase', (time + n) % g.start.period),
  ]

  const atLeast = (key: string, value: number) => ({
    type: 'state-compare',
    path: [key],
    operator: 'gte',
    value,
  })

  const noFight = (place: string) =>
    g.fights.filter((f) => f.at === place).map((f) => eq(complete(f.key), true))

  const gate = (tests: Gate) =>
    tests.map((t) => {
      if (t.op === 'done') return eq(complete(t.key), true)

      if (t.op === 'watch') return eq('phase', t.value)

      return {
        type: 'state-compare',
        path: [t.op === 'rank' ? 'rank' : item(t.item)],
        operator: 'gte',
        value: t.min,
      }
    })

  const effects = (steps: Action[]) =>
    steps.map((a) => {
      switch (a.op) {
        case 'log':
          return set('message', a.text)
        case 'give':
          return g.items.find((r) => r.key === a.item)?.unique
            ? set(item(a.item), 1)
            : add(item(a.item), a.count)
        case 'show':
          return scene(sceneId(a.scene))
        case 'decide':
          return scene(sceneId(a.vote))
        case 'trust':
          return add('trust', a.delta)
      }
    })

  const world = g.expansion
    ? extendedWorld({ g, allocate, title, screen, actions, variable, effects, art })
    : undefined

  for (const p of g.places) {
    if (p.boundary) continue
    const at = sceneId(p.key)

    const widgets: Data[] = [
      text('title', title(p.key)),
      {
        ...text('stats', 'Watch {{watch}} · Rank {{rank}} · Trust {{trust}}'),
        bindings: { watch: bind('watch'), rank: bind('rank'), trust: bind('trust') },
      },
      {
        ...text('notice', '{{message}}'),
        ...(world ? { announce: true } : {}),
        bindings: { message: bind('message') },
      },
    ]

    if (art.has(p.key)) widgets.push(art.get(p.key)!)
    const description = g.expansion?.guide.find((r) => r.key === p.key && r.at === p.key)

    if (description) widgets.push(text('description', description.text))

    for (const r of g.roads) {
      const to =
        p.key === r.from ? r.to : p.key === r.to && r.direction === 'both' ? r.from : undefined

      if (!to) continue
      const id = allocate(p.key, 'road-' + r.key)
      const destination = sceneId(to)
      const here = [eq('place', at)]
      const branches: Data[] = []

      if (!g.places.find((s) => s.key === to)?.boundary)
        for (const time of phases)
          branches.push({
            when: [...here, eq('phase', time), ...gate(r.when)],
            effects: [
              set('message', ''),
              ...clock(r.cost, time),
              add(allocate(to, 'visits'), 1),
              set('place', destination),
              scene(destination),
            ],
          })

      if (r.when.length || !branches.length)
        branches.push({ when: here, effects: [set('message', r.blocked)] })
      actions[id] = branches
      widgets.push(control(id, title(to) + ' · ' + r.cost))
    }

    for (const event of [...g.puzzles, ...g.fights].filter((e) => e.at === p.key)) {
      const id = allocate(event.key, 'visit')
      const here = [eq('place', at)]
      actions[id] = [
        {
          when: [...here, eq(complete(event.key), false), ...gate(event.when)],
          effects: [set('message', ''), scene(sceneId(event.key))],
        },
        {
          when: [...here, eq(complete(event.key), true)],
          effects: [set('message', 'Already completed.')],
        },
        { when: here, effects: [set('message', 'Complete both approaches first.')] },
      ]
      widgets.push(control(id, title(event.key)))
    }

    const here = [eq('place', at)]
    const safe = [...here, ...noFight(p.key)]
    const town = activities?.towns.includes(p.key)
    const notice = (message: string) => ({ when: here, effects: [set('message', message)] })

    const addControl = (id: string, label: string, branches: Data[]) => {
      actions[id] = branches
      widgets.push(control(id, label))
    }

    for (const rest of town ? [false, true] : [false]) {
      const key = allocate(p.key, rest ? 'rest' : 'wait')
      addControl(key, rest ? 'Rest until morning' : 'Wait one watch', [
        ...phases.map((time) => ({
          when: [...safe, eq('phase', time)],
          effects: [...clock(rest ? g.start.period - time : 1, time), set('message', '')],
        })),
        notice('Finish the encounter here first.'),
      ])
    }

    for (const o of activities?.observations ?? []) {
      if (o.at !== p.key) continue
      const key = allocate(o.key, 'observe')
      addControl(key, o.clue, [
        {
          when: [...safe, eq(complete(o.key), false), eq('phase', o.watch)],
          effects: [
            set(complete(o.key), true),
            ...effects([{ op: 'give', item: o.drop, count: 1 }]),
            set('message', o.story),
          ],
        },
        {
          when: [...here, eq(complete(o.key), true)],
          effects: [set('message', 'Already recorded.')],
        },
        { when: safe, effects: [set('message', 'Return at watch ' + o.watch + '.')] },
        notice('Finish the encounter here first.'),
      ])
    }

    for (const r of world ? [] : (activities?.recruits ?? [])) {
      if (r.at !== p.key) continue
      const key = allocate(r.key, 'talk')
      addControl(key, 'Talk to ' + title(r.key), [
        {
          when: [...safe, atLeast('rank', r.rank)],
          effects: [set(roster(r.key), true), set('message', r.text)],
        },
        notice('Requires a safe meeting and rank ' + r.rank + '.'),
      ])
    }

    if (town && activities) {
      for (const stock of activities.stock) {
        const unique = g.items.find((i) => i.key === stock.item)?.unique
        const cost = item(activities.currency)
        addControl(
          allocate(p.key, 'buy-' + stock.item),
          'Buy ' + title(stock.item) + ' · ' + stock.price,
          [
            {
              when: [
                ...safe,
                atLeast(cost, stock.price),
                ...(unique ? [eq(item(stock.item), 0)] : []),
              ],
              effects: [
                add(cost, -stock.price),
                add(item(stock.item), 1),
                set('message', 'Bought ' + title(stock.item)),
              ],
            },
            notice('Check your funds and whether you already own this item.'),
          ],
        )
      }
    }

    for (const job of activities?.jobs ?? []) {
      const stage = progress(job.key)
      const mark = (key: string) => allocate(job.key, 'step-' + key)

      for (const [i, step] of job.steps.entries()) {
        if (step.at !== p.key) continue
        const when = [...safe, eq(complete(job.key), false), eq(stage, mark(step.key))]
        const next = job.steps[i + 1]
        const blocked = notice('Check your journal for the next step.')

        if (next) {
          addControl(mark(step.key), step.label, [
            {
              when,
              effects: [
                set(stage, mark(next.key)),
                set(journal(job.key), next.label + ' · ' + title(next.at)),
                set('message', step.text),
              ],
            },
            blocked,
          ])
        } else
          for (const choice of job.endings) {
            const id = allocate(job.key, 'ending-' + choice.key)
            addControl(id, step.label + ' · ' + choice.label, [
              {
                when,
                effects: [
                  set(complete(job.key), true),
                  set(allocate(job.key, 'ending'), id),
                  ...(world?.extra(job.key, choice.key) ?? []),
                  set(journal(job.key), 'Complete · ' + choice.label),
                  set('message', step.text),
                  ...effects(choice.effects),
                ],
              },
              blocked,
            ])
          }
      }
    }

    if (world) widgets.push(...world.atPlace(p.key, safe))
    const pack = allocate('', 'pack')
    addControl(allocate(p.key, 'pack'), 'Crew, supplies and journal', [
      { when: here, effects: [scene(pack)] },
    ])
    screen(at, title(p.key), widgets)
  }

  const pack: Data[] = [
    text('title', 'Crew, supplies and journal'),
    {
      ...text('notice', '{{message}}'),
      ...(world ? { announce: true } : {}),
      bindings: { message: bind('message') },
    },
  ]

  const line = (key: string, name: string) => ({
    ...text(key, name + ' · {{value}}'),
    bindings: { value: bind(key) },
  })

  if (world) pack.push({ ...world.pack[0], id: 'quickReturn' }, ...world.pack.slice(1))
  pack.push(line('mode', 'Difficulty'), line('phase', 'Current watch'))

  for (const mode of ['standard', 'gentle']) {
    actions[mode] = [{ when: [], effects: [set('mode', mode)] }]
    pack.push(control(mode, mode === 'standard' ? 'Standard' : 'Gentle'))
  }

  for (const job of activities?.jobs ?? []) pack.push(line(journal(job.key), title(job.key)))

  for (const r of g.crew) pack.push(line(roster(r.key), title(r.key)))

  for (const i of g.items) pack.push(line(item(i.key), title(i.key)))
  const equipment = g.items.filter((i) => i.unique)

  const position = (key: string) =>
    world ? 'Crew ' + (1 + g.start.party.indexOf(key)) : title(key)

  for (const member of g.start.party) {
    const changes = (mods: Journey['items'][number]['mods']) =>
      equipmentFields(g)
        .filter((f) => f.member === member)
        .map((f) => set(f.field, mods[f.mod] ?? 0))

    const empty = allocate(member, 'unequip')
    actions[empty] = [
      {
        when: [],
        effects: [
          set(worn(member), ''),
          ...changes({}),
          set('message', 'Unequipped ' + position(member)),
        ],
      },
    ]

    if (equipment.length) pack.push(control(empty, 'Unequip ' + position(member)))

    for (const tool of equipment) {
      const id = allocate(member, 'wear-' + tool.key)
      const name = item(tool.key)

      const busy = g.start.party
        .filter((k) => k !== member)
        .map((k) => ({
          when: [eq(worn(k), name)],
          effects: [set('message', 'Unequip it from ' + position(k) + ' first.')],
        }))

      actions[id] = [
        ...busy,
        {
          when: [atLeast(name, 1)],
          effects: [
            set(worn(member), name),
            ...changes(tool.mods),
            set('message', position(member) + ' · ' + title(tool.key)),
          ],
        },
        { when: [], effects: [set('message', 'You do not own this item.')] },
      ]
      pack.push(control(id, position(member) + ' · Equip ' + title(tool.key)))
    }
  }

  actions.returnToPlace = g.places
    .filter((p) => !p.boundary)
    .map((p) => ({
      when: [eq('place', sceneId(p.key))],
      effects: [set('message', ''), scene(sceneId(p.key))],
    }))
  pack.push(control('returnToPlace', 'Back to the road'))
  screen(allocate('', 'pack'), 'Journal', pack)

  for (const s of g.scenes) {
    const blocks: Data[] = [text('title', title(s.key)), text('dialogue', s.text)]
    const answer = allocate(s.key, 'answer')
    variable(answer, '')

    for (const c of s.choices) {
      const id = allocate(s.key, 'answer-' + c.key)
      const fixed = [set(answer, id), ...(world?.extra(s.key, c.key) ?? []), ...effects(c.effects)]
      actions[id] = c.effects.some((e) => e.op === 'show')
        ? [{ when: [], effects: fixed }]
        : g.places
            .filter((p) => !p.boundary)
            .map((p) => ({
              when: [eq('place', sceneId(p.key))],
              effects: [...fixed, scene(sceneId(p.key))],
            }))
      blocks.push(control(id, c.label))
    }

    screen(sceneId(s.key), title(s.key), blocks)
  }

  for (const v of g.votes) {
    variable(allocate(v.key, 'decision'), '')
    const blocks: Data[] = [text('question', v.question)]

    for (const choice of v.choices) {
      const id = allocate(v.key, 'choice-' + choice.key)
      actions[id] = g.triggers.map((t) => ({
        when: [eq('rank', t.rank - 1), eq(complete(v.key), false)],
        effects: [
          set(complete(v.key), true),
          set(allocate(v.key, 'decision'), id),
          ...(world?.extra(v.key, choice.key) ?? []),
          ...effects(choice.effects),
          add('rank', 1),
          scene(sceneId(t.scene)),
        ],
      }))
      blocks.push(control(id, choice.label))
    }

    screen(sceneId(v.key), title(v.key), blocks)
  }

  const encounters = [...g.fights, ...g.puzzles.filter((p) => p.rule.type !== 'machine')]

  if (encounters.length) {
    const definitions: Data = {},
      instances: Data = {},
      scenarios: Data = {},
      libraries: Data = {}

    if (g.fights.length) {
      libraries.turns = { rules: turnLibrary(g) }
      definitions.battle = { uses: ['turns'] }
    }

    for (const event of encounters) {
      const key = event.key,
        instance = allocate(key, 'encounter')

      const win = 'rule' in event ? 'solved' : 'victory'
      const puzzle = 'rule' in event ? mechanism(event) : undefined

      if (puzzle) definitions[instance] = { rules: puzzle.rules }

      const inputs: Data = {},
        sourcesForInput: Record<string, string> = {}

      const writes: Data[] = []

      const write = (to: string, value: string | boolean | number, operation = 'set') =>
        writes.push({ to, operation, from: { value } })

      if ('slots' in event) {
        Object.assign(inputs, fightInputs(g, event))
        Object.assign(sourcesForInput, { rank: 'rank', mode: 'mode', cleared: 'cleared' })

        for (const { field } of equipmentFields(g)) sourcesForInput[field] = field

        for (const [arg, name] of [
          ['tea', 'tea'],
          ['salve', g.scaling.healItem],
        ] as const) {
          if (!g.items.some((i) => i.key === name)) continue
          sourcesForInput[arg] = item(name)
          writes.push({ to: item(name), operation: 'set', from: { arg } })
        }

        if (g.expansion) {
          for (const [index, k] of g.start.party.entries()) {
            const hero = g.crew.find((r) => r.key === k)!

            for (const field of Object.keys(crewFields(hero, index, title(k))))
              sourcesForInput[field] = field
          }

          const find = g.expansion.finds.find((f) => f.fight === key)

          if (find) {
            write('finds', 1, 'add')

            if (!event.win.some((r) => r.op === 'log')) write('message', find.text)
          }
        }

        write('cleared', 1, 'add')
      }

      let next = sceneId(event.at)

      for (const effect of event.win) {
        switch (effect.op) {
          case 'log':
            write('message', effect.text)
            break
          case 'give': {
            const unique = g.items.find((i) => i.key === effect.item)?.unique
            write(item(effect.item), unique ? 1 : effect.count, unique ? 'set' : 'add')
            break
          }

          case 'trust':
            write('trust', effect.delta, 'add')
            break
          case 'show':
            next = sceneId(effect.scene)
            break
          case 'decide':
            next = sceneId(effect.vote)
            break
        }
      }

      write('pending', next)
      instances[instance] = {
        definition: puzzle ? instance : 'battle',
        inputs,
        routes: puzzle
          ? { solved: { effect: win, bindings: {} } }
          : { victory: { effect: win, bindings: { tea: 'tea', salve: 'salve' } }, loss: null },
        campaign: {
          ...(world ? { practice: 'practice' } : {}),
          completion: complete(key),
          inputs: sourcesForInput,
          writes: { [win]: writes },
        },
      }
      scenarios[allocate(key, 'test')] = {
        instance,
        steps: [
          {
            request: { action: puzzle ? 'reset' : 'prepare' },
            expect: puzzle ? { outcome: null } : { state: { ready: true, round: 1 } },
          },
        ],
      }
      const back = allocate(key, 'back')
      actions[back] = [
        ...(world
          ? [
              {
                when: [eq('practice', true)],
                effects: [set('practice', false), scene('temporaryJourneys')],
              },
            ]
          : []),
        {
          when: [eq(complete(key), true), eq('pending', next)],
          effects: [set('pending', ''), scene(next)],
        },
        { when: [eq(complete(key), false)], effects: [scene(sceneId(event.at))] },
      ]
      const rows = 'slots' in event ? battleRows(g, event, title) : puzzle!.rows

      const instructions =
        'slots' in event
          ? 'Terrain · ' +
            event.terrain +
            ' · F front, M middle, R rear, W weakest, X crush, A sweep, H heal, S shell, D drain. Take positions, act once per crew member, then resolve.'
          : event.hint

      const blocks: Data[] = [
        {
          type: 'encounter-view',
          id: 'trial',
          encounter: instance,
          view: {
            title: title(key),
            instructions: instructions.slice(0, 240),
            finishLabel: 'Settle result',
            rows,
          },
        },
        control(back, 'Continue or return after leaving'),
      ]

      if ('rule' in event) blocks.unshift(text('clue', event.clue))

      if ('slots' in event)
        for (const slot of event.slots) {
          const image = art.get(slot.foe)

          if (image) blocks.push({ ...image, id: allocate(key, 'image-' + slot.key) })
        }

      screen(sceneId(key), title(key), blocks)
    }

    save('encounters/journey.json', {
      ...version,
      catalog: {
        presentations: [],
        effects: { victory: { tea: 'number', salve: 'number' }, solved: {} },
      },
      definitions,
      instances,
      libraries,
      scenarios,
    })
  }

  save('rules/journey.json', { state, actions })
  files['journey.css'] = Buffer.from(`.ancadeba-scene {
  --ge-scene-color: #163f41;
  --ge-scene-font-family: system-ui, sans-serif;
  --ge-scene-font-size: clamp(16px, 1.4cqw, 20px);
  --ge-scene-line-height: 1.48;
  --ge-scene-text-padding: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  overflow: auto;
  padding: clamp(18px, 5cqh, 56px) max(16px, calc(50cqw - 33rem));
  background: linear-gradient(90deg, #ddc69b 0 4px, transparent 4px), radial-gradient(ellipse at 60% 0, #fffdf2, #f3ead4);
  gap: 12px;
}
.ancadeba-scene > * { flex: 0 0 auto; }
.ancadeba-scene .ancadeba-save-import { min-height: 48px; }
.ancadeba-scene .ancadeba-button:focus-visible { outline: 3px solid #903e26; outline-offset: 3px; }
.ancadeba-scene .encounter-action { min-height: 44px; }
@container ge-scene (max-width: 430px) {
  .ancadeba-scene { padding-inline: 12px; }
  .ancadeba-scene .encounter-panel { padding-inline: 0; }
  .ancadeba-scene :is(button, p, span, div) { overflow-wrap: anywhere; }
}
.ancadeba-scene .ancadeba-text { overflow: visible; line-height: 1.55; }
.ancadeba-scene [data-component-id="title"] {
  font: normal clamp(32px, 5cqw, 57px)/1.12 Georgia, serif;
  letter-spacing: -.025em;
  padding: .18em 0 .36em;
  border-bottom: 1px solid #bcae8c;
}
.ancadeba-scene [data-component-id="stats"] {
  color: #893c26;
  font-size: .9em;
  font-weight: 650;
  letter-spacing: .03em;
}
.ancadeba-scene [data-component-id="notice"] { font-family: Georgia, serif; font-size: 1.08em; }
.ancadeba-scene .ancadeba-button {
  display: block;
  background: #fffaf0;
  color: #153c3c;
  text-align: left;
  border: 1px solid #c6b995;
  border-radius: 6px;
  min-height: 48px;
  padding: .72em 1em;
  font-weight: 550;
}
.ancadeba-scene .ancadeba-button:is(:hover, :focus-visible), .ancadeba-scene [data-component-id="begin"] {
  background: #153c3c;
  color: #fffaf0;
  outline-color: #903e26;
}
.ancadeba-scene .ancadeba-graphic { height: clamp(110px, 24cqh, 240px); }
.ancadeba-scene .ancadeba-encounter { flex: none; overflow: visible; }
.ancadeba-scene:has(.ancadeba-encounter) { padding-top: 16px; }
.ancadeba-scene:has(.ancadeba-encounter) .ancadeba-graphic { order: -1; height: 110px; }
.ancadeba-scene .ancadeba-encounter button:focus-visible { outline: 3px solid #b4532f; outline-offset: 3px; }
`)
  save('game.json', {
    stylesheet: 'journey.css',
    ...version,
    id: 'journey-' + m.game,
    title: gameTitle,
    version: '1',
    saving: { manual: 'anywhere', autosave: 'automatic', ...world?.policy },
    ...(world ? { playerTools: world.options } : {}),
    scenes,
    'initial-scene': menu,
    rules: ['journey'],
    ...(encounters.length ? { encounters: 'journey' } : {}),
    ...(pkg.files.length ? { assets: 'illustrations' } : {}),
  })
  save('source.json', {
    game: m.game,
    edition: m.edition,
    digest: pkg.digest,
    compiler: 'journey-1',
    pins: m.pins,
    targets: [...targets.values()],
  })

  return zipSync(files, { level: 1 })
}
