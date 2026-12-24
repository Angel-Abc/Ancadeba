import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import type { Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vite-plus/test'
import { strFromU8, unzipSync } from 'fflate'
import { object } from '@ancadeba/editor-core'
import { Engine, GameLoader, type EngineMessages } from '@ancadeba/game-runtime'
import { encounterProjectSchema, type EncounterProject } from '@ancadeba/schemas'
import { JsonResourceLoader, MessageBus } from '@ancadeba/utilities'
import { createAdapterServer } from '../apps/editor-mcp/src/adapter.js'
import { createHttpAdapter } from '../apps/editor-mcp/src/httpServer.js'
import {
  changeSummarySchema,
  commandDetailSchema,
  gameSummarySchema,
  historyResultSchema,
  mcpCapabilitiesSchema,
  pageResultSchema,
  projectSwitchResultSchema,
} from '../apps/editor-mcp/src/protocol.js'
import { FileWorkspace } from '../apps/editor-server/src/workspace.js'
import { EditorCoordinator } from '../apps/editor-server/src/editorCoordinator.js'
import { WorkspaceProjectRepository } from '../apps/editor-server/src/editorProjectRepository.js'
import { EditorProjectService } from '../apps/editor-server/src/editorProjectService.js'
import { createEditorServer } from '../apps/editor-server/src/server.js'

const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
const entry = fileURLToPath(new URL('../apps/editor-mcp/src/main.ts', import.meta.url))
const pilots = process.env.ANCADEBA_ENCOUNTER_EXAMPLE
const archive = process.env.ANCADEBA_BRINDLE_PROJECT
const scenarioFile = process.env.ANCADEBA_ENCOUNTER_SCENARIOS
const sourceFile = 'encounters/main.json'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()

  if (!address || typeof address === 'string') throw new Error('Expected TCP address')

  return 'http://127.0.0.1:' + address.port
}

async function loadProject(folder: string) {
  const noop = () => ''
  const logger = { debug: noop, info: noop, warn: noop, error: noop }

  const resources = new JsonResourceLoader(
    {
      readText: (path) => readFile(join(folder, path), 'utf8'),
      readBytes: async (path) => new Uint8Array(await readFile(join(folder, path))),
    },
    logger,
  )

  const engine = new Engine(
    new GameLoader(resources),
    { mount: () => () => {} },
    logger,
    () => new MessageBus<EngineMessages>(),
    { clock: { now: () => 0 }, scheduler: { schedule: () => () => {} } },
  )

  onTestFinished(() => engine.stop())
  await engine.start()
  engine.lifecycle!.startGame()
  engine.flushMessages()
  const encounters = engine.lifecycle!.currentGame?.encounters

  if (!encounters) throw new Error('Missing encounter runtime')

  return encounters
}

