// Feedback items (PF6): GitHub comments routed to a task, or spec issue
// comments that name no task. task.detail and plan.get return them
// (feedback-routing.ts feedbackShown). Kept free of JSX so node can test it.
// Badge.tsx's variants this list uses; the root typecheck has no JSX.
type BadgeVariant = 'success' | 'warning' | 'info'

export interface FeedbackItem {
  key: string
  kind: 'review' | 'line' | 'comment'
  source: { kind: 'pull' | 'issue'; number: number }
  author: string | null
  url: string | null
  at: string | null
  body: string
  state: 'pending' | 'delivered' | 'shown' | 'after-done' | 'spec'
  reason: string | null
  editedAfter: boolean
  answer: string | null
  answerNote: string | null
}

const STATE: Record<FeedbackItem['state'], { label: string; variant?: BadgeVariant }> = {
  pending: { label: 'Pending', variant: 'warning' },
  delivered: { label: 'Delivered', variant: 'success' },
  shown: { label: 'Not delivered' },
  'after-done': { label: 'After done' },
  spec: { label: 'On the spec', variant: 'info' },
}

// The item's state badge, and the line under it: why it was not
// delivered, or that it changed on GitHub after the worker got it.
export function feedbackState(item: FeedbackItem): { label: string; variant?: BadgeVariant; note: string | null } {
  const { label, variant } = STATE[item.state] ?? { label: item.state }
  const note =
    item.state === 'shown'
      ? item.reason
      : item.state === 'after-done'
        ? 'The task was done. This did not reopen it.'
        : item.state === 'delivered' && item.editedAfter
          ? 'Edited on GitHub after delivery.'
          : null
  return { label, variant, note }
}

const ANSWER: Record<string, string> = { fixed: 'Fixed', 'no-change': 'No change', scope: 'Asks for a spec change' }

// "Worker: Fixed. <note>", or null before the worker answers.
export function feedbackAnswer(item: FeedbackItem): string | null {
  if (!item.answer) return null
  const said = ANSWER[item.answer] ?? item.answer
  return `Worker: ${said}${item.answerNote ? `. ${item.answerNote}` : ''}`
}

// "Line comment on #22", "Comment on issue #7".
export function feedbackWhere(item: FeedbackItem): string {
  const what = item.kind === 'line' ? 'Line comment' : item.kind === 'review' ? 'Review' : 'Comment'
  return `${what} on ${item.source.kind === 'pull' ? '' : 'issue '}#${item.source.number}`
}
