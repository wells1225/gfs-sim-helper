// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  analyzeTracebackFrames,
  classifyFrames,
  classifyWrapperFrame,
  isWrapperFrame,
  isWrapperFunctionName,
  type WrapperFrameInput
} from './wrappers.ts'

describe('wrapper / pass-through frame classifier (B2 / H3)', () => {
  it('identifies the five shared injectors and diagnostic hooks by frame path', () => {
    const cases: Array<[string, ReturnType<typeof classifyWrapperFrame>]> = [
      ['E:\\Builds\\MCCC_2026\\mc_cmd_center\\mc_injections.py', 'mccc'],
      ['C:\\Mods\\mc_injections.pyc', 'mccc'],
      ['C:\\Builds\\BE\\tmex_betterexceptions\\patcher.py', 'better-exceptions'],
      ['C:\\Builds\\BE\\betterexceptions\\hooks.py', 'better-exceptions'],
      ['D:\\Dev\\Sims4CommunityLib\\sims4communitylib\\utils\\common_injection_utils.py', 'sims4communitylib'],
      ['D:\\Dev\\lot51_core\\utils\\injection.py', 'lot51-core'],
      ['C:\\Mods\\xml_injector\\injector.py', 'xml-injector'],
      ['C:\\Mods\\Scumbumbo_XMLInjector_Script.ts4script\\injector.py', 'generic-injector']
    ]

    for (const [path, expected] of cases) {
      const frame: WrapperFrameInput = { path, line: 42, origin: 'mod' }
      expect(classifyWrapperFrame(frame), path).toBe(expected)
      expect(isWrapperFrame(frame), path).toBe(true)
    }
  })

  it('never misclassifies game frames or ordinary mod files that merely mention a library name', () => {
    const nonWrappers: WrapperFrameInput[] = [
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Server\\scheduling.py', line: 219, origin: 'game' },
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Core\\sims4\\mc_injections.py', line: 10, origin: 'game' },
      { path: 'C:\\Users\\ModAuthor\\Projects\\wicked_wardrobe\\outfit_picker.py', line: 142, origin: 'mod' },
      { path: 'C:\\Users\\ModAuthor\\my_mod\\xml_injector_adapter.py', line: 15, origin: 'mod' },
      { path: 'C:\\Users\\ModAuthor\\my_mod\\lot51_core_helper.py', line: 33, origin: 'mod' },
      { path: 'C:\\Users\\ModAuthor\\my_mod\\sims4communitylib_bridge.py', line: 12, origin: 'mod' }
    ]

    for (const frame of nonWrappers) {
      expect(classifyWrapperFrame(frame), frame.path).toBeNull()
      expect(isWrapperFrame(frame), frame.path).toBe(false)
    }
  })

  it.each(['Mods/constructor.py', 'Mods/__proto__.ts4script/outfit.py', 'Mods/__proto__.pyc'])(
    'treats %s as an ordinary mod even when its name is inherited by objects',
    (path) => {
      const frame: WrapperFrameInput = { path, line: 17, origin: 'mod' }
      expect(classifyWrapperFrame(frame)).toBeNull()
      expect(analyzeTracebackFrames([frame])).toMatchObject({
        primaryModFrame: frame, wrapperFrames: [], passThroughOnly: false
      })
    }
  )

  it('keeps looking for the real wrapper after a filename matching an inherited property', () => {
    expect(classifyWrapperFrame({ path: 'Mods/mc_cmd_center/constructor.py', line: 1, origin: 'mod' })).toBe('mccc')
  })

  it('matches known wrapper function names and stays bounded and ReDoS-safe', () => {
    for (const fn of ['wrapper', '_wrapped_function', 'inject_to', '_injected_fn', 'hooked_call', '__call__', 'inner', '_original']) {
      expect(isWrapperFunctionName(fn), fn).toBe(true)
    }

    for (const fn of ['apply_outfit', 'on_sim_added', '', null, undefined, `${'wrap_'.repeat(40)}x`]) {
      expect(isWrapperFunctionName(fn), String(fn)).toBe(false)
    }

    // Adversarial 8 MB input must finish cleanly in linear/O(1) time.
    const huge = `wrap_${'a'.repeat(8 * 1024 * 1024)}`
    const start = performance.now()
    expect(isWrapperFunctionName(huge)).toBe(false)
    expect(classifyWrapperFrame({ path: huge, line: 1, origin: 'mod', fn: huge })).toBeNull()
    expect(performance.now() - start).toBeLessThan(500)
  })

  it('marks MCCC pass-through wrapping a game error as passThroughOnly (no primaryModFrame)', () => {
    const frames: WrapperFrameInput[] = [
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Server\\scheduling.py', line: 219, origin: 'game' },
      { path: 'E:\\Builds\\MCCC\\mc_cmd_center\\mc_injections.py', line: 88, origin: 'mod', fn: '_wrapped_function' },
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Core\\sims4\\tuning\\tunable.py', line: 2138, origin: 'game' }
    ]

    const result = analyzeTracebackFrames(frames)
    expect(result.passThroughOnly).toBe(true)
    expect(result.innermostIsMod).toBe(false)
    expect(result.primaryModFrame).toBeNull()
    expect(result.outerModFrames).toEqual([])
    expect(result.wrapperFrames).toHaveLength(1)
    expect(result.wrapperFrames[0]!.wrapperKind).toBe('mccc')
  })

  it('distinguishes an injector pass-through from the innermost failing mod frame', () => {
    const frames: WrapperFrameInput[] = [
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Server\\scheduling.py', line: 219, origin: 'game' },
      { path: 'C:\\Mods\\xml_injector\\injector.py', line: 11, origin: 'mod' },
      { path: 'C:\\Users\\Author\\mod_a\\outer.py', line: 25, origin: 'mod', fn: 'dispatch' },
      { path: 'C:\\Users\\Author\\wicked_wardrobe\\outfit_picker.py', line: 142, origin: 'mod', fn: 'apply_outfit' }
    ]

    const result = analyzeTracebackFrames(frames)
    expect(result.passThroughOnly).toBe(false)
    expect(result.innermostIsMod).toBe(true)
    expect(result.primaryModFrame?.path).toBe('C:\\Users\\Author\\wicked_wardrobe\\outfit_picker.py')
    expect(result.outerModFrames.map((f) => f.path)).toEqual(['C:\\Users\\Author\\mod_a\\outer.py'])
    expect(result.wrapperFrames).toHaveLength(1)
    expect(result.wrapperFrames[0]!.wrapperKind).toBe('xml-injector')
  })

  it('treats wrapper-fn as pass-through only when outer, never when the innermost frame itself failed', () => {
    const outerWrapper: WrapperFrameInput[] = [
      { path: 'C:\\Mods\\helper_mod\\hooks.py', line: 10, origin: 'mod', fn: '_wrapped_function' },
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Server\\sim_info.py', line: 99, origin: 'game' }
    ]
    const outerResult = analyzeTracebackFrames(outerWrapper)
    expect(outerResult.passThroughOnly).toBe(true)
    expect(outerResult.primaryModFrame).toBeNull()
    expect(outerResult.wrapperFrames[0]!.wrapperKind).toBe('wrapper-fn')

    const innermostWrapperFn: WrapperFrameInput[] = [
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Server\\scheduling.py', line: 219, origin: 'game' },
      { path: 'C:\\Mods\\buggy_mod\\main.py', line: 44, origin: 'mod', fn: '_wrapped_function' }
    ]
    const innerResult = analyzeTracebackFrames(innermostWrapperFn)
    expect(innerResult.passThroughOnly).toBe(false)
    expect(innerResult.innermostIsMod).toBe(true)
    expect(innerResult.primaryModFrame?.path).toBe('C:\\Mods\\buggy_mod\\main.py')
  })

  it('preserves frame ordering in classifyFrames and handles empty/game-only tracebacks', () => {
    const empty = analyzeTracebackFrames([])
    expect(empty).toEqual({
      innermostIsMod: false,
      primaryModFrame: null,
      outerModFrames: [],
      wrapperFrames: [],
      passThroughOnly: false
    })

    const gameOnly = analyzeTracebackFrames([
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Server\\scheduling.py', line: 219, origin: 'game' }
    ])
    expect(gameOnly.passThroughOnly).toBe(false)
    expect(gameOnly.primaryModFrame).toBeNull()

    const classified = classifyFrames([
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Server\\scheduling.py', line: 219, origin: 'game' },
      { path: 'C:\\Mods\\lot51_core\\utils\\injection.py', line: 12, origin: 'mod' },
      { path: 'C:\\Mods\\cool_mod\\feature.py', line: 99, origin: 'mod' }
    ])
    expect(classified.map((c) => c.role)).toEqual(['game', 'wrapper', 'mod'])
  })
})
