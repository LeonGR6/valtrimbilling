import { useMemo, useState } from 'react'
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  InputAdornment,
  Link,
  Snackbar,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Typography,
} from '@mui/material'
import ClearRoundedIcon from '@mui/icons-material/ClearRounded'
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded'
import PendingActionsRoundedIcon from '@mui/icons-material/PendingActionsRounded'
import PostAddRoundedIcon from '@mui/icons-material/PostAddRounded'
import ReceiptLongOutlinedIcon from '@mui/icons-material/ReceiptLongOutlined'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded'

import {
  CatalogEmptyState,
  CatalogPageHeader,
  CatalogSkeletonRows,
  FigureStrip,
  StatusTabs,
  catalogTableSx,
  focusRingSx,
} from '../../../components/common/CatalogPage'
import ResponsiveCreateButton from '../../../components/common/ResponsiveCreateButton'
import { usePersistentState } from '../../../hooks/usePersistentState.js'
import { formatCurrency, formatDate } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { useChangeOrders } from '../hooks/useChangeOrderData.js'
import { usePoImport } from '../hooks/usePoImport.js'
import { useChangeOrderMoves } from '../hooks/useChangeOrderMoves.jsx'
import {
  canEditChangeOrders,
  changeOrderListDate,
  changeOrderMoveNotice,
  changeOrderStatusTabs,
  filterChangeOrders,
  summarizeChangeOrders,
} from '../services/changeOrderRecord.js'
import ChangeOrderApprovalSteps from './ChangeOrderApprovalSteps.jsx'
import ChangeOrderDocumentsCatalog from './ChangeOrderDocumentsCatalog.jsx'
import ChangeOrderRowActions from './ChangeOrderRowActions.jsx'
import ChangeOrderStatusChip from './ChangeOrderStatusChip.jsx'
import HyphenExtras from './HyphenExtras.jsx'
import PendingPoOrders from './PendingPoOrders.jsx'
import { useHyphenExtras } from '../hooks/useHyphenExtras.js'
import { usePoImportCards } from '../hooks/usePoImportCards.jsx'
import { pendingPoItems } from '../utils/poImport.js'

const isSection = (value) => ['orders', 'pending', 'documents'].includes(value)

/**
 * Every Extra / Change Order, newest first; a row opens its detail. The last column has what can be done
 * with each one without opening it (edit, move it between statuses, cancel, delete a Draft), for the
 * roles that can write.
 */
