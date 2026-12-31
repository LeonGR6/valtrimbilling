import { canUseCustomerService } from "../_shared/customerServiceAccess.ts";
import { corsHeaders, handlePreflight } from "../_shared/cors.ts";
import { createCustomerServiceEmailRetryHandler } from "../_shared/customerServiceEmailRetry.ts";
import { processCustomerServiceEmailImport } from "../_shared/customerServiceEmailWorker.ts";
import { customerServiceMistralKey } from "../_shared/customerServiceMistralKey.ts";
import { emailWorkerFetch } from "../_shared/customerServiceEmailRuntime.ts";
import { emailImportRunOutcome, recordEmailRun } from "../_shared/customerServiceAutomationRuns.ts";
import { createCustomerServiceEmailConnectionRepository } from "../_shared/customerServiceEmailConnection.ts";
import { recoverCustomerServiceEmailSource, savedFilesResult } from "../_shared/customerServiceEmailSourceRecovery.ts";
import { customerServiceEmailSourceRecoveryStorage } from "../_shared/customerServiceEmailSourceRecoveryStorage.ts";
import { customerServiceEmailSyncStorage } from "../_shared/customerServiceEmailSyncStorage.ts";
import { createCustomerServiceMicrosoftGraph } from "../_shared/customerServiceMicrosoftGraph.ts";
import { serviceClient, userClient } from "../_shared/supabase.ts";

const graphCredentials = {
  tenantId: Deno.env.get("MS365_TENANT_ID") ?? "",
  clientId: Deno.env.get("MS365_CLIENT_ID") ?? "",
  clientSecret: Deno.env.get("MS365_CLIENT_SECRET") ?? "",
};

const handler = createCustomerServiceEmailRetryHandler({
  enabled: Deno.env.get("CUSTOMER_SERVICE_EMAIL_WORKER_ENABLED") === "true",
  hasProviderKey: Boolean(customerServiceMistralKey()),
  authorize: async (req) => {
    const caller = userClient(req);
    const { data: { user }, error } = await caller.auth.getUser();
    if (error || !user) {
      return Response.json({ error: "Sign in first." }, { status: 401 });
    }
    const { data: profile, error: profileError } = await caller.from(
      "app_users",
    )
      .select("role,is_active,customer_service_access,extra_roles").eq("id", user.id).maybeSingle();
    if (
      profileError || !canUseCustomerService(profile)
    ) {
      return Response.json({
        error: "You do not have permission to retry imports.",
      }, { status: 403 });
    }
    return {
      hold: async (importId) => {
        const { data, error } = await caller.rpc(
          "hold_customer_service_email_retry",
          { p_import_id: importId },
        );
        if (error) throw error;
        if (!data?.status || data.importId !== importId) {
          throw new Error("Retry continuation was not confirmed.");
        }
        return data;
      },
      queue: async (importId, expectedUpdatedAt) => {
        const { data, error } = await caller.rpc(
          "retry_customer_service_email_import",
          {
            p_import_id: importId,
            p_expected_updated_at: expectedUpdatedAt,
          },
        );
        if (error) throw error;
        if (!data?.status || data.importId !== importId) {
          throw new Error("Retry was not confirmed.");
        }
        return data;
      },
    };
  },
  saveFiles: async (importId, expectedUpdatedAt) => {
    const start = Date.now();
    const admin = serviceClient(emailWorkerFetch(start + 125_000, fetch, Date.now, 15_000));
    const recovery = customerServiceEmailSourceRecoveryStorage(admin);
    const receipt = await recovery.read(importId);
    if (receipt.sourceStatus !== "UPLOADING" || !receipt.sourceConnectionId) return null;
    for (let attempt = 1;; attempt++) {
      const result = await recoverCustomerServiceEmailSource({
        connectionId: receipt.sourceConnectionId,
        input: { importId, expectedUpdatedAt },
        connections: createCustomerServiceEmailConnectionRepository(admin),
        sources: customerServiceEmailSyncStorage(admin),
        recovery,
        graph: createCustomerServiceMicrosoftGraph({ ...graphCredentials, deadline: start + 95_000 }),
      });
      // IDLE: the mailbox is being checked, which happens every minute and takes a few seconds.
      if (result.status !== "IDLE" || attempt === 4) return savedFilesResult(importId, result);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  },
  run: (importId) => {
    const now = performance.now();
    const admin = serviceClient(
      emailWorkerFetch(now + 125_000, fetch, () => performance.now(), 15_000),
    );
    // Finding H-11b (14 Dec 2026): a retry records how it ended, like the automatic import.
    // Before, a retry that fixed the failed email left "Email import" red in System status
    // until another email was imported.
    return recordEmailRun<Awaited<ReturnType<typeof processCustomerServiceEmailImport>>>(admin, "EMAIL_IMPORTS", () =>
      processCustomerServiceEmailImport(admin, {
        importId,
        apiKey: customerServiceMistralKey(),
        fetcher: emailWorkerFetch(now + 90_000),
        graphCredentials,
      }), emailImportRunOutcome);
  },
});

Deno.serve(async (req) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;
  const result = await handler(req);
  return new Response(result.body, {
    status: result.status,
    headers: { ...Object.fromEntries(result.headers), ...corsHeaders },
  });
});
