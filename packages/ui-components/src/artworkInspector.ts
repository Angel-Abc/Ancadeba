import type { PlayerTools, RuntimeTranslator } from '@ancadeba/schemas'

type Artwork = NonNullable<PlayerTools['artwork']>

// Resolve the current rendered art on every opening. Responsive CSS can hide a
// picture in the scene. Gameplay visibility (the hidden attribute) still applies.
export function inspectArtwork(
  viewport: HTMLElement,
  scene: string,
  config: Artwork,
  t: RuntimeTranslator,
  reset: () => void,
  trigger: HTMLButtonElement,
) {
  const document = viewport.ownerDocument
  const gallery = config.galleries.find((g) => g.scenes.includes(scene))
  const source = viewport.querySelector<HTMLElement>('[data-scene-id="' + scene + '"]')

  if (!gallery || !source) return

  const dialog = document.createElement('dialog')
  dialog.className = 'ancadeba-artwork-dialog'
  dialog.setAttribute('aria-label', config.label)
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = t('tools.close')
  const body = document.createElement('div')
  dialog.append(close, body)
  const find = (id: string) => source.querySelector<HTMLElement>('[data-component-id="' + id + '"]')

  function refresh() {
    if (!gallery) return
    const figures = document.createDocumentFragment()

    for (const entry of gallery.items) {
      const original = find(entry.component)

      if (!original || original.hidden) continue

      const svg = original.querySelector('svg')
      const background = document.defaultView?.getComputedStyle(original).backgroundImage

      if (!svg && (!background || background === 'none')) continue

      const item = document.createElement('figure')
      const frame = document.createElement('div')
      const caption = document.createElement('figcaption')
      const text = entry.caption ? find(entry.caption) : null
      caption.textContent =
        [
          entry.label ?? original.getAttribute('aria-label'),
          text && !text.hidden ? text.textContent : null,
        ]
          .filter(Boolean)
          .join(' · ') || entry.component

      if (svg) {
        frame.append(svg.cloneNode(true))
        frame.querySelector('svg')?.setAttribute('preserveAspectRatio', 'xMidYMid meet')
      } else if (background) frame.style.backgroundImage = background

      item.append(frame, caption)
      figures.append(item)
    }

    if (!figures.childNodes.length) figures.append(t('tools.noArtwork'))
    body.replaceChildren(figures)
  }

  const observer = new MutationObserver(refresh)
  observer.observe(source, {
    subtree: true,
    attributes: true,
    childList: true,
    characterData: true,
  })

  const dismiss = () => {
    if (!dialog.isConnected) return
    observer.disconnect()
    dialog.remove()
    reset()

    if (viewport.contains(trigger)) trigger.focus()
  }

  close.onclick = () => dialog.close()
  dialog.onclose = dismiss
  refresh()
  viewport.append(dialog)
  reset()
  dialog.showModal()
  close.focus()

  return dismiss
}
