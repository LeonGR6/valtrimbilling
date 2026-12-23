import { assertEquals } from "@std/assert";
import { refuseUnscheduledCall, SCHEDULED_CALL_HEADER } from "./customerServiceScheduledCall.ts";

type Admin = Parameters<typeof refuseUnscheduledCall>[0];
const PASS = "3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b";

function fakeAdmin(answer: { data?: unknown; error?: unknown; throws?: boolean } = { data: true }) {
  const calls: { name: string; args: unknown }[] = [];
  const admin = {
    rpc: (name: string, args: unknown) => {
      calls.push({ name, args });
      if (answer.throws) return Promise.reject(new Error("network down"));
      return Promise.resolve({ data: answer.data ?? null, error: answer.error ?? null });
    },
  } as unknown as Admin;
  return { admin, calls };
}

const call = (pass?: string) =>
  new Request("https://example.supabase.co/functions/v1/customer-service-travel-check", {
    method: "POST",
    headers: pass === undefined ? {} : { [SCHEDULED_CALL_HEADER]: pass },
    body: "{}",
  });

async function quietly<T>(work: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  try {
    return await work();
  } finally {
    console.error = original;
  }
}

Deno.test("a call with a valid pass runs the task, after the database consumes the pass", async () => {
  const { admin, calls } = fakeAdmin({ data: true });
  assertEquals(await refuseUnscheduledCall(admin, "TRAVEL_CHECK", call(PASS.toUpperCase())), null);
  assertEquals(calls, [{
    name: "consume_customer_service_scheduled_call",
    args: { p_job: "TRAVEL_CHECK", p_pass: PASS },
  }]);
});

Deno.test("a call without a pass, or with a malformed one, is refused without asking the database", async () => {
  for (const pass of [undefined, "", "not-a-pass", `${PASS}0`]) {
    const { admin, calls } = fakeAdmin();
    const refused = await refuseUnscheduledCall(admin, "VISIT_REMINDERS", call(pass));
    assertEquals(refused?.status, 401);
    assertEquals(calls.length, 0);
  }
});

Deno.test("a used, expired, made-up or other task's pass is refused", async () => {
  const { admin } = fakeAdmin({ data: false });
  const refused = await refuseUnscheduledCall(admin, "PROPOSAL_REMINDERS", call(PASS));
  assertEquals(refused?.status, 401);
  assertEquals(await refused?.json(), { error: "Only the scheduler can run this task." });
});

Deno.test("without the database the pass cannot be checked and the task does not run", async () => {
  for (const answer of [{ error: { message: "connection refused" } }, { throws: true }]) {
    const { admin } = fakeAdmin(answer);
    const refused = await quietly(() => refuseUnscheduledCall(admin, "EMAIL_PHOTOS", call(PASS)));
    assertEquals(refused?.status, 503);
  }
});
