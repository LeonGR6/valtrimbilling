import { useMemo, useRef, useState } from 'react'
import FullCalendar from '@fullcalendar/react'
import dayGridPlugin from '@fullcalendar/daygrid'
import interactionPlugin from '@fullcalendar/interaction'
import listPlugin from '@fullcalendar/list'
import timeGridPlugin from '@fullcalendar/timegrid'
import {
  Box,
  Button,
  ButtonGroup,
  Drawer,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Switch,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material'
import { useColorScheme, useTheme } from '@mui/material/styles'
import ArrowBackIosNewRoundedIcon from '@mui/icons-material/ArrowBackIosNewRounded'
import ArrowForwardIosRoundedIcon from '@mui/icons-material/ArrowForwardIosRounded'
import EventAvailableRoundedIcon from '@mui/icons-material/EventAvailableRounded'
import {
  countCalendarWeeks,
  createHeldServiceCalendarEvents,
  createServiceCalendarEventsFromRequests,
  filterServiceCalendarEvents,
  getServiceCalendarEventDisplayMode,
  getServiceCalendarViewDescription,
  getServiceEventTone,
  getServiceTechnicianFilterOptions,
  getServiceWorkTypeFilterOptions,
  serviceCalendarStatusFilterOptions,
  serviceCalendarInitialView,
  serviceCalendarViewOptions,
  servicePeriodSummaryText,
  summarizeServicePeriod,
} from '../data/serviceCalendarEvents.js'
import CustomerServiceCalendarDetail from './CustomerServiceCalendarDetail.jsx'
import VisitChangeActions, { VisitChangeDialogs } from './VisitChangeActions.jsx'
import CustomerServiceEventCard from './CustomerServiceEventCard.jsx'
import CustomerServiceDayMap from './CustomerServiceDayMap.jsx'
import { dayMapVisits } from '../utils/dayMap.js'
import { customerServiceTimeZone, getCustomerServiceClock, toIsoDate } from '../utils/dates.js'
import { scheduledDelayMargins } from '../utils/proposalDraft.js'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import '../../calendar/components/CalendarScheduler.css'
import './CustomerServiceCalendar.css'

const initialCalendarTitle = new Intl.DateTimeFormat('en-US', {
  timeZone: customerServiceTimeZone,
  month: 'long',
  year: 'numeric',
}).format(new Date())

const serviceCalendarViews = {
  dayGridMonth: {
    dayHeaderFormat: { weekday: 'short' },
    dayMaxEvents: 3,
  },
  timeGridWeek: {
    dayHeaderFormat: { weekday: 'short', month: 'short', day: 'numeric' },
  },
  timeGridDay: {
    dayHeaderFormat: { weekday: 'long', month: 'long', day: 'numeric' },
  },
  listWeek: {
    listDayFormat: { weekday: 'long', month: 'short', day: 'numeric' },
    listDaySideFormat: false,
  },
}

// What each color means (25 Nov 2026). An in-progress visit keeps the confirmed color. Overdue
// left with the Status filter's empty options (finding H-16, 14 Dec 2026): no visit takes it.
const legendItems = [
  { tone: 'confirmed', label: 'Confirmed · In progress' },
  { tone: 'awaiting', label: 'Awaiting customer' },
  { tone: 'completed', label: 'Completed' },
]

// onNotice(notice): what to tell the coordinator after a visit moved or was cancelled.
export default function CustomerServiceCalendar({ requests, settings, onViewRequest, onNotice }) {
  const calendarRef = useRef(null)
  const {
    technicianRoster, storedTravelMinutes, storedTravelRoutes, holidays, scheduleReady, scheduleError,
  } = useCustomerServicePrototype()
  // Until the visits load, the Calendar is empty but there may be visits: it says so instead of
  // "0 visits" (15 Dec 2026). The page explains a failure and offers Retry.
  const scheduleNotice = scheduleReady ? '' : scheduleError ? 'Visits could not be loaded' : 'Loading visits…'
  // Each visit carries its delay margin from the saved travel legs, which the day-before
  // traffic check refreshes (block R6). One computation per day shown. Days held by a
  // proposal waiting for the customer are added as tentative (Awaiting customer).
  const serviceEvents = useMemo(() => {
    const marginsByDate = new Map()
    const visits = createServiceCalendarEventsFromRequests(requests).map((event) => {
      const date = String(event.start).slice(0, 10)
      if (!marginsByDate.has(date)) {
        marginsByDate.set(date, scheduledDelayMargins({
          requests, technicians: technicianRoster, date, travelMinutes: storedTravelMinutes,
        }))
      }
      const delayMargin = marginsByDate.get(date)[String(event.extendedProps.requestId)]
      return delayMargin === undefined ? event : { ...event, extendedProps: { ...event.extendedProps, delayMargin } }
    })
    return [...visits, ...createHeldServiceCalendarEvents(requests, technicianRoster)]
  }, [requests, technicianRoster, storedTravelMinutes])
  const theme = useTheme()
  const { mode, systemMode } = useColorScheme()
  const resolvedColorMode = mode === 'system' ? systemMode : mode
  const colorMode = resolvedColorMode === 'dark' ? 'dark' : 'light'
  const [viewTitle, setViewTitle] = useState(initialCalendarTitle)
  // A phone opens on Day: five columns do not fit there (finding 34, 23 Dec 2026).
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true })
  const [initialView] = useState(isPhone ? 'timeGridDay' : serviceCalendarInitialView)
  const [viewType, setViewType] = useState(initialView)
  // The period shown ([start, end) as YYYY-MM-DD), for the summary line.
  const [period, setPeriod] = useState(null)
  // The weeks of the month shown: February can have four, and its rows grow to fill the calendar.
  const [monthWeeks, setMonthWeeks] = useState(5)
  const [technicianFilter, setTechnicianFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [workTypeFilter, setWorkTypeFilter] = useState('all')
  // Visits are Monday to Friday, so weekends are hidden unless asked for (25 Nov 2026).
  const [showWeekends, setShowWeekends] = useState(false)
  const [selectedId, setSelectedId] = useState(null)
  // The open Move visit or Cancel visit window, { mode, request }: it outlives the visit panel
  // (finding H-15, 14 Dec 2026).
  const [visitChange, setVisitChange] = useState(null)
  const technicianOptions = useMemo(
    () => getServiceTechnicianFilterOptions(serviceEvents, technicianRoster, technicianFilter),
    [serviceEvents, technicianFilter, technicianRoster],
  )
  const workTypeOptions = useMemo(
    () => getServiceWorkTypeFilterOptions(serviceEvents),
    [serviceEvents],
  )
  const filteredServiceEvents = useMemo(() => filterServiceCalendarEvents(serviceEvents, {
    technician: technicianFilter,
    status: statusFilter,
    workType: workTypeFilter,
  }), [serviceEvents, statusFilter, technicianFilter, workTypeFilter])

  // Days Valtrim is closed: a shaded background with the holiday name, whatever the filters.
  // The list has no background, so there a holiday is its own row.
  const holidayEvents = useMemo(() => holidays.map((holiday) => ({
    id: `holiday-${holiday.date}`,
    start: holiday.date,
    allDay: true,
    display: viewType === 'listWeek' ? 'auto' : 'background',
    title: holiday.name,
    extendedProps: { calendarType: 'HOLIDAY' },
  })), [holidays, viewType])

  const visibleEvents = useMemo(() => [
    ...holidayEvents,
    ...filteredServiceEvents,
  ], [filteredServiceEvents, holidayEvents])

  const selectedEvent = visibleEvents.find((event) => event.id === selectedId) ?? null

  // The Day view shows the day's visits on a map beside the hours (11 Dec 2026, plan B1),
  // with the same filters as the Calendar. Every visit of the day gives the colors, so filtering
  // does not change a technician's.
  const isDayView = viewType === 'timeGridDay'
  const day = useMemo(() => (isDayView && period ? dayMapVisits(filteredServiceEvents, period.start, storedTravelRoutes, serviceEvents) : null),
    [filteredServiceEvents, isDayView, period, serviceEvents, storedTravelRoutes])

  // What the period shown holds, with the current filters (package 2, 30 Nov 2026).
  const periodSummary = useMemo(() => (period
    ? servicePeriodSummaryText(summarizeServicePeriod(filteredServiceEvents, period), {
      ...period, viewType, title: viewTitle, today: getCustomerServiceClock().date,
    })
    : ''), [filteredServiceEvents, period, viewTitle, viewType])

  const navigateCalendar = (direction) => {
    const api = calendarRef.current?.getApi()
    if (!api) return
    if (direction === 'prev') api.prev()
    if (direction === 'next') api.next()
    if (direction === 'today') api.gotoDate(getCustomerServiceClock().date)
  }

  const changeView = (nextView) => {
    calendarRef.current?.getApi().changeView(nextView)
    setViewType(nextView)
  }

  const openDayView = (date) => {
    calendarRef.current?.getApi().changeView('timeGridDay', date)
    setViewType('timeGridDay')
  }

  return (
    <Box className={`calendar-page calendar-theme--${colorMode} customer-service-calendar`}>
      <Box className="service-calendar-filterbar">
        <FormControl size="small" sx={{ minWidth: 190 }}>
          <InputLabel id="service-calendar-technician-label">Technician</InputLabel>
          <Select
            labelId="service-calendar-technician-label"
            label="Technician"
            value={technicianFilter}
            onChange={(event) => setTechnicianFilter(event.target.value)}
          >
            <MenuItem value="all">All technicians</MenuItem>
            {technicianOptions.map((technician) => (
              <MenuItem key={technician.value} value={String(technician.value)}>
                {technician.label}
              </MenuItem>
            ))}
          </Select>
        </FormControl>

        <FormControl size="small" sx={{ minWidth: 170 }}>
          <InputLabel id="service-calendar-status-label">Status</InputLabel>
          <Select
            labelId="service-calendar-status-label"
            label="Status"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
          >
            <MenuItem value="all">All statuses</MenuItem>
            {serviceCalendarStatusFilterOptions.map((status) => (
              <MenuItem key={status.value} value={status.value}>{status.label}</MenuItem>
            ))}
          </Select>
        </FormControl>

        <FormControl size="small" sx={{ minWidth: 190 }}>
          <InputLabel id="service-calendar-work-type-label">Work type</InputLabel>
          <Select
            labelId="service-calendar-work-type-label"
            label="Work type"
            value={workTypeFilter}
            onChange={(event) => setWorkTypeFilter(event.target.value)}
          >
            <MenuItem value="all">All work types</MenuItem>
            {workTypeOptions.map((workType) => (
              <MenuItem key={workType.value} value={workType.value}>
                {workType.label}
              </MenuItem>
            ))}
          </Select>
        </FormControl>

        <FormControlLabel
          className="service-calendar-weekends-toggle"
          control={(
            <Switch
              checked={showWeekends}
              onChange={(event) => setShowWeekends(event.target.checked)}
            />
          )}
          label="Show weekends"
        />
      </Box>

      <Box className="calendar-workspace service-calendar-workspace">
        <Box className="calendar-main">
          <Box className="calendar-period">
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0 }}>
              <Button size="small" color="inherit" variant="outlined" onClick={() => navigateCalendar('today')}>Today</Button>
              <ButtonGroup size="small" variant="outlined" aria-label="Navigate service calendar">
                <Tooltip title="Previous period">
                  <IconButton size="small" onClick={() => navigateCalendar('prev')} aria-label="Previous period">
                    <ArrowBackIosNewRoundedIcon fontSize="inherit" />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Next period">
                  <IconButton size="small" onClick={() => navigateCalendar('next')} aria-label="Next period">
                    <ArrowForwardIosRoundedIcon fontSize="inherit" />
                  </IconButton>
                </Tooltip>
              </ButtonGroup>
            </Stack>

            <Typography variant="h6" sx={{ fontWeight: 750 }} className="calendar-period__title">
              {viewTitle}
            </Typography>

            <ButtonGroup className="calendar-view-switcher" size="small" variant="outlined" aria-label="Change service calendar view">
              {serviceCalendarViewOptions.map((view) => (
                <Button
                  key={view.value}
                  className={viewType === view.value ? 'is-active' : ''}
                  onClick={() => changeView(view.value)}
                >
                  {view.label}
                </Button>
              ))}
            </ButtonGroup>
          </Box>

          {(scheduleNotice || periodSummary) && (
            <Box className="calendar-all-day-note service-calendar-summary" role="status">
              <Typography variant="body2" sx={{ fontWeight: 700, color: 'text.primary' }}>{scheduleNotice || periodSummary}</Typography>
            </Box>
          )}

          <Box className="calendar-all-day-note service-calendar-note">
            <EventAvailableRoundedIcon fontSize="small" />
            <span>
              {getServiceCalendarViewDescription(viewType)}
              {scheduleReady && filteredServiceEvents.length === 0 && ' · No approved service visits match the current filters'}
            </span>
            <Box component="ul" className="service-calendar-legend" aria-label="Calendar colors">
              {legendItems.map((item) => (
                <li key={item.tone}>
                  <span
                    className={`service-legend__swatch service-tone--${item.tone}`}
                    style={item.tone === 'awaiting' ? { '--service-accent': theme.palette.secondary.main } : undefined}
                    aria-hidden="true"
                  />
                  {item.label}
                </li>
              ))}
              <li>
                <span className="service-legend__swatch service-legend__swatch--holiday" aria-hidden="true" />
                Holiday
              </li>
            </Box>
          </Box>

          <Box
            className="service-calendar-body"
            sx={{
              display: 'grid',
              gridTemplateColumns: day ? { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) minmax(360px, 0.85fr)' } : 'minmax(0, 1fr)',
            }}
          >
            <Box
              className={`calendar-canvas service-calendar-canvas service-calendar-canvas--${viewType}`}
              style={{ '--service-calendar-weeks': monthWeeks }}
            >
              <FullCalendar
                ref={calendarRef}
                plugins={[dayGridPlugin, interactionPlugin, listPlugin, timeGridPlugin]}
                initialView={initialView}
                initialDate={getCustomerServiceClock().date}
                now={() => {
                  const clock = getCustomerServiceClock()
                  const hour = String(Math.floor(clock.minutesSinceMidnight / 60)).padStart(2, '0')
                  const minute = String(clock.minutesSinceMidnight % 60).padStart(2, '0')
                  return `${clock.date}T${hour}:${minute}:00`
                }}
                firstDay={1}
                weekends={showWeekends}
                headerToolbar={false}
                views={serviceCalendarViews}
                allDaySlot={false}
                slotMinTime={settings.workdayStartsAt}
                slotMaxTime={settings.workdayEndsAt}
                slotDuration="01:00:00"
                slotLabelInterval="01:00:00"
                scrollTime={settings.workdayStartsAt}
                nowIndicator
                // Visits at the same hour (two technicians) sit side by side instead of one
                // covering the other (2 Dec 2026).
                slotEventOverlap={false}
                displayEventTime={false}
                navLinks
                navLinkDayClick={openDayView}
                noEventsContent={scheduleNotice || 'No service visits match these filters'}
                height={['timeGridWeek', 'timeGridDay'].includes(viewType)
                  ? 'var(--service-calendar-timegrid-height)'
                  : 'auto'}
                expandRows
                fixedWeekCount={false}
                editable={false}
                selectable={false}
                events={visibleEvents}
                eventClick={({ event }) => {
                  if (event.extendedProps.calendarType !== 'HOLIDAY') setSelectedId(event.id)
                }}
                eventContent={(info) => {
                  if (info.event.extendedProps.calendarType === 'HOLIDAY') {
                    return info.view.type === 'listWeek'
                      ? <span className="service-holiday__list">{info.event.title} · Closed, no visits</span>
                      : <span className="service-holiday__label">{info.event.title} · Closed</span>
                  }
                  return <CustomerServiceEventCard event={info.event} displayMode={getServiceCalendarEventDisplayMode(info.view.type)} />
                }}
                eventClassNames={({ event }) => {
                  if (event.extendedProps.calendarType === 'HOLIDAY') return ['service-holiday']
                  const tone = getServiceEventTone(event.extendedProps.status)
                  return [`fc-service--${tone}`, `service-tone--${tone}`, event.id === selectedId ? 'is-selected' : '']
                }}
                datesSet={({ view }) => {
                  setViewTitle(view.title)
                  setViewType(view.type)
                  setPeriod({ start: toIsoDate(view.currentStart), end: toIsoDate(view.currentEnd) })
                  if (view.type === 'dayGridMonth') setMonthWeeks(countCalendarWeeks(view.activeStart, view.activeEnd))
                }}
              />
            </Box>
            {day && (
              <Box sx={{ p: 1.5, minWidth: 0, borderTop: { xs: 1, lg: 0 }, borderLeft: { lg: 1 }, borderColor: 'divider' }}>
                <CustomerServiceDayMap
                  key={colorMode}
                  day={day}
                  selectedId={selectedId}
                  onSelectVisit={setSelectedId}
                  colorMode={colorMode}
                />
              </Box>
            )}
          </Box>
        </Box>
      </Box>

      <Drawer
        anchor="right"
        open={Boolean(selectedEvent)}
        onClose={() => setSelectedId(null)}
        slotProps={{ paper: { sx: { width: { xs: '100%', sm: 430 }, maxWidth: '100%' } } }}
      >
        <CustomerServiceCalendarDetail
          event={selectedEvent}
          onClose={() => setSelectedId(null)}
          visitActions={selectedEvent?.extendedProps.requestId != null && (
            <VisitChangeActions requestId={selectedEvent.extendedProps.requestId} onOpen={setVisitChange} />
          )}
          onViewRequest={onViewRequest ? (event) => {
            const request = requests.find((entry) => entry.id === event.extendedProps.requestId)
            if (request) {
              setSelectedId(null)
              onViewRequest(request)
            }
          } : undefined}
        />
      </Drawer>
      <VisitChangeDialogs change={visitChange} onClose={() => setVisitChange(null)}
        onUseLatest={(request) => setVisitChange((current) => current && { ...current, request })}
        onChanged={(notice) => {
          setSelectedId(null)
          onNotice?.(notice)
        }} />
    </Box>
  )
}

