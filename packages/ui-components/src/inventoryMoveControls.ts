import type { IGameInventory, InventoryItemSnapshot } from '@ancadeba/game-runtime'
import type { InventoryPlacement, RuntimeTranslator } from '@ancadeba/schemas'

export interface InventoryDestination {
  readonly label: string
  readonly placement: InventoryPlacement
  readonly remaining?: number
}

export function inventoryMoveControls(
  document: Document,
  inventory: IGameInventory,
  t: RuntimeTranslator,
  restoreFocus: (key: string) => void,
) {
  const element = document.createElement('div')
  element.className = 'ancadeba-inventory-controls'
  const quantityLabel = document.createElement('label')
  const quantityText = document.createElement('span')
  const quantity = document.createElement('input')
  quantity.type = 'number'
  quantity.min = '1'
  quantity.step = '1'
  quantityLabel.append(quantityText, quantity)
  const destinationLabel = document.createElement('label')
  destinationLabel.textContent = `${t('inventory.destination')} `
  const select = document.createElement('select')
  destinationLabel.append(select)
  const move = document.createElement('button')
  move.type = 'button'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.textContent = t('confirmation.cancel')
  const status = document.createElement('p')
  status.setAttribute('role', 'status')
  element.append(quantityLabel, destinationLabel, move, cancel, status)

  let item: string | undefined
  let stack: { key: string; label: string } | undefined
  let choices: readonly InventoryDestination[] = []
  let visibleStacks: ReadonlyMap<string, readonly InventoryItemSnapshot[]> = new Map()
  let feedback = ''
  const destinations = new Map<string, InventoryDestination>()

  function refresh() {
    const previous = select.value
    const amount = Number(quantity.value)
    const members = stack && visibleStacks.get(stack.key)
    const count = members?.filter((member) => !inventory.isReserved?.(member.id)).length ?? 0
    quantityLabel.hidden = cancel.hidden = !stack
    move.textContent = t(stack ? 'inventory.confirmMove' : 'inventory.move')
    const validAmount = Number.isSafeInteger(amount) && amount > 0
    destinations.clear()
    const capacityIssues = new Set<string>()
    const source = members?.[0] ?? (item && inventory.snapshot.find((entry) => entry.id === item))

    for (const choice of choices) {
      if (!source || (stack && (!validAmount || amount > count))) continue

      const issue = stack
        ? inventory.checkStackMove(stack.key, amount, choice.placement)
        : inventory.checkMove(source.id, choice.placement)

      if (!issue) destinations.set(JSON.stringify(choice.placement), choice)
      else if (
        choice.remaining !== undefined &&
        (stack ? amount : 1) > choice.remaining &&
        choice.placement.type === 'inside' &&
        choice.placement.container !== source.id &&
        !(
          source.placement.type === 'inside' &&
          source.placement.container === choice.placement.container
        )
      )
        capacityIssues.add(issue)
    }

    const placeholder = document.createElement('option')
    placeholder.value = ''
    placeholder.textContent = t(
      stack || item ? 'inventory.chooseDestination' : 'inventory.selectItem',
    )
    select.replaceChildren(placeholder)
    const names = new Map<string, number>()

    for (const { label } of destinations.values()) names.set(label, (names.get(label) ?? 0) + 1)

    for (const [key, { label, placement }] of destinations) {
      const option = document.createElement('option')
      option.value = key
      option.textContent =
        placement.type === 'inside' && names.get(label)! > 1
          ? `${label} (${placement.container})`
          : label
      select.append(option)
    }

    select.value = destinations.has(previous) ? previous : ''
    select.disabled = !destinations.size
    move.disabled = !select.value

    if (stack) {
      quantityText.textContent = t('inventory.quantity', { item: stack.label }) + ' '
      quantity.max = String(count)
      const availability = t('inventory.stackAvailable', { count })

      const issue = !validAmount
        ? t('inventory.invalidQuantity')
        : amount <= count && !destinations.size && !capacityIssues.size
          ? t('inventory.noStackDestination')
          : ''

      status.textContent = [availability, ...capacityIssues, issue].filter(Boolean).join(' ')
    } else status.textContent = [feedback, ...capacityIssues].filter(Boolean).join(' ')
    destinationLabel.hidden = move.hidden = !stack && !item
    element.hidden = !stack && !item && !status.textContent
  }

  const listeners = new AbortController()
  const options = { signal: listeners.signal }
  quantity.addEventListener('input', refresh, options)
  select.addEventListener(
    'change',
    () => {
      move.disabled = !destinations.has(select.value)
    },
    options,
  )
  cancel.addEventListener(
    'click',
    () => {
      if (!stack) return
      const { key } = stack
      stack = undefined
      feedback = ''
      refresh()
      restoreFocus(key)
    },
    options,
  )
  move.addEventListener(
    'click',
    () => {
      const destination = destinations.get(select.value)

      if (!destination || move.disabled) return
      const source = stack
      const key = source?.key ?? item

      if (!key) return
      const amount = Number(quantity.value)

      const result = source
        ? inventory.moveStack(key, amount, destination.placement)
        : inventory.move(key, destination.placement)

      if (result.status === 'rejected') {
        refresh()
        status.textContent = result.reason

        return
      }

      stack = undefined
      select.value = ''
      feedback = source
        ? t('inventory.stackMoved', {
            item: source.label,
            quantity: amount,
            destination: destination.label,
          })
        : t('inventory.moved', { destination: destination.label })
      refresh()
      restoreFocus(key)
    },
    options,
  )

  return {
    element,
    dispose: () => listeners.abort(),
    openStack(key: string, label: string) {
      if (!visibleStacks.has(key)) return
      stack = { key, label }
      feedback = ''
      quantity.value = '1'
      select.value = ''
      refresh()
      quantity.focus()
    },
    update(
      selected: string | undefined,
      nextChoices: readonly InventoryDestination[],
      stacks: ReadonlyMap<string, readonly InventoryItemSnapshot[]>,
    ) {
      const focused = document.activeElement
      const previousKey = stack?.key ?? item

      if (selected !== item) {
        stack = undefined
        feedback = ''
        select.value = ''
      }

      if (stack && !stacks.has(stack.key)) {
        stack = undefined
        feedback = t('inventory.stackAvailable', { count: 0 })
      }

      item = selected
      choices = nextChoices
      visibleStacks = stacks
      refresh()

      if (
        previousKey &&
        ((!stack && (focused === quantity || focused === cancel)) ||
          (move.hidden && (focused === move || focused === select)))
      )
        restoreFocus(previousKey)
    },
  }
}
