import type { MapDefinition, MapPosition } from '@ancadeba/schemas'

/** A single-source search. Tile costs are paid on entry, including the destination. */
export class MapDistanceMap {
  private readonly times: Float64Array
  private readonly steps: Uint32Array
  private readonly previous: Int32Array
  private readonly width: number

  constructor(
    map: Pick<MapDefinition, 'width' | 'height'>,
    origin: MapPosition,
    costAt: (tile: MapPosition) => number | undefined,
  ) {
    this.width = map.width
    const size = map.width * map.height
    this.times = new Float64Array(size).fill(Infinity)
    this.steps = new Uint32Array(size)
    this.previous = new Int32Array(size).fill(-1)
    const start = origin.y * map.width + origin.x
    this.times[start] = 0

    const frontier = new TileHeap(
      (a, b) => this.times[a]! - this.times[b]! || this.steps[a]! - this.steps[b]! || a - b,
    )

    frontier.push(start)

    const visit = (from: number, x: number, y: number) => {
      const tile = y * map.width + x

      if (this.times[tile] !== Infinity) return
      const cost = costAt({ x, y })

      if (cost === undefined) return
      // Every incoming edge pays the same tile cost. The first predecessor popped
      // therefore gives the lowest (time, steps), even across zero-cost terrain.
      this.times[tile] = this.times[from]! + cost
      this.steps[tile] = this.steps[from]! + 1
      this.previous[tile] = from
      frontier.push(tile)
    }

    for (let from = frontier.pop(); from !== undefined; from = frontier.pop()) {
      const x = from % map.width
      const y = Math.floor(from / map.width)

      if (y > 0) visit(from, x, y - 1)

      if (x + 1 < map.width) visit(from, x + 1, y)

      if (y + 1 < map.height) visit(from, x, y + 1)

      if (x > 0) visit(from, x - 1, y)
    }
  }

  distanceTo({ x, y }: MapPosition) {
    const index = y * this.width + x

    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      x >= this.width ||
      !Number.isFinite(this.times[index])
    )
      return

    return { timeMs: this.times[index]!, steps: this.steps[index]! }
  }

  /** Ordered steps after the origin, ending at the selected tile. */
  routeTo(destination: MapPosition): MapPosition[] | undefined {
    if (!this.distanceTo(destination)) return
    const route: MapPosition[] = []
    let tile = destination.y * this.width + destination.x

    while (this.previous[tile] !== -1) {
      route.push({ x: tile % this.width, y: Math.floor(tile / this.width) })
      tile = this.previous[tile]!
    }

    return route.reverse()
  }
}

class TileHeap {
  private readonly tiles: number[] = []
  constructor(private readonly compare: (a: number, b: number) => number) {}

  push(tile: number) {
    let index = this.tiles.length
    this.tiles.push(tile)

    while (index > 0) {
      const parent = Math.floor((index - 1) / 2)

      if (this.compare(this.tiles[parent]!, tile) <= 0) break
      this.tiles[index] = this.tiles[parent]!
      index = parent
    }

    this.tiles[index] = tile
  }

  pop() {
    const first = this.tiles[0]
    const last = this.tiles.pop()

    if (!this.tiles.length || last === undefined) return first
    let index = 0

    while (2 * index + 1 < this.tiles.length) {
      let child = 2 * index + 1

      if (
        child + 1 < this.tiles.length &&
        this.compare(this.tiles[child + 1]!, this.tiles[child]!) < 0
      )
        child++

      if (this.compare(last, this.tiles[child]!) <= 0) break
      this.tiles[index] = this.tiles[child]!
      index = child
    }

    this.tiles[index] = last

    return first
  }
}
