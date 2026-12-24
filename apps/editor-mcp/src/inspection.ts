import type { z } from 'zod'
import { pageBudget, type Diagnostic } from '@ancadeba/editor-core'
import type { projectViewSchema } from './protocol.js'
import { maxControlBytes } from './operationSupport.js'
import { EditorApiError } from './editorApiError.js'

type View = z.infer<typeof projectViewSchema>

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

export function diagnosticSample(diagnostics: Diagnostic[]) {
  const sample: Diagnostic[] = []
  let remaining = maxControlBytes / 4

  for (const item of diagnostics.slice(0, 10)) {
    remaining -= bytes(item)

    if (remaining < 0) break
    sample.push(item)
  }

  return { diagnostics: sample, diagnosticCount: diagnostics.length }
}

export function projectReceipt(view: View) {
  const { revision, game, history } = view

  return {
    revision,
    game: game
      ? {
          id: game.id.length <= maxControlBytes / 8 ? game.id : null,
          title: game.title.slice(0, 512),
        }
      : null,
    sceneCount: view.scenes.length,
    ...(view.encounters && {
      encounterCounts: {
        libraries: Object.keys(view.encounters.libraries).length,
        definitions: Object.keys(view.encounters.definitions).length,
        instances: Object.keys(view.encounters.instances).length,
      },
    }),
    ruleFileCount: Object.keys(view.ruleFiles ?? {}).length,
    history: history && {
      canUndo: history.canUndo,
      canRedo: history.canRedo,
      undoLabel: history.undoLabel?.slice(0, 512),
      redoLabel: history.redoLabel?.slice(0, 512),
    },
    ...diagnosticSample(view.diagnostics),
  }
}

function sceneSummary({ id, title, type, screen }: View['scenes'][number]) {
  return { id, title, type, screen }
}

export function boundedRead<T>(value: T): T {
  if (bytes(value) > pageBudget)
    throw new EditorApiError(
      'response_too_large',
      'Read an overview with ancadeba_inspect_game, then select smaller sections using ancadeba_inspect_page.',
    )

  return value
}

export function inspectGame(view: View, gamePath: string, detail?: string) {
  if (detail === 'full')
    return boundedRead({ ...view, gamePath, scenes: view.scenes.map(sceneSummary) })

  return {
    ...projectReceipt(view),
    gamePath,
    sections: Object.entries(view)
      .filter(([key, value]) => key !== 'revision' && value !== undefined)
      .map(([key]) => key)
      .concat(view.encounters ? ['resolvedEncounters', 'encounterOrigins'] : [])
      .concat(view.encounters?.scenarios ? ['encounterSimulation'] : []),
  }
}
