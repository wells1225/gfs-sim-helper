import { Code2, Info, Package } from 'lucide-react'
import { Alert, AlertDescription } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { formatBytes } from '../../fixes/words.ts'
import { useNav } from '../../nav.tsx'
import { plural, type ScriptItem } from './script-items.ts'

export function NoScriptModsCard({ showStep }: { showStep: boolean }) {
  const { go } = useNav()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {showStep && <Badge variant="secondary">Step 2</Badge>}
          <Package className="size-5 text-muted-foreground" aria-hidden="true" />
          No script mods found
        </CardTitle>
        <CardDescription>
          No script mods were found in this Sims 4 folder, so there is nothing to set aside for patch day. Your custom
          content can stay right where it is.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => go({ screen: 'check-up' })}>
          Check-up
        </Button>
        <Button variant="outline" onClick={() => go({ screen: 'mods' })}>
          Your mods
        </Button>
      </CardContent>
    </Card>
  )
}

export function ScriptModToolbar({
  showStep,
  summary,
  gameVersion,
  setAsideDisabled,
  putBackDisabled,
  canPutBackCount,
  onSetAsideAll,
  onPutBack
}: {
  showStep: boolean
  summary: string[]
  gameVersion: string | null
  setAsideDisabled: boolean
  putBackDisabled: boolean
  canPutBackCount: number
  onSetAsideAll: () => void
  onPutBack: () => void
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {showStep && <Badge variant="secondary">Step 2</Badge>}
        <p className="text-sm text-muted-foreground tabular-nums" data-testid="patch-day-summary">
          {summary.join(' · ')}
          {gameVersion && ` · Game version ${gameVersion}`}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={setAsideDisabled} onClick={onSetAsideAll}>
          Set aside all script mods
        </Button>
        {canPutBackCount > 0 && (
          <Button variant="outline" disabled={putBackDisabled} onClick={onPutBack}>
            Put script mods back
          </Button>
        )}
      </div>
    </div>
  )
}

export function FiftyFiftyNote() {
  const { go } = useNav()
  return (
    <Alert variant="info">
      <div className="flex items-start gap-2.5">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="flex flex-1 flex-col gap-2">
          <AlertDescription>
            Some script mods were set aside by your 50/50 test. Finish or stop that test to put them back.
          </AlertDescription>
          <div>
            <Button variant="outline" size="sm" onClick={() => go({ screen: 'fifty-fifty' })}>
              Open 50/50 test
            </Button>
          </div>
        </div>
      </div>
    </Alert>
  )
}

export function ScriptModRow({ item }: { item: ScriptItem }) {
  const { go } = useNav()
  return (
    <Card className="gap-0 px-4 py-3.5">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[0.9375rem] font-semibold text-foreground">{item.label}</span>
            <Badge variant="info">
              <Code2 className="size-3.5" aria-hidden="true" />
              Script mod
            </Badge>
            {item.status === 'in-mods' && <Badge variant="ok">In Mods</Badge>}
            {item.status === 'set-aside' && (
              <Badge variant="warn">
                {item.origin === 'fifty-fifty'
                  ? 'Set aside by 50/50 test'
                  : item.origin === 'play-set'
                    ? 'Set aside by play set'
                    : 'Set aside'}
              </Badge>
            )}
            {item.status === 'needs-attention' && <Badge variant="warn">Needs attention</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground tabular-nums">
            {item.fileCount !== null && <span>{plural(item.fileCount, 'file', 'files')}</span>}
            {item.bytes !== null && <span>· {formatBytes(item.bytes)}</span>}
            {item.olderThanUpdate && <span>· Older than game update</span>}
            {item.status === 'needs-attention' && (
              <span>A change to this mod stopped partway. History can put it right.</span>
            )}
          </div>
        </div>
        {item.status === 'needs-attention' && (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Open History for ${item.label}`}
            onClick={() => go({ screen: 'history' })}
          >
            History
          </Button>
        )}
      </div>
    </Card>
  )
}

export function ScriptModList({ items }: { items: ScriptItem[] }) {
  return (
    <section aria-label="Script mods" className="flex flex-col gap-2.5">
      {items.map((item) => (
        <ScriptModRow key={item.groupId} item={item} />
      ))}
    </section>
  )
}
