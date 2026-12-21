import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_EMAIL_ATTACHMENT_BYTES,
  defaultSubmissionMessage,
  defaultSubmissionSubject,
  addRecipients,
  describeBundleContents,
  describeSentHistory,
  describeSentPackage,
  describeStatusAfterGenerate,
  describeSubmission,
  fitsAsAttachment,
  movesToAwaitingPaymentOnGenerate,
  recipientsProblem,
  splitRecipientText,
  toPackageSubmission,
} from '../src/features/draw-invoice/services/packageSubmissionRecord.js'

test('the email function is told which documents went in, never sent the PDF', async () => {
  const bytes = new TextEncoder().encode('abc')
  const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'

  assert.deepEqual(
    await describeBundleContents({
      parts: { invoice: bytes, release: bytes },
      orders: [{ documentId: 'doc-2' }, { documentId: 'doc-1' }, { poId: '9' }],
    }),
    { invoice: abc, release: abc, schedule: null, purchaseOrders: ['doc-2', 'doc-1'], changeOrderPos: [9] },
  )
  assert.deepEqual(await describeBundleContents({}), {
    invoice: null, release: null, schedule: null, purchaseOrders: [], changeOrderPos: [],
  })
})

test('the Builder setup decides how the Package goes out', () => {
  assert.deepEqual(describeSubmission('EMAIL', ' ap@builder.com '), {
    kind: 'EMAIL',
    title: 'Send by email',
    target: 'ap@builder.com',
  })
  assert.equal(describeSubmission('MAIL', '12 Main St, Austin TX').kind, 'MAIL')
  assert.equal(describeSubmission('PORTAL', 'Textura').kind, 'PORTAL')
  // A setup with no known method is treated as a portal.
  assert.equal(describeSubmission(undefined, null).kind, 'PORTAL')
})

test('Supply Pro, Textura, KB IE and KB LA are uploaded to the portal they are named after', () => {
  const targets = { SUPPLY_PRO: 'Supply Pro', TEXTURA: 'Textura', KB_IE: 'KB IE', KB_LA: 'KB LA' }

  for (const [method, target] of Object.entries(targets)) {
    assert.deepEqual(describeSubmission(method, ''), {
      kind: 'PORTAL',
      title: 'Upload to the portal',
      target,
    })
  }
  // The name of the method wins over anything left in the destination.
  assert.equal(describeSubmission('TEXTURA', 'old portal').target, 'Textura')
})

test('only a PDF that fits is sent as an attachment', () => {
  assert.equal(fitsAsAttachment(new Uint8Array(10)), true)
  assert.equal(fitsAsAttachment(new Uint8Array(0)), false)
  assert.equal(fitsAsAttachment({ length: MAX_EMAIL_ATTACHMENT_BYTES + 1 }), false)
})

test('the email starts with a subject and message that name the Package', () => {
  const context = { packageNumber: 'DP-00000004', jobCode: '1319', community: 'El Monte', netAmount: 53138.25 }

  assert.equal(defaultSubmissionSubject(context), 'Draw Package DP-00000004 · Job #1319 · El Monte')
  const message = defaultSubmissionMessage(context)
  assert.match(message, /DP-00000004/)
  assert.match(message, /\$53,138\.25/)
  assert.equal(defaultSubmissionMessage({ ...context, netAmount: null }).includes('Invoice amount'), false)

  // Once the Package has an invoice, the email speaks of the invoice by its number.
  const invoiced = { ...context, invoiceNumber: '15001' }
  assert.equal(defaultSubmissionSubject(invoiced), 'Invoice 15001 · Job #1319 · El Monte')
  assert.match(defaultSubmissionMessage(invoiced), /attached Invoice 15001/)
  assert.doesNotMatch(defaultSubmissionMessage(invoiced), /DP-00000004/)
})

