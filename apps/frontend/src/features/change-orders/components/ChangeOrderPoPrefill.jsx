import { useCallback, useEffect, useRef, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  LinearProgress,
  Link,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded'
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded'

import { formatCurrency } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { describeOrderLots, poFileProblem } from '../services/changeOrderPoFileRecord.js'
import {
  listFilePoOrders,
  listJobChangeOrderPoNumbers,
  listJobPoFiles,
  readPoFile,
  uploadPoFile,
} from '../services/changeOrderPoFileRepository.js'
import { prefillFromPo, samePoNumber } from '../utils/poPrefill.js'

const orderLabel = (order) => [
  order.number ? `${order.kindLabel} ${order.number}` : order.kindLabel,
  describeOrderLots(order),
  order.total === null ? null : formatCurrency(order.total),
].filter(Boolean).join(' · ')

/**
 * Fills a new Extra / CO from the builder's PO: the PDF is uploaded to the Job's Documents, read with
 * AI, and the order found fills the form (`onApply(changes)`); the person then fixes or completes it.
 * A PDF already in Documents can be used too. With `startFileId` (and `startOrderId`) it starts from that
 * PDF, as the Documents tab opens it. Filling is optional: the form works the same without it.
 */
export default function ChangeOrderPoPrefill({ job, onApply, onOrderApplied = () => {}, startFileId = '', startOrderId = '' }) {
  const toast = useToast()
  const inputRef = useRef(null)
  // Each run gets a number: a reading the person walked away from ("Fill by hand") is ignored.
  const runRef = useRef(0)
  const [jobFiles, setJobFiles] = useState([])
  const [busy, setBusy] = useState('') // '' | 'Uploading the PDF…' | 'Reading the PO with AI…'
  const [error, setError] = useState('')
  const [file, setFile] = useState(null) // { id, name }
  const [orders, setOrders] = useState([])
  const [result, setResult] = useState(null) // { order, filled, notes, duplicates }
  const startedRef = useRef(false)
  const jobId = job?.id ?? ''

  useEffect(() => {
    // The form gives each Job its own panel (`key`), so the list never shows another Job's PDFs.
    let current = true
    if (!jobId) return undefined
    listJobPoFiles(jobId)
      .then((files) => { if (current) setJobFiles(files) })
      // The list is a shortcut; without it a PDF can still be uploaded.
      .catch(() => { if (current) setJobFiles([]) })
    return () => { current = false }
  }, [jobId])

  const apply = useCallback(async (order, pdf) => {
    const { changes, filled, notes } = prefillFromPo(order, job)
    onApply(changes)
    // The form offers the PDF of this order beside it, to compare.
    onOrderApplied(order)
    let duplicates = []
    if (order.number) {
      try {
        duplicates = (await listJobChangeOrderPoNumbers(job.id))
          .filter((changeOrder) => samePoNumber(changeOrder.poCoNumber, order.number))
      } catch {
        duplicates = []
      }
    }
    setResult({ order, file: pdf, filled, notes, duplicates })
    setOrders([])
  }, [job, onApply, onOrderApplied])

  /** Reads the PDF if it was not read yet, then fills the form, or asks which order when it has several. */
  const startFromFile = useCallback(async (pdf, { alreadyRead = false, orderId = '' } = {}) => {
    const run = ++runRef.current
    setError('')
    setResult(null)
    setOrders([])
    setFile(pdf)
    try {
      if (!alreadyRead) {
        setBusy('Reading the PO with AI… it can take up to a minute.')
        await readPoFile(pdf.id)
      }
      const found = await listFilePoOrders(pdf.id)
      if (run !== runRef.current) return
      setBusy('')
      if (found.length === 0) {
        setError('No order was found in this PDF. Fill the form by hand.')
        return
      }
      const wanted = orderId ? found.find((order) => String(order.id) === String(orderId)) : null
      if (wanted || found.length === 1) await apply(wanted ?? found[0], pdf)
      else setOrders(found)
    } catch (readError) {
      if (run !== runRef.current) return
      setBusy('')
      setError(`${readError.message} The PDF stays in Documents; you can fill the form by hand.`)
    }
  }, [apply])

  // Opened from the Documents tab with a PDF: start from it once the Job is there.
  useEffect(() => {
    if (!startFileId || !jobId || startedRef.current) return
    startedRef.current = true
    listJobPoFiles(jobId)
      .then((files) => {
        const pdf = files.find((candidate) => candidate.id === startFileId)
        if (pdf) startFromFile({ id: pdf.id, name: pdf.name }, { alreadyRead: pdf.readStatus === 'READ', orderId: startOrderId })
      })
      .catch((loadError) => setError(loadError.message))
  }, [startFileId, startOrderId, jobId, startFromFile])

  const handlePicked = async (picked) => {
    if (!picked || !job) return
    const problem = poFileProblem(picked)
    if (problem) {
      setError(`${picked.name}: ${problem}`)
      return
    }
    const run = ++runRef.current
    setError('')
    setResult(null)
    setOrders([])
    setBusy('Uploading the PDF to Documents…')
    let id
    try {
      id = await uploadPoFile(job.id, picked)
      toast(`${picked.name} saved in the Documents of the Job.`)
    } catch (uploadError) {
      if (run !== runRef.current) return
      setBusy('')
      // The same PDF already in Documents is used as it is.
      const same = jobFiles.find((candidate) => candidate.name === picked.name)
      if (same) {
        startFromFile({ id: same.id, name: same.name }, { alreadyRead: same.readStatus === 'READ' })
        return
      }
      setError(uploadError.message)
      return
    }
    listJobPoFiles(job.id).then(setJobFiles).catch(() => {})
    if (run !== runRef.current) return
    startFromFile({ id, name: picked.name })
  }

  const stop = () => {
    runRef.current += 1
    setBusy('')
    setOrders([])
  }

  if (!job) {
    return (
      <Box sx={{ border: 1, borderStyle: 'dashed', borderColor: 'divider', borderRadius: 2, p: 2 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' } }}>
          <AutoAwesomeRoundedIcon color="primary" />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography sx={{ fontWeight: 750 }}>Have the builder&apos;s PO?</Typography>
            <Typography variant="body2" color="textSecondary">
              Upload it first: its Job is found and the PO #, Lots, Scope of Work and amounts are filled in for you.
            </Typography>
          </Box>
          <Button
            variant="contained"
            disableElevation
            startIcon={<UploadFileRoundedIcon />}
            component={RouterLink}
            to="/change-orders/from-po"
          >
            Upload PO
          </Button>
        </Stack>
      </Box>
    )
  }

  return (
    <Box
      sx={{
        border: 1,
        borderStyle: 'dashed',
        borderColor: 'divider',
        borderRadius: 2,
        p: 2,
      }}
    >
      <Stack spacing={1.5}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' } }}>
          <AutoAwesomeRoundedIcon color="primary" />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography sx={{ fontWeight: 750 }}>Fill from the builder&apos;s PO</Typography>
            <Typography variant="body2" color="textSecondary">
              Upload the PDF: it is saved in Documents and the PO #, Lots, Scope of Work and amounts are filled in. Optional.
            </Typography>
          </Box>
          <Button
            variant="outlined"
            startIcon={<UploadFileRoundedIcon />}
            disabled={Boolean(busy)}
            onClick={() => inputRef.current?.click()}
          >
            Upload PO
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf"
            hidden
            onChange={(event) => {
              handlePicked(event.target.files?.[0])
              event.target.value = ''
            }}
          />
        </Stack>

        {jobFiles.length > 0 && !busy && (
          <TextField
            select
            size="small"
            label="Or use a PDF already in Documents"
            value=""
            onChange={(event) => {
              const pdf = jobFiles.find((candidate) => candidate.id === event.target.value)
              if (pdf) startFromFile({ id: pdf.id, name: pdf.name }, { alreadyRead: pdf.readStatus === 'READ' })
            }}
          >
            {jobFiles.map((pdf) => (
              <MenuItem key={pdf.id} value={pdf.id}>{pdf.name}</MenuItem>
            ))}
          </TextField>
        )}

        {busy && (
          <Box>
            <Typography variant="body2" sx={{ mb: 0.75 }}>{busy}</Typography>
            <LinearProgress />
            <Button size="small" onClick={stop} sx={{ mt: 1 }}>Fill by hand instead</Button>
          </Box>
        )}

        {error && <Alert severity="error">{error}</Alert>}

        {orders.length > 0 && (
          <Box>
            <Typography variant="body2" sx={{ fontWeight: 700, mb: 1 }}>
              {file?.name} has {orders.length} orders. Which one is this Extra / CO?
            </Typography>
            <Stack spacing={1}>
              {orders.map((order) => (
                <Button
                  key={order.id}
                  variant="outlined"
                  onClick={() => apply(order, file)}
                  sx={{ justifyContent: 'flex-start', textAlign: 'left' }}
                >
                  {orderLabel(order)}
                </Button>
              ))}
            </Stack>
          </Box>
        )}

        {result && (
          <Stack spacing={1}>
            <Alert severity="success">
              Filled from {orderLabel(result.order)} ({result.file?.name}): {result.filled.join(', ') || 'nothing'}.
              {' '}Review it and complete what is missing; the PDF is in Documents.
            </Alert>
            {result.duplicates.length > 0 && (
              <Alert severity="warning">
                This PO / CO # is already on{' '}
                {result.duplicates.map((changeOrder, index) => (
                  <span key={changeOrder.id}>
                    {index > 0 && ', '}
                    <Link component={RouterLink} to={`/change-orders/${changeOrder.id}`} target="_blank" underline="always">
                      {changeOrder.number}
                    </Link>
                  </span>
                ))}
                . Check it is not the same Extra / CO.
              </Alert>
            )}
            {result.notes.length > 0 && (
              <Alert severity="warning">
                To look at:
                <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
                  {result.notes.map((note) => <li key={note}>{note}</li>)}
                </Box>
              </Alert>
            )}
          </Stack>
        )}
      </Stack>
    </Box>
  )
}
