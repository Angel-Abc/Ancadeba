import {
  encounterListLimit,
  encounterResultSchemaFor,
  type EncounterResolution,
  encounterActionSchemaFor,
  publicEncounterState,
  resolvedEncounterSchema,
  type EncounterActionRequest,
  type EncounterEffect,
  type EncounterReference,
  type EncounterSetup,
  type EncounterCall,
  type EncounterValue,
  type ResolvedEncounter,
} from '@ancadeba/schemas'
import { asList, EncounterEvaluator, EncounterRejection } from './encounterExpression.js'

type Values = ResolvedEncounter['state']

type Path = (string | number)[]

export interface EncounterExecutionTrace {
  work?: {
    used: number
    budget: number
    hottest?: { path: Path; units: number }
    rejectedAt?: Path
  }
  effects: { type: EncounterEffect['type']; path: Path }[]
  conditions: { path: Path; matched: boolean | null }[]
  outcomes: { index: number; outcome: string; matched: boolean | null }[]
  truncated: boolean
}

export interface EncounterHistoryEntry {
  request: EncounterActionRequest
  events: string[]
}

export interface EncounterPolicyStep {
  effect: string
  actor?: string
  target?: string
}

export type EncounterForecast =
  | { ok: true; steps: EncounterPolicyStep[]; state: Values }
  | Extract<EncounterActionResult, { ok: false }>

export type EncounterActionResult =
  | { ok: true; steps?: EncounterPolicyStep[] }
  | {
      ok: false
      code: 'inactive' | 'invalid_request' | 'undefined_effects' | EncounterRejection['code']
      message: string
      path: Path
    }

function copyValues(fields: Values): Values {
  return Object.fromEntries(
    Object.entries(fields).map(([key, v]) => [key, Array.isArray(v) ? [...v] : v]),
  )
}

function copyLocals(view: ResolvedEncounter) {
  const participants: ResolvedEncounter['participants'] = {}

  for (const [id, p] of Object.entries(view.participants)) {
    participants[id] = { role: p.role, fields: copyValues(p.fields) }
  }

  return { state: copyValues(view.state), participants }
}

function fieldValue(fields: Values | undefined, key: string) {
  const value = fields && Object.hasOwn(fields, key) ? fields[key] : undefined

  if (value === undefined) throw new EncounterRejection('reference', 'Unknown field ' + key)

  return value
}

/** A single action runs against detached local state. No campaign or presenter callbacks. */
class ActionDraft {
  resolution: EncounterResolution | undefined
  readonly events: string[] = []
  readonly steps: EncounterPolicyStep[] = []
  private currentPath: Path = []
  private measured = 0
  private costs?: Map<string, number>
  private hottest?: { path: Path; units: number }

  get path() {
    return this.currentPath
  }
  set path(next: Path) {
    if (this.trace) this.measure()
    this.currentPath = next
  }

  // Measure deltas only when tracing. Aggregate repeated visits to the same authoring field.
  private measure() {
    const units = this.evaluator.used - this.measured
    this.measured = this.evaluator.used

    if (!units) return
    const path = this.path
    const key = JSON.stringify(path)
    const costs = (this.costs ??= new Map())
    const total = units + (costs.get(key) ?? 0)
    costs.set(key, total)

    if (!this.hottest || total > this.hottest.units) this.hottest = { path, units: total }
  }

  reportWork(rejected: boolean) {
    if (!this.trace) return
    this.measure()
    this.trace.work = {
      used: this.evaluator.used,
      budget: EncounterEvaluator.budget,
      ...(this.hottest && { hottest: this.hottest }),
      ...(rejected && { rejectedAt: this.path }),
    }
  }
  private readonly active = new Set<string>()
  private ids: string[] | undefined
  private participantIds() {
    this.ids ??= Object.keys(this.view.participants).sort()

    return this.ids
  }
  private slots = 0
  private readonly evaluator = new EncounterEvaluator((ref) =>
    fieldValue(this.fields(ref.scope), ref.field),
  )

