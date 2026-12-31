import { z } from 'zod'
import { getLotsLabel } from '../data/calendarEvents.js'
import { findSplitCoverageIssue } from '../utils/splitLotGroups.js'

const requiredText = (message, max = 100) => z
  .string()
  .trim()
  .min(1, message)
  .max(max, `Use ${max} characters or fewer.`)

const dateField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Select a valid date.')
// A Lot can carry a decimal (12 and 12.1 are different, related Lots), so the From and To of a
// division are numbers, not whole numbers.
// An empty box is not Lot 0: it reads as "no number", so the message says to enter one.
const lotField = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? Number.NaN : value),
  z
    .coerce.number({ invalid_type_error: 'Enter a lot number.' })
    .min(1, 'Lots must start at 1.'),
)
const dateOwnerValues = ['SUPERVISOR', 'JOBSITE_SUPERINTENDENT', 'TENTATIVE']
const isDateOwner = (value) => dateOwnerValues.includes(value)
const dateOwnerField = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() ? value : 'TENTATIVE'),
  z.string().refine(isDateOwner, 'Select a supported date type.'),
)
const dateNoteField = z.string().trim().max(100, 'Use 100 characters or fewer.').optional().default('')
const persistedIdField = z.preprocess(
  (value) => (value === '' || value == null ? null : value),
  z.coerce.number().int().positive().nullable(),
)

const dateHistoryEntrySchema = z.object({
  date: dateField,
  dateOwner: z.string().refine(isDateOwner, 'The previous date type is not supported.'),
  note: dateNoteField,
  changedAt: z.string().trim().min(1, 'The change date is required.'),
})

const dateHistoryField = z.array(dateHistoryEntrySchema).default([])

const splitPartSchema = z.object({
  id: z.string(),
  scheduleId: persistedIdField.optional().default(null),
  lotStart: lotField,
  lotEnd: lotField,
  // A division starts without a date: it has to be entered by hand.
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date of every division.'),
  dateOwner: dateOwnerField,
  note: dateNoteField,
  confirmed: z.boolean().default(false),
  history: dateHistoryField,
})

function validateSplitParts(value, context, enabledField, partsField) {
  if (!value[enabledField]) return

  const parts = value[partsField]
  if (parts.length < 2) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: [partsField],
      message: 'Add at least two lot groups for a split phase.',
    })
    return
  }

  // The Phase can hold separate groups of Lots (11–14 and 21–23), so the
  // divisions are checked against its real Lots and not against first–last.
  const found = findSplitCoverageIssue(parts, value.lotNumbers)
  if (!found) return

  const phaseLots = getLotsLabel(value.lotStart, value.lotEnd, value.lotNumbers)
  const messages = {
    'invalid-range': 'Every division needs its From lot to be lower than or equal to its To lot.',
    'empty-division': `Every division needs at least one Lot of the phase (${phaseLots}).`,
    'uneven-coverage': `Split groups must cover ${phaseLots} once, with no Lot left out or repeated.`,
  }
  // A problem of one division is reported on that division, so the form can point at it; a Lot
  // left out or repeated belongs to the divisions as a whole and is reported on the split.
  context.addIssue({
    code: z.ZodIssueCode.custom,
    path: found.index === null ? [partsField] : [partsField, found.index, 'lotStart'],
    message: messages[found.problem],
  })
}

