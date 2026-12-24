import {
  bindingShows,
  observeText,
  resolveText,
  type TextComponentData,
  type TextResolution,
  selectedItemDetails,
  itemDetailsText,
} from '@ancadeba/game-runtime'
import type {
  ComponentRenderContext,
  IComponentRenderer,
  RenderedComponent,
} from './componentRendering.js'

/** Owns a text element and its optional binding subscription. */
export class TextComponentRenderer implements IComponentRenderer<TextComponentData> {
  render(component: TextComponentData, context: ComponentRenderContext): RenderedComponent {
    const element = context.document.createElement(
      component.presentation.variant === 'heading' ? 'h2' : 'div',
    )

    if (component.focusable) element.tabIndex = 0

    if (component.announce) element.setAttribute('aria-live', 'polite')

    element.className = `ancadeba-text ancadeba-text--${component.presentation.variant}`
    element.style.setProperty('--ge-component-text-align', component.presentation.align)

    let active = true
    let unsubscribe: (() => void) | undefined
    let unsubscribeSelection: (() => void) | undefined
    const cleanups: (() => void)[] = []
    let latest: TextResolution = { text: component.text, diagnostics: [] }
    const scene = context.scene
    const dialogue = scene?.type === 'game' ? scene.game.dialogue : undefined

    const quests =
      scene?.type === 'game'
        ? scene.game.quests
        : scene?.data.overlay && context.suspendedGame?.quests

    const journals =
      scene?.data.components.filter(
        (entry) => entry.type === 'quest-log' && entry.textTarget === component.id,
      ) ?? []

    const nearby = scene?.type === 'game' ? scene.game.nearby : undefined
    const trading = scene?.type === 'game' ? scene.game.trading : undefined
    const combat = scene?.type === 'game' ? scene.game.combat : undefined

    const encounter = scene?.data.components.find(
      (entry) => entry.type === 'combat' && entry.textTarget === component.id,
    )

    const progression =
      scene?.data.components.filter(
        (entry) => entry.type === 'character-progression' && entry.textTarget === component.id,
      ) ?? []

    const shop = scene?.data.components.find(
      (entry) => entry.type === 'shop' && entry.feedbackTarget === component.id,
    )

    const panel = scene?.data.components.find(
      (entry) => entry.type === 'nearby' && entry.descriptionTarget === component.id,
    )

    const inventoryPanels =
      scene?.data.components.filter(
        (entry) => entry.type === 'inventory' && entry.descriptionTarget === component.id,
      ) ?? []

    const rendered: RenderedComponent = {
      element,
      dispose() {
        if (!active) return
        active = false

        try {
          unsubscribe?.()
          unsubscribeSelection?.()

          for (const cleanup of cleanups.reverse()) cleanup()
        } finally {
          element.remove()
        }
      },
    }

    const updateText = ({ text, diagnostics }: TextResolution) => {
      if (!active) return
      latest = { text, diagnostics }
      const selected = panel && scene && nearby?.getSelection(scene, panel.id)
      const entry = selected && panel && scene && nearby?.getEntry(scene, panel.id, selected.entry)

      const preview = context.inventoryPreview?.current
      const previewPanel = inventoryPanels.find((entry) => entry.id === preview?.panel)

      const items = scene
        ? (previewPanel ? [previewPanel] : inventoryPanels).map((panel) =>
            itemDetailsText(selectedItemDetails(scene, panel.id, previewPanel && preview?.item)),
          )
        : []

      element.textContent = [
        text,
        entry?.label,
        entry?.description,
        panel && scene ? dialogue?.text(scene, panel.id) : '',
        ...journals.map((journal) => {
          const selected = scene && quests?.selected(scene, journal.id)

          return selected ? quests?.text(selected) : ''
        }),
        ...items,
        ...inventoryPanels.map((panel) =>
          scene?.type === 'game' ? scene.game.itemUse?.feedback(scene, panel.id) : '',
        ),
        shop && scene ? trading?.feedback(scene, shop.id) : '',
        encounter && scene ? combat?.text(scene, encounter.id) : '',
        ...progression.map((entry) =>
          entry.type === 'character-progression' && scene?.type === 'game'
            ? scene.game.leveling?.text(entry.profile)
            : '',
        ),
      ]
        .filter(Boolean)
        .join('\n\n')

      if (context.bindingMode === 'editor') {
        element.dataset.bindingStatus = diagnostics.length ? 'unresolved' : 'resolved'
        element.title = diagnostics
          .map(
            ({ alias, source, path, reason }) =>
              `${alias}: ${source ?? 'unknown source'} ${JSON.stringify(path ?? [])} (${reason})`,
          )
          .join('\n')
      }
    }

    try {
      // Only authored classes can be selected. A state value is never used as a URL or CSS.
      if (component.visibleWhen || component.classByState) {
        let applied: string | undefined

        const updateStyle = () => {
          element.hidden = !bindingShows(context.bindings, component.visibleWhen)
          const appearance = component.classByState

          if (!appearance) return
          const result = context.bindings?.read(appearance.binding)
          const key = result?.status === 'resolved' ? String(result.value) : undefined

          const next =
            key !== undefined && Object.hasOwn(appearance.classes, key)
              ? appearance.classes[key]
              : undefined

          if (applied && applied !== next) element.classList.remove(applied)

          if (next && !element.classList.contains(next)) {
            element.classList.add(next)
            applied = next
          } else if (applied !== next) applied = undefined
        }

        updateStyle()
        const stop = context.bindings?.subscribeChanges(updateStyle)

        if (stop) cleanups.push(stop)
      }

      const dialogueCleanup = dialogue?.subscribeChanges(() => updateText(latest))
      const questCleanup = quests?.subscribeChanges(() => updateText(latest))

      for (const cleanup of [dialogueCleanup, questCleanup]) if (cleanup) cleanups.push(cleanup)

      const leveling =
        scene?.type === 'game'
          ? scene.game.leveling?.subscribeChanges(() => updateText(latest))
          : undefined

      if (leveling) cleanups.push(leveling)

      if (component.bindings === undefined) updateText({ text: component.text, diagnostics: [] })
      else {
        const options = { mode: context.bindingMode ?? 'standalone' }

        if (context.bindings)
          unsubscribe = observeText(component, context.bindings, updateText, options)
        else updateText(resolveText(component, undefined, options))
      }

      if (panel) unsubscribeSelection = nearby?.subscribeChanges(() => updateText(latest))

      if (encounter) {
        const unsubscribe = combat?.subscribeChanges(() => updateText(latest))

        if (unsubscribe) cleanups.push(unsubscribe)
      }

      if (shop) {
        const unsubscribe = trading?.subscribeChanges(() => updateText(latest))

        if (unsubscribe) cleanups.push(unsubscribe)
      }

      if (inventoryPanels.length && scene?.type === 'game') {
        const preview = context.inventoryPreview?.subscribe(() => updateText(latest))

        if (preview) cleanups.push(preview)
        const itemUse = scene.game.itemUse?.subscribeChanges(() => updateText(latest))

        if (itemUse) cleanups.push(itemUse)
        const selection = scene.game.inventorySelection?.subscribe(() => updateText(latest))
        const inventory = scene.game.inventory?.subscribeChanges(() => updateText(latest))
        const bindings = context.bindings?.subscribeChanges(() => updateText(latest))

        for (const cleanup of [selection, inventory, bindings]) if (cleanup) cleanups.push(cleanup)
      }

      return rendered
    } catch (error) {
      rendered.dispose()
      throw error
    }
  }
}
