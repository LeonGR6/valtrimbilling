import { useMemo, useState } from 'react'
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  FormControl,
  IconButton,
  InputAdornment,
  InputLabel,
  Menu,
  MenuItem,
  Select,
  Snackbar,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material'
import BlockRoundedIcon from '@mui/icons-material/BlockRounded'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import FilterListRoundedIcon from '@mui/icons-material/FilterListRounded'
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import ResponsiveCreateButton from '../../../components/common/ResponsiveCreateButton'
import { formatPhoneNumber } from '../../../utils/phoneNumbers.js'
import { personTypeLabels } from '../data/people.js'
import { usePeople } from '../context/usePeople.js'
import { getInitials } from '../../../utils/initials.js'
import { useProductionActivities } from '../../calendar/context/useProductionActivities.js'
import DeactivateContactDialog from '../../jobs/components/DeactivateContactDialog.jsx'
import { useJobs } from '../../jobs/context/useJobs.js'
import { companyContactParts } from '../../jobs/utils/contactJobs.js'
import PersonDialog from './PersonDialog.jsx'

export default function PeopleCatalog() {
  const {
    people,
    loading,
    error,
    canManageContacts,
    refreshPeople,
    createContact,
    updateContact,
    deactivateContact,
  } = usePeople()
  const { jobs, replaceJobContact } = useJobs()
  const { refreshActivitiesOlderThan } = useProductionActivities()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [menuAnchor, setMenuAnchor] = useState(null)
  const [selectedPerson, setSelectedPerson] = useState(null)
  const [dialogState, setDialogState] = useState(null)
  const [deactivateTarget, setDeactivateTarget] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [notice, setNotice] = useState(null)

  const filteredPeople = useMemo(() => {
    const query = search.trim().toLowerCase()

    return people.filter((person) => {
      const matchesSearch =
        !query ||
        [
          person.name,
          person.phone,
          person.officePhone,
          person.email,
          person.territory,
          ...person.types.map((type) => personTypeLabels[type]),
        ]
          .join(' ')
          .toLowerCase()
          .includes(query)
      const matchesStatus =
        status === 'all' ||
        (status === 'active' ? person.isActive : !person.isActive)

      return matchesSearch && matchesStatus
    })
  }, [people, search, status])

  const handleMenuOpen = (event, person) => {
    setMenuAnchor(event.currentTarget)
    setSelectedPerson(person)
  }

  const handleMenuClose = () => {
    setMenuAnchor(null)
    setSelectedPerson(null)
  }

  const openEditDialog = () => {
    setDialogState({ mode: 'edit', person: selectedPerson })
    handleMenuClose()
  }

  const openDeactivateDialog = () => {
    setDeactivateTarget(selectedPerson)
    handleMenuClose()
  }

  const handleSave = async (form) => {
    setSubmitting(true)
    try {
      if (dialogState?.mode === 'edit') {
        await updateContact(dialogState.person.id, form)
        setNotice({ severity: 'success', message: 'Contact updated.' })
      } else {
        await createContact(form)
        setNotice({ severity: 'success', message: 'Contact created.' })
      }

      setDialogState(null)
    } catch (saveError) {
      setNotice({ severity: 'error', message: saveError.message })
    } finally {
      setSubmitting(false)
    }
  }

  const handleDeactivate = async (replacements) => {
    setSubmitting(true)
    try {
      const parts = companyContactParts(deactivateTarget, jobs, people)
      await deactivateContact(deactivateTarget.id, replacements)
      if (parts.length > 0) {
        replaceJobContact(deactivateTarget.id, Object.fromEntries(parts.map((part) => [part.field, replacements[part.type]])))
        refreshActivitiesOlderThan(0)
      }
      setDeactivateTarget(null)
      setNotice({ severity: 'success', message: 'Contact deactivated.' })
    } catch (deactivateError) {
      setNotice({ severity: 'error', message: deactivateError.message })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Box sx={{ minHeight: '100%', bgcolor: 'background.default' }}>
      <Box
        sx={{
          px: { xs: 2.5, md: 4 },
          py: 3,
          bgcolor: 'background.paper',
          borderBottom: 1,
          borderColor: 'divider',
          display: 'flex',
          alignItems: { xs: 'flex-start', sm: 'center' },
          justifyContent: 'space-between',
          gap: 2,
          flexDirection: { xs: 'column', sm: 'row' },
        }}
      >
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 700 }} color="textPrimary">
            Company Contacts
          </Typography>
          <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
            Manage the Valtrim people who can be assigned to jobs: supervisors, estimators, coordinators and more.
          </Typography>
        </Box>
        {canManageContacts && (
          <ResponsiveCreateButton
            label="New contact"
            onClick={() => setDialogState({ mode: 'create' })}
          />
        )}
      </Box>

      <Box sx={{ p: { xs: 2.5, md: 4 } }}>
        <Box
          sx={{
            bgcolor: 'background.paper',
            border: 1,
            borderColor: 'divider',
            borderRadius: 2,
            overflow: 'hidden',
          }}
        >
          <Stack
            direction={{ xs: 'column', md: 'row' }}
            spacing={1.5}
            sx={{ p: 2.5, borderBottom: 1, borderColor: 'divider' }}
          >
            <TextField
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              size="small"
              placeholder="Search contacts, types or contact information..."
              sx={{ width: { xs: '100%', md: 380 } }}
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchRoundedIcon fontSize="small" color="action" />
                    </InputAdornment>
                  ),
                },
              }}
            />
            <FormControl size="small" sx={{ minWidth: 180 }}>
              <InputLabel id="supervisor-status-filter-label">Status</InputLabel>
              <Select
                labelId="supervisor-status-filter-label"
                label="Status"
                value={status}
                onChange={(event) => setStatus(event.target.value)}
                startAdornment={(
                  <InputAdornment position="start">
                    <FilterListRoundedIcon fontSize="small" color="action" />
                  </InputAdornment>
                )}
              >
                <MenuItem value="all">All contacts</MenuItem>
                <MenuItem value="active">Active</MenuItem>
                <MenuItem value="inactive">Inactive</MenuItem>
              </Select>
            </FormControl>
          </Stack>

          {error && (
            <Alert
              severity="error"
              action={(
                <Button color="inherit" size="small" onClick={() => refreshPeople().catch(() => {})}>
                  Retry
                </Button>
              )}
              sx={{ borderRadius: 0 }}
            >
              {error}
            </Alert>
          )}

          <TableContainer>
            <Table sx={{ minWidth: 900 }}>
              <TableHead>
                <TableRow
                  sx={{
                    bgcolor: 'sidebar.bg',
                    '& .MuiTableCell-root': {
                      color: 'text.secondary',
                      fontSize: 12,
                      fontWeight: 700,
                      letterSpacing: '0.04em',
                      textTransform: 'uppercase',
                    },
                  }}
                >
                  <TableCell>Contact</TableCell>
                  <TableCell>Phone number</TableCell>
                  <TableCell>Office phone number</TableCell>
                  <TableCell>Contact type</TableCell>
                  <TableCell>Territory</TableCell>
                  <TableCell>Status</TableCell>
                  {canManageContacts && (
                    <TableCell align="right" width={72}>Actions</TableCell>
                  )}
                </TableRow>
              </TableHead>
              <TableBody>
                {filteredPeople.map((person) => (
                  <TableRow
                    key={person.id}
                    hover
                    sx={{ '&:last-child td': { borderBottom: 0 } }}
                  >
                    <TableCell>
                      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
                        <Avatar
                          sx={{
                            width: 38,
                            height: 38,
                            bgcolor: 'primary.light',
                            color: 'primary.main',
                            fontSize: 13,
                            fontWeight: 700,
                          }}
                        >
                          {getInitials(person.name)}
                        </Avatar>
                        <Box sx={{ minWidth: 0 }}>
                          <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>
                            {person.name}
                          </Typography>
                          <Typography
                            variant="caption"
                            color="textSecondary"
                            noWrap
                            component="div"
                          >
                            {person.email}
                          </Typography>
                        </Box>
                      </Stack>
                    </TableCell>
                    <TableCell>
                      <Typography variant="body2" color="textSecondary" noWrap>
                        {person.phone ? formatPhoneNumber(person.phone) : 'No phone'}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Typography variant="body2" color="textSecondary" noWrap>
                        {person.officePhone ? formatPhoneNumber(person.officePhone) : 'No office phone'}
                      </Typography>
                    </TableCell>
                    <TableCell sx={{ maxWidth: 340 }}>
                      <Stack
                        direction="row"
                        spacing={0.75}
                        useFlexGap
                        sx={{ flexWrap: 'wrap' }}
                      >
                        {person.types.map((type) => (
                          <Chip
                            key={type}
                            label={personTypeLabels[type]}
                            size="small"
                            variant="outlined"
                            color={type === 'SUPERVISOR' ? 'primary' : 'default'}
                          />
                        ))}
                      </Stack>
                    </TableCell>
                    <TableCell>
                      <Typography variant="body2" color="textSecondary" noWrap>
                        {person.types.includes('SUPERVISOR')
                          ? person.territory || 'Not assigned'
                          : '—'}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Chip
                        label={person.isActive ? 'Active' : 'Inactive'}
                        size="small"
                        color={person.isActive ? 'success' : 'default'}
                        variant={person.isActive ? 'filled' : 'outlined'}
                        sx={{
                          fontWeight: 600,
                          ...(person.isActive && {
                            bgcolor: 'success.light',
                            color: 'success.dark',
                          }),
                        }}
                      />
                    </TableCell>
                    {canManageContacts && (
                      <TableCell align="right">
                        <IconButton
                          size="small"
                          aria-label={`Actions for ${person.name}`}
                          onClick={(event) => handleMenuOpen(event, person)}
                        >
                          <MoreHorizRoundedIcon />
                        </IconButton>
                      </TableCell>
                    )}
                  </TableRow>
                ))}

                {loading && filteredPeople.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={6 + Number(canManageContacts)}
                      sx={{ py: 8, textAlign: 'center' }}
                    >
                      <Typography color="textSecondary">Loading contacts...</Typography>
                    </TableCell>
                  </TableRow>
                )}

                {!loading && filteredPeople.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={6 + Number(canManageContacts)}
                      sx={{ py: 8, textAlign: 'center' }}
                    >
                      <SearchRoundedIcon color="action" sx={{ fontSize: 40, mb: 1 }} />
                      <Typography sx={{ fontWeight: 600 }}>No contacts found</Typography>
                      <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
                        {people.length === 0
                          ? 'Create the first contact to start the list.'
                          : 'Try changing your search or status filter.'}
                      </Typography>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </Box>
      </Box>

      <Menu
        anchorEl={menuAnchor}
        open={Boolean(menuAnchor)}
        onClose={handleMenuClose}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <MenuItem onClick={openEditDialog}>
          <EditOutlinedIcon fontSize="small" sx={{ mr: 1.25 }} />
          Edit
        </MenuItem>
        <MenuItem
          onClick={openDeactivateDialog}
          disabled={!selectedPerson?.isActive}
          sx={{ color: 'error.main' }}
        >
          <BlockRoundedIcon fontSize="small" sx={{ mr: 1.25 }} />
          Deactivate
        </MenuItem>
      </Menu>

      {dialogState && (
        <PersonDialog
          key={dialogState.person?.id ?? 'new'}
          person={dialogState.person}
          onClose={() => setDialogState(null)}
          onSave={handleSave}
          submitting={submitting}
        />
      )}

      {deactivateTarget && (
        <DeactivateContactDialog
          name={deactivateTarget.name}
          parts={companyContactParts(deactivateTarget, jobs, people)}
          note={`${deactivateTarget.name} will remain in the list as inactive.`}
          addHint="There is no other active contact of this type. Add one, or give the type to someone, and come back."
          submitting={submitting}
          onClose={() => setDeactivateTarget(null)}
          onConfirm={handleDeactivate}
        />
      )}

      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={3000}
        onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert
          severity={notice?.severity ?? 'success'}
          onClose={() => setNotice(null)}
          variant="filled"
        >
          {notice?.message}
        </Alert>
      </Snackbar>
    </Box>
  )
}
