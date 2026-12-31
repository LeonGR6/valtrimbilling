import { useEffect, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Drawer, IconButton, Link, Skeleton, Stack, TextField, Tooltip, Typography } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import ErrorRoundedIcon from '@mui/icons-material/ErrorRounded'
import InfoRoundedIcon from '@mui/icons-material/InfoRounded'
import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded'
import KeyboardArrowUpRoundedIcon from '@mui/icons-material/KeyboardArrowUpRounded'
import WarningRoundedIcon from '@mui/icons-material/WarningRounded'

import { jobSequenceSheetPath } from '../../jobs/utils/jobRoutes.js'
import { formatMoment } from '../../../utils/format.js'
import { canFill, fillable } from '../services/kbHouse.js'
import { lotVerdict } from '../services/kbLotStory.js'
import { isProblem } from '../services/kbOrderRecord.js'
import { checkKbLot, fillKbHouses, getKbLot, reviewKbOrders } from '../services/kbOrdersRepository.js'
import { DrawTrack } from './KbBits.jsx'
import KbLotAi from './KbLotAi.jsx'
import KbLotLedger from './KbLotLedger.jsx'
import KbTakeValue from './KbTakeValue.jsx'

const TONE_ICON = { error: ErrorRoundedIcon, warning: WarningRoundedIcon, info: InfoRoundedIcon, success: CheckCircleRoundedIcon }
const PADDING = { xs: 2, sm: 3 }

/** The answer first: whether the Lot is right, and if not, what is not. */
function Verdict({ lot, detail: { pdf, orders } }) {
  const { tone, title, detail } = lotVerdict(lot, { pdf, orders })
  const Icon = TONE_ICON[tone]
  return (
    <Box>
      <Stack direction="row" spacing={1.25} sx={{ alignItems: 'flex-start' }}>
        <Icon color={tone} aria-hidden sx={{ mt: '3px' }} />
        <Box>
          <Typography variant="h6" component="p" sx={{ fontWeight: 700, lineHeight: 1.35 }}>{title}</Typography>
          {detail.map((text) => <Typography key={text} variant="body2">{text}</Typography>)}
          {lot?.rule && <Typography variant="body2" color="textSecondary">A rule accepts this difference: “{lot.rule}”</Typography>}
        </Box>
      </Stack>
      {lot?.draws?.length > 0 && <Box sx={{ mt: 2 }}><DrawTrack draws={lot.draws} width="100%" height={26} /></Box>}
    </Box>
  )
}

/** A fact of the house, with what Valtrim has when it is not the same. */
function Fact({ label, value, wide = false, children }) {
  if (!value?.kb) return null
  return (
    <Box sx={{ gridColumn: wide ? '1 / -1' : undefined }}>
      <Typography component="dt" variant="caption" color="textSecondary">{label}</Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, fontWeight: 600 }}>{value.kb}</Typography>
      {value.state === 'DIFFERENT' && <Typography component="dd" variant="body2" color="error" sx={{ m: 0 }}>{value.ofPlan ? 'The Plan in Valtrim says' : 'Valtrim has'} {value.valtrim}</Typography>}
      {children}
    </Box>
  )
}

