// The title of the browser tab for each page (finding 37, 23 Dec 2026): every page said
// "ValtrimBilling", so two open tabs read the same.
const signInPages = {
  '/login': 'Sign in',
  '/forgot-password': 'Forgot password',
  '/reset-password': 'New password',
  '/accept-invite': 'Accept invitation',
}

// Opened from an email by a customer or a Builder, who do not know the application by its name.
const publicPages = {
  '/customer-service/respond': 'Valtrim service visit',
  '/follow-up/respond': 'Valtrim jobsite readiness',
}

// routes: the menu's pages, { path, label }. A page opened inside one, such as a Job of Jobs, takes
// its title, and the longest path wins, so each Customer Service tab has its own.
export function pageTitle(pathname, routes) {
  const path = String(pathname).replace(/\/+$/u, '') || '/'
  if (publicPages[path]) return publicPages[path]
  const route = routes
    .filter((entry) => path === entry.path || (entry.path !== '/' && path.startsWith(`${entry.path}/`)))
    .sort((left, right) => right.path.length - left.path.length)[0]
  return `${signInPages[path] ?? route?.label ?? 'Page not found'} · ValtrimBilling`
}
