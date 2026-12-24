import { gameIdSchema } from '@ancadeba/schemas'
import type { Translate } from '@ancadeba/utilities'
import { z } from 'zod'
import { ruleFormControls } from './ruleFormControls.js'

type Update = (value: unknown) => void

type Fields = Record<string, unknown>

export function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function unwrap(schema: z.ZodType): z.ZodType {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodLazy) {
    const inner = schema.unwrap()

    if (inner instanceof z.ZodType) return unwrap(inner)
  }

  return schema
}

function shape(schema: z.ZodObject) {
  return Object.entries<unknown>(schema.shape).flatMap(([key, value]) =>
    value instanceof z.ZodType ? [[key, value] as const] : [],
  )
}

function choices(schema: z.ZodType): z.ZodType[] {
  if (schema instanceof z.ZodUnion)
    return schema.options.flatMap((item: unknown) =>
      item instanceof z.ZodType ? choices(item) : [],
    )

  return [schema]
}

function initial(input: z.ZodType): Fields | unknown[] | string | number | boolean | null {
  const schema = unwrap(input)

  if (schema instanceof z.ZodObject)
    return Object.fromEntries(
      shape(schema)
        .filter(([, v]) => !(v instanceof z.ZodOptional))
        .map(([k, v]) => [k, initial(v)]),
    )

  if (schema instanceof z.ZodRecord) return {}

  if (schema instanceof z.ZodArray) return []

  if (schema instanceof z.ZodLiteral) return schema.value === true ? true : String(schema.value)

  if (schema instanceof z.ZodEnum) return String(schema.options[0])

  if (schema instanceof z.ZodNumber) return 0

  if (schema instanceof z.ZodBoolean) return false

  if (schema instanceof z.ZodUnion) return initial(choices(schema)[0]!)

  if (schema instanceof z.ZodNullable) return null

  return ''
}

function variant(schema: z.ZodType) {
  if (schema instanceof z.ZodObject) {
    const tag = schema.shape.type

    if (tag instanceof z.ZodLiteral) return String(tag.value)
    const op = schema.shape.op

    if (op instanceof z.ZodLiteral) return String(op.value)

    if (op instanceof z.ZodEnum) return Object.hasOwn(schema.shape, 'left') ? 'binary' : 'unary'

    return Object.keys(schema.shape)[0]!
  }

  return schema.type
}

// During an edit, required fields can still be empty. Match the shape before full validation.
function fits(schema: z.ZodType, value: unknown) {
  if (schema instanceof z.ZodObject) {
    if (!isFields(value)) return false

    return shape(schema).every(
      ([key, field]) =>
        field instanceof z.ZodOptional ||
        (Object.hasOwn(value, key) &&
          (!(field instanceof z.ZodEnum || field instanceof z.ZodLiteral) ||
            field.safeParse(value[key]).success)),
    )
  }

  return schema instanceof z.ZodArray ? Array.isArray(value) : schema.type === typeof value
}

