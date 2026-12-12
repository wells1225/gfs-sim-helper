import { useMemo, useState } from 'react'
import type { CcItem, CcPackage } from '../../shared/ccinspector.ts'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { fileNameOf } from './copy.ts'

const STORAGE = 'sims-helper.cc.collections.v1'
const FAVORITES = 'Favorites'
const MAX_NAME = 48

// Snapshot ids change on every refresh. A bookmark is a reference for display only.
// A shared resource can appear in several files, so include the relative path.
type Bookmark = Pick<CcItem, 'kind' | 'instance'> & { path: string; title: string; lists: string[] }

function identity(entry: Pick<Bookmark, 'path' | 'instance' | 'kind'>) {
  return JSON.stringify([entry.kind, entry.instance, entry.path.toLowerCase()])
}

function reference(item: CcItem, pkg: CcPackage) {
  return { kind: item.kind, instance: item.instance, path: pkg.relPath, title: item.name ?? fileNameOf(pkg.relPath) }
}

function readBookmarks(): { entries: Bookmark[]; warning: string } {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? '[]')
    if (
      Array.isArray(data) &&
      data.every(
        (row) =>
          row &&
          (row.kind === 'cas' || row.kind === 'object') &&
          typeof row.instance === 'string' &&
          typeof row.path === 'string' &&
          typeof row.title === 'string' &&
          Array.isArray(row.lists) &&
          row.lists.every((name: unknown) => typeof name === 'string' && name.length > 0 && name.length <= MAX_NAME)
      )
    )
      return { entries: data, warning: '' }
  } catch {
    // Keep the inspector usable when local storage is unavailable.
  }
  return { entries: [], warning: 'Saved collections could not be opened. Your files are untouched.' }
}

export function useCollections() {
  const [{ entries, warning }, setState] = useState(readBookmarks)
  const names = useMemo(() => [...new Set([FAVORITES, ...entries.flatMap((entry) => entry.lists)])], [entries])
  const byItem = useMemo(() => new Map(entries.map((entry) => [identity(entry), entry])), [entries])
  function listsFor(item: CcItem, pkg: CcPackage) {
    return byItem.get(identity(reference(item, pkg)))?.lists ?? []
  }
  function toggle(ref: Omit<Bookmark, 'lists'>, name: string) {
    if (!name.trim() || name.length > MAX_NAME || warning) return
    const old = byItem.get(identity(ref))
    const lists = old?.lists ?? []
    const next = lists.includes(name) ? lists.filter((n) => n !== name) : [...lists, name]
    const updated = entries.filter((entry) => entry !== old)
    if (next.length) updated.push({ ...ref, lists: next })
    try {
      localStorage.setItem(STORAGE, JSON.stringify(updated))
      setState({ entries: updated, warning: '' })
    } catch {
      setState({ entries, warning: 'This change could not be saved. Reopen this screen to try again.' })
    }
  }
  return { names, entries, warning, listsFor, toggle }
}

export type Collections = ReturnType<typeof useCollections>

export function CollectionEditor({ item, pkg, saved }: { item: CcItem; pkg: CcPackage; saved: Collections }) {
  const [name, setName] = useState('')
  const lists = saved.listsFor(item, pkg)
  const trimmed = name.trim()
  const duplicate = saved.names.some((n) => n.toLowerCase() === trimmed.toLowerCase())
  if (saved.warning) return <p role="alert">{saved.warning}</p>
  return (
    <section className="flex flex-col gap-2" aria-label="Save to collections">
      <div className="flex flex-wrap gap-2">
        {saved.names.map((list) => (
          <Button
            key={list}
            size="sm"
            aria-pressed={lists.includes(list)}
            variant={lists.includes(list) ? 'default' : 'outline'}
            onClick={() => saved.toggle(reference(item, pkg), list)}
          >
            {list === FAVORITES ? '♥ Favorites' : list}
          </Button>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!trimmed || duplicate) return
          saved.toggle(reference(item, pkg), trimmed)
          setName('')
        }}
      >
        <Input
          aria-label="New collection name"
          maxLength={MAX_NAME}
          value={name}
          placeholder="New collection, like Wedding outfits"
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" size="sm" variant="outline" disabled={!trimmed || duplicate}>
          Create and add
        </Button>
      </form>
      {duplicate && <p className="text-xs">Choose the existing collection above.</p>}
    </section>
  )
}

export function CollectionShelf({ saved, onFind }: { saved: Collections; onFind: (file: string) => void }) {
  const [list, setList] = useState(FAVORITES)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const active = saved.names.includes(list) ? list : FAVORITES
  const matches = saved.entries.filter(
    (entry) =>
      entry.lists.includes(active) &&
      (!kind || entry.kind === kind) &&
      (entry.title + ' ' + entry.path).toLowerCase().includes(query.trim().toLowerCase())
  )
  return (
    <details className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Favorites and collections ({saved.entries.length})</summary>
      <p className="my-2 text-xs text-muted-foreground">
        Open an item to save a bookmark on this PC. Bookmarks stay here even if you move or remove a file.
      </p>
      {saved.warning && <p role="alert">{saved.warning}</p>}
      <div className="flex flex-wrap gap-2">
        <select
          className="rounded-md border bg-background p-1"
          aria-label="Collection"
          value={active}
          onChange={(e) => setList(e.target.value)}
        >
          {saved.names.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <select
          className="rounded-md border bg-background p-1"
          aria-label="Saved item type"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="">All types</option>
          <option value="cas">Create-a-Sim</option>
          <option value="object">Build &amp; Buy</option>
        </select>
        <Input
          className="min-w-40 flex-1"
          aria-label="Search saved items"
          placeholder="Find a saved item"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <ul className="mt-2 max-h-64 overflow-auto">
        {!matches.length && <li>No saved items match this view.</li>}
        {matches.map((entry) => (
          <li key={identity(entry)} className="flex flex-wrap items-center gap-2 border-t py-2">
            <div className="min-w-32 flex-1 break-all">
              {entry.title}
              <p className="text-xs text-muted-foreground">{entry.path}</p>
            </div>
            <Button size="sm" variant="outline" onClick={() => onFind(fileNameOf(entry.path))}>
              Find file
            </Button>
            <Button size="sm" variant="ghost" disabled={!!saved.warning} onClick={() => saved.toggle(entry, active)}>
              Remove bookmark from {active}
            </Button>
          </li>
        ))}
      </ul>
    </details>
  )
}
