import { planState, type PlanRuntime } from './plan.ts'

export type PlanGenerateFailure = 'plan-access' | 'limit-reached' | 'offline' | 'error'

export type PlanGenerateReply =
  | { status: 'text'; text: string }
  | { status: 'failed'; why: PlanGenerateFailure }

const DEFAULT_MAX_CHARS = 512_000

function classifyPlanError(error: unknown): PlanGenerateFailure {
  const { code, status } = (error ?? {}) as { code?: string; status?: number }
  if (code === 'network_error') return 'offline'
  if (code === 'subscription_sharing_usage_limit_exceeded' || status === 429) return 'limit-reached'
  if (
    status === 401 ||
    status === 403 ||
    code === 'sharing_not_enabled' ||
    code === 'subscription_sharing_user_not_eligible' ||
    code === 'reauth_required' ||
    code === 'sign_in_required'
  ) {
    return 'plan-access'
  }
  return 'error'
}

/**
 * Generates text through an active ChatGPT subscription session without touching metered API keys or budgets.
 * Errors are reduced to fixed failure codes so tokens or local paths never leave this boundary.
 */
export async function generateWithPlan(
  runtime: PlanRuntime | undefined,
  request: {
    model?: string
    system: string
    user: string
    maxChars?: number
    signal?: AbortSignal
  }
): Promise<PlanGenerateReply> {
  if (!runtime) return { status: 'failed', why: 'plan-access' }
  if ((await planState(runtime)) !== 'ready') return { status: 'failed', why: 'plan-access' }

  let model = typeof request.model === 'string' && request.model.trim() !== '' ? request.model.trim() : ''
  if (model === '') {
    try {
      const models = await runtime.client.listModels({
        signal: request.signal ?? AbortSignal.timeout(30_000)
      })
      model = models[0]?.slug?.trim() ?? ''
    } catch (error) {
      return { status: 'failed', why: classifyPlanError(error) }
    }
  }
  if (model === '') return { status: 'failed', why: 'plan-access' }

  try {
    const { text } = await runtime.client.streamResponse({
      model,
      instructions: request.system,
      input: request.user,
      ...(request.signal ? { signal: request.signal } : {})
    })
    const trimmed = typeof text === 'string' ? text.trim() : ''
    const maxChars = request.maxChars ?? DEFAULT_MAX_CHARS
    if (trimmed === '' || trimmed.length > maxChars) {
      return { status: 'failed', why: 'error' }
    }
    return { status: 'text', text: trimmed }
  } catch (error) {
    return { status: 'failed', why: classifyPlanError(error) }
  }
}
