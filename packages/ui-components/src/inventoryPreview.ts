interface PreviewItem {
  readonly panel: string
  readonly item: string
  readonly button: HTMLElement
}

/** Transient display state shared by inventory tiles and details views in one scene. */
export class InventoryPreview {
  private hovered: PreviewItem | undefined
  private focused: PreviewItem | undefined
  private latest: 'hovered' | 'focused' = 'hovered'
  private readonly listeners = new Set<() => void>()

  get current() {
    return this[this.latest] ?? this.focused ?? this.hovered
  }

  bind(button: HTMLElement, panel: string, item: () => string, signal: AbortSignal) {
    const change = (source: 'hovered' | 'focused', active: boolean) => {
      const before = this.current

      if (active) {
        this.latest = source
        this[source] = { panel, item: item(), button }
      } else if (this[source]?.button === button) this[source] = undefined
      this.notify(before)
    }

    button.addEventListener('mouseenter', () => change('hovered', true), { signal })
    button.addEventListener('mouseleave', () => change('hovered', false), { signal })
    button.addEventListener('focus', () => change('focused', true), { signal })
    button.addEventListener('blur', () => change('focused', false), { signal })
  }

  clear(panel: string) {
    const before = this.current

    if (this.hovered?.panel === panel) this.hovered = undefined

    if (this.focused?.panel === panel) this.focused = undefined
    this.notify(before)
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)

    return () => this.listeners.delete(listener)
  }

  private notify(before: PreviewItem | undefined) {
    const after = this.current

    if (before?.panel === after?.panel && before?.item === after?.item) return

    for (const listener of this.listeners) listener()
  }
}
