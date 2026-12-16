import { Box, Chip, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tooltip, Typography } from '@mui/material'

import { CatalogEmptyState } from '../../../components/common/CatalogPage'
import { LATE_ISSUE, dash, formatDay, gapsByVendor, isSunday } from '../services/purchasingRecord.js'

// The six purchasing reports as the emails show them (built by the purchasing-report-email function): the common columns of every report that
// references a PO, plus each report's own. PO numbers in blue, recommended delivery dates in bold red, and
// the ordinary cells of a Sunday DM in blue.

const BASE_COLUMNS = [
  { key: 'calendarDate', label: 'Calendar Date', render: (row) => formatDay(row.calendarDate), nowrap: true },
  { key: 'calendarTitle', label: 'Calendar Title' },
  { key: 'community', label: 'Job / Community' },
  { key: 'phaseBuilding', label: 'Phase / Building', nowrap: true },
  { key: 'lots', label: 'Lots' },
  { key: 'vendor', label: 'Vendor' },
  { key: 'poNumber', label: 'PO#', po: true, nowrap: true },
  { key: 'material', label: 'Material' },
  { key: 'vendorDate', label: 'Vendor Date', nowrap: true },
  { key: 'receivedDate', label: 'Received Date', nowrap: true },
  { key: 'note', label: 'Note' },
]

const REPORT_COLUMNS = {
  dmVendorDateGaps: [
    ...BASE_COLUMNS,
    { key: 'daysBeforeDm', label: 'Days Before DM', align: 'right' },
    { key: 'recommendation', label: 'Recommended Delivery', render: (row) => <Recommendation value={row.recommendation} /> },
  ],
  missingVendorDates: BASE_COLUMNS,
  activeBackOrders: [
    { key: 'calendarDate', label: 'Calendar Date', render: (row) => formatDay(row.calendarDate), nowrap: true },
    { key: 'calendarTitle', label: 'Calendar Title' },
    { key: 'community', label: 'Job / Community' },
    { key: 'phaseBuilding', label: 'Phase / Building', nowrap: true },
    { key: 'lots', label: 'Lots' },
    { key: 'vendor', label: 'Vendor' },
    { key: 'material', label: 'BO Material' },
    { key: 'poNumber', label: 'PO#', po: true, nowrap: true },
    { key: 'vendorDate', label: 'Vendor Date', nowrap: true },
    { key: 'receivedDate', label: 'Main Received', nowrap: true },
    { key: 'note', label: 'Main Note' },
    { key: 'missingItem', label: 'Missing Item' },
    { key: 'backOrderReceived', label: 'BO Received', nowrap: true },
    { key: 'backOrderStatus', label: 'BO Status' },
  ],
  possibleLatePos: [...BASE_COLUMNS, { key: 'days', label: 'Days Before Installation', align: 'right' }],
  lateMaterial: [
    ...BASE_COLUMNS,
    { key: 'issue', label: 'Issue', render: (row) => LATE_ISSUE[row.issue] ?? row.issue },
    { key: 'days', label: 'Days', align: 'right' },
  ],
  missingRecords: [
    { key: 'calendarDate', label: 'Calendar Date', render: (row) => formatDay(row.calendarDate), nowrap: true },
    { key: 'calendarTitle', label: 'Calendar Title' },
    { key: 'community', label: 'Job / Community' },
    { key: 'phaseBuilding', label: 'Phase / Building', nowrap: true },
    { key: 'lots', label: 'Lots' },
  ],
}

function Recommendation({ value }) {
  if (!value) return <Typography variant="body2" color="text.secondary">Not for this vendor</Typography>
  const text = (
    <Typography
      variant="body2"
      sx={value.date ? { color: 'error.main', fontWeight: 800, whiteSpace: 'nowrap' } : { fontWeight: 600 }}
    >
      {value.label}
    </Typography>
  )
  if (!value.pendingRule) return text
  return (
    <Tooltip title={value.pendingRule}>
      <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
        {text}
        <Chip size="small" variant="outlined" color="warning" label="Rule to confirm" />
      </Stack>
    </Tooltip>
  )
}

function ReportTable({ reportKey, rows, onOpenEvent }) {
  const columns = REPORT_COLUMNS[reportKey]
  return (
    <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
      <Table size="small">
        <TableHead>
          <TableRow>
            {columns.map((column) => (
              <TableCell key={column.key} align={column.align} sx={{ whiteSpace: 'nowrap', fontWeight: 700 }}>
                {column.label}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row, index) => {
            const sunday = reportKey === 'dmVendorDateGaps' && (row.sundayDm ?? isSunday(row.calendarDate))
            return (
              <TableRow
                key={`${row.scheduleId}-${row.poNumber ?? ''}-${row.missingItem ?? ''}-${index}`}
                hover
                onClick={() => onOpenEvent(row.scheduleId)}
                sx={{ cursor: 'pointer', verticalAlign: 'top' }}
              >
                {columns.map((column) => (
                  <TableCell
                    key={column.key}
                    align={column.align}
                    sx={{
                      ...(column.nowrap && { whiteSpace: 'nowrap' }),
                      ...(column.po && { color: 'primary.main', fontWeight: 700 }),
                      ...(sunday && !column.po && column.key !== 'recommendation' && { color: 'info.main' }),
                    }}
                  >
                    {column.render ? column.render(row) : dash(row[column.key])}
                  </TableCell>
                ))}
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}

export default function PurchasingReport({ report, rows, onOpenEvent }) {
  if (!rows.length) {
    return (
      <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <CatalogEmptyState title={`No ${report.label}`} description="This report would not be sent today." />
      </Box>
    )
  }
  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        Emailed as “{report.subject} — MM/DD/YYYY” (see the Emails tab for its preview and a test copy). Click a row to see its event.
      </Typography>
      {report.key === 'dmVendorDateGaps'
        ? gapsByVendor(rows).map((group) => (
          <Box key={group.vendor}>
            <Typography variant="subtitle2" sx={{ fontWeight: 800, mb: 1 }}>{group.vendor}</Typography>
            <ReportTable reportKey={report.key} rows={group.rows} onOpenEvent={onOpenEvent} />
          </Box>
        ))
        : <ReportTable reportKey={report.key} rows={rows} onOpenEvent={onOpenEvent} />}
    </Stack>
  )
}
