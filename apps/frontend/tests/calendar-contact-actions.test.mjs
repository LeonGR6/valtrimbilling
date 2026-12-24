import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createEmptyProductionDraft,
  createProductionCalendarEvents,
} from '../src/features/calendar/data/calendarEvents.js'
import {
  buildEmailUrl,
  buildSmsUrl,
  createEventContactMessage,
  createEventContactSubject,
  createTemplateContactMessage,
  formatContactDate,
  getContactEventLabel,
  getContactWorkLabel,
  getEventContacts,
  normalizeSmsPhone,
} from '../src/features/calendar/utils/calendarContactActions.js'
import { getPhasePatch } from '../src/features/calendar/components/calendarSchedulerUtils.js'

const eventProps = {
  jobId: 7,
  jobCode: '1307',
  community: 'Andara',
  phase: 'Phase 2',
  building: 'Building 15',
  foreman: 'Old Supervisor Name',
  superintendent: 'Old Superintendent Name',
}

test('event contacts resolve the latest registered email and phone through the Job', () => {
  const contacts = getEventContacts(
    eventProps,
    [{ id: 7, supervisorId: 11, superintendentId: 21 }],
    [{ id: 11, name: 'Lauren Mitchell', email: 'lauren@example.com', phone: '+17145550162' }],
    [{ id: 21, name: 'Daniel Torres', email: 'daniel@example.com', phone: '+19515550184' }],
  )

  assert.equal(contacts.supervisor.name, 'Lauren Mitchell')
  assert.equal(contacts.supervisor.email, 'lauren@example.com')
  assert.equal(contacts.superintendent.name, 'Daniel Torres')
  assert.equal(contacts.superintendent.phone, '+19515550184')
})

test('calendar phase summaries use the contacts currently loaded from Supabase', () => {
  const patch = getPhasePatch(
    {
      id: 7,
      code: '1307',
      builder: 'KB Home',
      community: 'Andara',
      supervisorId: 11,
      superintendentId: 21,
    },
    { id: 3, name: '2', building: '15', lots: [{ lotNumber: 67 }] },
    [{ id: 11, name: 'Lauren Mitchell' }],
    [{ id: 21, name: 'Daniel Torres' }],
  )

  assert.equal(patch.foreman, 'Lauren Mitchell')
  assert.equal(patch.superintendent, 'Daniel Torres')
})

test('event contacts can fall back to a registered person with the saved event name', () => {
  const contacts = getEventContacts(
    { ...eventProps, jobId: 999 },
    [],
    [{ id: 11, name: 'Old Supervisor Name', email: 'supervisor@example.com', phone: '' }],
    [{ id: 21, name: 'Old Superintendent Name', email: 'jobsite@example.com', phone: '' }],
  )

  assert.equal(contacts.supervisor.email, 'supervisor@example.com')
  assert.equal(contacts.superintendent.email, 'jobsite@example.com')
})

