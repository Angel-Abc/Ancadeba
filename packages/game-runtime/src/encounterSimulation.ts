import {
  encounterScenarioSchema,
  scenarioSetup,
  validateScenario,
  resolvedEncounterSchema,
  encounterDocumentSchema,
  type EncounterSetup,
  type EncounterScenario,
  type EncounterActionRequest,
  type EncounterValue,
} from '@ancadeba/schemas'
import type { EncounterExecutionTrace } from './encounterActions.js'
import { ExplorationReplayClock } from './explorationReplayClock.js'
import { GameEncounters } from './gameEncounters.js'
import { EncounterRejection } from './encounterExpression.js'
import { proveEncounterOutcome } from './encounterProof.js'

type Path = (string | number)[]

type Diagnostic = { severity: 'error' | 'warning'; code: string; path: Path; message: string }

type Frame = NonNullable<ReturnType<GameEncounters['save']>['current']>['frame']

type Values = Record<string, EncounterValue>

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function changes(before: Values, after: Values) {
  return Object.fromEntries(
    Object.entries(after).flatMap(([key, value]) =>
      same(before[key], value) ? [] : [[key, { before: before[key], after: value }]],
    ),
  )
}

function compare(
  expect: NonNullable<EncounterScenario['expect']>,
  game: GameEncounters,
  frame: Frame,
  fail: (path: Path) => void,
) {
  function fields(test: Values, values: Values, path: Path) {
    for (const [key, value] of Object.entries(test))
      if (!same(value, values[key])) fail([...path, key])
  }

  fields(expect.state ?? {}, frame.state, ['state'])

  for (const [id, test] of Object.entries(expect.participants ?? {}))
    fields(test, frame.participants[id]?.fields ?? {}, ['participants', id])
  fields(expect.fields ?? {}, game.result?.fields ?? {}, ['fields'])

  for (const key of ['turn', 'phase'] as const)
    if (expect[key] !== undefined && expect[key] !== frame[key]) fail([key])

  if (expect.remainingMs !== undefined && expect.remainingMs !== game.timing?.remainingMs)
    fail(['remainingMs'])

  if (expect.outcome !== undefined && expect.outcome !== (game.result?.outcome ?? null))
    fail(['outcome'])
}

// Finite actor/target combinations are exhaustive. Parameterized actions can only
// be sampled. Failure of a sample must never be reported as a proven deadlock.
function choices(game: GameEncounters, setup: EncounterSetup, sample?: EncounterActionRequest) {
  const candidates = []

  const actors = Object.entries(setup.instance.participants ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )

  const slots = (role?: string) =>
    role ? actors.filter(([, p]) => p.role === role).map(([id]) => id) : [undefined]

  let exhaustive = true
  const phase = game.publicState()?.phase
  let work = 0

  outer: for (const [action, move] of Object.entries(setup.definition.actions)) {
    if (setup.definition.timing?.events.some((event) => event.action === action)) continue

    if (++work > 128) {
      exhaustive = false
      break
    }

    if (move.phase !== undefined && move.phase !== phase) continue
    const needsArgs = Object.keys(move.args ?? {}).length > 0

    if (needsArgs) exhaustive = false
    const targets = slots(move.target)

    for (const actor of slots(move.actor)) {
      for (const target of targets) {
        if (candidates.length >= 48) {
          exhaustive = false
          break outer
        }

        const request = { action, ...(actor && { actor }), ...(target && { target }) }

        if (needsArgs && sample?.action !== action) {
          candidates.push({ ...request, ok: false, code: 'arguments_required' })
          continue
        }

        const result = game.check({ ...request, ...(needsArgs && { args: sample?.args }) })
        candidates.push(result.ok ? { ...request, ok: true } : { ...request, ...result })
      }
    }
  }

  return { candidates, exhaustive }
}

