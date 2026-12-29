/**
 * The one look of every email the app sends: plain text on white, one
 * button, a gray footer. No logo and no brand colours (those are for
 * exported files only).
 */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** A line of an email: a sentence, or a small heading above a list of lines. */
export type EmailLine = string | { heading: string };

export function emailHtml(lines: EmailLine[], buttonLabel: string, url: string, footer: string): string {
  const paragraphs = lines
    .map((line) =>
      typeof line === "string"
        ? `<p style="margin:0 0 16px">${escapeHtml(line)}</p>`
        : `<p style="margin:24px 0 8px;font-weight:600">${escapeHtml(line.heading)}</p>`,
    )
    .join("");
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#ffffff;color:#111111;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5">
${paragraphs}
<p style="margin:0 0 24px"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 20px;background:#0f5c5c;color:#ffffff;text-decoration:none;border-radius:4px">${escapeHtml(buttonLabel)}</a></p>
<p style="margin:0 0 16px;color:#555555;font-size:14px">If the button does not work, copy this address into your browser:<br>${escapeHtml(url)}</p>
<p style="margin:0;color:#555555;font-size:14px">${escapeHtml(footer)}</p>
</body></html>`;
}
