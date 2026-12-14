import assert from 'node:assert/strict'
import test from 'node:test'

import { jobsToAssign, matchPoJob, namesIt, sameBuilder, wordsOf } from '../src/features/change-orders/utils/poJobMatch.js'

const lots = (...numbers) => [{ id: 1, name: '1', building: '', lots: numbers.map((lotNumber, index) => ({ id: index + 1, lotNumber })) }]
const job = (id, code, community, builder, lotNumbers = []) => ({
  id, code, community, builder, isActive: true, sequenceSheet: { phases: lots(...lotNumbers), plans: [] },
})

// The Jobs as the app has them (a few), and the builders' own names for the same projects on their POs.
const jobs = [
  job(42, '1329', 'ALTHEA', 'MONTE VISTA HOMES', ['12', '13', '14']),
  job(43, '1323', 'DE ANZA', 'MONTE VISTA HOMES', ['1', '2', '3']),
  job(4, '1326', 'HERITAGE WALK', 'OLSON URBAN HOUSING LP', ['27', '28', '29']),
  job(7, '1317', 'DESCANSO WALK', 'OLSON URBAN HOUSING LP', ['19', '20']),
  job(34, '1290', 'HAVEN', 'TRUMARK HOMES INC', ['51']),
  job(40, '1295', 'INDIGO', 'MELIA HOMES INC', ['16', '17']),
  job(39, '1274', 'THE HEIGHTS', 'RC HOMES', ['66', '67', '68']),
  job(14, '1301', 'HARMONY', 'TRI POINTE HOMES', ['7']),
  job(44, '1265', 'PICKWICK LANE', 'PULTE HOMES', ['45']),
  job(22, '1247', 'RANCHO MADRINA', 'KB HOMES INLAND EMPIRE', ['9', '10']),
  job(24, '1289', 'LADERA', 'KB HOMES INLAND EMPIRE', ['150']),
  job(45, '1271', 'ASTAIRE', 'KB HOMES LOS ANGELES', ['26']),
  job(38, '1310', 'SKY', 'BROOKFIELD RESIDENTIAL SO CAL', ['1']),
  { ...job(17, '1315', 'TIERRA WALK', 'OLSON URBAN HOUSING LP'), isActive: false },
]

const po = (fields) => ({ builder: '', project: '', community: '', description: '', lines: [], ...fields })
const match = (orders, fileName = 'scan.pdf', history = []) => matchPoJob({ orders: [orders].flat(), fileName }, jobs, history)

test('words are compared without punctuation; a name can be split differently on each side', () => {
  assert.deepEqual(wordsOf("Smith's Landing, L.P."), ['SMITHS', 'LANDING', 'L', 'P'])
  assert.equal(namesIt('39277 - Riverside - DeAnza', 'DE ANZA'), true)
  assert.equal(namesIt('DE ANZA B1 WATER HEATER DOOR', 'DeAnza'), true)
  assert.equal(namesIt('HARMONY AT CH HEIGHTS', 'THE HEIGHTS'), false)
  assert.equal(namesIt('Skyline Ranch', 'SKY'), false)
})

test('builders are the same when they share a word that tells builders apart', () => {
  assert.equal(sameBuilder('KB Home - Los Angeles-Ventura', 'KB HOMES INLAND EMPIRE'), true)
  assert.equal(sameBuilder('TRUMARK ASSURANCE INC', 'TRUMARK HOMES INC'), true)
  assert.equal(sameBuilder('RC Homes - RC Homes Division', 'PULTE HOMES'), false)
  assert.equal(sameBuilder('DelCon, Inc.', 'MELIA HOMES INC'), false)
})

test('the community printed on the PO is taken without asking', () => {
  const althea = match(po({ builder: 'ADC Rialto LLC', project: '20685 - Rialto - Althea JV', lines: [{ lots: ['012'] }] }))
  assert.deepEqual([althea.jobId, althea.confidence], [42, 'high'])
  assert.equal(althea.reason, '"ALTHEA" is printed on the PO')

  const deAnza = match(po({ builder: 'MV20296LLC', project: '39277 - Riverside - DeAnza' }))
  assert.deepEqual([deAnza.jobId, deAnza.confidence], [43, 'high'])

  const pickwick = match(po({ project: 'Pickwick Lane', lines: [{ lots: ['45'] }] }))
  assert.deepEqual([pickwick.jobId, pickwick.confidence], [44, 'high'])

  const harmony = match(po({ builder: 'Tri Pointe Homes (PD)', project: 'HARMONY AT CH HEIGHTS' }))
  assert.deepEqual([harmony.jobId, harmony.confidence], [14, 'high'])

  const astaire = match(po({ builder: 'KB Home', project: 'Astaire at Starlite' }))
  assert.deepEqual([astaire.jobId, astaire.confidence], [45, 'high'])
})