export const productionActivitySchema = z.object({
  activityId: persistedIdField.optional().default(null),
  openedFrom: z.any().optional().default(null),
  calendarType: z.literal('PRODUCTION').default('PRODUCTION'),
  jobId: z.coerce.number().int().positive('Select a job.'),
  phaseId: z.coerce.number().int().positive('Select a phase.'),
  jobCode: requiredText('Select a job.', 40),
  builder: requiredText('The selected job needs a builder.'),
  community: requiredText('The selected job needs a community.'),
  phase: requiredText('Select a phase.', 40),
  // A Phase can have no Building.
  building: z.string().trim().max(40, 'Use 40 characters or fewer.').optional().default(''),
  lotStart: lotField,
  lotEnd: lotField,
  lotNumbers: z.array(requiredText('Every lot needs a number.', 40)).min(1, 'The selected phase has no lots.'),
  lotIds: z.array(z.coerce.number().int().positive()).min(1, 'The selected phase has no persisted lots.'),
  foreman: z.string().trim().max(100, 'Use 100 characters or fewer.').optional().default(''),
  superintendent: z.string().trim().max(100, 'Use 100 characters or fewer.').optional().default(''),
  notes: z.string().trim().max(500, 'Use 500 characters or fewer.').optional().default(''),
  extDate: dateField,
  extDateOwner: dateOwnerField,
  extDateNote: dateNoteField,
  extDateHistory: dateHistoryField,
  extScheduleId: persistedIdField.optional().default(null),
  extConfirmed: z.boolean().default(false),
  extOrderMaterial: z.boolean().default(false),
  extInstallOnly: z.boolean().default(false),
  extInstallDate: z.string().default(''),
  extInstallDateOwner: dateOwnerField,
  extInstallDateNote: dateNoteField,
  extInstallDateHistory: dateHistoryField,
  extInstallScheduleId: persistedIdField.optional().default(null),
  extInstallConfirmed: z.boolean().default(false),
  dmShutters: z.boolean().default(false),
  shutterDate: z.string().default(''),
  shutterDateOwner: dateOwnerField,
  shutterDateNote: dateNoteField,
  shutterDateHistory: dateHistoryField,
  shutterScheduleId: persistedIdField.optional().default(null),
  shutterConfirmed: z.boolean().default(false),
  dmDate: dateField,
  dmDateOwner: dateOwnerField,
  dmDateNote: dateNoteField,
  dmDateHistory: dateHistoryField,
  dmScheduleId: persistedIdField.optional().default(null),
  dmConfirmed: z.boolean().default(false),
  dmInstallOnly: z.boolean().default(false),
  dmInstallDate: z.string().default(''),
  dmInstallDateOwner: dateOwnerField,
  dmInstallDateNote: dateNoteField,
  dmInstallDateHistory: dateHistoryField,
  dmInstallScheduleId: persistedIdField.optional().default(null),
  dmInstallConfirmed: z.boolean().default(false),
  dmBaseboardInstall: z.boolean().default(false),
  dmBaseboardInstallDate: z.string().default(''),
  dmBaseboardInstallDateOwner: dateOwnerField,
  dmBaseboardInstallDateNote: dateNoteField,
  dmBaseboardInstallDateHistory: dateHistoryField,
  dmBaseboardInstallScheduleId: persistedIdField.optional().default(null),
  dmBaseboardInstallConfirmed: z.boolean().default(false),
  dmSplitPhase: z.boolean().default(false),
  dmSplitParts: z.array(splitPartSchema).default([]),
  hwDate: dateField,
  hwDateOwner: dateOwnerField,
  hwDateNote: dateNoteField,
  hwDateHistory: dateHistoryField,
  hwScheduleId: persistedIdField.optional().default(null),
  hwConfirmed: z.boolean().default(false),
  hwSplitPhase: z.boolean().default(false),
  hwSplitParts: z.array(splitPartSchema).default([]),
  hwLockUp: z.boolean().default(false),
  hwLockUpDate: z.string().default(''),
  hwLockUpDateOwner: dateOwnerField,
  hwLockUpDateNote: dateNoteField,
  hwLockUpDateHistory: dateHistoryField,
  hwLockUpScheduleId: persistedIdField.optional().default(null),
  hwLockUpConfirmed: z.boolean().default(false),
  hwWeatherstripping: z.boolean().default(false),
  hwWeatherstrippingDate: z.string().default(''),
  hwWeatherstrippingDateOwner: dateOwnerField,
  hwWeatherstrippingDateNote: dateNoteField,
  hwWeatherstrippingDateHistory: dateHistoryField,
  hwWeatherstrippingScheduleId: persistedIdField.optional().default(null),
  hwWeatherstrippingConfirmed: z.boolean().default(false),
}).superRefine((value, context) => {
  if (value.lotEnd < value.lotStart) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['lotEnd'],
      message: 'The selected phase has an invalid lot range.',
    })
  }

  if (value.lotIds.length !== value.lotNumbers.length
      || new Set(value.lotIds).size !== value.lotIds.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['lotIds'],
      message: 'Every selected Lot needs one unique persisted id.',
    })
  }

  if (value.extInstallOnly && !/^\d{4}-\d{2}-\d{2}$/.test(value.extInstallDate)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['extInstallDate'],
      message: 'Select the EXT install-only date.',
    })
  }

  if (value.extInstallOnly && !isDateOwner(value.extInstallDateOwner)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['extInstallDateOwner'],
      message: 'Select who owns the EXT install-only date.',
    })
  }

  if (value.dmShutters && !/^\d{4}-\d{2}-\d{2}$/.test(value.shutterDate)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['shutterDate'],
      message: 'Select the Shutter date.',
    })
  }

  if (value.dmInstallOnly && !/^\d{4}-\d{2}-\d{2}$/.test(value.dmInstallDate)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dmInstallDate'],
      message: 'Select the DM install-only date.',
    })
  }

  if (value.dmInstallOnly && !isDateOwner(value.dmInstallDateOwner)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dmInstallDateOwner'],
      message: 'Select who owns the DM install-only date.',
    })
  }

  if (value.dmBaseboardInstall && !/^\d{4}-\d{2}-\d{2}$/.test(value.dmBaseboardInstallDate)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dmBaseboardInstallDate'],
      message: 'Select the DM baseboard install date.',
    })
  }

  if (value.dmBaseboardInstall && !isDateOwner(value.dmBaseboardInstallDateOwner)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dmBaseboardInstallDateOwner'],
      message: 'Select who owns the DM baseboard install date.',
    })
  }

  if (value.hwLockUp && !/^\d{4}-\d{2}-\d{2}$/.test(value.hwLockUpDate)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['hwLockUpDate'],
      message: 'Select the Hardware lock-up date.',
    })
  }

  if (value.hwLockUp && !isDateOwner(value.hwLockUpDateOwner)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['hwLockUpDateOwner'],
      message: 'Select who owns the Hardware lock-up date.',
    })
  }

  if (value.hwWeatherstripping && !/^\d{4}-\d{2}-\d{2}$/.test(value.hwWeatherstrippingDate)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['hwWeatherstrippingDate'],
      message: 'Select the Hardware weatherstripping date.',
    })
  }

  if (value.hwWeatherstripping && !isDateOwner(value.hwWeatherstrippingDateOwner)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['hwWeatherstrippingDateOwner'],
      message: 'Select who owns the Hardware weatherstripping date.',
    })
  }

  validateSplitParts(value, context, 'dmSplitPhase', 'dmSplitParts')
  validateSplitParts(value, context, 'hwSplitPhase', 'hwSplitParts')
})

// Keep the original export name while the calendar moves from one event per
// form to a grouped Production activity.
export const calendarEventSchema = productionActivitySchema
