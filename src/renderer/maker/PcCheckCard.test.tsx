import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { ApiProvider } from '../api.tsx'
import { fakeApi, sampleStudio3dPcCheck, type FakeApiAnswers } from '../testing/fake-api.ts'
import { PcCheckCard } from './PcCheckCard.tsx'

afterEach(() => {
  cleanup()
})

const FORBIDDEN_HER_JARGON =
  /\b(?:VRAM|CUDA|sm_120|Blackwell|MiB|PyTorch|nvidia-smi|SF3D|GGUF|DBPF|FNV|IPC|JSON|SHA-256|traceback)\b/i

function renderCard(answers: FakeApiAnswers = {}) {
  const api = fakeApi(answers)
  const utils = render(
    <ApiProvider value={api}>
      <PcCheckCard />
    </ApiProvider>
  )
  return { api, ...utils }
}

describe('PcCheckCard', () => {
  it('shows Check my PC initially, runs studio3d:pc-check on click, and displays recommended items with one-click Install all', async () => {
    const user = userEvent.setup()
    const { api } = renderCard({
      'studio3d:pc-status': { lastCheck: null },
      'studio3d:pc-check': sampleStudio3dPcCheck({
        summary:
          'We checked your PC and picked the best 3D add-on for building mods (about 7.5 GB, you have 142 GB free). The download will unlock in the next update.',
        tip: "Updating your PC's graphics software later may unlock even higher 3D quality."
      })
    })

    const btn = await screen.findByRole('button', { name: 'Check my PC' })
    await user.click(btn)

    expect(await screen.findByTestId('studio3d-pc-check-result')).toBeInTheDocument()
    expect(
      screen.getByText(
        'We checked your PC and picked the best 3D add-on for building mods (about 7.5 GB, you have 142 GB free). The download will unlock in the next update.'
      )
    ).toBeInTheDocument()
    expect(screen.getByText(/graphics software later/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'studio3d:pc-check')).toBe(true)

    // Recommended items list + single one-click Install all button
    const itemsList = screen.getByTestId('studio3d-recommended-items')
    expect(itemsList).toHaveTextContent('3D Model Builder (trellis.cpp)')
    expect(itemsList).toHaveTextContent('3D Cleanup & Materials (Portable Blender)')
    expect(itemsList).toHaveTextContent('Mesh Smoother (AutoRemesher)')
    const installAllBtn = screen.getByRole('button', { name: 'Install all (7.5 GB)' })
    expect(installAllBtn).toBeDisabled()
    expect(screen.getByText(/One-click install unlocks in the next update/i)).toBeInTheDocument()

    // Never show GPU jargon, em/en dashes, or mention emailing Tyler / Drive / relay
    expect(document.body.textContent).not.toMatch(FORBIDDEN_HER_JARGON)
    expect(document.body.textContent).not.toMatch(/[\u2014\u2013]/)
    expect(document.body.textContent).not.toMatch(/email|tyler|drive|relay/i)
  })

  it('restores a previous check result from studio3d:pc-status on mount', async () => {
    renderCard({
      'studio3d:pc-status': {
        lastCheck: sampleStudio3dPcCheck({
          headline: 'Your PC is ready for the full 3D furniture & decor add-on',
          installSizeLabel: '11 GB'
        })
      }
    })

    expect(await screen.findByText('Your PC is ready for the full 3D furniture & decor add-on')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Install all (11 GB)' })).toBeDisabled()
  })

  it('shows a calm warning if studio3d:pc-check rejects, without leaking technical details', async () => {
    const user = userEvent.setup()
    renderCard({
      'studio3d:pc-status': { lastCheck: null },
      'studio3d:pc-check': () => Promise.reject(new Error('raw error'))
    })

    await user.click(await screen.findByRole('button', { name: 'Check my PC' }))
    expect(await screen.findByText(/Could not check your PC right now/i)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_HER_JARGON)
  })
})
