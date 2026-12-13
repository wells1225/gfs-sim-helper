import { ArrowRight, LifeBuoy } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AssistProvider, Scan } from '../../shared/model.ts'
import { useApi } from '../api.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { useNav } from '../nav.tsx'
import './assist.css'

const providerLabels: Record<AssistProvider, string> = {
  chatgpt: 'ChatGPT ready',
  claude: 'Claude ready',
  muse: 'Muse Ember 1.1 ready'
}

/** Shown under the check-up cards only when main says `offer`: a helper is available and nothing clear was found. */
export function AskEntry({ scan }: { scan: Scan }) {
  const api = useApi()
  const { go } = useNav()
  const [provider, setProvider] = useState<AssistProvider>()

  useEffect(() => {
    let live = true
    setProvider(undefined)
    api.invoke('assist:status').then(
      (status) => {
        if (live && status.offer === 'offer') {
          setProvider(status.key === 'set' ? 'claude' : status.plan === 'ready' ? 'chatgpt' : 'muse')
        }
      },
      () => {
        // No answer means no button.
      }
    )
    return () => {
      live = false
    }
  }, [api, scan.id])

  if (!provider) return null

  return (
    <div className="assist-scope">
      <Card className="assist-card assist-reveal gap-4 p-6">
        <CardHeader className="flex-row flex-wrap items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground">
            <LifeBuoy className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>Still stuck? Ask for help</CardTitle>
              <Badge variant="ok">{providerLabels[provider]}</Badge>
            </div>
            <CardDescription>
              Send a short summary of your error logs and mod names to an AI helper and read its best guess. You see
              exactly what is sent before anything goes.
            </CardDescription>
          </div>
        </CardHeader>
        <CardFooter>
          <Button variant="outline" onClick={() => go({ screen: 'ask-for-help', provider })}>
            Ask for help <ArrowRight aria-hidden="true" />
          </Button>
        </CardFooter>
      </Card>
    </div>
  )
}
