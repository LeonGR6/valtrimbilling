import assert from 'node:assert/strict'
import test from 'node:test'
import { createMemoryRouter } from 'react-router-dom'
import { blocksLeaving, leaveQuestion } from '../src/features/customer-service/utils/leaveGuard.js'

const paths = ['/customer-service/calendar', '/customer-service']

// The app's own router, at Requests, with Calendar behind it.
function atRequests(t, unsaved) {
  const router = createMemoryRouter(paths.map((path) => ({ path })), { initialEntries: paths, initialIndex: 1 })
  t.after(() => router.dispose())
  const guard = (locations) => blocksLeaving({ ...unsaved, ...locations })
  router.getBlocker('customer-service', guard)
  const state = () => ({ path: router.state.location.pathname, blocker: router.getBlocker('customer-service', guard) })
  return { router, state, unsaved }
}

test('browser Back asks before it discards what was typed in New request or Edit (16 Dec 2026)', async (t) => {
  const page = atRequests(t, { draftDirty: false, formUnsaved: true })
  await page.router.navigate(-1)
  assert.equal(page.state().path, '/customer-service')
  assert.equal(page.state().blocker.state, 'blocked')
  // Keep editing stays; Back asks again, and Discard changes leaves.
  page.state().blocker.reset()
  assert.equal(page.state().blocker.state, 'unblocked')
  await page.router.navigate(-1)
  assert.equal(page.state().blocker.state, 'blocked')
  page.state().blocker.proceed()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(page.state().path, '/customer-service/calendar')
})

test('Back does not ask with nothing typed, or once the request was saved', async (t) => {
  const page = atRequests(t, { draftDirty: false, formUnsaved: true })
  page.unsaved.formUnsaved = false
  await page.router.navigate(-1)
  assert.equal(page.state().path, '/customer-service/calendar')
})

test('a proposal without saving keeps its protection, also behind the form', () => {
  const at = (pathname, search = '') => ({ pathname, search })
  const leaving = { currentLocation: at('/customer-service/proposals', '?request=3'), nextLocation: at('/customer-service') }
  assert.equal(blocksLeaving({ draftDirty: true, formUnsaved: false, ...leaving }), true)
  assert.equal(blocksLeaving({ draftDirty: true, formUnsaved: false, ...leaving,
    nextLocation: at('/customer-service/proposals', '?request=4') }), true, 'another request of the workspace')
  assert.equal(blocksLeaving({ draftDirty: true, formUnsaved: true, ...leaving, nextLocation: leaving.currentLocation }), false)
  assert.equal(blocksLeaving({ draftDirty: false, formUnsaved: false, ...leaving }), false)

  assert.equal(leaveQuestion({ blocked: true, formUnsaved: true, draftNavigationPending: false }), 'FORM')
  assert.equal(leaveQuestion({ blocked: true, formUnsaved: false, draftNavigationPending: false }), 'DRAFT')
  assert.equal(leaveQuestion({ blocked: false, formUnsaved: false, draftNavigationPending: true }), 'DRAFT')
  assert.equal(leaveQuestion({ blocked: false, formUnsaved: true, draftNavigationPending: false }), null)
})