test('email and SMS actions create encoded native composer links', () => {
  const message = createEventContactMessage(eventProps, 'DM', 'Lauren Mitchell')

  assert.match(message, /^Hello Lauren,/)
  assert.match(message, /Job #1307 · Andara · Phase 2 · Building 15 · DM event/)
  assert.equal(normalizeSmsPhone('+1 (714) 555-0162'), '+17145550162')
  assert.equal(normalizeSmsPhone('+52 55 1234 5678'), '+525512345678')
  assert.equal(
    buildEmailUrl('lauren@example.com', 'Job #1307 · DM', message),
    `mailto:lauren@example.com?subject=${encodeURIComponent('Job #1307 · DM')}&body=${encodeURIComponent(message)}`,
  )
  assert.equal(
    buildSmsUrl('(714) 555-0162', message),
    `sms:+17145550162?body=${encodeURIComponent(message)}`,
  )
})

test('contact messages write the event name in full', () => {
  const label = (activityType, variant = 'base') => getContactEventLabel({ activityType, variant })

  assert.equal(label('EXT'), 'Exterior Frames')
  assert.equal(label('DM'), 'Doors & Molding Drop')
  assert.equal(label('DM', 'division'), 'Doors & Molding Drop')
  assert.equal(label('HW'), 'Hardware')
  assert.equal(label('HW', 'division'), 'Hardware')
  assert.equal(label('SHUTTER'), 'Shutter')
})

test('contact messages give each extra event its own name', () => {
  const label = (activityType, variant) => getContactEventLabel({ activityType, variant })

  assert.equal(label('EXT', 'install-only'), 'Exterior Frames Install Only')
  assert.equal(label('DM', 'install-only'), 'Doors & Molding Install Only')
  assert.equal(label('DM', 'baseboard-install'), 'Baseboard Install')
  assert.equal(label('HW', 'lock-up'), 'Lock Up')
  assert.equal(label('HW', 'weatherstripping'), 'Weatherstripping')
})

test('contact messages name only the Lots of the event that was opened', () => {
  const part = (id, lotStart, lotEnd, date) => ({
    id, lotStart, lotEnd, date, dateOwner: 'SUPERVISOR', note: '', history: [],
  })
  const events = createProductionCalendarEvents({
    ...createEmptyProductionDraft('2026-12-01'),
    ...eventProps,
    lotStart: 5,
    lotEnd: 13,
    lotNumbers: ['5', '6', '7', '9', '12', '12.1', '13'],
    dmSplitPhase: true,
    dmSplitParts: [part('a', 5, 9, '2026-12-10'), part('b', 12, 13, '2026-12-17')],
    dmBaseboardInstall: true,
    dmBaseboardInstallDate: '2026-12-20',
    hwSplitPhase: true,
    hwSplitParts: [part('c', 5, 5, '2027-01-10'), part('d', 6, 13, '2027-01-17')],
    hwLockUp: true,
    hwLockUpDate: '2027-01-20',
  }, 'production-contact', 1)
  const contextsOf = (activityType) => events
    .map((event) => event.extendedProps)
    .filter((props) => props.activityType === activityType)
    .map((props) => createEventContactMessage(props, getContactEventLabel(props), 'Lauren')
      .split('Building 15 · ')[1].trim())

  assert.deepEqual(contextsOf('EXT'), ['Lots 5–7, 9, 12, 12.1, 13 · Exterior Frames event:'])
  assert.deepEqual(contextsOf('DM'), [
    'Lots 5–7, 9 · Doors & Molding Drop event:',
    'Lots 12, 12.1, 13 · Doors & Molding Drop event:',
    'Lots 5–7, 9, 12, 12.1, 13 · Baseboard Install event:',
  ])
  assert.deepEqual(contextsOf('HW'), [
    'Lot 5 · Hardware event:',
    'Lots 6–7, 9, 12, 12.1, 13 · Hardware event:',
    'Lots 5–7, 9, 12, 12.1, 13 · Lock Up event:',
  ])
})

test('the "&" of an event name does not cut the email body short', () => {
  const props = { ...eventProps, activityType: 'DM', variant: 'base' }
  const message = createEventContactMessage(props, getContactEventLabel(props), 'Lauren Mitchell')

  assert.match(message, /Building 15 · Doors & Molding Drop event:/)
  assert.equal(
    new URL(buildEmailUrl('lauren@example.com', 'Subject', message)).searchParams.get('body'),
    message,
  )
})

test('missing contact channels do not create unusable action URLs', () => {
  assert.equal(buildEmailUrl('', 'Subject', 'Body'), '')
  assert.equal(buildSmsUrl('', 'Body'), '')
})

test('an email written from an event goes with the Job\'s Scheduling contact in copy, unless that person writes it or gets it', async () => {
  const { buildEmailUrl: url, getEventContacts: contacts, schedulingCopy } = await import('../src/features/calendar/utils/calendarContactActions.js')
  const schedulingContact = { id: 9, name: 'Dana Ortiz', email: 'dana@example.com', phone: '' }
  const found = contacts({ jobId: 40 }, [{ id: 40, supervisorId: null, superintendentId: null, schedulingId: 9 }], [schedulingContact], [])
  assert.deepEqual(found.scheduling, {
    kind: 'SCHEDULING', role: 'Scheduling', name: 'Dana Ortiz', email: 'dana@example.com', phone: '', officePhone: '',
  })
  assert.equal(contacts({ jobId: 40 }, [{ id: 40 }], [schedulingContact], []).scheduling, null)

  assert.deepEqual(schedulingCopy(found.scheduling, { recipientEmail: 'super@kb.com', userEmail: 'jordan@valtriminc.com' }), found.scheduling)
  assert.equal(schedulingCopy(found.scheduling, { recipientEmail: 'super@kb.com', userEmail: 'DANA@example.com' }), null)
  assert.equal(schedulingCopy(found.scheduling, { recipientEmail: 'dana@example.com' }), null)
  assert.equal(schedulingCopy(null), null)

  assert.equal(
    url('super@kb.com', 'Job 1', 'Hi', { cc: 'dana@example.com' }),
    'mailto:super@kb.com?cc=dana%40example.com&subject=Job%201&body=Hi',
  )
  assert.equal(url('super@kb.com', 'Job 1', 'Hi'), 'mailto:super@kb.com?subject=Job%201&body=Hi')
})

test('the Friendly reminder and Final confirmation name the Phase, the Lots, the work and the date', () => {
  const props = {
    ...eventProps,
    building: '',
    phase: 'Phase 15',
    activityType: 'EXT',
    variant: 'base',
    lotStart: 106,
    lotEnd: 107,
    lotNumbers: ['106', '107'],
  }

  const reminder = createTemplateContactMessage('reminder', props, '2026-12-03', 'Daniel Torres')
  assert.equal(
    reminder.body,
    'Hello Daniel,\n\nThis is a friendly reminder to confirm that the exterior frame delivery for Phase 15 (Lots 106–107) is still on schedule for 12/3. If a new date is needed, please provide an updated schedule.\n',
  )
  assert.equal(reminder.subject, 'Friendly reminder: Andara Phase 15 (Lots 106–107) exterior frame delivery – 12/3')

  const final = createTemplateContactMessage('final', props, '2026-12-03', '')
  assert.equal(
    final.body,
    'Hello,\n\nThis is our final confirmation for the Phase 15 (Lots 106–107) exterior frame delivery scheduled for 12/3. Please confirm if we are good to proceed as scheduled.\n',
  )
  assert.equal(final.subject, 'Final confirmation: Andara Phase 15 (Lots 106–107) exterior frame delivery – 12/3')

  assert.equal(createTemplateContactMessage('blank', props, '2026-12-03', 'Daniel'), null)
  assert.equal(createEventContactSubject(props, 'Exterior Frames'), 'Valtrim Job #1307 · Exterior Frames')
})

test('ready-made messages keep the Building, a single Lot and the name of each work', () => {
  const props = { ...eventProps, activityType: 'DM', variant: 'base', lotStart: 12, lotEnd: 12, lotNumbers: ['12'] }
  const { body } = createTemplateContactMessage('final', props, '2027-01-05', 'Lauren')

  assert.match(body, /for the Phase 2, Building 15 \(Lot 12\) doors & molding drop scheduled for 1\/5\./)
  assert.equal(
    new URL(buildEmailUrl('lauren@example.com', 'Subject', body)).searchParams.get('body'),
    body,
  )

  const work = (activityType, variant = 'base') => getContactWorkLabel({ activityType, variant })
  assert.equal(work('HW'), 'hardware delivery')
  assert.equal(work('SHUTTER'), 'shutter delivery')
  assert.equal(work('EXT', 'install-only'), 'exterior frames install')
  assert.equal(work('DM', 'baseboard-install'), 'baseboard install')
  assert.equal(work('HW', 'lock-up'), 'lock up')
  assert.equal(formatContactDate('2026-12-03'), '12/3')
  assert.equal(formatContactDate(''), '')
})

test('a ready-made message without a date or Lots still reads well', () => {
  const props = { jobCode: '1307', community: '', phase: '', building: '', activityType: 'HW', variant: 'base', lotNumbers: [] }
  const { body, subject } = createTemplateContactMessage('reminder', props, '', '')

  assert.equal(
    body,
    'Hello,\n\nThis is a friendly reminder to confirm that the hardware delivery for Job #1307 is still on schedule. If a new date is needed, please provide an updated schedule.\n',
  )
  assert.equal(subject, 'Friendly reminder: Job #1307 hardware delivery')
})
