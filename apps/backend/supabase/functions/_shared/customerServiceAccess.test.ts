import { assertEquals } from "@std/assert";
import { canUseCustomerService, personalCustomerServiceAccess } from "./customerServiceAccess.ts";

const profile = (role: string, customer_service_access = false, is_active = true) => ({
  role,
  customer_service_access,
  is_active,
});

Deno.test("ADMIN and CUSTOMER_SERVICE work Customer Service; Scheduling only with the personal access", () => {
  assertEquals(canUseCustomerService(profile("ADMIN")), true);
  assertEquals(canUseCustomerService(profile("CUSTOMER_SERVICE")), true);
  assertEquals(canUseCustomerService(profile("SCHEDULING")), false);
  assertEquals(canUseCustomerService(profile("SCHEDULING", true)), true);
});

Deno.test("the personal access counts for no other role, and never for an inactive or missing user", () => {
  for (const role of ["PROJECT_MANAGEMENT", "ACCOUNTING", "DRAW_INVOICE", "FIELD", "READ_ONLY"]) {
    assertEquals(canUseCustomerService(profile(role, true)), false, role);
    assertEquals(personalCustomerServiceAccess(role, true), false, role);
  }
  assertEquals(canUseCustomerService(profile("SCHEDULING", true, false)), false);
  assertEquals(canUseCustomerService(profile("ADMIN", false, false)), false);
  assertEquals(canUseCustomerService(null), false);
});

Deno.test("only an explicit true is stored, and only for Scheduling", () => {
  assertEquals(personalCustomerServiceAccess("SCHEDULING", true), true);
  for (const value of [false, undefined, null, "true", 1]) {
    assertEquals(personalCustomerServiceAccess("SCHEDULING", value), false);
  }
  assertEquals(personalCustomerServiceAccess("ADMIN", true), false);
});
