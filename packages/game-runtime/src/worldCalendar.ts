import type { GameRulesDefinition } from '@ancadeba/schemas'
import type { RecurringWorldSchedule } from './actions.js'
import type { GameData } from './gameData.js'
import { runtimeText } from './runtimeText.js'

const minutesPerDay = 1440
const msPerMinute = 60_000

export function calendarClockText(
  clock: NonNullable<GameRulesDefinition['clock']>,
  worldTimeMs: number,
  game: GameData,
): string {
  const minutes = clock.startMinute + Math.floor(worldTimeMs / msPerMinute)
  const minuteOfDay = minutes % minutesPerDay

  const time = [Math.floor(minuteOfDay / 60), minuteOfDay % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')

  return clock.showDay
    ? runtimeText(game, 'clock.dayTime', { day: 1 + Math.floor(minutes / minutesPerDay), time })
    : time
}

export function calendarSchedules({
  clock,
  schedules,
}: GameRulesDefinition): RecurringWorldSchedule[] {
  return (schedules ?? []).map(({ id, action, firstDay, at, everyDays }) => {
    const minuteOfDay = Number(at.slice(0, 2)) * 60 + Number(at.slice(3))

    const first =
      ((firstDay - 1) * minutesPerDay + minuteOfDay - (clock?.startMinute ?? 0)) * msPerMinute

    const intervalWorldMs = everyDays * minutesPerDay * msPerMinute

    return {
      id,
      action,
      firstAtWorldMs: first < 0 ? first + intervalWorldMs : first,
      intervalWorldMs,
    }
  })
}
