import { expect, it, vi } from 'vite-plus/test'
import { GameInventory, inventoryStackKey } from '@ancadeba/game-runtime'
import {
  inventoryItemTypeSchema,
  inventorySchema,
  validateInventorySources,
} from '@ancadeba/schemas'

const carried = { type: 'carried', owner: 'player' } as const
const inBasket = { type: 'inside', container: 'basket' } as const
const inPouch = { type: 'inside', container: 'pouch' } as const

const definition = inventorySchema.parse({
  'schema-version': '1.0.0',
  itemTypes: {
    basket: { label: 'Basket', container: true, capacity: 1 },
    pouch: { label: 'Pouch', container: true },
    berry: { label: 'Berry', stackable: true },
  },
  owners: { player: { label: 'Player' } },
  items: {
    basket: { itemType: 'basket', placement: carried },
    pouch: { itemType: 'pouch', placement: inBasket },
    red: { itemType: 'berry', placement: inPouch },
    blue: { itemType: 'berry', placement: inPouch },
    loose: { itemType: 'berry', placement: carried },
  },
})

it('only accepts positive whole-number capacities on container types', () => {
  for (const capacity of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(
      inventoryItemTypeSchema.safeParse({ label: 'Bag', container: true, capacity }).success,
    ).toBe(false)
  }

  expect(inventoryItemTypeSchema.safeParse({ label: 'Berry', capacity: 1 }).success).toBe(false)
})

it('counts a filled pouch as one item and makes room available as soon as it moves out', () => {
  const inventory = new GameInventory(definition)
  const changed = vi.fn()
  inventory.subscribeChanges(changed)
  const before = inventory.snapshot
  expect(inventory.move('pouch', inBasket)).toEqual({ status: 'applied', changed: false })
  expect(inventory.checkMove('loose', inBasket)).toBe('Basket is full.')
  expect(inventory.move('loose', inBasket)).toEqual({
    status: 'rejected',
    reason: 'Basket is full.',
  })
  expect(inventory.snapshot).toEqual(before)
  expect(changed).not.toHaveBeenCalled()
  expect(inventory.move('pouch', carried).status).toBe('applied')
  const pending = inventory.prepareTransfer('red', inBasket)!
  expect(pending.isCurrent()).toBe(true)
  expect(inventory.move('loose', inBasket).status).toBe('applied')
  expect(pending.isCurrent()).toBe(false)
  pending.commit()
  pending.notify()
  expect(inventory.snapshot.find((item) => item.id === 'red')?.placement).toEqual(inPouch)
  expect(changed).toHaveBeenCalledTimes(2)
})

it('rejects an oversized stack move atomically and checks the space again at confirmation', () => {
  const inventory = new GameInventory(definition)
  inventory.move('pouch', carried)
  const berry = inventory.snapshot.find((item) => item.id === 'blue')!
  const stack = inventoryStackKey(berry, definition.itemTypes)!
  const before = inventory.snapshot
  expect(inventory.moveStack(stack, 2, inBasket)).toEqual({
    status: 'rejected',
    reason: 'Basket has room for 1.',
  })
  expect(inventory.snapshot).toEqual(before)
  expect(inventory.checkStackMove(stack, 1, inBasket)).toBeUndefined()
  expect(inventory.move('loose', inBasket).status).toBe('applied')
  const full = inventory.snapshot
  expect(inventory.moveStack(stack, 1, inBasket)).toEqual({
    status: 'rejected',
    reason: 'Basket is full.',
  })
  expect(inventory.snapshot).toEqual(full)
})

it('validates batch transfers and creations against the final contents', () => {
  const inventory = new GameInventory(definition)
  const before = inventory.snapshot
  const incoming = { item: 'loose', destination: inBasket }
  const newBerry = { id: 'new-berry', itemType: 'berry', colors: {}, placement: inBasket }
  expect(inventory.prepareTransfers([incoming])).toBeUndefined()
  expect(inventory.prepareCreate([newBerry])).toBeUndefined()
  expect(
    inventory.prepareTransaction({ remove: ['red'], transfers: [], create: [newBerry] }),
  ).toBeUndefined()
  expect(inventory.snapshot).toEqual(before)
  const swap = inventory.prepareTransfers([incoming, { item: 'pouch', destination: carried }])!
  expect(swap.isCurrent()).toBe(true)
  swap.commit()
  expect(inventory.snapshot.find((item) => item.id === 'loose')?.placement).toEqual(inBasket)

  const replace = inventory.prepareTransaction({
    remove: ['loose'],
    transfers: [],
    create: [newBerry],
  })!

  expect(replace.isCurrent()).toBe(true)
  replace.commit()
  expect(
    inventory.snapshot.filter(
      (item) => item.placement.type === 'inside' && item.placement.container === 'basket',
    ),
  ).toEqual([newBerry])
})

it('rejects transferring a pouch when another ingredient remains inside it', () => {
  const inventory = new GameInventory(definition)
  const before = inventory.snapshot
  const transfer = { item: 'pouch', destination: carried }

  expect(
    inventory.prepareTransaction({ remove: ['red'], transfers: [transfer], create: [] }),
  ).toBeUndefined()
  expect(inventory.snapshot).toEqual(before)
})

it('identifies overfilled containers across source files and rejects overfilled saved contents atomically', () => {
  const extra = { itemType: 'berry', placement: inBasket, colors: {} }
  const items = { ...definition.items, extra }

  const { issues } = validateInventorySources([
    { file: 'containers.json', inventory: definition },
    {
      file: 'berries.json',
      inventory: { ...definition, items: { extra }, itemTypes: {}, owners: {} },
    },
  ])

  const message = 'Container basket holds 2 items but its capacity is 1.'
  expect(issues).toEqual([{ file: 'containers.json', path: ['items', 'basket'], message }])
  expect(() => new GameInventory({ ...definition, items })).toThrow(message)
  const inventory = new GameInventory(definition)
  const before = inventory.snapshot
  expect(() => inventory.restore(items)).toThrow(message)
  expect(inventory.snapshot).toEqual(before)
})
