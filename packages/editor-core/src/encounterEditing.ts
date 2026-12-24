import {
  encounterFile,
  encounterProjectSchema,
  encounterProjectSourceSchema,
  encounterScenarioSchema,
  encounterPlacementSchema,
  gameIdSchema as id,
  type EncounterProject,
  type GameDefinition,
} from '@ancadeba/schemas'
import { z } from 'zod'
import { EditorError, object } from './project.js'
import type { SceneEditResult } from './sceneEditing.js'

const { libraries, definitions, instances, catalog } = encounterProjectSourceSchema.shape
const member = { id, createOnly: z.boolean().optional() }

export const encounterCommands = [
  z.strictObject({
    type: z.literal('encounter.replaceProject'),
    project: encounterProjectSourceSchema,
    createOnly: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('encounter.setCatalog'), catalog }),
  z.strictObject({
    type: z.literal('encounter.upsertLibrary'),
    ...member,
    library: libraries.valueType,
  }),
  z.strictObject({
    type: z.literal('encounter.upsertDefinition'),
    ...member,
    definition: definitions.valueType,
  }),
  z.strictObject({
    type: z.literal('encounter.upsertInstance'),
    ...member,
    instance: instances.valueType,
  }),
  z.strictObject({
    type: z.literal('encounter.upsertScenario'),
    ...member,
    scenario: encounterScenarioSchema,
  }),
  z.strictObject({
    type: z.literal('encounter.setInput'),
    id,
    input: id,
    value: encounterPlacementSchema.shape.inputs.valueType
      .nullable()
      .describe('Instance parameter value. Null removes the local value and restores its default.'),
  }),
  z.strictObject({
    type: z.literal('encounter.remove'),
    section: z.enum(['libraries', 'definitions', 'instances', 'scenarios']),
    id,
  }),
] as const

type EncounterCommand = z.infer<(typeof encounterCommands)[number]>

const exampleLibrary = {
  rules: {
    inputs: { attempts: 'number' },
    state: { remaining: { type: 'number', initial: { input: 'attempts' } } },
  },
  defaults: { attempts: 2 },
} as const

const exampleDefinition = {
  uses: ['tension'],
  rules: {
    actions: {
      lift: {
        requires: { op: 'gt', left: { scope: 'state', field: 'remaining' }, right: 0 },
        resolve: [{ when: true, outcome: 'opened', fields: {} }],
      },
    },
    outcomes: { opened: { fields: {} } },
  },
} satisfies EncounterProject['definitions'][string]

const exampleInstance = { definition: 'lock', routes: { opened: null } }
const exampleCatalog = { presentations: [], effects: {} }

const examples: EncounterCommand[] = [
  {
    type: 'encounter.replaceProject',
    createOnly: true,
    project: {
      'schema-version': '1.0.0',
      libraries: { tension: exampleLibrary },
      definitions: { lock: exampleDefinition },
      instances: { cellar: exampleInstance },
      catalog: exampleCatalog,
    },
  },
  { type: 'encounter.setCatalog', catalog: exampleCatalog },
  { type: 'encounter.upsertLibrary', id: 'tension', library: exampleLibrary },
  { type: 'encounter.upsertDefinition', id: 'lock', definition: exampleDefinition },
  { type: 'encounter.upsertInstance', id: 'cellar', instance: exampleInstance },
  {
    type: 'encounter.upsertScenario',
    id: 'open',
    scenario: {
      instance: 'cellar',
      steps: [{ request: { action: 'lift' } }],
      expect: { outcome: 'opened' },
      saveAfter: 0,
    },
  },
  { type: 'encounter.setInput', id: 'cellar', input: 'attempts', value: 3 },
  { type: 'encounter.remove', section: 'instances', id: 'cellar' },
]

export const encounterExamples = examples.map((example) => ({ type: example.type, example }))

export function editEncounterSource(source: EncounterProject, command: EncounterCommand) {
  switch (command.type) {
    case 'encounter.replaceProject':
      return command.project
    case 'encounter.setCatalog':
      source.catalog = command.catalog
      break
    case 'encounter.upsertLibrary':
      upsert(source.libraries, command.id, command.library, command.createOnly)
      break
    case 'encounter.upsertDefinition':
      upsert(source.definitions, command.id, command.definition, command.createOnly)
      break
    case 'encounter.upsertInstance':
      upsert(source.instances, command.id, command.instance, command.createOnly)
      break
    case 'encounter.upsertScenario':
      upsert((source.scenarios ??= {}), command.id, command.scenario, command.createOnly)
      break
    case 'encounter.setInput': {
      const { id, input, value } = command
      const instance = Object.hasOwn(source.instances, id) ? source.instances[id] : undefined

      if (!instance) throw new EditorError(404, 'encounter_not_found', 'Unknown encounter instance')

      if (value === null) {
        if (!instance.inputs || !Object.hasOwn(instance.inputs, input))
          throw new EditorError(404, 'input_not_found', 'No local input to remove')
        delete instance.inputs[input]

        if (!Object.keys(instance.inputs).length) delete instance.inputs
      } else {
        instance.inputs ??= {}
        instance.inputs[input] = value
      }

      break
    }

    case 'encounter.remove': {
      const entries = source[command.section]

      if (!entries || !Object.hasOwn(entries, command.id))
        throw new EditorError(404, 'encounter_not_found', 'Unknown encounter entry')
      delete entries[command.id]
      break
    }
  }

  return source
}

function upsert<T>(entries: Record<string, T>, key: string, value: T, createOnly?: boolean) {
  if (createOnly && Object.hasOwn(entries, key))
    throw new EditorError(409, 'encounter_exists', 'Encounter entry already exists')
  entries[key] = value
}

/** Edit a detached author document. applyCommand checks the entire result before publication. */
export function editEncounters(
  documents: Record<string, unknown>,
  game: GameDefinition,
  command: EncounterCommand,
): SceneEditResult {
  const file = encounterFile(game.encounters ?? 'main')

  if (game.encounters && command.type === 'encounter.replaceProject' && command.createOnly)
    throw new EditorError(409, 'encounter_exists', 'The game already has an encounter document')

  if (!game.encounters && Object.hasOwn(documents, file))
    throw new EditorError(409, 'definition_exists', 'The encounter file already exists')

  const source: EncounterProject = game.encounters
    ? encounterProjectSchema.parse(documents[file])
    : {
        'schema-version': '1.0.0',
        libraries: {},
        definitions: {},
        instances: {},
        catalog: { presentations: [], effects: {} },
      }

  documents[file] = editEncounterSource(source, command)

  if (game.encounters) return { changedFiles: [file] }
  documents['game.json'] = { ...object(documents['game.json']), encounters: 'main' }

  return { changedFiles: [file, 'game.json'], createdFiles: [file] }
}
