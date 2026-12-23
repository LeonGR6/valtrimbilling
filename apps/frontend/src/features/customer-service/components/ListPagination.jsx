import { TablePagination } from '@mui/material'

// The pages of a list, with its Next button inside a phone's screen (finding 34, 23 Dec 2026):
// there the "per page" text pushed it out, so it is left out. The list of sizes keeps that name for
// a screen reader.
export default function ListPagination(props) {
  return (
    <TablePagination
      component="div"
      {...props}
      sx={{
        '& .MuiTablePagination-toolbar': { px: { xs: 1, sm: 2 } },
        '& .MuiTablePagination-selectLabel': { display: { xs: 'none', sm: 'block' } },
        '& .MuiTablePagination-input': { ml: { xs: 0, sm: 1 }, mr: { xs: 1, sm: 4 } },
        '& .MuiTablePagination-actions': { ml: { xs: 1, sm: 2.5 } },
      }}
    />
  )
}
