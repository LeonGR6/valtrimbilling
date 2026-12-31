import { useEffect, useMemo, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { useTheme } from '@mui/material/styles'
import {
  Alert,
  Drawer,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Avatar,
  Badge,
  Typography,
  Divider,
  Chip,
  IconButton,
  Tooltip,
} from '@mui/material'
//Icons
import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded'
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded'
import HomeRoundedIcon from '@mui/icons-material/HomeRounded'
import CalendarMonthRoundedIcon from '@mui/icons-material/CalendarMonthRounded'
import HolidayVillageRoundedIcon from '@mui/icons-material/HolidayVillageRounded'
import TableChartRoundedIcon from '@mui/icons-material/TableChartRounded'
import DomainRoundedIcon from '@mui/icons-material/DomainRounded'
import ContactPhoneRoundedIcon from '@mui/icons-material/ContactPhoneRounded'
import BadgeRoundedIcon from '@mui/icons-material/BadgeRounded'
import AdminPanelSettingsRoundedIcon from '@mui/icons-material/AdminPanelSettingsRounded'
import ReceiptLongRoundedIcon from '@mui/icons-material/ReceiptLongRounded'
import SellRoundedIcon from '@mui/icons-material/SellRounded'
import SupportAgentRoundedIcon from '@mui/icons-material/SupportAgentRounded'
import LogoutRoundedIcon from '@mui/icons-material/LogoutRounded'
import PaymentsRoundedIcon from '@mui/icons-material/PaymentsRounded'
import PostAddRoundedIcon from '@mui/icons-material/PostAddRounded'
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded'
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded'
import MoveToInboxRoundedIcon from '@mui/icons-material/MoveToInboxRounded'
import PlaylistAddCheckRoundedIcon from '@mui/icons-material/PlaylistAddCheckRounded'
import FactCheckRoundedIcon from '@mui/icons-material/FactCheckRounded'

import valtrimLogoDark from '../../../assets/icons/Valtrim-White-Transparent.png'
import valtrimLogoLight from '../../../assets/icons/Valtrim-Blue-Transparent.png'
import { navigationRoutes } from '../../../routes/navigation.jsx'
import ColorModeToggle from '../../common/ColorModeToggle'
import { useAuth } from '../../../features/auth/context/useAuth.js'
import { isRoleAllowed, rolesOf, startPageOf } from '../../../features/auth/authorization/roleAccess.js'
import { MANUAL_SIGN_OUT_STORAGE_KEY } from '../../../config/appConfig.js'
import { HyphenIcon, KbIcon } from './brandIcons.jsx'
import { useSidebarBadges } from './useSidebarBadges.js'
import { hasAvailableItem as hasAvailableSectionItem, sectionsForRole } from './sidebarSections.js'

const DRAWER_WIDTH = 256
const RAIL_WIDTH = 72
const COLLAPSED_KEY = 'valtrim.sidebar.collapsed'
const availablePaths = new Set(navigationRoutes.map(({ path }) => path))
const routeAccessByPath = new Map(
  navigationRoutes.map(({ path, allowedRoles }) => [path, allowedRoles]),
)

const routeLabelByPath = new Map(navigationRoutes.map(({ path, label }) => [path, label]))

const homeItem = { label: routeLabelByPath.get('/'), path: '/', icon: HomeRoundedIcon }

// The menu by workflow. Each item takes its label from navigationRoutes, so the
// menu and the mobile top bar always name a page the same way. Only built pages
// are listed: a module joins the menu when its route exists.
const navigationSections = [
  {
    label: 'ASSISTANT',
    items: [{ path: '/assistant', icon: AutoAwesomeRoundedIcon }],
  },
  {
    label: 'OPERATION',
    items: [
      { path: '/jobs', icon: HolidayVillageRoundedIcon },
      { path: '/sequence-sheets', icon: TableChartRoundedIcon },
      { path: '/calendar', icon: CalendarMonthRoundedIcon },
      { path: '/options', icon: PlaylistAddCheckRoundedIcon },
      { path: '/hyphen-orders', icon: HyphenIcon },
      { path: '/kb-orders', icon: KbIcon },
      { path: '/purchasing', icon: FactCheckRoundedIcon },
    ],
  },
  {
    label: 'BILLING',
    items: [
      { path: '/draw-invoice', icon: ReceiptLongRoundedIcon },
      { path: '/change-orders', icon: PostAddRoundedIcon },
      { path: '/ar', icon: PaymentsRoundedIcon },
    ],
  },
  {
    label: 'PRICING',
    items: [
      { path: '/pricing', icon: SellRoundedIcon },
      { path: '/builder-draw-schedules', icon: DomainRoundedIcon },
    ],
  },
  {
    label: 'CUSTOMER SERVICE',
    items: [{ path: '/customer-service', icon: SupportAgentRoundedIcon }],
  },
  {
    label: 'CATALOGS',
    items: [
      { path: '/people', icon: BadgeRoundedIcon },
      { path: '/builder-contacts', icon: ContactPhoneRoundedIcon },
    ],
  },
  {
    label: 'ADMINISTRATION',
    items: [
      { path: '/users', icon: AdminPanelSettingsRoundedIcon, end: true },
      { path: '/history', icon: HistoryRoundedIcon, end: true },
      // Listed only while HYPHEN_REQUESTS_ENABLED adds its route.
      { path: '/hyphen-requests', icon: MoveToInboxRoundedIcon, end: true },
    ],
  },
].map((section) => ({
  ...section,
  // A route switched off (Extra / Change Orders) leaves the menu with it.
  items: section.items
    .filter(({ path }) => availablePaths.has(path))
    .map((item) => ({ ...item, label: routeLabelByPath.get(item.path) })),
}))

function NavigationItem({ label, path, icon: Icon, nested = false, onNavigate, collapsed, badge, end }) {
  return (
    <Tooltip
      title={collapsed ? [label, badge?.label].filter(Boolean).join(' · ') : (badge?.label ?? '')}
      placement="right"
    >
      <ListItem disablePadding sx={{ mb: 0.25 }}>
      <ListItemButton
        component={NavLink}
        to={path}
        end={end ?? path === '/'}
        onClick={onNavigate}
        sx={{
          minHeight: 40,
          pl: collapsed ? 0 : nested ? 4.5 : 2,
          justifyContent: collapsed ? 'center' : 'flex-start',
          borderRadius: 2,
          color: 'text.secondary',
          '&:hover': { bgcolor: 'sidebar.hover' },
          '&.active': {
            bgcolor: 'sidebar.hover',
            color: 'text.primary',
            '& .MuiListItemIcon-root': { color: 'primary.main' },
            '& .MuiListItemText-primary': { fontWeight: 600 },
          },
        }}
      >
        <ListItemIcon
          sx={{ minWidth: collapsed ? 0 : nested ? 32 : 36, color: 'inherit' }}
        >
          {badge && collapsed ? (
            <Badge badgeContent={badge.count} max={99} color="warning">
              <Icon fontSize="small" />
            </Badge>
          ) : (
            <Icon fontSize="small" />
          )}
        </ListItemIcon>
        {!collapsed && (
          <ListItemText
            primary={label}
            sx={{ '& .MuiListItemText-primary': { fontSize: 14 } }}
          />
        )}
        {!collapsed && badge && (
          <Chip
            label={badge.count > 99 ? '99+' : badge.count}
            size="small"
            color="warning"
            aria-label={badge.label}
            sx={{ height: 20, '& .MuiChip-label': { px: 0.75, fontSize: 11, fontWeight: 700 } }}
          />
        )}
        </ListItemButton>
      </ListItem>
    </Tooltip>
  )
}

// A hairline scrollbar: enough to show there is more below, quiet enough not
// to compete with the navigation itself.
//
// Chromium ignores ::-webkit-scrollbar as soon as either standard property is
// set, so the standard ones are scoped to browsers without the webkit selector.
const thinScrollSx = (theme) => ({
  '&::-webkit-scrollbar': { width: 6 },
  '&::-webkit-scrollbar-track': { background: 'transparent' },
  '&::-webkit-scrollbar-thumb': {
    backgroundColor: theme.palette.divider,
    borderRadius: '3px',
  },
  '&:hover::-webkit-scrollbar-thumb': {
    backgroundColor: theme.palette.text.secondary,
  },
  '@supports not selector(::-webkit-scrollbar)': {
    scrollbarWidth: 'thin',
    scrollbarColor: `${theme.palette.divider} transparent`,
  },
})

// Animating a 184px panel is exactly what this preference exists to avoid, and
// MUI does not opt out on its own.
const widthTransition = (theme) => ({
  transition: theme.transitions.create('width', {
    duration: theme.transitions.duration.shorter,
  }),
  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
})

const paperSx = (width) => (theme) => ({
  width,
  boxSizing: 'border-box',
  bgcolor: 'sidebar.bg',
  borderRight: 'none',
  display: 'flex',
  flexDirection: 'column',
  // Labels would spill during the width transition.
  overflowX: 'hidden',
  ...widthTransition(theme),
})

// Same two files and the same mode check the login screen uses, so the mark is
// consistent across the app.
function BrandLogo({ height }) {
  const theme = useTheme()
  const logo = theme.palette.mode === 'dark' ? valtrimLogoDark : valtrimLogoLight

  return (
    <Box
      component="img"
      src={logo}
      alt="Valtrim"
      sx={{ height, width: 'auto', display: 'block' }}
    />
  )
}

const sectionHeadingId = (label) =>
  `sidebar-section-${label.toLowerCase().replaceAll(' ', '-')}`

const hasAvailableItem = (section) => hasAvailableSectionItem(section, availablePaths)

function SidebarContent({ onNavigate, collapsed = false, onToggleCollapsed, badges = {} }) {
  const navigate = useNavigate()
  const { profile, signOut, user } = useAuth()
  const visibleSections = useMemo(() => sectionsForRole(navigationSections, rolesOf(profile), {
    accessByPath: routeAccessByPath,
    availablePaths,
  }), [profile])
  // A role that starts on a page of its own has no Home to go back to.
  const hasHome = startPageOf(profile?.roles) === homeItem.path
  const [signOutDialogOpen, setSignOutDialogOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState(null)
  const displayName = profile?.name || user?.email || 'User'
  const displayEmail = profile?.email || user?.email || ''
  const initials = displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || 'U'

  const openSignOutDialog = () => {
    setSignOutError(null)
    setSignOutDialogOpen(true)
  }

  const closeSignOutDialog = () => {
    if (!signingOut) setSignOutDialogOpen(false)
  }

  const handleSignOut = async () => {
    if (signingOut) return

    setSigningOut(true)
    setSignOutError(null)

    try {
      window.sessionStorage.setItem(MANUAL_SIGN_OUT_STORAGE_KEY, 'true')
      await signOut()
      setSignOutDialogOpen(false)
      onNavigate?.()
      navigate('/login', {
        replace: true,
        state: { reason: 'manual-sign-out' },
      })
    } catch (error) {
      window.sessionStorage.removeItem(MANUAL_SIGN_OUT_STORAGE_KEY)
      setSignOutError(error.message || 'The session could not be closed. Try again.')
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'flex-start',
          flexDirection: collapsed ? 'column' : 'row',
          gap: collapsed ? 0.5 : 1.5,
          p: 1.5,
          pb: 1,
        }}
      >
        <BrandLogo height={collapsed ? 26 : 30} />
        {!collapsed && (
          <Typography sx={{ flexGrow: 1, fontWeight: 600, color: 'text.primary' }}>
            ValtrimBilling
          </Typography>
        )}
        {onToggleCollapsed && (
          <Tooltip title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} placement="right">
            <IconButton
              size="small"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              onClick={onToggleCollapsed}
              sx={{ color: 'text.secondary' }}
            >
              {collapsed ? <ChevronRightRoundedIcon /> : <ChevronLeftRoundedIcon />}
            </IconButton>
          </Tooltip>
        )}
      </Box>

      {/* Navigation is organized by workflow; only built pages are listed. */}
      <Box
        component="nav"
        aria-label="Main navigation"
        sx={[
          { flexGrow: 1, overflowY: 'auto', px: 1, pb: 2 },
          thinScrollSx,
        ]}
      >
        <List disablePadding>
        {hasHome && (
          <NavigationItem {...homeItem} onNavigate={onNavigate} collapsed={collapsed} badge={badges[homeItem.path]} />
        )}

        {visibleSections
          .filter(hasAvailableItem)
          .map((section) => (
            <Box component="li" key={section.label} sx={{ listStyle: 'none', mt: 1.5 }}>
              {collapsed ? (
                <Divider sx={{ mx: 1, mb: 0.5 }} />
              ) : (
                <Typography
                  component="h2"
                  id={sectionHeadingId(section.label)}
                  sx={{ px: 1.5, mb: 0.5, color: 'text.secondary', fontSize: 10, fontWeight: 700, letterSpacing: '0.08em' }}
                >
                  {section.label}
                </Typography>
              )}
              <List
                disablePadding
                {...(collapsed
                  ? { 'aria-label': section.label }
                  : { 'aria-labelledby': sectionHeadingId(section.label) })}
              >
                {section.items.map((item) => (
                  <NavigationItem
                    key={item.path}
                    {...item}
                    onNavigate={onNavigate}
                    collapsed={collapsed}
                    badge={badges[item.path]}
                  />
                ))}
              </List>
            </Box>
          ))}
        </List>
      </Box>

      {/* Authenticated user profile, session controls, and theme toggle. */}
      <Divider />
      <Box
        sx={{
          p: 1.5,
          display: 'flex',
          alignItems: 'center',
          gap: collapsed ? 1 : 0.5,
          flexDirection: collapsed ? 'column' : 'row',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexGrow: 1, minWidth: 0 }}>
          <Tooltip title={collapsed ? displayEmail : ''} placement="right">
            <Avatar
              sx={{ bgcolor: 'primary.light', color: 'primary.main', width: 32, height: 32, fontSize: 14, fontWeight: 600 }}
            >
              {initials}
            </Avatar>
          </Tooltip>
          {!collapsed && (
            <>
              <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                <Typography noWrap sx={{ fontSize: 14, fontWeight: 500, color: 'text.primary' }}>
                  {displayName}
                </Typography>
                <Typography noWrap sx={{ fontSize: 12, color: 'text.secondary' }}>
                  {displayEmail}
                </Typography>
              </Box>
            </>
          )}
        </Box>
        <ColorModeToggle />
        <Tooltip title="Sign out" placement="right">
          <IconButton
            size="small"
            aria-label="Sign out"
            onClick={openSignOutDialog}
            sx={{ color: 'text.secondary' }}
          >
            <LogoutRoundedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>

      <Dialog
        open={signOutDialogOpen}
        onClose={closeSignOutDialog}
        aria-labelledby="sign-out-dialog-title"
        aria-describedby="sign-out-dialog-description"
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle id="sign-out-dialog-title">Sign out?</DialogTitle>
        <DialogContent>
          <DialogContentText id="sign-out-dialog-description">
            Are you sure you want to sign out of ValtrimBilling?
          </DialogContentText>
          {signOutError && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {signOutError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={closeSignOutDialog} disabled={signingOut}>
            Cancel
          </Button>
          <Button
            variant="contained"
            color="error"
            onClick={handleSignOut}
            disabled={signingOut}
            aria-busy={signingOut}
            startIcon={signingOut ? (
              <CircularProgress
                aria-hidden="true"
                color="inherit"
                size={16}
                thickness={5}
              />
            ) : (
              <LogoutRoundedIcon fontSize="small" />
            )}
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  )
}

// Two drawers: an overlay below `md`, the collapsible rail above it.
export default function Sidebar({ mobileOpen = false, onMobileClose }) {
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem(COLLAPSED_KEY) === '1',
  )

  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0')
  }, [collapsed])

  const { profile } = useAuth()
  const badges = useSidebarBadges({
    canSeePackages: isRoleAllowed(profile?.roles, routeAccessByPath.get('/draw-invoice')),
  })
  const railWidth = collapsed ? RAIL_WIDTH : DRAWER_WIDTH

  return (
    <>
      {/* The overlay always shows full labels: a rail on a phone helps nobody. */}
      <Drawer
        variant="temporary"
        open={mobileOpen}
        onClose={onMobileClose}
        ModalProps={{ keepMounted: true }}
        sx={{
          display: { xs: 'block', md: 'none' },
          '& .MuiDrawer-paper': paperSx(DRAWER_WIDTH),
        }}
      >
        <SidebarContent onNavigate={onMobileClose} badges={badges} />
      </Drawer>

      <Drawer
        variant="permanent"
        sx={(theme) => ({
          display: { xs: 'none', md: 'block' },
          width: railWidth,
          flexShrink: 0,
          ...widthTransition(theme),
          '& .MuiDrawer-paper': paperSx(railWidth),
        })}
      >
        <SidebarContent
          badges={badges}
          collapsed={collapsed}
          onToggleCollapsed={() => setCollapsed((current) => !current)}
        />
      </Drawer>
    </>
  )
}
