// `false`: EXT events are purple, and yellow only with Order Material. `true` makes every EXT
// event yellow. Google has its own switch with the same name in _shared/googleCalendarSync.ts:
// change both together.
export const EXT_ALWAYS_YELLOW = false

export const activityTypeOptions = [
  {
    value: 'EXT',
    label: 'EXT FRAMES',
    shortLabel: 'EXT',
    description: 'Exterior frames',
    tone: EXT_ALWAYS_YELLOW ? 'ext-order' : 'ext',
  },
  {
    value: 'SHUTTER',
    label: 'Shutter',
    shortLabel: 'SHUTTER',
    description: 'Shutter phase',
    tone: 'shutter',
  },
  {
    value: 'DM',
    label: 'DM',
    shortLabel: 'DM',
    description: 'Doors and Material',
    tone: 'dm',
  },
  {
    value: 'HW',
    label: 'Hardware',
    shortLabel: 'HW',
    description: 'Hardware phase',
    tone: 'hw',
  },
]

export const changeOrderType = {
  value: 'CHANGE_ORDER',
  label: 'Extra / CO',
  shortLabel: 'CO',
  description: 'Extra / Change Order event',
  tone: 'change-order',
}

// The events the Production Calendar can show: EXT, Shutter, DM, HW and the events of their own of an
// approved Extra / CO. Only the first four are made from a Production activity.
export const calendarTypeOptions = [...activityTypeOptions, changeOrderType]

export const activityTypeMap = Object.fromEntries(
  calendarTypeOptions.map((type) => [type.value, type]),
)

export const dateOwnerOptions = [
  { value: 'SUPERVISOR', label: 'Supervisor Date', shortLabel: 'Supervisor' },
  { value: 'JOBSITE_SUPERINTENDENT', label: 'Jobsite Superintendent Date', shortLabel: 'Superintendent' },
  { value: 'TENTATIVE', label: 'Tentative Date', shortLabel: 'Tentative' },
]

export const defaultDateOwner = 'TENTATIVE'

const dateOwnerMap = Object.fromEntries(
  dateOwnerOptions.map((option) => [option.value, option]),
)

export function getDateOwnerLabel(value, short = false) {
  const option = dateOwnerMap[value]
  if (!option) return 'Date owner pending'
  return short ? option.shortLabel : option.label
}

export function getFollowUpStatusMeta(followUp) {
  if (!followUp?.status) return null
  const rescheduledByJobsite = followUp.status === 'RESCHEDULED'
    && String(followUp.note ?? '').includes('Jobsite Superintendent')
  const values = {
    SCHEDULED: { label: 'Awaiting response', color: 'info', tone: 'scheduled' },
    CONFIRMED: { label: 'Confirmed', color: 'success', tone: 'confirmed' },
    RESCHEDULED: {
      label: rescheduledByJobsite ? 'Rescheduled by Jobsite' : 'Rescheduled',
      color: 'warning',
      tone: 'rescheduled',
    },
    RESCHEDULE_REQUESTED: { label: 'Date review pending', color: 'warning', tone: 'rescheduled' },
    NO_RESPONSE: { label: 'No response', color: 'error', tone: 'no-response' },
    ON_HOLD: { label: 'On hold', color: 'warning', tone: 'on-hold' },
    COMPLETED: { label: 'Completed', color: 'success', tone: 'confirmed' },
    CANCELLED: { label: 'Cancelled', color: 'default', tone: 'cancelled' },
  }
  return values[followUp.status] ?? {
    label: String(followUp.status).replaceAll('_', ' ').toLowerCase(),
    color: 'default',
    tone: 'cancelled',
  }
}

export function getActivityTone(activityType, orderMaterial = false, variant = null, dateOwner = null) {
  // The Baseboard install is a DM event with a color of its own.
  if (variant === 'baseboard-install') return 'baseboard'
  // A DM whose date is still Tentative is orange until someone owns the date.
  if (activityType === 'DM' && dateOwner === 'TENTATIVE') return 'dm-tentative'
  if (activityType === 'EXT' && orderMaterial) return 'ext-order'
  return activityTypeMap[activityType]?.tone ?? 'ext'
}

