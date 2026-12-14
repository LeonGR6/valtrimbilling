import { useState } from 'react'
import { Alert, Button, Chip, CircularProgress, Stack, Typography } from '@mui/material'
import PictureAsPdfRoundedIcon from '@mui/icons-material/PictureAsPdfRounded'
import SourceFilePreview from './SourceFilePreview.jsx'

// The PDF viewer of a request (sources from useRequestSourcePdfs), with a chip per PDF when
// the email brought more than one.
export default function RequestSourcePdfViewer({ sources, frameHeight }) {
  const [selectedKey, setSelectedKey] = useState(null)
  if (sources.loading) {
    return (
      <Stack role="status" direction="row" spacing={1.5} sx={{ alignItems: 'center', py: 3 }}>
        <CircularProgress size={22} /><Typography variant="body2">Loading the source PDF…</Typography>
      </Stack>
    )
  }
  if (sources.error) {
    return <Alert severity="error" action={<Button color="inherit" onClick={sources.reload}>Retry loading</Button>}>{sources.error}</Alert>
  }
  if (!sources.pdfs.length) return <Alert severity="info" variant="outlined">This request has no stored PDF.</Alert>
  const selected = sources.pdfs.find((pdf) => pdf.key === selectedKey) ?? sources.pdfs[0]
  return (
    <Stack spacing={1.5} sx={{ minWidth: 0 }}>
      {sources.pdfs.length > 1 && (
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }} aria-label="Source PDFs">
          {sources.pdfs.map((pdf) => (
            <Chip key={pdf.key} icon={<PictureAsPdfRoundedIcon />} label={pdf.name}
              color={pdf.key === selected.key ? 'primary' : 'default'}
              variant={pdf.key === selected.key ? 'filled' : 'outlined'}
              onClick={() => setSelectedKey(pdf.key)} />
          ))}
        </Stack>
      )}
      <SourceFilePreview key={selected.key} loadUrls={selected.loadUrls} frameHeight={frameHeight} />
    </Stack>
  )
}
