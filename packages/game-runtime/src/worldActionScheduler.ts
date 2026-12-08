import { gameSaveSchema, worldActionPayloadSchema, type GameSave } from '@ancadeba/schemas'
import type { ActorAttribution } from './turns.js'
import type { IMessageBus, Unsubscribe } from '@ancadeba/utilities'
import type {
  ActionOrigin,
  ProgressionSnapshot,
  RecurringWorldSchedule,
  WorldScheduleId,
} from './actions.js'
import type { EngineMessages } from './messages.js'
import type { ITimerService, TimerId } from './timers.js'

interface WorldProgression {
  readonly current: ProgressionSnapshot
  synchronize(): void
  hostDelayUntil(dueAtWorldMs: number): number | undefined
}

interface WorldSchedule {
  readonly id: WorldScheduleId | `recurring:${string}`
  readonly order: number
  readonly action: string
  dueAtWorldMs: number
  readonly recurrence?: RecurringWorldSchedule
  readonly payload: unknown
  readonly context: ActorAttribution | undefined
}

function compareDeadlines(a: WorldSchedule, b: WorldSchedule): number {
  return a.dueAtWorldMs - b.dueAtWorldMs || a.order - b.order
}

/** Queues actions in world deadline order and projects a single host alarm. */
export class WorldActionScheduler {
  private readonly pending = new Map<WorldSchedule['id'], WorldSchedule>()
  private readonly subscriptions: Unsubscribe[]
  private readonly dispatched = new Map<
    number,
    { schedule: WorldSchedule; observedWorldMs: number }
  >()
  private readonly restoredOccurrences: { schedule: WorldSchedule; observedWorldMs: number }[] = []
  private nextId = 0
  private alarm: TimerId | undefined
  private started = false
  private disposed = false
  private continuing = false

  constructor(
    private readonly messages: IMessageBus<EngineMessages>,
    private readonly timers: ITimerService,
    private readonly progression: WorldProgression,
    private readonly enqueue: (
      action: string,
      payload: unknown,
      origin: ActionOrigin,
      context: ActorAttribution | undefined,
    ) => number | undefined,
    private readonly isRunning: () => boolean,
    recurring: readonly RecurringWorldSchedule[] = [],
  ) {
    for (const entry of recurring) {
      const id = `recurring:${entry.id}` as const

      if (
        !entry.id.trim() ||
        this.pending.has(id) ||
        !Number.isSafeInteger(entry.firstAtWorldMs) ||
        entry.firstAtWorldMs < 0 ||
        !Number.isSafeInteger(entry.intervalWorldMs) ||
        entry.intervalWorldMs <= 0
      )
        throw new RangeError('Invalid recurring world schedule')
      this.pending.set(id, {
        id,
        order: ++this.nextId,
        action: entry.action,
        dueAtWorldMs: entry.firstAtWorldMs,
        recurrence: entry,
        payload: undefined,
        context: undefined,
      })
    }

    this.subscriptions = [
      messages.subscribe('world-time.advanced', () => this.selectDue()),
      messages.subscribe('world-schedules.continue', () => {
        this.continuing = false
        this.selectDue()
      }),
      messages.subscribe('timer.wakeup', (event) => {
        if (!this.ready || event.timerId !== this.alarm) return
        this.alarm = undefined
        this.progression.synchronize()
        this.selectDue()
      }),
    ]
  }

  save(): Pick<GameSave, 'worldSchedules' | 'worldActions'> {
    const deadlines = [...this.pending.values()].flatMap(({ recurrence, dueAtWorldMs }) =>
      recurrence ? [[recurrence.id, dueAtWorldMs] as const] : [],
    )

    const pending = [...this.pending.values()].filter((schedule) => !schedule.recurrence)
    const queued = [...this.dispatched.values(), ...this.restoredOccurrences]

    return {
      ...(deadlines.length && { worldSchedules: Object.fromEntries(deadlines) }),
      ...((this.nextId > deadlines.length || queued.length) && {
        worldActions: gameSaveSchema.shape.worldActions.parse({
          sequence: this.nextId,
          queued: queued.map(({ schedule, observedWorldMs }) => ({
            order: schedule.order,
            action: schedule.action,
            dueAtWorldMs: schedule.dueAtWorldMs,
            actor: schedule.context,
            payload: schedule.payload,
            observedWorldMs,
          })),
          pending: pending.map(({ order, action, dueAtWorldMs, payload, context }) => ({
            order,
            action,
            dueAtWorldMs,
            payload,
            actor: context,
          })),
        }),
      }),
    }
  }

