import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  Stack,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from '@mui/material'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded'
import PictureAsPdfRoundedIcon from '@mui/icons-material/PictureAsPdfRounded'

import { usePoPdf } from '../hooks/useChangeOrderPoDocuments.js'
import { pdfPageUrl } from '../services/changeOrderPoDocuments.js'

// A browser without its own PDF viewer shows nothing in a frame: it is told to open the file instead.
const canShowPdf = () => typeof navigator === 'undefined' || navigator.pdfViewerEnabled !== false

/** What stands where the PDF goes while it is not there: loading, a refusal, or a browser that cannot show it. */
function Stand({ children }) {
  return (
    <Box sx={{ flex: 1, minHeight: 0, display: 'grid', placeItems: 'center', p: 3, textAlign: 'center' }}>
      <Stack spacing={1.5} sx={{ alignItems: 'center', maxWidth: 360 }}>{children}</Stack>
    </Box>
  )
}

/**
 * The builder's PO next to the Extra / CO: the PDF itself, opened at the page of the order, with a tab for
 * each PO of this Extra / CO when there are several (never the other PDFs of the Job). `documents` as
 * `poDocuments` lists them, `activeKey` the one on screen. `onOpenTab(file)` opens the PDF in a browser tab;
 * `onClose` hides the viewer.
 */
export default function ChangeOrderPoViewer({ documents, activeKey, onSelect, onOpenTab, openingId, onClose }) {
  const active = documents.find((item) => item.key === activeKey) ?? documents[0] ?? null
  const { url, loading, error, retry } = usePoPdf(active?.file ?? null)

  return (
    <Box
      component="section"
      aria-label="Builder's PO"
      sx={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', bgcolor: 'background.paper' }}
    >
      <Stack
        direction="row"
        spacing={1.25}
        sx={{ px: 2, py: 1.25, alignItems: 'center', borderBottom: 1, borderColor: 'divider', flex: 'none' }}
      >
        <Box
          aria-hidden
          sx={{
            width: 34,
            height: 34,
            flex: 'none',
            borderRadius: 1.5,
            display: 'grid',
            placeItems: 'center',
            bgcolor: 'error.main',
            color: 'common.white',
          }}
        >
          <PictureAsPdfRoundedIcon fontSize="small" />
        </Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography variant="subtitle2" component="h2" sx={{ fontWeight: 750 }} noWrap>
            {active ? active.title : "Builder's PO"}
          </Typography>
          <Typography variant="caption" color="textSecondary" component="div" noWrap title={active?.file.name}>
            {active
              ? [active.subtitle, active.file.name, active.page > 1 ? `page ${active.page}` : '']
                .filter(Boolean).join(' · ')
              : 'No PDF'}
          </Typography>
        </Box>
        {active?.level === 'LOT' && (
          <Tooltip title="Only the Lot matches this PO: check the amount.">
            <Chip size="small" color="warning" variant="outlined" label="Check" sx={{ flex: 'none' }} />
          </Tooltip>
        )}
        {active && (
          <Tooltip title="Open in a new tab">
            <span>
              <IconButton
                size="small"
                onClick={() => onOpenTab(active.file)}
                disabled={openingId === active.file.id}
                aria-label={`Open ${active.file.name} in a new tab`}
              >
                {openingId === active.file.id ? <CircularProgress size={16} /> : <OpenInNewRoundedIcon fontSize="small" />}
              </IconButton>
            </span>
          </Tooltip>
        )}
        <Tooltip title="Hide the PO">
          <IconButton size="small" onClick={onClose} aria-label="Hide the PO">
            <CloseRoundedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>

      {documents.length > 1 && (
        <Tabs
          value={active?.key ?? false}
          onChange={(_, key) => onSelect(key)}
          variant="scrollable"
          scrollButtons="auto"
          aria-label="PDFs of this Extra / CO"
          sx={{
            flex: 'none',
            minHeight: 40,
            px: 1,
            borderBottom: 1,
            borderColor: 'divider',
            '& .MuiTab-root': { minHeight: 40, py: 0.5, textTransform: 'none', fontWeight: 600, maxWidth: 240 },
          }}
        >
          {documents.map((item) => (
            <Tab
              key={item.key}
              value={item.key}
              label={(
                <Box component="span" sx={{ display: 'block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.title}
                </Box>
              )}
            />
          ))}
        </Tabs>
      )}

      {/* The PDF sits on a darker ground, like a sheet on a desk. */}
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', bgcolor: 'action.selected' }}>
        {!active ? (
          <Stand>
            <Typography variant="body2" color="textSecondary">
              No PO PDF backs this Extra / CO yet.
            </Typography>
          </Stand>
        ) : error ? (
          <Stand>
            <Alert severity="warning" sx={{ textAlign: 'left' }}>{error}</Alert>
            <Button size="small" variant="outlined" onClick={retry}>Try again</Button>
          </Stand>
        ) : loading ? (
          <Stand>
            <CircularProgress size={28} />
            <Typography variant="body2" color="textSecondary">Loading the PDF…</Typography>
          </Stand>
        ) : !canShowPdf() ? (
          <Stand>
            <Typography variant="body2" color="textSecondary">
              This browser does not show PDFs inside a page.
            </Typography>
            <Button
              size="small"
              variant="contained"
              disableElevation
              startIcon={<OpenInNewRoundedIcon />}
              onClick={() => onOpenTab(active.file)}
            >
              Open the PDF
            </Button>
          </Stand>
        ) : (
          <Box
            // A new frame per document and page: changing only the page of an open PDF does not move it.
            key={`${active.key}:${active.page}`}
            component="iframe"
            title={`${active.title}, ${active.file.name}`}
            src={pdfPageUrl(url, active.page)}
            sx={{ flex: 1, minHeight: 0, width: '100%', border: 0, display: 'block' }}
          />
        )}
      </Box>
    </Box>
  )
}
