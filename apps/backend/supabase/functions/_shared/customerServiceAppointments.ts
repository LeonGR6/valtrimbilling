// Server-side validation for registering an accepted Customer Service appointment, and
// for moving, cancelling and closing (Reschedule block, 27 Nov 2026).
// It applies the same capacity rules as the browser planner
// (customerServiceScheduling.mjs) to data read with the service role, then returns
// the arguments for the atomic register_customer_service_appointment and
// reschedule_customer_service_appointment RPCs.
import {
  californiaClockAt,
  californiaInstant,
  checkVisitCapacity,
  checkVisitDate,
  customerServicePickupMinutes,
} from "./customerServiceScheduling.mjs";
import { visitChangeProblem } from "./customerServiceVisitChanges.mjs";

export const appointmentAcceptances = [
  "CUSTOMER_ACCEPTED_PROPOSAL",
  "COUNTER_PROPOSAL_ACCEPTED",
] as const;
export type AppointmentAcceptance = typeof appointmentAcceptances[number];

// Where and when a visit goes: the same fields to register one or to move one.
export interface VisitFields {
  requestId: number;
  expectedRequestUpdatedAt: string;
  technicianIds: number[];
  date: string;
  windowStart: string;
  workStart: string;
  travelMinutes: Record<string, number>;
}

export interface RegisterAppointmentInput extends VisitFields {
  acceptance: AppointmentAcceptance;
  // A customer email corrected in Send to customer (24 Nov 2026), saved before sending.
  customerEmail?: string;
}

// Move a scheduled visit to a day agreed with the customer (decision P1).
export interface MoveAppointmentInput extends VisitFields {
  appointmentId: number;
  expectedAppointmentUpdatedAt: string;
  reason: string;
  note: string | null;
}

// Cancel a scheduled visit; with closeRequest the request closes too (decision P4).
export interface CancelVisitInput {
  appointmentId: number;
  expectedAppointmentUpdatedAt: string;
  reason: string;
  note: string | null;
  closeRequest: boolean;
  duplicateOfRequestId: number | null;
}

// Close a request that has no confirmed visit (decision D2).
export interface CloseRequestInput {
  requestId: number;
  expectedRequestUpdatedAt: string;
  reason: string;
  note: string | null;
  duplicateOfRequestId: number | null;
}

export interface RequestRow {
  id: number;
  folio: string;
  workflow_stage: string;
  closed_at: string | null;
  valtrim_items_confirmed: boolean | null;
  estimated_duration_minutes: number | null;
  crew_size: number | null;
  customer_unavailable_dates: string[] | null;
  due_on: string | null;
}

export interface TechnicianRow {
  id: number;
  name: string;
  is_active: boolean;
}

export interface AppointmentRow {
  id: number;
  request_id: number;
  technician_ids: number[];
  window_starts_at: string;
  starts_at: string;
  ends_at: string;
  pickup_minutes: number;
  // SCHEDULED or COMPLETED (current appointments only). Omitted means SCHEDULED.
  state?: string;
  service_requests: { folio: string } | null;
}

// An option of a proposal still waiting for the customer (view service_proposal_holds).
// It occupies its technicians like an appointment.
export interface HoldRow {
  option_id: number;
  request_id: number;
  folio: string;
  technician_ids: number[];
  starts_at: string;
  ends_at: string;
  pickup_minutes: number;
}

export interface ValidationMessage {
  field: string;
  message: string;
}

export class AppointmentInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppointmentInputError";
  }
}

const positiveId = (value: unknown) =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

// The same rule as the email_address domain: trimmed, lowercase, one @ and a dot after it.
// Absent or empty means "keep the saved email".
export function parseCustomerEmail(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    throw new AppointmentInputError("Enter a valid customer email.");
  }
  return email;
}

const isTimestamp = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

function requestVersion(value: Record<string, unknown>) {
  const requestId = positiveId(value.requestId);
  if (!requestId) throw new AppointmentInputError("A valid requestId is required.");
  if (!isTimestamp(value.expectedRequestUpdatedAt)) {
    throw new AppointmentInputError("The request version is required. Reload requests and try again.");
  }
  return { requestId, expectedRequestUpdatedAt: value.expectedRequestUpdatedAt };
}

function appointmentVersion(value: Record<string, unknown>) {
  const appointmentId = positiveId(value.appointmentId);
  if (!appointmentId) throw new AppointmentInputError("A valid appointmentId is required.");
  if (!isTimestamp(value.expectedAppointmentUpdatedAt)) {
    throw new AppointmentInputError("The visit version is required. Reload and try again.");
  }
  return { appointmentId, expectedAppointmentUpdatedAt: value.expectedAppointmentUpdatedAt };
}

