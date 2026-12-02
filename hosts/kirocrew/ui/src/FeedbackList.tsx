// Feedback items (PF6) in the task drawer and the spec view: each with its
// author, link, time, state, why it was not delivered, and the worker's
// answer. The body is GitHub text, shown as plain text, never as Markdown.
import Badge from './ui/Badge.tsx'
import { Tooltip } from './ui/Tooltip.tsx'
import { Box } from './ui/Box'
import { Hint } from './ui/Hint'
import { Stack } from './ui/Stack'
import { TextLink } from './ui/TextLink'
import { linkHref, safeHref } from './views-api.ts'
import { relativeTime } from './task-api.ts'
import { feedbackAnswer, feedbackState, feedbackWhere, type FeedbackItem } from './feedback-api.ts'

function Item({ item }: { item: FeedbackItem }) {
  const state = feedbackState(item),
    answer = feedbackAnswer(item),
    href = safeHref(item.url),
    where = feedbackWhere(item)
  return (
    <Box as="li" css-border-color="border" flex flexCol gap="1.5" rounded="base" border="all" p="2" size="sm" data-feedback-item={item.key} data-feedback-state={item.state}>
      <Box flex flexWrap items="center" gap="2">
        <Box as="span" weight="medium">
          {item.author ?? 'Someone'}
        </Box>
        <Hint as="span" size="xs">
          {href ? (
            <TextLink href={linkHref(href)} target="_blank" rel="noopener noreferrer">
              {where}
            </TextLink>
          ) : (
            where
          )}
          {item.at && (
            <>
              {' · '}
              <Tooltip text={item.at}>
                <span>{relativeTime(item.at)}</span>
              </Tooltip>
            </>
          )}
        </Hint>
        <Badge small variant={state.variant}>
          {state.label}
        </Badge>
      </Box>
      <Box as="p" breakWords css-white-space="pre-wrap">
        {item.body}
      </Box>
      {state.note && (
        <Hint as="p" size="xs" data-feedback-reason>
          {state.note}
        </Hint>
      )}
      {answer && (
        <Box as="p" size="xs" data-feedback-answer>
          {answer}
        </Box>
      )}
    </Box>
  )
}

export function FeedbackList({ items }: { items: FeedbackItem[] }) {
  return (
    <Stack as="ul" gap={2} data-feedback>
      {items.map((item) => (
        <Item key={item.key} item={item} />
      ))}
    </Stack>
  )
}
