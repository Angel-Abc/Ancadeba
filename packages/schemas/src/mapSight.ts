import {
  isMapEncounterGuard,
  resolveMapObject,
  type MapDefinition,
  type MapObject,
  type MapObjectStateReader,
  type MapPosition,
} from './map.js'

/** Take one snapshot of opaque objects for all rays cast in this field of view. */
export function mapSightBlockers(
  map: MapDefinition,
  objects?: {
    present(object: MapObject): boolean
    position(object: MapObject): MapPosition
    read?: MapObjectStateReader
  },
) {
  const occupied = new Set<number>()

  for (const object of map.objects ?? []) {
    if (objects ? !objects.present(object) : isMapEncounterGuard(map, object)) continue
    const appearance = resolveMapObject(object, objects?.read)

    if (appearance.visible === false || !appearance.blocksSight) continue
    const point = objects?.position(object) ?? object
    occupied.add(point.y * map.width + point.x)
  }

  return (x: number, y: number) => {
    const ground = map.tiles[y]?.[x]

    if (!ground || occupied.has(y * map.width + x) || map.terrain[ground]?.blocksSight) return true

    return (
      map.layers?.some((layer) => {
        const tile = layer.tiles[y]?.[x]

        return layer.visible !== false && tile != null && map.terrain[tile]?.blocksSight
      }) ?? false
    )
  }
}

/** Trace tile centers with integer boundary comparisons. At a corner either open side admits sight. */
export function hasMapLineOfSight(
  from: MapPosition,
  to: MapPosition,
  blocked: (x: number, y: number) => boolean,
): boolean {
  const dx = Math.abs(to.x - from.x)
  const dy = Math.abs(to.y - from.y)

  if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) return false
  const sx = Math.sign(to.x - from.x)
  const sy = Math.sign(to.y - from.y)
  let x = from.x
  let y = from.y
  let crossedX = 0
  let crossedY = 0

  while (x !== to.x || y !== to.y) {
    const order = (2 * crossedX + 1) * dy - (2 * crossedY + 1) * dx

    if (order === 0 && blocked(x + sx, y) && blocked(x, y + sy)) return false

    if (order <= 0) {
      x += sx
      crossedX++
    }

    if (order >= 0) {
      y += sy
      crossedY++
    }

    if ((x !== to.x || y !== to.y) && blocked(x, y)) return false
  }

  return true
}

export function visibleMapTiles(
  map: MapDefinition,
  origin: MapPosition,
  radius: number,
  blocked = mapSightBlockers(map),
): Set<number> {
  const tiles = new Set<number>()

  if (!Number.isSafeInteger(radius) || radius < 0) return tiles

  for (
    let y = Math.max(0, origin.y - radius);
    y <= Math.min(map.height - 1, origin.y + radius);
    y++
  ) {
    const reach = radius - Math.abs(y - origin.y)

    for (
      let x = Math.max(0, origin.x - reach);
      x <= Math.min(map.width - 1, origin.x + reach);
      x++
    ) {
      if (hasMapLineOfSight(origin, { x, y }, blocked)) tiles.add(y * map.width + x)
    }
  }

  return tiles
}
