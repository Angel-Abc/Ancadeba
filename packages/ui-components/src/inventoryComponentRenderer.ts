import { CharacterViewRenderer } from './characterViewRenderer.js'
import {
  selectedItemDetails,
  shopUnitPrice,
  inventoryStacks,
  itemDetailsText,
  type InventoryComponentData,
  type InventoryItemSnapshot,
} from '@ancadeba/game-runtime'
import { inventoryColors, inventoryIcon } from '@ancadeba/schemas'
import { GraphicComponentRenderer, type RenderedGraphic } from './graphicComponentRenderer.js'
import { componentRuntimeText } from './runtimeText.js'
import { inventoryMoveControls, type InventoryDestination } from './inventoryMoveControls.js'
import { InventoryPreview } from './inventoryPreview.js'
import type {
  ComponentRenderContext,
  IComponentRenderer,
  RenderedComponent,
} from './componentRendering.js'

const appearance = { visible: true, colors: {}, slots: {} }

function appendGroup(parent: HTMLElement, heading: string): HTMLUListElement {
  const document = parent.ownerDocument
  const title = document.createElement('h4')
  title.textContent = heading
  const list = document.createElement('ul')
  parent.append(title, list)

  return list
}

export class InventoryComponentRenderer implements IComponentRenderer<InventoryComponentData> {
  constructor(private readonly graphics = new GraphicComponentRenderer()) {}

