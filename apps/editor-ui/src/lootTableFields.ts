import type { LootTable } from '@ancadeba/schemas'
import type { RuleFormControls } from './ruleFormControls.js'
import { fieldPath } from './specialistEntries.js'

export function lootTableFields(
  controls: RuleFormControls,
  table: LootTable,
  itemTypes: string[],
  change: (edit: () => void) => void,
): HTMLElement[] {
  const { t, group, input, select, button, create } = controls
  const chances = table.map(() => create('output'))

  const updateChances = () => {
    const total = table.reduce((sum, entry) => sum + entry.weight, 0)
    table.forEach(({ weight }, index) => {
      const share = total > 0 ? (weight * 100) / total : 0

      const percent =
        share > 0 && share < 0.01
          ? '<0.01'
          : share > 99.99 && share < 100
            ? '>99.99'
            : Number(share.toFixed(2))

      chances[index]!.textContent = t('loot.chance', { percent })
    })
  }

  updateChances()

  const rows = table.map((entry, index) =>
    group(
      t('loot.entry', { number: index + 1 }),
      fieldPath(
        input(t('loot.entryId'), entry.id, (value) => {
          entry.id = value.trim()
        }),
        index,
        'id',
      ),
      fieldPath(
        select(t('story.rewardItemType'), entry.itemType, itemTypes, (value) => {
          entry.itemType = value
        }),
        index,
        'itemType',
      ),
      fieldPath(
        input(
          t('loot.quantity'),
          String(entry.quantity),
          (value) => {
            entry.quantity = Number(value)
          },
          'number',
        ),
        index,
        'quantity',
      ),
      fieldPath(
        input(
          t('loot.weight'),
          String(entry.weight),
          (value) => {
            entry.weight = Number(value)
            updateChances()
          },
          'number',
        ),
        index,
        'weight',
      ),
      chances[index]!,
      button(
        t('loot.removeEntry'),
        () =>
          change(() => {
            table.splice(index, 1)
          }),
        table.length === 1,
      ),
    ),
  )

  return [
    ...rows,
    button(
      t('loot.addEntry'),
      () =>
        change(() => {
          let number = table.length + 1

          while (table.some((entry) => entry.id === 'entry-' + number)) number++
          table.push({ id: 'entry-' + number, itemType: itemTypes[0]!, quantity: 1, weight: 1 })
        }),
      !itemTypes.length || table.length >= 100,
    ),
  ]
}
