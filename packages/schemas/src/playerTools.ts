import { z } from 'zod'
import { gameIdSchema as id } from './gameId.js'
import type { SceneDefinition } from './scene.js'

const label = z.string().trim().min(1).max(100)
const ids = z.array(id).refine((a) => a.length === new Set(a).size, 'Use each identifier once')
const scenes = ids.min(1)

const condition = z.strictObject({
  field: id,
  equals: z.union([z.boolean(), z.string(), z.number()]),
})

export const playerToolsSchema = z.strictObject({
  checkpoint: z
    .strictObject({
      label,
      captureScenes: scenes,
      restoreScenes: scenes,
    })
    .optional(),
  playtest: z
    .strictObject({
      controls: scenes,
      milestones: z
        .array(z.strictObject({ scene: id, label, when: condition.optional() }))
        .optional(),
      activities: z.array(z.strictObject({ name: id, scenes })).optional(),
      excludedScenes: ids.optional(),
      optionalScenes: ids.optional(),
      optionalWhen: z.strictObject({ scenes, field: id, values: scenes }).optional(),
      retryScenes: ids.optional(),
      retryEnd: ids.optional(),
      fields: ids.max(64).optional(),
    })
    .optional(),
  artwork: z
    .strictObject({
      label,
      galleries: z
        .array(
          z.strictObject({
            scenes,
            items: z
              .array(
                z.strictObject({ component: id, caption: id.optional(), label: label.optional() }),
              )
              .min(1),
          }),
        )
        .min(1),
    })
    .optional(),
})

export type PlayerTools = z.infer<typeof playerToolsSchema>

export type PlaytestConfig = NonNullable<PlayerTools['playtest']>

export function playerToolIssues(
  tools: PlayerTools | undefined,
  available: ReadonlyMap<string, SceneDefinition>,
) {
  const issues: { path: (string | number)[]; message: string }[] = []

  const check = (keys: string[] | undefined, ...path: (string | number)[]) => {
    keys?.forEach((key, i) => {
      if (!available.has(key)) issues.push({ path: [...path, i], message: 'Missing scene ' + key })
    })
  }

  const checkpoint = tools?.checkpoint
  check(checkpoint?.captureScenes, 'checkpoint', 'captureScenes')
  check(checkpoint?.restoreScenes, 'checkpoint', 'restoreScenes')
  checkpoint?.captureScenes.forEach((key, i) => {
    if (available.get(key)?.type === 'stand-alone')
      issues.push({
        path: ['checkpoint', 'captureScenes', i],
        message: 'Capture requires a playable scene.',
      })
  })

  const play = tools?.playtest

  if (play) {
    for (const key of [
      'controls',
      'excludedScenes',
      'optionalScenes',
      'retryScenes',
      'retryEnd',
    ] as const)
      check(play[key], 'playtest', key)
    check(play.optionalWhen?.scenes, 'playtest', 'optionalWhen', 'scenes')
    play.activities?.forEach((a, i) => check(a.scenes, 'playtest', 'activities', i, 'scenes'))
    play.milestones?.forEach((m, i) => {
      if (!available.has(m.scene))
        issues.push({
          path: ['playtest', 'milestones', i, 'scene'],
          message: 'Missing scene ' + m.scene,
        })
    })
  }

  const used = new Set<string>()
  tools?.artwork?.galleries.forEach((gallery, i) => {
    check(gallery.scenes, 'artwork', 'galleries', i, 'scenes')

    for (const name of gallery.scenes) {
      const scene = available.get(name)

      if (!scene) continue

      if (used.has(name))
        issues.push({
          path: ['artwork', 'galleries', i, 'scenes'],
          message: 'Only one artwork gallery per scene: ' + name,
        })
      used.add(name)
      gallery.items.forEach((item, j) => {
        const component = scene.components.find((c) => c.id === item.component)
        const path = ['artwork', 'galleries', i, 'items', j]

        if (!component || !['graphic', 'text', 'background-image'].includes(component.type))
          issues.push({
            path: [...path, 'component'],
            message: 'Choose artwork in ' + name + ': ' + item.component,
          })

        if (
          item.caption &&
          !scene.components.some((c) => c.id === item.caption && c.type === 'text')
        )
          issues.push({
            path: [...path, 'caption'],
            message: 'Choose a text caption in ' + name + ': ' + item.caption,
          })
      })
    }
  })

  return issues
}
