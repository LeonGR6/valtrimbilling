import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DRAW_PACKAGE_STATUSES,
  canCorrectDrawPackage,
  canDeleteVoidedQuickbooksPackage,
  canChangeInvoiceDifference,
  canEditInvoicedDrawPackage,
  canManageDraftDrawPackage,
  draftLockReason,
  documentsAllowCorrection,
  invoicedEditLeftNothingSaved,
  invoicedEditLockReason,
  toCreateOptionsPackageRpc,
  toCreatePriceAdjustmentPackageRpc,
  toCreateRetentionReleasePackageRpc,
  resolveBillingCutoffDate,
  toCancelDrawPackageRpc,
  toCreateDrawPackageRpc,
  toDrawInvoicePackage,
  toInvoicedChangeOrder,
  toEditDrawPackageRpc,
  toInvoicedEditRequest,
  toInvoiceDifference,
  toPackageStatusRpc,
  toTransferDrawPackageRpc,
} from '../src/features/draw-invoice/services/drawInvoicePackageRecord.js'

import {
  formatBillingPeriod,
  formatLongDate,
  formatOptionPrice,
} from '../src/features/draw-invoice/utils/drawInvoiceFormatters.js'

test('Retention Release RPC keeps Job scope nullable and normalizes notes', () => {
  assert.deepEqual(toCreateRetentionReleasePackageRpc({
    jobId: '11',
    phaseId: null,
    notes: ' Final retention ',
  }), {
    p_job_id: 11,
    p_phase_id: null,
    p_notes: 'Final retention',
  })
})

test('maps a positive Retention Release package and its immutable source lines', () => {
  const record = toDrawInvoicePackage(
    {
      id: 99,
      package_number: 'RP-00000099',
      package_type: 'RETENTION_RELEASE',
      builder_id: 2,
      job_id: 11,
      phase_id: null,
      setup_version_id: 31,
      package_date: '2026-10-20',
      invoice_line_format: 'LOT_SCOPE',
      workflow_status: 'DRAFT',
      status: 'DRAFT',
      created_at: '2026-10-20T12:00:00Z',
      updated_at: '2026-10-20T12:00:00Z',
      status_changed_at: '2026-10-20T12:00:00Z',
    },
    {
      id: 109,
      package_id: 99,
      gross_amount: '440.00',
      retention_amount: '0',
      wrap_amount: '0',
      net_amount: '440.00',
      paid_amount: '0',
      status: 'DRAFT',
    },
    [],
    [],
    null,
    [],
    {
      package_id: 99,
      scope_type: 'JOB',
      phase_id: null,
      phase_code: null,
      building: null,
      source_cutoff_date: '2026-09-20',
      available_date: '2026-10-20',
      retained_amount: '440.00',
    },
    [{
      package_id: 99,
      source_package_id: 10,
      source_lot_id: 101,
      source_draw_id: 501,
      phase_id: 21,
      retention_amount: '55.00',
    }],
    [],
    [{
      package_id: 99,
      source_hardware_line_id: 801,
      source_package_id: 10,
      source_lot_id: 101,
      hardware_event_type: 'HW',
      phase_id: 21,
      retention_amount: '22.00',
    }],
  )

  assert.equal(record.packageType, 'RETENTION_RELEASE')
  assert.equal(record.retentionRelease.scopeType, 'JOB')
  assert.equal(record.retentionRelease.retainedAmount, 440)
  assert.deepEqual(record.retentionRelease.sourceLines[0], {
    sourcePackageId: 10,
    sourceLotId: 101,
    sourceDrawId: 501,
    phaseId: 21,
    retentionAmount: 55,
  })
  assert.deepEqual(record.retentionRelease.sourceHardwareLines[0], {
    sourceHardwareLineId: 801,
    sourcePackageId: 10,
    sourceLotId: 101,
    hardwareEventType: 'HW',
    phaseId: 21,
    retentionAmount: 22,
  })
  assert.equal(record.persistedInvoice.netAmount, 440)
  assert.deepEqual(record.persistedDrawLines, [])
})

const packageRow = {
  id: 91,
  package_number: 'DP-00000091',
  builder_id: 2,
  job_id: 11,
  phase_id: 21,
  setup_version_id: 31,
  package_date: '2026-09-11',
  invoice_line_format: 'LOT_SCOPE',
  workflow_status: 'READY_TO_SUBMIT',
  notes: null,
  created_at: '2026-09-11T12:00:00Z',
  updated_at: '2026-09-11T12:30:00Z',
  status_changed_at: '2026-09-11T12:30:00Z',
  status_changed_by: '00000000-0000-0000-0000-000000000091',
}

test('maps persisted package, invoice and calculated snapshots to the UI model', () => {
  const record = toDrawInvoicePackage(
    packageRow,
    {
      id: 101,
      invoice_number: null,
      invoice_date: null,
      due_date: null,
      gross_amount: '1125.50',
      retention_amount: '56.28',
      wrap_amount: '22.51',
      net_amount: '1046.71',
      paid_amount: '0',
      status: 'DRAFT',
    },
    [
      {
        phase_id: 21,
        phase_code: '1',
        building: 'P1',
        lot_id: 41,
        draw_id: 52,
        lot_number: '19',
        plan_code: 'A',
        draw_number: 2,
        draw_name: 'Trim',
        event_type: 'DM',
        base_draw_amount: '1000.50',
        hardware_amount: '0',
        hardware_billing_mode: 'BY_EVENT',
        hardware_event_type: null,
        hardware_percentage: '0',
        options_amount: '125',
        gross_amount: '1125.50',
        retention_amount: '56.28',
        wrap_amount: '22.51',
        net_amount: '1046.71',
      },
    ],
    [
      {
        lot_id: 41,
        option_id: 61,
        draw_id: 52,
        option_code: 'OPT-1',
        option_name: 'Door upgrade',
        option_price: '125',
      },
    ],
    {
      separate_hardware_price: true,
      hardware_billing_mode: 'BY_EVENT',
      hardware_ext_percentage: '20',
      hardware_dm_percentage: '30',
      hardware_hw_percentage: '50',
      hardware_billing_draw_number: 2,
      options_billing_draw_number: 2,
      frequency: 'MONTHLY',
      cutoff_day: 20,
      cutoff_days: [],
      cutoff_weekday: null,
      payment_terms_days: 30,
      submission_method: 'EMAIL',
      submission_destination: 'billing@example.com',
      portal_name: 'Textura',
    },
  )

  assert.equal(record.id, 91)
  // A Package still stored as "ready to submit" is a Draft: that status was removed.
  assert.equal(record.status, 'DRAFT')
  assert.deepEqual(record.lotIds, [41])
  assert.deepEqual(record.phaseIds, [21])
  assert.deepEqual(record.drawIndexes, [1])
  assert.deepEqual(record.selections, [{
    phaseId: 21,
    lotId: 41,
    drawIndex: 1,
    chargeHardware: false,
  }])
  assert.equal(record.separateHardwarePrice, true)
  assert.equal(record.hardwareBillingMode, 'BY_EVENT')
  assert.deepEqual(record.hardwareEventPercentages, { EXT: 20, DM: 30, HW: 50 })
  assert.equal(record.optionsBillingDrawIndex, 1)
  assert.equal(record.billingCutoffDate, '2026-09-20')
  assert.equal(record.paymentTermsDays, 30)
  assert.equal(record.submissionMethod, 'EMAIL')
  assert.equal(record.submissionDestination, 'billing@example.com')
  assert.equal(record.portalName, '')
  assert.equal(record.persistedInvoice.grossAmount, 1125.5)
  assert.equal(record.persistedInvoice.netAmount, 1046.71)
  assert.equal(record.persistedDrawLines[0].eventType, 'DM')
  assert.equal(record.persistedDrawLines[0].hardwareBillingMode, 'BY_EVENT')
  assert.equal(record.persistedDrawLines[0].hardwareEventType, null)
  assert.equal(record.persistedDrawLines[0].hardwarePercentage, 0)
  assert.deepEqual(record.persistedOptionLines[0], {
    id: '41:61:1',
    phaseId: 21,
    phaseCode: '1',
    building: 'P1',
    lotId: 41,
    billingLotId: 41,
    drawId: 52,
    lotNumber: '19',
    planCode: 'A',
    lotElevation: '',
    optionId: 61,
    unitNo: 1,
    unitLabel: null,
    optionCode: 'OPT-1',
    description: 'Door upgrade',
    quantity: 1,
    price: 125,
    priceNotApplicable: false,
    // A Draw Package withholds on its Draw lines, not on its Options.
    retentionAmount: 0,
    wrapAmount: 0,
    billingDrawIndex: 1,
    issue: null,
  })
})

