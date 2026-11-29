import { expect, it, vi } from 'vite-plus/test'
import type { InventoryItemSnapshot } from '@ancadeba/game-runtime'
import {
  inventoryItemTypeSchema,
  inventorySchema,
  type InventoryPlacement,
} from '@ancadeba/schemas'
import { GameInventory, inventoryStacks } from '@ancadeba/game-runtime'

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

it('moves the requested number in ID order, skipping reserved copies and committing one batch', () => {
  const carried: InventoryPlacement = { type: 'carried', owner: 'player' }
  const inside: InventoryPlacement = { type: 'inside', container: 'basket' }

  const definition = inventorySchema.parse({
    'schema-version': '1.0.0',
    itemTypes: {
      berry: { label: 'Berry', stackable: true },
      basket: { label: 'Basket', container: true },
    },
    owners: { player: { label: 'Player' } },
    items: {
      basket: { itemType: 'basket', placement: carried },
      ...Object.fromEntries(
        ['d', 'c', 'a', 'b'].map((id) => [id, { itemType: 'berry', placement: carried }]),
      ),
      stored: { itemType: 'berry', placement: inside },
    },
  })

  const inventory = new GameInventory(definition)
  const stacks = inventoryStacks(inventory.snapshot, definition.itemTypes)
  const key = [...stacks].find(([, members]) => members.length === 4)![0]
  const token = { encounter: 'fight' }
  const changed = vi.fn()
  inventory.subscribeChanges(changed)
  expect(inventory.checkStackMove(key, 3, inside)).toBeUndefined()
  inventory.reserveItem('a', token)
  inventory.reserveItem('c', token)
  const before = inventory.snapshot
  changed.mockClear()

  for (const quantity of [0, -1, 1.5, NaN, Infinity, 3, 5]) {
    expect(inventory.moveStack(key, quantity, inside).status).toBe('rejected')
  }

  expect(inventory.moveStack(key, 1, carried).status).toBe('rejected')
  expect(inventory.moveStack(key, 1, { type: 'inside', container: 'missing' }).status).toBe(
    'rejected',
  )
  expect(inventory.moveStack('basket', 1, inside).status).toBe('rejected')
  expect(changed).not.toHaveBeenCalled()
  expect(inventory.snapshot).toEqual(before)

  inventory.releaseItems(token, 'c')
  changed.mockClear()
  expect(inventory.moveStack(key, 2, inside)).toEqual({ status: 'applied', changed: true })
  expect(changed).toHaveBeenCalledTimes(1)
  expect(
    inventory.snapshot
      .filter((item) => item.placement.type === 'inside')
      .map(({ id }) => id)
      .sort(),
  ).toEqual(['b', 'c', 'stored'])
  expect(inventory.isReserved('a')).toBe(true)
  expect(inventory.moveStack(key, 2, inside).status).toBe('rejected')
  expect(changed).toHaveBeenCalledTimes(1)
})
