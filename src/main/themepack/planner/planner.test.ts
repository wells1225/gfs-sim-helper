// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appPaths } from '../../app-paths.ts'
import { MAKER_PER_MOD_CAP_CENTS, calculateUsageCostCents, reserveBudget, settleBudget, type BudgetDeps } from '../../maker/budget.ts'
import type { AppPaths, Gate, MakerMessage, MakerReply, MakerUsage } from '../../ports.ts'
import { compileThemePackTunings } from '../tuning/compile.ts'
import { makeThemePackTuningSeed, themePackTuningInstance } from '../tuning/ids.ts'
import { THEMEPACK_PACK_CAP_CENTS, THEMEPACK_PLANNER_MODEL, createThemePackPlanner, newThemePackId, type ThemePackPlannerDeps } from './planner.ts'
import { buildOutlineSystemPrompt, buildTuningSystemPrompt, scriptFileOf } from './prompts.ts'
import { OBJECTS, PACK, TUNINGS, TUNING_XML, outlineJson, scriptJson } from './test-fixtures.ts'
import type { ThemePackPlanResult } from './types.ts'

/** Lets one test make the next compile fail; every other compile runs the real TP-3 compiler. */
const compileControl = vi.hoisted(() => ({ failNext: false }))
vi.mock('../tuning/compile.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../tuning/compile.ts')>()
  return {
    ...real,
    compileThemePackTunings: (input: Parameters<typeof real.compileThemePackTunings>[0]) => {
      if (!compileControl.failNext) return real.compileThemePackTunings(input)
      compileControl.failNext = false
      return { ok: false as const, errors: [{ code: 'instance-collision' as const, at: 'tunings[0]', detail: 'made to fail' }] }
    }
  }
})

const IDEA = 'A cozy cabin theme pack with plaid armchairs, a lantern lamp, and a trait for sims who love cozy places'
const USAGE: MakerUsage = { inputTokens: 1_000, outputTokens: 500, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
const USAGE_CENTS = calculateUsageCostCents(THEMEPACK_PLANNER_MODEL, USAGE)

/** Writes for real, so the budget reads back what it stored. */
function fakeGate(): Gate {
  return {
    async run(request) {
      for (const op of request.ops) {
        if (op.op === 'mkdir') await mkdir(op.path, { recursive: true })
        else if (op.op === 'write') {
          await mkdir(dirname(op.path), { recursive: true })
          await writeFile(op.path, op.data)
        } else throw new Error(`the budget may not ask for ${op.op}`)
      }
      return { status: 'done' }
    }
  }
}

interface Ledger {
  months: Record<string, number>
  projects: Record<string, number>
  pending: { id: string; projectId: string; reservedCents: number }[]
}

type Kind = 'outline' | 'tuning' | 'script'
type Answer = (kind: Kind, message: MakerMessage, name: string | undefined) => MakerReply | Promise<MakerReply>

let tmp: string
let paths: AppPaths
let budgetDeps: BudgetDeps
let calls: { kind: Kind; message: MakerMessage; pendingDuringCall: Ledger['pending'] }[]

beforeEach(async () => {
  compileControl.failNext = false
  tmp = await mkdtemp(join(tmpdir(), 'sims-helper-planner-'))
  paths = appPaths({ localAppData: join(tmp, 'Local'), desktopDir: join(tmp, 'Desktop') })
  budgetDeps = { gate: fakeGate(), paths, clock: { now: () => new Date('2026-11-30T12:00:00.000Z') } }
  calls = []
})

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true })
})

async function ledger(): Promise<Ledger> {
  return JSON.parse(await readFile(join(paths.stateDir, 'maker-budget.json'), 'utf8')) as Ledger
}

const text = (body: string, usage: MakerUsage = USAGE): MakerReply => ({ status: 'text', text: body, usage })

/** A well-behaved model: the fixture outline, each tuning's XML by name, and the fixture script. */
const wellBehaved: Answer = (kind, _message, name) => {
  if (kind === 'outline') return text(outlineJson())
  if (kind === 'tuning') return text(TUNING_XML[name!]!)
  return text(scriptJson())
}

