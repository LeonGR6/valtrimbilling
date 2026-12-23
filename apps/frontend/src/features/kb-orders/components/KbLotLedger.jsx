import { useEffect, useRef, useState } from 'react'
import { Box, Button, Link, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material'

import { focusRingSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { formatDay, formatMoment, formatMoney } from '../../../utils/format.js'
import { OPTION_STATE } from '../services/kbHouse.js'
import { foldOptions, lotLedger } from '../services/kbLotStory.js'
import { describeKbChange, orderState } from '../services/kbOrderRecord.js'
import { Difference, StatusChip } from './KbBits.jsx'
import KbPdfButton from './KbPdfButton.jsx'

const number = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', verticalAlign: 'top' }
const amount = (value) => (value === null || value === undefined ? '—' : formatMoney(value))
// The parts of a Draw hang from it.
const indent = { ml: 1, pl: 2, borderLeft: 2, borderColor: 'divider' }
const wide = { display: { xs: 'none', sm: 'table-cell' } }

/** An order in one line, with its PDF and what KB Home did to it. The one the person clicked is marked and in view. */
function OrderLine({ order, focused, onOpenPdf, children }) {
  const ref = useRef(null)
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [focused])
  return (
    <Box
      ref={ref} aria-current={focused || undefined}
      sx={{ borderRadius: 1, scrollMarginBlock: 8, ...(focused && { bgcolor: 'primary.light', px: 1, mx: -1 }) }}
    >
      {children}
      <Stack direction="row" spacing={0.75} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', minHeight: 30 }}>
        <KbPdfButton order={order} onOpen={onOpenPdf} />
        <Link component="button" type="button" variant="body2" onClick={() => onOpenPdf(order.orderNumber)} sx={focusRingSx}>{order.orderNumber}</Link>
        <Typography variant="body2" color="textSecondary">sent {formatDay(order.dateSent, { empty: '—' })}</Typography>
        {order.attention && <StatusChip meta={orderState(order)} />}
      </Stack>
      {order.notes.map((note) => (
        <Typography key={note} variant="body2" color="warning" sx={{ fontWeight: 600 }}>{note}</Typography>
      ))}
      {order.changes.map((change) => (
        <Typography key={`${change.at}-${change.kind}`} variant="caption" color="textSecondary" component="div">
          {formatMoment(change.at)}: {describeKbChange(change)}
        </Typography>
      ))}
    </Box>
  )
}

/** The amounts of a line. On a phone the difference goes under the KB Home amount. */
function Amounts({ valtrim, kb, result, strong = false }) {
  const sx = { ...number, fontWeight: strong ? 700 : 400 }
  return (
    <>
      <TableCell align="right" sx={sx}>{valtrim}</TableCell>
      <TableCell align="right" sx={sx}>
        {kb}
        <Box sx={{ display: { xs: 'block', sm: 'none' }, fontSize: 12 }}>{result}</Box>
      </TableCell>
      <TableCell align="right" sx={{ ...sx, ...wide }}>{result}</TableCell>
    </>
  )
}

/** One part of the Draw that carries the Options: the base of the house, or an Option. */
function Part({ title, name, valtrim, kb, result, ok = true, last }) {
  return (
    <TableRow sx={{ '& > td': { py: 0.75, verticalAlign: 'top', ...(!last && { borderBottomStyle: 'dashed' }) } }}>
      <TableCell>
        <Box sx={indent}>
          <Typography variant="body2" sx={{ fontWeight: ok ? 400 : 700 }}>{title}</Typography>
          {name && <Typography variant="caption" color="textSecondary" component="div">{name}</Typography>}
        </Box>
      </TableCell>
      <Amounts
        valtrim={valtrim} kb={kb}
        result={<Box component="span" sx={{ color: ok ? 'text.secondary' : 'error.main', fontWeight: ok ? 400 : 700 }}>{result}</Box>}
      />
    </TableRow>
  )
}

const quantityOf = ({ kbQuantity, valtrimQuantity }) => (Math.max(kbQuantity ?? 1, valtrimQuantity ?? 1) > 1
  ? ` (Valtrim × ${valtrimQuantity ?? 0}, KB Home × ${kbQuantity ?? 0})` : '')

function optionResult({ state, kb, valtrim }) {
  return state === 'DIFFERENT' ? <Difference value={kb - valtrim} /> : OPTION_STATE[state].label
}

/** What the Draw with the Options is made of: against the PDF when it is here, or only what Valtrim has. */
function OptionParts({ lot, draw, options, pdf, onOpenPdf }) {
  const [open, setOpen] = useState(false)
  if (pdf?.state === 'READY') {
    const { shown, folded } = foldOptions(pdf.options)
    const parts = open ? pdf.options : shown
    return (
      <>
        <Part
          title="Base house" valtrim={amount(pdf.base.valtrim)} kb={amount(pdf.base.kb)} ok={pdf.base.state !== 'DIFFERENT'}
          result={pdf.base.state === 'UNKNOWN' ? 'Not compared' : <Difference value={pdf.base.kb - pdf.base.valtrim} />}
          last={parts.length === 0 && folded.length === 0}
        />
        {parts.map((option, at) => (
          <Part
            key={option.code} title={option.code} name={`${option.name}${quantityOf(option)}`} valtrim={amount(option.valtrim)} kb={amount(option.kb)}
            result={optionResult(option)} ok={OPTION_STATE[option.state].ok} last={at === parts.length - 1 && folded.length === 0}
          />
        ))}
        {folded.length > 0 && (
          <TableRow>
            <TableCell colSpan={4} sx={{ py: 0.5 }}>
              <Button size="small" sx={{ ml: 2 }} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
                {open ? 'Show only what is different' : `Show the ${folded.length} Options that are right`}
              </Button>
            </TableCell>
          </TableRow>
        )}
      </>
    )
  }
  const missing = pdf?.missing ?? []
  return (
    <>
      {options.length > 0 && draw.expected !== null && lot.options !== null && (
        <Part title="Base house" valtrim={amount(draw.expected - lot.options)} kb="" result="" />
      )}
      {options.map((option, at) => (
        <Part
          key={`${option.code}-${option.name}`} title={option.code} name={`${option.name}${option.quantity > 1 ? ` × ${option.quantity}` : ''}`}
          valtrim={option.price === null ? 'No price' : formatMoney(option.price * option.quantity)} kb="" result=""
          last={at === options.length - 1 && missing.length === 0}
        />
      ))}
      {missing.length > 0 && (
        <TableRow>
          <TableCell colSpan={4}>
            <Typography variant="body2" color="textSecondary" sx={indent}>
              KB Home lists each Option in the PDF of this order.{' '}
              <Link component="button" type="button" variant="body2" onClick={() => onOpenPdf(missing[0])} sx={{ ...focusRingSx, verticalAlign: 'baseline' }}>Open it to compare them</Link>
            </Typography>
          </TableCell>
        </TableRow>
      )}
    </>
  )
}

function DrawRows({ lot, draw, options, pdf, focus, onOpenPdf }) {
  return (
    <>
      <TableRow sx={{ '& > td': { verticalAlign: 'top', ...(draw.options && { borderBottomStyle: 'dashed' }) } }}>
        <TableCell>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>Draw {draw.draw}</Typography>
          <Typography variant="caption" color="textSecondary" component="div">
            {draw.name}, {draw.percentage}%{draw.options ? ' plus the Options' : ''}
          </Typography>
          {draw.paidBy.map((order) => (
            <OrderLine key={order.orderNumber} order={order} focused={order.orderNumber === focus} onOpenPdf={onOpenPdf} />
          ))}
          {draw.orders > 1 && <Typography variant="body2" color="warning" sx={{ fontWeight: 600 }}>{draw.orders} orders for the same Draw</Typography>}
        </TableCell>
        <Amounts
          strong valtrim={amount(draw.expected)} kb={draw.state === 'NONE' ? <Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>No order</Box> : amount(draw.kb)}
          result={draw.state === 'NONE' ? '' : <Difference value={draw.expected === null ? null : draw.kb - draw.expected} />}
        />
      </TableRow>
      {draw.options && <OptionParts lot={lot} draw={draw} options={options} pdf={pdf} onOpenPdf={onOpenPdf} />}
    </>
  )
}

/**
 * The Lot as KB Home pays it: each Draw with its order, and the Draw that carries the Options opened line by line.
 * `focus`: the order the person came from.
 */
export default function KbLotLedger({ lot, detail, focus, onOpenPdf }) {
  const { draws, others } = lotLedger(lot, detail.orders)
  return (
    <>
      {draws.length > 0 && (
        <TableContainer>
          <Table size="small" aria-label="Draws and Options, Valtrim against KB Home" sx={{ '& .MuiTableCell-root': { px: { xs: 1, sm: 1.5 } }, '& td:first-of-type, & th:first-of-type': { pl: 0 }, '& td:last-of-type, & th:last-of-type': { pr: 0 } }}>
            <TableHead sx={{ '& th': { color: 'text.secondary', fontWeight: 600, whiteSpace: 'nowrap' } }}>
              <TableRow>
                <TableCell sx={{ width: '100%' }}>What KB Home pays</TableCell>
                <TableCell align="right">Valtrim</TableCell>
                <TableCell align="right">KB Home</TableCell>
                <TableCell align="right" sx={wide}>Difference</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {draws.map((draw) => (
                <DrawRows key={draw.draw} lot={lot} draw={draw} options={detail.options} pdf={detail.pdf} focus={focus} onOpenPdf={onOpenPdf} />
              ))}
              <TableRow sx={{ '& > td': { borderBottom: 0, borderTop: 2, borderTopColor: 'divider' } }}>
                <TableCell sx={{ fontWeight: 700, verticalAlign: 'top' }}>Total</TableCell>
                <Amounts strong valtrim={amount(lot.expected)} kb={amount(lot.kb)} result={<><Difference value={lot.difference} />{draws.some(({ state }) => state === 'NONE') && draws.some(({ state }) => state !== 'NONE') && <Typography variant="caption" color="textSecondary" component="div">so far</Typography>}</>} />
              </TableRow>
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {others.length > 0 && (
        <Box component="section" sx={{ mt: draws.length ? 3 : 0 }}>
          <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700, mb: 0.5 }}>{draws.length ? 'Other orders' : 'KB Home orders'}</Typography>
          <Stack sx={{ '& > *': { py: 1, borderTop: 1, borderColor: 'divider' } }}>
            {others.map((order) => (
              <OrderLine key={order.orderNumber} order={order} focused={order.orderNumber === focus} onOpenPdf={onOpenPdf}>
                <Stack direction="row" spacing={2} sx={{ justifyContent: 'space-between' }}>
                  <Typography variant="body2" sx={{ fontWeight: 600, textDecoration: order.goneAt ? 'line-through' : undefined }}>
                    {order.description}{order.type !== 'Work Order' ? ` (${order.type})` : ''}
                  </Typography>
                  <Typography variant="body2" sx={{ ...number, fontWeight: 600 }}>{formatMoney(order.amount)}</Typography>
                </Stack>
              </OrderLine>
            ))}
          </Stack>
        </Box>
      )}
    </>
  )
}
