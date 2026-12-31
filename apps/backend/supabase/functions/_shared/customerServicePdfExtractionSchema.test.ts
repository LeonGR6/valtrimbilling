import { assertEquals, assertThrows } from "@std/assert";
import {
  customerServicePdfExtractionJsonSchema,
  CustomerServicePdfExtractionValidationError,
  parseCustomerServicePdfExtraction,
} from "./customerServicePdfExtractionSchema.ts";

function warrantyRequestFixture(): Record<string, unknown> {
  return {
    schemaVersion: "1.0",
    document: {
      documentType: "HOMEOWNER_WARRANTY_REQUEST",
      issuerName: "Example Builder",
      documentTitle: "Homeowner Warranty Request Form",
      workOrderNumbers: [],
      orderDate: null,
      scheduledDate: "2026-10-12",
      sourceEmailSentDate: "2026-10-12",
      sourceEmailFrom: null,
      sourceEmailSubject: null,
    },
    property: {
      builderName: "Example Builder",
      communityName: "Iris",
      lotNumber: "19",
      model: null,
      address: {
        street: "100 Example Lane",
        unit: null,
        city: "Valencia",
        state: "CA",
        postalCode: null,
        formatted: "100 Example Lane, Valencia, CA",
      },
      coordinates: {
        raw: null,
        latitude: null,
        longitude: null,
      },
    },
    contacts: [
      {
        role: "HOMEOWNER",
        name: "Example Homeowner",
        phones: [{ type: "MOBILE", number: "(951) 555-0100" }],
        email: "homeowner@example.com",
        sourceLabel: "Owner(s)",
        sourcePage: 1,
      },
    ],
    serviceItems: [
      {
        sourceItemNumber: "1",
        description: "Bedroom door does not close or lock.",
        requestedAction: null,
        location: "Upstairs bedroom",
        assignedVendor: "Val Trim",
        assignedToValtrim: true,
        sourceCategory: null,
        suggestedServiceKind: "Adjustment",
        suggestedWorkType: "Doors",
        suggestedServiceTask: "GENERAL_FIX",
        sourcePage: 1,
        reviewReasons: [
          "Confirm whether the lock or door alignment is the cause.",
        ],
      },
      {
        sourceItemNumber: "2",
        description: "Bathroom sink stopper is not working.",
        requestedAction: null,
        location: "Bathroom",
        assignedVendor: "Example Plumbing",
        assignedToValtrim: false,
        sourceCategory: "Plumbing",
        suggestedServiceKind: null,
        suggestedWorkType: null,
        suggestedServiceTask: null,
        sourcePage: 1,
        reviewReasons: [],
      },
    ],
    warnings: ["Coordinates were not present in the document."],
  };
}

function workOrderFixture(): Record<string, unknown> {
  return {
    schemaVersion: "1.0",
    document: {
      documentType: "WORK_ORDER",
      issuerName: "Example Residential",
      documentTitle: "Example Towns Warranty",
      workOrderNumbers: ["2222050W", "00001020"],
      orderDate: "2026-09-10",
      scheduledDate: null,
      sourceEmailSentDate: null,
      sourceEmailFrom: null,
      sourceEmailSubject: null,
    },
    property: {
      builderName: null,
      communityName: "Example Townhomes",
      lotNumber: "000250",
      model: "05MAG",
      address: {
        street: "200 Sample Avenue",
        unit: null,
        city: "Arcadia",
        state: "CA",
        postalCode: "91006",
        formatted: "200 Sample Avenue, Arcadia, CA 91006",
      },
      coordinates: {
        raw: null,
        latitude: null,
        longitude: null,
      },
    },
    contacts: [
      {
        role: "HOMEOWNER",
        name: "Example Owner",
        phones: [],
        email: null,
        sourceLabel: "Work At",
        sourcePage: 1,
      },
      {
        role: "PRIMARY_CONTACT",
        name: "Example Contact",
        phones: [
          { type: "HOME", number: "8585550100" },
          { type: "WORK", number: "(858) 555-0192" },
        ],
        email: "contact@example.com",
        sourceLabel: "Contact",
        sourcePage: 1,
      },
    ],
    serviceItems: [
      {
        sourceItemNumber: "0001",
        description: "Door gets stuck at the top left side of the frame.",
        requestedAction: null,
        location: "Primary bedroom",
        assignedVendor: "Valtrim Inc.",
        assignedToValtrim: true,
        sourceCategory: "Hardware",
        suggestedServiceKind: "Adjustment",
        suggestedWorkType: "Hardware",
        suggestedServiceTask: "GENERAL_FIX",
        sourcePage: 1,
        reviewReasons: [
          "The document does not explicitly request replacement.",
        ],
      },
    ],
    warnings: [
      "The issuer is visible, but the document's Builder field is blank.",
      "Coordinates were not present in the document.",
    ],
  };
}