  render(component: InventoryComponentData, context: ComponentRenderContext): RenderedComponent {
    const t = componentRuntimeText(context)
    const { document, assets, inventory, inventoryDefinition: definition } = context
    const scene = context.scene
    const actionBar = scene?.type === 'game' ? scene.game.actionBar : undefined
    const selection = scene?.type === 'game' ? scene.game.inventorySelection : undefined
    const trading = scene?.type === 'game' ? scene.game.trading : undefined

    const sceneData =
      scene && (context.localization?.current.scenes.get(scene.data.id) ?? scene.data)

    const shop = sceneData?.components.find(
      (entry) =>
        entry.type === 'shop' &&
        [entry.playerInventory, entry.merchantInventory].includes(component.id),
    )

    const contextual = Boolean(
      selection ||
      (actionBar &&
        scene?.data.components.some(
          (entry) =>
            entry.type === 'action-bar' &&
            Object.values(entry.slots).some(
              ({ action }) =>
                action.type === 'inventory-action' && action.inventory === component.id,
            ),
        )),
    )

    const root = document.createElement('section')
    root.className = component.readOnly
      ? 'ancadeba-inventory ancadeba-inventory--read-only'
      : 'ancadeba-inventory'
    root.setAttribute('aria-label', component.label)
    const title = document.createElement('h2')
    title.textContent = component.label
    root.append(title)

    if (!inventory || !definition) {
      root.append(t('inventory.unavailable'))

      return { element: root, dispose: () => root.remove() }
    }

    const onlyOwner = component.owners.length === 1 ? component.owners[0] : undefined

    const simple =
      component.readOnly &&
      onlyOwner !== undefined &&
      !component.characterPreviews[onlyOwner] &&
      !Object.keys(definition.owners[onlyOwner]!.equipmentSlots).length

    if (simple) root.className += ' ancadeba-inventory--simple'

    const renderGraphic = (visual: string, alt = '', initial = appearance) =>
      this.graphics.render(
        {
          id: visual,
          type: 'graphic',
          placement: component.placement,
          visual,
          alt,
          fit: 'contain',
          appearance: initial,
        },
        { ...context, bindings: undefined },
      )

    const owners = document.createElement('div')
    owners.className = 'ancadeba-inventory-owners'
    root.append(owners)

    const icons = new Map<string, RenderedGraphic>()
    const previews = new Map<string, RenderedComponent>()

    for (const [id, preview] of Object.entries(component.characterPreviews)) {
      const graphic = new CharacterViewRenderer(this.graphics).render(
        {
          ...component,
          type: 'character-view',
          view: 'full-body',
          character: preview,
          label: definition.owners[id]!.label,
        },
        context,
      )

      graphic.element.classList.add('ancadeba-inventory-preview')
      previews.set(id, graphic)
    }

    let selected: string | undefined
    let selectionChoices: InventoryDestination[] = []
    const preview = context.inventoryPreview ?? new InventoryPreview()
    const listeners = new AbortController()
    let tileListeners = new AbortController()

    const inlineDetails =
      !component.descriptionTarget &&
      !scene?.data.components.some(
        (entry) => entry.type === 'item-details' && entry.inventory === component.id,
      )
        ? document.createElement('p')
        : undefined

    if (inlineDetails) {
      inlineDetails.className = 'ancadeba-inventory-details'
      root.append(inlineDetails)
    }

    const selectItem = (item?: string) => {
      if (contextual && scene) {
        if (selection) selection.select(scene, component.id, item)
        else actionBar?.selectInventoryItem(scene, component.id, item)
      } else selected = item
      syncSelection(selectionChoices)
    }

    const clearSelection = document.createElement('button')
    clearSelection.type = 'button'
    clearSelection.textContent = t('inventory.clear')
    clearSelection.addEventListener('click', () => selectItem(), { signal: listeners.signal })

    const buttons = new Map<string, HTMLButtonElement>()
    const expandedStacks = new Set<string>()
    const stackButtons = new Map<string, HTMLButtonElement>()
    const memberStack = new Map<string, HTMLButtonElement>()
    const visibleStacks = new Map<string, readonly InventoryItemSnapshot[]>()

    const controls = component.readOnly
      ? undefined
      : inventoryMoveControls(document, inventory, t, (key) => {
          const first = visibleStacks.get(key)?.[0]

          const target =
            stackButtons.get(key) ?? buttons.get(first?.id ?? key) ?? memberStack.get(key)

          if (target) target.focus()
          else context.onActionBarFocusLost?.()
        })

    const split = document.createElement('button')
    split.type = 'button'
    split.textContent = t('inventory.moveQuantity')
    split.addEventListener(
      'click',
      () => {
        const key = split.dataset.moveStack
        const first = key && visibleStacks.get(key)?.[0]

        if (key && first && selected && memberStack.get(selected)?.dataset.stackKey === key)
          controls?.openStack(key, definition.itemTypes[first.itemType]!.label)
      },
      { signal: listeners.signal },
    )
    const inspect = document.createElement('button')
    inspect.type = 'button'
    inspect.textContent = t('inventory.inspect')

    const selectedType = (id: string | undefined) => {
      const item = id && inventory.snapshot.find((entry) => entry.id === id)

      return item ? definition.itemTypes[item.itemType] : undefined
    }

    inspect.addEventListener(
      'click',
      () => {
        const inspection = selectedType(selected)?.inspection

        if (selected && inspection && inspection.inline !== false)
          context.actions?.request(inspection.action, selected)
      },
      { signal: listeners.signal },
    )
    const inspectionResult = document.createElement('p')
    inspectionResult.className = 'ancadeba-inventory-inspection'
    inspectionResult.setAttribute('role', 'status')
    const actions = document.createElement('div')
    actions.className = 'ancadeba-inventory-actions'
    actions.append(inspect)

    if (controls) actions.append(split)
    actions.append(clearSelection)
    root.append(actions, inspectionResult)

    if (controls) root.append(controls.element)

    const priceBadges = new Map<string, HTMLElement[]>()

    const appendPriceBadge = (row: HTMLElement, itemType: string) => {
      if (!shop) return
      const badge = document.createElement('span')
      badge.className = 'ancadeba-shop-price'
      const badges = priceBadges.get(itemType)

      if (badges) badges.push(badge)
      else priceBadges.set(itemType, [badge])
      row.append(badge)
    }

    const updatePrices = () => {
      if (shop?.type !== 'shop') return
      const operation = shop.playerInventory === component.id ? 'sell' : 'buy'

      for (const [itemType, badges] of priceBadges) {
        const price = trading && shopUnitPrice(shop, itemType, operation, context.bindings)

        const label =
          price?.amount === undefined
            ? shop.messages[price?.reason ?? 'unavailable']
            : `${price.amount} ${shop.currency}`

        for (const badge of badges) {
          badge.textContent = price?.amount === undefined ? '—' : label
          badge.title = label
          badge.setAttribute('aria-label', label)
        }
      }
    }

    const updateDetails = () => {
      const current = preview.current
      const id = current?.panel === component.id ? current.item : selected

      if (inlineDetails) {
        const text = id && scene && itemDetailsText(selectedItemDetails(scene, component.id, id))
        inlineDetails.textContent = text ?? ''
        inlineDetails.hidden = !text
      }

      const inspection = selectedType(id)?.inspection

      const binding =
        context.actions && inspection?.inline !== false ? inspection?.details : undefined

      const result = binding ? context.bindings?.read(binding) : undefined
      inspectionResult.textContent =
        result?.status === 'resolved' ? String(result.value) : (binding?.fallback ?? '')
      inspectionResult.hidden = !inspectionResult.textContent
    }

    const syncSelection = (choices: readonly InventoryDestination[]) => {
      if (contextual && scene)
        selected = selection
          ? selection.get(scene, component.id)?.item
          : actionBar?.getSelectedItem(scene, component.id)
      const focused = document.activeElement
      clearSelection.hidden = selected === undefined

      for (const [id, button] of buttons)
        button.setAttribute('aria-pressed', String(id === selected))

      const stack = selected ? memberStack.get(selected) : undefined

      for (const button of stackButtons.values())
        button.setAttribute('aria-pressed', String(stack === button))
      const key = stack?.dataset.stackKey
      split.hidden = !key

      if (key && stack) {
        split.dataset.moveStack = key
        split.setAttribute(
          'aria-label',
          t('inventory.moveStackLabel', { item: stack.getAttribute('aria-label') ?? '' }),
        )
      } else delete split.dataset.moveStack
      const type = selectedType(selected)
      inspect.hidden = !(context.actions && type?.inspection && type.inspection.inline !== false)

      if (selected && type && !inspect.hidden) {
        inspect.dataset.inspectItem = selected
        inspect.setAttribute('aria-label', t('inventory.inspectItem', { item: type.label }))
      } else delete inspect.dataset.inspectItem
      actions.hidden = !selected

      if (
        (focused === clearSelection && clearSelection.hidden) ||
        (focused === split && split.hidden) ||
        (focused === inspect && inspect.hidden)
      )
        context.onActionBarFocusLost?.()

      updateDetails()
      controls?.update(selected, choices, visibleStacks)
    }

    const update = () => {
      const snapshot = inventory.snapshot
      const children = new Map<string, InventoryItemSnapshot[]>()
      const roots = new Map<string, InventoryItemSnapshot[]>()

      for (const item of snapshot) {
        const { placement } = item
        const group = placement.type === 'inside' ? children : roots
        const key = placement.type === 'inside' ? placement.container : placement.owner
        const items = group.get(key)

        if (items) items.push(item)
        else group.set(key, [item])
      }

      const choices: InventoryDestination[] = []
      const visibleIcons = new Set<string>()
      const sections: HTMLElement[] = []

      const focused = owners.contains(document.activeElement) ? document.activeElement : undefined
      const focusedItem = focused?.getAttribute('data-item-id')
      const focusedStack = focused?.getAttribute('data-stack-key')

      tileListeners.abort()
      tileListeners = new AbortController()
      preview.clear(component.id)
      buttons.clear()
      memberStack.clear()
      stackButtons.clear()
      visibleStacks.clear()
      priceBadges.clear()

      const tile = (item: InventoryItemSnapshot, key: string, name: string, quantity = 1) => {
        const button = document.createElement('button')
        button.className = 'ancadeba-inventory-tile'
        button.type = 'button'
        const label = quantity > 1 ? t('inventory.stack', { item: name, quantity }) : name
        button.setAttribute('aria-label', label)
        const caption = document.createElement('span')
        caption.className = 'ancadeba-inventory-caption'
        caption.textContent = name
        button.append(caption)

        if (quantity > 1) {
          const count = document.createElement('span')
          count.className = 'ancadeba-inventory-count'
          count.textContent = String(quantity)
          count.setAttribute('aria-hidden', 'true')
          button.append(count)
        }

        const iconId = definition.itemTypes[item.itemType]!.icon
        const icon = iconId && inventoryIcon(assets, iconId)

        if (icon && iconId) {
          let graphic = icons.get(key)

          if (!graphic) {
            graphic = renderGraphic(iconId, '', {
              ...appearance,
              colors: inventoryColors(item.colors, icon),
            })
            graphic.element.classList.add('ancadeba-inventory-icon')
            icons.set(key, graphic)
          }

          visibleIcons.add(key)
          button.prepend(graphic.element)
        }

        return button
      }

      const itemRow = (
        item: InventoryItemSnapshot,
        path: string,
        memberLabel?: string,
      ): HTMLLIElement => {
        const type = definition.itemTypes[item.itemType]!
        const contents = children.get(item.id)
        const used = contents?.length ?? 0

        const name =
          type.capacity === undefined
            ? (memberLabel ?? type.label)
            : t('inventory.containerUsage', {
                container: type.label,
                used,
                capacity: type.capacity,
              })

        const row = document.createElement('li')
        const button = tile(item, item.id, name)
        button.dataset.itemId = item.id
        const { signal } = tileListeners
        button.addEventListener('click', () => selectItem(item.id), { signal })
        preview.bind(button, component.id, () => item.id, signal)
        buttons.set(item.id, button)
        row.append(button)

        appendPriceBadge(row, item.itemType)

        if (type.container)
          choices.push({
            label: t('inventory.inside', { container: `${path} / ${type.label}` }),
            placement: { type: 'inside', container: item.id },
            ...(type.capacity !== undefined && { remaining: type.capacity - used }),
          })

        if (contents?.length) {
          const list = document.createElement('ul')
          list.setAttribute('aria-label', t('inventory.inside', { container: type.label }))

          appendItems(list, contents, `${path} / ${type.label}`)
          row.append(list)
        }

        return row
      }

      const appendItems = (
        list: HTMLElement,
        items: readonly InventoryItemSnapshot[],
        path: string,
      ) => {
        for (const [key, members] of inventoryStacks(items, definition.itemTypes)) {
          const first = members[0]!

          if (controls && key !== first.id) visibleStacks.set(key, members)

          if (members.length === 1) {
            list.append(itemRow(first, path))
            continue
          }

          const type = definition.itemTypes[first.itemType]!
          const label = t('inventory.stack', { item: type.label, quantity: members.length })
          const row = document.createElement('li')
          list.append(row)

          const toggle = tile(first, key, type.label, members.length)
          const expanded = expandedStacks.has(key)
          toggle.dataset.stackKey = key
          toggle.setAttribute('aria-expanded', String(expanded))

          const representative = () =>
            selected && memberStack.get(selected) === toggle ? selected : first.id

          const { signal } = tileListeners
          preview.bind(toggle, component.id, representative, signal)
          toggle.addEventListener(
            'click',
            () => {
              selectItem(representative())

              if (expanded) expandedStacks.delete(key)
              else expandedStacks.add(key)
              update()
            },
            { signal },
          )
          stackButtons.set(key, toggle)

          for (const member of members) memberStack.set(member.id, toggle)
          row.append(toggle)
          appendPriceBadge(row, first.itemType)

          if (expanded) {
            const contents = document.createElement('ul')
            contents.setAttribute('aria-label', label)
            members.forEach((member, index) =>
              contents.append(
                itemRow(
                  member,
                  path,
                  t('inventory.stackMember', { item: type.label, number: index + 1 }),
                ),
              ),
            )
            row.append(contents)
          }
        }
      }

      for (const ownerId of component.owners) {
        const owner = definition.owners[ownerId]!
        const ownerItems = roots.get(ownerId) ?? []
        const equipmentSlots = Object.entries(owner.equipmentSlots)
        const preview = previews.get(ownerId)
        const equipped = new Map<string, InventoryItemSnapshot>()

        for (const item of ownerItems) {
          if (item.placement.type === 'equipped') equipped.set(item.placement.slot, item)
        }

        const section = document.createElement('section')
        section.dataset.inventoryOwner = ownerId
        section.setAttribute('aria-label', owner.label)

        if (!simple) {
          const heading = document.createElement('h3')
          heading.textContent = owner.label
          section.append(heading)
        }

        choices.push({
          label: t('inventory.carriedBy', { owner: owner.label }),
          placement: { type: 'carried', owner: ownerId },
        })

        if (preview) section.append(preview.element)

        const carried = simple
          ? document.createElement('ul')
          : appendGroup(section, t('inventory.carried'))

        carried.className = 'ancadeba-inventory-items'

        appendItems(
          carried,
          ownerItems.filter((item) => item.placement.type === 'carried'),
          owner.label,
        )

        if (!carried.firstChild) {
          const empty = document.createElement(simple ? 'p' : 'li')
          empty.textContent = t('inventory.empty')

          if (simple) {
            empty.className = 'ancadeba-inventory-empty'
            section.append(empty)
          } else carried.append(empty)
        } else if (simple) {
          carried.setAttribute('role', 'list')
          section.append(carried)
        }

        if (equipmentSlots.length) {
          const worn = appendGroup(section, t('inventory.worn'))

          for (const [slot, name] of equipmentSlots) {
            const slotLabel = document.createElement('span')
            slotLabel.className = 'ancadeba-inventory-slot-label'
            const item = equipped.get(slot)
            const row = item ? itemRow(item, owner.label) : document.createElement('li')
            slotLabel.textContent = item ? `${name}: ` : t('inventory.emptySlot', { slot: name })
            row.prepend(slotLabel)
            worn.append(row)
            choices.push({
              label: `${owner.label} / ${name}`,
              placement: { type: 'equipped', owner: ownerId, slot },
            })
          }
        }

        sections.push(section)
      }

      for (const [id, icon] of icons) {
        if (visibleIcons.has(id)) continue
        icon.dispose()
        icons.delete(id)
      }

      owners.replaceChildren(...sections)

      for (const key of expandedStacks) {
        if (!stackButtons.has(key)) expandedStacks.delete(key)
      }

      updatePrices()
      selectionChoices = choices

      if (selected !== undefined && !buttons.has(selected) && !memberStack.has(selected))
        selected = undefined
      syncSelection(choices)

      const restore = focusedItem
        ? (buttons.get(focusedItem) ?? memberStack.get(focusedItem))
        : focusedStack && stackButtons.get(focusedStack)

      if (restore) restore.focus()
      else if (focused?.tagName === 'BUTTON') context.onActionBarFocusLost?.()
    }

    update()
    const unsubscribe = inventory.subscribeChanges(update)

    const unsubscribeContext = contextual
      ? (selection?.subscribe(() => syncSelection(selectionChoices)) ??
        actionBar?.subscribeChanges(() => syncSelection(selectionChoices)))
      : undefined

    const unsubscribePreview = preview.subscribe(updateDetails)

    const unsubscribeBindings = context.bindings?.subscribeChanges(() => {
      updatePrices()
      updateDetails()
    })

    const unsubscribeUse =
      inlineDetails && scene?.type === 'game'
        ? scene.game.itemUse?.subscribeChanges(updateDetails)
        : undefined

    return {
      element: root,
      dispose() {
        unsubscribe()
        unsubscribeContext?.()
        unsubscribeUse?.()
        unsubscribePreview()
        unsubscribeBindings?.()
        listeners.abort()
        tileListeners.abort()
        preview.clear(component.id)
        controls?.dispose()

        for (const graphic of [...icons.values(), ...previews.values()]) graphic.dispose()
        root.remove()
      },
    }
  }
}