export function getLotsLabel(lotStart, lotEnd, lotNumbers = []) {
  const normalizedLots = [...new Set(lotNumbers
    .map((lot) => Number(lot))
    .filter(Number.isFinite))]
    .sort((a, b) => a - b)

  if (normalizedLots.length) {
    const ranges = []
    let rangeStart = normalizedLots[0]
    let rangeEnd = normalizedLots[0]

    normalizedLots.slice(1).forEach((lot) => {
      // Only whole Lots run together ("5–7"). A Lot such as 12.1 stands on its own, so 12, 12.1
      // and 13 read as three Lots and not as "12–13".
      if (Number.isInteger(lot) && Number.isInteger(rangeEnd) && lot === rangeEnd + 1) {
        rangeEnd = lot
        return
      }

      ranges.push(rangeStart === rangeEnd ? `${rangeStart}` : `${rangeStart}–${rangeEnd}`)
      rangeStart = lot
      rangeEnd = lot
    })
    ranges.push(rangeStart === rangeEnd ? `${rangeStart}` : `${rangeStart}–${rangeEnd}`)

    return normalizedLots.length === 1
      ? `Lot ${ranges[0]}`
      : `Lots ${ranges.join(', ')}`
  }

  return Number(lotStart) === Number(lotEnd)
    ? `Lot ${lotStart}`
    : `Lots ${lotStart}–${lotEnd}`
}

export function createEmptyProductionDraft(date = new Date().toISOString().split('T')[0]) {
  return {
    activityId: null,
    openedFrom: null,
    followUpStates: {},
    calendarType: 'PRODUCTION',
    jobId: '',
    phaseId: '',
    jobCode: '',
    builder: '',
    community: '',
    phase: '',
    building: '',
    lotStart: 1,
    lotEnd: 1,
    lotNumbers: [],
    lotIds: [],
    foreman: '',
    superintendent: '',
    notes: '',
    extDate: date,
    extDateOwner: '',
    extDateNote: '',
    extDateHistory: [],
    extScheduleId: null,
    extConfirmed: false,
    extOrderMaterial: false,
    extInstallOnly: false,
    extInstallDate: '',
    extInstallDateOwner: '',
    extInstallDateNote: '',
    extInstallDateHistory: [],
    extInstallScheduleId: null,
    extInstallConfirmed: false,
    dmShutters: false,
    shutterDate: '',
    shutterDateOwner: '',
    shutterDateNote: '',
    shutterDateHistory: [],
    shutterScheduleId: null,
    shutterConfirmed: false,
    dmDate: date,
    dmDateOwner: '',
    dmDateNote: '',
    dmDateHistory: [],
    dmScheduleId: null,
    dmConfirmed: false,
    dmInstallOnly: false,
    dmInstallDate: '',
    dmInstallDateOwner: '',
    dmInstallDateNote: '',
    dmInstallDateHistory: [],
    dmInstallScheduleId: null,
    dmInstallConfirmed: false,
    dmBaseboardInstall: false,
    dmBaseboardInstallDate: '',
    dmBaseboardInstallDateOwner: '',
    dmBaseboardInstallDateNote: '',
    dmBaseboardInstallDateHistory: [],
    dmBaseboardInstallScheduleId: null,
    dmBaseboardInstallConfirmed: false,
    dmSplitPhase: false,
    dmSplitParts: [],
    hwDate: date,
    hwDateOwner: '',
    hwDateNote: '',
    hwDateHistory: [],
    hwScheduleId: null,
    hwConfirmed: false,
    hwSplitPhase: false,
    hwSplitParts: [],
    hwLockUp: false,
    hwLockUpDate: '',
    hwLockUpDateOwner: '',
    hwLockUpDateNote: '',
    hwLockUpDateHistory: [],
    hwLockUpScheduleId: null,
    hwLockUpConfirmed: false,
    hwWeatherstripping: false,
    hwWeatherstrippingDate: '',
    hwWeatherstrippingDateOwner: '',
    hwWeatherstrippingDateNote: '',
    hwWeatherstrippingDateHistory: [],
    hwWeatherstrippingScheduleId: null,
    hwWeatherstrippingConfirmed: false,
  }
}

export const emptyCalendarDraft = createEmptyProductionDraft()

