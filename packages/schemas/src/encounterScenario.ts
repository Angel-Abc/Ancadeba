import { z } from 'zod'
import { gameIdSchema as id } from './gameId.js'
import {
  encounterDepthLimit,
  encounterActionSchemaFor,
  encounterPlacementSchema,
  encounterRequestSourceSchema,
  resolvedEncounterSchema,
  snapshotValidatedEncounter,
  type EncounterSetup,
} from './encounter.js'
import type { EncounterValue } from './encounterProgram.js'

const values = encounterPlacementSchema.shape.inputs

const timestamp = z.int().nonnegative().max(3600000)

const expectation = z.strictObject({
  remainingMs: timestamp.optional(),
  state: values.optional(),
  participants: z.record(id, values).optional(),
  phase: id.nullable().optional(),
  turn: id.nullable().optional(),
  outcome: id.nullable().optional(),
  fields: values.optional(),
})

export const encounterScenarioSchema = z.strictObject({
  instance: id,
  frameMs: z.int().min(4).max(1000).optional(),
  inputs: values
    .optional()
    .describe('Temporary input overrides including the declared seed input.'),
  steps: z
    .array(
      z.strictObject({
        atMs: timestamp.optional(),
        request: z.union([
          encounterRequestSourceSchema,
          z.strictObject({
            action: z.enum([
              '$return',
              '$cancel',
              '$wait',
              '$pause',
              '$resume',
              '$manual',
              '$live',
              '$step',
            ]),
          }),
        ]),
        reject: z
          .enum([
            'invalid_request',
            'condition',
            'bounds',
            'collection',
            'recursive_event',
            'limit',
            'reference',
            'arithmetic',
            'undefined_effects',
            'inactive',
          ])
          .optional(),
        expect: expectation.optional(),
      }),
    )
    .max(256),
  expect: expectation.optional(),
  strictOutcomes: z
    .boolean()
    .optional()
    .describe(
      'Fail this simulation if several outcome guards match the same request. Gameplay keeps first-match order.',
    ),
  saveAfter: z
    .int()
    .nonnegative()
    .optional()
    .describe('Replay the suffix after this many attempted steps. Defaults to the midpoint.'),
  proof: z
    .strictObject({
      outcome: id,
      track: z.array(id).min(1).max(12),
      maxStates: z.int().min(1).max(4096).optional(),
    })
    .optional()
    .describe(
      'Prove an outcome unreachable by exhausting a conservative projection of scalar state. Use with empty steps.',
    ),
})

export type EncounterScenario = z.infer<typeof encounterScenarioSchema>

export function scenarioSetup(setup: EncounterSetup, scenario: EncounterScenario) {
  return {
    ...setup,
    instance: { ...setup.instance, inputs: { ...setup.instance.inputs, ...scenario.inputs } },
  }
}

type Path = (string | number)[]

