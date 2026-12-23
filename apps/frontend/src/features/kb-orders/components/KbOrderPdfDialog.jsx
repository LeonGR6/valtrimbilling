import { useEffect, useState } from 'react'
import {
  Alert, Box, Button, CircularProgress, Dialog, IconButton, MenuItem, Stack, TextField, Tooltip, Typography,
} from '@mui/material'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded'

import { formatDay, formatMoment, formatMoney } from '../../../utils/format.js'
import { downloadKbFiles, getKbOrderFile, loadKbPdf } from '../services/kbOrdersRepository.js'

// A browser without its own PDF viewer shows nothing in a frame: it is told to open the file instead.
const canShowPdf = () => typeof navigator === 'undefined' || navigator.pdfViewerEnabled !== false

function Centered({ children }) {
  return (
    <Box sx={{ flex: 1, minHeight: 0, display: 'grid', placeItems: 'center', p: 3, textAlign: 'center' }}>
      <Stack spacing={1.5} sx={{ alignItems: 'center', maxWidth: 420 }}>{children}</Stack>
    </Box>
  )
}

function Pdf({ path, title }) {
  const [state, setState] = useState({ url: null, error: null })

  useEffect(() => {
    let active = true
    let url = null
    loadKbPdf(path)
      .then((blob) => {
        if (!active) return
        url = URL.createObjectURL(blob)
        setState({ url, error: null })
      })
      .catch((error) => { if (active) setState({ url: null, error: error.message }) })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [path])

  if (state.error) return <Centered><Alert severity="warning">{state.error}</Alert></Centered>
  if (!state.url) return <Centered><CircularProgress size={28} /></Centered>
  const newTab = (
    <Button
      component="a" href={state.url} target="_blank" rel="noopener" size="small" startIcon={<OpenInNewRoundedIcon />}
      variant={canShowPdf() ? 'text' : 'contained'}
    >
      Open in a new tab
    </Button>
  )
  if (!canShowPdf()) return <Centered><Typography variant="body2">This browser does not show PDFs inside a page.</Typography>{newTab}</Centered>
  return (
    <>
      <Box sx={{ px: 1, textAlign: 'right' }}>{newTab}</Box>
      <Box component="iframe" src={`${state.url}#navpanes=0&view=FitH`} title={title} sx={{ flex: 1, minHeight: 0, width: '100%', border: 0, display: 'block' }} />
    </>
  )
}

/**
 * The PDF of one KB Home order. The first time it is asked to KB Home and saved; after that it opens from Valtrim.
 * `onChanged` is called when a PDF was downloaded.
 */
export default function KbOrderPdfDialog({ orderNumber, onClose, onChanged }) {
  const [order, setOrder] = useState(null)
  const [error, setError] = useState(null)
  const [downloading, setDownloading] = useState(false)
  const [shown, setShown] = useState('')

  const download = async () => {
    setDownloading(true)
    setError(null)
    try {
      const { saved } = await downloadKbFiles({ orderNumber })
      const next = await getKbOrderFile(orderNumber)
      setOrder(next)
      setShown('')
      if (!saved) setError(next?.error ?? 'KB Home did not give the PDF of this order.')
      onChanged?.()
    } catch (downloadError) {
      setError(downloadError.message)
    } finally {
      setDownloading(false)
    }
  }

  useEffect(() => {
    let active = true
    getKbOrderFile(orderNumber)
      .then((data) => {
        if (!active) return
        if (data) setOrder(data)
        else setError('This order is not in KB Orders.')
      })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [orderNumber])

  const file = order?.file
  const content = file?.content
  const path = shown || file?.path
  const facts = content && [
    content.plan && `Plan ${content.plan}`, content.elevation && `Elevation ${content.elevation}`,
    content.orientation && `Orientation ${content.orientation}`, content.colorScheme && `Color scheme ${content.colorScheme}`, content.address,
  ].filter(Boolean).join(' · ')
  const downloadButton = (label, variant = 'text') => order?.canDownload && (
    <Button
      size="small" variant={variant} disabled={downloading} onClick={download}
      startIcon={downloading ? <CircularProgress size={16} color="inherit" /> : <DownloadRoundedIcon />}
    >
      {downloading ? 'Asking KB Home…' : label}
    </Button>
  )

  return (
    <Dialog
      open onClose={downloading ? undefined : onClose} fullWidth maxWidth="lg" aria-labelledby="kb-order-pdf-title"
      slotProps={{ paper: { sx: { backgroundImage: 'none', height: { xs: '100%', sm: '92vh' }, m: { xs: 0, sm: 2 }, maxHeight: 'none', width: { xs: '100%', sm: undefined }, borderRadius: { xs: 0, sm: undefined } } } }}
    >
      <Stack direction="row" spacing={1} sx={{ px: 2.5, py: 1.5, alignItems: 'flex-start', borderBottom: 1, borderColor: 'divider' }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography id="kb-order-pdf-title" variant="subtitle1" component="h2" sx={{ fontWeight: 750 }}>
            KB Home order {orderNumber}
          </Typography>
          {order && (
            <Typography variant="body2" color="textSecondary">
              {[order.community, order.lotKey && `Lot ${order.lotKey}`, order.description, formatMoney(order.amount), order.dateSent && `sent ${formatDay(order.dateSent)}`]
                .filter(Boolean).join(' · ')}
            </Typography>
          )}
          {facts && <Typography variant="body2">{facts}</Typography>}
          {file && (
            <Typography variant="caption" color="textSecondary" component="div">Saved from KB Home {formatMoment(file.checkedAt)}</Typography>
          )}
        </Box>
        {order?.older.length > 0 && (
          <TextField
            select size="small" label="Version" value={shown} onChange={(event) => setShown(event.target.value)}
            slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }} sx={{ minWidth: 170 }}
          >
            <MenuItem value="">Newest</MenuItem>
            {order.older.map((old) => <MenuItem key={old.id} value={old.path}>{formatMoment(old.fetchedAt)}</MenuItem>)}
          </TextField>
        )}
        <Tooltip title="Close">
          <span><IconButton onClick={onClose} disabled={downloading} aria-label="Close"><CloseRoundedIcon /></IconButton></span>
        </Tooltip>
      </Stack>

      <Stack spacing={1} sx={{ px: 2.5, '&:not(:empty)': { py: 1.5 } }}>
        {error && <Alert severity="error">{error}</Alert>}
        {file?.outdated && (
          <Alert severity="warning" action={downloadButton('Download again')}>KB Home changed this order after this PDF was saved.</Alert>
        )}
        {file?.status === 'REVIEW' && (
          <Alert severity="warning">{file.problems.join(' ')} Its numbers are not used.</Alert>
        )}
        {order?.goneAt && <Alert severity="info">KB Home no longer lists this order.</Alert>}
      </Stack>

      <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', bgcolor: 'action.hover' }}>
        {!order && !error && <Centered><CircularProgress size={28} /></Centered>}
        {order && !file && (
          <Centered>
            <Typography variant="body2">
              {order.canDownload
                ? 'The PDF of this order is not in Valtrim yet. It is downloaded once and stays saved.'
                : 'The PDF of this order is not in Valtrim. An administrator can download it from KB Orders.'}
            </Typography>
            {order.canDownload && !order.dateViewed && (
              <Typography variant="body2" color="textSecondary">Nobody has opened this order at KB Home yet: it may show it as viewed after this.</Typography>
            )}
            {downloadButton('Download from KB Home', 'contained')}
          </Centered>
        )}
        {path && <Pdf key={path} path={path} title={`KB Home order ${orderNumber}`} />}
      </Box>
    </Dialog>
  )
}
