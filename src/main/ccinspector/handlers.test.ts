// @vitest-environment node
// PR 1 stub tests: every ccinspector:* channel answers { status: 'not-ready' } and touches no AppContext port.
import { describe, expect, it } from 'vitest'
import type { AppContext } from '../ports.ts'
import { ccInspectorHandlers } from './handlers.ts'

function untouchableContext(): AppContext {
  return new Proxy({} as AppContext, {
    get(_target, prop) {
      throw new Error(`ccInspectorHandlers touched ctx.${String(prop)} while CC_INSPECTOR_READY is false`)
    }
  })
}

describe('ccInspectorHandlers (PR 1 not-ready stubs)', () => {
  it('returns { status: "not-ready" } on every channel without touching any port on ctx', async () => {
    const handlers = ccInspectorHandlers(untouchableContext())

    expect(await handlers['ccinspector:status'](undefined)).toEqual({ status: 'not-ready' })
    expect(await handlers['ccinspector:build']({})).toEqual({ status: 'not-ready' })
    expect(await handlers['ccinspector:cancel'](undefined)).toEqual({ status: 'not-ready' })
    expect(
      await handlers['ccinspector:items']({ snapshotId: '20261203-080000-0001', page: 0, pageSize: 20 })
    ).toEqual({ status: 'not-ready' })
    expect(await handlers['ccinspector:tray']({ snapshotId: '20261203-080000-0001' })).toEqual({
      status: 'not-ready'
    })
    expect(
      await handlers['ccinspector:thumbnail']({
        snapshotId: '20261203-080000-0001',
        of: 'item',
        itemId: 'i1'
      })
    ).toEqual({ status: 'not-ready' })
  })
})
