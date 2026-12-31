import { useRef } from 'react'
import { Controller } from 'react-hook-form'
import {
  Autocomplete,
  Box,
  FormControl,
  FormHelperText,
  IconButton,
  InputAdornment,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import CalendarMonthRoundedIcon from '@mui/icons-material/CalendarMonthRounded'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import { searchCatalogOptions } from '../utils/catalogSearch.js'
import { formatUsDateInput, parseUsDateInput } from '../utils/dates.js'

// The fields of the request window, each one tied to the form (M9 block 2, 7 Dec 2026).

export function SectionHeading({ title, description }) {
  return (
    <Box>
      <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
        {title}
      </Typography>
      {description && (
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.25 }}>
          {description}
        </Typography>
      )}
    </Box>
  )
}

export function ReviewCheck({ check }) {
  const Icon = check.complete ? CheckCircleRoundedIcon : ErrorOutlineRoundedIcon

  return (
    <Stack direction="row" spacing={1.25} sx={{ alignItems: 'flex-start' }}>
      <Icon
        color={check.complete ? 'success' : 'warning'}
        fontSize="small"
        sx={{ mt: 0.25, flexShrink: 0 }}
      />
      <Box>
        <Typography variant="body2" sx={{ fontWeight: 800 }}>
          {check.label}
        </Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {check.complete ? check.completeDetail : check.incompleteDetail}
        </Typography>
      </Box>
    </Stack>
  )
}

export function SelectField({
  control,
  name,
  label,
  options,
  error,
  helperText,
  onValueChange,
  disabled = false,
  readOnly = false,
  required = false,
}) {
  return (
    <Controller
      name={name}
      control={control}
      render={({ field }) => (
        <FormControl error={Boolean(error)} fullWidth required={required}>
          <InputLabel id={`new-request-${name}-label`} required={required}>{label}</InputLabel>
          <Select
            {...field}
            labelId={`new-request-${name}-label`}
            label={label}
            disabled={readOnly || disabled}
            onChange={(event) => {
              field.onChange(event)
              onValueChange?.(event.target.value)
            }}
          >
            {field.value && !options.some((option) => option.value === field.value) && (
              <MenuItem value={field.value} disabled>{field.value} · needs review</MenuItem>
            )}
            {options.map((option) => (
              <MenuItem key={option.value} value={option.value}>
                {option.label}
              </MenuItem>
            ))}
          </Select>
          <FormHelperText>{error?.message ?? helperText ?? ' '}</FormHelperText>
        </FormControl>
      )}
    />
  )
}

// A catalog field searched as the coordinator types (decided 26 Nov 2026): Builder and
// Project / Job, by code, name or a known name. Options are { value, label, aliases }.
// A saved value outside the catalog stays visible for the review, as in the plain list.
export function SearchSelectField({
  control,
  name,
  label,
  options,
  error,
  helperText,
  noOptionsText,
  onValueChange,
  disabled = false,
  readOnly = false,
  required = false,
}) {
  return (
    <Controller
      name={name}
      control={control}
      render={({ field }) => {
        const current = options.find((option) => String(option.value) === String(field.value))
        const missing = !current && field.value
          ? { value: field.value, label: `${field.value} · needs review`, missing: true }
          : null
        return (
          <Autocomplete
            options={missing ? [missing, ...options] : options}
            value={current ?? missing}
            openOnFocus
            autoHighlight
            fullWidth
            disabled={readOnly || disabled}
            getOptionLabel={(option) => option.label}
            getOptionKey={(option) => String(option.value)}
            getOptionDisabled={(option) => Boolean(option.missing)}
            isOptionEqualToValue={(option, value) => String(option.value) === String(value.value)}
            filterOptions={(list, { inputValue }) => searchCatalogOptions(list, inputValue)}
            noOptionsText={noOptionsText}
            onChange={(_, next) => {
              const value = next?.value ?? ''
              field.onChange(value)
              onValueChange?.(value)
            }}
            onBlur={field.onBlur}
            slotProps={{ listbox: { sx: { maxHeight: 320 } } }}
            renderInput={(params) => (
              <TextField
                {...params}
                inputRef={field.ref}
                label={label}
                required={required}
                error={Boolean(error)}
                helperText={error?.message ?? helperText ?? ' '}
              />
            )}
          />
        )
      }}
    />
  )
}

export function ControlledTextField({
  control,
  name,
  error,
  helperText,
  onValueChange,
  slotProps,
  readOnly = false,
  ...props
}) {
  return (
    <Controller
      name={name}
      control={control}
      render={({ field }) => {
        const { ref, ...controlledField } = field
        const hasValue = field.value !== '' && field.value !== null && field.value !== undefined
        const inputLabelSlotProps = typeof slotProps?.inputLabel === 'object'
          ? slotProps.inputLabel
          : {}

        return (
          <TextField
            {...props}
            {...controlledField}
            value={field.value ?? ''}
            onChange={(event) => {
              field.onChange(event)
              onValueChange?.(event.target.value)
            }}
            inputRef={ref}
            error={Boolean(error)}
            helperText={error?.message ?? helperText ?? ' '}
            slotProps={{
              ...slotProps,
              htmlInput: {
                ...slotProps?.htmlInput,
                ...(readOnly ? { readOnly: true } : {}),
              },
              inputLabel: {
                ...inputLabelSlotProps,
                ...(hasValue || props.type === 'date' || props.type === 'number'
                  ? { shrink: true }
                  : {}),
              },
            }}
          />
        )
      }}
    />
  )
}

export function ControlledUsDateField({
  control,
  name,
  error,
  helperText,
  onValueChange,
  readOnly = false,
  ...props
}) {
  const nativePickerRef = useRef(null)

  return (
    <Controller
      name={name}
      control={control}
      render={({ field }) => {
        const { ref, ...controlledField } = field
        const displayValue = formatUsDateInput(field.value)
        const pickerValue = parseUsDateInput(displayValue) === field.value ? field.value : ''

        const updateValue = (value) => {
          field.onChange(value)
          onValueChange?.(value)
        }

        const openPicker = () => {
          if (readOnly) return
          if (typeof nativePickerRef.current?.showPicker === 'function') {
            nativePickerRef.current.showPicker()
          } else {
            nativePickerRef.current?.click()
          }
        }

        return (
          <Box sx={{ position: 'relative' }}>
            <TextField
              {...props}
              {...controlledField}
              value={displayValue}
              onChange={(event) => {
                const displayDate = event.target.value
                updateValue(parseUsDateInput(displayDate) || displayDate)
              }}
              inputRef={ref}
              error={Boolean(error)}
              helperText={error?.message ?? helperText ?? ' '}
              placeholder="MM/DD/YYYY"
              slotProps={{
                input: {
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
                        aria-label="Choose reported date"
                        disabled={readOnly}
                        edge="end"
                        onClick={openPicker}
                      >
                        <CalendarMonthRoundedIcon fontSize="small" />
                      </IconButton>
                    </InputAdornment>
                  ),
                },
                htmlInput: {
                  inputMode: 'numeric',
                  maxLength: 10,
                  ...(readOnly ? { readOnly: true } : {}),
                },
                inputLabel: { shrink: true },
              }}
            />
            <input
              ref={nativePickerRef}
              aria-hidden="true"
              tabIndex={-1}
              type="date"
              value={pickerValue}
              onChange={(event) => updateValue(event.target.value)}
              style={{
                position: 'absolute',
                width: 1,
                height: 1,
                overflow: 'hidden',
                clipPath: 'inset(50%)',
                opacity: 0,
                pointerEvents: 'none',
              }}
            />
          </Box>
        )
      }}
    />
  )
}
