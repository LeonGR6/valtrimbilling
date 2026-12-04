// The email that tells the people who do the work that an Extra / Change Order was approved: the Job
// Coordinator and Scheduling of the Job get each Lot (or place) with its Scope of Work, and its Phase,
// Building and Plan Type when they are on file. Pure: the Edge Function loads the data with the signed-in
// user's permissions and passes it in, so nothing here touches the network.
//
// The message is HTML with a plain-text twin, has no attachment, no link back to the application and no
// amounts: who does the work only needs to know where it is and what it is.

export interface ApprovedEmailRecipient {
  role: string;
  name: string;
  email: string;
}

export interface ApprovedEmailContact {
  name: string;
  email: string;
}

// One line of the Extra / CO, as the Edge Function loads it. Never its amount.
export interface ApprovedEmailLine {
  lotNumber: string;
  // Only on a line without a Lot: where it is, in words ("Sales Office").
  location: string;
  phaseCode: string;
  building: string;
  planCode: string;
  scopeOfWork: string;
}

// What a "Specific Plan Types" Extra / CO does to the Lots of a Plan added to the Job later.
export interface ApprovedEmailPlanRule {
  planCode: string;
  scopeOfWork: string;
}

export interface ApprovedEmailSource {
  number: string;
  internalNumber: string;
  poCoNumber: string;
  requestedBy: string;
  jobCode: string;
  community: string;
  builderName: string;
  // Who sends it (the signed-in user), and when.
  sentBy: string;
  sentOn: string;
  // Null when the Job has nobody in that role; an empty email means no email on file.
  jobCoordinator: ApprovedEmailContact | null;
  scheduling: ApprovedEmailContact | null;
  lines: ApprovedEmailLine[];
  planRules: ApprovedEmailPlanRule[];
}

export interface ApprovedEmailSnapshot {
  number: string;
  internalNumber: string;
  poCoNumber: string;
  requestedBy: string;
  jobCode: string;
  community: string;
  builderName: string;
  sentBy: string;
  sentOn: string;
  // Who it starts addressed to: the Job Coordinator and Scheduling that have an email.
  recipients: ApprovedEmailRecipient[];
  // The roles that should receive it but have no email on file.
  missingRoles: string[];
  // The Lots by Phase, Building and number, then the lines without a Lot by their place.
  lines: ApprovedEmailLine[];
  planRules: ApprovedEmailPlanRule[];
  // A column is shown only when some line has it.
  columns: { phase: boolean; building: boolean; plan: boolean };
}

export interface ApprovedEmailDraft {
  key: string;
  label: string;
  subject: string;
  recipients: ApprovedEmailRecipient[];
}

export interface RenderedApprovedEmail {
  subject: string;
  text: string;
  html: string;
}

// --- From loaded rows to the snapshot ----------------------------------------------------------