// The reason and note of a change, checked with the shared rule (same words as the RPCs).
function changeReason(
  action: "move" | "cancel" | "close",
  value: Record<string, unknown>,
  { closeRequest = false, duplicateOfRequestId = null }: { closeRequest?: boolean; duplicateOfRequestId?: number | null } = {},
) {
  const reason = typeof value.reason === "string" ? value.reason : "";
  const note = typeof value.note === "string" && value.note.trim() ? value.note.trim() : null;
  const problem = visitChangeProblem({ action, reason, note: note ?? "", closeRequest, duplicateOfRequestId });
  if (problem) throw new AppointmentInputError(`${problem}.`);
  return { reason, note };
}

function duplicateOf(value: Record<string, unknown>) {
  if (value.duplicateOfRequestId === undefined || value.duplicateOfRequestId === null) return null;
  const id = positiveId(value.duplicateOfRequestId);
  if (!id) throw new AppointmentInputError("Choose the original request from the list.");
  return id;
}

export function parseMoveInput(body: unknown): MoveAppointmentInput {
  const value = (body ?? {}) as Record<string, unknown>;
  return {
    ...parseVisitFields(value),
    ...appointmentVersion(value),
    ...changeReason("move", value),
  };
}

export function parseCancelInput(body: unknown): CancelVisitInput {
  const value = (body ?? {}) as Record<string, unknown>;
  if (value.closeRequest !== undefined && typeof value.closeRequest !== "boolean") {
    throw new AppointmentInputError("closeRequest must be true or false.");
  }
  const closeRequest = value.closeRequest === true;
  const duplicateOfRequestId = duplicateOf(value);
  return {
    ...appointmentVersion(value),
    ...changeReason("cancel", value, { closeRequest, duplicateOfRequestId }),
    closeRequest,
    duplicateOfRequestId,
  };
}

export function parseCloseInput(body: unknown): CloseRequestInput {
  const value = (body ?? {}) as Record<string, unknown>;
  const duplicateOfRequestId = duplicateOf(value);
  const version = requestVersion(value);
  if (duplicateOfRequestId === version.requestId) {
    throw new AppointmentInputError("A request is not a duplicate of itself.");
  }
  return { ...version, ...changeReason("close", value, { duplicateOfRequestId }), duplicateOfRequestId };
}

// Shape checks only; the business rules run in validateRegistration.
export function parseRegisterInput(body: unknown): RegisterAppointmentInput {
  const value = (body ?? {}) as Record<string, unknown>;
  const fields = parseVisitFields(value);
  if (!appointmentAcceptances.includes(value.acceptance as AppointmentAcceptance)) {
    throw new AppointmentInputError("Choose how the appointment was accepted.");
  }
  const customerEmail = parseCustomerEmail(value.customerEmail);
  return {
    ...fields,
    acceptance: value.acceptance as AppointmentAcceptance,
    ...(customerEmail ? { customerEmail } : {}),
  };
}

function parseVisitFields(value: Record<string, unknown>): VisitFields {
  const { requestId, expectedRequestUpdatedAt } = requestVersion(value);
  if (!Array.isArray(value.technicianIds) || value.technicianIds.length === 0) {
    throw new AppointmentInputError("Select the technicians assigned to this work.");
  }
  const technicianIds = value.technicianIds.map(positiveId);
  if (technicianIds.some((id) => id === null)) {
    throw new AppointmentInputError("Select technicians from the technician catalog.");
  }
  for (const field of ["date", "windowStart", "workStart"] as const) {
    if (typeof value[field] !== "string") throw new AppointmentInputError(`${field} is required.`);
  }
  const travel = value.travelMinutes ?? {};
  if (typeof travel !== "object" || Array.isArray(travel)) {
    throw new AppointmentInputError("Travel minutes must be an object keyed by fromRequestId>toRequestId.");
  }
  const travelMinutes: Record<string, number> = {};
  for (const [key, minutes] of Object.entries(travel as Record<string, unknown>)) {
    if (!/^\d+>\d+$/u.test(key) || !Number.isInteger(minutes) || (minutes as number) < 0 || (minutes as number) > 999) {
      throw new AppointmentInputError("Each travel estimate must be a whole number of minutes from 0 to 999.");
    }
    travelMinutes[key] = minutes as number;
  }
  return {
    requestId,
    expectedRequestUpdatedAt,
    technicianIds: technicianIds as number[],
    date: value.date as string,
    windowStart: value.windowStart as string,
    workStart: value.workStart as string,
    travelMinutes,
  };
}

