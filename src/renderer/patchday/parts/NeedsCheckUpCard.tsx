import { Sparkles } from 'lucide-react'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { useNav } from '../../nav.tsx'

export function NeedsCheckUpCard({
  showStep,
  title = 'A quick check-up comes first',
  description = 'We need a quick, read-only check-up first to find your script mods. It only looks at your files and changes nothing.',
  showBack = true
}: {
  showStep: boolean
  title?: string
  description?: string
  showBack?: boolean
}) {
  const { go } = useNav()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {showStep && <Badge variant="secondary">Step 2</Badge>}
          <Sparkles className="size-5 text-primary" aria-hidden="true" />
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button onClick={() => go({ screen: 'check-up' })}>Run a check-up</Button>
        {showBack && (
          <Button variant="ghost" onClick={() => go({ screen: 'what-happened' })}>
            Back
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
