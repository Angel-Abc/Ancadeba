import { expect, it } from 'vite-plus/test'
import {
  hasMapLineOfSight,
  mapDefinitionSchema,
  mapSightBlockers,
  visibleMapTiles,
} from '@ancadeba/schemas'

it('sees the near face of a wall and uses symmetric diagonal corner rules', () => {
  const from = { x: 0, y: 0 }
  expect(hasMapLineOfSight(from, { x: 1.5, y: 2 }, () => false)).toBe(false)
  const wall = (x: number, y: number) => x === 1 && y === 0
  const corner = (x: number, y: number) => wall(x, y) || (x === 0 && y === 1)
  expect(hasMapLineOfSight(from, { x: 1, y: 0 }, wall)).toBe(true)
  expect(hasMapLineOfSight(from, { x: 2, y: 0 }, wall)).toBe(false)
  const diagonal = { x: 2, y: 2 }
  expect(hasMapLineOfSight(from, diagonal, corner)).toBe(false)
  expect(hasMapLineOfSight(diagonal, from, corner)).toBe(false)
  expect(hasMapLineOfSight(from, diagonal, wall)).toBe(true)
})

it('resolves doors, moving blockers and visible overlay terrain independently of collision', () => {
  const map = mapDefinitionSchema.parse({
    'schema-version': '1.0.0',
    type: 'square-grid',
    width: 5,
    height: 1,
    sightRadius: 4,
    terrain: {
      ground: { color: '#ffffff' },
      water: { color: '#0000ff', walkable: false },
      hedge: { color: '#00ff00', blocksSight: true },
    },
    tiles: [['ground', 'water', 'ground', 'ground', 'ground']],
    objects: [
      {
        id: 'door',
        label: 'Door',
        action: 'open',
        terrain: 'ground',
        x: 2,
        y: 0,
        blocksSight: true,
        states: [{ id: 'open', when: { path: ['open'], value: true }, blocksSight: false }],
      },
    ],
    layers: [
      {
        id: 'hedges',
        visible: false,
        collision: false,
        tiles: [[null, 'hedge', null, null, null]],
      },
    ],
  })

  const field = (open: boolean, x: number, present = true) => [
    ...visibleMapTiles(
      map,
      { x: 0, y: 0 },
      4,
      mapSightBlockers(map, {
        read: () => open,
        position: () => ({ x, y: 0 }),
        present: () => present,
      }),
    ),
  ]

  expect(field(false, 2)).toEqual([0, 1, 2])
  expect(field(true, 2)).toEqual([0, 1, 2, 3, 4])
  expect(field(false, 3)).toEqual([0, 1, 2, 3])
  expect(field(false, 2, false)).toEqual([0, 1, 2, 3, 4])
  map.layers![0]!.visible = true
  expect(field(true, 2)).toEqual([0, 1])
  expect([...visibleMapTiles(map, { x: 4, y: 0 }, 1)]).toEqual([3, 4])
})
