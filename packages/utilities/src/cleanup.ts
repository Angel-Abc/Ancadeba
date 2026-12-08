export function runCleanups(cleanups: readonly (() => void)[]): void {
  const errors: unknown[] = []

  for (const cleanup of cleanups) {
    try {
      cleanup()
    } catch (error) {
      errors.push(error)
    }
  }

  if (errors.length) throw new AggregateError(errors, 'Cleanup failed')
}
