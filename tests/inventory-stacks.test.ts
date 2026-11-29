import { expect, it } from 'vite-plus/test'
import type { InventoryItemSnapshot } from '@ancadeba/game-runtime'
import { inventoryItemTypeSchema } from '@ancadeba/schemas'
import { inventoryStacks } from '../packages/ui-components/src/inventoryStacks.js'

it('groups matching instances in first-seen order and keeps distinct placements, dyes, and containers separate', () => {
  const types = {
    bead: inventoryItemTypeSchema.parse({
      label: 'Bead',
      stackable: true,
      equipmentSlots: ['neck'],
    }),
    pin: inventoryItemTypeSchema.parse({ label: 'Pin' }),
    bag: inventoryItemTypeSchema.parse({ label: 'Bag', stackable: true, container: true }),
  }

  const bead: InventoryItemSnapshot = {
    id: 'a',
    itemType: 'bead',
    placement: { type: 'carried', owner: 'hero' },
    colors: { stone: '#aabbcc', band: '#000000' },
  }

  const items: InventoryItemSnapshot[] = [
    bead,
    { ...bead, id: 'pin1', itemType: 'pin' },
    { ...bead, id: 'b', colors: { band: '#000000', stone: '#aabbcc' } },
    { ...bead, id: 'dyed', colors: { ...bead.colors, stone: '#ffffff' } },
    { ...bead, id: 'pin2', itemType: 'pin' },
    { ...bead, id: 'bag1', itemType: 'bag' },
    { ...bead, id: 'bag2', itemType: 'bag' },
    { ...bead, id: 'nested1', placement: { type: 'inside', container: 'bag1' } },
    { ...bead, id: 'nested2', placement: { type: 'inside', container: 'bag2' } },
    { ...bead, id: 'nested3', placement: { type: 'inside', container: 'bag1' } },
    { ...bead, id: 'other-owner', placement: { type: 'carried', owner: 'merchant' } },
    { ...bead, id: 'worn', placement: { type: 'equipped', owner: 'hero', slot: 'neck' } },
  ]

  const rows = [...inventoryStacks(items, types).values()].map((members) =>
    members.map(({ id }) => id),
  )

  expect(rows).toEqual([
    ['a', 'b'],
    ['pin1'],
    ['dyed'],
    ['pin2'],
    ['bag1'],
    ['bag2'],
    ['nested1', 'nested3'],
    ['nested2'],
    ['other-owner'],
    ['worn'],
  ])
})
