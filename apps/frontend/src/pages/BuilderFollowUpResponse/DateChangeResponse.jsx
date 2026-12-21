import { useEffect, useState } from 'react'
import { Alert, Box, Button, CircularProgress, Container, Paper, Stack, TextField, Typography } from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import { answerDateNotice, getDateNotice } from '../../features/calendar/services/dateNoticeRepository.js'
import { getContactEventLabel } from '../../features/calendar/utils/calendarContactActions.js'

const dayFormat = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
const day = (value) => (value ? dayFormat.format(new Date(`${value}T12:00:00Z`)) : '')
const nextDay = (value) => new Date(Date.parse(`${value}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
const VARIANTS = { INSTALL_ONLY: 'install-only', BASEBOARD_INSTALL: 'baseboard-install', LOCK_UP: 'lock-up', WEATHERSTRIPPING: 'weatherstripping' }
const nameOf = (item) => getContactEventLabel({ activityType: item.stageType, variant: VARIANTS[item.variant] })

/** What a Jobsite Superintendent opens from the email about changed dates: one tap to confirm, or another date. */
export default function DateChangeResponse({ token, startsNotReady }) {
  const [notice, setNotice] = useState(null)
  const [choosing, setChoosing] = useState(startsNotReady)
  const [dates, setDates] = useState({})
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    getDateNotice(token)
      .then((loaded) => { if (active) setNotice(loaded) })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [token])

  const main = (notice?.items ?? []).filter((item) => item.main)
  const changed = main.some((item) => dates[item.scheduleId] && dates[item.scheduleId] !== item.to)

  const answer = async (response) => {
    setBusy(true)
    setError('')
    try {
      setNotice(await answerDateNotice({ token, response, dates: response === 'NOT_READY' ? dates : null, reason: reason.trim() || null }))
    } catch (answerError) {
      setError(answerError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Box sx={{ minHeight: '100%', bgcolor: 'background.default', py: { xs: 3, md: 7 } }}>
      <Container maxWidth="sm">
        <Typography variant="overline" color="primary" component="p" sx={{ fontWeight: 800, letterSpacing: 1.5, textAlign: 'center' }}>ValTrim Scheduling</Typography>
        <Paper variant="outlined" sx={{ p: { xs: 2.25, sm: 3.5 }, borderRadius: 3 }}>
          {!notice && !error && <Stack sx={{ alignItems: 'center', py: 5 }}><CircularProgress aria-label="Loading the schedule" /></Stack>}
          {!notice && error && <Alert severity="error">{error}</Alert>}
          {notice?.answered && (
            <Stack spacing={1.5} sx={{ alignItems: 'center', textAlign: 'center', py: 2 }}>
              <CheckCircleRoundedIcon color="success" sx={{ fontSize: 58 }} />
              <Typography variant="h5" component="h1" sx={{ fontWeight: 780 }}>Thank you</Typography>
              {main.map((item) => (
                <Typography key={item.scheduleId}>
                  {nameOf(item)}: <strong>{day(item.currentDate)}</strong>{notice.response === 'CONFIRMED' ? ' is confirmed.' : ' is the new date.'}
                </Typography>
              ))}
              <Typography variant="body2" color="text.secondary">You can close this page.</Typography>
            </Stack>
          )}
          {notice && !notice.answered && (
            <Stack spacing={2.5}>
              <Box>
                <Typography variant="h5" component="h1" sx={{ fontWeight: 780 }}>
                  {main.length === 1 ? 'Does this date work?' : 'Do these dates work?'}
                </Typography>
                <Typography color="text.secondary">
                  {notice.community} · Phase {notice.phaseCode}{notice.building ? `, Building ${notice.building}` : ''} · Valtrim Job #{notice.jobCode}
                </Typography>
              </Box>
              {main.map((item) => (
                <Box key={item.scheduleId} sx={{ p: 2, borderRadius: 2, bgcolor: 'action.hover' }}>
                  <Typography sx={{ fontWeight: 700 }}>{nameOf(item)}</Typography>
                  {item.lots && <Typography variant="body2" color="text.secondary">Lots {item.lots}</Typography>}
                  <Typography variant="h6" component="p" sx={{ mt: 0.5 }}>{day(item.to)}</Typography>
                  <Typography variant="body2" color="text.secondary">It was {day(item.from)}</Typography>
                  {choosing && (
                    <TextField
                      type="date"
                      label="Date that works for you"
                      value={dates[item.scheduleId] ?? item.to}
                      onChange={(event) => setDates((current) => ({ ...current, [item.scheduleId]: event.target.value }))}
                      slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: nextDay(notice.today) } }}
                      fullWidth
                      sx={{ mt: 2 }}
                    />
                  )}
                </Box>
              ))}
              {choosing && (
                <TextField label="Reason (optional)" value={reason} onChange={(event) => setReason(event.target.value)} multiline minRows={2} fullWidth slotProps={{ htmlInput: { maxLength: 500 } }} />
              )}
              {error && <Alert severity="error">{error}</Alert>}
              {choosing ? (
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
                  <Button variant="contained" size="large" fullWidth disabled={busy || !changed} onClick={() => answer('NOT_READY')}>{busy ? 'Sending…' : 'Send the new date'}</Button>
                  <Button size="large" fullWidth color="inherit" disabled={busy} onClick={() => setChoosing(false)}>Go back</Button>
                </Stack>
              ) : (
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
                  <Button variant="contained" color="success" size="large" fullWidth disabled={busy} onClick={() => answer('CONFIRMED')}>{busy ? 'Sending…' : 'Confirm'}</Button>
                  <Button variant="outlined" color="inherit" size="large" fullWidth disabled={busy} onClick={() => setChoosing(true)}>Choose another date</Button>
                </Stack>
              )}
            </Stack>
          )}
        </Paper>
      </Container>
    </Box>
  )
}
