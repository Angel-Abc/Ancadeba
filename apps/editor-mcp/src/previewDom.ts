/// <reference lib="dom" />
import type { Page } from 'playwright-core'
import { createHash } from 'node:crypto'
import type { PreviewAssertion } from './previewSchema.js'

type Value = string | boolean | number

declare const __ancadebaPreview: {
  advance(ms: number, frameMs: number, hidden: boolean): void
  read(): {
    settled?: boolean
    timer?: {
      elapsedMs: number
      durationMs: number
      remainingMs: number
      nextAtMs?: number
      stepMode: boolean
      failed?: string
    }
    state: { path: string[]; value: Value }[]
    trace: { action: string; branch: number | null; rejectedCount: number; rejected: unknown[] }[]
    canSave: boolean
    canLoadAutosave: boolean
  }
  save(slot: string): boolean
  load(slot: string): boolean
}

export async function advanceTime(page: Page, ms: number, frameMs: number, hidden: boolean) {
  await page.evaluate(({ ms, frameMs, hidden }) => __ancadebaPreview.advance(ms, frameMs, hidden), {
    ms,
    frameMs,
    hidden,
  })
}

export async function ready(page: Page) {
  await page.waitForFunction(
    () =>
      typeof __ancadebaPreview !== 'undefined' &&
      !!document.querySelector('[data-scene-id]') &&
      !document.querySelector(
        '[data-scene-id] .ancadeba-graphic:not([hidden]):not([data-graphic-diagnostics])',
      ),
  )
}

export async function slotOperation(page: Page, method: 'save' | 'load', slot: string) {
  return page.evaluate(({ method, slot }) => __ancadebaPreview[method](slot), { method, slot })
}

// Executed inside the rendered player. A scrollable ancestor can reveal an offscreen control.
async function inspectDom() {
  // The probe drains pending messages synchronously. Inspect layout only after that barrier.
  const runtime = __ancadebaPreview.read()
  const root = document.querySelector<HTMLElement>('[data-scene-id]')

  if (!root) throw new Error('No active scene')
  const warnings: string[] = []

  const components = Array.from(
    root.querySelectorAll<HTMLElement>('[data-component-id]'),
    (node) => {
      const style = getComputedStyle(node)
      const box = node.getBoundingClientRect()

      const visible =
        box.width > 0 &&
        box.height > 0 &&
        node.checkVisibility({ opacityProperty: true, visibilityProperty: true })

      const id = node.dataset.componentId ?? ''
      const text = visible ? node.innerText.trim() : ''

      const enabled =
        visible && !node.matches(':disabled,[aria-disabled="true"]') && !node.closest('[inert]')

      let clipped = false

      if (visible) {
        if (/\b(?:undefined|NaN)\b|\[object Object\]|\{\{[^{}]+\}\}/.test(text))
          warnings.push(id + ': unresolved text')
        const hard = ['clip', 'hidden']

        if (
          (hard.includes(style.overflowY) && node.scrollHeight > node.clientHeight + 2) ||
          (hard.includes(style.overflowX) && node.scrollWidth > node.clientWidth + 2)
        )
          clipped = true

        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
          const boundary = parent.getBoundingClientRect()
          const outer = getComputedStyle(parent)

          if (
            (hard.includes(outer.overflowX) &&
              (box.left < boundary.left - 2 || box.right > boundary.right + 2)) ||
            (hard.includes(outer.overflowY) &&
              (box.top < boundary.top - 2 || box.bottom > boundary.bottom + 2))
          )
            clipped = true

          if (
            ['scroll', 'auto'].includes(outer.overflowY) ||
            ['scroll', 'auto'].includes(outer.overflowX)
          )
            break
        }

        if (clipped) warnings.push(id + ': clipped')
      }

      const img = node instanceof HTMLImageElement ? node : node.querySelector('img')

      const source =
        img?.currentSrc ||
        img?.src ||
        (node instanceof SVGImageElement ? node : node.querySelector('svg image'))?.getAttribute(
          'href',
        ) ||
        node.querySelector('svg image')?.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
        style.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/)?.[1]

      const image = false

      const reachable =
        enabled && !clipped && style.pointerEvents !== 'none' && !node.closest('[inert]')

      const slots = node.matches('.ancadeba-action-bar')
        ? Array.from(node.children, (cell, index) => {
            const button = cell.matches('button') ? cell : cell.querySelector('button')

            const shown = Boolean(
              visible &&
              button &&
              !button.hasAttribute('hidden') &&
              button.getClientRects().length &&
              button.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
            )

            const active = Boolean(
              shown &&
              enabled &&
              button &&
              !button.matches(':disabled,[aria-disabled="true"]') &&
              !button.closest('[inert]'),
            )

            return {
              slot: index + 1,
              empty: !button,
              text: button?.getAttribute('aria-label') ?? '',
              keys: button?.getAttribute('data-shortcut-codes')?.split(' ').filter(Boolean) ?? [],
              visible: shown,
              enabled: active,
              reachable: Boolean(
                active && reachable && button && getComputedStyle(button).pointerEvents !== 'none',
              ),
              reason: !button
                ? 'empty'
                : !shown
                  ? 'hidden'
                  : active
                    ? ''
                    : button.getAttribute('data-unavailable-reason') ||
                      button.getAttribute('title') ||
                      'disabled',
            }
          })
        : undefined

      return { id, text, visible, enabled, reachable, image, source, ...(slots && { slots }) }
    },
  )

  // A CSS URL alone does not establish that the referenced image can be decoded.
  const decoded = new Map<string, Promise<boolean>>()

  for (const component of components) {
    const source = component.source

    if (source && component.visible && !decoded.has(source)) {
      const image = new Image()
      image.src = source
      decoded.set(
        source,
        image.decode().then(
          () => image.naturalWidth > 0,
          () => false,
        ),
      )
    }
  }

  for (const component of components) {
    if (component.source && component.visible) {
      component.image = (await decoded.get(component.source)) ?? false

      if (!component.image) warnings.push(component.id + ': broken image')
    }
  }

  return { scene: root.dataset.sceneId ?? '', components, warnings, ...runtime }
}

