import { useState } from 'react'
import { Alert, Box, Button, Table, TableBody, TableCell, TableHead, TableRow } from '@mui/material'
import { formatCurrency } from '../../utils/drawInvoiceFormatters.js'
import { formatSignedCurrency } from '../../utils/invoiceDifference.js'

const lotsOf = (count) => (count === 1 ? 'this Lot' : `these ${count} Lots`)

/**
 * Whether a Package matches the builder's POs from Hyphen, in one sentence, with the Lots behind a button. `check`
 * comes from `compareWithHyphen`; `willFill` when the invoice will come with the difference filled in.
 */
export default function HyphenPackageNotice({ check, error = '', willFill = false }) {
  const [open, setOpen] = useState(false)
  if (error) return <Alert severity="info">The builder&apos;s POs from Hyphen could not be checked ({error}).</Alert>
  if (!check) return null

  const withPo = check.lots.length - check.missing.length
  const same = check.difference === 0
  // The Plan prices and the Options can also cancel each other out.
  const reasons = [
    check.planDifference !== 0 && `Plan prices ${formatSignedCurrency(check.planDifference)}`,
    check.optionsDifference !== 0 && `Options ${formatSignedCurrency(check.optionsDifference)}`,
  ].filter(Boolean)

  return (
    <Alert
      severity={same && reasons.length === 0 ? 'success' : 'warning'}
      action={<Button color="inherit" size="small" onClick={() => setOpen((value) => !value)}>{open ? 'Hide Lots' : 'See Lots'}</Button>}
      sx={{ '& .MuiAlert-message': { flex: 1 } }}
    >
      {same ? (
        <>The builder&apos;s POs for {lotsOf(withPo)} match this Package: <strong>{formatCurrency(check.hyphen)}</strong>.</>
      ) : (
        <>
          The builder&apos;s POs for {lotsOf(withPo)} add up to <strong>{formatCurrency(check.hyphen)}</strong>,{' '}
          <strong>{formatCurrency(Math.abs(check.difference))} {check.difference > 0 ? 'more' : 'less'}</strong> than this Package.
        </>
      )}
      {reasons.length > 0 && ` ${reasons.join(', ')}.`}
      {check.missing.length > 0 && ` No PO yet for Lot${check.missing.length === 1 ? '' : 's'} ${check.missing.join(', ')}.`}
      {willFill && ' The invoice will come with the difference filled in.'}
      {open && (
        <Box sx={{ overflowX: 'auto', mt: 1 }}>
          <Table size="small" aria-label="Package and builder's POs by Lot" sx={{ '& td, & th': { color: 'inherit' } }}>
            <TableHead>
              <TableRow>
                <TableCell>Lot</TableCell>
                <TableCell>PO</TableCell>
                <TableCell align="right">Package</TableCell>
                <TableCell align="right">PO amount</TableCell>
                <TableCell align="right">Difference</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {check.lots.map((lot) => (
                <TableRow key={lot.lotId}>
                  <TableCell>{lot.lotNumber}</TableCell>
                  <TableCell>{lot.hasPo ? lot.poNumbers.join(', ') : 'No PO yet'}</TableCell>
                  <TableCell align="right">{formatCurrency(lot.app)}</TableCell>
                  <TableCell align="right">{lot.hasPo ? formatCurrency(lot.hyphen) : '—'}</TableCell>
                  <TableCell align="right">
                    {!lot.hasPo ? '—' : lot.difference === 0 ? 'Same' : formatSignedCurrency(lot.difference)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
    </Alert>
  )
}
