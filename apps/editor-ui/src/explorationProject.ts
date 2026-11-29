import type { ProjectView } from '@ancadeba/editor-core'
import { assembleGameData } from '@ancadeba/game-runtime'
import { localizeDefinitions } from '@ancadeba/schemas'

function byId<T>(record?: Record<string, T>) {
  return new Map(Object.entries(record ?? {}))
}

/** Assemble the exact editor revision used for this replay, including its authored rules. */
export function explorationProject(view: ProjectView) {
  if (!view.game || view.diagnostics.length)
    throw new Error(view.diagnostics[0]?.message ?? 'Game definition is unavailable')
  const scenes = new Map(view.scenes.map((scene) => [scene.id, scene]))
  const messages = view.translations ?? {}
  const translation = view.game.languages ? { fallback: messages, messages } : undefined

  const localized = translation
    ? localizeDefinitions(view.game, scenes, translation)
    : { game: view.game, scenes }

  return assembleGameData(
    localized.game,
    localized.scenes,
    view.input,
    view.assets,
    byId(view.maps),
    byId(view.inventoryFiles),
    translation,
    byId(view.ruleFiles),
    byId(view.combatSources),
    byId(view.leveling),
    byId(view.combatLibraries),
    byId(view.dialogues),
    byId(view.quests),
    byId(view.forms),
    byId(view.choices),
  )
}
