import { createHash } from 'node:crypto'
import { resolveEncounterProject } from '@ancadeba/schemas'
import { simulateEncounter } from '@ancadeba/game-runtime'
import { z } from 'zod'
import {
  campaignPlanSchema,
  EditorError,
  type CampaignResult,
  type ProjectSnapshot,
} from '@ancadeba/editor-core'
import type { ProjectWorkspace } from './editorProjectRepository.js'
import type { EditorHistory } from './editorHistory.js'
import { readProjectArchive } from './projectArchive.js'
import { readProjectCopyFiles } from './projectDuplication.js'
import { createWorkspaceProjectFiles, requireUnusedProjectFolder } from './projectCreation.js'
import { sameBytes, type HistoryFile } from './historyFiles.js'
import { inspectProjectImage } from './projectImageSource.js'
import { workspaceError } from './workspace.js'

import { baselineSchema, captureCampaign, mergeCampaign } from './campaignMerge.js'

const ledger = '.ancadeba-journey.json'

const safe =
  /^(?:game\.json|journey\.css|(?:rules|scenes|encounters|maps|dialogues|quests|assets)\/[A-Za-z0-9_-]+\.json|assets\/[a-f0-9]{64}\.(?:webp|png))$/

const sha = z.string().regex(/^[a-f0-9]{64}$/)

const sourceSchema = z.strictObject({
  game: z.uuid(),
  edition: z.uuid(),
  digest: sha,
  compiler: z.literal('journey-1'),
  pins: z
    .array(z.strictObject({ id: z.uuid(), revision: z.uuid(), definition: z.uuid().optional() }))
    .max(2000),
  targets: z
    .array(
      z.strictObject({
        source: z.uuid(),
        role: z.string().min(1).max(128),
        target: z.string().regex(/^[A-Za-z0-9_-]+$/),
      }),
    )
    .max(20000),
})

const ledgerSchema = sourceSchema.extend({
  fingerprint: sha,
  requestId: z.uuid(),
  previewId: sha,
  baseline: baselineSchema.optional(),
  binding: sha.optional(),
  generated: sha.optional(),
  namespace: z.uuid().optional(),
})

type Files = Record<string, Uint8Array>

const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')

const fingerprint = (files: Files) =>
  digest(
    JSON.stringify(
      Object.keys(files)
        .sort()
        .map((k) => [k, digest(files[k]!)]),
    ),
  )

function conflict(message: string): never {
  throw new EditorError(409, 'campaign_conflict', message)
}

function json(bytes?: Uint8Array): unknown {
  try {
    return JSON.parse(Buffer.from(bytes ?? []).toString('utf8'))
  } catch {
    throw new EditorError(422, 'invalid_project', 'Invalid campaign mapping.')
  }
}

export interface CampaignRepository {
  workspace: ProjectWorkspace
  load(path: string): Promise<ProjectSnapshot>
  validate(files: Files): Promise<ProjectSnapshot>
  publish(path: string, files: HistoryFile[], revision: string): Promise<ProjectSnapshot>
  register(path: string): Promise<void>
}