  constructor(
    public view: ResolvedEncounter,
    private request: EncounterActionRequest,
    private readonly trace?: EncounterExecutionTrace,
  ) {
    for (const fields of [view.state, ...Object.values(view.participants).map((p) => p.fields)]) {
      for (const value of Object.values(fields))
        if (Array.isArray(value)) this.slots += value.length
    }
  }

  private test(condition: Parameters<EncounterEvaluator['test']>[0]) {
    const matched = this.evaluator.test(condition)

    if (this.trace) {
      if (this.trace.conditions.length < 64)
        this.trace.conditions.push({ path: this.path, matched })
      else this.trace.truncated = true
    }

    return matched
  }

  private fields(scope: EncounterReference['scope']): Values | undefined {
    switch (scope) {
      case 'state':
        return this.view.state
      case 'input':
        return this.view.inputs
      case 'arg':
        return this.request.args
      case 'actor':
      case 'target': {
        const id = this.request[scope]

        return id ? this.view.participants[id]?.fields : undefined
      }
    }
  }

  private write(
    to: Extract<EncounterEffect, { type: 'set' }>['to'],
    value: EncounterValue,
    fields = this.fields(to.scope),
  ) {
    const before = fieldValue(fields, to.field)

    if (!fields || typeof before !== typeof value || Array.isArray(before) !== Array.isArray(value))
      throw new EncounterRejection('reference', 'Invalid write to ' + to.field)

    if (typeof value === 'number') {
      const bounds = to.scope === 'state' ? this.view.bounds[to.field] : undefined

      if (!Number.isFinite(value) || (bounds && (value < bounds.min || value > bounds.max)))
        throw new EncounterRejection('bounds', 'Out of bounds write to ' + to.field)
    }

    if (Array.isArray(value)) {
      this.evaluator.spend(Math.ceil(value.length / 64))
      this.slots += value.length - asList(before).length

      if (this.slots > encounterListLimit)
        throw new EncounterRejection('limit', 'Expanded encounter collections exceed the ID limit')
    }

    fields[to.field] = Array.isArray(value) ? [...value] : value
  }

  private transfer(effect: Extract<EncounterEffect, { type: 'move' }>) {
    const from = asList(fieldValue(this.view.state, effect.from))
    const to = asList(fieldValue(this.view.state, effect.to))
    this.evaluator.spend(Math.ceil(from.length / 64))
    const item = effect.item === undefined ? from[0] : this.evaluator.evaluate(effect.item)
    const index = typeof item === 'string' ? from.indexOf(item) : -1

    if (index === -1)
      throw new EncounterRejection('collection', 'Item unavailable in ' + effect.from)
    to.push(from.splice(index, 1)[0]!)
  }

  private emit(event: string, depth: number) {
    if (this.active.has(event))
      throw new EncounterRejection('recursive_event', 'Recursive event ' + event)
    this.active.add(event)
    this.events.push(event)

    for (const [i, listener] of this.view.triggers[event]!.entries()) {
      const base = ['triggers', event, i]
      this.path = [...base, 'when']
      this.evaluator.spend()

      if (listener.when === undefined || this.test(listener.when))
        this.run(listener.effects, base, depth + 1)
    }

    this.active.delete(event)
  }

