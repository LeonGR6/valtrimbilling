import { assert, assertEquals } from "@std/assert";
import { checkPriceList } from "./priceListCheck.ts";
import { mergeCodeLists, readWithCode } from "./priceListCodeReader.ts";
import { readCsv } from "./priceListExcel.ts";
import { EMPTY_SETTINGS } from "./priceListTypes.ts";

// Sample data only: invented project, codes and prices in the layout builders export.

const COLUMNS = "Product Code,PO Description,Model,Model Description,Elevation,UofM,QTY,Unit Price,Amount,Draws,Draws";
const file = (name: string, craft: string, rows: string[]) =>
  readWithCode(readCsv([",Model SubContract Download", "Project:,111A Sample Oak", `Craft Code:,${craft}`, "", COLUMNS, ...rows].join("\n"), name), name)!;

const TRIM = file("Trim.csv", "FNSHTRM,Finish Trim Interior", [
  "0000Base,Base Model,01OAK,1,A,EA,1,1000,1000,0.15,0.85",
  "0000Base,Base Model,01OAK,1,B,EA,1,1100,1100,0.15,0.85",
  "0000Base,Base Model,05OAK,5,ADA,EA,1,2000,2000,0.15,0.85",
  "OPTX000100,Extra door,01OAK,1,A,EA,1,50,50,,1",
  "OPTX000200,Reverse plan,*,,*,EA,1,0,0,,1",
  "OPTX000300,Every elevation,01OAK,1,*,EA,1,7,7,,1",
]);
const HARDWARE = file("Hardware.csv", "FNSHHDWR,Hardware", [
  "0000Base,Base Model,01OAK,1,A,EA,1,200,200",
  "0000Base,Base Model,01OAK,1,B,EA,1,210,210",
  "0000Base,Base Model,05OAK,5,ADA,EA,1,300,300",
  "OPTX000100,Extra door hardware,01OAK,1,A,EA,1,9.5,9.5",
  "OPTX000400,Black levers,01OAK,1,A,EA,1,80,80",
]);

Deno.test("the trim and hardware files of a builder make one price list", () => {
  assertEquals([TRIM.reader, TRIM.hardware, HARDWARE.hardware], ["Model SubContract Download", false, true]);
  // The order of the files does not matter.
  for (const reads of [[TRIM, HARDWARE], [HARDWARE, TRIM]]) {
    const { list } = checkPriceList(mergeCodeLists(reads), EMPTY_SETTINGS, { separateHardware: true });
    assertEquals(
      list.rows.map((row) => [row.plan, row.option, row.price, row.hardware_price]),
      [
        ["1A", "", "1000.00", "200.00"],
        ["1A", "OPTX000100", "59.50", null],
        ["1A", "OPTX000300", "7.00", null],
        ["1A", "OPTX000400", "80.00", null],
        ["1B", "", "1100.00", "210.00"],
        ["1B", "OPTX000300", "7.00", null],
        ["5-ADA", "", "2000.00", "300.00"],
      ],
    );
    const added = list.rows[1];
    assertEquals(added.description, "Extra door");
    // A note, not something to review.
    assertEquals(added.check, "");
    assertEquals(added.flags, [{ level: "info", message: "Trim 50.00 + hardware 9.50" }]);
    assert(added.source.includes("Trim.csv") && added.source.includes(" + Hardware.csv"));
    assertEquals(list.removed.map((row) => [row.plan, row.option]), [["1A, 1B, 5-ADA", "OPTX000200"]]);
  }
});

Deno.test("a quantity other than one is kept as a warning", () => {
  const read = file("Trim.csv", "FNSHTRM,Finish Trim", [
    "0000Base,Base Model,01OAK,1,A,EA,1,1000,1000",
    "OPTX000100,Extra door,01OAK,1,A,EA,2,50,100",
  ]);
  const { list } = checkPriceList(mergeCodeLists([read]), EMPTY_SETTINGS);
  assertEquals(list.rows[1].flags.map((flag) => flag.level), ["warning"]);
});

Deno.test("the hardware file alone has no Plan price to apply", () => {
  const { list } = checkPriceList(mergeCodeLists([HARDWARE]), EMPTY_SETTINGS);
  assert(list.rows.filter((row) => row.kind === "plan").every((row) => row.flags.some((flag) => flag.level === "error")));
});

Deno.test("two trim files with the same Plan are reported, not merged", () => {
  const { list } = checkPriceList(mergeCodeLists([TRIM, TRIM]), EMPTY_SETTINGS);
  assert(list.rows.filter((row) => row.plan === "1B" && row.kind === "plan").some((row) => row.flags.some((flag) => flag.level === "error")));
});
