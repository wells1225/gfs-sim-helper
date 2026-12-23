import keepsakesSprite from '../assets/cottage-keepsakes.png'
import readingNookArt from '../assets/cottage-reading-nook.png'
import { cn } from '@/lib/utils'

const KEEPSAKE_POSITIONS = {
  portrait: '0% 50%',
  chair: '50% 50%',
  dress: '100% 50%'
} as const

export type KeepsakeKind = keyof typeof KEEPSAKE_POSITIONS

export function BotanicalSprig({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 60 28"
      className={cn('h-7 w-14 shrink-0 text-primary', className)}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.4"
    >
      <path d="M3 23Q27 25 49 8M16 23Q7 21 6 12Q15 13 16 23ZM30 19Q20 15 22 5Q30 9 30 19ZM36 16Q45 13 51 19Q41 23 36 16ZM43 12Q45 3 57 3Q53 11 43 12Z" />
      <circle cx="35" cy="8" r="2.5" className="fill-blush stroke-none" />
    </svg>
  )
}

export function KeepsakeSprite({ kind, className }: { kind: KeepsakeKind; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('keepsake-sprite inline-block size-[4.75rem] shrink-0 md:size-[5.25rem]', className)}
      style={{
        backgroundImage: `url(${keepsakesSprite})`,
        backgroundSize: '300% 100%',
        backgroundRepeat: 'no-repeat',
        backgroundPosition: KEEPSAKE_POSITIONS[kind]
      }}
    />
  )
}

export function ReadingNookVignette() {
  return (
    <img
      className="reading-nook mx-auto aspect-3/2 w-full max-w-[17rem] self-center object-contain sm:max-w-sm md:max-w-md"
      src={readingNookArt}
      width={1080}
      height={720}
      alt="A ginger cat naps beside a pink armchair under a sunlit garden window."
    />
  )
}