test('the file name and the builder together are enough when the PO uses another name', () => {
  const heritage = match(
    po({ builder: 'Olson Urban Housing, L.P.', project: 'Glendora 3 - FILM 46019500', lines: [{ lots: ['27'] }] }),
    'HERITAGE WALK MODELS L27.pdf',
  )
  assert.deepEqual([heritage.jobId, heritage.confidence], [4, 'high'])
  assert.equal(heritage.reason, 'the file name says HERITAGE WALK')

  const heights = match(po({ builder: 'RC Homes', project: 'GDCI-RCH San Pedro' }), 'THE HEIGHTS PHASE 1 LOT 66.pdf')
  assert.deepEqual([heights.jobId, heights.confidence], [39, 'high'])
})

test('one sign that is not enough is offered to confirm, not taken', () => {
  // The file name alone (the builder on the PO is the general contractor, not the builder of the Job).
  const indigo = match(po({ builder: 'DelCon, Inc.', project: 'HAWTHORNEM 2025, LLC' }), 'INDIGO P2-4 PART 1.pdf')
  assert.deepEqual([indigo.jobId, indigo.confidence], [40, 'medium'])

  // A short one-word name needs more than the file name and the builder.
  const haven = match(po({ builder: 'TRUMARK ASSURANCE INC', project: 'CANYON RANCH WARRANTY' }), 'HAVEN P3 L51.pdf')
  assert.deepEqual([haven.jobId, haven.confidence], [34, 'medium'])

  // Only the first word of the community, in the file name.
  const descanso = match(po({ builder: 'Olson Urban Housing, L.P.', project: 'Claremont 5 45940000' }), 'DESCANSO -MODEL CONVERSION.pdf')
  assert.deepEqual([descanso.jobId, descanso.confidence], [7, 'medium'])
  assert.equal(descanso.reason, 'the name is close to DESCANSO WALK')
})

test('a PO of a project already filed under a Job goes to that Job', () => {
  const history = [
    { jobId: 40, project: 'HAWTHORNEM 2025, LLC', community: '', builder: 'DelCon, Inc.' },
    { jobId: 34, project: 'Canyon Ranch Warranty', community: '', builder: 'TRUMARK ASSURANCE INC' },
  ]
  const indigo = match(po({ builder: 'DelCon, Inc.', project: 'HAWTHORNEM 2025, LLC' }), 'scan-0031.pdf', history)
  assert.deepEqual([indigo.jobId, indigo.confidence], [40, 'high'])
  assert.equal(indigo.reason, 'the last PO of "HAWTHORNEM 2025, LLC" was filed under this Job')

  // Haven is a short name: here it has the earlier PO and the builder.
  const haven = match(po({ builder: 'TRUMARK ASSURANCE INC', project: 'CANYON RANCH WARRANTY' }), 'scan-0032.pdf', history)
  assert.deepEqual([haven.jobId, haven.confidence], [34, 'high'])
})

test('nothing to go by: no Job, and the builder alone is never a suggestion', () => {
  const monet = match(po({ builder: 'KB Home Inland Empire', project: 'Monet at Contour' }), 'MONET -P19 LOT 162.pdf')
  assert.deepEqual([monet.jobId, monet.confidence, monet.suggestions], [null, 'none', []])

  const sanJuan = match(po({ builder: 'TRUMARK HOMES LLC - SOCAL', project: 'TRUMARK HOMES LLC - SOCAL' }), 'SAN JUAN DESIGN CENTER.pdf')
  assert.equal(sanJuan.confidence, 'none')
})

test('two Jobs that fit the same are not taken: the person chooses', () => {
  const both = match(po({ project: 'Ladera and Rancho Madrina repairs', builder: 'KB Home' }))
  assert.equal(both.confidence, 'medium')
  assert.deepEqual(both.suggestions.map((item) => item.jobId).sort(), [22, 24])
})

test('a Job that is not active is never matched', () => {
  assert.equal(match(po({ project: 'Tierra Walk', builder: 'Olson Urban Housing' })).confidence, 'none')
})

test('the Jobs to choose from: the suggested first, then the same builder, then the rest', () => {
  const orders = [po({ builder: 'Olson Urban Housing, L.P.', project: 'Claremont 5' })]
  const found = matchPoJob({ orders, fileName: 'DESCANSO -MODEL CONVERSION.pdf' }, jobs, [])
  const list = jobsToAssign({ orders }, jobs, found)
  assert.deepEqual(list.slice(0, 3).map((item) => [item.job.code, item.group]), [
    ['1317', 'Suggested'],
    ['1326', 'Same builder'],
    ['1247', 'Other Jobs'],
  ])
  assert.equal(list.some((item) => item.job.code === '1315'), false)
})