function planner(answer: Answer = wellBehaved, extra: Partial<ThemePackPlannerDeps> = {}) {
  const outlineSystem = buildOutlineSystemPrompt()
  const tuningSystem = buildTuningSystemPrompt()
  return createThemePackPlanner({
    ...budgetDeps,
    redact: (t) => t,
    async callModel(message) {
      const kind: Kind = message.system === outlineSystem ? 'outline' : message.system === tuningSystem ? 'tuning' : 'script'
      const name = /Write this tuning: i="[^"]+" c="[^"]+" n="([^"]+)"/.exec(message.messages[0]!.content)?.[1]
      calls.push({ kind, message, pendingDuringCall: (await ledger()).pending })
      return answer(kind, message, name)
    },
    ...extra
  })
}

function planned(result: ThemePackPlanResult) {
  if (result.status !== 'planned') throw new Error(`expected planned, got ${JSON.stringify(result)}`)
  return result.plan
}

describe('newThemePackId', () => {
  it('makes a pack id that is also a budget project id', () => {
    const id = newThemePackId(new Date('2026-11-30T09:08:07.000Z'))
    expect(id).toMatch(/^tp-20261130-090807-[a-z0-9]{4}$/)
  })
})

describe('plan: happy path', () => {
  it('makes one outline call and one call per tuning, all under the one pack budget', async () => {
    const plan = planned(await planner().plan({ packId: PACK, idea: IDEA }))

    expect(calls.map((c) => c.kind)).toEqual(['outline', 'tuning', 'tuning', 'tuning'])
    // Every call was reserved before it was sent, against the pack's id, and only one was held at a time.
    for (const call of calls) {
      expect(call.pendingDuringCall).toHaveLength(1)
      expect(call.pendingDuringCall[0]!.projectId).toBe(PACK)
      expect(call.message.maxTokens).toBeLessThanOrEqual(8_192)
    }

    expect(plan.spentCents).toBe(4 * USAGE_CENTS)
    const after = await ledger()
    expect(after.pending).toEqual([])
    expect(after.projects).toEqual({ [PACK]: 4 * USAGE_CENTS })
    expect(after.months['2026-11']).toBe(4 * USAGE_CENTS)
  })

  it('returns the plan §3 manifest, the tuning XML and the object specs', async () => {
    const plan = planned(await planner().plan({ packId: PACK, idea: IDEA }))
    expect(plan.manifest).toEqual({
      format: 1,
      packId: PACK,
      title: 'Cozy Cabin',
      objects: [
        { id: 'plaid-chair', template: 'armchair', category: 'seating', isLamp: false, swatches: 3 },
        { id: 'lantern-lamp', template: 'lamp', category: 'decor', isLamp: true, swatches: 1 }
      ],
      tunings: [
        { id: 'cozy', tuningType: 'trait', tuningClass: 'Trait', name: 'cozy_cabin:trait_cozy' },
        { id: 'warm-glow', tuningType: 'buff', tuningClass: 'Buff', name: 'cozy_cabin:buff_warm_glow' },
        { id: 'sit-snug', tuningType: 'interaction', tuningClass: 'SuperInteraction', name: 'cozy_cabin:si_sit_snug' }
      ],
      strings: [
        { key: 'trait-cozy-name', text: 'Cozy' },
        { key: 'buff-warm-glow-name', text: 'Warm Glow' }
      ]
    })
    expect(plan.script).toBeUndefined()
    expect(plan.objectSpecs.map((o) => [o.id, o.title, o.price, o.prompt.length > 0])).toEqual([
      ['plaid-chair', 'Plaid Cabin Armchair', 450, true],
      ['lantern-lamp', 'Lantern Lamp', 120, true]
    ])
    expect(plan.tunings.map((t) => [t.id, t.name])).toEqual([
      ['cozy', 'cozy_cabin:trait_cozy'],
      ['warm-glow', 'cozy_cabin:buff_warm_glow'],
      ['sit-snug', 'cozy_cabin:si_sit_snug']
    ])
  })

  it('returns tunings that compile through the TP-3 compiler, and warns about dropped SimData without blocking', async () => {
    const plan = planned(await planner().plan({ packId: PACK, idea: IDEA }))
    const compiled = compileThemePackTunings({ packId: PACK, tunings: plan.tunings })
    expect(compiled.ok).toBe(true)
    expect(plan.warnings).toContainEqual({ code: 'simdata-dropped', tuningId: 'cozy', column: 'trait_type', detail: expect.any(String) })
    expect(plan.warnings).toContainEqual({ code: 'simdata-skipped', tuningId: 'sit-snug', detail: expect.any(String) })
  })

  it('makes a pure decor pack with only the outline call', async () => {
    const plan = planned(await planner((kind) => (kind === 'outline' ? text(outlineJson({ tunings: [], strings: [] })) : text('unused'))).plan({ packId: PACK, idea: IDEA }))
    expect(calls).toHaveLength(1)
    expect(plan.tunings).toEqual([])
    expect(plan.warnings).toEqual([])
    expect(plan.manifest.objects).toHaveLength(2)
  })

  it('adds one script call when the outline asks for a script', async () => {
    const answer: Answer = (kind, message, name) =>
      kind === 'outline' ? text(outlineJson({ needsScript: true, scriptSummary: 'Light the lanterns at dusk.' })) : wellBehaved(kind, message, name)
    const plan = planned(await planner(answer).plan({ packId: PACK, idea: IDEA }))
    expect(calls.map((c) => c.kind)).toEqual(['outline', 'tuning', 'tuning', 'tuning', 'script'])
    expect(plan.script).toEqual({ file: scriptFileOf(PACK), path: expect.stringMatching(/__init__\.py$/), source: expect.any(String) })
    expect(plan.manifest.script).toEqual({ file: scriptFileOf(PACK) })
    expect(plan.spentCents).toBe(5 * USAGE_CENTS)
    expect((await ledger()).projects[PACK]).toBe(5 * USAGE_CENTS)
  })
})

