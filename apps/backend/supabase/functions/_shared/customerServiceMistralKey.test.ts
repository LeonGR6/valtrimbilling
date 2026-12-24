import { assertEquals } from "@std/assert";
import { customerServiceMistralKey } from "./customerServiceMistralKey.ts";

const key = (secrets: Record<string, string>) => customerServiceMistralKey((name) => secrets[name]);

Deno.test("Customer Service uses MISTRAL_API_KEY when it has no key of its own", () => {
  assertEquals(key({ MISTRAL_API_KEY: " shared " }), "shared");
  assertEquals(key({ API_KEY_MISTRAL_IA: "  ", MISTRAL_API_KEY: "shared" }), "shared");
});

Deno.test("API_KEY_MISTRAL_IA goes first, and no key at all is empty", () => {
  assertEquals(key({ API_KEY_MISTRAL_IA: "own", MISTRAL_API_KEY: "shared" }), "own");
  assertEquals(key({ API_KEY_MISTRAL_IA: "own" }), "own");
  assertEquals(key({}), "");
});
