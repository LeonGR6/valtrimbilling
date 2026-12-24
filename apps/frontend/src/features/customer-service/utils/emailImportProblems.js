import { formatLongCaliforniaDateTime } from './dates.js'

const reasons = {
  ATTACHMENT_FORMAT: 'Unsupported attachment format',
  ATTACHMENT_COUNT: 'Too many attachments',
  ATTACHMENT_SIZE: 'Invalid file size',
  ATTACHMENT_TOTAL_SIZE: 'Attachments exceed the total size limit',
  ATTACHMENT_METADATA: 'Invalid attachment metadata',
  ATTACHMENT_SIGNATURE: 'The file does not match its format',
  ANALYSIS_FAILED: 'A source could not be analyzed',
  EXTRACTION_FAILED: 'The information could not be extracted',
  ANALYSIS_INCOMPLETE: 'Required details are missing to create the request',
  WORKER_RETRIES_EXHAUSTED: 'Automatic retry attempts have been exhausted',
  WORKER_ERROR: 'Processing needs review',
  SOURCE_UNAVAILABLE: 'The source is unavailable for analysis',
  SOURCE_STORAGE_FAILED: 'The files of this email could not be saved',
  WORKER_CONTINUATION_REQUIRED: 'Analysis needs another run to finish',
  WORKER_TEMPORARY_FAILURE: 'Wait before continuing the retry',
  RECOVERY_PDF_PENDING: 'The request is saved; its PDF is incomplete',
}

// Finding 13 (22 Dec 2026): an email whose files could not be saved (UPLOADING) can be retried
// too. The server reads it from Outlook again and saves them.
export const filesNotSaved = (receipt) => receipt?.sourceStatus === 'UPLOADING'
export function canRetryEmailImport(receipt) {
  return Boolean(receipt?.updatedAt) && receipt?.requestId == null
    && receipt?.status === 'NEEDS_ATTENTION' && (receipt?.sourceStatus === 'AVAILABLE' || filesNotSaved(receipt))
}

export function emailImportProblemTitle(code) {
  return Object.hasOwn(reasons, code) ? reasons[code] : 'The import needs attention'
}

// M6 (7 Dec 2026): the worker keeps the real cause after the stored message, as
// "… Cause: 23514: new row violates check constraint". Only that part is shown, never the
// rest of the stored text; the database already cut it short and without file content.
export function emailImportProblemCause(message) {
  const text = typeof message === 'string' ? message : ''
  const at = text.lastIndexOf(' Cause: ')
  return at === -1 ? '' : text.slice(at + ' Cause: '.length).trim()
}

// M7 (7 Dec 2026): the files the import left out, kept in the retained email as
// skippedAttachments ({ name, reason }). Anything malformed is ignored.
export function skippedEmailAttachments(source) {
  const list = Array.isArray(source?.skippedAttachments) ? source.skippedAttachments : []
  return list.filter((file) => typeof file?.name === 'string' && file.name.trim() && typeof file?.reason === 'string')
    .map((file) => ({ name: file.name.trim(), reason: file.reason.trim() }))
}

// The logos and signatures inside the text (finding 6, 23 Dec 2026) are left out on purpose, so
// they are counted apart and never warned about. Same text as skippedAttachmentReasons.small.
const smallImageReason = 'small image inside the text, such as a logo'
export function splitSkippedAttachments(files) {
  const list = files ?? []
  return {
    files: list.filter((file) => file.reason !== smallImageReason),
    smallImages: list.filter((file) => file.reason === smallImageReason).length,
  }
}

// e.g. "2 files were skipped: logo.gif, banner.gif. Open the original email in Outlook to see them."
export function skippedAttachmentsWarning(skipped) {
  const { files } = splitSkippedAttachments(skipped)
  if (!files.length) return ''
  const names = files.map((file) => file.name).join(', ')
  return `${files.length} ${files.length === 1 ? 'file was' : 'files were'} skipped: ${names}. `
    + 'Open the original email in Outlook to see them.'
}

// What the request says (finding 14) about the photos it does not show, e.g. "2 photos could not be copied.
// Open the original email in Outlook to see them."
export function missingPhotosMessage(missing) {
  if (!missing) return ''
  return `${missing} ${missing === 1 ? 'photo' : 'photos'} could not be copied. `
    + `Open the original email in Outlook to see ${missing === 1 ? 'it' : 'them'}.`
}
export function waitingPhotosMessage(waiting) {
  if (!waiting) return ''
  return `${waiting} ${waiting === 1 ? 'photo is' : 'photos are'} still being copied from Outlook.`
}

export function formatEmailImportDate(value) {
  return formatLongCaliforniaDateTime(value) || 'Not available'
}