test('a Package keeps the Supply Pro, Textura, KB IE or KB LA its setup was made with, and no destination', () => {
  const setup = (submission) => ({
    frequency: 'MONTHLY',
    cutoff_day: 20,
    submission_destination: null,
    portal_name: null,
    ...submission,
  })

  for (const method of ['SUPPLY_PRO', 'TEXTURA', 'KB_IE', 'KB_LA']) {
    const record = toDrawInvoicePackage(packageRow, null, [], [], setup({ submission_method: method }))
    assert.equal(record.submissionMethod, method)
    assert.equal(record.submissionDestination, '')
    assert.equal(record.portalName, '')
  }

  // A method this version of the app does not know is read as Portal, with its name.
  const unknown = toDrawInvoicePackage(
    packageRow,
    null,
    [],
    [],
    setup({ submission_method: 'FAX', portal_name: 'Old portal' }),
  )
  assert.equal(unknown.submissionMethod, 'PORTAL')
  assert.equal(unknown.submissionDestination, 'Old portal')
})

test('maps immutable Utility Building draw snapshots', () => {
  const record = toDrawInvoicePackage(
    packageRow,
    {
      id: 102,
      gross_amount: '12500',
      retention_amount: '0',
      wrap_amount: '0',
      net_amount: '12500',
      paid_amount: '0',
      status: 'DRAFT',
    },
    [{
      phase_id: 22,
      phase_code: 'UTILITY',
      building: 'CLUBHOUSE',
      lot_id: 72,
      draw_id: 53,
      lot_number: 'UTILITY-1',
      utility_name: 'Clubhouse',
      plan_code: 'CLUB',
      draw_number: 2,
      draw_name: 'Hardware',
      event_type: 'HW',
      is_utility_building: true,
      base_draw_amount: '0',
      hardware_amount: '0',
      options_amount: '0',
      utility_amount: '12500',
      gross_amount: '12500',
      retention_amount: '0',
      wrap_amount: '0',
      net_amount: '12500',
    }],
    [],
    {
      utility_building: true,
      separate_hardware_price: true,
      options_billing_draw_number: 2,
      frequency: 'MONTHLY',
      cutoff_day: 20,
    },
  )

  assert.equal(record.utilityBuilding, true)
  assert.equal(record.persistedDrawLines[0].isUtilityBuilding, true)
  assert.equal(record.persistedDrawLines[0].utilityLabel, 'Clubhouse')
  assert.equal(record.persistedDrawLines[0].utilityAmount, 12500)
  assert.equal(record.persistedDrawLines[0].baseDrawAmount, 0)
  assert.equal(record.persistedDrawLines[0].hardwareAmount, 0)
  assert.deepEqual(record.lotIds, [72])
})

test('resolves the cutoff date from the Package billing setup snapshot', () => {
  const monthly = {
    frequency: 'MONTHLY',
    cutoff_day: 20,
    cutoff_days: [],
    cutoff_weekday: null,
  }
  const semimonthly = {
    frequency: 'SEMIMONTHLY',
    cutoff_day: null,
    cutoff_days: [10, 25],
    cutoff_weekday: null,
  }
  const weekly = {
    frequency: 'WEEKLY',
    cutoff_day: null,
    cutoff_days: [],
    cutoff_weekday: 5,
  }

  assert.equal(resolveBillingCutoffDate('2026-09-11', monthly), '2026-09-20')
  assert.equal(resolveBillingCutoffDate('2026-09-20', monthly), '2026-09-20')
  assert.equal(resolveBillingCutoffDate('2026-09-21', monthly), '2026-10-20')
  assert.equal(
    resolveBillingCutoffDate('2026-09-11', semimonthly),
    '2026-09-25',
  )
  assert.equal(
    resolveBillingCutoffDate('2026-09-26', semimonthly),
    '2026-10-10',
  )
  assert.equal(resolveBillingCutoffDate('2026-09-11', weekly), '2026-09-11')
  assert.equal(resolveBillingCutoffDate('2026-09-12', weekly), '2026-09-18')
})

test('monthly cutoff dates clamp to the last day of a short month', () => {
  assert.equal(resolveBillingCutoffDate('2026-09-20', {
    frequency: 'MONTHLY',
    cutoff_day: 31,
  }), '2026-09-30')
})

test('Billing Period displays the resolved cutoff date', () => {
  assert.equal(formatBillingPeriod({
    billingCutoffDate: '2026-09-20',
  }), 'Sep 20, 2026')
  assert.equal(formatBillingPeriod({ billingCutoffDate: null }), 'Not set')
  assert.equal(formatBillingPeriod({
    billingCutoffDate: null,
    billingCutoffAnyDate: true,
  }), 'Any date')
})

test('Package creation timestamps use the requested long date format', () => {
  assert.equal(formatLongDate('2026-10-20T23:45:00Z'), 'Oct 20, 2026')
  assert.equal(formatLongDate(null), '—')
})

