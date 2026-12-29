import { useMemo, useState } from 'react'
import {
  Box,
  Button,
  ButtonGroup,
  Card,
  CircularProgress,
  ListItemIcon,
  Menu,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableSortLabel,
  Tooltip,
  Typography,
  Chip,
} from '@mui/material'
import ArrowDropDownRoundedIcon from '@mui/icons-material/ArrowDropDownRounded'
import ChatBubbleOutlineRoundedIcon from '@mui/icons-material/ChatBubbleOutlineRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import LayersRoundedIcon from '@mui/icons-material/LayersRounded'
import MoveToInboxRoundedIcon from '@mui/icons-material/MoveToInboxRounded'
import ReceiptLongRoundedIcon from '@mui/icons-material/ReceiptLongRounded'
import {
  formatPhase,
  formatPhaseBuilding,
} from '../../../sequence-sheets/utils/phaseBuildingCodes.js'
import { canCorrectDrawPackage } from '../../services/drawInvoicePackageRecord.js'
import { describeJobDocumentProgress } from '../../services/jobDocumentRecord.js'
import {
  describeRetentionSource,
  formatLotRange,
  formatPackageScopeEventTypes,
  summarizeRetentionSource,
} from '../../utils/drawPackages.js'
import {
  formatBillingPeriod,
  formatCurrency,
  formatDateTime,
  formatLongDate,
} from '../../utils/drawInvoiceFormatters.js'
import { formatSignedCurrency } from '../../utils/invoiceDifference.js'
import { packageNoteAuthor, summarizePackageNotes } from '../../services/packageNotesRecord.js'
import { canDeleteDraftPackage } from '../../utils/packageCatalog.js'
import { PACKAGE_SORT_COLUMNS } from '../../utils/packageCatalog.js'
import { PACKAGE_TABLE_COLUMNS, PACKAGE_TABLE_MIN_WIDTH } from '../../utils/packageTableColumns.js'
import { describePoMatches } from '../../utils/packagePoMatches.js'
import { isMultiPhasePackage } from '../../utils/packagePhaseScope.js'
import { quickbooksTableStatusView } from '../../services/quickbooksRecord.js'
import { PackageEnvironmentLabel, PackageStatusChip } from '../shared/PackageUi.jsx'

import { drawPackageStatusPalette } from '../../utils/packageStatus.js'

const quickbooksToneColors = {
  success: 'success.main',
  warning: 'warning.main',
  neutral: 'text.secondary',
}

function PackageActionMenu({ context, canManage, onOpen, onAction }) {
  const [anchorEl, setAnchorEl] = useState(null)
  const { record } = context
  const editable = canManage && canCorrectDrawPackage(record)
  const deletable = canManage && canDeleteDraftPackage(record)
  const close = () => setAnchorEl(null)
  const choose = (action) => {
    close()
    if (action === 'open') onOpen(context)
    else onAction(action, context)
  }

  return (
    <>
      <ButtonGroup size="small" variant="outlined" color="inherit">
        <Button onClick={() => onOpen(context)}>Open</Button>
        <Button
          aria-label={`More actions for ${record.packageNumber}`}
          aria-haspopup="menu"
          aria-expanded={Boolean(anchorEl)}
          onClick={(event) => setAnchorEl(event.currentTarget)}
          sx={{ minWidth: 32, px: 0.5 }}
        >
          <ArrowDropDownRoundedIcon />
        </Button>
      </ButtonGroup>
      <Menu anchorEl={anchorEl} open={Boolean(anchorEl)} onClose={close}>
        <MenuItem onClick={() => choose('open')}>Open Package</MenuItem>
        {editable && (
          <MenuItem onClick={() => choose('edit')}>
            <ListItemIcon><EditRoundedIcon fontSize="small" /></ListItemIcon>
            Edit Package
          </MenuItem>
        )}
        {editable && (
          <MenuItem onClick={() => choose('transfer')}>
            <ListItemIcon><MoveToInboxRoundedIcon fontSize="small" /></ListItemIcon>
            Move cells here
          </MenuItem>
        )}
        {deletable && (
          <MenuItem onClick={() => choose('delete')} sx={{ color: 'error.main' }}>
            <ListItemIcon><DeleteOutlineRoundedIcon fontSize="small" color="error" /></ListItemIcon>
            Delete draft
          </MenuItem>
        )}
      </Menu>
    </>
  )
}

