import type { FormDraft } from './formRenderer.js'
import type { IGameLifecycle, SceneInstance } from '@ancadeba/game-runtime'
import { ComponentRenderer } from './componentRenderer.js'
import { ActionInfo } from './actionInfo.js'
import { InventoryPreview } from './inventoryPreview.js'
import { bindSceneInput } from './sceneInput.js'
import { bindQuestOutcomeChooser } from './questOutcomeChooser.js'
import { createSceneOverlay } from './sceneOverlay.js'
import { componentRuntimeText } from './runtimeText.js'
import type {
  ComponentRenderContext,
  ComponentRendererOptions,
  IComponentRenderer,
  RenderedComponent,
} from './componentRendering.js'

export interface SceneRendererOptions extends ComponentRendererOptions {
  readonly onActionBarFocusLost?: () => void
  readonly keyboardSurface?: HTMLElement
  readonly menuShortcutFor?: (scene: SceneInstance, targetMenu?: string) => (() => void) | undefined
}

/** Renders only the active scene. Geometry comes from data; appearance comes from CSS. */
export class SceneRenderer {
  private readonly formDrafts = new WeakMap<SceneInstance, Map<string, FormDraft>>()
  private scene: RenderedComponent | undefined
  private backdrop: { scene: SceneInstance; element: HTMLElement } | undefined
  private readonly bookmarks = new WeakMap<object, Map<string, string>>()
  private readonly readerPositions = new WeakMap<object, Map<string, number>>()
  private unsubscribe: (() => void) | undefined
  private unsubscribeLanguage: (() => void) | undefined
  private disposed = false

