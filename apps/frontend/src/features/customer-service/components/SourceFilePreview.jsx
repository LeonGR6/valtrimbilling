import { useEffect, useMemo, useState } from 'react'
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded'

const defaultFrameHeight = { xs: '55vh', sm: '60vh' }

// frameUrl: what the viewer shows, which may be older than the links (they are renewed while it
// stays open); viewUrl and downloadUrl: the links to open it in a new tab or download it.
function FilePreview({
  name, mimeType = 'application/pdf', viewUrl, frameUrl = viewUrl, downloadUrl = viewUrl, frameHeight = defaultFrameHeight,
}) {
  const [displayError, setDisplayError] = useState(false)
  const isPdf = mimeType === 'application/pdf'
  return (
    <Stack spacing={1.5}>
      <Typography variant="body2" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{name}</Typography>
      {(!displayError || isPdf) && <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        <Button component="a" href={viewUrl} target="_blank" rel="noopener noreferrer"
          variant="outlined" size="small" startIcon={<OpenInNewRoundedIcon />}>
          Open {isPdf ? 'PDF' : 'image'} in new tab
        </Button>
        <Button component="a" href={downloadUrl} download={name || 'source.pdf'}
          variant="outlined" size="small" startIcon={<DownloadRoundedIcon />}>Download file</Button>
      </Stack>}
      {displayError && <Alert severity="warning">{isPdf
        ? 'The PDF could not be displayed. Refresh access, open it in a new tab or download it.'
        : 'The original image is unavailable or could not be displayed. It may have been deleted or access may have expired. Any retained extraction remains available. Refresh access to try again.'}</Alert>}
      {!displayError && (isPdf ? (
        <>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            If your browser does not display the PDF, open it in a new tab or download it.
          </Typography>
          <Box component="iframe" src={frameUrl} title="Original source PDF" onError={() => setDisplayError(true)}
            sx={{ width: '100%', height: frameHeight, minHeight: 320,
              border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: '#fff' }} />
        </>
      ) : (
        <Box component="img" src={frameUrl} alt={name || 'Original email attachment'}
          onError={() => setDisplayError(true)}
          sx={{ display: 'block', width: '100%', maxHeight: '65vh', objectFit: 'contain', borderRadius: 1 }} />
      ))}
    </Stack>
  )
}

export function SessionSourceFilePreview({ file }) {
  const url = useMemo(() => URL.createObjectURL(file), [file])
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  return <FilePreview name={file.name} viewUrl={url} />
}

export default function SourceFilePreview({ loadUrls, fallbackFile = null, frameHeight }) {
  const [attempt, setAttempt] = useState(0)
  // result: the links the viewer opened with; links: the same links, renewed while it is open.
  const [result, setResult] = useState(null)
  const [links, setLinks] = useState(null)
  const [renewFailed, setRenewFailed] = useState(false)
  const [error, setError] = useState('')
  const refresh = () => { setResult(null); setLinks(null); setRenewFailed(false); setError(''); setAttempt((value) => value + 1) }

  useEffect(() => {
    let active = true
    let expiryTimer
    // Renew while the selected viewer is open. No signed URL is persisted. A renewal changes only
    // the new tab and download links: the viewer already holds the file, and loading it again
    // would take the coordinator back to page 1 every few minutes (finding H-09, 14 Dec 2026).
    const load = (renewing) => Promise.resolve().then(loadUrls).then((data) => {
      if (!active) return
      if (!renewing) setResult(data)
      setLinks(data)
      setRenewFailed(false)
      if (Number.isFinite(data.expiresIn) && data.expiresIn > 0) {
        expiryTimer = setTimeout(() => load(true),
          Math.max(1000, (data.expiresIn - Math.min(15, data.expiresIn / 2)) * 1000))
      }
    }).catch((failure) => {
      if (!active) return
      // A renewal that fails leaves the file on screen; only its links may stop working.
      if (renewing) setRenewFailed(true)
      else setError(failure?.message || 'The private file could not be opened.')
    })
    load(false)
    return () => { active = false; clearTimeout(expiryTimer) }
  }, [loadUrls, attempt])

  return (
    <Stack spacing={1.5}>
      {error ? (
        <>
          <Alert severity="error" action={<Button color="inherit" onClick={refresh}>Retry opening</Button>}>{error}</Alert>
          {fallbackFile && <><Alert severity="info">The in-session copy is shown below.</Alert><SessionSourceFilePreview file={fallbackFile} /></>}
        </>
      ) : result ? (
        <>
          <Button size="small" variant="outlined" onClick={refresh} sx={{ alignSelf: 'flex-start' }}>Refresh access</Button>
          {renewFailed && (
            <Alert severity="warning">
              Access to the file could not be renewed. Opening it in a new tab or downloading it may fail: use Refresh access.
            </Alert>
          )}
          <FilePreview key={result.signedUrl} name={result.originalFilename} mimeType={result.mimeType}
            frameUrl={result.signedUrl} viewUrl={(links ?? result).signedUrl} downloadUrl={(links ?? result).downloadUrl}
            frameHeight={frameHeight} />
        </>
      ) : (
        <Stack role="status" direction="row" spacing={1.5} sx={{ alignItems: 'center', py: 3 }}>
          <CircularProgress size={22} /><Typography variant="body2">Opening the private source file…</Typography>
        </Stack>
      )}
    </Stack>
  )
}
