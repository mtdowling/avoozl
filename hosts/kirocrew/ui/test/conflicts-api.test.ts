import assert from 'node:assert/strict'
import test from 'node:test'
import { canRetryDelivery, itemKey, noActionReason, resultMessage, settleActionOf, withoutSettled } from '../src/conflicts-api.ts'
import type { ConflictItem } from '../src/views-api.ts'

const item = (kind: string, taskId: string, extra: Partial<ConflictItem> = {}): ConflictItem => ({
  kind,
  taskId,
  title: taskId,
  detail: '',
  authority: 'local',
  issue: null,
  ...extra,
})

test('every kind gets an action or a plain reason why it has none', () => {
  const cases: [ConflictItem, string | null, RegExp | null][] = [
    [item('needs-human', 'r', { reason: 'review' }), 'reviewed', null],
    [item('needs-human', 'b', { reason: 'blocked' }), 'unblock', null],
    [item('decision', 'd'), 'settle', null],
    [item('stale-session', 's', { slot: 'slot-1' }), 'dismiss', null],
    [item('stale-session', 'g', { slot: 'slot-2', authority: 'github' }), 'dismiss', null],
    [item('needs-human', 'g', { reason: 'review', authority: 'github' }), null, /github owns/],
    [item('needs-human', 'm', { reason: 'manual-ready' }), null, null],
    [item('needs-human', 'd', { reason: 'delivery-decision', deliveryState: 'decision' }), 'dismiss', null],
    [item('needs-human', 'l', { reason: 'line-stopped', authority: 'avoozl' }), null, null],
    [item('needs-human', 'p', { reason: 'plugin-approval', authority: 'avoozl' }), null, null],
  ]
  for (const [entry, action, reason] of cases) {
    assert.equal(settleActionOf(entry), action, `${entry.kind} ${entry.taskId}`)
    const why = noActionReason(entry)
    if (reason) assert.match(why ?? '', reason)
    else assert.equal(why, null, `${entry.kind} ${entry.taskId}: ${why}`)
  }
})

test('a feedback scope row is dismissed by its feedback item, and only that row leaves', async () => {
  const { settleTargets, whyLine } = await import('../src/conflicts-api.ts')
  const scope = item('needs-human', 'b', { reason: 'feedback-scope', feedback: 'comment:1', detail: 'Change the spec.' })
  const other = item('needs-human', 'b', { reason: 'feedback-scope', feedback: 'comment:2' })
  assert.equal(settleActionOf(scope), 'dismiss')
  assert.equal(settleActionOf({ ...scope, authority: 'github' }), 'dismiss')
  assert.equal(settleActionOf({ ...scope, feedback: undefined }), null)
  assert.equal(noActionReason(scope), null)
  assert.equal(whyLine(scope), 'Change the spec.')
  assert.deepEqual(settleTargets(scope), [{ taskId: 'b', feedback: 'comment:1' }])
  const result = { revision: 7, settled: [{ taskId: 'b', feedback: 'comment:1' }], refused: [] }
  assert.deepEqual(withoutSettled([scope, other, item('needs-human', 'b', { reason: 'review' })], 'dismiss', result), [other, item('needs-human', 'b', { reason: 'review' })])
})

test('a delivery decision and its older ended-session shape can retry', () => {
  assert.equal(canRetryDelivery(item('needs-human', 'new', { reason: 'delivery-decision', deliveryState: 'decision' })), true)
  assert.equal(canRetryDelivery(item('stale-session', 'old', { deliveryState: 'decision' })), true)
  assert.equal(canRetryDelivery(item('stale-session', 'running', { deliveryState: 'running' })), false)
})

test('settled items leave the list at once; refused ones stay and say why', () => {
  const items = [
    item('needs-human', 'a', { reason: 'review' }),
    item('needs-human', 'b', { reason: 'review' }),
    item('stale-session', 'a', { slot: 's1' }),
    item('stale-session', 'a', { slot: 's2' }),
  ]
  const reviewed = { revision: 5, settled: [{ taskId: 'a' }], refused: [{ taskId: 'b', reason: 'GitHub owns this task.' }] }
  assert.deepEqual(withoutSettled(items, 'reviewed', reviewed).map(itemKey), ['needs-human:b::', 'stale-session:a::s1', 'stale-session:a::s2'])
  const dismissed = { revision: 6, settled: [{ taskId: 'a', slot: 's2' }], refused: [] }
  assert.deepEqual(withoutSettled(items, 'dismiss', dismissed).map(itemKey), ['needs-human:a::', 'needs-human:b::', 'stale-session:a::s1'])
  assert.deepEqual(resultMessage('reviewed', reviewed), {
    ok: false,
    text: 'Mark reviewed: 1 done. Refused 1: b (GitHub owns this task.)',
  })
  assert.deepEqual(resultMessage('dismiss', dismissed), { ok: true, text: 'Dismiss: 1 done.' })
})

test('a review group is one item that settles all its local tasks and shrinks as they go', async () => {
  const { settleTargets, settleCount } = await import('../src/conflicts-api.ts')
  const group = {
    kind: 'review',
    id: 'review:spec:p',
    taskId: null,
    plan: 'p',
    title: '3 tasks in p changed: check them',
    detail: '',
    tasks: [
      { id: 'a', title: 'A', status: 'planned', authority: 'local' },
      { id: 'b', title: 'B', status: 'planned', authority: 'local' },
      { id: 'g', title: 'G', status: 'planned', authority: 'github' },
    ],
  }
  assert.equal(settleActionOf(group), 'reviewed')
  assert.deepEqual(settleTargets(group), [{ taskId: 'a' }, { taskId: 'b' }])
  assert.equal(settleCount([group]), 2)
  const left = withoutSettled([group], 'reviewed', { revision: 2, settled: [{ taskId: 'a' }], refused: [] })
  assert.deepEqual(
    left.map((g) => [g.title, (g.tasks ?? []).map((t) => t.id)]),
    [['2 tasks in p changed: check them', ['b', 'g']]],
  )
  assert.deepEqual(withoutSettled(left, 'reviewed', { revision: 3, settled: [{ taskId: 'b' }, { taskId: 'g' }], refused: [] }), [])
  const remote = { ...group, tasks: [group.tasks[2]] }
  assert.equal(settleActionOf(remote), null)
  assert.match(noActionReason(remote) ?? '', /where they live/)
})

test('a failing tick is a Needs you row with its own words', async () => {
  const { CONFLICT_TABS, noActionReason, settleActionOf } = await import('../src/conflicts-api.ts')
  const { CONFLICT_LABELS } = await import('../src/views-api.ts')
  const item: ConflictItem = { kind: 'tick-failed', id: 'tick-failed', taskId: null, title: 'The tick failed 3 times in a row', detail: 'boom.' }
  assert.equal(CONFLICT_LABELS['tick-failed'], 'Tick failed')
  assert.equal(settleActionOf(item), null)
  assert.match(noActionReason(item) ?? '', /clears after the first tick that works/)
  assert.ok(CONFLICT_TABS.find((tab) => tab.key === 'needs-human')?.keep(item))
})
