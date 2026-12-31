import test from 'node:test'
import assert from 'node:assert/strict'
import {
  emailTextProblem,
  extractedFormValues,
  extractionSummaryText,
  formValuesSnapshot,
  losesTypedValues,
  pickSourcePdf,
  typedFormValues,
} from '../src/features/customer-service/utils/requestSourceExtraction.js'

// The source of a new request and the form fields its extraction fills (M9 block 3, 8 Dec 2026).
const draft = (values) => ({ values, reportedAtSource: 'ORDER_DATE' })

test('an extraction empties what it did not read, so an earlier source leaves nothing behind', () => {
  const { values } = extractedFormValues(draft({ builderName: 'KB Home', contactName: 'Ana Ruiz' }), {
    fromEmailImport: false, sourceInputMode: 'EMAIL_TEXT', reportedAtManuallyChanged: false,
  })
  assert.equal(values.builderName, 'KB Home')
  assert.equal(values.contactName, 'Ana Ruiz')
  assert.equal(values.lotNumber, '')
  assert.equal(values.contactPhoneCountry, 'US')
  assert.deepEqual(values.additionalContacts, [])
  assert.equal(values.estimatedDurationMinutes, '')
  assert.ok(!('sourceEmailFrom' in values), 'pasted email text keeps the From and Subject typed with it')
  // The order the fields are set in, as before: the emptied ones first, then the rest the source read.
  assert.deepEqual(Object.keys(values).slice(0, 3), ['builderName', 'jobId', 'community'])
})

test('an uploaded PDF also clears From and Subject; an email import keeps its own', () => {
  const pdf = extractedFormValues(draft({ sourceEmailFrom: 'warranty@kbhome.com' }), {
    fromEmailImport: false, sourceInputMode: 'PDF', reportedAtManuallyChanged: false,
  }).values
  assert.equal(pdf.sourceEmailFrom, 'warranty@kbhome.com')
  assert.equal(pdf.sourceEmailSubject, '')

  const imported = extractedFormValues(draft({ sourceEmailFrom: 'other@kbhome.com', sourceEmailSubject: 'Re: lot 8' }), {
    fromEmailImport: true, sourceInputMode: 'PDF', reportedAtManuallyChanged: false,
  }).values
  assert.ok(!('sourceEmailFrom' in imported))
  assert.ok(!('sourceEmailSubject' in imported))
})

test('Reported on changes only when the source read one and nobody typed a date, or on Reset', () => {
  const read = draft({ reportedAt: '2026-12-01' })
  const apply = (options) => extractedFormValues(read, {
    fromEmailImport: false, sourceInputMode: 'PDF', reportedAtManuallyChanged: false, ...options,
  })
  assert.deepEqual([apply({}).applyReportedOn, apply({}).values.reportedAt], [true, '2026-12-01'])
  const typed = apply({ reportedAtManuallyChanged: true })
  assert.equal(typed.applyReportedOn, false)
  assert.ok(!('reportedAt' in typed.values), 'the typed date stays')
  assert.equal(apply({ reportedAtManuallyChanged: true, forceReportedOn: true }).applyReportedOn, true)

  const noDate = extractedFormValues(draft({ reportedAt: '' }), {
    fromEmailImport: false, sourceInputMode: 'PDF', reportedAtManuallyChanged: false, forceReportedOn: true,
  })
  assert.equal(noDate.applyReportedOn, false)
  assert.ok(!('reportedAt' in noDate.values))
})

test('Undo reset restores the form as it was, untouched by later edits', () => {
  const current = {
    contactName: 'Ana',
    requestedWorkItems: [{ id: 'a', description: 'Door' }],
    additionalContacts: [{ name: 'Luis' }],
  }
  const snapshot = formValuesSnapshot(current)
  current.requestedWorkItems[0].description = 'Changed'
  current.additionalContacts[0].name = 'Changed'
  assert.deepEqual(snapshot, {
    contactName: 'Ana',
    requestedWorkItems: [{ id: 'a', description: 'Door' }],
    additionalContacts: [{ name: 'Luis' }],
  })
})

const form = (values = {}) => ({
  priority: 'MEDIUM', reportedAt: '2026-12-15', internalNotes: '', contactPhoneCountry: 'US',
  requestedWorkItems: [{ id: 'empty', description: '' }], additionalContacts: [], ...values,
})

