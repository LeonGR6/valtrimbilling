import { useEffect } from 'react'
import { useRouteError } from 'react-router-dom'
import { Box, Button, Container, Paper, Stack, Typography } from '@mui/material'
import { claimReloadForNewVersion } from '../../utils/staleBuild.js'

// The error page of the pages opened from an email link with no sign-in: the customer's
// proposal page and the Builder's follow-up (finding H-20a, 14 Dec 2026). The app's own error
// page shows the technical message and a link home, which needs a sign-in. A page that fails
// because a new version was published reloads once on its own to get it. That is decided in the
// effect, which runs only for the page that stays on screen: React may render and drop a copy.
export default function PublicErrorPage() {
  const error = useRouteError()

  useEffect(() => {
    if (claimReloadForNewVersion(error)) window.location.reload()
  }, [error])

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default', py: { xs: 3, sm: 6 } }}>
      <Container maxWidth="sm">
        <Paper variant="outlined" sx={{ overflow: 'hidden', borderRadius: 4 }}>
          <Box sx={{ bgcolor: 'grey.900', color: 'common.white', textAlign: 'center', py: 3 }}>
            <Typography variant="h6" sx={{ fontWeight: 700 }} component="div">Valtrim</Typography>
          </Box>
          <Stack spacing={2} sx={{ p: { xs: 3, sm: 5 }, alignItems: 'center', textAlign: 'center' }}>
            <Typography variant="h6" component="h1" sx={{ fontWeight: 800 }}>This page could not open</Typography>
            <Typography variant="body1">
              Reload the page to try again. If it still does not open, reply to our email and Valtrim will help you.
            </Typography>
            <Button variant="contained" onClick={() => window.location.reload()}>Reload page</Button>
          </Stack>
        </Paper>
      </Container>
    </Box>
  )
}
