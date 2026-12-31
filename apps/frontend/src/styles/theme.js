import { createTheme } from '@mui/material/styles'

// Light and dark color schemes. All colors live here so components stay
// theme-aware (no hardcoded hex) and adapt automatically to the mode.
const theme = createTheme({
  colorSchemes: {
    light: {
      palette: {
        primary: { main: '#2563EB', light: '#EFF6FF' },
        error: { main: '#DC2626' },
        text: { primary: '#1E293B', secondary: '#64748B' },
        // default = canvas behind the floating content panel; paper = the panel
        background: { default: '#F8FAFC', paper: '#FFFFFF' },
        divider: '#E2E8F0',
        sidebar: { bg: '#F8FAFC', hover: '#F1F5F9' },
        // Dashboard urgency: due soon / overdue (text-safe on the panel)
        urgency: { soon: '#C2410C', late: '#DC2626' },
        sequence: {
          header: '#E8F1FB',
          plan: '#B8D2EE',
          option: '#C9DEF3',
          border: '#7E9FBE',
          text: '#183B5B',
          muted: '#466681',
          action: '#31536F',
        },
        // Nearby-visit distance bands (Near, Medium, Far, Very far). Always shown with text.
        proximity: { near: '#15803D', medium: '#A16207', far: '#C2410C', veryFar: '#B91C1C' },
        // Customer Service: a customer who answered and waits for Valtrim (1 Dec 2026). Teal, so
        // it stands apart from the green of New and Confirmed and the blue of Ready to propose.
        answered: { main: '#0D9488', light: '#2DD4BF', dark: '#0F766E', contrastText: '#FFFFFF' },
        // Customer Service: due today or the next business day (At risk, 3 Dec 2026). A deeper
        // orange than the amber of Needs review, which it sits next to.
        atRisk: { main: '#C2410C', light: '#FB923C', dark: '#9A3412', contrastText: '#FFFFFF' },
      },
    },
    dark: {
      palette: {
        primary: { main: '#3B82F6', light: 'rgba(59, 130, 246, 0.18)' },
        error: { main: '#EF4444' },
        text: { primary: '#F1F5F9', secondary: '#94A3B8' },
        // default = canvas behind the floating content panel; paper = the panel
        background: { default: '#0F172A', paper: '#1E293B' },
        divider: '#334155',
        sidebar: { bg: '#0F172A', hover: '#334155' },
        urgency: { soon: '#FB923C', late: '#F87171' },
        sequence: {
          header: '#172D43',
          plan: '#1D3B57',
          option: '#244963',
          border: '#52799A',
          text: '#F1F7FD',
          muted: '#B8CCDE',
          action: '#D9E9F7',
        },
        proximity: { near: '#4ADE80', medium: '#FACC15', far: '#FB923C', veryFar: '#F87171' },
        answered: { main: '#2DD4BF', light: '#5EEAD4', dark: '#14B8A6', contrastText: '#042F2E' },
        atRisk: { main: '#F97316', light: '#FDBA74', dark: '#EA580C', contrastText: '#431407' },
      },
    },
  },
  typography: {
    fontFamily:
      "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  },
  shape: { borderRadius: 8 },
})

export default theme
