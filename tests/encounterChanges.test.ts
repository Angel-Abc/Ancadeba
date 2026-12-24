import { afterEach, beforeEach, describe, it, expect } from 'vite-plus/test'
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  blankEncounters,
  createChallenge,
  previewChangesSchema,
  type PreviewChanges,
} from '@ancadeba/editor-core'
import { FileWorkspace } from '../apps/editor-server/src/workspace.js'
import { WorkspaceProjectRepository } from '../apps/editor-server/src/editorProjectRepository.js'
import { EditorProjectService } from '../apps/editor-server/src/editorProjectService.js'
import { EditorCoordinator } from '../apps/editor-server/src/editorCoordinator.js'
import { EditorHistory } from '../apps/editor-server/src/editorHistory.js'

const project = createChallenge(blankEncounters(), 'gate')
const commands: PreviewChanges['commands'] = [{ type: 'encounter.replaceProject', project }]
let folder: string
let workspace: FileWorkspace
let service: EditorProjectService
let expectedRevision: string
const path = 'game'

const createService = (history?: EditorHistory) =>
  new EditorProjectService(
    new WorkspaceProjectRepository(workspace),
    new EditorCoordinator(),
    history,
  )

const initial = () => service.previewEncounters({ path, expectedRevision, commands })
const manifest = () => workspace.read('game/game.json')