// The California day [00:00, next 00:00) as UTC instants, for loading the agenda.
export function californiaDayRange(date: string) {
  const start = californiaInstant(date, "00:00");
  if (!start) return null;
  const next = new Date(start.getTime() + 36 * 3600_000);
  const nextDate = californiaClockAt(next).date;
  return { start: start.toISOString(), end: californiaInstant(nextDate, "00:00")!.toISOString() };
}

const plusMinutes = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000);

export function validateRegistration({
  input, request, technicians, dayAppointments: loadedAppointments, dayHolds = [], now = new Date(),
  movingAppointmentId = null, holdOnly = false,
}: {
  input: VisitFields & { acceptance?: AppointmentAcceptance };
  request: RequestRow | null;
  technicians: TechnicianRow[];
  dayAppointments: AppointmentRow[];
  dayHolds?: HoldRow[];
  now?: Date;
  // Moving a visit (Reschedule, 27 Nov 2026): the request must have a confirmed visit,
  // that visit does not occupy the new day, and a date after the due date is only a
  // warning, because the customer asked for it (decision P3).
  movingAppointmentId?: number | null;
  // A day the customer picks is held, not registered (2 Dec 2026): a missing travel leg
  // stays a warning, since the coordinator calculates it when approving the day.
  holdOnly?: boolean;
}) {
  const errors: ValidationMessage[] = [];
  const warnings: ValidationMessage[] = [];
  if (!request) {
    return { errors: [{ field: "request", message: "The Customer Service request was not found." }], warnings };
  }
  const moving = movingAppointmentId !== null;
  const dayAppointments = moving
    ? loadedAppointments.filter((appointment) => appointment.id !== movingAppointmentId)
    : loadedAppointments;
  if (moving) {
    if (!["CONFIRMED", "WORKING"].includes(request.workflow_stage) || request.closed_at) {
      errors.push({ field: "request", message: "Only a confirmed visit can be moved." });
    }
  } else if (!["READY_TO_PROPOSE", "AWAITING_CUSTOMER", "NEEDS_CONTACT"].includes(request.workflow_stage) || request.closed_at) {
    errors.push({ field: "request", message: "Only an open request waiting for a proposal can get an appointment." });
  } else if (request.valtrim_items_confirmed !== true) {
    errors.push({ field: "request", message: "Complete and approve the request information in Requests before planning." });
  }

  const uniqueIds = [...new Set(input.technicianIds)];
  const roster = new Map(technicians.map((technician) => [technician.id, technician]));
  if (uniqueIds.length !== input.technicianIds.length || uniqueIds.some((id) => !roster.get(id)?.is_active)) {
    errors.push({ field: "technicianIds", message: "Select distinct active technicians from the technician catalog." });
  } else if (uniqueIds.length < Number(request.crew_size)) {
    errors.push({ field: "technicianIds", message: `This work requires ${request.crew_size} people; ${uniqueIds.length} selected.` });
  }

  const clock = californiaClockAt(now);
  const dateCheck = checkVisitDate({
    date: input.date, workStart: input.workStart, today: clock.date,
    nowMinutes: clock.minutesSinceMidnight,
    unavailableDates: request.customer_unavailable_dates ?? [], dueOn: request.due_on,
  });
  errors.push(...dateCheck.errors);
  // A date after the due date is blocked while on-time days remain (approved
  // 2026-11-05); an already overdue request keeps only the warning. A moved visit only
  // warns (P3).
  for (const warning of dateCheck.warnings) {
    if (warning.pastDue) (moving ? warnings : errors).push({ field: warning.field, message: warning.message });
  }

  const ids = new Set(uniqueIds);
  const visits = [
    ...dayAppointments.map((appointment) => ({
      requestId: appointment.request_id,
      folio: appointment.service_requests?.folio,
      technicianIds: appointment.technician_ids,
      startsAt: appointment.starts_at,
      endsAt: appointment.ends_at,
      pickupMinutes: appointment.pickup_minutes,
      // A COMPLETED window no longer reserves time (same rule as the planner); it
      // still counts in the expected-ids fingerprint.
      blocksAvailability: appointment.state !== "COMPLETED",
    })),
    // The request's own held days never block it: approving the day its customer picked
    // registers that same day, and a new proposal replaces them (2 Dec 2026). They still
    // count in the expected-ids fingerprint.
    ...dayHolds.filter((hold) => hold.request_id !== request.id).map((hold) => ({
      requestId: hold.request_id,
      folio: hold.folio,
      technicianIds: hold.technician_ids,
      startsAt: hold.starts_at,
      endsAt: hold.ends_at,
      pickupMinutes: hold.pickup_minutes,
      blocksAvailability: true,
    })),
  ];
  const agenda = visits.flatMap((visit) => visit.technicianIds
    .filter((id) => ids.has(id))
    .map((id) => ({
      requestId: String(visit.requestId),
      requestNumber: visit.folio ?? `Request ${visit.requestId}`,
      technicianId: String(id),
      date: input.date,
      start: californiaClockAt(new Date(visit.startsAt)).time,
      end: californiaClockAt(plusMinutes(visit.endsAt, visit.pickupMinutes)).time,
      windowUncertain: false,
      blocksAvailability: visit.blocksAvailability,
    })));
  const capacity = checkVisitCapacity({
    visit: {
      requestId: String(request.id), label: request.folio, windowStart: input.windowStart,
      workStart: input.workStart, durationMinutes: request.estimated_duration_minutes,
    },
    technicians: uniqueIds.map((id) => ({ id: String(id), name: roster.get(id)?.name ?? "Unknown technician" })),
    agenda: dateCheck.dateIsValid ? agenda : [],
    travelMinutes: input.travelMinutes,
  });
  errors.push(...capacity.errors);
  // A registered appointment reserves capacity: every travel leg must be known
  // (approved 2026-11-05). In a draft this is only a warning.
  for (const warning of capacity.warnings) {
    if (warning.travelPending) (holdOnly ? warnings : errors).push({ field: warning.field, message: warning.message });
  }
  const window = capacity.window;
  if (errors.length || !window) return { errors, warnings };

  const windowStartsAt = californiaInstant(input.date, window.start)!;
  return {
    errors,
    warnings,
    rpcArgs: {
      p_request_id: request.id,
      p_expected_request_updated_at: input.expectedRequestUpdatedAt,
      p_expected_appointment_ids: dayAppointments.map((appointment) => appointment.id),
      p_expected_option_ids: dayHolds.map((hold) => hold.option_id),
      p_appointment: {
        technicianIds: uniqueIds,
        windowStartsAt: windowStartsAt.toISOString(),
        windowEndsAt: californiaInstant(input.date, window.end)!.toISOString(),
        startsAt: californiaInstant(input.date, input.workStart)!.toISOString(),
        endsAt: californiaInstant(input.date, capacity.internalEnd)!.toISOString(),
        pickupMinutes: customerServicePickupMinutes,
        // A moved visit keeps how the old one was accepted (the RPC copies it).
        ...(input.acceptance ? { acceptance: input.acceptance } : {}),
      },
      p_travel: capacity.travelLegs.map((leg: { fromRequestId: string; toRequestId: string; minutes: number }) => ({
        fromRequestId: Number(leg.fromRequestId), toRequestId: Number(leg.toRequestId), minutes: leg.minutes,
      })),
    },
  };
}

