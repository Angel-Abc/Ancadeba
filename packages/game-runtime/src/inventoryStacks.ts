import type { InventoryItemSnapshot } from './inventory.js'
import type { InventoryDefinition } from '@ancadeba/schemas'

export function inventoryStackKey(
  item: InventoryItemSnapshot,
  itemTypes: InventoryDefinition['itemTypes'],
) {
  const type = itemTypes[item.itemType]!
  const { placement, colors } = item

  if (!type.stackable || type.container || placement.type === 'equipped') return

  return JSON.stringify([
    placement.type,
    placement.type === 'inside' ? placement.container : placement.owner,
    item.itemType,
    Object.keys(colors)
      .sort()
      .map((name) => [name, colors[name]]),
  ])
}

/** Keep first-seen row order. Unstackable items use their instance ID as the row key. */
export function inventoryStacks(
  items: readonly InventoryItemSnapshot[],
  itemTypes: InventoryDefinition['itemTypes'],
) {
  const rows = new Map<string, InventoryItemSnapshot[]>()

  for (const item of items) {
    const key = inventoryStackKey(item, itemTypes) ?? item.id
    const members = rows.get(key)

    if (members) members.push(item)
    else rows.set(key, [item])
  }

  return rows
}
