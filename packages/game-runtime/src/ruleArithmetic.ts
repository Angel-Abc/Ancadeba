import type { RuleEffect } from '@ancadeba/schemas'

export type AdjustStateEffect = Extract<RuleEffect, { type: 'adjust-state' }>

export function adjustStateValue(current: unknown, effect: AdjustStateEffect): number | undefined {
  if (typeof current !== 'number') return

  return finiteArithmetic(effect.operation, current, effect.value)
}

export function finiteArithmetic(
  operation: AdjustStateEffect['operation'],
  left: number,
  right: number,
): number | undefined {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return
  let result: number

  switch (operation) {
    case 'add':
      result = left + right
      break
    case 'subtract':
      result = left - right
      break
    case 'multiply':
      result = left * right
      break
    case 'divide':
      result = left / right
      break
  }

  return Number.isFinite(result) ? result : undefined
}
