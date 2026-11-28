import { describe, expect, it, vi } from 'vite-plus/test'
import { MapDistanceMap } from '@ancadeba/game-runtime'

describe('full map distances', () => {
  it('previews multiple destinations from one weighted search, including a longer, faster route', () => {
    const cost = vi.fn(({ x, y }: { x: number; y: number }) => {
      if (x === 3) return undefined

      return y === 0 && x === 1 ? 100 : 1
    })

    const map = new MapDistanceMap({ width: 5, height: 2 }, { x: 0, y: 0 }, cost)
    cost.mockClear()
    expect(map.distanceTo({ x: 2, y: 0 })).toEqual({ timeMs: 4, steps: 4 })
    expect(map.routeTo({ x: 2, y: 0 })).toEqual([
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 2, y: 0 },
    ])
    expect(map.distanceTo({ x: 1, y: 0 })).toEqual({ timeMs: 100, steps: 1 })
    expect(map.routeTo({ x: 0, y: 0 })).toEqual([])

    for (const x of [-1, 3, 4, 5, 0.5]) expect(map.routeTo({ x, y: 0 })).toBeUndefined()
    expect(cost).not.toHaveBeenCalled()
  })

  it('minimizes steps and picks a stable predecessor across equal zero-time routes', () => {
    const map = new MapDistanceMap({ width: 3, height: 3 }, { x: 0, y: 0 }, () => 0)
    expect(map.distanceTo({ x: 2, y: 2 })).toEqual({ timeMs: 0, steps: 4 })
    expect(map.routeTo({ x: 2, y: 2 })).toEqual([
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1 },
      { x: 2, y: 2 },
    ])
  })
})
