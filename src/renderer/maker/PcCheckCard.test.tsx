import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiProvider } from '../api.tsx'
import { fakeApi, sampleStudio3dPcCheck, type FakeApiAnswers } from '../testing/fake-api.ts'
import { PcCheckCard } from './PcCheckCard.tsx'

afterEach(() => {
  cleanup()
})

const FORBIDDEN_HER_JARGON =
  /\b(?:VRAM|CUDA|sm_120|Blackwell|MiB|PyTorch|nvidia-smi|SF3D|GGUF|DBPF|FNV|IPC|JSON|SHA-256|traceback)\b/i

function renderCard(answers: FakeApiAnswers = {}, disabled = false) {
  const api = fakeApi(answers)
  const onOpen = vi.fn()
  const onSetup = vi.fn()
  render(
    <ApiProvider value={api}>
      <PcCheckCard prompt="" disabled={disabled} onOpen={onOpen} onSetup={onSetup} />
    </ApiProvider>
  )
  return { api, onOpen, onSetup }
}

describe('PcCheckCard', () => {
  it('offers the free builder by keyboard without checking the PC, charging or installing anything', async () => {
    const user = userEvent.setup()
    const { api, onOpen, onSetup } = renderCard({ 'studio3d:pc-status': { lastCheck: null } })
    expect(document.body).toHaveTextContent(/Build your own.*free.*on this PC/i)
    expect(document.body).toHaveTextContent(/no key, sign-in or download/i)
    expect(document.body).toHaveTextContent(/nothing downloads automatically/i)
    expect(document.body.textContent).not.toMatch(/coming soon|next update|install all|check my PC/i)
    expect(document.body.textContent).not.toMatch(FORBIDDEN_HER_JARGON)
    expect(document.body.textContent).not.toMatch(/[\u2014\u2013]/)
    expect(document.body.textContent).not.toMatch(/email|tyler|drive|relay/i)
    await user.tab()
    expect(screen.getByRole('button', { name: 'Open Make furniture' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onSetup).not.toHaveBeenCalled()
    expect(api.calls).toEqual([])
  })

  it('leaves recommendations and installation to setup even for a previously checked PC', async () => {
    const user = userEvent.setup()
    const lastCheck = sampleStudio3dPcCheck({ installSizeLabel: '11 GB' })
    expect(lastCheck.summary).toMatch(/optional 3D tools.*Make furniture/i)
    expect(lastCheck.summary).not.toMatch(/next update/i)
    const { api, onSetup, onOpen } = renderCard({ 'studio3d:pc-status': { lastCheck } })
    expect(document.body.textContent).not.toContain(lastCheck.summary)
    expect(document.body.textContent).not.toMatch(/11 GB|install all|check again|next update/i)
    expect(screen.queryByTestId('studio3d-recommended-items')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Optional PC setup' }))
    expect(onSetup).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
    expect(api.calls).toEqual([])
  })

  it('can open the builder even if PC checks are unavailable, without leaking technical details', async () => {
    const user = userEvent.setup()
    const { api, onOpen } = renderCard({
      'studio3d:pc-status': () => Promise.reject(new Error('raw error')),
      'studio3d:pc-check': () => Promise.reject(new Error('raw error'))
    })
    await user.click(screen.getByRole('button', { name: 'Open Make furniture' }))
    expect(onOpen).toHaveBeenCalledOnce()
    expect(document.body.textContent).not.toMatch(/raw error/i)
    expect(document.body.textContent).not.toMatch(FORBIDDEN_HER_JARGON)
    expect(api.calls).toEqual([])
  })

  it('disables both destinations during a pending action', async () => {
    const user = userEvent.setup()
    const { api, onOpen, onSetup } = renderCard({}, true)
    for (const name of ['Open Make furniture', 'Optional PC setup']) {
      const button = screen.getByRole('button', { name })
      expect(button).toBeDisabled()
      await user.click(button)
    }
    expect(onOpen).not.toHaveBeenCalled()
    expect(onSetup).not.toHaveBeenCalled()
    expect(api.calls).toEqual([])
  })
})
