import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Alert, Box, Button, CircularProgress, Container, Paper, Stack, TextField, Typography,
} from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import {
  acceptCustomerProposal, chooseCustomerAlternative, declineCustomerProposal, viewCustomerProposal,
} from '../services/customerProposalResponse.js'
import {
  answeredHeading, answeredMessage, answerErrorPlace, longProposalDate as longDate, waitingCopy,
} from '../utils/customerProposalPage.js'

// The customer's page for a proposal (block B, step B5; decided 23 Nov 2026). It opens
// from the buttons of the invitation or the reminder, with no sign-in. Opening it never
// records anything (mail scanners open links on their own): the customer confirms a day,
// picks one of the other days, or says none works, each with a button here. The page
// shows Valtrim, the address, the work and the days: nothing internal.

// Why an answer was not saved, next to its button. On a phone it can still land outside the
// screen, so the page moves just enough to show it.
function AnswerError({ message }) {
  const ref = useRef(null)
  useEffect(() => { ref.current?.scrollIntoView({ block: 'nearest' }) }, [])
  return <Alert ref={ref} severity="warning" sx={{ scrollMarginBlock: '16px' }}>{message}</Alert>
}

function DayCard({ title, date, windowLabel, highlighted, error, children }) {
  return (
    <Paper variant="outlined" sx={{
      p: 2, borderColor: highlighted ? 'primary.main' : 'divider', borderWidth: highlighted ? 2 : 1,
      bgcolor: highlighted ? 'primary.light' : 'background.paper',
    }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
        <Box>
          {title && <Typography variant="caption" color="primary" sx={{ fontWeight: 700, textTransform: 'uppercase' }}>{title}</Typography>}
          <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>{longDate(date)}</Typography>
          {windowLabel && <Typography variant="body2" sx={{ color: 'text.secondary' }}>Arrival window: {windowLabel}</Typography>}
        </Box>
        {children}
      </Stack>
      {error && <Box sx={{ mt: 1.5 }}>{error}</Box>}
    </Paper>
  )
}

function Answered({ proposal }) {
  const message = answeredMessage(proposal)
  const heading = answeredHeading(proposal)
  return (
    <Stack spacing={2} sx={{ alignItems: 'center', textAlign: 'center', py: 2 }}>
      {heading.icon === 'INFO'
        ? <InfoOutlinedIcon color="primary" sx={{ fontSize: 48 }} />
        : <CheckCircleRoundedIcon color={heading.icon === 'CONFIRMED' ? 'success' : 'primary'} sx={{ fontSize: 48 }} />}
      <Typography variant="h6" sx={{ fontWeight: 800 }}>{heading.title}</Typography>
      <Typography variant="body1">{message}</Typography>
    </Stack>
  )
}

export default function CustomerProposalResponse() {
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token')?.trim() ?? ''
  const choice = searchParams.get('choice') ?? ''
  const [proposal, setProposal] = useState(null)
  const [loading, setLoading] = useState(Boolean(token))
  const [error, setError] = useState(token ? '' : 'This link is not valid. Reply to the email instead.')
  const [saving, setSaving] = useState('')
  // An answer that was not saved: { key, message }, key as in saving.
  const [failure, setFailure] = useState(null)
  const [showOthers, setShowOthers] = useState(choice === 'none')
  const [callBack, setCallBack] = useState({ bestTime: '', phone: '' })

  useEffect(() => {
    if (!token) return undefined
    let active = true
    viewCustomerProposal(token)
      .then((loaded) => { if (active) setProposal(loaded) })
      .catch((loadError) => { if (active) setError(loadError.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token])

  const answer = async (key, run) => {
    setSaving(key)
    setFailure(null)
    try {
      setProposal(await run())
    } catch (answerError) {
      setFailure({ key, message: answerError.message })
      // The days may have changed meanwhile; show them as they are now.
      viewCustomerProposal(token).then(setProposal).catch(() => {})
    } finally {
      setSaving('')
    }
  }

  const waiting = proposal?.status === 'SENT'
  const copy = waiting ? waitingCopy(proposal) : null
  const several = Boolean(copy?.several)
  // With every offered day started, the other days and the call show from the start (H-20b).
  const othersOpen = showOthers || Boolean(copy?.allStarted)
  const failurePlace = failure && proposal ? answerErrorPlace(failure.key, proposal) : ''
  const errorAt = (place) => (failurePlace === place ? <AnswerError message={failure.message} /> : null)
  // "None of these days work", in the email or here, goes to the other days and the call: on a
  // phone they are below the offered days, so the page seemed to do nothing (22 Dec 2026).
  const othersRef = useRef(null)
  useEffect(() => {
    // Not while the spinner is still above: it would leave the page in the wrong place.
    if (!showOthers || !waiting || loading) return
    othersRef.current?.scrollIntoView({ block: 'start' })
    othersRef.current?.focus({ preventScroll: true })
  }, [showOthers, waiting, loading])
  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default', py: { xs: 3, sm: 6 } }}>
      <Container maxWidth="sm">
        <Paper variant="outlined" sx={{ overflow: 'hidden', borderRadius: 4 }}>
          <Box sx={{ bgcolor: 'grey.900', color: 'common.white', textAlign: 'center', py: 3 }}>
            <Typography variant="h6" sx={{ fontWeight: 700 }} component="div">Valtrim</Typography>
          </Box>
          <Stack spacing={3} sx={{ p: { xs: 3, sm: 5 } }}>
            {loading && <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress /></Box>}
            {error && <Alert severity="error">{error}</Alert>}
            {errorAt('TOP')}

            {proposal && !waiting && <Answered proposal={proposal} />}

            {proposal && waiting && (
              <>
                <Box sx={{ textAlign: 'center' }}>
                  <Typography variant="h5" sx={{ fontWeight: 800 }}>{copy.title}</Typography>
                  <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>{copy.intro}</Typography>
                </Box>

                <Stack spacing={1.5}>
                  {proposal.options.map((option) => (
                    <DayCard key={option.number} title={several ? `Option ${option.number}` : ''} date={option.date}
                      windowLabel={option.windowLabel} highlighted={choice === `option-${option.number}`}
                      error={errorAt(`option-${option.number}`)}>
                      {option.started ? (
                        <Typography variant="body2" sx={{ color: 'text.secondary' }}>This day has already started.</Typography>
                      ) : (
                        <Button variant="contained" disabled={Boolean(saving)}
                          onClick={() => answer(`option-${option.number}`, () => acceptCustomerProposal(token, option.number))}>
                          {saving === `option-${option.number}` ? 'Confirming…' : 'Confirm this day'}
                        </Button>
                      )}
                    </DayCard>
                  ))}
                </Stack>

                <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 2 }}>
                  {[['Address', proposal.address], ['Work', proposal.work], ['Reference', proposal.folio]]
                    .filter(([, value]) => value).map(([label, value]) => (
                      <Stack key={label} direction="row" spacing={2} sx={{ py: 0.25 }}>
                        <Typography variant="body2" sx={{ color: 'text.secondary', width: 80, flexShrink: 0 }}>{label}</Typography>
                        <Typography variant="body2">{value}</Typography>
                      </Stack>
                    ))}
                </Box>

                {!othersOpen ? (
                  <Button variant="outlined" color="inherit" onClick={() => setShowOthers(true)} sx={{ alignSelf: 'center' }}>
                    {several ? 'None of these days work' : 'This day does not work'}
                  </Button>
                ) : (
                  <Stack spacing={1.5}>
                    <Box ref={othersRef} tabIndex={-1} sx={{ scrollMarginTop: '16px', outline: 'none' }}>
                      <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>Other days that work for us</Typography>
                      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                        {proposal.alternatives.length
                          ? 'Pick one and Valtrim will confirm it with you.'
                          : 'We have no other days to offer right now.'}
                      </Typography>
                    </Box>
                    {errorAt('OTHERS')}
                    {proposal.alternatives.map((alternative) => (
                      <DayCard key={alternative.index} date={alternative.date} windowLabel={alternative.windowLabel}
                        error={errorAt(`alternative-${alternative.index}`)}>
                        <Button variant="outlined" disabled={Boolean(saving)}
                          onClick={() => answer(`alternative-${alternative.index}`, () => chooseCustomerAlternative(token, alternative.index))}>
                          {saving === `alternative-${alternative.index}` ? 'Sending…' : 'Choose this day'}
                        </Button>
                      </DayCard>
                    ))}
                    {/* "Please call me": when and where to call, both optional. */}
                    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 2 }}>
                      <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                        {proposal.alternatives.length ? 'None of these work?' : 'Prefer a call?'}
                      </Typography>
                      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
                        Valtrim will call you to find another time.
                      </Typography>
                      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
                        <TextField label="Best time to call (optional)" placeholder="Weekdays after 5 PM" size="small" fullWidth
                          value={callBack.bestTime} slotProps={{ htmlInput: { maxLength: 80 } }}
                          onChange={(event) => setCallBack((current) => ({ ...current, bestTime: event.target.value }))} />
                        <TextField label="Phone number (optional)" placeholder="(951) 555-0101" size="small" fullWidth
                          type="tel" value={callBack.phone} slotProps={{ htmlInput: { maxLength: 30 } }}
                          onChange={(event) => setCallBack((current) => ({ ...current, phone: event.target.value }))} />
                      </Stack>
                      <Button variant="outlined" color="inherit" disabled={Boolean(saving)} sx={{ mt: 1.5 }}
                        onClick={() => answer('none', () => declineCustomerProposal(token, callBack))}>
                        {saving === 'none' ? 'Sending…' : 'Please call me'}
                      </Button>
                      {failurePlace === 'none' && <Box sx={{ mt: 1.5 }}>{errorAt('none')}</Box>}
                    </Box>
                  </Stack>
                )}
              </>
            )}
          </Stack>
          <Box sx={{ bgcolor: 'action.hover', borderTop: 1, borderColor: 'divider', textAlign: 'center', p: 2.5 }}>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Valtrim Customer Service{proposal?.folio ? ` · Service request ${proposal.folio}` : ''}. You can also reply to our email.
            </Typography>
          </Box>
        </Paper>
      </Container>
    </Box>
  )
}
