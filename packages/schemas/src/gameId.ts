import { z } from 'zod'

function isUnreservedId(id: string): boolean {
  return id !== '__proto__' && id !== 'constructor' && id !== 'prototype'
}

// Authored IDs must also be safe as resource names and keys in saved state.
export const gameIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]+$/)
  .refine(isUnreservedId, 'Reserved game identifier')
