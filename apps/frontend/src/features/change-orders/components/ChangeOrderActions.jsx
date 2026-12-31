import { Link as RouterLink, useNavigate } from 'react-router-dom'
import { Button } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'

import { useAuth } from '../../auth/context/useAuth.js'
import { DELETE_MOVE, useChangeOrderMoves } from '../hooks/useChangeOrderMoves.jsx'
import { changeOrderActions, changeOrderMoveNotice } from '../services/changeOrderRecord.js'

/**
 * What can be done with an Extra / CO from its page: edit it and move it between statuses. Only what the
 * person's role may do is shown, and approving or cancelling asks first (cancelling also asks why).
 * `onChanged` reads the Extra / CO again after a move; `onError` receives what went wrong with a move
 * that was made straight from a button.
 */
export default function ChangeOrderActions({ order, onChanged, onError }) {
  const toast = useToast()
  const { profile } = useAuth()
  const navigate = useNavigate()
  const { canEdit, canDelete, moves: allMoves } = changeOrderActions(order.status, profile?.roles)
  // With a Package an approved one can neither be cancelled nor go back to Draft: its invoice card says so.
  const moves = order.status === 'APPROVED' && order.invoicePackageId ? [] : allMoves
  // Once deleted there is no page to stay on: back to the list.
  const { busy, startMove, dialog } = useChangeOrderMoves({
    onChanged: (target, move) => {
      if (!move?.remove) return onChanged(target, move)
      toast(changeOrderMoveNotice(target.number, move.to))
      return navigate('/change-orders')
    },
    onError,
  })

  if (!canEdit && !canDelete && moves.length === 0) return null

  const primary = moves.find((move) => move.to === 'APPROVED' && order.status === 'PENDING')
    ?? moves.find((move) => move.to === 'PENDING')

  return (
    <>
      {canEdit && (
        <Button
          component={RouterLink}
          to={`/change-orders/${order.id}/edit`}
          variant="outlined"
          color="inherit"
          disabled={busy}
        >
          Edit
        </Button>
      )}
      {moves.map((move) => {
        const cancelling = move.to === 'CANCELLED'
        return (
          <Button
            key={move.to}
            variant={move === primary ? 'contained' : cancelling ? 'text' : 'outlined'}
            color={cancelling ? 'error' : move === primary ? 'primary' : 'inherit'}
            disableElevation
            disabled={busy}
            onClick={() => startMove(order, move)}
          >
            {move.label}
          </Button>
        )
      })}
      {canDelete && (
        <Button color="error" disabled={busy} onClick={() => startMove(order, DELETE_MOVE)}>
          Delete
        </Button>
      )}
      {dialog}
    </>
  )
}