  private run(effects: EncounterEffect[], base: Path, depth = 0) {
    if (depth > 32) throw new EncounterRejection('limit', 'Encounter calls exceed 32 levels')

    for (const [i, effect] of effects.entries()) {
      this.path = [...base, 'effects', i]
      this.evaluator.spend()

      if (this.trace) {
        if (this.trace.effects.length < 128)
          this.trace.effects.push({ type: effect.type, path: this.path })
        else this.trace.truncated = true
      }

      switch (effect.type) {
        case 'set':
          this.write(effect.to, this.evaluator.evaluate(effect.value))
          break
        case 'setEach': {
          const value = this.evaluator.evaluate(effect.value)

          for (const participant of Object.values(this.view.participants)) {
            this.evaluator.spend()

            if (participant.role === effect.role)
              this.write({ scope: 'actor', field: effect.field }, value, participant.fields)
          }

          break
        }

        case 'shuffle': {
          const items = asList(fieldValue(this.view.state, effect.list))
          this.evaluator.spend(Math.ceil(items.length / 64))

          // Fisher-Yates with a portable uint32 LCG. Only a committed draft advances the stream.
          for (let i = items.length - 1; i > 0; i--) {
            this.view.randomState = (Math.imul(this.view.randomState, 1664525) + 1013904223) >>> 0
            const j = Math.floor((this.view.randomState / 0x100000000) * (i + 1))
            const swap = items[i]!
            items[i] = items[j]!
            items[j] = swap
          }

          break
        }

        case 'move':
          this.transfer(effect)
          break
        case 'use':
          this.run(
            this.view.namedEffects[effect.name]!.effects,
            ['namedEffects', effect.name],
            depth + 1,
          )
          break
        case 'emit':
          this.emit(effect.event, depth)
          break
        case 'require':
          if (!this.test(effect.condition))
            throw new EncounterRejection('condition', 'Effect condition failed')
          break
      }
    }
  }

  /** Selectors have only state, input and target scope. A policy takes the first matching ID. */
  select(selector: string, firstOnly = false) {
    const definition = this.view.selectors[selector]!
    const original = this.request
    const matches: string[] = []

    for (const id of this.participantIds()) {
      this.evaluator.spend()

      if (this.view.participants[id]!.role !== definition.role) continue
      this.request = { action: original.action, target: id }
      this.path = ['selectors', selector, 'when']

      if (this.test(definition.when)) {
        matches.push(id)

        if (firstOnly) break
      }
    }

    this.request = original

    return matches
  }

  preparePolicy(name: string) {
    const ids = this.participantIds()

    for (const [index, step] of this.view.policies[name]!.entries()) {
      const group = this.view.namedEffects[step.effect]!
      const base = ['policies', name, index]

      for (const actor of group.actor ? ids : [undefined]) {
        this.path = base
        this.evaluator.spend()

        if (actor && this.view.participants[actor]!.role !== group.actor) continue
        const target = step.selector ? this.select(step.selector, true)[0] : undefined

        if (step.selector && !target) continue
        this.request = { action: name, ...(actor && { actor }), ...(target && { target }) }
        this.path = [...base, 'when']

        if (step.when !== undefined && !this.test(step.when)) continue
        this.steps.push({ effect: step.effect, ...(actor && { actor }), ...(target && { target }) })
        this.run(group.effects, ['namedEffects', step.effect])
      }
    }
  }

  checkGuard() {
    const move = this.view.actions[this.request.action]!
    const base = ['actions', this.request.action]

    if (move.selector) {
      this.path = ['selectors', move.selector, 'when']

      if (!this.test(this.view.selectors[move.selector]!.when))
        throw new EncounterRejection('condition', 'Ineligible target')
    }

    this.path = [...base, 'requires']

    if (move.requires !== undefined && !this.test(move.requires))
      throw new EncounterRejection('condition', 'Action condition failed')
  }

