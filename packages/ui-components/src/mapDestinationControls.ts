import type { IGameMapMovement, MapDistanceMap, SceneInstance } from '@ancadeba/game-runtime'
import {
  mapDirections,
  type MapDefinition,
  type MapPosition,
  type RuntimeTranslator,
} from '@ancadeba/schemas'

const cursorOffsets = new Map<string, MapPosition>([
  ['ArrowUp', mapDirections.north],
  ['ArrowRight', mapDirections.east],
  ['ArrowDown', mapDirections.south],
  ['ArrowLeft', mapDirections.west],
])

export function mapDestinationControls(
  root: HTMLElement,
  grid: HTMLElement,
  cells: readonly { element: HTMLElement }[],
  map: MapDefinition,
  scene: SceneInstance,
  view: string,
  movement: IGameMapMovement,
  center: (tile: MapPosition) => void,
  t: RuntimeTranslator,
) {
  const document = root.ownerDocument
  const bar = document.createElement('div')
  bar.className = 'ancadeba-map-destinations'
  const listeners = new AbortController()

  const button = (label: string, action: () => void) => {
    const element = document.createElement('button')
    element.type = 'button'
    element.textContent = label
    element.addEventListener('click', action, { signal: listeners.signal })
    bar.append(element)

    return element
  }

  let selected: MapPosition | undefined
  let origin = movement.getPosition(scene, view)
  let lastGoal: Readonly<MapPosition> | undefined
  let wasFollowing = false
  let preview: { selected: MapPosition; distances: MapDistanceMap } | undefined
  let marked: HTMLElement[] = []

  const choose = button(t('map.chooseDestination'), () => {
    const position = movement.getPosition(scene, view)

    if (position) select(position)
  })

  const confirm = button(t('map.walkHere'), () => {
    if (selected && movement.walkTo(scene, view, selected)) {
      selected = undefined
      update()
      root.focus()
    }
  })

  const cancel = button(t('confirmation.cancel'), () => {
    selected = undefined
    status.textContent = ''
    update()
    root.focus()
  })

  const stop = button(t('map.stopWalking'), () => {
    movement.stopWalking(scene, view)
    root.focus()
  })

  const status = document.createElement('span')
  status.setAttribute('role', 'status')
  bar.append(status)
  root.append(bar)

  function select(tile: MapPosition) {
    if (movement.isMoving(scene, view) || movement.leashTarget(scene, view)) return
    selected = tile
    update()
    root.focus()
  }

  function mark(tile: MapPosition, kind: string) {
    const element = cells[tile.y * map.width + tile.x]!.element
    element.dataset.route = kind
    marked.push(element)
  }

  function update() {
    const position = movement.getPosition(scene, view)

    if (!position) return
    const goal = movement.walkingTo(scene, view)
    const moving = movement.isMoving(scene, view)
    const leader = movement.leashTarget(scene, view)
    const moved = position !== origin

    if (moved || moving || leader) selected = undefined
    origin = position
    const distances = selected && movement.distanceMap(scene, view)

    // A hidden patrol may notify movement without changing anything in the preview.
    if (preview && preview.selected === selected && preview.distances === distances) return

    if (goal && goal === lastGoal) return

    if (preview && !selected) center(position)
    preview = selected && distances && { selected, distances }

    for (const element of marked) delete element.dataset.route
    marked = []

    if (selected) root.dataset.choosingDestination = 'true'
    else delete root.dataset.choosingDestination
    choose.hidden = Boolean(selected || goal)
    choose.disabled = moving || Boolean(leader)
    confirm.hidden = cancel.hidden = !selected
    confirm.disabled = true
    stop.hidden = !goal

    if (leader) {
      const appearance =
        scene.type === 'game' && scene.game.mapObjects?.getAppearance(scene, view, leader.id)

      status.textContent = t('map.following', {
        leader: appearance ? appearance.label : leader.label,
      })
    } else if (selected) {
      const distance = distances?.distanceTo(selected)
      const route = distances?.routeTo(selected)

      if (route) for (const tile of route) mark(tile, 'step')
      mark(selected, 'destination')
      confirm.disabled = !distance?.steps
      const values = { x: selected.x, y: selected.y }
      status.textContent = distance?.steps
        ? t(distance.steps === 1 ? 'map.previewStep' : 'map.previewSteps', {
            ...values,
            steps: distance.steps,
            seconds: distance.timeMs / 1000,
          })
        : t(distance ? 'map.selectTile' : 'map.noRoute', values)
      center(selected)
    } else if (goal) {
      mark(goal, 'destination')
      status.textContent = t('map.walking', { x: goal.x, y: goal.y })
    } else if (lastGoal) {
      status.textContent = t(
        position.x === lastGoal.x && position.y === lastGoal.y ? 'map.arrived' : 'map.stopped',
        { x: position.x, y: position.y },
      )
    } else if (moving || moved || wasFollowing) status.textContent = ''
    wasFollowing = Boolean(leader)
    lastGoal = goal
  }

  const clickTile = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return
    const tile = event.target.closest<HTMLElement>('[data-destination-tile]')

    if (!tile) return
    const index = Number(tile.dataset.destinationTile)
    select({ x: index % map.width, y: Math.floor(index / map.width) })
  }

  const keydown = (event: KeyboardEvent) => {
    if (
      !selected ||
      event.target !== root ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.isComposing
    )
      return
    const delta = cursorOffsets.get(event.key)

    if (delta) {
      select({
        x: Math.max(0, Math.min(map.width - 1, selected.x + delta.x)),
        y: Math.max(0, Math.min(map.height - 1, selected.y + delta.y)),
      })
    } else if (event.key === 'Enter' && !event.repeat) {
      if (!confirm.disabled) confirm.click()
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  grid.addEventListener('click', clickTile)
  root.addEventListener('keydown', keydown)
  const unsubscribe = movement.subscribeChanges(update)
  update()

  return () => {
    listeners.abort()
    unsubscribe()
    grid.removeEventListener('click', clickTile)
    root.removeEventListener('keydown', keydown)
    delete root.dataset.choosingDestination
    bar.remove()
  }
}