export async function inspectPlayer(page: Page, artwork: ReadonlyMap<string, string>) {
  const data = await page.evaluate(inspectDom)

  const components = data.components.map(({ source, ...component }) => {
    if (!source || !component.image) return { ...component, artId: undefined }
    const fingerprint = createHash('sha256').update(source).digest('hex')

    return { ...component, artId: artwork.get(fingerprint) ?? fingerprint, fingerprint }
  })

  return { ...data, components }
}

export type Snapshot = Awaited<ReturnType<typeof inspectPlayer>>

export function changedValues(before: Snapshot, after: Snapshot) {
  const previous = new Map(before.state.map(({ path, value }) => [JSON.stringify(path), value]))
  const next = new Map(after.state.map(({ path, value }) => [JSON.stringify(path), value]))

  return [...new Set([...previous.keys(), ...next.keys()])]
    .filter((key) => previous.get(key) !== next.get(key))
    .map((key) => ({
      path: JSON.parse(key),
      before: previous.get(key) ?? null,
      after: next.get(key) ?? null,
    }))
}

export function mismatch(snapshot: Snapshot, expected: PreviewAssertion): string | undefined {
  const describe = (value: unknown) => String(JSON.stringify(value)).slice(0, 120)

  if (expected.scene !== undefined && snapshot.scene !== expected.scene)
    return 'expected scene ' + expected.scene + ', got ' + snapshot.scene

  if (expected.remainingMs !== undefined && expected.remainingMs !== snapshot.timer?.remainingMs)
    return (
      'expected remainingMs ' +
      expected.remainingMs +
      ', got ' +
      describe(snapshot.timer?.remainingMs ?? null)
    )

  if (expected.noWarnings && snapshot.warnings.length) return snapshot.warnings[0]

  for (const field of expected.state ?? []) {
    const value = snapshot.state.find(
      (x) => JSON.stringify(x.path) === JSON.stringify(field.path),
    )?.value

    if (value !== field.value)
      return (
        'state ' +
        field.path.join('.') +
        ' expected ' +
        describe(field.value) +
        ', got ' +
        describe(value)
      )
  }

  for (const test of expected.components ?? []) {
    const component = snapshot.components.find((c) => c.id === test.id)

    if (!component) return 'missing component ' + test.id
    const name = test.id + (test.slot ? ' slot ' + test.slot : '')
    const slot = component.slots?.find((s) => s.slot === test.slot)

    if (test.slot && !slot) return 'missing ' + name

    if (test.key !== undefined && !slot?.keys.includes(test.key))
      return name + ' expected key ' + test.key + ', got ' + describe(slot?.keys)

    for (const key of ['empty', 'reason'] as const)
      if (test[key] !== undefined && test[key] !== slot?.[key])
        return (
          name + ' expected ' + key + ' ' + describe(test[key]) + ', got ' + describe(slot?.[key])
        )
    const actual = slot ? { ...slot, image: false, artId: undefined } : component

    for (const key of ['text', 'visible', 'enabled', 'reachable', 'image', 'artId'] as const) {
      if (test[key] !== undefined && test[key] !== actual[key])
        return (
          name + '.' + key + ' expected ' + describe(test[key]) + ', got ' + describe(actual[key])
        )
    }

    if (test.contains && !actual.text.includes(test.contains))
      return name + ' missing ' + describe(test.contains) + ', got ' + describe(actual.text)

    if (test.excludes && actual.text.includes(test.excludes))
      return name + ' unexpectedly contains ' + describe(test.excludes)
  }
}
