import { useEffect, useState } from 'react'
import type { SaveCopy } from '../../shared/model.ts'
import type { PlaySet } from '../../shared/corebundle.ts'
import { Button } from '../components/ui/button.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { formatBytes } from '../fixes/words.ts'
import { formatWhen } from '../savecopies/words.ts'
import { folderKey } from './checkpoint.ts'

export function timeline(copies: SaveCopy[]) {
  const slots = new Map<string, SaveCopy[]>()
  for (const copy of copies) {
    if (copy.status !== 'checked') continue
    for (const save of copy.saves) {
      const history = slots.get(save.name) ?? []
      history.push(copy)
      slots.set(save.name, history)
    }
  }
  return slots
}

export function SaveTimeline({
  copies,
  pick,
  busy
}: {
  copies: SaveCopy[]
  pick: (copy: SaveCopy) => void
  busy: boolean
}) {
  const [slot, setSlot] = useState('')
  const slots = timeline(copies)
  const history = slots.get(slot) ?? []
  if (!slots.size) return null
  return (
    <details className="rounded-xl border p-4 text-sm">
      <summary className="cursor-pointer font-medium">Find a test copy by save slot</summary>
      <p className="my-3">
        Choose a checked copy and pick the same slot on the next screen. It will be added as a new save. Use Load Game
        and open the copy for testing. Keep your original closed.
      </p>
      <select
        aria-label="Save timeline"
        className="rounded border bg-background p-2"
        value={slot}
        onChange={(e) => setSlot(e.target.value)}
      >
        <option value="">Choose a slot</option>
        {[...slots.keys()].sort().map((name) => (
          <option key={name}>{name}</option>
        ))}
      </select>
      {history.map((copy) => {
        const file = copy.saves.find((s) => s.name === slot)!
        return (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2" key={copy.id}>
            <span>
              Saved {formatWhen(file.savedAt)} · {formatBytes(file.bytes)} · Copied {formatWhen(copy.at)}
            </span>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => pick(copy)}>
              Choose this copy
            </Button>
          </div>
        )
      })}
    </details>
  )
}

export function SlotProfiles({
  folder,
  sets,
  preview,
  busy
}: {
  folder: string
  sets: PlaySet[]
  preview: (set: PlaySet) => void
  busy: boolean
}) {
  const api = useOptionalApi()
  const [slots, setSlots] = useState<string[]>([])
  const [prefix, setPrefix] = useState('')
  const [slot, setSlot] = useState('')
  const [setId, setSetId] = useState('')
  const [message, setMessage] = useState('')
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open || !api) return
    let live = true
    Promise.all([folderKey(folder), api.invoke('savecopies:list')])
      .then(([key, copies]) => {
        if (!live) return
        const names = [...timeline(copies).keys()].sort()
        setSlots(names)
        setPrefix('profile-' + key + '-')
        if (!names.length) setMessage('Make a checked save copy first.')
      })
      .catch(() => {
        if (live) setMessage('Could not load save slots.')
      })
    return () => {
      live = false
    }
  }, [api, folder, open])
  const match = sets.find((set) => set.id === setId)
  return (
    <details className="rounded-xl border p-4 text-sm" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Remember a play set for a save</summary>
      <p className="my-3">
        Choose a slot from your checked copies. Slot numbers can be reused. Check the family before playing. Switching
        sets affects every save until you switch back.
      </p>
      <div className="flex flex-wrap gap-2">
        <select
          className="rounded border bg-background p-2"
          aria-label="Save slot"
          value={slot}
          onChange={(e) => {
            const name = e.target.value
            setSlot(name)
            setMessage('')
            try {
              setSetId(localStorage.getItem(prefix + name) ?? '')
            } catch {
              setSetId('')
              setMessage('Could not read your preference.')
            }
          }}
        >
          <option value="">Choose a slot</option>
          {slots.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        {slot && (
          <>
            <select
              className="rounded border bg-background p-2"
              aria-label="Preferred play set"
              value={match?.id ?? ''}
              onChange={(e) => {
                const id = e.target.value
                try {
                  if (id) localStorage.setItem(prefix + slot, id)
                  else localStorage.removeItem(prefix + slot)
                  setSetId(id)
                  setMessage(id ? 'Remembered on this PC.' : 'Preference removed.')
                } catch {
                  setMessage('Could not save this preference.')
                }
              }}
            >
              <option value="">No preference</option>
              {sets.map((set) => (
                <option value={set.id} key={set.id}>
                  {set.name}
                </option>
              ))}
            </select>
            {match && (
              <Button disabled={busy} onClick={() => preview(match)}>
                Preview this switch
              </Button>
            )}
          </>
        )}
      </div>
      <p role="status">{message}</p>
    </details>
  )
}
