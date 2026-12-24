import { simulateEncounter } from '@ancadeba/game-runtime'
import {
  resolveEncounterProject,
  encounterOrigins,
  resolvedEncounterSchema,
  type EncounterProject,
} from '@ancadeba/schemas'
import {
  EditorError,
  pageBudget,
  type ProjectPage,
  type ProjectPageInput,
  type ProjectView,
} from '@ancadeba/editor-core'

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function atPath(value: unknown, path: ProjectPageInput['path']): unknown {
  for (const key of path ?? []) {
    if (Array.isArray(value) && typeof key === 'number' && key < value.length) value = value[key]
    else if (isRecord(value) && typeof key === 'string' && Object.hasOwn(value, key))
      value = value[key]
    else
      throw new EditorError(
        400,
        'invalid_page_path',
        'Select an existing field or numeric array index in the inspected section.',
      )
  }

  return value
}

// Expand on demand on the server. Neither expanded definitions nor origin tables travel
// with every general project overview, write receipt or saved document.
function encounterPage(
  source: EncounterProject,
  section: 'resolvedEncounters' | 'encounterOrigins',
  path: NonNullable<ProjectPageInput['path']>,
) {
  const [id, ...rest] = path

  if (id === undefined)
    return Object.fromEntries(
      Object.entries(source.instances).map(([key, item]) => [key, { definition: item.definition }]),
    )

  if (typeof id !== 'string' || !Object.hasOwn(source.instances, id))
    throw new EditorError(400, 'invalid_page_path', 'Select an existing encounter instance ID.')
  const resolved = resolveEncounterProject(source)
  const info = resolved.inspections.get(id)!
  const setup = resolved.setups.get(id)!

  if (section === 'encounterOrigins') {
    if (!rest.length) return Object.fromEntries(info.origins)
    const key = rest.join('.')
    // A parent origin alone does not establish that the requested descendant exists.
    const value = resolvedEncounterSchema.parse(setup)
    const paths = rest.length === 1 && typeof rest[0] === 'string' ? rest[0].split('.') : rest

    if (!info.origins.has(key)) {
      const root = {
        definition: setup.definition,
        instance: setup.instance,
        state: value.state,
        catalog: setup.catalog,
      }

      atPath(root, paths)
    }

    const origins = encounterOrigins(info, key)

    if (!origins.length)
      throw new EditorError(
        400,
        'invalid_page_path',
        'Select a declared origin path from the instance origin index.',
      )

    return origins
  }

  const { definition, instance } = setup
  const { state, turn, phase } = resolvedEncounterSchema.parse(setup)

  return atPath(
    {
      definition,
      instance,
      state,
      libraries: info.libraries,
      turn: turn ?? null,
      phase: phase ?? null,
    },
    rest,
  )
}

function pageSource(view: ProjectView, input: ProjectPageInput): unknown {
  const { section, path } = input

  if (section === 'encounterSimulation') {
    const scenarios = view.encounters?.scenarios

    return (
      scenarios &&
      Object.fromEntries(
        Object.entries(scenarios).map(([id, scenario]) => [
          id,
          { instance: scenario.instance, steps: scenario.steps.length },
        ]),
      )
    )
  }

  if (section === 'resolvedEncounters' || section === 'encounterOrigins')
    return view.encounters && encounterPage(view.encounters, section, path ?? [])

  if (path?.length) return atPath(view[section], path)

  if (section === 'scenes')
    return view.scenes.map(({ id, title, type, screen }) => ({ id, title, type, screen }))

  if (section === 'ruleFiles') {
    return Object.fromEntries(
      Object.entries(view.ruleFiles ?? {}).map(([id, file]) => [
        id,
        { actionCount: Object.keys(file.actions).length, stateCount: file.state.length },
      ]),
    )
  }

  return view[section]
}

export function inspectPage(view: ProjectView, input: ProjectPageInput): ProjectPage {
  if (view.revision !== input.expectedRevision)
    throw new EditorError(
      409,
      'revision_conflict',
      'Project changed. Discard earlier pages and restart with ancadeba_inspect_game.',
    )

  let simulation: ProjectPage['simulation']
  let value: unknown

  if (input.section === 'encounterSimulation' && input.path?.length) {
    const [id, ...path] = input.path
    const source = view.encounters

    if (!source?.scenarios || typeof id !== 'string' || !Object.hasOwn(source.scenarios, id))
      throw new EditorError(
        400,
        'invalid_page_path',
        'Select a stored scenario from encounters.scenarios.',
      )
    const scenario = source.scenarios[id]!
    const { setups } = resolveEncounterProject(source)
    const report = simulateEncounter(setups.get(scenario.instance)!, scenario, setups)
    simulation = report.summary
    value = atPath(report, path.length ? path : ['trace'])
  } else value = pageSource(view, input)

  if (value === undefined)
    throw new EditorError(
      400,
      'section_unavailable',
      'Select a section listed by ancadeba_inspect_game.',
    )
  const record = isRecord(value) ? value : undefined
  const keys = record && Object.keys(record)
  const total = keys?.length ?? (Array.isArray(value) ? value.length : 1)
  const start = input.offset ?? 0

  if (start > total)
    throw new EditorError(400, 'invalid_offset', 'The requested offset exceeds the section length.')
  const items: { key: string | number; value?: unknown }[] = []
  // Leave room for the section metadata and selected workspace path.
  let remaining = pageBudget - 4096 - bytes({ revision: view.revision, simulation })

  if (remaining < 0)
    throw new EditorError(400, 'entry_too_large', 'Simulation summary exceeds the page budget.')

  for (let index = start; index < Math.min(total, start + (input.limit ?? 50)); index++) {
    const key = keys?.[index] ?? index

    const item = input.keysOnly
      ? { key }
      : {
          key,
          value: record ? record[key] : Array.isArray(value) ? value[index] : value,
        }

    remaining -= bytes(item) + 1

    if (remaining < 0) {
      if (items.length) break
      throw new EditorError(
        400,
        'entry_too_large',
        'A single entry exceeds the page size. Use keysOnly and extend path to read smaller fields, or export the source ZIP for a large scalar.',
      )
    }

    items.push(item)
  }

  const next = start + items.length

  return {
    revision: view.revision,
    ...(simulation && { simulation }),
    section: input.section,
    total,
    items,
    nextOffset: next < total ? next : null,
  }
}
