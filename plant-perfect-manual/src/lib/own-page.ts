/**
 * Does this request come from one of the app's own pages? The browser
 * names the page's site in the `Origin` header of every request that
 * sends something; it has to be the site this request was sent to (the
 * forwarded host when the app sits behind another server, else the host),
 * the check the framework makes for a button's action. A request that
 * does not say where it comes from is refused. (The `Referer` header is
 * never looked at: the app tells browsers not to send one.)
 *
 * For route handlers that take something from a page: nothing a layout or
 * the framework checks for a button's action applies to them.
 */
export function fromOwnPage(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwarded || request.headers.get("host");
  // (No host at all is never the same as the site the request names.)
  return originHost === host;
}
