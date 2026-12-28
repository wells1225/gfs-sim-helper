import { AlertTriangle, CheckCircle2, ExternalLink, Globe, HelpCircle, ShieldAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { compareGameToCheck, PATCH_DAY_COPY } from '../../shared/copy/patchday.ts'
import type { ModPatchStatus, ModStatusEntry, ModStatusReport, Scan } from '../../shared/model.ts'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { DependencyChecks, SourceHistory, useUpdatePreferences } from './UpdateCenter.tsx'

const STATUS_BADGE: Record<ModPatchStatus, { label: string; variant: 'destructive' | 'warn' | 'secondary' | 'ok' }> = {
  broken: { label: 'Likely broken', variant: 'destructive' },
  'update-needed': { label: 'Check for update', variant: 'warn' },
  unknown: { label: 'Unknown', variant: 'secondary' },
  updated: { label: 'Updated after patch', variant: 'ok' },
  cleared: { label: 'Cleared', variant: 'ok' },
  'not-checked': { label: PATCH_DAY_COPY.notCheckedYetChip, variant: 'secondary' }
}

function statusRow(entry: ModStatusEntry, gameVersion: string | null, newerThanList: boolean) {
  const comparison = compareGameToCheck(gameVersion, entry.patch?.checkedFor ?? null)
  const notChecked = newerThanList || comparison === 1 || entry.status === 'not-checked'
  // File dates can explain a local "updated" result, but only a matching check can give an all-clear.
  const positive = entry.status === 'updated' || entry.status === 'cleared'
  const unverified = positive && (notChecked || comparison !== 0 || entry.source === 'local-rules')
  const status: ModPatchStatus = unverified ? (notChecked ? 'not-checked' : 'unknown') : entry.status
  let note = unverified && entry.source !== 'local-rules' ? null : entry.note
  let fileAge = entry.patch?.newSinceUpdate
  if (entry.status === 'not-checked') {
    // Keep the previous check and creator advice without repeating the badge.
    note = entry.note.replace(/^Not checked for this update yet \(last checked for ([\d.]+)\)\./, 'Last checked for $1.')
    if (note === PATCH_DAY_COPY.notCheckedYetChip) note = null
  } else if (entry.status === 'update-needed' && entry.source === 'local-rules' && fileAge === 'yes') {
    // The local check can use a different update time or file date. Keep the advice around it.
    const older = 'Your installed copy looks older than your latest Sims 4 update.'
    if (entry.note.includes(older)) {
      note = entry.note.replace(
        older,
        'Your copy looks older on this PC, but a second date check puts it on or after the game update.'
      )
      fileAge = 'unknown'
    }
  } else if (entry.status === 'updated' && note) {
    // A CurseForge file date can predate a fresh install. Preserve any advice after the age sentence.
    const localAge = 'Your installed copy is newer than your latest Sims 4 update.'
    if (fileAge === 'no' && note.startsWith(localAge)) {
      note = note.replace(localAge, 'Your copy looks newer on this PC, but its file date is before the game update.')
      fileAge = 'unknown'
    } else if (fileAge === 'yes' && (note.startsWith(localAge) || entry.source === 'catalog')) {
      fileAge = 'unknown'
    }
  } else if (entry.status === 'cleared' && fileAge === 'no') {
    // A cleared verdict alone can supply "no" without any file date.
    fileAge = 'unknown'
  }
  return { entry, status, notChecked, note, fileAge }
}

/** Scarlet's Realm keeps its list behind its own site, so it opens in her browser. */
const SCARLETS_REALM_URL = 'https://scarletsrealm.com/the-mod-list/'

const CATEGORY_LABEL = {
  ui: 'UI mod',
  'core-library': 'Shared library',
  script: 'Script mod',
  other: 'Mod'
} as const

export function ModStatusCard({ scan }: { scan: Scan }) {
  const api = useOptionalApi()
  const [loaded, setLoaded] = useState<{ scanId: string; report: ModStatusReport } | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [filter, setFilter] = useState<'all' | 'attention' | 'watching'>('all')
  const [query, setQuery] = useState('')
  const [linkError, setLinkError] = useState(false)
  const prefs = useUpdatePreferences()
  const reqSeqRef = useRef(0)

  useEffect(() => {
    if (!api) return
    const seq = ++reqSeqRef.current
    setFilter('all')
    setQuery('')
    setExpanded(false)
    setLinkError(false)
    const scanId = scan.id
    api
      .invoke('modstatus:check', { includeOnline: false, scanId })
      .then((next) => {
        if (reqSeqRef.current === seq) setLoaded({ scanId, report: next })
      })
      .catch(() => {
        // A failed check never leaves an older check-up's status on screen.
        if (reqSeqRef.current === seq) setLoaded(null)
      })
  }, [api, scan.id])

  // Only the status read for the check-up on screen is shown, so a new check-up hides the old rows at once.
  if (!loaded || loaded.scanId !== scan.id || !api) return null
  const report = loaded.report
  const needsLibrary = scan.findings.some((f) => f.rule === 'missing-dependency')
  if (report.entries.length === 0 && !needsLibrary) return null

  const open = (url: string) => {
    const seq = reqSeqRef.current
    setLinkError(false)
    api.invoke('modstatus:open-link', { url }).then(
      (result) => { if (reqSeqRef.current === seq) setLinkError(result !== 'opened') },
      () => { if (reqSeqRef.current === seq) setLinkError(true) }
    )
  }
  // Only links supplied by this scan are opened. Saved preferences are used for matching only.
  const search = query.trim().toLowerCase()
  const newerThanList = compareGameToCheck(report.gameVersion, report.catalogCheckedFor) === 1
  const rows = report.entries.map((entry) => statusRow(entry, report.gameVersion, newerThanList))
  const matches = rows.filter(({ entry }) => {
    if (filter === 'watching' && (!entry.checkUrl || !prefs.creators.includes(entry.checkUrl))) return false
    if (filter === 'attention' && entry.status !== 'broken' && entry.status !== 'update-needed') return false
    return entry.label.toLowerCase().includes(search)
  })

  const attentionCount = report.entries.filter((e) => e.status === 'broken' || e.status === 'update-needed').length
  const notCheckedCount = rows.filter((row) => row.notChecked).length
  const unknownCount = rows.filter((row) => row.status === 'unknown').length
  const visibleEntries = expanded ? matches : matches.slice(0, 6)

  return (
    <Card className="p-5" data-testid="mod-status-card">
      <CardHeader className="flex flex-col gap-3 p-0 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-base font-bold">Post-patch mod status</CardTitle>
            {attentionCount > 0 ? (
              <Badge variant="warn" className="tabular-nums">
                {attentionCount} to check
              </Badge>
            ) : needsLibrary ? (
              <Badge variant="warn">Check dependencies</Badge>
            ) : rows.every(({ status }) => status === 'cleared' || status === 'updated') ? (
              <Badge variant="ok">Looking good</Badge>
            ) : null}
            {notCheckedCount > 0 && (
              <Badge variant="secondary" className="tabular-nums">
                {notCheckedCount} not checked yet
              </Badge>
            )}
            {unknownCount > 0 && (
              <Badge variant="secondary" className="tabular-nums">
                {unknownCount} unknown
              </Badge>
            )}
          </div>
          <CardDescription>
            We check file dates and error logs on this PC. A recent file alone can&apos;t tell you whether a mod
            works with your game update. Check Scarlet&apos;s Realm or the creator&apos;s page for news.
          </CardDescription>
        </div>

        {api && (
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => open(SCARLETS_REALM_URL)}
          >
            <Globe className="size-4" strokeWidth={1.75} aria-hidden="true" />
            Open Scarlet&apos;s Realm
            <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        )}
      </CardHeader>

      <CardContent className="mt-4 flex flex-col gap-3 p-0">
        {report.updateNote && (
          <div
            data-testid="mod-status-update-note"
            className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-severity-warn" aria-hidden="true" />
            <div className="flex flex-col gap-0.5">
              <span className="font-semibold text-foreground">{report.updateNote.title}</span>
              <p className="text-muted-foreground">{report.updateNote.body}</p>
            </div>
          </div>
        )}

        <DependencyChecks key={scan.id} scan={scan} open={open} />
        <SourceHistory key={'source-' + scan.id} scan={scan} preferences={prefs} />
        {prefs.unsaved && <p role="alert">This PC could not save the change. It will last only while this card is open.</p>}
        {linkError && <p role="alert">The page could not be opened. Try again later.</p>}
        {report.entries.length > 0 && (
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">Mod update center</h3>
            <div className="flex flex-wrap gap-2">
              <input type="search" aria-label="Search tracked mods" placeholder="Search tracked mods"
                className="min-w-0 flex-1 rounded-md border border-border bg-background p-2 text-sm"
                value={query} onChange={(e) => { setQuery(e.target.value); setExpanded(false) }} />
              <select aria-label="Show tracked mods" className="rounded-md border border-border bg-background p-2 text-sm"
                value={filter} onChange={(e) => { setFilter(e.target.value as typeof filter); setExpanded(false) }}>
                <option value="all">All tracked mods</option>
                <option value="attention">Needs attention</option>
                <option value="watching">Creator watchlist</option>
              </select>
            </div>
            <p className="text-xs text-muted-foreground">
              Watch a creator to find installed mods sharing that page. No automatic online checks.
            </p>
            {matches.length === 0 && <p role="status">No tracked mods match this view.</p>}
          </div>
        )}
        {(prefs.creators.length > 0 || prefs.versions.length > 0) && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Manage saved update information</summary>
            <Button variant="outline" size="sm" onClick={prefs.clear}>Clear watchlist and file history on this PC</Button>
          </details>
        )}
        <ul aria-label="Tracked mods" className="divide-y divide-border rounded-lg border border-border bg-card">
          {visibleEntries.map(({ entry, status, notChecked, note, fileAge }) => {
            const meta = STATUS_BADGE[status]
            const removalRisk = entry.patch?.removalRisk ?? null
            return (
              <li key={`${entry.groupId}:${entry.knownModId ?? 'script'}`} className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-2.5">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {status === 'broken' ? (
                      <ShieldAlert className="size-4 shrink-0 text-severity-stop" aria-hidden="true" />
                    ) : status === 'update-needed' ? (
                      <AlertTriangle className="size-4 shrink-0 text-severity-warn" aria-hidden="true" />
                    ) : status === 'unknown' || status === 'not-checked' ? (
                      <HelpCircle className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    )}
                    <span className="font-medium text-foreground">{entry.label}</span>
                    <Badge variant={meta.variant} className="whitespace-normal">{meta.label}</Badge>
                    <span className="text-xs text-muted-foreground">{CATEGORY_LABEL[entry.category]}</span>
                  </div>
                  {notChecked && status !== 'not-checked' && (
                    <p className="text-xs font-medium">{PATCH_DAY_COPY.notCheckedYetChip}</p>
                  )}
                  {note && <p className="text-xs text-muted-foreground">{note}</p>}
                  {fileAge === 'yes' && (
                    <p className="text-xs text-muted-foreground">File dated on or after the game update.</p>
                  )}
                  {fileAge === 'no' && (
                    <p className="text-xs text-muted-foreground">File dated before the game update.</p>
                  )}
                  {removalRisk && (
                    <p className="mt-1 flex items-start gap-1.5 text-xs text-severity-warn">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      <span>Removal heads-up: {removalRisk.note}</span>
                    </p>
                  )}
                </div>

                {entry.knownModId && entry.checkUrl && entry.checkUrl !== SCARLETS_REALM_URL && (
                  <Button size="sm" variant="outline" aria-pressed={prefs.creators.includes(entry.checkUrl)}
                    aria-label={'Watch creator of ' + entry.label} onClick={() => prefs.toggle(entry.checkUrl!)}>
                    {prefs.creators.includes(entry.checkUrl) ? 'Watching' : 'Watch creator'}
                  </Button>
                )}
                {entry.checkUrl && api && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0 text-xs"
                    onClick={() => open(entry.checkUrl!)}
                  >
                    {entry.checkUrl === SCARLETS_REALM_URL ? 'Check mod list' : 'Check creator'}
                    <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </Button>
                )}
              </li>
            )
          })}
        </ul>

        {matches.length > 6 && (
          <div className="flex justify-center">
            <Button variant="ghost" size="sm" onClick={() => setExpanded((v) => !v)}>
              {expanded ? 'Show fewer mods' : `Show all ${matches.length} tracked mods`}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
