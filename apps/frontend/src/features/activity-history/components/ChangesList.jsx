import { Box, Stack, Typography } from '@mui/material'
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded'

/** What an event changed, one row per value: what it was and what it is now. */
export default function ChangesList({ changes, moreChanges = 0 }) {
  if (changes.length === 0) {
    return <Typography variant="body2" color="textSecondary">No values to compare.</Typography>
  }

  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 2, bgcolor: 'background.default' }}>
      {changes.map((change, index) => (
        <Box
          key={`${change.label}-${index}`}
          sx={{ px: 2, py: 1.25, borderTop: index === 0 ? 0 : 1, borderColor: 'divider' }}
        >
          <Typography variant="caption" color="textSecondary" component="div">{change.label}</Typography>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            {change.before && (
              <Typography
                variant="body2"
                color="textSecondary"
                sx={{ overflowWrap: 'anywhere', textDecoration: change.after ? 'none' : 'line-through' }}
              >
                {change.before}
              </Typography>
            )}
            {change.before && change.after && (
              <ArrowForwardRoundedIcon aria-label="changed to" color="action" sx={{ fontSize: 16 }} />
            )}
            {change.after && (
              <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{change.after}</Typography>
            )}
            {!change.after && (
              <Typography variant="caption" color="error">removed</Typography>
            )}
          </Stack>
        </Box>
      ))}
      {moreChanges > 0 && (
        <Typography
          variant="body2"
          color="textSecondary"
          sx={{ px: 2, py: 1.25, borderTop: 1, borderColor: 'divider' }}
        >
          And {moreChanges.toLocaleString('en-US')} more.
        </Typography>
      )}
    </Box>
  )
}
