import {
  encounterActionLimit,
  encounterDepthLimit,
  encounterJournalLimit,
  checkEncounterCall,
  encounterDocumentSchema,
  encounterRequestSourceSchema,
  type EncounterCall,
  type EncounterActionRequest,
  type EncounterJournalEntry,
  encounterSetupSchema,
  gameIdSchema,
  savedEncountersSchema,
  type EncounterResolution,
  type EncounterSetup,
  type SavedEncounters,
} from '@ancadeba/schemas'
import { EncounterRejection } from './encounterExpression.js'
import { saveCompatibility } from './saveCompatibility.js'
import {
  EncounterActions,
  type EncounterActionResult,
  type EncounterExecutionTrace,
} from './encounterActions.js'
import type { PreparedStateWrites } from './stateTransactions.js'

import type { IMonotonicClock, ITaskScheduler } from '@ancadeba/utilities'

export interface EncounterRules {
  readonly time?: IMonotonicClock & ITaskScheduler
  /** Share this campaign-owned set when multiple recovery candidates use the same campaign state. */
  readonly receipts?: Set<string>
  /** Trusted game content, keyed by instance ID. Saves never supply programs or campaign routes. */
  readonly setups: ReadonlyMap<string, EncounterSetup>
  /** Prepare without writing. Commit must be synchronous, infallible and observer-free. */
  readonly configure?: (setup: EncounterSetup) => EncounterSetup | undefined
  readonly prepare?: (
    change: NonNullable<EncounterResolution['campaign']>,
    setup: EncounterSetup,
  ) => PreparedStateWrites | undefined
}

type SavedRun = NonNullable<SavedEncounters['current']>

interface Run {
  id: string
  setup: EncounterSetup
  actions: EncounterActions
  contentVersion: string
  paused: boolean
  timer: SavedRun['timer']
  entry: SavedRun['entry']
}

function frame({
  state,
  participants,
  phase,
  turn,
  randomState,
}: ReturnType<EncounterActions['snapshot']>) {
  return { state, participants, phase: phase ?? null, turn: turn ?? null, randomState }
}

/** Only the composed gameplay affects recovery. Presentation and unrelated catalog entries may change. */
function gameplayVersion({ definition, instance }: EncounterSetup) {
  return saveCompatibility(
    JSON.stringify({ definition, instance: { ...instance, presentation: undefined } }),
  )
}

function start(id: string, setup: EncounterSetup): Run {
  const actions = new EncounterActions(setup)

  return {
    id,
    setup,
    actions,
    contentVersion: gameplayVersion(setup),
    paused: setup.definition.timing?.startPaused ?? false,
    timer: setup.definition.timing ? { elapsedMs: 0, next: 0, stepMode: false } : undefined,
    entry: frame(actions.snapshot()),
  }
}

function snapshot(run: Run): Omit<SavedRun, 'callers' | 'journal'> {
  const { instance, definition } = run.setup
  const current = run.actions.snapshot()

  return {
    run: run.id,
    instance: instance.id,
    definition: definition.id,
    contentVersion: run.contentVersion,
    inputs: instance.inputs,
    turnOrder: instance.turnOrder ?? [],
    entry: run.entry,
    frame: frame(current),
    requests: current.history.map((item) => item.request),
    paused: run.paused,
    ...(run.timer && { timer: run.timer }),
    result: run.actions.resolution?.result ?? null,
  }
}

// Compare parsed JSON by value, independent of object key order. List positions matter.
function equalData(a: unknown, b: unknown): boolean {
  if (a === b) return true

  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  const entries = new Map<string, unknown>(Object.entries(b))

  return (
    Object.keys(a).length === entries.size &&
    Object.entries(a).every(([key, v]) => entries.has(key) && equalData(v, entries.get(key)))
  )
}

/** Player-facing controls. Only the host can read or restore private save state. */
export type IGameEncounters = Omit<
  GameEncounters,
  | 'save'
  | 'restore'
  | 'suspend'
  | 'dispose'
  | 'traceAction'
  | 'traceReturn'
  | 'pendingCampaignEffect'
>

/** One active encounter per playthrough. Campaign receipts outlive every local retry. */
export class GameEncounters {
  private current: Run | undefined
  private callers: { parent: Run; pending: EncounterActionRequest }[] = []
  private journal: EncounterJournalEntry[] = []
  private recording = false

