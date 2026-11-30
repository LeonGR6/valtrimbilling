import { Box } from '@mui/material'
import {
  activityTypeMap,
  confirmedMark,
  getActivityTone,
  getDateOwnerLabel,
  getFollowUpStatusMeta,
  getLotsLabel,
  getMonthEventLabel,
} from '../data/calendarEvents.js'
import CustomerServiceEventCard from '../../customer-service/components/CustomerServiceEventCard.jsx'

// The Production Calendar passes isList / isMonth; the Customer Service calendar
// passes displayMode ('timed', 'list', 'compact' or 'year').
export default function CalendarEventCard({
  event,
  displayMode = 'timed',
  isList = displayMode === 'list',
  isMonth = false,
}) {
  const props = event.extendedProps

  if (props.calendarType === 'CUSTOMER_SERVICE') {
    return <CustomerServiceEventCard event={event} displayMode={isList ? 'list' : displayMode} />
  }

  const type = activityTypeMap[props.activityType]
  const tone = getActivityTone(props.activityType, props.orderMaterial, props.variant, props.dateOwner)
  const followUp = getFollowUpStatusMeta(props.followUp)

  // An event of its own of an Extra / CO: its number, Job and Lots (and the note), no Production details.
  if (props.activityType === 'CHANGE_ORDER') {
    if (isMonth) {
      const label = getMonthEventLabel(props)
      return <Box className={`month-event activity-tone--${tone}`} title={label}>{label}</Box>
    }
    if (isList) {
      return (
        <Box className={`list-event activity-tone--${tone}`}>
          <Box className="list-event__identity">
            <span className="list-event__stage">{type.shortLabel}</span>
            <Box className="list-event__copy">
              <strong>{confirmedMark(props)}{props.changeOrderNumber}{props.poCoNumber ? ` · PO / CO # ${props.poCoNumber}` : ''}</strong>
              <span>Job #{props.jobCode} · {props.community}</span>
              <span>{props.lotsText}</span>
            </Box>
          </Box>
          {props.note && (
            <Box className="list-event__tags"><span>{props.note}</span></Box>
          )}
        </Box>
      )
    }
    return (
      <Box className={`work-event activity-tone--${tone}`}>
        <Box className="work-event__topline">
          <strong>{confirmedMark(props)}{props.changeOrderNumber}</strong>
          <span className="work-event__tag">Extra / CO</span>
        </Box>
        <span className="work-event__community">Job #{props.jobCode} · {props.community}</span>
        <span className="work-event__phase-building">{props.lotsText}</span>
        {props.note && <span className="work-event__date-owner">{props.note}</span>}
      </Box>
    )
  }

  // Month view: one line per event, like a Google Calendar chip.
  if (isMonth) {
    const label = getMonthEventLabel(props)
    return (
      <Box className={`month-event activity-tone--${tone}`} title={label}>
        {label}
      </Box>
    )
  }

  if (isList) {
    return (
      <Box className={`list-event activity-tone--${tone}`}>
        <Box className="list-event__identity">
          <span className="list-event__stage">{type.shortLabel}</span>
          <Box className="list-event__copy">
            <strong>{confirmedMark(props)}{type.label}</strong>
            <span>Job #{props.jobCode} · {props.community}</span>
            <span>{[props.phase, props.building].filter(Boolean).join(' · ')}</span>
            <span>{getLotsLabel(props.lotStart, props.lotEnd, props.lotNumbers)}</span>
          </Box>
        </Box>
        <Box className="list-event__tags">
          <span>{getDateOwnerLabel(props.dateOwner, true)}</span>
          {props.confirmed && <span>Confirmed</span>}
          {props.orderMaterial && <span>Order material</span>}
          {props.variant === 'install-only' && <span>Install only</span>}
          {props.variant === 'baseboard-install' && <span>Baseboard install</span>}
          {props.variant === 'lock-up' && <span>Lock up</span>}
          {props.variant === 'weatherstripping' && <span>Weatherstripping</span>}
          {followUp && (
            <span className={`follow-up-status follow-up-status--${followUp.tone}`}>
              {followUp.label}
            </span>
          )}
        </Box>
      </Box>
    )
  }

  if (displayMode === 'compact' || displayMode === 'year') {
    const isYear = displayMode === 'year'
    const accessibleTitle = `${type.label} · Job #${props.jobCode} · ${props.community}`

    return (
      <Box
        className={`service-compact-event service-compact-event--production service-compact-event--${displayMode} activity-tone--${tone}`}
        title={accessibleTitle}
        aria-label={accessibleTitle}
      >
        <span className="service-compact-event__marker" aria-hidden="true" />
        <strong>{isYear ? 'P' : `${type.shortLabel} · #${props.jobCode}`}</strong>
      </Box>
    )
  }

  return (
    <Box className={`work-event activity-tone--${tone}`}>
      <Box className="work-event__topline">
        <strong>{confirmedMark(props)}{type.label}</strong>
        {props.orderMaterial && <span className="work-event__tag">Order material</span>}
        {props.variant === 'install-only' && <span className="work-event__tag">Install only</span>}
        {props.variant === 'baseboard-install' && <span className="work-event__tag">Baseboard install</span>}
        {props.variant === 'lock-up' && <span className="work-event__tag">Lock up</span>}
        {props.variant === 'weatherstripping' && <span className="work-event__tag">Weatherstripping</span>}
        {followUp && (
          <span className={`work-event__tag follow-up-status follow-up-status--${followUp.tone}`}>
            {followUp.label}
          </span>
        )}
      </Box>
      <span className="work-event__community">Job #{props.jobCode} · {props.community}</span>
      <span className="work-event__phase-building">{[props.phase, props.building].filter(Boolean).join(' · ')}</span>
      <Box className="work-event__details">
        <span className="work-event__lots">{getLotsLabel(props.lotStart, props.lotEnd, props.lotNumbers)}</span>
        <span className="work-event__date-owner">{getDateOwnerLabel(props.dateOwner, true)}</span>
      </Box>
    </Box>
  )
}
