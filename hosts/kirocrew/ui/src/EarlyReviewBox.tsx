// A task's early review in the task drawer (PF12.6): the pull request, and
// each checkpoint with its commit, state and, when refused, its rules.
import Badge from './ui/Badge.tsx'
import { Box } from './ui/Box'
import { Hint } from './ui/Hint'
import { Stack } from './ui/Stack'
import { TextLink } from './ui/TextLink'
import { Tooltip } from './ui/Tooltip.tsx'
import { checkpointState, checkpointTitle, pullLine, type EarlyReview } from './early-review-api.ts'
import { relativeTime } from './task-api.ts'
import { linkHref, safeHref } from './views-api.ts'

export function EarlyReviewBox({ review }: { review: EarlyReview }) {
  const href = safeHref(review.pull?.url ?? null)
  return (
    <Stack gap={2} data-early-review>
      {review.pull && (
        <Box size="sm" data-early-pull>
          {href ? (
            <TextLink href={linkHref(href)} target="_blank" rel="noopener noreferrer">
              {pullLine(review.pull)}
            </TextLink>
          ) : (
            pullLine(review.pull)
          )}
        </Box>
      )}
      <Stack as="ul" gap={2}>
        {review.checkpoints.map((point) => {
          const state = checkpointState(point)
          return (
            <Box
              as="li"
              key={point.number}
              css-border-color="border"
              flex
              flexCol
              gap="1.5"
              rounded="base"
              border="all"
              p="2"
              size="sm"
              data-checkpoint={point.number}
              data-checkpoint-state={point.state}
            >
              <Box flex flexWrap items="center" gap="2">
                <Box as="span" weight="medium">
                  {checkpointTitle(point)}
                </Box>
                <Hint as="span" size="xs">
                  <Tooltip text={point.at}>
                    <span>{relativeTime(point.at)}</span>
                  </Tooltip>
                </Hint>
                <Badge small variant={state.variant}>
                  {state.label}
                </Badge>
              </Box>
              <Box as="p" breakWords css-white-space="pre-wrap">
                {point.ready}
              </Box>
              {state.lines.map((line) => (
                <Hint as="p" size="xs" key={line} data-checkpoint-rule>
                  {line}
                </Hint>
              ))}
            </Box>
          )
        })}
      </Stack>
    </Stack>
  )
}
