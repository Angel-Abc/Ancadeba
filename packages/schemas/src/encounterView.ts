import { z } from 'zod'
import { gameIdSchema as id } from './gameId.js'
import { encounterRequestSourceSchema, type EncounterSetup } from './encounter.js'

const label = z.string().trim().min(1).max(240)
const labels = z.record(id, label)

const common = {
  id: id.refine(
    (key) =>
      !key.includes('--') &&
      ![
        'start',
        'close',
        'retry',
        'result',
        'feedback',
        'phase',
        'resume',
        'finish',
        'return',
        'cancel',
      ].includes(key),
    'Reserved encounter control ID',
  ),
  label,
  phase: id.optional(),
  visibleWhen: z
    .strictObject({ field: id, equals: z.union([z.boolean(), z.number(), z.string()]) })
    .optional(),
}

const slot = z.union([id, z.strictObject({ selected: z.literal(true) })])

const request = {
  action: id,
  actor: slot.optional(),
  target: slot.optional(),
  args: encounterRequestSourceSchema.shape.args,
}

const collection = {
  ...common,
  field: id,
  play: z.strictObject({ ...request, argument: id }).optional(),
}

const cell = z.discriminatedUnion('kind', [
  z.strictObject({
    ...common,
    kind: z.literal('value'),
    field: id,
    max: z.number().positive().optional(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal('participant'),
    slot: id,
    select: z.enum(['actor', 'target']).optional(),
    fields: labels.optional(),
    artClass: id.optional(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal('action'),
    ...request,
    unavailable: label.optional(),
    feedback: label.optional(),
  }),
  z.strictObject({ ...collection, kind: z.literal('cards'), names: labels.optional() }),
  z.strictObject({
    ...collection,
    kind: z.literal('board'),
    positions: z
      .array(z.strictObject({ value: id, label }))
      .min(1)
      .max(64),
    send: z.enum(['value', 'index', 'remainingIndex']).optional(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal('forecast'),
    policy: id,
    effects: labels.optional(),
    changes: labels.optional(),
  }),
])

export const encounterViewSchema = z
  .strictObject({
    title: label,
    instructions: label.optional(),
    startLabel: label.optional(),
    finishLabel: label.optional(),
    phases: labels.optional(),
    outcomes: labels.optional(),
    resultFields: labels.optional(),
    rows: z
      .array(
        z.strictObject({
          heading: label.optional(),
          columns: z.int().min(1).max(8).optional(),
          cells: z.array(cell).min(1).max(32),
        }),
      )
      .min(1)
      .max(24),
  })
  .superRefine((view, ctx) => {
    const ids = new Set<string>()
    view.rows.forEach((row, i) =>
      row.cells.forEach((item, j) => {
        if (ids.has(item.id))
          ctx.addIssue({
            code: 'custom',
            path: ['rows', i, 'cells', j, 'id'],
            message: 'Duplicate encounter control ID',
          })
        ids.add(item.id)

        if (
          item.kind === 'board' &&
          new Set(item.positions.map((p) => p.value)).size !== item.positions.length
        )
          ctx.addIssue({
            code: 'custom',
            path: ['rows', i, 'cells', j, 'positions'],
            message: 'Board position IDs must be unique',
          })
      }),
    )

    if (ids.size > 128)
      ctx.addIssue({ code: 'custom', path: ['rows'], message: 'At most 128 encounter controls' })
  })

export type EncounterView = z.infer<typeof encounterViewSchema>

export type EncounterCell = z.infer<typeof cell>

export type EncounterControl = Pick<
  Extract<EncounterCell, { kind: 'action' }>,
  keyof typeof request
>

type Path = (string | number)[]

/** Validate every reachable child once. Each active frame has its own layout. */
export function encounterComponentIssues(
  component: {
    encounter: string
    view: EncounterView
    childViews?: Record<string, EncounterView> | undefined
  },
  setups: ReadonlyMap<string, EncounterSetup> | undefined,
) {
  const issues = encounterViewIssues(component.view, setups?.get(component.encounter))
  const children = component.childViews ?? {}
  const seen = new Set<string>()
  const pending = [component.encounter]

  while (pending.length) {
    const id = pending.pop()!

    if (seen.has(id)) continue
    seen.add(id)

    for (const call of Object.values(setups?.get(id)?.instance.calls ?? {}))
      pending.push(call.instance)

    if (id !== component.encounter && !Object.hasOwn(children, id))
      issues.push({ path: ['childViews', id], message: 'Missing layout for a child encounter' })
  }

  for (const [id, view] of Object.entries(children)) {
    for (const issue of encounterViewIssues(view, setups?.get(id)))
      issues.push({ path: ['childViews', id, ...issue.path.slice(1)], message: issue.message })
  }

  return issues
}

/** Validate bindings against the effective definition, including local overrides. */
export function encounterViewIssues(view: EncounterView, setup: EncounterSetup | undefined) {
  const issues: { path: Path; message: string }[] = []

  function error(path: Path, message: string) {
    issues.push({ path, message })
  }

  if (!setup) {
    error(['encounter'], 'Unknown encounter instance')

    return issues
  }

  const { definition: d, instance } = setup
  const slots = instance.participants ?? {}
  const cells = view.rows.flatMap((row) => row.cells)

  const names = (
    map: Record<string, string> | undefined,
    known: Record<string, unknown>,
    path: Path,
  ) => {
    for (const key of Object.keys(map ?? {}))
      if (!Object.hasOwn(known, key)) error([...path, key], 'Unknown binding ' + key)
  }

  const publicField = (field: string, path: Path) => {
    const local = Object.hasOwn(d.state, field) ? d.state[field] : undefined

    if (!local || local.private) {
      error(path, 'Expected a public encounter field')

      return
    }

    return local.type
  }

  names(view.outcomes, d.outcomes, ['view', 'outcomes'])
  names(view.phases, Object.fromEntries((d.phases ?? []).map((id) => [id, true])), [
    'view',
    'phases',
  ])
  names(
    view.resultFields,
    Object.fromEntries(
      Object.values(d.outcomes).flatMap((outcome) => Object.entries(outcome.fields)),
    ),
    ['view', 'resultFields'],
  )
  view.rows.forEach((row, i) =>
    row.cells.forEach((item, j) => {
      const at = ['view', 'rows', i, 'cells', j]

      if (item.phase && !d.phases?.includes(item.phase)) error([...at, 'phase'], 'Unknown phase')

      if (
        item.visibleWhen &&
        publicField(item.visibleWhen.field, [...at, 'visibleWhen', 'field']) !==
          typeof item.visibleWhen.equals
      )
        error([...at, 'visibleWhen', 'equals'], 'Visibility requires a matching public scalar')

      if (item.kind === 'value') {
        const type = publicField(item.field, [...at, 'field'])

        if (item.max !== undefined && type !== 'number')
          error([...at, 'max'], 'Meters require numeric fields')

        return
      }

      if (item.kind === 'participant') {
        const participant = Object.hasOwn(slots, item.slot) ? slots[item.slot] : undefined

        if (!participant) error([...at, 'slot'], 'Unknown participant')
        else names(item.fields, participant.fields, [...at, 'fields'])

        return
      }

      if (item.kind === 'forecast') {
        const policy =
          d.policies && Object.hasOwn(d.policies, item.policy) ? d.policies[item.policy] : undefined

        if (!policy) error([...at, 'policy'], 'Unknown response policy')
        names(item.effects, d.namedEffects ?? {}, [...at, 'effects'])

        for (const key of Object.keys(item.changes ?? {}))
          if (publicField(key, [...at, 'changes', key]) !== 'number')
            error([...at, 'changes', key], 'Expected a public number')

        return
      }

      if (item.kind !== 'action' && publicField(item.field, [...at, 'field']) !== 'ids')
        error([...at, 'field'], 'Expected a public ID list')
      const binding = item.kind === 'action' ? item : item.play

      if (!binding) return
      const path = item.kind === 'action' ? at : [...at, 'play']

      const action = Object.hasOwn(d.actions, binding.action)
        ? d.actions[binding.action]
        : undefined

      if (d.timing?.events.some((event) => event.action === binding.action))
        error([...path, 'action'], 'Scheduled actions cannot be bound to player controls')

      if (!action) {
        error([...path, 'action'], 'Unknown encounter action')

        return
      }

      for (const key of ['actor', 'target'] as const) {
        const value = binding[key]
        const role = action[key]

        if (role === undefined && value === undefined) continue

        const matches = (id: string) =>
          role !== undefined && Object.hasOwn(slots, id) && slots[id]!.role === role

        if (
          !value ||
          !(typeof value === 'string'
            ? matches(value)
            : cells.some((c) => c.kind === 'participant' && c.select === key && matches(c.slot)))
        )
          error([...path, key], 'Expected a matching participant or selection')
      }

      const supplied = new Map(
        Object.entries(binding.args ?? {}).map(([id, v]) => [
          id,
          Array.isArray(v) ? 'ids' : typeof v,
        ]),
      )

      if ('argument' in binding) {
        if (supplied.has(binding.argument))
          error([...path, 'argument'], 'Duplicate action argument')
        supplied.set(
          binding.argument,
          item.kind === 'board' && item.send && item.send !== 'value' ? 'number' : 'string',
        )
      }

      for (const [name, type] of Object.entries(action.args ?? {})) {
        if (supplied.get(name) !== type)
          error([...path, 'args', name], 'Missing or mistyped argument')
        supplied.delete(name)
      }

      for (const name of supplied.keys()) error([...path, 'args', name], 'Unknown action argument')
    }),
  )

  return issues
}