test('builds Package creation RPC values from UI draw indexes', () => {
  assert.deepEqual(toCreateDrawPackageRpc({
    jobId: '11',
    selections: [
      { lotId: '41', drawIndex: 0 },
      { lotId: 42, drawIndex: 2 },
      { lotId: 41, drawIndex: 1 },
    ],
  }), {
    p_job_id: 11,
    p_selections: [
      { lot_id: 41, draw_number: 1 },
      { lot_id: 42, draw_number: 3 },
      { lot_id: 41, draw_number: 2 },
    ],
  })
})

test('the note written while creating a Package goes with it, trimmed, and only when there is one', () => {
  const selections = [{ lotId: 41, drawIndex: 0 }]

  assert.equal(
    toCreateDrawPackageRpc({ jobId: 11, selections, notes: '  Call the builder before sending.  ' }).p_notes,
    'Call the builder before sending.',
  )
  for (const notes of [undefined, null, '', '   \n ']) {
    assert.equal('p_notes' in toCreateDrawPackageRpc({ jobId: 11, selections, notes }), false)
  }
})

test('adds Hardware only to the explicitly selected Lot and Draw cells', () => {
  assert.deepEqual(toCreateDrawPackageRpc({
    jobId: 11,
    selections: [
      { phaseId: 21, lotId: 41, drawIndex: 0 },
      { phaseId: 21, lotId: 41, drawIndex: 1 },
      { phaseId: 21, lotId: 42, drawIndex: 1 },
    ],
    hardwareSelections: [
      { phaseId: 21, lotId: 41, drawIndex: 1 },
      { phaseId: 21, lotId: 42, drawIndex: 1 },
    ],
  }), {
    p_job_id: 11,
    p_selections: [
      { lot_id: 41, draw_number: 1 },
      { lot_id: 41, draw_number: 2, charge_hardware: true },
      { lot_id: 42, draw_number: 2, charge_hardware: true },
    ],
  })
})

test('sends Calendar-triggered Separate Hardware independently from Draw cells', () => {
  assert.deepEqual(toCreateDrawPackageRpc({
    jobId: 11,
    selections: [],
    hardwareSelections: [
      { phaseId: 21, lotId: 42, eventType: 'HW' },
      { phaseId: 21, lotId: 41, eventType: 'EXT' },
      { phaseId: 21, lotId: 41, eventType: 'EXT' },
    ],
  }), {
    p_job_id: 11,
    p_selections: [],
    p_hardware_selections: [
      { lot_id: 41, event_type: 'EXT' },
      { lot_id: 42, event_type: 'HW' },
    ],
  })
})

test('maps immutable Separate Hardware snapshots without an HW Draw', () => {
  const record = toDrawInvoicePackage(
    { ...packageRow, phase_id: 21 },
    {
      id: 101,
      status: 'DRAFT',
      gross_amount: '600',
      retention_amount: '30',
      wrap_amount: '0',
      net_amount: '570',
      paid_amount: '0',
    },
    [], [], {
      separate_hardware_price: true,
      hardware_billing_mode: 'BY_EVENT',
      hardware_ext_percentage: 0,
      hardware_dm_percentage: 0,
      hardware_hw_percentage: 100,
    }, [], null, [], [{
      id: 801,
      package_id: 91,
      phase_id: 21,
      phase_code: '1',
      building: 'A',
      lot_id: 41,
      lot_number: '101',
      plan_code: 'A',
      hardware_price: '600',
      hardware_event_type: 'HW',
      hardware_percentage: '100',
      hardware_amount: '600',
      gross_amount: '600',
      retention_amount: '30',
      wrap_amount: '0',
      net_amount: '570',
    }],
  )

  assert.deepEqual(record.phaseIds, [21])
  assert.deepEqual(record.lotIds, [41])
  assert.deepEqual(record.selections, [])
  assert.deepEqual(record.persistedHardwareLines[0], {
    id: 801,
    packageId: 91,
    phaseId: 21,
    phaseCode: '1',
    building: 'A',
    lotId: 41,
    lotNumber: '101',
    planCode: 'A',
    lotElevation: '',
    hardwarePrice: 600,
    hardwareBillingMode: 'BY_EVENT',
    hardwareEventType: 'HW',
    eventType: 'HW',
    hardwarePercentage: 100,
    hardwareAmount: 600,
    grossAmount: 600,
    retentionAmount: 30,
    wrapAmount: 0,
    netAmount: 570,
    drawIndex: null,
    drawName: '',
    isUtilityBuilding: false,
  })
  assert.equal(canCorrectDrawPackage(record), false)
})

test('adds explicit Option ids only to the configured billing Draw cells', () => {
  assert.deepEqual(toCreateDrawPackageRpc({
    jobId: '11',
    selections: [
      { lotId: '41', drawIndex: 0 },
      { lotId: 41, drawIndex: 1 },
      { lotId: 42, drawIndex: 1 },
    ],
    optionSelections: [
      { lotId: 40, optionId: 70 },
      { lotId: 41, optionId: 63 },
      { lotId: 41, optionId: 61 },
      { lotId: 41, optionId: 61 },
    ],
    optionsBillingDrawIndex: 1,
  }), {
    p_job_id: 11,
    p_selections: [
      { lot_id: 41, draw_number: 1 },
      {
        lot_id: 41,
        draw_number: 2,
        package_options: [
          { lot_id: 40, option_id: 70, unit_no: 1 },
          { lot_id: 41, option_id: 61, unit_no: 1 },
          { lot_id: 41, option_id: 63, unit_no: 1 },
        ],
      },
      { lot_id: 42, draw_number: 2 },
    ],
  })
})

test('an Options billing Draw anchor explicitly supports charging no Options', () => {
  assert.deepEqual(toCreateDrawPackageRpc({
    jobId: 11,
    selections: [
      { lotId: 41, drawIndex: 1 },
      { lotId: 42, drawIndex: 1 },
    ],
    optionSelections: [],
    optionsBillingDrawIndex: 1,
  }), {
    p_job_id: 11,
    p_selections: [
      { lot_id: 41, draw_number: 2, package_options: [] },
      { lot_id: 42, draw_number: 2 },
    ],
  })
})

test('a later Draw can be the Package Option charge anchor', () => {
  assert.deepEqual(toCreateDrawPackageRpc({
    jobId: 11,
    selections: [
      { lotId: 41, drawIndex: 0 },
      { lotId: 42, drawIndex: 2 },
    ],
    optionSelections: [{ lotId: 40, optionId: 70 }],
    optionsBillingDrawIndex: 1,
  }), {
    p_job_id: 11,
    p_selections: [
      { lot_id: 41, draw_number: 1 },
      {
        lot_id: 42,
        draw_number: 3,
        package_options: [{ lot_id: 40, option_id: 70, unit_no: 1 }],
      },
    ],
  })
})

