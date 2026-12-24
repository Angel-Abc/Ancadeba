import type { CallToolResult } from '@modelcontextprotocol/server'
import { diagnosticSample } from './inspection.js'
import { EditorApiError } from './editorApiError.js'

interface RecoveryMessages {
  unknown?: string
  notApplied: string
}

function recoveryMessage(failure: EditorApiError, recovery?: RecoveryMessages) {
  if (failure.code === 'server_unavailable' && failure.outcome === 'not_applied')
    return 'Start the editor server separately and check --editor-server-url, then list projects to check connectivity.'

  if (failure.code === 'project_not_selected')
    return 'Call ancadeba_list_projects, then ancadeba_switch_project with a returned path before using this tool.'

  if (failure.outcome === 'unknown')
    return (
      recovery?.unknown ??
      'Inspect the game before another edit; the previous write may have been saved. Do not retry automatically.'
    )

  return (
    recovery?.notApplied ??
    (failure.code === 'revision_conflict'
      ? 'Inspect the game again, review the newer content, then submit a deliberate change with that revision.'
      : 'Correct the reported problem and inspect the game before editing.')
  )
}

async function executeOperation(
  operation: () => Promise<Record<string, unknown>>,
  recovery?: RecoveryMessages,
) {
  try {
    return { ok: true as const, data: await operation() }
  } catch (error) {
    const failure =
      error instanceof EditorApiError
        ? error
        : new EditorApiError(
            'adapter_error',
            'The adapter could not complete the operation',
            [],
            'unknown',
          )

    return {
      ok: false as const,
      error: {
        code: failure.code,
        message: failure.message,
        ...diagnosticSample(failure.diagnostics),
        outcome: failure.outcome,
        ...(failure.status === undefined ? {} : { status: failure.status }),
        recovery: recoveryMessage(failure, recovery),
      },
    }
  }
}

export async function toolResult(
  operation: () => Promise<Record<string, unknown>>,
  recovery?: RecoveryMessages,
): Promise<CallToolResult> {
  const output = await executeOperation(operation, recovery)
  // Avoid duplicating large structured results in the JSON-RPC text fallback.
  const json = JSON.stringify(output)
  const bytes = Buffer.byteLength(json)

  const text =
    bytes <= 4096
      ? json
      : JSON.stringify(
          output.ok
            ? { ok: true, bytes, message: 'Read structuredContent.data for the requested result.' }
            : {
                ok: false,
                error: {
                  code: output.error.code,
                  outcome: output.error.outcome,
                  recovery: output.error.recovery.slice(0, 512),
                },
              },
        )

  return {
    isError: !output.ok,
    structuredContent: output,
    content: [{ type: 'text', text }],
  }
}
