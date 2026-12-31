import { getPrototypeServiceTask } from './newRequestPrototype.js'

// What a row of the request lists says (Requests and Proposal Workspace, 16 Dec 2026).

// The PDF button: an uploaded PDF, also one still pending, or one attached to the email. The import
// tells a PDF by its name too, so an email with only photos has none.
export function hasSourcePdf(request) {
  return request?.sourceDocument?.sourceType === 'PDF'
    || (request?.sourceEmail?.attachmentNames ?? []).some((name) => name.toLowerCase().endsWith('.pdf'))
}

// An imported description starts with its place ("Laundry Room — Laundry door out of shape"), so a
// shorter title would leave the problem out.
const workTitleCharacters = 70

function shortened(text) {
  if (text.length <= workTitleCharacters) return text
  const cut = text.slice(0, workTitleCharacters)
  const lastSpace = cut.lastIndexOf(' ')
  return `${cut.slice(0, lastSpace > 35 ? lastSpace : workTitleCharacters).replace(/[\s,;:.·—-]+$/, '')}…`
}

const described = (request) => {
  const items = (request.requestedWorkItems ?? []).map((item) => String(item.description ?? '').trim()).filter(Boolean)
  if (items.length) return items
  const description = String(request.description || request.issue || '').trim()
  return description ? [description] : []
}

// The work asked for, not its task: "Front door sticks · +2 more". Every row used to say "General fix".
export function requestWorkTitle(request) {
  const [first, ...others] = described(request)
  if (!first) return 'Work not described'
  return [shortened(first.replace(/\s+/g, ' ')), others.length ? `+${others.length} more` : null].filter(Boolean).join(' · ')
}

// All of it, to read when the mouse stops on the title.
export const requestWorkFullText = (request) => described(request).join('\n')

// "General fix · Adjustment · 3 items · 60 min · 1 person".
export function requestWorkDetails(request, { withKind = true } = {}) {
  const itemCount = request.requestedWorkItems?.length ?? 0
  return [
    getPrototypeServiceTask(request.serviceTask)?.label,
    withKind ? request.serviceKind : null,
    itemCount > 0 ? `${itemCount} ${itemCount === 1 ? 'item' : 'items'}` : null,
    request.estimatedDurationMinutes ? `${request.estimatedDurationMinutes} min` : null,
    request.crewSize ? `${request.crewSize} ${request.crewSize === 1 ? 'person' : 'people'}` : null,
  ].filter(Boolean).join(' · ')
}
