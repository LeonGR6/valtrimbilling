import { alpha } from '@mui/material/styles'
import { Box } from '@mui/material'
import { labelColor } from '../utils/labelColor.js'

// Tinted label used for the flag under a request number and for the workflow
// status, in the table and in the detail panel. `color` is a palette key so
// the tint follows the theme instead of hardcoding a value.
// `icon`, optional, goes before the label in the same colour.
export default function Pill({ label, color, dense = false, icon = null }) {
  return (
    <Box
      component="span"
      sx={(theme) => ({
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        px: dense ? 0.625 : 0.875,
        py: dense ? '1px' : '3px',
        // Literal pixels have to be a string: MUI multiplies plain numbers by
        // theme.shape.borderRadius.
        borderRadius: '4px',
        fontSize: 12,
        fontWeight: 700,
        lineHeight: 1.5,
        letterSpacing: '0.02em',
        textTransform: 'uppercase',
        whiteSpace: 'nowrap',
        color: labelColor(theme, color),
        bgcolor: alpha(color === 'neutral' ? theme.palette.text.secondary : theme.palette[color].main, 0.16),
        '& svg': { fontSize: 14 },
      })}
    >
      {icon}
      {label}
    </Box>
  )
}
