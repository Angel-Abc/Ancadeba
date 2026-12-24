import { describe, expect, it } from 'vite-plus/test'
import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import {
  blankEncounters,
  createChallenge,
  instantiateEncounter,
  exportEncounterTemplate,
  importEncounterTemplate,
  commandSchema,
} from '@ancadeba/editor-core'
import {
  resolveEncounterProject,
  encounterOrigins,
  encounterProjectSchema,
  type EncounterProject,
} from '@ancadeba/schemas'
import { simulateEncounter, GameEncounters } from '@ancadeba/game-runtime'

const root = { section: 'instances', id: 'bridge' } as const
const meta = { artist: { palette: ['green', 'gold'], density: 2, contrast: true, credit: null } }

const example = () => {
  const project = createChallenge(blankEncounters(), 'bridge')
  project.libraries.base = { metadata: meta }
  project.libraries.bridge!.uses = ['base']
  project.definitions.bridge!.metadata = meta
  project.instances.bridge!.metadata = meta
  project.metadata = { privateNote: 'Keep this in the source project' }
  project.instances.bridge!.overrides = { state: { progress: { type: 'number', initial: 1 } } }
  project.catalog = { presentations: ['river', 'portrait'], effects: { unlock: {}, unrelated: {} } }
  project.instances.bridge!.presentation = 'river'
  project.instances.bridge!.routes.complete = { effect: 'unlock', bindings: {} }
  project.scenarios = {
    reach: {
      instance: 'bridge',
      steps: [{ request: { action: 'advance' } }, { request: { action: 'advance' } }],
      expect: { outcome: 'complete' },
    },
  }

  return project
}

describe('Encounter template authoring', () => {
  it('creates an executable starter and shares its library without copying the rules', () => {
    const source = example()
    const variants = instantiateEncounter(source, root, 'east')
    expect(variants.instances.east).toEqual(source.instances.bridge)
    variants.instances.east!.inputs = { goal: 6 }
    variants.instances.east!.overrides!.state!.progress!.initial = 2
    expect(source.instances.bridge!.overrides!.state!.progress!.initial).toBe(1)
    expect(variants.instances.bridge!.overrides!.state!.progress!.initial).toBe(1)
    const resolved = resolveEncounterProject(variants)
    expect(resolved.setups.get('east')!.instance.inputs.goal).toBe(6)
    expect(resolved.setups.get('bridge')!.instance.inputs.goal).toBe(3)
    expect(
      encounterOrigins(resolved.inspections.get('east')!, 'definition.state.progress.initial'),
    ).toEqual([
      'libraries.bridge.rules.state.progress.initial',
      'instances.east.overrides.state.progress.initial',
    ])
    expect(Object.keys(variants.definitions)).toEqual(['bridge'])
    expect(
      simulateEncounter(resolved.setups.get('bridge')!, source.scenarios!.reach).summary.status,
    ).toBe('passed')
  })

  it('starts fresh placements from a definition and keeps defaults in the library', () => {
    const source = example()
    const target = instantiateEncounter(source, { section: 'definitions', id: 'bridge' }, 'west')
    expect(target.instances.west).toEqual({ definition: 'bridge', routes: { complete: null } })
    expect(resolveEncounterProject(target).setups.get('west')!.instance.inputs).toEqual({ goal: 3 })
    expect(() => instantiateEncounter(source, root, 'bridge')).toThrow('Already defined')
    expect(() => createChallenge(source, 'bridge')).toThrow('Already defined')
    expect(() => createChallenge(source, '__proto__')).toThrow()
  })

  it('preserves JSON extensions in source, commands and transfer without changing game saves', () => {
    const source = example()
    const command = commandSchema.parse({ type: 'encounter.replaceProject', project: source })
    expect(command).toEqual({ type: 'encounter.replaceProject', project: source })
    const target = blankEncounters()
    target.metadata = { destination: 'keep' }
    const bundle = exportEncounterTemplate(source, root)
    const saved = importEncounterTemplate(target, JSON.parse(JSON.stringify(bundle))).project
    expect(saved.metadata).toEqual(target.metadata)
    expect(saved.instances.bridge!.metadata).toEqual(meta)
    expect(saved.definitions.bridge!.metadata).toEqual(meta)
    expect(saved.libraries.base!.metadata).toEqual(meta)
    const game = new GameEncounters(resolveEncounterProject(source))
    game.begin('bridge')
    const before = game.save()
    source.instances.bridge!.metadata = { newer: 123 }
    source.libraries.bridge!.metadata = { author: 'new' }
    const replay = new GameEncounters(resolveEncounterProject(source))
    replay.restore(before)
    expect(replay.save()).toEqual(before)
    expect(JSON.stringify(before)).not.toContain('palette')
  })

  it('limits each export to necessary references and independently checks a missing dependency', () => {
    const source = createChallenge(example(), 'unrelated')
    const before = structuredClone(source)
    const bundle = exportEncounterTemplate(source, root)
    expect(bundle.project.catalog).toEqual({ presentations: ['river'], effects: { unlock: {} } })
    expect(bundle.project.instances.unrelated).toBeUndefined()
    expect(bundle.project.metadata).toBeUndefined()
    expect(bundle.project.scenarios).toEqual(source.scenarios)
    delete bundle.project.libraries.base
    expect(() => importEncounterTemplate(source, bundle)).toThrow('Unknown library base')
    expect(source).toEqual(before)
  })
  it('supports independent library and definition transfers and idempotent imports', () => {
    const source = example()
    const shared = exportEncounterTemplate(source, { section: 'libraries', id: 'bridge' })
    expect(Object.keys(shared.project.libraries).sort()).toEqual(['base', 'bridge'])
    expect(shared.project.definitions).toEqual({})
    const libraryOnly = importEncounterTemplate(blankEncounters(), shared).project
    const definition = exportEncounterTemplate(source, { section: 'definitions', id: 'bridge' })
    expect(definition.project.instances).toEqual({})
    const target = importEncounterTemplate(libraryOnly, definition).project
    expect(target.definitions).toEqual(source.definitions)
    const bundle = exportEncounterTemplate(source, root)
    const result = importEncounterTemplate(target, bundle).project
    expect(importEncounterTemplate(result, bundle).project).toEqual(result)
    expect(libraryOnly.definitions).toEqual({})
  })
  it('rejects collisions and unrelated content without partial writes', () => {
    const source = example()
    const target = createChallenge(blankEncounters(), 'bridge')
    const before = structuredClone(target)
    const bundle = exportEncounterTemplate(source, root)
    expect(() => importEncounterTemplate(target, bundle)).toThrow('libraries.bridge')
    const catalog = blankEncounters()
    catalog.catalog.effects.unlock = { flag: 'boolean' }
    expect(() => importEncounterTemplate(catalog, bundle)).toThrow('catalog.effects.unlock')
    expect(catalog.libraries).toEqual({})
    expect(() => importEncounterTemplate(target, { ...bundle, version: 2 })).toThrow()
    expect(() =>
      importEncounterTemplate(target, { ...bundle, root: { ...root, id: 'absent' } }),
    ).toThrow('Missing template root')
    bundle.project.libraries.extra = {}
    expect(() => importEncounterTemplate(target, bundle)).toThrow('unrelated')
    expect(target).toEqual(before)
    expect(source).toEqual(example())
  })
  it('guards author metadata against forbidden keys and deeply nested payloads', () => {
    const source = example()
    expect(
      encounterProjectSchema.safeParse({
        ...source,
        metadata: JSON.parse('{"note":{"__proto__":{}}}'),
      }).success,
    ).toBe(false)

    type Note = { note?: Note }

    let metadata: Note = {}

    for (let i = 0; i < 60; i++) metadata = { note: metadata }
    expect(encounterProjectSchema.safeParse({ ...source, metadata }).success).toBe(false)
    expect(encounterProjectSchema.safeParse({ ...source, unknownRule: true }).success).toBe(false)
  })
})

