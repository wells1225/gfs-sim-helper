// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { PlanRuntime } from './plan.ts'
import { generateWithPlan } from './plan-generate.ts'

function fakeRuntime(overrides: Partial<PlanRuntime['client']> = {}): PlanRuntime {
  return {
    client: {
      getSession: vi.fn(async () => ({ status: 'connected' as const, sharing: true })),
      listModels: vi.fn(async () => [{ slug: 'gpt-5', displayName: 'GPT-5' }]),
      signIn: vi.fn(async () => ({ status: 'connected' as const, sharing: true })),
      cancelSignIn: vi.fn(),
      disconnect: vi.fn(async () => {}),
      streamResponse: vi.fn(async () => ({ text: '  hello mod  ' })),
      ...overrides
    },
    usage: vi.fn(async () => {})
  }
}

describe('generateWithPlan', () => {
  it('discovers the plan model and streams a trimmed response when ready', async () => {
    const runtime = fakeRuntime()
    const reply = await generateWithPlan(runtime, { system: 'sys prompt', user: 'user prompt' })
    expect(reply).toEqual({ status: 'text', text: 'hello mod' })
    expect(runtime.client.listModels).toHaveBeenCalledTimes(1)
    expect(runtime.client.streamResponse).toHaveBeenCalledWith({
      model: 'gpt-5',
      instructions: 'sys prompt',
      input: 'user prompt'
    })
  })

  it('uses an explicit model without calling listModels', async () => {
    const runtime = fakeRuntime()
    const reply = await generateWithPlan(runtime, { model: 'gpt-5-mini', system: 'sys', user: 'hi' })
    expect(reply).toEqual({ status: 'text', text: 'hello mod' })
    expect(runtime.client.listModels).not.toHaveBeenCalled()
    expect(runtime.client.streamResponse).toHaveBeenCalledWith({
      model: 'gpt-5-mini',
      instructions: 'sys',
      input: 'hi'
    })
  })

  it('returns plan-access when runtime is absent or sharing is not enabled', async () => {
    expect(await generateWithPlan(undefined, { system: 's', user: 'u' })).toEqual({ status: 'failed', why: 'plan-access' })

    const noShare = fakeRuntime({
      getSession: vi.fn(async () => ({ status: 'connected' as const, sharing: false }))
    })
    expect(await generateWithPlan(noShare, { system: 's', user: 'u' })).toEqual({ status: 'failed', why: 'plan-access' })
    expect(noShare.client.streamResponse).not.toHaveBeenCalled()
  })

  it('maps limit-reached, offline, plan-access, and empty-response errors cleanly', async () => {
    const limited = fakeRuntime({
      streamResponse: vi.fn(async () => {
        throw { code: 'subscription_sharing_usage_limit_exceeded', status: 429 }
      })
    })
    expect(await generateWithPlan(limited, { system: 's', user: 'u' })).toEqual({ status: 'failed', why: 'limit-reached' })

    const offline = fakeRuntime({
      streamResponse: vi.fn(async () => {
        throw { code: 'network_error' }
      })
    })
    expect(await generateWithPlan(offline, { system: 's', user: 'u' })).toEqual({ status: 'failed', why: 'offline' })

    const reauth = fakeRuntime({
      streamResponse: vi.fn(async () => {
        throw { code: 'reauth_required', status: 401 }
      })
    })
    expect(await generateWithPlan(reauth, { system: 's', user: 'u' })).toEqual({ status: 'failed', why: 'plan-access' })

    const signIn = fakeRuntime({
      streamResponse: vi.fn(async () => {
        throw { code: 'sign_in_required' }
      })
    })
    expect(await generateWithPlan(signIn, { system: 's', user: 'u' })).toEqual({ status: 'failed', why: 'plan-access' })

    const empty = fakeRuntime({
      streamResponse: vi.fn(async () => ({ text: '   ' }))
    })
    expect(await generateWithPlan(empty, { system: 's', user: 'u' })).toEqual({ status: 'failed', why: 'error' })
  })
})
