import { chromium, type Browser } from 'playwright-core'
import { unzipSync } from 'fflate'
import { extname } from 'node:path'
import { EditorApiError } from './editorApiError.js'
import { ready } from './previewDom.js'
import type { StartPreview } from './previewSchema.js'

const origin = 'https://ancadeba-preview.invalid'

const types = new Map(
  Object.entries({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
  }),
)

function filesForBrowser(bytes: Buffer) {
  let total = 0

  const files = unzipSync(bytes, {
    filter(entry) {
      total += entry.originalSize

      if (total > 128 * 1024 * 1024)
        throw new EditorApiError('preview_too_large', 'Expanded preview exceeds 128 MiB.')

      return true
    },
  })

  if (!files['index.html'] || !files['game/game.json'])
    throw new EditorApiError('invalid_export', 'Preview requires a playable game ZIP.')

  return files
}

export async function launchPlayer(
  bytes: Buffer,
  viewport: StartPreview['viewport'],
  touch = false,
  manual = false,
  offline = false,
) {
  // Single-file exports carry their own hash-based CSP for the inlined engine.
  const files: Record<string, Uint8Array> = offline
    ? { 'index.html': bytes }
    : filesForBrowser(bytes)

  let browser: Browser | undefined

  for (const channel of ['msedge', 'chrome', undefined]) {
    try {
      browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        ...(channel ? { channel } : {}),
      })
      break
    } catch {
      /* Try the next local installation. */
    }
  }

  if (!browser)
    throw new EditorApiError(
      'preview_browser_unavailable',
      'Install Edge, Chrome or Playwright Chromium on the adapter host and allow headless browser startup.',
    )

  try {
    const context = await browser.newContext({
      viewport: viewport ?? { width: 1366, height: 840 },
      hasTouch: touch,
      serviceWorkers: 'block',
      acceptDownloads: false,
    })

    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      const key = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))

      if (url.origin !== origin || !Object.hasOwn(files, key)) return route.abort()
      await route.fulfill({
        status: 200,
        body: Buffer.from(files[key]!),
        contentType: types.get(extname(key)) ?? 'application/octet-stream',
        headers: offline
          ? {}
          : {
              'Content-Security-Policy':
                "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; base-uri 'none'; form-action 'none'",
            },
      })
    })
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => {
      if (errors.length < 10) errors.push(error.message.slice(0, 250))
    })
    page.setDefaultTimeout(10000)
    await page.goto(origin + (manual ? '/?clock=manual' : '/'))
    await ready(page)

    return { page, browser, errors }
  } catch (error) {
    await browser.close()
    throw error
  }
}
