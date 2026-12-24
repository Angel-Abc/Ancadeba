import type { IMonotonicClock, ITaskScheduler } from '@ancadeba/utilities'

/** Runs gameplay callbacks in deadline order, preserving registration order for ties. */
export class ExplorationReplayClock implements IMonotonicClock, ITaskScheduler {
  private time = 0
  private remainingCallbacks = 100_000
  private readonly pending = new Set<{ due: number; callback: () => void }>()

  now() {
    return this.time
  }

  schedule(callback: () => void, delayMs: number) {
    const task = { due: this.time + Math.max(0, delayMs), callback }
    this.pending.add(task)

    return () => this.pending.delete(task)
  }

  private next(deadline: number) {
    let first: { due: number; callback: () => void } | undefined

    for (const task of this.pending)
      if (task.due <= deadline && (!first || task.due < first.due)) first = task

    if (!first) return false

    if (--this.remainingCallbacks < 0)
      throw new Error('Replay exceeded its scheduled callback limit')
    this.pending.delete(first)
    this.time = Math.max(this.time, first.due)
    first.callback()

    return true
  }

  /** Deliver due callbacks at frame boundaries, including a partial frame before each input. */
  advanceFrames(ms: number, frameMs: number) {
    if (
      !Number.isSafeInteger(frameMs) ||
      frameMs <= 0 ||
      !Number.isSafeInteger(this.time + ms) ||
      ms < 0 ||
      ms > 3600000
    )
      throw new Error('Invalid replay interval')
    const end = this.time + ms

    do {
      this.time = this.pending.size ? Math.min(end, this.time + frameMs) : end
      this.advance(0)
    } while (this.time < end)
  }

  advance(ms: number) {
    const deadline = this.time + ms

    if (ms < 0 || !Number.isSafeInteger(deadline))
      throw new Error('Replay time exceeds the supported range')

    while (this.next(deadline)) {
      // Callbacks may schedule additional work within the same interval.
    }

    this.time = deadline
  }

  finishMovement(moving: () => boolean) {
    while (moving()) {
      if (!this.next(Infinity)) throw new Error('Movement has no scheduled completion')
    }

    this.advance(0)
  }
}
