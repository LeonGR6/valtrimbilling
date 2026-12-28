import { useMemo, useState } from 'react'
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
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
import CheckCircleOutlineRoundedIcon from '@mui/icons-material/CheckCircleOutlineRounded'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import FilterListRoundedIcon from '@mui/icons-material/FilterListRounded'
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import ResponsiveCreateButton from '../../../components/common/ResponsiveCreateButton'
import { formatPhoneNumber } from '../../../utils/phoneNumbers.js'
import { contactTypeNames } from '../data/builderContacts.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { useBuilderContacts } from '../context/useBuilderContacts.js'
import { getInitials } from '../../../utils/initials.js'
import { useProductionActivities } from '../../calendar/context/useProductionActivities.js'
import DeactivateContactDialog from '../../jobs/components/DeactivateContactDialog.jsx'
import { useJobs } from '../../jobs/context/useJobs.js'
import { superintendentParts } from '../../jobs/utils/contactJobs.js'
import ContactDialog from './ContactDialog.jsx'

export default function BuilderContactsCatalog() {
  const {
    contacts,
    contactTypes,
    loading: contactsLoading,
    error: contactsError,
    canManageBuilderContacts,
    refreshContacts,
    createContact,
    updateContact,
    deactivateContact,
    reactivateContact,
  } = useBuilderContacts()
  const {
    builders,
    loading: buildersLoading,
    error: buildersError,
    refreshBuilders,
  } = useBuilders()
  const { jobs, replaceJobContact } = useJobs()
  const { refreshActivitiesOlderThan } = useProductionActivities()
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [builderFilter, setBuilderFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [menuAnchor, setMenuAnchor] = useState(null)
  const [selectedContact, setSelectedContact] = useState(null)
  const [dialogState, setDialogState] = useState(null)
  const [statusTarget, setStatusTarget] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [notice, setNotice] = useState(null)
  const typeNames = useMemo(() => contactTypeNames(contactTypes), [contactTypes])
  const buildersById = useMemo(
    () => new Map(builders.map((builder) => [builder.id, builder])),
    [builders],
  )

  const availableBuilders = useMemo(() => builders.filter((builder) => (
    builder.isActive || contacts.some((contact) => contact.builderId === builder.id)
  )), [builders, contacts])

  const filteredContacts = useMemo(() => {
    const query = search.trim().toLowerCase()

    return contacts.filter((contact) => {
      const matchesSearch =
        !query ||
        [
          contact.name,
          contact.email,
          contact.phone,
          contact.officePhone,
          contact.typeName,
          contact.builderCode,
          contact.builderName,
          buildersById.get(contact.builderId)?.name,
          buildersById.get(contact.builderId)?.code,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(query)
      const matchesType =
        typeFilter === 'all'
        || contact.typeName.toLowerCase() === typeFilter.toLowerCase()
      const matchesBuilder =
        builderFilter === 'all' || contact.builderId === Number(builderFilter)
      const matchesStatus =
        statusFilter === 'all'
        || (statusFilter === 'active' ? contact.isActive : !contact.isActive)

      return matchesSearch && matchesType && matchesBuilder && matchesStatus
    })
  }, [builderFilter, buildersById, contacts, search, statusFilter, typeFilter])

  const handleMenuOpen = (event, contact) => {
    setMenuAnchor(event.currentTarget)
    setSelectedContact(contact)
  }

  const handleMenuClose = () => {
    setMenuAnchor(null)
    setSelectedContact(null)
  }

  const openEditDialog = () => {
    setDialogState({ mode: 'edit', contact: selectedContact })
    handleMenuClose()
  }

  const openStatusDialog = () => {
    setStatusTarget(selectedContact)
    handleMenuClose()
  }

  const handleSave = async (form) => {
    setSubmitting(true)
    try {
      if (dialogState?.mode === 'edit') {
        const { contact } = dialogState
        const [part] = contact.isActive && !form.isActive ? superintendentParts(contact, jobs, contacts) : []
        if (part) {
          throw new Error(`${contact.name} has ${part.jobs.length} active ${part.jobs.length === 1 ? 'Job' : 'Jobs'}. Use Deactivate in the menu of the list to choose who takes them.`)
        }
        await updateContact(dialogState.contact.id, form)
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

  const handleStatusChange = async (replacements) => {
    if (!statusTarget) return

    setSubmitting(true)
    try {
      if (statusTarget.isActive) {
        const [part] = superintendentParts(statusTarget, jobs, contacts)
        const replacementId = part ? replacements[part.type] : null
        await deactivateContact(statusTarget.id, replacementId)
        if (part) {
          replaceJobContact(statusTarget.id, { [part.field]: replacementId })
          refreshActivitiesOlderThan(0)
        }
        setNotice({ severity: 'success', message: 'Contact deactivated.' })
      } else {
        await reactivateContact(statusTarget.id)
        setNotice({ severity: 'success', message: 'Contact reactivated.' })
      }
      setStatusTarget(null)
    } catch (statusError) {
      setNotice({ severity: 'error', message: statusError.message })
    } finally {
      setSubmitting(false)
    }
  }

  const dialogBuilders = builders.filter(
    (builder) => builder.isActive || builder.id === dialogState?.contact?.builderId,
  )
  const loading = contactsLoading || buildersLoading
  const loadError = contactsError || buildersError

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
          <Typography variant="h5" color="textPrimary" sx={{ fontWeight: 700 }}>
            Builder Contacts
          </Typography>
          <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
            Superintendents and accounts payable contacts on the builder side.
          </Typography>
        </Box>
        {canManageBuilderContacts && (
          <ResponsiveCreateButton
            label="New contact"
            disabled={buildersLoading || builders.length === 0}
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
              placeholder="Search contacts, builders or phone numbers..."
              sx={{ width: { xs: '100%', md: 340 } }}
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
            <FormControl size="small" sx={{ minWidth: 200 }}>
              <InputLabel id="contact-builder-filter-label">Builder</InputLabel>
              <Select
                labelId="contact-builder-filter-label"
                label="Builder"
                value={builderFilter}
                onChange={(event) => setBuilderFilter(event.target.value)}
                startAdornment={
                  <InputAdornment position="start">
                    <FilterListRoundedIcon fontSize="small" color="action" />
                  </InputAdornment>
                }
              >
                <MenuItem value="all">All builders</MenuItem>
                {availableBuilders.map((builder) => (
                  <MenuItem key={builder.id} value={String(builder.id)}>
                    {builder.name}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 210 }}>
              <InputLabel id="contact-type-filter-label">Contact type</InputLabel>
              <Select
                labelId="contact-type-filter-label"
                label="Contact type"
                value={typeFilter}
                onChange={(event) => setTypeFilter(event.target.value)}
              >
                <MenuItem value="all">All types</MenuItem>
                {typeNames.map((typeName) => (
                  <MenuItem key={typeName} value={typeName}>
                    {typeName}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 170 }}>
              <InputLabel id="contact-status-filter-label">Status</InputLabel>
              <Select
                labelId="contact-status-filter-label"
                label="Status"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                <MenuItem value="all">All contacts</MenuItem>
                <MenuItem value="active">Active</MenuItem>
                <MenuItem value="inactive">Inactive</MenuItem>
              </Select>
            </FormControl>
          </Stack>

          {loadError && (
            <Alert
              severity="error"
              action={(
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => {
                    refreshContacts().catch(() => {})
                    refreshBuilders().catch(() => {})
                  }}
                >
                  Retry
                </Button>
              )}
              sx={{ borderRadius: 0 }}
            >
              {loadError}
            </Alert>
          )}

          <TableContainer>
            <Table sx={{ minWidth: 1000 }}>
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
                  <TableCell>Builder</TableCell>
                  <TableCell>Type</TableCell>
                  <TableCell>Phone</TableCell>
                  <TableCell>Status</TableCell>
                  {canManageBuilderContacts && (
                    <TableCell align="right" width={72}>Actions</TableCell>
                  )}
                </TableRow>
              </TableHead>
              <TableBody>
                {loading && (
                  <TableRow>
                    <TableCell
                      colSpan={canManageBuilderContacts ? 6 : 5}
                      sx={{ py: 8, textAlign: 'center' }}
                    >
                      <CircularProgress size={32} aria-label="Loading Builder Contacts" />
                      <Typography variant="body2" color="textSecondary" sx={{ mt: 1.5 }}>
                        Loading Builder Contacts…
                      </Typography>
                    </TableCell>
                  </TableRow>
                )}

                {!loading && filteredContacts.map((contact) => (
                  <TableRow
                    key={contact.id}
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
                          {getInitials(contact.name)}
                        </Avatar>
                        <Box sx={{ minWidth: 0 }}>
                          <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
                            {contact.name}
                          </Typography>
                          <Typography
                            variant="caption"
                            color="textSecondary"
                            noWrap
                            component="div"
                          >
                            {contact.email}
                          </Typography>
                        </Box>
                      </Stack>
                    </TableCell>
                    <TableCell>
                      <Typography variant="body2" color="textSecondary" noWrap>
                        {contact.builderName
                          || buildersById.get(contact.builderId)?.name
                          || 'Unknown builder'}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Chip
                        label={contact.typeName}
                        size="small"
                        variant="outlined"
                        color={contact.type === 'AP_CONTACT' ? 'primary' : 'default'}
                      />
                    </TableCell>
                    <TableCell>
                      <Typography variant="body2" color="textSecondary" noWrap>
                        {contact.phone
                          ? formatPhoneNumber(contact.phone)
                          : contact.officePhone
                            ? formatPhoneNumber(contact.officePhone)
                            : 'No phone'}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Chip
                        label={contact.isActive ? 'Active' : 'Inactive'}
                        size="small"
                        color={contact.isActive ? 'success' : 'default'}
                        variant={contact.isActive ? 'filled' : 'outlined'}
                      />
                    </TableCell>
                    {canManageBuilderContacts && (
                      <TableCell align="right">
                        <IconButton
                          size="small"
                          aria-label={`Actions for ${contact.name}`}
                          onClick={(event) => handleMenuOpen(event, contact)}
                        >
                          <MoreHorizRoundedIcon />
                        </IconButton>
                      </TableCell>
                    )}
                  </TableRow>
                ))}

                {!loading && filteredContacts.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={canManageBuilderContacts ? 6 : 5}
                      sx={{ py: 8, textAlign: 'center' }}
                    >
                      <SearchRoundedIcon color="action" sx={{ fontSize: 40, mb: 1 }} />
                      <Typography sx={{ fontWeight: 600 }}>
                        {loading ? 'Loading contacts...' : 'No contacts found'}
                      </Typography>
                      <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
                        {loading
                          ? 'Loading Builder Contacts from Supabase.'
                          : 'Try changing your search, builder, type or status filter.'}
                      </Typography>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </Box>
      </Box>

      {canManageBuilderContacts && (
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
            onClick={openStatusDialog}
            sx={{ color: selectedContact?.isActive ? 'error.main' : 'success.main' }}
          >
            {selectedContact?.isActive
              ? <BlockRoundedIcon fontSize="small" sx={{ mr: 1.25 }} />
              : <CheckCircleOutlineRoundedIcon fontSize="small" sx={{ mr: 1.25 }} />}
            {selectedContact?.isActive ? 'Deactivate' : 'Reactivate'}
          </MenuItem>
        </Menu>
      )}

      {dialogState && (
        <ContactDialog
          key={dialogState.contact?.id ?? 'new'}
          contact={dialogState.contact}
          contacts={contacts}
          builders={dialogBuilders}
          typeNames={typeNames}
          onClose={() => setDialogState(null)}
          onSave={handleSave}
          submitting={submitting}
        />
      )}

      {statusTarget?.isActive && (
        <DeactivateContactDialog
          name={statusTarget.name}
          parts={superintendentParts(statusTarget, jobs, contacts)}
          note={`${statusTarget.name} will remain in the history but will no longer be available for new assignments.`}
          addHint="This Builder has no other active Jobsite Superintendent. Add one and come back."
          submitting={submitting}
          onClose={() => setStatusTarget(null)}
          onConfirm={handleStatusChange}
        />
      )}

      <Dialog
        open={Boolean(statusTarget) && !statusTarget.isActive}
        onClose={submitting ? undefined : () => setStatusTarget(null)}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>Reactivate contact?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="textSecondary">
            {`${statusTarget?.name ?? 'This contact'} will be available for assignments again.`}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button color="inherit" disabled={submitting} onClick={() => setStatusTarget(null)}>
            Cancel
          </Button>
          <Button
            color="success"
            variant="contained"
            disabled={submitting}
            onClick={() => handleStatusChange()}
            disableElevation
          >
            {submitting
              ? 'Saving...'
              : 'Reactivate contact'}
          </Button>
        </DialogActions>
      </Dialog>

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
