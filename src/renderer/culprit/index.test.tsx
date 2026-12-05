import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { CulpritReport } from '../../shared/corebundle.ts'
import { sampleFinding, sampleScan } from '../../shared/testing/sample.ts'
import { CulpritSlot } from './index.tsx'

afterEach(() => cleanup())

const REPORT: CulpritReport = {
  status: 'done',
  hits: [],
  ambiguous: 0,
  cluesSeen: 2,
  lookup: 'done',
  packagesRead: 10,
  packagesSkipped: 0,
  tookMs: 40
}

function culpritFinding(id: string) {
  return sampleFinding({ id, rule: 'culprit-package', certainty: 'likely' })
}

describe('CulpritSlot', () => {
  it('renders nothing when enabled is false', () => {
    const { container } = render(<CulpritSlot enabled={false} scan={sampleScan({ culprit: REPORT, findings: [culpritFinding('a')] })} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing without a done report or without culprit cards', () => {
    const off = render(<CulpritSlot enabled scan={sampleScan({ culprit: { status: 'off', why: 'no-logs' } })} />)
    expect(off.container).toBeEmptyDOMElement()
    off.unmount()
    const none = render(<CulpritSlot enabled scan={sampleScan({ culprit: REPORT })} />)
    expect(none.container).toBeEmptyDOMElement()
  })

  it('says how many files the error reports point to', () => {
    render(
      <CulpritSlot
        enabled
        scan={sampleScan({ culprit: REPORT, findings: [culpritFinding('a'), culpritFinding('b'), sampleFinding()] })}
      />
    )
    expect(screen.getByTestId('culprit-slot')).toBeInTheDocument()
    expect(screen.getByText('Your error reports point to 2 files')).toBeInTheDocument()
  })
})