  get child() {
    const root = this.callers[0]?.parent

    if (!root || !this.current) return

    return {
      token: this.current.id,
      root: root.setup.instance.id,
      parent: this.callers.at(-1)!.parent.setup.instance.id,
      depth: this.callers.length + 1,
    }
  }
  private readonly closed: Set<string>
  private readonly listeners = new Set<(campaignChanged: boolean) => void>()
  private locked = false
  private suspended = false
  private disposed = false

  constructor(private readonly rules: EncounterRules) {
    this.closed = rules.receipts ?? new Set()
  }

  private wake: (() => void) | undefined
  private anchor: { run: Run; startMs: number } | undefined
  private generation = 0

  private now() {
    return Math.floor(this.rules.time?.now() ?? 0)
  }

  /** Read a countdown without ticking the executor from a render loop. */
  get timing() {
    const run = this.current
    const timer = run?.timer

    if (!timer) return
    const events = run!.setup.definition.timing!.events
    const durationMs = events.at(-1)!.atMs

    const elapsedMs =
      this.anchor === undefined
        ? timer.elapsedMs
        : Math.min(durationMs, Math.max(timer.elapsedMs, this.now() - this.anchor.startMs))

    return {
      elapsedMs,
      durationMs,
      remainingMs: durationMs - elapsedMs,
      nextAtMs: events[timer.next]?.atMs,
      stepMode: timer.stepMode,
      failed: timer.failed,
    }
  }

  private disarm() {
    this.generation++
    this.wake?.()
    this.wake = undefined
    this.anchor = undefined
  }

  private arm() {
    // Preserve the original deadline while the same frame keeps running.
    // Action evaluation and rendering must not grant the player extra time.
    const previous = this.anchor
    this.disarm()
    const time = this.rules.time
    const run = this.current
    const timer = run?.timer

    if (
      !time ||
      !run ||
      !timer ||
      timer.stepMode ||
      timer.failed ||
      this.blocked ||
      this.status !== 'active'
    )
      return
    const event = run.setup.definition.timing!.events[timer.next]

    if (!event) return
    const now = this.now()
    const startMs = previous?.run === run ? previous.startMs : now - timer.elapsedMs
    this.anchor = { run, startMs }
    const generation = this.generation
    this.wake = time.schedule(
      () => {
        if (this.generation !== generation) return
        this.syncTime()

        // A host scheduler can wake early.
        if (this.generation === generation) this.arm()
      },
      Math.max(0, startMs + event.atMs - now),
    )
  }

  private syncTime() {
    if (this.anchor !== undefined) this.advanceTo(this.now() - this.anchor.startMs)
  }

  // A late wake consumes every due event in source order. Stop at the first resolution.
  private advanceTo(toMs: number, step = false) {
    const run = this.current
    const timer = run?.timer

    if (
      !run ||
      !timer ||
      this.status !== 'active' ||
      this.blocked ||
      timer.failed ||
      step !== timer.stepMode ||
      toMs <= timer.elapsedMs
    )
      return false
    const events = run.setup.definition.timing!.events
    const previous = timer.next

    while (timer.next < events.length && events[timer.next]!.atMs <= toMs) {
      const event = events[timer.next]!
      timer.elapsedMs = event.atMs
      const result = run.actions.apply({ action: event.action })

      if (!result.ok) {
        timer.failed = result.code
        break
      }

      timer.next++

      if (run.actions.isResolved) break
    }

    if (!run.actions.isResolved && !timer.failed) timer.elapsedMs = toMs
    const last = this.journal.at(-1)

    if (step) this.journal.push({ type: 'step' })
    else if (last?.type === 'time') last.toMs = timer.elapsedMs
    else this.journal.push({ type: 'time', toMs: timer.elapsedMs })

    if (timer.next !== previous || timer.failed) this.changed()

    return true
  }

  // Keep space for each return and the free-running time of every timed frame.
  private hasSpace(entries: number) {
    const reserved = this.callers.reduce(
      (count, c) => count + (c.parent.timer ? 2 : 1),
      this.current?.timer ? 1 : 0,
    )

    return this.journal.length + reserved + entries <= encounterJournalLimit
  }

  setStepMode(stepMode: boolean) {
    this.syncTime()
    const timer = this.current?.timer

    if (
      !timer ||
      this.blocked ||
      this.current!.actions.isResolved ||
      timer.failed ||
      timer.stepMode === stepMode ||
      !this.hasSpace(1)
    )
      return false
    timer.stepMode = stepMode
    this.journal.push({ type: 'mode', stepMode })
    this.changed()

    return true
  }

