import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { expect, it, onTestFinished } from 'vite-plus/test'
import { EditorApiClient } from '../apps/editor-mcp/src/editorApiClient.js'
import { PreviewSession } from '../apps/editor-mcp/src/previewSession.js'
import {
  runPreviewSchema,
  previewResultSchema,
  type RunPreview,
} from '../apps/editor-mcp/src/previewSchema.js'
import { FileWorkspace } from '../apps/editor-server/src/workspace.js'
import { WorkspaceGameExporter } from '../apps/editor-server/src/gameExports.js'
import { buildGame } from '../apps/editor-server/src/buildGame.js'
import { writeGameArchive } from '../apps/editor-server/src/gameArchive.js'
import { createEditorServer } from '../apps/editor-server/src/server.js'
import { EditorCoordinator } from '../apps/editor-server/src/editorCoordinator.js'
import { WorkspaceProjectRepository } from '../apps/editor-server/src/editorProjectRepository.js'
import { EditorProjectService } from '../apps/editor-server/src/editorProjectService.js'

const fixture = process.env.ANCADEBA_ORCHARD_TRACES

type Step = NonNullable<RunPreview['steps']>[number]

interface Move {
  scene: string
  key: number | string
  next: string
  turn: number
  won: number
  pins: number
  broth: number
  salt: number
  patch: number
  last: string
}

const press = (scene: string, key: string | number) => ({
  type: 'press' as const,
  scene,
  ...(typeof key === 'number' ? { id: 'actions', slot: key } : { id: key }),
})

function step({ scene, key, next, won, pins, broth, salt, patch, turn, last }: Move): Step {
  return {
    ...press(scene, key),
    expect: {
      scene: next,
      state: [
        { path: ['won'], value: won },
        { path: ['pins'], value: pins },
        { path: ['broth'], value: broth },
        { path: ['salt'], value: salt },
        { path: ['patch'], value: patch },
        ...(next.startsWith('fight') ? [{ path: ['turn'], value: turn }] : []),
      ],
      ...(scene.startsWith('fight') && next.startsWith('fight')
        ? { components: [{ id: 'last', contains: last.trim() }] }
        : {}),
    },
  }
}