Deno.test("parses a warranty request with multiple vendor-assigned service items", () => {
  const parsed = parseCustomerServicePdfExtraction(warrantyRequestFixture());

  assertEquals(parsed.serviceItems.length, 2);
  assertEquals(parsed.serviceItems[0].assignedToValtrim, true);
  assertEquals(parsed.serviceItems[1].assignedToValtrim, false);
  assertEquals(parsed.property.coordinates.latitude, null);
  assertEquals(parsed.document.sourceEmailSentDate, "2026-10-12");
});

Deno.test("a document date with its time, in US form or with the month name is read as that day", () => {
  const baseWarnings = parseCustomerServicePdfExtraction(warrantyRequestFixture()).warnings.length;
  const withDate = (sourceEmailSentDate: unknown) => {
    const fixture = warrantyRequestFixture();
    (fixture.document as Record<string, unknown>).sourceEmailSentDate = sourceEmailSentDate;
    return parseCustomerServicePdfExtraction(fixture);
  };
  for (
    const value of [
      "2026-10-19",
      "2026-10-19T17:15:00",
      "2026-10-19 17:15",
      "10/19/2026",
      "10/19/26",
      "Monday, October 19, 2026 5:15 PM",
      "Oct. 19, 2026",
      "October 19th, 2026",
    ]
  ) {
    const parsed = withDate(value);
    assertEquals(parsed.document.sourceEmailSentDate, "2026-10-19", value);
    assertEquals(parsed.warnings.length, baseWarnings, value);
  }
});

Deno.test("a document date with a time zone is read as the California day, not the UTC one (M4)", () => {
  const baseWarnings = parseCustomerServicePdfExtraction(warrantyRequestFixture()).warnings.length;
  for (
    const value of [
      // 5:15 PM on 19 Oct in California is already 20 Oct in UTC.
      "2026-10-20T00:15:00Z",
      "2026-10-20T00:15:00.000Z",
      "2026-10-20 00:15z",
      "2026-10-20T00:15:00+00:00",
      "2026-10-20T00:15+0000",
      "2026-10-19T17:15:00-07:00",
      // 11:59 PM on 19 Oct in California is 20 Oct in UTC as well.
      "2026-10-20T06:59:00Z",
    ]
  ) {
    const fixture = warrantyRequestFixture();
    (fixture.document as Record<string, unknown>).sourceEmailSentDate = value;
    const parsed = parseCustomerServicePdfExtraction(fixture);
    assertEquals(parsed.document.sourceEmailSentDate, "2026-10-19", value);
    assertEquals(parsed.warnings.length, baseWarnings, value);
  }
  // Winter (PST): an email sent at 5:30 PM on 7 Dec is 01:30 UTC on 8 Dec.
  const winter = warrantyRequestFixture();
  (winter.document as Record<string, unknown>).sourceEmailSentDate = "2026-12-08T01:30:00Z";
  assertEquals(parseCustomerServicePdfExtraction(winter).document.sourceEmailSentDate, "2026-12-07");
  // Morning in UTC is still the same day in California.
  const morning = warrantyRequestFixture();
  (morning.document as Record<string, unknown>).sourceEmailSentDate = "2026-12-08T16:00:00Z";
  assertEquals(parseCustomerServicePdfExtraction(morning).document.sourceEmailSentDate, "2026-12-08");
});

Deno.test("an unreadable document date is left empty with a warning instead of failing the import", () => {
  const baseWarnings = parseCustomerServicePdfExtraction(warrantyRequestFixture()).warnings.length;
  for (const value of ["lunes, 19 de octubre de 2026", "2026-02-30", "2026-02-30T01:00:00Z", "13/45/2026", "yesterday", 20261019]) {
    const fixture = warrantyRequestFixture();
    (fixture.document as Record<string, unknown>).sourceEmailSentDate = value;
    const parsed = parseCustomerServicePdfExtraction(fixture);
    assertEquals(parsed.document.sourceEmailSentDate, null, String(value));
    assertEquals(parsed.warnings.length, baseWarnings + 1, String(value));
    const added = parsed.warnings[baseWarnings];
    assertEquals(added.startsWith("The document.sourceEmailSentDate could not be read ("), true);
    assertEquals(added.endsWith("); it was left empty for review."), true);
  }
  // Empty text is simply no date.
  const fixture = warrantyRequestFixture();
  (fixture.document as Record<string, unknown>).orderDate = "  ";
  assertEquals(parseCustomerServicePdfExtraction(fixture).document.orderDate, null);
  assertEquals(parseCustomerServicePdfExtraction(fixture).warnings.length, baseWarnings);
});

Deno.test("preserves partial contacts, leading-zero lots and multiple work-order numbers", () => {
  const parsed = parseCustomerServicePdfExtraction(workOrderFixture());

  assertEquals(parsed.property.builderName, null);
  assertEquals(parsed.property.lotNumber, "000250");
  assertEquals(parsed.document.workOrderNumbers, ["2222050W", "00001020"]);
  assertEquals(parsed.contacts[0].phones, []);
  assertEquals(parsed.contacts[1].role, "PRIMARY_CONTACT");
});

