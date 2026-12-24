import {
  GameTiming,
  type EngineRuntimeServices,
  type GameData,
  type ReplayClock,
} from '@ancadeba/game-runtime'

interface BrowserTimingSource {
  readonly performance: Pick<Performance, 'now'>
  setTimeout(callback: () => void, delayMs: number): number
  clearTimeout(id: number): void
}

/** Browser timing supplied explicitly by the application's composition root. */
export function createBrowserTiming(window: BrowserTimingSource) {
  return {
    clock: { now: () => window.performance.now() },
    scheduler: {
      schedule(callback: () => void, delayMs: number): () => void {
        let active = true

        const id = window.setTimeout(() => {
          if (!active) return
          active = false
          callback()
        }, delayMs)

        return () => {
          if (!active) return
          active = false
          window.clearTimeout(id)
        }
      },
    },
  }
}

/** The exported game and editor preview both stop encounter time while hidden. */
export function createPlayerTiming(
  window: BrowserTimingSource,
  document: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>,
  manual?: ReplayClock,
) {
  const browser = createBrowserTiming(window)
  const time = new GameTiming(manual ?? browser.scheduler, manual ?? browser.clock)
  let background = false
  const visibility = () => time.setPaused(document.hidden || background)
  document.addEventListener('visibilitychange', visibility)
  visibility()

  const runtime = {
    ...browser,
    createEncounterRules: ({ data }: { data: Pick<GameData, 'encounterSetups'> }) =>
      data.encounterSetups && { setups: data.encounterSetups, time },
  } satisfies EngineRuntimeServices

  return {
    runtime,
    advance:
      manual &&
      ((ms: number, frameMs: number, hidden: boolean) => {
        background = hidden
        visibility()
        manual.advanceFrames(ms, frameMs)
      }),
    dispose() {
      document.removeEventListener('visibilitychange', visibility)
      time.dispose()
    },
  }
}