function execute(
  game: GameEncounters,
  setup: EncounterSetup,
  step: EncounterScenario['steps'][number],
  clock: ExplorationReplayClock,
  delta: number,
  frameMs?: number,
) {
  const before = game.publicState()!
  const atStart = game.save().current!
  const initial = atStart.frame

  if (frameMs) clock.advanceFrames(delta, frameMs)
  else clock.advance(delta)

  const due = atStart.timer
    ? game
        .save()
        .current!.requests.slice(atStart.requests.length)
        .map((request) => request.action)
    : []

  const options =
    game.status === 'active'
      ? choices(game, setup, step.request)
      : { candidates: [], exhaustive: false }

  const trace: EncounterExecutionTrace = {
    effects: [],
    conditions: [],
    outcomes: [],
    truncated: false,
  }

  const { action, actor, target }: EncounterActionRequest = step.request
  const exit = action === '$return' || action === '$cancel'
  const token = game.child?.token

  function perform() {
    switch (action) {
      case '$return':
        return token && game.traceReturn(token, trace)
      case '$cancel':
        return token && game.cancelChild(token)
      case '$pause':
        return game.pause()
      case '$resume':
        return game.resume()
      case '$manual':
        return game.setStepMode(true)
      case '$live':
        return game.setStepMode(false)
      case '$step':
        return game.step()
      case '$wait':
        return !!game.timing
      default:
        return game.traceAction(step.request, trace)
    }
  }

  const operation = perform()

  const result =
    typeof operation === 'object'
      ? operation
      : operation
        ? { ok: true as const }
        : {
            ok: false as const,
            code: 'inactive' as const,
            path: ['request'],
            message: 'Control unavailable',
          }

  const after = game.publicState()!
  const saved = game.save()
  const frame = saved.current!.frame

  const participants = Object.fromEntries(
    Object.entries(frame.participants).flatMap(([key, p]) => {
      const delta = changes(
        before.instance === after.instance ? (initial.participants[key]?.fields ?? {}) : {},
        p.fields,
      )

      return Object.keys(delta).length ? [[key, delta]] : []
    }),
  )

  if (action === '$step')
    due.push(
      ...saved.current!.requests.slice(atStart.requests.length).map((request) => request.action),
    )

  const record = {
    ...(step.atMs !== undefined && { atMs: step.atMs }),
    ...(atStart.timer && { due }),
    ...(game.timing && { timing: game.timing }),
    action,
    actor,
    target,
    phase: initial.phase,
    turn: initial.turn,
    ...options,
    ...trace,
    result,
    ...(before.instance !== after.instance && {
      instance: before.instance,
      nextInstance: after.instance,
    }),
    ...(exit &&
      atStart.callers.length && { pendingAction: atStart.callers.at(-1)!.pending.action }),
    changes: changes(before.instance === after.instance ? before.state : {}, after.state),
    participants,
    nextPhase: frame.phase,
    nextTurn: frame.turn,
    resolution: game.result ?? null,
    campaign: game.pendingCampaignEffect,
  }

  return { record, saved }
}

function peakWork(trace: ReturnType<typeof execute>['record'][]) {
  let peak: ({ step: number } & NonNullable<EncounterExecutionTrace['work']>) | undefined

  for (const [index, { work }] of trace.entries())
    if (work && (!peak || peak.used < work.used)) peak = { step: index + 1, ...work }

  return peak ? { peakWork: peak } : {}
}

