import { useEffect, useState } from 'react'
import { Alert, Box, CircularProgress, Stack, Typography } from '@mui/material'
import { listRequestPhotos } from '../services/customerServicePhotosRepository.js'
import { missingPhotosMessage, waitingPhotosMessage } from '../utils/emailImportProblems.js'

// The photos that came in the customer's email (decided 25 Nov 2026): reduced copies the
// server keeps; the originals stay in Outlook. Selecting one opens it full size in a new
// tab. The ones that could not be copied are counted (finding 14). Nothing is shown when the
// email had no photos.
export default function RequestPhotos({ requestId }) {
  const [loaded, setLoaded] = useState({ requestId: null, photos: [], missing: 0, waiting: 0, error: '' })
  useEffect(() => {
    let active = true
    listRequestPhotos(requestId)
      .then((result) => { if (active) setLoaded({ requestId, ...result, error: '' }) })
      .catch((error) => {
        if (active) setLoaded({ requestId, photos: [], missing: 0, waiting: 0, error: error.message })
      })
    return () => { active = false }
  }, [requestId])

  if (loaded.requestId !== requestId) {
    return (
      <Stack direction="row" spacing={1} role="status" sx={{ alignItems: 'center' }}>
        <CircularProgress size={16} />
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>Loading photos from the email…</Typography>
      </Stack>
    )
  }
  if (loaded.error) return <Alert severity="warning" variant="outlined">{loaded.error}</Alert>
  if (!loaded.photos.length && !loaded.missing && !loaded.waiting) return null

  return (
    <Box component="section" aria-label="Photos from the email">
      <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
        Photos from the email{loaded.photos.length > 0 && ` (${loaded.photos.length})`}
      </Typography>
      {loaded.photos.length > 0 && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mb: 1 }}>
          Reduced copies. Select a photo to open it full size; the original stays in the email.
        </Typography>
      )}
      {loaded.waiting > 0 && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mb: 1 }}>
          {waitingPhotosMessage(loaded.waiting)}
        </Typography>
      )}
      {loaded.missing > 0 && (
        <Alert severity="warning" variant="outlined" sx={{ my: 1 }}>{missingPhotosMessage(loaded.missing)}</Alert>
      )}
      <Box sx={{ display: 'grid', gap: 1, gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))' }}>
        {loaded.photos.map((photo, index) => (
          <Box key={photo.id} component="a" href={photo.url} target="_blank" rel="noreferrer"
            aria-label={`Open photo ${index + 1}, ${photo.name}, full size`}
            sx={{ display: 'block', borderRadius: 1, overflow: 'hidden', border: 1, borderColor: 'divider',
              '&:hover, &:focus-visible': { borderColor: 'primary.main' } }}>
            <Box component="img" src={photo.url} alt={`Photo ${index + 1} from the email: ${photo.name}`} loading="lazy"
              sx={{ display: 'block', width: '100%', aspectRatio: '4 / 3', objectFit: 'cover' }} />
          </Box>
        ))}
      </Box>
    </Box>
  )
}
