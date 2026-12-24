// Customer Service reads PDFs and emails with the same Mistral key as the rest of the app.
// API_KEY_MISTRAL_IA goes first when a project has it (the Customer Service project was set
// up with that name); without it, MISTRAL_API_KEY is enough, so one key is never saved twice.
export function customerServiceMistralKey(
  read: (name: string) => string | undefined = (name) => Deno.env.get(name),
): string {
  return read("API_KEY_MISTRAL_IA")?.trim() || read("MISTRAL_API_KEY")?.trim() || "";
}
