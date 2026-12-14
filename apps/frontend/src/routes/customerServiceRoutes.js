// The Customer Service tabs (Requests, Proposals, Calendar, History). Only these load the
// Customer Service data and refresh it every minute; the rest of the app does not (M8, 7 Dec 2026).
// The customer's public answer page (/customer-service/respond) is not a tab and is not listed here.
export function isCustomerServiceTabPath(path) {
  return path === '/customer-service' || String(path).startsWith('/customer-service/')
}
