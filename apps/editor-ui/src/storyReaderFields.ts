import type { ProjectView } from '@ancadeba/editor-core'
import type { StoryReaderComponentDefinition } from '@ancadeba/schemas'
import { translationChoices, type RuleFormControls } from './ruleFormControls.js'

export function storyReaderFields(
  controls: RuleFormControls,
  view: ProjectView,
  draft: StoryReaderComponentDefinition,
  selection: { page: number },
  render: () => void,
) {
  const { t, input, translation, button } = controls
  const keys = translationChoices(view)
  const { pages } = draft
  selection.page = Math.min(selection.page, pages.length - 1)
  const index = selection.page
  const page = pages[index]!
  const body = controls.create('textarea')
  body.rows = 7
  body.value = page.text
  body.addEventListener('input', () => {
    page.text = body.value
    controls.markEdited()
  })

  const edited = (at: number) => {
    selection.page = at
    controls.markEdited()
    render()
  }

  const move = (to: number) => {
    pages.splice(index, 1)
    pages.splice(to, 0, page)
    edited(to)
  }

  return [
    input(t('form.label'), draft.label, (value) => {
      draft.label = value
    }),
    translation(t('form.labelTranslation'), draft.labelKey ?? '', keys, (value) => {
      draft.labelKey = value || undefined
    }),
    controls.select(
      t('reader.page'),
      String(index),
      pages.map((_, i) => [String(i), String(i + 1)] as const),
      (value) => {
        selection.page = Number(value)
        render()
      },
      false,
    ),
    input(t('reader.heading'), page.title ?? '', (value) => {
      page.title = value || undefined
    }),
    translation(t('reader.headingTranslation'), page.titleKey ?? '', keys, (value) => {
      page.titleKey = value || undefined
    }),
    controls.label(t('reader.body'), body),
    translation(t('component.textTranslation'), page.textKey ?? '', keys, (value) => {
      page.textKey = value || undefined
    }),
    controls.row(
      button(t('reader.add'), () => {
        pages.splice(index + 1, 0, { text: '' })
        edited(index + 1)
      }),
      button(t('rules.moveUp'), () => move(index - 1), index === 0),
      button(t('rules.moveDown'), () => move(index + 1), index === pages.length - 1),
      button(
        t('reader.remove'),
        () => {
          pages.splice(index, 1)
          edited(Math.min(index, pages.length - 1))
        },
        pages.length === 1,
      ),
    ),
  ]
}
