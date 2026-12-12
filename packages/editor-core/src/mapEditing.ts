import { mapFile, type GameDefinition, type MapObject } from '@ancadeba/schemas'
import type { EditorCommand } from './commands.js'
import { EditorError, object } from './project.js'

interface MapEditResult {
  changedFiles: string[]
  createdFiles?: string[]
}

function mergePatrol(previous: unknown, patrol: MapObject['patrol']) {
  if (!patrol) return undefined
  const old = object(previous)
  const route = Array.isArray(old.route) ? old.route : []
  const { intervalMs: _ms, intervalTurns: _turns, ...trigger } = object(old.trigger)

  return {
    ...old,
    ...patrol,
    returnDelayMs: patrol.returnDelayMs,
    route: patrol.route.map((point, index) => ({ ...object(route[index]), ...point })),
    trigger: { ...trigger, ...patrol.trigger },
    approach: patrol.approach && {
      ...object(old.approach),
      ...patrol.approach,
      onWarnedApproach: patrol.approach.onWarnedApproach,
    },
    firstSighting: patrol.firstSighting && {
      ...object(old.firstSighting),
      ...patrol.firstSighting,
    },
  }
}

export function editMap(
  documents: Record<string, unknown>,
  game: GameDefinition,
  command: Extract<EditorCommand, { type: 'game.upsertMap' | 'game.removeMap' }>,
): MapEditResult {
  const file = mapFile(command.mapId)
  const exists = game.maps?.includes(command.mapId) === true

  if (command.type === 'game.removeMap') {
    if (!exists) throw new EditorError(404, 'map_not_found', 'Map does not exist')
    documents['game.json'] = {
      ...object(documents['game.json']),
      maps: game.maps?.filter((id) => id !== command.mapId),
    }
    delete documents[file]

    return { changedFiles: ['game.json', file] }
  }

  if (command.createOnly && exists)
    throw new EditorError(409, 'map_exists', 'Map ID already exists')

  if (
    !exists &&
    (game.maps?.some((id) => id.toLowerCase() === command.mapId.toLowerCase()) ||
      Object.hasOwn(documents, file))
  )
    throw new EditorError(409, 'map_exists', 'Choose an unused map ID')
  const previous = object(documents[file])
  const terrain = object(previous.terrain)
  const tilesets = object(previous.tilesets)

  const oldObjects = new Map(
    (Array.isArray(previous.objects) ? previous.objects.map(object) : []).map((entry) => [
      entry.id,
      entry,
    ]),
  )

  documents[file] = {
    ...previous,
    ...command.map,
    sightRadius: command.map.sightRadius,
    tilesets:
      command.map.tilesets &&
      Object.fromEntries(
        Object.entries(command.map.tilesets).map(([id, tileset]) => [
          id,
          { ...object(tilesets[id]), ...tileset, margin: tileset.margin, spacing: tileset.spacing },
        ]),
      ),
    objects: command.map.objects?.map((entry) => ({
      ...oldObjects.get(entry.id),
      ...entry,
      patrol: mergePatrol(oldObjects.get(entry.id)?.patrol, entry.patrol),
      blocking: entry.blocking,
      blocksSight: entry.blocksSight,
      visible: entry.visible,
      states: entry.states?.map((state) => {
        const old = oldObjects.get(entry.id)

        const prior = object(
          Array.isArray(old?.states)
            ? old.states.find((value) => object(value).id === state.id)
            : undefined,
        )

        return {
          ...prior,
          ...state,
          when: { ...object(prior.when), ...state.when },
          terrain: state.terrain,
          label: state.label,
          blocking: state.blocking,
          blocksSight: state.blocksSight,
          visible: state.visible,
        }
      }),
    })),
    entryTriggers: command.map.entryTriggers?.map((trigger) => ({
      ...object(
        Array.isArray(previous.entryTriggers)
          ? previous.entryTriggers.find((value) => object(value).id === trigger.id)
          : undefined,
      ),
      ...trigger,
    })),
    layers: command.map.layers?.map((layer) => ({
      ...object(
        Array.isArray(previous.layers)
          ? previous.layers.find((value) => object(value).id === layer.id)
          : undefined,
      ),
      ...layer,
      name: layer.name,
      visible: layer.visible,
      collision: layer.collision,
    })),
    terrain: Object.fromEntries(
      Object.entries(command.map.terrain).map(([id, definition]) => [
        id,
        {
          ...object(terrain[id]),
          ...definition,
          color: definition.color,
          tile: definition.tile && { ...object(object(terrain[id]).tile), ...definition.tile },
          walkable: definition.walkable,
          blocksSight: definition.blocksSight,
          movementCostMs: definition.movementCostMs,
        },
      ]),
    ),
  }

  if (exists) return { changedFiles: [file] }
  documents['game.json'] = {
    ...object(documents['game.json']),
    maps: [...(game.maps ?? []), command.mapId],
  }

  return { changedFiles: [file, 'game.json'], createdFiles: [file] }
}
