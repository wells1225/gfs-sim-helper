import { useEffect, useRef, useState } from 'react'
import { useApi } from '../../api.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Input } from '../../components/ui/input.tsx'
import { reencodeToPng, type ReencodedPicture } from '../picture/reencode.ts'

type Picture = ReencodedPicture & { name: string }

export function PromptPicture({ disabled, onUse }: { disabled: boolean; onUse: (picture: Picture) => void }) {
  const api = useApi()
  const [prompt, setPrompt] = useState('')
  const [picture, setPicture] = useState<Picture | null>(null)
  const [setup, setSetup] = useState(false)
  const [message, setMessage] = useState('')
  const [working, setWorking] = useState(false)
  const current = useRef<string | null>(null)

  useEffect(
    () =>
      api.onProgress((event) => {
        if (current.current !== 'install' || event.task !== 'studio3d-addon' || !event.total) return
        const stage = event.stage === 'downloading' ? 'Downloading' : 'Setting up'
        setMessage(stage + ' picture tools… ' + Math.round((event.done * 100) / event.total) + '%')
      }),
    [api]
  )

  useEffect(
    () => () => {
      const jobId = current.current
      if (jobId && jobId !== 'install') void api.invoke('studio3d:job-cancel', { jobId }).catch(() => {})
    },
    [api]
  )

  async function start() {
    if (current.current || disabled) return
    const jobId = setup ? 'install' : 'pic-' + crypto.randomUUID()
    current.current = jobId
    setWorking(true)
    setPicture(null)
    try {
      if (setup) {
        setMessage('Downloading the picture tools…')
        const result = await api.invoke('studio3d:addon-install', { by: 'sd-turbo' })
        if (result.status === 'done') {
          setSetup(false)
          setMessage('Ready. Save and close The Sims 4 before making your picture.')
        } else if (result.status === 'refused') {
          setMessage(result.why === 'not-ready' ? 'Check your PC first, then try the download again.' : result.message)
        } else setMessage('Download stopped.')
        return
      }
      setMessage('Checking the tools and making your picture…')
      const result = await api.invoke('studio3d:local-picture', { jobId, prompt: prompt.trim() })
      if (result.status === 'needs-setup') {
        setSetup(true)
        setMessage('One-time download for local pictures. Check your PC first if you haven’t already.')
      } else if (result.status === 'failed') setMessage(result.message)
      else {
        setPicture({ ...(await reencodeToPng(result.png)), name: prompt.trim().slice(0, 60) })
        setMessage('Like this picture? Use it below, choose what it is, then make the 3D preview.')
      }
    } catch {
      setMessage('Couldn’t finish. Try again.')
    } finally {
      current.current = null
      setWorking(false)
    }
  }

  async function cancel() {
    const jobId = current.current
    if (!jobId) return
    try {
      if (jobId === 'install') await api.invoke('studio3d:addon-cancel')
      else await api.invoke('studio3d:job-cancel', { jobId })
    } catch {
      setMessage('Couldn’t stop yet. Try again.')
    }
  }

  return (
    <section className="space-y-3 rounded-lg border bg-muted/30 p-4" aria-label="Local pictures">
      <h3 className="font-medium">Make a picture from words on this PC</h3>
      <p className="text-sm">Save and close The Sims 4 first. Keep it closed until your picture and 3D preview are finished.</p>
      <p className="text-sm text-muted-foreground">Your words stay here. No credits or online rendering. Powered by Stability AI.</p>
      <Input
        id="local-picture-prompt"
        aria-label="Describe one object"
        placeholder="A blue ceramic vase with white daisies"
        maxLength={300}
        value={prompt}
        disabled={disabled || working}
        onChange={(e) => {
          setPrompt(e.target.value)
          setPicture(null)
          setMessage('')
        }}
      />
      {setup && (
        <p className="text-sm">
          SD-Turbo is covered by the Stability AI Community License. The license and notice come with Sims Helper. Photo to 3D needs
          its own tools.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={working || disabled || !prompt.trim()} onClick={() => void start()}>
          {setup ? 'Download picture tools (5.25 GB)' : picture ? 'Make another picture' : 'Make picture on this PC'}
        </Button>
        {working && (
          <Button variant="outline" onClick={() => void cancel()}>
            Cancel
          </Button>
        )}
      </div>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {picture && (
        <div className="flex flex-wrap items-center gap-4">
          <img className="size-56 rounded-md border object-contain" src={picture.thumbnail} alt={picture.name} />
          <Button
            disabled={disabled}
            onClick={() => {
              onUse(picture)
              setPicture(null)
              setMessage('Picture selected below. Choose what it is and give it a name.')
            }}
          >
            Use in Photo to 3D
          </Button>
        </div>
      )}
    </section>
  )
}
