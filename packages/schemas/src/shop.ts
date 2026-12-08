import type { ShopComponentDefinition } from './scene.js'
import type { InventoryDefinition } from './inventory.js'
import type { GameRulesDefinition } from './rules.js'
import type { GameBindingDefinition } from './bindings.js'

export function shopBindings(
  shop: ShopComponentDefinition,
): { binding: GameBindingDefinition; balance: boolean; path: string[] }[] {
  return [
    { binding: shop.playerBalance, balance: true, path: ['playerBalance'] },
    ...(shop.merchantFunds.type === 'finite'
      ? [{ binding: shop.merchantFunds.balance, balance: true, path: ['merchantFunds', 'balance'] }]
      : []),
    ...Object.entries(shop.prices).flatMap(([item, prices]) =>
      (['buy', 'sell'] as const).flatMap((side) => {
        const binding = prices[side]

        return typeof binding === 'object'
          ? [{ binding, balance: false, path: ['prices', item, side] }]
          : []
      }),
    ),
  ]
}

export function shopIssues(
  shop: ShopComponentDefinition,
  inventory?: InventoryDefinition,
  rules?: GameRulesDefinition,
): { path: (string | number)[]; message: string }[] {
  const issues: ReturnType<typeof shopIssues> = []

  for (const type of Object.keys(shop.prices))
    if (!inventory || !Object.hasOwn(inventory.itemTypes, type))
      issues.push({ path: ['prices', type], message: `Unknown shop item type: ${type}` })

  for (const { binding, balance, path } of shopBindings(shop)) {
    if (binding.source !== 'game.state') continue

    const field = rules?.state.find(
      (field) => JSON.stringify(field.path) === JSON.stringify(binding.path),
    )

    if (
      !field ||
      typeof field.value !== 'number' ||
      !Number.isSafeInteger(field.value) ||
      field.value < 0
    )
      issues.push({
        path,
        message: `Shop ${balance ? 'balance' : 'price'} requires a declared nonnegative safe integer: ${binding.path.join('.')}`,
      })
  }

  return issues
}
