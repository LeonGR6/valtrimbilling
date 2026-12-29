import { handlePreflight, json } from '../_shared/cors.ts'
import { QuickbooksApiError } from '../_shared/quickbooksApi.ts'
import { QuickbooksCustomerError } from '../_shared/quickbooksCustomer.ts'
import { QuickbooksInvoiceError } from '../_shared/quickbooksInvoice.ts'
import { readInvoiceDifference } from '../_shared/quickbooksInvoiceDifference.ts'
import {
  createPackageInvoice,
  type ClaimResult,
  QuickbooksSyncConflictError,
  realDeps,
} from '../_shared/quickbooksInvoiceSync.ts'
import { loadPackageSource, PackageNotFoundError } from '../_shared/quickbooksPackageSource.ts'
import { storeInvoicePdf } from '../_shared/quickbooksInvoicePdf.ts'
import { realPdfStoreDeps } from '../_shared/quickbooksPdfStorage.ts'
import { ENVIRONMENT_LABELS, loadActiveEnvironment, openSessionFor } from '../_shared/quickbooksEnvironment.ts'
import { QuickbooksBusyError, QuickbooksNotConnectedError } from '../_shared/quickbooksSession.ts'
import { hasAnyRole, ROLE_COLUMNS } from '../_shared/appRoles.ts'
import { createStepTimer } from '../_shared/stepTimer.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

const ALLOWED_ROLES = ['ADMIN', 'ACCOUNTING', 'DRAW_INVOICE']
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u

function rpcFailure(error: { message: string } | null) {
  if (error) throw new Error(error.message)
}

