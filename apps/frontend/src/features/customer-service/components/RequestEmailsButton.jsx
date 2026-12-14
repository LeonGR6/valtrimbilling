import { useState } from 'react'
import { Badge, Button } from '@mui/material'
import MailOutlineRoundedIcon from '@mui/icons-material/MailOutlineRounded'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { failedEmailsOfRequest } from '../utils/automationHealth.js'
import RequestEmailsDialog from './RequestEmailsDialog.jsx'

// Opens the Emails window of a request (10 Dec 2026), the one place to see what the customer
// got and send it again. A red count marks emails that did not go out (last 7 days).
// focus: { kind, targetId } to open on one email, for "View email" next to a line about it, or
// { failedId } to open on a failed one to try again.
// request: { id, requestNumber, contactEmail }.
export default function RequestEmailsButton({
  request, focus = null, label = 'Emails', variant = 'outlined', size = 'small', onChanged, sx,
}) {
  const { automationHealth } = useCustomerServicePrototype()
  const [open, setOpen] = useState(false)
  if (request?.id == null) return null
  const failed = focus ? 0 : failedEmailsOfRequest(automationHealth?.failedEmails, request.id).length
  const button = (
    <Button size={size} variant={variant} startIcon={variant === 'text' ? undefined : <MailOutlineRoundedIcon />}
      onClick={() => setOpen(true)} sx={sx}
      aria-label={failed ? `${label}, ${failed} did not go out` : undefined}>
      {label}
    </Button>
  )
  return (
    <>
      {failed ? <Badge color="error" badgeContent={failed}>{button}</Badge> : button}
      {open && <RequestEmailsDialog request={request} focus={focus} onClose={() => setOpen(false)} onChanged={onChanged} />}
    </>
  )
}
