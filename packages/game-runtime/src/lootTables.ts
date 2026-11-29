import type { GameSave, LootTable } from '@ancadeba/schemas'
import type {
  IGameInventory,
  InventoryItemSnapshot,
  PreparedInventoryTransfer,
} from './inventory.js'

/** Resolve a zero-based ticket in the half-open intervals defined by the authored weights. */
export function lootEntryAt(table: LootTable, ticket: number): LootTable[number] {
  if (Number.isSafeInteger(ticket) && ticket >= 0)
    for (const entry of table) {
      if (ticket < entry.weight) return entry
      ticket -= entry.weight
    }

  throw new RangeError('Loot ticket outside the table')
}

// A 32-bit integer permutation. Rejection sampling gives every ticket the same range.
function mix(word: number): number {
  word = Math.imul(word ^ (word >>> 16), 0x85ebca6b)
  word = Math.imul(word ^ (word >>> 13), 0xc2b2ae35)

  return (word ^ (word >>> 16)) >>> 0
}

function lootTicket(seed: number, source: string, count: number, total: number): number {
  if (!Number.isSafeInteger(total) || total <= 0 || total > 0x100000000)
    throw new RangeError('Loot weights must fit in the 32-bit draw range')
  let hash = seed

  for (const char of source) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  let word = mix(hash ^ Math.floor(count / 0x100000000)) + (count % 0x100000000)
  const limit = 0x100000000 - (0x100000000 % total)
  let value = mix(word)

  while (value >= limit) value = mix(++word)

  return value % total
}

export interface PreparedLootDraw {
  readonly items: InventoryItemSnapshot[]
  isCurrent(): boolean
  commit(): void
}

/** Draws are proposals until the enclosing rule, quest settlement or victory commits. */
export class GameLoot {
  private counts = new Map<string, number>()

  constructor(
    private readonly tables: Readonly<Record<string, LootTable>>,
    private seed: number,
  ) {
    if (seed !== seed >>> 0) throw new RangeError('Loot seed must be an unsigned 32-bit integer')
  }

  save(): NonNullable<GameSave['loot']> {
    return { seed: this.seed, counts: Object.fromEntries(this.counts) }
  }

  restore(snapshot: NonNullable<GameSave['loot']>): void {
    this.seed = snapshot.seed
    this.counts = new Map(Object.entries(snapshot.counts))
  }

  prepare(tableId: string, source: string, owner: string): PreparedLootDraw {
    if (!Object.hasOwn(this.tables, tableId)) throw new Error('Unknown loot table: ' + tableId)
    const table = this.tables[tableId]!
    const counts = this.counts
    const previous = counts.get(source) ?? 0
    const count = previous + 1

    if (!Number.isSafeInteger(count)) throw new RangeError('Loot draw count exhausted')
    const total = table.reduce((sum, entry) => sum + entry.weight, 0)
    const entry = lootEntryAt(table, lootTicket(this.seed, source, count, total))
    const isCurrent = () => this.counts === counts && (counts.get(source) ?? 0) === previous

    return {
      items: Array.from({ length: entry.quantity }, (_, index) => ({
        id: `loot-draw-${source}-${count}-${index + 1}`,
        itemType: entry.itemType,
        placement: { type: 'carried', owner },
        colors: {},
      })),
      isCurrent,
      commit: () => {
        if (!isCurrent()) throw new Error('Stale loot draw')
        this.counts.set(source, count)
      },
    }
  }

  prepareRule(
    inventory: IGameInventory | undefined,
    table: string,
    action: string,
    owner: string,
  ): PreparedInventoryTransfer | undefined {
    const draw = this.prepare(table, 'rule-' + action, owner)
    const creation = inventory?.prepareCreate?.(draw.items)

    if (!creation) return

    return {
      isCurrent: () => draw.isCurrent() && creation.isCurrent(),
      commit: () => {
        if (!draw.isCurrent() || !creation.isCurrent()) return
        creation.commit()
        draw.commit()
      },
      notify: () => creation.notify(),
    }
  }
}