test('maps a deferred Option from its own immutable Lot snapshot', () => {
  const record = toDrawInvoicePackage(
    packageRow,
    { id: 101, status: 'DRAFT', paid_amount: '0' },
    [{
      phase_id: 21,
      phase_code: '1',
      building: 'P1',
      lot_id: 42,
      draw_id: 52,
      lot_number: '20',
      plan_code: 'B',
      draw_number: 3,
    }],
    [{
      lot_id: 41,
      billing_lot_id: 42,
      option_id: 61,
      draw_id: 52,
      option_code: 'OPT-1',
      option_name: 'Door upgrade',
      option_price: '125',
      phase_id: 20,
      phase_code: 'A',
      building: 'Building 9',
      lot_number: '19',
      plan_code: '2A',
    }],
  )

  assert.deepEqual(record.persistedOptionLines[0], {
    id: '41:61:1',
    phaseId: 20,
    phaseCode: 'A',
    building: 'Building 9',
    lotId: 41,
    // The option is billed in the Draw line of Lot 42.
    billingLotId: 42,
    drawId: 52,
    lotNumber: '19',
    planCode: '2A',
    lotElevation: '',
    optionId: 61,
    unitNo: 1,
    unitLabel: null,
    optionCode: 'OPT-1',
    description: 'Door upgrade',
    quantity: 1,
    price: 125,
    priceNotApplicable: false,
    // A Draw Package withholds on its Draw lines, not on its Options.
    retentionAmount: 0,
    wrapAmount: 0,
    billingDrawIndex: 2,
    issue: null,
  })
})

test('a billed Option that was priced NA keeps the flag in the Package', () => {
  const record = toDrawInvoicePackage(
    { ...packageRow },
    { id: 101, status: 'DRAFT', paid_amount: '0' },
    [{
      phase_id: 20, phase_code: 'A', building: 'Building 9',
      lot_id: 41, draw_id: 52, lot_number: '19', plan_code: '2A', draw_number: 3,
    }],
    [{
      lot_id: 41, billing_lot_id: 41, option_id: 61, draw_id: 52,
      option_code: 'OPT-1', option_name: 'Door upgrade',
      option_price: '0.00', option_not_applicable: true,
      phase_id: 20, phase_code: 'A', building: 'Building 9', lot_number: '19', plan_code: '2A',
    }],
  )

  assert.equal(record.persistedOptionLines[0].price, 0)
  assert.equal(record.persistedOptionLines[0].priceNotApplicable, true)
})

test('derives a multi-Phase Package scope from its immutable draw lines', () => {
  const record = toDrawInvoicePackage(
    { ...packageRow, phase_id: null },
    { id: 101, status: 'DRAFT', paid_amount: '0' },
    [
      {
        phase_id: 21, phase_code: '1', building: 'P1',
        lot_id: 41, draw_id: 51, lot_number: '97', plan_code: 'A',
        draw_number: 3, event_type: 'HW',
      },
      {
        phase_id: 22, phase_code: '2', building: 'P2',
        lot_id: 42, draw_id: 52, lot_number: '20', plan_code: 'B',
        draw_number: 2, event_type: 'DM',
      },
    ],
  )

  assert.equal(record.phaseId, 21)
  assert.deepEqual(record.phaseIds, [21, 22])
  assert.deepEqual(record.selections, [
    { phaseId: 21, lotId: 41, drawIndex: 2, chargeHardware: false },
    { phaseId: 22, lotId: 42, drawIndex: 1, chargeHardware: false },
  ])
})

test('exposes exactly the requested Package statuses', () => {
  assert.deepEqual(DRAW_PACKAGE_STATUSES, [
    'DRAFT',
    'AWAITING_PAYMENT',
    'PAID_CLOSED',
  ])

  assert.deepEqual(toPackageStatusRpc('91', 'PAID_CLOSED'), {
    p_package_id: 91,
    p_status: 'PAID_CLOSED',
  })
  assert.throws(
    () => toPackageStatusRpc(91, 'VOIDED'),
    /valid Package status/,
  )
})

test('maps cancelled Packages and correction history without active cells', () => {
  const correction = { id: 7, action: 'CANCEL', reason: 'Wrong scope' }
  const record = toDrawInvoicePackage(
    {
      ...packageRow,
      status: 'VOIDED',
      voided_at: '2026-09-15T12:00:00Z',
      void_reason: 'Wrong scope',
    },
    {
      id: 101,
      status: 'DRAFT',
      gross_amount: '0',
      net_amount: '0',
      paid_amount: '0',
    },
    [], [], null, [correction],
  )

  assert.equal(record.status, 'CANCELLED')
  assert.equal(record.cancellationReason, 'Wrong scope')
  assert.equal(record.persistedInvoice.netAmount, 0)
  assert.deepEqual(record.selections, [])
  assert.deepEqual(record.corrections, [correction])
  assert.equal(canCorrectDrawPackage(record), false)
})

test('only unissued and unsynced drafts are correctable', () => {
  const draft = toDrawInvoicePackage(
    { ...packageRow, status: 'DRAFT', workflow_status: 'DRAFT' },
    { id: 101, status: 'DRAFT', paid_amount: '0' },
  )
  assert.equal(canCorrectDrawPackage(draft), true)
  assert.equal(canCorrectDrawPackage({ ...draft, quickbooksStatus: 'CREATED' }), false)
  assert.equal(canCorrectDrawPackage({ ...draft, quickbooksReference: 'QB-1' }), false)
  assert.equal(canCorrectDrawPackage({ ...draft, submissionStatus: 'SUBMITTED' }), false)
  assert.equal(canCorrectDrawPackage({ ...draft, status: 'AWAITING_PAYMENT' }), false)
})

test('builds edit, transfer and cancel RPC payloads with exact Lot / Draw cells', () => {
  const selections = [
    { lotId: '41', drawIndex: 0, chargeHardware: true },
    { lotId: 42, drawIndex: 2 },
  ]
  const cells = [
    { lot_id: 41, draw_number: 1, charge_hardware: true },
    { lot_id: 42, draw_number: 3, charge_hardware: false },
  ]
  assert.deepEqual(toEditDrawPackageRpc({
    packageId: '91', selections, reason: ' Fix scope ',
    notes: ' Draft ',
  }), {
    p_package_id: 91,
    p_selections: cells,
    p_reason: 'Fix scope',
    p_notes: 'Draft',
  })
  assert.deepEqual(toTransferDrawPackageRpc({
    toPackageId: 91, fromPackageId: '92', selections, reason: ' Put in earlier package ',
  }), {
    p_to_package_id: 91,
    p_from_package_id: 92,
    p_selections: cells,
    p_reason: 'Put in earlier package',
  })
  assert.deepEqual(toCancelDrawPackageRpc('92', ' Wrong job '), {
    p_package_id: 92,
    p_reason: 'Wrong job',
  })
  assert.throws(() => toEditDrawPackageRpc({ selections: [] }), /Select at least one/)
})

