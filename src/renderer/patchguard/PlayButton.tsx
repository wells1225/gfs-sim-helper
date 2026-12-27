import { AlertTriangle, Info, Loader2, Play } from 'lucide-react'
import { useEffect } from 'react'
import { SAVE_SAFETY_READY, SCRIPT_SAFETY_READY } from '../../shared/corebundle.ts'
import { beforePlayNotMadeNotice, SAVING_BEFORE_PLAY_TEXT } from '../../shared/copy/savesafety.ts'
import type { PlayAnswer } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { useNav } from '../nav.tsx'
import { ScriptRiskStop } from '../scriptsafety/index.tsx'
import { PlayNoticeAlert } from './PatchGuardBanner.tsx'
import { usePatchGuardStore } from './store.ts'

export interface PlayButtonProps {
  /** Defaults to SAVE_SAFETY_READY; unit tests switch it on without flipping the shipped flag. */
  saveSafetyEnabled?: boolean
  /** Defaults to SCRIPT_SAFETY_READY; unit tests switch it on without flipping the shipped flag. */
  scriptSafetyEnabled?: boolean
}

/** PR 16, shell header, beside the main menu: the Play button (patchguard:play). */
export function PlayButton({
  saveSafetyEnabled = SAVE_SAFETY_READY,
  scriptSafetyEnabled = SCRIPT_SAFETY_READY
}: PlayButtonProps = {}) {
  const api = useOptionalApi()
  const { go } = useNav()
  const { store, state } = usePatchGuardStore(api)

  useEffect(() => {
    if (!store) return
    return store.mountPlayButton()
  }, [store])

  if (!store) return null

  const afterPlay = (answer: PlayAnswer) => {
    if (answer.kind === 'stopped' && answer.why === 'game-updated') {
      go({ screen: 'patch-day' })
    }
  }
  const saveCopyNotice =
    saveSafetyEnabled && state.saveCopy?.kind === 'not-made' ? beforePlayNotMadeNotice(state.saveCopy.why) : null
  const NoticeIcon = saveCopyNotice?.tone === 'warn' ? AlertTriangle : Info

  return (
    <>
      <Button className="rounded-full px-6 font-semibold" disabled={state.starting} onClick={() => void store.play(false).then(afterPlay)}>
        {state.starting ? (
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Play className="size-3.5" aria-hidden="true" />
        )}
        {state.starting ? (saveSafetyEnabled ? SAVING_BEFORE_PLAY_TEXT : 'Starting…') : 'Play'}
      </Button>
      {state.riskyStop !== null && (
        <ScriptRiskStop
          risky={state.riskyStop}
          onPlayAnyway={() => void store.playAnyway().then(afterPlay)}
          onDismiss={() => store.clearRiskyStop()}
          enabled={scriptSafetyEnabled}
        />
      )}
      {saveCopyNotice && (
        <Alert variant={saveCopyNotice.tone} role="status" aria-label="Save copy before Play">
          <div className="flex items-start gap-2.5">
            <NoticeIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-1">
              <AlertTitle>{saveCopyNotice.title}</AlertTitle>
              <AlertDescription>{saveCopyNotice.detail}</AlertDescription>
            </div>
            <Button size="sm" variant="ghost" onClick={() => store.clearSaveCopy()}>
              Dismiss
            </Button>
          </div>
        </Alert>
      )}
      {!state.bannerMounted && state.playNotice && (
        <PlayNoticeAlert notice={state.playNotice} onDismiss={() => store.clearPlayNotice()} />
      )}
    </>
  )
}
