import {
  customerServiceJobCoordinatesValue,
  resolveCustomerServiceBuilder,
  resolveCustomerServiceJob,
} from '../data/customerServiceJobCatalog.js'
import { builderAliasOffer } from './builderAliasOffer.js'
import { communityAliasOffer } from './communityAliasOffer.js'
import { formatLongDate } from './dates.js'
import { calculatePrototypeDueDate } from './newRequestPrototype.js'
import { reportedAtSourceLabels } from './requestFormValues.js'

// The Request, Property and Customer sections of the request window (M9 block 4, 8 Dec 2026).

// The registered Builder and Job the form points to. A Job is found by its id or, for a draft
// filled from a source, by the community name it read.
export function resolveRequestProperty({ builderOptions, builderName, jobId, community }) {
  const builderOption = resolveCustomerServiceBuilder(builderName, builderOptions).match
  const jobOptions = (builderOption?.jobs ?? []).map((job) => ({
    value: job.id,
    label: job.label,
    aliases: job.aliases,
  }))
  const job = builderOption
    ? builderOption.jobs.find((option) => String(option.id) === String(jobId))
      ?? resolveCustomerServiceJob(community, builderOption, builderOptions).match
    : null
  return { builderOption, jobOptions, job }
}

// The Builder the email named when the catalog does not identify it (finding 19, decided 23 Dec
// 2026): its Job stays pending, even if another Builder has a community with that name.
export function unknownSourceBuilder({ locked, sourceProperty, builderOption, builderOptions }) {
  const name = String(sourceProperty.builderName ?? '').trim()
  if (locked || !name || builderOption || !builderOptions.length) return ''
  return resolveCustomerServiceBuilder(name, builderOptions).match ? '' : name
}

// The Builder and community names the source used that the catalog does not know yet, offered
// to be remembered (26 Nov 2026 and finding 3). Only one the coordinator checked counts.
export function propertyAliasOffers({
  locked,
  canManageBuilderAliases,
  canManageCommunityAliases,
  sourceProperty,
  builderOption,
  builderOptions,
  job,
  rememberedBuilder,
  rememberedCommunity,
}) {
  // "Pulte Homes Inc" chosen as Pulte is offered so the next email finds Pulte.
  const builderOffer = !locked && canManageBuilderAliases && builderOption
    ? builderAliasOffer({
      extractedName: sourceProperty.builderName,
      builderOption,
      builderOptions,
    })
    : null
  const builderOfferId = builderOffer?.status === 'OFFER' ? `${builderOption.builderId}|${builderOffer.key}` : ''
  const rememberBuilder = Boolean(builderOfferId) && rememberedBuilder === builderOfferId
  // Only for the Builder the source named: CS-3572's email names KB Home, so its community
  // is never offered for a Brookfield Job. A Builder name being remembered for the chosen
  // Builder counts as naming it.
  const communityOffer = !locked && canManageCommunityAliases && job
    ? communityAliasOffer({
      extractedName: sourceProperty.communityName,
      sourceBuilderName: rememberBuilder ? builderOption.value : sourceProperty.builderName,
      builderOption,
      builderOptions,
      job,
    })
    : null
  const communityOfferId = communityOffer?.status === 'OFFER' ? `${job.id}|${communityOffer.key}` : ''
  const rememberCommunity = Boolean(communityOfferId) && rememberedCommunity === communityOfferId
  return { builderOffer, builderOfferId, rememberBuilder, communityOffer, communityOfferId, rememberCommunity }
}

// The names saved after the request: the community only for the Job being saved.
export function aliasesToRemember({ offers, builderOption, submittedJob, job }) {
  const communityAlias = offers.rememberCommunity && submittedJob && String(submittedJob.id) === String(job?.id)
    ? {
      jobId: submittedJob.id, builderId: builderOption.builderId, jobLabel: submittedJob.label,
      alias: offers.communityOffer.name, aliasKey: offers.communityOffer.key,
    }
    : null
  const builderAlias = offers.rememberBuilder
    ? {
      builderId: builderOption.builderId, builderLabel: builderOption.label,
      alias: offers.builderOffer.name, aliasKey: offers.builderOffer.key,
    }
    : null
  return { communityAlias, builderAlias }
}

// The due date shown under Reported on; an incomplete date shows none (the form owns that error).
export function previewDueOn(reportedAt) {
  try {
    return calculatePrototypeDueDate(reportedAt)
  } catch {
    return ''
  }
}

export function reportedAtHelperText({ partialImport, reportedAt, source, dueOn }) {
  if (partialImport && !reportedAt) {
    return 'Date pending. Review the original source; no deadline is calculated until a date is provided.'
  }
  return `${reportedAtSourceLabels[source] ?? reportedAtSourceLabels.MANUAL}. Use MM/DD/YYYY. Five business days start after this date.${dueOn ? ` Due on: ${formatLongDate(dueOn)}.` : ''}`
}

// An imported request has no coordinator until someone takes it; a manual one is the user's.
export function coordinatorField({ request, emailImport, currentUserName }) {
  if (request?.emailImportId || emailImport) {
    return {
      value: request?.coordinatorName || 'Not assigned',
      helperText: 'Created by the import process. No coordinator is assigned automatically.',
    }
  }
  return {
    value: request?.coordinatorName || currentUserName || 'Signed-in user',
    helperText: 'Taken from the authenticated account.',
  }
}

export function coordinatesHelperText(job) {
  if (!job) return 'Select a registered Project / Job to load its coordinates.'
  return customerServiceJobCoordinatesValue(job)
    ? 'Loaded from the selected registered Project / Job.'
    : 'This Job has no coordinates. Add them in Jobs → Edit job before continuing.'
}
