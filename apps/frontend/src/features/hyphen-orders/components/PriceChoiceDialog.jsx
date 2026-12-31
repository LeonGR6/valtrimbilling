import { useState } from 'react'
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, FormControlLabel, FormLabel, Radio, RadioGroup, Stack, Typography } from '@mui/material'

import { formatMoney, formatSignedMoney } from '../../../utils/format.js'
import { PRICE } from '../services/hyphenApprovals.js'

const each = (quantity) => (quantity > 1 ? ` each, ${quantity} units` : '')

/**
 * Asks which price stays for the Options where the builder and Valtrim do not say the same, before anything is saved.
 * Nothing comes chosen. `questions`: [{ id, place, code, name, quantity, builder, prices: { valtrim, builder }, billedOn }].
 */
export default function PriceChoiceDialog({ questions, onCancel, onConfirm }) {
  const [picked, setPicked] = useState({})
  const left = questions.filter(({ id }) => !picked[id]).length
  const pickAll = (price) => setPicked(Object.fromEntries(questions.map(({ id }) => [id, price])))
  const builders = [...new Set(questions.map(({ builder }) => builder))]

  return (
    <Dialog open onClose={onCancel} fullWidth maxWidth="sm" aria-labelledby="price-choice-title">
      <DialogTitle id="price-choice-title">Which price stays?</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ mb: 2 }}>
          The price of the builder is saved as if you changed it in Plan Pricing: on that Plan and on this Lot. The other Lots that already have the Option keep their price until they are updated.
        </Typography>
        {questions.length > 1 && (
          <Stack direction="row" spacing={1} useFlexGap sx={{ mb: 1, flexWrap: 'wrap' }}>
            <Button size="small" variant="outlined" onClick={() => pickAll(PRICE.VALTRIM)}>Keep Valtrim in all</Button>
            <Button size="small" variant="outlined" onClick={() => pickAll(PRICE.BUILDER)}>Use {builders.length === 1 ? builders[0] : 'the builder'} in all</Button>
          </Stack>
        )}
        <Stack>
          {questions.map(({ id, place, code, name, quantity, builder, prices, billedOn }) => (
            <FormControl key={id} sx={{ py: 1.5, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}>
              <FormLabel id={`price-${id}`} sx={{ color: 'text.primary', '&.Mui-focused': { color: 'text.primary' } }}>
                <Typography variant="body2" component="span" sx={{ fontWeight: 700 }}>{place}: {code}</Typography>{' '}
                <Typography variant="body2" component="span">{name}</Typography>
              </FormLabel>
              {billedOn && (
                <Typography variant="body2" color="textSecondary">
                  It is on {billedOn}: a Draft is calculated again; an invoiced Package keeps its amount and the difference is left pending to collect.
                </Typography>
              )}
              <RadioGroup aria-labelledby={`price-${id}`} value={picked[id] ?? ''} onChange={(event) => setPicked((current) => ({ ...current, [id]: event.target.value }))}>
                <FormControlLabel value={PRICE.VALTRIM} control={<Radio size="small" />} label={`Keep Valtrim: ${formatMoney(prices.valtrim)}${each(quantity)}`} slotProps={{ typography: { variant: 'body2' } }} />
                <FormControlLabel
                  value={PRICE.BUILDER} control={<Radio size="small" />} slotProps={{ typography: { variant: 'body2' } }}
                  label={(
                    <>
                      Use {builder}: {formatMoney(prices.builder)}{each(quantity)}
                      <Box component="span" sx={{ color: 'text.secondary' }}> ({formatSignedMoney((prices.builder - prices.valtrim) * quantity)})</Box>
                    </>
                  )}
                />
              </RadioGroup>
            </FormControl>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Typography variant="body2" color="textSecondary" sx={{ mr: 'auto', pl: 2 }}>{left > 0 ? `${left} to choose` : ''}</Typography>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="contained" disabled={left > 0} onClick={() => onConfirm(picked)}>Approve and save</Button>
      </DialogActions>
    </Dialog>
  )
}
