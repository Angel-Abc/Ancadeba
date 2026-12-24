import { describe, expect, it } from 'vite-plus/test'
import { PlaytestRecorder } from '@ancadeba/game-runtime'
import { playerToolsSchema, playerToolIssues, sceneSchema } from '@ancadeba/schemas'
import { fillTools, readTools } from '../apps/editor-ui/src/playerToolsForm.js'

describe('playtest reports', () => {
  it('counts active time, retries and optional segments, and limits state to public fields', () => {
    let time = 0

    const recorder = new PlaytestRecorder(
      'journey',
      {
        controls: ['title'],
        excludedScenes: ['title'],
        milestones: [
          { scene: 'road', label: 'gate', when: { field: 'gate', equals: true } },
          { scene: 'road', label: 'begin' },
        ],
        fields: ['count'],
        activities: [{ name: 'explore', scenes: ['road'] }],
        optionalWhen: { scenes: ['hunt'], field: 'path', values: ['side'] },
        retryScenes: ['lost'],
        retryEnd: ['road'],
      },
      () => time,
    )

    const data = {
      count: 0,
      path: 'side',
      gate: false,
      secret: 'never include',
    }

    const read = (key: string) => Object.entries(data).find(([field]) => key === field)?.[1]
    recorder.enter('title', read)
    time = 10
    recorder.enter('road', read)
    time = 30
    recorder.visibility(true)
    time = 90
    recorder.action('hidden')
    recorder.visibility(false)
    recorder.action('take')
    time = 93
    recorder.pause(true)
    recorder.enter('private', read)
    time = 293
    recorder.enter('hunt', read)
    recorder.pause(false)
    time = 300
    recorder.enter('lost', read)
    time = 312
    data.gate = true
    recorder.enter('road', read)
    recorder.enter('road', read)
    const report = recorder.report()
    expect(report.clock).toBe(42)
    expect(report.totals).toEqual({ main: { explore: 23, retry: 12 }, optional: { other: 7 } })
    expect(report.attempts).toEqual([{ name: 'lost', at: 30 }])
    expect(report.milestones).toEqual([
      { name: 'begin', at: 0 },
      { name: 'gate', at: 42 },
    ])
    expect(report.events.map((e) => e.action)).toContain('take')
    expect(report.visits.every((v) => Object.keys(v.fields).join() === 'count')).toBe(true)
    expect(JSON.stringify(report)).not.toMatch(/never include|hidden|private|secret/)
  })
})

describe('player tool authoring', () => {
  const config = {
    checkpoint: { label: 'Camp', captureScenes: ['start'], restoreScenes: ['title'] },
    playtest: { controls: ['title', 'menu'], activities: [{ name: 'fight', scenes: ['battle'] }] },
    artwork: {
      label: 'Look',
      galleries: [{ scenes: ['battle'], items: [{ component: 'foe', caption: 'name' }] }],
    },
  }

  it('round-trips the editor form and reports malformed settings before submission', () => {
    const inputs = new Map<string, string>()

    const read = () =>
      readTools(
        (id) => inputs.get(id) ?? '',
        (key) => key,
      )

    fillTools(config, (id, value) => inputs.set(id, value))
    expect(read()).toEqual({ data: config })
    inputs.set('tool-galleries', '[')
    expect(read().error).toContain('playerTools.galleries')
    inputs.clear()
    expect(read()).toEqual({ data: null })
    expect(playerToolsSchema.safeParse({ playtest: { controls: ['a', 'a'] } }).success).toBe(false)
  })
  it('rejects missing scenes, stand-alone capture and missing art or captions', () => {
    const scene = sceneSchema.parse({
      'schema-version': '1.0.0',
      id: 'start',
      title: 'Start',
      type: 'stand-alone',
      screen: { type: 'grid', grid: { rows: 1, columns: 1 } },
      components: [],
    })

    const issues = playerToolIssues(
      config,
      new Map([
        ['start', scene],
        ['battle', { ...scene, id: 'battle' }],
      ]),
    )

    expect(issues.map((i) => i.path.join('.'))).toEqual(
      expect.arrayContaining([
        'checkpoint.captureScenes.0',
        'checkpoint.restoreScenes.0',
        'playtest.controls.1',
        'artwork.galleries.0.items.0.component',
        'artwork.galleries.0.items.0.caption',
      ]),
    )
  })
})
