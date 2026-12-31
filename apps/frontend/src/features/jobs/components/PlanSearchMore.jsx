import { Button, Stack, Typography } from '@mui/material'

/** Under a searched list that is not whole: how much of it is here, and the way to the rest. */
export default function PlanSearchMore({ search: { searching, shown, total, showMore } }) {
  if (!searching || shown >= total) return null
  return (
    <Stack direction="row" spacing={2} useFlexGap sx={{ px: 2, py: 1.5, alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', borderTop: 1, borderColor: 'divider' }}>
      <Typography variant="body2" color="textSecondary" role="status">
        Showing {shown.toLocaleString('en-US')} of {total.toLocaleString('en-US')} Options. Type more to narrow it.
      </Typography>
      <Button size="small" onClick={showMore}>Show more</Button>
    </Stack>
  )
}
