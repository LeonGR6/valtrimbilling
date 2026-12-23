import { useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { AppBar, Box, Button, IconButton, Toolbar, Typography } from '@mui/material'
import MenuRoundedIcon from '@mui/icons-material/MenuRounded'
import Sidebar from '../Sidebar'
import { navigationRoutes } from '../../../routes/navigation.jsx'

// On mobile the sidebar is hidden, so the bar is the only thing telling the
// user which screen they are on.
function useCurrentRouteLabel() {
  const { pathname } = useLocation()

  return (
    navigationRoutes.find((route) =>
      route.path === '/' ? pathname === '/' : pathname.startsWith(route.path),
    )?.label ?? 'ValtrimBilling'
  )
}

// The first stop of the Tab key: goes to the page without passing through the whole menu. It shows
// only while it has the focus (23 Dec 2026).
function SkipToContent({ contentRef }) {
  return (
    <Button
      variant="contained"
      onClick={() => contentRef.current?.focus()}
      sx={{
        position: 'fixed', top: 8, left: 8, zIndex: 'tooltip',
        '&:not(:focus)': { transform: 'translateY(-200%)' },
      }}
    >
      Skip to content
    </Button>
  )
}

export default function AppLayout() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const contentRef = useRef(null)
  const routeLabel = useCurrentRouteLabel()

  return (
    <Box
      sx={{
        display: 'flex',
        // dvh keeps the layout from hiding behind the mobile browser chrome.
        height: ['100vh', '100dvh'],
        bgcolor: 'background.default',
      }}
    >
      <SkipToContent contentRef={contentRef} />
      <AppBar
        position="fixed"
        elevation={0}
        color="inherit"
        sx={{
          display: { xs: 'block', md: 'none' },
          bgcolor: 'sidebar.bg',
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Toolbar variant="dense">
          <IconButton
            edge="start"
            aria-label="Open navigation"
            onClick={() => setMobileOpen(true)}
            sx={{ mr: 1.5 }}
          >
            <MenuRoundedIcon />
          </IconButton>
          <Typography noWrap sx={{ fontWeight: 600, color: 'text.primary' }}>
            {routeLabel}
          </Typography>
        </Toolbar>
      </AppBar>

      <Sidebar mobileOpen={mobileOpen} onMobileClose={() => setMobileOpen(false)} />

      <Box
        component="main"
        sx={{
          flexGrow: 1,
          minWidth: 0,
          p: 1,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Spacer matching the fixed AppBar, mobile only. */}
        <Toolbar variant="dense" sx={{ display: { xs: 'block', md: 'none' } }} />
        <Box
          ref={contentRef}
          tabIndex={-1}
          sx={{
            flexGrow: 1,
            minHeight: 0,
            outline: 'none',
            bgcolor: 'background.paper',
            border: 1,
            borderColor: 'divider',
            borderRadius: 2,
            boxShadow: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
            overflow: 'auto',
            // The scroll lives here. Without a positioned ancestor, the absolutely positioned bits
            // (radio inputs, screen-reader text) of a long page escape this box and make the whole
            // window scrollable too: a second scroll, with an empty strip under the page.
            position: 'relative',
          }}
        >
          <Outlet />
        </Box>
      </Box>
    </Box>
  )
}
