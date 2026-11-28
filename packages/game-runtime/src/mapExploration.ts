import {
  visibleMapTiles,
  type GameSave,
  type MapDefinition,
  type MapPosition,
} from '@ancadeba/schemas'

export type MapTileVisibility = 'visible' | 'explored' | 'unexplored'

/** Exploration belongs to the playthrough. Only active player positions contribute current sight. */
export class MapExploration {
  private explored = new Map<MapDefinition, Set<number>>()
  private readonly views = new Map<MapDefinition, { origin: MapPosition; tiles: Set<number> }[]>()
  constructor(private readonly maps: ReadonlyMap<string, MapDefinition>) {}

  update(
    map: MapDefinition,
    origins: readonly MapPosition[],
    blocked: (x: number, y: number) => boolean,
  ): boolean {
    if (!map.sightRadius) return false
    const previous = this.views.get(map)

    const views = origins.map((origin) => ({
      origin,
      tiles: visibleMapTiles(map, origin, map.sightRadius!, blocked),
    }))

    this.views.set(map, views)

    const changed =
      views.length !== previous?.length ||
      views.some(({ tiles }, index) => {
        const old = previous[index]!.tiles

        return old.size !== tiles.size || [...tiles].some((tile) => !old.has(tile))
      })

    if (changed) {
      const known = this.explored.get(map) ?? new Set<number>()

      for (const view of views) for (const tile of view.tiles) known.add(tile)
      this.explored.set(map, known)
    }

    return changed
  }

  leave(map: MapDefinition) {
    return this.views.delete(map)
  }

  knownTileCount(map: MapDefinition) {
    return this.explored.get(map)?.size ?? 0
  }

  seesWithin(map: MapDefinition, point: MapPosition, radius: number) {
    return (
      this.views
        .get(map)
        ?.some(
          ({ origin, tiles }) =>
            Math.abs(origin.x - point.x) + Math.abs(origin.y - point.y) <= radius &&
            tiles.has(point.y * map.width + point.x),
        ) ?? false
    )
  }

  tile(map: MapDefinition, x: number, y: number): MapTileVisibility {
    if (x < 0 || x >= map.width || y < 0 || y >= map.height) return 'unexplored'
    const tile = y * map.width + x

    if (!map.sightRadius || this.views.get(map)?.some((view) => view.tiles.has(tile)))
      return 'visible'

    return this.explored.get(map)?.has(tile) ? 'explored' : 'unexplored'
  }

  save(): NonNullable<GameSave['exploredTiles']> {
    return Object.fromEntries(
      [...this.maps].flatMap(([id, map]) => {
        const tiles = this.explored.get(map)

        return tiles?.size ? [[id, [...tiles].sort((a, b) => a - b)]] : []
      }),
    )
  }

  restore(saved: GameSave['exploredTiles']) {
    const explored = new Map<MapDefinition, Set<number>>()

    for (const [id, tiles] of Object.entries(saved ?? {})) {
      const map = this.maps.get(id)
      const known = new Set(tiles)

      if (
        !map?.sightRadius ||
        known.size !== tiles.length ||
        tiles.some(
          (tile) => !Number.isSafeInteger(tile) || tile < 0 || tile >= map.width * map.height,
        )
      )
        throw new Error('Invalid saved map exploration')
      explored.set(map, known)
    }

    this.explored = explored
    this.views.clear()
  }
}