test('an Option price reads as dollars, a credit with its sign, or NA', () => {
  assert.equal(formatOptionPrice(125), '$125.00')
  assert.equal(formatOptionPrice(-120.5), '-$120.50')
  assert.equal(formatOptionPrice(0, true), 'NA')
  assert.equal(formatOptionPrice(0), '$0.00')
})

const adjustmentRow = {
  id: 301,
  package_number: 'PA-00000301',
  package_type: 'PRICE_ADJUSTMENT',
  builder_id: 2,
  job_id: 11,
  phase_id: null,
  setup_version_id: 31,
  package_date: '2026-10-23',
  invoice_line_format: 'LOT_SCOPE',
  workflow_status: 'DRAFT',
  status: 'DRAFT',
  created_at: '2026-10-23T12:00:00Z',
  updated_at: '2026-10-23T12:00:00Z',
  status_changed_at: '2026-10-23T12:00:00Z',
}

function adjustmentRecord() {
  return toDrawInvoicePackage(
    adjustmentRow,
    {
      id: 401,
      package_id: 301,
      gross_amount: '400.00',
      retention_amount: '20.00',
      wrap_amount: '8.00',
      net_amount: '372.00',
      paid_amount: '0',
      status: 'DRAFT',
    },
    [], [], null, [], null, [], [], [],
    {
      package_id: 301,
      source_package_count: 2,
      line_count: 2,
      gross_amount: '400.00',
      retention_amount: '20.00',
      wrap_amount: '8.00',
      net_amount: '372.00',
    },
    [
      {
        id: 1,
        package_id: 301,
        source_package_id: 35,
        source_package_number: 'DP-00000035',
        line_kind: 'DRAW',
        lot_id: 71,
        draw_number: 2,
        hardware_event_type: null,
        phase_id: 21,
        phase_code: '1',
        building: null,
        lot_number: '12',
        plan_code: 'A',
        delta_base: '100.00',
        delta_hardware: '0.00',
        delta_utility: '0.00',
        delta_options: '-30.00',
        gross: '70.00',
        retention: '3.50',
        wrap: '1.40',
        net: '65.10',
      },
      {
        id: 2,
        package_id: 301,
        source_package_id: 36,
        source_package_number: 'DP-00000036',
        line_kind: 'HARDWARE_EVENT',
        lot_id: 72,
        draw_number: null,
        hardware_event_type: 'EXT',
        phase_id: 21,
        phase_code: '1',
        building: 'C5',
        lot_number: '13',
        plan_code: 'A',
        delta_base: '0.00',
        delta_hardware: '120.00',
        delta_utility: '0.00',
        delta_options: '0.00',
        gross: '120.00',
        retention: '6.00',
        wrap: '2.40',
        net: '111.60',
      },
    ],
    [],
  )
}

test('Price Adjustment RPC takes the Job and the source Packages, once each, and normalizes notes', () => {
  assert.deepEqual(toCreatePriceAdjustmentPackageRpc({
    jobId: '11',
    sourcePackageIds: ['35', 36, 35],
    notes: ' Builder agreed ',
  }), {
    p_job_id: 11,
    p_source_package_ids: [35, 36],
    p_notes: 'Builder agreed',
  })
  assert.equal(toCreatePriceAdjustmentPackageRpc({
    jobId: 11,
    sourcePackageIds: [35],
  }).p_notes, null)
  assert.throws(
    () => toCreatePriceAdjustmentPackageRpc({ jobId: 11, sourcePackageIds: [] }),
    /at least one Package/,
  )
})

test('maps a Price Adjustment Package with its lines, credits included', () => {
  const record = adjustmentRecord()

  assert.equal(record.packageType, 'PRICE_ADJUSTMENT')
  assert.equal(record.priceAdjustment.sourcePackageCount, 2)
  assert.equal(record.priceAdjustment.netAmount, 372)
  assert.equal(record.persistedInvoice.netAmount, 372)
  assert.equal(record.retentionRelease, null)
  assert.deepEqual(record.selections, [])
  assert.deepEqual(record.lotIds, [])
  assert.equal(record.priceAdjustment.lines.length, 2)
  assert.equal(record.priceAdjustment.lines[0].options, -30)
  assert.equal(record.priceAdjustment.lines[0].drawNumber, 2)
  assert.equal(record.priceAdjustment.lines[1].hardwareEventType, 'EXT')
  assert.equal(record.priceAdjustment.lines[1].drawNumber, null)
  assert.equal(record.priceAdjustment.lines[1].building, 'C5')
})

test('a Price Adjustment is never edited or moved, and says why', () => {
  const record = adjustmentRecord()

  assert.equal(canManageDraftDrawPackage(record), false)
  assert.equal(canCorrectDrawPackage(record), false)
  // Only once QuickBooks voided its invoice can it be deleted; it is never edited.
  assert.equal(canDeleteVoidedQuickbooksPackage(record), false)
  assert.equal(
    canDeleteVoidedQuickbooksPackage({ ...record, quickbooksStatus: 'VOIDED', status: 'DRAFT' }),
    true,
  )
  assert.match(draftLockReason(record), /Price Adjustment cannot be edited/)
})

test('a Retention Release Package has no Price Adjustment, and an unknown type is a Draw', () => {
  assert.equal(
    toDrawInvoicePackage({ ...adjustmentRow, package_type: 'SOMETHING_ELSE' }, null).packageType,
    'DRAW',
  )
  assert.equal(
    toDrawInvoicePackage({ ...adjustmentRow, package_type: 'DRAW' }, null).priceAdjustment,
    null,
  )
})

test('a Retention Release records what Price Adjustments retained, signed', () => {
  const record = toDrawInvoicePackage(
    { ...adjustmentRow, id: 99, package_type: 'RETENTION_RELEASE' },
    null, [], [], null, [],
    {
      package_id: 99,
      scope_type: 'JOB',
      phase_id: null,
      phase_code: null,
      building: null,
      source_cutoff_date: '2026-09-20',
      available_date: '2026-10-20',
      retained_amount: '450.00',
    },
    [], [], [], null, [],
    [
      {
        package_id: 99,
        source_adjustment_line_id: 1,
        source_package_id: 301,
        phase_id: 21,
        retention_amount: '40.00',
      },
      {
        package_id: 99,
        source_adjustment_line_id: 2,
        source_package_id: 301,
        phase_id: 21,
        retention_amount: '-5.00',
      },
    ],
  )

  assert.deepEqual(record.retentionRelease.sourceAdjustmentLines, [
    { sourceAdjustmentLineId: 1, sourcePackageId: 301, phaseId: 21, retentionAmount: 40 },
    { sourceAdjustmentLineId: 2, sourcePackageId: 301, phaseId: 21, retentionAmount: -5 },
  ])
})

