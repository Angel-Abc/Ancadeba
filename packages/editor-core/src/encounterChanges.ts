import {
  encounterDocumentSchema,
  encounterProjectSourceSchema,
  encounterFile,
  gameIdSchema,
  gameSchema,
  encounterViewSchema,
  resolveEncounterProject,
  resolvedEncounterProjectSchema,
  encounterOrigins,
} from '@ancadeba/schemas'
import { z } from 'zod'
import { editEncounterSource, encounterCommands } from './encounterEditing.js'
import { blankEncounters } from './encounterTemplates.js'
import { validateProject } from './validation.js'
import { diagnosticSchema } from './protocol.js'
import { object, EditorError, type ProjectSnapshot, type Diagnostic } from './project.js'

const targets = z.array(gameIdSchema).min(1).max(256)

export const layoutRowSchema = z
  .strictObject({
    type: z.literal('encounter.layoutRow'),
    instances: targets,
    row: z.int().min(0).max(23),
    columns: z.int().min(1).max(8).nullable().optional(),
    heading: z.string().trim().min(1).max(240).nullable().optional(),
  })
  .refine(
    (row) => row.heading !== undefined || row.columns !== undefined,
    'Set a heading or column count',
  )

const setLayout = z.strictObject({
  type: z.literal('encounter.setLayout'),
  instances: targets,
  view: encounterViewSchema,
})

const edit = z.discriminatedUnion('type', [...encounterCommands, layoutRowSchema, setLayout])
const revision = { path: z.string(), expectedRevision: z.string().min(1) }

export const previewChangesSchema = z.strictObject({
  ...revision,
  commands: z.array(encounterDocumentSchema.pipe(edit)).min(1).max(64),
})

export const commitChangesSchema = z.strictObject({ ...revision, previewId: z.uuid() })

export const previewPageSchema = commitChangesSchema.extend({
  offset: z.int().nonnegative(),
  limit: z.int().positive().max(100).optional(),
})

export type PreviewPage = z.infer<typeof previewPageSchema>

export type PreviewChanges = z.infer<typeof previewChangesSchema>

export type CommitChanges = z.infer<typeof commitChangesSchema>

export type LayoutRow = z.infer<typeof layoutRowSchema>

const strings = z.array(z.string())

export const encounterPreviewSchema = z.object({
  revision: z.string(),
  previewId: z.uuid().optional(),
  changedFiles: strings,
  changes: z.array(
    z.object({
      file: z.string(),
      path: z.string(),
      before: z.string(),
      after: z.string(),
      action: z.string().optional(),
      kind: z.enum(['reorder', 'value']).optional(),
      scope: z.enum(['local', 'inherited']).optional(),
    }),
  ),
  changeCount: z.int(),
  offset: z.int().nonnegative().optional(),
  limit: z.int().positive().optional(),
  nextOffset: z.int().nonnegative().nullable().optional(),
  diagnostics: z.array(diagnosticSchema),
  affected: z.array(
    z.object({
      id: z.string(),
      definition: z.string(),
      libraries: strings,
      children: strings,
      reasons: strings,
      inherited: strings,
      layoutFiles: strings,
    }),
  ),
  scenarios: strings,
  checks: z.array(z.object({ id: z.string(), status: z.string(), messages: strings })),
})

export type EncounterPreview = z.infer<typeof encounterPreviewSchema>

type Impact = EncounterPreview['affected'][number]

type Graph = ReturnType<typeof resolveEncounterProject>

type LayoutEdit = z.infer<typeof layoutRowSchema> | z.infer<typeof setLayout>

function union(a: string[], b: string[]) {
  return [...new Set([...a, ...b])].sort()
}

// Compare authored JSON by field rather than serialization order. Keep the impact calculation
// independent of the number of examples shown in the preview.
function diff(
  a: unknown,
  b: unknown,
  visit: (path: string, left: unknown, right: unknown, reorder?: boolean) => void,
  path = '',
  detectOrder = false,
) {
  if (a === b) return

  if (
    a &&
    b &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    Array.isArray(a) === Array.isArray(b)
  ) {
    if (
      detectOrder &&
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length > 1 &&
      a.length === b.length
    ) {
      const tokens = (values: unknown[]) => values.map((v) => JSON.stringify(v))

      const x = tokens(a),
        y = tokens(b)

      if (x.every((v, i) => v === y[i])) return
      y.sort()

      if (x.sort().every((v, i) => v === y[i])) return visit(path, a, b, true)
    }

    const left = new Map<string, unknown>(Object.entries(a))
    const right = new Map<string, unknown>(Object.entries(b))

    for (const key of union(Object.keys(a), Object.keys(b)))
      diff(left.get(key), right.get(key), visit, path ? path + '.' + key : key, detectOrder)
  } else visit(path, a, b)
}

