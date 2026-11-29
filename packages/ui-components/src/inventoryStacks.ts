import type { InventoryItemSnapshot } from '@ancadeba/game-runtime'
import type { InventoryDefinition } from '@ancadeba/schemas'

/** Keep rows in inventory order, including the position of the first member of each stack. */
export function inventoryStacks(
  items: readonly InventoryItemSnapshot[],
  itemTypes: InventoryDefinition['itemTypes'],
) {
  const rows = new Map<string, InventoryItemSnapshot[]>()

  for (const item of items) {
    const type = itemTypes[item.itemType]!
    const { placement, colors } = item
    let key = item.id

    if (type.stackable && !type.container && placement.type !== 'equipped') {
      key = JSON.stringify([
        placement.type,
        placement.type === 'inside' ? placement.container : placement.owner,
        item.itemType,
        Object.keys(colors)
          .sort()
          .map((name) => [name, colors[name]]),
      ])
    }

    const members = rows.get(key)

    if (members) members.push(item)
    else rows.set(key, [item])
  }

  return rows
}
