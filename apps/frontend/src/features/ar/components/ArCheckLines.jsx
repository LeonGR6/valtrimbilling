import { Box, IconButton, Link, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Tooltip, Typography } from '@mui/material'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'

import { catalogTableSx, focusRingSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { formatUsd } from '../../../utils/format.js'
import { describeTarget, lineBalances, parseAmount } from '../services/arRecord.js'
import { Money } from './ArBits.jsx'

function After({ balance }) {
  if (balance.after === null) return <Box component="span" sx={{ color: 'text.disabled' }}>—</Box>
  if (balance.after === 0) return <Box component="span" sx={{ color: 'success.dark' }}>Paid in full</Box>
  return <Box component="span" sx={{ color: balance.after > 0 ? 'error.main' : 'warning.dark', fontWeight: 600 }}>{formatUsd(Math.abs(balance.after) / 100)} {balance.after > 0 ? 'missing' : 'over'}</Box>
}

/** The amounts of one match, Lot by Lot. `all`: every line of the check, as two can pay the same thing. */
export default function ArCheckLines({ ledger, all, lines, editable, showAfter, onChange, onPick }) {
  const everyBalance = lineBalances(ledger, all.map((line) => ({ ...line, amount: parseAmount(line.amount) ?? 0 })))
  const balances = lines.map((line) => everyBalance[all.findIndex((item) => item.key === line.key)])
  const update = (key, change) => onChange(all.map((line) => (line.key === key ? { ...line, ...change } : line)))
  return (
    <TableContainer>
      <Table size="small" sx={catalogTableSx}>
        <TableHead><TableRow><TableCell>Pays</TableCell><TableCell align="right">Amount</TableCell>{showAfter && <TableCell align="right">After this check</TableCell>}{editable && <TableCell padding="none" aria-label="Actions" />}</TableRow></TableHead>
        <TableBody>
          {lines.map((line, index) => {
            const target = describeTarget(ledger, line)
            return (
              <TableRow key={line.key}>
                <TableCell>
                  <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                    {editable
                      ? <Tooltip title="Change what it pays"><Link component="button" type="button" underline="hover" onClick={() => onPick(line)} sx={{ fontWeight: 600, textAlign: 'left', ...focusRingSx }}>{target.title}</Link></Tooltip>
                      : <Typography variant="body2" sx={{ fontWeight: 600 }}>{target.title}</Typography>}
                  </Stack>
                </TableCell>
                <TableCell align="right">
                  {editable
                    ? (
                      <TextField
                        size="small" value={line.amount} onChange={(event) => update(line.key, { amount: event.target.value })} error={!parseAmount(line.amount)}
                        slotProps={{ htmlInput: { 'aria-label': `Amount for ${target.title}`, inputMode: 'decimal', style: { textAlign: 'right' } } }} sx={{ width: 122 }}
                      />
                    )
                    : <Money cents={Math.round(Number(line.amount) * 100)} />}
                </TableCell>
                {showAfter && <TableCell align="right"><Typography variant="body2"><After balance={balances[index]} /></Typography></TableCell>}
                {editable && (
                  <TableCell padding="none">
                    <Tooltip title="Take this line off"><IconButton size="small" aria-label={`Take off ${target.title}`} onClick={() => onChange(all.filter((item) => item.key !== line.key))}><DeleteOutlineRoundedIcon fontSize="small" /></IconButton></Tooltip>
                  </TableCell>
                )}
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