function different(a: unknown, b: unknown) {
  let changed = false
  diff(a, b, () => {
    changed = true
  })

  return changed
}

function visibleSetup(graph: Graph, id: string) {
  const item = graph.setups.get(id)

  if (!item) return
  const { definition, instance, catalog } = item

  const effects = Object.fromEntries(
    Object.values(instance.routes).flatMap((binding) =>
      binding ? [[binding.effect, catalog.effects[binding.effect]]] : [],
    ),
  )

  return { definition, instance, effects }
}

function impact(before: Graph, after: Graph, layouts: Map<string, Set<string>>) {
  const affected: Impact[] = []
  const source = before.source
  const target = after.source
  const ids = union(Object.keys(source.instances), Object.keys(target.instances))
  const impacted = new Map<string, Impact>()
  const parents = new Map<string, Set<string>>()

  for (const id of ids) {
    const reasons = new Set<string>()
    const inheritance = new Set<string>()
    const entry = target.instances[id] ?? source.instances[id]!
    const inspection = after.inspections.get(id) ?? before.inspections.get(id)!
    const layoutFiles = [...(layouts.get(id) ?? [])].sort()

    if (layoutFiles.length) reasons.add('layout')

    if (different(source.instances[id], target.instances[id])) reasons.add('local')
    diff(visibleSetup(before, id), visibleSetup(after, id), (path) => {
      if (!path) return
      const location = encounterOrigins(inspection, path).at(-1)

      if (location && !location.startsWith('instances.')) {
        reasons.add('inherited')
        inheritance.add(location)
      } else if (!reasons.has('local')) reasons.add('rules')
    })

    const children = (graph: Graph) =>
      Object.values(graph.source.instances[id]?.calls ?? {}).map((call) => call.instance)

    for (const child of [...children(before), ...children(after)]) {
      const users = parents.get(child) ?? new Set<string>()
      users.add(id)
      parents.set(child, users)
    }

    const impact: Impact = {
      id,
      definition: entry.definition,
      libraries: [...inspection.libraries],
      children: children(after),
      reasons: [...reasons],
      inherited: [...inheritance].sort(),
      layoutFiles,
    }

    impacted.set(id, impact)

    if (reasons.size) affected.push(impact)
  }

  // Propagate to parents even when the changed child is only reachable in the old graph.
  for (const item of affected)
    for (const id of parents.get(item.id) ?? []) {
      const parent = impacted.get(id)!

      if (!parent.reasons.length) affected.push(parent)

      if (!parent.reasons.includes('child')) parent.reasons.push('child')
    }

  affected.sort((a, b) => a.id.localeCompare(b.id))

  const scenarios = union(
    Object.keys(source.scenarios ?? {}),
    Object.keys(target.scenarios ?? {}),
  ).filter((id) => {
    const a = source.scenarios?.[id],
      b = target.scenarios?.[id]

    return different(a, b) || Boolean(impacted.get((b ?? a)!.instance)?.reasons.length)
  })

  return { affected, scenarios }
}

function describe(value: unknown) {
  if (value === undefined) return '—'
  const text = JSON.stringify(value)

  return text.length > 140 ? text.slice(0, 139) + '…' : text
}