  step() {
    const next = this.timing?.nextAtMs

    return next !== undefined && this.hasSpace(1) && this.advanceTo(next, true)
  }

  private get blocked() {
    return (
      this.disposed ||
      this.locked ||
      this.suspended ||
      this.callers.some((c) => this.closed.has(c.parent.id)) ||
      (this.current && this.closed.has(this.current.id))
    )
  }

  get status() {
    const run = this.current

    if (!run) return 'idle'

    if (run.paused || this.suspended) return 'paused'

    return run.actions.isResolved ? 'resolved' : 'active'
  }

  get pendingCampaignEffect() {
    return this.callers.length ? null : (this.current?.actions.resolution?.campaign ?? null)
  }
  get result() {
    return this.current?.actions.resolution?.result
  }

  /** Keep private hands, retry data and the random stream out of the presenter. */
  publicState() {
    const run = this.current

    return (
      run && {
        instance: run.setup.instance.id,
        status: this.status,
        ...run.actions.position,
        state: run.actions.publicState(),
      }
    )
  }

  participantField(id: string, field: string) {
    return this.current?.actions.participantField(id, field)
  }
  /** Start a distinct visit without reusing a closed campaign receipt. */
  begin(instance: string) {
    let sequence = this.closed.size + 1

    while (this.closed.has('visit-' + sequence)) sequence++

    return this.enter(instance, 'visit-' + sequence)
  }
  enter(instance: string, runId: string): boolean {
    if (
      this.blocked ||
      this.current ||
      this.closed.has(runId) ||
      !gameIdSchema.safeParse(runId).success ||
      runId.startsWith('child--')
    )
      return false
    const setup = this.rules.setups.get(instance)

    if (!setup || setup.instance.id !== instance) return false
    const bound = this.rules.configure ? this.rules.configure(setup) : setup

    if (!bound) return false
    this.current = start(runId, encounterSetupSchema.parse(bound))
    this.recording = !!setup.definition.timing || !!Object.keys(setup.instance.calls ?? {}).length
    this.journal = []
    this.changed()

    return true
  }

  targets(selector: string) {
    return !this.blocked && this.status === 'active' ? this.current!.actions.targets(selector) : []
  }

  forecast(policy: string) {
    if (!this.blocked && this.status === 'active') return this.current!.actions.forecast(policy)

    return { ok: false, code: 'inactive', path: [], message: 'No active encounter' } as const
  }

  check(request: unknown) {
    return this.attempt(request, false)
  }
  act(request: unknown) {
    return this.attempt(request, true)
  }

  /** Author-only tracing is excluded from the player controls. */
  traceAction(request: unknown, trace: EncounterExecutionTrace) {
    return this.attempt(request, true, trace)
  }

  traceReturn(token: string, trace: EncounterExecutionTrace) {
    return this.popChild(token, 'return', trace)
  }

  private attempt(
    request: unknown,
    commit: boolean,
    trace?: EncounterExecutionTrace,
  ): EncounterActionResult {
    if (commit) this.syncTime()
    const run = this.current

    if (this.blocked || !run || this.status !== 'active')
      return { ok: false, code: 'inactive', path: [], message: 'No active encounter' }

    if (run.timer?.failed)
      return { ok: false, code: 'inactive', path: ['timing'], message: 'Scheduled action failed' }
    const reserved = run.timer ? run.setup.definition.timing!.events.length - run.timer.next : 0

    if (run.actions.actionCount + reserved >= encounterActionLimit)
      return { ok: false, code: 'limit', path: [], message: 'Encounter action limit reached' }

    let entry: EncounterJournalEntry | undefined

    if (this.recording) {
      const parsed = encounterDocumentSchema.pipe(encounterRequestSourceSchema).safeParse(request)

      if (!parsed.success)
        return {
          ok: false,
          code: 'invalid_request',
          path: ['request'],
          message: 'Invalid encounter request',
        }

      if (run.setup.definition.timing?.events.some((event) => event.action === parsed.data.action))
        return { ok: false, code: 'invalid_request', path: ['action'], message: 'Scheduled action' }
      const calls = run.setup.instance.calls

      const call =
        calls && Object.hasOwn(calls, parsed.data.action) ? calls[parsed.data.action] : undefined

      // Always reserve one journal entry per suspended caller to unwind the stack.
      if (
        !this.hasSpace(call ? (this.rules.setups.get(call.instance)?.definition.timing ? 3 : 2) : 1)
      )
        return { ok: false, code: 'limit', path: [], message: 'Encounter journal limit reached' }

      if (call) return this.openChild(run, parsed.data, call, commit)
      entry = { type: 'act', request: parsed.data }
    }

    if (!commit) return run.actions.check(request)
    const result = run.actions.apply(request, trace)

    if (result.ok) {
      if (entry) this.journal.push(entry)
      this.changed()
    }

    return result
  }

