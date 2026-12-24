import type { ArchiveTransfer } from './archiveTransfer.js'
import { randomUUID } from 'node:crypto'
import { EditorApiError } from './editorApiError.js'
import type { ProjectBinding } from './projectSession.js'
import { boundedRead } from './inspection.js'
import { launchPlayer } from './previewBrowser.js'
import {
  inspectPlayer,
  advanceTime,
  changedValues,
  ready,
  slotOperation,
  mismatch,
  type Snapshot,
} from './previewDom.js'
import type { RunPreview, StartPreview } from './previewSchema.js'

interface ActivePreview extends Awaited<ReturnType<typeof launchPlayer>> {
  id: string
  gamePath: string
  revision: string
  manual: boolean
  frameMs: number
  timeMs: number
  background: boolean
  artwork: ReadonlyMap<string, string>
  last?: { trace: Snapshot['trace']; changes: ReturnType<typeof changedValues> }
}

function checkSignal(signal: AbortSignal) {
  if (signal.aborted)
    throw new EditorApiError(
      'cancelled',
      'Preview interrupted. Inspect the current scene before continuing.',
    )
}

export class PreviewSession {
  private active: ActivePreview | undefined
  private busy = false
  private expiry: NodeJS.Timeout | undefined
  private disposed = false

  private async exclusive<T>(work: () => Promise<T>) {
    if (this.busy || this.disposed)
      throw new EditorApiError('preview_busy', 'Wait for the current preview request or reconnect.')
    this.busy = true
    clearTimeout(this.expiry)

    try {
      return await work()
    } catch (error) {
      if (error instanceof EditorApiError) throw error
      throw new EditorApiError(
        'preview_failed',
        error instanceof Error ? error.message.slice(0, 400) : 'Could not play the current game.',
      )
    } finally {
      this.busy = false

      if (this.active)
        this.expiry = setTimeout(
          () => {
            void this.stop()
          },
          10 * 60 * 1000,
        ).unref()
    }
  }

  private async stop() {
    clearTimeout(this.expiry)
    const previous = this.active
    this.active = undefined
    await previous?.browser.close().catch(() => undefined)
  }

  async dispose() {
    this.disposed = true
    await this.stop()
  }

  private session(id: string) {
    if (!this.active || this.active.id !== id)
      throw new EditorApiError('preview_not_found', 'Start a new preview on this connection.')

    return this.active
  }

  close(id: string) {
    return this.exclusive(async () => {
      this.session(id)
      await this.stop()

      return { closed: true, sessionId: id }
    })
  }

  private async checkRevision(binding: ProjectBinding, revision: string, signal: AbortSignal) {
    checkSignal(signal)

    const result = await binding.api.inspectPage(
      { section: 'scenes', keysOnly: true, limit: 1, expectedRevision: revision },
      signal,
    )

    if (result.revision !== revision)
      throw new EditorApiError(
        'revision_conflict',
        'Restart the preview with the new project revision.',
      )
  }

  start(
    binding: ProjectBinding,
    args: StartPreview,
    signal: AbortSignal,
    archives?: ArchiveTransfer,
  ) {
    return this.exclusive(async () => {
      const manual = args.clock === 'manual'

      if (!manual && args.frameMs !== undefined)
        throw new EditorApiError('preview_clock', 'Frame intervals require a manual clock.')

      if (this.active)
        throw new EditorApiError('preview_exists', 'Close this connection’s active preview first.')
      await this.checkRevision(binding, args.expectedRevision, signal)

      if (args.playable && !archives)
        throw new EditorApiError('transfer_missing', 'Provide an open playable transfer.')

      const archive =
        args.playable && archives
          ? archives.playable(
              binding.gamePath,
              args.expectedRevision,
              args.format ?? 'zip',
              args.playable,
            )
          : binding.api.exportGameBytes
            ? await binding.api.exportGameBytes(
                { timeoutMs: 120000, ...(args.format && { format: args.format }) },
                signal,
              )
            : await binding.api.exportGame(
                { timeoutMs: 120000, ...(args.format && { format: args.format }) },
                signal,
              )

      await this.checkRevision(binding, args.expectedRevision, signal)

      const player = await launchPlayer(
        'bytes' in archive ? archive.bytes : Buffer.from(archive.dataBase64, 'base64'),
        args.viewport,
        args.touch,
        manual,
        archive.mimeType === 'text/html',
      )

      const active = {
        ...player,
        manual,
        frameMs: args.frameMs ?? 16,
        timeMs: 0,
        background: false,
        id: randomUUID(),
        revision: args.expectedRevision,
        gamePath: binding.gamePath,
        artwork: new Map(
          Object.entries(args.artwork ?? {}).map(([id, fingerprint]) => [fingerprint, id]),
        ),
      }

      try {
        checkSignal(signal)
        const snapshot = await inspectPlayer(player.page, active.artwork)
        const result = this.result(active, snapshot, 0, [])

        if (this.disposed) throw new EditorApiError('cancelled', 'Preview connection closed.')
        this.active = active

        return result
      } catch (error) {
        await player.browser.close()
        throw error
      }
    })
  }

  private result(
    active: ActivePreview,
    snapshot: Snapshot,
    completed: number,
    changes: ReturnType<typeof changedValues>,
  ) {
    if (active.errors.length) throw new EditorApiError('player_error', active.errors.join(' / '))

    return boundedRead({
      sessionId: active.id,
      revision: active.revision,
      gamePath: active.gamePath,
      viewport: active.page.viewportSize(),
      completed,
      ...(active.manual && { timeMs: active.timeMs, background: active.background }),
      ...snapshot,
      settled: snapshot.settled ?? false,
      changes,
    })
  }

