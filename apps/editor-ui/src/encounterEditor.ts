import {
  blankEncounters,
  createChallenge,
  exportEncounterTemplate,
  importEncounterTemplate,
  instantiateEncounter,
  templateRootSchema,
  previewChangesSchema,
  layoutRowSchema,
  type EncounterPreview,
  type LayoutRow,
  type ProjectView,
  type TemplateRoot,
} from '@ancadeba/editor-core'
import {
  encounterDocumentSchema,
  encounterProjectSchema,
  encounterProjectSourceSchema,
  gameIdSchema,
} from '@ancadeba/schemas'
import type { ProjectEditorController } from './projectController.js'
import { previewPanel, sharedLayout } from './encounterReview.js'
import type { Translate } from '@ancadeba/utilities'
import { z } from 'zod'
import { registerEditorDraft } from './editorDraftState.js'
import { markSaveButton, saveStatus } from './formSaveStatus.js'
import type { ProjectSectionParticipant } from './projectSectionRegistry.js'
import { languageWatcher, ruleFormControls } from './ruleFormControls.js'
import { templateInspector, templateIssue } from './encounterInspector.js'

const draftSchema = z.object({
  extra: z.string().default(''),
  layouts: z.array(layoutRowSchema).default([]),
  revision: z.string().optional(),
  selection: templateRootSchema.optional(),
  tab: z.string(),
  source: z.string().optional(),
  project: z.string(),
  member: z.array(z.tuple([z.string(), z.string()])),
})

const sections = ['instances', 'definitions', 'libraries'] as const
const identity = ({ section, id }: TemplateRoot) => section + '.' + id

