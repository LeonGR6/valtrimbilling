import { Box, ButtonBase, Chip, IconButton, InputAdornment, MenuItem, Stack, TextField, Tooltip, Typography } from '@mui/material'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import ClearRoundedIcon from '@mui/icons-material/ClearRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'

import { focusRingSx } from '../../../components/common/CatalogPage'
import { ORDER_STATE } from '../services/hyphenApprovals.js'
import { NO_BUILDER, kindHelp } from '../services/hyphenOrderRecord.js'

// Small pieces the views of Hyphen Orders share.

const KIND_COLORS = { ORDER: 'primary', CHANGE_ORDER: 'warning', GOODS_RECEIPT: 'success', UNKNOWN: 'default' }

export function KindChip({ row }) {
  const label = row.kindLabel + (row.kind === 'CHANGE_ORDER' && row.changeOrderSequence ? ` #${row.changeOrderSequence}` : '')
  return (
    <Tooltip title={kindHelp(row)}>
      <Chip
        size="small" variant="outlined" label={label} sx={{ fontWeight: 600 }}
        color={row.isCancellation ? 'error' : (KIND_COLORS[row.kind] ?? 'default')}
      />
    </Tooltip>
  )
}

/** Filters of a list, apart from the tabs of the page. options: [{ value, label, count }] */
export function HyphenFilter({ value, onChange, options, label }) {
  return (
    <Box
      role="group" aria-label={label}
      sx={{ display: 'flex', gap: 0.5, overflowX: 'auto', p: 0.5, borderRadius: 1.5, bgcolor: 'action.hover', maxWidth: '100%', alignSelf: 'flex-start', flexShrink: { md: 0 } }}
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <ButtonBase
            key={option.value} aria-pressed={active} onClick={() => onChange(option.value)}
            sx={{
              ...focusRingSx, px: 1.25, py: 0.75, borderRadius: 1, gap: 0.75, flexShrink: 0, typography: 'body2', fontWeight: 600, whiteSpace: 'nowrap',
              color: active ? 'text.primary' : 'text.secondary', bgcolor: active ? 'background.paper' : 'transparent',
              boxShadow: active ? 1 : 0, '&:hover': { color: 'text.primary' },
            }}
          >
            {option.label}
            <Box component="span" sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 500, color: active && option.count > 0 ? 'primary.main' : 'text.secondary' }}>
              {option.count}
            </Box>
          </ButtonBase>
        )
      })}
    </Box>
  )
}

export function HyphenSearch({ value, onChange, placeholder }) {
  return (
    <TextField
      size="small" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder}
      sx={{ width: { xs: '100%', md: 300 } }}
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

/** Builder and words, for a whole list. */
export function Filters({ builder, onBuilder, choices, search, onSearch }) {
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
      <TextField select size="small" label="Builder" value={builder} onChange={(event) => onBuilder(event.target.value)} sx={{ minWidth: 200 }}>
        <MenuItem value="all">All Builders</MenuItem>
        {choices.builders.map((choice) => <MenuItem key={choice.id} value={String(choice.id)}>{choice.name}</MenuItem>)}
        {choices.unassigned > 0 && <MenuItem value={NO_BUILDER}>No Valtrim Builder ({choices.unassigned})</MenuItem>}
      </TextField>
      <HyphenSearch value={search} onChange={onSearch} placeholder="Community, Lot, PO, order…" />
    </Stack>
  )
}

/** Ordered, Received or Cancelled. */
export function StateChip({ state }) {
  const { label, color, help } = ORDER_STATE[state]
  return <Tooltip title={help}><Chip size="small" variant="outlined" color={color} label={label} sx={{ height: 20, mr: 0.75, fontWeight: 600 }} /></Tooltip>
}

/** If the Lot is in the Sequence Sheet: what a person has to know before approving. */
export function SheetMark({ sheet }) {
  const Icon = sheet.in ? CheckRoundedIcon : ErrorOutlineRoundedIcon
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'flex-start', color: sheet.in ? 'success.main' : 'warning.main' }}>
      <Icon sx={{ fontSize: 16, mt: '2px' }} aria-hidden />
      <Typography variant="body2" color="inherit">{sheet.label}</Typography>
    </Stack>
  )
}
