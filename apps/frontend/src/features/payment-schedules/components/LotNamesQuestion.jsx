import { useState } from 'react'
import { Alert, Box, Button, Stack, Typography } from '@mui/material'

import { describeLotNameChecks } from '../services/paymentScheduleLotNames.js'
import { formatMoney } from '../services/paymentScheduleRecord.js'

const SHOWN = 4

/**
 * Asks whether the Lots the PDF names in its own way ("001 ADU") are the ones the Job has under a number ("1.1").
 * `answer`: null (not answered yet), 'yes' or 'no'. It can be changed until the schedule is saved.
 */
export default function LotNamesQuestion({ suggestion, answer, readOnly, onAnswer }) {
  const [all, setAll] = useState(false)
  const { names } = suggestion
  const one = names.length === 1
  const example = `“${names[0].printed}” → Lot ${names[0].lot}`

  if (answer) {
    return (
      <Alert
        severity={answer === 'yes' ? 'success' : 'info'}
        action={!readOnly && <Button color="inherit" size="small" onClick={() => onAnswer(null)}>Change</Button>}
      >
        {answer === 'yes'
          ? `${one ? 'This Lot is' : `These ${names.length} Lots are`} saved with the number of the Job: ${example}${one ? '' : '…'}`
          : `${one ? 'This Lot stays' : `These ${names.length} Lots stay`} as printed. A Package will not find ${one ? 'its' : 'their'} amounts.`}
      </Alert>
    )
  }

  const shown = all ? names : names.slice(0, SHOWN)
  return (
    <Alert severity="warning">
      <Typography variant="body2" sx={{ fontWeight: 750 }}>
        {one ? 'Is this the same Lot?' : `Are these ${names.length} the same Lots?`}
      </Typography>
      <Typography variant="body2">
        The PDF names {one ? 'it' : 'them'} in another way than the Sequence Sheet of this Job:
      </Typography>
      <Box
        component="ul"
        sx={{ m: 0, my: 0.75, p: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 1.5, rowGap: 0.25 }}
      >
        {shown.map(({ printed, lot, total, price }) => (
          <Box component="li" key={printed} sx={{ display: 'contents' }}>
            <Typography variant="body2" component="span" sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
              {printed} → {lot}
            </Typography>
            <Typography variant="body2" component="span">
              {formatMoney(total)}
              {price !== null && Math.round(price * 100) !== Math.round(total * 100) && `, in the Job ${formatMoney(price)}`}
            </Typography>
          </Box>
        ))}
      </Box>
      {names.length > SHOWN && (
        <Button size="small" color="inherit" onClick={() => setAll((value) => !value)} sx={{ ml: -0.5, mb: 0.5 }}>
          {all ? 'Show less' : `Show all ${names.length}`}
        </Button>
      )}
      {describeLotNameChecks(suggestion).map((line) => (
        <Typography key={line} variant="body2">{line}</Typography>
      ))}
      {!readOnly && (
        <Stack direction="row" spacing={1} sx={{ mt: 1.25 }}>
          <Button size="small" variant="contained" disableElevation onClick={() => onAnswer('yes')}>
            {one ? 'Yes, it is the same' : 'Yes, they are the same'}
          </Button>
          <Button size="small" color="inherit" onClick={() => onAnswer('no')}>No</Button>
        </Stack>
      )}
    </Alert>
  )
}