function errorResponse(error: unknown) {
  if (error instanceof PackageNotFoundError) {
    return json({ code: 'PACKAGE_NOT_FOUND', error: error.message }, 404)
  }
  if (error instanceof QuickbooksNotConnectedError) {
    return json({ code: 'NOT_CONNECTED', error: error.message }, 409)
  }
  if (error instanceof QuickbooksBusyError) {
    return json({ code: 'BUSY', error: error.message }, 503)
  }
  if (error instanceof QuickbooksSyncConflictError) {
    return json({ code: error.reason, error: error.message }, 409)
  }
  if (error instanceof QuickbooksInvoiceError) {
    return json({ code: error.code, error: error.message }, 422)
  }
  if (error instanceof QuickbooksCustomerError) {
    return json({ code: error.code, error: error.message, candidates: error.candidates }, 422)
  }
  if (error instanceof QuickbooksApiError) {
    return json({ code: 'QUICKBOOKS_ERROR', error: error.message }, 502)
  }
  console.error('QuickBooks invoice creation failed:', error)
  return json({ code: 'INTERNAL', error: (error as Error).message }, 500)
}

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight

  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const timer = createStepTimer()
  try {
    const caller = userClient(req)
    const {
      data: { user },
      error: authError,
    } = await timer.time('sign_in', () => caller.auth.getUser())

    if (authError || !user) return json({ error: 'Sign in first.' }, 401)

    const { data: profile, error: profileError } = await caller
      .from('app_users')
      .select(`${ROLE_COLUMNS}, is_active`)
      .eq('id', user.id)
      .maybeSingle()

    if (profileError) throw profileError
    if (!profile?.is_active || !hasAnyRole(profile, ALLOWED_ROLES)) {
      return json({ error: 'Only an administrator, accounting or Draw & Invoice user can create QuickBooks invoices.' }, 403)
    }

    const body = await req.json().catch(() => null)
    const packageId = body?.packageId
    if (!Number.isInteger(packageId) || packageId <= 0) {
      return json({ error: 'packageId must be a positive whole number.' }, 400)
    }
    if (body?.txnDate != null && !DATE_PATTERN.test(String(body.txnDate))) {
      return json({ error: 'txnDate must be YYYY-MM-DD.' }, 400)
    }
    const txnDate = body?.txnDate ?? new Date().toISOString().slice(0, 10)

    // The manual difference line, if the person added one; its limit is checked against the Package.
    const { difference, problem: differenceReadProblem } = readInvoiceDifference(body?.difference)
    if (differenceReadProblem) return json({ code: 'INVALID_INPUT', error: differenceReadProblem }, 422)

    const admin = serviceClient()

    // New invoices go where the platform is set (Test or Production). The page
    // says which one it is showing; if that is no longer the active one, nothing
    // is sent, so a stale tab can never send to the wrong company.
    const environment = await loadActiveEnvironment(admin)
    if (typeof body?.expectedEnvironment === 'string' && body.expectedEnvironment !== environment) {
      return json({
        code: 'ENVIRONMENT_CHANGED',
        error: `QuickBooks is now in ${ENVIRONMENT_LABELS[environment]} mode. Reload the page and check before sending.`,
        environment,
      }, 409)
    }

    const result = await createPackageInvoice(
      realDeps({
        loadPackage: (id) => loadPackageSource(admin, id),
        openSession: (sessionEnvironment) => openSessionFor(admin, sessionEnvironment),
        getCustomerMapping: async (builderId, environment) => {
          const { data, error } = await admin
            .from('builder_quickbooks_customers')
            .select('customer_id, display_name')
            .eq('builder_id', builderId)
            .eq('environment', environment)
            .maybeSingle()
          if (error) throw error
          return data ? { customerId: data.customer_id, displayName: data.display_name } : null
        },
        saveCustomerMapping: async (builderId, environment, customer) => {
          const { error } = await admin.from('builder_quickbooks_customers').upsert({
            builder_id: builderId,
            environment,
            customer_id: customer.customerId,
            display_name: customer.displayName,
            created_by: user.id,
          })
          if (error) throw error
        },
        clearCustomerMapping: async (builderId, environment) => {
          const { error } = await admin.rpc('unlink_builder_quickbooks_customer', {
            p_actor_id: user.id,
            p_builder_id: builderId,
            p_environment: environment,
          })
          if (error) throw error
        },
        isNumberTaken: async (numberEnvironment, invoiceNumber, id) => {
          const { data, error } = await admin
            .from('quickbooks_invoice_syncs')
            .select('package_id')
            .eq('environment', numberEnvironment)
            .eq('invoice_number', invoiceNumber)
            .neq('package_id', id)
            .limit(1)
          if (error) throw error
          return (data?.length ?? 0) > 0
        },
        numberCandidates: async (numberEnvironment) => {
          const { data, error } = await admin.rpc('quickbooks_invoice_number_candidates', {
            p_environment: numberEnvironment,
          })
          rpcFailure(error)
          return ((data ?? []) as { invoice_number: string; voided: boolean }[]).map((row) => ({
            number: row.invoice_number,
            voided: row.voided,
          }))
        },
        releaseVoidedNumber: async (numberEnvironment, invoiceNumber) => {
          const { data, error } = await admin.rpc('release_quickbooks_voided_invoice_number', {
            p_environment: numberEnvironment,
            p_invoice_number: invoiceNumber,
          })
          rpcFailure(error)
          return data === true
        },
        claim: async (id, claimEnvironment, realmId, invoiceNumber) => {
          const { data, error } = await admin.rpc('claim_quickbooks_invoice_sync', {
            p_package_id: id,
            p_user_id: user.id,
            p_environment: claimEnvironment,
            p_realm_id: realmId,
            p_invoice_number: invoiceNumber,
          })
          rpcFailure(error)
          return data as ClaimResult
        },
        complete: async (id, created, payload, invoiceDifference) => {
          const { error } = await admin.rpc('complete_quickbooks_invoice_sync', {
            p_package_id: id,
            p_qbo_invoice_id: created.id,
            p_qbo_doc_number: created.docNumber,
            p_qbo_sync_token: created.syncToken,
            p_total_amount: created.totalAmount,
            p_payload: payload,
            p_difference_description: invoiceDifference?.description ?? null,
            p_difference_amount: invoiceDifference?.amount ?? null,
            p_difference_reason: invoiceDifference?.reason ?? null,
          })
          rpcFailure(error)
        },
        saveInvoicePdf: (api, input) =>
          storeInvoicePdf(realPdfStoreDeps(admin, user.id), { api, ...input }).then(() => undefined),
        fail: async (id, message, requestReusable) => {
          const { error } = await admin.rpc('fail_quickbooks_invoice_sync', {
            p_package_id: id,
            p_error: message,
            p_request_reusable: requestReusable,
          })
          rpcFailure(error)
        },
      }),
      {
        packageId,
        txnDate,
        dryRun: body?.dryRun === true,
        environment,
        invoiceNumber: typeof body?.invoiceNumber === 'string' ? body.invoiceNumber : null,
        difference,
        printPoNumbers: body?.printPoNumbers === true,
      },
      timer,
    )

    // The page keeps the times next to its own (valtrim.package_generations).
    return json({ ...result, timings: timer.steps() })
  } catch (error) {
    return errorResponse(error)
  }
})
