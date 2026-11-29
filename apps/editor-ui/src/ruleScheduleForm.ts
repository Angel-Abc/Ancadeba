import type { GameRulesDefinition } from '@ancadeba/schemas'
import type { RuleFormControls } from './ruleFormControls.js'
import { fieldPath } from './specialistEntries.js'

export function ruleScheduleForm(
  { button, group, input, select, t }: RuleFormControls,
  rules: GameRulesDefinition,
  actions: string[],
  change: (edit: () => void) => void,
): HTMLElement {
  const entries = rules.schedules ?? []
  const form = group(t('rules.schedules'))

  entries.forEach((schedule, index) => {
    const field = (name: keyof typeof schedule, control: HTMLElement) =>
      fieldPath(control, 'schedules', index, name)

    form.append(
      group(
        schedule.id || t('rules.scheduleId'),
        field(
          'id',
          input(t('rules.scheduleId'), schedule.id, (value) => {
            schedule.id = value
          }),
        ),
        field(
          'firstDay',
          input(
            t('rules.firstDay'),
            String(schedule.firstDay),
            (value) => {
              schedule.firstDay = Number(value)
            },
            'number',
          ),
        ),
        field(
          'at',
          input(
            t('rules.scheduleTime'),
            schedule.at,
            (value) => {
              schedule.at = value
            },
            'time',
          ),
        ),
        field(
          'everyDays',
          input(
            t('rules.everyDays'),
            String(schedule.everyDays),
            (value) => {
              schedule.everyDays = Number(value)
            },
            'number',
          ),
        ),
        field(
          'action',
          select(t('form.action'), schedule.action, actions, (value) => {
            schedule.action = value
          }),
        ),
        button(t('rules.removeSchedule'), () =>
          change(() => {
            entries.splice(index, 1)
          }),
        ),
      ),
    )
  })
  form.append(
    button(
      t('rules.addSchedule'),
      () =>
        change(() => {
          rules.schedules = [
            ...entries,
            { id: '', firstDay: 1, at: '06:00', everyDays: 1, action: actions[0] ?? '' },
          ]
        }),
      !actions.length,
    ),
  )

  return fieldPath(form, 'schedules')
}
