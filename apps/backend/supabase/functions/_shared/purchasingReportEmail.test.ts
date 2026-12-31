import { assert, assertEquals, assertMatch } from '@std/assert'
import { buildReportEmail, escapeHtml, reportSubject, subjectDate } from './purchasingReportEmail.ts'
import type { PurchasingCheckResult } from './purchasingCheck.ts'

const base = {
  scheduleId: '1',
  calendarDate: '2027-01-03',
  calendarTitle: 'SAMPLE PARK · P4 · (1–3) · DM',
  community: 'SAMPLE PARK',
  phaseBuilding: 'P4',
  lots: '1, 2, 3',
  vendor: 'Woodgrain',
  poNumber: '90001',
  material: 'INT',
  vendorDate: '12/1/2026',
  receivedDate: '',
  note: '',
  row: 12,
}

function result(exceptions: Partial<PurchasingCheckResult['exceptions']>) {
  return {
    exceptions: {
      dmVendorDateGaps: [],
      missingVendorDates: [],
      activeBackOrders: [],
      possibleLatePos: [],
      lateMaterial: [],
      missingRecords: [],
      ...exceptions,
    },
  } as unknown as PurchasingCheckResult
}

Deno.test('subjects keep the established names with the day as MM/DD/YYYY', () => {
  assertEquals(subjectDate('2027-01-05'), '01/05/2027')
  assertEquals(reportSubject('activeBackOrders', '2026-12-16'), 'ValTrim Active Back Orders — 12/16/2026')
  assertEquals(reportSubject('missingRecords', '2026-12-16'), 'ValTrim Purchasing Log Missing Records — 12/16/2026')
  assertEquals(reportSubject('lateMaterial', '2026-12-16', true), '[TEST] ValTrim Late Material — 12/16/2026')
})

Deno.test('an empty report has no rows to send', () => {
  const email = buildReportEmail(result({}), 'lateMaterial', { day: '2026-12-16' })
  assertEquals(email.rowCount, 0)
})

Deno.test('Purchasing Log text is escaped before it goes into the HTML', () => {
  assertEquals(escapeHtml(`<b>"A" & 'B'</b>`), '&lt;b&gt;&quot;A&quot; &amp; &#39;B&#39;&lt;/b&gt;')
  const email = buildReportEmail(result({
    missingVendorDates: [{ ...base, vendorDate: 'WILL CALL', note: '<script>alert(1)</script>' }],
  }), 'missingVendorDates', { day: '2026-12-16' })
  assert(!email.html.includes('<script>'))
  assertMatch(email.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u)
  // The invalid value is shown as written, so purchasing knows what to fix.
  assertMatch(email.html, />WILL CALL</u)
  assertEquals(email.rowCount, 1)
})

Deno.test('the DM gap report is split by vendor, with the recommendation in bold red and Sunday rows in blue', () => {
  const email = buildReportEmail(result({
    dmVendorDateGaps: [
      {
        ...base,
        vendor: 'Woodgrain',
        daysBeforeDm: 33,
        recommendation: { date: '2026-12-24', label: 'Thu 12/24/2026', doNotMove: false, pendingRule: null },
        sundayDm: true,
      },
      {
        ...base,
        poNumber: '90002',
        vendor: 'OrePac',
        calendarDate: '2027-01-05',
        daysBeforeDm: 20,
        recommendation: {
          date: null,
          label: 'DO NOT MOVE — fewer than 4 business days to existing Vendor Date',
          doNotMove: true,
          pendingRule: null,
        },
        sundayDm: false,
      },
    ],
  }), 'dmVendorDateGaps', { day: '2026-12-16' })
  assertEquals(email.rowCount, 2)
  // OrePac before Woodgrain, each with its own table.
  assert(email.html.indexOf('OrePac (1)') < email.html.indexOf('Woodgrain (1)'))
  assertEquals(email.html.match(/<table/gu)?.length, 2)
  assertMatch(email.html, /color:#c81e1e;font-weight:700;white-space:nowrap">Thu 12\/24\/2026</u)
  assertMatch(email.html, /font-weight:600">DO NOT MOVE — fewer than 4 business days/u)
  // The Sunday DM's ordinary cells are blue; its PO stays PO blue.
  assertMatch(email.html, /color:#1d4ed8">Sun 1\/3\/2027</u)
  assertMatch(email.html, /color:#1a56db;font-weight:700">90001</u)
  assertMatch(email.html, /Days Before DM/u)
})

Deno.test('the back order report has its own columns', () => {
  const email = buildReportEmail(result({
    activeBackOrders: [{
      ...base,
      material: 'HW',
      note: 'C',
      missingItem: '2 PASSAGE LEVERS',
      backOrderReceived: '',
      backOrderStatus: '',
      backOrderRow: 4,
    }],
  }), 'activeBackOrders', { day: '2026-12-16' })
  for (const label of ['BO Material', 'Main Received', 'Main Note', 'Missing Item', 'BO Received', 'BO Status']) {
    assertMatch(email.html, new RegExp(`>${label}<`, 'u'))
  }
  assertMatch(email.html, />2 PASSAGE LEVERS</u)
})

Deno.test('late material names its issue; missing records carry no PO columns', () => {
  const late = buildReportEmail(result({
    lateMaterial: [{ ...base, issue: 'OVERDUE_DELIVERY', days: 4 }],
  }), 'lateMaterial', { day: '2026-12-16' })
  assertMatch(late.html, />Overdue vendor delivery</u)
  const missing = buildReportEmail(result({
    missingRecords: [{
      scheduleId: '2',
      calendarDate: '2026-12-18',
      calendarTitle: 'SAMPLE PARK · P5 · (8) · HW',
      community: 'SAMPLE PARK',
      phaseBuilding: 'P5',
      lots: '8',
    }],
  }), 'missingRecords', { day: '2026-12-16' })
  assert(!missing.html.includes('>PO#<'))
  assertMatch(missing.html, />Fri 12\/18\/2026</u)
})

Deno.test('a test copy says so and names who the real report goes to', () => {
  const email = buildReportEmail(result({ possibleLatePos: [{ ...base, issue: 'POSSIBLE_LATE', days: 2 }] }), 'possibleLatePos', {
    day: '2026-12-16',
    test: true,
    recipients: ['purchasing@example.com', 'office@example.com'],
  })
  assertEquals(email.subject, '[TEST] ValTrim Possible Late POs — 12/16/2026')
  assertMatch(email.html, /Test copy\./u)
  assertMatch(email.html, /purchasing@example\.com, office@example\.com/u)
})
