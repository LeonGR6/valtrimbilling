import { useState } from 'react'
import { TextField } from '@mui/material'

import { withThousands } from '../utils/pricing.js'

/**
 * A price box: while it is being typed in it shows the amount as it is ("12345.67"), and once left it
 * reads with thousands commas ("12,345.67"). The commas are only shown: `value` and what `onChange`
 * receives never have them (the caller cleans what is typed, as it did before).
 */
export default function ChangeOrderPriceField({ value, onFocus, onBlur, ...props }) {
  const [editing, setEditing] = useState(false)
  return (
    <TextField
      {...props}
      value={editing ? value : withThousands(value)}
      onFocus={(event) => {
        setEditing(true)
        onFocus?.(event)
      }}
      onBlur={(event) => {
        setEditing(false)
        onBlur?.(event)
      }}
    />
  )
}