export async function publishCampaign(
  repo: CampaignRepository,
  history: EditorHistory,
  input: unknown,
  archive: Uint8Array,
): Promise<CampaignResult> {
  const parsed = campaignPlanSchema.safeParse(input)

  if (!parsed.success)
    throw new EditorError(400, 'invalid_request', 'Check the destination, request and revision.')

  const q = parsed.data,
    path = q.destination

  let files = await readProjectArchive(archive)
  const source = sourceSchema.safeParse(json(files['source.json']))
  delete files['source.json']

  if (
    !source.success ||
    source.data.digest !== q.digest ||
    source.data.compiler !== q.compiler ||
    Object.keys(files).some((f) => !safe.test(f))
  )
    throw new EditorError(422, 'invalid_project', 'Unrecognized campaign file or edition.')

  for (const [file, bytes] of Object.entries(files)) {
    if (!file.startsWith('assets/') || file.endsWith('.json')) continue
    const format = file.endsWith('.png') ? 'png' : 'webp'

    if (file !== 'assets/' + digest(bytes) + '.' + format)
      throw new EditorError(422, 'invalid_project', 'Display image digest mismatch.')

    try {
      await inspectProjectImage(format, bytes)
    } catch {
      throw new EditorError(422, 'invalid_project', 'Invalid display image.')
    }
  }

  let prior: Files = {},
    previous: Uint8Array | undefined,
    current: ProjectSnapshot | undefined

  let exists = true

  try {
    await repo.workspace.list(path)
  } catch (error) {
    if (workspaceError(error).status !== 404) throw error
    exists = false
  }

  let priorMap: z.infer<typeof ledgerSchema> | undefined

  if (exists) {
    current = await repo.load(path)

    try {
      previous = await repo.workspace.read(path + '/' + ledger)
    } catch {
      conflict('This destination is not a generated project.')
    }

    const saved = ledgerSchema.safeParse(json(previous))

    if (
      !saved.success ||
      saved.data.game !== source.data.game ||
      saved.data.edition !== source.data.edition
    )
      conflict('The destination belongs to another edition.')
    priorMap = saved.data
    prior = await readProjectCopyFiles(repo.workspace, path)

    if (
      fingerprint(prior) !== priorMap.fingerprint &&
      (!priorMap.baseline || (q.commit && q.expectedRevision !== current.revision))
    )
      conflict('Local edits detected. Review the project before regenerating.')
  } else await requireUnusedProjectFolder(repo.workspace, path)

  if (q.fork && current && priorMap?.requestId !== q.requestId)
    conflict('Choose an unused destination for a separate save namespace.')
  const namespace = priorMap?.namespace ?? (q.fork ? q.requestId : undefined)
  const identity = 'journey-' + source.data.game + (namespace ? '-' + namespace : '')
  const manifest = z.looseObject({ id: z.string() }).parse(json(files['game.json']))

  if (manifest.id !== 'journey-' + source.data.game) conflict('Wrong game identity.')

  if (namespace) files['game.json'] = Buffer.from(JSON.stringify({ ...manifest, id: identity }))
  const generated = fingerprint(files)
  const baseline = captureCampaign(files)

  const binding = digest(
    JSON.stringify([
      path,
      q.expectedRevision,
      q.requestId,
      q.digest,
      q.compiler,
      source.data,
      generated,
      q.decisions ?? {},
      q.fork ?? false,
    ]),
  )

  const recovered =
    priorMap?.requestId === q.requestId &&
    priorMap.binding === binding &&
    priorMap.fingerprint === fingerprint(prior)

  if (priorMap?.requestId === q.requestId && !recovered)
    conflict('A different publication used this request ID.')

  if (!recovered && (current?.revision ?? null) !== q.expectedRevision)
    conflict('Destination revision changed. Preview again.')

  const merged =
    priorMap?.baseline && !recovered
      ? mergeCampaign(priorMap.baseline, prior, files, q.decisions ?? {})
      : undefined

  if (!merged && !recovered && q.decisions && Object.keys(q.decisions).length)
    conflict('No matching campaign decisions.')
  files = recovered ? prior : (merged?.files ?? files)
  const review = merged?.review ?? []
  const unresolved = review.filter((r) => !r.choice).length
  const breaking = merged?.breaking ?? false

  if (q.commit && (unresolved || breaking))
    conflict(
      breaking
        ? 'Incompatible save shape. Preview a fork at an unused destination.'
        : 'Resolve all campaign conflicts and preview again.',
    )
  const blocked = unresolved > 0 || breaking
  const candidate = blocked ? undefined : await repo.validate(files)

  const gameId = candidate
    ? z.object({ id: z.string() }).parse(candidate.documents['game.json']).id
    : identity

  if (gameId !== identity) conflict('Wrong game identity.')
  const target = fingerprint(files)
  const scenarios: string[] = []
  const native = candidate?.documents['encounters/journey.json']

  if (native) {
    const { setups, source } = resolveEncounterProject(native)

    for (const [key, scenario] of Object.entries(source.scenarios ?? {})) {
      const result = simulateEncounter(setups.get(scenario.instance)!, scenario, setups)

      if (result.diagnostics.length)
        throw new EditorError(422, 'invalid_project', 'Campaign scenario failed: ' + key)
      scenarios.push(key)
    }
  }

  const unchanged =
    recovered ||
    (!blocked &&
      !!priorMap?.baseline &&
      priorMap.digest === q.digest &&
      fingerprint(prior) === target &&
      priorMap.generated === generated)

  const plan = recovered
    ? priorMap!.previewId
    : digest(JSON.stringify([binding, target, fingerprint(prior), previous && digest(previous)]))

  const changed = [...new Set([...Object.keys(files), ...Object.keys(prior)])]
    .sort()
    .filter((file) => !sameBytes(prior[file], files[file]))

  const changes = changed.map((file) => ({
    file,
    action: !files[file]
      ? ('remove' as const)
      : prior[file]
        ? ('replace' as const)
        : ('create' as const),
    before: prior[file] ? digest(prior[file]) : null,
    after: files[file] ? digest(files[file]) : null,
  }))

  const base = {
    previewId: plan,
    digest: q.digest,
    compiler: q.compiler,
    destination: path,
    gameId,
    requestId: q.requestId,
    revision: current?.revision ?? null,
    total: changes.length,
    scenarios,
    review: review.slice(q.offset, q.offset + q.limit),
    counts: merged?.counts ?? { incoming: recovered ? 0 : changes.length },
    unresolved,
    breaking,
    nextOffset:
      q.offset + q.limit < Math.max(review.length, changes.length) ? q.offset + q.limit : null,
    changes: changes.slice(q.offset, q.offset + q.limit),
    checks: blocked
      ? [breaking ? 'Separate save namespace required' : 'Conflict review required']
      : [
          'Native project validation',
          'Source and destination identities',
          'Generated file integrity',
        ],
  }

  if ((q.commit || q.offset || q.previewId) && q.previewId !== plan)
    conflict('A current matching preview is required.')

  if (unchanged) return { ...base, status: recovered ? 'recovered' : 'unchanged' }

  const metadata = Buffer.from(
    JSON.stringify({
      ...source.data,
      fingerprint: target,
      baseline,
      binding,
      generated,
      namespace,
      previewId: plan,
      requestId: q.requestId,
    }),
  )

  const patch: HistoryFile[] = changed.map((file) => ({
    file,
    before: prior[file],
    after: files[file],
  }))

  patch.push({ file: ledger, before: previous, after: metadata })

  if (
    current &&
    !history.fits(patch.reduce((n, f) => n + (f.before?.length ?? 0) + (f.after?.length ?? 0), 0))
  )
    conflict('This replacement would exceed the undo history budget.')

  if (!q.commit) return { ...base, status: 'preview' }
  let result: ProjectSnapshot

  if (current) {
    result = await repo.publish(path, patch, current.revision)
    history.record(
      path,
      current.revision,
      result.revision,
      'Regenerate Journey',
      Object.fromEntries(patch.map((f) => [f.file, f.before])),
      Object.fromEntries(patch.map((f) => [f.file, f.after])),
      true,
    )
  } else {
    await createWorkspaceProjectFiles(
      repo.workspace,
      path,
      { ...files, [ledger]: metadata },
      async () => {
        const saved = await readProjectCopyFiles(repo.workspace, path)

        if (fingerprint({ ...saved, 'game.json': files['game.json']! }) !== target)
          conflict('Project changed during creation.')
        await repo.register(path)
      },
    )
    result = await repo.load(path)
  }

  return { ...base, status: 'saved', revision: result.revision }
}