test('a Package that was emailed says to whom and when, and how many more addresses', () => {
  const row = (id, destination, sent_at) => toPackageSubmission({
    id,
    package_id: 4,
    method: 'EMAIL',
    destination,
    subject: 's',
    file_name: 'f.pdf',
    sent_at,
  })
  const newest = row(2, 'ap@builder.com, cc@builder.com, boss@builder.com', '2026-10-14T18:30:00Z')
  const older = row(1, 'old@builder.com', '2026-10-13T18:30:00Z')

  assert.equal(describeSentPackage([]), '')
  assert.match(describeSentPackage([row(3, 'ap@builder.com', '2026-10-14T18:30:00Z')]), /^Sent to ap@builder\.com · Oct 1[34]$/)
  // "(+2 more)" counts the other addresses of that email, not earlier emails.
  assert.match(describeSentPackage([newest, older]), /^Sent to ap@builder\.com \(\+2 more\) · Oct 1[34]$/)
  assert.deepEqual(
    { id: newest.id, destination: newest.destination, fileName: newest.fileName },
    { id: 2, destination: 'ap@builder.com, cc@builder.com, boss@builder.com', fileName: 'f.pdf' },
  )
})

test('the history lists every email with its date and all its recipients', () => {
  const history = describeSentHistory([
    toPackageSubmission({ id: 2, package_id: 4, method: 'EMAIL', destination: 'ap@builder.com, cc@builder.com', subject: 's', file_name: 'f.pdf', sent_at: '2026-10-14T18:30:00Z' }),
    toPackageSubmission({ id: 1, package_id: 4, method: 'EMAIL', destination: 'old@builder.com', subject: 's', file_name: 'f.pdf', sent_at: '2026-10-13T18:30:00Z' }),
  ])

  assert.deepEqual(history.map((entry) => [entry.id, entry.isLatest, entry.recipients]), [
    [2, true, ['ap@builder.com', 'cc@builder.com']],
    [1, false, ['old@builder.com']],
  ])
  assert.match(history[0].when, /Oct 1[34], 2026/)
})

test('recipients typed with commas are added once each, in lowercase', () => {
  assert.deepEqual(splitRecipientText(' A@x.com, b@y.com;\nC@z.com ,, '), ['a@x.com', 'b@y.com', 'c@z.com'])
  assert.deepEqual(addRecipients(['ap@builder.com'], 'AP@builder.com, cc@builder.com'), [
    'ap@builder.com',
    'cc@builder.com',
  ])
  assert.deepEqual(addRecipients([], ''), [])
})

test('the list of recipients says what is wrong with it', () => {
  assert.equal(recipientsProblem(['ap@builder.com', 'cc@builder.com']), '')
  assert.equal(recipientsProblem([]), 'Add at least one recipient.')
  assert.match(recipientsProblem(['ap@builder.com', 'oops']), /Fix or remove: oops\./)
  assert.match(
    recipientsProblem(Array.from({ length: 11 }, (_, index) => `a${index}@builder.com`)),
    /up to 10/,
  )
})

test('generating a Draft Package moves it, unless its invoice is from QuickBooks Test', () => {
  assert.equal(movesToAwaitingPaymentOnGenerate({ status: 'DRAFT' }), true)
  // A Package past Draft keeps its status, and a Test invoice is never a submission.
  assert.equal(movesToAwaitingPaymentOnGenerate({ status: 'AWAITING_PAYMENT' }), false)
  assert.equal(movesToAwaitingPaymentOnGenerate({ status: 'PAID_CLOSED' }), false)
  assert.equal(movesToAwaitingPaymentOnGenerate({ status: 'CANCELLED' }), false)
  assert.equal(movesToAwaitingPaymentOnGenerate({ status: 'DRAFT' }, { isTestInvoice: true }), false)
  assert.equal(movesToAwaitingPaymentOnGenerate(null), false)
})

test('the generate dialog says what happened to the status, and nothing when it was not touched', () => {
  assert.equal(describeStatusAfterGenerate(), '')
  assert.equal(describeStatusAfterGenerate({ attempted: false }), '')
  assert.equal(
    describeStatusAfterGenerate({ attempted: true, workflowStatus: 'AWAITING_PAYMENT' }),
    ' The Package is now Awaiting payment.',
  )
  // The database answers with the status it already had when the Package was past Draft.
  assert.equal(describeStatusAfterGenerate({ attempted: true, workflowStatus: 'PAID_CLOSED' }), '')
  assert.equal(
    describeStatusAfterGenerate({ attempted: true, failed: true }),
    ' Its status could not be updated: change it by hand.',
  )
})
