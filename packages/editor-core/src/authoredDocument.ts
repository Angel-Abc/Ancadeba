import { containsProtoKey } from '@ancadeba/schemas'
import { z } from 'zod'

export function discardedRecordKeys(source: unknown, parsed: unknown): (string | number)[][] {
  const issues: (string | number)[][] = []
  const path: (string | number)[] = []

  function compare(raw: unknown, result: unknown): void {
    // Opaque extension values retain their identity. Only compare objects the schema decoded.
    if (raw === result || !raw || typeof raw !== 'object' || !result || typeof result !== 'object')
      return

    if (Object.hasOwn(raw, '__proto__') && !Object.hasOwn(result, '__proto__'))
      issues.push([...path, '__proto__'])

    for (const [key, child] of Object.entries(result)) {
      if (!child || typeof child !== 'object') continue

      path.push(Array.isArray(result) ? Number(key) : key)
      compare(Object.getOwnPropertyDescriptor(raw, key)?.value, child)
      path.pop()
    }
  }

  compare(source, parsed)

  return issues
}

/** Report discarded command entries before the transport serializes the parsed command. */
export function authoredDocument<T extends z.ZodType>(schema: T) {
  return z.preprocess((input, context) => {
    if (containsProtoKey(input)) {
      const result = schema.safeParse(input)

      if (result.success)
        for (const path of discardedRecordKeys(input, result.data))
          context.addIssue({ code: 'custom', path, message: 'Reserved record key: __proto__' })
    }

    return input
  }, schema)
}