Deno.test("an empty or too long text never rejects the whole email (finding 12)", () => {
  const fixture = warrantyRequestFixture();
  const before = parseCustomerServicePdfExtraction(structuredClone(fixture));
  const document = fixture.document as Record<string, unknown>;
  const property = fixture.property as Record<string, Record<string, unknown>>;
  const contact = (fixture.contacts as Array<Record<string, unknown>>)[0];
  const item = (fixture.serviceItems as Array<Record<string, unknown>>)[0];
  document.documentTitle = "  ";
  document.workOrderNumbers = ["", "W-1", ...Array(25).fill("W-2")];
  property.address.unit = "";
  contact.phones = [{ type: "MOBILE", number: "" }, { type: "HOME", number: "(951) 555-0100" }];
  contact.email = `${"a".repeat(200)}@example.com`;
  item.location = "";
  item.suggestedWorkType = "";
  // The cut falls in the middle of the emoji.
  item.description = `${"d".repeat(3999)}🔧 and more`;
  item.reviewReasons = ["", "Check the size"];
  const parsed = parseCustomerServicePdfExtraction(fixture);
  assertEquals(parsed.document.documentTitle, null);
  assertEquals(parsed.document.workOrderNumbers.length, 20);
  assertEquals(parsed.document.workOrderNumbers[0], "W-1");
  assertEquals(parsed.property.address.unit, null);
  assertEquals(parsed.contacts[0].phones, [{ type: "HOME", number: "(951) 555-0100" }]);
  assertEquals(parsed.contacts[0].email, null);
  assertEquals(parsed.serviceItems[0].location, null);
  assertEquals(parsed.serviceItems[0].suggestedWorkType, null);
  assertEquals(parsed.serviceItems[0].description, "d".repeat(3999));
  assertEquals(parsed.serviceItems[0].reviewReasons, ["Check the size"]);
  // Only what was cut leaves a note; an empty field is just pending.
  assertEquals(parsed.warnings.slice(before.warnings.length), [
    "The document.workOrderNumbers had more than 20 values; only the first ones were kept. Check the original.",
    "The contacts[0].email was longer than 200 characters; it was left empty. Check the original.",
    "The serviceItems[0].description was longer than 4000 characters; only its beginning was kept. Check the original.",
  ]);
  // Read again from what was saved, it stays the same.
  assertEquals(parseCustomerServicePdfExtraction(structuredClone(parsed)), parsed);
});

Deno.test("the notes about cut texts are never left out by the model's own warnings", () => {
  const fixture = warrantyRequestFixture();
  fixture.warnings = Array.from({ length: 60 }, (_, index) => `Warning ${index}`);
  (fixture.document as Record<string, unknown>).documentTitle = "t".repeat(251);
  const { warnings } = parseCustomerServicePdfExtraction(fixture);
  assertEquals([warnings.length, warnings[0], warnings[48]], [50, "Warning 0", "Warning 48"]);
  assertEquals(
    warnings[49],
    "The document.documentTitle was longer than 250 characters; only its beginning was kept. Check the original.",
  );
});

Deno.test("rejects catalog suggestions outside the current New Request options", () => {
  const fixture = warrantyRequestFixture();
  const item = (fixture.serviceItems as Array<Record<string, unknown>>)[0];
  item.suggestedWorkType = "Plumbing";

  assertThrows(
    () => parseCustomerServicePdfExtraction(fixture),
    CustomerServicePdfExtractionValidationError,
    "serviceItems[0].suggestedWorkType",
  );
});

Deno.test("rejects invented or invalid coordinates instead of silently accepting them", () => {
  const fixture = workOrderFixture();
  const property = fixture.property as Record<string, unknown>;
  const coordinates = property.coordinates as Record<string, unknown>;
  coordinates.latitude = 120;

  assertThrows(
    () => parseCustomerServicePdfExtraction(fixture),
    CustomerServicePdfExtractionValidationError,
    "property.coordinates.latitude",
  );
});

Deno.test("rejects unexpected properties so the extraction contract cannot drift", () => {
  const fixture = workOrderFixture();
  fixture.unreviewedModelOutput = "not allowed";

  assertThrows(
    () => parseCustomerServicePdfExtraction(fixture),
    CustomerServicePdfExtractionValidationError,
    "root.unreviewedModelOutput is not allowed",
  );
});

Deno.test("exports a strict JSON schema with arrays for contacts and service items", () => {
  const schema = customerServicePdfExtractionJsonSchema as {
    additionalProperties: boolean;
    required: string[];
    properties: Record<string, { type?: string }>;
  };

  assertEquals(schema.additionalProperties, false);
  assertEquals(schema.required, [
    "schemaVersion",
    "document",
    "property",
    "contacts",
    "serviceItems",
    "warnings",
  ]);
  assertEquals(schema.properties.contacts.type, "array");
  assertEquals(schema.properties.serviceItems.type, "array");
});
