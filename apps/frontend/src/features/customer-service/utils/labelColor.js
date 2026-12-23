import { darken, lighten } from '@mui/material/styles'

// The text of a label over its own tint, readable in both modes (finding 35, 23 Dec 2026): the main
// color had a contrast of 2.6 in Needs review. color is a palette key, or 'neutral': the theme has
// no grey with a `.main`, so a closed request borrows the muted text color. In dark mode only the
// red and the orange need a lighter shade.
export function labelColor({ palette }, color) {
  const dark = palette.mode === 'dark'
  if (color === 'neutral') return (dark ? lighten : darken)(palette.text.secondary, 0.3)
  if (!dark) return palette[color].dark
  return ['error', 'atRisk'].includes(color) ? palette[color].light : palette[color].main
}
