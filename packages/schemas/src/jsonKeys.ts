/** Detect own keys that JSON record parsing would silently discard. */
export function containsProtoKey(input: unknown): boolean {
  const pending = [input]
  const seen = new WeakSet<object>()

  while (pending.length) {
    const value = pending.pop()

    if (!value || typeof value !== 'object' || seen.has(value)) continue

    if (Object.hasOwn(value, '__proto__')) return true
    seen.add(value)

    for (const child of Object.values(value))
      if (child && typeof child === 'object') pending.push(child)
  }

  return false
}
