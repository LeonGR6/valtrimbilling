import { Box, Button, Dialog, DialogContent, DialogTitle, IconButton, Stack } from '@mui/material'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import EventBusyRoundedIcon from '@mui/icons-material/EventBusyRounded'
import EventRepeatRoundedIcon from '@mui/icons-material/EventRepeatRounded'
import { useAuth } from '../../auth/context/useAuth.js'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import {
  buildVisitCancel, canChangeVisit, changedSinceOpened, currentVisit, requestPlanningForMove, requestsPlanningForMove,
  visitCancelledNotice, visitMovedNotice,
} from '../utils/customerServiceVisitChanges.js'
import CancelVisitDialog from './CancelVisitDialog.jsx'
import OpenedVersionAlert from './OpenedVersionAlert.jsx'
import ProposalDraftPlanner from './ProposalDraftPlanner.jsx'

// The planner reports unsaved changes; while moving there is no draft to keep.
const ignoreDirty = () => {}
const ignoreSave = () => {}

// Move visit and Cancel visit (Reschedule block, 27 Nov 2026), live or in test mode, until
// the visit's window ends (decision P2). The Calendar passes these buttons to the visit panel,
// so the panel does not import the planner (the planner's day agenda shows the same panel).
// onOpen({ mode: 'MOVE' | 'CANCEL', request }) opens VisitChangeDialogs with the request as
// it is now.
export default function VisitChangeActions({ requestId, onOpen }) {
  const { requests } = useCustomerServicePrototype()
  const request = requests.find((entry) => String(entry.id) === String(requestId))
  if (!request || !canChangeVisit(request)) return null
  return (
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', '& > *': { flex: '1 1 140px' } }}>
      <Button variant="contained" startIcon={<EventRepeatRoundedIcon />} onClick={() => onOpen({ mode: 'MOVE', request })}>
        Move visit
      </Button>
      <Button variant="outlined" color="error" startIcon={<EventBusyRoundedIcon />}
        onClick={() => onOpen({ mode: 'CANCEL', request })}>
        Cancel visit
      </Button>
    </Stack>
  )
}

// The Move visit and Cancel visit windows. They live outside the visit panel, which closes when
// the visit leaves the Calendar, and keep the version they opened with: if someone else moves
// or cancels the visit, or its window ends, they stay open with what was typed and say so
// (finding H-15, 14 Dec 2026). Moving opens the planner over the whole screen with the visit
// freed from its own slot; the coordinator picks the day agreed with the customer.
// change: { mode, request } or null; onUseLatest(request) swaps in the latest version;
// onChanged(notice) runs after either change, with what to tell the coordinator.
export function VisitChangeDialogs({ change, onUseLatest, onClose, onChanged }) {
  const { requests, technicians, cancelVisit } = useCustomerServicePrototype()
  const { profile } = useAuth()
  if (!change) return null
  const { mode, request } = change
  const latest = requests.find((entry) => String(entry.id) === String(request.id)) ?? null
  const changed = changedSinceOpened(request, latest, { action: 'visit' })
  const notice = <OpenedVersionAlert change={changed} onUseLatest={() => onUseLatest(latest)} />
  if (mode === 'MOVE') {
    return (
      <Dialog open fullScreen onClose={onClose}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box sx={{ flex: 1 }}>Move visit · {request.requestNumber}</Box>
          <IconButton onClick={onClose} aria-label="Close without moving"><CloseRoundedIcon /></IconButton>
        </DialogTitle>
        <DialogContent dividers>
          {changed && <Box sx={{ mb: 2 }}>{notice}</Box>}
          <ProposalDraftPlanner
            request={requestPlanningForMove(request)} requests={requestsPlanningForMove(requests, request)}
            technicians={technicians} savedDraft={null} onSave={ignoreSave} onDirtyChange={ignoreDirty}
            moving={{ request, previous: currentVisit(request), blocked: Boolean(changed) }}
            onMoved={(result, values) => {
              onClose()
              onChanged(visitMovedNotice(request.requestNumber, values.date, result))
            }} />
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <CancelVisitDialog request={request} requests={requests} senderEmail={profile?.email ?? ''} onClose={onClose}
      notice={changed ? notice : null}
      onCancel={async (choice) => {
        const result = await cancelVisit(buildVisitCancel({ request, ...choice }))
        onClose()
        onChanged(visitCancelledNotice(request.requestNumber, result))
      }} />
  )
}
