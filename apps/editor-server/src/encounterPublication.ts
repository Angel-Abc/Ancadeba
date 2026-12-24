import { createHash } from 'node:crypto'
import { EditorError } from '@ancadeba/editor-core'
import { z } from 'zod'
import type { ProjectWorkspace } from './editorProjectRepository.js'
import {
  readHistoryFiles,
  restoreHistoryFiles,
  sameBytes,
  type HistoryFile,
} from './historyFiles.js'
import { workspaceError } from './workspace.js'

// Workspace-private, one outstanding publication per canonical project. Never take file paths
// from clients. Recovery is limited to the supported native files and private generation ledger.
const recordSchema = z.strictObject({
  folder: z.string(),
  files: z
    .array(
      z.strictObject({
        file: z
          .string()
          .regex(
            /^(?:game\.json|journey\.css|\.ancadeba-journey\.json|(?:rules|scenes|encounters|maps|dialogues|quests|assets)\/[A-Za-z0-9_-]+\.json|assets\/[a-f0-9]{64}\.(?:webp|png))$/,
          ),
        before: z.base64().nullable(),
        after: z.base64().nullable(),
      }),
    )
    .min(1),
})

function marker(folder: string) {
  return '.ancadeba-changes-' + createHash('sha256').update(folder).digest('hex') + '.json'
}

function uncertain() {
  return new EditorError(
    500,
    'encounter_recovery_pending',
    'Cannot confirm encounter rollback. Preserve workspace recovery data and reload before editing.',
  )
}

export async function recoverEncounterFiles(workspace: ProjectWorkspace, folder: string) {
  const key = marker(folder)
  let bytes: Uint8Array

  try {
    bytes = await workspace.read(key)
  } catch (error) {
    if (workspaceError(error).status === 404) return
    throw error
  }

  try {
    const data = recordSchema.parse(JSON.parse(Buffer.from(bytes).toString('utf8')))

    if (data.folder !== folder) throw uncertain()
    const names = data.files.map((item) => item.file)

    if (new Set(names).size !== names.length) throw uncertain()
    const observed = await readHistoryFiles(workspace, folder, names)

    const decode = (value: string | null) =>
      value === null ? undefined : Buffer.from(value, 'base64')

    const revert = data.files.map(({ file, before, after }) => {
      const current = observed[file]
      const original = decode(before)

      if (!sameBytes(current, original) && !sameBytes(current, decode(after))) throw uncertain()

      return { file, before: current, after: original }
    })

    await restoreHistoryFiles(workspace, folder, revert)
    const restored = await readHistoryFiles(workspace, folder, names)

    if (revert.some(({ file, after }) => !sameBytes(restored[file], after))) throw uncertain()
    await workspace.removeCreated(key, bytes)
  } catch {
    throw uncertain()
  }
}

export async function publishEncounterFiles<T>(
  workspace: ProjectWorkspace,
  folder: string,
  files: readonly HistoryFile[],
  verify: () => Promise<T>,
) {
  const encode = (value: Uint8Array | undefined) =>
    value ? Buffer.from(value).toString('base64') : null

  const journal = recordSchema.parse({
    folder,
    files: files.map(({ file, before, after }) => ({
      file,
      before: encode(before),
      after: encode(after),
    })),
  })

  const bytes = Buffer.from(JSON.stringify(journal))
  const key = marker(folder)
  await workspace.create(key, bytes)

  try {
    await restoreHistoryFiles(workspace, folder, files)
    const result = await verify()

    const written = await readHistoryFiles(
      workspace,
      folder,
      files.map((item) => item.file),
    )

    if (files.some(({ file, after }) => !sameBytes(written[file], after))) throw uncertain()

    try {
      await workspace.removeCreated(key, bytes)
    } catch (error) {
      // A storage provider may report failure after unlinking the journal. If the
      // marker is gone the verified publication has already crossed its commit point.
      try {
        await workspace.read(key)
      } catch (readError) {
        if (workspaceError(readError).status === 404) return result
        throw readError
      }

      throw error
    }

    return result
  } catch (error) {
    await recoverEncounterFiles(workspace, folder)

    if (error instanceof EditorError && error.status === 409) throw error
    throw new EditorError(
      409,
      'encounter_rolled_back',
      'Encounter publication failed. Original files restored. Preview again before retrying.',
    )
  }
}