describe('plan: an object with its own object tuning', () => {
  it('plans the tuningId link and compiles the GameObject tuning with its SimData', async () => {
    const chair = { id: 'chair-tuning', tuningType: 'object', tuningClass: 'GameObject', name: 'cozy_cabin:object_chair', summary: 'The plaid chair.' }
    const chairXml = '<I c="GameObject" i="object" m="objects.game_object" n="cozy_cabin:object_chair" s="0"/>'
    const plan = planned(
      await planner((kind, message, name) => {
        if (kind === 'outline') {
          return text(outlineJson({ objects: [{ ...OBJECTS[0], tuningId: 'chair-tuning' }, OBJECTS[1]], tunings: [...TUNINGS, chair] }))
        }
        if (kind === 'tuning' && name === 'cozy_cabin:object_chair') return text(chairXml)
        return wellBehaved(kind, message, name)
      }).plan({ packId: PACK, idea: IDEA })
    )
    expect(plan.manifest.objects[0]).toMatchObject({ id: 'plaid-chair', tuningId: 'chair-tuning' })
    expect(plan.manifest.tunings[3]).toEqual({ id: 'chair-tuning', tuningType: 'object', tuningClass: 'GameObject', name: 'cozy_cabin:object_chair' })
    expect(plan.warnings.map((w) => w.tuningId)).not.toContain('chair-tuning')
    const compiled = compileThemePackTunings({ packId: PACK, tunings: plan.tunings })
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors))
    expect(compiled.resources.length).toBeGreaterThan(plan.tunings.length)
  })
})

describe('plan: one tuning pointing at another', () => {
  it("keeps a sibling's instance id in the XML through each tuning's own compile and the pack compile", async () => {
    const glow = themePackTuningInstance(makeThemePackTuningSeed(PACK, 'warm-glow', 'cozy_cabin:buff_warm_glow'), 'buff', 'Buff').toString(10)
    const sitXml = `<I c="SuperInteraction" i="interaction" m="interactions.base.super_interaction" n="cozy_cabin:si_sit_snug" s="0">\n  <T n="buff">${glow}</T>\n</I>`
    const plan = planned(
      await planner((kind, message, name) =>
        kind === 'tuning' && name === 'cozy_cabin:si_sit_snug' ? text(sitXml) : wellBehaved(kind, message, name)
      ).plan({ packId: PACK, idea: IDEA })
    )
    // It was told the id first, then wrote it, and the compiled pack keeps it.
    expect(calls[3]!.message.messages[0]!.content).toContain(`id ${glow}`)
    expect(plan.tunings[2]!.xml).toContain(`<T n="buff">${glow}</T>`)
    const compiled = compileThemePackTunings({ packId: PACK, tunings: plan.tunings })
    expect(compiled.ok).toBe(true)
  })
})