const markers = async () =>
  (await readdir(folder)).filter((f) => f.startsWith('.ancadeba-changes-'))

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ancadeba-review-'))
  workspace = await FileWorkspace.open(folder)
  service = createService()
  expectedRevision = (await service.create({ path, title: 'Test', template: 'empty' })).revision
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('Review and publish encounter changes', () => {
  it('reads every change once without consuming or renewing the revision-bound commit', async () => {
    const baseline = structuredClone(project)
    baseline.libraries.gate!.rules!.actions!.advance!.effects!.push({
      type: 'require',
      condition: true,
    })

    const update = (p: typeof project, revision: string) =>
      service.previewEncounters({
        path,
        expectedRevision: revision,
        commands: [{ type: 'encounter.replaceProject', project: p }],
      })

    const start = await update(baseline, expectedRevision)

    const saved = await service.commitEncounters({
      path,
      expectedRevision,
      previewId: start.previewId,
    })

    const edited = structuredClone(baseline)
    edited.libraries.gate!.rules!.actions!.advance!.effects!.reverse()
    const fields = edited.libraries.gate!.rules!.state!

    for (let i = 0; i < 1000; i++) fields['value' + i] = { type: 'number', initial: i }
    let page = await update(edited, saved.revision)
    const request = { path, expectedRevision: saved.revision, previewId: page.previewId }
    expect(page.changeCount).toBe(1001)
    expect(page.changes[0]).toMatchObject({
      scope: 'inherited',
      action: 'advance',
      kind: 'reorder',
    })
    const rows = [...page.changes]

    while (page.nextOffset != null) {
      const offset: number = page.nextOffset
      page = await service.previewEncounters({ ...request, offset })
      expect(page.offset).toEqual(offset)
      expect(page.previewId).toBe(request.previewId)
      rows.push(...page.changes)
    }

    expect(new Set(rows.map((r) => r.path)).size).toBe(1001)
    expect((await service.inspect(path)).revision).toBe(saved.revision)
    await expect(service.previewEncounters({ ...request, offset: 1002 })).rejects.toMatchObject({
      code: 'invalid_request',
    })
    const other = await update(edited, saved.revision)
    await service.commitEncounters(request)
    await expect(
      service.previewEncounters({ ...request, previewId: other.previewId, offset: 100 }),
    ).rejects.toMatchObject({ code: 'revision_conflict' })
    await expect(service.previewEncounters({ ...request, offset: 100 })).rejects.toMatchObject({
      code: 'invalid_preview',
    })
  }, 30000)

  it('changes nothing on preview and records one byte-exact history step including newly created files', async () => {
    const before = await manifest()
    const preview = await initial()
    expect(preview.changedFiles).toEqual(['encounters/main.json', 'game.json'])
    expect((await service.inspect(path)).history?.canUndo).toBe(false)
    expect(await manifest()).toEqual(before)
    const request = { path, expectedRevision, previewId: preview.previewId }
    const saved = await service.commitEncounters(request)
    expect(saved.history?.canUndo).toBe(true)
    await expect(service.commitEncounters(request)).rejects.toMatchObject({
      code: 'invalid_preview',
    })

    const undo = await service.restore({
      path,
      expectedRevision: saved.revision,
      direction: 'undo',
    })

    expect(undo.revision).toBe(expectedRevision)
    expect(await manifest()).toEqual(before)
    await expect(workspace.read('game/encounters/main.json')).rejects.toBeDefined()
    expect(undo.history).toMatchObject({ canUndo: false, canRedo: true })
    const redo = await service.restore({ path, expectedRevision, direction: 'redo' })
    expect(redo.revision).toBe(saved.revision)
    expect(await markers()).toEqual([])
  })

  it('accepts forward references, rejects a broken final graph and detects a net no-op', async () => {
    const next = [
      { type: 'encounter.upsertInstance', id: 'gate', instance: project.instances.gate },
      { type: 'encounter.upsertDefinition', id: 'gate', definition: project.definitions.gate },
      { type: 'encounter.upsertLibrary', id: 'gate', library: project.libraries.gate },
    ]

    const broken = await service.previewEncounters({
      path,
      expectedRevision,
      commands: next.slice(0, 2),
    })

    expect(broken.previewId).toBeUndefined()
    expect(broken.diagnostics.some((d) => d.message.includes('Unknown library gate'))).toBe(true)
    const review = await service.previewEncounters({ path, expectedRevision, commands: next })

    const saved = await service.commitEncounters({
      path,
      expectedRevision,
      previewId: review.previewId,
    })

    expect(saved.encounters).toEqual(project)

    const same = await service.previewEncounters({
      path,
      expectedRevision: saved.revision,
      commands,
    })

    expect(same.changedFiles).toEqual([])
    expect(same.previewId).toBeUndefined()
  })

  it('pins previews to the exact project, commands and revision', async () => {
    const { previewId } = await initial()
    const request = { path, expectedRevision, previewId }
    await expect(service.commitEncounters({ ...request, commands })).rejects.toMatchObject({
      code: 'invalid_request',
    })
    await service.create({ path: 'other', title: 'Other', template: 'empty' })
    await expect(service.commitEncounters({ ...request, path: 'other' })).rejects.toMatchObject({
      code: 'invalid_preview',
    })
    await workspace.write('game/game.json', Buffer.concat([await manifest(), Buffer.from('\n')]))
    const changed = await manifest()
    await expect(service.commitEncounters(request)).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    expect(await manifest()).toEqual(changed)
    expect((await service.inspect(path)).encounters).toBeUndefined()
  })

  it('rejects unknown edits, arbitrary paths and excessive batches', () => {
    for (const edits of [
      [],
      [...commands, ...Array.from({ length: 64 }, () => commands[0])],
      [{ type: 'encounter.layoutRow', instances: ['../x'], row: 0, columns: 2 }],
      [{ type: 'scene.remove', sceneId: 'home' }],
    ])
      expect(
        previewChangesSchema.safeParse({ path, expectedRevision, commands: edits }).success,
      ).toBe(false)
  })

  it('will not overwrite an unregistered encounter document or commit beyond history capacity', async () => {
    service = createService(new EditorHistory(1, 1))
    expect((await initial()).diagnostics[0]?.code).toBe('history_capacity')
    await workspace.create('game/encounters/main.json', Buffer.from('{}'))
    const clash = await initial()
    expect(clash.previewId).toBeUndefined()
    expect(clash.diagnostics[0]?.code).toBe('definition_exists')
  })

  it.each([false, true])(
    'recovers interrupted publication, including unavailable rollback %s',
    async (blockRecovery) => {
      const { previewId } = await initial()
      const write = workspace.write.bind(workspace)
      const remove = workspace.removeCreated.bind(workspace)
      workspace.write = async () => {
        throw new Error('interrupted second file')
      }

      if (blockRecovery)
        workspace.removeCreated = async () => {
          throw new Error('offline')
        }

      await expect(
        service.commitEncounters({ path, expectedRevision, previewId }),
      ).rejects.toMatchObject({
        code: blockRecovery ? 'encounter_recovery_pending' : 'encounter_rolled_back',
      })
      expect((await markers()).length).toBe(blockRecovery ? 1 : 0)
      workspace.write = write
      workspace.removeCreated = remove
      workspace = await FileWorkspace.open(folder)
      const restored = await createService().inspect(path)
      expect(restored.revision).toBe(expectedRevision)
      expect(restored.history?.canUndo).toBe(false)
      await expect(workspace.read('game/encounters/main.json')).rejects.toBeDefined()
      expect(await markers()).toEqual([])
    },
  )

  it('recognizes the commit when a journal removal acknowledgement is lost', async () => {
    const { previewId } = await initial()
    const remove = workspace.removeCreated.bind(workspace)
    workspace.removeCreated = async (file, bytes) => {
      await remove(file, bytes)

      if (file.startsWith('.ancadeba-changes-')) throw new Error('lost acknowledgement')
    }

    const result = await service.commitEncounters({ path, expectedRevision, previewId })
    expect(result.history?.canUndo).toBe(true)
    expect(result.encounters).toEqual(project)
    expect(await markers()).toEqual([])
  })

  it('keeps the previous history step available after an interrupted undo', async () => {
    const { previewId } = await initial()
    const saved = await service.commitEncounters({ path, expectedRevision, previewId })
    const remove = workspace.removeCreated.bind(workspace)
    workspace.removeCreated = async (file, bytes) => {
      if (file.endsWith('main.json')) throw new Error('cannot remove')

      return remove(file, bytes)
    }

    const request = { path, expectedRevision: saved.revision, direction: 'undo' }
    await expect(service.restore(request)).rejects.toMatchObject({ code: 'encounter_rolled_back' })
    expect((await service.inspect(path)).revision).toBe(saved.revision)
    workspace.removeCreated = remove
    expect((await service.restore(request)).revision).toBe(expectedRevision)
  })
})

