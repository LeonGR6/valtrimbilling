import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  dateChangeLinks,
  dateChangeMode,
  type DateChangeSnapshot,
  eventName,
  lotsLabel,
  renderDateChangeEmail,
} from "./dateChangeEmail.ts";

const snapshot: DateChangeSnapshot = {
  jobCode: "100", community: "OAK", phaseCode: "1", building: "5",
  recipientName: "Dana Sample", recipientEmail: "dana@example.com",
  items: [
    { scheduleId: "2", stageType: "DM", variant: "BASE", lots: "25, 26, 27, 30", from: "2026-12-29", to: "2027-01-11", main: true },
    { scheduleId: "3", stageType: "HW", variant: "BASE", lots: "25, 26, 27, 30", from: "2027-01-12", to: "2027-01-18", main: false },
  ],
};
const links = dateChangeLinks("https://app.example.com/", "abc.def");

Deno.test("the email asks to confirm what changed and only tells what follows", () => {
  const { subject, text, html } = renderDateChangeEmail(snapshot, links);
  assertEquals(subject, "Please confirm new date: OAK Phase 1, Building 5 – Doors & Molding Drop to 1/11");
  assertStringIncludes(text, "Hello Dana,");
  assertStringIncludes(text, "Doors & Molding Drop · Lots 25-27, 30\nNew date: Monday, January 11, 2027 (it was Tuesday, December 29, 2026)");
  assertStringIncludes(text, "Hardware would then move to Monday, January 18, 2027. We will confirm it with you closer to the date.");
  assertStringIncludes(html, "kind=date-change&amp;token=abc.def&amp;intent=not-ready");
  assertEquals(/\$\d/u.test(text), false);
});

Deno.test("names from the database cannot add HTML", () => {
  const { html } = renderDateChangeEmail({ ...snapshot, community: "<b>OAK</b>" }, links);
  assertEquals(html.includes("<b>OAK"), false);
});

Deno.test("Lots and events are written for the builder", () => {
  assertEquals(lotsLabel("7"), "Lot 7");
  assertEquals(lotsLabel("12.1, 14, 15"), "Lots 12.1, 14, 15");
  assertEquals(lotsLabel(null), "");
  assertEquals(eventName({ stageType: "DM", variant: "DIVISION" }), "Doors & Molding Drop");
  assertEquals(eventName({ stageType: "HW", variant: "WEATHERSTRIPPING" }), "Weatherstripping");
});

Deno.test("nothing is sent unless it is turned on, and LOCAL only exists on this computer", () => {
  assertEquals(dateChangeMode(undefined, "https://app.example.com"), "OFF");
  assertEquals(dateChangeMode("live", "https://app.example.com"), "LIVE");
  assertEquals(dateChangeMode("LOCAL", "http://localhost:5178"), "LOCAL");
  assertEquals(dateChangeMode("LOCAL", "https://app.example.com"), "OFF");
  assertEquals(dateChangeMode("LOCAL", "http://localhost.example.com"), "OFF");
});
