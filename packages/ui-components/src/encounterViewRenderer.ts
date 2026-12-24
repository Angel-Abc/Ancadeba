import {
  presentEncounter,
  type EncounterTile,
  type EncounterSelection,
  type SceneComponentData,
} from '@ancadeba/game-runtime'
import type {
  ComponentRenderContext,
  IComponentRenderer,
  RenderedComponent,
} from './componentRendering.js'

type Binding = Extract<SceneComponentData, { type: 'encounter-view' }>

/** Native buttons give pointer, touch, Enter and Space a single activation path. */
export class EncounterViewRenderer implements IComponentRenderer<Binding> {
  render(component: Binding, context: ComponentRenderContext): RenderedComponent {
    const { document, scene } = context
    const { encounter } = component
    const game = scene?.type === 'game' ? scene.game.encounters : undefined
    const prefix = component.id + '--'
    const root = document.createElement('section')
    root.className = 'ancadeba-encounter'
    root.setAttribute('aria-label', component.view.title)
    const panel = document.createElement('div')
    panel.className = 'encounter-panel'
    const feedback = document.createElement('p')
    feedback.dataset.componentId = prefix + 'feedback'
    feedback.className = 'encounter-feedback'
    feedback.setAttribute('role', 'status')
    root.append(panel, feedback)

    if (!game) {
      feedback.textContent = 'Encounter unavailable.'

      return { element: root, dispose: () => root.remove() }
    }

    let selection: EncounterSelection = {}
    const pages = new Map<string, number>()
    let activeToken: string | undefined
    let disposed = false
    let animation: number | undefined

    const stopClock = () => {
      if (animation !== undefined) document.defaultView?.cancelAnimationFrame(animation)
      animation = undefined
    }

    const element = (tag: string, style: string, text?: string) => {
      const node = document.createElement(tag)
      node.className = 'encounter-' + style

      if (text) node.textContent = text

      return node
    }

    const button = (id: string, label: string, click: () => void) => {
      const node = document.createElement('button')
      node.type = 'button'
      node.dataset.componentId = prefix + id
      node.textContent = label
      node.addEventListener('click', () => {
        if (disposed || node.disabled || !panel.contains(node)) return
        feedback.textContent = ''
        click()
      })

      return node
    }

    const tile = (item: EncounterTile): HTMLElement => {
      const action = item.request
      const select = item.select

      const node =
        action || select
          ? button(item.id, '', () => {
              if (select) {
                selection = { ...selection, [select.key]: select.slot }
                render()

                return
              }

              if (action) {
                const previous = activeToken
                const result = game.act(action)

                if (!result.ok) feedback.textContent = result.message
                else if (!game.result && previous === activeToken)
                  feedback.textContent =
                    item.feedback ?? (item.kind === 'card' ? 'Card played' : item.label)
              }
            })
          : element('div', item.kind)

      node.className = 'encounter-tile encounter-' + item.kind
      node.dataset.componentId = prefix + item.id

      if (item.disabled) node.setAttribute('disabled', '')

      if (item.pressed !== undefined) {
        if (action || select) node.setAttribute('aria-pressed', String(item.pressed))

        if (item.pressed) node.classList.add('is-selected')
      }

      if (item.artClass) node.classList.add(item.artClass)

      if (item.kind === 'position') node.append(element('span', 'pin', item.pressed ? '✓' : '◇'))
      node.append(element('span', 'label', item.label))

      if (item.detail) node.append(element('span', 'detail', item.detail))

      if (item.meter) {
        const meter = document.createElement('meter')
        meter.setAttribute('aria-label', item.label)
        meter.max = item.meter.max
        meter.value = item.meter.value
        node.append(meter)
      }

      if (item.children) {
        const list = element('div', 'tokens')

        if (item.children.length) list.append(...item.children.map(tile))
        else list.textContent = '—'
        node.append(list)
        const page = item.page

        if (page) {
          const nav = element('div', 'pages')

          const step = (direction: number, label: string, suffix: string) => {
            const index = page.index + direction

            const move = button(item.id + '--' + suffix, label, () => {
              pages.set(item.id, index)
              render()
            })

            move.disabled = index < 0 || index >= page.count
            move.setAttribute('aria-label', label + ' · ' + item.label)

            return move
          }

          nav.append(
            step(-1, 'Previous', 'prev'),
            element('span', 'page', String(page.index + 1) + ' / ' + page.count),
            step(1, 'Next', 'more'),
          )
          node.append(nav)
        }
      }

      return node
    }

    const render = () => {
      if (disposed) return
      stopClock()
      const focused = document.activeElement

      const focusId =
        focused && panel.contains(focused) ? focused.getAttribute('data-component-id') : undefined

      const current = game.publicState()
      const child = game.child

      const layout =
        child &&
        child.root === encounter &&
        current &&
        component.childViews &&
        Object.hasOwn(component.childViews, current.instance)
          ? component.childViews[current.instance]
          : undefined

      const view = layout ?? component.view

      if (activeToken !== child?.token) {
        selection = {}
        pages.clear()
        activeToken = child?.token
        feedback.textContent = ''
        root.scrollTop = 0
      }

      root.setAttribute('aria-label', view.title)
      const top = element('header', 'header')
      top.append(element('h2', 'title', view.title))
      const body = element('div', 'body')

      if (layout && child) {
        const parent =
          child.parent === encounter ? component.view : component.childViews?.[child.parent]

        body.append(element('p', 'instructions', 'Returns to ' + (parent?.title ?? child.parent)))
      }

      if (!current) {
        selection = {}
        pages.clear()

        if (view.instructions) body.append(element('p', 'instructions', view.instructions))

        const start = button('start', view.startLabel ?? 'Begin', () => {
          try {
            if (!game.begin(encounter)) feedback.textContent = 'Cannot start this encounter.'
          } catch (error) {
            feedback.textContent =
              error instanceof Error ? error.message : 'Cannot start this encounter.'
          }
        })

        start.className = 'encounter-action'
        body.append(start)
      } else if (child ? !layout : current.instance !== encounter) {
        body.append(
          element(
            'p',
            'instructions',
            'Another encounter is active. Return to it before starting this one.',
          ),
        )
      } else {
        const model = presentEncounter(view, game, selection, pages)!
        selection = model.selection

        const phase = element(
          'span',
          'phase',
          [model.phase, model.turn].filter(Boolean).join(' · '),
        )

        phase.dataset.componentId = prefix + 'phase'
        top.append(phase)

        const timer = game.timing

        if (timer && !model.outcome) {
          const paused = model.status === 'paused'
          const bar = element('div', 'clock')
          const dial = element('div', 'countdown')
          const reading = element('span', 'remaining')
          reading.dataset.componentId = prefix + 'time--remaining'
          reading.setAttribute('role', 'timer')
          const meter = document.createElement('progress')
          meter.max = timer.durationMs
          meter.setAttribute('aria-label', 'Time remaining')
          dial.append(reading, meter)
          bar.append(dial)

          const draw = () => {
            const now = game.timing

            if (disposed || !now) return
            const label = paused ? 'Paused' : now.stepMode ? 'Step mode' : 'Time left'
            const text = label + ' · ' + (Math.ceil(now.remainingMs / 100) / 10).toFixed(1) + ' s'

            if (reading.textContent !== text) reading.textContent = text
            meter.value = now.remainingMs

            if (!paused && !now.stepMode && !now.failed)
              animation = document.defaultView?.requestAnimationFrame?.(draw)
          }

          draw()

          if (timer.failed) {
            feedback.textContent = 'The scheduled action failed. Retry or leave this encounter.'
          } else {
            const toggle = paused
              ? button('resume', 'Resume', () => game.resume())
              : button('time--pause', 'Pause', () => game.pause())

            const mode = button(
              'time--mode',
              timer.stepMode ? 'Use live time' : 'Use step mode',
              () => game.setStepMode(!timer.stepMode),
            )

            mode.setAttribute('aria-pressed', String(timer.stepMode))
            bar.append(toggle, mode)

            if (timer.stepMode && !paused)
              bar.append(button('time--step', 'Next event', () => game.step()))
          }

          body.append(bar)
        } else if (model.status === 'paused')
          body.append(button('resume', 'Resume', () => game.resume()))

        if (model.outcome) {
          const result = element('div', 'result')
          result.dataset.componentId = prefix + 'result'
          result.append(
            element('strong', 'outcome', model.outcome),
            element('span', 'detail', model.detail),
          )
          body.append(result)
          feedback.textContent = model.outcome
        } else if (view.instructions) body.append(element('p', 'instructions', view.instructions))

        for (const row of model.rows) {
          if (row.heading) body.append(element('h3', 'heading', row.heading))
          const group = element('div', 'row')
          group.style.setProperty(
            '--encounter-columns',
            String(row.columns ?? Math.min(3, row.cells.length)),
          )
          group.append(...row.cells.map(tile))
          body.append(group)
        }

        const footer = element('div', 'footer')

        if (child && model.status !== 'paused') {
          const control = model.outcome
            ? button('return', view.finishLabel ?? 'Return result', () => {
                if (!game.returnChild(child.token))
                  feedback.textContent = 'Cannot apply the result. The child remains open.'
              })
            : button('cancel', 'Cancel and return', () => {
                if (!game.cancelChild(child.token))
                  feedback.textContent = 'Cannot cancel this encounter.'
              })

          control.className = 'encounter-action'
          footer.append(control)
        }

        if (!child && model.outcome && view.finishLabel)
          footer.append(
            button('finish', view.finishLabel, () => {
              if (!game.finish())
                feedback.textContent =
                  'Cannot apply the encounter result. The result remains available.'
            }),
          )

        if (!child && model.status !== 'paused')
          footer.append(
            button('retry', 'Retry', () => {
              selection = {}
              pages.clear()
              game.retry()
            }),
          )
        footer.append(button('close', child ? 'Abandon all' : 'Leave', () => game.abandon()))
        body.append(footer)
      }

      panel.replaceChildren(top, body)

      if (focusId) {
        const same = panel.querySelector<HTMLButtonElement>(
          'button[data-component-id="' + focusId + '"]:enabled',
        )

        const next = same ?? panel.querySelector<HTMLButtonElement>('button:enabled')
        next?.focus({ preventScroll: true })

        if (!same) next?.scrollIntoView?.({ block: 'nearest' })
      }

      if (game.result || !current) root.scrollTop = 0
    }

    render()
    const cancel = game.subscribeChanges(render)

    return {
      element: root,
      dispose() {
        disposed = true
        stopClock()
        cancel()
        root.remove()
      },
    }
  }
}