/** What the PDF says of the house, and what of it can be filled in the Lot. */
function House({ target, pdf, onFilled }) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const wanted = fillable({ pdf })
  // With both missing, a person can fill only one: the other stays to fill.
  const choices = [
    wanted.address && wanted.elevation && ['Fill both', wanted],
    wanted.address && ['Fill the address', { address: true, elevation: false }],
    wanted.elevation && ['Fill the Elevation', { address: false, elevation: true }],
  ].filter(Boolean)

  const fill = async (fields) => {
    setSaving(true)
    setError(null)
    try {
      await fillKbHouses([{ ...target, ...fields }])
      toast('Filled in Valtrim.')
      onFilled()
    } catch (fillError) {
      setError(fillError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Box component="section">
      <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700, mb: 1 }}>The house at KB Home</Typography>
      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, auto)' }, columnGap: 3, rowGap: 1.25 }}>
        <Fact label="Plan" value={pdf.plan} />
        <Fact label="Elevation" value={pdf.elevation}><KbTakeValue target={target} field="elevation" value={pdf.elevation} onDone={onFilled} /></Fact>
        <Fact label="Orientation" value={{ kb: pdf.orientation }} />
        <Fact label="Color scheme" value={{ kb: pdf.colorScheme }} />
        <Fact label="Address" value={pdf.address} wide><KbTakeValue target={target} field="address" value={pdf.address} onDone={onFilled} /></Fact>
      </Box>
      {canFill({ pdf }) && (
        <Stack direction="row" spacing={1.5} useFlexGap sx={{ mt: 1.5, alignItems: 'center', flexWrap: 'wrap' }}>
          {choices.map(([label, fields]) => (
            <Button key={label} size="small" variant="outlined" disabled={saving} onClick={() => fill(fields)}>{label}</Button>
          ))}
          <Typography variant="body2" color="textSecondary">The Lot in Valtrim has {choices.length > 1 ? 'neither' : 'none'}.</Typography>
        </Stack>
      )}
      {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
    </Box>
  )
}