describe.each(['stdio', 'http'])('encounter MCP over %s', (kind) => {
  let root: string
  let editor: Server
  let adapter: ReturnType<typeof createHttpAdapter> | undefined
  let client: Client
  let url: string
  let revision: string

  async function connect() {
    client = new Client({ name: 'encounters', version: '1' })

    if (kind === 'stdio') {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: ['--import', loader, entry, '--editor-server-url', url, '--timeout-ms', '30000'],
          cwd: root,
          stderr: 'pipe',
        }),
      )
    } else await client.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp')))
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ancadeba-encounters-'))
    const workspace = await FileWorkspace.open(root)
    editor = createEditorServer(
      { workFolder: root, host: '127.0.0.1', port: 3100 },
      workspace,
      undefined,
      new EditorProjectService(new WorkspaceProjectRepository(workspace), new EditorCoordinator()),
    )
    const base = await listen(editor)

    if (kind === 'http') {
      adapter = createHttpAdapter({ allowedOrigins: [] }, (signal) =>
        createAdapterServer({ editorServerUrl: base, game: null, timeoutMs: 30000 }, fetch, signal),
      )
      url = await listen(adapter.server)
    } else url = base
    await connect()
  })

  afterEach(async () => {
    await client?.close()
    await adapter?.close()

    if (editor?.listening)
      await new Promise<void>((resolve, reject) =>
        editor.close((error) => (error ? reject(error) : resolve())),
      )

    if (root) await rm(root, { recursive: true, force: true })
  })

  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name: 'ancadeba_' + name, arguments: args })

  async function data(name: string, args: Record<string, unknown> = {}) {
    const result = await call(name, args)
    expect(result.structuredContent).toMatchObject({ ok: true })

    return object(result.structuredContent).data
  }

  async function select(path: string) {
    const selected = projectSwitchResultSchema.parse(await data('switch_project', { path }))
    expect(selected.diagnostics).toEqual([])
    revision = selected.revision
  }

  async function apply(command: Record<string, unknown>) {
    const result = await data('apply_command', { expectedRevision: revision, command })
    expect(JSON.stringify(result).length).toBeLessThan(2048)
    const receipt = changeSummarySchema.parse(result)
    expect(receipt.diagnosticCount).toBe(0)
    revision = receipt.revision

    return receipt
  }

  async function page(
    section: string,
    path: (string | number)[],
    args: Record<string, unknown> = {},
  ) {
    const result = pageResultSchema.parse(
      await data('inspect_page', { expectedRevision: revision, section, path, ...args }),
    )

    expect(result.revision).toBe(revision)

    return result
  }

  async function values(section: string, ...path: (string | number)[]) {
    return (await page(section, path)).items.map((item) => item.value)
  }

  async function reject(
    command: Record<string, unknown>,
    code: string,
    expectedRevision = revision,
  ) {
    const result = await call('apply_command', { expectedRevision, command })
    expect(result.structuredContent).toMatchObject({
      ok: false,
      error: { code, outcome: 'not_applied' },
    })

    return object(result.structuredContent).error
  }

  async function reopen(path: string) {
    const saved = revision
    await client.close()
    await connect()
    await select(path)
    expect(revision).toBe(saved)
  }

  it('discovers and edits a referenced mechanic, rejects partial changes and round-trips the source', async () => {
    await data('create_project', { path: 'locks', title: 'Locks' })
    await select('locks')
    const features = mcpCapabilitiesSchema.parse(await data('get_capabilities'))
    expect(features.encounters?.inspectionTool).toBe('ancadeba_inspect_page')
    const commands = features.commands.filter((item) => item.type.startsWith('encounter.'))
    expect(commands).toHaveLength(8)
    const examples = new Map<string, Record<string, unknown>>()

    for (const { type, example } of commands) {
      const detail = commandDetailSchema.parse(await data('get_command_schema', { type }))
      expect(detail.example).toEqual(example)
      expect(detail.schema).toHaveProperty('properties')

      if (type === 'encounter.replaceProject') {
        const schema = JSON.stringify(detail.schema)
        expect(schema).toContain('"floor"')
        expect(schema).toContain('"remainder"')
        expect(schema).toContain('"strictOutcomes"')
      }

      examples.set(type, example)
    }

    const replace = examples.get('encounter.replaceProject')!
    const edit = examples.get('encounter.setInput')!
    const original = revision
    const manifest = join(root, 'locks', 'game.json')
    const beforeFirstEdit = await readFile(manifest, 'utf8')
    await reject(examples.get('encounter.upsertInstance')!, 'invalid_project')
    expect(await readFile(manifest, 'utf8')).toEqual(beforeFirstEdit)
    await expect(readFile(join(root, 'locks', sourceFile))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect((await apply(replace)).changedFiles.sort()).toEqual([sourceFile, 'game.json'])
    revision = historyResultSchema.parse(
      await data('undo', { expectedRevision: revision }),
    ).revision
    expect(JSON.parse(await readFile(manifest, 'utf8'))).toEqual(JSON.parse(beforeFirstEdit))
    await expect(readFile(join(root, 'locks', sourceFile))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    revision = historyResultSchema.parse(
      await data('redo', { expectedRevision: revision }),
    ).revision
    const summary = gameSummarySchema.parse(await data('inspect_game'))
    expect(summary.encounterCounts).toEqual({ libraries: 1, definitions: 1, instances: 1 })
    expect(summary.sections).toEqual(
      expect.arrayContaining(['encounters', 'resolvedEncounters', 'encounterOrigins']),
    )

    for (const sample of features.encounters!.examples)
      await data('inspect_page', { ...sample, expectedRevision: revision })
    const file = join(root, 'locks', sourceFile)
    const before = await readFile(file, 'utf8')
    await reject(replace, 'encounter_exists')
    await reject(edit, 'revision_conflict', original)
    await reject(
      { ...examples.get('encounter.upsertLibrary'), createOnly: true },
      'encounter_exists',
    )
    const malformed = await reject({ ...edit, value: {} }, 'invalid_request')
    expect(malformed).toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ path: ['command', 'value'] }),
      ]),
    })

    const badPath = await call('inspect_page', {
      expectedRevision: revision,
      section: 'encounterOrigins',
      path: ['cellar', 'instance', 'routes', 'missing'],
    })

    expect(badPath.structuredContent).toMatchObject({ error: { code: 'invalid_page_path' } })
    await reject(
      { type: 'encounter.remove', section: 'libraries', id: 'tension' },
      'invalid_project',
    )
    const error = await reject({ ...edit, value: 'bad' }, 'invalid_project')
    expect(error).toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          file: sourceFile,
          path: expect.arrayContaining(['instances', 'cellar', 'attempts']),
        }),
      ]),
    })
    expect(await readFile(file, 'utf8')).toEqual(before)
    expect(gameSummarySchema.parse(await data('inspect_game')).revision).toBe(revision)
    expect((await apply(edit)).changedFiles).toEqual([sourceFile])
    const read = () => values('resolvedEncounters', 'cellar', 'state', 'remaining')
    expect(await read()).toEqual([3])
    expect(
      (
        await call('inspect_page', {
          expectedRevision: summary.revision,
          section: 'encounterOrigins',
        })
      ).structuredContent,
    ).toMatchObject({ ok: false, error: { code: 'revision_conflict' } })

    for (const direction of ['undo', 'redo']) {
      revision = historyResultSchema.parse(
        await data(direction, { expectedRevision: revision }),
      ).revision
      expect(await read()).toEqual([direction === 'undo' ? 2 : 3])
    }

    await apply({ ...edit, value: null })
    expect(await read()).toEqual([2])
    await reopen('locks')
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(replace.project)
    const exported = await call('export_project', { expectedRevision: revision })
    const item = exported.content.find((part) => part.type === 'resource')

    if (item?.type !== 'resource' || !('blob' in item.resource))
      throw new Error('Expected editable ZIP')
    const files = unzipSync(Buffer.from(item.resource.blob, 'base64'))
    expect(JSON.parse(strFromU8(files[sourceFile]!))).toEqual(replace.project)
    expect(JSON.parse(strFromU8(files['game.json']!)).encounters).toBe('main')
    expect(features.encounters?.simulationTool).toBe('ancadeba_simulate_encounter')
    const upsert = examples.get('encounter.upsertScenario')!
    await reject(
      { ...upsert, scenario: { instance: 'cellar', steps: [{ request: { action: 'missing' } }] } },
      'invalid_project',
    )
    const stale = revision
    await apply(upsert)
    await reject(examples.get('encounter.remove')!, 'invalid_project')
    expect(
      (await call('simulate_encounter', { scenario: 'open', expectedRevision: stale }))
        .structuredContent,
    ).toMatchObject({ error: { code: 'revision_conflict' } })
    await reopen('locks')

    const run = await data('simulate_encounter', {
      expectedRevision: revision,
      ...features.encounters?.simulationExample,
    })

    expect(run).toMatchObject({
      revision,
      simulation: { status: 'passed', outcome: 'opened', replay: { saveAfter: 0, matched: true } },
      items: [{ value: { action: 'lift' } }],
    })
    expect((await page('encounterSimulation', [])).items).toEqual([
      { key: 'open', value: { instance: 'cellar', steps: 1 } },
    ])
    const overlap = encounterProjectSchema.parse(replace.project)
    overlap.definitions.lock!.rules!.actions!.lift!.resolve!.push({
      when: true,
      outcome: 'fallback',
      fields: {},
    })
    overlap.definitions.lock!.rules!.outcomes!.fallback = { fields: {} }
    overlap.instances.cellar!.routes.fallback = null
    const scenario = { instance: 'cellar', steps: [{ request: { action: 'lift' } }] }
    overlap.scenarios = { open: scenario, strict: { ...scenario, strictOutcomes: true } }
    const overlapCommands = [{ type: 'encounter.replaceProject', project: overlap }]

    const check = await data('preview_encounter_changes', {
      expectedRevision: revision,
      commands: overlapCommands,
    })

    expect(check).toMatchObject({
      checks: expect.arrayContaining([
        expect.objectContaining({
          id: 'open',
          status: 'passed',
          messages: [expect.stringContaining('conflicting_outcomes')],
        }),
        expect.objectContaining({ id: 'strict', status: 'failed' }),
      ]),
    })

    const pageTwo = await data('preview_encounter_changes', {
      expectedRevision: revision,
      previewId: object(check).previewId,
      limit: 1,
      offset: 1,
    })

    expect(pageTwo).toMatchObject({
      revision,
      offset: 1,
      limit: 1,
      changes: [expect.anything()],
      checks: object(check).checks,
    })
    await apply(overlapCommands[0]!)

    for (const id of ['open', 'strict']) {
      const result = await data('simulate_encounter', { scenario: id, expectedRevision: revision })
      expect(result).toMatchObject({
        simulation: {
          status: id === 'open' ? 'passed' : 'failed',
          conflicts: [{ step: 1, selected: 'opened', matched: ['opened', 'fallback'] }],
        },
      })
    }

    await apply({ type: 'encounter.replaceProject', project: replace.project })
    await apply({
      ...upsert,
      scenario: { instance: 'cellar', steps: [], expect: { state: { remaining: 999 } } },
    })
    expect(
      await data('simulate_encounter', {
        scenario: 'open',
        expectedRevision: revision,
        view: 'diagnostics',
      }),
    ).toMatchObject({
      simulation: { status: 'failed' },
      items: [{ value: { code: 'expectation', path: ['expect', 'state', 'remaining'] } }],
    })
    await apply({ type: 'encounter.remove', section: 'scenarios', id: 'open' })
    const game = await loadProject(join(root, 'locks'))
    expect(game.enter('cellar', 'first')).toBe(true)
    expect(game.publicState()?.state).toMatchObject({ remaining: 2 })
    await apply(examples.get('encounter.remove')!)
    expect((await page('encounters', ['instances'])).total).toBe(0)
    await apply({
      type: 'encounter.upsertLibrary',
      id: 'large',
      library: { rules: { inputs: { story: 'string' } }, defaults: { story: 'x'.repeat(530000) } },
    })
    expect((await call('inspect_game', { detail: 'full' })).structuredContent).toMatchObject({
      error: { code: 'response_too_large' },
    })

    const query = {
      section: 'encounters',
      expectedRevision: revision,
      path: ['libraries', 'large', 'defaults'],
    }

    expect((await call('inspect_page', query)).structuredContent).toMatchObject({
      error: { code: 'entry_too_large' },
    })
    expect((await page('encounters', query.path, { keysOnly: true })).items).toEqual([
      { key: 'story' },
    ])
    expect(Buffer.byteLength(JSON.stringify(await call('inspect_game')))).toBeLessThan(64 * 1024)
  }, 120000)

  it.runIf(pilots && scenarioFile)(
    'simulates all stored pilots, reloads private checkpoints and distinguishes proof from a limited search',
    async () => {
      const project = encounterProjectSchema.parse({
        ...JSON.parse(await readFile(pilots!, 'utf8')),
        scenarios: JSON.parse(await readFile(scenarioFile!, 'utf8')),
      })

      if (archive)
        await data('import_project', {
          destination: 'sim',
          dataBase64: (await readFile(archive)).toString('base64'),
        })
      else await data('create_project', { path: 'sim', title: 'Simulations' })
      await select('sim')
      await apply({ type: 'encounter.replaceProject', createOnly: true, project })
      await reopen('sim')
      const saved = await readFile(join(root, 'sim', sourceFile), 'utf8')
      expect(JSON.parse(saved)).toEqual(project)

      const query = async (
        scenario: string,
        view: string,
        options: Record<string, unknown> = {},
      ) => {
        const response = await data('simulate_encounter', {
          expectedRevision: revision,
          scenario,
          view,
          limit: 100,
          ...options,
        })

        expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThan(512 * 1024)
        const result = pageResultSchema.parse(response)
        expect(result.revision).toBe(revision)

        return result
      }

      expect((await page('encounters', ['scenarios'], { keysOnly: true })).total).toBe(12)

      for (const [name, test] of Object.entries(project.scenarios!)) {
        const run = await query(name, test.proof ? 'analysis' : 'trace')

        if (test.proof) {
          const proved = name === 'impossible'
          expect(run.simulation?.proof).toBe(proved ? 'impossible' : 'inconclusive')
          expect(run.simulation?.status).toBe(proved ? 'passed' : 'inconclusive')
          const detail = Object.fromEntries(run.items.map((item) => [item.key, item.value]))

          if (proved)
            expect(detail.ranges).toMatchObject({
              jobsLeft: { min: 1, max: 6 },
              round: { min: 1, max: 5 },
            })
          else expect(detail.states).toBe(2)
          continue
        }

        expect(run.simulation, name).toMatchObject({
          status: 'passed',
          outcome: test.expect!.outcome,
          replay: { matched: true },
          steps: test.steps.length,
        })
        const trace = run.items.map((item) => item.value)

        for (let offset = run.nextOffset; offset !== null;) {
          const next = await query(name, 'trace', { offset })
          trace.push(...next.items.map((item) => item.value))
          offset = next.nextOffset
        }

        expect(trace).toHaveLength(test.steps.length)
        expect(trace.at(-1)).toMatchObject({
          resolution: { outcome: test.expect!.outcome, fields: test.expect!.fields ?? {} },
        })

        if (name === 'scored') {
          expect(run.simulation?.seed).toBe(71)
          expect(JSON.stringify(trace)).not.toMatch(/"(otherHand|drawPile|selected|randomState)"/)
          expect(JSON.stringify(trace.slice(0, -1))).not.toContain('"salt"')
          expect(await query(name, 'trace')).toEqual(run)
        }

        if (name === 'compromise') {
          expect((await query(name, 'diagnostics')).items[0]?.value).toMatchObject({
            code: 'conflicting_outcomes',
            severity: 'warning',
          })
          expect((await query(name, 'trace', { limit: 1, offset: 1 })).nextOffset).toBe(2)
        }

        if (name === 'opened')
          expect(trace[0]).toMatchObject({
            result: { ok: false, code: 'invalid_request' },
            changes: {},
          })
      }

      expect(await readFile(join(root, 'sim', sourceFile), 'utf8')).toBe(saved)
      expect(gameSummarySchema.parse(await data('inspect_game')).revision).toBe(revision)
    },
    180000,
  )

  it.runIf(pilots)(
    'authors Brindle, debate, lockpicking and duel as independent projects from the pilot source',
    async () => {
      const all = encounterProjectSchema.parse(JSON.parse(await readFile(pilots!, 'utf8')))

      const cases = [
        [
          'brindle',
          'crew',
          ['tempo', 'responses', 'crew'],
          ['b12', 'b13', 'b22'],
          'beat',
          [1],
          'libraries.tempo.defaults.beat',
        ],
        [
          'debate',
          'debate',
          ['debate'],
          ['council'],
          'patience',
          [6],
          'libraries.debate.rules.state.patience.initial',
        ],
        [
          'lockpicking',
          'lockpicking',
          ['lockpicking'],
          ['cellar'],
          'remaining',
          [2],
          'libraries.lockpicking.defaults.attempts',
        ],
        [
          'duel',
          'duel',
          ['duel'],
          ['dock'],
          'drawPile',
          ['reed', 'bell', 'sun', 'moon', 'boat'],
          'libraries.duel.defaults.deck',
        ],
      ] as const

      for (const [path, type, libraries, ids, field, expected, origin] of cases) {
        if (path === 'brindle' && archive)
          await data('import_project', {
            destination: path,
            dataBase64: (await readFile(archive)).toString('base64'),
          })
        else await data('create_project', { path, title: path })
        await select(path)

        const source: EncounterProject = {
          'schema-version': '1.0.0',
          catalog: all.catalog,
          libraries: {},
          definitions: {},
          instances: {},
        }

        await apply({ type: 'encounter.setCatalog', catalog: source.catalog })

        for (const id of libraries) {
          source.libraries[id] = all.libraries[id]!
          await apply({
            type: 'encounter.upsertLibrary',
            id,
            library: all.libraries[id],
            createOnly: true,
          })
        }

        source.definitions[type] = all.definitions[type]!
        await apply({
          type: 'encounter.upsertDefinition',
          id: type,
          definition: source.definitions[type],
          createOnly: true,
        })

        for (const id of ids) {
          source.instances[id] = all.instances[id]!
          await apply({
            type: 'encounter.upsertInstance',
            id,
            instance: source.instances[id],
            createOnly: true,
          })
        }

        for (const section of ['libraries', 'definitions', 'instances'] as const) {
          const keys = Object.keys(source[section])

          for (const [offset, key] of keys.entries()) {
            expect(
              await page('encounters', [section], { keysOnly: true, limit: 1, offset }),
            ).toMatchObject({
              total: keys.length,
              items: [{ key }],
              nextOffset: offset + 1 < keys.length ? offset + 1 : null,
            })
          }
        }

        for (const id of ids) {
          expect(await values('resolvedEncounters', id, 'state', field)).toEqual(expected)
          expect(await values('encounterOrigins', id, 'state', field)).toContain(origin)
        }

        const first = ids[0]
        const file = join(root, path, sourceFile)
        const before = await readFile(file, 'utf8')
        const update = { type: 'encounter.upsertInstance', id: first }
        await reject(
          {
            ...update,
            instance: {
              ...source.instances[first],
              overrides: { state: { missing: { type: 'number', initial: 1 } } },
            },
          },
          'invalid_project',
        )
        expect(await readFile(file, 'utf8')).toEqual(before)

        if (path === 'brindle') {
          const edit = { type: 'encounter.setInput', id: 'b12', input: 'limit', value: 4 }
          const old = revision
          await apply(edit)
          await reject({ ...edit, value: 7 }, 'revision_conflict', old)
          source.instances.b12!.inputs!.limit = 4
          expect(await values('resolvedEncounters', 'b12', 'instance', 'inputs', 'limit')).toEqual([
            4,
          ])
          expect(await values('encounterOrigins', 'b12', 'instance.inputs.limit')).toEqual([
            'instances.b12.inputs.limit',
          ])
          expect(await values('resolvedEncounters', 'b13', 'instance', 'inputs', 'limit')).toEqual([
            8,
          ])
          expect(await values('resolvedEncounters', 'b22', 'instance', 'inputs', 'limit')).toEqual([
            5,
          ])
        } else if (path === 'debate') {
          source.instances.council!.overrides = {
            state: { patience: { type: 'number', initial: 4 } },
          }
          await apply({ ...update, instance: source.instances.council })
          expect(await values('resolvedEncounters', 'council', 'state', 'patience')).toEqual([4])
          expect(await values('encounterOrigins', 'council', 'state', 'patience')).toEqual([
            origin,
            'instances.council.overrides.state.patience.initial',
          ])
        }

        await reopen(path)
        expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(source)
        expect(await values('encounters', 'definitions', type, 'uses')).toEqual([type])
        const game = await loadProject(join(root, path))
        expect(game.enter(first, 'first')).toBe(true)
        expect(game.publicState()?.instance).toBe(first)
      }
    },
    180000,
  )
})
