import type { RuleEffect } from '@ancadeba/schemas'

export type AdjustStateEffect = Extract<RuleEffect, { type: 'adjust-state' }>

export function adjustStateValue(current: unknown, effect: AdjustStateEffect): number | undefined {
  if (typeof current !== 'number') return

  let result: number

  switch (effect.operation) {
    case 'add':
      result = current + effect.value
      break
    case 'subtract':
      result = current - effect.value
      break
    case 'multiply':
      result = current * effect.value
      break
    case 'divide':
      result = current / effect.value
      break
  }

  return Number.isFinite(result) ? result : undefined
}
