import {
  encounterProjectSchema,
  encounterProjectSourceSchema,
  gameIdSchema,
  resolveEncounterProject,
  type EncounterProject,
  type EncounterValue,
} from '@ancadeba/schemas'
import { z } from 'zod'

export const templateRootSchema = z.strictObject({
  section: z.enum(['instances', 'definitions', 'libraries']),
  id: gameIdSchema,
})

export type TemplateRoot = z.infer<typeof templateRootSchema>

const transferSchema = z.strictObject({
  format: z.literal('ancadeba.encounter-template'),
  version: z.literal(1),
  root: templateRootSchema,
  project: encounterProjectSchema,
})

export function blankEncounters(): EncounterProject {
  return {
    'schema-version': '1.0.0',
    libraries: {},
    definitions: {},
    instances: {},
    catalog: { presentations: [], effects: {} },
  }
}

function unused(project: EncounterProject, { section, id }: TemplateRoot) {
  gameIdSchema.parse(id)

  if (Object.hasOwn(project[section], id))
    throw new Error('Already defined at ' + section + '.' + id)
}

/** A complete editable example. All subsequent placements share its definition and rules. */
export function createChallenge(source: EncounterProject, id: string) {
  const project = encounterProjectSchema.parse(source)

  for (const section of ['libraries', 'definitions', 'instances'] as const)
    unused(project, { section, id })

  const progress = { scope: 'state', field: 'progress' } as const
  project.libraries[id] = {
    defaults: { goal: 3 },
    rules: {
      inputs: { goal: 'number' },
      state: { progress: { type: 'number', initial: 0 } },
      actions: {
        advance: {
          effects: [{ type: 'set', to: progress, value: { op: 'add', left: progress, right: 1 } }],
          resolve: [
            {
              when: { op: 'gte', left: progress, right: { scope: 'input', field: 'goal' } },
              outcome: 'complete',
              fields: {},
            },
          ],
        },
      },
      outcomes: { complete: { fields: {} } },
    },
  }
  project.definitions[id] = { uses: [id] }
  project.instances[id] = { definition: id, routes: { complete: null } }

  return encounterProjectSchema.parse(project)
}

/** Instance copies retain template references. A bare definition starts with its defaults. */
export function instantiateEncounter(source: EncounterProject, root: TemplateRoot, id: string) {
  const { source: project, definitions } = resolveEncounterProject(source)
  unused(project, { section: 'instances', id })

  if (!Object.hasOwn(project[root.section], root.id)) throw new Error('Unknown template ' + root.id)

  if (root.section === 'instances') {
    project.instances[id] = encounterProjectSourceSchema.shape.instances.valueType.parse(
      project.instances[root.id],
    )
  } else {
    if (root.section === 'libraries') throw new Error('Choose a definition or an instance')
    const { definition, defaults } = definitions.get(root.id)!
    const inputs: Record<string, EncounterValue> = {}

    for (const [key, type] of Object.entries(definition.inputs))
      if (!Object.hasOwn(defaults, key))
        inputs[key] = type === 'number' ? 0 : type === 'boolean' ? false : type === 'ids' ? [] : ''
    project.instances[id] = {
      definition: root.id,
      ...(Object.keys(inputs).length && { inputs }),
      routes: Object.fromEntries(Object.keys(definition.outcomes).map((key) => [key, null])),
    }
  }

  // An author may still need to choose required participants or supply input values.
  return project
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true

  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  const fields = new Map<string, unknown>(Object.entries(b))

  return (
    fields.size === Object.keys(a).length &&
    Object.entries(a).every(([key, v]) => fields.has(key) && same(v, fields.get(key)))
  )
}

/** Follow authored references. Never expand a definition into per-instance rules. */
function collect(source: EncounterProject, root: TemplateRoot) {
  if (!Object.hasOwn(source[root.section], root.id))
    throw new Error('Missing template root ' + root.section + '.' + root.id)
  const project = blankEncounters()

  function library(id: string) {
    if (Object.hasOwn(project.libraries, id)) return
    const item = source.libraries[id]!
    project.libraries[id] = item

    for (const dependency of item.uses ?? []) library(dependency)
  }

  function definition(id: string) {
    if (Object.hasOwn(project.definitions, id)) return
    const item = source.definitions[id]!
    project.definitions[id] = item

    for (const dependency of item.uses ?? []) library(dependency)
  }

  function instance(id: string) {
    if (Object.hasOwn(project.instances, id)) return
    const item = source.instances[id]!
    project.instances[id] = item
    definition(item.definition)

    if (item.presentation && !project.catalog.presentations.includes(item.presentation))
      project.catalog.presentations.push(item.presentation)

    for (const binding of Object.values(item.routes))
      if (binding) project.catalog.effects[binding.effect] = source.catalog.effects[binding.effect]!

    for (const child of Object.values(item.calls ?? {})) instance(child.instance)
  }

  if (root.section === 'instances') instance(root.id)
  else if (root.section === 'definitions') definition(root.id)
  else library(root.id)

  for (const [id, scenario] of Object.entries(source.scenarios ?? {}))
    if (Object.hasOwn(project.instances, scenario.instance)) {
      project.scenarios ??= {}
      project.scenarios[id] = scenario
    }

  return project
}

export function exportEncounterTemplate(source: EncounterProject, selection: TemplateRoot) {
  const root = templateRootSchema.parse(selection)
  const project = collect(encounterProjectSchema.parse(source), root)

  return transferSchema.parse({ format: 'ancadeba.encounter-template', version: 1, root, project })
}

function merge<T>(target: Record<string, T>, incoming: Record<string, T>, section: string) {
  for (const [id, value] of Object.entries(incoming)) {
    if (Object.hasOwn(target, id)) {
      if (!same(target[id], value))
        throw new Error('Conflicting declaration at ' + section + '.' + id)
    } else target[id] = value
  }
}

/** Validate independently before merging. An installed library must never mask a missing dependency. */
export function importEncounterTemplate(target: EncounterProject, input: unknown) {
  const { project: incoming, root } = transferSchema.parse(input)

  if (!same(collect(incoming, root), incoming))
    throw new Error('Template contains unrelated entries')
  const project = encounterProjectSchema.parse(target)
  merge(project.libraries, incoming.libraries, 'libraries')
  merge(project.definitions, incoming.definitions, 'definitions')
  merge(project.instances, incoming.instances, 'instances')

  if (incoming.scenarios) merge((project.scenarios ??= {}), incoming.scenarios, 'scenarios')
  merge(project.catalog.effects, incoming.catalog.effects, 'catalog.effects')
  project.catalog.presentations = [
    ...new Set([...project.catalog.presentations, ...incoming.catalog.presentations]),
  ]

  return { root, project: encounterProjectSchema.parse(project) }
}
