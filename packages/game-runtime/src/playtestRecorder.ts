import type { PlaytestConfig } from '@ancadeba/schemas'

export type PlaytestValue = string | number | boolean

export type PlaytestRead = (key: string) => PlaytestValue | undefined

interface PlaytestInterval {
  scene: string
  activity: string
  optional: boolean
  action: string
  ms: number
}

interface Milestone {
  name: string
  at: number
}

interface Visit {
  scene: string
  at: number
  fields: Record<string, PlaytestValue>
}

// A host supplies a monotonic clock and an explicit allowlist of public state.
// The recorder has no storage or transport and is only constructed after consent.
export class PlaytestRecorder {
  private last: number
  private elapsed = 0
  private scene = ''
  private optional = false
  private retry = false
  private hidden = false
  private stopped = false
  private readonly events: PlaytestInterval[] = []
  private readonly milestones: Milestone[] = []
  private readonly attempts: Milestone[] = []
  private readonly visits: Visit[] = []
  private readonly recorded = new Set<string>()

  constructor(
    private readonly gameId: string,
    private readonly config: PlaytestConfig,
    private readonly now: () => number,
  ) {
    this.last = now()
  }

  get paused() {
    return this.stopped
  }

  pause(paused: boolean) {
    this.tick('pause')
    this.stopped = paused
  }

  visibility(hidden: boolean) {
    this.tick('visibility')
    this.hidden = hidden
  }

  action(id: string) {
    this.tick(id)
  }

  enter(scene: string, read: PlaytestRead) {
    this.tick('leave')
    this.scene = scene

    if (!scene) return

    const config = this.config
    const rule = config.optionalWhen
    const choice = rule?.scenes.includes(scene) ? read(rule.field) : undefined
    this.optional = Boolean(
      config.optionalScenes?.includes(scene) ||
      (typeof choice === 'string' && rule?.values.includes(choice)),
    )

    if (config.retryEnd?.includes(scene)) this.retry = false

    if (this.stopped || this.hidden) return

    if (config.retryScenes?.includes(scene)) {
      this.attempts.push({ name: scene, at: this.elapsed })
      this.retry = true
    }

    for (const mark of config.milestones ?? []) {
      if (mark.scene !== scene || this.recorded.has(mark.label)) continue

      if (mark.when && read(mark.when.field) !== mark.when.equals) continue

      this.milestones.push({ name: mark.label, at: this.elapsed })
      this.recorded.add(mark.label)
    }

    const fields: Record<string, PlaytestValue> = {}

    for (const key of config.fields ?? []) {
      const value = read(key)

      if (value !== undefined) fields[key] = value
    }

    this.visits.push({ scene, at: this.elapsed, fields })
  }

  report() {
    this.tick('export')
    const totals: Record<'main' | 'optional', Record<string, number>> = { main: {}, optional: {} }

    for (const event of this.events) {
      const group = event.optional ? totals.optional : totals.main
      group[event.activity] =
        (Object.hasOwn(group, event.activity) ? group[event.activity]! : 0) + event.ms
    }

    return {
      format: 'ancadeba-playtest-1',
      gameId: this.gameId,
      unit: 'ms',
      clock: this.elapsed,
      totals,
      events: this.events.slice(),
      milestones: this.milestones.slice(),
      attempts: this.attempts.slice(),
      visits: this.visits.slice(),
    }
  }

  private tick(action: string) {
    const time = Math.max(this.last, this.now())
    const ms = Math.round(time) - Math.round(this.last)
    this.last = time

    if (
      !this.scene ||
      this.hidden ||
      this.stopped ||
      this.config.excludedScenes?.includes(this.scene)
    )
      return

    const activity = this.retry
      ? 'retry'
      : (this.config.activities?.find((a) => a.scenes.includes(this.scene))?.name ?? 'other')

    this.elapsed += ms
    this.events.push({ scene: this.scene, activity, optional: this.optional, action, ms })
  }
}
