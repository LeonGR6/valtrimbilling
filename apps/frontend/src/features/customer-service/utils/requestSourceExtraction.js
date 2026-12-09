import { validatePrototypeSourcePdf } from './newRequestPrototype.js'
import { maxEmailTextCharacters } from './requestFormValues.js'

// The source of a new request and the form fields its extraction fills (M9 block 3, 8 Dec 2026).

// The fields an extraction owns: what it did not read is emptied, so the values of an earlier
// source never stay behind.
const extractedFieldDefaults = {
  builderName: '',
  jobId: '',
  community: '',
  lotNumber: '',
  address: '',
  coordinates: '',
  contactName: '',
  contactPhoneCountry: 'US',
  contactPhone: '',
  contactEmail: '',
  additionalContacts: [],
  additionalContactName: '',
  additionalContactPhoneCountry: 'US',
  additionalContactPhone: '',
  additionalContactEmail: '',
  serviceKind: '',
  workType: '',
  serviceTask: '',
  estimatedDurationMinutes: '',
  crewSize: '',
}

// The values to set from a draft. An uploaded PDF also clears From and Subject; an email import
// keeps its own. Reported on changes only when the source read one and nobody typed a date,
// unless the coordinator asked to reset to the extracted data.
export function extractedFormValues(draft, {
  fromEmailImport, sourceInputMode, forceReportedOn = false, reportedAtManuallyChanged,
}) {
  const values = {
    ...extractedFieldDefaults,
    ...(!fromEmailImport && sourceInputMode === 'PDF'
      ? { sourceEmailFrom: '', sourceEmailSubject: '' }
      : {}),
    ...draft.values,
  }
  if (fromEmailImport) {
    delete values.sourceEmailFrom
    delete values.sourceEmailSubject
  }
  const applyReportedOn = Boolean(draft.values.reportedAt) && (forceReportedOn || !reportedAtManuallyChanged)
  if (!applyReportedOn) delete values.reportedAt
  return { values, applyReportedOn }
}

// The form as it was before Reset to extracted data, for Undo reset. Its lists are copied so
// later edits do not change it.
export function formValuesSnapshot(values) {
  return {
    ...values,
    requestedWorkItems: values.requestedWorkItems.map((item) => ({ ...item })),
    additionalContacts: values.additionalContacts.map((contact) => ({ ...contact })),
  }
}

// The one PDF dropped or chosen, or why it cannot be used.
export function pickSourcePdf(files) {
  const selectedFiles = [...(files ?? [])]
  if (selectedFiles.length !== 1) return { error: 'Drop one PDF file at a time.' }
  const [file] = selectedFiles
  const error = validatePrototypeSourcePdf(file)
  return error ? { error } : { file }
}

export function emailTextProblem(text) {
  if (!text.trim()) return 'Paste the email text to analyze.'
  if (text.length > maxEmailTextCharacters) return 'The email text must be 50,000 characters or fewer.'
  return ''
}

const count = (value, one, many) => `${value} ${value === 1 ? one : many}`

// e.g. "Structured data ready · 1 contact · 3 applicable service items loaded · 0 review notes"
export function extractionSummaryText(extraction, review) {
  const items = review?.relevantServiceItemCount ?? 0
  const notes = review?.reviewNotes.length ?? 0
  return [
    `Structured data ready · ${count(extraction.structuredData.contacts.length, 'contact', 'contacts')}`,
    count(items, 'applicable service item loaded', 'applicable service items loaded'),
    count(notes, 'review note', 'review notes'),
  ].join(' · ')
}
