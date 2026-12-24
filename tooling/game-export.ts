import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from 'node:fs/promises'
import { finishPlayer, packageStylesheet } from './standalone.js'
import { gameSchema } from '@ancadeba/schemas'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GameLoader } from '@ancadeba/game-runtime'
import { validateProjectImage } from '../apps/editor-server/src/projectImageSource.js'
import { JsonResourceLoader, type ILogger } from '@ancadeba/utilities'
import { isPrivateProjectEntry } from '@ancadeba/editor-core'
import { build } from 'vite-plus'
import { walkProjectDirectories } from '../apps/editor-server/src/projectBoundary.js'
import { engineRuntimeConfigPlugin } from '../apps/engine/tooling/config.js'

export interface GameExportOptions {
  format?: 'web' | 'html'
  gameDirectory: string
  outputDirectory: string
}

export interface GameExportResult {
  outputDirectory: string
  fileCount: number
}

const engineRoot = fileURLToPath(new URL('../apps/engine/', import.meta.url))

const validationLogger: ILogger = {
  debug: () => '',
  info: () => '',
  warn: () => '',
  error: () => '',
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child)

  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    if (!hasCode(error, 'ENOENT') || dirname(path) === path) throw error

    return join(await canonicalPath(dirname(path)), basename(path))
  }
}

async function requireNewDestination(path: string): Promise<void> {
  try {
    await lstat(path)
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return
    throw error
  }

  throw new Error(`Export destination already exists: ${path}. Choose a new output directory.`)
}

async function copyGame(root: string, destination: string): Promise<string[]> {
  const reader = {
    list: async (path: string) => {
      const directory = join(root, path)

      if ((await lstat(directory)).isSymbolicLink())
        throw new Error(`Game exports cannot contain links: ${directory}`)

      return {
        entries: (await readdir(directory, { withFileTypes: true })).map((entry) => ({
          name: entry.name,
          type: entry.isDirectory()
            ? ('directory' as const)
            : entry.isFile()
              ? ('file' as const)
              : ('other' as const),
        })),
      }
    },
    read: (path: string) => readFile(join(root, path)),
  }

  const files: string[] = []

  for await (const { path, entries, nested } of walkProjectDirectories(reader, '')) {
    if (nested) continue
    const output = join(destination, path)
    await mkdir(output)

    for (const { name } of entries) {
      if (isPrivateProjectEntry(name)) continue
      const from = join(root, path, name)
      const to = join(output, name)
      const info = await lstat(from)

      if (info.isSymbolicLink()) throw new Error(`Game exports cannot contain links: ${from}`)

      if (info.isDirectory()) continue

      if (info.isFile()) {
        await copyFile(from, to)
        files.push(relative(destination, to).split(sep).join('/'))
      } else {
        throw new Error(`Game exports only support regular files and directories: ${from}`)
      }
    }
  }

  return files
}

export async function exportGame(options: GameExportOptions): Promise<GameExportResult> {
  const source = resolve(options.gameDirectory)
  const sourceInfo = await lstat(source)

  if (sourceInfo.isSymbolicLink() || !sourceInfo.isDirectory()) {
    throw new Error('The game source must be a directory, not a file or link')
  }

  const gameDirectory = await realpath(source)
  const outputDirectory = await canonicalPath(resolve(options.outputDirectory))

  if (contains(gameDirectory, outputDirectory) || contains(outputDirectory, gameDirectory)) {
    throw new Error('The game source and export destination must not overlap')
  }

  await requireNewDestination(outputDirectory)

  const parent = dirname(outputDirectory)
  await mkdir(parent, { recursive: true })
  const staging = await mkdtemp(join(parent, '.game-export-'))

  try {
    const root = join(staging, 'game')
    const files = await copyGame(gameDirectory, root)
    const offline = options.format === 'html'
    let stylesheet: string | undefined

    try {
      const source = {
        readText: (path: string) => readFile(join(staging, 'game', path), 'utf8'),
        readBytes: async (path: string) =>
          new Uint8Array(await readFile(join(staging, 'game', path))),
      }

      const game = await new GameLoader(new JsonResourceLoader(source, validationLogger)).load()

      const definition = gameSchema.parse(JSON.parse(await source.readText('game.json')))

      if (definition.stylesheet)
        stylesheet = packageStylesheet(root, definition.stylesheet, new Set(files), offline)

      for (const image of Object.values(game.assets?.images ?? {})) {
        const bytes = await source.readBytes(image.source)
        await validateProjectImage(image, bytes)
      }
    } catch (error) {
      throw new Error(
        'Cannot export game: game.json, a referenced scene, input definition, or language catalog is missing, malformed, or invalid; asset catalogues and sources and any inventory definition must also be valid, and any referenced stylesheet must exist',
        {
          cause: error,
        },
      )
    }

    await build({
      configFile: false,
      envDir: false,
      root: engineRoot,
      base: './',
      publicDir: false,
      plugins: offline ? [] : [engineRuntimeConfigPlugin('./game/')],
      build: {
        outDir: staging,
        emptyOutDir: false,
        sourcemap: false,
        ...(offline && {
          assetsInlineLimit: () => true,
          cssCodeSplit: false,
          modulePreload: false as const,
          rolldownOptions: { output: { codeSplitting: false } },
        }),
      },
    })

    const finished = await finishPlayer(staging, files, stylesheet, offline)
    await requireNewDestination(outputDirectory)
    await rename(finished, outputDirectory)

    return { outputDirectory, fileCount: files.length }
  } finally {
    // Only remove the temporary sibling created for this export.
    if (contains(parent, staging) && basename(staging).startsWith('.game-export-')) {
      await rm(staging, { recursive: true, force: true })
    }
  }
}
