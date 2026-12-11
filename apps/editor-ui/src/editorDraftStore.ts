import { z } from 'zod'

export const editorDraftSchema = z.object({
  version: z.literal(2),
  path: z.string(),
  savedAt: z.number(),
  revision: z.string(),
  selection: z.string(),
  drafts: z.record(z.string(), z.unknown()),
})

export type EditorDraft = z.infer<typeof editorDraftSchema>

export interface EditorDraftStorage {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const storedDraftSchema = editorDraftSchema.extend({
  generation: z.number().int().positive().optional(),
})

const prefix = 'ancadeba.editor.draft.v2:'

interface Checkpoint {
  key: string
  generation: number
}

function marker({ key, generation }: Checkpoint): string {
  return `ancadeba.editor.draft-generation:${key}:${generation}`
}

export class EditorDraftStore {
  private readonly checkpoints = new Map<string, Checkpoint>()
  private sequence = 0

  constructor(
    private readonly storage: () => EditorDraftStorage | undefined,
    private readonly session: string,
  ) {}

  latest(path: string): (Checkpoint & { draft: EditorDraft }) | undefined {
    const storage = this.storage()

    if (!storage) throw new Error('Local recovery storage is unavailable')
    const matches: (Checkpoint & { draft: EditorDraft })[] = []

    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)

      if (!key?.startsWith(`${prefix}${encodeURIComponent(path)}:`)) continue
      const text = storage.getItem(key)

      if (!text) continue

      let record: z.infer<typeof storedDraftSchema>

      try {
        record = storedDraftSchema.parse(
          JSON.parse(text, (_key, value: unknown) => {
            if (value && typeof value === 'object' && '\u0000draft-number' in value)
              return Number(value['\u0000draft-number'])

            return value
          }),
        )
      } catch {
        // Leave damaged records untouched; valid drafts in other tabs remain recoverable.
        continue
      }

      const { generation = 0, ...draft } = record

      if (draft.path === path && (!generation || storage.getItem(marker({ key, generation }))))
        matches.push({ key, generation, draft })
    }

    return matches.sort((a, b) => b.draft.savedAt - a.draft.savedAt)[0]
  }

  write(draft: EditorDraft, protectedKey?: string): void {
    const storage = this.storage()

    if (!storage) throw new Error('Local recovery storage is unavailable')
    const previous = this.checkpoints.get(draft.path)

    const fresh = (): Checkpoint => ({
      key: `${prefix}${encodeURIComponent(draft.path)}:${this.session}:${++this.sequence}`,
      generation: 1,
    })

    let next =
      previous && previous.key !== protectedKey
        ? { key: previous.key, generation: previous.generation + 1 }
        : fresh()

    // Reserve the successor before checking ownership. A concurrent discard either
    // sees this reservation or revokes the old generation before we can reuse its slot.
    storage.setItem(marker(next), '1')

    try {
      if (previous && next.key === previous.key && !storage.getItem(marker(previous))) {
        storage.removeItem(marker(next))
        storage.removeItem(previous.key)
        next = fresh()
        storage.setItem(marker(next), '1')
      }

      const text = JSON.stringify(
        { ...draft, generation: next.generation },
        (_key, value: unknown) =>
          typeof value === 'number' && !Number.isFinite(value)
            ? { '\u0000draft-number': String(value) }
            : value,
      )

      if (text.length > 4 * 1024 * 1024) throw new Error('Draft exceeds local recovery capacity')
      storage.setItem(next.key, text)
    } catch (error) {
      storage.removeItem(marker(next))

      if (previous && previous.key === next.key && !storage.getItem(marker(previous)))
        storage.removeItem(previous.key)
      throw error
    }

    this.checkpoints.set(draft.path, next)

    if (previous?.key === next.key) storage.removeItem(marker(previous))
  }

  clear(path: string, protectedKey?: string): void {
    const checkpoint = this.checkpoints.get(path)

    if (!checkpoint || checkpoint.key === protectedKey) return
    this.discard(checkpoint)
    this.checkpoints.delete(path)
  }

  discard(checkpoint: Checkpoint): void {
    const { key, generation } = checkpoint

    if (!key.startsWith(prefix)) return
    const storage = this.storage()

    if (!storage) throw new Error('Local recovery storage is unavailable')

    if (generation) {
      if (!storage.getItem(marker(checkpoint))) return
      storage.removeItem(marker(checkpoint))

      if (storage.getItem(marker({ key, generation: generation + 1 }))) return
      const text = storage.getItem(key)

      if (!text || JSON.parse(text).generation !== generation) return
    }

    storage.removeItem(key)
  }
}
