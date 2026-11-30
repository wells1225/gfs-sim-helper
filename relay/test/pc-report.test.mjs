import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { buildPcReportEmail, buildPcReportSubject, validatePcReport } from '../pc-report.mjs'
import { RELAY, SECRET_TO, makeEnv } from './helpers.mjs'

const PC1 = 'pc-20261128-183000-ab12'
const PC2 = 'pc-20261128-190000-cd34'
const REQ1 = 'r-20261128-183100-ef56'

function sampleReportObj(id = PC1, overrides = {}) {
  return {
    format: 1,
    id,
    at: '2026-11-28T18:30:00.000Z',
    fingerprint: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    hardware: {
      nvidia: {
        name: 'NVIDIA GeForce RTX 5060',
        vramMB: 8151,
        vramGB: 8,
        driverVersion: '576.57',
        computeCap: '12.0',
        isBlackwell: true,
        driverOk: true,
      },
      systemRamGB: 32,
      cpuModel: 'AMD Ryzen 7 7800X3D',
      freeDiskGB: 142.5,
    },
    pick: {
      tier: 'mid-local',
      modelId: 'trellis2-gguf-q4',
      modelLabel: 'trellis.cpp + trellis2-gguf Q4 + MV-Adapter',
      estimatedDownloadGB: 7.5,
      components: [
        'trellis.cpp + trellis2-gguf Q4 (MIT, ungated)',
        'MV-Adapter SD2.1 (Apache-2.0)',
        'Portable Blender + blender-skills + CC0 materials',
        'AutoRemesher (MIT)',
      ],
      reason: '8 GB NVIDIA GPU, 32 GB RAM, and 142.5 GB free disk meet mid-local requirements for ungated trellis.cpp Q4 + MV-Adapter',
      warnings: [],
    },
    ...overrides,
  }
}

describe('pc-report validation and email builder', () => {
  it('accepts valid NVIDIA and non-NVIDIA reports and strips unknown fields', () => {
    const raw = JSON.stringify({ ...sampleReportObj(), extraField: 'should-not-appear' })
    const res = validatePcReport(raw, PC1)
    assert.equal(res.ok, true)
    assert.equal('extraField' in res.report, false)

    const noGpu = sampleReportObj(PC1, {
      hardware: { nvidia: null, systemRamGB: 16, cpuModel: 'Intel Core i5-12400', freeDiskGB: 80 },
      pick: {
        tier: 'procedural-only',
        modelId: 'procedural-blender',
        modelLabel: 'Portable Blender + Modular Studio',
        estimatedDownloadGB: 0.35,
        components: ['Portable Blender + blender-skills + CC0 materials', 'Modular Builder & Recolor Studio'],
        reason: 'No NVIDIA GPU detected; using Portable Blender, Claude procedural bpy, and Modular Studio',
        warnings: [],
      },
    })
    const resNoGpu = validatePcReport(JSON.stringify(noGpu), PC1)
    assert.equal(resNoGpu.ok, true)
    assert.equal(
      buildPcReportSubject(resNoGpu.report),
      '[Sims Helper] PC check: No NVIDIA GPU / 16 GB RAM -> procedural-only (Portable Blender + Modular Studio)',
    )
  })

  for (const [label, mutator, expectedReason] of [
    ['wrong format', (o) => ({ ...o, format: 2 }), /format is not 1/],
    ['id mismatch', (o) => ({ ...o, id: PC2 }), /does not match/],
    ['bad fingerprint', (o) => ({ ...o, fingerprint: 'not-hex!' }), /fingerprint/],
    ['unknown tier', (o) => ({ ...o, pick: { ...o.pick, tier: 'super-ultra' } }), /pick\.tier/],
    ['unknown modelId', (o) => ({ ...o, pick: { ...o.pick, modelId: 'paid-cloud-api' } }), /pick\.modelId/],
    ['empty components', (o) => ({ ...o, pick: { ...o.pick, components: [] } }), /pick\.components/],
    ['control char in component', (o) => ({ ...o, pick: { ...o.pick, components: ['ok\u0007bad'] } }), /pick\.components has a bad entry/],
    ['negative VRAM', (o) => ({ ...o, hardware: { ...o.hardware, nvidia: { ...o.hardware.nvidia, vramMB: -1 } } }), /vramMB/],
    ['huge RAM', (o) => ({ ...o, hardware: { ...o.hardware, systemRamGB: 99999 } }), /systemRamGB/],
    ['bad driverVersion', (o) => ({ ...o, hardware: { ...o.hardware, nvidia: { ...o.hardware.nvidia, driverVersion: '576.57\r\nBcc: evil@x.test' } } }), /driverVersion/],
    ['header injection in GPU name', (o) => ({ ...o, hardware: { ...o.hardware, nvidia: { ...o.hardware.nvidia, name: 'RTX 5060\r\nBcc: evil@x.test' } } }), /nvidia\.name/],
    ['header injection in modelLabel', (o) => ({ ...o, pick: { ...o.pick, modelLabel: 'Model\nBcc: evil@x.test' } }), /modelLabel/],
    ['control char in warning', (o) => ({ ...o, pick: { ...o.pick, warnings: ['ok', 'bad\u0007warn'] } }), /warnings has a bad entry/],
    ['too many warnings', (o) => ({ ...o, pick: { ...o.pick, warnings: Array.from({ length: 11 }, (_, i) => `w${i}`) } }), /warnings is not a short list/],
  ]) {
    it(`rejects invalid PC report: ${label}`, () => {
      const bad = mutator(sampleReportObj())
      const res = validatePcReport(JSON.stringify(bad), PC1)
      assert.equal(res.ok, false)
      assert.match(res.reason, expectedReason)
    })
  }

  it('rejects oversized > 4 KB reports and prevents header injection in buildPcReportEmail', () => {
    const huge = JSON.stringify({ pad: 'A'.repeat(4500) })
    const res = validatePcReport(huge, PC1)
    assert.equal(res.ok, false)
    assert.match(res.reason, /larger than 4096/)

    const valid = validatePcReport(JSON.stringify(sampleReportObj()), PC1)
    assert.equal(valid.ok, true)
    assert.throws(() => buildPcReportEmail('a@b.test\r\nBcc: c@d.test', valid.report))

    const rawMail = buildPcReportEmail(SECRET_TO, valid.report)
    const [headers] = rawMail.split('\n\n')
    assert.equal(headers.split('\n').filter((l) => /^Subject:/i.test(l)).length, 1)
    assert.equal(headers.split('\n').filter((l) => /^Bcc:/i.test(l)).length, 0)
    for (const line of rawMail.split('\n')) {
      assert.ok(Buffer.byteLength(line) <= 998)
    }
  })
})

