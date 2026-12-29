import { useEffect, useState } from 'react'
import { Alert, Box, Button, CircularProgress, Stack, Tab, Tabs } from '@mui/material'

import { downloadCheckFile } from '../services/arRepository.js'

/** The check as it was sent: its photo, or its PDF. */
export default function ArCheckFiles({ files, page, onHide }) {
  const [index, setIndex] = useState(0)
  const [shown, setShown] = useState({ id: null })
  const file = files[Math.min(index, files.length - 1)]

  useEffect(() => {
    let url = null
    let active = true
    downloadCheckFile(file)
      .then((blob) => { if (active) { url = URL.createObjectURL(blob); setShown({ id: file.id, url }) } })
      .catch((error) => active && setShown({ id: file.id, error: error.message }))
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
    // The file of an id never changes; a reload of the check brings the same one again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id])

  const ready = shown.id === file.id
  // A scan can bring many checks: it opens at this one.
  const at = page && files.length === 1 && file.mimeType === 'application/pdf' ? `#page=${page}` : ''
  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden', bgcolor: 'background.paper' }}>
      <Stack direction="row" sx={{ alignItems: 'center', borderBottom: 1, borderColor: 'divider', px: 1 }}>
        <Tabs value={files.indexOf(file)} onChange={(event, value) => setIndex(value)} variant="scrollable" sx={{ flex: 1, minHeight: 42, '& .MuiTab-root': { minHeight: 42, textTransform: 'none' } }} aria-label="Files of the check">
          {files.map((item) => <Tab key={item.id} label={item.name} />)}
        </Tabs>
        {ready && shown.url && <Button size="small" component="a" href={`${shown.url}${at}`} target="_blank" rel="noopener">Open</Button>}
        <Button size="small" onClick={onHide}>Hide</Button>
      </Stack>
      <Box sx={{ height: { xs: 360, lg: 'calc(100vh - 250px)' }, minHeight: 320, bgcolor: 'action.hover', display: 'grid', placeItems: 'center', overflow: 'auto' }}>
        {!ready && <CircularProgress size={28} />}
        {ready && shown.error && <Alert severity="error" sx={{ m: 2 }}>{shown.error}</Alert>}
        {ready && shown.url && (file.mimeType === 'application/pdf'
          ? <Box component="iframe" title={file.name} src={`${shown.url}${at || '#'}&navpanes=0&view=FitH`} sx={{ width: 1, height: 1, border: 0 }} />
          : <Box component="img" alt={file.name} src={shown.url} sx={{ maxWidth: 1, display: 'block', bgcolor: 'common.white' }} />)}
      </Box>
    </Box>
  )
}
