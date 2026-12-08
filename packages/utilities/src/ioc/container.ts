import { runCleanups } from '../cleanup.js'
import type { Factories, Resolver } from './index.js'

export class Container<S> implements Resolver<S> {
  private disposed = false
  private readonly cleanups = new Map<unknown, () => void>()

  // Service instances we have already created.
  private readonly instances = new Map<keyof S, unknown>()

  // Services currently being created.
  private readonly resolving = new Set<keyof S>()

  /** Only services with an explicit disposer belong to this container. */
  constructor(
    private readonly factories: Factories<S>,
    private readonly disposers: { [K in keyof S]?: (service: S[K]) => void } = {},
  ) {}

  dispose(): void {
    if (this.disposed) return

    if (this.resolving.size) throw new Error('Cannot dispose a container during resolution')
    this.disposed = true
    const cleanups = [...this.cleanups.values()].reverse()
    this.cleanups.clear()
    this.instances.clear()
    runCleanups(cleanups)
  }

  resolve<K extends keyof S>(key: K): S[K] {
    if (this.disposed) throw new Error('Container is disposed')

    // Reuse an existing instance.
    if (this.instances.has(key)) {
      // SAFETY: only factories[key] populates this cache entry, and it returns S[K].
      return this.instances.get(key) as S[K]
    }

    // A factory has requested a service already being created.
    if (this.resolving.has(key)) {
      throw new Error(`Circular dependency: ${String(key)}`)
    }

    if (!Object.hasOwn(this.factories, key)) {
      throw new Error(`Missing factory: ${String(key)}`)
    }

    const factory = this.factories[key]
    this.resolving.add(key)

    try {
      const instance = factory(this)
      const dispose = Object.hasOwn(this.disposers, key) ? this.disposers[key] : undefined

      if (dispose) {
        // Aliases can own the same object. Primitive values belong to their individual service keys.
        const identity =
          (typeof instance === 'object' && instance !== null) || typeof instance === 'function'
            ? instance
            : key

        if (!this.cleanups.has(identity)) this.cleanups.set(identity, () => dispose(instance))
      }

      this.instances.set(key, instance)

      return instance
    } finally {
      this.resolving.delete(key)
    }
  }
}
