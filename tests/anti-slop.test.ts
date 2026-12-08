import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { RuleTester } from 'vite-plus/lint/plugins-dev'
import { it } from 'vite-plus/test'

const runNode = promisify(execFile)

async function checkRule(
  name: string,
  cases: Parameters<RuleTester['run']>[2],
  plugin = 'index.ts',
) {
  // RuleTester owns native parser state, so run each rule outside Vitest's worker.
  const script = `
    import { RuleTester } from ${JSON.stringify(import.meta.resolve('vite-plus/lint/plugins-dev'))}
    import plugin from ${JSON.stringify(new URL('../tools/oxlint/anti-slop/' + plugin, import.meta.url).href)}
    const [name, cases] = process.argv.slice(1)
    const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } })
    tester.run(name, plugin.rules[name], JSON.parse(cases))
  `

  await runNode(
    process.execPath,
    ['--input-type=module', '--eval', script, name, JSON.stringify(cases)],
    { windowsHide: true },
  )
}

it.each([
  [
    'no-chained-type-assertions',
    'const x = value as string',
    'const x = value as unknown as string',
    'chained',
  ],
  [
    'no-known-value-widening',
    'const x = { ready: true }',
    'const x: unknown = { ready: true }',
    'widening',
  ],
  ['no-object-parameters', 'function f(x: Date) {}', 'function f(x: object) {}', 'objectParameter'],
  ['no-reflect-apply', 'fn.call(receiver)', 'Reflect.apply(fn, receiver, [])', 'reflectApply'],
  ['no-reflect-get', 'value.name', "Reflect.get(value, 'name')", 'reflectGet'],
  [
    'no-widen-then-assert',
    "const value = 'ok'; const result = value",
    "const value: unknown = 'ok'; const result = value as string",
    'widenThenAssert',
  ],
  [
    'require-readable-spacing',
    'work()\n\nfunction run() {}',
    'work()\nfunction run() {}',
    'expectedBlankLine',
  ],
  [
    'require-safety-comment-for-type-assertion',
    '// SAFETY: validated by the caller\nconst result = input as string',
    'const result = input as string',
    'missingSafetyComment',
  ],
] as const)('checks valid and invalid examples for %s', async (rule, valid, code, messageId) => {
  await checkRule(rule, {
    valid: [valid],
    invalid: [
      {
        code,
        errors: [{ messageId }],
        ...(rule === 'require-readable-spacing' ? { output: valid } : {}),
      },
    ],
  })
})

it('rejects module mocking through Vite+ while allowing injected spies and unrelated helpers', async () => {
  await checkRule('no-module-mocking', {
    valid: [
      "import { vi } from 'vite-plus/test'; vi.fn(); vi.spyOn({ save() {} }, 'save')",
      'const vi = { mock() {} }; vi.mock()',
      "import { vi } from './helpers'; vi.mock('./dependency')",
    ],
    invalid: [
      "import { vi } from 'vite-plus/test'; vi.mock('./dependency')",
      "import { vi as testApi } from 'vite-plus/test'; testApi.doMock('./dependency')",
      "import { vi as testApi } from 'vite-plus/test'; testApi['mock']('./dependency')",
      "import { vi } from 'vitest'; vi.mock('./dependency')",
      "import { jest } from '@jest/globals'; jest.mock('./dependency')",
    ].map((code) => ({ code, errors: [{ messageId: 'moduleMock' }] })),
  })
})

it('checks configured service exports across named, default, namespace and type imports', async () => {
  const options = [
    {
      constructors: { 'src/service.ts': ['construct', 'default'], 'src/only-named.ts': ['build'] },
    },
  ]

  const example = (code: string, filename = 'src/runtime.ts') => ({ code, filename, options })

  await checkRule(
    'no-service-constructor-imports',
    {
      valid: [
        example("import { makeLabel } from './service.js'"),
        example("import create from './only-named.js'"),
        example("import { construct } from './helpers/service.js'"),
        example("import * as helpers from './helper.js'"),
        example("import type Service from './service.js'"),
        example("import { type construct } from './service.js'"),
        example("import Service from './service.js'", 'src/runtime.test.ts'),
        { code: "import { makeHelper } from './local.js'", filename: 'src/runtime.ts' },
      ],
      invalid: [
        example("import { construct as create } from '../service.js'", 'src/nested/runtime.ts'),
        example("import { default as create } from './service.js'"),
        example("import create from './service'"),
        example("import * as services from './service.ts'"),
      ].map((entry) => ({ ...entry, errors: [{ messageId: 'serviceConstructorImport' }] })),
    },
    'effect/index.ts',
  )
})
