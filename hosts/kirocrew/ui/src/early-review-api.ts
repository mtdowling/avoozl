// A task's early review (PF12.6) as the task drawer shows it: its pull
// request, who closed it, and each checkpoint's number, commit and state,
// with a refused checkpoint's rules. task.detail returns it (early-review.ts
// earlyReviewShown). Kept free of JSX so node can test it.
type BadgeVariant = 'success' | 'warning' | 'info'

export interface EarlyReviewCheckpoint {
  number: number
  commit: string
  state: 'pending' | 'pushed' | 'refused'
  reason: string | null
  ready: string
  underway: string
  criteria: number[]
  // Where and which rule, never the matched text.
  rules: string[]
  error: string | null
  at: string
}

export interface EarlyReview {
  pull: { number: number; url: string | null; closed: boolean; closedBy?: string | null } | null
  checkpoints: EarlyReviewCheckpoint[]
}

const STATE: Record<EarlyReviewCheckpoint['state'], { label: string; variant?: BadgeVariant }> = {
  pending: { label: 'Waiting to push', variant: 'warning' },
  pushed: { label: 'Pushed', variant: 'success' },
  refused: { label: 'Not published' },
}

// "Checkpoint 2, commit 3f2a1c9d0e7b".
export const checkpointTitle = (point: Pick<EarlyReviewCheckpoint, 'number' | 'commit'>) => `Checkpoint ${point.number}, commit ${point.commit.slice(0, 12)}`

// The state badge, and the lines under it: a refused checkpoint's rules (or
// its reason), a superseded one, and the GitHub error that left one waiting.
export function checkpointState(point: EarlyReviewCheckpoint): { label: string; variant?: BadgeVariant; lines: string[] } {
  const { label, variant } = STATE[point.state] ?? { label: point.state }
  if (point.state === 'refused') return { label, variant, lines: point.rules.length ? point.rules : [point.reason ?? 'Refused.'] }
  if (point.state === 'pushed' && point.reason === 'superseded') return { label, variant, lines: ['A newer checkpoint went out in the same push.'] }
  if (point.state === 'pending' && point.error) return { label, variant, lines: [point.error] }
  return { label, variant, lines: [] }
}

// The pull request line: its number, and who closed it when a person did.
export function pullLine(pull: NonNullable<EarlyReview['pull']>): string {
  return `Pull request #${pull.number}${pull.closed ? `. Early review closed${pull.closedBy ? ` by ${pull.closedBy}` : ''}` : ''}`
}