function buildProductionSchedule(values) {
  return {
    EXT: {
      id: values.extScheduleId,
      confirmed: values.extConfirmed,
      date: values.extDate,
      dateOwner: values.extDateOwner,
      note: values.extDateNote,
      history: values.extDateHistory,
      orderMaterial: values.extOrderMaterial,
      installOnly: values.extInstallOnly,
      installDate: values.extInstallDate,
      installDateOwner: values.extInstallDateOwner,
      installDateNote: values.extInstallDateNote,
      installDateHistory: values.extInstallDateHistory,
      installScheduleId: values.extInstallScheduleId,
      installConfirmed: values.extInstallConfirmed,
      splitPhase: false,
      splitParts: [],
    },
    SHUTTER: {
      id: values.shutterScheduleId,
      confirmed: values.shutterConfirmed,
      enabled: values.dmShutters,
      date: values.shutterDate,
      dateOwner: values.shutterDateOwner,
      note: values.shutterDateNote,
      history: values.shutterDateHistory,
      orderMaterial: false,
      installOnly: false,
      installDate: '',
      splitPhase: false,
      splitParts: [],
    },
    DM: {
      id: values.dmScheduleId,
      confirmed: values.dmConfirmed,
      date: values.dmDate,
      dateOwner: values.dmDateOwner,
      note: values.dmDateNote,
      history: values.dmDateHistory,
      orderMaterial: false,
      installOnly: values.dmInstallOnly,
      installDate: values.dmInstallDate,
      installDateOwner: values.dmInstallDateOwner,
      installDateNote: values.dmInstallDateNote,
      installDateHistory: values.dmInstallDateHistory,
      installScheduleId: values.dmInstallScheduleId,
      installConfirmed: values.dmInstallConfirmed,
      baseboardInstall: values.dmBaseboardInstall,
      baseboardInstallDate: values.dmBaseboardInstallDate,
      baseboardInstallDateOwner: values.dmBaseboardInstallDateOwner,
      baseboardInstallDateNote: values.dmBaseboardInstallDateNote,
      baseboardInstallDateHistory: values.dmBaseboardInstallDateHistory,
      baseboardInstallScheduleId: values.dmBaseboardInstallScheduleId,
      baseboardInstallConfirmed: values.dmBaseboardInstallConfirmed,
      splitPhase: values.dmSplitPhase,
      splitParts: values.dmSplitParts,
      shutters: values.dmShutters,
    },
    HW: {
      id: values.hwScheduleId,
      confirmed: values.hwConfirmed,
      date: values.hwDate,
      dateOwner: values.hwDateOwner,
      note: values.hwDateNote,
      history: values.hwDateHistory,
      orderMaterial: false,
      installOnly: false,
      installDate: '',
      splitPhase: values.hwSplitPhase,
      splitParts: values.hwSplitParts,
      lockUp: values.hwLockUp,
      lockUpDate: values.hwLockUpDate,
      lockUpDateOwner: values.hwLockUpDateOwner,
      lockUpDateNote: values.hwLockUpDateNote,
      lockUpDateHistory: values.hwLockUpDateHistory,
      lockUpScheduleId: values.hwLockUpScheduleId,
      lockUpConfirmed: values.hwLockUpConfirmed,
      weatherstripping: values.hwWeatherstripping,
      weatherstrippingDate: values.hwWeatherstrippingDate,
      weatherstrippingDateOwner: values.hwWeatherstrippingDateOwner,
      weatherstrippingDateNote: values.hwWeatherstrippingDateNote,
      weatherstrippingDateHistory: values.hwWeatherstrippingDateHistory,
      weatherstrippingScheduleId: values.hwWeatherstrippingScheduleId,
      weatherstrippingConfirmed: values.hwWeatherstrippingConfirmed,
    },
  }
}

const stageFieldMap = {
  EXT: {
    date: 'extDate',
    dateOwner: 'extDateOwner',
    note: 'extDateNote',
    history: 'extDateHistory',
    installOnly: 'extInstallOnly',
    installDate: 'extInstallDate',
    installDateOwner: 'extInstallDateOwner',
    installDateNote: 'extInstallDateNote',
    installDateHistory: 'extInstallDateHistory',
    splitPhase: null,
    splitParts: null,
  },
  SHUTTER: {
    date: 'shutterDate',
    dateOwner: 'shutterDateOwner',
    note: 'shutterDateNote',
    history: 'shutterDateHistory',
    installOnly: null,
    installDate: null,
    installDateOwner: null,
    installDateNote: null,
    installDateHistory: null,
    splitPhase: null,
    splitParts: null,
  },
  DM: {
    date: 'dmDate',
    dateOwner: 'dmDateOwner',
    note: 'dmDateNote',
    history: 'dmDateHistory',
    installOnly: 'dmInstallOnly',
    installDate: 'dmInstallDate',
    installDateOwner: 'dmInstallDateOwner',
    installDateNote: 'dmInstallDateNote',
    installDateHistory: 'dmInstallDateHistory',
    baseboardInstall: 'dmBaseboardInstall',
    baseboardInstallDate: 'dmBaseboardInstallDate',
    baseboardInstallDateOwner: 'dmBaseboardInstallDateOwner',
    baseboardInstallDateNote: 'dmBaseboardInstallDateNote',
    baseboardInstallDateHistory: 'dmBaseboardInstallDateHistory',
    splitPhase: 'dmSplitPhase',
    splitParts: 'dmSplitParts',
  },
  HW: {
    date: 'hwDate',
    dateOwner: 'hwDateOwner',
    note: 'hwDateNote',
    history: 'hwDateHistory',
    installOnly: null,
    installDate: null,
    installDateOwner: null,
    installDateNote: null,
    installDateHistory: null,
    lockUp: 'hwLockUp',
    lockUpDate: 'hwLockUpDate',
    lockUpDateOwner: 'hwLockUpDateOwner',
    lockUpDateNote: 'hwLockUpDateNote',
    lockUpDateHistory: 'hwLockUpDateHistory',
    weatherstripping: 'hwWeatherstripping',
    weatherstrippingDate: 'hwWeatherstrippingDate',
    weatherstrippingDateOwner: 'hwWeatherstrippingDateOwner',
    weatherstrippingDateNote: 'hwWeatherstrippingDateNote',
    weatherstrippingDateHistory: 'hwWeatherstrippingDateHistory',
    splitPhase: 'hwSplitPhase',
    splitParts: 'hwSplitParts',
  },
}

