import type { ProjectView } from '@ancadeba/editor-core'
import type { SceneDefinition } from '@ancadeba/schemas'
import { type RuleFormControls, translationChoices } from './ruleFormControls.js'

export function sceneOverlayForm(root: HTMLElement, controls: RuleFormControls) {
  const { t, markEdited: edit } = controls
  let scene: SceneDefinition | undefined
  let view: ProjectView | undefined
  let overlay: SceneDefinition['overlay']

  function draw() {
    root.replaceChildren()
    root.hidden = scene?.type !== 'stand-alone'

    if (root.hidden) return
    root.append(
      controls.select(
        t('overlay.presentation'),
        overlay ? 'overlay' : 'screen',
        [
          ['screen', t('overlay.screen')],
          ['overlay', t('overlay.title')],
        ],
        (value) => {
          overlay = value === 'overlay' ? { tabs: [] } : undefined
          draw()
        },
      ),
    )

    if (!overlay || !scene || !view) return
    const tabs = overlay.tabs

    for (const [index, tab] of tabs.entries()) {
      const name = controls.input(t('overlay.tabLabel'), tab.label, (value) => {
        tab.label = value

        for (const option of root.querySelectorAll<HTMLOptionElement>('option'))
          if (option.value === tab.id) option.textContent = value || tab.id
      })

      const box = controls.group(tab.id, name)

      if (view.game?.languages)
        box.append(
          controls.translation(
            t('overlay.tabTranslation'),
            tab.labelKey ?? '',
            translationChoices(view),
            (key) => {
              tab.labelKey = key || undefined
            },
          ),
        )
      box.append(
        controls.button(t('overlay.removeTab'), () => {
          tabs.splice(index, 1)
          edit()
          draw()
        }),
      )
      root.append(box)
    }

    root.append(
      controls.button(t('overlay.addTab'), () => {
        let n = tabs.length + 1

        while (tabs.some((tab) => tab.id === 'tab-' + n)) n++
        tabs.push({ id: 'tab-' + n, label: t('overlay.newTab', { number: n }), components: [] })
        edit()
        draw()
      }),
    )

    if (!tabs.length) return
    const assignments = controls.group(t('overlay.components'))

    for (const component of scene.components) {
      const assigned = tabs.find((tab) => tab.components.includes(component.id))
      assignments.append(
        controls.select(
          component.id,
          assigned?.id ?? '',
          [['', t('overlay.shared')], ...tabs.map((tab) => [tab.id, tab.label || tab.id] as const)],
          (id) => {
            for (const tab of tabs)
              tab.components = tab.components.filter((value) => value !== component.id)
            tabs.find((tab) => tab.id === id)?.components.push(component.id)
          },
        ),
      )
    }

    root.append(assignments)
  }

  return {
    render(project: ProjectView | undefined, current: SceneDefinition, replace: boolean) {
      view = project
      scene = current

      if (replace) overlay = structuredClone(current.overlay)
      draw()
    },
    read: () => overlay,
    restore(saved: SceneDefinition['overlay']) {
      overlay = saved
      draw()
    },
  }
}
