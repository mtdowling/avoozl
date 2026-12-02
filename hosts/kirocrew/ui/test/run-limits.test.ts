// Settings › Autopilot › Run limits has one field per whole-number delivery
// setting the page edits, with the tick's default and the schema's bounds
// (stalled-workers SW8.1, SW8.4). The Chrome test in settings-inline-edit
// renders the fields and saves them.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DELIVERY_DEFAULTS } from '../../../../src/app/delivery/delivery.ts'
import { LIMITS } from '../src/run-limits.ts'

const schema = JSON.parse(readFileSync(new URL('../../../../src/avoozl-config.schema.json', import.meta.url), 'utf8'))
const delivery = schema.properties.delivery.properties

test('Run limits lists the time box, the six recovery settings, the run gate reminder, the run size, the pace alert and the retro count with their defaults and bounds', () => {
  assert.deepEqual(
    LIMITS.map(({ key }) => key),
    [
      'timeboxMinutes',
      'continueMinutes',
      'continueMaxMinutes',
      'continueAttempts',
      'stallMinutes',
      'waitMaxHours',
      'quotaRetryMinutes',
      'runGateRemindMinutes',
      'runTasks',
      'paceLeadMinutes',
      'retroEveryTasks',
    ],
  )
  for (const { key, fallback, min, max } of LIMITS) {
    assert.equal(fallback, DELIVERY_DEFAULTS[key], `${key} default`)
    assert.deepEqual([fallback, min, max], [delivery[key].default, delivery[key].minimum, delivery[key].maximum], `${key} in the schema`)
  }
})
