import { inventoryOwner, type InventoryItem, type QuestDefinition } from '@ancadeba/schemas'

type HandIn = QuestDefinition['handIns'][number]

/** Allocate concrete instances once across the quest and its chosen outcome. */
export function matchQuestHandIns(
  entries: readonly HandIn[],
  items: ReadonlyMap<string, InventoryItem>,
  isReserved: (id: string) => boolean,
) {
  if (!entries.length) return []
  const filled = new Set<string>()

  for (const { placement } of items.values())
    if (placement.type === 'inside') filled.add(placement.container)

  const eligibleOwner = (id: string) => {
    const item = items.get(id)

    if (!item || item.placement.type === 'equipped' || filled.has(id) || isReserved(id)) return

    return inventoryOwner(items, id)
  }

  const byOwnerAndType = new Map<string, string[]>()

  if (entries.some((entry) => entry.itemType !== undefined)) {
    const named = new Set(entries.map((entry) => entry.item))

    for (const [id, item] of items) {
      if (named.has(id)) continue
      const owner = eligibleOwner(id)

      if (owner === undefined) continue
      const key = JSON.stringify([owner, item.itemType])
      const group = byOwnerAndType.get(key)

      if (group) group.push(id)
      else byOwnerAndType.set(key, [id])
    }

    for (const group of byOwnerAndType.values()) group.sort()
  }

  return entries.map((entry) => {
    if (entry.item !== undefined) {
      const complete = eligibleOwner(entry.item) === entry.owner

      return { entry, ids: complete ? [entry.item] : [], complete }
    }

    const candidates = byOwnerAndType.get(JSON.stringify([entry.owner, entry.itemType]))
    const ids = candidates?.splice(0, entry.quantity) ?? []

    return { entry, ids, complete: ids.length === entry.quantity }
  })
}