test('a Package carries what QuickBooks reports of its invoice payment', () => {
  const packageRow = {
    id: 12,
    package_number: 'DP-00000012',
    package_type: 'DRAW',
    builder_id: 2,
    job_id: 11,
    phase_id: null,
    setup_version_id: 31,
    package_date: '2026-10-20',
    invoice_line_format: 'LOT_SCOPE',
    workflow_status: 'AWAITING_PAYMENT',
    status: 'AWAITING_PAYMENT',
    quickbooks_status: 'CREATED',
    created_at: '2026-10-20T12:00:00Z',
    updated_at: '2026-10-20T12:00:00Z',
    status_changed_at: '2026-10-20T12:00:00Z',
  }
  const withSync = (sync) => toDrawInvoicePackage({ ...packageRow, quickbooks_invoice_syncs: sync }, null)

  const partly = withSync({
    qbo_state: 'PARTIALLY_PAID',
    qbo_overdue: false,
    qbo_balance: '5.00',
    qbo_total: '10.00',
    qbo_due_date: '2026-11-28',
  })
  assert.deepEqual(
    [partly.paymentState, partly.paymentBalance, partly.paymentTotal, partly.paymentDueDate],
    ['PARTIALLY_PAID', 5, 10, '2026-11-28'],
  )

  // Not asked yet: nothing is known, and nothing is made up.
  for (const empty of [null, { qbo_state: null, qbo_balance: null, qbo_total: null, qbo_due_date: null }]) {
    const record = withSync(empty)
    assert.deepEqual(
      [record.paymentState, record.paymentBalance, record.paymentTotal, record.paymentDueDate],
      [null, null, null, null],
    )
  }
})


const optionsPackageRow = { ...packageRow, package_number: 'OP-00000007', package_type: 'OPTIONS', phase_id: null }
const optionRow = (patch) => ({
  package_id: 7,
  billing_lot_id: null,
  draw_id: null,
  phase_id: 20,
  phase_code: 'A',
  building: 'Building 9',
  plan_code: '2A',
  option_name: 'Door upgrade',
  option_not_applicable: false,
  retention_amount: '0',
  wrap_amount: '0',
  ...patch,
})

test('an Options Package is its own type, with the Options it bills and what each withheld', () => {
  const record = toDrawInvoicePackage(
    optionsPackageRow,
    { id: 101, status: 'DRAFT', paid_amount: '0', gross_amount: '1250', retention_amount: '62.5', wrap_amount: '18.75', net_amount: '1168.75' },
    [],
    [
      optionRow({ lot_id: 41, option_id: 61, option_code: 'OPT-1', option_price: '1000', lot_number: '19', retention_amount: '50', wrap_amount: '15' }),
      optionRow({ lot_id: 42, option_id: 62, option_code: 'OPT-2', option_price: '250', lot_number: '20', phase_id: 21, phase_code: 'B', retention_amount: '12.5', wrap_amount: '3.75' }),
    ],
  )

  assert.equal(record.packageType, 'OPTIONS')
  assert.deepEqual(record.lotIds, [], 'it has no Lot / Draw cell')
  assert.deepEqual(record.selections, [])
  // Its Phases are those of its Options, and the first is where the Package opens.
  assert.deepEqual(record.phaseIds, [20, 21])
  assert.equal(record.phaseId, 20)
  assert.deepEqual(
    record.persistedOptionLines.map(({ lotId, optionId, billingLotId, drawId, billingDrawIndex, price, retentionAmount, wrapAmount }) => (
      { lotId, optionId, billingLotId, drawId, billingDrawIndex, price, retentionAmount, wrapAmount }
    )),
    [
      { lotId: 41, optionId: 61, billingLotId: 41, drawId: null, billingDrawIndex: null, price: 1000, retentionAmount: 50, wrapAmount: 15 },
      { lotId: 42, optionId: 62, billingLotId: 42, drawId: null, billingDrawIndex: null, price: 250, retentionAmount: 12.5, wrapAmount: 3.75 },
    ],
  )
  assert.equal(record.persistedInvoice.netAmount, 1168.75)
})

test('a Draw Package does not take the Phases of its Options as its own', () => {
  const record = toDrawInvoicePackage(
    packageRow,
    { id: 101, status: 'DRAFT', paid_amount: '0' },
    [{ phase_id: 21, phase_code: '1', building: 'P1', lot_id: 42, draw_id: 52, lot_number: '20', plan_code: 'B', draw_number: 3 }],
    [optionRow({ lot_id: 41, billing_lot_id: 42, draw_id: 52, option_id: 61, option_code: 'OPT-1', option_price: '125', lot_number: '19' })],
  )

  assert.equal(record.packageType, 'DRAW')
  assert.deepEqual(record.phaseIds, [21])
})

test('the Options Package RPC lists each Option once, in order, and needs at least one', () => {
  assert.deepEqual(toCreateOptionsPackageRpc({
    jobId: '9',
    optionSelections: [
      { lotId: '42', optionId: '2' },
      { lotId: 41, optionId: 5 },
      { lotId: 42, optionId: 2 },
      { lotId: 41, optionId: 1 },
    ],
    notes: ' late options ',
  }), {
    p_job_id: 9,
    p_options: [
      { lot_id: 41, option_id: 1, unit_no: 1 },
      { lot_id: 41, option_id: 5, unit_no: 1 },
      { lot_id: 42, option_id: 2, unit_no: 1 },
    ],
    p_notes: 'late options',
  })
  assert.deepEqual(toCreateOptionsPackageRpc({
    jobId: 9, optionSelections: [{ lotId: 1, optionId: 1 }], packageDate: '2026-11-02',
  }), {
    p_job_id: 9,
    p_options: [{ lot_id: 1, option_id: 1, unit_no: 1 }],
    p_package_date: '2026-11-02',
    p_notes: null,
  })
  assert.throws(() => toCreateOptionsPackageRpc({ jobId: 9, optionSelections: [] }), /at least one Option/u)
})

test('an Options Package Draft can be cancelled, or deleted once its QuickBooks invoice was voided, but not edited', () => {
  const draft = {
    packageType: 'OPTIONS',
    status: 'DRAFT',
    persistedInvoice: { status: 'DRAFT', paidAmount: 0 },
    invoiceNumber: null,
    invoiceDate: null,
    quickbooksStatus: 'NOT_CREATED',
    quickbooksReference: null,
    submissionStatus: 'NOT_SUBMITTED',
    submittedAt: null,
    persistedHardwareLines: [],
  }

  assert.equal(canManageDraftDrawPackage(draft), false, 'a Draw Package edit does not apply to it')
  assert.equal(canCorrectDrawPackage(draft), false)
  assert.match(draftLockReason(draft), /Options Package cannot be edited/u)
  assert.equal(canDeleteVoidedQuickbooksPackage({ ...draft, quickbooksStatus: 'VOIDED' }), true)
})