describe('plan: privacy and refusals', () => {
  it('sends her idea redacted: no path, user name or email', async () => {
    const idea = 'A cozy cabin pack with a lantern lamp like C:\\Users\\Lila\\Pictures\\cabin.png, ask lila@example.com, Lila loves it'
    await planner(wellBehaved, { redact: (t) => t.replaceAll('Lila', '<user>'), userNames: ['Lila'] }).plan({ packId: PACK, idea })
    const sent = calls[0]!.message.messages[0]!.content
    expect(sent).toContain('lantern lamp')
    expect(sent).not.toMatch(/Lila|lila@example\.com|C:\\/)
  })

  it.each([
    ['an empty idea', '', 'empty'],
    ['a blank idea', '   ', 'empty'],
    ['clothes and hair', 'make clothes and hair for a cozy winter pack', 'needs-3d-or-cas'],
    ['beds and doors', 'a pack with a bed and a door', 'needs-3d-or-cas'],
    ['one long line', 'a cozy trait. '.repeat(300), 'too-long'],
    ['many lines', 'a cozy trait.\n'.repeat(300), 'too-long']
  ])('refuses %s before any paid call', async (_label, idea, why) => {
    const result = await planner().plan({ packId: PACK, idea })
    expect(result).toMatchObject({ status: 'refused', why, message: expect.any(String) })
    expect(calls).toEqual([])
  })

  it('fails a bad pack id without a call', async () => {
    expect(await planner().plan({ packId: 'Bad Pack', idea: IDEA })).toMatchObject({ status: 'failed', why: 'error' })
    expect(calls).toEqual([])
  })
})

describe('plan: budget caps', () => {
  it('stops mid-pack when the $4 pack cap would be passed, holding nothing', async () => {
    // The outline is billed 399 cents: the first tuning call cannot be reserved under 400.
    const huge: MakerUsage = { inputTokens: 1_000, outputTokens: 199_000, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
    const result = await planner((kind, message, name) => (kind === 'outline' ? text(outlineJson(), huge) : wellBehaved(kind, message, name))).plan({
      packId: PACK,
      idea: IDEA
    })
    const outlineCents = calculateUsageCostCents(THEMEPACK_PLANNER_MODEL, huge)
    expect(outlineCents).toBe(399)
    expect(result).toMatchObject({ status: 'ask-tyler', why: 'per-pack-cap-reached', stage: 'tuning:cozy', spentCents: outlineCents })
    expect(calls).toHaveLength(1)
    const after = await ledger()
    expect(after.pending).toEqual([])
    expect(after.projects[PACK]).toBe(outlineCents)
    expect(THEMEPACK_PACK_CAP_CENTS).toBe(MAKER_PER_MOD_CAP_CENTS)
  })

  it('refuses before the outline when the pack has already used its cap', async () => {
    const held = await reserveBudget(budgetDeps, { projectId: PACK, model: THEMEPACK_PLANNER_MODEL, promptChars: 1, maxOutputTokens: 1 })
    if (!held.ok) throw new Error('reserve failed')
    await settleBudget(budgetDeps, held.reservation, { billed: true, usage: { ...USAGE, inputTokens: 0, outputTokens: 199_500 } })
    const result = await planner().plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'ask-tyler', why: 'per-pack-cap-reached', stage: 'outline', spentCents: 0 })
    expect(calls).toEqual([])
  })

  it('refuses when the $100 monthly cap would be passed, holding nothing', async () => {
    const held = await reserveBudget(budgetDeps, { projectId: 'another-mod', model: THEMEPACK_PLANNER_MODEL, promptChars: 1, maxOutputTokens: 1 })
    if (!held.ok) throw new Error('reserve failed')
    await settleBudget(budgetDeps, held.reservation, { billed: true, usage: { ...USAGE, inputTokens: 0, outputTokens: 4_995_000 } })
    expect((await ledger()).months['2026-11']).toBe(9_990)

    const result = await planner().plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'ask-tyler', why: 'monthly-cap-reached', stage: 'outline', spentCents: 0 })
    expect(calls).toEqual([])
    expect((await ledger()).pending).toEqual([])
  })
})