export function encounterEditor(
  root: HTMLElement,
  t: Translate,
  controller: Pick<ProjectEditorController, 'save' | 'previewEncounters' | 'commitEncounters'>,
  refreshDrafts: () => void,
): ProjectSectionParticipant {
  const document = root.ownerDocument
  const c = ruleFormControls(document, edited, t)
  const languageChanged = languageWatcher(t)
  const message = c.create('p')
  message.setAttribute('role', 'status')
  let member = new Map<string, string>()
  let path: string | undefined
  let view: ProjectView | undefined
  let project = blankEncounters()
  let selection: TemplateRoot | undefined
  let tab = ''
  let source: string | undefined
  let creating = false
  let dirty = false
  let saving = false
  let busy = false
  let generation = 0
  let revision = ''
  let extra = ''
  let layouts: LayoutRow[] = []
  let review: EncounterPreview | undefined
  let previewButton: HTMLButtonElement | undefined
  let saveButton: HTMLButtonElement | undefined
  let discardButton: HTMLButtonElement | undefined

  function report(summary: string, error = false) {
    message.className = error ? 'et-error' : 'et-note'
    message.textContent = summary
    message.hidden = !summary
  }

  function guard(work: () => void) {
    report('')

    try {
      work()
    } catch (error) {
      report(templateIssue(error), true)
    }
  }

  function edited() {
    generation++
    review = undefined
    root.querySelector('.ec-review')?.remove()

    if (previewButton) previewButton.disabled = false
    dirty = true
    report('')

    if (saveButton) saveButton.disabled = layouts.length > 0 || !!extra.trim()

    if (discardButton) discardButton.disabled = false
    refreshDrafts()
  }

  function entries() {
    return sections.flatMap((section) =>
      Object.keys(project[section]).map((id) => ({ section, id })),
    )
  }

  function reset() {
    generation++
    dirty = false
    revision = view?.revision ?? ''
    review = undefined
    layouts = []
    extra = ''
    source = undefined
    creating = false
    project = structuredClone(view?.encounters ?? blankEncounters())

    if (!selection || !Object.hasOwn(project[selection.section], selection.id)) {
      selection = entries()[0]
      tab = ''
    }

    report('')
  }

  // Parse only the selected entry when leaving the structured view. A broken reference can
  // be repaired on another tab, but the complete graph must validate before saving.
  function flush() {
    if (source === undefined || !selection) return
    const { section, id } = selection
    const input = encounterDocumentSchema.parse(JSON.parse(source))
    const entry = encounterProjectSourceSchema.shape[section].valueType.parse(input)
    Reflect.set(project[section], id, entry)
  }

  function go(target: TemplateRoot, next: string) {
    guard(() => {
      flush()
      source = undefined
      selection = target
      tab = next
      creating = false
      draw()
    })
  }

  function additional() {
    return extra.trim() ? previewChangesSchema.shape.commands.parse(JSON.parse(extra)) : []
  }

  function additionalPanel() {
    const panel = c.create('details')
    panel.className = 'ec-layout'
    const title = c.create('summary')
    title.textContent = t('ec.additional') + (extra.trim() ? ' •' : '')
    const note = c.create('p')
    note.textContent = t('ec.additionalHelp')
    const input = c.create('textarea')
    input.value = extra
    input.dataset.control = 'commands'
    input.spellcheck = false
    input.rows = 12
    input.addEventListener('input', () => {
      extra = input.value
      edited()
    })
    panel.append(title, note)
    const scenarios = project.scenarios

    if (scenarios && Object.keys(scenarios).length) {
      const ids = Object.keys(scenarios).sort()
      const field = c.select(t('ec.scenario'), ids[0]!, ids, () => {}, false)
      const select = field.querySelector('select')!
      select.dataset.control = 'scenario'

      const button = c.button(t('ec.include'), () =>
        guard(() => {
          const id = select.value
          const batch = additional()

          if (!batch.some((cmd) => cmd.type === 'encounter.upsertScenario' && cmd.id === id)) {
            batch.push({ type: 'encounter.upsertScenario', id, scenario: scenarios[id]! })
            extra = JSON.stringify(batch, null, 2)
            input.value = extra
            edited()
          }

          input.focus()
        }),
      )

      button.dataset.control = 'include'
      panel.append(field, button)
    }

    const label = c.label(t('ec.commands'), input)
    panel.addEventListener('toggle', () => {
      if (panel.open) panel.append(label)
      else label.remove()
    })

    return panel
  }

  function preview() {
    guard(() => {
      if (!dirty || busy || saving || !view) return
      flush()

      const commands = previewChangesSchema.shape.commands.parse([
        { type: 'encounter.replaceProject', project },
        ...layouts,
        ...additional(),
      ])

      const token = ++generation
      review = undefined
      void controller.previewEncounters(revision, commands).then((next) => {
        if (token !== generation) return
        review = next
        draw()
        const panel = root.querySelector<HTMLElement>('.ec-review')
        panel?.focus({ preventScroll: true })
        panel?.scrollIntoView({ block: 'start' })
      })
    })
  }

  function pageChanges(offset: number) {
    if (!review?.previewId || busy || saving) return
    const token = ++generation
    void controller
      .previewEncounters(revision, { previewId: review.previewId, offset })
      .then((next) => {
        if (token !== generation || !next) return
        review = next
        draw()
        root.querySelector<HTMLElement>('.ec-review')?.focus()
      })
  }

  function commit() {
    if (!review?.previewId || !dirty || busy || saving) return
    saving = true
    const id = review.previewId
    review = undefined
    void controller.commitEncounters(revision, id).finally(() => {
      saving = false

      if (dirty) draw()
    })
  }

  function saveDraft() {
    guard(() => {
      if (!dirty || busy || saving || layouts.length || extra.trim() || review) return

      if (view?.revision !== revision) throw new Error(t('ec.stale'))
      flush()
      const valid = encounterProjectSchema.parse(project)
      saving = true
      void controller.save({ type: 'encounter.replaceProject', project: valid }).finally(() => {
        saving = false
      })
    })
  }

  function share() {
    guard(() => {
      if (!selection) return
      flush()
      const bundle = exportEncounterTemplate(project, selection)
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = c.create('a')
      a.download = selection.id + '.encounter.json'
      a.href = url
      a.click()
      document.defaultView?.setTimeout(() => URL.revokeObjectURL(url), 1000)
      draw()
      report(t('et.shared', { id: selection.id }))
    })
  }

  async function importFile(file: File) {
    const token = ++generation

    try {
      if (file.size > 4 * 1024 * 1024) throw new Error(t('et.size'))
      const text = await file.text()

      if (token !== generation || busy) return
      flush()
      const result = importEncounterTemplate(project, JSON.parse(text))
      project = result.project
      source = undefined
      selection = result.root
      tab = ''
      creating = false
      edited()
      draw()
      report(t('et.imported', { id: result.root.id }))
    } catch (error) {
      if (token === generation) report(templateIssue(error), true)
    }
  }

  function createPanel() {
    const card = c.create('div')
    card.className = 'et-create'
    const options = entries()

    const bases: [string, string][] = [
      ['challenge', t('et.challenge')],
      ['library', t('et.library')],
    ]

    for (const entry of options) {
      const label =
        entry.section === 'libraries'
          ? t('et.fromLibrary')
          : entry.section === 'definitions'
            ? t('et.fromDefinition')
            : t('et.fromInstance')

      bases.push([identity(entry), label + ' · ' + entry.id])
    }

    let choice = selection ? identity(selection) : 'challenge'
    const base = c.select(t('et.start'), choice, bases, (v) => (choice = v), false)
    base.querySelector('select')!.dataset.control = 'base'
    let name = ''

    const idField = ruleFormControls(document, () => {}, t).input(
      t('et.newId'),
      name,
      (v) => (name = v.trim()),
    )

    const input = idField.querySelector('input')!
    input.dataset.control = 'new-id'
    input.dataset.draftExclude = ''

    const add = c.button(t('et.create'), () =>
      guard(() => {
        flush()

        if (!gameIdSchema.safeParse(name).success) throw new Error(t('et.invalidId'))
        const original = options.find((entry) => identity(entry) === choice)
        let section: TemplateRoot['section'] = 'instances'

        if (choice === 'challenge') project = createChallenge(project, name)
        else if (choice === 'library' || original?.section === 'libraries') {
          section = original ? 'definitions' : 'libraries'

          if (Object.hasOwn(project[section], name)) throw new Error(t('et.invalidId'))
          project[section][name] = original ? { uses: [original.id] } : {}
        } else if (original) project = instantiateEncounter(project, original, name)
        else throw new Error(t('et.invalidId'))
        edited()
        go({ section, id: name }, '')
      }),
    )

    add.dataset.control = 'create'
    const hint = c.create('p')
    hint.textContent = t('et.newHelp')
    card.append(base, idField, hint, add)

    if (selection)
      card.append(
        c.button(t('et.cancel'), () => {
          creating = false
          draw()
        }),
      )

    return card
  }

  function draw() {
    if (!view || root.hidden) return

    if (view.game?.encounters && !view.encounters) {
      root.replaceChildren(message)
      report(t('et.repair'), true)

      return
    }

    const bar = c.create('div')
    bar.className = 'save-bar'
    saveButton = markSaveButton(
      c.button(t('et.save'), saveDraft, !dirty || !!layouts.length || !!extra.trim() || !!review),
    )
    saveButton.dataset.control = 'save'
    discardButton = c.button(
      t('et.discard'),
      () => {
        reset()
        draw()
        refreshDrafts()
      },
      !dirty,
    )
    previewButton = c.button(t('ec.preview'), preview, !dirty)
    previewButton.dataset.control = 'review'
    bar.append(
      previewButton,
      saveButton,
      discardButton,
      saveStatus(document, t, () => dirty),
    )
    const picker = c.create('div')
    picker.className = 'et-toolbar'
    const items = entries()
    const current = selection

    if (current) {
      const labels = {
        instances: t('et.instances'),
        definitions: t('et.definitions'),
        libraries: t('et.libraries'),
      }

      const field = c.select(
        t('et.template'),
        identity(current),
        items.map((entry) => [identity(entry), labels[entry.section] + ' · ' + entry.id] as const),
        (v) => {
          const item = items.find((entry) => identity(entry) === v)

          if (item) go(item, '')

          if (selection === current) field.querySelector('select')!.value = identity(current)
        },
        false,
      )

      field.querySelector('select')!.dataset.control = 'template'
      picker.append(field)
    }

    const add = c.button(t('et.new'), () =>
      guard(() => {
        flush()
        source = undefined
        creating = !creating
        draw()
      }),
    )

    add.className = 'primary'
    add.dataset.control = 'new'

    if (current) picker.append(add)
    const file = c.create('input')
    file.type = 'file'
    file.accept = '.json,application/json'
    file.hidden = true
    file.addEventListener('change', () => {
      const selected = file.files?.[0]
      file.value = ''

      if (selected) void importFile(selected)
    })
    picker.append(
      c.button(t('et.import'), () => file.click()),
      file,
    )

    if (current) {
      const transfer = c.button(t('et.export'), share)
      transfer.dataset.control = 'export'
      picker.append(transfer)
    }

    root.replaceChildren(bar, message)

    if (review) root.append(previewPanel(document, t, review, commit, pageChanges))

    const layout = sharedLayout(document, t, view, layouts, () => {
      edited()
      draw()
    })

    if (layout) root.append(layout)
    root.append(additionalPanel(), picker)

    if (creating || !selection) root.append(createPanel())

    if (!current) return
    const tools = c.create('div')
    tools.className = 'et-modes'
    const mode = c.button(t('et.visual'), () => go(current, tab))
    mode.setAttribute('aria-pressed', String(source === undefined))

    const code = c.button(t('et.source'), () => {
      source ??= JSON.stringify(project[current.section][current.id], null, 2)
      draw()
    })

    code.dataset.control = 'source'
    mode.dataset.control = 'visual'
    code.setAttribute('aria-pressed', String(source !== undefined))

    const check = c.button(t('et.check'), () =>
      guard(() => {
        flush()
        encounterProjectSchema.parse(project)
        report(t('et.valid'))
      }),
    )

    check.dataset.control = 'validate'
    tools.append(mode, code, check)
    root.append(tools)

    if (source !== undefined) {
      const text = c.create('textarea')
      text.value = source
      text.spellcheck = false
      text.rows = 24
      text.addEventListener('input', () => {
        source = text.value
        edited()
      })
      root.append(c.label(identity(current), text))
    } else
      root.append(templateInspector(document, t, project, current, tab, member, edited, draw, go))
  }

  // Keep the entire detached draft together, including unfinished structured text.
  registerEditorDraft(
    root,
    'encounters',
    draftSchema,
    () =>
      dirty
        ? {
            extra,
            layouts,
            revision,
            project: JSON.stringify(project),
            selection,
            source,
            tab,
            member: [...member],
          }
        : undefined,
    (restored) => {
      project = encounterDocumentSchema
        .pipe(encounterProjectSourceSchema)
        .parse(JSON.parse(restored.project))
      extra = restored.extra
      layouts = restored.layouts
      revision = restored.revision ?? view?.revision ?? ''
      selection = restored.selection

      if (selection && !Object.hasOwn(project[selection.section], selection.id))
        selection = entries()[0]
      tab = restored.tab
      member = new Map(restored.member)
      source = restored.source
      edited()
      draw()
    },
  )

  return {
    id: 'encounters',
    role: 'primary',
    matches: ({ node, resource }) =>
      node.section === 'encounters' || resource?.editSection === 'encounters',
    hasDrafts: () => dirty,
    setVisible(visible) {
      root.hidden = !visible
    },
    activate() {
      draw()
    },
    refresh() {},
    render(state, replaceFields) {
      const changed = path !== state.path
      const translated = languageChanged()
      path = state.path
      view = state.view
      busy = state.busy
      root.inert = busy

      if (changed) {
        selection = undefined
        member.clear()
      }

      const saved =
        saving && !state.error && state.lastCommand === 'encounter.replaceProject' && replaceFields

      if (changed || saved || (replaceFields && (!state.preserveDrafts || !dirty))) {
        reset()
        draw()

        if (saved) report(t('et.saved'))
      } else if (translated) draw()
    },
    dispose() {
      generation++
    },
  }
}
