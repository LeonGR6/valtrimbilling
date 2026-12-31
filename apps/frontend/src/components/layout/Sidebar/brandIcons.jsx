import SvgIcon from '@mui/material/SvgIcon'

// The marks of the two portals. In the menu they are one color, like every other
// icon; on the page that is open (.active, set by NavLink) they take their own.

const HYPHEN_SHAPE = 'M3.44 7 7.7 4.51V10.2h8.6V4.51L20.56 7v10l-4.26 2.49V13.8H7.7v5.69L3.44 17zM9 3.75 12 2l3 1.75V8.9H9zM9 15.1h6v5.15L12 22l-3-1.75z'
const HYPHEN_RIGHT_HALF = 'M12 10.2h4.3V4.51L20.56 7v10l-4.26 2.49V13.8H12zM12 2l3 1.75V8.9h-3zM12 15.1h3v5.15L12 22z'

const hyphenSx = (theme) => ({
  '.active &': {
    '--hyphen-left': '#F07822',
    // Its black half would be lost on the dark menu.
    '--hyphen-right': theme.palette.mode === 'dark' ? theme.palette.text.primary : '#222222',
  },
})

export function HyphenIcon(props) {
  return (
    <SvgIcon {...props} sx={hyphenSx}>
      <path d={HYPHEN_SHAPE} style={{ fill: 'var(--hyphen-left, currentColor)' }} />
      <path d={HYPHEN_RIGHT_HALF} style={{ fill: 'var(--hyphen-right, transparent)' }} />
    </SvgIcon>
  )
}

const kbSx = { '.active &': { '--kb-tile': '#FFC627', '--kb-letters': '#232820' } }

// The letters are cut out of the tile, so their color is a layer behind it.
// "HOME" is left out, unreadable at 20px.
export function KbIcon(props) {
  return (
    <SvgIcon {...props} sx={kbSx}>
      <path d="M4 6h16v12H4z" style={{ fill: 'var(--kb-letters, transparent)' }} />
      <path
        fillRule="evenodd"
        style={{ fill: 'var(--kb-tile, currentColor)' }}
        d="M5 2.5h14A2.5 2.5 0 0 1 21.5 5v14a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 19V5A2.5 2.5 0 0 1 5 2.5zM4.5 7.4h2.3v5L9.2 10h2.2l-2.8 2.9 1.8 2.2h1v1.5H9.7l-2.9-3.4v3.4H5V8.7h-.5zM11.9 7.4h2.3v2.82a3.5 3.5 0 1 1 0 6.06v.32h-1.8V8.7h-.5zM15.95 11.45a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z"
      />
    </SvgIcon>
  )
}
