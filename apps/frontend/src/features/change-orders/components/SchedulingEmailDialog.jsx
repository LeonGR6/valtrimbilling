import { describeSchedulingEmailSent } from '../services/changeOrderEmailRecord.js'
import {
  previewSchedulingEmail,
  sendSchedulingEmail,
} from '../services/changeOrderEmailRepository.js'
import EmailReviewDialog from './EmailReviewDialog.jsx'

const title = (preview) => {
  const number = preview?.snapshot?.number
  return number ? `Tell Scheduling about ${number}?` : 'Tell Scheduling?'
}

/**
 * Offers to tell the Job's Scheduling contact which lots of an Extra / CO are charged with a Calendar
 * event (EXT, DM or HW). It shows the exact email, starts with Scheduling as the recipient, and lets the
 * user remove it or add anyone else. Nothing is sent until "Send email"; "Don't send" tells no one.
 * `onSent` receives the sentence to show once it is out; `onClose` is called for "Don't send" too.
 */
export default function SchedulingEmailDialog({ changeOrderId, onClose, onSent }) {
  return (
    <EmailReviewDialog
      changeOrderId={changeOrderId}
      previewEmail={previewSchedulingEmail}
      sendEmail={sendSchedulingEmail}
      title={title}
      description="These lots are charged with an event already on the Calendar. Review the email, and who gets it, before sending."
      recipientsHelp="The Scheduling contact of the Job is suggested. Remove it with ✕, or type an email and press Enter to add one."
      onClose={onClose}
      onSent={(result) => onSent(describeSchedulingEmailSent(result))}
    />
  )
}