/** "2" from "Phase 2", "PH 2" kept as written: only the word is dropped, the column already says Phase. */
function phaseValue(value: string) {
  return value.trim().replace(/^PHASE[\s#:\-.]*/iu, "").trim();
}

// A Phase can have no Building, and some store a placeholder like "." for it.
function buildingValue(value: string) {
  const code = value.trim().replace(/^BUILDING[\s#:\-.]*/iu, "").trim();
  return /[A-Za-z0-9]/u.test(code) ? code : "";
}

function planValue(value: string) {
  return value.trim().replace(/^PLAN[\s#:\-.]*/iu, "").trim();
}

const naturally = (left: string, right: string) =>
  left.localeCompare(right, "en", { numeric: true });

const clean = (value: string) => value.replace(/\s+/gu, " ").trim();

function recipientsOf(source: ApprovedEmailSource) {
  const recipients: ApprovedEmailRecipient[] = [];
  const missingRoles: string[] = [];
  const roles: [string, ApprovedEmailContact | null][] = [
    ["Job Coordinator", source.jobCoordinator],
    ["Scheduling", source.scheduling],
  ];
  for (const [role, contact] of roles) {
    const email = contact?.email.trim().toLowerCase() ?? "";
    if (!contact || !email) {
      missingRoles.push(role);
      continue;
    }
    // The same person in both roles gets it once.
    const same = recipients.find((recipient) => recipient.email === email);
    if (same) same.role = `${same.role} and ${role}`;
    else recipients.push({ role, name: clean(contact.name), email });
  }
  return { recipients, missingRoles };
}

/** Puts the lines in the order they are read in and decides who should get the email. */
export function buildChangeOrderApprovedSnapshot(
  source: ApprovedEmailSource,
): ApprovedEmailSnapshot {
  const lines = source.lines
    .map((line) => {
      const lotNumber = line.lotNumber.trim();
      return {
        lotNumber,
        location: lotNumber ? "" : clean(line.location),
        phaseCode: phaseValue(line.phaseCode),
        building: buildingValue(line.building),
        planCode: lotNumber ? planValue(line.planCode) : "",
        scopeOfWork: line.scopeOfWork.trim(),
      };
    })
    .sort((a, b) =>
      Number(!a.lotNumber) - Number(!b.lotNumber) ||
      naturally(a.phaseCode, b.phaseCode) ||
      naturally(a.building, b.building) ||
      naturally(a.lotNumber, b.lotNumber) ||
      naturally(a.location, b.location)
    );

  const planRules = source.planRules
    .map((rule) => ({
      planCode: planValue(rule.planCode),
      scopeOfWork: rule.scopeOfWork.trim(),
    }))
    .filter((rule) => rule.planCode && rule.scopeOfWork)
    .sort((a, b) => naturally(a.planCode, b.planCode));

  return {
    number: source.number,
    internalNumber: source.internalNumber,
    poCoNumber: clean(source.poCoNumber),
    requestedBy: clean(source.requestedBy),
    jobCode: source.jobCode,
    community: clean(source.community),
    builderName: clean(source.builderName),
    sentBy: source.sentBy,
    sentOn: source.sentOn,
    ...recipientsOf(source),
    lines,
    planRules,
    columns: {
      phase: lines.some((line) => line.phaseCode),
      building: lines.some((line) => line.building),
      plan: lines.some((line) => line.planCode),
    },
  };
}

// --- The message ---------------------------------------------------------------------------------

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

function counts(snapshot: ApprovedEmailSnapshot) {
  const others = snapshot.lines.filter((line) => !line.lotNumber).length;
  return { lots: snapshot.lines.length - others, others };
}

/** "3 lots", "1 line without a lot", "2 lots and 1 other line". */
function whatItCovers(snapshot: ApprovedEmailSnapshot) {
  const { lots, others } = counts(snapshot);
  if (others === 0) return plural(lots, "lot", "lots");
  if (lots === 0) {
    return plural(others, "line without a lot", "lines without a lot");
  }
  return `${plural(lots, "lot", "lots")} and ${
    plural(others, "other line", "other lines")
  }`;
}

export function changeOrderApprovedSubject(snapshot: ApprovedEmailSnapshot) {
  return [
    `Approved: Extra / Change Order ${snapshot.number}`,
    `Job #${snapshot.jobCode}`,
    snapshot.community,
  ].filter(Boolean).join(" · ");
}

/** The heading of the email: "Extra / Change Order approved · #1247 · Rancho Madrina". */
export function changeOrderApprovedTitle(snapshot: ApprovedEmailSnapshot) {
  return [
    "Extra / Change Order approved",
    `#${snapshot.jobCode}`,
    snapshot.community,
  ].filter(Boolean).join(" · ");
}

/** The email to review: the Job Coordinator and Scheduling of the Job, only as a default. */
export function buildChangeOrderApprovedDraft(
  snapshot: ApprovedEmailSnapshot,
): ApprovedEmailDraft {
  return {
    key: "change-order-approved",
    label: "Extra / Change Order approved",
    subject: changeOrderApprovedSubject(snapshot),
    recipients: snapshot.recipients,
  };
}

function intro(snapshot: ApprovedEmailSnapshot) {
  return `This Extra / Change Order was approved. It covers ${
    whatItCovers(snapshot)
  }; the work for each one is below.`;
}

const hasOtherLines = (snapshot: ApprovedEmailSnapshot) =>
  snapshot.lines.some((line) => !line.lotNumber);

const lotHeading = (snapshot: ApprovedEmailSnapshot) =>
  counts(snapshot).lots === 0
    ? "Place"
    : hasOtherLines(snapshot)
    ? "Lot / Place"
    : "Lot";

const CELL =
  "padding:10px 14px;color:#1e293b;font-size:14px;vertical-align:top;";
const HEAD =
  "padding:11px 14px;border-bottom:1px solid #cbd5e1;color:#475569;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.35px;white-space:nowrap;";
const LABEL =
  "padding:0 18px 8px 0;color:#64748b;font-size:12px;text-transform:uppercase;letter-spacing:0.4px;vertical-align:top;";
const VALUE =
  "padding:0 0 8px;color:#1e293b;font-size:14px;font-weight:700;vertical-align:top;";

const dash = (value: string) => escapeHtml(value || "—");

function linesHtml(snapshot: ApprovedEmailSnapshot) {
  const { columns } = snapshot;
  const head = [
    columns.phase ? "Phase" : "",
    columns.building ? "Building" : "",
    lotHeading(snapshot),
    columns.plan ? "Plan Type" : "",
    "Scope of Work",
  ].filter(Boolean)
    .map((label) => `<th align="left" style="${HEAD}">${label}</th>`)
    .join("");

  const rows = snapshot.lines.map((line, index) => {
    const last = index === snapshot.lines.length - 1;
    const border = last ? "" : "border-bottom:1px solid #e2e8f0;";
    const cells = [
      columns.phase
        ? `<td style="width:70px;${CELL}${border}">${dash(line.phaseCode)}</td>`
        : "",
      columns.building
        ? `<td style="width:80px;${CELL}${border}">${dash(line.building)}</td>`
        : "",
      `<td style="width:120px;${CELL}${border}font-weight:700;">${
        escapeHtml(line.lotNumber ? `Lot ${line.lotNumber}` : line.location || "—")
      }</td>`,
      columns.plan
        ? `<td style="width:90px;${CELL}${border}">${dash(line.planCode)}</td>`
        : "",
      `<td style="${CELL}${border}white-space:pre-wrap;">${
        escapeHtml(line.scopeOfWork)
      }</td>`,
    ].join("");
    return `
                <tr style="background-color:${
      index % 2 === 0 ? "#ffffff" : "#f8fafc"
    };">${cells}</tr>`;
  }).join("");

  return `
            <table width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border:1px solid #e2e8f0;border-radius:8px;border-collapse:separate;border-spacing:0;overflow:hidden;">
              <thead>
                <tr style="background-color:#f1f5f9;">${head}</tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>`;
}

function planRulesHtml(snapshot: ApprovedEmailSnapshot) {
  if (snapshot.planRules.length === 0) return "";
  const rows = snapshot.planRules.map((rule, index) => {
    const last = index === snapshot.planRules.length - 1;
    const border = last ? "" : "border-bottom:1px solid #e2e8f0;";
    return `
                <tr>
                  <td style="width:120px;${CELL}${border}font-weight:700;">Plan ${
      escapeHtml(rule.planCode)
    }</td>
                  <td style="${CELL}${border}white-space:pre-wrap;">${
      escapeHtml(rule.scopeOfWork)
    }</td>
                </tr>`;
  }).join("");
  return `
            <p style="margin:18px 0 8px;color:#334155;font-size:14px;line-height:1.5;">The same work applies to every Lot of ${
    snapshot.planRules.length === 1 ? "this Plan" : "these Plans"
  } added to the Job later:</p>
            <table width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border:1px solid #e2e8f0;border-radius:8px;border-collapse:separate;border-spacing:0;overflow:hidden;">
              <thead>
                <tr style="background-color:#f1f5f9;">
                  <th align="left" style="${HEAD}">Plan Type</th>
                  <th align="left" style="${HEAD}">Scope of Work</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>`;
}

function textLine(snapshot: ApprovedEmailSnapshot, line: ApprovedEmailLine) {
  const { columns } = snapshot;
  return [
    columns.phase ? `Phase ${line.phaseCode || "—"}` : "",
    columns.building ? `Building ${line.building || "—"}` : "",
    line.lotNumber ? `Lot ${line.lotNumber}` : line.location || "—",
    columns.plan ? `Plan ${line.planCode || "—"}` : "",
    line.scopeOfWork,
  ].filter(Boolean).join("\t");
}

export function renderChangeOrderApprovedEmail(
  snapshot: ApprovedEmailSnapshot,
): RenderedApprovedEmail {
  const subject = changeOrderApprovedSubject(snapshot);
  const title = changeOrderApprovedTitle(snapshot);
  const introText = intro(snapshot);
  const internal = snapshot.internalNumber &&
      snapshot.internalNumber !== snapshot.number
    ? snapshot.internalNumber
    : "";

  const text = [
    title,
    `Builder: ${snapshot.builderName}`,
    `Community: ${snapshot.community}`,
    `Job: #${snapshot.jobCode}`,
    `Extra / Change Order: ${snapshot.number}${internal ? ` (${internal})` : ""}`,
    ...(snapshot.poCoNumber ? [`PO / CO #: ${snapshot.poCoNumber}`] : []),
    ...(snapshot.requestedBy ? [`Requested by: ${snapshot.requestedBy}`] : []),
    "",
    introText,
    "",
    ...snapshot.lines.map((line) => textLine(snapshot, line)),
    ...(snapshot.planRules.length > 0
      ? [
        "",
        "The same work applies to every Lot of these Plans added to the Job later:",
        ...snapshot.planRules.map((rule) =>
          `Plan ${rule.planCode}\t${rule.scopeOfWork}`
        ),
      ]
      : []),
    "",
    `Sent by ${snapshot.sentBy} on ${snapshot.sentOn}.`,
  ].join("\n");

  // The facts come in pairs, two to a row; what is not on file is left out.
  const facts: [string, string][] = [
    ["Builder", escapeHtml(snapshot.builderName)],
    ["Community", escapeHtml(snapshot.community)],
    ["Job", `#${escapeHtml(snapshot.jobCode)}`],
    [
      "Extra / CO",
      `${escapeHtml(snapshot.number)}${
        internal
          ? ` <span style="color:#64748b;font-weight:400;">(${
            escapeHtml(internal)
          })</span>`
          : ""
      } <span style="display:inline-block;margin-left:6px;padding:1px 8px;border-radius:999px;background-color:#dcfce7;color:#166534;font-size:11px;font-weight:700;">Approved</span>`,
    ],
    ["PO / CO #", escapeHtml(snapshot.poCoNumber)],
    ["Requested by", escapeHtml(snapshot.requestedBy)],
  ].filter(([, value]) => value && value !== "#") as [string, string][];
  const factRows = [];
  for (let index = 0; index < facts.length; index += 2) {
    const [left, right] = [facts[index], facts[index + 1]];
    factRows.push(`
              <tr>
                <td style="${LABEL}">${left[0]}</td>
                <td ${right ? "" : 'colspan="3" '}style="${VALUE}">${left[1]}</td>${
      right
        ? `
                <td style="${LABEL}padding-left:28px;">${right[0]}</td>
                <td style="${VALUE}">${right[1]}</td>`
        : ""
    }
              </tr>`);
  }

  const html = `
    <div style="margin:0;padding:28px 12px;background-color:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#1e293b;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:820px;margin:0 auto;border-collapse:separate;">
        <tr>
          <td style="padding:24px 26px;background-color:#2563eb;border-radius:10px 10px 0 0;">
            <p style="margin:0 0 5px;color:#dbeafe;font-size:12px;font-weight:700;letter-spacing:0.7px;text-transform:uppercase;">ValtrimBilling</p>
            <h1 style="margin:0;color:#ffffff;font-size:24px;line-height:1.3;font-weight:700;">${
    escapeHtml(title)
  }</h1>
          </td>
        </tr>
        <tr>
          <td style="padding:22px 26px 8px;background-color:#ffffff;border-right:1px solid #e2e8f0;border-left:1px solid #e2e8f0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">${
    factRows.join("")
  }
            </table>
            <p style="margin:12px 0 6px;color:#334155;font-size:14px;line-height:1.5;">${
    escapeHtml(introText)
  }</p>
          </td>
        </tr>
        <tr>
          <td style="padding:8px 26px 20px;background-color:#ffffff;border-right:1px solid #e2e8f0;border-left:1px solid #e2e8f0;">${
    linesHtml(snapshot)
  }${planRulesHtml(snapshot)}
          </td>
        </tr>
        <tr>
          <td style="padding:0 26px 22px;background-color:#ffffff;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 10px 10px;">
            <p style="margin:0;color:#64748b;font-size:12px;">Sent by ${
    escapeHtml(snapshot.sentBy)
  } on ${escapeHtml(snapshot.sentOn)}.</p>
          </td>
        </tr>
      </table>
    </div>`;

  return { subject, text, html };
}
