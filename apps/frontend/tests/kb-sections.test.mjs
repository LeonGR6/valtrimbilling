import assert from 'node:assert/strict'
import test from 'node:test'

import { buildingsOf, inScope, knownScope, sectionDifference, sectionLots, withPhases } from '../src/features/kb-orders/services/kbSections.js'

const lot = (lotKey, more = {}) => ({
  division: '3020', communityId: '1', community: 'Sample Oaks - 177', jobId: 9, jobCode: '900', jobCommunity: 'SAMPLE OAKS',
  lotKey, phaseId: 71, phase: '7', status: 'MATCHES', difference: 0, ...more,
})
const buildings = buildingsOf([{ sequenceSheet: { phases: [{ id: 71, building: '11' }, { id: 72, building: '12' }, { id: 100, building: '' }] } }, {}])
const lots = [
  lot('40', { phaseId: null, phase: null, status: 'NO_LOT' }), lot('30', { phaseId: 100, phase: '10' }), lot('22', { phaseId: 72 }), lot('21'), lot('3', { jobId: 8, jobCode: '88', phaseId: 5, phase: 'MODELS' }),
  lot('50', { phaseId: null, phase: null, status: 'SEVERAL_LOTS' }), lot('23'),
]

test('the Lots go by Job and Phase, one section for each Building, and what Valtrim lacks at the end', () => {
  const sections = sectionLots(lots, buildings)
  assert.deepEqual(sections.map(({ jobCode, phases }) => [jobCode, phases.map(({ label, lots: some }) => [label, some.map(({ lotKey }) => lotKey)])]), [
    ['88', [['Phase MODELS', ['3']]]],
    ['900', [['Phase 7 · Building 11', ['21', '23']], ['Phase 7 · Building 12', ['22']], ['Phase 10', ['30']], ['Without a Phase', ['50']], ['Not in Valtrim', ['40']]]],
  ])
  assert.deepEqual(sections[1].lots.map(({ lotKey }) => lotKey), ['21', '23', '22', '30', '50', '40'], 'the next Lot is the one below')
})

test('a Job and a Phase are chosen, and an old link is not obeyed', () => {
  const sections = sectionLots(lots, buildings)
  const keys = (scope) => inScope(lots, knownScope(sections, scope)).map(({ lotKey }) => lotKey)
  assert.deepEqual(keys({ job: '9', phase: '71' }), ['21', '23'])
  assert.deepEqual(keys({ job: '9', phase: 'NO_LOT' }), ['40'])
  assert.deepEqual(keys({ job: '8', phase: '71' }), ['3'], 'the Phase of another Job')
  assert.equal(keys({ job: '777', phase: '71' }).length, lots.length)
})

test('a house takes the Phase of the same Lot in the comparison', () => {
  const house = (lotKey) => ({ division: '3020', communityId: '1', lotKey })
  assert.deepEqual(withPhases([house('22'), house('99')], lots).map(({ phaseId, phase }) => [phaseId, phase]), [[72, '7'], [null, null]])
})

test('the rounding of KB Home is no difference', () => {
  assert.deepEqual(sectionDifference([{ difference: -13 }, { difference: 0.6 }, { difference: null }, { difference: 5.25 }]), { count: 2, total: -7.75 })
})