function PackageDocumentProgress({ job, documentState }) {
  const {
    documentsByJob = {},
    requiredTypeKeysByJob = {},
    initialized = false,
    loading = false,
  } = documentState ?? {}

  if (!initialized) {
    return (
      <Box sx={{ minHeight: 44, display: 'flex', alignItems: 'center' }}>
        {loading ? (
          <CircularProgress size={18} aria-label="Loading document status" />
        ) : (
          <Typography variant="body2" color="textSecondary">Unavailable</Typography>
        )}
      </Box>
    )
  }

  const jobKey = String(job.id)
  const progress = describeJobDocumentProgress(
    requiredTypeKeysByJob[jobKey] ?? [],
    documentsByJob[jobKey] ?? [],
  )
  const statusColor = {
    complete: 'success.main',
    missing: 'warning.main',
    'not-required': 'text.secondary',
  }[progress.status]

  return (
    <Box aria-label={`Documents ${progress.countLabel}, ${progress.statusLabel}`}>
      <Typography sx={{ fontWeight: 850 }}>{progress.countLabel}</Typography>
      <Typography
        variant="body2"
        sx={{ fontWeight: 750, color: statusColor }}
      >
        {progress.statusLabel}
      </Typography>
    </Box>
  )
}

// The last note of the Package in one line, so a note is seen without opening it.
function PackageLatestNote({ record }) {
  const { count, latest } = summarizePackageNotes(record)

  if (!latest) return null

  return (
    <Tooltip
      title={(
        <Box>
          <Typography variant="caption" component="div" sx={{ fontWeight: 800 }}>
            {packageNoteAuthor(latest)} · {formatDateTime(latest.createdAt)}
          </Typography>
          <Typography variant="caption" component="div" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {latest.body}
          </Typography>
        </Box>
      )}
      slotProps={{ tooltip: { sx: { maxWidth: 360 } } }}
    >
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ mt: 0.5, alignItems: 'center', color: 'text.secondary', minWidth: 0 }}
      >
        <ChatBubbleOutlineRoundedIcon sx={{ fontSize: 14, flexShrink: 0 }} />
        <Typography variant="caption" noWrap sx={{ minWidth: 0 }}>
          {count > 1 ? `${count} notes · ` : ''}{packageNoteAuthor(latest)}: {latest.body}
        </Typography>
      </Stack>
    </Tooltip>
  )
}

function PackageQuickbooksStatus({ record }) {
  const view = quickbooksTableStatusView(record)

  if (!view) return <Typography variant="body2" color="textSecondary">—</Typography>

  return (
    <Box aria-label={`QuickBooks ${view.status}`}>
      <Typography sx={{ fontWeight: 750, color: quickbooksToneColors[view.tone] }}>
        {view.status}
      </Typography>
      {view.detail && (
        <Typography variant="body2" color="textSecondary">{view.detail}</Typography>
      )}
    </Box>
  )
}

function SortableHeader({ column, label, sort, onSort }) {
  const active = sort?.key === column
  const direction = active ? sort.direction : PACKAGE_SORT_COLUMNS[column].firstDirection

  return (
    <TableCell sortDirection={active ? direction : false}>
      <TableSortLabel
        active={active}
        direction={direction}
        onClick={() => onSort(column)}
        title={`Sort by ${PACKAGE_SORT_COLUMNS[column].label}`}
        sx={{
          color: 'inherit !important',
          // Show the arrow faintly on every sortable column so it reads as clickable.
          '& .MuiTableSortLabel-icon': {
            color: 'inherit !important',
            opacity: active ? 1 : 0.4,
          },
        }}
      >
        {label}
      </TableSortLabel>
    </TableCell>
  )
}