  private openChild(
    parent: Run,
    request: EncounterActionRequest,
    call: EncounterCall,
    commit: boolean,
  ): EncounterActionResult {
    const path = ['instance', 'calls', request.action]

    const fail = (
      message: string,
      code: 'invalid_request' | 'limit' | 'condition' = 'invalid_request',
    ): EncounterActionResult => ({ ok: false, code, path, message })

    const frames = [...this.callers.map((c) => c.parent), parent]

    if (
      frames.length >= encounterDepthLimit ||
      frames.some((run) => run.setup.instance.id === call.instance)
    )
      return fail('Recursive or excessive encounter nesting', 'limit')
    const guard = parent.actions.check(request)

    if (!guard.ok) return guard
    const base = this.rules.setups.get(call.instance)
    let issue: string | undefined
    checkEncounterCall(parent.setup, request.action, call, base, (_path, message) => {
      issue ??= message
    })

    if (!base || issue) return fail(issue ?? 'Missing child encounter')
    const inputs = { ...base.instance.inputs }
    const state = parent.actions.publicState()

    for (const [name, source] of Object.entries(call.inputs ?? {})) {
      const value =
        'value' in source
          ? source.value
          : 'input' in source
            ? parent.setup.instance.inputs[source.input]
            : 'arg' in source
              ? request.args?.[source.arg]
              : state[source.state]

      if (value === undefined) return fail('Unknown or private input source')
      inputs[name] = value
    }

    const token = 'child--' + this.journal.length + '--' + frames[0]!.id

    if (this.closed.has(token)) return fail('Child return already consumed')

    const configured = encounterSetupSchema.safeParse({
      ...base,
      instance: { ...base.instance, inputs },
    })

    if (!configured.success) return fail('Child inputs violate the encounter constraints')
    let child: Run

    try {
      child = start(token, configured.data)
    } catch (error) {
      if (error instanceof EncounterRejection)
        return fail('Child entry condition failed', 'condition')
      throw error
    }

    if (commit) {
      this.callers.push({ parent, pending: request })
      this.current = child
      this.journal.push({ type: 'act', request, childVersion: child.contentVersion })
      this.changed()
    }

    return { ok: true }
  }

  /** Only the live child can return. Its resolution comes from the executor, never the caller. */
  returnChild(token: string) {
    return this.popChild(token, 'return')
  }
  cancelChild(token: string) {
    return this.popChild(token, 'cancel')
  }

  private popChild(token: string, type: 'return' | 'cancel', trace?: EncounterExecutionTrace) {
    const run = this.current
    this.syncTime()
    const caller = this.callers.at(-1)

    if (!run || !caller || run.id !== token || this.blocked || run.paused) return false
    const { parent, pending } = caller
    const binding = parent.setup.instance.calls![pending.action]!
    const result = run.actions.resolution?.result

    if (type === 'cancel' ? !!result : !result) return false

    if (result && !parent.actions.resumeCall(pending, binding, result, trace)) return false
    this.closed.add(token)
    this.journal.push({ type, token })
    this.callers.pop()
    this.current = parent
    this.changed()

    return true
  }

  pause() {
    return this.setPaused(true)
  }
  resume() {
    return this.setPaused(false)
  }

  private setPaused(paused: boolean) {
    this.syncTime()

    if (this.blocked || !this.current || this.current.paused === paused) return false

    if (this.current.timer) {
      if (
        this.current.actions.isResolved ||
        this.current.timer.failed ||
        !this.hasSpace(paused ? 2 : 1)
      )
        return false
      this.journal.push({ type: 'pause', paused })
    }

    this.current.paused = paused
    this.changed()

    return true
  }

  /** A host pause is transient and independent of a player's saved pause. */
  suspend(value: boolean) {
    if (this.suspended === value) return
    this.syncTime()
    this.suspended = value
    this.arm()
  }

