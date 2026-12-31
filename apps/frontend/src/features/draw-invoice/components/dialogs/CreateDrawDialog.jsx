import { lazy, Suspense, useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Backdrop,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import LayersRoundedIcon from '@mui/icons-material/LayersRounded'
import {
  getJobBuilderId,
  jobPlanPricingPath,
} from '../../../jobs/utils/jobRoutes.js'
import { formatPhaseBuilding } from '../../../sequence-sheets/utils/phaseBuildingCodes.js'
import { plural } from '../../../../utils/plural.js'
import {
  buildBilledHardwareCharges,
  buildBilledUtilityCharges,
  buildOptionChargeContext,
  buildUsedDrawSelections,
  drawSelectionKey,
  hardwareChargeKey,
  hardwareSelectionKey,
  optionBillingIdentity,
  optionSelectionKey,
  summarizeDrawPackage,
  utilityChargeKey,
} from '../../utils/drawPackages.js'
import { canUseJobNotes } from '../../services/jobNotesRecord.js'
import { NEW_PACKAGE_NOTE_MAX_LENGTH, newPackageNoteHelp } from '../../services/packageNotesRecord.js'
import { optionsPackageAmounts } from '../../utils/optionsPackage.js'
import { planCreatedPackages, planPackageSplit } from '../../utils/packageSplit.js'
import { priceChangeIssue, priceChangeRows, priceChangeTotals } from '../../utils/priceChanges.js'
import { usePendingPriceDifferences } from '../../hooks/usePendingPriceDifferences.js'
import JobNotesPanel from './JobNotesPanel.jsx'
import PackageChargesPreview from '../../../change-orders/components/PackageChargesPreview.jsx'
import PackageLotChangeOrdersNotice from '../../../change-orders/components/PackageLotChangeOrdersNotice.jsx'
import { stagePackageChangeOrderSelection } from '../../../change-orders/services/changeOrderRepository.js'
import { usePackageCharges, usePackageLotChangeOrders } from '../../../change-orders/hooks/useChangeOrderData.js'
import { chargeTicked, chosenCandidatePayload, packageLotIds } from '../../../change-orders/utils/packageCharges.js'
import PackageSplitNotice from './PackageSplitNotice.jsx'
import HyphenPackageNotice from '../shared/HyphenPackageNotice.jsx'
import KbPackageNotice from '../shared/KbPackageNotice.jsx'
import { useHyphenDrawOrders } from '../../hooks/useHyphenDrawOrders.js'
import { useKbPackageOrders } from '../../hooks/useKbPackageOrders.js'
import { compareWithHyphen, newPackageLines, suggestedDifference } from '../../utils/hyphenPackageCheck.js'
import { compareWithKb } from '../../utils/kbPackageCheck.js'
import {
  buildDrawWorksheet,
  getHardwareBillingMode,
  getUtilityBillingMode,
  getUtilityEvents,
} from '../../utils/drawWorksheet.js'
import {
  formatCurrency,
  formatLongDate,
  readinessLabel,
} from '../../utils/drawInvoiceFormatters.js'
import {
  buildAvailableSeparateHardwareSelections,
  buildCalendarDrawSuggestion,
  buildDrawCalendarHeadings,
  buildPhaseEventFirstDates,
  findLotEventDate,
  localDateKey,
} from '../../utils/calendarDrawSuggestions.js'
import {
  hardwareChargeKeyOfCell,
  hardwareChargesAfterCellChange,
} from '../../utils/packageHardwareLink.js'
import {
  excludedOptionsAfterBulkChoice,
  excludedOptionsAfterCellChange,
} from '../../utils/packageOptionLink.js'
import { formatLag } from '../../../builder-draw-schedules/utils/drawLag.js'
import {
  initialShownPhaseIds,
  isMultiPhasePackage,
  packagePhaseLabels,
  phaseBillingProgress,
  sortPhasesForPicking,
} from '../../utils/packagePhaseScope.js'
import { useAuth } from '../../../auth/context/useAuth.js'
import { DRAW_INVOICE_ROLES, canOpenPage, canWork } from '../../../auth/authorization/roleAccess.js'
import { usePurchaseOrderBacking } from '../../../purchase-orders/hooks/usePurchaseOrders.js'
import { usePreliminaryNoticeGate } from '../../hooks/usePreliminaryNoticeGate.js'
import DrawSelectionGrid from './DrawSelectionGrid.jsx'
import CreatePackageHardwareTable from './CreatePackageHardwareTable.jsx'
import CreatePackagePriceChangesTable from './CreatePackagePriceChangesTable.jsx'
import CreatePackageTotals from './CreatePackageTotals.jsx'
import CreatePackageUtilityTable from './CreatePackageUtilityTable.jsx'
import SelectableOptionsTable from './SelectableOptionsTable.jsx'

const PreliminaryNoticeEditorDialog = lazy(
  () => import('../documents/PreliminaryNoticeEditorDialog.jsx'),
)

// The roles that can save a Job's documents, the notice included.
const NOTICE_ROLES = DRAW_INVOICE_ROLES

const cellKey = ({ phaseId, lotId, drawIndex }) => `${phaseId}:${lotId}:${drawIndex}`

function resolveSchedule(job, jobBillingSetupVersions, schedules) {
  return jobBillingSetupVersions.find(
    (candidate) => String(candidate.id) === String(job?.billingSetupVersionId),
  ) ?? schedules.find(
    (candidate) => String(candidate.builderId) === String(getJobBuilderId(job)),
  )
}

function phaseLotCounts(phase) {
  const lots = phase.lots ?? []
  const utility = lots.filter((row) => row.isUtilityBuilding).length
  return { lots: lots.length - utility, utility }
}

export default function CreateDrawDialog({
  jobs = [],
  schedules = [],
  jobBillingSetupVersions = [],
  packages = [],
  productionActivities = [],
  productionActivitiesLoading,
  productionActivitiesError,
  initialJobId,
  initialPhaseId,
  // The cells to start with ([{ phaseId, lotId, drawIndex }]) instead of the ones the Calendar suggests.
  initialSelections = null,
  onClose,
  onCreate,
  // Creates several Packages one after the other: a selection that has to be divided, and the
  // Options that are billed on a Package of their own.
  onCreateMany,
}) {
  // Nothing is preselected when the dialog opens from "Create Package": the
  // user picks the Job and every Phase / Building the Package should cover.
  // A Package Suggestion opens it with the Job and its suggested Phases chosen.
  const initialJob = initialJobId == null
    ? null
    : jobs.find((candidate) => String(candidate.id) === String(initialJobId))
  const [selectedJobId, setSelectedJobId] = useState(
    initialJob == null ? '' : String(initialJob.id),
  )
  const [shownPhaseIds, setShownPhaseIds] = useState(() => (initialSelections
    ? [...new Set(initialSelections.map(({ phaseId }) => String(phaseId)))]
    : initialShownPhaseIds({
        job: initialJob,
        initialPhaseId,
        schedule: resolveSchedule(initialJob, jobBillingSetupVersions, schedules),
        productionActivities,
        packages,
        asOfDate: localDateKey(),
      })))
  const [selectionOverrides, setSelectedSelections] = useState(initialSelections)
  const [hardwareSelectionKeys, setHardwareSelectionKeys] = useState([])
  const [splitHardwareSelectionKeys, setSplitHardwareSelectionKeys] = useState(null)
  const [fullUtilityRowIds, setFullUtilityRowIds] = useState([])
  // Utility shares by Calendar event: unchecked although suggested, and checked by hand.
  const [excludedUtilityChargeKeys, setExcludedUtilityChargeKeys] = useState([])
  const [includedUtilityChargeKeys, setIncludedUtilityChargeKeys] = useState([])
  const [excludedOptionKeys, setExcludedOptionKeys] = useState([])
  // Options no Draw of the Package carries are only billed when they are chosen.
  const [ownOptionKeys, setOwnOptionKeys] = useState([])
  // The pending price differences of earlier Packages that this one collects. None until chosen.
  const [priceChangeIds, setPriceChangeIds] = useState([])
  // The Extra / CO Lots the person ticked or unticked by hand (lot id -> charged); the rest follow the suggestion.
  const [chargeDecisions, setChargeDecisions] = useState(() => new Map())
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState(null)
  const [notes, setNotes] = useState('')
  const [asOfDate] = useState(() => localDateKey())
  const [noticeEditorOpen, setNoticeEditorOpen] = useState(false)
  const [completedOpen, setCompletedOpen] = useState(false)
  const { profile } = useAuth()

  const job = jobs.find((candidate) => String(candidate.id) === selectedJobId)
  const purchaseOrderBacking = usePurchaseOrderBacking(job?.id ?? null)
  const pendingPriceDifferences = usePendingPriceDifferences(job?.id ?? null)
  const phases = sortPhasesForPicking(job?.sequenceSheet?.phases ?? [])
  const shownPhaseIdSet = new Set(shownPhaseIds)
  const shownPhases = phases.filter(
    (candidate) => shownPhaseIdSet.has(String(candidate.id)),
  )
  const hasScope = Boolean(job && shownPhases.length > 0)
  const schedule = resolveSchedule(job, jobBillingSetupVersions, schedules)
  const usedSelections = useMemo(
    () => buildUsedDrawSelections(packages),
    [packages],
  )
  const billedHardwareCharges = buildBilledHardwareCharges(packages, job?.id)
  const billedUtilityCharges = buildBilledUtilityCharges(packages, job?.id)
  const optionChargeContext = buildOptionChargeContext(
    packages,
    job?.id,
    schedule?.optionsBillingDrawIndex ?? null,
  )
  const billedOptionIdentities = new Set(
    optionChargeContext.billedOptionEntries.map(({ identity }) => identity),
  )
  // Phases whose every cell and charge is already in a Package go to their own
  // collapsed section, so the ones that still have something to bill come first.
  const progressByPhaseId = new Map(phases.map((candidate) => [
    String(candidate.id),
    phaseBillingProgress({
      job,
      phase: candidate,
      schedule,
      usedSelections,
      billedUtilityCharges,
      billedHardwareCharges,
      billedOptionIdentities,
    }),
  ]))
  // A Phase already added to the Package stays among the chips so it can be removed.
  const isCollapsedAsComplete = (candidate) => (
    progressByPhaseId.get(String(candidate.id)).isComplete
    && !shownPhaseIdSet.has(String(candidate.id))
  )
  const openPhases = phases.filter((candidate) => !isCollapsedAsComplete(candidate))
  const completedPhases = phases.filter(isCollapsedAsComplete)
  const calendarSuggestion = buildCalendarDrawSuggestion({
    activities: productionActivities,
    job,
    schedule,
    packages,
    asOfDate,
  })
  // Suggestions only count for the Phases that are on screen.
  const suggestedSelections = calendarSuggestion.suggestedSelections.filter(
    ({ phaseId }) => shownPhaseIdSet.has(String(phaseId)),
  )
  const selectedSelections = selectionOverrides ?? suggestedSelections
  const calendarReadySelectionKeys = new Set(
    calendarSuggestion.eligibleSelections.map(cellKey),
  )
  const suggestedSelectionKeys = new Set(
    calendarSuggestion.suggestedSelections.map(cellKey),
  )
  const selectedSelectionKeys = new Set(selectedSelections.map(cellKey))
  const utilityBillingMode = getUtilityBillingMode(schedule)
  const hardwareBillingMode = getHardwareBillingMode(schedule)

  // Everything one Phase / Building section needs: its own worksheet, its
  // selected Lot cells and the Utility charges that follow from them.
  const buildPhaseModel = (candidate) => {
    const sheet = buildDrawWorksheet(job, candidate, schedule)
    const lotRows = sheet.rows.filter((row) => !row.isUtilityBuilding)
    const utilityRows = sheet.rows.filter((row) => row.isUtilityBuilding)
    const lotRowIds = new Set(lotRows.map((row) => String(row.id)))
    const lotSelected = selectedSelections.filter(
      (selection) => lotRowIds.has(String(selection.lotId)),
    )
    const selectedLotDrawIndexes = [...new Set(
      lotSelected.map(({ drawIndex }) => Number(drawIndex)),
    )].sort((left, right) => left - right)
    const anchorDrawIndex = selectedLotDrawIndexes[0] ?? null
    const fullUtilitySelections = utilityBillingMode === 'FULL'
      && anchorDrawIndex !== null
      ? utilityRows.flatMap((row) => (
          fullUtilityRowIds.includes(String(row.id))
          && !billedUtilityCharges.has(utilityChargeKey(row.id, 'FULL'))
            ? [{ phaseId: candidate.id, lotId: row.id, drawIndex: anchorDrawIndex }]
            : []
        ))
      : []
    return {
      phase: candidate,
      worksheet: sheet,
      lotRows,
      utilityRows,
      lotWorksheet: { ...sheet, rows: lotRows },
      utilityWorksheet: { ...sheet, rows: utilityRows },
      lotSelected,
      selectedLotDrawIndexes,
      anchorDrawIndex,
      // An older setup charges the whole Utility row on a Lot's Draw; by Calendar event it is
      // chosen apart (`utilityEventSelections`).
      utilitySelections: utilityBillingMode === 'BY_EVENT' ? [] : fullUtilitySelections,
      headings: buildDrawCalendarHeadings({
        activities: productionActivities,
        job,
        phase: candidate,
        schedule,
      }),
    }
  }
  const phaseModels = shownPhases.map(buildPhaseModel)
  // The date the Calendar gave an event for a lot, whichever Phase shown holds it.
  const allHeadings = phaseModels.flatMap((model) => model.headings)
  const eventDateFor = (lotId, eventType) => findLotEventDate(allHeadings, lotId, eventType)
  // Selected cells of a Draw billed some time after its event, before that time
  // has passed. They can still be packaged: the Calendar only suggests them later.
  const todayKey = localDateKey()
  const lagNotices = [...phaseModels.reduce((notices, model) => {
    for (const drawIndex of new Set(model.lotSelected.map((selection) => selection.drawIndex))) {
      const heading = model.headings[drawIndex]
      const availableFrom = heading?.availableDates?.[0]
      if (!heading?.lag || !availableFrom || availableFrom <= todayKey) continue
      const known = notices.get(drawIndex)
      if (!known || availableFrom < known.availableFrom) {
        notices.set(drawIndex, { drawIndex, lag: heading.lag, eventType: heading.eventType, availableFrom })
      }
    }
    return notices
  }, new Map()).values()].sort((left, right) => left.drawIndex - right.drawIndex)
  const utilitySelections = phaseModels.flatMap((model) => model.utilitySelections)

  const suggestedSplitHardwareSelections = hardwareBillingMode === 'BY_EVENT'
    ? calendarSuggestion.suggestedHardwareSelections.filter(
        ({ phaseId, lotId, eventType }) => (
          shownPhaseIdSet.has(String(phaseId))
          && !billedHardwareCharges.has(
            hardwareChargeKey(lotId, 'BY_EVENT', eventType),
          )
        ),
      )
    : []
  const suggestedSplitHardwareChargeKeys = new Set(
    suggestedSplitHardwareSelections.map(({ lotId, eventType }) => (
      hardwareChargeKey(lotId, 'BY_EVENT', eventType)
    )),
  )
  const selectedSplitHardwareChargeKeys = new Set(
    splitHardwareSelectionKeys ?? suggestedSplitHardwareChargeKeys,
  )
  // The Hardware portions whose Lot Draw is selected.
  const drawHardwareChargeKeys = new Set(
    selectedSelections.map((cell) => hardwareChargeKeyOfCell(schedule, cell)),
  )
  const splitHardwareSelections = hardwareBillingMode === 'BY_EVENT'
    ? buildAvailableSeparateHardwareSelections({ job, schedule })
        .filter(({ phaseId }) => shownPhaseIdSet.has(String(phaseId)))
        .map((selection) => {
          const chargeKey = hardwareChargeKey(
            selection.lotId,
            'BY_EVENT',
            selection.eventType,
          )
          return {
            ...selection,
            isCalendarSuggested: suggestedSplitHardwareChargeKeys.has(chargeKey),
            isDrawSelected: drawHardwareChargeKeys.has(chargeKey),
            chargeHardware: selectedSplitHardwareChargeKeys.has(chargeKey)
              && !billedHardwareCharges.has(chargeKey),
          }
        })
    : []
  // A Utility row's share of an event is suggested once anything of its Phase with that event is
  // chosen (a Lot's Draw or a Separate Hardware portion), or when the Calendar has the event on a
  // Lot of the Phase. It can still be checked or unchecked on its own.
  const utilityEvents = getUtilityEvents(schedule)
  const calendarUtilityKeys = new Set(
    (calendarSuggestion.suggestedUtilitySelections ?? []).map(({ lotId, eventType }) => (
      utilityChargeKey(lotId, 'BY_EVENT', eventType)
    )),
  )
  const phaseEventFirstDates = buildPhaseEventFirstDates({ activities: productionActivities, job })
  const utilityEventCandidates = utilityBillingMode === 'BY_EVENT'
    ? phaseModels.flatMap((model) => {
        const phaseId = String(model.phase.id)
        const relatedEvents = new Set([
          ...model.lotSelected.map(({ drawIndex }) => schedule?.draws?.[drawIndex]?.eventType),
          ...splitHardwareSelections
            .filter((hardware) => hardware.chargeHardware && String(hardware.phaseId) === phaseId)
            .map((hardware) => hardware.eventType),
        ])
        return model.utilityRows.flatMap((row) => utilityEvents.map((eventType) => {
          const chargeKey = utilityChargeKey(row.id, 'BY_EVENT', eventType)
          const billed = billedUtilityCharges.has(chargeKey)
          const isRelated = relatedEvents.has(eventType)
          const isCalendarSuggested = calendarUtilityKeys.has(chargeKey)
          return {
            phaseId: model.phase.id,
            lotId: row.id,
            eventType,
            chargeKey,
            eventDate: phaseEventFirstDates.get(`${model.phase.id}:${eventType}`) ?? null,
            isRelated,
            isCalendarSuggested,
            checked: !billed && (
              includedUtilityChargeKeys.includes(chargeKey)
              || ((isRelated || isCalendarSuggested) && !excludedUtilityChargeKeys.includes(chargeKey))
            ),
          }
        }))
      })
    : []
  const utilityEventSelections = utilityEventCandidates
    .filter((candidate) => candidate.checked)
    .map(({ phaseId, lotId, eventType }) => ({ phaseId, lotId, eventType }))
  const effectiveHardwareSelectionKeys = hardwareBillingMode === 'BY_EVENT'
    ? []
    : hardwareSelectionKeys
  const packageSelections = [...selectedSelections, ...utilitySelections]
  const selectedDrawIndexes = [...new Set(
    packageSelections.map(({ drawIndex }) => drawIndex),
  )].sort((left, right) => left - right)

  const selectionIsUsed = (phaseId, lotId, drawIndex) =>
    usedSelections.has(drawSelectionKey(job?.id, phaseId, lotId, drawIndex))

  const selectionIsSelected = (phaseId, lotId, drawIndex) =>
    selectedSelectionKeys.has(`${phaseId}:${lotId}:${drawIndex}`)

  const optionKeysOfLot = (phaseId, lotId) => {
    const row = phaseModels
      .find((model) => String(model.phase.id) === String(phaseId))
      ?.worksheet.rows.find((candidate) => String(candidate.id) === String(lotId))

    return (row?.selectedOptions ?? []).map(
      (option) => optionSelectionKey(phaseId, lotId, option.id, option.unitNo),
    )
  }

  // A Lot that reaches the Options billing Draw has its Options selected, and one
  // that no longer reaches it has them cleared. Each Option can still be changed on its own.
  const followOptions = (previousCells, nextCells) => {
    setExcludedOptionKeys((current) => excludedOptionsAfterCellChange({
      schedule,
      excludedKeys: current,
      previousCells,
      nextCells,
      optionKeysOfLot,
    }))
  }

  const pruneHardwareSelections = (selections) => {
    const availableKeys = new Set(selections.map(
      ({ phaseId, lotId, drawIndex }) => (
        hardwareSelectionKey(phaseId, lotId, drawIndex)
      ),
    ))
    setHardwareSelectionKeys((current) => current.filter(
      (key) => availableKeys.has(key),
    ))
  }

  // Selecting a Lot's Draw selects the Hardware portion of its event, and clearing
  // the Draw clears the portion. The portion can still be changed on its own.
  const followHardware = (previousCells, nextCells) => {
    if (hardwareBillingMode !== 'BY_EVENT') return

    setSplitHardwareSelectionKeys((current) => hardwareChargesAfterCellChange({
      schedule,
      chargeKeys: current ?? suggestedSplitHardwareChargeKeys,
      previousCells,
      nextCells,
      billedChargeKeys: billedHardwareCharges,
    }))
  }

  const resetPackageChoices = () => {
    setSelectedSelections(null)
    setHardwareSelectionKeys([])
    setSplitHardwareSelectionKeys(null)
    setFullUtilityRowIds([])
    setExcludedUtilityChargeKeys([])
    setIncludedUtilityChargeKeys([])
    setExcludedOptionKeys([])
  }

  const handleJobChange = (event) => {
    setSelectedJobId(event.target.value)
    setShownPhaseIds([])
    resetPackageChoices()
  }

  // Adding Phases brings the Calendar's suggested cells for them along.
  const addPhases = (phaseIds) => {
    const ids = phaseIds.map(String).filter((id) => !shownPhaseIdSet.has(id))
    if (ids.length === 0) return

    setShownPhaseIds((current) => [...current, ...ids])
    if (selectionOverrides !== null) {
      const known = new Set(selectionOverrides.map(cellKey))
      const nextSelections = [
        ...selectionOverrides,
        ...calendarSuggestion.suggestedSelections.filter(
          (selection) => ids.includes(String(selection.phaseId))
            && !known.has(cellKey(selection)),
        ),
      ]
      followHardware(selectionOverrides, nextSelections)
      followOptions(selectionOverrides, nextSelections)
      setSelectedSelections(nextSelections)
    }
  }

  // Removing a Phase also removes the cells and charges it contributed.
  const removePhase = (candidate) => {
    const id = String(candidate.id)
    const lotIds = new Set((candidate.lots ?? []).map((lot) => String(lot.id)))
    const nextSelections = selectedSelections.filter(
      (selection) => String(selection.phaseId) !== id,
    )

    setShownPhaseIds((current) => current.filter((value) => value !== id))
    setSelectedSelections(nextSelections)
    setSplitHardwareSelectionKeys((current) => current === null
      ? null
      : current.filter((key) => !lotIds.has(key.split(':')[0])))
    setExcludedOptionKeys((current) => current.filter((key) => !key.startsWith(`${id}:`)))
    setIncludedUtilityChargeKeys((current) => current.filter((key) => !lotIds.has(key.split(':')[0])))
    setExcludedUtilityChargeKeys((current) => current.filter((key) => !lotIds.has(key.split(':')[0])))
    pruneHardwareSelections(nextSelections)
  }

  const toggleSelection = (candidate, lotId, drawIndex) => {
    if (selectionIsUsed(candidate.id, lotId, drawIndex)) return

    const key = `${candidate.id}:${lotId}:${drawIndex}`
    const nextSelections = selectedSelections.some(
      (selection) => cellKey(selection) === key,
    )
      ? selectedSelections.filter((selection) => cellKey(selection) !== key)
      : [...selectedSelections, { phaseId: candidate.id, lotId, drawIndex }]

    followOptions(selectedSelections, nextSelections)
    pruneHardwareSelections(nextSelections)
    followHardware(selectedSelections, nextSelections)
    setSelectedSelections(nextSelections)
  }

  const toggleFullUtilityCharge = (lotId) => {
    const key = String(lotId)
    if (billedUtilityCharges.has(utilityChargeKey(lotId, 'FULL'))) return
    setFullUtilityRowIds((current) => current.includes(key)
      ? current.filter((rowId) => rowId !== key)
      : [...current, key])
  }

  const toggleSplitUtilityCharge = (lotId, eventType) => {
    const key = utilityChargeKey(lotId, 'BY_EVENT', eventType)
    if (billedUtilityCharges.has(key)) return
    const checked = utilityEventCandidates.some(
      (candidate) => candidate.chargeKey === key && candidate.checked,
    )
    setExcludedUtilityChargeKeys((current) => checked
      ? [...current.filter((chargeKey) => chargeKey !== key), key]
      : current.filter((chargeKey) => chargeKey !== key))
    setIncludedUtilityChargeKeys((current) => checked
      ? current.filter((chargeKey) => chargeKey !== key)
      : [...current.filter((chargeKey) => chargeKey !== key), key])
  }

  const toggleSelectionGroup = (available) => {
    const availableKeys = new Set(available.map(cellKey))
    const allSelected = available.length > 0 && available.every(
      (selection) => selectedSelectionKeys.has(cellKey(selection)),
    )
    const nextSelections = allSelected
      ? selectedSelections.filter(
        (selection) => !availableKeys.has(cellKey(selection)),
      )
      : [
          ...selectedSelections,
          ...available.filter(
            (selection) => !selectedSelectionKeys.has(cellKey(selection)),
          ),
        ]

    followOptions(selectedSelections, nextSelections)
    pruneHardwareSelections(nextSelections)
    followHardware(selectedSelections, nextSelections)
    setSelectedSelections(nextSelections)
  }

  const toggleHardwareSelection = (hardware) => {
    const chargeKey = hardwareChargeKey(
      hardware.lotId,
      hardwareBillingMode,
      hardware.hardwareEventType ?? hardware.eventType,
    )
    if (billedHardwareCharges.has(chargeKey)) return

    if (hardwareBillingMode === 'BY_EVENT') {
      setSplitHardwareSelectionKeys((current) => {
        const next = new Set(current ?? suggestedSplitHardwareChargeKeys)
        if (next.has(chargeKey)) {
          next.delete(chargeKey)
        } else {
          next.add(chargeKey)
        }
        return [...next]
      })
      return
    }

    setHardwareSelectionKeys((current) => {
      if (current.includes(hardware.selectionKey)) {
        return current.filter((key) => key !== hardware.selectionKey)
      }

      const lotPrefix = `${hardware.phaseId}:${hardware.lotId}:`
      return [
        ...current.filter((key) => !key.startsWith(lotPrefix)),
        hardware.selectionKey,
      ]
    })
  }

  const toggleLotSelections = (model, lotId) => {
    toggleSelectionGroup(
      model.worksheet.draws
        .map((_, drawIndex) => ({ phaseId: model.phase.id, lotId, drawIndex }))
        .filter(({ drawIndex }) => !selectionIsUsed(model.phase.id, lotId, drawIndex)),
    )
  }

  const toggleDrawSelections = (model, drawIndex) => {
    toggleSelectionGroup(
      model.lotRows
        .map((row) => ({ phaseId: model.phase.id, lotId: row.id, drawIndex }))
        .filter(({ lotId }) => !selectionIsUsed(model.phase.id, lotId, drawIndex)),
    )
  }

  const draftRecord = {
    lotIds: packageSelections.map(({ lotId }) => lotId),
    drawIndexes: selectedDrawIndexes,
    optionsBillingDrawIndex: schedule?.optionsBillingDrawIndex ?? null,
    selections: packageSelections,
    hardwareSelections: splitHardwareSelections,
    hardwareSelectionKeys: effectiveHardwareSelectionKeys,
    utilityEventSelections,
    excludedOptionKeys,
    ...optionChargeContext,
  }
  const summary = summarizeDrawPackage(draftRecord, job, phases, schedule)
  const packagePhaseLabelList = packagePhaseLabels(summary.phaseSummaries)
  const isMultiPhase = isMultiPhasePackage(summary.phaseCount)
  // Options of a Lot whose Draws are already billed. They ride on a Draw of this Package at or after
  // the Options billing Draw; until one is selected they can be billed on a Package of their own.
  const waitingOptionRows = summary.optionsAreDue || schedule?.optionsBillingDrawIndex == null
    ? []
    : summary.availableOptionRows.filter((option) => !option.isBilled)
  const ownOptionKeySet = new Set(ownOptionKeys)
  const ownOptionRows = waitingOptionRows.filter((option) => ownOptionKeySet.has(option.id))
  const ownOptionsSummary = {
    ...summary,
    availableOptionRows: waitingOptionRows,
    selectedOptionRows: ownOptionRows,
    optionsTotal: optionsPackageAmounts(ownOptionRows, schedule).gross,
    billedOptionCount: 0,
  }

  // What the Package is made of, as it goes to the database.
  const createInput = {
    jobId: job?.id,
    selections: packageSelections,
    hardwareSelections: summary.hardwareRows
      .filter((row) => row.chargeHardware)
      .map(({ phaseId, lotId, drawIndex, hardwareEventType }) => ({
        phaseId,
        lotId,
        drawIndex,
        eventType: hardwareEventType,
      })),
    utilityEventSelections,
    // The Options that ride on a Draw of the Package: only when a cell at or after the Options Draw is
    // selected. The others are billed on a Package of their own, when they are chosen.
    optionSelections: summary.optionsAreDue
      ? summary.selectedOptionRows.map((option) => ({
          lotId: option.lotId,
          optionId: option.optionId,
          unitNo: option.unitNo,
        }))
      : [],
    optionsBillingDrawIndex: summary.optionsBillingDrawIndex,
    notes,
  }
  // A Builder with a single invoice per Phase (or Building) takes a Package for each Phase (or
  // Building) the selection touches. With a Final Release per Phase (or Building), a Phase that these
  // cells finish needs a Package of its own, apart from the Phases that still have something left,
  // so the Phase that finishes gets its Final Release. When the selection mixes them it is divided
  // here.
  const builderSchedule = job
    ? schedules.find((candidate) => String(candidate.builderId) === String(getJobBuilderId(job)))
    : null
  const splitPlan = planPackageSplit({
    job,
    schedule,
    builderSchedule,
    usedSelections,
    billedHardwareCharges,
    billedUtilityCharges,
    selections: packageSelections,
    hardwareCharges: createInput.hardwareSelections,
    utilityCharges: utilityEventSelections,
  })
  // The price changes of the Phases this Package bills; the ones checked are collected with it.
  const priceChangePhaseIds = new Set([
    ...packageSelections,
    ...createInput.hardwareSelections,
    ...utilityEventSelections,
  ].map(({ phaseId }) => String(phaseId)))
  const priceChangeOptions = priceChangeRows(pendingPriceDifferences, priceChangePhaseIds)
  const priceChangeIdSet = new Set(priceChangeIds)
  const chosenPriceChanges = priceChangeOptions.filter((row) => priceChangeIdSet.has(row.id))
  const chosenPriceChangeTotals = priceChangeTotals(chosenPriceChanges)
  const priceChangeProblem = priceChangeIssue(
    {
      gross: summary.grossAmount,
      retention: summary.retention,
      wrap: summary.wrapInsurance,
      net: summary.invoiceAmount,
    },
    chosenPriceChangeTotals,
  )
  const createdPackages = planCreatedPackages({
    job,
    schedule,
    splitPlan,
    input: createInput,
    ownOptions: ownOptionRows.map(({ lotId, optionId, unitNo }) => ({ lotId, optionId, unitNo })),
    priceDifferences: chosenPriceChanges,
  })
  const split = createdPackages.length > 1 ? { packages: createdPackages } : null
  // The Lots these Packages bill that a Plan with an approved Specific Plan Types Extra / CO charges; all
  // charged unless the person unticks them, except a Lot another Extra / CO already charges for the same
  // amount, which starts unticked.
  const billedLotIds = packageLotIds(createdPackages)
  const chargeCandidates = usePackageCharges(job?.id, billedLotIds)
  // The approved Extras / COs saved before the Sequence Sheet had a Lot this Package bills ("Lot 99"): only told.
  const lotChangeOrders = usePackageLotChangeOrders(job?.id, billedLotIds)
  // The builder's POs that Hyphen sent for the same Lots and Draws, or the orders of the KB Home portal.
  const comparesWithBuilder = canWork(profile?.roles, DRAW_INVOICE_ROLES)
  const hyphenOrders = useHyphenDrawOrders(job?.id, { enabled: comparesWithBuilder })
  const kbOrders = useKbPackageOrders(job?.id, { enabled: comparesWithBuilder })
  const billedLines = packageSelections.length > 0
    ? newPackageLines({ selections: packageSelections, summary, draws: schedule?.draws ?? [] })
    : null
  const hyphenCheck = billedLines ? compareWithHyphen(billedLines, hyphenOrders.orders, schedule?.draws) : null
  const kbCheck = billedLines ? compareWithKb(billedLines, kbOrders.orders) : null
  const chosenChargeIds = new Set(chargeCandidates.rows
    .filter((row) => chargeTicked(row, chargeDecisions.get(row.lotId)))
    .map((row) => row.lotId))
  const changeCharges = (next) => setChargeDecisions((current) => {
    const decisions = new Map(current)
    for (const row of chargeCandidates.rows) decisions.set(row.lotId, next.has(row.lotId))
    return decisions
  })
  const optionRowOf = new Map(summary.availableOptionRows.map((option) => [
    optionBillingIdentity(option.lotId, option.optionId, option.unitNo),
    option,
  ]))
  // What each Options Package would invoice, Option by Option as the database does.
  const optionsPackagePreviews = createdPackages
    .filter(({ kind }) => kind === 'OPTIONS')
    .map(({ group, input }) => ({
      label: group.label,
      count: input.optionSelections.length,
      amounts: optionsPackageAmounts(
        input.optionSelections.map(
          ({ lotId, optionId, unitNo }) => optionRowOf.get(optionBillingIdentity(lotId, optionId, unitNo)) ?? {},
        ),
        schedule,
      ),
    }))
  // The net of the Options billed on their own that the summary does not already count: the ones that
  // ride on a Draw are in the summary whichever Package they end up in.
  const ownOptionsNet = summary.optionsAreDue
    ? 0
    : optionsPackageAmounts(ownOptionRows, schedule).net
  const hasDrawContent = packageSelections.length > 0 || summary.hardwareIsDue
    || utilityEventSelections.length > 0

  const toggleOption = (option) => {
    setExcludedOptionKeys((current) => current.includes(option.id)
      ? current.filter((key) => key !== option.id)
      : [...current, option.id])
  }
  const togglePriceChange = (row) => {
    setPriceChangeIds((current) => current.includes(row.id)
      ? current.filter((id) => id !== row.id)
      : [...current, row.id])
  }
  const setPriceChangesIncluded = (rows, included) => {
    const ids = new Set(rows.map((row) => row.id))
    setPriceChangeIds((current) => included
      ? [...new Set([...current, ...ids])]
      : current.filter((id) => !ids.has(id)))
  }
  const toggleOwnOption = (option) => {
    setOwnOptionKeys((current) => current.includes(option.id)
      ? current.filter((key) => key !== option.id)
      : [...current, option.id])
  }
  const setOwnOptionsIncluded = (options, included) => {
    const ids = new Set(options.map((option) => option.id))
    setOwnOptionKeys((current) => included
      ? [...new Set([...current, ...ids])]
      : current.filter((key) => !ids.has(key)))
  }
  // The check of the "Include" column: every option of the table at once.
  const setOptionsIncluded = (options, included) => {
    setExcludedOptionKeys((current) => excludedOptionsAfterBulkChoice({
      excludedKeys: current,
      optionKeys: options.map((option) => option.id),
      included,
    }))
  }
  const selectedPhaseIds = new Set(
    [
      ...selectedSelections,
      ...splitHardwareSelections.filter((selection) => selection.chargeHardware),
      ...utilityEventSelections,
    ]
      .map(({ phaseId }) => String(phaseId)),
  )
  const selectedPhasesAreReady = phaseModels
    .filter((model) => selectedPhaseIds.has(String(model.phase.id)))
    .every((model) => model.worksheet.isReady)
  // A Package needs the Job's Preliminary Notice filled in.
  const noticeGate = usePreliminaryNoticeGate(job?.id)
  const canCreate =
    !noticeGate.blocked &&
    hasScope &&
    selectedPhasesAreReady &&
    (hasDrawContent || ownOptionRows.length > 0) &&
    summary.unpricedOptionCount === 0 &&
    !ownOptionRows.some((option) => option.issue === 'PRICE_MISSING') &&
    priceChangeProblem === null

  const hasLotRows = phaseModels.some((model) => model.lotRows.length > 0)
  const calendarIsReady = hasScope && hasLotRows && !productionActivitiesLoading
    && !productionActivitiesError
  const hiddenSuggestedPhaseIds = [...new Set([
    ...calendarSuggestion.suggestedSelections,
    ...calendarSuggestion.suggestedHardwareSelections,
    ...(calendarSuggestion.suggestedUtilitySelections ?? []),
  ].map(({ phaseId }) => String(phaseId)))].filter(
    (id) => !shownPhaseIdSet.has(id),
  )

  const handleSubmit = async () => {
    setSubmitting(true)
    setSubmitError(null)
    try {
      // The Extra / CO Lots ticked, saved for the Package that is about to exist.
      if (chargeCandidates.rows.length > 0) {
        await stagePackageChangeOrderSelection(
          job.id,
          chosenCandidatePayload(chargeCandidates.rows, chosenChargeIds, asOfDate),
        )
      }
      if (createdPackages.length === 1 && createdPackages[0].kind === 'DRAW') {
        await onCreate(createdPackages[0].input)
      } else {
        await onCreateMany(createdPackages.map(({ input }) => input))
      }
    } catch (error) {
      setSubmitError(error.message)
      setSubmitting(false)
    }
  }

  const renderPhaseChip = (candidate) => {
    const id = String(candidate.id)
    const shown = shownPhaseIdSet.has(id)
    const counts = phaseLotCounts(candidate)
    const cellCount = selectedSelections.filter(
      (selection) => String(selection.phaseId) === id,
    ).length
    // A Phase whose cells are all billed stays open only for Options added since.
    const progress = progressByPhaseId.get(id)
    const optionsLeft = progress.pendingOptions > 0 && progress.billedCells === progress.totalCells
      ? progress.pendingOptions
      : 0

    return (
      <Chip
        key={candidate.id}
        clickable
        color={shown ? 'primary' : 'default'}
        variant={shown ? 'filled' : 'outlined'}
        icon={shown ? <CheckRoundedIcon /> : <AddRoundedIcon />}
        onClick={() => (shown ? removePhase(candidate) : addPhases([candidate.id]))}
        title={shown
          ? 'Remove this Phase and its selected cells from the Package'
          : 'Add this Phase to the Package'}
        label={[
          formatPhaseBuilding(candidate.name, candidate.building),
          `${counts.lots} lots`,
          counts.utility > 0 ? `${counts.utility} Utility` : null,
          optionsLeft > 0 ? `${optionsLeft} ${optionsLeft === 1 ? 'option' : 'options'} to bill` : null,
          cellCount > 0 ? `${cellCount} ${cellCount === 1 ? 'cell' : 'cells'}` : null,
        ].filter(Boolean).join(' · ')}
      />
    )
  }

  return (
    <Dialog open fullScreen onClose={onClose}>
      <DialogTitle
        sx={{
          px: 3,
          py: 1.75,
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 2,
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Box sx={{ minWidth: 0 }}>
        <Stack
          direction="row"
          spacing={1.25}
          useFlexGap
          sx={{ alignItems: 'center', flexWrap: 'wrap' }}
        >
          <Typography variant="h6" component="div" sx={{ fontWeight: 800 }}>
            Create Draw Package
          </Typography>
          {isMultiPhase && !split && (
            <Chip
              size="small"
              color="warning"
              icon={<LayersRoundedIcon />}
              label={`Multi-phase · ${summary.phaseCount} Phases / Buildings`}
              sx={{ fontWeight: 750 }}
            />
          )}
        </Stack>
        <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
          A Draw Package creates one persisted package, its immutable calculated lines,
          and an invoice total snapshot.
        </Typography>
        </Box>
        <IconButton aria-label="Close" onClick={onClose} edge="end" sx={{ mt: -0.5 }}>
          <CloseRoundedIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent sx={{ px: { xs: 2, md: 3 }, py: '20px !important', bgcolor: 'background.default' }}>
        <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 1480, mx: 'auto' }}>
          <Paper variant="outlined" sx={{ p: { xs: 2, md: 2.5 }, borderRadius: 2 }}>
          <Stack spacing={2.5}>
          <TextField
            select
            label="Job"
            value={selectedJobId}
            onChange={handleJobChange}
            fullWidth
          >
            {jobs.map((candidate) => (
              <MenuItem key={candidate.id} value={String(candidate.id)}>
                Job #{candidate.code} · {candidate.builder} · {candidate.community}
              </MenuItem>
            ))}
          </TextField>

          {job && canUseJobNotes(profile?.roles) && (
            <JobNotesPanel key={job.id} job={job} packages={packages} />
          )}

          {job && noticeGate.status === 'missing' && (
            <Alert
              severity="warning"
              action={canWork(profile?.roles, NOTICE_ROLES) && (
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => setNoticeEditorOpen(true)}
                  sx={{ whiteSpace: 'nowrap' }}
                >
                  Add Preliminary Notice
                </Button>
              )}
            >
              <strong>Job #{job.code} has no Preliminary Notice.</strong> Fill it in
              before creating a Package. You can also do it from the Documents tab.
            </Alert>
          )}
          {job && noticeGate.status === 'error' && (
            <Alert severity="info">
              The Preliminary Notice of this Job could not be checked ({noticeGate.error}).
              It is checked again when the Package is created.
            </Alert>
          )}

          <Box>
            <Typography sx={{ fontWeight: 800 }}>Phases / Buildings in this Package</Typography>
            <Typography variant="body2" color="textSecondary" sx={{ mb: 1.25 }}>
              {job
                ? 'Select every Phase / Building to include. Each one appears below, and they are all billed together in one invoice.'
                : 'Select a Job first.'}
            </Typography>
            {job && phases.length === 0 && (
              <Alert severity="warning">
                This Job has no Phases yet. Create a Phase and assign its Lots in
                Sequence Sheets first.
              </Alert>
            )}
            {job && phases.length > 0 && openPhases.length === 0 && (
              <Alert severity="success" icon={<CheckCircleRoundedIcon />}>
                <strong>Every Phase / Building of this Job is fully billed.</strong>{' '}
                There is nothing left to include in a new Package.
              </Alert>
            )}
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              {openPhases.map(renderPhaseChip)}
            </Stack>

            {completedPhases.length > 0 && (
              <Accordion
                disableGutters
                variant="outlined"
                expanded={completedOpen}
                onChange={(_, expanded) => setCompletedOpen(expanded)}
                sx={{ mt: 1.75, borderRadius: 2, '&:before': { display: 'none' } }}
              >
                <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                  <Stack
                    direction="row"
                    spacing={1}
                    useFlexGap
                    sx={{ alignItems: 'center', flexWrap: 'wrap' }}
                  >
                    <CheckCircleRoundedIcon color="success" fontSize="small" />
                    <Typography sx={{ fontWeight: 750 }}>
                      Completed Phases / Buildings ({completedPhases.length})
                    </Typography>
                    <Typography variant="body2" color="textSecondary">
                      Everything is already billed
                    </Typography>
                  </Stack>
                </AccordionSummary>
                <AccordionDetails sx={{ pt: 0 }}>
                  <Stack spacing={0.75}>
                    {completedPhases.map((candidate) => {
                      const progress = progressByPhaseId.get(String(candidate.id))
                      return (
                        <Stack
                          key={candidate.id}
                          direction="row"
                          spacing={1.5}
                          useFlexGap
                          sx={{
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            py: 0.75,
                            borderTop: 1,
                            borderColor: 'divider',
                          }}
                        >
                          <Typography variant="body2" sx={{ fontWeight: 800, minWidth: 200 }}>
                            {formatPhaseBuilding(candidate.name, candidate.building)}
                          </Typography>
                          <Typography variant="body2" color="textSecondary">
                            {[
                              `${progress.lotCount} ${progress.lotCount === 1 ? 'lot' : 'lots'}`,
                              `${progress.billedCells} of ${progress.totalCells} Lot / Draw cells billed`,
                              progress.utilityCount > 0
                                ? `${progress.utilityCount} Utility ${progress.utilityCount === 1 ? 'row' : 'rows'} billed`
                                : null,
                              progress.totalHardware > 0
                                ? `${progress.billedHardware} Separate Hardware ${progress.billedHardware === 1 ? 'charge' : 'charges'}`
                                : null,
                            ].filter(Boolean).join(' · ')}
                          </Typography>
                        </Stack>
                      )
                    })}
                  </Stack>
                </AccordionDetails>
              </Accordion>
            )}
          </Box>
          </Stack>
          </Paper>

          {isMultiPhase && !split && (
            <Alert severity="warning" icon={<LayersRoundedIcon />}>
              <strong>Multi-phase Package.</strong> This Package bills{' '}
              {summary.phaseCount} Phases / Buildings together on one invoice:{' '}
              {packagePhaseLabelList.join(' · ')}.
            </Alert>
          )}

          {!hasScope && (
            <Alert severity="info">
              {job
                ? 'Select at least one Phase / Building to see its Lots, Draws and Calendar suggestion.'
                : 'Select a Job and its Phases / Buildings to see their Lots, Draws and Calendar suggestion.'}
            </Alert>
          )}

          {hasScope && hasLotRows && productionActivitiesLoading && (
            <Alert severity="info">
              Loading Calendar work to prepare the Package suggestion…
            </Alert>
          )}

          {hasScope && hasLotRows && !productionActivitiesLoading && productionActivitiesError && (
            <Alert severity="warning">
              Calendar suggestions are unavailable: {productionActivitiesError}
              {' '}You can still select Lot / Draw cells manually.
            </Alert>
          )}

          {calendarIsReady
            && calendarSuggestion.eligibleSelections.length === 0
            && calendarSuggestion.eligibleHardwareSelections.length === 0 && (
              <Alert severity="info">
                {calendarSuggestion.mode === 'ANY_DATE'
                  ? 'There are no open Calendar Draw or Separate Hardware charges scheduled through today.'
                  : `There are no open Calendar Draw or Separate Hardware charges scheduled on or before ${formatLongDate(calendarSuggestion.cutoffDate)}.`}
                {' '}You can still select cells manually.
              </Alert>
          )}

          {lagNotices.length > 0 && (
            <Alert severity="warning">
              {lagNotices.map(({ drawIndex, lag, eventType, availableFrom }) => (
                <Box key={drawIndex}>
                  <strong>Draw #{drawIndex + 1}</strong> is billed {formatLag(lag)} after{' '}
                  {eventType}, so it is not billable until {formatLongDate(availableFrom)}.
                </Box>
              ))}
              You can still include it in this Package.
            </Alert>
          )}

          {calendarIsReady
            && (calendarSuggestion.eligibleSelections.length > 0
              || calendarSuggestion.eligibleHardwareSelections.length > 0) && (
              <Alert
                severity="success"
                action={hiddenSuggestedPhaseIds.length > 0 ? (
                  <Button
                    color="inherit"
                    size="small"
                    onClick={() => addPhases(hiddenSuggestedPhaseIds)}
                  >
                    Add {hiddenSuggestedPhaseIds.length}{' '}
                    {hiddenSuggestedPhaseIds.length === 1 ? 'Phase' : 'Phases'}
                  </Button>
                ) : undefined}
              >
                {calendarSuggestion.mode === 'ANY_DATE' ? (
                  <>
                    <strong>Any date suggestion:</strong>{' '}
                    {formatLongDate(calendarSuggestion.windowStart)}–{formatLongDate(calendarSuggestion.windowEnd)}
                    {' '}is the highest-value rolling 14-day window.{' '}
                    <strong>{calendarSuggestion.suggestedSelections.length
                      + calendarSuggestion.suggestedHardwareSelections.length}</strong>{' '}
                    billing items are suggested for an estimated{' '}
                    <strong>{formatCurrency(calendarSuggestion.estimatedInvoiceAmount)}</strong>
                    {' '}invoice
                    {calendarSuggestion.overdueCount > 0
                      ? `, including ${calendarSuggestion.overdueCount} overdue ${calendarSuggestion.overdueCount === 1 ? 'item' : 'items'} from before that window`
                      : ''}
                    {'.'}
                    {calendarSuggestion.eligibleSelections.length
                      + calendarSuggestion.eligibleHardwareSelections.length
                      > calendarSuggestion.suggestedSelections.length
                        + calendarSuggestion.suggestedHardwareSelections.length && (
                        <>
                          {' '}{calendarSuggestion.eligibleSelections.length
                            + calendarSuggestion.eligibleHardwareSelections.length
                            - calendarSuggestion.suggestedSelections.length
                            - calendarSuggestion.suggestedHardwareSelections.length}{' '}
                          other Calendar-ready cells remain available.
                        </>
                      )}
                  </>
                ) : (
                  <>
                    <strong>Calendar suggestion · cutoff{' '}
                      {formatLongDate(calendarSuggestion.cutoffDate)}:</strong>{' '}
                    {calendarSuggestion.suggestedSelections.length} open Lot / Draw cells
                    {' '}and {calendarSuggestion.suggestedHardwareSelections.length}{' '}
                    Separate Hardware charges
                    {' '}for {calendarSuggestion.eventTypes.join(' / ')} are suggested.{' '}
                    Estimated invoice:{' '}
                    <strong>{formatCurrency(calendarSuggestion.estimatedInvoiceAmount)}</strong>.
                  </>
                )}
                {hiddenSuggestedPhaseIds.length > 0 && (
                  <>
                    {' '}Some of that work is in{' '}
                    {hiddenSuggestedPhaseIds.length}{' '}
                    {hiddenSuggestedPhaseIds.length === 1 ? 'Phase' : 'Phases'} not added yet.
                  </>
                )}
              </Alert>
          )}

          {phaseModels.map((model, index) => {
            const { phase } = model
            const phaseKeyPrefix = `${phase.id}:`
            const phaseSuggestedKeys = new Set(
              [...suggestedSelectionKeys].filter((key) => key.startsWith(phaseKeyPrefix)),
            )
            const phaseReadyKeys = new Set(
              [...calendarReadySelectionKeys].filter((key) => key.startsWith(phaseKeyPrefix)),
            )

            return (
              <Stack
                key={phase.id}
                spacing={2}
                sx={phaseModels.length > 1 ? {
                  pl: 2,
                  borderLeft: 4,
                  borderColor: 'primary.main',
                } : undefined}
              >
                {phaseModels.length > 1 && (
                  <Stack
                    direction="row"
                    spacing={1}
                    useFlexGap
                    sx={{ alignItems: 'center', flexWrap: 'wrap' }}
                  >
                    <Chip size="small" color="primary" label={`${index + 1} of ${phaseModels.length}`} />
                    <Typography variant="subtitle1" sx={{ fontWeight: 850 }}>
                      {formatPhaseBuilding(phase.name, phase.building)}
                    </Typography>
                    <Typography variant="body2" color="textSecondary">
                      {model.lotRows.length} lots
                      {model.utilityRows.length > 0
                        ? ` · ${model.utilityRows.length} Utility`
                        : ''}
                    </Typography>
                  </Stack>
                )}

                {!model.worksheet.isReady && (
                  <Alert severity="warning">
                    {formatPhaseBuilding(phase.name, phase.building)}:{' '}
                    {readinessLabel(model.worksheet)}. Complete the worksheet
                    prerequisites before creating a package.
                  </Alert>
                )}

                {model.lotRows.length > 0 && (
                  <DrawSelectionGrid
                    job={job}
                    phase={phase}
                    worksheet={model.lotWorksheet}
                    drawCalendarHeadings={model.headings}
                    usedSelections={usedSelections}
                    selectedSelections={model.lotSelected}
                    selectionIsUsed={(lotId, drawIndex) => (
                      selectionIsUsed(phase.id, lotId, drawIndex)
                    )}
                    selectionIsSelected={(lotId, drawIndex) => (
                      selectionIsSelected(phase.id, lotId, drawIndex)
                    )}
                    calendarReadySelectionKeys={phaseReadyKeys}
                    suggestedSelectionKeys={phaseSuggestedKeys}
                    toggleSelection={(lotId, drawIndex) => (
                      toggleSelection(phase, lotId, drawIndex)
                    )}
                    toggleLotSelections={(lotId) => toggleLotSelections(model, lotId)}
                    toggleDrawSelections={(drawIndex) => toggleDrawSelections(model, drawIndex)}
                  />
                )}

                {model.utilityRows.length > 0 && (
                  <CreatePackageUtilityTable
                    phase={phase}
                    worksheet={model.utilityWorksheet}
                    selectedUtilitySelections={model.utilitySelections}
                    utilityEventCandidates={utilityEventCandidates.filter(
                      (candidate) => String(candidate.phaseId) === String(phase.id),
                    )}
                    billedUtilityCharges={billedUtilityCharges}
                    fullUtilityRowIds={fullUtilityRowIds}
                    fullUtilityAnchorDrawIndex={model.anchorDrawIndex}
                    onToggleFull={toggleFullUtilityCharge}
                    onToggleSplit={toggleSplitUtilityCharge}
                  />
                )}
              </Stack>
            )
          })}

          {hasScope && (
            <CreatePackageHardwareTable
              summary={summary}
              billedHardwareCharges={billedHardwareCharges}
              onToggle={toggleHardwareSelection}
              eventDateFor={eventDateFor}
            />
          )}

          {hasScope && waitingOptionRows.length > 0 && (
            <>
              <Alert severity="info">
                <strong>
                  {waitingOptionRows.length === 1
                    ? '1 option is waiting to be billed'
                    : `${waitingOptionRows.length} options are waiting to be billed`}
                </strong>
                {'. '}
                {waitingOptionRows.length === 1 ? 'It was' : 'They were'} added after{' '}
                {waitingOptionRows.length === 1 ? 'its Lot' : 'their Lots'} reached Draw #
                {schedule.optionsBillingDrawIndex + 1}. Select a cell from that Draw on{' '}
                {splitPlan.invoiceScope
                  ? `of ${waitingOptionRows.length === 1 ? 'its' : 'their'} own ${splitPlan.invoiceScope === 'PHASE' ? 'Phase' : 'Building'}`
                  : '(in any Phase)'}
                {' '}to bill {waitingOptionRows.length === 1 ? 'it' : 'them'} with it, or check{' '}
                {waitingOptionRows.length === 1 ? 'it' : 'the ones to bill now'} below to bill{' '}
                {waitingOptionRows.length === 1 ? 'it' : 'them'} on a Package of their own.
              </Alert>
              <SelectableOptionsTable
                standalone
                summary={ownOptionsSummary}
                onToggle={toggleOwnOption}
                onSetIncluded={setOwnOptionsIncluded}
                backing={purchaseOrderBacking}
              />
            </>
          )}

          {hasScope && summary.optionsAreDue && (
            <SelectableOptionsTable
              summary={summary}
              onToggle={toggleOption}
              onSetIncluded={setOptionsIncluded}
              backing={purchaseOrderBacking}
            />
          )}

          {hasScope && summary.optionsAreDue && summary.selectedOptionRows.length > 0 && (
            summary.unpricedOptionCount > 0 ? (
              <Alert
                severity="warning"
                action={job && canOpenPage(profile?.roles, 'planning') ? (
                  <Button
                    component={RouterLink}
                    to={jobPlanPricingPath(getJobBuilderId(job), job.id)}
                    color="inherit"
                  >
                    Open pricing
                  </Button>
                ) : undefined}
              >
                {summary.unpricedOptionCount} selected{' '}
                {summary.unpricedOptionCount === 1 ? 'option needs' : 'options need'}{' '}
                a price before this package can be created.
              </Alert>
            ) : (
              <Alert severity="success">
                Options are available from Draw #{summary.optionsBillingDrawIndex + 1}.
                {' '}This package will charge them with Draw #{summary.optionChargeDrawIndex + 1}.
                {' '}This package will add {formatCurrency(summary.optionsTotal)} in options.
              </Alert>
            )
          )}

          {hasScope && priceChangeOptions.length > 0 && (
            <CreatePackagePriceChangesTable
              rows={priceChangeOptions}
              selectedIds={priceChangeIds}
              totals={chosenPriceChangeTotals}
              issue={priceChangeProblem}
              onToggle={togglePriceChange}
              onSetIncluded={setPriceChangesIncluded}
            />
          )}

          {split && (
            <PackageSplitNotice
              packages={split.packages}
              invoiceScope={splitPlan.invoiceScope}
              finalScope={splitPlan.finalScope}
              optionsDrawNumber={summary.optionsBillingDrawIndex == null
                ? null
                : summary.optionsBillingDrawIndex + 1}
            />
          )}

          {canCreate && optionsPackagePreviews.length > 0 && (
            <Card variant="outlined" sx={{ bgcolor: 'action.hover' }}>
              <CardContent sx={{ p: '16px !important' }}>
                <Typography sx={{ fontWeight: 800 }}>
                  {optionsPackagePreviews.length === 1 ? 'Options Package preview' : 'Options Packages preview'}
                </Typography>
                <Stack spacing={0.75} sx={{ mt: 1 }}>
                  {optionsPackagePreviews.map(({ label, count, amounts }) => (
                    <Box key={label}>
                      <Typography variant="body2" sx={{ fontWeight: 800 }}>
                        {label} · {plural(count, 'option')}
                      </Typography>
                      <Typography variant="caption" color="textSecondary" component="div">
                        {[
                          `Options ${formatCurrency(amounts.gross)}`,
                          amounts.retention !== 0 ? `Retention ${formatCurrency(-amounts.retention)}` : null,
                          amounts.wrap !== 0 ? `WRAP ${formatCurrency(-amounts.wrap)}` : null,
                          `Net ${formatCurrency(amounts.net)}`,
                        ].filter(Boolean).join(' · ')}
                      </Typography>
                    </Box>
                  ))}
                </Stack>
              </CardContent>
            </Card>
          )}

          {canCreate && hasDrawContent && (
            <Card variant="outlined" sx={{ bgcolor: 'action.hover' }}>
              <CardContent sx={{ p: '16px !important' }}>
                <Stack
                  direction="row"
                  spacing={1}
                  useFlexGap
                  sx={{ alignItems: 'center', flexWrap: 'wrap' }}
                >
                  <Typography sx={{ fontWeight: 800 }}>Package preview</Typography>
                  {isMultiPhase && !split && (
                    <Chip
                      size="small"
                      color="warning"
                      icon={<LayersRoundedIcon />}
                      label={`Multi-phase · ${summary.phaseCount} Phases / Buildings`}
                    />
                  )}
                </Stack>
                <Stack spacing={0.75} sx={{ mt: 1 }}>
                  {summary.phaseSummaries.map((phaseSummary) => (
                    <Box key={phaseSummary.phaseId}>
                      <Typography variant="body2" sx={{ fontWeight: 800 }}>
                        {formatPhaseBuilding(phaseSummary.phaseCode, phaseSummary.building)}
                      </Typography>
                      {phaseSummary.draws.map((draw) => (
                        <Typography
                          key={`${phaseSummary.phaseId}:${draw.drawIndex}`}
                          variant="caption"
                          color="textSecondary"
                          component="div"
                        >
                          {[
                            draw.lotRange ? `Lots ${draw.lotRange}` : null,
                            draw.utilityCount > 0
                              ? `${draw.utilityCount} Utility ${draw.utilityCount === 1 ? 'row' : 'rows'}`
                              : null,
                            `Draw #${draw.drawIndex + 1}`,
                          ].filter(Boolean).join(' · ')}
                        </Typography>
                      ))}
                    </Box>
                  ))}
                </Stack>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={2}
                  useFlexGap
                  sx={{ mt: 1, flexWrap: 'wrap' }}
                >
                  <Typography variant="body2">
                    {summary.lotCount > 0 && (
                      <> <strong>{summary.lotCount}</strong> lots</>
                    )}
                  </Typography>
                  {summary.utilityCount > 0 && (
                    <Typography variant="body2">
                      Utility Building: <strong>{summary.utilityCount}</strong>{' '}
                      {summary.utilityCount === 1 ? 'row' : 'rows'} ·{' '}
                      <strong>{formatCurrency(summary.utilityTotal)}</strong>
                    </Typography>
                  )}
                  <Typography variant="body2">
                    Current Draw: <strong>{formatCurrency(summary.currentDraw)}</strong>
                  </Typography>
                  {summary.optionsAreDue && (
                    <Typography variant="body2">
                      Options: <strong>{formatCurrency(summary.optionsTotal)}</strong>
                    </Typography>
                  )}
                  {summary.hardwareIsDue && (
                    <Typography variant="body2">
                      Hardware: <strong>{formatCurrency(summary.hardwareTotal)}</strong>
                    </Typography>
                  )}
                </Stack>
                <CreatePackageTotals
                  summary={summary}
                  schedule={schedule}
                  priceChanges={chosenPriceChangeTotals}
                />
              </CardContent>
            </Card>
          )}

          {canCreate && (
            <HyphenPackageNotice
              check={hyphenCheck}
              error={hyphenOrders.error}
              willFill={!split && !(chosenPriceChangeTotals?.count > 0)
                && suggestedDifference(hyphenCheck, { grossAmount: summary.grossAmount, netAmount: summary.invoiceAmount }) !== null}
            />
          )}

          {canCreate && <KbPackageNotice check={kbCheck} error={billedLines ? kbOrders.error : ''} />}

          {hasScope && (
            <PackageLotChangeOrdersNotice rows={lotChangeOrders.rows} error={lotChangeOrders.error} />
          )}

          {hasScope && (
            <PackageChargesPreview
              rows={chargeCandidates.rows}
              error={chargeCandidates.error}
              chosen={chosenChargeIds}
              onChange={changeCharges}
            />
          )}

          {hasScope && (
            <TextField
              label="Note for this Package (optional)"
              placeholder="Something about this Package only: a call, a missing document…"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              disabled={submitting}
              multiline
              minRows={2}
              maxRows={6}
              fullWidth
              helperText={newPackageNoteHelp(notes, split?.packages.length)}
              slotProps={{ htmlInput: { maxLength: NEW_PACKAGE_NOTE_MAX_LENGTH } }}
              sx={{ bgcolor: 'background.paper' }}
            />
          )}

          {submitError && <Alert severity="error">{submitError}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions
        sx={{
          px: 3,
          py: 1.5,
          gap: 1,
          flexWrap: 'wrap',
          borderTop: 1,
          borderColor: 'divider',
          justifyContent: 'space-between',
        }}
      >
        <Typography variant="body2" color="textSecondary" sx={{ minWidth: 0 }}>
          {canCreate
            ? (
                <>
                  {split
                    ? `${split.packages.length} Packages · `
                    : isMultiPhase ? `${summary.phaseCount} Phases / Buildings · ` : ''}
                  Net amount{' '}
                  <strong>
                    {formatCurrency(Math.round(((Number(summary.invoiceAmount) || 0) + ownOptionsNet + chosenPriceChangeTotals.net) * 100) / 100)}
                  </strong>
                </>
              )
            : 'Select what to bill to see the net amount.'}
        </Typography>
        <Stack direction="row" spacing={1}>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          startIcon={<AddRoundedIcon />}
          disabled={!canCreate || submitting}
          disableElevation
          onClick={handleSubmit}
        >
          {submitting
            ? 'Creating…'
            : split
              ? `Create ${split.packages.length} packages`
              : createdPackages[0]?.kind === 'OPTIONS' ? 'Create options package' : 'Create package'}
        </Button>
        </Stack>
      </DialogActions>
      {noticeEditorOpen && job && (
        <Suspense
          fallback={(
            <Backdrop open sx={{ zIndex: 'modal' }}>
              <CircularProgress color="inherit" />
            </Backdrop>
          )}
        >
          <PreliminaryNoticeEditorDialog
            job={job}
            onClose={() => setNoticeEditorOpen(false)}
          />
        </Suspense>
      )}
    </Dialog>
  )
}
