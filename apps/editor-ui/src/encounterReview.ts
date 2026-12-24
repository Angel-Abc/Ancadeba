import {
  layoutRowSchema,
  type EncounterPreview,
  type LayoutRow,
  type ProjectView,
} from '@ancadeba/editor-core'
import type { Translate } from '@ancadeba/utilities'
import { ruleFormControls } from './ruleFormControls.js'
import { templateIssue } from './encounterInspector.js'

export function sharedLayout(
  document: Document,
  t: Translate,
  view: ProjectView,
  rows: LayoutRow[],
  changed: () => void,
) {
  const targets = new Map<string, Set<string>>()

  for (const scene of view.scenes)
    for (const component of scene.components) {
      if (component.type !== 'encounter-view') continue

      for (const id of [component.encounter, ...Object.keys(component.childViews ?? {})]) {
        const scenes = targets.get(id) ?? new Set<string>()
        scenes.add(scene.id)
        targets.set(id, scenes)
      }
    }

  const c = ruleFormControls(document, () => {}, t)
  const panel = c.create('details')
  panel.className = 'ec-layout'
  const title = c.create('summary')
  title.textContent = t('ec.layout') + ' · ' + rows.length
  panel.append(title)

  for (const [index, row] of rows.entries()) {
    const info = c.create('p')
    info.textContent =
      t('ec.row') +
      ' ' +
      (row.row + 1) +
      ' · ' +
      row.instances.join(', ') +
      ' · ' +
      [row.heading, row.columns].filter(Boolean).join(' · ')
    info.append(
      c.button(t('et.remove'), () => {
        rows.splice(index, 1)
        changed()
      }),
    )
    panel.append(info)
  }

  if (!targets.size) return
  const note = c.create('p')
  note.textContent = t('ec.layoutHelp')
  const options = c.create('div')
  options.className = 'ec-targets'
  panel.append(note, options)
  const selected = new Set<string>()

  for (const [id, scenes] of targets) {
    const input = c.create('input')
    input.type = 'checkbox'
    input.dataset.layoutTarget = id
    input.addEventListener('change', () => (input.checked ? selected.add(id) : selected.delete(id)))
    const label = c.create('label')
    label.append(input, id + ' · ' + scenes.size)
    label.title = [...scenes].join(', ')
    options.append(label)
  }

  const number = c.create('input')
  number.type = 'number'
  number.min = '1'
  number.max = '24'
  number.value = '1'
  const heading = c.create('input')
  heading.maxLength = 240
  heading.dataset.control = 'heading'
  const columns = c.create('input')
  columns.type = 'number'
  columns.min = '1'
  columns.max = '8'
  columns.dataset.control = 'columns'
  const fields = c.create('div')
  fields.className = 'ec-fields'
  fields.append(
    c.label(t('ec.row'), number),
    c.label(t('ec.heading'), heading),
    c.label(t('ec.columns'), columns),
  )
  const error = c.create('p')
  error.className = 'et-error'
  error.hidden = true

  const add = c.button(
    t('ec.stage'),
    () => {
      const result = layoutRowSchema.safeParse({
        type: 'encounter.layoutRow',
        instances: [...selected],
        row: Number(number.value) - 1,
        ...(heading.value.trim() && { heading: heading.value }),
        ...(columns.value && { columns: Number(columns.value) }),
      })

      if (!result.success) {
        error.textContent = templateIssue(result.error)
        error.hidden = false

        return
      }

      rows.push(result.data)
      changed()
    },
    rows.length >= 63,
  )

  add.dataset.control = 'stage'
  panel.append(fields, error, add)

  for (const input of panel.querySelectorAll('input')) input.dataset.draftExclude = ''

  return panel
}

export function previewPanel(
  document: Document,
  t: Translate,
  review: EncounterPreview,
  commit: () => void,
  pageChanges?: (offset: number) => void,
) {
  const c = ruleFormControls(document, () => {}, t)
  const panel = c.create('section')
  panel.className = 'ec-review'
  panel.tabIndex = -1

  const line = (value: string, kind = '') => {
    const p = c.create('p')
    p.textContent = value
    p.className = kind
    panel.append(p)
  }

  const title = c.create('h3')
  title.textContent = t('ec.title')
  panel.append(title)
  line(
    [
      t('ec.files') + ' ' + review.changedFiles.length,
      t('ec.affected') + ' ' + review.affected.length,
      t('ec.scenarios') + ' ' + review.scenarios.length,
    ].join('   ·   '),
  )

  for (const d of review.diagnostics)
    line([d.file, d.path.join('.'), d.message].join(' · '), 'et-error')

  if (!review.changedFiles.length && !review.diagnostics.length) line(t('ec.none'))

  for (const check of review.checks)
    if (check.status !== 'passed' || check.messages.length)
      line(
        check.id + ' · ' + check.status + ' · ' + check.messages.join(' · '),
        check.status === 'passed' ? 'et-warning' : 'et-error',
      )

  const fold = (label: string, values: string[], open = false) => {
    const details = c.create('details')
    details.open = open
    const summary = c.create('summary')
    summary.textContent = label
    const list = c.create('ul')

    for (const text of values) {
      const item = c.create('li')
      item.textContent = text
      list.append(item)
    }

    details.append(summary, list)
    panel.append(details)
  }

  if (review.changedFiles.length) {
    fold(t('ec.files'), review.changedFiles, true)
    const offset = review.offset ?? 0
    line(
      t('ec.diff') +
        ' · ' +
        (offset + 1) +
        '–' +
        (offset + review.changes.length) +
        ' / ' +
        review.changeCount,
    )
    const groups = new Map<string, string[]>()

    for (const d of review.changes) {
      const key = [
        d.file,
        d.action,
        d.scope && t(d.scope === 'local' ? 'ec.local' : 'ec.inherited'),
      ]
        .filter(Boolean)
        .join(' · ')

      const group = groups.get(key) ?? []
      group.push(
        (d.kind === 'reorder' ? t('ec.reorder') + ' · ' : '') +
          d.path +
          '   ' +
          d.before +
          ' → ' +
          d.after,
      )
      groups.set(key, group)
    }

    for (const [name, rows] of groups) fold(name, rows)

    if (pageChanges && review.previewId) {
      if (offset > 0)
        panel.append(
          c.button(t('ec.previous'), () =>
            pageChanges(Math.max(0, offset - (review.limit ?? 100))),
          ),
        )

      if (review.nextOffset != null)
        panel.append(c.button(t('ec.next'), () => pageChanges(review.nextOffset!)))
    }
  }

  if (review.affected.length)
    fold(
      t('ec.affected'),
      review.affected.map((item) =>
        [
          item.id + ' → ' + item.definition,
          item.reasons.map((reason) => t(`ec.${reason}`)).join(', '),
          item.libraries.join(' → '),
          item.children.length ? t('encounterField.calls') + ' · ' + item.children.join(', ') : '',
          ...item.inherited,
          ...item.layoutFiles,
        ]
          .filter(Boolean)
          .join('\n'),
      ),
      true,
    )

  if (review.scenarios.length) {
    const checks = new Map(review.checks.map((item) => [item.id, item.status]))
    fold(
      t('ec.scenarios') + ' · ' + review.checks.length + ' / ' + review.scenarios.length,
      review.scenarios.map((id) => id + ' · ' + (checks.get(id) ?? t('ec.unchecked'))),
    )
  }

  if (review.previewId) {
    line(t('ec.commitHelp'))
    const button = c.button(t('ec.commit'), commit)
    button.dataset.control = 'commit'
    button.className = 'primary'
    panel.append(button)
  }

  return panel
}
