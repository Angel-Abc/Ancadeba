import { EditorError, projectStylesheetPathSchema } from '@ancadeba/editor-core'
import type { WorkspaceService } from './workspace.js'
import { inspectProjectDirectory } from './projectBoundary.js'
import { workspaceError } from './workspace.js'

/** A new file cannot be discovered by its parent game if a nested project owns it. */
export async function assertStylesheetOwner(
  workspace: Pick<WorkspaceService, 'list' | 'read'>,
  folder: string,
  file: string,
) {
  const parents = file.split('/').slice(0, -1)

  if (!parents.length) return

  let directory = folder
  let current = await inspectProjectDirectory(workspace, folder, undefined)

  for (const part of parents) {
    if (!current.directories.some((name) => name.toLowerCase() === part.toLowerCase())) return
    directory = directory ? `${directory}/${part}` : part
    current = await inspectProjectDirectory(workspace, directory, current.childOwner ?? null)

    if (current.kind !== 'directory')
      throw new EditorError(422, 'invalid_stylesheet', 'This folder belongs to a nested game')
  }
}

/** Find reusable project CSS without traversing dependency/build folders or nested games. */
export async function projectStylesheets(
  workspace: Pick<WorkspaceService, 'list' | 'read'>,
  folder: string,
  excludedDirectory?: string,
) {
  const pending: { directory: string; owner: unknown }[] = [{ directory: '', owner: undefined }]

  const path = (directory: string) =>
    folder ? (directory ? `${folder}/${directory}` : folder) : directory

  const files: string[] = []

  for (const { directory, owner } of pending) {
    let listing

    try {
      listing = await inspectProjectDirectory(workspace, path(directory), owner)
    } catch (error) {
      if ([400, 403, 404, 409].includes(workspaceError(error).status)) continue
      throw error
    }

    if (directory && listing.kind !== 'directory') continue

    for (const entry of listing.entries) {
      const file = directory ? `${directory}/${entry.name}` : entry.name

      if (entry.type === 'file' && projectStylesheetPathSchema.safeParse(file).success)
        files.push(file)

      if (
        entry.type === 'directory' &&
        file !== excludedDirectory &&
        projectStylesheetPathSchema.safeParse(`${file}/style.css`).success
      )
        pending.push({ directory: file, owner: listing.childOwner ?? null })
    }
  }

  return files.sort()
}