const archive = process.env.ANCADEBA_CHANGES_PROJECT

if (archive)
  it('reviews all five Brindle pilots, preserving overrides and transitive layouts', async () => {
    const source = await service.importProject({ destination: 'brindle' }, await readFile(archive))
    const tempo = source.encounters!.libraries.tempo!

    const batch: PreviewChanges['commands'] = [
      {
        type: 'encounter.layoutRow',
        instances: ['crossing', 'hearing', 'cellar', 'wager', 'fishing'],
        row: 0,
        heading: 'Field notes',
        columns: 3,
      },
      { type: 'encounter.setInput', id: 'b12', input: 'limit', value: 4 },
      {
        type: 'encounter.upsertLibrary',
        id: 'tempo',
        library: { ...tempo, defaults: { ...tempo.defaults, beat: 2 } },
      },
    ]

    const request = { path: 'brindle', expectedRevision: source.revision }
    const one = await service.previewEncounters({ ...request, commands: batch.slice(1, 2) })
    expect(one.affected.map((item) => item.id)).toEqual(['b12'])
    expect(one.scenarios).toEqual(['impossible', 'limited', 'rescue'])
    const preview = await service.previewEncounters({ ...request, commands: batch })
    expect(preview.changedFiles).toHaveLength(6)
    expect(preview.scenarios).toHaveLength(31)
    expect(preview.affected).toHaveLength(12)
    expect(preview.affected.find((i) => i.id === 'reedTrip')?.reasons).toEqual(['child'])
    expect(preview.affected.find((i) => i.id === 'river')?.inherited).toContain(
      'libraries.tempo.defaults.beat',
    )
    expect(preview.checks.filter((r) => r.status === 'failed').map((r) => r.id)).toEqual(['rescue'])
    const saved = await service.commitEncounters({ ...request, previewId: preview.previewId })

    const undo = await service.restore({
      ...request,
      direction: 'undo',
      expectedRevision: saved.revision,
    })

    expect(undo.revision).toBe(source.revision)
    expect((await service.restore({ ...request, direction: 'redo' })).revision).toBe(saved.revision)
  })
