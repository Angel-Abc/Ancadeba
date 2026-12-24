import type { GameResourceService } from './gameResources.js'

/** One indexed, binary-safe, immutable snapshot. Never fall back to an origin URL. */
export class EmbeddedGameResources implements GameResourceService {
  private readonly files = new Map<string, string>()

  static async open(compressed: string, saveNamespace: string) {
    const bytes = decodeBytes(compressed)
    const contents = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))

    return new EmbeddedGameResources(await new Response(contents).text(), saveNamespace)
  }

  constructor(
    manifest: string,
    readonly saveNamespace: string,
  ) {
    const data: unknown = JSON.parse(manifest)

    if (
      !data ||
      typeof data !== 'object' ||
      !('version' in data) ||
      data.version !== 1 ||
      !('files' in data) ||
      !Array.isArray(data.files)
    )
      throw new Error('Invalid offline game manifest')

    for (const entry of data.files) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== 'string' ||
        typeof entry[1] !== 'string'
      )
        throw new Error('Invalid offline game entry')
      const [path, content] = entry

      if (this.files.has(path) || !safePath(path)) throw new Error('Invalid offline game path')
      this.files.set(path, content)
    }
  }

  async readBytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
    const encoded = this.files.get(path)

    if (encoded === undefined) throw new Error('Missing offline game resource: ' + path)

    return decodeBytes(encoded)
  }

  async readText(path: string) {
    return new TextDecoder().decode(await this.readBytes(path))
  }

  async fetchResource(relativePath: string) {
    const path = decodeURIComponent(relativePath.split(/[?#]/, 1)[0]!)

    return new Response(await this.readBytes(path))
  }
}

function decodeBytes(encoded: string) {
  const raw = atob(encoded)
  const bytes = new Uint8Array(raw.length)

  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)

  return bytes
}

function safePath(path: string) {
  return (
    !/[\\:]/.test(path) &&
    !path.includes('\0') &&
    path.split('/').every((part) => part && part !== '.' && part !== '..')
  )
}

/** Only parsed font faces can leave the viewport scope, on standalone player pages. */
export function exportedStyles(document: Document): string | undefined {
  const data = document.getElementById('ancadeba-styles')?.textContent

  if (!data) return
  const css: unknown = JSON.parse(data)

  if (typeof css !== 'string') throw new Error('Invalid exported stylesheet')

  if (!css.includes('@font-face')) return css
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  const fonts = document.createElement('style')
  document.head.append(fonts)
  const scoped: string[] = []

  for (const rule of Array.from(sheet.cssRules)) {
    if (rule instanceof CSSFontFaceRule)
      fonts.sheet!.insertRule(rule.cssText, fonts.sheet!.cssRules.length)
    else scoped.push(rule.cssText)
  }

  return scoped.join('\n')
}

export function offlineStorage(getStorage: () => Storage, warn: () => void) {
  try {
    const storage = getStorage()
    const key = 'ancadeba.probe.' + crypto.randomUUID()
    storage.setItem(key, '1')
    const ok = storage.getItem(key) === '1'
    storage.removeItem(key)

    if (ok) return storage
  } catch {
    // File URLs and private browsing may deny even the localStorage getter.
  }

  warn()
  const session = new Map<string, string>()

  return {
    sessionOnly: true,
    getItem: (key: string) => session.get(key) ?? null,
    setItem: (key: string, value: string) => {
      session.set(key, value)
    },
    removeItem: (key: string) => {
      session.delete(key)
    },
  }
}
