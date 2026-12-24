import test from 'node:test'
import assert from 'node:assert/strict'
import { answeredHeading, answeredMessage, answerErrorPlace, waitingCopy } from '../src/features/customer-service/utils/customerProposalPage.js'
import { claimReloadForNewVersion, isStaleBuildError } from '../src/utils/staleBuild.js'

const option = (number, extra = {}) => ({ number, date: `2026-12-1${number}`, windowLabel: '8:00 AM – 10:00 AM', started: false, accepted: false, ...extra })

test('an accepted visit says its day without claiming the email went out (H-20b)', () => {
  const message = answeredMessage({ status: 'ACCEPTED', options: [option(5, { accepted: true })] })
  assert.equal(message, 'Your service visit is confirmed for Tuesday, December 15, arrival window 8:00 AM – 10:00 AM.')
  assert.doesNotMatch(message, /emailed/i)
  assert.equal(answeredMessage({ status: 'ACCEPTED', options: [] }), 'Your service visit is confirmed.')
  assert.equal(answeredMessage({ status: 'REJECTED', options: [] }), 'Thank you. Valtrim will call you to find another time.')
  assert.equal(answeredMessage({ status: 'CANCELLED', options: [] }), 'This proposal is no longer available. Valtrim will contact you.')
})

test('a waiting proposal asks to confirm a day while one is still open (H-20b)', () => {
  const copy = waitingCopy({ customerName: 'Ana', options: [option(1, { started: true }), option(2)], alternatives: [] })
  assert.equal(copy.allStarted, false)
  assert.equal(copy.title, 'Choose a day for your service visit')
  assert.equal(copy.intro, 'Hi Ana, we are holding these times for you. Confirm the one that works with its button.')
  // With no name the sentence still starts with a capital letter.
  assert.equal(waitingCopy({ customerName: '', options: [option(1)], alternatives: [] }).intro,
    'We are holding this time for you. Confirm the one that works with its button.')
})

test('once every offered day started, the page stops asking to confirm one (H-20b)', () => {
  const both = waitingCopy({ customerName: 'Ana', options: [option(1, { started: true }), option(2, { started: true })],
    alternatives: [{ index: 0 }] })
  assert.equal(both.allStarted, true)
  assert.equal(both.title, 'These days are no longer available')
  assert.equal(both.intro, 'Hi Ana, the days we offered have already started, so they can no longer be confirmed. Pick another day below, or ask Valtrim to call you.')
  const one = waitingCopy({ customerName: '', options: [option(1, { started: true })], alternatives: [] })
  assert.equal(one.title, 'This day is no longer available')
  assert.equal(one.intro, 'The day we offered has already started, so it can no longer be confirmed. Ask Valtrim to call you below to find another time.')
})

test('a page that fails after a new version reloads once, not again and again (H-20a)', () => {
  const chrome = new TypeError('Failed to fetch dynamically imported module: https://example.com/assets/CustomerProposalResponse-1a2b.js')
  assert.equal(isStaleBuildError(chrome), true)
  assert.equal(isStaleBuildError(new TypeError('error loading dynamically imported module')), true)
  assert.equal(isStaleBuildError(new TypeError('Importing a module script failed.')), true)
  assert.equal(isStaleBuildError(new Error('Cannot read properties of null')), false)
  assert.equal(isStaleBuildError(null), false)

  const values = new Map()
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  const now = Date.parse('2026-12-14T17:00:00Z')
  assert.equal(claimReloadForNewVersion(chrome, { storage, now }), true)
  assert.equal(values.get('valtrim:new-version-reload'), String(now))
  // It failed again right after reloading: the error page shows instead.
  assert.equal(claimReloadForNewVersion(chrome, { storage, now: now + 5_000 }), false)
  // A later version, a minute or more after: one more reload.
  assert.equal(claimReloadForNewVersion(chrome, { storage, now: now + 60_000 }), true)
  // Any other error never reloads on its own.
  assert.equal(claimReloadForNewVersion(new Error('boom'), { storage, now: now + 180_000 }), false)
  // Nor does a browser that blocks storage, or one that reads it but cannot write it.
  const blocked = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
  assert.equal(claimReloadForNewVersion(chrome, { storage: blocked, now }), false)
  const full = { getItem: () => null, setItem: () => { throw new Error('quota') } }
  assert.equal(claimReloadForNewVersion(chrome, { storage: full, now }), false)
})

