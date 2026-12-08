import assert from 'node:assert/strict'
import test from 'node:test'
import { isCustomerServiceTabPath } from '../src/routes/customerServiceRoutes.js'

test('only the Customer Service tabs load the Customer Service data (M8)', () => {
  for (const path of ['/customer-service', '/customer-service/proposals', '/customer-service/calendar', '/customer-service/history']) {
    assert.equal(isCustomerServiceTabPath(path), true, path)
  }
  for (const path of ['/', '/calendar', '/history', '/jobs', '/people', '/customer-services', '/customer-service-reports']) {
    assert.equal(isCustomerServiceTabPath(path), false, path)
  }
})
