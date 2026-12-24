import type { TemplateRoot } from '@ancadeba/editor-core'
import {
  encounterProjectSourceSchema,
  resolvedEncounterProjectSchema,
  type EncounterProject,
} from '@ancadeba/schemas'
import type { Translate } from '@ancadeba/utilities'
import { z } from 'zod'
import { encounterFields, isFields } from './encounterFields.js'
import { ruleFormControls } from './ruleFormControls.js'

export function templateIssue(error: unknown) {
  if (error instanceof z.ZodError)
    return error.issues
      .slice(0, 6)
      .map((i) => i.path.join('.') + ' · ' + i.message)
      .join('\n')

  return error instanceof Error ? error.message : String(error)
}

function properties(input: unknown) {
  if (!isFields(input)) throw new Error('Expected encounter fields')

  return input
}

const mechanics = [
  'inputs',
  'state',
  'roles',
  'actions',
  'namedEffects',
  'triggers',
  'selectors',
  'policies',
  'outcomes',
]

const overridable = ['state', 'actions', 'triggers', 'namedEffects', 'selectors', 'policies']

export function templateInspector(
  document: Document,
  t: Translate,
  project: EncounterProject,
  root: TemplateRoot,
  tab: string,
  selected: Map<string, string>,
  edited: () => void,
  draw: () => void,
  go: (root: TemplateRoot, tab: string) => void,
) {
  const c = ruleFormControls(document, edited, t)
  const { section, id } = root
  const prefix = section + '.' + id
  const record = properties(project[section][id])
  const resolved = resolvedEncounterProjectSchema.safeParse(project)
  const instance = section === 'instances' ? project.instances[id] : undefined
  const definitionId = instance?.definition ?? (section === 'definitions' ? id : undefined)
  const base = definitionId ? resolved.data?.definitions.get(definitionId) : undefined
  const setup = instance ? resolved.data?.setups.get(id) : undefined
  const definition = setup?.definition ?? base?.definition
  const inspection = instance ? resolved.data?.inspections.get(id) : undefined
  const origins = inspection?.origins ?? base?.origins

  const libraries =
    inspection?.libraries ??
    base?.libs ??
    (section === 'instances' ? [] : (project[section][id]?.uses ?? []))

  const keys = (entries?: Record<string, unknown>) => Object.keys(entries ?? {})

  const { field, title } = encounterFields(document, t, selected, draw, edited, (path) => {
    const key = path.split('.').at(-1)

    if (path.includes('.uses.')) return keys(project.libraries)

    switch (key) {
      case 'definition':
        return keys(project.definitions)
      case 'instance':
        return keys(project.instances)
      case 'action':
        return keys(definition?.actions)
      case 'phase':
        return definition?.phases ?? []
      case 'outcome':
        return keys(definition?.outcomes)
      case 'field':
        return [...new Set([...keys(definition?.state), ...keys(definition?.inputs)])]
      case 'actor':
      case 'target':
      case 'role':
        return keys(definition?.roles)
      case 'seedInput':
      case 'input':
        return keys(definition?.inputs)
      case 'event':
        return keys(definition?.triggers)
      case 'effect':
        return keys(project.catalog.effects)
      case 'template':
        return keys(base?.templates)
      case 'presentation':
        return project.catalog.presentations
      case 'policy':
        return keys(definition?.policies)
      case 'selector':
        return keys(definition?.selectors)
      default:
        return []
    }
  })

  const box = c.create('div')
  const header = c.create('div')
  header.className = 'et-trail'
  const path = c.create('code')
  path.textContent = prefix
  header.append(path)

  if (instance && Object.hasOwn(project.definitions, instance.definition)) {
    const destination = instance.definition
    header.append(
      c.button('↗ ' + t('et.definitions') + ' · ' + destination, () =>
        go({ section: 'definitions', id: destination }, ''),
      ),
    )
  }

  for (const name of libraries)
    if (Object.hasOwn(project.libraries, name))
      header.append(
        c.button('↗ ' + t('et.libraries') + ' · ' + name, () =>
          go({ section: 'libraries', id: name }, ''),
        ),
      )
  box.append(header)

  if (!resolved.success) {
    const issues = c.create('p')
    issues.className = 'et-error'
    issues.textContent = templateIssue(resolved.error)
    box.append(issues)
  }

  const ruleGroups = mechanics.map((key) => 'rules.' + key)
  const overrideGroups = overridable.map((key) => 'overrides.' + key)

  const groups =
    section === 'instances'
      ? [
          'inputs',
          'definition',
          'participants',
          'presentation',
          'turnOrder',
          'routes',
          'calls',
          ...overrideGroups,
        ]
      : [
          ...ruleGroups,
          'uses',
          'defaults',
          'templates',
          ...(section === 'definitions'
            ? ['phases', 'entryRequires', 'seedInput', 'timing', ...overrideGroups]
            : []),
        ]

  const active =
    groups.includes(tab) || tab === 'origins'
      ? tab
      : (groups.find((g) => {
          const [main, key] = g.split('.')
          const part = record[main!]

          return key ? isFields(part) && Object.hasOwn(part, key) : part !== undefined
        }) ?? groups[0]!)

  function groupName(name: string) {
    const [kind, key] = name.split('.')
    const target = key ?? kind!
    const fields = key ? record[kind!] : record
    const source = isFields(fields) ? fields[target] : undefined

    const count = Array.isArray(source)
      ? source.length
      : isFields(source)
        ? keys(source).length
        : undefined

    return (
      (kind === 'overrides' ? t('et.local') + ' · ' : '') +
      title(target) +
      (count !== undefined ? '  (' + count + ')' : '')
    )
  }

  const bar = c.create('div')
  bar.className = 'et-tabs'
  const choices = groups.map((key) => [key, groupName(key)] as const)
  choices.push(['origins', t('et.origins')])
  const picker = c.select(t('et.mechanics'), active, choices, (next) => go(root, next), false)
  picker.querySelector('select')!.dataset.control = 'mechanic'
  const originsButton = c.button(t('et.origins'), () => go(root, 'origins'))
  originsButton.setAttribute('aria-pressed', String(active === 'origins'))
  bar.append(picker, originsButton)
  box.append(bar)

  function link(at: string) {
    const [kind, name, group, key, member] = at.split('.')

    if (!name || !group || (kind !== 'libraries' && kind !== 'definitions' && kind !== 'instances'))
      return
    const nested = group === 'rules' || group === 'overrides'
    const tab = nested ? group + '.' + key : group
    const selectedKey = nested ? member : key

    if (selectedKey) selected.set(kind + '.' + name + '.' + tab, selectedKey)
    go({ section: kind, id: name }, tab)
  }

  function override(key: string, value: unknown) {
    const [scope, group, member] = key.split('.')

    if (!group || !member) return
    const input = scope === 'instance' && group === 'inputs' && instance

    if (
      !input &&
      !(scope === 'definition' && overridable.includes(group) && section !== 'libraries')
    )
      return
    const target = input ? 'inputs' : 'overrides.' + group

    const applied = input
      ? instance.inputs
      : isFields(record.overrides)
        ? record.overrides[group]
        : undefined

    if (isFields(applied) && Object.hasOwn(applied, member)) return

    return c.button(t('et.override'), () => {
      if (input) {
        instance.inputs = {
          ...instance.inputs,
          [member]: structuredClone(setup!.instance.inputs[member]!),
        }
      } else {
        const overrides = isFields(record.overrides) ? record.overrides : {}
        overrides[group] = {
          ...(isFields(applied) ? applied : {}),
          [member]: structuredClone(value),
        }
        Object.assign(record, { overrides })
      }

      selected.set(prefix + '.' + target, member)
      edited()
      go(root, target)
    })
  }

  const [main, member] = active.split('.')
  const listing = active === 'origins'

  const focus = member
    ? 'definition.' + member
    : active === 'inputs'
      ? 'instance.inputs'
      : undefined

  if (listing || focus) {
    const list = c.create('div')
    list.className = 'et-origins'

    for (const [key, paths] of origins ?? []) {
      const [scope, group, name] = key.split('.')

      if (
        !group ||
        group === 'id' ||
        (scope !== 'definition' && scope !== 'instance' && scope !== 'templates')
      )
        continue

      if (
        !listing &&
        (scope + '.' + group !== focus || paths.at(-1)?.startsWith(prefix + '.' + active + '.'))
      )
        continue
      const row = c.create('div')
      const keyLabel = c.create('strong')
      const label = group === 'inputs' && scope === 'instance' ? t('et.inputValue') : title(group)
      keyLabel.textContent =
        scope === 'templates'
          ? title('templates') + ' · ' + group
          : label + (name ? ' · ' + name : '')
      row.append(keyLabel)

      for (const path of paths) row.append(c.button(path, () => link(path)))

      const fields =
        group === 'inputs' && scope === 'instance'
          ? setup?.instance.inputs
          : definition && properties(definition)[group]

      if (name && isFields(fields) && Object.hasOwn(fields, name)) {
        const local = override(key, fields[name])

        if (local) row.append(local)
      }

      list.append(row)
    }

    if (listing && section === 'libraries') {
      const visited = new Set<string>()

      function listLibrary(name: string, depth = 0) {
        if (depth >= 32 || visited.has(name) || !Object.hasOwn(project.libraries, name)) return
        visited.add(name)
        const library = project.libraries[name]!

        for (const dependency of library.uses ?? []) listLibrary(dependency, depth + 1)

        const entries = [
          ...Object.entries({ defaults: library.defaults, templates: library.templates }),
          ...Object.entries(library.rules ?? {}).map(
            ([key, values]) => ['rules.' + key, values] as const,
          ),
        ]

        for (const [key, values] of entries) {
          if (!isFields(values)) continue

          for (const member of keys(values)) {
            const location = 'libraries.' + name + '.' + key + '.' + member
            list.append(c.button(location, () => link(location)))
          }
        }
      }

      listLibrary(id)
    }

    if (listing || list.childElementCount) {
      const hint = c.create('p')
      hint.textContent = t(listing ? 'et.chain' : 'et.inherited')
      list.prepend(hint)
      box.append(list)
    }

    if (listing) return box
  }

  const owner = encounterProjectSourceSchema.shape[section].valueType

  if (!main) return box
  const first = properties(owner.shape)[main]
  const child = first instanceof z.ZodOptional ? first.unwrap() : first
  const schema: unknown = member && child instanceof z.ZodObject ? child.shape[member] : first
  const current = record[main]
  const target = member && isFields(current) ? current[member] : member ? undefined : current

  if (schema instanceof z.ZodType) {
    const control = field(
      member ?? main,
      schema,
      target,
      (value) => {
        if (member) {
          const members = isFields(current) ? current : {}

          if (value === undefined) delete members[member]
          else members[member] = value

          if (Object.keys(members).length) record[main] = members
          else delete record[main]
        } else if (value === undefined) delete record[main]
        else record[main] = value
      },
      prefix + '.' + active,
    )

    box.append(control)
  }

  return box
}