describe('m8-relay pc-reports integration', () => {
  let t
  beforeEach(() => {
    t = makeEnv()
  })
  afterEach(() => {
    t.assertNoSecrets()
    t.cleanup()
  })

  it('emails Tyler once for a new PC report with components and rationale, even when requests/ does not exist, and deduplicates on the second run', async () => {
    t.addPcReport(PC1)
    const r = await t.run(RELAY)
    assert.equal(r.code, 0, r.stderr)

    const mails = t.mails()
    assert.equal(mails.length, 1)
    const [mail] = mails
    assert.match(mail, new RegExp(`^To: ${SECRET_TO.replace(/\./g, '\\.')}$`, 'm'))
    assert.match(
      mail,
      /^Subject: \[Sims Helper\] PC check: NVIDIA GeForce RTX 5060 \(8 GB\) \/ 32 GB RAM -> mid-local \(trellis\.cpp \+ trellis2-gguf Q4 \+ MV-Adapter\)$/m,
    )
    assert.ok(mail.includes('GPU: NVIDIA GeForce RTX 5060'))
    assert.ok(mail.includes('VRAM: 8 GB (8151 MB)'))
    assert.ok(mail.includes('Blackwell: yes, driver check: OK'))
    assert.ok(mail.includes('CPU: AMD Ryzen 7 7800X3D'))
    assert.ok(mail.includes('RAM: 32 GB'))
    assert.ok(mail.includes('Free disk: 142.5 GB'))
    assert.ok(mail.includes('Tier: mid-local'))
    assert.ok(mail.includes('Components:'))
    assert.ok(mail.includes('trellis.cpp + trellis2-gguf Q4 (MIT, ungated)'))
    assert.ok(mail.includes('MV-Adapter SD2.1 (Apache-2.0)'))
    assert.ok(mail.includes('AutoRemesher (MIT)'))
    assert.ok(mail.includes('Rationale:'))
    assert.deepEqual(t.seen().seen, [PC1])

    // Second run sends nothing and does not re-read the file
    const r2 = await t.run(RELAY)
    assert.equal(r2.code, 0, r2.stderr)
    assert.equal(t.mails().length, 1)
    assert.match(r2.stdout, /No new PC reports/)
    assert.equal(t.rcloneCalls().filter((a) => a[0] === 'cat').length, 1)
  })

  it('handles both requests/ and pc-reports/ in one run and retries pc-reports on msmtp failure', async () => {
    t.addRequest(REQ1)
    t.addPcReport(PC1)
    const failed = await t.run(RELAY, [], { FAKE_MSMTP_FAIL: '1' })
    assert.equal(failed.code, 1)
    assert.equal(t.mails().length, 0)

    const retried = await t.run(RELAY)
    assert.equal(retried.code, 0, retried.stderr)
    assert.equal(t.mails().length, 2)
    assert.deepEqual(t.seen().seen, [PC1, REQ1])
  })

  it('skips bad PC reports without leaking contents and ignores non-report filenames', async () => {
    const marker = 'PRIVATE-PC-MARKER'
    fs.mkdirSync(path.join(t.drive, 'pc-reports'), { recursive: true })
    fs.writeFileSync(path.join(t.drive, 'pc-reports', `${marker}.json`), '{}')
    t.addPcReport(PC1, { pick: { ...sampleReportObj().pick, tier: `${marker}-bad` } })
    t.addPcReport(PC2)

    const r = await t.run(RELAY)
    assert.equal(r.code, 0, r.stderr)
    assert.ok(!(r.stdout + r.stderr).includes(marker))
    assert.match(r.stderr, /Skipped PC report pc-20261128-183000-ab12: pick\.tier is not an allowed tier/)
    assert.equal(t.mails().length, 1)
    assert.deepEqual(t.seen(), { format: 1, seen: [PC2], skipped: [PC1] })
  })
})