function normalizedDateOwner(value) {
  return value || defaultDateOwner
}

function appendPreviousDate(history, previous, current, changedAt) {
  const previousOwner = normalizedDateOwner(previous.dateOwner)
  const currentOwner = normalizedDateOwner(current.dateOwner)
  const changed = previous.date !== current.date || previousOwner !== currentOwner

  if (!changed) return [...(history ?? [])]

  return [
    ...(history ?? []),
    {
      date: previous.date,
      dateOwner: previousOwner,
      note: previous.note ?? '',
      changedAt,
    },
  ]
}

export function recordProductionDateHistory(values, previousEvent, changedAt = new Date().toISOString()) {
  const previousSchedule = previousEvent?.extendedProps?.productionSchedule
  if (!previousSchedule) return values

  const nextValues = { ...values }

  Object.entries(stageFieldMap).forEach(([activityType, fields]) => {
    const previousStage = previousSchedule[activityType]
    if (!previousStage) return
    if (activityType === 'SHUTTER' && !previousStage.enabled) return

    nextValues[fields.history] = appendPreviousDate(
      values[fields.history],
      {
        date: previousStage.date,
        dateOwner: previousStage.dateOwner,
        note: previousStage.note,
      },
      {
        date: values[fields.date],
        dateOwner: values[fields.dateOwner],
      },
      changedAt,
    )

    if (fields.installOnly && previousStage.installOnly && values[fields.installOnly]) {
      nextValues[fields.installDateHistory] = appendPreviousDate(
        values[fields.installDateHistory],
        {
          date: previousStage.installDate,
          dateOwner: previousStage.installDateOwner,
          note: previousStage.installDateNote,
        },
        {
          date: values[fields.installDate],
          dateOwner: values[fields.installDateOwner],
        },
        changedAt,
      )
    }

    if (fields.baseboardInstall && previousStage.baseboardInstall && values[fields.baseboardInstall]) {
      nextValues[fields.baseboardInstallDateHistory] = appendPreviousDate(
        values[fields.baseboardInstallDateHistory],
        {
          date: previousStage.baseboardInstallDate,
          dateOwner: previousStage.baseboardInstallDateOwner,
          note: previousStage.baseboardInstallDateNote,
        },
        {
          date: values[fields.baseboardInstallDate],
          dateOwner: values[fields.baseboardInstallDateOwner],
        },
        changedAt,
      )
    }

    if (fields.lockUp && previousStage.lockUp && values[fields.lockUp]) {
      nextValues[fields.lockUpDateHistory] = appendPreviousDate(
        values[fields.lockUpDateHistory],
        {
          date: previousStage.lockUpDate,
          dateOwner: previousStage.lockUpDateOwner,
          note: previousStage.lockUpDateNote,
        },
        {
          date: values[fields.lockUpDate],
          dateOwner: values[fields.lockUpDateOwner],
        },
        changedAt,
      )
    }

    if (fields.weatherstripping && previousStage.weatherstripping && values[fields.weatherstripping]) {
      nextValues[fields.weatherstrippingDateHistory] = appendPreviousDate(
        values[fields.weatherstrippingDateHistory],
        {
          date: previousStage.weatherstrippingDate,
          dateOwner: previousStage.weatherstrippingDateOwner,
          note: previousStage.weatherstrippingDateNote,
        },
        {
          date: values[fields.weatherstrippingDate],
          dateOwner: values[fields.weatherstrippingDateOwner],
        },
        changedAt,
      )
    }

    if (fields.splitPhase && previousStage.splitPhase && values[fields.splitPhase]) {
      const previousParts = new Map((previousStage.splitParts ?? []).map((part) => [part.id, part]))
      nextValues[fields.splitParts] = values[fields.splitParts].map((part) => {
        const previousPart = previousParts.get(part.id)
        if (!previousPart) return part

        return {
          ...part,
          history: appendPreviousDate(
            part.history,
            previousPart,
            part,
            changedAt,
          ),
        }
      })
    }
  })

  return nextValues
}