  execute(plan: (name: string) => ActionDraft, returned?: Values) {
    this.checkGuard()
    const move = this.view.actions[this.request.action]!
    const base = ['actions', this.request.action]

    // Return values and the pending action share one draft, including bounds, triggers and RNG.
    if (returned) {
      for (const [field, value] of Object.entries(returned)) {
        this.path = [...base, 'return', field]
        this.write({ scope: 'state', field }, value)
      }
    } else if (
      !move.effects &&
      !move.policy &&
      !move.resolve &&
      !move.advancePhase &&
      !move.endTurn
    )
      return false

    if (move.policy) {
      this.path = [...base, 'policy']
      const prepared = plan(move.policy)
      this.evaluator.spend(prepared.evaluator.used)
      // No more effects can run on a policy action. Only the phase/turn cursor may change.
      this.view = { ...prepared.view }
      this.events.push(...prepared.events)
      this.steps.push(...prepared.steps)
    } else this.run(move.effects ?? [], base)

    // Ordered checkpoints see every effect, including listeners, in the originating phase.
    for (const [index, rule] of (move.resolve ?? []).entries()) {
      this.path = [...base, 'resolve', index, 'when']

      const matched = this.test(rule.when)
      this.trace?.outcomes.push({ index, outcome: rule.outcome, matched })

      if (!matched) continue
      const fields: Values = {}

      for (const [key, expr] of Object.entries(rule.fields)) {
        this.path = [...base, 'resolve', index, 'fields', key]
        fields[key] = this.evaluator.evaluate(expr)
      }

      const result = encounterResultSchemaFor(this.view).safeParse({
        outcome: rule.outcome,
        fields,
      })

      if (!result.success) throw new EncounterRejection('limit', 'Invalid encounter result')
      this.resolution = result.data

      // Probe lower-priority guards in isolation. They never affect the selected result
      // or consume the live action budget.
      if (this.trace) {
        const probe = new EncounterEvaluator((ref) => fieldValue(this.fields(ref.scope), ref.field))

        for (const [offset, other] of move.resolve!.slice(index + 1).entries()) {
          let matches: boolean | null = null

          try {
            matches = probe.test(other.when)
          } catch (error) {
            if (!(error instanceof EncounterRejection)) throw error
          }

          this.trace.outcomes.push({
            index: index + offset + 1,
            outcome: other.outcome,
            matched: matches,
          })
        }
      }

      return true
    }

    const { turnOrder, phases } = this.view

    if (move.advancePhase)
      this.view.phase = phases[(phases.indexOf(this.view.phase!) + 1) % phases.length]

    if (move.endTurn)
      this.view.turn = turnOrder[(turnOrder.indexOf(this.view.turn!) + 1) % turnOrder.length]

    return true
  }
}

/** Owns the mutable part of one resolved encounter. Check and apply use identical evaluation. */
export class EncounterActions {
  private view: ResolvedEncounter
  private resolved: EncounterResolution | undefined
  private pending: { name: string; draft: ActionDraft } | undefined

  get resolution(): EncounterResolution | undefined {
    if (!this.resolved) return
    const { result, campaign } = this.resolved

    return {
      result: { outcome: result.outcome, fields: copyValues(result.fields) },
      campaign: campaign && { effect: campaign.effect, args: copyValues(campaign.args) },
    }
  }

  get isResolved() {
    return this.resolved !== undefined
  }
  get actionCount() {
    return this.history.length
  }

  get position() {
    return { phase: this.view.phase, turn: this.view.turn }
  }
  private readonly history: EncounterHistoryEntry[] = []

  private readonly calls: Set<string>

  constructor(setup: EncounterSetup) {
    this.calls = new Set(Object.keys(setup.instance.calls ?? {}))
    this.view = resolvedEncounterSchema.parse(setup)
    const guard = this.view.entryRequires

    if (guard !== undefined) {
      const evaluator = new EncounterEvaluator((ref) =>
        fieldValue(ref.scope === 'state' ? this.view.state : this.view.inputs, ref.field),
      )

      if (!evaluator.test(guard))
        throw new EncounterRejection('condition', 'Entry condition failed')
    }
  }

  /** For the presenter. Full snapshots and action history can contain hidden cards. */
  participantField(id: string, field: string) {
    const who = Object.hasOwn(this.view.participants, id) ? this.view.participants[id] : undefined
    const value = who && Object.hasOwn(who.fields, field) ? who.fields[field] : undefined

    return Array.isArray(value) ? [...value] : value
  }
  publicState() {
    return publicEncounterState(this.view)
  }

  snapshot() {
    return {
      ...copyLocals(this.view),
      ...this.position,
      randomState: this.view.randomState,
      history: this.history.map(({ request, events }) => ({
        request: request.args ? { ...request, args: copyValues(request.args) } : { ...request },
        events: [...events],
      })),
    }
  }