export function simulateEncounter(
  setup: EncounterSetup,
  input: unknown,
  setups: ReadonlyMap<string, EncounterSetup> = new Map(),
) {
  const scenario = encounterScenarioSchema.parse(encounterDocumentSchema.parse(input))
  const diagnostics: Diagnostic[] = []
  const conflicts: { step: number; selected: string; matched: string[] }[] = []
  const trace: ReturnType<typeof execute>['record'][] = []

  const add = (
    code: string,
    path: Path,
    message: string,
    severity: Diagnostic['severity'] = 'error',
  ) => {
    if (diagnostics.length < 256) diagnostics.push({ severity, code, path, message })
    else if (diagnostics.length === 256)
      diagnostics.push({
        severity: 'error',
        code: 'diagnostic_limit',
        path: [],
        message: 'Diagnostic limit reached',
      })
  }

  validateScenario(
    setup,
    scenario,
    (path, message) => add('invalid_scenario', path, message),
    setups,
  )
  const configured = scenarioSetup(setup, scenario)
  const gameRules = { setups: new Map(setups).set(scenario.instance, configured) }

  function active(game: GameEncounters) {
    return gameRules.setups.get(game.publicState()!.instance)!
  }

  const clock = new ExplorationReplayClock()
  const replayClock = new ExplorationReplayClock()
  const game = new GameEncounters({ ...gameRules, time: clock })
  const checkpoint = scenario.saveAfter ?? Math.floor(scenario.steps.length / 2)
  let replay: GameEncounters | undefined
  let matched = true
  let seed = 0
  let analysis: ReturnType<typeof proveEncounterOutcome> | undefined
  let finalChoices: ReturnType<typeof choices> | undefined

  function report(status: 'passed' | 'failed' | 'invalid' | 'inconclusive') {
    const summary = {
      status,
      instance: scenario.instance,
      seed,
      steps: trace.length,
      diagnostics: diagnostics.length,
      ...peakWork(trace),
      ...(diagnostics.length && { diagnosticCodes: [...new Set(diagnostics.map((d) => d.code))] }),
      ...(conflicts.length && {
        conflictCount: conflicts.length,
        conflicts: conflicts.slice(0, 8),
      }),
      outcome: game.result?.outcome ?? null,
      replay: replay ? { saveAfter: checkpoint, matched } : null,
      proof: analysis?.status ?? null,
    }

    return {
      summary,
      trace,
      diagnostics,
      analysis: analysis ?? null,
      final: {
        ...game.publicState(),
        ...(game.timing && { timing: game.timing }),
        result: game.result ?? null,
        campaign: game.pendingCampaignEffect,
        ...finalChoices,
      },
    }
  }

  if (diagnostics.length) return report('invalid')
  const view = resolvedEncounterSchema.parse(configured)
  seed = view.randomState

  if (scenario.proof) {
    analysis = proveEncounterOutcome(view, scenario.proof)

    return report(analysis.status === 'impossible' ? 'passed' : 'inconclusive')
  }

  // Bound repeated copying, guard checks and diagnostic memory in addition to
  // the action evaluator's own per-draft budget.
  const sizes = new Map<string, number>()

  function setupSize(item: EncounterSetup) {
    const id = item.instance.id

    if (!sizes.has(id)) sizes.set(id, JSON.stringify(item).length)

    return sizes.get(id)!
  }

  let work = setupSize(configured) * (scenario.steps.length + 1)

  if (work > 4000000) {
    add('simulation_limit', [], 'Scenario exceeds the simulation work budget')

    return report('inconclusive')
  }

  try {
    game.enter(scenario.instance, 'simulation')
  } catch (error) {
    if (!(error instanceof EncounterRejection)) throw error
    add(error.code, ['definition', 'entryRequires'], error.message)

    return report('failed')
  }

  const assert = (expect: NonNullable<EncounterScenario['expect']>, path: Path) => {
    compare(expect, game, game.save().current!.frame, (part) =>
      add('expectation', [...path, ...part], 'Expected value did not match'),
    )
  }

  const deadlock = (options: ReturnType<typeof choices>, path: Path) => {
    if (game.child || game.timing) return

    if (options.exhaustive && !options.candidates.some((item) => item.ok))
      add('no_legal_moves', path, 'No legal move in this position')

    if (!options.exhaustive && !options.candidates.some((item) => item.ok))
      add('incomplete_choices', path, 'No legal move in the candidate sample', 'warning')
  }

  let remaining = 4000000

  for (let index = 0; index <= scenario.steps.length; index++) {
    if (index === checkpoint) {
      replay = new GameEncounters({ ...gameRules, time: replayClock })
      const saved = game.save()

      try {
        replay.restore(JSON.parse(JSON.stringify(saved)))
        matched =
          same(saved, replay.save()) &&
          same(game.pendingCampaignEffect, replay.pendingCampaignEffect)
      } catch (error) {
        matched = false
        add(
          'restore_failed',
          ['saveAfter'],
          error instanceof Error ? error.message : 'Unable to restore the saved encounter',
        )

        return report('failed')
      }
    }

    const step = scenario.steps[index]

    if (!step) break
    const path = ['steps', index]
    const source = active(game)
    work += Math.max(0, setupSize(source) - setupSize(configured))

    if (work > 4000000) {
      add('simulation_limit', path, 'Nested steps exceed the simulation work budget')

      return report('inconclusive')
    }

    const delta = (step.atMs ?? clock.now()) - clock.now()
    const actual = execute(game, source, step, clock, delta, scenario.frameMs)

    if (game.timing?.failed) add('timed_event_failed', path, game.timing.failed)
    const { record } = actual

    if (replay) {
      const repeated = execute(replay, active(replay), step, replayClock, delta, scenario.frameMs)

      if (!same(actual, repeated)) matched = false
    }

    remaining -= JSON.stringify(record).length

    if (remaining < 0) {
      add('simulation_limit', path, 'Scenario exceeds the trace budget')

      return report('inconclusive')
    }

    trace.push(record)

    if (record.result.ok ? step.reject !== undefined : record.result.code !== step.reject) {
      add(
        record.result.ok ? 'expected_rejection' : record.result.code,
        [...path, 'request', ...(!record.result.ok ? record.result.path : [])],
        record.result.ok
          ? 'Expected a rejected request'
          : record.result.message +
              (record.work
                ? ' (' +
                  record.work.used +
                  '/' +
                  record.work.budget +
                  ' work units, highest cost at ' +
                  (record.work.hottest?.path.join('.') ?? 'request') +
                  ')'
                : ''),
      )
    }

    if (!record.result.ok && record.result.code !== 'inactive') deadlock(record, path)

    const winners = record.outcomes.filter((o) => o.matched).map((o) => o.outcome)

    if (winners.length > 1) {
      const selected = winners[0]!
      conflicts.push({ step: index + 1, selected, matched: winners })
      add(
        'conflicting_outcomes',
        path,
        'Step ' + (index + 1) + ' matched ' + winners.join(', ') + '. Selected ' + selected + '.',
        scenario.strictOutcomes ? 'error' : 'warning',
      )
    }

    if (record.outcomes.some((o) => o.matched === null))
      add('incomplete_outcomes', path, 'Unable to check a lower-priority guard', 'warning')

    if (step.expect) assert(step.expect, [...path, 'expect'])
  }

  if (game.status === 'active') {
    finalChoices = choices(game, active(game))
    deadlock(finalChoices, ['final'])
  }

  if (scenario.expect) assert(scenario.expect, ['expect'])

  if (!matched) add('replay_mismatch', ['saveAfter'], 'Replay changed a frame, trace or result')

  if (diagnostics.some((item) => item.severity === 'error')) return report('failed')

  if (
    !game.timing &&
    finalChoices &&
    !finalChoices.exhaustive &&
    !finalChoices.candidates.some((item) => item.ok)
  )
    return report('inconclusive')

  return report('passed')
}