export function createProductionCalendarEvents(values, groupId, stamp = Date.now()) {
  const productionSchedule = buildProductionSchedule(values)
  const commonProps = {
    calendarType: 'PRODUCTION',
    activityId: values.activityId ?? null,
    openedFrom: values.openedFrom ?? null,
    groupId,
    jobId: values.jobId,
    phaseId: values.phaseId,
    jobCode: values.jobCode,
    builder: values.builder,
    community: values.community,
    phase: values.phase,
    building: values.building,
    lotStart: values.lotStart,
    lotEnd: values.lotEnd,
    lotNumbers: values.lotNumbers,
    lotIds: values.lotIds ?? [],
    phaseLotNumbers: values.lotNumbers,
    foreman: values.foreman,
    superintendent: values.superintendent,
    notes: values.notes,
    productionSchedule,
    followUpStates: values.followUpStates ?? {},
  }

  return activityTypeOptions.flatMap((type) => {
    const stage = productionSchedule[type.value]
    if (type.value === 'SHUTTER' && !stage.enabled) return []

    const schedules = stage.splitPhase
      ? stage.splitParts
      : [{
        lotStart: values.lotStart,
        lotEnd: values.lotEnd,
        date: stage.date,
        dateOwner: stage.dateOwner,
        note: stage.note,
        history: stage.history,
        confirmed: stage.confirmed,
      }]
    const stageEvents = schedules.map((schedule, index) => {
      const scheduleId = schedule.scheduleId ?? schedule.id ?? stage.id ?? null
      const scheduleLotNumbers = values.lotNumbers.filter((lot) => (
        Number(lot) >= Number(schedule.lotStart) && Number(lot) <= Number(schedule.lotEnd)
      ))

      return {
        id: scheduleId
          ? `production-schedule-${scheduleId}`
          : `${groupId}-${type.value.toLowerCase()}-${stamp}-${index}`,
        groupId,
        title: `${type.label} • ${getLotsLabel(schedule.lotStart, schedule.lotEnd, scheduleLotNumbers)}`,
        start: schedule.date,
        allDay: true,
        extendedProps: {
          ...commonProps,
          activityType: type.value,
          scheduleId,
          followUp: values.followUpStates?.[String(scheduleId)] ?? null,
          dateOwner: schedule.dateOwner ?? stage.dateOwner,
          dateNote: schedule.note ?? stage.note ?? '',
          dateHistory: schedule.history ?? stage.history ?? [],
          confirmed: Boolean(schedule.confirmed),
          lotStart: schedule.lotStart,
          lotEnd: schedule.lotEnd,
          lotNumbers: scheduleLotNumbers,
          orderMaterial: Boolean(stage.orderMaterial),
          installOnly: Boolean(stage.installOnly),
          installDate: stage.installDate ?? '',
          baseboardInstall: Boolean(stage.baseboardInstall),
          baseboardInstallDate: stage.baseboardInstallDate ?? '',
          splitPhase: Boolean(stage.splitPhase),
          splitParts: stage.splitParts ?? [],
          lockUp: Boolean(stage.lockUp),
          lockUpDate: stage.lockUpDate ?? '',
          weatherstripping: Boolean(stage.weatherstripping),
          weatherstrippingDate: stage.weatherstrippingDate ?? '',
          variant: stage.splitPhase ? 'division' : 'base',
        },
      }
    })

    if (stage.installOnly) {
      stageEvents.push({
        id: stage.installScheduleId
          ? `production-schedule-${stage.installScheduleId}`
          : `${groupId}-${type.value.toLowerCase()}-install-${stamp}`,
        groupId,
        title: `${type.label} INSTALL ONLY • ${getLotsLabel(values.lotStart, values.lotEnd, values.lotNumbers)}`,
        start: stage.installDate,
        allDay: true,
        extendedProps: {
          ...commonProps,
          activityType: type.value,
          scheduleId: stage.installScheduleId ?? null,
          followUp: values.followUpStates?.[String(stage.installScheduleId)] ?? null,
          dateOwner: stage.installDateOwner,
          dateNote: stage.installDateNote ?? '',
          dateHistory: stage.installDateHistory ?? [],
          confirmed: Boolean(stage.installConfirmed),
          lotStart: values.lotStart,
          lotEnd: values.lotEnd,
          lotNumbers: values.lotNumbers,
          orderMaterial: Boolean(stage.orderMaterial),
          installOnly: true,
          installDate: stage.installDate,
          splitPhase: Boolean(stage.splitPhase),
          splitParts: stage.splitParts ?? [],
          lockUp: Boolean(stage.lockUp),
          variant: 'install-only',
        },
      })
    }

    if (type.value === 'DM' && stage.baseboardInstall) {
      stageEvents.push({
        id: stage.baseboardInstallScheduleId
          ? `production-schedule-${stage.baseboardInstallScheduleId}`
          : `${groupId}-${type.value.toLowerCase()}-baseboard-install-${stamp}`,
        groupId,
        title: `${type.label} BASEBOARD INSTALL • ${getLotsLabel(values.lotStart, values.lotEnd, values.lotNumbers)}`,
        start: stage.baseboardInstallDate,
        allDay: true,
        extendedProps: {
          ...commonProps,
          activityType: type.value,
          scheduleId: stage.baseboardInstallScheduleId ?? null,
          followUp: values.followUpStates?.[String(stage.baseboardInstallScheduleId)] ?? null,
          dateOwner: stage.baseboardInstallDateOwner,
          dateNote: stage.baseboardInstallDateNote ?? '',
          dateHistory: stage.baseboardInstallDateHistory ?? [],
          confirmed: Boolean(stage.baseboardInstallConfirmed),
          lotStart: values.lotStart,
          lotEnd: values.lotEnd,
          lotNumbers: values.lotNumbers,
          orderMaterial: false,
          installOnly: false,
          installDate: '',
          baseboardInstall: true,
          baseboardInstallDate: stage.baseboardInstallDate,
          splitPhase: Boolean(stage.splitPhase),
          splitParts: stage.splitParts ?? [],
          lockUp: false,
          variant: 'baseboard-install',
        },
      })
    }

    if (type.value === 'HW' && stage.lockUp) {
      stageEvents.push({
        id: stage.lockUpScheduleId
          ? `production-schedule-${stage.lockUpScheduleId}`
          : `${groupId}-${type.value.toLowerCase()}-lock-up-${stamp}`,
        groupId,
        title: `${type.label} LOCK UP • ${getLotsLabel(values.lotStart, values.lotEnd, values.lotNumbers)}`,
        start: stage.lockUpDate,
        allDay: true,
        extendedProps: {
          ...commonProps,
          activityType: type.value,
          scheduleId: stage.lockUpScheduleId ?? null,
          followUp: values.followUpStates?.[String(stage.lockUpScheduleId)] ?? null,
          dateOwner: stage.lockUpDateOwner,
          dateNote: stage.lockUpDateNote ?? '',
          dateHistory: stage.lockUpDateHistory ?? [],
          confirmed: Boolean(stage.lockUpConfirmed),
          lotStart: values.lotStart,
          lotEnd: values.lotEnd,
          lotNumbers: values.lotNumbers,
          orderMaterial: false,
          installOnly: false,
          installDate: '',
          splitPhase: Boolean(stage.splitPhase),
          splitParts: stage.splitParts ?? [],
          lockUp: true,
          lockUpDate: stage.lockUpDate,
          variant: 'lock-up',
        },
      })
    }

    if (type.value === 'HW' && stage.weatherstripping) {
      stageEvents.push({
        id: stage.weatherstrippingScheduleId
          ? `production-schedule-${stage.weatherstrippingScheduleId}`
          : `${groupId}-${type.value.toLowerCase()}-weatherstripping-${stamp}`,
        groupId,
        title: `${type.label} WEATHERSTRIPPING • ${getLotsLabel(values.lotStart, values.lotEnd, values.lotNumbers)}`,
        start: stage.weatherstrippingDate,
        allDay: true,
        extendedProps: {
          ...commonProps,
          activityType: type.value,
          scheduleId: stage.weatherstrippingScheduleId ?? null,
          followUp: values.followUpStates?.[String(stage.weatherstrippingScheduleId)] ?? null,
          dateOwner: stage.weatherstrippingDateOwner,
          dateNote: stage.weatherstrippingDateNote ?? '',
          dateHistory: stage.weatherstrippingDateHistory ?? [],
          confirmed: Boolean(stage.weatherstrippingConfirmed),
          lotStart: values.lotStart,
          lotEnd: values.lotEnd,
          lotNumbers: values.lotNumbers,
          orderMaterial: false,
          installOnly: false,
          installDate: '',
          splitPhase: Boolean(stage.splitPhase),
          splitParts: stage.splitParts ?? [],
          lockUp: false,
          weatherstripping: true,
          weatherstrippingDate: stage.weatherstrippingDate,
          variant: 'weatherstripping',
        },
      })
    }

    return stageEvents
  })
}

