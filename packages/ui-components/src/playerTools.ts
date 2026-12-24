import {
  PlaytestRecorder,
  runtimeText,
  type GameData,
  type GameSaveFile,
  type PlaytestRead,
} from '@ancadeba/game-runtime'
import type { RuntimeTranslator } from '@ancadeba/schemas'
import type { GameViewSession } from './gameView.js'
import { BrowserGameSaveDownload } from './browserGameSaveDownload.js'
import type { GameConfirmationDialog } from './gameConfirmationDialog.js'
import { inspectArtwork } from './artworkInspector.js'

export function mountPlayerTools(
  viewport: HTMLElement,
  game: GameData,
  session: GameViewSession,
  confirmations: GameConfirmationDialog,
  download?: (file: GameSaveFile) => void,
) {
  const document = viewport.ownerDocument
  const tools = game.playerTools!
  const panel = document.createElement('aside')
  panel.className = 'ancadeba-player-tools'

  const t: RuntimeTranslator = (key, values) =>
    runtimeText(game.localization?.current ?? game, key, values)

  const downloader = new BrowserGameSaveDownload(document)
  const { lifecycle, saves } = session

  const read: PlaytestRead = (field) => {
    const value = lifecycle.currentGame?.bindings?.read({ source: 'game.state', path: [field] })

    return value?.status === 'resolved' ? value.value : undefined
  }

  let recorder: PlaytestRecorder | undefined
  let dismiss: (() => void) | undefined
  let disposed = false
  let transition = 0

  function button(label: string, action: () => void) {
    const element = document.createElement('button')
    element.type = 'button'
    element.textContent = label
    element.onclick = action
    panel.append(element)

    return element
  }

  const status = (message: string) => {
    const line = document.createElement('span')
    line.setAttribute('role', 'status')
    line.textContent = message
    panel.append(line)
  }

  const send = (file: GameSaveFile) => {
    try {
      if (download) download(file)
      else downloader.download(file)
    } catch {
      status(t('save.downloadError'))
    }
  }

  function controls(scene: string) {
    const play = tools.playtest

    if (!play?.controls.includes(scene)) return

    if (!recorder) {
      const choice = button(t('tools.playtest'), () => {
        confirmations.request(
          () => t('tools.consent', { fields: play.fields?.join(', ') || '—' }),
          () => {
            if (disposed || recorder || lifecycle.activeScene?.data.id !== scene) return
            recorder = new PlaytestRecorder(
              game.id,
              play,
              () => document.defaultView?.performance.now() ?? 0,
            )
            recorder.visibility(document.hidden)
            recorder.enter(scene, read)
            choice.remove()
            controls(scene)
          },
        )
      })

      return
    }

    const active = recorder
    const label = () => t(active.paused ? 'tools.resume' : 'tools.pause')

    const toggle = button(label(), () => {
      active.pause(!active.paused)
      toggle.textContent = label()
    })

    button(t('tools.export'), () =>
      send({
        fileName: game.id + '-playtest.json',
        text: JSON.stringify(active.report(), null, 2),
      }),
    )
  }

  function render() {
    const current = lifecycle.activeScene
    const scene = current?.data.id ?? ''
    const revision = ++transition
    dismiss?.()
    dismiss = undefined
    panel.replaceChildren()
    delete panel.dataset.checkpoint
    recorder?.enter(scene, read)

    if (!current) return

    const checkpoint = tools.checkpoint

    if (checkpoint) {
      const label = checkpoint.label

      if (checkpoint.captureScenes.includes(scene)) {
        // Wait until action dispatch and any in-flight save restoration have settled.
        queueMicrotask(() => {
          if (disposed || transition !== revision || lifecycle.activeScene !== current) return
          const copy = saves?.protectCheckpoint?.(scene)

          if (disposed || transition !== revision) return
          panel.dataset.checkpoint = copy?.persistent ? 'protected' : copy ? 'session' : 'error'
          status(
            t(!copy ? 'tools.unavailable' : copy.persistent ? 'tools.protected' : 'tools.session', {
              label,
            }),
          )

          if (copy) button(t('tools.download', { label }), () => send(copy.file))
        })
      }

      if (checkpoint.restoreScenes.includes(scene) && saves?.canLoadCheckpoint) {
        const restore = () => {
          if (disposed || transition !== revision) return

          if (!saves.loadCheckpoint?.(checkpoint.captureScenes)) status(t('tools.failed'))
        }

        button(t('tools.restore', { label }), () => {
          if (lifecycle.currentGame) confirmations.request(() => t('save.confirm'), restore)
          else restore()
        })
      }
    }

    controls(scene)
    const art = tools.artwork

    if (art?.galleries.some((g) => g.scenes.includes(scene))) {
      const inspect = button(art.label, () => {
        dismiss?.()
        dismiss = inspectArtwork(viewport, scene, art, t, () => session.input?.reset(), inspect)
      })

      inspect.className = 'ancadeba-inspect-artwork'
    }
  }

  const visibility = () => recorder?.visibility(document.hidden)

  const action = (event: Event) => {
    if (!recorder || !(event.target instanceof Element)) return
    const target = event.target.closest('button')

    if (!target || !target.closest('[data-scene-id]')) return
    const key = target.dataset.actionBarSlot ?? target.dataset.componentId

    if (key) recorder.action(key)
  }

  viewport.append(panel)
  document.addEventListener('visibilitychange', visibility)
  viewport.addEventListener('click', action, true)
  const unsubscribe = lifecycle.subscribeSceneChanges(render)
  render()

  return () => {
    disposed = true
    unsubscribe()
    document.removeEventListener('visibilitychange', visibility)
    viewport.removeEventListener('click', action, true)
    dismiss?.()
    downloader.dispose()
    panel.remove()
  }
}
