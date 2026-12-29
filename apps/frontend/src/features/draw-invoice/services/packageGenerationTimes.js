import { requireSupabase } from '../../../services/api.js'

/**
 * Keeps how long each step of generating a Package took, to know why one was slow. Nobody waits for it and nothing is
 * said when it cannot be saved: the Package is already generated.
 */
export async function recordPackageGeneration({ packageId, succeeded, createdInvoice, totalMs, steps }) {
  try {
    const client = await requireSupabase()
    await client.rpc('record_package_generation', {
      p_package_id: Number(packageId),
      p_succeeded: succeeded,
      p_created_invoice: createdInvoice,
      p_total_ms: totalMs,
      p_steps: steps,
    })
  } catch {
    // Only a measurement.
  }
}
