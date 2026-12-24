import test from 'node:test'
import assert from 'node:assert/strict'
import { pageTitle } from '../src/routes/pageTitles.js'

const routes = [
  { path: '/', label: 'Home' },
  { path: '/jobs', label: 'Jobs' },
  { path: '/customer-service', label: 'Customer Service' },
  { path: '/customer-service/calendar', label: 'Customer Service Calendar' },
]

// Finding 37 (23 Dec 2026).
test('each page has its own title, and the page a customer opens does not name the application', () => {
  assert.equal(pageTitle('/', routes), 'Home · ValtrimBilling')
  assert.equal(pageTitle('/customer-service', routes), 'Customer Service · ValtrimBilling')
  assert.equal(pageTitle('/customer-service/calendar/', routes), 'Customer Service Calendar · ValtrimBilling')
  assert.equal(pageTitle('/jobs/builder/4', routes), 'Jobs · ValtrimBilling')
  assert.equal(pageTitle('/login', routes), 'Sign in · ValtrimBilling')
  assert.equal(pageTitle('/jobs-old', routes), 'Page not found · ValtrimBilling')
  assert.equal(pageTitle('/customer-service/respond', routes), 'Valtrim service visit')
})
