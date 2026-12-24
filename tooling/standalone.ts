import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { transform } from 'lightningcss'

const types = new Map(
  Object.entries({
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.avif': 'image/avif',
    '.ico': 'image/x-icon',
  }),
)

// Resolve only files that survived the normal project boundary and private-file filters.
export function packageStylesheet(
  root: string,
  path: string,
  files: ReadonlySet<string>,
  offline: boolean,
) {
  let changed = false

  const compiled = transform({
    filename: path,
    code: readFileSync(join(root, path)),
    visitor: {
      Rule(rule) {
        if (rule.type === 'import' && offline)
          throw new Error(
            'Offline CSS cannot import another stylesheet. Combine the styles before exporting.',
          )

        if (rule.type === 'font-face') changed = true
      },
      Url(url) {
        const value = url.url

        if (/^data:/i.test(value) || value.startsWith('#')) return

        if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(value)) {
          if (!offline) return
          throw new Error('Offline CSS requires project-relative files or data URLs')
        }

        const fragment = value.indexOf('#')
        const suffix = fragment < 0 ? '' : value.slice(fragment)
        const raw = decodeURIComponent(value.split(/[?#]/, 1)[0]!)
        const resource = posix.join(posix.dirname(path), raw)

        if (
          !raw ||
          raw.includes('\\') ||
          raw.includes(':') ||
          raw.startsWith('/') ||
          !files.has(resource)
        ) {
          if (!offline) return
          throw new Error('Missing or invalid offline CSS resource: ' + value)
        }

        changed = true
        const type = types.get(posix.extname(resource).toLowerCase()) ?? 'application/octet-stream'

        const target = offline
          ? 'data:' + type + ';base64,' + readFileSync(join(root, resource)).toString('base64')
          : './game/' + resource.split('/').map(encodeURIComponent).join('/')

        return { ...url, url: target + suffix }
      },
    },
  })

  return changed ? Buffer.from(compiled.code).toString('utf8') : undefined
}

// JSON lives in an inert data block. Escape the HTML parser's raw-text delimiter even in file names.
export function dataBlock(id: string, value: unknown) {
  return (
    '<script type="application/json" id="' +
    id +
    '">' +
    JSON.stringify(value).replaceAll('<', '\\u003c') +
    '</script>'
  )
}

export async function finishPlayer(
  staging: string,
  files: string[],
  stylesheet: string | undefined,
  offline: boolean,
) {
  const styles = stylesheet === undefined ? '' : dataBlock('ancadeba-styles', stylesheet)

  if (!offline) {
    if (styles) {
      const page = join(staging, 'index.html')
      const html = await readFile(page, 'utf8')
      await writeFile(
        page,
        html.replace('</body>', () => styles + '</body>'),
      )
    }

    return staging
  }

  const assets = join(staging, 'assets')
  const output = await readdir(assets)
  const script = output.filter((name) => name.endsWith('.js'))
  const css = output.filter((name) => name.endsWith('.css'))

  if (output.length !== 2 || script.length !== 1 || css.length !== 1)
    throw new Error('Offline build requires one engine script and one stylesheet')
  const engine = (await readFile(join(assets, script[0]!), 'utf8')).replace(/\r\n?/g, '\n')

  if (/<\/script\b|<!--/i.test(engine))
    throw new Error('Unexpected raw HTML delimiter in the player bundle')
  const digest = createHash('sha256').update(engine).digest('base64')
  const theme = await readFile(join(assets, css[0]!), 'base64')
  const entries: Array<[string, string]> = []

  for (const file of files.sort())
    entries.push([file, await readFile(join(staging, 'game', file), 'base64')])
  const compressed = gzipSync(JSON.stringify({ version: 1, files: entries })).toString('base64')

  const manifest =
    '<script type="application/octet-stream" data-encoding="gzip" id="ancadeba-game">' +
    compressed +
    '</script>'

  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline' data:; img-src blob: data:; font-src data:; media-src blob: data:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="icon" href="data:,"><title>Ancadeba</title>
<link rel="stylesheet" href="data:text/css;base64,${theme}">
</head><body><main id="app"></main>
${manifest}${styles}
<script type="module">${engine}</script>
</body></html>`

  const directory = join(staging, 'standalone')
  await mkdir(directory)
  await writeFile(join(directory, 'index.html'), html, { flag: 'wx' })

  return directory
}