describe('plan: failures settle every reservation', () => {
  it('bills the full reservation for a call that throws, and returns a failure without throwing', async () => {
    const result = await planner((kind, message, name) => {
      if (kind === 'tuning' && name === 'cozy_cabin:buff_warm_glow') throw new Error('socket hang up')
      return wellBehaved(kind, message, name)
    }).plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'failed', why: 'error', stage: 'tuning:warm-glow' })
    const after = await ledger()
    expect(after.pending).toEqual([])
    if (result.status !== 'failed') throw new Error('expected failed')
    expect(result.spentCents).toBe(after.projects[PACK])
    expect(result.spentCents).toBeGreaterThan(2 * USAGE_CENTS) // the thrown call is billed in full, not at its usage
  })

  it('bills a malformed outline at its usage and stops', async () => {
    const result = await planner(() => text('Sure! Here is a cozy pack.')).plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'failed', why: 'invalid-output', stage: 'outline', spentCents: USAGE_CENTS })
    expect(result.status === 'failed' && result.detail).toMatch(/not valid JSON/)
    expect(await ledger()).toMatchObject({ pending: [], projects: { [PACK]: USAGE_CENTS } })
  })

  it('bills an outline that breaks the rules and names the problems', async () => {
    const result = await planner(() => text(outlineJson({ tunings: [{ id: 'strings', tuningType: 'trait', tuningClass: 'Trait', name: 'x', summary: 'y' }] }))).plan({
      packId: PACK,
      idea: IDEA
    })
    expect(result).toMatchObject({ status: 'failed', why: 'invalid-output', stage: 'outline' })
    expect(result.status === 'failed' && result.detail).toMatch(/bad-id/)
    expect((await ledger()).pending).toEqual([])
  })

  it.each([
    ['cut-off', 'cut-off'],
    ['offline', 'offline'],
    ['declined', 'declined']
  ] as const)('passes on a %s reply as a failure, billed', async (why, expected) => {
    const result = await planner(() => ({ status: 'failed', why, usage: USAGE })).plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'failed', why: expected, stage: 'outline', spentCents: USAGE_CENTS })
    expect((await ledger()).pending).toEqual([])
  })

  it('does not bill a call the key store refused before sending', async () => {
    const result = await planner(() => ({ status: 'failed', why: 'no-key' })).plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'ask-tyler', why: 'no-key', spentCents: 0 })
    const after = await ledger()
    expect(after.pending).toEqual([])
    expect(after.projects[PACK] ?? 0).toBe(0)
  })

  it('treats a reply that is not a reply as a billed error', async () => {
    const result = await planner(() => null as unknown as MakerReply).plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'failed', why: 'error', stage: 'outline' })
    expect((await ledger()).pending).toEqual([])
  })

  it('refuses unsafe tuning XML through the safety validator, holding nothing', async () => {
    const unsafe = '<!DOCTYPE I [<!ENTITY x "y">]><I c="Trait" i="trait" m="traits.traits" n="cozy_cabin:trait_cozy" s="0">&x;</I>'
    const result = await planner((kind, message, name) => (kind === 'tuning' ? text(unsafe) : wellBehaved(kind, message, name))).plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'failed', why: 'safety-blocked', stage: 'tuning:cozy', spentCents: 2 * USAGE_CENTS })
    expect(calls).toHaveLength(2)
    expect((await ledger()).pending).toEqual([])
  })

  it('refuses a tuning whose root is not the one asked for', async () => {
    const wrong = '<I c="Trait" i="trait" m="traits.traits" n="someone_else:trait" s="0"/>'
    const result = await planner((kind, message, name) => (kind === 'tuning' ? text(wrong) : wellBehaved(kind, message, name))).plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'failed', why: 'invalid-output', stage: 'tuning:cozy' })
  })

  it('refuses an unsafe script through the safety validator', async () => {
    const answer: Answer = (kind, message, name) => {
      if (kind === 'outline') return text(outlineJson({ needsScript: true, scriptSummary: 'Light the lanterns.' }))
      if (kind === 'script') return text(scriptJson('import os\nos.remove("x")\n'))
      return wellBehaved(kind, message, name)
    }
    const result = await planner(answer).plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'failed', why: 'safety-blocked', stage: 'script', spentCents: 5 * USAGE_CENTS })
    expect((await ledger()).pending).toEqual([])
  })

  it('matches the budget ledger spentCents when settling a reservation fails to save', async () => {
    const realGate = fakeGate()
    let writeCount = 0
    const flakyGate: typeof realGate = {
      async run(plan) {
        writeCount += 1
        // First write is reserveBudget (allow); second write is settleBudget (fail so pending stays billed in full).
        if (writeCount === 2) return { status: 'refused', why: 'gate' } as unknown as Awaited<ReturnType<typeof realGate.run>>
        return await realGate.run(plan)
      }
    }
    const result = await planner(() => text('not valid json'), { gate: flakyGate }).plan({ packId: PACK, idea: IDEA })
    expect(result.status).toBe('failed')
    if (result.status !== 'failed') return
    const after = await ledger()
    expect(after.pending).toHaveLength(1)
    expect(result.spentCents).toBe(after.pending[0]!.reservedCents)
    expect(result.spentCents).toBeGreaterThan(USAGE_CENTS)
  })
})