  /** Return stable IDs matching the selector. Eligibility for a specific move still uses check(). */
  targets(selector: string): string[] {
    if (this.resolved || !Object.hasOwn(this.view.selectors, selector)) return []

    return new ActionDraft(this.view, { action: selector }).select(selector)
  }

  private plan(name: string, trace?: EncounterExecutionTrace) {
    if (!trace && this.pending?.name === name) return this.pending.draft

    const draft = new ActionDraft(
      { ...this.view, ...copyLocals(this.view) },
      { action: name },
      trace,
    )

    draft.preparePolicy(name)

    if (!trace) this.pending = { name, draft }

    return draft
  }

  forecast(name: string): EncounterForecast {
    if (this.resolved || !Object.hasOwn(this.view.policies, name))
      return {
        ok: false,
        code: 'invalid_request',
        path: ['policies', name],
        message: 'No active policy with this ID',
      }

    try {
      const draft = this.plan(name)

      return {
        ok: true,
        steps: draft.steps.map((step) => ({ ...step })),
        state: publicEncounterState(draft.view),
      }
    } catch (error) {
      if (error instanceof EncounterRejection)
        return { ok: false, code: error.code, path: ['policies', name], message: error.message }
      throw error
    }
  }

  check(request: unknown): EncounterActionResult {
    return this.attempt(request, false)
  }

  apply(request: unknown, trace?: EncounterExecutionTrace): EncounterActionResult {
    return this.attempt(request, true, trace)
  }

  /** Called by the stack owner only. Child code cannot supply a parent action or raw writes. */
  resumeCall(
    request: EncounterActionRequest,
    call: EncounterCall,
    child: EncounterResolution['result'],
    trace?: EncounterExecutionTrace,
  ) {
    const mapping = call.outcomes[child.outcome]

    if (!mapping || !Object.hasOwn(call.outcomes, child.outcome)) return false
    const values: Values = {}

    for (const [name, source] of Object.entries(mapping)) {
      const value = 'value' in source ? source.value : child.fields[source.field]

      if (value === undefined) return false
      values[name] = value
    }

    return this.attempt(request, true, trace, values).ok
  }

  private attempt(
    input: unknown,
    commit: boolean,
    trace?: EncounterExecutionTrace,
    returned?: Values,
  ): EncounterActionResult {
    if (this.resolved)
      return { ok: false, code: 'inactive', path: [], message: 'Encounter already resolved' }
    const request = encounterActionSchemaFor(this.view).safeParse(input)

    if (!request.success) {
      const issue = request.error.issues[0]!

      return {
        ok: false,
        code: 'invalid_request',
        message: issue.message,
        path: [
          'request',
          ...issue.path.map((key) => (typeof key === 'symbol' ? String(key) : key)),
        ],
      }
    }

    const draft = new ActionDraft({ ...this.view, ...copyLocals(this.view) }, request.data, trace)

    try {
      const launches = this.calls.has(request.data.action)

      if (launches && !commit) {
        draft.checkGuard()

        return { ok: true }
      }

      if (launches !== (returned !== undefined))
        return {
          ok: false,
          code: 'invalid_request',
          message: 'Expected a pending encounter call',
          path: ['request', 'action'],
        }

      if (!draft.execute((name) => this.plan(name, trace), returned))
        return {
          ok: false,
          code: 'undefined_effects',
          message: 'Action has no effects',
          path: ['actions', request.data.action, 'effects'],
        }
      draft.reportWork(false)
    } catch (error) {
      draft.reportWork(true)

      if (error instanceof EncounterRejection)
        return { ok: false, code: error.code, message: error.message, path: draft.path }
      throw error
    }

    if (commit) {
      this.history.push({ request: request.data, events: draft.events })
      this.view = draft.view
      this.resolved = draft.resolution
      this.pending = undefined
    }

    return draft.view.actions[request.data.action]!.policy
      ? { ok: true, steps: draft.steps.map((step) => ({ ...step })) }
      : { ok: true }
  }
}
