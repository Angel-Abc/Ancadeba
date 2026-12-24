import { checkEncounterCalls } from './encounterCalls.js'
import { encounterScenarioSchema, validateScenario } from './encounterScenario.js'
import { z } from 'zod'
import { gameIdSchema as id } from './gameId.js'
import {
  encounterCatalogSchema,
  encounterDefinitionSchema,
  encounterDocumentSchema,
  encounterHeaderSchema,
  encounterMembersSchema,
  encounterParticipantSchema,
  encounterPlacementSchema,
  encounterSetupSchema,
  type EncounterSetup,
} from './encounter.js'
import type { EncounterValue } from './encounterProgram.js'

const values = encounterPlacementSchema.shape.inputs

const overrides = encounterMembersSchema
  .pick({
    state: true,
    actions: true,
    namedEffects: true,
    triggers: true,
    selectors: true,
    policies: true,
  })
  .partial()

// Author extensions travel with source, never with the executable setup or its save fingerprint.
const metadata = z.record(z.string(), z.json()).optional()

const library = z.strictObject({
  metadata,
  uses: z
    .array(id)
    .max(64)
    .refine((ids) => new Set(ids).size === ids.length, 'Duplicate library')
    .optional(),
  rules: encounterMembersSchema.partial().optional(),
  defaults: values.optional(),
  templates: z.record(id, encounterParticipantSchema).optional(),
})

export const encounterLibrarySchema = encounterDocumentSchema.pipe(library)

const definition = library.extend({
  ...encounterHeaderSchema.shape,
  overrides: overrides.optional(),
})

const placement = encounterPlacementSchema.extend({
  metadata,
  inputs: values.optional(),
  participants: z
    .record(
      id,
      z.union([
        encounterParticipantSchema,
        z.strictObject({ template: id, overrides: values.optional() }),
      ]),
    )
    .optional(),
  overrides: overrides.optional(),
})

/** Structural schema for command discovery. Use encounterProjectSchema to validate the complete graph. */
export const encounterProjectSourceSchema = z.strictObject({
  metadata,
  'schema-version': z.literal('1.0.0'),
  libraries: z.record(id, library),
  definitions: z.record(id, definition),
  instances: z.record(id, placement),
  catalog: encounterCatalogSchema,
  scenarios: z.record(id, encounterScenarioSchema).optional(),
})

const source = encounterDocumentSchema.pipe(encounterProjectSourceSchema)

export type EncounterLibrary = z.infer<typeof encounterLibrarySchema>

export type EncounterProject = z.infer<typeof source>

type MemberOverrides = z.infer<typeof overrides>

type Members = NonNullable<EncounterLibrary['rules']>

type Origins = Map<string, string[]>

type Path = (string | number)[]

export interface EncounterInspection {
  /** Dependency order. Each library contributes at most once, even in a diamond. */
  libraries: readonly string[]
  /** Resolved setup path -> authored paths, from initial declaration to effective value. */
  origins: ReadonlyMap<string, readonly string[]>
}

function problem(ctx: z.RefinementCtx, path: Path, message: string) {
  ctx.addIssue({ code: 'custom', path, message })
}

