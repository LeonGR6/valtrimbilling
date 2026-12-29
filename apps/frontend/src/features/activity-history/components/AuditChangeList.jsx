import { useEffect, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material'
import { formatChangeValue } from '../data/auditMetadata.js'
import { getAuditEventChanges } from '../services/activityHistoryRepository.js'

const PAGE_SIZE = 50

// Every record of an action on many of them, such as the prices of one save.
export default function AuditChangeList({ eventId }) {
  const [changes, setChanges] = useState(null)
  const [error, setError] = useState(null)
  const [visible, setVisible] = useState(PAGE_SIZE)

  useEffect(() => {
    let current = true
    getAuditEventChanges(eventId)
      .then((rows) => current && setChanges(rows))
      .catch((loadError) => current && setError(loadError.message || 'The changes could not be loaded.'))
    return () => { current = false }
  }, [eventId])

  if (error) return <Alert severity="error">{error}</Alert>
  if (!changes) return <CircularProgress size={24} aria-label="Loading changes" />
  if (changes.length === 0) {
    return <Typography variant="body2" color="textSecondary">No individual changes to show.</Typography>
  }

  return (
    <Box>
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 2 }}>
        <Table size="small" aria-label="Changes of this event">
          <TableHead>
            <TableRow>
              <TableCell>Record</TableCell>
              <TableCell>Before</TableCell>
              <TableCell>After</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {changes.slice(0, visible).map((change, index) => (
              <TableRow key={`${change.label}-${change.field}-${index}`}>
                <TableCell>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{change.label}</Typography>
                  <Typography variant="caption" color="textSecondary">{change.field}</Typography>
                </TableCell>
                <TableCell sx={{ overflowWrap: 'anywhere' }}>{formatChangeValue(change.before)}</TableCell>
                <TableCell sx={{ overflowWrap: 'anywhere', color: 'primary.main', fontWeight: 600 }}>
                  {formatChangeValue(change.after)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {visible < changes.length && (
        <Button size="small" sx={{ mt: 1 }} onClick={() => setVisible((count) => count + PAGE_SIZE)}>
          Show more ({changes.length - visible} left)
        </Button>
      )}
    </Box>
  )
}
