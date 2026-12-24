import type { EncounterRules } from './gameEncounters.js'
import type { IStoryStateTransactions, StoryStateWrite } from './storyState.js'

type Scalar = StoryStateWrite['value']

function scalar(value: unknown): value is Scalar {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
}

/** The live campaign supplies the input snapshot. Saves can only replay validated commands. */
export function bindEncounterCampaign(
  rules: EncounterRules,
  state: unknown,
  story?: IStoryStateTransactions,
): EncounterRules {
  function read(key: string): unknown {
    return state instanceof Map ? state.get(key) : undefined
  }

  return {
    ...rules,
    configure(base) {
      const setup = rules.configure ? rules.configure(base) : base

      if (!setup) return
      const { instance } = setup
      const link = instance.campaign

      if (!link) return setup

      if (!story || read(link.completion) !== false) return
      const inputs = { ...instance.inputs }

      for (const [field, key] of Object.entries(link.inputs)) {
        const value = read(key)

        if (!scalar(value) || typeof value !== typeof inputs[field]) return
        inputs[field] = value
      }

      return { ...setup, instance: { ...instance, inputs } }
    },
    prepare(change, setup) {
      const { instance } = setup
      const link = instance.campaign

      if (!link) return rules.prepare?.(change, setup)

      if (link.practice && read(link.practice) === true) return story?.prepare([], [])
      const steps = link.writes[change.effect]

      if (!story || !steps || read(link.completion) !== false) return

      for (const [field, key] of Object.entries(link.inputs)) {
        if (read(key) !== instance.inputs[field]) return
      }

      const writes: StoryStateWrite[] = [{ path: [link.completion], expected: false, value: true }]

      for (const { to, from, operation } of steps) {
        const value = 'arg' in from ? change.args[from.arg] : from.value
        const expected = read(to)

        if (!scalar(value) || !scalar(expected) || typeof value !== typeof expected) return

        if (operation === 'add') {
          if (
            typeof expected !== 'number' ||
            typeof value !== 'number' ||
            !Number.isFinite(expected + value)
          )
            return
          writes.push({ path: [to], expected, value: expected + value })
        } else writes.push({ path: [to], expected, value })
      }

      return story.prepare(writes, [])
    },
  }
}
