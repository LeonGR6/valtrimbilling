import assert from 'node:assert/strict'
import test from 'node:test'
import { technicianSchema } from '../src/features/customer-service/schemas/technicianSchema.js'

function technician(overrides = {}) {
  return {
    name: 'Juan Sánchez',
    email: 'juan@example.com',
    phone: '951 555 0135',
    phoneCountry: 'US',
    ...overrides,
  }
}

test('technician registration normalizes email and selected-country phone', () => {
  const value = technicianSchema.parse(technician({
    name: ' Juan Sánchez ',
    email: ' JUAN@EXAMPLE.COM ',
  }))

  assert.deepEqual(value, {
    name: 'Juan Sánchez',
    email: 'juan@example.com',
    phone: '+19515550135',
  })
})

test('technician registration validates optional contacts and operational data', () => {
  assert.equal(technicianSchema.safeParse(technician({ email: '', phone: '' })).success, true)
  assert.equal(technicianSchema.safeParse(technician({ email: 'not-an-email' })).success, false)
  assert.equal(technicianSchema.safeParse(technician({ phone: '123' })).success, false)
  // Every technician works the general workday (D7): a workday sent anyway is dropped.
  assert.equal('workdayStartsAt' in technicianSchema.parse(technician({ workdayStartsAt: '08:00' })), false)
  assert.equal('latitude' in technicianSchema.parse(technician({ coordinates: '33.98, -117.34' })), false)
})
