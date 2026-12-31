import { IconButton, InputAdornment, TextField } from '@mui/material'
import ClearRoundedIcon from '@mui/icons-material/ClearRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'

export default function KbSearch({ value, onChange, placeholder }) {
  return (
    <TextField
      size="small" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder}
      sx={{ width: { xs: '100%', md: 320 } }}
      slotProps={{
        htmlInput: { 'aria-label': 'Search' },
        input: {
          startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment>,
          endAdornment: value && (
            <InputAdornment position="end">
              <IconButton size="small" edge="end" aria-label="Clear the search" onClick={() => onChange('')}><ClearRoundedIcon fontSize="small" /></IconButton>
            </InputAdornment>
          ),
        },
      }}
    />
  )
}
