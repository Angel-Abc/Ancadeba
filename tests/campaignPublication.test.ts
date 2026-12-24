import { afterEach, beforeEach, it, expect } from 'vite-plus/test'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createStarterProject } from '@ancadeba/editor-core'
import { FileWorkspace } from '../apps/editor-server/src/workspace.js'
import { WorkspaceProjectRepository } from '../apps/editor-server/src/editorProjectRepository.js'
import { EditorProjectService } from '../apps/editor-server/src/editorProjectService.js'
import { EditorCoordinator } from '../apps/editor-server/src/editorCoordinator.js'
import { writeProjectArchive } from '../apps/editor-server/src/projectArchive.js'

let folder: string
let workspace: FileWorkspace
let service: EditorProjectService
const destination = 'journey'
const game = randomUUID()
const edition = randomUUID()
const compiler = 'journey-1'
const manifest = () => workspace.read('journey/game.json')
const mapping = () => workspace.read('journey/.ancadeba-journey.json')

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ancadeba-journey-'))
  workspace = await FileWorkspace.open(folder)
  service = new EditorProjectService(
    new WorkspaceProjectRepository(workspace),
    new EditorCoordinator(),
  )
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

async function proposal(
  expectedRevision: string | null,
  extra: Record<string, Uint8Array> = {},
  options: Record<string, unknown> = {},
) {
  const title = expectedRevision ? 'Revised' : 'Original'
  const digest = (expectedRevision ? 'b' : 'a').repeat(64)

  const documents = createStarterProject({
    path: 'journey-' + game,
    title,
    description: '',
    template: 'empty',
  })

  const bytes = await writeProjectArchive({
    'game.json': Buffer.from(JSON.stringify(documents['game.json'])),
    'source.json': Buffer.from(
      JSON.stringify({ game, edition, compiler, digest, pins: [], targets: [] }),
    ),
    ...extra,
  })

  const plan = {
    compiler,
    digest,
    destination,
    requestId: randomUUID(),
    expectedRevision,
    ...options,
  }

  const { previewId } = await service.campaign(plan, bytes)

  return () => service.campaign({ ...plan, previewId, commit: true }, bytes)
}

async function setup() {
  const initial = await proposal(null)
  const { revision } = await initial()
  expect(revision).toBeTruthy()

  return { revision, original: await manifest(), prior: await mapping() }
}

it('restores game, source mapping and revision when publication fails after a write', async () => {
  const { revision, original, prior } = await setup()
  const publish = await proposal(revision)
  const write = workspace.write.bind(workspace)
  let writes = 0
  workspace.write = async (...args) => {
    if (++writes === 2) throw new Error('injected')

    return write(...args)
  }

  await expect(publish()).rejects.toMatchObject({ code: 'encounter_rolled_back' })
  expect(writes).toBeGreaterThanOrEqual(2)
  expect(await manifest()).toEqual(original)
  expect(await mapping()).toEqual(prior)
  expect((await readdir(folder)).filter((f) => f.startsWith('.ancadeba-changes-'))).toEqual([])
  expect((await (await proposal(revision))()).status).toBe('saved')
})

it('preserves local edits, even when they arrive after preview', async () => {
  const { revision, original, prior } = await setup()
  await expect(proposal('stale')).rejects.toMatchObject({ code: 'campaign_conflict' })
  const publish = await proposal(revision)
  const userBytes = Buffer.concat([original, Buffer.from('\n')])
  await workspace.write('journey/game.json', userBytes)
  await expect(publish()).rejects.toThrow(/Local edits/)
  expect(Buffer.from(await manifest())).toEqual(userBytes)
  expect(await mapping()).toEqual(prior)
})

it('creates a recoverable save namespace once without replacing the old project', async () => {
  const { original, prior } = await setup()
  const fork = await proposal(null, {}, { destination: 'next', fork: true })
  const saved = await fork()
  expect(saved.gameId).toBe('journey-' + game + '-' + saved.requestId)
  expect((await fork()).status).toBe('recovered')
  expect(await mapping()).toEqual(prior)
  expect(await manifest()).toEqual(original)
  expect((await readdir(folder)).sort()).toEqual(['journey', 'next'])
})

it('refuses invalid graphics without replacing the game', async () => {
  const { revision, original, prior } = await setup()
  await expect(
    proposal(revision, {
      ['assets/' + createHash('sha256').update('bad').digest('hex') + '.png']: Buffer.from('bad'),
    }),
  ).rejects.toThrow(/Invalid display image/)
  expect(await manifest()).toEqual(original)
  expect(await mapping()).toEqual(prior)
})
