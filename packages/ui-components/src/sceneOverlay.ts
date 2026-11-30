import type { SceneData } from '@ancadeba/game-runtime'

let nextOverlayId = 0

/** The grid is shared by the persistent components and the currently visible tab panel. */
export function createSceneOverlay(
  grid: HTMLElement,
  scene: SceneData,
  selected: string | undefined,
  remember: (id: string) => void,
  closeLabel: string,
  close?: () => void,
) {
  const document = grid.ownerDocument
  const events = new AbortController()
  const layer = document.createElement('div')
  layer.className = 'ancadeba-overlay'
  const surface = document.createElement('section')
  surface.className = 'ancadeba-overlay-surface'
  surface.setAttribute('role', 'dialog')
  surface.setAttribute('aria-label', scene.title)
  surface.tabIndex = -1
  const toolbar = document.createElement('div')
  toolbar.className = 'ancadeba-overlay-toolbar'
  const list = document.createElement('div')
  list.setAttribute('role', 'tablist')
  list.setAttribute('aria-label', scene.title)
  const prefix = 'ancadeba-overlay-' + ++nextOverlayId
  const parents = new Map<string, HTMLElement>()

  const tabs = (scene.overlay?.tabs ?? []).map((tab, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = tab.label
    button.id = prefix + '-tab-' + index
    button.setAttribute('role', 'tab')
    const panel = document.createElement('div')
    panel.id = prefix + '-panel-' + index
    panel.className = 'ancadeba-overlay-panel'
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', button.id)
    button.setAttribute('aria-controls', panel.id)

    for (const id of tab.components) parents.set(id, panel)
    list.append(button)
    grid.append(panel)

    return { id: tab.id, button, panel }
  })

  function select(index: number) {
    tabs.forEach(({ button, panel }, i) => {
      button.setAttribute('aria-selected', String(i === index))
      button.tabIndex = i === index ? 0 : -1
      panel.hidden = i !== index
    })
    remember(tabs[index]!.id)
  }

  tabs.forEach(({ button }, index) => {
    button.addEventListener('click', () => select(index), { signal: events.signal })
    button.addEventListener(
      'keydown',
      (event) => {
        const next = {
          ArrowLeft: (index + tabs.length - 1) % tabs.length,
          ArrowRight: (index + 1) % tabs.length,
          Home: 0,
          End: tabs.length - 1,
        }[event.key]

        if (next === undefined) return
        event.preventDefault()
        select(next)
        tabs[next]!.button.focus()
      },
      { signal: events.signal },
    )
  })

  const initial = Math.max(
    0,
    tabs.findIndex(({ id }) => id === selected),
  )

  if (tabs.length) {
    select(initial)
    toolbar.append(list)
  }

  let focusTarget: HTMLElement = tabs[initial]?.button ?? surface

  if (close) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'ancadeba-overlay-close'
    button.textContent = closeLabel
    button.addEventListener('click', close, { signal: events.signal })
    toolbar.append(button)

    if (!tabs.length) focusTarget = button
  }

  if (tabs.length || close) surface.append(toolbar)
  surface.append(grid)
  layer.append(surface)

  return {
    layer,
    parents,
    focusTarget,
    dispose() {
      events.abort()
      layer.remove()
    },
  }
}
