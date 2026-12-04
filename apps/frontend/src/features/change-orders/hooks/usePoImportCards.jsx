import { useState } from 'react'
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
} from '@mui/material'

import PoImportCard from '../components/PoImportCard.jsx'

/**
 * The card of each PDF and the dialog that deletes one, for a screen that shows the PDFs of `poImport`
 * (`usePoImport`). `onChanged` runs after something was saved from a card (a Draft created, a Job chosen, a PO #
 * written, a PDF deleted), for a screen that also lists the Extras / COs.
 */
export function usePoImportCards(poImport, { onChanged = () => {} } = {}) {
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const after = (work) => Promise.resolve(work).finally(() => onChanged())

  const confirmDelete = async () => {
    setDeleting(true)
    setDeleteError('')
    try {
      await poImport.remove(deleteTarget.key)
      setDeleteTarget(null)
      onChanged()
    } catch (removeError) {
      setDeleteError(removeError.message)
    } finally {
      setDeleting(false)
    }
  }

  const card = (item) => (
    <PoImportCard
      key={item.key}
      item={item}
      jobs={poImport.jobs}
      canManage={poImport.canManage}
      onChooseJob={(jobId) => after(poImport.chooseJob(item.key, jobId))}
      onCreateDraft={(orderId) => after(poImport.createDraft(item.key, orderId))}
      onCreateAnyway={(orderId) => after(poImport.createAnyway(item.key, orderId))}
      onWritePo={(orderId) => after(poImport.writePoNumber(item.key, orderId))}
      onReadAgain={() => poImport.readAgain(item.key)}
      onRemove={() => {
        setDeleteError('')
        setDeleteTarget(item)
      }}
      onDismiss={() => poImport.dismiss(item.key)}
      onOpen={() => poImport.open(item.key)}
    />
  )

  const dialog = (
    <Dialog open={Boolean(deleteTarget)} onClose={() => !deleting && setDeleteTarget(null)} maxWidth="xs" fullWidth>
      <DialogTitle>Delete this PDF?</DialogTitle>
      <DialogContent>
        <DialogContentText>
          {deleteTarget?.name} and what was read from it are deleted. Extras / COs already created from it stay.
        </DialogContentText>
        {deleteError && <Alert severity="error" sx={{ mt: 2 }}>{deleteError}</Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button color="inherit" onClick={() => setDeleteTarget(null)} disabled={deleting}>Keep it</Button>
        <Button color="error" variant="contained" disableElevation onClick={confirmDelete} disabled={deleting}>
          {deleting ? 'Deleting…' : 'Delete PDF'}
        </Button>
      </DialogActions>
    </Dialog>
  )

  return { card, dialog }
}
