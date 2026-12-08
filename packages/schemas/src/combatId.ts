import { gameIdSchema, isUnreservedId } from './gameId.js'

export const combatIdSchema = gameIdSchema.refine(isUnreservedId, 'Reserved combat identifier')
