import type {
  EncounterView,
  EncounterCell,
  EncounterControl,
  EncounterActionRequest,
  EncounterValue,
} from '@ancadeba/schemas'
import type { IGameEncounters } from './gameEncounters.js'

export interface EncounterSelection {
  actor?: string
  target?: string
}

export interface EncounterTile {
  id: string
  label: string
  kind: EncounterCell['kind'] | 'card' | 'position'
  detail?: string
  disabled?: boolean
  pressed?: boolean
  artClass?: string
  meter?: { value: number; max: number }
  select?: { key: 'actor' | 'target'; slot: string }
  request?: EncounterActionRequest
  children?: EncounterTile[]
  page?: { index: number; count: number }
  feedback?: string
}

function read(labels: Record<string, string> | undefined, key: string) {
  return labels && Object.hasOwn(labels, key) ? labels[key]! : key
}

function format(value: EncounterValue | undefined) {
  if (Array.isArray(value)) return value.join(', ') || '—'

  if (typeof value === 'boolean') return value ? 'Yes' : 'No'

  return value === undefined ? '—' : String(value)
}

function requestFor(
  binding: EncounterControl,
  selection: EncounterSelection,
  extra?: Record<string, EncounterValue>,
): EncounterActionRequest {
  const actor = typeof binding.actor === 'string' ? binding.actor : binding.actor && selection.actor

  const target =
    typeof binding.target === 'string' ? binding.target : binding.target && selection.target

  return {
    action: binding.action,
    ...(actor && { actor }),
    ...(target && { target }),
    ...((binding.args || extra) && { args: { ...binding.args, ...extra } }),
  }
}

