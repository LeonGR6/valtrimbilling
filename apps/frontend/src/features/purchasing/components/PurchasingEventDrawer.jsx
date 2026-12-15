import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  Drawer,
  IconButton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'

import {
  EVENT_STATUS,
  GOOGLE_COMPARISON,
  LOT_RELATION,
  MATCH_BASIS,
  PO_STATUS,
  REVIEW_KIND,
  calendarAction,
  dash,
  formatDay,
} from '../services/purchasingRecord.js'

const monoSx = {
  m: 0,
  p: 1.5,
  borderRadius: 1,
  bgcolor: 'action.hover',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 13,
  whiteSpace: 'pre-wrap',
}

/** What Google shows today for the event, next to the app's lines, and what the sync will do with it. */
function GoogleSection({ event, writesEnabled }) {
  const google = event.google
  if (!google || !event.inWindow) return null
  const comparison = GOOGLE_COMPARISON[google.comparison]
  const keep = calendarAction(event) === 'KEEP'
  const action = keep
    ? 'The Google sync keeps what Google shows for this event until its review is settled.'
    : event.lines.length
      ? 'Once the app writes the purchasing lines, the Google sync writes the preview above in this event.'
      : 'Once the app writes the purchasing lines, the Google sync leaves this event with no purchasing lines.'
  return (
    <Box sx={{ mb: 3 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>In Google today</Typography>
        <Chip size="small" variant="outlined" color={comparison?.color ?? 'default'} label={comparison?.label ?? google.comparison} />
      </Stack>
      {google.googleLines === null ? (
        <Typography variant="body2" color="text.secondary">This event is not in the Google calendar.</Typography>
      ) : google.googleLines.length ? (
        <Box component="pre" sx={monoSx}>{google.googleLines.join('\n')}</Box>
      ) : (
        <Typography variant="body2" color="text.secondary">No purchasing lines in Google.</Typography>
      )}
      {(google.missingInGoogle.length > 0 || google.onlyInGoogle.length > 0) && (
        <Stack spacing={0.5} sx={{ mt: 1 }}>
          {google.missingInGoogle.map((line) => (
            <Typography key={`app-${line}`} variant="body2" sx={{ color: 'success.dark', fontFamily: monoSx.fontFamily, fontSize: 12.5 }}>
              + {line}
            </Typography>
          ))}
          {google.onlyInGoogle.map((line) => (
            <Typography key={`google-${line}`} variant="body2" sx={{ color: 'error.main', fontFamily: monoSx.fontFamily, fontSize: 12.5 }}>
              − {line}
            </Typography>
          ))}
          <Typography variant="caption" color="text.secondary">
            + only in the app preview · − only in Google today
          </Typography>
        </Stack>
      )}
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
        {writesEnabled ? action : `Calendar writes are off: nothing is written yet. ${action}`}
      </Typography>
    </Box>
  )
}

function Fact({ label, value }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>{dash(value)}</Typography>
    </Box>
  )
}

/** One event of the run: its matched POs, the Calendar lines it would show and what needs review. */
export default function PurchasingEventDrawer({ event, writesEnabled = false, onClose, onApprove }) {
  const status = EVENT_STATUS[event.status]
  return (
    <Drawer anchor="right" open onClose={onClose} slotProps={{ paper: { sx: { width: { xs: '100%', md: 860 } } } }}>
      <Box sx={{ p: 3 }}>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-start', justifyContent: 'space-between', mb: 2 }}>
          <Box>
            <Typography variant="overline" color="text.secondary">{formatDay(event.date)}</Typography>
            <Typography variant="h6" sx={{ fontWeight: 800 }}>{event.title}</Typography>
            <Stack direction="row" spacing={1} sx={{ mt: 1, flexWrap: 'wrap' }}>
              <Chip size="small" color={status.color} label={status.label} />
              {!event.inWindow && <Chip size="small" variant="outlined" label="Beyond 21 days (DM gaps only)" />}
              {event.hwReportExcluded && (
                <Tooltip title="KB Home Inland Empire, KB Home Los Angeles and Olson are left out of the HW reports; notes and back orders still apply.">
                  <Chip size="small" variant="outlined" label="Left out of HW reports" />
                </Tooltip>
              )}
            </Stack>
          </Box>
          <IconButton aria-label="Close" onClick={onClose}><CloseRoundedIcon /></IconButton>
        </Stack>

        <Stack direction="row" spacing={4} sx={{ flexWrap: 'wrap', rowGap: 1.5, mb: 3 }}>
          <Fact label="Builder" value={event.builderName} />
          <Fact label="Job" value={event.jobCode} />
          <Fact label="Community" value={event.community} />
          <Fact label="Phase" value={event.phaseCode} />
          <Fact label="Building" value={event.building} />
          <Fact label="Lots" value={(event.lots ?? []).join(', ')} />
        </Stack>

        <Typography variant="subtitle2" sx={{ fontWeight: 800, mb: 1 }}>Calendar purchasing lines (preview)</Typography>
        {event.lines.length ? (
          <Box component="pre" sx={{ ...monoSx, mb: 3 }}>
            {event.lines.map((line) => line.text).join('\n')}
          </Box>
        ) : (
          <Alert severity="info" sx={{ mb: 3 }}>
            {event.stageType === 'DM'
              ? 'No INT or EXT purchase order for this event: no line would be written.'
              : 'No HW, bath accessories or medicine cabinet purchase order for this event: no line would be written.'}
          </Alert>
        )}

        <GoogleSection event={event} writesEnabled={writesEnabled} />

        {event.review.length > 0 && (
          <Box sx={{ mb: 3 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 800, mb: 1 }}>Needs review</Typography>
            <Stack spacing={1}>
              {event.review.map((item) => (
                <Alert
                  key={`${item.kind}-${item.rows.join(',')}`}
                  severity="warning"
                  action={item.suggestion && (
                    <Button color="inherit" size="small" onClick={() => onApprove(item.suggestion, event)}>Approve</Button>
                  )}
                >
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>{REVIEW_KIND[item.kind] ?? item.kind}</Typography>
                  <Typography variant="body2">{item.message}</Typography>
                  <Typography variant="caption" color="text.secondary">Purchasing Log rows {item.rows.join(', ')}</Typography>
                </Alert>
              ))}
            </Stack>
          </Box>
        )}

        <Divider sx={{ mb: 2 }} />
        <Typography variant="subtitle2" sx={{ fontWeight: 800, mb: 1 }}>
          Matched Purchasing Log rows ({event.pos.length})
        </Typography>
        {event.pos.length ? (
          <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>PO#</TableCell>
                  <TableCell>Material</TableCell>
                  <TableCell>Vendor</TableCell>
                  <TableCell>Vendor date</TableCell>
                  <TableCell>Received</TableCell>
                  <TableCell>Note</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell>Job # · Lots</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {event.pos.map((po) => {
                  const poStatus = PO_STATUS[po.status]
                  return (
                    <TableRow key={po.row} sx={{ verticalAlign: 'top', opacity: po.display ? 1 : 0.75 }}>
                      <TableCell sx={{ color: 'primary.main', fontWeight: 700, whiteSpace: 'nowrap' }}>
                        {dash(po.poNumber)}
                        <Typography variant="caption" color="text.secondary" component="div">row {po.row}</Typography>
                      </TableCell>
                      <TableCell>
                        {po.material}
                        {po.display && <Typography variant="caption" color="text.secondary" component="div">{po.display}</Typography>}
                      </TableCell>
                      <TableCell>{dash(po.vendor)}</TableCell>
                      <TableCell sx={{ whiteSpace: 'nowrap', ...(!po.vendorDateValid && po.vendorDate && { color: 'error.main' }) }}>
                        {dash(po.vendorDate)}
                      </TableCell>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>{dash(po.receivedDate)}</TableCell>
                      <TableCell>{dash(po.note)}</TableCell>
                      <TableCell>
                        <Chip size="small" variant={po.status === 'COMPLETE' ? 'filled' : 'outlined'} color={poStatus.color} label={poStatus.label} />
                        {po.backOrderDetailsMissing && (
                          <Typography variant="caption" color="error" component="div">BO details missing</Typography>
                        )}
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2">{po.jobNumber}</Typography>
                        <Typography variant="caption" color="text.secondary" component="div">{dash(po.lots)}</Typography>
                        <Typography variant="caption" color="text.secondary" component="div">
                          {MATCH_BASIS[po.basis]} · {LOT_RELATION[po.lotRelation]}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </TableContainer>
        ) : (
          <Typography variant="body2" color="text.secondary">No Purchasing Log row matched this event.</Typography>
        )}
      </Box>
    </Drawer>
  )
}