const archive = process.env.ANCADEBA_TEMPLATE_PROJECT

if (archive) {
  const files = unzipSync(readFileSync(archive))

  const project: EncounterProject = encounterProjectSchema.parse(
    JSON.parse(strFromU8(files['encounters/main.json']!)),
  )

  const original = resolveEncounterProject(project)
  describe('Reed Bend transfer', () => {
    it.each(['crossing', 'council', 'cellar', 'dock', 'river'])(
      'transfers %s and replays all attached scenarios',
      (id) => {
        const bundle = exportEncounterTemplate(project, { section: 'instances', id })

        const { project: target } = importEncounterTemplate(
          blankEncounters(),
          JSON.parse(JSON.stringify(bundle)),
        )

        const resolved = resolveEncounterProject(target)
        expect(Object.keys(target.scenarios ?? {}).length).toBeGreaterThan(0)

        for (const [name, placement] of Object.entries(target.instances)) {
          expect(placement).toEqual(project.instances[name])
          expect(resolved.setups.get(name)!.definition).toEqual(
            original.setups.get(name)!.definition,
          )
          expect(resolved.inspections.get(name)).toEqual(original.inspections.get(name))
        }

        for (const scenario of Object.values(target.scenarios ?? {})) {
          const before = simulateEncounter(
            original.setups.get(scenario.instance)!,
            scenario,
            original.setups,
          )

          const after = simulateEncounter(
            resolved.setups.get(scenario.instance)!,
            scenario,
            resolved.setups,
          )

          expect(after).toEqual(before)
          expect(after.summary.status).toBe('passed')
          expect(after.summary.replay?.matched).toBe(true)
        }
      },
    )
  })
}