/** Project only public fields and declared participant attributes. Selection belongs to the view. */
export function presentEncounter(
  view: EncounterView,
  game: IGameEncounters,
  selected: EncounterSelection = {},
  pages: ReadonlyMap<string, number> = new Map(),
) {
  const run = game.publicState()

  if (!run) return
  const { state, phase, status } = run

  const visible = (item: EncounterCell) =>
    (!item.phase || item.phase === phase) &&
    (!item.visibleWhen || state[item.visibleWhen.field] === item.visibleWhen.equals)

  const cells = view.rows.flatMap((row) => row.cells)

  const names = Object.fromEntries(
    cells.flatMap((item) => (item.kind === 'participant' ? [[item.slot, item.label]] : [])),
  )

  const slots = (key: 'actor' | 'target') =>
    cells.flatMap((item) =>
      item.kind === 'participant' && item.select === key && visible(item) ? [item.slot] : [],
    )

  const permitted = { actor: new Set<string>(), target: new Set<string>() }
  const allowed = (request: EncounterActionRequest) => status === 'active' && game.check(request).ok

  function options(item: EncounterCell) {
    if (item.kind === 'action') return [{ binding: item, extra: undefined }]

    if ((item.kind !== 'cards' && item.kind !== 'board') || !item.play) return []

    return tokens(item)
      .filter((t) => !t.occupied)
      .map((t) => ({ binding: item.play!, extra: { [item.play!.argument]: t.argument } }))
  }

  const pageSize = 12

  function pageFor(id: string, length: number) {
    const count = Math.ceil(length / pageSize)
    const index = Math.max(0, Math.min(pages.get(id) ?? 0, count - 1))

    return { index, count }
  }

  function tokens(item: Extract<EncounterCell, { kind: 'cards' | 'board' }>) {
    const value = state[item.field]

    if (!Array.isArray(value)) return []

    if (item.kind === 'cards') {
      const offset = pageFor(item.id, value.length).index * pageSize

      return value.slice(offset, offset + pageSize).map((key, i) => ({
        label: read(item.names, key),
        occupied: false,
        argument: key,
        index: offset + i,
      }))
    }

    let remaining = 0

    return item.positions.map(({ label, value: key }, index) => {
      const occupied = value.includes(key)

      const argument =
        item.send === 'index' ? index : item.send === 'remainingIndex' ? remaining : key

      if (!occupied) remaining++

      return { label, occupied, argument, index }
    })
  }

  const actors = slots('actor')
  const targets = slots('target')

  for (const item of cells) {
    if (!visible(item)) continue

    for (const { binding, extra } of options(item)) {
      const chooseActor = typeof binding.actor === 'object'
      const chooseTarget = typeof binding.target === 'object'

      if (!chooseActor && !chooseTarget) continue

      for (const actor of chooseActor ? actors : [undefined]) {
        for (const target of chooseTarget ? targets : [undefined]) {
          if ((!actor || permitted.actor.has(actor)) && (!target || permitted.target.has(target)))
            continue

          if (
            !allowed(
              requestFor(binding, { ...(actor && { actor }), ...(target && { target }) }, extra),
            )
          )
            continue

          if (actor) permitted.actor.add(actor)

          if (target) permitted.target.add(target)
        }
      }
    }
  }

  const selection: EncounterSelection = {}

  for (const key of ['actor', 'target'] as const) {
    const wanted = selected[key]
    const first = permitted[key].values().next().value

    if (wanted && permitted[key].has(wanted)) selection[key] = wanted
    else if (first) selection[key] = first
  }

  function tile(item: EncounterCell): EncounterTile {
    const base = { kind: item.kind, id: item.id, label: item.label }

    switch (item.kind) {
      case 'value': {
        const value = state[item.field]

        return {
          ...base,
          detail: format(value),
          ...(item.max && typeof value === 'number' ? { meter: { value, max: item.max } } : {}),
        }
      }

      case 'participant': {
        const detail = Object.entries(item.fields ?? {})
          .map(([field, label]) => label + ' ' + format(game.participantField(item.slot, field)))
          .join(' · ')

        return {
          ...base,
          detail,
          ...(item.artClass && { artClass: item.artClass }),
          ...(item.select
            ? {
                select: { key: item.select, slot: item.slot },
                pressed: selection[item.select] === item.slot,
                disabled: !permitted[item.select].has(item.slot),
              }
            : {}),
        }
      }

      case 'action': {
        const request = requestFor(item, selection)
        const disabled = !allowed(request)

        return {
          ...base,
          request,
          disabled,
          ...(item.feedback && { feedback: item.feedback }),
          ...(disabled && item.unavailable && { detail: item.unavailable }),
        }
      }

      case 'cards':
      case 'board': {
        const children = tokens(item).map(({ label, occupied, argument, index }): EncounterTile => {
          const request =
            item.play && requestFor(item.play, selection, { [item.play.argument]: argument })

          return {
            kind: item.kind === 'cards' ? 'card' : 'position',
            id: item.id + '--' + index,
            label,
            ...(item.kind === 'board' && { pressed: occupied }),
            ...(request && { request, disabled: occupied || !allowed(request) }),
          }
        })

        const list = state[item.field]

        const page =
          item.kind === 'cards' && Array.isArray(list) && list.length > pageSize
            ? pageFor(item.id, list.length)
            : undefined

        return { ...base, children, ...(page && { page }) }
      }

      case 'forecast': {
        const plan = game.forecast(item.policy)

        if (!plan.ok) return { ...base, detail: '—' }

        const labels = plan.steps.map((step) =>
          [
            step.actor && read(names, step.actor),
            read(item.effects, step.effect),
            step.target && read(names, step.target),
          ]
            .filter(Boolean)
            .join(' '),
        )

        for (const [key, label] of Object.entries(item.changes ?? {})) {
          const before = state[key]
          const after = plan.state[key]

          if (typeof before === 'number' && typeof after === 'number' && before !== after)
            labels.push(label + ' ' + before + ' → ' + after)
        }

        return { ...base, detail: labels.join(' · ') || '—' }
      }
    }
  }

  const rows = view.rows
    .map((row) => ({
      heading: row.heading,
      columns: row.columns,
      cells: row.cells.filter(visible).map(tile),
    }))
    .filter((row) => row.cells.length)

  const result = game.result
  const outcome = result && read(view.outcomes, result.outcome)

  const detail = Object.entries(view.resultFields ?? {})
    .flatMap(([key, label]) =>
      result && Object.hasOwn(result.fields, key) ? [label + ' ' + format(result.fields[key])] : [],
    )
    .join(' · ')

  return {
    selection,
    rows,
    status,
    phase: phase && read(view.phases, phase),
    turn: run.turn && read(names, run.turn),
    outcome,
    detail,
  }
}
