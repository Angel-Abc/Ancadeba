import type { StoryReaderComponentDefinition } from '@ancadeba/schemas'
import type { ComponentRenderContext, IComponentRenderer } from './componentRendering.js'
import { componentRuntimeText } from './runtimeText.js'

export class StoryReaderComponentRenderer implements IComponentRenderer<StoryReaderComponentDefinition> {
  render(component: StoryReaderComponentDefinition, context: ComponentRenderContext) {
    const { document, readerPositions } = context
    const t = componentRuntimeText(context)
    const key = `${context.scene?.data.id ?? ''}/${component.id}`
    const total = component.pages.length
    let anchor = Math.min(readerPositions?.get(key) ?? 0, total - 1)
    let columns = 1
    const firstPage = () => anchor - (anchor % columns)

    const root = document.createElement('section')
    root.className = 'ancadeba-story-reader'
    root.setAttribute('aria-label', component.label)
    const spread = document.createElement('div')
    spread.className = 'ancadeba-story-spread'
    const leaves = [document.createElement('article'), document.createElement('article')]
    spread.append(...leaves)
    const footer = document.createElement('div')
    footer.className = 'ancadeba-story-navigation'
    const count = document.createElement('span')
    count.setAttribute('role', 'status')
    count.setAttribute('aria-atomic', 'true')

    const turn = (direction: -1 | 1) => {
      const to = firstPage() + direction * columns

      if (to < 0 || to >= total) return
      anchor = to
      readerPositions?.set(key, anchor)
      update()
    }

    const turnButton = (label: 'reader.previous' | 'reader.next', click: () => void) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = t(label)
      button.addEventListener('click', click)

      return button
    }

    const back = () => turn(-1)
    const forward = () => turn(1)
    const previous = turnButton('reader.previous', back)
    const next = turnButton('reader.next', forward)
    footer.append(previous, count, next)
    root.append(spread, footer)

    function update() {
      const focused = document.activeElement
      const first = firstPage()
      const last = Math.min(first + columns, total)
      root.dataset.layout = columns === 2 ? 'spread' : 'single'

      for (const [offset, leaf] of leaves.entries()) {
        const index = first + offset
        leaf.hidden = index >= last

        if (leaf.hidden || leaf.dataset.page === String(index)) continue
        const page = component.pages[index]!
        leaf.dataset.page = String(index)
        leaf.tabIndex = 0
        leaf.setAttribute('aria-label', page.title || t('reader.page', { page: index + 1, total }))
        leaf.replaceChildren()

        if (page.title) {
          const heading = document.createElement('h2')
          heading.textContent = page.title
          leaf.append(heading)
        }

        const body = document.createElement('p')
        body.textContent = page.text
        leaf.append(body)
        leaf.scrollTop = 0
      }

      previous.disabled = first === 0
      next.disabled = last === total

      // Disabling the focused button would send keyboard input outside the game.
      if (focused === next && next.disabled) previous.focus()

      if (focused === previous && previous.disabled) next.focus()
      count.textContent =
        last === first + 1
          ? t('reader.page', { page: last, total })
          : t('reader.spread', { first: first + 1, last, total })
    }

    update()
    const view = document.defaultView
    let frame: number | undefined

    // The first leaf changes width when the container query switches columns,
    // even when only the font size changes.
    const observer =
      view?.ResizeObserver &&
      new view.ResizeObserver(([entry]) => {
        if (!entry?.contentRect.width || frame !== undefined) return
        // Changing the spread can resize the surrounding book. Apply it after
        // this observation cycle so the browser can measure the new frame.
        frame = view.requestAnimationFrame(() => {
          frame = undefined

          const visible =
            Number(view.getComputedStyle(spread).getPropertyValue('--ge-story-columns')) === 2
              ? 2
              : 1

          if (columns === visible) return
          columns = visible
          update()
        })
      })

    observer?.observe(root)
    observer?.observe(leaves[0]!)

    return {
      element: root,
      dispose() {
        observer?.disconnect()

        if (frame !== undefined) view?.cancelAnimationFrame(frame)
        previous.removeEventListener('click', back)
        next.removeEventListener('click', forward)
        root.remove()
      },
    }
  }
}