/** What a person can close here, always in sight: the difference they looked into, and the orders they saw. */
function Actions({ lot, draft, pending, onSaved }) {
  const toast = useToast()
  const [note, setNote] = useState(draft ?? lot?.note ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const problem = Boolean(lot) && isProblem(lot)
  if (!problem && pending.length === 0) return null

  const act = async (work) => {
    setSaving(true)
    setError(null)
    try {
      await work()
      toast('Saved.')
      onSaved()
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Box component="footer" sx={{ px: PADDING, py: 2, borderTop: 1, borderColor: 'divider' }}>
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
      {problem && (
        <>
          <TextField
            label="Note about this difference" value={note} onChange={(event) => setNote(event.target.value)} multiline maxRows={5} fullWidth size="small"
            slotProps={{ htmlInput: { maxLength: 2000 } }}
          />
          <Typography variant="caption" color="textSecondary" component="p" sx={{ mt: 0.75, mb: 0 }}>
            {lot.checkedAt
              ? `Checked ${formatMoment(lot.checkedAt)}${lot.checkedBy ? ` by ${lot.checkedBy}` : ''}. It comes back if the amount changes.`
              : 'Checked Lots leave Differences until the amount changes. No price is corrected.'}
          </Typography>
        </>
      )}
      <Stack direction="row" spacing={1} useFlexGap sx={{ mt: problem ? 1.25 : 0, flexWrap: 'wrap' }}>
        {problem && (
          <Button variant="contained" disabled={saving} onClick={() => act(() => checkKbLot(lot, { checked: true, note }))}>
            {lot.checkedAt ? 'Save note' : 'Mark as checked'}
          </Button>
        )}
        {problem && lot.checkedAt && (
          <Button disabled={saving} onClick={() => act(() => checkKbLot(lot, { checked: false, note }))}>Back to Differences</Button>
        )}
        {pending.length > 0 && (
          <Button
            variant={problem ? 'outlined' : 'contained'} disabled={saving}
            onClick={() => act(() => reviewKbOrders(pending.map((order) => order.orderNumber)))}
          >
            Mark {pending.length} {pending.length === 1 ? 'order' : 'orders'} reviewed
          </Button>
        )}
      </Stack>
    </Box>
  )
}

function LotContent({ target, lot, builderId, focus, version: pageVersion, onOpenPdf, onChanged }) {
  const [detail, setDetail] = useState(null)
  const [error, setError] = useState(null)
  const [version, setVersion] = useState(0)
  const [draft, setDraft] = useState(null)
  const { division, communityId, lotKey } = target

  useEffect(() => {
    let active = true
    getKbLot({ division, communityId, lotKey })
      .then((data) => { if (active) { setDetail(data); setError(null) } })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [division, communityId, lotKey, version, pageVersion])

  const pending = detail?.orders.filter((order) => order.attention) ?? []
  const place = [lot?.community ?? detail?.orders[0]?.community, lot?.address ?? detail?.orders[0]?.address].filter(Boolean).join(', ')
  const saved = () => { setDraft(null); setVersion((value) => value + 1); onChanged() }

  return (
    <>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: PADDING, pb: 3 }}>
        <Typography variant="body2">{place}</Typography>
        {lot && (
          <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', color: 'text.secondary', typography: 'body2' }}>
            <span>Job {lot.jobCode}</span>
            {lot.phase && <span>Phase {lot.phase}</span>}
            {lot.plan && <span>Plan {lot.plan}</span>}
            {builderId && <Link component={RouterLink} to={jobSequenceSheetPath(builderId, lot.jobId, lot.phaseId)}>Open Sequence Sheet</Link>}
          </Stack>
        )}
        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
        {!detail && !error && (
          <Stack spacing={1.5} sx={{ mt: 3 }} aria-label="Loading the Lot">
            <Skeleton variant="rounded" height={64} /><Skeleton variant="rounded" height={26} /><Skeleton variant="rounded" height={220} />
          </Stack>
        )}
        {detail && (
          <Stack spacing={3} sx={{ mt: 2.5 }}>
            <Verdict lot={lot} detail={detail} />
            <Box><KbLotLedger lot={lot} detail={detail} focus={focus} onOpenPdf={onOpenPdf} /></Box>
            {detail.pdf?.lotId && <House target={target} pdf={detail.pdf} onFilled={saved} />}
            <KbLotAi target={target} onUseAsNote={lot && isProblem(lot) ? setDraft : null} />
          </Stack>
        )}
      </Box>
      {detail && (
        <Actions key={`${lot?.checkedAt ?? 'open'} ${draft ?? ''}`} lot={lot} draft={draft} pending={pending} onSaved={saved} />
      )}
    </>
  )
}

/**
 * One Lot against KB Home, opened from any list. `target.orderNumber`: the order that was clicked, if it was one.
 * `position`: { at, of } in the list it came from, to go on with `onStep(-1 | 1)`; null when it was opened by its link.
 */
export default function KbLotDrawer({ target, position, onStep, onClose, ...content }) {
  const [closing, setClosing] = useState(false)
  const lotId = [target.division, target.communityId, target.lotKey].join('_')
  return (
    <Drawer
      anchor="right" open={!closing} onClose={() => setClosing(true)}
      slotProps={{
        transition: { onExited: onClose },
        // The dark theme lightens raised paper: here the lines and colors have to stay readable.
        paper: { sx: { width: { xs: '100%', sm: 640 }, backgroundImage: 'none' }, 'aria-labelledby': 'kb-lot-title', role: 'dialog' },
      }}
    >
      <Stack direction="row" component="header" sx={{ px: PADDING, pt: 2, pb: 0.5, alignItems: 'center' }}>
        <Typography id="kb-lot-title" variant="h5" component="h2" sx={{ fontWeight: 800, flex: 1 }}>Lot {target.lotKey}</Typography>
        {position && position.of > 1 && (
          <>
            <Typography variant="body2" color="textSecondary" sx={{ mr: 0.5, fontVariantNumeric: 'tabular-nums' }}>{position.at + 1} of {position.of}</Typography>
            <Tooltip title="Previous">
              <span><IconButton aria-label="Previous in the list" disabled={position.at === 0} onClick={() => onStep(-1)}><KeyboardArrowUpRoundedIcon /></IconButton></span>
            </Tooltip>
            <Tooltip title="Next">
              <span><IconButton aria-label="Next in the list" disabled={position.at === position.of - 1} onClick={() => onStep(1)}><KeyboardArrowDownRoundedIcon /></IconButton></span>
            </Tooltip>
          </>
        )}
        <Tooltip title="Close"><IconButton edge="end" onClick={() => setClosing(true)} aria-label="Close"><CloseRoundedIcon /></IconButton></Tooltip>
      </Stack>
      <LotContent key={lotId} target={target} focus={target.orderNumber} {...content} />
    </Drawer>
  )
}
