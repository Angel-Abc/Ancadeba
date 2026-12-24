/// <reference lib="dom" />
import { describe, expect, it, vi } from 'vite-plus/test'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EmbeddedGameResources, offlineStorage } from '../apps/engine/src/offlineGame.js'
import { dataBlock, packageStylesheet } from '../tooling/standalone.js'
import { EditorExportController } from '../apps/editor-ui/src/exportController.js'

describe('offline players', () => {
  it('decodes literal project keys and encoded resource URLs without changing fetch', async () => {
    const before = globalThis.fetch

    const source = new EmbeddedGameResources(
      JSON.stringify({
        version: 1,
        files: [
          ['a #1.bin', 'AP8='],
          ['text/100%.txt', 'SGk='],
          ['empty', ''],
        ],
      }),
      'file',
    )

    const data = await source.readBytes('a #1.bin')
    data[0] = 6
    expect(await source.readBytes('a #1.bin')).toEqual(new Uint8Array([0, 255]))
    expect(await source.readText('text/100%.txt')).toBe('Hi')
    expect(await source.readText('empty')).toBe('')
    expect(
      new Uint8Array(await (await source.fetchResource('a%20%231.bin')).arrayBuffer()),
    ).toEqual(new Uint8Array([0, 255]))
    await expect(source.fetchResource('%2e%2e/a')).rejects.toThrow()
    await expect(source.readBytes('absent')).rejects.toThrow()
    expect(globalThis.fetch).toBe(before)
  })
  it('rejects invalid manifest keys and ambiguous versions', () => {
    for (const files of [
      [['../escape', '']],
      [['/root', '']],
      [['c:/absolute', '']],
      [
        ['a', ''],
        ['a', ''],
      ],
      [['a', 1]],
    ])
      expect(() => new EmbeddedGameResources(JSON.stringify({ version: 1, files }), '/')).toThrow()
    expect(() => new EmbeddedGameResources('{"version":2,"files":[]}', '/')).toThrow()
  })
  it('makes session-only saves explicit when storage is denied', () => {
    const warn = vi.fn()

    const storage = offlineStorage(() => {
      throw new Error('private browsing')
    }, warn)

    expect(warn).toHaveBeenCalledOnce()
    storage.setItem('save', 'journey')
    expect(storage.getItem('save')).toBe('journey')
    storage.removeItem('save')
    expect(storage.getItem('save')).toBeNull()
  })
  it('keeps raw HTML delimiters out of JSON data blocks', () => {
    const payload = '</sCript><script>window.injected=true</script>\u2028'
    const html = dataBlock('style', payload)
    expect(html.match(/<script/gi)).toHaveLength(1)
    expect(JSON.parse(html.slice(html.indexOf('>') + 1, html.lastIndexOf('<')))).toBe(payload)
  })
  it('uses only copied CSS assets, preserves fragments and rejects imports or network dependencies', async () => {
    const root = await mkdtemp(join(tmpdir(), 'offline-style-'))

    try {
      await mkdir(join(root, 'styles'))
      const path = 'styles/theme.css'
      const files = new Set([path, 'local face.woff2', 'local art.svg'])
      await writeFile(join(root, 'local face.woff2'), new Uint8Array([0, 255]))
      await writeFile(join(root, 'local art.svg'), '<svg/>')
      await writeFile(
        join(root, path),
        '@font-face {font-family: Demo; src: url("../local%20face.woff2")} .image {background-image: url("../local art.svg#flower")}',
      )
      const css = packageStylesheet(root, path, files, true)
      expect(css).toContain('data:font/woff2;base64,AP8=')
      expect(css).toContain('data:image/svg+xml;base64,PHN2Zy8+#flower')
      expect(packageStylesheet(root, path, files, false)).toContain('./game/local%20art.svg#flower')

      for (const text of [
        '@import "remote.css";',
        '.x{background:url(https://example.invalid/x)}',
        '.x{background:url(../../secret)}',
        '.x{background:url(../.env)}',
      ]) {
        await writeFile(join(root, path), text)
        expect(() => packageStylesheet(root, path, files, true)).toThrow()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('requests HTML from the visual editor and accepts only the expected type', async () => {
    const download = vi.fn(),
      status = vi.fn()

    const editor = new EditorExportController(
      async (_url, init) => {
        expect(init?.body).toBe(JSON.stringify({ path: 'test', format: 'html' }))

        return new Response('game', {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Disposition': 'attachment; filename="test.html"',
          },
        })
      },
      download,
      status,
    )

    await editor.export('test', 'html')
    expect(download).toHaveBeenCalledWith(expect.any(Blob), 'test.html')
    expect(status).toHaveBeenLastCalledWith('ready', 'test.html')
    const invalid = new EditorExportController(async () => new Response('wrong'), download, status)
    await invalid.export('test', 'html')
    expect(download).toHaveBeenCalledOnce()
    expect(status).toHaveBeenLastCalledWith('error', expect.any(String))
  })
})
