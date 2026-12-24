// The email that tells a Jobsite Superintendent that dates changed on the Calendar and asks to confirm them. Pure:
// production-date-notice-email loads the data and sends it.
//
// It carries no prices. The events the person changed are the ones to confirm; the ones that moved with them are told.

export interface DateChangeItem {
  scheduleId: string;
  stageType: string;
  variant: string;
  lots: string | null;
  from: string;
  to: string;
  main: boolean;
}

export interface DateChangeSnapshot {
  jobCode: string;
  community: string;
  phaseCode: string;
  building: string;
  recipientName: string;
  recipientEmail: string;
  items: DateChangeItem[];
}

export interface DateChangeLinks {
  confirmed: string;
  notReady: string;
}

// The names the emails to the builders already use (calendarContactActions.js of the app).
const EVENT_NAMES: Record<string, string> = {
  "EXT": "Exterior Frames",
  "SHUTTER": "Shutters",
  "DM": "Doors & Molding Drop",
  "HW": "Hardware",
  "EXT INSTALL_ONLY": "Exterior Frames Install Only",
  "DM INSTALL_ONLY": "Doors & Molding Install Only",
  "DM BASEBOARD_INSTALL": "Baseboard Install",
  "HW LOCK_UP": "Lock Up",
  "HW WEATHERSTRIPPING": "Weatherstripping",
};

export function eventName(item: Pick<DateChangeItem, "stageType" | "variant">) {
  return EVENT_NAMES[`${item.stageType} ${item.variant}`] ?? EVENT_NAMES[item.stageType] ?? item.stageType;
}

const dayFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** "Monday, January 11, 2027" */
export function longDate(value: string) {
  return dayFormat.format(new Date(`${value}T12:00:00Z`));
}

/** "1/11" */
export function shortDate(value: string) {
  const [, month, day] = /^\d{4}-(\d{2})-(\d{2})/u.exec(value) ?? [];
  return month ? `${Number(month)}/${Number(day)}` : value;
}

/** "25, 26, 27, 30" → "Lots 25-27, 30". */
export function lotsLabel(lots: string | null) {
  const names = String(lots ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) return "";
  const groups: string[][] = [];
  for (const name of names) {
    const last = groups.at(-1);
    const follows = last && /^\d+$/u.test(name) && Number(name) === Number(last.at(-1)) + 1;
    if (follows) last.push(name);
    else groups.push([name]);
  }
  const text = groups.map((group) => group.length > 2 ? `${group[0]}-${group.at(-1)}` : group.join(", ")).join(", ");
  return `${names.length === 1 ? "Lot" : "Lots"} ${text}`;
}

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function placeOf(snapshot: DateChangeSnapshot) {
  return [`Phase ${snapshot.phaseCode}`, snapshot.building && `Building ${snapshot.building}`].filter(Boolean).join(", ");
}

export function dateChangeSubject(snapshot: DateChangeSnapshot) {
  const changes = snapshot.items.filter((item) => item.main)
    .map((item) => `${eventName(item)} to ${shortDate(item.to)}`).join(", ");
  return `Please confirm new date: ${snapshot.community} ${placeOf(snapshot)} – ${changes}`;
}

