import { assertEquals } from "@std/assert";
import { withoutOwnHolds } from "./customerServiceCoordinator.ts";

// Finding H-22b (14 Dec 2026): a plan for today with the technician of one of the request's own
// days that already started. Closing that proposal releases its days, so the RPC no longer
// expects them; another request's held day stays expected.
Deno.test("closing the request's own passed proposal no longer expects its held days (H-22b)", () => {
  const holds = [
    { option_id: 41, request_id: 20 },
    { option_id: 42, request_id: 20 },
    { option_id: 55, request_id: 31 },
  ];
  assertEquals(withoutOwnHolds([41, 42, 55], holds, 20), [55]);
  assertEquals(withoutOwnHolds([55], holds, 20), [55]);
  assertEquals(withoutOwnHolds([41, 55], holds, 99), [41, 55]);
});
