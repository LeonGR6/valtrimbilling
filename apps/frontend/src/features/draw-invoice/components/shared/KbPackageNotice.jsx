import { useState } from 'react'
import { Alert, AlertTitle, Box, Button, Link, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material'
import KbOrderPdfDialog from '../../../kb-orders/components/KbOrderPdfDialog.jsx'
import { describeOption } from '../../../kb-orders/services/kbHouse.js'
import { formatCurrency } from '../../utils/drawInvoiceFormatters.js'
import { formatSignedCurrency } from '../../utils/invoiceDifference.js'

const readTime = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function rowNote(row) {
  if (row.state === 'GONE') return `KB Home took order ${row.orderNumbers.join(', ')} back`
  if (row.state === 'NOT_COMPARED') return 'Not compared'
  if (row.state === 'NO_ORDER') {
    return row.unknownOrders > 0 ? 'No order yet; the Lot has an order of an unknown Draw' : 'No order yet'
  }
  return [
    row.early && `House at stage ${row.early.stage}, paid at ${row.early.payStage}`,
    row.changedFrom !== null && `Changed from ${formatCurrency(row.changedFrom)}`,
    row.optionsNotBilled !== null && `KB Home includes ${formatCurrency(row.optionsNotBilled)} of Options this Package does not bill`,
    row.accepted && (row.accepted.rule
      ? `Accepted by the rule "${row.accepted.rule}"`
      : `Checked in KB Orders${row.accepted.by ? ` by ${row.accepted.by}` : ''}${row.accepted.note ? `: ${row.accepted.note}` : ''}`),
  ].filter(Boolean).join(' · ')
}

/** The order numbers, each one opening its PDF. */
function Orders({ numbers, onOpenPdf }) {
  return numbers.map((orderNumber, at) => (
    <span key={orderNumber}>
      {at > 0 && ', '}
      <Link component="button" type="button" color="inherit" title="Open the PDF" onClick={() => onOpenPdf(orderNumber)} sx={{ verticalAlign: 'baseline' }}>
        {orderNumber}
      </Link>
    </span>
  ))
}

function CellsTable({ rows, onOpenPdf }) {
  return (
    <Box sx={{ overflowX: 'auto', mt: 1 }}>
      <Table size="small" aria-label="Package and KB Home orders by Lot and Draw" sx={{ '& td, & th': { color: 'inherit' } }}>
        <TableHead>
          <TableRow>
            <TableCell>Lot</TableCell>
            <TableCell>Draw</TableCell>
            <TableCell>KB order</TableCell>
            <TableCell align="right">Package</TableCell>
            <TableCell align="right">KB Home</TableCell>
            <TableCell align="right">Difference</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => {
            const note = rowNote(row)
            return (
              <TableRow key={row.key}>
                <TableCell>{row.lotNumber}</TableCell>
                <TableCell>{row.drawNumber}</TableCell>
                <TableCell>
                  {row.kb === null ? note : <Orders numbers={row.orderNumbers} onOpenPdf={onOpenPdf} />}
                  {row.kb !== null && note && <Typography variant="caption" component="div">{note}</Typography>}
                  {row.optionDifferences.map((option) => (
                    <Typography key={option.code} variant="caption" component="div" sx={{ fontWeight: 600 }}>Option {describeOption(option)}</Typography>
                  ))}
                </TableCell>
                <TableCell align="right">{formatCurrency(row.app)}</TableCell>
                <TableCell align="right">{row.kb === null ? '—' : formatCurrency(row.kb)}</TableCell>
                <TableCell align="right" sx={{ fontWeight: row.state === 'DIFFERENT' ? 700 : undefined }}>
                  {row.kb === null ? '—' : row.state === 'SAME' ? 'Same' : formatSignedCurrency(row.difference)}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </Box>
  )
}

/**
 * Whether a Package matches the orders of the KB Home portal, with every Lot and Draw behind a button. `check` comes
 * from `compareWithKb`. It only tells: the invoice asks to tick what is not right (`kbReviewText`).
 */
export default function KbPackageNotice({ check, error = '' }) {
  const [open, setOpen] = useState(false)
  const [pdf, setPdf] = useState(null)
  if (error) return <Alert severity="info">The KB Home orders could not be checked ({error}).</Alert>
  if (!check) return null
  if (check.state !== 'READY') {
    return (
      <Alert severity="info">
        {check.state === 'NOT_LINKED'
          ? 'This Package is not compared with KB Home: no KB Home community is linked to this Job in KB Orders.'
          : 'This Package is not compared with KB Home: the community of this Job has not been read yet.'}
      </Alert>
    )
  }

  const { problems, told, rows, readAt, outdated } = check
  const severity = problems.length > 0 ? 'warning' : outdated || told.length > 0 ? 'info' : 'success'
  const ordered = rows.filter((row) => row.kb !== null).length

  return (
    <Alert
      severity={severity}
      action={rows.length > 0 && (
        <Button color="inherit" size="small" onClick={() => setOpen((value) => !value)}>{open ? 'Hide Lots' : 'See Lots'}</Button>
      )}
      sx={{ '& .MuiAlert-message': { flex: 1, minWidth: 0 } }}
    >
      <AlertTitle>{problems.length > 0 ? 'Check this Package with KB Home before you invoice it' : 'KB Home orders'}</AlertTitle>
      {problems.map((problem) => <div key={problem.kind}>{problem.text}</div>)}
      {ordered > 0 && (
        <div>
          {problems.length === 0 && 'The orders match this Package. '}
          {ordered < rows.length && `For the ${ordered} of ${rows.length} with an order: `}
          KB Home <strong>{formatCurrency(check.kb)}</strong>, this Package <strong>{formatCurrency(check.app)}</strong>
          {check.difference !== 0 && ` (${formatSignedCurrency(check.difference)})`}.
        </div>
      )}
      {told.map((text) => <div key={text}>{text}</div>)}
      {readAt && (
        <Typography variant="caption" component="div" sx={{ mt: 0.5 }}>
          Amounts before Retention and OCIP / WRAP; KB Home rounds each order to the dollar.{' '}
          KB Home as read {readTime.format(new Date(readAt))}.{outdated && ' It could not be read since, so this may be out of date.'}
        </Typography>
      )}
      {open && <CellsTable rows={rows} onOpenPdf={setPdf} />}
      {pdf && <KbOrderPdfDialog key={pdf} orderNumber={pdf} onClose={() => setPdf(null)} />}
    </Alert>
  )
}