export function validateScenario(
  setup: EncounterSetup,
  scenario: EncounterScenario,
  issue: (path: Path, message: string) => void,
  setups?: ReadonlyMap<string, EncounterSetup>,
) {
  // Project placements have already passed encounterSetupSchema. Overrides
  // produce a new placement, so validate those with the full schema again.
  const parsed =
    setups?.get(scenario.instance) === setup && !scenario.inputs
      ? { success: true as const, data: snapshotValidatedEncounter(setup) }
      : resolvedEncounterSchema.safeParse(scenarioSetup(setup, scenario))

  if (!parsed.success) {
    for (const e of parsed.error.issues)
      issue(
        e.path.slice(1).map((k) => (typeof k === 'number' ? k : String(k))),
        e.message,
      )

    return
  }

  let view = parsed.data
  const { proof, steps, expect, saveAfter } = scenario

  if (scenario.instance !== view.id) issue(['instance'], 'Wrong instance')

  if (saveAfter !== undefined && saveAfter > steps.length)
    issue(['saveAfter'], 'Checkpoint exceeds step count')

  if (proof) {
    if (view.timing) issue(['proof'], 'Timing is outside the scalar proof model')

    if (Object.keys(setup.instance.calls ?? {}).length)
      issue(['proof'], 'Nested interactions are outside the scalar proof model')

    if (steps.length || expect || saveAfter !== undefined)
      issue(['proof'], 'Proof scenarios require empty steps and no checkpoint or expectations')

    if (!Object.hasOwn(view.outcomes, proof.outcome)) issue(['proof', 'outcome'], 'Unknown outcome')
    proof.track.forEach((key, i) => {
      if (!view.publicFields.includes(key) || Array.isArray(view.state[key]))
        issue(['proof', 'track', i], 'Track a public scalar state field')
    })
  }

  function checkFields(
    expected: Record<string, EncounterValue>,
    fields: Record<string, EncounterValue>,
    path: Path,
  ) {
    for (const [key, value] of Object.entries(expected)) {
      if (
        !Object.hasOwn(fields, key) ||
        typeof value !== typeof fields[key] ||
        Array.isArray(value) !== Array.isArray(fields[key])
      )
        issue([...path, key], 'Unknown field or wrong expectation type')
    }
  }

  function check(test: z.infer<typeof expectation>, path: Path) {
    if (test.remainingMs !== undefined && !view.timing)
      issue([...path, 'remainingMs'], 'Expected a timed encounter')
    checkFields(test.state ?? {}, view.state, [...path, 'state'])

    for (const [id, fields] of Object.entries(test.participants ?? {})) {
      if (!Object.hasOwn(view.participants, id))
        issue([...path, 'participants', id], 'Unknown participant')
      else checkFields(fields, view.participants[id]!.fields, [...path, 'participants', id])
    }

    if (test.phase && !view.phases.includes(test.phase)) issue([...path, 'phase'], 'Unknown phase')

    if (test.turn && !view.turnOrder.includes(test.turn)) issue([...path, 'turn'], 'Unknown turn')

    const outcome =
      test.outcome && Object.hasOwn(view.outcomes, test.outcome)
        ? view.outcomes[test.outcome]
        : undefined

    if (test.outcome && !outcome) issue([...path, 'outcome'], 'Unknown outcome')

    if (test.fields && !outcome)
      issue([...path, 'fields'], 'Specify the expected outcome for result fields')

    for (const [key, value] of Object.entries(test.fields ?? {})) {
      if (outcome?.fields[key] !== (Array.isArray(value) ? 'ids' : typeof value))
        issue([...path, 'fields', key], 'Unknown result field or wrong expectation type')
    }
  }

  const stack = [view]
  const views = new Map([[view.id, view]])
  let time = 0
  steps.forEach((step, i) => {
    if (step.atMs !== undefined) {
      if (step.atMs < time) issue(['steps', i, 'atMs'], 'Timestamps must be nondecreasing')
      time = step.atMs
    }

    const action = step.request.action

    if (action === '$return' || action === '$cancel') {
      if (stack.length === 1) issue(['steps', i, 'request'], 'No suspended encounter')
      else if (!step.reject) {
        stack.pop()
        view = stack.at(-1)!
      }

      if (step.expect) check(step.expect, ['steps', i, 'expect'])

      return
    }

    if (action.startsWith('$')) {
      if (!view.timing) issue(['steps', i, 'request'], 'Expected a timed encounter')

      if (step.expect) check(step.expect, ['steps', i, 'expect'])

      return
    }

    if (view.timing?.events.some((event) => event.action === action))
      issue(['steps', i, 'request', 'action'], 'Scheduled actions cannot be played')
    const result = encounterActionSchemaFor(view, true).safeParse(step.request)

    if (!result.success)
      for (const problem of result.error.issues)
        issue(
          [
            'steps',
            i,
            'request',
            ...problem.path.map((k) => (typeof k === 'number' ? k : String(k))),
          ],
          problem.message,
        )

    const calls = (view.id === setup.instance.id ? setup : setups?.get(view.id))?.instance.calls
    const child = calls && Object.hasOwn(calls, action) ? calls[action]?.instance : undefined

    if (child && !step.reject) {
      const target = setups?.get(child)

      if (!target) issue(['steps', i, 'request'], 'Missing child setup')
      else if (stack.length >= encounterDepthLimit || stack.some((v) => v.id === child))
        issue(['steps', i, 'request'], 'Invalid nesting')
      else {
        view = views.get(child) ?? resolvedEncounterSchema.parse(target)
        views.set(child, view)
        stack.push(view)
      }
    }

    if (step.expect) check(step.expect, ['steps', i, 'expect'])
  })

  if (expect) check(expect, ['expect'])
}
