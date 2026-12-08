import { dirname, resolve } from 'node:path'
import { defineRule } from '@oxlint/plugins'

const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/u

function modulePath(base: string, specifier: string): string {
  return resolve(base, specifier)
    .replace(/\.[jt]sx?$/u, '')
    .replace(/\.([cm])ts$/u, '.$1js')
}

/** Declare the constructor exports at their source module, independently of local aliases. */
export const noServiceConstructorImportsRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow importing configured Effect service constructors outside tests.',
    },
    messages: {
      serviceConstructorImport:
        'Import the owning Layer instead of the service constructor "{{name}}".',
    },
    schema: [
      {
        type: 'object',
        properties: {
          constructors: {
            type: 'object',
            additionalProperties: { type: 'array', items: { type: 'string' }, uniqueItems: true },
          },
        },
        required: ['constructors'],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const option = context.options?.[0]

    const constructors =
      option && typeof option === 'object' && !Array.isArray(option) && option.constructors

    const modules = new Map<string, Set<string>>()

    if (constructors && typeof constructors === 'object' && !Array.isArray(constructors)) {
      for (const [module, names] of Object.entries(constructors)) {
        if (Array.isArray(names))
          modules.set(
            modulePath(context.cwd, module),
            new Set(names.filter((name) => typeof name === 'string')),
          )
      }
    }

    return {
      ImportDeclaration(node) {
        const source = node.source.value

        if (
          testFile.test(context.filename) ||
          node.importKind === 'type' ||
          !/^\.{1,2}\//u.test(source)
        )
          return

        const names = modules.get(
          modulePath(dirname(resolve(context.cwd, context.filename)), source),
        )

        if (!names?.size) return

        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier' && specifier.importKind === 'type') continue

          const name =
            specifier.type === 'ImportNamespaceSpecifier'
              ? [...names].join(', ')
              : specifier.type === 'ImportDefaultSpecifier'
                ? 'default'
                : specifier.imported.type === 'Identifier'
                  ? specifier.imported.name
                  : specifier.imported.value

          if (specifier.type === 'ImportNamespaceSpecifier' || names.has(name))
            context.report({
              node: specifier,
              messageId: 'serviceConstructorImport',
              data: { name },
            })
        }
      },
    }
  },
})