export function previewEncounterChanges(
  current: ProjectSnapshot,
  commands: PreviewChanges['commands'],
  offset = 0,
  limit = 100,
) {
  const documents = { ...current.documents }
  const manifest = object(documents['game.json'])
  const game = gameSchema.parse(manifest)
  const file = encounterFile(game.encounters ?? 'main')
  const diagnostics = validateProject(current.documents, current.sourceDiagnostics)

  if (diagnostics.length)
    throw new EditorError(
      422,
      'invalid_project',
      'Repair project diagnostics before editing',
      diagnostics,
    )
  const before = resolveEncounterProject(game.encounters ? documents[file] : blankEncounters())
  let source = encounterProjectSourceSchema.parse(before.source)
  const layoutCommands: LayoutEdit[] = []
  const candidates = new Set<string>()

  for (const command of commands.map((item) => edit.parse(item))) {
    if (command.type === 'encounter.layoutRow' || command.type === 'encounter.setLayout') {
      layoutCommands.push(command)
      continue
    }

    if (
      command.type === 'encounter.replaceProject' &&
      command.createOnly &&
      (game.encounters || candidates.has(file))
    )
      throw new EditorError(409, 'encounter_exists', 'Encounter source already exists')
    source = editEncounterSource(source, command)
    candidates.add(file)
  }

  if (candidates.has(file)) {
    documents[file] = source

    if (!game.encounters) {
      documents['game.json'] = { ...manifest, encounters: 'main' }
      candidates.add('game.json')
    }
  }

  const layouts = new Map<string, Set<string>>()

  if (layoutCommands.length)
    applyLayouts(game.scenes, documents, layoutCommands, candidates, layouts, diagnostics)
  const changes: EncounterPreview['changes'] = []
  const changedFiles: string[] = []
  let changeCount = 0

  for (const name of [...candidates].sort()) {
    const start = changeCount
    diff(
      current.documents[name],
      documents[name],
      (path, a, b, reorder) => {
        const row = changeCount++

        if (row < offset || changes.length >= limit) return
        const action = /(?:^|\.)(?:actions|namedEffects)\.([^.]+)/.exec(path)?.[1]
        changes.push({
          file: name,
          path,
          before: describe(a),
          after: describe(b),
          ...(action && { action }),
          kind: reorder ? 'reorder' : 'value',
          scope: /^(libraries|definitions)\./.test(path) ? 'inherited' : 'local',
        })
      },
      '',
      true,
    )

    if (start !== changeCount) changedFiles.push(name)
  }

  diagnostics.push(...validateProject(documents, current.sourceDiagnostics))
  const after = resolvedEncounterProjectSchema.safeParse(source)

  const preview: EncounterPreview = {
    revision: current.revision,
    checks: [],
    changedFiles,
    changes,
    changeCount,
    offset,
    limit,
    nextOffset: offset + changes.length < changeCount ? offset + changes.length : null,
    diagnostics,
    ...(after.success ? impact(before, after.data, layouts) : { affected: [], scenarios: [] }),
  }

  return { preview, documents, graph: after.data }
}

function applyLayouts(
  scenes: readonly string[],
  documents: Record<string, unknown>,
  commands: LayoutEdit[],
  candidates: Set<string>,
  layouts: Map<string, Set<string>>,
  diagnostics: Diagnostic[],
) {
  const missing = commands.map((command) => new Set(command.instances))

  for (const scene of scenes) {
    const file = 'scenes/' + scene + '.json'
    const copy = object(z.json().parse(documents[file]))

    if (!Array.isArray(copy.components)) continue

    for (const [index, entry] of copy.components.entries()) {
      const component = object(entry)

      if (component.type !== 'encounter-view' || typeof component.encounter !== 'string') continue

      function apply(
        owner: Record<string, unknown>,
        key: string,
        id: string,
        path: (string | number)[],
      ) {
        const previous = owner[key]

        for (const [i, command] of commands.entries()) {
          if (!command.instances.includes(id)) continue
          missing[i]!.delete(id)

          if (command.type === 'encounter.setLayout')
            owner[key] = encounterViewSchema.parse(command.view)
          else {
            const rows = object(owner[key]).rows

            if (!Array.isArray(rows) || !rows[command.row]) {
              diagnostics.push({
                file,
                path: [...path, 'rows', command.row],
                code: 'missing_layout_row',
                message: 'Missing layout row for ' + id,
              })
              continue
            }

            if (owner[key] === previous) owner[key] = encounterViewSchema.parse(previous)
            const view = object(owner[key])

            if (!Array.isArray(view.rows)) continue
            const row = object(view.rows[command.row])

            for (const field of ['heading', 'columns'] as const) {
              if (command[field] === null) delete row[field]
              else if (command[field] !== undefined) row[field] = command[field]
            }
          }
        }

        if (!different(previous, owner[key])) return
        const files = layouts.get(id) ?? new Set<string>()
        files.add(file)
        layouts.set(id, files)
        candidates.add(file)
        documents[file] = copy
      }

      apply(component, 'view', component.encounter, ['components', index, 'view'])
      const children = object(component.childViews)

      for (const id of Object.keys(children))
        apply(children, id, id, ['components', index, 'childViews', id])
    }
  }

  for (const [i, ids] of missing.entries())
    for (const id of ids)
      diagnostics.push({
        file: 'game.json',
        path: ['commands', i, 'instances'],
        code: 'missing_layout',
        message: 'No player layout for ' + id,
      })
}