  constructor(
    private readonly target: HTMLElement,
    private readonly lifecycle: IGameLifecycle,
    private readonly options: SceneRendererOptions = {},
    private readonly components: IComponentRenderer = new ComponentRenderer(),
  ) {
    try {
      this.render(lifecycle.activeScene)
      this.unsubscribe = lifecycle.subscribeSceneChanges(({ current }) => this.render(current))
      this.unsubscribeLanguage = options.localization?.subscribe(() =>
        this.render(lifecycle.activeScene, true),
      )
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.unsubscribeLanguage?.()
    this.unsubscribeLanguage = undefined
    const scene = this.scene
    this.scene = undefined
    scene?.dispose()
    this.backdrop = undefined
  }

  private render(scene: SceneInstance | undefined, refresh = false): void {
    if (this.disposed) return
    const focused = this.target.ownerDocument.activeElement

    const focusedButton =
      focused && this.scene?.element.contains(focused) && focused.tagName === 'BUTTON'

    // SAFETY: this renderer creates only HTML elements inside its owned scene.
    const focusedId =
      focused && this.scene?.element.contains(focused)
        ? (focused as HTMLElement).dataset.componentId
        : undefined

    const suspended = this.lifecycle.suspendedScene

    if (this.backdrop?.scene !== suspended) this.backdrop = undefined

    if (
      suspended &&
      !this.backdrop &&
      this.scene?.element.dataset.sceneId === suspended.data.id &&
      [...(this.lifecycle.currentGame?.data.scenes.values() ?? [])].some((entry) => entry.overlay)
    ) {
      // A visual snapshot has no game listeners or keyboard bindings.
      // SAFETY: cloning the rendered HTML scene preserves its HTML element type.
      const element = this.scene.element.cloneNode(true) as HTMLElement
      element.inert = true
      element.setAttribute('aria-hidden', 'true')
      this.backdrop = { scene: suspended, element }
    }

    const next = scene ? this.createScene(scene) : undefined
    const previous = this.scene
    this.scene = undefined

    try {
      previous?.dispose()

      if (next) {
        this.target.append(next.element)
        // Previous scene bindings have now been released, including on entry to a scene without shortcuts.
        next.refreshShortcutBadges()
      }

      this.scene = next

      const select =
        focusedId && (!next?.overlay || refresh)
          ? next?.element.querySelector<HTMLElement>(`select[data-component-id="${focusedId}"]`)
          : undefined

      if (next?.overlay) {
        const focus = select ?? next.overlay.focusTarget

        if (this.backdrop) next.element.prepend(this.backdrop.element)
        focus.focus()

        return
      }

      select?.focus()

      const active = this.target.ownerDocument.activeElement

      if (
        next &&
        this.options.keyboardSurface &&
        (!active || active === this.target.ownerDocument.body)
      )
        this.options.keyboardSurface?.focus({ preventScroll: true })
      else if (
        focusedButton &&
        (!active || active === focused || active === this.target.ownerDocument.body)
      )
        this.options.onActionBarFocusLost?.()
    } catch (error) {
      next?.dispose()
      throw error
    }
  }

  private createScene(scene: SceneInstance) {
    const data = this.options.localization?.current.scenes.get(scene.data.id) ?? scene.data
    const document = this.target.ownerDocument
    const root = document.createElement('section')
    root.className = 'ancadeba-scene'
    root.dataset.sceneId = data.id
    root.setAttribute('aria-label', data.title)
    const { rows, columns } = data.screen.grid

    root.style.setProperty('--ge-scene-grid-rows', String(rows))
    root.style.setProperty('--ge-scene-grid-columns', String(columns))

    const components: RenderedComponent[] = []
    let unbindInput: (() => void) | undefined
    let unbindChooser: (() => void) | undefined
    let active = true

    const rendered: RenderedComponent = {
      element: root,
      dispose() {
        if (!active) return
        active = false
        unbindChooser?.()
        unbindInput?.()
        const errors: unknown[] = []

        try {
          for (const component of components.splice(0)) {
            try {
              component.dispose()
            } catch (error) {
              errors.push(error)
            }
          }
        } finally {
          root.remove()
        }

        if (errors.length) throw new AggregateError(errors, 'Scene component cleanup failed')
      },
    }

    let drafts = this.formDrafts.get(scene)

    if (!drafts && data.components.some(({ type }) => type === 'form')) {
      drafts = new Map()
      this.formDrafts.set(scene, drafts)
    }

    const suspended = this.lifecycle.suspendedScene

    const session = this.lifecycle.currentGame ?? this
    const readerPositions = this.readerPositions.get(session) ?? new Map<string, number>()
    this.readerPositions.set(session, readerPositions)

    const context: ComponentRenderContext = {
      ...this.options,
      document,
      scene,
      formDrafts: drafts,
      readerPositions,
      inventoryPreview: new InventoryPreview(),
      suspendedGame: suspended?.type === 'game' ? suspended.game : undefined,
      suspendedInventory: suspended?.type === 'game' ? suspended.game.inventory : undefined,
      suspendedBindings: suspended?.type === 'game' ? suspended.game.bindings : undefined,
      actionInfo: data.components.some((component) => component.type === 'action-info')
        ? new ActionInfo()
        : undefined,
      onActionBarFocusLost: this.options.onActionBarFocusLost,
      bindings:
        scene.type === 'game'
          ? scene.game.bindings
          : data.overlay && suspended?.type === 'game'
            ? suspended.game.bindings
            : undefined,
      actions: scene.type === 'game' ? scene.game.actions : undefined,
      inventory: scene.type === 'game' ? scene.game.inventory : undefined,
      inventoryDefinition: scene.type === 'game' ? scene.game.data.inventory : undefined,
    }

    try {
      let overlay: ReturnType<typeof createSceneOverlay> | undefined

      if (data.overlay) {
        const owner = this.lifecycle.currentGame ?? scene
        const bookmarks = this.bookmarks.get(owner) ?? new Map<string, string>()
        this.bookmarks.set(owner, bookmarks)
        overlay = createSceneOverlay(
          root,
          data,
          bookmarks.get(data.id),
          (id) => bookmarks.set(data.id, id),
          componentRuntimeText(context)('overlay.close'),
          suspended
            ? () => {
                if (this.options.onButtonActivate)
                  this.options.onButtonActivate({ type: 'resume-game' })
                else this.lifecycle.resumeGame?.()
              }
            : undefined,
        )
      }

      const shortcuts = new Map<string, () => void>()

      for (const component of data.components) {
        const rendered = this.components.render(component, context)
        components.push(rendered)
        const { element } = rendered
        element.classList.add('ancadeba-scene-item')

        for (const name of component.cssClasses ?? []) element.classList.add(name)

        if (component.type === 'background-image') {
          root.classList.add('ancadeba-scene--with-background')
          element.classList.add('ancadeba-scene-item--background')
        }

        element.dataset.componentId = component.id
        const { row, column, rowSpan, columnSpan } = component.placement
        element.style.setProperty('--ge-component-row', String(row))
        element.style.setProperty('--ge-component-column', String(column))
        element.style.setProperty('--ge-component-row-span', String(rowSpan))
        element.style.setProperty('--ge-component-column-span', String(columnSpan))
        const panel = overlay?.parents.get(component.id)
        const parent = panel ?? root
        parent.append(element)

        if (
          component.type === 'button' &&
          component.action?.type === 'open-menu' &&
          component.action.shortcut
        ) {
          const open = this.options.menuShortcutFor?.(scene, component.action.scene)

          if (open)
            shortcuts.set(component.action.shortcut, () => {
              if (active && !panel?.hidden && this.options.canOpenMenu?.()) open()
            })
        }
      }

      const maps = components.filter((component) => component.moveMap)
      unbindChooser = bindQuestOutcomeChooser(root, context)
      unbindInput = bindSceneInput(
        this.options.input,
        maps,
        this.options.keyboardSurface ?? this.target,
        this.options.menuShortcutFor?.(scene),
        (this.options.game ?? this.lifecycle.currentGame?.data)?.input?.sceneKeys,
        shortcuts,
      )

      return {
        element: overlay?.layer ?? root,
        overlay,
        refreshShortcutBadges() {
          for (const component of components) component.refreshShortcutBadges?.()
        },
        dispose() {
          try {
            rendered.dispose()
          } finally {
            overlay?.dispose()
          }
        },
      }
    } catch (error) {
      rendered.dispose()
      throw error
    }
  }
}