export function createDraftFromProductionEvent(event) {
  const props = event.extendedProps
  const schedule = props.productionSchedule
  const shutterSchedule = schedule.SHUTTER ?? {}
  const phaseLotNumbers = props.phaseLotNumbers ?? props.lotNumbers ?? []

  return {
    ...createEmptyProductionDraft(schedule.EXT.date),
    activityId: props.activityId ?? null,
    openedFrom: props.openedFrom ?? null,
    followUpStates: props.followUpStates ?? {},
    jobId: props.jobId,
    phaseId: props.phaseId,
    jobCode: props.jobCode,
    builder: props.builder,
    community: props.community,
    phase: props.phase,
    building: props.building,
    lotStart: phaseLotNumbers[0] ?? props.lotStart,
    lotEnd: phaseLotNumbers.at(-1) ?? props.lotEnd,
    lotNumbers: phaseLotNumbers,
    lotIds: props.lotIds ?? [],
    foreman: props.foreman ?? '',
    superintendent: props.superintendent ?? '',
    notes: props.notes ?? '',
    extDate: schedule.EXT.date,
    extDateOwner: schedule.EXT.dateOwner ?? '',
    extDateNote: schedule.EXT.note ?? '',
    extDateHistory: (schedule.EXT.history ?? []).map((entry) => ({ ...entry })),
    extScheduleId: schedule.EXT.id ?? null,
    extConfirmed: Boolean(schedule.EXT.confirmed),
    extOrderMaterial: Boolean(schedule.EXT.orderMaterial),
    extInstallOnly: Boolean(schedule.EXT.installOnly),
    extInstallDate: schedule.EXT.installDate ?? '',
    extInstallDateOwner: schedule.EXT.installDateOwner ?? '',
    extInstallDateNote: schedule.EXT.installDateNote ?? '',
    extInstallDateHistory: (schedule.EXT.installDateHistory ?? []).map((entry) => ({ ...entry })),
    extInstallScheduleId: schedule.EXT.installScheduleId ?? null,
    extInstallConfirmed: Boolean(schedule.EXT.installConfirmed),
    dmShutters: Boolean(schedule.DM.shutters ?? shutterSchedule.enabled),
    shutterDate: shutterSchedule.date ?? '',
    shutterDateOwner: shutterSchedule.dateOwner ?? '',
    shutterDateNote: shutterSchedule.note ?? '',
    shutterDateHistory: (shutterSchedule.history ?? []).map((entry) => ({ ...entry })),
    shutterScheduleId: shutterSchedule.id ?? null,
    shutterConfirmed: Boolean(shutterSchedule.confirmed),
    dmDate: schedule.DM.date,
    dmDateOwner: schedule.DM.dateOwner ?? '',
    dmDateNote: schedule.DM.note ?? '',
    dmDateHistory: (schedule.DM.history ?? []).map((entry) => ({ ...entry })),
    dmScheduleId: schedule.DM.id ?? null,
    dmConfirmed: Boolean(schedule.DM.confirmed),
    dmInstallOnly: Boolean(schedule.DM.installOnly),
    dmInstallDate: schedule.DM.installDate ?? '',
    dmInstallDateOwner: schedule.DM.installDateOwner ?? '',
    dmInstallDateNote: schedule.DM.installDateNote ?? '',
    dmInstallDateHistory: (schedule.DM.installDateHistory ?? []).map((entry) => ({ ...entry })),
    dmInstallScheduleId: schedule.DM.installScheduleId ?? null,
    dmInstallConfirmed: Boolean(schedule.DM.installConfirmed),
    dmBaseboardInstall: Boolean(schedule.DM.baseboardInstall),
    dmBaseboardInstallDate: schedule.DM.baseboardInstallDate ?? '',
    dmBaseboardInstallDateOwner: schedule.DM.baseboardInstallDateOwner ?? '',
    dmBaseboardInstallDateNote: schedule.DM.baseboardInstallDateNote ?? '',
    dmBaseboardInstallDateHistory: (schedule.DM.baseboardInstallDateHistory ?? []).map((entry) => ({ ...entry })),
    dmBaseboardInstallScheduleId: schedule.DM.baseboardInstallScheduleId ?? null,
    dmBaseboardInstallConfirmed: Boolean(schedule.DM.baseboardInstallConfirmed),
    dmSplitPhase: Boolean(schedule.DM.splitPhase),
    dmSplitParts: (schedule.DM.splitParts ?? []).map((part) => ({
      ...part,
      history: (part.history ?? []).map((entry) => ({ ...entry })),
    })),
    hwDate: schedule.HW.date,
    hwDateOwner: schedule.HW.dateOwner ?? '',
    hwDateNote: schedule.HW.note ?? '',
    hwDateHistory: (schedule.HW.history ?? []).map((entry) => ({ ...entry })),
    hwScheduleId: schedule.HW.id ?? null,
    hwConfirmed: Boolean(schedule.HW.confirmed),
    hwSplitPhase: Boolean(schedule.HW.splitPhase),
    hwSplitParts: (schedule.HW.splitParts ?? []).map((part) => ({
      ...part,
      history: (part.history ?? []).map((entry) => ({ ...entry })),
    })),
    hwLockUp: Boolean(schedule.HW.lockUp),
    hwLockUpDate: schedule.HW.lockUpDate ?? '',
    hwLockUpDateOwner: schedule.HW.lockUpDateOwner ?? '',
    hwLockUpDateNote: schedule.HW.lockUpDateNote ?? '',
    hwLockUpDateHistory: (schedule.HW.lockUpDateHistory ?? []).map((entry) => ({ ...entry })),
    hwLockUpScheduleId: schedule.HW.lockUpScheduleId ?? null,
    hwLockUpConfirmed: Boolean(schedule.HW.lockUpConfirmed),
    hwWeatherstripping: Boolean(schedule.HW.weatherstripping),
    hwWeatherstrippingDate: schedule.HW.weatherstrippingDate ?? '',
    hwWeatherstrippingDateOwner: schedule.HW.weatherstrippingDateOwner ?? '',
    hwWeatherstrippingDateNote: schedule.HW.weatherstrippingDateNote ?? '',
    hwWeatherstrippingDateHistory: (schedule.HW.weatherstrippingDateHistory ?? []).map((entry) => ({ ...entry })),
    hwWeatherstrippingScheduleId: schedule.HW.weatherstrippingScheduleId ?? null,
    hwWeatherstrippingConfirmed: Boolean(schedule.HW.weatherstrippingConfirmed),
  }
}

