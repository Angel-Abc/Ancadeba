import type { EncounterExpression, EncounterReference, EncounterValue } from '@ancadeba/schemas'
import { finiteArithmetic } from './ruleArithmetic.js'

export class EncounterRejection extends Error {
  constructor(
    readonly code:
      | 'condition'
      | 'arithmetic'
      | 'reference'
      | 'collection'
      | 'bounds'
      | 'recursive_event'
      | 'limit',
    message: string,
  ) {
    super(message)
  }
}

export function asList(value: EncounterValue) {
  if (!Array.isArray(value)) throw new EncounterRejection('collection', 'Expected an ID list')

  return value
}

function numeric(value: EncounterValue) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new EncounterRejection('arithmetic', 'Expected a finite number')

  return value
}

/** One shared budget for guards, expressions, transfers, calls and event handlers. */
export class EncounterEvaluator {
  static readonly budget = 2048
  private remaining = EncounterEvaluator.budget

  get used() {
    return EncounterEvaluator.budget - this.remaining
  }
  constructor(private readonly read: (ref: EncounterReference) => EncounterValue) {}

  spend(units = 1) {
    this.remaining -= units

    if (this.remaining < 0)
      throw new EncounterRejection('limit', 'Encounter action exceeded its work limit')
  }

  test(expr: EncounterExpression) {
    return this.evaluate(expr) === true
  }

  evaluate(expr: EncounterExpression): EncounterValue {
    this.spend()

    if (typeof expr !== 'object') return expr

    if ('scope' in expr) return this.read(expr)

    switch (expr.op) {
      case 'not':
        return !this.test(expr.value)
      case 'floor':
        return Math.floor(numeric(this.evaluate(expr.value)))
      case 'count':
        return asList(this.evaluate(expr.value)).length
      case 'if':
        return this.evaluate(this.test(expr.condition) ? expr.then : expr.else)
      case 'clamp': {
        const value = numeric(this.evaluate(expr.value))
        const lower = numeric(this.evaluate(expr.min))
        const upper = numeric(this.evaluate(expr.max))

        if (lower > upper) throw new EncounterRejection('bounds', 'Clamp minimum exceeds maximum')

        return Math.max(lower, Math.min(value, upper))
      }

      case 'and':
        return this.test(expr.left) && this.test(expr.right)
      case 'or':
        return this.test(expr.left) || this.test(expr.right)
      case 'eq':
        return this.evaluate(expr.left) === this.evaluate(expr.right)
      case 'neq':
        return this.evaluate(expr.left) !== this.evaluate(expr.right)
      case 'concat': {
        const left = this.evaluate(expr.left)
        const right = this.evaluate(expr.right)

        if (Array.isArray(left) || Array.isArray(right))
          throw new EncounterRejection('reference', 'Expected scalar text operands')
        const text = String(left) + String(right)

        if (text.length > 4096)
          throw new EncounterRejection('limit', 'Text value exceeds 4096 characters')
        this.spend(Math.ceil(text.length / 64))

        return text
      }

      case 'cycleNumber': {
        const items = asList(this.evaluate(expr.left))
        const index = numeric(this.evaluate(expr.right))

        if (!items.length || !Number.isSafeInteger(index) || index < 0)
          throw new EncounterRejection(
            'collection',
            'Expected a non-empty cycle and a nonnegative integer index',
          )
        const token = items[index % items.length]!

        if (!/^-?\d+$/.test(token) || !Number.isSafeInteger(Number(token)))
          throw new EncounterRejection('collection', 'Cycle entry must be an integer')

        return Number(token)
      }

      case 'contains': {
        const list = asList(this.evaluate(expr.left))
        const item = this.evaluate(expr.right)
        this.spend(Math.ceil(list.length / 64))

        return typeof item === 'string' && list.includes(item)
      }

      case 'at': {
        const list = asList(this.evaluate(expr.left))
        const index = numeric(this.evaluate(expr.right))

        if (!Number.isSafeInteger(index) || index < 0 || index >= list.length)
          throw new EncounterRejection('collection', 'Invalid list index')

        return list[index]!
      }

      default: {
        const left = numeric(this.evaluate(expr.left))
        const right = numeric(this.evaluate(expr.right))

        switch (expr.op) {
          case 'remainder':
            if (right === 0)
              throw new EncounterRejection(
                'arithmetic',
                'Cannot take a remainder with a zero divisor',
              )

            return left % right || 0
          case 'min':
            return Math.min(left, right)
          case 'max':
            return Math.max(left, right)
          case 'lt':
            return left < right
          case 'lte':
            return left <= right
          case 'gt':
            return left > right
          case 'gte':
            return left >= right
          default: {
            if (expr.op === 'divide' && right === 0)
              throw new EncounterRejection('arithmetic', 'Cannot divide by zero')
            const result = finiteArithmetic(expr.op, left, right)

            if (result === undefined)
              throw new EncounterRejection('arithmetic', 'Non-finite expression result')

            return result
          }
        }
      }
    }
  }
}