test('a Package line keeps the elevation its Lot had, and one made before elevations existed has none', () => {
  const record = toDrawInvoicePackage(
    packageRow,
    { id: 101, status: 'DRAFT', paid_amount: '0' },
    [
      { phase_id: 21, phase_code: '1', building: 'P1', lot_id: 42, draw_id: 52, lot_number: '20', plan_code: '10', lot_elevation: 'B', draw_number: 3 },
      { phase_id: 21, phase_code: '1', building: 'P1', lot_id: 43, draw_id: 53, lot_number: '21', plan_code: '10A', lot_elevation: null, draw_number: 3 },
    ],
    [{
      lot_id: 42, billing_lot_id: 42, option_id: 61, unit_no: 1, draw_id: 52, option_code: 'OPT-1', option_name: 'Door',
      option_price: '125', phase_id: 21, phase_code: '1', building: 'P1', lot_number: '20', plan_code: '10', lot_elevation: 'B',
    }],
  )

  assert.deepEqual(record.persistedDrawLines.map((line) => [line.planCode, line.lotElevation]), [['10', 'B'], ['10A', '']])
  assert.equal(record.persistedOptionLines[0].lotElevation, 'B')
})

const invoiced = {
  packageType: 'DRAW',
  status: 'AWAITING_PAYMENT',
  quickbooksStatus: 'CREATED',
  quickbooksUpdatePending: false,
  persistedInvoice: { paidAmount: 0 },
  paymentState: 'OPEN',
  paymentBalance: 1520,
  paymentTotal: 1520,
  priceDifferences: null,
}

test('a Package awaiting payment with an untouched invoice can be edited', () => {
  assert.equal(canEditInvoicedDrawPackage(invoiced), true)
  assert.equal(invoicedEditLockReason(invoiced), null)
  // Before QuickBooks has been read, nothing is known about the payment: it can still be edited.
  assert.equal(
    canEditInvoicedDrawPackage({ ...invoiced, paymentState: null, paymentBalance: null, paymentTotal: null }),
    true,
  )
})

test('an invoice past its due date with nothing paid can still be edited', () => {
  const overdue = { ...invoiced, paymentState: 'OVERDUE' }
  assert.equal(canEditInvoicedDrawPackage(overdue), true)
  assert.equal(canChangeInvoiceDifference(overdue), true)
  // Overdue with a part of it paid stays locked.
  assert.match(invoicedEditLockReason({ ...overdue, paymentBalance: 1000 }), /payment or credit/u)
})

test('an invoiced Package is locked once a payment, a credit or a partial payment shows', () => {
  for (const patch of [
    { paymentState: 'PAID' },
    { paymentState: 'PARTIALLY_PAID' },
    { paymentState: 'CLOSED' },
    { paymentState: 'VOIDED' },
    { paymentState: 'DELETED' },
    { paymentBalance: 1000 },
  ]) {
    const record = { ...invoiced, ...patch }
    assert.equal(canEditInvoicedDrawPackage(record), false)
    assert.match(invoicedEditLockReason(record), /payment or credit/u)
  }
})

test('an invoiced Package is locked when it is not awaiting payment, has no invoice or carries price changes', () => {
  assert.match(invoicedEditLockReason({ ...invoiced, status: 'PAID_CLOSED' }), /awaiting payment/u)
  assert.match(invoicedEditLockReason({ ...invoiced, status: 'DRAFT' }), /awaiting payment/u)
  assert.match(invoicedEditLockReason({ ...invoiced, quickbooksStatus: 'NOT_CREATED' }), /no QuickBooks invoice/u)
  assert.match(invoicedEditLockReason({ ...invoiced, quickbooksStatus: 'VOIDED' }), /no QuickBooks invoice/u)
  assert.match(invoicedEditLockReason({ ...invoiced, packageType: 'OPTIONS' }), /no QuickBooks invoice/u)
  assert.match(
    invoicedEditLockReason({ ...invoiced, priceDifferences: { lineCount: 2 } }),
    /price changes/u,
  )
})

test('a change that has not reached QuickBooks must be sent before another is made', () => {
  const waiting = { ...invoiced, quickbooksUpdatePending: true }
  assert.equal(canEditInvoicedDrawPackage(waiting), false)
  assert.match(invoicedEditLockReason(waiting), /Send it again/u)
})

test('the lock reason of a Draft explains an invoiced Package that cannot be edited', () => {
  const locked = { ...invoiced, status: 'DRAFT', persistedInvoice: { status: 'DRAFT', paidAmount: 0 }, submissionStatus: 'NOT_SUBMITTED' }
  assert.match(draftLockReason(locked), /awaiting payment/u)
})

test('the record knows when a change is waiting for QuickBooks', () => {
  const row = { ...packageRow, quickbooks_status: 'CREATED', quickbooks_invoice_syncs: { update_pending: true, update_error: 'timeout' } }
  const record = toDrawInvoicePackage(row, null)
  assert.equal(record.quickbooksUpdatePending, true)
  assert.equal(record.quickbooksUpdateError, 'timeout')
  assert.equal(toDrawInvoicePackage({ ...packageRow, quickbooks_invoice_syncs: null }, null).quickbooksUpdatePending, false)
})

test('the Package record carries the difference line of its invoice', () => {
  const row = {
    ...packageRow,
    quickbooks_status: 'CREATED',
    quickbooks_invoice_syncs: {
      difference_description: 'DIFFERENCE',
      difference_amount: '8',
      difference_limit: '10',
      difference_reason: 'The Builder PO has a higher price',
      difference_at: '2026-11-09T15:00:00Z',
    },
  }
  assert.deepEqual(toDrawInvoicePackage(row, null).invoiceDifference, {
    description: 'DIFFERENCE',
    amount: 8,
    limit: 10,
    reason: 'The Builder PO has a higher price',
    addedAt: '2026-11-09T15:00:00Z',
  })
  assert.equal(toDrawInvoicePackage({ ...row, quickbooks_invoice_syncs: { update_pending: false } }, null).invoiceDifference, null)
  assert.equal(toDrawInvoicePackage({ ...packageRow, quickbooks_invoice_syncs: null }, null).invoiceDifference, null)
})

