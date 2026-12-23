import { useMemo } from 'react'
import { Alert, AlertTitle, Box, Link, Typography } from '@mui/material'

import { formatCurrency } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { describeLotChangeOrderEvent, groupPackageLotChangeOrders } from '../utils/packageLotChangeOrders.js'

/**
 * On Create Package and on the page of a Package: the Lots it bills that already have an approved Extra / CO,
 * saved before the Sequence Sheet had them ("Lot 99"), with its amount and the event it goes with (EXT, DM, HW).
 * It only tells: the Package does not change. Each Extra / CO opens in a new tab, so the Package being made is
 * not lost. `rows` as `toPackageLotChangeOrderRow`; nothing is shown without rows.
 */
export default function PackageLotChangeOrdersNotice({ rows, error = '' }) {
  const items = useMemo(() => groupPackageLotChangeOrders(rows), [rows])

  if (error) return <Alert severity="warning">{error}</Alert>
  if (items.length === 0) return null

  const lots = new Set(items.map((item) => item.lotId)).size
  return (
    <Alert severity="info" aria-label="Lots with an approved Extra / Change Order">
      <AlertTitle sx={{ fontWeight: 700 }}>
        {lots === 1 ? 'A Lot of this Package already has' : `${lots} Lots of this Package already have`} an approved
        Extra / Change Order
      </AlertTitle>
      <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'grid', gap: 0.5 }}>
        {items.map((item) => (
          <Typography key={item.key} component="li" variant="body2">
            <strong>Lot {item.lotNumber}</strong> already has{' '}
            <Link
              href={`/change-orders/${item.changeOrderId}`}
              target="_blank"
              rel="noopener"
              underline="hover"
              sx={{ fontWeight: 700 }}
            >
              {item.number}
            </Link>
            {item.poCoNumber && <> (PO / CO # {item.poCoNumber})</>} approved for{' '}
            <strong>{formatCurrency(item.amount)}</strong>, and it {describeLotChangeOrderEvent(item)}.
            {item.scopes.length > 0 && (
              <Typography component="span" variant="body2" color="textSecondary">
                {' '}{item.scopes.join(' · ')}
              </Typography>
            )}
          </Typography>
        ))}
      </Box>
    </Alert>
  )
}