export function encounterFields(
  document: Document,
  t: Translate,
  selected: Map<string, string>,
  redraw: () => void,
  edited: () => void,
  suggestions: (path: string) => string[],
) {
  const c = ruleFormControls(document, edited, t)

  const title = (key: string) => {
    const messageKey = `encounterField.${key}`
    const label = t(messageKey)

    return label === messageKey
      ? key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (ch) => ch.toUpperCase())
      : label
  }

  function button(label: string, run: () => void) {
    return c.button(label, () => {
      run()
      edited()
      redraw()
    })
  }

  function group(path: string) {
    const box = c.create('div')
    box.className = 'et-group'
    box.dataset.path = path

    return box
  }

  function field(
    key: string,
    raw: z.ZodType,
    value: unknown,
    update: Update,
    path: string,
  ): HTMLElement {
    const box = group(path)
    const label = title(key)

    const display =
      typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean'
        ? String(value)
        : ''

    const change = (next: unknown) => {
      update(next)
      edited()
      redraw()
    }

    let schema = unwrap(raw)

    if (value === undefined) {
      box.append(button('+ ' + label, () => update(initial(schema))))

      return box
    }

    if (raw instanceof z.ZodOptional) {
      const remove = button('×', () => update(undefined))
      remove.className = 'et-remove'
      remove.title = t('et.remove') + ' ' + label
      remove.setAttribute('aria-label', remove.title)
      box.append(remove)
    }

    if (schema instanceof z.ZodNullable) {
      box.append(
        c.select(
          label,
          value === null ? 'skip' : 'map',
          [
            ['skip', t('et.skip')],
            ['map', t('et.map')],
          ],
          (v) => change(v === 'skip' ? null : initial(schema)),
          false,
        ),
      )
      const child = schema.unwrap()

      if (child instanceof z.ZodType) schema = child

      if (value === null) return box
    }

    if (schema instanceof z.ZodUnion) {
      const variants = choices(schema)
      const active = variants.find((item) => fits(item, value)) ?? variants[0]!
      box.append(
        c.select(
          label + ' · ' + t('et.kind'),
          String(variants.indexOf(active)),
          variants.map((item, i) => [String(i), title(variant(item))] as const),
          (v) => change(initial(variants[Number(v)]!)),
          false,
        ),
      )
      schema = active
    }

    if (schema instanceof z.ZodObject && isFields(value)) {
      const heading = c.create('strong')
      heading.textContent = label
      const optional = c.create('div')
      optional.className = 'et-add'
      box.append(heading)

      for (const [name, child] of shape(schema)) {
        if (child instanceof z.ZodLiteral || name === 'metadata') continue
        const current = Object.hasOwn(value, name) ? value[name] : undefined

        const control = field(
          name,
          child,
          current,
          (next) => {
            if (next === undefined) delete value[name]
            else value[name] = next
          },
          path + '.' + name,
        )

        if (current === undefined) optional.append(control)
        else box.append(control)
      }

      if (optional.childElementCount) box.append(optional)
    } else if (schema instanceof z.ZodArray && Array.isArray(value)) {
      const item = schema.element
      const heading = c.create('strong')
      heading.textContent = label + ' · ' + value.length
      box.append(heading)

      if (item instanceof z.ZodType) {
        const indexes = value.map((_, i) => String(i))
        const shown = picker(box, path, indexes, label, 8)

        for (const index of shown) {
          const i = Number(index)
          const line = group(path + '.' + i + '.row')
          line.className = 'et-item'

          const move = (by: number) => {
            const [entry] = value.splice(i, 1)
            value.splice(i + by, 0, entry)
            selected.set(path, String(i + by))
          }

          line.append(
            field(String(i + 1), item, value[i], (next) => (value[i] = next), path + '.' + i),
          )
          const tools = c.create('div')

          if (i) tools.append(button(t('et.up'), () => move(-1)))

          if (i < value.length - 1) tools.append(button(t('et.down'), () => move(1)))
          tools.append(button(t('et.remove'), () => value.splice(i, 1)))
          line.append(tools)
          box.append(line)
        }

        box.append(
          button('+ ' + label, () => {
            selected.set(path, String(value.length))
            value.push(initial(item))
          }),
        )
      }
    } else if (schema instanceof z.ZodRecord && isFields(value)) {
      const item = schema.valueType

      if (item instanceof z.ZodType) {
        const names = Object.keys(value)
        const shown = picker(box, path, names, label, 1)

        if (!names.length) {
          const heading = c.create('strong')
          heading.textContent = label
          box.append(heading)
        }

        for (const name of shown) {
          box.append(
            field(name, item, value[name], (next) => (value[name] = next), path + '.' + name),
            button(t('et.remove') + ' ' + name, () => delete value[name]),
          )
        }

        const add = c.create('div')
        add.className = 'et-new'
        const id = c.create('input')
        id.placeholder = t('et.newId')
        id.setAttribute('aria-label', label + ' · ' + id.placeholder)
        id.dataset.draftExclude = ''
        id.addEventListener('input', () => id.setCustomValidity(''))
        add.append(
          id,
          c.button('+ ' + label, () => {
            const key = id.value.trim()

            if (!gameIdSchema.safeParse(key).success || Object.hasOwn(value, key)) {
              id.setCustomValidity(t('et.invalidId'))
              id.reportValidity()

              return
            }

            value[key] = initial(item)
            selected.set(path, key)
            edited()
            redraw()
          }),
        )
        box.append(add)
      }
    } else if (schema instanceof z.ZodLiteral) {
      const flag = c.create('strong')
      flag.textContent = label
      box.append(flag)
    } else if (schema instanceof z.ZodBoolean) {
      box.append(
        c.select(
          label,
          display,
          [
            ['true', t('form.true')],
            ['false', t('form.false')],
          ],
          (v) => update(v === 'true'),
        ),
      )
    } else if (schema instanceof z.ZodEnum) {
      box.append(
        c.select(
          label,
          display,
          schema.options.map(String).map((id) => [id, title(id)] as const),
          update,
        ),
      )
    } else {
      const numeric = schema instanceof z.ZodNumber

      const control = c.input(
        label,
        typeof value === 'number' && !Number.isFinite(value) ? '' : display,
        (v) => update(numeric ? (v === '' ? NaN : Number(v)) : v),
        numeric ? 'number' : 'text',
      )

      const options = numeric ? [] : suggestions(path)

      if (options.length) {
        const list = c.create('datalist')
        list.id = 'et-' + path

        for (const value of options) {
          const option = c.create('option')
          option.value = value
          list.append(option)
        }

        control.querySelector('input')!.setAttribute('list', list.id)
        control.append(list)
      }

      box.append(control)
    }

    return box
  }

  function picker(
    box: HTMLElement,
    path: string,
    keys: string[],
    title: string,
    threshold: number,
  ) {
    if (keys.length <= threshold) return keys
    const saved = selected.get(path)
    const active = saved && keys.includes(saved) ? saved : keys[0]!

    const label = c.select(
      title + ' · ' + keys.length,
      active,
      keys.map((k) => [k, threshold === 1 ? k : String(Number(k) + 1)] as const),
      (v) => {
        selected.set(path, v)
        redraw()
      },
      false,
    )

    label.className = 'et-picker'
    box.append(label)

    return [active]
  }

  return { field, title }
}
