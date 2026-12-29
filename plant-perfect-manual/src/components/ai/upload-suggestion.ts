import type { UploadSuggestionData } from "./UploadSuggestion";

/** Where the Documents page asks what the AI suggests for a file added just now. */
export const UPLOAD_SUGGESTION_PATH = "/ai/upload-suggestion";

/**
 * What the AI suggests for a document that was just uploaded, or null.
 * Asked with a plain request, never a button's action: a tab sends its
 * actions one at a time, and this wait must not hold up the person's next
 * press. Never throws: no answer is no suggestion.
 */
export async function askUploadSuggestion(documentId: string): Promise<UploadSuggestionData | null> {
  try {
    const response = await fetch(UPLOAD_SUGGESTION_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ documentId }),
    });
    if (!response.ok) return null;
    const { suggestion } = (await response.json()) as { suggestion?: UploadSuggestionData | null };
    return suggestion ?? null;
  } catch {
    return null;
  }
}
