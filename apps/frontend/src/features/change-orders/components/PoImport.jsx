import { useMemo, useRef, useState } from 'react'
import { Link as RouterLink, useNavigate } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Skeleton,
  Stack,
  Typography,
} from '@mui/material'
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded'
import DraftsOutlinedIcon from '@mui/icons-material/DraftsOutlined'
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded'
import WorkOutlineRoundedIcon from '@mui/icons-material/WorkOutlineRounded'

import { CatalogPageHeader } from '../../../components/common/CatalogPage'
import { usePoImport } from '../hooks/usePoImport.js'
import { importSummary, singleDraftToOpen } from '../utils/poImport.js'
import PoImportCard from './PoImportCard.jsx'

const STEPS = [
  { icon: UploadFileRoundedIcon, title: 'Upload', text: 'One PDF or several. They are kept in Documents.' },
  { icon: AutoAwesomeRoundedIcon, title: 'It is read', text: 'PO #, date, Lots, Scope of Work and amounts, each checked against the PDF.' },
  { icon: WorkOutlineRoundedIcon, title: 'Its Job is found', text: 'From the community, the builder and POs filed before. If not, you choose it.' },
  { icon: DraftsOutlinedIcon, title: 'Drafts to review', text: 'One Draft per order in the PDF. You only review and correct.' },
]

const isPdf = (file) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')

function Section({ title, hint, children }) {
  return (
    <Box component="section" aria-label={title}>
      <Typography variant="subtitle2" component="h2" fontWeight={700}>{title}</Typography>
      {hint && <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>{hint}</Typography>}
      <Stack spacing={1.5} sx={{ mt: 1.25 }}>{children}</Stack>
    </Box>
  )
}

/**
 * Extras / Change Orders start here: the builder's PO is uploaded first, and the Job, the PO #, the Lots,
 * the Scope of Work and the amounts come from it. Every order of the PDF becomes a Draft to review; a PDF
 * whose Job could not be worked out waits until the person chooses it.
 */
export default function PoImport() {
  const navigate = useNavigate()
  const poImport = usePoImport()
  return (
    <PoImportView
      poImport={poImport}
      onOpenDraft={(changeOrderId, fromPo) => navigate(`/change-orders/${changeOrderId}/edit`, { state: { fromPo } })}
    />
  )
}

