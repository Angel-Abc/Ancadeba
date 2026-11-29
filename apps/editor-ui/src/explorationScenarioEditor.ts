import { z } from 'zod'
import type { EditorCommand, ProjectView } from '@ancadeba/editor-core'
import { runExplorationScenario, type ExplorationReplayResult } from '@ancadeba/game-runtime'
import {
  explorationScenarioIdSchema,
  explorationScenarioSchema,
  type SceneDefinition,
} from '@ancadeba/schemas'
import type { Translate } from '@ancadeba/utilities'
import type { ConfirmAction } from './editorConfirmation.js'
import { registerEditorDraft } from './editorDraftState.js'
import { explorationProject } from './explorationProject.js'
import { explorationStepForm, positionFields } from './explorationStepForm.js'
import { markSaveButton, saveStatus } from './formSaveStatus.js'
import type { ProjectSectionParticipant } from './projectSectionRegistry.js'
import { languageWatcher, ruleFormControls } from './ruleFormControls.js'

const draftSchema = z.object({
  sceneId: z.string(),
  selected: z.string(),
  id: z.string(),
  scenario: explorationScenarioSchema,
})

type Draft = z.infer<typeof draftSchema>

export function explorationScenarioEditor(
  root: HTMLElement,
  t: Translate,
  save: (command: EditorCommand) => Promise<void>,
  refreshDrafts: () => void,
  confirmDelete: ConfirmAction,
): ProjectSectionParticipant {
  let view: ProjectView | undefined
  let path: string | undefined
  let scene: SceneDefinition | undefined
  let draft: Draft | undefined
  let dirty = false
  let busy = false
  let generation = 0

  let pending:
    | Extract<
        EditorCommand,
        { type: 'scene.upsertExplorationScenario' | 'scene.removeExplorationScenario' }
      >
    | undefined

  const c = ruleFormControls(root.ownerDocument, edited, t)
  const languageChanged = languageWatcher(t)
  const output = c.create('div')
  output.setAttribute('aria-live', 'polite')
  let controls: HTMLFieldSetElement | undefined
  let picker: HTMLSelectElement | null = null
  let newButton: HTMLButtonElement | undefined
  let removeButton: HTMLButtonElement | undefined

  function invalidate() {
    generation++
    output.replaceChildren()
  }

  function edited() {
    dirty = true
    invalidate()
    updateButtons()
    refreshDrafts()
  }

  function updateButtons() {
    if (controls) controls.disabled = busy

    if (picker) picker.disabled = dirty

    if (newButton) newButton.disabled = dirty

    if (removeButton) removeButton.disabled = dirty || !draft?.selected
  }

  function choose(id?: string) {
    const saved = scene?.explorationScenarios
    const selected = id ?? Object.keys(saved ?? {})[0]
    const scenario = selected && saved?.[selected]
    draft =
      scene && selected && scenario
        ? { sceneId: scene.id, selected, id: selected, scenario: structuredClone(scenario) }
        : undefined
    dirty = false
    invalidate()
    draw()
  }

  function create() {
    if (!scene || dirty) return

    const mapView =
      scene.components.find((component) => component.type === 'map-view' && component.playerSpawn)
        ?.id ?? ''

    draft = {
      sceneId: scene.id,
      selected: '',
      id: '',
      scenario: {
        label: '',
        mapView,
        steps: [{ id: 'step-1', command: { type: 'move', direction: 'east' } }],
      },
    }
    edited()
    draw()
  }

  function present(label: string, result: ExplorationReplayResult) {
    const heading = c.create('h4')
    heading.textContent =
      label + ' · ' + t(`combat.scenarios.${result.status}`) + ' · ' + result.elapsedMs + ' ms'
    output.append(heading)

    if (result.error && !result.steps.length) output.append(result.error)
    const list = c.create('ol')

    for (const step of result.steps) {
      const item = c.create('li')
      item.append(step.id + ' · ' + step.elapsedMs + ' ms')

      if (step.error) item.append(' · ' + step.error)
      const checks = c.create('ul')

      for (const { check, expected, actual, passed } of step.checks) {
        const row = c.create('li')

        const subject =
          check.type === 'state'
            ? check.path.join('.')
            : check.type === 'action-count'
              ? check.action
              : check.type === 'object-position'
                ? check.object
                : check.type === 'route'
                  ? JSON.stringify(check.to)
                  : check.type === 'visibility'
                    ? JSON.stringify(check.position)
                    : ''

        row.textContent = [
          t(passed ? 'combat.scenarios.passed' : 'combat.scenarios.failed'),
          t(`exploration.${check.type}`),
          subject,
          t('combat.scenarios.value') + ' ' + JSON.stringify(expected),
          t('exploration.actual') + ' ' + JSON.stringify(actual),
        ]
          .filter(Boolean)
          .join(' · ')
        checks.append(row)
      }

      item.append(checks)
      list.append(item)
    }

    output.append(list)
  }

  function showError(error: unknown) {
    output.textContent =
      error instanceof z.ZodError
        ? error.issues.map((issue) => issue.path.join('.') + ' ' + issue.message).join('\n')
        : error instanceof Error
          ? error.message
          : String(error)
  }

  async function replay(all: boolean) {
    invalidate()
    const token = generation

    if (!view || !scene) return

    try {
      const entries = all
        ? Object.values(scene.explorationScenarios ?? {})
        : [explorationScenarioSchema.parse(draft?.scenario)]

      const game = explorationProject(view)
      const sceneId = scene.id

      for (const scenario of entries) {
        const result = await runExplorationScenario(game, sceneId, scenario)

        if (token !== generation) return
        present(scenario.label, result)
      }
    } catch (error) {
      if (token === generation) showError(error)
    }
  }

  async function persist(remove = false) {
    if (!draft || !scene || busy) return
    invalidate()

    try {
      const scenarioId = explorationScenarioIdSchema.parse(draft.id)
      const sceneId = scene.id

      if (!draft.selected && Object.hasOwn(scene.explorationScenarios ?? {}, scenarioId))
        throw new Error(t('exploration.duplicate'))

      if (remove) {
        const token = generation

        if (
          !(await confirmDelete(t('exploration.confirmDelete', { id: scenarioId }))) ||
          token !== generation
        )
          return
      }

      const command: NonNullable<typeof pending> = remove
        ? { type: 'scene.removeExplorationScenario', sceneId, scenarioId }
        : {
            type: 'scene.upsertExplorationScenario',
            sceneId,
            scenarioId,
            scenario: explorationScenarioSchema.parse(draft.scenario),
          }

      pending = command
      await save(command)

      if (pending === command) pending = undefined
    } catch (error) {
      showError(error)
    }
  }

  function draw() {
    if (!scene) return
    const saved = Object.entries(scene.explorationScenarios ?? {})
    newButton = c.button(t('exploration.new'), create)

    const selection = c.select(
      t('combat.scenarios.select'),
      draft?.selected ?? '',
      [['', t('combat.scenarios.choose')], ...saved.map(([id, s]) => [id, s.label] as const)],
      (id) => choose(id),
      false,
    )

    picker = selection.querySelector('select')
    controls = c.group(
      t('exploration.heading'),
      c.row(
        selection,
        newButton,
        c.button(t('combat.scenarios.runAll'), () => void replay(true), !saved.length),
      ),
    )
    const model = draft

    if (model) {
      const { scenario } = model
      const id = c.input(t('metadata.id'), model.id, (v) => (model.id = v))
      const idField = id.querySelector('input')

      if (idField) idField.readOnly = Boolean(model.selected)
      controls.append(
        c.row(
          id,
          c.input(t('combat.scenarios.name'), scenario.label, (v) => (scenario.label = v)),
        ),
        c.select(
          t('exploration.view'),
          scenario.mapView,
          scene.components
            .filter(
              (component) =>
                component.type === 'map-view' &&
                component.interactive !== false &&
                component.playerSpawn,
            )
            .map(({ id }) => id),
          (v) => (scenario.mapView = v),
        ),
        c.select(
          t('combat.scenarios.setup'),
          scenario.start ? 'tile' : 'spawn',
          [
            ['spawn', t('exploration.spawn')],
            ['tile', t('exploration.tile')],
          ],
          (mode) => {
            if (mode === 'tile') scenario.start = { position: { x: 0, y: 0 } }
            else delete scenario.start
            draw()
          },
        ),
      )
      const start = scenario.start

      if (start)
        controls.append(
          c.select(
            t('exploration.startMap'),
            start.map ?? '',
            [['', t('exploration.viewMap')], ...Object.keys(view?.maps ?? {})],
            (v) => {
              if (v) start.map = v
              else delete start.map
            },
          ),
          positionFields(c, start.position),
        )
      controls.append(
        ...scenario.steps.map((_, i) => explorationStepForm(c, scenario.steps, i, draw)),
      )
      controls.append(
        c.button(
          t('combat.scenarios.addStep'),
          () => {
            let i = scenario.steps.length + 1

            while (scenario.steps.some((s) => s.id === 'step-' + i)) i++
            scenario.steps.push({ id: 'step-' + i, command: { type: 'move', direction: 'east' } })
            c.unfold('step-' + (scenario.steps.length - 1))
            edited()
            draw()
          },
          scenario.steps.length >= 100,
        ),
      )
      removeButton = c.button(t('exploration.delete'), () => void persist(true))
      controls.append(
        c.row(
          c.button(t('exploration.replay'), () => void replay(false)),
          markSaveButton(c.button(t('exploration.save'), () => void persist())),
          saveStatus(root.ownerDocument, t, () => dirty),
          c.button(t('combat.scenarios.discard'), () => {
            choose(model.selected || undefined)
            refreshDrafts()
          }),
          removeButton,
        ),
      )
    }

    controls.append(output)
    root.replaceChildren(controls)
    updateButtons()
  }

  registerEditorDraft(
    root,
    'exploration-scenarios',
    draftSchema,
    () => (dirty ? draft : undefined),
    (restored) => {
      draft = restored
      scene = view?.scenes.find(({ id }) => id === restored.sceneId)
      edited()
      draw()
    },
  )

  return {
    id: 'exploration-scenarios',
    role: 'adjunct',
    matches: ({ node, scene: active }) => node.kind === 'scene' && active?.type === 'game',
    hasDrafts: () => dirty,
    draftLocations: () => (draft ? [{ key: 'scene:' + draft.sceneId }] : []),
    canNavigate: ({ node }) => !dirty || node.kind !== 'scene' || node.id === draft?.sceneId,
    setVisible(visible) {
      root.hidden = !visible
    },
    activate({ scene: active }) {
      if (scene?.id === active?.id) return
      scene = active
      choose()
    },
    render(state, replaceFields) {
      const changed = path !== state.path || view?.revision !== state.view?.revision
      const translated = languageChanged()
      view = state.view
      busy = state.busy

      if (path !== state.path || (replaceFields && !state.preserveDrafts)) {
        path = state.path
        scene = undefined
        draft = undefined
        dirty = false
        pending = undefined
        invalidate()
      } else if (scene && (changed || translated || (pending && replaceFields))) {
        scene = view?.scenes.find(({ id }) => id === scene?.id)
        invalidate()

        if (pending && state.lastCommand === pending.type && !state.error && replaceFields) {
          choose(
            pending.type === 'scene.upsertExplorationScenario' ? pending.scenarioId : undefined,
          )
        } else if (!dirty) choose(draft?.selected)
        else draw()
      }

      updateButtons()
    },
    dispose: invalidate,
  }
}