  retry() {
    this.syncTime()
    const run = this.current

    if (this.blocked || !run || run.paused) return false

    if (this.callers.length || !this.hasSpace(1)) return false
    this.current = start(run.id, run.setup)

    if (this.recording) this.journal.push({ type: 'retry' })
    this.changed()

    return true
  }

  abandon() {
    const run = this.current

    if (this.blocked || !run) return false
    this.close(run)

    return true
  }

  finish(): boolean {
    this.syncTime()
    const run = this.current

    if (this.blocked || !run || run.paused) return false

    if (this.callers.length) return false
    const resolution = run.actions.resolution

    if (!resolution) return false
    this.locked = true

    try {
      if (resolution.campaign) {
        const writes = this.rules.prepare?.(resolution.campaign, run.setup)

        if (!writes?.isCurrent() || this.disposed || this.closed.has(run.id)) return false
        writes.commit()
      }

      this.close(run, resolution.campaign !== null)

      return true
    } finally {
      this.locked = false
    }
  }

  private close(run: Run, campaignChanged = false) {
    this.closed.add(run.id)

    for (const { parent } of this.callers) this.closed.add(parent.id)
    this.callers = []
    this.journal = []
    this.recording = false
    this.current = undefined
    this.changed(campaignChanged)
  }

  save(): SavedEncounters {
    this.syncTime()

    return savedEncountersSchema.parse({
      version: 1,
      closed: [...this.closed],
      current: this.current && {
        ...snapshot(this.current),
        callers: this.callers.map(({ parent, pending }) => ({ ...snapshot(parent), pending })),
        ...(this.recording && { journal: this.journal }),
      },
    })
  }

  /** Only a fresh candidate can load a playthrough. Never overwrite live receipts with older saves. */
  restore(input: unknown): void {
    if (this.current || this.disposed || this.locked)
      throw new Error('Expected a new encounter runtime')
    const { current, closed } = savedEncountersSchema.parse(input)
    const receipts = new Set(closed)

    for (const id of this.closed) if (!receipts.has(id)) throw new Error('Stale campaign receipts')

    if (current) {
      const root = current.callers[0] ?? current

      const candidate = new GameEncounters({
        setups: this.rules.setups,
        ...(this.rules.configure ? { configure: this.rules.configure } : {}),
      })

      if (!candidate.enter(root.instance, root.run)) throw new Error('Unknown saved encounter')

      if (root.contentVersion !== candidate.current!.contentVersion)
        throw new Error('Encounter content has changed')

      if (candidate.recording !== !!current.journal)
        throw new Error('Missing or unexpected encounter journal')

      if (current.journal) {
        for (const entry of current.journal) {
          if (!candidate.replay(entry)) throw new Error('Invalid encounter journal')
        }

        for (const id of candidate.closed)
          if (!receipts.has(id)) throw new Error('Missing child receipt')
      } else {
        for (const request of current.requests) {
          if (!candidate.act(request).ok) throw new Error('Invalid saved encounter action')
        }
      }

      if (!candidate.current!.timer) candidate.current!.paused = current.paused

      if (!equalData(candidate.save().current, current))
        throw new Error('Incompatible saved encounter')
      this.current = candidate.current
      this.callers = candidate.callers
      this.journal = candidate.journal
      this.recording = candidate.recording
    }

    for (const id of closed) this.closed.add(id)
    this.arm()
  }

  private replay(entry: EncounterJournalEntry) {
    switch (entry.type) {
      case 'act':
        return this.act(entry.request).ok
      case 'return':
        return this.returnChild(entry.token)
      case 'cancel':
        return this.cancelChild(entry.token)
      case 'retry':
        return this.retry()
      case 'time':
        return this.advanceTo(entry.toMs)
      case 'mode':
        return this.setStepMode(entry.stepMode)
      case 'step':
        return this.step()
      case 'pause':
        return this.setPaused(entry.paused)
    }
  }

  subscribeChanges(listener: (campaignChanged: boolean) => void) {
    this.listeners.add(listener)

    return () => {
      this.listeners.delete(listener)
    }
  }

  private changed(campaignChanged = false) {
    this.arm()
    const errors: unknown[] = []

    for (const listener of [...this.listeners]) {
      try {
        listener(campaignChanged)
      } catch (error) {
        errors.push(error)
      }
    }

    if (errors.length) throw new AggregateError(errors, 'Encounter subscribers failed')
  }

  dispose() {
    this.disposed = true
    this.disarm()
    this.callers = []
    this.journal = []
    this.current = undefined
    this.listeners.clear()
  }
}