test('a fill that replaces something typed is noticed; filling an empty form is not (15 Dec 2026)', () => {
  const read = form({ contactName: 'Ana Ruiz', estimatedDurationMinutes: 60, reportedAt: '2026-12-01',
    requestedWorkItems: [{ id: 'pdf', description: 'Fix door' }] })
  assert.equal(losesTypedValues(form(), read), false, 'a new form has only its defaults')
  assert.equal(losesTypedValues(form({ contactName: 'Typed By Hand' }), read), true)
  assert.equal(losesTypedValues(form({ address: '12 Typed St' }), read), true, 'emptied by the source')
  assert.equal(losesTypedValues(form({ contactName: ' Ana Ruiz ', estimatedDurationMinutes: '60' }), read), false)
  assert.equal(losesTypedValues(form({ requestedWorkItems: [{ id: 'a', description: 'Closet door' }] }), read), true)
  assert.equal(losesTypedValues(form({ requestedWorkItems: [{ id: 'a', description: 'Fix door' }] }), read), false,
    'the same work with another id')
  assert.equal(losesTypedValues(form({ requestedWorkItems: [{ id: 'a', description: 'Fix door', chargeable: true }] }), read), true)
  assert.equal(losesTypedValues(form({ additionalContacts: [{ name: 'Luis', phone: '', email: '' }] }), read), true)
  assert.equal(losesTypedValues(form({ internalNotes: 'Gate code', priority: 'HIGH' }),
    { ...read, internalNotes: 'Gate code', priority: 'HIGH' }), false, 'a source never touches them')
})

test('Restore typed values brings back only what a source fills, and keeps a date typed since (15 Dec 2026)', () => {
  const typed = form({ contactName: 'Typed By Hand', sourceEmailFrom: 'me@example.com', internalNotes: 'Old note' })
  const values = typedFormValues(typed, { fromEmailImport: false, reportedAtManuallyChanged: false })
  assert.equal(values.contactName, 'Typed By Hand')
  assert.equal(values.sourceEmailFrom, 'me@example.com')
  assert.equal(values.reportedAt, '2026-12-15')
  for (const field of ['internalNotes', 'priority', 'requestedWorkItems']) assert.ok(!(field in values), field)
  assert.ok(!('reportedAt' in typedFormValues(typed, { fromEmailImport: false, reportedAtManuallyChanged: true })))
  assert.ok(!('sourceEmailFrom' in typedFormValues(typed, { fromEmailImport: true, reportedAtManuallyChanged: false })))

  // Every field an extraction sets is brought back, so none keeps the value of the source.
  const filled = extractedFormValues(draft({ reportedAt: '2026-12-01' }), {
    fromEmailImport: false, sourceInputMode: 'PDF', reportedAtManuallyChanged: false,
  }).values
  assert.deepEqual(Object.keys(filled).filter((field) => !(field in values)), [])
})

test('one valid PDF is taken; anything else says why', () => {
  const pdf = { name: 'Order 2603.pdf', type: 'application/pdf', size: 2048 }
  assert.deepEqual(pickSourcePdf([pdf]), { file: pdf })
  assert.deepEqual(pickSourcePdf([pdf, pdf]), { error: 'Drop one PDF file at a time.' })
  assert.deepEqual(pickSourcePdf(null), { error: 'Drop one PDF file at a time.' })
  assert.deepEqual(pickSourcePdf([{ name: 'photo.jpg', type: 'image/jpeg', size: 10 }]),
    { error: 'Only PDF files are allowed.' })
  assert.deepEqual(pickSourcePdf([{ ...pdf, size: 11 * 1024 * 1024 }]), { error: 'The PDF must be 10 MB or smaller.' })
})

test('pasted email text must have content and fit the limit', () => {
  assert.equal(emailTextProblem('   '), 'Paste the email text to analyze.')
  assert.equal(emailTextProblem('x'.repeat(50_001)), 'The email text must be 50,000 characters or fewer.')
  assert.equal(emailTextProblem(' Please fix the door. '), '')
})

test('the extraction summary counts contacts, loaded items and review notes', () => {
  const extraction = { structuredData: { contacts: [{}] } }
  assert.equal(extractionSummaryText(extraction, { relevantServiceItemCount: 3, reviewNotes: ['a', 'b'] }),
    'Structured data ready · 1 contact · 3 applicable service items loaded · 2 review notes')
  assert.equal(extractionSummaryText({ structuredData: { contacts: [] } }, { relevantServiceItemCount: 1, reviewNotes: ['a'] }),
    'Structured data ready · 0 contacts · 1 applicable service item loaded · 1 review note')
  assert.equal(extractionSummaryText(extraction, null),
    'Structured data ready · 1 contact · 0 applicable service items loaded · 0 review notes')
})
