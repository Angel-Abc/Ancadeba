import { z } from 'zod'
import { gameIdSchema as id } from './gameId.js'
import { containsProtoKey } from './jsonKeys.js'
import {
  boundedEncounterSource,
  encounterFields,
  encounterScope,
  encounterExpressionSchema,
  encounterEffectsSchema,
  namedEffectSchema,
  triggerSchema,
} from './encounterProgram.js'
import { checkEncounterProgram } from './encounterValidation.js'

export const encounterListLimit = 50000
const version = z.literal('1.0.0')
const scalar = z.union([z.number(), z.string(), z.boolean()])
const value = z.union([scalar, z.array(id)])
const signature = encounterFields
const field = signature.valueType
const values = z.record(id, value)

const names = z
  .array(id)
  .min(1)
  .refine((xs) => new Set(xs).size === xs.length, 'IDs must be unique')

// Validate before z.record can drop a reserved JSON key.
export const encounterDocumentSchema = z
  .unknown()
  .refine(boundedEncounterSource, 'Encounter source exceeds depth 48 or 50000 entries')
  .refine((input) => !containsProtoKey(input), 'Reserved encounter key __proto__')

type Signature = z.infer<typeof signature>

type Values = z.infer<typeof values>

type Path = (string | number)[]

function lookup<T>(record: Record<string, T>, key: string) {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function kind(v: z.infer<typeof value>) {
  return Array.isArray(v) ? 'ids' : typeof v
}

function copyValue(v: z.infer<typeof value>) {
  return Array.isArray(v) ? [...v] : v
}

function error(ctx: z.RefinementCtx, path: Path, message: string) {
  ctx.addIssue({ code: 'custom', path, message })
}

function checkValues(ctx: z.RefinementCtx, path: Path, fields: Signature, actual: Values) {
  for (const [name, type] of Object.entries(fields)) {
    const v = lookup(actual, name)

    if (v === undefined) error(ctx, [...path, name], 'Missing ' + type + ' field')
    else if (kind(v) !== type)
      error(ctx, [...path, name], 'Expected ' + type + ', received ' + kind(v))
  }

  for (const name of Object.keys(actual)) {
    if (!Object.hasOwn(fields, name)) error(ctx, [...path, name], 'Unknown field')
  }
}

const role = z
  .strictObject({
    min: z.int().nonnegative(),
    max: z.int().positive(),
    fields: signature,
  })
  .refine((r) => r.min <= r.max, { path: ['max'], message: 'Maximum is below minimum' })

const local = z.strictObject({
  type: field,
  initial: z.union([value, z.strictObject({ input: id })]),
  private: z.boolean().optional(),
  bounds: z
    .strictObject({ min: z.number(), max: z.union([z.number(), z.strictObject({ input: id })]) })
    .optional(),
})

const action = z.strictObject({
  phase: id.optional(),
  selector: id.optional(),
  policy: id.optional(),
  ...encounterScope,
  advancePhase: z.literal(true).optional(),
  endTurn: z.literal(true).optional(),
  resolve: z
    .array(
      z.strictObject({
        when: encounterExpressionSchema,
        outcome: id,
        fields: z.record(id, encounterExpressionSchema),
      }),
    )
    .min(1)
    .max(64)
    .optional(),
  requires: encounterExpressionSchema.optional(),
  effects: encounterEffectsSchema.optional(),
  when: z.strictObject({ state: id, equals: scalar }).optional(),
})

// Libraries share the very same member schemas as fully composed definitions.
export const encounterMembersSchema = z.strictObject({
  inputs: signature,
  state: z.record(id, local),
  roles: z.record(id, role).optional(),
  actions: z.record(id, action),
  namedEffects: z.record(id, namedEffectSchema).optional(),
  triggers: z.record(id, z.array(triggerSchema).min(1).max(64)).optional(),
  selectors: z.record(id, z.strictObject({ role: id, when: encounterExpressionSchema })).optional(),
  policies: z
    .record(
      id,
      z
        .array(
          z.strictObject({
            effect: id,
            when: encounterExpressionSchema.optional(),
            selector: id.optional(),
          }),
        )
        .min(1)
        .max(64),
    )
    .optional(),
  outcomes: z.record(id, z.strictObject({ phase: id.optional(), fields: signature })),
})

export const encounterHeaderSchema = z.strictObject({
  phases: names.optional(),
  seedInput: id.optional(),
  timing: z
    .strictObject({
      startPaused: z.boolean().optional(),
      events: z
        .array(z.strictObject({ atMs: z.int().positive().max(3600000), action: id }))
        .min(1)
        .max(128),
    })
    .optional(),
  entryRequires: encounterExpressionSchema.optional(),
})

export const encounterDefinitionSchema = encounterDocumentSchema
  .pipe(
    z.strictObject({
      'schema-version': version,
      id,
      ...encounterHeaderSchema.shape,
      ...encounterMembersSchema.shape,
    }),
  )
  .superRefine((definition, ctx) => {
    checkEncounterProgram(definition, ctx)
    definition.timing?.events.forEach(({ action, atMs }, index, events) => {
      const path = ['timing', 'events', index]

      if (index && atMs < events[index - 1]!.atMs)
        error(ctx, [...path, 'atMs'], 'Events must be in chronological order')
      const move = lookup(definition.actions, action)

      if (
        !move ||
        move.actor ||
        move.target ||
        move.selector ||
        move.phase ||
        move.when ||
        move.requires !== undefined ||
        move.policy ||
        Object.keys(move.args ?? {}).length
      )
        error(
          ctx,
          [...path, 'action'],
          'Expected an unconditional action without participants, policy or arguments',
        )
      else if (!move.effects && !move.resolve && !move.advancePhase && !move.endTurn)
        error(ctx, [...path, 'action'], 'Scheduled action has no effects')
      else if (index === events.length - 1 && move.resolve?.at(-1)?.when !== true)
        error(
          ctx,
          [...path, 'action'],
          'The final event must resolve with an unconditional fallback',
        )
    })

    for (const [name, { initial, type, bounds }] of Object.entries(definition.state)) {
      if (bounds) {
        if (
          type !== 'number' ||
          (typeof bounds.max === 'number'
            ? bounds.min > bounds.max
            : lookup(definition.inputs, bounds.max.input) !== 'number')
        )
          error(ctx, ['state', name, 'bounds'], 'Expected ordered numeric bounds')
        else if (
          typeof initial === 'number' &&
          (initial < bounds.min || (typeof bounds.max === 'number' && initial > bounds.max))
        )
          error(ctx, ['state', name, 'initial'], 'Outside local bounds')
      }

      const ref = typeof initial === 'object' && !Array.isArray(initial)
      const actual = ref ? lookup(definition.inputs, initial.input) : kind(initial)

      if (actual !== type)
        error(
          ctx,
          ['state', name, 'initial'],
          actual === undefined ? 'Unknown input' : 'Expected ' + type + ', received ' + actual,
        )
    }

    for (const section of ['actions', 'outcomes'] as const) {
      if (!Object.keys(definition[section]).length)
        error(ctx, [section], 'Declare at least one entry')

      for (const [name, entry] of Object.entries(definition[section])) {
        if (entry.phase !== undefined && !definition.phases?.includes(entry.phase))
          error(ctx, [section, name, 'phase'], 'Unknown phase ' + entry.phase)
      }
    }

    for (const [name, move] of Object.entries(definition.actions)) {
      if (move.when) {
        const type = lookup(definition.state, move.when.state)?.type

        if (!type)
          error(ctx, ['actions', name, 'when', 'state'], 'Unknown state ' + move.when.state)
        else if (type !== kind(move.when.equals))
          error(ctx, ['actions', name, 'when', 'equals'], 'Expected ' + type)
      }
    }
  })

export type EncounterDefinition = z.infer<typeof encounterDefinitionSchema>

// Destination argument -> result field. Null explicitly discards the outcome in the caller.
const route = z.strictObject({ effect: id, bindings: z.record(id, id) }).nullable()

export const encounterParticipantSchema = z.strictObject({ role: id, fields: values })

/** A pending parent action waits for the selected child instead of executing on entry. */
export const encounterCallSchema = z.strictObject({
  instance: id,
  inputs: z
    .record(
      id,
      z.union([
        z.strictObject({ input: id }),
        z.strictObject({ state: id }),
        z.strictObject({ arg: id }),
        z.strictObject({ value }),
      ]),
    )
    .optional(),
  outcomes: z.record(
    id,
    z.record(id, z.union([z.strictObject({ field: id }), z.strictObject({ value })])),
  ),
})

export type EncounterCall = z.infer<typeof encounterCallSchema>

// Bind trusted placement inputs and typed campaign effects to declared top-level story fields.
// A null route (loss) has no campaign writes. The completion guard is committed with the reward.
const encounterCampaign = z.strictObject({
  completion: id,
  practice: id.optional(),
  inputs: z.record(id, id),
  writes: z.record(
    id,
    z
      .array(
        z.strictObject({
          to: id,
          operation: z.enum(['set', 'add']),
          from: z.union([z.strictObject({ arg: id }), z.strictObject({ value: scalar })]),
        }),
      )
      .max(64),
  ),
})

export const encounterPlacementSchema = z.strictObject({
  campaign: encounterCampaign.optional(),
  definition: id,
  inputs: values,
  participants: z.record(id, encounterParticipantSchema).optional(),
  presentation: id.optional(),
  turnOrder: names.optional(),
  routes: z.record(id, route),
  calls: z.record(id, encounterCallSchema).optional(),
})

export const encounterInstanceSchema = encounterDocumentSchema.pipe(
  z.strictObject({ 'schema-version': version, id, ...encounterPlacementSchema.shape }),
)

export type EncounterInstance = z.infer<typeof encounterInstanceSchema>

export const encounterCatalogSchema = z.strictObject({
  presentations: z.array(id).refine((xs) => new Set(xs).size === xs.length, 'IDs must be unique'),
  effects: z.record(id, signature),
})

export const encounterSetupSchema = encounterDocumentSchema
  .pipe(
    z.strictObject({
      definition: encounterDefinitionSchema,
      instance: encounterInstanceSchema,
      catalog: encounterCatalogSchema,
    }),
  )
  .superRefine(({ definition, instance, catalog }, ctx) => {
    for (const { action } of definition.timing?.events ?? []) {
      if (Object.hasOwn(instance.calls ?? {}, action))
        error(ctx, ['instance', 'calls', action], 'Scheduled actions cannot call children')
    }

    if (instance.campaign) {
      const { inputs, completion, writes } = instance.campaign

      for (const field of Object.keys(inputs)) {
        const v = lookup(instance.inputs, field)

        if (v === undefined || Array.isArray(v))
          error(ctx, ['instance', 'campaign', 'inputs', field], 'Expected a declared scalar input')
      }

      for (const route of Object.values(instance.routes)) {
        if (route && !lookup(writes, route.effect))
          error(ctx, ['instance', 'campaign', 'writes', route.effect], 'Missing campaign effect')
      }

      for (const [name, list] of Object.entries(writes)) {
        const path = ['instance', 'campaign', 'writes', name]
        const effect = lookup(catalog.effects, name)

        if (!effect) error(ctx, path, 'Unknown campaign effect')
        const used = new Set([completion])

        for (const [i, w] of list.entries()) {
          const type = 'arg' in w.from ? lookup(effect ?? {}, w.from.arg) : typeof w.from.value

          if (!type || type === 'ids' || (w.operation === 'add' && type !== 'number'))
            error(ctx, [...path, i], 'Invalid campaign argument')

          if (used.has(w.to)) error(ctx, [...path, i], 'Duplicate campaign destination')
          used.add(w.to)
        }
      }
    }

    if (instance.definition !== definition.id)
      error(ctx, ['instance', 'definition'], 'Unknown definition ' + instance.definition)

    if (
      instance.presentation !== undefined &&
      !catalog.presentations.includes(instance.presentation)
    )
      error(ctx, ['instance', 'presentation'], 'Unknown presentation ' + instance.presentation)
    checkValues(ctx, ['instance', 'inputs'], definition.inputs, instance.inputs)
    // Multiple locals can refer to the same input. Bound the expanded draft before copying it.
    let slots = 0

    for (const [name, { initial, bounds }] of Object.entries(definition.state)) {
      const entry =
        typeof initial === 'object' && !Array.isArray(initial)
          ? lookup(instance.inputs, initial.input)
          : initial

      if (Array.isArray(entry)) slots += entry.length

      if (bounds) {
        const maximum =
          typeof bounds.max === 'number' ? bounds.max : lookup(instance.inputs, bounds.max.input)

        if (typeof maximum !== 'number' || maximum < bounds.min)
          error(
            ctx,
            ['instance', 'inputs', typeof bounds.max === 'number' ? name : bounds.max.input],
            'Expected ordered numeric bounds',
          )
        else if (typeof entry === 'number' && (entry < bounds.min || entry > maximum))
          error(
            ctx,
            [
              'instance',
              'inputs',
              typeof initial === 'object' && !Array.isArray(initial) ? initial.input : name,
            ],
            'Outside bounds of ' + name,
          )
      }
    }

    for (const participant of Object.values(instance.participants ?? {})) {
      for (const field of Object.values(participant.fields))
        if (Array.isArray(field)) slots += field.length
    }

    if (slots > encounterListLimit)
      error(ctx, ['instance'], 'Expanded encounter collections exceed the ID limit')

    if (
      definition.seedInput &&
      !z.uint32().safeParse(lookup(instance.inputs, definition.seedInput)).success
    )
      error(ctx, ['instance', 'inputs', definition.seedInput], 'Expected an unsigned 32-bit seed')

    if (!instance.turnOrder && Object.values(definition.actions).some((move) => move.endTurn))
      error(ctx, ['instance', 'turnOrder'], 'Turn-ending actions require a turn order')
    instance.turnOrder?.forEach((actor, i) => {
      if (!lookup(instance.participants ?? {}, actor))
        error(ctx, ['instance', 'turnOrder', i], 'Unknown participant ' + actor)
    })

    const counts = new Map<string, number>()

    for (const [name, p] of Object.entries(instance.participants ?? {})) {
      const spec = lookup(definition.roles ?? {}, p.role)

      if (!spec) error(ctx, ['instance', 'participants', name, 'role'], 'Unknown role ' + p.role)
      else {
        checkValues(ctx, ['instance', 'participants', name, 'fields'], spec.fields, p.fields)
        counts.set(p.role, (counts.get(p.role) ?? 0) + 1)
      }
    }

    for (const [name, spec] of Object.entries(definition.roles ?? {})) {
      const count = counts.get(name) ?? 0

      if (count < spec.min || count > spec.max)
        error(
          ctx,
          ['instance', 'participants'],
          'Role ' + name + ' requires ' + spec.min + ' to ' + spec.max + ' participants',
        )
    }

    for (const outcome of Object.keys(definition.outcomes)) {
      if (!Object.hasOwn(instance.routes, outcome))
        error(ctx, ['instance', 'routes', outcome], 'Missing outcome route')
    }

    for (const [name, binding] of Object.entries(instance.routes)) {
      const outcome = lookup(definition.outcomes, name)
      const path = ['instance', 'routes', name]

      if (!outcome) {
        error(ctx, path, 'Unknown outcome ' + name)
        continue
      }

      if (!binding) continue
      const target = lookup(catalog.effects, binding.effect)

      if (!target) {
        error(ctx, [...path, 'effect'], 'Unknown campaign effect ' + binding.effect)
        continue
      }

      for (const [key, type] of Object.entries(target)) {
        const source = lookup(binding.bindings, key)
        const actual = source === undefined ? undefined : lookup(outcome.fields, source)

        if (!actual)
          error(
            ctx,
            [...path, 'bindings', key],
            source === undefined ? 'Missing effect argument' : 'Unknown result field ' + source,
          )
        else if (actual !== type)
          error(ctx, [...path, 'bindings', key], 'Expected ' + type + ', received ' + actual)
      }

      for (const key of Object.keys(binding.bindings)) {
        if (!Object.hasOwn(target, key))
          error(ctx, [...path, 'bindings', key], 'Unknown effect argument')
      }
    }
  })

export type EncounterSetup = z.infer<typeof encounterSetupSchema>

/** Compile a fresh entry snapshot. Never write resolved values back to the authored source. */
export function snapshotValidatedEncounter({ definition, instance }: EncounterSetup) {
  const state: Values = {}

  for (const [key, { initial }] of Object.entries(definition.state)) {
    const v =
      typeof initial === 'object' && !Array.isArray(initial)
        ? instance.inputs[initial.input]!
        : initial

    state[key] = copyValue(v)
  }

  return {
    id: instance.id,
    definitionId: definition.id,
    phases: definition.phases ?? [],
    phase: definition.phases?.[0],
    turnOrder: instance.turnOrder ?? [],
    turn: instance.turnOrder?.[0],
    randomState: definition.seedInput ? z.uint32().parse(instance.inputs[definition.seedInput]) : 0,
    state,
    inputs: instance.inputs,
    participants: instance.participants ?? {},
    presentation: instance.presentation,
    entryRequires: definition.entryRequires,
    actions: definition.actions,
    ...(definition.timing && { timing: definition.timing }),
    selectors: definition.selectors ?? {},
    policies: definition.policies ?? {},
    namedEffects: definition.namedEffects ?? {},
    triggers: definition.triggers ?? {},
    bounds: Object.fromEntries(
      Object.entries(definition.state).flatMap(([key, local]) =>
        local.bounds
          ? [
              [
                key,
                {
                  min: local.bounds.min,
                  max:
                    typeof local.bounds.max === 'number'
                      ? local.bounds.max
                      : z.number().parse(instance.inputs[local.bounds.max.input]),
                },
              ] as const,
            ]
          : [],
      ),
    ),
    outcomes: definition.outcomes,
    routes: instance.routes,
    publicFields: Object.keys(definition.state).filter((key) => !definition.state[key]?.private),
  }
}

export const resolvedEncounterSchema = encounterSetupSchema.transform(snapshotValidatedEncounter)

export type ResolvedEncounter = z.infer<typeof resolvedEncounterSchema>

/** Project only declared public locals. The entry snapshot also contains author-only inputs. */
export function publicEncounterState(view: ResolvedEncounter): Values {
  const visible: Values = {}

  for (const key of view.publicFields) {
    const v = lookup(view.state, key)

    if (v !== undefined) visible[key] = copyValue(v)
  }

  return visible
}

export const encounterRequestSourceSchema = z.strictObject({
  action: id,
  actor: id.optional(),
  target: id.optional(),
  args: values.optional(),
})

const requestSchema = encounterDocumentSchema.pipe(encounterRequestSourceSchema)

/** Validate request shape, phase, role and equality flags. EncounterActions checks typed expressions. */
export function encounterActionSchemaFor(view: ResolvedEncounter, staticOnly = false) {
  return requestSchema.superRefine((request, ctx) => {
    const move = lookup(view.actions, request.action)

    if (!move) {
      error(ctx, ['action'], 'Unknown action ' + request.action)

      return
    }

    if (!staticOnly && move.phase !== undefined && move.phase !== view.phase)
      error(ctx, ['action'], 'Requires phase ' + move.phase)

    for (const key of ['actor', 'target'] as const) {
      const who = request[key]
      const role = move[key]

      if (role === undefined) {
        if (who !== undefined) error(ctx, [key], 'Unexpected ' + key)
      } else if (!who || lookup(view.participants, who)?.role !== role)
        error(ctx, [key], 'Expected participant in role ' + role)
    }

    if (!staticOnly && move.actor && view.turn && request.actor !== view.turn)
      error(ctx, ['actor'], 'Current turn belongs to ' + view.turn)
    checkValues(ctx, ['args'], move.args ?? {}, request.args ?? {})

    if (!staticOnly && move.when && lookup(view.state, move.when.state) !== move.when.equals)
      error(ctx, ['action'], 'Unmet condition on ' + move.when.state)
  })
}

export type EncounterActionRequest = z.infer<ReturnType<typeof encounterActionSchemaFor>>

/** Validate a candidate result and prepare the caller's arguments. No campaign writes. */
export function encounterResultSchemaFor(view: ResolvedEncounter) {
  return encounterDocumentSchema
    .pipe(z.strictObject({ outcome: id, fields: values }))
    .superRefine((result, ctx) => {
      const outcome = lookup(view.outcomes, result.outcome)

      if (!outcome) {
        error(ctx, ['outcome'], 'Unknown outcome ' + result.outcome)

        return
      }

      if (outcome.phase !== undefined && outcome.phase !== view.phase)
        error(ctx, ['outcome'], 'Requires phase ' + outcome.phase)
      checkValues(ctx, ['fields'], outcome.fields, result.fields)
      const route = lookup(view.routes, result.outcome)
      let slots = 0

      for (const field of Object.values(route?.bindings ?? {})) {
        const value = lookup(result.fields, field)

        if (Array.isArray(value)) slots += value.length
      }

      if (slots > encounterListLimit)
        error(ctx, ['fields'], 'Expanded campaign arguments exceed the ID limit')
    })
    .transform((result) => {
      const route = lookup(view.routes, result.outcome)

      const campaign = route
        ? {
            effect: route.effect,
            args: Object.fromEntries(
              Object.entries(route.bindings).map(([key, field]) => [
                key,
                copyValue(result.fields[field]!),
              ]),
            ),
          }
        : null

      return { result, campaign }
    })
}

export type EncounterResolution = z.infer<ReturnType<typeof encounterResultSchemaFor>>

// A save carries data only. Re-evaluate the requests against the game's trusted setup on load.
export const encounterActionLimit = 2048

const frame = z.strictObject({
  state: values,
  participants: z.record(id, z.strictObject({ role: id, fields: values })),
  phase: id.nullable(),
  turn: id.nullable(),
  randomState: z.uint32(),
})

// The root counts as one level. Replay has a global bound as well as a per-frame bound.
export const encounterDepthLimit = 4
export const encounterJournalLimit = encounterActionLimit * encounterDepthLimit

const journalEntry = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('act'),
    request: requestSchema,
    childVersion: z.string().length(16).optional(),
  }),
  z.strictObject({ type: z.literal('return'), token: id }),
  z.strictObject({ type: z.literal('cancel'), token: id }),
  z.strictObject({ type: z.literal('retry') }),
  z.strictObject({ type: z.literal('time'), toMs: z.int().positive().max(3600000) }),
  z.strictObject({ type: z.literal('pause'), paused: z.boolean() }),
  z.strictObject({ type: z.literal('mode'), stepMode: z.boolean() }),
  z.strictObject({ type: z.literal('step') }),
])

