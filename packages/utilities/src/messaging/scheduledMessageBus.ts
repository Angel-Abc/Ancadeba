import type { ITaskScheduler } from '../timing.js'
import type {
  IMessageBus,
  MessageDeliveryPredicate,
  MessageHandler,
  MessageTopic,
  Unsubscribe,
} from './index.js'

interface PendingDelivery {
  cancel?: Unsubscribe
}

/** Schedules one deferred snapshot batch at a time around a caller-owned raw bus. */
export class ScheduledMessageBus<Topics> implements IMessageBus<Topics> {
  private pending: PendingDelivery | undefined
  private readonly checkpoints: (() => void)[] = []
  private flushing = false
  private sealed = false

  constructor(
    private readonly source: IMessageBus<Topics>,
    private readonly scheduler: ITaskScheduler,
    private readonly onError: (error: unknown) => void,
    private readonly shouldDeliver: MessageDeliveryPredicate<Topics> = () => true,
  ) {}

  publish<Topic extends MessageTopic<Topics>>(topic: Topic, payload: Topics[Topic]): void {
    if (this.sealed) return
    this.source.publish(topic, payload)
    this.requestDelivery()
  }

  subscribe<Topic extends MessageTopic<Topics>>(
    topic: Topic,
    handler: MessageHandler<Topics[Topic]>,
  ): Unsubscribe {
    return this.source.subscribe(topic, handler)
  }

  flush(shouldDeliver?: MessageDeliveryPredicate<Topics>): void {
    if (this.flushing) return
    const pending = this.pending
    this.pending = undefined
    pending?.cancel?.()
    this.flushing = true

    const errors: unknown[] = []

    try {
      this.source.flush(
        (topic, payload) =>
          this.shouldDeliver(topic, payload) && (shouldDeliver?.(topic, payload) ?? true),
      )
    } catch (error) {
      errors.push(error)
    } finally {
      this.flushing = false

      if (!this.pending)
        for (const run of this.checkpoints.splice(0)) {
          try {
            run()
          } catch (error) {
            errors.push(error)
          }
        }
    }

    if (errors.length === 1) throw errors[0]

    if (errors.length) throw new AggregateError(errors, 'Message delivery and checkpoints failed')
  }

  /** Run after the current message and all messages it produces have been delivered. */
  whenSettled(run: () => void): void {
    if (this.settle()) run()
    else this.checkpoints.push(run)
  }

  /** Drain deferred batches up to a bounded checkpoint, without reentering an active dispatch. */
  settle(maxBatches = 1000): boolean {
    if (this.flushing) return false

    for (let batch = 0; this.pending && batch < maxBatches; batch++) this.flush()

    return this.pending === undefined
  }

  /** Reject future publications while preserving queued messages and their pending delivery. */
  seal(): void {
    this.sealed = true
  }

  private requestDelivery(): void {
    if (this.pending) return
    const task: PendingDelivery = {}
    this.pending = task
    task.cancel = this.scheduler.schedule(() => {
      if (this.pending !== task) return
      this.pending = undefined

      try {
        this.flush()
      } catch (error) {
        this.onError(error)
      }
    }, 0)
  }
}
