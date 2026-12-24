import { ScheduledMessageBus } from '@ancadeba/utilities'
import type { EngineRuntimeServices, IEngine } from '@ancadeba/game-runtime'

// The MCP browser owns this isolated origin. Never expose the engine, editable state or storage.
export function createPreviewProbe(
  advance?: (ms: number, frameMs: number, hidden: boolean) => void,
) {
  const traces: unknown[] = []

  const traceRule: NonNullable<EngineRuntimeServices['traceRule']> = (selection) => {
    if (traces.length < 16) traces.push(selection)
  }

  return {
    traceRule,
    attach(engine: IEngine) {
      Object.defineProperty(window, '__ancadebaPreview', {
        value: {
          advance,
          read() {
            if (engine.messages instanceof ScheduledMessageBus && !engine.messages.settle())
              throw new Error('Pending actions did not settle.')
            const bindings = engine.lifecycle?.currentGame?.bindings

            const state = (engine.game?.rules?.state ?? []).flatMap(({ path }) => {
              const field = bindings?.read({ source: 'game.state', path })

              return field?.status === 'resolved' ? [{ path, value: field.value }] : []
            })

            const timer = engine.lifecycle?.currentGame?.encounters?.timing

            return {
              settled: true,
              ...(timer && { timer }),
              state,
              trace: traces.splice(0),
              canSave: engine.saves?.canSave ?? false,
              canLoadAutosave: engine.saves?.canLoadAutosave ?? false,
            }
          },
          save(slot: string) {
            const saves = engine.saves

            return Boolean(saves?.selectSlot(slot) && saves.canSave && saves.save())
          },
          load(slot: string) {
            const saves = engine.saves

            if (slot === 'autosave') return saves?.loadAutosave() ?? false

            return Boolean(saves?.selectSlot(slot) && saves.canLoad && saves.load())
          },
        },
      })
    },
  }
}
