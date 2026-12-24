export const APP_NAME = 'ValtrimBilling'
export const DEFAULT_ROUTE = '/'
export const MANUAL_SIGN_OUT_STORAGE_KEY = 'valtrimbilling.auth.manual-sign-out'

// The address people open the app at. Invitation emails always send the new user here, even when the
// admin sends the invitation from localhost or a preview deploy. VITE_PUBLIC_APP_URL overrides it.
export const PUBLIC_APP_URL = (import.meta.env?.VITE_PUBLIC_APP_URL?.trim() || 'https://valtrimbilling.vercel.app')
  .replace(/\/+$/, '')

// The Extra / Change Orders pages (routes, sidebar entry and the "CO" tabs) are open everywhere.
// Set to false to close them again.
export const CHANGE_ORDERS_ENABLED = true

// The "Customer Service" checkbox of the production Calendar. Nothing loads visits into it yet, so it
// would always look empty; the visits are in Customer Service > Calendar. Connect it before setting to true.
export const CALENDAR_CUSTOMER_SERVICE_ENABLED = false

// The Hyphen Requests page (route and sidebar entry). Hidden for now. The page only reads the
// messages, so hiding it does not affect how they are received. Set to true to show it again.
export const HYPHEN_REQUESTS_ENABLED = false

// The switches "Automatic reads" and "Automatic PDFs" of KB Orders. Hidden until the schedule has its secret
// (KB_PORTAL_CRON_SECRET, and its two values in Vault): without it they would do nothing. Reading by hand works.
export const KB_AUTOMATIC_READS_ENABLED = false

// The button that downloads every missing PDF of KB Orders at once (the ones of the orders with the Options). Tried with an
// order nobody had opened (2026-12-24): KB Home did not show it as viewed. Set to false to hide it again.
export const KB_BULK_PDFS_ENABLED = true