// Finding H-06 (14 Dec 2026, decided by the user): an old link shows the visit as it is now.
test('an old link says the visit as it is now: moved, cancelled, replaced or closed (H-06)', () => {
  const accepted = { status: 'ACCEPTED', options: [{ date: '2026-12-16', windowLabel: '8:00 AM–10:00 AM', accepted: true }] }
  const moved = { ...accepted, current: 'VISIT', visit: { date: '2026-12-18', windowLabel: '12:00 PM–2:00 PM' } }
  assert.equal(answeredMessage(moved), 'Your service visit is confirmed for Friday, December 18, arrival window 12:00 PM–2:00 PM.')
  assert.deepEqual(answeredHeading(moved), { title: 'You are all set', icon: 'CONFIRMED' })
  assert.equal(answeredMessage({ ...accepted, current: 'CANCELLED', visit: null }), 'This visit was cancelled. Valtrim will contact you.')
  assert.deepEqual(answeredHeading({ ...accepted, current: 'CANCELLED' }), { title: 'An update on your visit', icon: 'INFO' })
  assert.match(answeredMessage({ ...accepted, current: 'SUPERSEDED' }), /Please use the latest email from Valtrim\.$/)
  assert.equal(answeredHeading({ ...accepted, current: 'SUPERSEDED' }).title, 'This proposal was replaced')
  assert.equal(answeredMessage({ status: 'REJECTED', options: [], current: 'CLOSED' }),
    'This proposal is no longer available. Valtrim will contact you.')
  // The day the customer picked, registered as their visit, is confirmed.
  const registered = { status: 'COUNTER_PROPOSED', options: [], picked: null, current: 'VISIT',
    visit: { date: '2026-12-17', windowLabel: '10:00 AM–12:00 PM' } }
  assert.match(answeredMessage(registered), /^Your service visit is confirmed for Thursday, December 17/)
  assert.equal(answeredHeading(registered).icon, 'CONFIRMED')
  // No longer held and nothing else happened: no "We are holding…".
  assert.equal(answeredMessage({ status: 'COUNTER_PROPOSED', options: [], picked: null, current: null }),
    'Thank you. We received the day you chose, and Valtrim will confirm it with you shortly.')
  // A server without the change sends no current: the page says what it said before.
  assert.equal(answeredMessage(accepted), 'Your service visit is confirmed for Wednesday, December 16, arrival window 8:00 AM–10:00 AM.')
  assert.deepEqual(answeredHeading(accepted), { title: 'You are all set', icon: 'CONFIRMED' })
})

// Correction plan, point 27 (22 Dec 2026): the customer sees that the answer was not saved.
test('an answer that was not saved is said at its button, or where the customer can still see it', () => {
  const proposal = { status: 'SENT', options: [option(1, { started: true }), option(2)], alternatives: [{ index: 1 }] }
  assert.equal(answerErrorPlace('option-2', proposal), 'option-2')
  assert.equal(answerErrorPlace('alternative-1', proposal), 'alternative-1')
  assert.equal(answerErrorPlace('none', proposal), 'none')
  // Its button is gone: the day started, or somebody took the other day.
  assert.equal(answerErrorPlace('option-1', proposal), 'TOP')
  assert.equal(answerErrorPlace('alternative-0', proposal), 'OTHERS')
  // The proposal was answered or replaced meanwhile: its buttons are not on the page.
  assert.equal(answerErrorPlace('none', { ...proposal, status: 'ACCEPTED' }), 'TOP')
})