test('the edit of an invoiced Package sends the cells, Hardware lines and Option units that are kept or released', () => {
  assert.deepEqual(toInvoicedEditRequest({
    packageId: '68',
    selections: [{ phaseId: 3, lotId: '7', drawIndex: 0, chargeHardware: true }],
    keptHardwareLines: [{ lotId: 7, hardwareEventType: 'EXT' }, { lotId: 8, eventType: 'DM' }],
    releasedOptions: [{ lotId: 7, optionId: '61', unitNo: 2 }],
    reason: '  Billed twice ',
    notes: ' ',
  }), {
    packageId: 68,
    selections: [{ lot_id: 7, draw_number: 1 }],
    hardwareSelections: [{ lot_id: 7, event_type: 'EXT' }, { lot_id: 8, event_type: 'DM' }],
    releasedOptions: [{ lot_id: 7, option_id: 61, unit_no: 2 }],
    addedOptions: [],
    reason: 'Billed twice',
    notes: null,
  })
})

test('the edit of an invoiced Package also sends the free Option units and Hardware lines put on it', () => {
  assert.deepEqual(toInvoicedEditRequest({
    packageId: 68,
    selections: [{ phaseId: 3, lotId: 7, drawIndex: 1 }],
    keptHardwareLines: [{ lotId: 7, hardwareEventType: 'EXT' }],
    addedHardwareLines: [{ lotId: '8', eventType: 'HW' }],
    releasedOptions: [],
    addedOptions: [{ lotId: '7', optionId: '61', unitNo: 2 }, { lotId: 7, optionId: 62 }],
    reason: 'Put back',
  }), {
    packageId: 68,
    selections: [{ lot_id: 7, draw_number: 2 }],
    hardwareSelections: [{ lot_id: 7, event_type: 'EXT' }, { lot_id: 8, event_type: 'HW' }],
    releasedOptions: [],
    addedOptions: [{ lot_id: 7, option_id: 61, unit_no: 2 }, { lot_id: 7, option_id: 62, unit_no: 1 }],
    reason: 'Put back',
    notes: null,
  })
})

test('an edit that failed before saving anything is told apart from one that may be half done', () => {
  for (const code of ['HAS_PAYMENTS', 'EDITED_IN_QUICKBOOKS', 'EDIT_REFUSED', 'WRONG_COMPANY', 'VOIDED_IN_QUICKBOOKS']) {
    assert.equal(invoicedEditLeftNothingSaved(code), true, code)
  }
  for (const code of ['QUICKBOOKS_ERROR', 'TOTAL_MISMATCH', 'INTERNAL', null, undefined]) {
    assert.equal(invoicedEditLeftNothingSaved(code), false, String(code))
  }
})


test('the difference line of an invoice is read from its sync row, and an invoice without one has none', () => {
  assert.deepEqual(
    toInvoiceDifference({
      difference_description: 'DIFFERENCE',
      difference_amount: '8.00',
      difference_limit: '10.00',
      difference_at: '2026-11-09T15:00:00Z',
    }),
    { description: 'DIFFERENCE', amount: 8, limit: 10, reason: null, addedAt: '2026-11-09T15:00:00Z' },
  )
  assert.equal(toInvoiceDifference({ difference_description: null, difference_amount: null }), null)
  assert.equal(toInvoiceDifference({ qbo_state: 'OPEN' }), null)
  assert.equal(toInvoiceDifference(null), null)
  assert.deepEqual(
    toInvoiceDifference({ difference_description: 'DIFFERENCE', difference_amount: '-4.5' }),
    { description: 'DIFFERENCE', amount: -4.5, limit: null, reason: null, addedAt: null },
  )
})

test('generated documents block the correction of a Draft but never the edit of an invoiced Package', () => {
  // A Draft: the Release and Payment Schedule are removed by hand first.
  assert.equal(documentsAllowCorrection({ isInvoiced: false, loading: false, documentCount: 0 }), true)
  assert.equal(documentsAllowCorrection({ isInvoiced: false, loading: false, documentCount: 2 }), false)
  assert.equal(documentsAllowCorrection({ isInvoiced: false, loading: true, documentCount: 0 }), false)
  // An invoiced Package: the database refuses the manual removal and the edit removes them itself.
  assert.equal(documentsAllowCorrection({ isInvoiced: true, loading: false, documentCount: 2 }), true)
  assert.equal(documentsAllowCorrection({ isInvoiced: true, loading: true, documentCount: 0 }), true)
  assert.equal(documentsAllowCorrection({ isInvoiced: true, loading: false, documentCount: 0 }), true)
})

test('the difference line of an invoice can be changed under the conditions of an edit, except price changes', () => {
  assert.equal(canChangeInvoiceDifference(invoiced), true)
  // The cells are not touched, so collecting price changes does not matter here (it does for an edit).
  const withPriceChanges = { ...invoiced, priceDifferences: { lineCount: 2 } }
  assert.equal(canEditInvoicedDrawPackage(withPriceChanges), false)
  assert.equal(canChangeInvoiceDifference(withPriceChanges), true)

  for (const patch of [
    { status: 'PAID_CLOSED' },
    { status: 'DRAFT' },
    { quickbooksStatus: 'NOT_CREATED' },
    { quickbooksStatus: 'VOIDED' },
    { packageType: 'OPTIONS' },
    { paymentState: 'PARTIALLY_PAID' },
    { paymentBalance: 1000 },
    { quickbooksUpdatePending: true },
  ]) {
    assert.equal(canChangeInvoiceDifference({ ...invoiced, ...patch }), false, JSON.stringify(patch))
  }
  assert.equal(canChangeInvoiceDifference(null), false)
})

test('the Package of an Extra / CO keeps its type and the Extra / CO it invoices, and explains why it is not edited', () => {
  const record = toDrawInvoicePackage(
    { ...packageRow, package_number: 'CP-00000300', package_type: 'CHANGE_ORDER', change_order_id: 287, phase_id: null, workflow_status: 'DRAFT' },
    {
      id: 7, invoice_number: null, invoice_date: null, due_date: null, gross_amount: '108.00',
      retention_amount: '0', wrap_amount: '0', net_amount: '108.00', paid_amount: '0', status: 'DRAFT',
    },
  )
  assert.equal(record.packageType, 'CHANGE_ORDER')
  assert.equal(record.changeOrderId, 287)
  assert.equal(record.persistedInvoice.netAmount, 108)
  assert.match(draftLockReason({ ...record, status: 'DRAFT', quickbooksStatus: 'CREATED' }) ?? '', /Extra \/ CO/)

  assert.deepEqual(
    toInvoicedChangeOrder({ id: 287, change_order_number: 'CO-0006', po_co_number: null, line_count: '4', total_amount: '108.00', source_change_order_number: null }),
    { id: 287, number: 'CO-0006', poCoNumber: '', lineCount: 4, totalAmount: 108, sourceNumber: '' },
  )
})
