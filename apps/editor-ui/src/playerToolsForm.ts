import { playerToolsSchema, type PlayerTools } from '@ancadeba/schemas'
import type { Translate } from '@ancadeba/utilities'

export const toolFields = [
  'tool-checkpoint',
  'tool-capture',
  'tool-restore',
  'tool-controls',
  'tool-tracking',
  'tool-inspector',
  'tool-galleries',
]

export function fillTools(
  tools: PlayerTools | undefined,
  set: (id: string, value: string) => void,
) {
  const { checkpoint, playtest, artwork } = tools ?? {}
  const { controls, ...options } = playtest ?? {}
  set('tool-checkpoint', checkpoint?.label ?? '')
  set('tool-capture', checkpoint?.captureScenes.join(', ') ?? '')
  set('tool-restore', checkpoint?.restoreScenes.join(', ') ?? '')
  set('tool-controls', controls?.join(', ') ?? '')
  set('tool-tracking', Object.keys(options).length ? JSON.stringify(options, null, 2) : '')
  set('tool-inspector', artwork?.label ?? '')
  set('tool-galleries', artwork ? JSON.stringify(artwork.galleries, null, 2) : '')
}

export function readTools(value: (id: string) => string, t: Translate) {
  const list = (id: string) =>
    value(id)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

  const label = value('tool-checkpoint').trim()
  const captureScenes = list('tool-capture')
  const restoreScenes = list('tool-restore')
  const controls = list('tool-controls')
  const options = value('tool-tracking').trim()
  const inspector = value('tool-inspector').trim()
  const groups = value('tool-galleries').trim()
  let invalid = 'playerTools.tracking'

  try {
    const mapping: unknown = JSON.parse(options || '{}')

    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || 'controls' in mapping)
      return { error: t('playerTools.invalid') + ' ' + t(invalid) }

    invalid = 'playerTools.galleries'
    const galleries: unknown = JSON.parse(groups || '[]')

    const parsed = playerToolsSchema.safeParse({
      ...((label || captureScenes.length || restoreScenes.length) && {
        checkpoint: { label, captureScenes, restoreScenes },
      }),
      ...((controls.length || options) && { playtest: { ...mapping, controls } }),
      ...((inspector || groups) && { artwork: { label: inspector, galleries } }),
    })

    if (!parsed.success)
      return {
        error: parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('\n'),
      }

    return { data: Object.keys(parsed.data).length ? parsed.data : null }
  } catch {
    return { error: t('playerTools.invalid') + ' ' + t(invalid) }
  }
}
