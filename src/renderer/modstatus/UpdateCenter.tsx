import { useState } from 'react'
import type { Scan } from '../../shared/model.ts'
import { Button } from '../components/ui/button.tsx'

// Match the main-process catalog. All opens still go through modstatus:open-link.
const libraryPages = new Map([
  ['missing-dependency:xml-injector', 'https://scumbumbomods.com/xml-injector'],
  ['missing-dependency:lot51-core', 'https://lot51.cc/core']
])

const storageKey = 'sims-helper.mod-updates.v1'
interface Version {
  addon: number
  file: number
  at: string
}
interface Preferences {
  creators: string[]
  versions: Version[]
}

function readPreferences(): Preferences {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (
      parsed &&
      typeof parsed === 'object' &&
      'creators' in parsed &&
      'versions' in parsed &&
      Array.isArray(parsed.creators) &&
      Array.isArray(parsed.versions)
    ) {
      return {
        creators: parsed.creators.filter((page): page is string => typeof page === 'string').slice(0, 100),
        versions: parsed.versions
          .filter(
            (v): v is Version =>
              v &&
              Number.isSafeInteger(v.addon) &&
              Number.isSafeInteger(v.file) &&
              typeof v.at === 'string' &&
              Number.isFinite(Date.parse(v.at))
          )
          .slice(0, 500)
      }
    }
  } catch {
    // Storage can be disabled. The local checks still work.
  }
  return { creators: [], versions: [] }
}

export function useUpdatePreferences() {
  const [prefs, setPrefs] = useState(readPreferences)
  const [unsaved, setUnsaved] = useState(false)
  function save(next: Preferences) {
    setPrefs(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setUnsaved(false)
    } catch {
      setUnsaved(true)
    }
  }
  return {
    ...prefs,
    unsaved,
    toggle(page: string) {
      save({
        ...prefs,
        creators: prefs.creators.includes(page)
          ? prefs.creators.filter((url) => url !== page)
          : [page, ...prefs.creators].slice(0, 100)
      })
    },
    record(version: Version) {
      save({
        ...prefs,
        versions: [
          version,
          ...prefs.versions.filter((v) => v.addon !== version.addon || v.file !== version.file)
        ].slice(0, 500)
      })
    },
    clear() {
      save({ creators: [], versions: [] })
    }
  }
}

type PreferencesState = ReturnType<typeof useUpdatePreferences>

export function SourceHistory({ scan, preferences }: { scan: Scan; preferences: PreferencesState }) {
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(10)
  const query = search.trim().toLowerCase()
  const groups = scan.inventory.groups.filter((g) => g.curseForge && g.label.toLowerCase().includes(query))
  const history = new Map<number, Version[]>()
  for (const item of preferences.versions) {
    const items = history.get(item.addon) ?? []
    items.push(item)
    history.set(item.addon, items)
  }
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">CurseForge file history</summary>
      <p className="my-2 text-xs text-muted-foreground">
        Save a record of a file from this check-up. This PC remembers up to 500 file IDs across your folders. Only
        current CurseForge matches appear here. A record cannot restore a download.
      </p>
      <input
        type="search"
        aria-label="Search CurseForge matches"
        placeholder="Search CurseForge matches"
        className="w-full rounded-md border border-border bg-background p-2"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value)
          setLimit(10)
        }}
      />
      {groups.length === 0 && <p className="mt-2">No matching CurseForge downloads in this check-up.</p>}
      <ul className="divide-y divide-border">
        {groups.slice(0, limit).map((group) => {
          const { addonId, fileId } = group.curseForge!
          const records = history.get(addonId) ?? []
          return (
            <li key={group.id} className="py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {group.label} · File #{fileId}
                </span>
                {records.some((r) => r.file === fileId) ? (
                  <span>Recorded</span>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => preferences.record({ addon: addonId, file: fileId, at: scan.at })}
                  >
                    Remember file
                  </Button>
                )}
              </div>
              {records.map((r) => (
                <p key={r.file} className="text-xs text-muted-foreground">
                  File #{r.file} seen on {new Date(r.at).toLocaleDateString()}
                </p>
              ))}
            </li>
          )
        })}
      </ul>
      {groups.length > limit && (
        <Button variant="ghost" size="sm" onClick={() => setLimit(limit + 10)}>
          Show more downloads
        </Button>
      )}
    </details>
  )
}

export function DependencyChecks({ scan, open }: { scan: Scan; open: (page: string) => void }) {
  const [input, setInput] = useState('')
  const code = input.trim().toUpperCase()
  const issues = scan.findings.filter((f) =>
    ['missing-dependency', 'script-too-deep', 'package-too-deep', 'duplicate-files'].includes(f.rule)
  )
  const [limit, setLimit] = useState(5)
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">Dependencies and installation · {issues.length} to check</summary>
      <p className="my-2 text-xs text-muted-foreground">
        Checks for signs of missing libraries and companion files, duplicate files and mods buried too deep. Confirm
        required versions with the creator. This check cannot verify every mod.
      </p>
      {scan.inventory.skipped.length > 0 && <p>Some files were skipped. The list may be incomplete.</p>}
      <ul className="divide-y divide-border">
        {issues.slice(0, limit).map((issue) => {
          const page = libraryPages.get(issue.id)
          return (
            <li key={issue.id} className="py-2">
              <strong>{issue.title}</strong>
              <p>{issue.detail}</p>
              <p className="break-all text-xs text-muted-foreground">
                {issue.files.slice(0, 3).join(' · ')}
                {issue.files.length > 3 && ' and ' + (issue.files.length - 3) + ' more'}
              </p>
              {page && (
                <Button size="sm" variant="outline" onClick={() => open(page)}>
                  Open library page
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {issues.length > limit && (
        <Button variant="ghost" size="sm" onClick={() => setLimit(limit + 5)}>
          Show more checks
        </Button>
      )}
      <label className="mt-2 flex flex-wrap items-center gap-2">
        Check a pack code from the creator
        <input
          type="text"
          placeholder="EP01"
          value={input}
          maxLength={8}
          onChange={(e) => setInput(e.target.value)}
          className="w-24 rounded-md border border-border bg-background p-2"
        />
      </label>
      <p role="status" className="mt-1 text-xs text-muted-foreground">
        {!code
          ? 'A pack folder alone cannot confirm ownership or whether the pack is enabled.'
          : !/^(EP|GP|SP|FP)\d{2,3}$/.test(code)
            ? 'Enter a code like EP01 or GP02.'
            : !scan.game?.packs.length
              ? 'No pack list available. Check Pack Selection in the game.'
              : scan.game.packs.some((p) => p.toUpperCase() === code)
                ? 'Folder found. Confirm the pack is enabled in the game.'
                : 'Folder not seen in this check-up. Check the EA app before buying anything.'}
      </p>
    </details>
  )
}
