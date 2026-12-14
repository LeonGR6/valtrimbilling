// The Mistral models Customer Service reads emails, PDFs and images with, pinned to an exact
// version (finding 3, decided 8 Dec 2026).
// "-latest" moved on its own (Mistral Small 3 to Small 4 in March 2026) and Mistral answered
// with the alias, so no analysis recorded which version had read the email. A pinned version
// never changes by itself and is the name each analysis keeps.
// Mistral announces a retirement 6 months ahead for its General Availability models. When it
// does, try the new version on real emails and change it here: one place for every function.
export const MISTRAL_TEXT_MODEL = "mistral-small-2603"; // Mistral Small 4
export const MISTRAL_OCR_MODEL = "mistral-ocr-4-1"; // OCR 4.1
