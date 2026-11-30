import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { failedEmailsOfRequest } from '../utils/automationHealth.js'
import NewRequestPrototypeDialog from './NewRequestPrototypeDialog.jsx'

export default function RequestViewDialog({
  request,
  requests,
  currentUserName,
  onClose,
  onMarkReady,
  onEdit,
  onViewSource,
  onOpenProposal,
  onCloseRequest,
}) {
  // The automatic emails of this request that failed in the last 7 days (monitoring, M3).
  const { automationHealth } = useCustomerServicePrototype()
  return (
    <NewRequestPrototypeDialog
      requests={requests}
      request={request}
      currentUserName={currentUserName}
      onClose={onClose}
      onMarkReady={onMarkReady}
      onEdit={onEdit}
      onViewSource={onViewSource}
      onOpenProposal={onOpenProposal}
      onCloseRequest={onCloseRequest}
      failedEmails={failedEmailsOfRequest(automationHealth?.failedEmails, request.id)}
      readOnly
    />
  )
}
