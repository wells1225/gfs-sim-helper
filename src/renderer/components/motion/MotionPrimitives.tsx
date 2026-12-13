import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { useMotionPreference } from '@/lib/motion'
import { cn } from '@/lib/utils'

/**
 * Animated one-shot success checkmark for installs, backups, and repairs.
 * Draws once via CSS stroke-dashoffset/transform and renders statically under reduced motion.
 */
export function SuccessCheck({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-slot="success-check"
      className={cn('size-5 shrink-0 motion-success-check', className)}
    >
      <circle
        cx="12"
        cy="12"
        r="9.5"
        stroke="currentColor"
        strokeWidth="1.85"
        className="motion-success-ring"
      />
      <path
        d="M8.2 12.4l2.5 2.6 5.2-5.6"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="motion-success-mark"
      />
    </svg>
  )
}

/**
 * Gently fades and settles status text whenever the message changes, without remounting the element
 * (safe inside aria-live / role="status" regions).
 */
export function StatusText({
  text,
  className,
  as = 'span'
}: {
  text: string
  className?: string
  as?: 'span' | 'p'
}) {
  const prevRef = useRef(text)
  const phaseRef = useRef<0 | 1>(0)
  if (prevRef.current !== text) {
    prevRef.current = text
    phaseRef.current = phaseRef.current === 0 ? 1 : 0
  }
  const animClass = phaseRef.current === 0 ? 'motion-status-a' : 'motion-status-b'
  const Comp = as
  return <Comp className={cn(animClass, className)}>{text}</Comp>
}

/**
 * Pop-in wrapper for scan/mod/creation counts. Animates transform & opacity when `value` changes
 * without remounting the surrounding element.
 */
export function CountPop({
  value,
  className,
  children
}: {
  value: number | string
  className?: string
  children: ReactNode
}) {
  const prevRef = useRef(value)
  const phaseRef = useRef<0 | 1>(0)
  if (prevRef.current !== value) {
    prevRef.current = value
    phaseRef.current = phaseRef.current === 0 ? 1 : 0
  }
  return (
    <span className={cn('inline-flex', phaseRef.current === 0 ? 'motion-count-pop-a' : 'motion-count-pop-b', className)}>
      {children}
    </span>
  )
}

const MAX_TILT_DEG = 5

/**
 * Bounded mouse 3D tilt for static furniture/photo previews.
 * Never wrap interactive 3D viewer canvases or viewer controls with this component.
 * Automatically becomes a clean static wrapper under reduced motion or touch input.
 */
export function TiltPreview({
  className,
  disabled = false,
  children
}: {
  className?: string
  disabled?: boolean
  children: ReactNode
}) {
  const { reduced } = useMotionPreference()
  const [tilt, setTilt] = useState<{ rx: number; ry: number; active: boolean }>({ rx: 0, ry: 0, active: false })

  useEffect(() => {
    if (reduced || disabled) {
      setTilt({ rx: 0, ry: 0, active: false })
    }
  }, [reduced, disabled])

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (reduced || disabled || event.pointerType !== 'mouse') return
      const rect = event.currentTarget.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1))
      const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1))
      const rx = Number((-ny * MAX_TILT_DEG).toFixed(2))
      const ry = Number((nx * MAX_TILT_DEG).toFixed(2))
      setTilt({ rx, ry, active: true })
    },
    [reduced, disabled]
  )

  const handleReset = useCallback(() => {
    setTilt({ rx: 0, ry: 0, active: false })
  }, [])

  const style: CSSProperties | undefined =
    reduced || disabled
      ? undefined
      : {
          transform: tilt.active
            ? `perspective(700px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`
            : 'perspective(700px) rotateX(0deg) rotateY(0deg)'
        }

  return (
    <div
      data-slot="tilt-preview"
      data-tilting={tilt.active && !reduced && !disabled ? 'true' : undefined}
      onPointerMove={handlePointerMove}
      onPointerLeave={handleReset}
      onBlur={handleReset}
      style={style}
      className={cn('motion-tilt-preview relative inline-block', className)}
    >
      {children}
    </div>
  )
}

interface ConfettiPiece {
  id: number
  dx: string
  dy: string
  rot: string
  delay: string
  color: string
  size: number
  left: string
}

