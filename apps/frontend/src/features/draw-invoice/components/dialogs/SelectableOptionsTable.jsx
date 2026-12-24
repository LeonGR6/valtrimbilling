import {
  Alert,
  Box,
  Card,
  Checkbox,
  Chip,
  Divider,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFooter,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material'
import BilledRowsAccordion from './BilledRowsAccordion.jsx'
import PurchaseOrderBackingChip from '../../../purchase-orders/components/PurchaseOrderBackingChip.jsx'
import { countUnbacked } from '../../../purchase-orders/services/purchaseOrderRecord.js'
import { formatPhaseBuilding } from '../../../sequence-sheets/utils/phaseBuildingCodes.js'
import { formatCurrency, formatOptionPrice } from '../../utils/drawInvoiceFormatters.js'
import { bulkOptionCheck } from '../../utils/packageOptionLink.js'
import { planWithElevation } from '../../../sequence-sheets/utils/lotElevation.js'

// `standalone` is for Options that no Draw of the Package carries: they are billed on a Package of
// their own (nothing is charged with a Draw), and none is included until it is chosen.
export default function SelectableOptionsTable({
  summary,
  onToggle,
  onSetIncluded,
  backing = null,
  standalone = false,
}) {
  const availableFromDrawLabel = `Draw #${summary.optionsBillingDrawIndex + 1}`
  const chargeDrawLabel = summary.optionChargeDrawIndex == null
    ? '—'
    : `Draw #${summary.optionChargeDrawIndex + 1}`
  const selectedKeys = new Set(
    summary.selectedOptionRows.map((option) => option.id),
  )
  // Purchase Orders only inform here: the column and the notice appear when the Job
  // has any, and never stop the Package.
  const showBacking = Boolean(backing?.hasPurchaseOrders)
  const unbackedCount = countUnbacked(backing, summary.selectedOptionRows)

  const pendingRows = summary.availableOptionRows.filter((option) => option.isBilled !== true)
  const billedRows = summary.availableOptionRows.filter((option) => option.isBilled === true)

  // The same table for what is still to choose and for what was already billed. Only the one to
  // choose from has the check that includes or excludes all its options at once.
  const renderTable = (rows, { label, total = false, selectAll = false }) => {
    const bulk = bulkOptionCheck(rows.map((option) => option.id), selectedKeys)

    return (
      <TableContainer>
        <Table size="small" aria-label={label}>
          <TableHead>
            <TableRow>
              <TableCell padding="checkbox" sx={{ whiteSpace: 'nowrap', pr: 1.5 }}>
                {selectAll && bulk.visible ? (
                  <Stack direction="row" sx={{ alignItems: 'center' }}>
                    <Checkbox
                      size="small"
                      checked={bulk.checked}
                      indeterminate={bulk.indeterminate}
                      onChange={() => onSetIncluded?.(rows, !bulk.checked)}
                      slotProps={{
                        input: {
                          'aria-label': bulk.checked
                            ? 'Exclude all options'
                            : 'Include all options',
                        },
                      }}
                    />
                    Include
                  </Stack>
                ) : 'Include'}
              </TableCell>
              <TableCell>Phase</TableCell>
              <TableCell>Lot</TableCell>
              <TableCell>Plan</TableCell>
              <TableCell>Option</TableCell>
              <TableCell>Description</TableCell>
              <TableCell>Charged with</TableCell>
              <TableCell align="right">Price</TableCell>
              <TableCell>Status</TableCell>
              {showBacking && <TableCell>Purchase Order</TableCell>}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((option) => {
              const included = selectedKeys.has(option.id)
              const priceMissing = option.issue === 'PRICE_MISSING'
              const billed = option.isBilled === true

              return (
                <TableRow
                  key={option.id}
                  hover={!billed}
                  selected={included}
                  sx={billed ? { bgcolor: 'action.disabledBackground' } : undefined}
                >
                  <TableCell padding="checkbox">
                    <Checkbox
                      size="small"
                      checked={billed || included}
                      disabled={billed}
                      onChange={() => !billed && onToggle(option)}
                      slotProps={{ input: {
                        'aria-label': billed
                          ? `Option ${option.optionCode}${option.unitLabel ? ` (${option.unitLabel})` : ''} for lot ${option.lotNumber} was already billed`
                          : `${included ? 'Exclude' : 'Include'} option ${option.optionCode}${option.unitLabel ? ` (${option.unitLabel})` : ''} for lot ${option.lotNumber}`,
                      } }}
                    />
                  </TableCell>
                  <TableCell>
                    {formatPhaseBuilding(option.phaseCode, option.building, { separator: ' / ' })}
                  </TableCell>
                  <TableCell>
                    <Typography color="error" sx={{ fontWeight: 850 }}>
                      {option.lotNumber}
                    </Typography>
                  </TableCell>
                  <TableCell>{planWithElevation(option.planCode, option.lotElevation) || '—'}</TableCell>
                  <TableCell>
                    <Typography sx={{ fontWeight: 750 }}>{option.optionCode}</Typography>
                  </TableCell>
                  <TableCell>
                    {option.description}
                    {option.unitLabel && (
                      <Typography component="span" variant="body2" sx={{ fontWeight: 750, ml: 0.75, whiteSpace: 'nowrap' }}>
                        · {option.unitLabel}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>
                    {(billed
                      ? option.billingDrawIndex
                      : standalone ? null : summary.optionChargeDrawIndex) == null
                      ? (standalone && !billed ? 'Own Package' : '—')
                      : `Draw #${(billed
                          ? option.billingDrawIndex
                          : summary.optionChargeDrawIndex) + 1}`}
                  </TableCell>
                  <TableCell align="right">
                    <Typography
                      color={included && priceMissing ? 'error' : 'textPrimary'}
                      sx={{ fontWeight: 750 }}
                    >
                      {billed
                        ? formatOptionPrice(option.billedPrice, option.billedPriceNotApplicable)
                        : (priceMissing
                          ? 'Price missing'
                          : formatOptionPrice(option.price, option.priceNotApplicable))}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      color={billed || included
                        ? (priceMissing && !billed ? 'error' : 'success')
                        : 'default'}
                      variant={billed || included ? 'filled' : 'outlined'}
                      label={billed
                        ? `Billed · ${option.billedPackageNumber ?? 'previous package'}`
                        : (included
                            ? (priceMissing ? 'Needs price' : (standalone ? 'Included' : 'Included in package'))
                            : 'Not included')}
                    />
                  </TableCell>
                  {showBacking && (
                    <TableCell>
                      <PurchaseOrderBackingChip result={backing.lookup(option)} />
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
          {total && (
            <TableFooter>
              <TableRow>
                <TableCell colSpan={7}>
                  <Typography sx={{ fontWeight: 850 }}>Selected options total</Typography>
                </TableCell>
                <TableCell align="right">
                  <Typography sx={{ fontWeight: 900 }}>
                    {formatCurrency(summary.optionsTotal)}
                  </Typography>
                </TableCell>
                <TableCell />
                {showBacking && <TableCell />}
              </TableRow>
            </TableFooter>
          )}
        </Table>
      </TableContainer>
    )
  }

  return (
    <Card variant="outlined" sx={{ overflow: 'hidden' }}>
      <Box sx={{ px: { xs: 2, sm: 2.5 }, py: 2, bgcolor: 'action.hover' }}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' } }}
        >
          <Box>
            <Typography sx={{ fontWeight: 800 }}>
              {standalone ? 'Options to bill on their own' : 'Options'}
            </Typography>
            <Typography variant="body2" color="textSecondary" sx={{ mt: 0.25 }}>
              {standalone
                ? `These Lots already reached ${availableFromDrawLabel}, so their options were added after their Draws were billed. Check the ones to bill now: they go on an Options Package, with no Lot / Draw cell. Previously billed options cannot be selected again.`
                : `Selecting a Lot's cell from ${availableFromDrawLabel} on selects its pending options, and clearing it clears them. Any option can still be changed here. Previously billed options cannot be selected again.`}
            </Typography>
          </Box>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Chip
              size="small"
              color="primary"
              variant="outlined"
              label={`${summary.selectedOptionRows.length}/${pendingRows.length} pending selected`}
            />
            {summary.billedOptionCount > 0 && (
              <Chip
                size="small"
                color="success"
                variant="outlined"
                label={`${summary.billedOptionCount} already billed`}
              />
            )}
            <Chip
              size="small"
              variant="outlined"
              label={`Available from · ${availableFromDrawLabel}`}
            />
            <Chip
              size="small"
              variant="outlined"
              label={standalone ? 'Billed on · an Options Package' : `Charge with · ${chargeDrawLabel}`}
            />
          </Stack>
        </Stack>
      </Box>
      <Divider />

      {showBacking && unbackedCount > 0 && (
        <Alert severity="warning" sx={{ m: 2, mb: 0 }}>
          {unbackedCount === 1
            ? '1 selected option is not backed by a Purchase Order, or its Purchase Order prints another price.'
            : `${unbackedCount} selected options are not backed by a Purchase Order, or their Purchase Orders print another price.`}
          {' '}This only informs: you can still create the package.
        </Alert>
      )}

      {summary.availableOptionRows.length === 0 ? (
        <Alert severity="info" sx={{ m: 2 }}>
          No lot that reached {availableFromDrawLabel} has options to charge.
        </Alert>
      ) : (
        <>
          {pendingRows.length > 0 ? renderTable(pendingRows, {
            label: standalone ? 'Options to bill on their own' : 'Options to charge in this package',
            total: true,
            selectAll: Boolean(onSetIncluded),
          }) : (
            <Alert severity="info" sx={{ m: 2 }}>
              Every option of the lots that reached {availableFromDrawLabel} was already billed.
              There is nothing pending.
            </Alert>
          )}
          <BilledRowsAccordion count={billedRows.length} nouns={['option', 'options']}>
            {renderTable(billedRows, { label: 'Options already billed' })}
          </BilledRowsAccordion>
        </>
      )}
    </Card>
  )
}