function sampleOutcome(overrides = {}) {
  return {
    at: '2026-11-28T18:40:00.000Z',
    by: 'install-all',
    result: 'installed',
    reason: 'none',
    smokeTest: 'not-run',
    components: [
      { id: 'blender', state: 'installed' },
      { id: 'blender-skills', state: 'installed' },
      { id: 'autoremesher', state: 'installed' },
    ],
    ...overrides,
  }
}

function decodedBody(mail) {
  const body = mail.slice(mail.indexOf('\n\n') + 2)
  return body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}

describe('pc-report 3D add-on install outcome', () => {
  it('keeps accepting a Phase 1 report without an outcome, unchanged, and its email has no install section', () => {
    const phase1 = sampleReportObj()
    const res = validatePcReport(JSON.stringify(phase1), PC1)
    assert.equal(res.ok, true)
    assert.deepEqual(res.report, phase1)
    assert.equal('addonOutcome' in res.report, false)
    const body = decodedBody(buildPcReportEmail(SECRET_TO, res.report))
    assert.ok(body.startsWith('Lila ran the 3D Creator PC Checker in Sims Helper.'))
    assert.ok(!body.includes('3D add-on install'))
    assert.ok(!body.includes('Smoke test'))
    assert.ok(body.includes('Picked 3D setup:\n'))
    assert.ok(body.includes('  Warnings:\n  none'))
  })

  it('accepts a known outcome, keeps only its known fields, and builds the install section', () => {
    const outcome = { ...sampleOutcome(), note: 'C:\\Users\\Lila\\stray' }
    outcome.components = [...outcome.components, { id: 'trellis-cpp', state: 'failed', detail: 'C:\\Users\\Lila' }]
    const res = validatePcReport(JSON.stringify(sampleReportObj(PC1, { addonOutcome: outcome })), PC1)
    assert.equal(res.ok, true)
    assert.deepEqual(res.report.addonOutcome, {
      ...sampleOutcome(),
      components: [...sampleOutcome().components, { id: 'trellis-cpp', state: 'failed' }],
    })
    const mail = buildPcReportEmail(SECRET_TO, res.report)
    assert.ok(!mail.includes('Lila\\'))
    assert.match(mail, /^Subject: \[Sims Helper\] 3D add-on install: Installed, smoke test not run yet \/ NVIDIA GeForce RTX 5060/m)
    const body = decodedBody(mail)
    assert.ok(body.startsWith('Lila ran the 3D add-on install in Sims Helper.'))
    assert.ok(body.includes('3D add-on install:'))
    assert.ok(body.includes('  Result: Installed (Install all, 2026-11-28T18:40:00.000Z)'))
    assert.ok(body.includes('  Reason: no problem (none)'))
    assert.ok(body.includes('  Smoke test: not run yet'))
    assert.ok(body.includes('    - blender: installed'))
    assert.ok(body.includes('    - trellis-cpp: failed'))
    assert.ok(body.includes('Picked 3D setup (shortened to fit; the PC check email has the full pick):'))
    assert.ok(body.includes('  Warnings:\n  not included in this report'))
    assert.ok(!body.includes('  Warnings:\n  none'))
  })

  it('words a failed and a stopped install, and an empty component list', () => {
    const failed = validatePcReport(
      JSON.stringify(sampleReportObj(PC1, { addonOutcome: sampleOutcome({ result: 'failed', reason: 'check-failed', smokeTest: 'failed', components: [] }) })),
      PC1,
    )
    assert.equal(failed.ok, true)
    const failedBody = decodedBody(buildPcReportEmail(SECRET_TO, failed.report))
    assert.ok(failedBody.includes('  Result: Failed'))
    assert.ok(failedBody.includes('did not match its pinned size or SHA-256 (check-failed)'))
    assert.ok(failedBody.includes('  Smoke test: failed'))
    assert.ok(failedBody.includes('    (not listed)'))

    const stopped = validatePcReport(
      JSON.stringify(sampleReportObj(PC1, { addonOutcome: sampleOutcome({ result: 'cancelled', by: 'continue', smokeTest: 'passed' }) })),
      PC1,
    )
    assert.equal(stopped.ok, true)
    const stoppedBody = decodedBody(buildPcReportEmail(SECRET_TO, stopped.report))
    assert.ok(stoppedBody.includes('  Result: Stopped (Continue,'))
    assert.ok(stoppedBody.includes('  Reason: she pressed Cancel (none)'))
    assert.ok(stoppedBody.includes('  Smoke test: passed'))
  })

  const marker = 'PRIVATE-OUTCOME-MARKER'
  for (const [label, outcome, expected] of [
    ['not an object', [], /addonOutcome is not an object/],
    ['null', null, /addonOutcome is not an object/],
    ['bad time', sampleOutcome({ at: marker }), /addonOutcome\.at/],
    ['missing time', sampleOutcome({ at: undefined }), /addonOutcome\.at/],
    ['unknown by', sampleOutcome({ by: marker }), /addonOutcome\.by/],
    ['unknown result', sampleOutcome({ result: marker }), /addonOutcome\.result/],
    ['unknown reason', sampleOutcome({ reason: marker }), /addonOutcome\.reason/],
    ['unknown smoke test', sampleOutcome({ smokeTest: marker }), /addonOutcome\.smokeTest/],
    ['components not a list', sampleOutcome({ components: marker }), /addonOutcome\.components is not a short list/],
    [
      'eleven components',
      sampleOutcome({ components: Array.from({ length: 11 }, () => ({ id: 'blender', state: 'installed' })) }),
      /addonOutcome\.components is not a short list/,
    ],
    ['unknown component id', sampleOutcome({ components: [{ id: marker, state: 'installed' }] }), /components has a bad entry/],
    ['unknown component state', sampleOutcome({ components: [{ id: 'blender', state: marker }] }), /components has a bad entry/],
    ['component not an object', sampleOutcome({ components: ['blender'] }), /components has a bad entry/],
  ]) {
    it(`rejects a malformed outcome without quoting it: ${label}`, () => {
      const res = validatePcReport(JSON.stringify(sampleReportObj(PC1, { addonOutcome: outcome })), PC1)
      assert.equal(res.ok, false)
      assert.match(res.reason, expected)
      assert.ok(!res.reason.includes(marker))
    })
  }

  it('keeps the 4 KB file cap with an outcome present', () => {
    const padded = sampleReportObj(PC1, { addonOutcome: sampleOutcome(), pad: 'A'.repeat(4096) })
    const res = validatePcReport(JSON.stringify(padded), PC1)
    assert.equal(res.ok, false)
    assert.match(res.reason, /larger than 4096/)
  })
})

describe('m8-relay pc-reports with an install outcome', () => {
  let t
  beforeEach(() => {
    t = makeEnv()
  })
  afterEach(() => {
    t.assertNoSecrets()
    t.cleanup()
  })

  it('emails the install section for a report that carries one, beside a plain PC check report', async () => {
    t.addPcReport(PC1)
    t.addPcReport(PC2, { addonOutcome: sampleOutcome({ result: 'failed', reason: 'offline' }) })
    const r = await t.run(RELAY)
    assert.equal(r.code, 0, r.stderr)
    const mails = t.mails().map(decodedBody)
    assert.equal(mails.length, 2)
    assert.equal(mails.filter((m) => m.includes('3D add-on install:')).length, 1)
    assert.ok(mails.some((m) => m.includes('  Reason: the PC was offline (offline)')))
    assert.deepEqual(t.seen().seen, [PC1, PC2])
  })
})