function own<T>(record: Record<string, T>, key: string) {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

// Resolve a bounded, ordered dependency graph once, including currently unused libraries.
function dependencies(project: EncounterProject, ctx: z.RefinementCtx) {
  const paths = new Map<string, string[]>()
  const stack = new Set<string>()
  const depths = new Map<string, number>()

  function visit(name: string, at: Path): string[] {
    const cached = paths.get(name)

    if (cached) return cached
    const lib = own(project.libraries, name)

    if (!lib || stack.has(name) || stack.size >= 32) {
      problem(
        ctx,
        at,
        !lib
          ? 'Unknown library ' + name
          : stack.has(name)
            ? 'Circular library reference ' + [...stack, name].join(' -> ')
            : 'Library depth exceeds 32',
      )

      return []
    }

    stack.add(name)
    const ordered = collect(lib, ['libraries', name])
    stack.delete(name)
    const depth = 1 + Math.max(0, ...(lib.uses ?? []).map((dep) => depths.get(dep) ?? 0))

    if (depth > 32) problem(ctx, at, 'Library depth exceeds 32')
    depths.set(name, depth)
    ordered.push(name)
    paths.set(name, ordered)

    return ordered
  }

  function collect(layer: EncounterLibrary, at: Path) {
    const ordered = new Set<string>()

    for (const [i, name] of (layer.uses ?? []).entries()) {
      for (const dependency of visit(name, [...at, 'uses', i])) {
        ordered.add(dependency)

        if (ordered.size > 128) {
          problem(ctx, [...at, 'uses'], 'Encounter uses more than 128 libraries')

          return []
        }
      }
    }

    return [...ordered]
  }

  for (const name of Object.keys(project.libraries)) visit(name, ['libraries', name])

  return collect
}

function recordOrigin(origins: Origins, key: string, path: Path) {
  origins.set(key, [...(origins.get(key) ?? []), path.join('.')])
}

// The first declaration owns the key. Imports and local declarations never silently overwrite it.
function declare<T>(
  out: Record<string, T>,
  entries: Record<string, T>,
  prefix: string,
  at: Path,
  origins: Origins,
  ctx: z.RefinementCtx,
) {
  for (const [name, value] of Object.entries(entries)) {
    const key = prefix + '.' + name

    if (Object.hasOwn(out, name)) {
      problem(
        ctx,
        [...at, name],
        'Conflicting declaration of ' + key + ' from ' + origins.get(key)?.[0],
      )
      continue
    }

    out[name] = value
    recordOrigin(origins, key, [...at, name])
  }
}

function replaceMembers(
  base: Members,
  changes: MemberOverrides | undefined,
  at: Path,
  origins: Origins,
  ctx: z.RefinementCtx,
) {
  const result = { ...base }

  for (const section of [
    'actions',
    'state',
    'triggers',
    'namedEffects',
    'selectors',
    'policies',
  ] as const) {
    const replacements = changes?.[section]

    if (!replacements) continue
    const members = new Map<string, unknown>(Object.entries(base[section] ?? {}))

    for (const [name, value] of Object.entries(replacements)) {
      const path = [...at, 'overrides', section, name]

      if (!members.has(name)) {
        problem(ctx, path, 'Override requires an existing ' + section + ' member')
        continue
      }

      members.set(name, value)
      recordOrigin(origins, 'definition.' + section + '.' + name, path)
    }

    Object.assign(result, { [section]: Object.fromEntries(members) })
  }

  for (const [name, local] of Object.entries(changes?.state ?? {})) {
    const old = base.state && own(base.state, name)

    if (old && old.type !== local.type)
      problem(ctx, [...at, 'overrides', 'state', name, 'type'], 'Cannot change the local type')
  }

  for (const section of ['actions', 'namedEffects'] as const) {
    for (const [name, item] of Object.entries(changes?.[section] ?? {})) {
      const previous = base[section]?.[name]

      if (!previous) continue
      const args = Object.entries(previous.args ?? {})

      if (
        item.actor !== previous.actor ||
        item.target !== previous.target ||
        args.length !== Object.keys(item.args ?? {}).length ||
        args.some(([key, type]) => item.args?.[key] !== type)
      )
        problem(
          ctx,
          [...at, 'overrides', section, name],
          'Cannot change actor, target or argument contract',
        )
    }
  }

  return result
}

function checkFields(
  fields: Record<string, EncounterValue>,
  types: Record<string, string>,
  path: Path,
  ctx: z.RefinementCtx,
) {
  for (const [key, value] of Object.entries(fields)) {
    const expected = own(types, key)

    if (!expected || expected !== (Array.isArray(value) ? 'ids' : typeof value))
      problem(ctx, [...path, key], expected ? 'Expected ' + expected : 'Unknown field')
  }
}

function compose(project: EncounterProject, name: string, libs: string[], ctx: z.RefinementCtx) {
  const def = project.definitions[name]!
  const at = ['definitions', name]
  const origins: Origins = new Map()
  const defaults: Record<string, EncounterValue> = {}
  const templates: NonNullable<EncounterLibrary['templates']> = {}
  const sections: Record<string, Record<string, unknown>> = {}

  function layer(entry: EncounterLibrary, path: Path) {
    declare(defaults, entry.defaults ?? {}, 'instance.inputs', [...path, 'defaults'], origins, ctx)
    declare(templates, entry.templates ?? {}, 'templates', [...path, 'templates'], origins, ctx)

    for (const [key, members] of Object.entries(entry.rules ?? {})) {
      if (members)
        declare(
          (sections[key] ??= {}),
          members,
          'definition.' + key,
          [...path, 'rules', key],
          origins,
          ctx,
        )
    }
  }

  for (const lib of libs) layer(project.libraries[lib]!, ['libraries', lib])
  layer(def, at)

  const members = encounterMembersSchema.parse({
    inputs: {},
    actions: {},
    state: {},
    outcomes: {},
    ...sections,
  })

  for (const key of ['phases', 'entryRequires', 'seedInput', 'timing'] as const) {
    if (def[key] !== undefined) recordOrigin(origins, 'definition.' + key, [...at, key])
  }

  recordOrigin(origins, 'definition.id', at)

  const body = {
    'schema-version': project['schema-version'],
    id: name,
    ...(def.phases && { phases: def.phases }),
    ...(def.entryRequires !== undefined && { entryRequires: def.entryRequires }),
    ...(def.seedInput && { seedInput: def.seedInput }),
    ...(def.timing && { timing: def.timing }),
    ...replaceMembers(members, def.overrides, at, origins, ctx),
  }

  for (const [key, value] of Object.entries(defaults)) {
    const location = origins.get('instance.inputs.' + key)![0]!.split('.')
    checkFields({ [key]: value }, members.inputs, location.slice(0, -1), ctx)
  }

  for (const [key, participant] of Object.entries(templates)) {
    const role = own(members.roles ?? {}, participant.role)
    const location = origins.get('templates.' + key)![0]!.split('.')

    if (!role) problem(ctx, [...location, 'role'], 'Unknown role ' + participant.role)
    else {
      checkFields(participant.fields, role.fields, [...location, 'fields'], ctx)

      for (const field of Object.keys(role.fields))
        if (!Object.hasOwn(participant.fields, field))
          problem(ctx, [...location, 'fields', field], 'Missing template field')
    }
  }

  const parsed = encounterDefinitionSchema.safeParse(body)

  if (!parsed.success) {
    forward(parsed.error, ctx, origins, at, ['definition'])

    return
  }

  return { definition: parsed.data, defaults, templates, origins, libs }
}

/** For descendant fields, use the closest authored parent and append the remaining path. */
export function encounterOrigins(
  inspection: Pick<EncounterInspection, 'origins'>,
  path: string,
): string[] {
  const parts = path.split('.')

  for (let n = parts.length; n > 0; n--) {
    const found = inspection.origins.get(parts.slice(0, n).join('.'))

    if (found) return found.map((p) => [p, ...parts.slice(n)].join('.'))
  }

  return []
}

function forward(
  error: z.ZodError,
  ctx: z.RefinementCtx,
  origins: Origins,
  at: Path,
  prefix: string[] = [],
) {
  for (const issue of error.issues) {
    const path = [...prefix, ...issue.path.map(String)]
    const authored = encounterOrigins({ origins }, path.join('.')).at(-1)
    problem(ctx, authored?.split('.') ?? [...at, ...path], issue.message)
  }
}

function place(
  name: string,
  item: z.infer<typeof placement>,
  base: NonNullable<ReturnType<typeof compose>>,
  catalog: EncounterSetup['catalog'],
  ctx: z.RefinementCtx,
) {
  const at = ['instances', name]
  const origins = new Map(base.origins)
  const participants: NonNullable<EncounterSetup['instance']['participants']> = {}

  for (const [key, participant] of Object.entries(item.participants ?? {})) {
    const path = [...at, 'participants', key]
    const resolved = 'instance.participants.' + key

    if ('template' in participant) {
      const template = own(base.templates, participant.template)

      if (!template) {
        problem(ctx, [...path, 'template'], 'Unknown participant template ' + participant.template)
        continue
      }

      const origin = origins.get('templates.' + participant.template)![0]!
      recordOrigin(origins, resolved, [origin])
      const role = own(base.definition.roles ?? {}, template.role)

      if (!role) continue
      checkFields(participant.overrides ?? {}, role.fields, [...path, 'overrides'], ctx)

      for (const field of Object.keys(participant.overrides ?? {})) {
        recordOrigin(origins, resolved + '.fields.' + field, [origin, 'fields', field])
        recordOrigin(origins, resolved + '.fields.' + field, [...path, 'overrides', field])
      }

      participants[key] = {
        role: template.role,
        fields: { ...template.fields, ...participant.overrides },
      }
    } else {
      recordOrigin(origins, resolved, path)
      participants[key] = participant
    }
  }

  for (const key of Object.keys(item.inputs ?? {}))
    recordOrigin(origins, 'instance.inputs.' + key, [...at, 'inputs', key])

  for (const key of [
    'definition',
    'presentation',
    'turnOrder',
    'routes',
    'calls',
    'campaign',
  ] as const)
    if (item[key] !== undefined) recordOrigin(origins, 'instance.' + key, [...at, key])
  recordOrigin(origins, 'instance.id', at)
  recordOrigin(origins, 'catalog', ['catalog'])
  const { overrides: changes, metadata: _metadata, ...instance } = item

  const parsed = encounterSetupSchema.safeParse({
    definition: replaceMembers(base.definition, changes, at, origins, ctx),
    instance: {
      ...instance,
      'schema-version': '1.0.0',
      id: name,
      inputs: { ...base.defaults, ...item.inputs },
      participants,
    },
    catalog,
  })

  if (!parsed.success) {
    forward(parsed.error, ctx, origins, at)

    return
  }

  for (const [key, local] of Object.entries(parsed.data.definition.state)) {
    const initial = local.initial
    const chain = encounterOrigins({ origins }, 'definition.state.' + key + '.initial')

    if (typeof initial === 'object' && !Array.isArray(initial))
      chain.push(...encounterOrigins({ origins }, 'instance.inputs.' + initial.input))
    origins.set('state.' + key, chain)
  }

  return { setup: parsed.data, inspection: { libraries: base.libs, origins } }
}

// A small author document can reuse a large template many times. Bound the total
// work before making independent setup and participant copies for each placement.
function expansionBudget() {
  const costs = new WeakMap<object, number>()
  let remaining = 500000

  function cost(item: unknown): number {
    if (!item || typeof item !== 'object') return 1
    const cached = costs.get(item)

    if (cached !== undefined) return cached
    let size = 1

    for (const entry of Object.values(item)) size += cost(entry)
    costs.set(item, size)

    return size
  }

  return (value: unknown) => {
    remaining -= cost(value)

    return remaining >= 0
  }
}

export const resolvedEncounterProjectSchema = source.transform((project, ctx) => {
  const charge = expansionBudget()

  function exceeded(path: Path) {
    problem(ctx, path, 'Expanded encounter project exceeds 500000 entries')

    return z.NEVER
  }

  const collect = dependencies(project, ctx)
  const definitions = new Map<string, NonNullable<ReturnType<typeof compose>>>()
  const setups = new Map<string, EncounterSetup>()
  const inspections = new Map<string, EncounterInspection>()

  for (const [name, def] of Object.entries(project.definitions)) {
    const at = ['definitions', name]
    const libs = collect(def, at)

    if (!charge(def) || libs.some((lib) => !charge(project.libraries[lib]))) return exceeded(at)
    const composed = compose(project, name, libs, ctx)

    if (composed) definitions.set(name, composed)
  }

  for (const [name, item] of Object.entries(project.instances)) {
    const def = definitions.get(item.definition)

    if (!def) {
      if (!Object.hasOwn(project.definitions, item.definition))
        problem(ctx, ['instances', name, 'definition'], 'Unknown definition ' + item.definition)
      continue
    }

    const at = ['instances', name]

    if (
      !charge(item) ||
      !charge(def.definition) ||
      !charge(def.defaults) ||
      !charge(def.templates) ||
      !charge(project.catalog)
    )
      return exceeded(at)

    for (const slot of Object.values(item.participants ?? {})) {
      if ('template' in slot && !charge(own(def.templates, slot.template)))
        return exceeded([...at, 'participants'])
    }

    const result = place(name, item, def, project.catalog, ctx)

    if (result) {
      setups.set(name, result.setup)
      inspections.set(name, result.inspection)
    }
  }

  checkEncounterCalls(setups, (path, message) => problem(ctx, path, message))

  const checked = new Set<string>()

  for (const [name, scenario] of Object.entries(project.scenarios ?? {})) {
    const setup = setups.get(scenario.instance)
    const at = ['scenarios', name]

    if (!setup) {
      problem(ctx, [...at, 'instance'], 'Unknown or invalid encounter instance')
      continue
    }

    // The first unmodified check shares its already charged placement.
    // Charge every override and repeated check against the expansion limit.
    if (
      !charge(scenario) ||
      ((scenario.inputs || checked.has(scenario.instance)) && !charge(setup))
    )
      return exceeded(at)
    checked.add(scenario.instance)
    validateScenario(
      setup,
      scenario,
      (path, message) => problem(ctx, [...at, ...path], message),
      setups,
    )
  }

  return { source: project, setups, inspections, definitions }
})

/** Save the editable source, never the expanded runtime maps. */
export const encounterProjectSchema = resolvedEncounterProjectSchema.transform(
  (project) => project.source,
)

export function resolveEncounterProject(input: unknown) {
  return resolvedEncounterProjectSchema.parse(input)
}
