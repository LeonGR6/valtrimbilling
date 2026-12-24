import { useRef, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  TextField,
} from '@mui/material'

import ChangeOrderReopenSummary from '../components/ChangeOrderReopenSummary.jsx'
import {
  CHANGE_ORDER_CANCEL_REASON_MAX,
  moveReasonProblem,
  toSetStatusRpc,
} from '../services/changeOrderRecord.js'
import {
  deleteChangeOrder,
  getChangeOrderReopenPreview,
  setChangeOrderStatus,
} from '../services/changeOrderRepository.js'

/** What deleting is, shaped like a move so one dialog and one code path serve both. */
export const DELETE_MOVE = { to: 'DELETE', label: 'Delete', confirm: true, remove: true }

const CONFIRM_TEXT = {
  APPROVED: 'Once it is approved its lines can no longer be edited. Only an Admin or Extra / Change Orders can cancel it afterwards.',
  CANCELLED: 'A cancelled Extra / Change Order cannot be edited or reopened. It stays in the list with the reason.',
  DELETE: 'A Draft is deleted for good, with its lines and its history. It cannot be undone.',
  DELETE_CANCELLED: 'It is deleted for good, with its lines, its charges and its history. Keep it cancelled if you want the record. It cannot be undone.',
}

const dialogTitle = (move, number) => {
  if (move?.reopen) return `Move ${number} back to Draft?`
  if (move?.to === 'CANCELLED') return `Cancel ${number}?`
  if (move?.to === 'DELETE') return `Delete ${number}?`
  return `Approve ${number}?`
}

/**
 * Moving an Extra / CO between statuses, or deleting a Draft, from wherever a button or a menu asks for it.
 * `startMove(order, move)` does the move at once or opens the confirmation (approving, cancelling with a
 * reason, moving an approved one back to Draft with a reason after reading what that changes, deleting);
 * `dialog` is that confirmation, to be put in the page. `onChanged(order, move)` runs
 * after a move was done; `onError(message)` receives what went wrong with a move that was made without
 * asking first. A refusal inside the dialog is shown there.
 */
export function useChangeOrderMoves({ onChanged, onError }) {
  const [confirming, setConfirming] = useState(null)
  const [reason, setReason] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dialogError, setDialogError] = useState('')
  // What moving back to Draft changes: { loading, error, data }; read when the dialog opens.
  const [preview, setPreview] = useState(null)
  const previewFor = useRef(0)

  const order = confirming?.order
  const move = confirming?.move
  const reasonProblem = move?.needsReason && attempted ? moveReasonProblem(reason, move.to) : ''
  const blocked = Boolean(move?.reopen)
    && (!preview || preview.loading || Boolean(preview.error) || preview.data.blockers.length > 0)

  const closeDialog = () => {
    if (busy) return
    previewFor.current += 1
    setConfirming(null)
    setReason('')
    setAttempted(false)
    setDialogError('')
    setPreview(null)
  }

  const readPreview = (target) => {
    previewFor.current += 1
    const asked = previewFor.current
    setPreview({ loading: true, error: '', data: null })
    getChangeOrderReopenPreview(target.id)
      .then((data) => {
        if (previewFor.current === asked) setPreview({ loading: false, error: '', data })
      })
      .catch((error) => {
        if (previewFor.current === asked) setPreview({ loading: false, error: error.message, data: null })
      })
  }

  const apply = async (target, targetMove) => {
    if (targetMove.needsReason && moveReasonProblem(reason, targetMove.to)) {
      setAttempted(true)
      return
    }

    setBusy(true)
    setDialogError('')
    onError('')
    try {
      if (targetMove.remove) {
        await deleteChangeOrder(target.id)
      } else {
        await setChangeOrderStatus(toSetStatusRpc(target.id, targetMove.to, targetMove.needsReason ? reason : ''))
      }
      setBusy(false)
      setConfirming(null)
      setReason('')
      setAttempted(false)
      setPreview(null)
      await onChanged(target, targetMove)
    } catch (error) {
      setBusy(false)
      // Someone may have moved it already: show what the database says and what it is now.
      if (targetMove.confirm) setDialogError(error.message)
      else onError(error.message)
      // Whatever stopped it may be listed now.
      if (targetMove.reopen) readPreview(target)
      await onChanged(target, null)
    }
  }

  const startMove = (target, targetMove) => {
    if (!targetMove.confirm) return apply(target, targetMove)
    setConfirming({ order: target, move: targetMove })
    if (targetMove.reopen) readPreview(target)
    return undefined
  }

  const dialog = (
    <Dialog
      open={Boolean(confirming)}
      onClose={closeDialog}
      fullWidth
      maxWidth={move?.reopen ? 'sm' : 'xs'}
      aria-labelledby="change-order-confirm-title"
    >
      <DialogTitle id="change-order-confirm-title">
        {dialogTitle(move, order?.number)}
      </DialogTitle>
      <DialogContent>
        {move?.reopen ? (
          <Box sx={{ mb: 2 }}>
            <ChangeOrderReopenSummary preview={preview ?? { loading: true }} />
          </Box>
        ) : (
          <DialogContentText sx={{ mb: move?.needsReason ? 2 : 0 }}>
            {CONFIRM_TEXT[move?.to === 'DELETE' && order?.status === 'CANCELLED' ? 'DELETE_CANCELLED' : move?.to]}
          </DialogContentText>
        )}
        {dialogError && <Alert severity="error" sx={{ mb: 2 }}>{dialogError}</Alert>}
        {move?.needsReason && (
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={2}
            size="small"
            label={move.reopen ? 'Why does it go back to Draft?' : 'Reason for cancelling'}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            error={Boolean(reasonProblem)}
            helperText={reasonProblem || `${reason.trim().length} / ${CHANGE_ORDER_CANCEL_REASON_MAX}`}
          />
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button color="inherit" onClick={closeDialog} disabled={busy}>
          Keep it as is
        </Button>
        <Button
          variant="contained"
          disableElevation
          color={move?.to === 'CANCELLED' || move?.to === 'DELETE' ? 'error' : move?.reopen ? 'warning' : 'primary'}
          disabled={busy || blocked}
          onClick={() => apply(order, move)}
        >
          {busy ? 'Saving…' : move?.label}
        </Button>
      </DialogActions>
    </Dialog>
  )

  return { busy, startMove, dialog }
}