  restore(
    saved: GameSave['worldSchedules'],
    worldTimeMs: number,
    actions?: GameSave['worldActions'],
  ): void {
    if (this.started || this.disposed) throw new Error('Schedules require a fresh playthrough')
    const deadlines = new Map(Object.entries(saved ?? {}))

    for (const schedule of this.pending.values()) {
      const entry = schedule.recurrence

      if (!entry) continue
      const next = deadlines.get(entry.id)
      const { firstAtWorldMs, intervalWorldMs } = entry

      if (
        next === undefined ||
        next < firstAtWorldMs ||
        next <= worldTimeMs ||
        (next - firstAtWorldMs) % intervalWorldMs !== 0 ||
        (next !== firstAtWorldMs && next - intervalWorldMs > worldTimeMs)
      )
        throw new Error(`Invalid saved deadline for world schedule: ${entry.id}`)
      schedule.dueAtWorldMs = next
      deadlines.delete(entry.id)
    }

    if (deadlines.size) throw new Error('Unknown saved world schedule')

    if (!actions) return

    if (actions.sequence < this.nextId) throw new Error('Invalid world action sequence')

    for (const { order, action, dueAtWorldMs, payload, actor } of actions.pending) {
      const id: WorldScheduleId = `world:${order}`

      if (order <= this.nextId || order > actions.sequence || this.pending.has(id))
        throw new Error('Invalid saved world action')
      this.pending.set(id, { id, order, action, dueAtWorldMs, payload, context: actor })
    }

    const recurrences = new Map(
      [...this.pending.values()]
        .filter((schedule) => schedule.recurrence)
        .map((schedule) => [schedule.order, schedule]),
    )

    const occurrences = new Set<string>()

    for (const { order, action, dueAtWorldMs, observedWorldMs, payload, actor } of actions.queued) {
      const recurring = recurrences.get(order)
      const id: WorldSchedule['id'] = recurring?.id ?? `world:${order}`
      const occurrence = recurring ? `${id}@${dueAtWorldMs}` : id

      if (
        order > actions.sequence ||
        observedWorldMs < dueAtWorldMs ||
        observedWorldMs > worldTimeMs ||
        occurrences.has(occurrence) ||
        (!recurring && this.pending.has(id)) ||
        (recurring?.recurrence &&
          (recurring.action !== action ||
            actor ||
            payload !== undefined ||
            dueAtWorldMs < recurring.recurrence.firstAtWorldMs ||
            dueAtWorldMs >= recurring.dueAtWorldMs ||
            (dueAtWorldMs - recurring.recurrence.firstAtWorldMs) %
              recurring.recurrence.intervalWorldMs !==
              0))
      )
        throw new Error('Invalid queued world action')
      occurrences.add(occurrence)
      this.restoredOccurrences.push({
        schedule: { ...recurring, id, order, action, dueAtWorldMs, context: actor, payload },
        observedWorldMs,
      })
    }

    this.nextId = actions.sequence
  }

  start(): void {
    if (this.disposed || this.started) return
    this.started = true

    for (const { schedule, observedWorldMs } of this.restoredOccurrences.splice(0))
      this.dispatch(schedule, observedWorldMs)
    this.selectDue()
  }

  scheduleAfter(
    action: string,
    delayWorldMs: number,
    payload?: unknown,
    context?: ActorAttribution,
  ): WorldScheduleId | undefined {
    if (this.disposed) return undefined
    this.validateTime(delayWorldMs)
    this.progression.synchronize()
    const dueAtWorldMs = this.progression.current.worldTimeMs + delayWorldMs
    this.validateTime(dueAtWorldMs)

    return this.register(action, dueAtWorldMs, payload, context)
  }

