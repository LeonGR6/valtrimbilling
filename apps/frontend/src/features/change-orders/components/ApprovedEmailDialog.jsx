import { describeApprovalEmailSent } from '../services/changeOrderEmailRecord.js'
import {
  previewApprovedEmail,
  sendApprovedEmail,
} from '../services/changeOrderEmailRepository.js'
import EmailReviewDialog from './EmailReviewDialog.jsx'

const title = (preview) => {
  const number = preview?.snapshot?.number
  return number ? `Tell the team ${number} was approved?` : 'Tell the team it was approved?'
}

/**
 * Offers to tell the Job Coordinator and Scheduling of the Job that an Extra / CO was approved: each Lot
 * with its Scope of Work, and its Phase, Building and Plan Type when they are on file. No amounts. It shows
 * the exact email and the mailbox it leaves from, starts with both contacts as recipients, and lets the
 * person remove them or add anyone else. Nothing is sent until "Send email".
 * `onSent` receives the sentence to show once it is out; `onClose` is called for the button that does not
 * send too. `step` and `skipLabel` are for when it is a step of what follows an approval.
 */
export default function ApprovedEmailDialog({ changeOrderId, step = '', skipLabel, onClose, onSent }) {
  return (
    <EmailReviewDialog
      changeOrderId={changeOrderId}
      previewEmail={previewApprovedEmail}
      sendEmail={sendApprovedEmail}
      title={title}
      description="The work of each Lot, without amounts. Review the email, and who gets it, before sending."
      step={step}
      recipientsHelp="The Job Coordinator and Scheduling of the Job are suggested. Remove one with ✕, or type an email and press Enter to add one."
      skipLabel={skipLabel}
      onClose={onClose}
      onSent={(result) => onSent(describeApprovalEmailSent(result))}
    />
  )
}