export default function PackageTable({
  filteredContexts,
  activeContexts,
  // What the search found by Purchase Order, by Package id: said on the row, so it is clear why it is there.
  poMatches = null,
  documentState,
  canManage,
  sort = null,
  onSort = () => {},
  onOpen,
  onAction,
  onClearFilters,
  embedded = false,
}) {
  // A Retention Release reads the options of the Packages it releases from.
  const allRecords = useMemo(() => activeContexts.map(({ record }) => record), [activeContexts])

  return (
    <>
      <Box
        sx={{
          bgcolor: 'background.paper',
          overflow: 'hidden',
          // Inside a section of the page the section draws the frame.
          ...(!embedded && { border: 1, borderColor: 'divider', borderRadius: 2 }),
        }}
      >
        <TableContainer>
          <Table
            sx={{
              minWidth: PACKAGE_TABLE_MIN_WIDTH,
              tableLayout: 'fixed',
              '& .MuiTableCell-root': { px: 1.5, py: 1.1, verticalAlign: 'top' },
              '& .MuiTableCell-head': { py: 0.9 },
              '& tbody tr:last-of-type .MuiTableCell-root': { borderBottom: 0 },
            }}
          >
            <colgroup>
              {PACKAGE_TABLE_COLUMNS.map((column) => (
                <col key={column.key} style={{ width: column.width }} />
              ))}
            </colgroup>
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
                <SortableHeader column="created" label="Package" sort={sort} onSort={onSort} />
                <TableCell>Status</TableCell>
                <TableCell>QuickBooks</TableCell>
                <SortableHeader column="builder" label="Builder/Community" sort={sort} onSort={onSort} />
                <SortableHeader column="period" label="Billing Period" sort={sort} onSort={onSort} />
                <TableCell>Lots/Scopes</TableCell>
                <TableCell>Current Draw</TableCell>
                <TableCell>Retention / WRAP Insurance</TableCell>
                <SortableHeader column="invoice" label="Invoice Amount" sort={sort} onSort={onSort} />
                <TableCell>Documents</TableCell>
                <TableCell>Action</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredContexts.map(({ record, job, phase, phases, summary }) => (
                <TableRow
                  key={record.id}
                  hover
                  onClick={() => onOpen(record, job, phase)}
                  sx={{
                    cursor: 'pointer',
                    '& > td:first-of-type': {
                      boxShadow: (theme) => `inset 3px 0 0 ${
                        theme.palette[drawPackageStatusPalette(record.status)]?.main ?? 'transparent'
                      }`,
                    },
                  }}
                >
                  <TableCell>
                    <Button
                      color="inherit"
                      size="small"
                      onClick={(event) => {
                        event.stopPropagation()
                        onOpen(record, job, phase)
                      }}
                      sx={{
                        p: 0,
                        minWidth: 0,
                        fontWeight: 800,
                        fontSize: '0.95rem',
                        textTransform: 'none',
                        justifyContent: 'flex-start',
                      }}
                    >
                      {record.packageNumber}
                    </Button>
                    {poMatches?.has(String(record.id)) && (
                      <Typography
                        variant="caption"
                        color="primary"
                        component="div"
                        sx={{ fontWeight: 750, overflowWrap: 'anywhere' }}
                        title={poMatches.get(String(record.id)).join(', ')}
                      >
                        {describePoMatches(poMatches.get(String(record.id)))}
                      </Typography>
                    )}
                    <Typography variant="body2" color="textSecondary">
                      Job #{job.code} · {record.packageType === 'PRICE_ADJUSTMENT'
                        ? 'Price adjustment'
                        : record.packageType === 'CHANGE_ORDER'
                        ? `Extra / ${record.changeOrder?.number ?? 'CO'}`
                        : record.packageType === 'OPTIONS'
                        ? (record.phaseIds?.length ?? 0) === 1
                          ? formatPhaseBuilding(phase.name, phase.building, { separator: ' / ' })
                          : `${record.phaseIds?.length ?? 0} Phases`
                        : record.packageType === 'RETENTION_RELEASE'
                        ? record.retentionRelease?.scopeType === 'JOB'
                          ? 'Per Job'
                          : formatPhaseBuilding(record.retentionRelease?.phaseCode, record.retentionRelease?.building, { separator: ' / ' })
                        : summary.phaseCount === 1
                          ? formatPhaseBuilding(phase.name, phase.building, { separator: ' / ' })
                          : `${summary.phaseCount} Phases`}
                    </Typography>
                    {record.packageType === 'DRAW' && isMultiPhasePackage(summary.phaseCount) && (
                      <Chip
                        size="small"
                        color="warning"
                        variant="outlined"
                        icon={<LayersRoundedIcon />}
                        label={`Multi-phase · ${summary.phaseCount} Phases / Buildings`}
                        sx={{ mt: 0.75, mb: 0.25, fontWeight: 750 }}
                      />
                    )}
                    {record.packageType === 'RETENTION_RELEASE' && (
                      <Chip
                        size="small"
                        color="success"
                        variant="outlined"
                        label="Retention Release"
                        sx={{ mt: 0.75, fontWeight: 750 }}
                      />
                    )}
                    {record.packageType === 'PRICE_ADJUSTMENT' && (
                      <Chip
                        size="small"
                        color="info"
                        variant="outlined"
                        label="Price Adjustment"
                        sx={{ mt: 0.75, fontWeight: 750 }}
                      />
                    )}
                    {record.packageType === 'OPTIONS' && (
                      <Chip
                        size="small"
                        color="secondary"
                        variant="outlined"
                        label="Options only"
                        sx={{ mt: 0.75, fontWeight: 750 }}
                      />
                    )}
                    {record.packageType === 'CHANGE_ORDER' && (
                      <Chip
                        size="small"
                        color="warning"
                        variant="outlined"
                        label="Extra / CO"
                        sx={{ mt: 0.75, fontWeight: 750 }}
                      />
                    )}
                    {record.packageType === 'DRAW' && summary.phaseSummaries.map((scope) => (
                      <Typography
                        key={scope.phaseId}
                        variant="caption"
                        color="textSecondary"
                        component="div"
                      >
                        {formatPhase(scope.phaseCode)}: {scope.draws.map((draw) => [
                          draw.lotRange ? `Lots ${draw.lotRange}` : null,
                          draw.utilityCount > 0
                            ? `${draw.utilityCount} Utility ${draw.utilityCount === 1 ? 'row' : 'rows'}`
                            : null,
                          `Draw ${draw.drawIndex + 1}`,
                        ].filter(Boolean).join(' / ')).join(' · ')}
                      </Typography>
                    ))}
                    <Typography
                      variant="caption"
                      color="textSecondary"
                      component="div"
                      sx={{ mt: 0.5 }}
                    >
                      Created: {formatLongDate(record.createdAt)}
                    </Typography>
                    <PackageLatestNote record={record} />
                  </TableCell>
                  <TableCell>
                    <PackageStatusChip status={record.status} />
                    <PackageEnvironmentLabel record={record} />
                  </TableCell>
                  <TableCell><PackageQuickbooksStatus record={record} /></TableCell>
                  <TableCell>
                    <Typography color="textPrimary" sx={{ fontWeight: 'medium'}}>{job.builder}</Typography>
                    <Typography variant="body2" color="textSecondary">{job.community}</Typography>
                  </TableCell>
                  <TableCell>
                    {record.packageType === 'RETENTION_RELEASE'
                      ? `Available ${formatLongDate(record.retentionRelease?.availableDate)}`
                      : ['PRICE_ADJUSTMENT', 'OPTIONS', 'CHANGE_ORDER'].includes(record.packageType)
                        ? `Dated ${formatLongDate(record.packageDate)}`
                        : formatBillingPeriod(record)}
                  </TableCell>
                  <TableCell>
                    <Typography sx={{ fontWeight: 750 }}>
                      {record.packageType === 'PRICE_ADJUSTMENT'
                        ? `${record.priceAdjustment?.lineCount ?? 0} ${record.priceAdjustment?.lineCount === 1 ? 'line' : 'lines'}`
                        : record.packageType === 'CHANGE_ORDER'
                        ? `${record.changeOrder?.lineCount ?? 0} ${record.changeOrder?.lineCount === 1 ? 'line' : 'lines'}`
                        : record.packageType === 'OPTIONS'
                        ? `${record.persistedOptionLines.length} ${record.persistedOptionLines.length === 1 ? 'option' : 'options'}`
                        : record.packageType === 'RETENTION_RELEASE'
                        ? describeRetentionSource(summarizeRetentionSource(record.retentionRelease, allRecords))
                        : summary.lotCount > 0 ? summary.lotRange : 'No Lots'}
                    </Typography>
                    {record.packageType === 'DRAW' && summary.utilityCount > 0 && (
                      <Typography variant="caption" color="primary" component="div">
                        {summary.utilityCount} Utility {summary.utilityCount === 1 ? 'row' : 'rows'}
                      </Typography>
                    )}
                    <Typography variant="caption" color="textSecondary">
                      {record.packageType === 'PRICE_ADJUSTMENT'
                        ? `From ${record.priceAdjustment?.sourcePackageCount ?? 0} ${record.priceAdjustment?.sourcePackageCount === 1 ? 'Package' : 'Packages'}`
                        : record.packageType === 'CHANGE_ORDER'
                        ? [record.changeOrder?.number, record.changeOrder?.poCoNumber && `PO / CO # ${record.changeOrder.poCoNumber}`]
                          .filter(Boolean).join(' · ')
                        : record.packageType === 'OPTIONS'
                        ? `Lots ${formatLotRange(record.persistedOptionLines.map((option) => option.lotNumber))}`
                        : record.packageType === 'RETENTION_RELEASE'
                        ? `Cutoff ${formatLongDate(record.retentionRelease?.sourceCutoffDate)}`
                        : formatPackageScopeEventTypes(summary.scopeEventTypes)}
                    </Typography>
                  </TableCell>
                  <TableCell><Typography sx={{ fontWeight: 'bold' }}>
                    {record.packageType === 'RETENTION_RELEASE'
                      ? `+${formatCurrency(record.retentionRelease?.retainedAmount)}`
                      : formatCurrency(summary.currentDraw)}
                  </Typography></TableCell>
                  <TableCell>
                    {record.packageType === 'RETENTION_RELEASE' ? (
                      <Typography variant="body2" sx={{ color: 'success.dark', fontWeight: 800 }}>
                        +{formatCurrency(record.retentionRelease?.retainedAmount)} retention
                      </Typography>
                    ) : (
                      <>
                        <Typography variant="body2">
                          Retention:{' '}
                          <Typography component="span" variant="inherit" color="error">
                            -{formatCurrency(summary.retention)}
                          </Typography>
                        </Typography>
                        <Typography variant="body2">
                          WRAP:{' '}
                          <Typography component="span" variant="inherit" color="error">
                            -{formatCurrency(summary.wrapInsurance)}
                          </Typography>
                        </Typography>
                      </>
                    )}
                  </TableCell>
                  <TableCell>
                    <Typography sx={{ fontWeight: 'bold' }}>
                      {formatCurrency(summary.invoiceAmount)}
                    </Typography>
                    {summary.optionsTotal > 0 && (
                      <Typography variant="caption" color="textSecondary">
                        Includes {formatCurrency(summary.optionsTotal)} options
                      </Typography>
                    )}
                    {summary.utilityTotal > 0 && (
                      <Typography variant="caption" color="textSecondary" component="div">
                        Includes {formatCurrency(summary.utilityTotal)} Utility
                      </Typography>
                    )}
                    {summary.difference && (
                      <Typography
                        variant="caption"
                        color={summary.difference.amount < 0 ? 'error' : 'textSecondary'}
                        component="div"
                        data-testid="invoice-difference-caption"
                      >
                        Includes "{summary.difference.description}" {formatSignedCurrency(summary.difference.amount)}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>
                    <PackageDocumentProgress job={job} documentState={documentState} />
                  </TableCell>
                  <TableCell onClick={(event) => event.stopPropagation()}>
                    <PackageActionMenu
                      context={{ record, job, phase, phases, summary }}
                      canManage={canManage}
                      onOpen={(selected) => onOpen(
                        selected.record, selected.job, selected.phase,
                      )}
                      onAction={onAction}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>

      {filteredContexts.length === 0 && (
        <Card variant="outlined" sx={{ p: 4, textAlign: 'center', ...(embedded && { m: 1.5 }) }}>
          <ReceiptLongRoundedIcon color="disabled" sx={{ fontSize: 42 }} />
          <Typography sx={{ fontWeight: 750, mt: 1 }}>
            {activeContexts.length === 0 ? 'No active Packages yet' : 'No Packages match these filters'}
          </Typography>
          <Typography variant="body2" color="textSecondary">
            Cancelled Packages are kept in audit history, not in this table.
          </Typography>
          {activeContexts.length > 0 && (
            <Button onClick={onClearFilters} sx={{ mt: 1 }}>Clear filters</Button>
          )}
        </Card>
      )}
    </>
  )
}
