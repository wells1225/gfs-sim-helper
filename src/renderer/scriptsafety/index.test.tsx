import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RiskyScript } from '../../shared/corebundle.ts'
import { sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { ScriptRiskStop, ScriptSafetySlot } from './index.tsx'

afterEach(() => {
  cleanup()
})

const SAMPLE_RISKY: RiskyScript = {
  relPath: 'SuspiciousMod/loader_sample.ts4script',
  groupId: 'dir:suspiciousmod',
  indicators: ['download-and-run'],
  entry: 'loader_sample/__init__.py'
}

describe('ScriptSafetySlot', () => {
  it('renders nothing when disabled or when report status is not partial', () => {
    const scan = {
      ...sampleScan(),
      scriptSafety: {
        status: 'partial' as const,
        risky: [],
        watch: [],
        scriptsChecked: 2,
        scriptsSkipped: 1,
        tookMs: 6001
      }
    }
    const { container, rerender } = render(<ScriptSafetySlot scan={scan} enabled={false} />)
    expect(container.innerHTML).toBe('')

    rerender(
      <ScriptSafetySlot
        scan={{
          ...scan,
          scriptSafety: { status: 'done', risky: [], watch: [], scriptsChecked: 2, scriptsSkipped: 0, tookMs: 10 }
        }}
        enabled
      />
    )
    expect(container.innerHTML).toBe('')
  })

  it('renders a calm partial notice when enabled and report status is partial', () => {
    const scan = {
      ...sampleScan(),
      scriptSafety: {
        status: 'partial' as const,
        risky: [],
        watch: [],
        scriptsChecked: 2,
        scriptsSkipped: 2,
        tookMs: 6001
      }
    }
    render(<ScriptSafetySlot scan={scan} enabled />)
    expect(screen.getByTestId('script-safety-partial')).toBeTruthy()
    expect(screen.getByText(/Some script mods were skipped/i)).toBeTruthy()
  })
})

describe('ScriptRiskStop', () => {
  it('renders nothing when disabled or risky is empty', () => {
    const { container } = render(
      <ScriptRiskStop risky={[SAMPLE_RISKY]} onPlayAnyway={vi.fn()} onDismiss={vi.fn()} enabled={false} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('renders risky files with Set these aside and Play anyway actions', async () => {
    const onPlayAnyway = vi.fn()
    const onDismiss = vi.fn()
    const api = fakeApi({
      'fix:apply': { status: 'done', entry: sampleJournalEntry({ action: 'set-aside-files' }) }
    })

    render(
      <ApiProvider value={api}>
        <ScriptRiskStop risky={[SAMPLE_RISKY]} onPlayAnyway={onPlayAnyway} onDismiss={onDismiss} enabled />
      </ApiProvider>
    )

    expect(screen.getByTestId('script-risk-stop-dialog')).toBeTruthy()
    expect(screen.getByText(SAMPLE_RISKY.relPath)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Play anyway' }))
    expect(onPlayAnyway).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Set these aside' }))
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1))
    expect(api.calls).toContainEqual({
      channel: 'fix:apply',
      req: {
        via: 'finding',
        findingId: `risky-script:${SAMPLE_RISKY.relPath}`,
        fix: 'set-aside-files'
      }
    })
  })

  it('shows a calm error notice if setting aside is refused', async () => {
    const onDismiss = vi.fn()
    const api = fakeApi({
      'fix:apply': { status: 'refused', refusal: { why: 'fifty-fifty-running' } }
    })

    render(
      <ApiProvider value={api}>
        <ScriptRiskStop risky={[SAMPLE_RISKY]} onPlayAnyway={vi.fn()} onDismiss={onDismiss} enabled />
      </ApiProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Set these aside' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('shows the true total and sets aside every risky script when more than 20 are reported', async () => {
    const onDismiss = vi.fn()
    const many: RiskyScript[] = Array.from({ length: 22 }, (_, i) => ({
      ...SAMPLE_RISKY,
      relPath: `SuspiciousMod/mod_${String(i + 1).padStart(2, '0')}.ts4script`
    }))
    const api = fakeApi({
      'fix:apply': { status: 'done', entry: sampleJournalEntry({ action: 'set-aside-files' }) }
    })

    render(
      <ApiProvider value={api}>
        <ScriptRiskStop risky={many} onPlayAnyway={vi.fn()} onDismiss={onDismiss} enabled />
      </ApiProvider>
    )

    expect(screen.getByText(/Script mods \(22\)/)).toBeTruthy()
    expect(screen.getByText(/Showing first 20 of 22/i)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Set these aside' }))
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1))
    expect(api.calls.filter((c) => c.channel === 'fix:apply')).toHaveLength(22)
  })
})