it.skipIf(!fixture)(
  'plays the Orchard input traces through isolated hosted and offline previews',
  async () => {
    const root = resolve('.agent-games')
    const shared = process.env.ANCADEBA_ORCHARD_SHARED
    const archive = shared ? await readFile(shared) : undefined

    const gamePath = archive
      ? 'orchard-layout-' + createHash('sha256').update(archive).digest('hex').slice(0, 12)
      : 'thirteenth-orchard'

    const original = shared
      ? unzipSync(await readFile(resolve(dirname(shared), 'Orchard-editor.zip')))
      : {}

    const css = shared ? strFromU8(original['winter.css']!) : ''

    const artwork = Object.fromEntries(
      [...css.matchAll(/\.(beast\w+)\{background-image:url\("([^"]+)"/g)].map((m) => [
        m[1]!,
        createHash('sha256').update(m[2]!).digest('hex'),
      ]),
    )

    function layoutStep(move: Move): Step {
      if (!shared) return step(move)
      const unify = (id: string) => (id.startsWith('fight-') ? 'fight' : id)
      const result = step({ ...move, scene: unify(move.scene), next: unify(move.next) })

      if (move.scene !== 'rally' || result.type !== 'press') return result

      const old: { components: { id: string; cssClasses: string[] }[] } = JSON.parse(
        strFromU8(original['scenes/' + move.next + '.json']!),
      )

      const portraits = old.components.filter((x) => /^art[012]$/.test(x.id))

      const checks = [0, 1, 2].flatMap((j) => {
        const image = portraits.find((x) => x.id === 'art' + j)
        const artId = image?.cssClasses.find((x) => x.startsWith('beast'))

        if (image && (!artId || !artwork[artId])) throw Error('Missing fixture portrait')

        return [
          { id: 'art' + j, visible: !!image, ...(artId && { artId }) },
          { id: 'target' + j, visible: !!image, enabled: !!image },
          { id: 'foe' + j, visible: !!image },
        ]
      })

      return {
        ...result,
        expect: { ...result.expect, components: [...checks, { id: 'resolve', text: 'End round' }] },
      }
    }

    const workspace = await FileWorkspace.open(root)

    const server = createEditorServer(
      { workFolder: root, host: '127.0.0.1', port: 3100 },
      workspace,
      new WorkspaceGameExporter(workspace, buildGame, writeGameArchive),
      new EditorProjectService(new WorkspaceProjectRepository(workspace), new EditorCoordinator()),
    )

    const preview = new PreviewSession()
    onTestFinished(async () => {
      await preview.dispose()
      server.close()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()

    if (!address || typeof address === 'string') throw Error('Missing local server')

    const api = new EditorApiClient(
      { editorServerUrl: 'http://127.0.0.1:' + address.port, game: gamePath, timeoutMs: 30000 },
      fetch,
    )

    const binding = { api, gamePath }
    const signal = new AbortController().signal

    if (archive && !existsSync(resolve(root, gamePath)))
      await api.importProject({ destination: gamePath, dataBase64: archive.toString('base64') })
    const expectedRevision = (await api.inspectGame()).revision

    for (const name of ['shell', 'spent', 'win', 'salt', 'spoon', 'block', 'fall']) {
      const page = await api.inspectPage({
        section: 'encounterSimulation',
        path: [name, 'summary'],
        expectedRevision,
      })

      expect(page.simulation).toMatchObject({
        status: 'passed',
        diagnostics: 0,
        replay: { matched: true },
      })
    }

    const traces: Move[][] = JSON.parse(await readFile(fixture!, 'utf8'))

    if (shared) {
      if (Object.keys(artwork).length !== 26) throw Error('Incomplete artwork fixture')
      // Both orders in both players. Each format also covers the two optional hunts.
      traces.splice(2, 2, traces[1]!, traces[0]!)
    }

    for (const [i, route] of traces.entries()) {
      const format = i % 2 ? 'zip' : 'html'

      const { sessionId } = await preview.start(
        binding,
        { expectedRevision, touch: true, format, artwork },
        signal,
      )

      const run = async (steps?: Step[], stepOffset = 0) => {
        const { result } = await preview.run(
          binding,
          runPreviewSchema.parse({ sessionId, steps, stepOffset }),
          signal,
        )

        const snapshot = previewResultSchema.parse(result)
        expect(snapshot.settled).toBe(true)
        expect(snapshot.nextStepOffset).toBe(stepOffset + (steps?.length ?? 0))
        expect(snapshot.stepsCompleted).toHaveLength(steps?.length ?? 0)

        return snapshot
      }

      const value = (s: Awaited<ReturnType<typeof run>>, key: string) =>
        s.state.find((x) => x.path[0] === key)?.value

      let snap = await run([step(route[0]!)])

      if (!i) {
        expect(snap.components.find((c) => c.id === 'actions')?.slots?.length).toBe(15)
        await expect(run([press('vale0', 5)])).rejects.toThrow(/empty/)
        await expect(run([press('vale0', 'actions')])).rejects.toThrow(/numbered/)
      }

      snap = await run(
        [
          ...route.slice(1, 6).map(layoutStep),
          {
            ...press('fight', 2),
            via: i === 0 ? 'keyboard' : i === 1 ? 'touch' : 'pointer',
            expect: {
              components: [
                ...[1, 2, 3, 4, 5].map((slot) => ({ id: 'actions', slot, enabled: false })),
                { id: 'actions', slot: 2, key: 'Digit2', contains: 'Matchhead' },
                { id: 'actions', slot: 7, enabled: true },
              ],
              state: [{ path: ['shell0'], value: 0 }],
            },
          },
        ],
        1,
      )

      if (!i) {
        await expect(run([press('fight', 2)])).rejects.toThrow(/slot 2/)
        expect((await run()).state).toEqual(snap.state)

        const loaded = await run([
          { type: 'save', slot: '2' },
          press('fight', 7),
          { type: 'reload', slot: '2', expect: { scene: 'fight' } },
        ])

        expect(loaded.state).toEqual(snap.state)

        if (shared) {
          expect(loaded.components).toEqual(snap.components)
          await expect(run([press('fight', 'target2')])).rejects.toThrow(/disabled component/)
        }

        await expect(
          run([{ type: 'assert', expect: { state: [{ path: ['won'], value: 777 }] } }], 20),
        ).rejects.toThrow(/Step 21.*expected 777, got 0/)
      }

      console.info('Verified first battle', format, i)
      const boss = shared ? 'fight' : 'fight-vale6'
      const hound = route.findIndex((m) => m.scene === 'fight-vale6')

      async function segment(start: number, end: number) {
        for (let j = start; j < end; j += 90)
          snap = await run(route.slice(j, Math.min(end, j + 90)).map(layoutStep), j)
      }

      await segment(7, hound)

      if (!i) {
        const stock = value(snap, 'broth')
        snap = await run([press(boss, 'broth')])

        for (let n = 0; snap.scene === boss && n < 100; n++) {
          const slots = snap.components.find((c) => c.id === 'actions')!.slots!
          snap = await run([
            ...slots
              .filter((x) => x.enabled && [3, 8, 13].includes(x.slot))
              .map((x) => press(boss, x.slot)),
            press(boss, 'resolve'),
          ])
        }

        expect(snap.scene).toBe('lost')
        snap = await run([press('lost', 1), press('retry', 1), press('rally', 1)])
        expect(value(snap, 'broth')).toEqual(stock)
      }

      await segment(hound, route.length)
      expect(value(snap, 'solved')).toBe(route.length === 1183 ? 12 : 0)
      expect(value(snap, 'won')).toBe(route.length === 1183 ? 38 : 36)
      expect(snap.scene).toBe(route.at(-1)!.next)
      console.info('Verified credits', format, snap.scene, route.length)
      await preview.close(sessionId)
    }
  },
  1500000,
)
