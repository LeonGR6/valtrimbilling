// Reads everything needed to invoice one Package. The caller has already
// checked the user's role; this uses the service client because the rows span
// several tables whose column grants are narrower than the invoice needs.

import type { serviceClient } from './supabase.ts'
import type { PackageInvoiceSource } from './quickbooksPackageCharges.ts'
import { type PoLineRow, poNumberFinder } from './quickbooksOptionPos.ts'

type Admin = ReturnType<typeof serviceClient>

export interface LoadedPackage {
  packageId: number
  packageNumber: string
  quickbooksStatus: string
  builder: { id: number; name: string }
  /** Job Name in QuickBooks is the community; Job # is the Job code. */
  job: { code: string; community: string | null }
  paymentTermsDays: number | null
  /** The environment the Package was last sent to, or null if never sent. */
  quickbooksEnvironment: string | null
  /** The invoice number and environment of the Package's own earlier attempt, if any. */
  syncInvoiceNumber: string | null
  syncEnvironment: string | null
  source: PackageInvoiceSource
}

export class PackageNotFoundError extends Error {
  constructor() {
    super('The Package does not exist.')
    this.name = 'PackageNotFoundError'
  }
}

function orThrow<T>(result: { data: T; error: { message: string } | null }) {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

export async function loadPackageSource(admin: Admin, packageId: number): Promise<LoadedPackage> {
  const header = orThrow(
    await admin
      .from('draw_packages')
      .select(
        'id, package_number, package_type, status, quickbooks_status, quickbooks_environment, invoice_line_format, builder_id, job_id, setup_version_id, change_order_id',
      )
      .eq('id', packageId)
      .maybeSingle(),
  )
  if (!header) throw new PackageNotFoundError()

  const [draws, hardwareLines, utilityLines, optionLines, adjustmentLines, invoice, builder, job, setup, sync] = await Promise.all([
    admin
      .from('package_draws')
      .select(
        'lot_number, phase_code, building, draw_number, is_utility_building, utility_name, utility_event_type, utility_amount, base_draw_amount, hardware_amount, hardware_event_type, options_amount, retention_amount, wrap_amount',
      )
      .eq('package_id', packageId)
      .order('lot_id')
      .order('draw_id'),
    admin
      .from('package_hardware_lines')
      .select(
        'lot_number, phase_code, building, hardware_event_type, hardware_amount, retention_amount, wrap_amount',
      )
      .eq('package_id', packageId)
      .order('id'),
    admin
      .from('package_utility_lines')
      .select(
        'lot_number, utility_name, phase_code, building, utility_event_type, utility_amount, retention_amount, wrap_amount',
      )
      .eq('package_id', packageId)
      .order('id'),
    // The options of the Package, with the Lot each one belongs to.
    admin
      .from('package_options')
      .select(
        'lot_id, option_id, option_code, lot_number, phase_code, building, option_price, retention_amount, wrap_amount',
      )
      .eq('package_id', packageId)
      .order('lot_id')
      .order('option_id'),
    // The price differences the Package collected: a Price Adjustment Package is made of them, and
    // a Draw Package can carry some next to its own lines.
    admin
      .from('price_adjustment_lines')
      .select(
        'lot_id, source_package_number, line_kind, lot_number, phase_code, building, draw_number, hardware_event_type, gross, retention, wrap',
      )
      .eq('package_id', packageId)
      .order('id'),
    admin.from('invoices').select('net_amount').eq('package_id', packageId).maybeSingle(),
    admin.from('builders').select('id, name').eq('id', header.builder_id).single(),
    admin.from('jobs').select('code, community').eq('id', header.job_id).single(),
    admin
      .from('billing_setup_versions')
      .select('payment_terms_days')
      .eq('id', header.setup_version_id)
      .maybeSingle(),
    admin
      .from('quickbooks_invoice_syncs')
      .select('invoice_number, environment')
      .eq('package_id', packageId)
      .maybeSingle(),
  ])

  const builderRow = orThrow(builder)
  if (!builderRow) throw new Error('The Package Builder no longer exists.')
  const jobRow = orThrow(job)
  if (!jobRow) throw new Error('The Package Job no longer exists.')
  const setupRow = orThrow(setup)
  const syncRow = orThrow(sync)

  // A Utility row is named, not numbered, on the invoice; the adjustment line only
  // keeps the lot id, so the name is read from the Lot.
  const adjustmentRows = orThrow(adjustmentLines) ?? []
  const lotIds = [...new Set(adjustmentRows.map((row) => row.lot_id))]
  const lots = lotIds.length === 0
    ? []
    : orThrow(
      await admin.from('lots').select('id, is_utility_building, utility_name').in('id', lotIds),
    ) ?? []
  const lotsById = new Map(lots.map((lot) => [lot.id, lot]))

  // The Purchase Orders read from the Job's PDFs that print these Options: the newest line of each Lot and code.
  const optionRows = orThrow(optionLines) ?? []
  const optionLotIds = [...new Set(optionRows.map((row) => row.lot_id))]
  const poLines: PoLineRow[] = optionLotIds.length === 0
    ? []
    : orThrow(
      await admin
        .from('purchase_order_current_lines')
        .select('lot_id, plan_option_id, option_code_key, work_order_no')
        .eq('job_id', header.job_id)
        .in('lot_id', optionLotIds),
    ) ?? []
  const poNumberOf = poNumberFinder(poLines)

  // The Package of an Extra / Change Order invoices the lines of that Change Order.
  let changeOrder: { poCoNumber: string | null; byPlan: boolean } | null = null
  let changeOrderLines: NonNullable<PackageInvoiceSource['changeOrderLines']> = []
  if (header.package_type === 'CHANGE_ORDER' && header.change_order_id) {
    const [order, lines] = await Promise.all([
      admin
        .from('change_orders')
        .select('po_co_number, coverage, source_change_order_id')
        .eq('id', header.change_order_id)
        .maybeSingle(),
      admin
        .from('change_order_lines')
        .select('line_number, lot_id, phase_code, building, lot_number, plan_code, location, scope_of_work, amount')
        .eq('change_order_id', header.change_order_id)
        .order('line_number'),
    ])
    const orderRow = orThrow(order)
    if (!orderRow) throw new Error('The Change Order of this Package no longer exists.')
    // The Plan is named only when the Change Order is about Plans: Specific plan types, or made from a
    // Package for one.
    changeOrder = {
      poCoNumber: orderRow.po_co_number ?? null,
      byPlan: orderRow.coverage?.mode === 'plans' || orderRow.source_change_order_id != null,
    }
    changeOrderLines = orThrow(lines) ?? []
  }

  return {
    packageId,
    packageNumber: header.package_number,
    quickbooksStatus: header.quickbooks_status,
    builder: { id: builderRow.id, name: builderRow.name },
    job: { code: jobRow.code, community: jobRow.community ?? null },
    paymentTermsDays: setupRow?.payment_terms_days ?? null,
    quickbooksEnvironment: header.quickbooks_environment ?? null,
    syncInvoiceNumber: syncRow?.invoice_number ?? null,
    syncEnvironment: syncRow?.environment ?? null,
    source: {
      package: header,
      draws: orThrow(draws) ?? [],
      hardwareLines: orThrow(hardwareLines) ?? [],
      utilityLines: orThrow(utilityLines) ?? [],
      optionLines: optionRows.map(({ lot_id: lotId, option_id: optionId, ...row }) => ({
        ...row,
        po_number: poNumberOf({ lotId, optionId, optionCode: row.option_code }),
      })),
      adjustmentLines: adjustmentRows.map(({ lot_id: lotId, ...row }) => ({
        ...row,
        is_utility_building: Boolean(lotsById.get(lotId)?.is_utility_building),
        utility_name: lotsById.get(lotId)?.utility_name ?? null,
      })),
      changeOrder,
      changeOrderLines,
      invoice: orThrow(invoice),
    },
  }
}
