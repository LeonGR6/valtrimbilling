import { Suspense } from 'react'
import {
  createBrowserRouter,
  Outlet,
} from 'react-router-dom'
import { ThemeProvider } from '@mui/material/styles'
import RouteLoading from '../components/common/RouteLoading'
import AppLayout from '../components/layout/AppLayout'
import ErrorPage from '../pages/ErrorPage'
import PublicErrorPage from '../pages/PublicErrorPage'
import NotFound from '../pages/NotFound'
import { contextualRoutes, navigationRoutes } from './navigation.jsx'
import { isCustomerServiceTabPath } from './customerServiceRoutes.js'
import { pageTitle } from './pageTitles.js'
import { customerServiceTheme } from '../styles/customerServiceTheme.js'
import {
  AcceptInvitePage,
  BuilderFollowUpResponsePage,
  CustomerProposalResponsePage,
  ForgotPasswordPage,
  LoginPage,
  ResetPasswordPage,
} from './lazyPages.jsx'
import RequireAuth from '../features/auth/context/RequireAuth.jsx'
import RequireRole from '../features/auth/context/RequireRole.jsx'
import CustomerServicePrototypeProvider from '../features/customer-service/context/CustomerServicePrototypeProvider.jsx'

function withRoleAccess(element, allowedRoles) {
  if (!allowedRoles?.length) return element
  return <RequireRole allowedRoles={allowedRoles}>{element}</RequireRole>
}

function toChildRoute({ path, element, allowedRoles }) {
  return {
    ...(path === '/' ? { index: true } : { path: path.slice(1) }),
    element: withRoleAccess(element, allowedRoles),
  }
}

export const appRouter = createBrowserRouter([
  {
    path: '/login',
    element: <Suspense fallback={<RouteLoading />}><LoginPage /></Suspense>,
  },
  {
    path: '/forgot-password',
    element: <Suspense fallback={<RouteLoading />}><ForgotPasswordPage /></Suspense>,
  },
  {
    path: '/reset-password',
    element: <Suspense fallback={<RouteLoading />}><ResetPasswordPage /></Suspense>,
  },
  {
    path: '/accept-invite',
    element: <Suspense fallback={<RouteLoading />}><AcceptInvitePage /></Suspense>,
  },
  {
    path: '/follow-up/respond',
    element: <Suspense fallback={<RouteLoading />}><BuilderFollowUpResponsePage /></Suspense>,
    errorElement: <PublicErrorPage />,
  },
  {
    // A customer's answer to a Customer Service proposal; no sign-in (step B5).
    path: '/customer-service/respond',
    element: (
      <ThemeProvider theme={customerServiceTheme}>
        <Suspense fallback={<RouteLoading />}><CustomerProposalResponsePage /></Suspense>
      </ThemeProvider>
    ),
    // A message for the customer, never the technical one (finding H-20a, 14 Dec 2026).
    errorElement: <PublicErrorPage />,
  },
  {
    path: '/',
    element: (
      <Suspense fallback={<RouteLoading />}>
        <RequireAuth>
          <AppLayout />
        </RequireAuth>
      </Suspense>
    ),
    errorElement: <ErrorPage />,
    children: [
      ...navigationRoutes.filter(({ path }) => !isCustomerServiceTabPath(path)).map(toChildRoute),
      {
        // Customer Service loads its data only on its own tabs, and keeps it while moving
        // between them: the other pages no longer query it every minute (M8, 7 Dec 2026).
        // Its colors are its own; the menu is outside and keeps the app's (23 Dec 2026).
        element: (
          <ThemeProvider theme={customerServiceTheme}>
            <CustomerServicePrototypeProvider><Outlet /></CustomerServicePrototypeProvider>
          </ThemeProvider>
        ),
        children: navigationRoutes.filter(({ path }) => isCustomerServiceTabPath(path)).map(toChildRoute),
      },
      ...contextualRoutes.map(({ path, element, allowedRoles }) => ({
        path: path.slice(1),
        element: withRoleAccess(element, allowedRoles),
      })),
      { path: '*', element: <NotFound /> },
    ],
  },
])

// Every page gets its title here, so a new one needs nothing else.
const showPageTitle = ({ location }) => { document.title = pageTitle(location.pathname, navigationRoutes) }
showPageTitle(appRouter.state)
appRouter.subscribe(showPageTitle)
