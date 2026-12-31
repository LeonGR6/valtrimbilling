import assert from 'node:assert/strict'
import test from 'node:test'

import { describeNotice, noticeItems, withoutStaleConfirmations } from '../src/features/calendar/utils/dateNotice.js'

const before = {
  extScheduleId: 1, extDate: '2026-10-14', extConfirmed: true,
  dmScheduleId: 2, dmDate: '2026-12-29', dmConfirmed: true,
  hwScheduleId: 3, hwDate: '2027-01-12', hwConfirmed: true,
}
const after = { ...before, dmDate: '2027-01-11', hwDate: '2027-01-18' }

test('an event that moves is not confirmed anymore; the others keep it', () => {
  const next = withoutStaleConfirmations(before, after)
  assert.deepEqual([next.extConfirmed, next.dmConfirmed, next.hwConfirmed], [true, false, false])
  const parts = (date) => ({ ...before, dmSplitPhase: true, dmSplitParts: [
    { scheduleId: 21, date: '2026-12-29', confirmed: true }, { scheduleId: 22, date, confirmed: true },
  ] })
  assert.deepEqual(withoutStaleConfirmations(parts('2026-12-30'), parts('2027-01-12')).dmSplitParts.map((part) => part.confirmed), [true, false])
})

test('the email names every event that moved, and which one the person changed', () => {
  assert.deepEqual(noticeItems(before, after, [2]), [
    { scheduleId: '2', from: '2026-12-29', main: true },
    { scheduleId: '3', from: '2027-01-12', main: false },
  ])
  assert.deepEqual(noticeItems(before, before, [2]), [])
  // A divided DM goes by its parts, not by the first date of the form.
  const divided = (date) => ({ ...before, dmSplitPhase: true, dmScheduleId: null, dmSplitParts: [{ scheduleId: 21, date: '2026-12-29' }, { scheduleId: 22, date }] })
  assert.deepEqual(noticeItems(divided('2026-12-30'), divided('2027-01-12'), ['22']), [{ scheduleId: '22', from: '2026-12-30', main: true }])
})

test('each email says where it stands', () => {
  const notice = (changes) => describeNotice({
    recipientName: 'Dana', items: [{ stageType: 'DM', to: '1/11', currentDate: '1/15' }], ...changes,
  }, (value) => value)
  assert.deepEqual(notice({}), { tone: 'info', text: 'Waiting for Dana to confirm DM 1/11.' })
  assert.equal(notice({ response: 'CONFIRMED' }).text, 'Dana confirmed DM 1/11.')
  assert.equal(notice({ response: 'NOT_READY' }).text, 'Dana asked for another date. Now it is DM 1/15.')
  assert.equal(notice({ expired: true }).tone, 'default')
})
