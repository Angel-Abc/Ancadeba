import { describe, expect, it } from 'vite-plus/test'
import { GameLoot, lootEntryAt } from '@ancadeba/game-runtime'
import { lootTableSchema, inventorySchema, validateInventorySources } from '@ancadeba/schemas'

const supplies = [
  { id: 'biscuits', itemType: 'biscuit', quantity: 2, weight: 6 },
  { id: 'candle', itemType: 'candle', quantity: 1, weight: 3 },
  { id: 'charm', itemType: 'charm', quantity: 1, weight: 1 },
]

describe('shared weighted loot tables', () => {
  it('assigns exactly six, three and one tickets including every boundary', () => {
    expect(Array.from({ length: 10 }, (_, ticket) => lootEntryAt(supplies, ticket).id)).toEqual([
      'biscuits',
      'biscuits',
      'biscuits',
      'biscuits',
      'biscuits',
      'biscuits',
      'candle',
      'candle',
      'candle',
      'charm',
    ])

    for (const ticket of [-1, 1.5, 10]) expect(() => lootEntryAt(supplies, ticket)).toThrow()
  })

  it('rejects invalid entries, unresolved item types and duplicate tables across inventory files', () => {
    for (const table of [
      [],
      [supplies[0], supplies[0]],
      [{ ...supplies[0], weight: 0 }],
      [{ ...supplies[0], weight: 1.5 }],
      [{ ...supplies[0], quantity: 0 }],
    ])
      expect(lootTableSchema.safeParse(table).success).toBe(false)

    const inventory = inventorySchema.parse({
      'schema-version': '1.0.0',
      lootTables: { supplies },
      itemTypes: {},
      items: {},
      owners: {},
    })

    const { issues } = validateInventorySources([
      { file: 'a', inventory },
      { file: 'b', inventory },
    ])

    expect(issues).toContainEqual(
      expect.objectContaining({ file: 'b', path: ['lootTables', 'supplies'] }),
    )
    expect(issues).toContainEqual(
      expect.objectContaining({ file: 'a', path: ['lootTables', 'supplies', '0', 'itemType'] }),
    )
  })

  it('advances only committed draws, generates distinct instances and restores the next draw', () => {
    const loot = new GameLoot({ supplies }, 42)
    const first = loot.prepare('supplies', 'rule-chest', 'player')
    const stale = loot.prepare('supplies', 'rule-chest', 'player')
    expect(stale.items).toEqual(first.items)
    expect(loot.save().counts).toEqual({})
    first.commit()
    expect(stale.isCurrent()).toBe(false)
    const next = loot.prepare('supplies', 'rule-chest', 'player')
    expect(
      next.items.every((item) => first.items.every((previous) => previous.id !== item.id)),
    ).toBe(true)
    const restored = new GameLoot({ supplies }, 99)
    restored.restore(loot.save())
    expect(restored.prepare('supplies', 'rule-chest', 'player').items).toEqual(next.items)
  })
})