export default function ChangeOrdersList() {
  const navigate = useNavigate()
  const { profile } = useAuth()
  const canEdit = canEditChangeOrders(profile?.roles)
  const { orders, loading, error, reload, refresh } = useChangeOrders()
  // What went wrong with a move made from the menu, and what was done once it worked.
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  // The Extra / CO just approved from its row: the email to the team and its events are asked right here.
  const [approvedId, setApprovedId] = useState(null)
  const { startMove, dialog } = useChangeOrderMoves({
    onChanged: async (order, move) => {
      await refresh()
      if (move) setNotice(changeOrderMoveNotice(order.number, move.to))
      if (move?.to === 'APPROVED') setApprovedId(order.id)
    },
    onError: setActionError,
  })
  const columns = canEdit ? 9 : 8
  // The list of Extras / COs, the ones still to create from a builder's PO, or their documents grouped by Job.
  const [savedSection, setSavedSection] = usePersistentState('change-orders:section', 'orders', isSection)
  // A link from another screen opens its section: `?section=pending`.
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedSection = searchParams.get('section')
  const wantedSection = isSection(linkedSection) ? linkedSection : savedSection
  const section = wantedSection === 'pending' && !canEdit ? 'orders' : wantedSection
  const setSection = (value) => {
    setSavedSection(value)
    if (linkedSection) setSearchParams({}, { replace: true })
  }
  // The builder POs uploaded whose Extras / COs are not created yet (waiting for their Job, or orders to review),
  // for the roles that create them. What is created there shows up in the list right away.
  const poImport = usePoImport({ enabled: canEdit, days: 365 })
  const pending = useMemo(() => pendingPoItems(poImport.items), [poImport.items])
  const { card: poCard, dialog: poDialog } = usePoImportCards(poImport, { onChanged: () => refresh() })

  // The extra work the builders sent through Hyphen, filled in and waiting to be confirmed.
  const hyphen = useHyphenExtras({ enabled: canEdit })
  const hyphenPending = hyphen.groups?.ready.length ?? 0
  const toCreate = pending.length + hyphenPending

  const [status, setStatus] = useState('ALL')
  const [search, setSearch] = useState('')

  const tabs = useMemo(() => changeOrderStatusTabs(orders), [orders])
  const totals = useMemo(() => summarizeChangeOrders(orders), [orders])
  // Every Extra / CO that matches is listed: no pages.
  const filtered = useMemo(
    () => filterChangeOrders(orders, { status, search }),
    [orders, status, search],
  )

  // The builder's PO comes first: it fills the Extra / CO. Filling one by hand stays next to it.
  const createAction = canEdit && (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ width: { xs: '100%', sm: 'auto' } }}>
      <ResponsiveCreateButton
        label="Upload PO"
        mobileLabel="Upload PO"
        startIcon={<UploadFileRoundedIcon />}
        onClick={() => navigate('/change-orders/from-po')}
      />
      <ResponsiveCreateButton
        label="New by hand"
        mobileLabel="New by hand"
        variant="outlined"
        aria-label="New Extra / Change Order by hand"
        onClick={() => navigate('/change-orders/new')}
      />
    </Stack>
  )

  return (
    <Box sx={{ minHeight: '100%', bgcolor: 'background.default' }}>
      <CatalogPageHeader
        title="Extra / Change Orders"
        subtitle="Extra work asked by a builder, priced lot by lot."
        meta={!loading && !error && orders.length > 0 && (
          <FigureStrip
            label="Extras / Change Orders summary"
            figures={[
              { label: 'Extras / COs', value: totals.count },
              { label: 'Total, without cancelled', value: formatCurrency(totals.total) },
            ]}
          />
        )}
        actions={createAction}
        borderless
      />
      <Box sx={{ px: { xs: 2.5, md: 4 }, bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider' }}>
        <Tabs
          value={section}
          onChange={(_event, value) => setSection(value)}
          aria-label="Extras / Change Orders sections"
          sx={{ minHeight: 40, '& .MuiTab-root': { minHeight: 40, py: 0 } }}
        >
          <Tab value="orders" icon={<PostAddRoundedIcon />} iconPosition="start" label="Extras / COs" />
          {canEdit && (
            <Tab
              value="pending"
              icon={<PendingActionsRoundedIcon />}
              iconPosition="start"
              label={(
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <span>To create</span>
                  {toCreate > 0 && <Chip size="small" color="warning" label={toCreate} sx={{ height: 20, fontWeight: 700 }} />}
                </Stack>
              )}
            />
          )}
          <Tab value="documents" icon={<FolderOpenRoundedIcon />} iconPosition="start" label="Documents" />
        </Tabs>
      </Box>

      {section === 'documents' ? (
        <ChangeOrderDocumentsCatalog orders={orders} loading={loading} />
      ) : section === 'pending' ? (
        <Box sx={{ p: { xs: 2.5, md: 4 } }}>
          <PendingPoOrders
            items={pending}
            card={poCard}
            loading={poImport.loading}
            error={poImport.error}
            onRetry={poImport.reload}
            hyphenPending={hyphenPending}
            hyphen={hyphen.error ? (
              <Alert severity="error" action={<Button color="inherit" size="small" onClick={hyphen.reload}>Retry</Button>}>
                {hyphen.error}
              </Alert>
            ) : hyphen.groups && (
              <HyphenExtras
                groups={hyphen.groups}
                onChanged={(message) => {
                  hyphen.reload()
                  if (!message) return
                  setNotice(message)
                  refresh()
                }}
              />
            )}
          />
        </Box>
      ) : (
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
            direction={{ xs: 'column', lg: 'row' }}
            sx={{
              alignItems: { lg: 'center' },
              justifyContent: 'space-between',
              borderBottom: 1,
              borderColor: 'divider',
            }}
          >
            <Box sx={{ px: 1, borderBottom: { xs: 1, lg: 0 }, borderColor: 'divider' }}>
              <StatusTabs
                label="Filter Extras / Change Orders by status"
                value={status}
                onChange={setStatus}
                options={tabs}
              />
            </Box>
            <Box sx={{ p: 1.25 }}>
              <TextField
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                size="small"
                placeholder="Search number, PO / CO #, builder, job or who requested"
                sx={{ width: { xs: '100%', lg: 460 } }}
                slotProps={{
                  htmlInput: { 'aria-label': 'Search Extras / Change Orders' },
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchRoundedIcon fontSize="small" color="action" />
                      </InputAdornment>
                    ),
                    endAdornment: search ? (
                      <InputAdornment position="end">
                        <IconButton
                          size="small"
                          edge="end"
                          aria-label="Clear search"
                          onClick={() => setSearch('')}
                        >
                          <ClearRoundedIcon fontSize="small" />
                        </IconButton>
                      </InputAdornment>
                    ) : null,
                  },
                }}
              />
            </Box>
          </Stack>

          {error && (
            <Alert
              severity="error"
              action={<Button color="inherit" size="small" onClick={reload}>Retry</Button>}
              sx={{ borderRadius: 0 }}
            >
              {error}
            </Alert>
          )}

          {actionError && (
            <Alert severity="error" onClose={() => setActionError('')} sx={{ borderRadius: 0 }}>
              {actionError}
            </Alert>
          )}

          <TableContainer>
            <Table
              size="small"
              aria-label="Extras / Change Orders"
              aria-busy={loading}
              sx={[{ minWidth: canEdit ? 940 : 860 }, catalogTableSx]}
            >
              <TableHead>
                <TableRow>
                  <TableCell>Extra / CO</TableCell>
                  <TableCell>PO / CO #</TableCell>
                  <TableCell>Builder</TableCell>
                  <TableCell>Requested by</TableCell>
                  <TableCell>Date</TableCell>
                  <TableCell align="right">Lines</TableCell>
                  <TableCell align="right">Total</TableCell>
                  <TableCell>Status</TableCell>
                  {canEdit && <TableCell align="right" sx={{ width: 96 }}>Actions</TableCell>}
                </TableRow>
              </TableHead>
              <TableBody>
                {loading && <CatalogSkeletonRows columns={columns} />}
                {!loading && filtered.map((order) => (
                  <TableRow
                    key={order.id}
                    hover
                    onClick={() => navigate(`/change-orders/${order.id}`)}
                    sx={{ cursor: 'pointer' }}
                  >
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      <Link
                        component={RouterLink}
                        to={`/change-orders/${order.id}`}
                        onClick={(event) => event.stopPropagation()}
                        underline="hover"
                        variant="body2"
                        color="text.primary"
                        sx={{ fontWeight: 700, ...focusRingSx }}
                      >
                        {order.number}
                      </Link>
                      {order.internalNumber && order.internalNumber !== order.number && (
                        <Typography variant="caption" color="textSecondary" component="div">
                          {order.internalNumber}
                        </Typography>
                      )}
                      {order.fromPackage && (
                        <Typography variant="caption" color="primary" sx={{ fontWeight: 600 }} component="div">
                          From package {order.sourcePackageNumber}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell sx={{ maxWidth: 240 }}>
                      {order.poCoNumber
                        ? (
                          <Typography variant="body2" sx={{ fontWeight: 500 }} noWrap title={order.poCoNumber}>
                            {order.poCoNumber}
                          </Typography>
                        )
                        : <Typography variant="body2" color="textDisabled" aria-label="No PO / CO #">—</Typography>}
                    </TableCell>
                    <TableCell sx={{ maxWidth: 260 }}>
                      <Typography variant="body2" sx={{ fontWeight: 500 }} noWrap>
                        {order.builderName}
                      </Typography>
                      <Typography variant="caption" color="textSecondary" noWrap component="div">
                        #{order.jobCode} · {order.community}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Typography variant="body2" noWrap>{order.requestedBy}</Typography>
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {formatDate(changeOrderListDate(order))}
                    </TableCell>
                    <TableCell align="right">{order.lineCount}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                      {formatCurrency(order.totalAmount)}
                    </TableCell>
                    <TableCell>
                      <ChangeOrderStatusChip status={order.status} />
                    </TableCell>
                    {canEdit && (
                      // The menu is not part of the row's link: its clicks must not open the page.
                      <TableCell align="right" onClick={(event) => event.stopPropagation()}>
                        <ChangeOrderRowActions order={order} role={profile?.roles} onMove={startMove} />
                      </TableCell>
                    )}
                  </TableRow>
                ))}
                {!loading && !error && filtered.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={columns} sx={{ p: 0 }}>
                      {orders.length === 0 ? (
                        <CatalogEmptyState
                          icon={<ReceiptLongOutlinedIcon color="disabled" sx={{ fontSize: 36 }} />}
                          title="No Extras / Change Orders yet"
                          description="Upload the builder's PO and its Extra / CO is filled in for you, or fill one by hand."
                          action={createAction || undefined}
                        />
                      ) : (
                        <CatalogEmptyState
                          title="No Extras / Change Orders match"
                          description="Try another status or other words."
                          action={(
                            <Button
                              size="small"
                              onClick={() => {
                                setStatus('ALL')
                                setSearch('')
                              }}
                            >
                              Clear filters
                            </Button>
                          )}
                        />
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </Box>
      </Box>
      )}

      {dialog}
      {poDialog}
      {approvedId && (
        <ChangeOrderApprovalSteps
          key={approvedId}
          changeOrderId={approvedId}
          onFinished={(said) => {
            setApprovedId(null)
            if (said.length > 0) setNotice(said.join(' '))
          }}
        />
      )}
      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={notice.length > 80 ? 8000 : 4000}
        onClose={(_, reason) => reason !== 'clickaway' && setNotice('')}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="success" onClose={() => setNotice('')} sx={{ width: '100%' }}>
          {notice}
        </Alert>
      </Snackbar>
    </Box>
  )
}