describe('plan: a tuning that does not compile', () => {
  it('stops right after that tuning, before any later call is paid for', async () => {
    compileControl.failNext = true
    const result = await planner().plan({ packId: PACK, idea: IDEA })
    expect(result).toMatchObject({ status: 'failed', why: 'invalid-output', stage: 'tuning:cozy', spentCents: 2 * USAGE_CENTS })
    expect(calls.map((c) => c.kind)).toEqual(['outline', 'tuning'])
    const after = await ledger()
    expect(after.pending).toEqual([])
    expect(after.projects).toEqual({ [PACK]: 2 * USAGE_CENTS })
  })
})

describe('plan: cancelling', () => {
  it('stops between calls, after settling the call already sent', async () => {
    const controller = new AbortController()
    const result = await planner((kind, message, name) => {
      if (kind === 'tuning') controller.abort()
      return wellBehaved(kind, message, name)
    }).plan({ packId: PACK, idea: IDEA, signal: controller.signal })
    expect(result).toMatchObject({ status: 'cancelled', stage: 'tuning:cozy', spentCents: 2 * USAGE_CENTS })
    expect(calls).toHaveLength(2)
    expect(await ledger()).toMatchObject({ pending: [], projects: { [PACK]: 2 * USAGE_CENTS } })
  })

  it('sends nothing when cancelled before it starts', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await planner().plan({ packId: PACK, idea: IDEA, signal: controller.signal })
    expect(result).toMatchObject({ status: 'cancelled', stage: 'outline', spentCents: 0 })
    expect(calls).toEqual([])
  })
})

describe('preview', () => {
  it('prices the pack without a paid call', async () => {
    const preview = await planner().preview({ packId: PACK, idea: IDEA })
    expect(calls).toEqual([])
    expect(preview.eligibility).toEqual({ kind: 'ok' })
    expect(preview.request).toContain('cozy cabin')
    expect(preview.packCapCents).toBe(400)
    expect(preview.packSpentCents).toBe(0)
    expect(preview.outlineMaxCents).toBeGreaterThan(0)
    expect(preview.tuningCallsAffordable).toBe(Math.floor((400 - preview.outlineMaxCents) / preview.tuningMaxCents))
  })

  it('prices each call at no less than what the plan then reserves', async () => {
    const preview = await planner().preview({ packId: PACK, idea: IDEA })
    planned(await planner().plan({ packId: PACK, idea: IDEA }))
    const [outline, ...tunings] = calls.map((c) => c.pendingDuringCall[0]!.reservedCents)
    expect(outline).toBe(preview.outlineMaxCents)
    for (const cents of tunings) expect(cents).toBeLessThanOrEqual(preview.tuningMaxCents)
  })

  it('says when an idea is refused', async () => {
    const preview = await planner().preview({ packId: PACK, idea: 'new sweaters and hair' })
    expect(preview.eligibility).toMatchObject({ kind: 'refused', why: 'needs-3d-or-cas' })
    expect(preview.request).toBe('')
  })

  it('sends a pack that has used its cap to Tyler', async () => {
    const held = await reserveBudget(budgetDeps, { projectId: PACK, model: THEMEPACK_PLANNER_MODEL, promptChars: 1, maxOutputTokens: 1 })
    if (!held.ok) throw new Error('reserve failed')
    await settleBudget(budgetDeps, held.reservation, { billed: true, usage: { ...USAGE, inputTokens: 0, outputTokens: 195_000 } })
    const preview = await planner().preview({ packId: PACK, idea: IDEA })
    expect(preview.packSpentCents).toBe(390)
    expect(preview.eligibility).toMatchObject({ kind: 'ask-tyler', why: 'per-pack-cap-reached' })
    expect(preview.tuningCallsAffordable).toBe(0)
  })
})
