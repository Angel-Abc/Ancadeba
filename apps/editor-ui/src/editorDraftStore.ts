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

const prefix = 'ancadeba.editor.draft.v2:'

export class EditorDraftStore {
  private readonly checkpoints = new Map<string, string>()
  private sequence = 0

  constructor(
    private readonly storage: () => EditorDraftStorage | undefined,
    private readonly session: string,
  ) {}

  latest(path: string): { key: string; draft: EditorDraft } | undefined {
    const storage = this.storage()

    if (!storage) return undefined
    const matches: { key: string; draft: EditorDraft }[] = []

    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)

      if (!key?.startsWith(`${prefix}${encodeURIComponent(path)}:`)) continue
      const text = storage.getItem(key)

      if (!text) continue

      try {
        const draft = editorDraftSchema.parse(
          JSON.parse(text, (_key, value: unknown) => {
            if (value && typeof value === 'object' && '\u0000draft-number' in value)
              return Number(value['\u0000draft-number'])

            return value
          }),
        )

        if (draft.path === path) matches.push({ key, draft })
      } catch {
        // Leave damaged records untouched; valid drafts in other tabs remain recoverable.
      }
    }

    return matches.sort((a, b) => b.draft.savedAt - a.draft.savedAt)[0]
  }

  write(draft: EditorDraft, protectedKey?: string): string {
    const storage = this.storage()

    if (!storage) throw new Error('Local recovery storage is unavailable')

    const text = JSON.stringify(draft, (_key, value: unknown) =>
      typeof value === 'number' && !Number.isFinite(value)
        ? { '\u0000draft-number': String(value) }
        : value,
    )

    if (text.length > 4 * 1024 * 1024) throw new Error('Draft exceeds local recovery capacity')
    // Never reuse a key that another tab may still offer for recovery.
    const previous = this.checkpoints.get(draft.path)
    const key = `${prefix}${encodeURIComponent(draft.path)}:${this.session}:${++this.sequence}`
    storage.setItem(key, text)
    this.checkpoints.set(draft.path, key)

    if (previous && previous !== protectedKey) storage.removeItem(previous)

    return key
  }

  clear(path: string, protectedKey?: string): void {
    const key = this.checkpoints.get(path)

    if (!key || key === protectedKey) return
    this.storage()?.removeItem(key)
    this.checkpoints.delete(path)
  }

  discard(key: string): void {
    if (key.startsWith(prefix)) this.storage()?.removeItem(key)
  }
}
