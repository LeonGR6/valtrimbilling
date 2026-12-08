import { getCustomerServiceClock } from './dates.js'
import { createRequestedWorkItem, requestToPrototypeFormValues } from './newRequestPrototype.js'

// Values the request window starts from and shows (M9 block 2, 7 Dec 2026).

export function formatPdfSize(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export const maxEmailTextCharacters = 50_000

export const reportedAtSourceLabels = {
  EMAIL_SENT: 'Original email date',
  ORDER_DATE: 'PDF Order Date',
  SCHEDULED_DATE: 'Source Scheduled Date',
  MANUAL: 'Manual or default date',
}

export function describedRequestedWorkItemCount(items) {
  return items.filter((item) => item.description.trim()).length
}

export function requestFormDefaults(request, now) {
  if (!request) {
    return {
      reportedAt: getCustomerServiceClock(now).date,
      priority: 'MEDIUM',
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
      requestedWorkItems: [createRequestedWorkItem()],
      estimatedDurationMinutes: '',
      crewSize: '',
      internalNotes: '',
      sourceEmailFrom: '',
      sourceEmailSubject: '',
    }
  }

  return requestToPrototypeFormValues(request)
}