/** The screen itself, given the flow (`usePoImport`) it shows; `onOpenDraft(id, { fileName, notes })` opens a Draft. */
export function PoImportView({ poImport, onOpenDraft }) {
  const inputRef = useRef(null)
  const { items, jobs, loading, error, canManage } = poImport
  const [dragging, setDragging] = useState(false)
  const [skipped, setSkipped] = useState('')
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  const fresh = useMemo(() => items.filter((item) => item.fresh), [items])
  const waiting = useMemo(() => items.filter((item) => !item.fresh && !item.jobId), [items])
  const filed = useMemo(() => items.filter((item) => !item.fresh && item.jobId), [items])
  const working = fresh.some((item) => ['queued', 'uploading', 'reading'].includes(item.phase) || item.busy)
  const summary = working ? '' : importSummary(fresh)

  const start = async (list) => {
    const picked = [...list]
    const pdfs = picked.filter(isPdf)
    setSkipped(pdfs.length < picked.length
      ? `${picked.length - pdfs.length === 1 ? 'A file that is not a PDF was' : `${picked.length - pdfs.length} files that are not PDFs were`} left out.`
      : '')
    if (pdfs.length === 0) return
    const results = await poImport.addFiles(pdfs)
    // One PDF with one order and nothing to decide: straight to its Draft, filled in.
    const draftId = singleDraftToOpen(results)
    if (draftId) {
      const [outcome] = Object.values(results[0].outcomes)
      onOpenDraft(draftId, { fileName: pdfs[0].name, notes: outcome.notes ?? [] })
    }
  }

  const confirmDelete = async () => {
    setDeleting(true)
    setDeleteError('')
    try {
      await poImport.remove(deleteTarget.key)
      setDeleteTarget(null)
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
      jobs={jobs}
      canManage={canManage}
      onChooseJob={(jobId) => poImport.chooseJob(item.key, jobId)}
      onCreateDraft={(orderId) => poImport.createDraft(item.key, orderId)}
      onCreateAnyway={(orderId) => poImport.createAnyway(item.key, orderId)}
      onWritePo={(orderId) => poImport.writePoNumber(item.key, orderId)}
      onReadAgain={() => poImport.readAgain(item.key)}
      onRemove={() => setDeleteTarget(item)}
      onDismiss={() => poImport.dismiss(item.key)}
      onOpen={() => poImport.open(item.key)}
    />
  )

  return (
    <Box sx={{ minHeight: '100%', bgcolor: 'background.default' }}>
      <CatalogPageHeader
        breadcrumbs={[
          { label: 'Extra / Change Orders', to: '/change-orders' },
          { label: "From the builder's PO" },
        ]}
        title="Upload the builder's PO"
        subtitle="The PDF is read, its Job is found and a Draft is created for every order in it. You only review."
        actions={(
          <Button component={RouterLink} to="/change-orders/new" color="inherit" variant="outlined">
            Fill one by hand
          </Button>
        )}
      />

      <Stack spacing={3} sx={{ p: { xs: 2.5, md: 4 }, maxWidth: 1040 }}>
        {!canManage && (
          <Alert severity="info">Your role can look at Extras / Change Orders but not create them.</Alert>
        )}

        {canManage && (
          <Box
            onDragOver={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              start(event.dataTransfer.files)
            }}
            sx={{
              border: 2,
              borderStyle: 'dashed',
              borderColor: dragging ? 'primary.main' : 'divider',
              bgcolor: dragging ? 'primary.light' : 'background.paper',
              borderRadius: 2,
              p: { xs: 2.5, sm: 4 },
              textAlign: 'center',
              transition: 'background-color 120ms, border-color 120ms',
            }}
          >
            <UploadFileRoundedIcon color="primary" sx={{ fontSize: 40 }} />
            <Typography variant="h6" component="p" fontWeight={700} sx={{ mt: 0.5 }}>
              Drop the PO PDFs here
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Purchase Orders, Change Orders, work orders, Field POs. Several at once, up to 25 MB each.
            </Typography>
            <Button
              variant="contained"
              disableElevation
              size="large"
              startIcon={<UploadFileRoundedIcon />}
              onClick={() => inputRef.current?.click()}
            >
              Choose PDFs
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              hidden
              aria-label="Purchase Order PDFs"
              onChange={(event) => {
                start(event.target.files ?? [])
                event.target.value = ''
              }}
            />
          </Box>
        )}

        {skipped && <Alert severity="warning" onClose={() => setSkipped('')}>{skipped}</Alert>}
        {error && (
          <Alert severity="error" action={<Button color="inherit" size="small" onClick={poImport.reload}>Retry</Button>}>
            {error}
          </Alert>
        )}

        {summary && (
          <Alert
            severity="success"
            action={<Button color="inherit" size="small" component={RouterLink} to="/change-orders">See the list</Button>}
          >
            {summary}.
          </Alert>
        )}

        {fresh.length > 0 && <Section title="This upload">{fresh.map(card)}</Section>}

        {loading && <Skeleton variant="rounded" height={96} />}

        {waiting.length > 0 && (
          <Section
            title={`Waiting for a Job (${waiting.length})`}
            hint="Already read and kept. Choose the Job and its Drafts are created."
          >
            {waiting.map(card)}
          </Section>
        )}

        {!loading && items.length === 0 && (
          <Box
            component="ol"
            aria-label="How it works"
            sx={{
              m: 0, p: 0, listStyle: 'none', display: 'grid', gap: 1.5,
              gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' },
            }}
          >
            {STEPS.map(({ icon: Icon, title, text }, index) => (
              <Box
                component="li"
                key={title}
                sx={{ p: 1.75, border: 1, borderColor: 'divider', borderRadius: 2, bgcolor: 'background.paper' }}
              >
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 0.5 }}>
                  <Icon fontSize="small" color="primary" />
                  <Typography variant="body2" fontWeight={700}>{index + 1}. {title}</Typography>
                </Stack>
                <Typography variant="caption" color="text.secondary">{text}</Typography>
              </Box>
            ))}
          </Box>
        )}

        {filed.length > 0 && (
          <Section
            title="Uploaded in the last 14 days"
            hint="Each order with the Extra / CO it became, or what it still needs."
          >
            {filed.map(card)}
          </Section>
        )}
      </Stack>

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
    </Box>
  )
}