  run(binding: ProjectBinding, args: RunPreview, signal: AbortSignal) {
    return this.exclusive(async () => {
      const active = this.session(args.sessionId)

      if (active.gamePath !== binding.gamePath)
        throw new EditorApiError(
          'preview_project_changed',
          'Close this preview and start one for the selected project.',
        )
      await this.checkRevision(binding, active.revision, signal)
      const { page, artwork } = active
      let snapshot = await inspectPlayer(page, artwork)

      if (!snapshot.trace.length && active.last) snapshot.trace = active.last.trace
      let changes: ReturnType<typeof changedValues> = active.last?.changes ?? []
      const stepWarnings: { step: number; scene: string; warning: string }[] = []
      let completed = 0
      const offset = args.stepOffset ?? 0
      const stepsCompleted: { step: number; scene: string; changes: number }[] = []

      for (const step of args.steps ?? []) {
        checkSignal(signal)
        const prefix = 'Step ' + (offset + completed + 1) + ' in ' + snapshot.scene + ': '
        const before = snapshot

        if (
          step.type === 'advance' ||
          step.type === 'background' ||
          (step.type === 'press' && step.atMs !== undefined)
        ) {
          const at = step.type === 'background' ? active.timeMs : step.atMs!

          if (!active.manual || at < active.timeMs)
            throw new EditorApiError(
              'preview_clock',
              prefix + 'Use a manual clock with nondecreasing timestamps.',
            )
          const hidden = step.type === 'background' ? step.hidden : active.background
          await advanceTime(page, at - active.timeMs, active.frameMs, hidden)
          active.timeMs = at
          active.background = hidden

          if (step.type === 'press') snapshot = await inspectPlayer(page, artwork)
        }

        switch (step.type) {
          case 'advance':
          case 'background':
            break
          case 'press': {
            if (active.background)
              throw new EditorApiError(
                'preview_unavailable',
                prefix + 'Return to the foreground before pressing a control.',
              )

            if (step.scene !== snapshot.scene)
              throw new EditorApiError('preview_assertion', prefix + 'expected scene ' + step.scene)
            const control = snapshot.components.find((c) => c.id === step.id)

            if (!control?.enabled || !control.visible)
              throw new EditorApiError(
                'preview_unavailable',
                prefix + 'missing, hidden or disabled component ' + step.id,
              )

            const slot = control.slots?.find((s) => s.slot === step.slot)

            if (control.slots && !step.slot)
              throw new EditorApiError(
                'preview_unavailable',
                prefix + 'select a numbered slot on ' + step.id,
              )

            if (step.slot && !slot?.enabled)
              throw new EditorApiError(
                'preview_unavailable',
                prefix + step.id + ' slot ' + step.slot + ': ' + (slot?.reason || 'missing'),
              )
            const key = slot?.keys[0]

            if (slot && step.via === 'keyboard' && !key)
              throw new EditorApiError(
                'preview_unavailable',
                prefix + 'slot has no active key binding',
              )

            try {
              const component = page.locator(
                '[data-scene-id="' + step.scene + '"] [data-component-id="' + step.id + '"]',
              )

              const element = slot
                ? component.locator('[data-action-bar-slot="' + slot.slot + '"]')
                : component

              if (step.via === 'keyboard') await element.press(key ?? 'Enter', { timeout: 2000 })
              else if (step.via === 'touch') await element.tap({ timeout: 2000 })
              else await element.click({ timeout: 2000 })
            } catch {
              throw new EditorApiError(
                'preview_unavailable',
                prefix + 'cannot reach component ' + step.id,
              )
            }

            break
          }

          case 'save':
            if (!(await slotOperation(page, 'save', step.slot)))
              throw new EditorApiError(
                'preview_save',
                prefix + 'manual saving is unavailable here.',
              )
            break
          case 'reload':
            await page.reload()
            await ready(page)

            if (active.manual && active.background) await advanceTime(page, 0, active.frameMs, true)

            if (step.slot && !(await slotOperation(page, 'load', step.slot)))
              throw new EditorApiError('preview_load', prefix + 'cannot load slot ' + step.slot)
            break
          case 'viewport':
            await page.setViewportSize({ width: step.width, height: step.height })
            break
          case 'assert':
            break
        }

        if (step.type !== 'assert') {
          if (step.type === 'reload' || step.type === 'press') await ready(page)
          snapshot = await inspectPlayer(page, artwork)
          changes = changedValues(before, snapshot)
          active.last = { trace: snapshot.trace, changes }

          for (const warning of snapshot.warnings) {
            if (
              stepWarnings.length < 32 &&
              !stepWarnings.some(
                (item) => item.scene === snapshot.scene && item.warning === warning,
              )
            )
              stepWarnings.push({ step: offset + completed + 1, scene: snapshot.scene, warning })
          }
        }

        if ('expect' in step && step.expect) {
          const issue = mismatch(snapshot, step.expect)

          if (issue) throw new EditorApiError('preview_assertion', prefix + issue)
        }

        stepsCompleted.push({
          step: offset + completed + 1,
          scene: snapshot.scene,
          changes: step.type === 'assert' ? 0 : changes.length,
        })
        completed++
      }

      const result = boundedRead({
        ...this.result(active, snapshot, completed, changes),
        stepWarnings,
        stepsCompleted,
        nextStepOffset: offset + completed,
      })

      const png = args.capture
        ? await page.screenshot({ type: 'png', animations: 'disabled' })
        : undefined

      if (png && png.length > 5 * 1024 * 1024)
        throw new EditorApiError('preview_image_too_large', 'Choose a smaller viewport.')

      return { result, png }
    })
  }
}
