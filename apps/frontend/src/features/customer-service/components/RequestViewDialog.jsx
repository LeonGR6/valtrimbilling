import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { failedEmailsOfRequest } from '../utils/automationHealth.js'
import NewRequestPrototypeDialog from './NewRequestPrototypeDialog.jsx'
import PossibleDuplicateAlert from './PossibleDuplicateAlert.jsx'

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
  // Possible duplicate warning (2 Dec 2026): open the other request, or close this one as its
  // duplicate (given only when the request can close).
  onViewRequest,
  onCloseAsDuplicate,
  // What was just saved in this request: { severity, message }.
  savedNotice = null,
  onDismissSavedNotice,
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
      savedNotice={savedNotice}
      onDismissSavedNotice={onDismissSavedNotice}
      failedEmails={failedEmailsOfRequest(automationHealth?.failedEmails, request.id)}
      duplicateNotice={(
        <PossibleDuplicateAlert request={request} onViewRequest={onViewRequest}
          onCloseAsDuplicate={onCloseAsDuplicate} />
      )}
      readOnly
    />
  )
}
