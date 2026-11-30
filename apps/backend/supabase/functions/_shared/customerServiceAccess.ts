// Who works Customer Service (decided 30 Nov 2026): ADMIN, CUSTOMER_SERVICE, and a SCHEDULING
// user with the personal access an ADMIN gave them in Users. The database applies the same
// rule (private.user_has_customer_service_access).
export interface CustomerServiceProfile {
  role: string;
  is_active: boolean;
  customer_service_access: boolean;
}

export function canUseCustomerService(profile: CustomerServiceProfile | null | undefined): boolean {
  if (!profile?.is_active) return false;
  return profile.role === "ADMIN" || profile.role === "CUSTOMER_SERVICE"
    || (profile.role === "SCHEDULING" && profile.customer_service_access === true);
}

// The value to store for a user: the personal access exists only for SCHEDULING.
export function personalCustomerServiceAccess(role: string, requested: unknown): boolean {
  return role === "SCHEDULING" && requested === true;
}
