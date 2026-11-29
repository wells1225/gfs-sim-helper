import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { Scan } from '../../shared/model.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { NavProvider } from '../nav.tsx'
import { SessionProvider, useSession } from '../session.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { SendToTyler } from './SendToTyler.tsx'

afterEach(() => {
  cleanup()
})

const FOLDER = 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4'
const SAVED = { status: 'saved' as const, fileName: 'Sims Helper report.zip', entries: ['Read me.txt'] }

function ScanProbe() {
  const { scan } = useSession()
  return <output data-testid="scan-id">{scan?.id ?? 'none'}</output>
}

describe('SendToTyler', () => {
  it('explains what the zip holds, builds the report, shows the file name, and reveals it on Desktop', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'report:build': {
        status: 'saved',
        fileName: 'Sims Helper report 20261124-120000.zip',
        entries: ['Read me.txt', 'lastException_63887259912.txt', 'Options.ini', 'GameVersion.txt', 'scan.json', 'AddonGameInstance.json']
      },
      'report:reveal': undefined
    })

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={sampleScan()}>
          <NavProvider initial={{ screen: 'send-to-tyler' }}>
            <SendToTyler />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    expect(screen.getByText(/crash logs and mod list/i)).toBeInTheDocument()
    expect(screen.getByText(/never your saves/i)).toBeInTheDocument()
    expect(screen.getByText(/user name is removed/i)).toBeInTheDocument()
    expect(screen.getByText(/plain-language summary \(Read me\.txt\)/i)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/[\u2013\u2014]/)

    await user.click(screen.getByRole('button', { name: /create report zip/i }))

    expect(await screen.findByText('Sims Helper report 20261124-120000.zip')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('—')
    const showBtn = screen.getByRole('button', { name: /show on desktop/i })
    await user.click(showBtn)

    expect(api.calls.map((c) => c.channel)).toEqual(['report:build', 'report:reveal'])
  })

  it('stays calm when the safety check itself fails, and never shows the raw reason', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'report:build': { status: 'failed', why: 'write-refused', detail: 'check-failed' }
    })

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={sampleScan()}>
          <NavProvider initial={{ screen: 'send-to-tyler' }}>
            <SendToTyler />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    await user.click(screen.getByRole('button', { name: /create report zip/i }))

    expect(await screen.findByText(/couldn't make sure your Desktop was safe to save to/i)).toBeInTheDocument()
    expect(screen.getByText(/nothing was saved or changed/i)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('check-failed')
    expect(screen.getByRole('button', { name: /create report zip/i })).toBeEnabled()
  })

  it('checks the tested folder again first when a 50/50 test cleared the check-up', async () => {
    const user = userEvent.setup()
    const fresh: Scan = { ...sampleScan(), id: 'fresh-after-fifty' }
    const api = fakeApi({ 'scan:run': { status: 'done', scan: fresh }, 'report:build': SAVED })

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={null}>
          <NavProvider initial={{ screen: 'send-to-tyler', folderPath: FOLDER }}>
            <SendToTyler />
            <ScanProbe />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    await user.click(screen.getByRole('button', { name: /create report zip/i }))

    expect(await screen.findByText('Sims Helper report.zip')).toBeInTheDocument()
    expect(api.calls.map((c) => c.channel)).toEqual(['scan:run', 'report:build'])
    expect(api.calls[0]!.req).toEqual({ folderPath: FOLDER, symptom: 'not-sure' })
    expect(screen.getByTestId('scan-id')).toHaveTextContent('fresh-after-fifty')
  })

  it('re-check 20: checks the tested folder first and packs it when the check-up is of another folder', async () => {
    const user = userEvent.setup()
    const other: Scan = {
      ...sampleScan(),
      id: 'check-up-of-other-folder',
      folder: { ...sampleScan().folder, path: 'C:\\Users\\Lila\\Documents\\Electronic Arts\\Die Sims 4' }
    }
    const tested: Scan = { ...sampleScan(), id: 'tested-folder', folder: { ...sampleScan().folder, path: FOLDER } }
    const api = fakeApi({ 'scan:run': { status: 'done', scan: tested }, 'report:build': SAVED })

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={other}>
          <NavProvider initial={{ screen: 'send-to-tyler', folderPath: FOLDER }}>
            <SendToTyler />
            <ScanProbe />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    await user.click(screen.getByRole('button', { name: /create report zip/i }))

    expect(await screen.findByText('Sims Helper report.zip')).toBeInTheDocument()
    expect(api.calls.map((c) => c.channel)).toEqual(['scan:run', 'report:build'])
    expect(api.calls[0]!.req).toEqual({ folderPath: FOLDER, symptom: 'not-sure' })
    expect(api.calls[1]!.req).toEqual({ folderPath: FOLDER })
    expect(screen.getByTestId('scan-id')).toHaveTextContent('tested-folder')
  })

  it('re-check 20: does not check again when the check-up is of the tested folder, spelled differently', async () => {
    const user = userEvent.setup()
    const same: Scan = { ...sampleScan(), id: 'same-folder', folder: { ...sampleScan().folder, path: FOLDER } }
    const api = fakeApi({ 'report:build': SAVED })

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={same}>
          <NavProvider initial={{ screen: 'send-to-tyler', folderPath: FOLDER.toLowerCase().replaceAll('\\', '/') }}>
            <SendToTyler />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    await user.click(screen.getByRole('button', { name: /create report zip/i }))

    expect(await screen.findByText('Sims Helper report.zip')).toBeInTheDocument()
    expect(api.calls.map((c) => c.channel)).toEqual(['report:build'])
  })

  it('checks the folder again and retries once when main says its check-up was cleared', async () => {
    const user = userEvent.setup()
    const stale = sampleScan()
    const fresh: Scan = { ...stale, id: 'fresh-after-fifty' }
    let builds = 0
    const api = fakeApi({
      'scan:run': { status: 'done', scan: fresh },
      'report:build': () => (++builds === 1 ? { status: 'failed', why: 'no-scan', detail: '' } : SAVED)
    })

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={stale}>
          <NavProvider initial={{ screen: 'send-to-tyler' }}>
            <SendToTyler />
            <ScanProbe />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    await user.click(screen.getByRole('button', { name: /create report zip/i }))

    expect(await screen.findByText('Sims Helper report.zip')).toBeInTheDocument()
    expect(api.calls.map((c) => c.channel)).toEqual(['report:build', 'scan:run', 'report:build'])
    expect(api.calls[1]!.req).toEqual({ folderPath: stale.folder.path, symptom: 'not-sure' })
    expect(screen.getByTestId('scan-id')).toHaveTextContent('fresh-after-fifty')
  })

  it('re-check 21: binds the ordinary check-up route to the folder on screen, so main never packs another folder', async () => {
    const user = userEvent.setup()
    const folderA: Scan = { ...sampleScan(), id: 'folder-a', folder: { ...sampleScan().folder, path: FOLDER } }
    const freshA: Scan = { ...folderA, id: 'folder-a-again' }
    let rescannedA = false
    const api = fakeApi({
      'scan:run': () => {
        rescannedA = true
        return { status: 'done', scan: freshA }
      },
      // Main holds folder B's check-up: asked for folder A, it says it has none until folder A is checked again.
      'report:build': () => (rescannedA ? SAVED : { status: 'failed', why: 'no-scan', detail: '' })
    })

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={folderA}>
          <NavProvider initial={{ screen: 'send-to-tyler' }}>
            <SendToTyler />
            <ScanProbe />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    await user.click(screen.getByRole('button', { name: /create report zip/i }))

    expect(await screen.findByText('Sims Helper report.zip')).toBeInTheDocument()
    expect(api.calls.map((c) => c.channel)).toEqual(['report:build', 'scan:run', 'report:build'])
    expect(api.calls[0]!.req).toEqual({ folderPath: FOLDER })
    expect(api.calls[1]!.req).toEqual({ folderPath: FOLDER, symptom: 'not-sure' })
    expect(api.calls[2]!.req).toEqual({ folderPath: FOLDER })
    expect(screen.getByTestId('scan-id')).toHaveTextContent('folder-a-again')
  })
})