  scheduleAt(
    action: string,
    dueAtWorldMs: number,
    payload?: unknown,
    context?: ActorAttribution,
  ): WorldScheduleId | undefined {
    if (this.disposed) return undefined
    this.validateTime(dueAtWorldMs)
    this.progression.synchronize()

    return this.register(action, dueAtWorldMs, payload, context)
  }

  cancel(id: WorldScheduleId): boolean {
    if (this.disposed || this.pending.get(id)?.recurrence || !this.pending.delete(id)) return false
    this.rearm()

    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true

    for (const unsubscribe of this.subscriptions) unsubscribe()
    this.clearAlarm()
    this.pending.clear()
    this.dispatched.clear()
    this.restoredOccurrences.length = 0
  }

  private get ready(): boolean {
    return !this.disposed && this.started && this.isRunning()
  }

  private validateTime(value: number): void {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError('World schedule times must be finite nonnegative milliseconds')
    }
  }

  private register(
    action: string,
    dueAtWorldMs: number,
    payload: unknown,
    context: ActorAttribution | undefined,
  ): WorldScheduleId {
    if (!Number.isSafeInteger(this.nextId + 1)) throw new RangeError('World schedule IDs exhausted')
    const savedPayload = worldActionPayloadSchema.parse(payload)
    const order = ++this.nextId
    const id: WorldScheduleId = `world:${order}`
    this.pending.set(id, { id, order, action, dueAtWorldMs, payload: savedPayload, context })
    this.selectDue()

    return id
  }

  private selectDue(): void {
    if (!this.ready || this.continuing) return
    // Queued progression events can be older than the latest committed snapshot.
    const observedWorldMs = this.progression.current.worldTimeMs

    const due = [...this.pending.values()]
      .filter((schedule) => schedule.dueAtWorldMs <= observedWorldMs)
      .sort((a, b) => compareDeadlines(b, a))

    // Yield large catch-ups to the bus so actions can settle in bounded batches.
    let recurringBudget = 128

    while (due.length && recurringBudget > 0) {
      const schedule = due.pop()!
      const dueAtWorldMs = schedule.dueAtWorldMs

      if (schedule.recurrence) {
        recurringBudget--
        schedule.dueAtWorldMs += schedule.recurrence.intervalWorldMs

        if (schedule.dueAtWorldMs <= dueAtWorldMs)
          throw new RangeError('World deadline exceeds clock precision')

        if (schedule.dueAtWorldMs <= observedWorldMs) {
          const index = due.findIndex((other) => compareDeadlines(schedule, other) > 0)
          due.splice(index < 0 ? due.length : index, 0, schedule)
        }
      } else this.pending.delete(schedule.id)
      this.dispatch({ ...schedule, dueAtWorldMs }, observedWorldMs)
    }

    if (due.length) {
      this.clearAlarm()
      this.continuing = true
      this.messages.publish('world-schedules.continue', {})
    } else this.rearm()
  }

  acknowledge(requestId: number): void {
    this.dispatched.delete(requestId)
  }

  private dispatch(schedule: WorldSchedule, observedWorldMs: number): void {
    const requestId = this.enqueue(
      schedule.action,
      schedule.payload,
      Object.freeze({
        type: 'world-time',
        scheduleId: schedule.id,
        dueAtWorldMs: schedule.dueAtWorldMs,
        observedWorldMs,
      }),
      schedule.context,
    )

    if (requestId !== undefined) this.dispatched.set(requestId, { schedule, observedWorldMs })
  }

  private clearAlarm(): void {
    if (this.alarm !== undefined) this.timers.cancel(this.alarm)
    this.alarm = undefined
  }

  private rearm(): void {
    this.clearAlarm()

    if (!this.ready || this.pending.size === 0) return
    let earliest = Infinity

    for (const schedule of this.pending.values())
      earliest = Math.min(earliest, schedule.dueAtWorldMs)
    const projected = this.progression.hostDelayUntil(earliest)

    if (projected === undefined) return
    // A remaining sub-millisecond deadline must not repeatedly wake at zero delay.
    const delay = Math.min(2_147_483_647, Math.max(1, Math.ceil(projected)))
    this.alarm = this.timers.schedule(delay)
  }
}
