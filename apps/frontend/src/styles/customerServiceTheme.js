// The colors of Customer Service only; the menu and the other pages keep theme.js (user's
// decision, 23 Dec 2026). Text needs a contrast of 4.5 or more with what is behind it (finding 35):
// the main colors on the page and under their button's text, and the shades utils/labelColor.js uses.
const colors = {
  light: {
    warning: { main: '#ED6C02', light: '#FF9800', dark: '#8F5300' },
    answered: { main: '#0D9488', light: '#2DD4BF', dark: '#115E59', contrastText: '#FFFFFF' },
  },
  dark: {
    // Light enough to read on a dark page, so their buttons have dark text, as green and orange ones do.
    primary: { main: '#60A5FA', light: 'rgba(59, 130, 246, 0.18)', contrastText: '#0F172A' },
    error: { main: '#F87171', light: '#FCA5A5', contrastText: '#0F172A' },
  },
}
const mutedText = { light: '#5D6C83', dark: '#9DACC0' }

// In dark mode MUI lightens a window's background, and the muted text over it had a contrast of
// 3.4. A window keeps the color of a card.
const flatWindow = { styleOverrides: { paper: { backgroundImage: 'none' } } }

// For a ThemeProvider inside the app's: gets the app's theme in the current mode.
export function customerServiceTheme(appTheme) {
  const { palette } = appTheme
  const own = Object.entries(colors[palette.mode])
    .map(([name, color]) => [name, palette.augmentColor({ color: { ...color }, name })])
  return {
    ...appTheme,
    palette: {
      ...palette,
      ...Object.fromEntries(own),
      text: { ...palette.text, secondary: mutedText[palette.mode] },
    },
    components: {
      ...appTheme.components,
      MuiDialog: flatWindow,
      MuiDrawer: flatWindow,
      // The browser's faded placeholder had a contrast of 2.5.
      MuiInputBase: {
        styleOverrides: {
          input: ({ theme }) => ({ '&::placeholder': { color: theme.palette.text.secondary, opacity: 1 } }),
        },
      },
    },
  }
}
