import { z } from 'zod'

export function isUnreservedId(id: string): boolean {
  return id !== '__proto__' && id !== 'constructor' && id !== 'prototype'
}

// IDs are also single filename segments when resolving resource references.
export const gameIdSchema = z.string().regex(/^[a-zA-Z0-9_-]+$/)
