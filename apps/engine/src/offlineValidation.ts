import { config } from 'zod/v4/core'

// Run before any schema construction. The offline CSP disallows dynamic code generation.
if (document.getElementById('ancadeba-game')) config({ jitless: true })