export interface TravelLegArg {
  fromRequestId: number;
  toRequestId: number;
  minutes: number;
}

// The RPC writes every leg it receives as MANUAL. A leg whose stored minutes did
// not change is left out so an unchanged Routes API estimate keeps its source.
export function changedTravelLegs(
  legs: TravelLegArg[],
  stored: { from_request_id: number; to_request_id: number; minutes: number }[],
) {
  const storedMinutes = new Map(stored.map((row) => [`${row.from_request_id}>${row.to_request_id}`, Number(row.minutes)]));
  return legs.filter((leg) => storedMinutes.get(`${leg.fromRequestId}>${leg.toRequestId}`) !== leg.minutes);
}

// Postgres error codes from the RPC mapped to HTTP statuses for the planner.
export function statusForDatabaseError(code: string | undefined) {
  if (code === "40001" || code === "40P01" || code === "55000" || code === "23505") return 409;
  if (code === "42501") return 403;
  if (code === "P0002") return 404;
  if (code === "22023" || code === "23514") return 422;
  return 500;
}

// Two people saved at the same moment and the database stopped one of them (40P01, finding 1,
// 8 Dec 2026). Nothing of theirs was saved, so trying again works.
export const SAVED_AT_THE_SAME_TIME =
  "Someone else was saving a change here at the same moment, so nothing was saved. Try again.";

// Finding 10 (22 Dec 2026): the database refused a day because one of its technicians was
// deactivated after it was offered.
export function technicianInactive(error: { code?: string; message: string }) {
  return error.code === "23514" && error.message.startsWith("Technicians must be distinct, active");
}

// The message a refused database call shows: the database's own, except for those cases.
export function databaseErrorMessage(error: { code?: string; message: string }) {
  if (technicianInactive(error)) return "A technician of this day is no longer active. Plan another day.";
  return error.code === "40P01" ? SAVED_AT_THE_SAME_TIME : error.message;
}
