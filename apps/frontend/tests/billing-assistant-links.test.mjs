import assert from 'node:assert/strict'
import test from 'node:test'
import { assistantLinkHref } from '../src/features/billing-assistant/services/assistantLinks.js'

const APP = 'https://valtrimbilling.vercel.app'

test('a path of the app is kept as it is', () => {
  assert.equal(assistantLinkHref('/change-orders/15', APP), '/change-orders/15')
  assert.equal(assistantLinkHref(' /jobs?x=1#a ', APP), '/jobs?x=1#a')
})

test('a full address on the app origin becomes its path', () => {
  assert.equal(assistantLinkHref(`${APP}/draw-invoice/375?tab=1`, APP), '/draw-invoice/375?tab=1')
})

test('links that leave the app are dropped', () => {
  for (const href of [
    'https://attacker.example/?d=125000',
    'http://valtrimbilling.vercel.app/jobs',
    '//attacker.example/x',
    '/\\attacker.example/x',
    'javascript:alert(1)',
    'mailto:someone@example.com',
    'data:text/html,hi',
    'https://valtrimbilling.vercel.app.attacker.example/',
    '',
    null,
    undefined,
  ]) {
    assert.equal(assistantLinkHref(href, APP), null, String(href))
  }
})

test('without a known origin only paths are kept', () => {
  assert.equal(assistantLinkHref('/jobs', null), '/jobs')
  assert.equal(assistantLinkHref(`${APP}/jobs`, null), null)
})
