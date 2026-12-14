import type { ChatGPTClient } from '@siwc/local'
import type { AssistAnswer, AssistPreview, PlanAction, PlanState } from '../../shared/model.ts'
import { ASSIST_SYSTEM_PROMPT } from './index.ts'

export type PlanSource = PlanRuntime | Promise<PlanRuntime | undefined>

export interface PlanRuntime {
  client: Pick<ChatGPTClient, 'getSession' | 'listModels' | 'signIn' | 'cancelSignIn' | 'disconnect' | 'streamResponse'>
  usage(): Promise<void>
}

export async function planState(runtime?: PlanRuntime): Promise<PlanState> {
  if (!runtime) return 'unavailable'
  try {
    const session = await runtime.client.getSession()
    if (session.status === 'connected') return session.sharing ? 'ready' : 'permission'
    return session.status
  } catch {
    return 'unavailable'
  }
}

function problem(error: unknown): 'limit-reached' | 'plan-access' | 'error' {
  const { code, status } = (error ?? {}) as { code?: string; status?: number }
  if (code === 'subscription_sharing_usage_limit_exceeded' || status === 429) return 'limit-reached'
  if (
    status === 401 ||
    status === 403 ||
    code === 'sharing_not_enabled' ||
    code === 'subscription_sharing_user_not_eligible' ||
    code === 'reauth_required'
  )
    return 'plan-access'
  return 'error'
}

export async function changePlan(runtime: PlanRuntime | undefined, action: PlanAction): Promise<PlanState> {
  if (!runtime) return 'unavailable'
  try {
    switch (action) {
      case 'connect':
        await runtime.client.signIn()
        break
      case 'enable':
        await runtime.client.signIn({ reconsent: true })
        break
      case 'cancel':
        runtime.client.cancelSignIn()
        break
      case 'disconnect':
        await runtime.client.disconnect()
        break
      case 'usage':
        await runtime.usage()
        break
      default:
        return 'failed'
    }
    return planState(runtime)
  } catch (error) {
    const code = (error as { code?: string } | null)?.code
    if (code === 'cancelled') return planState(runtime)
    if (code === 'revocation_failed') return 'local-only'
    return problem(error) === 'plan-access' ? 'ineligible' : 'failed'
  }
}

// Only discover a model after the player specifically requests a ChatGPT preview.
export async function planModel(
  runtime: PlanRuntime | undefined,
  plan: PlanState
): Promise<Pick<AssistPreview, 'model' | 'planProblem'>> {
  if (!runtime || plan !== 'ready') return { planProblem: 'plan-access' }
  try {
    const [model] = await runtime.client.listModels({ signal: AbortSignal.timeout(30_000) })
    return model?.slug ? { model: model.slug } : { planProblem: 'plan-access' }
  } catch (error) {
    return { planProblem: problem(error) }
  }
}

export async function askPlan(runtime: PlanRuntime | undefined, preview: AssistPreview): Promise<AssistAnswer> {
  if (!runtime || !preview.model) return { status: 'no-answer', why: preview.planProblem ?? 'plan-access' }
  try {
    const { text } = await runtime.client.streamResponse({
      model: preview.model,
      input: preview.text,
      instructions: ASSIST_SYSTEM_PROMPT
    })
    return text.trim() && text.length <= 8000 ? { status: 'answered', text } : { status: 'no-answer', why: 'error' }
  } catch (error) {
    return { status: 'no-answer', why: problem(error) }
  }
}
