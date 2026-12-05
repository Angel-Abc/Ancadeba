import {
  InputController,
  type EngineMessages,
  type InputData,
  type MapDirection,
  type SceneKeyBindings,
} from '@ancadeba/game-runtime'
import { activeSceneKeys, defaultSceneKeys } from '@ancadeba/schemas'
import { MessageBus, ScheduledMessageBus } from '@ancadeba/utilities'
import type { RenderedComponent } from './componentRendering.js'
import { bindKeyboardInput, type KeyboardInputSink } from './keyboardInput.js'
import { createBrowserTiming } from './browserTiming.js'

const directions = new Map<string, MapDirection>([
  ['map.north', 'north'],
  ['map.east', 'east'],
  ['map.south', 'south'],
  ['map.west', 'west'],
])

export function bindSceneInput(
  input: KeyboardInputSink | undefined,
  maps: readonly RenderedComponent[],
  surface: HTMLElement,
  toggleMenu?: () => void,
  overrides?: InputData['sceneKeys'],
  shortcuts: ReadonlyMap<string, () => void> = new Map(),
) {
  const document = surface.ownerDocument

  if (!maps.length && !toggleMenu && !shortcuts.size) return

  const controls = activeSceneKeys(overrides, maps.length > 0, Boolean(toggleMenu))
  const keyboard = new Map<string, string>(controls)
  const preferred = new Set<string>()

  for (const [code, control] of controls)
    if (code !== defaultSceneKeys[control]) preferred.add(code)

  for (const code of shortcuts.keys()) {
    if (keyboard.has(code)) continue
    keyboard.set(code, 'open-menu.' + code)
    preferred.add(code)
  }

  const bindings: SceneKeyBindings = {
    keyboard,
    preferred,
    ...(keyboard.get('Escape') === 'menu.toggle' && { reserved: new Set(['Escape']) }),
    capture(id) {
      if (id === 'menu.toggle') return toggleMenu

      if (id.startsWith('open-menu.')) return shortcuts.get(id.slice('open-menu.'.length))
      const direction = directions.get(id)

      if (!direction) return
      const visible = maps.filter((map) => !map.element.closest('[hidden]'))

      const target =
        visible.find((map) => map.element.contains(document.activeElement)) ?? visible[0]

      if (target)
        return () => {
          if (!target.element.closest('[hidden]')) target.moveMap!(direction)
        }
    },
  }

  if (input?.bindSceneKeys) return input.bindSceneKeys(bindings)

  // A scene can also be mounted directly, without an engine session.
  if (!document.defaultView) return

  const messages = new ScheduledMessageBus(
    new MessageBus<EngineMessages>(),
    createBrowserTiming(document.defaultView).scheduler,
    (error) => {
      throw error
    },
  )

  const localInput = new InputController(undefined, messages)
  localInput.bindSceneKeys(bindings)
  const unbindKeyboard = bindKeyboardInput(surface, localInput)

  return () => {
    unbindKeyboard()
    localInput.dispose()
    messages.seal()
  }
}