export function renderDateChangeEmail(snapshot: DateChangeSnapshot, links: DateChangeLinks) {
  const main = snapshot.items.filter((item) => item.main);
  const following = snapshot.items.filter((item) => !item.main);
  const firstName = snapshot.recipientName.trim().split(/\s+/u)[0] ?? "";
  const greeting = firstName ? `Hello ${firstName},` : "Hello,";
  const intro = `The schedule for ${snapshot.community}, ${placeOf(snapshot)} (Valtrim Job #${snapshot.jobCode}) has ${
    main.length === 1 ? "a new date" : "new dates"
  }. Please confirm ${main.length === 1 ? "it works" : "they work"} for you.`;
  const after = following.length === 0 ? "" : `${
    following.map((item) => `${eventName(item)} would then move to ${longDate(item.to)}`).join("; ")
  }. We will confirm ${following.length === 1 ? "it" : "them"} with you closer to the date.`;

  const text = [
    greeting,
    "",
    intro,
    "",
    ...main.map((item) =>
      [eventName(item), lotsLabel(item.lots)].filter(Boolean).join(" · ")
      + `\nNew date: ${longDate(item.to)} (it was ${longDate(item.from)})`
    ),
    ...(after ? ["", after] : []),
    "",
    `Confirm: ${links.confirmed}`,
    `Choose another date: ${links.notReady}`,
    "",
    "Thank you.",
  ].join("\n");

  const button = (href: string, label: string, colors: string) =>
    `<a href="${escapeHtml(href)}" style="display:inline-block;margin:0 8px 8px 0;padding:13px 22px;border-radius:8px;font-size:15px;font-weight:700;text-decoration:none;${colors}">${label}</a>`;
  const html = `
    <div style="margin:0;padding:28px 12px;background-color:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#1e293b;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:620px;margin:0 auto;border-collapse:separate;">
        <tr><td style="padding:26px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:10px;font-size:15px;line-height:1.55;">
          <p style="margin:0 0 12px;">${escapeHtml(greeting)}</p>
          <p style="margin:0 0 18px;">${escapeHtml(intro)}</p>
          ${
    main.map((item) => `
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 12px;background-color:#f1f5f9;border-radius:8px;">
            <tr><td style="padding:14px 16px;">
              <p style="margin:0;font-weight:700;">${escapeHtml(eventName(item))}</p>
              <p style="margin:0;color:#64748b;font-size:13px;">${escapeHtml(lotsLabel(item.lots))}</p>
              <p style="margin:8px 0 0;font-size:18px;font-weight:700;">${escapeHtml(longDate(item.to))}</p>
              <p style="margin:0;color:#64748b;font-size:13px;">It was ${escapeHtml(longDate(item.from))}</p>
            </td></tr>
          </table>`).join("")
  }
          ${after ? `<p style="margin:0 0 18px;color:#475569;font-size:14px;">${escapeHtml(after)}</p>` : ""}
          <div style="margin:18px 0 6px;">
            ${button(links.confirmed, "Confirm", "background-color:#15803d;color:#ffffff;")}
            ${button(links.notReady, "Choose another date", "background-color:#ffffff;color:#1e293b;border:1px solid #94a3b8;")}
          </div>
          <p style="margin:12px 0 0;color:#64748b;font-size:13px;">You can also reply to this email.</p>
        </td></tr>
      </table>
    </div>`;

  return { subject: dateChangeSubject(snapshot), text, html };
}

/** The answer page, for this kind of email. */
export function dateChangeLinks(publicAppUrl: string, token: string): DateChangeLinks {
  const base = publicAppUrl.trim().replace(/\/+$/u, "");
  if (!/^https?:\/\//iu.test(base)) throw new Error("FOLLOW_UP_PUBLIC_APP_URL must be an HTTP or HTTPS URL.");
  const link = (intent: string) => {
    const url = new URL(`${base}/follow-up/respond`);
    url.searchParams.set("kind", "date-change");
    url.searchParams.set("token", token);
    url.searchParams.set("intent", intent);
    return url.toString();
  };
  return { confirmed: link("confirmed"), notReady: link("not-ready") };
}

export type SendMode = "LIVE" | "LOCAL" | "OFF";

/**
 * LIVE sends. LOCAL records the email without sending it and gives the answer link back, to try the whole thing on
 * a developer's machine: it only exists while the app's address is this computer. Anything else is OFF.
 */
export function dateChangeMode(value: string | undefined, publicAppUrl: string | undefined): SendMode {
  const mode = String(value ?? "").trim().toUpperCase();
  if (mode === "LIVE") return "LIVE";
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/iu.test(String(publicAppUrl ?? "").trim());
  return mode === "LOCAL" && isLocal ? "LOCAL" : "OFF";
}