export type EncounterJournalEntry = z.infer<typeof journalEntry>

const savedRun = z.strictObject({
  run: id,
  instance: id,
  definition: id,
  contentVersion: z.string().length(16),
  inputs: values,
  turnOrder: z.array(id),
  entry: frame,
  frame,
  requests: z.array(requestSchema).max(encounterActionLimit),
  paused: z.boolean(),
  timer: z
    .strictObject({
      elapsedMs: z.int().nonnegative().max(3600000),
      next: z.int().nonnegative().max(128),
      stepMode: z.boolean(),
      failed: z.string().optional(),
    })
    .optional(),
  result: z.strictObject({ outcome: id, fields: values }).nullable(),
})

export const savedEncountersSchema = z
  .unknown()
  .refine((input) => !containsProtoKey(input), 'Reserved encounter save key')
  .pipe(
    z.strictObject({
      version: z.literal(1),
      closed: z
        .array(id)
        .refine((ids) => new Set(ids).size === ids.length, 'Duplicate encounter receipt'),
      current: savedRun
        .extend({
          callers: z
            .array(savedRun.extend({ pending: requestSchema }))
            .max(encounterDepthLimit - 1),
          journal: z.array(journalEntry).max(encounterJournalLimit).optional(),
        })
        .optional(),
    }),
  )
  .superRefine((save, ctx) => {
    if (
      save.current?.callers.some(
        (c) => save.closed.includes(c.run) || c.paused || c.result !== null,
      )
    )
      error(ctx, ['current', 'callers'], 'Expected active suspended callers')

    if (save.current && save.closed.includes(save.current.run))
      error(ctx, ['current', 'run'], 'Encounter already closed')
  })

export type SavedEncounters = z.infer<typeof savedEncountersSchema>
