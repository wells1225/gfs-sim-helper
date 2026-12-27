// @vitest-environment node
// release.yml only runs on a v* tag, so check its safety rules without triggering a release.
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const yaml = createRequire(import.meta.url)('js-yaml')

type Job = {
  'runs-on': string
  permissions: Record<string, string>
  needs?: string[]
  steps: { run?: string; if?: string; with?: Record<string, unknown> }[]
}

let text = ''
let build = ''
let publish = ''
let jobs: Record<'verify' | 'build' | 'publish', Job>

beforeAll(async () => {
  text = (await readFile(join(REPO_ROOT, '.github/workflows/release.yml'), 'utf8')).replaceAll('\r\n', '\n')
  jobs = yaml.load(text).jobs
  const publishAt = text.indexOf('\n  publish:\n')
  build = text.slice(text.indexOf('\n  build:\n'), publishAt)
  publish = text.slice(publishAt)
})

// Lines that run or name something, with comments dropped.
const code = (section: string) =>
  section
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')

describe('release.yml', () => {
  it('runs only on a v* tag push', () => {
    expect(text).toMatch(/^on:\n {2}push:\n {4}tags:\n {6}- 'v\*'\n\n/m)
    expect(text).not.toMatch(/pull_request|workflow_dispatch|workflow_run|schedule:/)
  })

  it('grants nothing at the top, read to both Windows jobs, and write only to the publish job', () => {
    expect(Object.keys(jobs).sort()).toEqual(['build', 'publish', 'verify'])
    for (const job of [jobs.build, jobs.verify]) {
      expect(job.permissions).toEqual({ contents: 'read' })
    }
    expect(jobs.publish.permissions).toEqual({ contents: 'write' })
    expect(text).toMatch(/^permissions: \{\}$/m)
    expect(build).toMatch(/permissions:\n {6}contents: read\n/)
    expect(publish).toMatch(/permissions:\n {6}contents: write\n/)
    expect(code(text).match(/: write/g)).toEqual([': write'])
    expect(text.indexOf('contents: write')).toBeGreaterThan(text.indexOf('\n  publish:\n'))
  })

  it('runs verification alongside packaging on the same tag', () => {
    for (const job of [jobs.build, jobs.verify]) {
      expect(job).not.toHaveProperty('needs')
      expect(job['runs-on']).toBe('windows-latest')
      expect(job.steps.slice(0, 3)).toMatchObject([
        { uses: 'actions/checkout@v4' },
        { uses: 'actions/setup-node@v4', with: { 'node-version': 22 } },
        { run: 'npm ci' }
      ])
      expect(job.steps[0]?.with).toEqual({ 'persist-credentials': false })
    }
    expect(jobs.verify.steps.slice(3)).toMatchObject([
      { run: 'npm run typecheck' },
      { run: 'npm run fixtures' },
      { run: 'npm test', env: { VITEST_MAX_WORKERS: '2' } }
    ])
    expect(jobs.build.steps).toContainEqual(expect.objectContaining({ run: 'npm run dist:win' }))
  })

  it('requires successful verification and packaging before creating a draft', () => {
    expect(jobs.publish.needs).toEqual(['build', 'verify'])
    for (const job of [jobs.build, jobs.verify, jobs.publish]) {
      expect(job).not.toHaveProperty('if')
      expect(job).not.toHaveProperty('continue-on-error')
      for (const step of job.steps) {
        expect(step).not.toHaveProperty('continue-on-error')
        if (job === jobs.build && /gh release download|point-feed\.ts|pr-13-update\.spec\.ts/.test(step.run ?? '')) {
          expect(step.if).toBe("steps.last.outputs.tag != ''")
        } else {
          expect(step).not.toHaveProperty('if')
        }
      }
    }
  })

  it('the publish job runs no repo code and no npm', () => {
    const steps = code(publish)
    for (const banned of ['actions/checkout', 'npm', 'npx', 'node ', 'scripts/', 'actions/setup-node']) {
      expect(steps).not.toContain(banned)
    }
  })

  it('uses no stored secret, only the built-in token', () => {
    expect(text).not.toContain('secrets.')
    expect(text.match(/GH_TOKEN: \$\{\{ (.+?) \}\}/g)?.every((line) => line.endsWith('${{ github.token }}'))).toBe(true)
  })

  it('leaves a draft and never publishes', () => {
    const creates = code(text).match(/gh release create[^\n]*/g) ?? []
    expect(creates).toHaveLength(1)
    expect(creates[0]).toContain('--draft')
    expect(creates[0]).toContain('--verify-tag')
    expect(code(text)).not.toMatch(/gh release edit|--draft=false|--latest|gh api[^\n]*releases/)
  })

  it('stages the installer under the name latest.yml gives before uploading it', () => {
    expect(build).toContain('node scripts/release/stage.ts --dist dist --out staged --version')
    expect(build.indexOf('scripts/release/stage.ts')).toBeLessThan(build.indexOf('name: staged'))
  })

  it('pins the actions the write job uses to a commit', () => {
    for (const uses of publish.match(/uses: \S+/g) ?? []) expect(uses).toMatch(/@[0-9a-f]{40}$/)
  })
})

describe('release.yml, the proof', () => {
  it('skips the update proof only when GitHub says there is no release, never on another error', () => {
    expect(build).toContain("grep -q 'release not found' err.txt")
    expect(build).not.toMatch(/gh release view[^\n]*\|\| true/)
  })
})
