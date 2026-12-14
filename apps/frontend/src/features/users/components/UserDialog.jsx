import { zodResolver } from '@hookform/resolvers/zod'
import { Controller, useForm, useWatch } from 'react-hook-form'
import {
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  InputAdornment,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material'
import MailOutlineRoundedIcon from '@mui/icons-material/MailOutlineRounded'
import { FormPhoneInput } from '../../../components/common/InternationalPhoneInput.jsx'
import { getNationalPhoneNumber, getPhoneCountry } from '../../../utils/phoneNumbers.js'
import {
  canHaveCustomerServiceAccess,
  emptyUser,
  extraRoleOptions,
  extraRolesFor,
  hasScopedRole,
  userRoleDescriptions,
  userRoleOptions,
} from '../data/users.js'
import { createUserSchema } from '../schemas/userSchema.js'
import { communityLabel } from '../utils/communityLabel.js'

function getUserFormValues(user) {
  if (!user) return { ...emptyUser, phoneCountry: 'US' }

  const phoneCountry = getPhoneCountry(user.phone)
  return {
    ...user,
    extraRoles: user.extraRoles ?? [],
    phoneCountry,
    phone: getNationalPhoneNumber(user.phone, phoneCountry),
  }
}

// Summary tile shown above the table. `color` is a theme palette key, so the
// tinted badge follows light and dark mode without hardcoded values.

export default function UserDialog({ communities, currentUserId, saving, user, users, onClose, onSave }) {
  const {
    control,
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(createUserSchema(users, user?.id ?? null)),
    defaultValues: getUserFormValues(user),
    mode: 'onTouched',
    reValidateMode: 'onChange',
  })

  // The scope selector only applies to roles that can be limited to specific
  // communities (the main role or an extra one), and the project picker only when they actually are.
  const selectedRole = useWatch({ control, name: 'role' })
  const selectedExtraRoles = useWatch({ control, name: 'extraRoles' })
  const allProjects = useWatch({ control, name: 'allProjects' })
  const editingSelf = Boolean(user && user.id === currentUserId)
  const showScopeSelector = hasScopedRole(selectedRole, selectedExtraRoles)
  const showProjectPicker = showScopeSelector && !allProjects

  return (
    <Dialog
      open
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      component="form"
      onSubmit={handleSubmit(onSave)}
      noValidate
    >
      <DialogTitle sx={{ pb: 1 }}>
        <Typography variant="h6" component="div" fontWeight={700}>
          {user ? 'Edit user' : 'New user'}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {user
            ? 'Update the contact information and access level.'
            : 'Send an invitation so the user can choose their password.'}
        </Typography>
      </DialogTitle>

      <DialogContent sx={{ pt: '16px !important' }}>
        <Stack spacing={2.25}>
          <TextField
            label="Name"
            {...register('name')}
            error={Boolean(errors.name)}
            helperText={errors.name?.message ?? ' '}
            fullWidth
            slotProps={{ htmlInput: { maxLength: 100 } }}
          />

          <TextField
            label="Email"
            type="email"
            {...register('email')}
            error={Boolean(errors.email)}
            helperText={errors.email?.message ?? 'Used to sign in.'}
            fullWidth
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <MailOutlineRoundedIcon fontSize="small" />
                  </InputAdornment>
                ),
              },
              htmlInput: { maxLength: 160 },
            }}
          />

          <FormPhoneInput
            control={control}
            name="phone"
            label="Phone number"
            error={errors.phone}
            helperText="Optional · choose +1 or +52"
          />

          <Controller
            name="role"
            control={control}
            render={({ field }) => (
              <FormControl error={Boolean(errors.role)} fullWidth>
                <InputLabel id="user-role-label">Main role</InputLabel>
                <Select
                  labelId="user-role-label"
                  label="Main role"
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  disabled={editingSelf}
                >
                  {userRoleOptions.map((option) => (
                    <MenuItem key={option.value} value={option.value}>
                      {option.label}
                    </MenuItem>
                  ))}
                </Select>
                <FormHelperText>
                  {errors.role?.message
                    ?? (editingSelf
                      ? 'Another administrator must change your role.'
                      : userRoleDescriptions[field.value])}
                </FormHelperText>
              </FormControl>
            )}
          />

          <Controller
            name="extraRoles"
            control={control}
            render={({ field }) => {
              // The main role is not offered again, and what was ticked for it is left out on save.
              const chosen = extraRolesFor(selectedRole, field.value)
              const toggle = (value) => field.onChange(
                chosen.includes(value) ? chosen.filter((item) => item !== value) : [...chosen, value],
              )

              return (
                <FormControl component="fieldset" variant="standard" error={Boolean(errors.extraRoles)}>
                  <FormLabel component="legend" sx={{ typography: 'subtitle2', color: 'text.primary' }}>
                    Also works as
                  </FormLabel>
                  <FormHelperText sx={{ mt: 0.25, mb: selectedRole === 'ADMIN' ? 0 : 1.25 }}>
                    {errors.extraRoles?.message ?? (selectedRole === 'ADMIN'
                      ? 'An Admin already works in every module.'
                      : 'Optional. Each one adds what that role can do to the main role.')}
                  </FormHelperText>
                  {selectedRole !== 'ADMIN' && (
                    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}>
                      {extraRoleOptions
                        .filter((option) => option.value !== selectedRole)
                        .map((option) => {
                          const checked = chosen.includes(option.value)
                          return (
                            <Box
                              component="label"
                              key={option.value}
                              sx={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 1.25,
                                p: 1.25,
                                border: 1,
                                borderColor: checked ? 'primary.main' : 'divider',
                                borderRadius: 1.5,
                                bgcolor: checked ? 'action.selected' : 'transparent',
                                cursor: 'pointer',
                                transition: 'border-color 120ms ease, background-color 120ms ease',
                                '&:hover': { borderColor: checked ? 'primary.main' : 'text.secondary' },
                              }}
                            >
                              <Checkbox
                                size="small"
                                checked={checked}
                                onChange={() => toggle(option.value)}
                                onBlur={field.onBlur}
                                sx={{ p: 0, mt: '1px' }}
                              />
                              <Box sx={{ minWidth: 0 }}>
                                <Typography variant="body2" fontWeight={650}>{option.label}</Typography>
                                <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
                                  {option.adds}
                                </Typography>
                              </Box>
                            </Box>
                          )
                        })}
                    </Box>
                  )}
                </FormControl>
              )
            }}
          />
          {canHaveCustomerServiceAccess(selectedRole) && (
            <Controller
              name="customerServiceAccess"
              control={control}
              render={({ field }) => (
                <FormControl>
                  <FormControlLabel
                    label="Customer Service access"
                    control={(
                      <Switch
                        checked={Boolean(field.value)}
                        onChange={(_, checked) => field.onChange(checked)}
                        onBlur={field.onBlur}
                        slotProps={{ input: { ref: field.ref, name: field.name } }}
                      />
                    )}
                  />
                  <FormHelperText sx={{ mt: 0 }}>
                    Only this person, besides their Scheduling work. They will see customers&apos; contact details.
                  </FormHelperText>
                </FormControl>
              )}
            />
          )}

          {showScopeSelector && (
            <Controller
              name="allProjects"
              control={control}
              render={({ field }) => (
                <FormControl fullWidth>
                  <InputLabel id="user-scope-label">Project access</InputLabel>
                  <Select
                    labelId="user-scope-label"
                    label="Project access"
                    value={field.value ? 'all' : 'selected'}
                    onChange={(event) =>
                      field.onChange(event.target.value === 'all')
                    }
                    onBlur={field.onBlur}
                  >
                    <MenuItem value="all">All projects</MenuItem>
                    <MenuItem value="selected">Selected projects</MenuItem>
                  </Select>
                </FormControl>
              )}
            />
          )}

          {showProjectPicker && (
            <Controller
              name="projectAccess"
              control={control}
              render={({ field }) => (
                <Autocomplete
                  multiple
                  disableCloseOnSelect
                  options={communities.map((community) => community.id)}
                  getOptionLabel={(communityId) => {
                    const community = communities.find(({ id }) => id === communityId)
                    return community ? communityLabel(community) : String(communityId)
                  }}
                  value={field.value}
                  onChange={(_, nextValue) => field.onChange(nextValue)}
                  onBlur={field.onBlur}
                  size="small"
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label="Projects"
                      placeholder="Add project"
                      error={Boolean(errors.projectAccess)}
                      helperText={
                        errors.projectAccess?.message ??
                        'The user only sees the projects listed here.'
                      }
                    />
                  )}
                />
              )}
            />
          )}

          {user && (
            <Controller
              name="isActive"
              control={control}
              render={({ field }) => (
                <FormControl fullWidth>
                  <InputLabel id="user-status-label">Status</InputLabel>
                  <Select
                    labelId="user-status-label"
                    label="Status"
                    value={field.value ? 'active' : 'inactive'}
                    onChange={(event) =>
                      field.onChange(event.target.value === 'active')
                    }
                    onBlur={field.onBlur}
                    disabled={editingSelf}
                  >
                    <MenuItem value="active">Active</MenuItem>
                    <MenuItem value="inactive">Inactive</MenuItem>
                  </Select>
                  <FormHelperText>
                    {editingSelf
                      ? 'You cannot deactivate your own account.'
                      : field.value
                        ? 'The user can sign in.'
                        : 'The user keeps their history but cannot sign in.'}
                  </FormHelperText>
                </FormControl>
              )}
            />
          )}
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2.5, pt: 1.5 }}>
        <Button color="inherit" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" variant="contained" disabled={saving} disableElevation>
          {saving ? 'Saving…' : user ? 'Save changes' : 'Send invitation'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