const CONFETTI_PIECES: readonly ConfettiPiece[] = [
  { id: 0, left: '18%', dx: '-28px', dy: '-36px', rot: '-42deg', delay: '0ms', color: 'var(--primary)', size: 7 },
  { id: 1, left: '26%', dx: '-18px', dy: '-52px', rot: '28deg', delay: '30ms', color: 'var(--severity-warn)', size: 6 },
  { id: 2, left: '34%', dx: '-12px', dy: '-44px', rot: '-18deg', delay: '55ms', color: 'var(--severity-info)', size: 7 },
  { id: 3, left: '42%', dx: '-6px', dy: '-58px', rot: '50deg', delay: '15ms', color: 'var(--primary)', size: 6 },
  { id: 4, left: '50%', dx: '0px', dy: '-62px', rot: '-35deg', delay: '0ms', color: 'var(--severity-warn)', size: 8 },
  { id: 5, left: '56%', dx: '10px', dy: '-50px', rot: '40deg', delay: '40ms', color: 'var(--severity-ok)', size: 6 },
  { id: 6, left: '64%', dx: '18px', dy: '-54px', rot: '-26deg', delay: '25ms', color: 'var(--severity-info)', size: 7 },
  { id: 7, left: '72%', dx: '26px', dy: '-40px', rot: '64deg', delay: '60ms', color: 'var(--primary)', size: 6 },
  { id: 8, left: '80%', dx: '32px', dy: '-34px', rot: '-48deg', delay: '20ms', color: 'var(--severity-warn)', size: 7 },
  { id: 9, left: '30%', dx: '-24px', dy: '-28px', rot: '34deg', delay: '75ms', color: 'var(--severity-ok)', size: 5 },
  { id: 10, left: '46%', dx: '6px', dy: '-38px', rot: '-62deg', delay: '85ms', color: 'var(--severity-info)', size: 5 },
  { id: 11, left: '68%', dx: '22px', dy: '-26px', rot: '24deg', delay: '70ms', color: 'var(--primary)', size: 5 }
]

const CONFETTI_DURATION_MS = 1150

/**
 * Small, cozy one-time confetti burst for Lila's first successful furniture creation.
 * Pure CSS transform + opacity, pointer-events-none, auto-unmounts after completion,
 * and renders nothing when reduced motion is active.
 */
export function FirstCreationConfetti({ active, onDone }: { active: boolean; onDone: () => void }) {
  const { reduced } = useMotionPreference()
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone

  useEffect(() => {
    if (!active) return
    if (reduced) {
      onDoneRef.current()
      return
    }
    const timer = window.setTimeout(() => {
      onDoneRef.current()
    }, CONFETTI_DURATION_MS)
    return () => window.clearTimeout(timer)
  }, [active, reduced])

  if (!active || reduced) return null

  return (
    <div
      aria-hidden="true"
      data-testid="first-creation-confetti"
      className="pointer-events-none relative h-0 w-full overflow-visible"
    >
      <div className="pointer-events-none absolute inset-x-0 -top-2 h-24 overflow-visible">
        {CONFETTI_PIECES.map((piece) => (
          <span
            key={piece.id}
            className="motion-confetti-piece absolute bottom-2 rounded-xs"
            style={
              {
                left: piece.left,
                width: `${piece.size}px`,
                height: `${piece.size}px`,
                backgroundColor: piece.color,
                '--confetti-dx': piece.dx,
                '--confetti-dy': piece.dy,
                '--confetti-rot': piece.rot,
                animationDelay: piece.delay
              } as CSSProperties
            }
          />
        ))}
      </div>
    </div>
  )
}

/** Lightweight loading skeleton block using CSS opacity only. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" data-slot="skeleton" className={cn('motion-skeleton rounded-md bg-muted', className)} />
}

/**
 * Hook for a restrained horizontal error shake on invalid submissions or refusal notices.
 * Alternating animation classes re-trigger cleanly without remounting inputs or losing focus.
 */
export function useErrorShake(): {
  shakeCount: number
  triggerShake: () => void
  shakeClassName: string
} {
  const { reduced } = useMotionPreference()
  const [shakeCount, setShakeCount] = useState(0)

  const triggerShake = useCallback(() => {
    if (reduced) return
    setShakeCount((n) => n + 1)
  }, [reduced])

  const shakeClassName =
    reduced || shakeCount === 0
      ? ''
      : shakeCount % 2 === 1
        ? 'motion-error-shake-a'
        : 'motion-error-shake-b'

  return { shakeCount, triggerShake, shakeClassName }
}
