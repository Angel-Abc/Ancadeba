import type {
  ExplorationCommand,
  ExplorationExpectation,
  ExplorationScenario,
  MapPosition,
} from '@ancadeba/schemas'
import { parseStatePath, ruleValueControls, type RuleFormControls } from './ruleFormControls.js'

type Step = ExplorationScenario['steps'][number]

const commands: ExplorationCommand[] = [
  { type: 'move', direction: 'east' },
  { type: 'walk-to', position: { x: 0, y: 0 } },
  { type: 'interact', object: '' },
  { type: 'activate-slot', bar: '', slot: '' },
  { type: 'advance-time', ms: 1000 },
]

const checkpoints: ExplorationExpectation[] = [
  { type: 'location', map: '', position: { x: 0, y: 0 } },
  { type: 'route', to: { x: 0, y: 0 }, steps: 0, timeMs: 0 },
  { type: 'object-position', object: '', position: { x: 0, y: 0 } },
  { type: 'visibility', position: { x: 0, y: 0 }, value: 'visible' },
  { type: 'state', path: [''], value: false },
  { type: 'action-count', action: '', value: 0 },
]

function numberField(
  c: RuleFormControls,
  title: string,
  value: number,
  update: (n: number) => void,
) {
  return c.input(
    title,
    Number.isNaN(value) ? '' : String(value),
    (s) => update(s === '' ? NaN : Number(s)),
    'number',
  )
}

export function positionFields(c: RuleFormControls, position: MapPosition) {
  return c.row(
    numberField(c, 'X', position.x, (v) => (position.x = v)),
    numberField(c, 'Y', position.y, (v) => (position.y = v)),
  )
}

function commandFields(c: RuleFormControls, command?: ExplorationCommand): HTMLElement[] {
  switch (command?.type) {
    case 'move':
      return [
        c.select(
          c.t('exploration.direction'),
          command.direction,
          (['north', 'east', 'south', 'west'] as const).map(
            (v) => [v, c.t(`exploration.${v}`)] as const,
          ),
          (v) => (command.direction = v),
        ),
      ]
    case 'walk-to':
      return [positionFields(c, command.position)]
    case 'interact':
      return [c.input(c.t('exploration.object'), command.object, (v) => (command.object = v))]
    case 'activate-slot':
      return [
        c.row(
          c.input(c.t('exploration.bar'), command.bar, (v) => (command.bar = v)),
          c.input(c.t('exploration.slot'), command.slot, (v) => (command.slot = v)),
        ),
      ]
    case 'advance-time':
      return [numberField(c, c.t('exploration.ms'), command.ms, (v) => (command.ms = v))]
    default:
      return []
  }
}

function checkpointFields(
  c: RuleFormControls,
  check: ExplorationExpectation,
  redraw: () => void,
): HTMLElement[] {
  switch (check.type) {
    case 'location':
      return [
        c.input(c.t('exploration.map'), check.map, (v) => (check.map = v)),
        positionFields(c, check.position),
      ]
    case 'object-position':
      return [
        c.input(c.t('exploration.object'), check.object, (v) => (check.object = v)),
        positionFields(c, check.position),
      ]
    case 'visibility':
      return [
        positionFields(c, check.position),
        c.select(
          c.t('combat.scenarios.value'),
          check.value,
          (['visible', 'explored', 'unexplored'] as const).map(
            (v) => [v, c.t(`exploration.${v}`)] as const,
          ),
          (v) => (check.value = v),
        ),
      ]
    case 'route':
      return [
        positionFields(c, check.to),
        c.row(
          numberField(c, c.t('exploration.steps'), check.steps, (v) => (check.steps = v)),
          numberField(c, c.t('exploration.ms'), check.timeMs, (v) => (check.timeMs = v)),
        ),
      ]
    case 'action-count':
      return [
        c.input(c.t('exploration.action'), check.action, (v) => (check.action = v)),
        numberField(c, c.t('combat.scenarios.value'), check.value, (v) => (check.value = v)),
      ]
    case 'state':
      return [
        c.input(
          c.t('exploration.path'),
          check.path.join('.'),
          (v) => (check.path = parseStatePath(v)),
        ),
        ...ruleValueControls(
          c,
          c.t('combat.scenarios.value'),
          check.value,
          [],
          (v) => {
            if (typeof v !== 'object') check.value = v
          },
          redraw,
          ['text', 'number', 'boolean'],
        ),
      ]
  }
}

export function explorationStepForm(
  c: RuleFormControls,
  steps: Step[],
  index: number,
  redraw: () => void,
) {
  const step = steps[index]!

  const change = (edit: () => void) => {
    edit()
    c.markEdited()
    redraw()
  }

  const choices = checkpoints.map(({ type }) => [type, c.t(`exploration.${type}`)] as const)

  const checks = (step.expect ?? []).map((check, i) =>
    c.group(
      c.t('exploration.check') + ' ' + (i + 1),
      c.select(c.t('combat.scenarios.expectedType'), check.type, choices, (type) => {
        step.expect![i] = structuredClone(checkpoints.find((entry) => entry.type === type)!)
        redraw()
      }),
      ...checkpointFields(c, check, redraw),
      c.button(c.t('combat.scenarios.removeExpected'), () =>
        change(() => step.expect!.splice(i, 1)),
      ),
    ),
  )

  return c.fold(
    'step-' + index,
    c.t('combat.scenarios.step') + ' ' + (index + 1) + ' · ' + step.id,
    false,
    c.row(
      c.input(c.t('combat.scenarios.stepId'), step.id, (v) => (step.id = v)),
      c.input(c.t('exploration.overrideView'), step.mapView ?? '', (v) => {
        if (v) step.mapView = v
        else delete step.mapView
      }),
    ),
    c.select(
      c.t('combat.scenarios.action'),
      step.command?.type ?? '',
      [
        ['', c.t('exploration.checkOnly')],
        ...commands.map(({ type }) => [type, c.t(`exploration.${type}`)] as const),
      ],
      (type) => {
        if (type) step.command = structuredClone(commands.find((entry) => entry.type === type)!)
        else delete step.command
        redraw()
      },
    ),
    ...commandFields(c, step.command),
    ...checks,
    c.button(
      c.t('combat.scenarios.addExpected'),
      () => change(() => (step.expect ??= []).push(structuredClone(checkpoints[0]!))),
      checks.length >= 100,
    ),
    c.row(
      c.button(
        c.t('rules.moveUp'),
        () => change(() => steps.splice(index - 1, 0, ...steps.splice(index, 1))),
        index === 0,
      ),
      c.button(
        c.t('rules.moveDown'),
        () => change(() => steps.splice(index + 1, 0, ...steps.splice(index, 1))),
        index === steps.length - 1,
      ),
      c.button(c.t('combat.scenarios.removeStep'), () => change(() => steps.splice(index, 1))),
    ),
  )
}