// "Phase 1" -> "P1", "Building 2" -> "B2": the short form the Month view uses.
function shortPhaseOrBuilding(prefix, value) {
  const text = String(value ?? '').trim().replace(/^(phase|building)\s*/i, '')
  if (!text) return ''
  // "Building B" is already short: do not turn it into "BB".
  return text.toLowerCase().startsWith(prefix.toLowerCase()) ? text : `${prefix}${text}`
}

/**
 * One line for a Production event in the Month view:
 * "Community · P1 B2 · (Lots) · Event". The Job number is left out: the
 * community already says which job it is.
 */
/** "* " before the name of a confirmed event (any event, Extra / CO ones too); empty otherwise. */
export function confirmedMark(props) {
  return props?.confirmed ? '* ' : ''
}

export function getMonthEventLabel(props) {
  // An Extra / CO event: its Community, its number and its Lots, which can be in several Phases.
  if (props.activityType === changeOrderType.value) {
    return confirmedMark(props)
      + [props.community, props.lotsText, props.changeOrderNumber].filter(Boolean).join(' · ')
  }
  const type = activityTypeMap[props.activityType]
  const extra = props.variant === 'install-only'
    ? 'INSTALL ONLY'
    : props.variant === 'baseboard-install'
      ? 'BASEBOARD INSTALL'
      : props.variant === 'lock-up'
        ? 'LOCK UP'
        : props.variant === 'weatherstripping' ? 'WEATHERSTRIPPING' : ''
  const phaseBuilding = [
    shortPhaseOrBuilding('P', props.phase),
    shortPhaseOrBuilding('B', props.building),
  ].filter(Boolean).join(' ')
  const lots = getLotsLabel(props.lotStart, props.lotEnd, props.lotNumbers)
    .replace(/^Lots?\s+/, '')

  return confirmedMark(props) + [
    props.community,
    phaseBuilding,
    lots ? `(${lots})` : '',
    [type?.shortLabel ?? props.activityType, extra].filter(Boolean).join(' '),
  ].filter(Boolean).join(' · ')
}
