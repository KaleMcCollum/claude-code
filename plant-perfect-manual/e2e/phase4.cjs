/**
 * Browser test for Phase 4 (Operations records). Each slice of the phase
 * adds its parts here. Slice 1 (parts 1 to 10): the lists on their home
 * sections' pages, vendors, order deadlines. Slice 2 (parts 11 to 20):
 * quotes with the side-by-side page, payments with their totals, and a
 * vendor's page listing its quotes, order deadlines and payments. Slice 3
 * (parts 21 to 29): the two orders of quotes and a status changed from the
 * list, to-dos, a to-do made from a note, the timeline, Today, linked
 * records and search. Slice 4 (parts 30 to 35): the documents library with
 * uploading and renaming, a document's page with its preview, files on a
 * quote, a payment, a proposal and a note, documents in search, the
 * Advisor, the activity log. Slice 5 (parts 36 to 40): pictures inside
 * text: in a note and a comment, refused and held back, in official text
 * and the comparison of versions, for an Advisor, and where they are not
 * taken. All slices share "Phone" (41) and "Lists with nothing in them"
 * (42) at the end.
 * Run with scripts/run-e2e.sh (see e2e/helpers.cjs). The vendors, order
 * deadlines, quotes, payments, to-dos, milestones, notes and documents
 * that are already there when the test starts come from
 * e2e/phase4.seed.ts; the files the test uploads are made when it runs
 * (e2e/sample-files.cjs). Everything in these files is made up.
 */
const fs = require("node:fs");
const path = require("node:path");
const {
  BASE_URL,
  OUTBOX,
  chromium,
  check,
  section,
  shot,
  latestEmail,
  linkIn,
  signIn,
  desktopContext,
  phoneContext,
  trackErrors,
  sidewaysOverflow,
  run,
} = require("./helpers.cjs");
const { makePdf, makePng, seedFiles } = require("./sample-files.cjs");

// ---- What the seed put in (e2e/phase4.seed.ts), as each row reads in a list.
const ROW_BRANDT = "Lena Brandt, Brandt Paper Goods / Cups, lids and napkins · Coffee Shop / 701 555 0188";
const ROW_MIKE = "Mike / Snow removal / ask at the counter";
const ROW_NORTHSIDE = "Sam Ortega, Northside Electric / Wiring and outdoor lighting · Garden Center / 701.555.0119 ext 4";
const ROW_PRAIRIE = "Dana Whitfield, Prairie Sign Works / Outdoor signs and banners · Both / (701) 555-0142 / dana@example.com";
const ROW_ROASTERS = "Red River Roasters / Coffee beans, weekly delivery · Coffee Shop / 701-555-0177 / orders@example.com";
const ROW_VALLEY = "Valley Greenhouse Supply / Annuals, perennials and hanging baskets · Garden Center / +1 701 555 0164 / sales@example.com";
const PRAIRIE = "Dana Whitfield, Prairie Sign Works";
const PRAIRIE_NOTES = "Made the roadside sign.  Slow in December -- call, do not email.";

// ---- What the test types.
const JO = "Jo Nilsen, Fargo Awning Company";
const JO_NOTES = "Quoted twice.  Prefers a call -- *mornings* only.";
const JO_HANDLES = "Awnings and shade sails";
const DAKOTA = "Dakota Mulch and Stone";
const MULCH = "Cedar mulch, 40 yards";
const MULCH_NOTES = "Ask for the   dark brown one -- not the red.";
const AWNING = "Awning for the patio";
const ANNUALS_NOW = "Spring annuals, half flats";

// ---- Sentences the app answers with (src/lib/records.ts, vendors.ts, orders.ts).
const STILL_ON_THIS_PAGE = "What you typed is still on this page: copy it if you want to keep it.";
const NAME_OR_COMPANY = 'Fill in "Name" or "Company" (or both) before saving.';
const CHOOSE_A_VENDOR = 'Choose a vendor, or choose "New vendor" and type its name.';
const fillIn = (label) => `Fill in "${label}" before saving.`;
const changedBy = (name, thing) =>
  `${name} changed this ${thing} while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.`;
const changedByYou = (thing) =>
  `You changed this ${thing} somewhere else while you had it open here. Press Save again to replace those changes with what is in this form, or leave the page to keep them.`;
const removedBy = (name, thing) => `${name} removed this ${thing} while you had it open, so nothing was saved. ${STILL_ON_THIS_PAGE}`;
// Asked in place before a record is removed.
const REMOVE_VENDOR = "Remove this vendor? It is hidden, not deleted, and can be restored from the list of vendors. What was recorded with this vendor still names it, with (removed) after the name.";
const REMOVE_ORDER = "Remove this order deadline? It is hidden, not deleted, and can be restored from the list of order deadlines.";
const REMOVED_NOTE = (things) => `Removed ${things} are hidden, not deleted. Restore puts one back in the list with everything it had.`;
const NEW_VENDOR_HINT = "It is added to the vendors when you save this. Its phone number and the rest can be filled in on its own page afterwards.";


// ---- Quotes and payments (slice 2): what the test types, and what the app answers with
// (src/lib/quotes.ts, payments.ts, money.ts, records.ts).
const NEON_PROJECT = "LIGHTED SIGN for the coffee window";
const NEON_NOTES = "Neon, not LED.  Two-year warranty -- *parts only*.";
const SIGN_NOTES = "LED letters, warm white.  Includes the timer.";
const WIRING_CHOICE = "Patio wiring (Sam Ortega, Northside Electric), $4,200.50";
const CUPS_CHOICE = "Paper cups, 10 cases (Lena Brandt, Brandt Paper Goods), $486.00";
const AMOUNT_NOT_READ = "That amount could not be read. Type it in dollars and cents, like 4200 or $4,200.50.";
const CHOOSE_A_BUSINESS = "Choose a business: Garden Center, Coffee Shop or Both.";
const CHOOSE_A_METHOD = "Choose a payment method: Check, Card, Cash, Bank transfer or Other.";
const CHOOSE_WHO_WAS_PAID = 'Choose who was paid: a vendor, "New vendor", or "Someone else (type the name)".';
const TYPED_NAME_HINT = "For someone you do not keep as a vendor, such as a permit office. Only the name is kept, with this payment.";
const TOTALS_NOTE = "A payment marked Both is counted under Both, not under either business. All is the three added up.";
const RANGE_RUNS_BACKWARDS = 'The "From" date is later than the "To" date, so no payment can be in these dates. Change one of the two dates.';
const REMOVE_QUOTE = "Remove this quote? It is hidden, not deleted, and can be restored from the list of quotes. Payments made for it still name it, with (removed) after the name.";
const REMOVE_PAYMENT = "Remove this payment? It is hidden, not deleted, and no longer counted in the totals. It can be restored from the list of payments.";

// ---- To-dos, the timeline, Today and search (slice 3): what the test types, and what the
// app answers with (src/lib/todos.ts, milestones.ts, today.ts).
const BRACKETS_NOW = "Order sign brackets, 12 inch";
const BRACKETS_NOTES = "Two brackets, black.  Ask for the 12 inch ones.";
const PRICE_SIGNS = "Print the price signs";
const PRICE_SIGNS_NOTES = "Use the   big font -- *not* the script one.";
const FROM_SIGN_NOTE = "Send the bracket size to the sign company";
const FROM_SNOW_NOTE = "Mark where the snow goes";
const WIRING_QUOTE = "Patio wiring (Sam Ortega, Northside Electric)";
const CUPS_ORDER = "Paper cups, first order (Lena Brandt, Brandt Paper Goods)";
const REMOVE_TODO = "Remove this to-do? It is hidden, not deleted, and can be restored from the To-do page.";
const REMOVE_MILESTONE = "Remove this milestone? It is hidden, not deleted, and can be restored from the timeline. What it is tied to, if anything, is not touched.";
const TIED_HINT = "A milestone that is tied takes its date and its status from what it is tied to.";
const NOT_TIED = "Nothing (it has its own date and status)";
const FILES_NEXT = "A photo or PDF of the quote is added on the next page, with “Add file”.";
const TIMELINE_SAYS = "The milestones on the way to opening day. A milestone that is tied to a to-do, an order deadline or a quote takes its date and its status from it.";
// The app's three colours for words: near-black, gray, and the one teal.
const INK = "rgb(17, 17, 17)";
const GRAY = "rgb(92, 97, 102)";
const TEAL = "rgb(15, 92, 92)";

const DAY_MS = 24 * 60 * 60 * 1000;
const central = (date, options, locale = "en-US") =>
  new Intl.DateTimeFormat(locale, { timeZone: "America/Chicago", ...options }).format(date);
const shortDate = (date) => central(date, { month: "short", day: "numeric", year: "numeric" });
const dateKey = (date) => central(date, { year: "numeric", month: "2-digit", day: "2-digit" }, "en-CA");
// Calendar days ("2026-11-30"), as src/lib/time.ts counts and writes them.
const keyAtNoon = (key) => new Date(`${key}T12:00:00Z`);
const addDays = (key, days) => {
  const date = keyAtNoon(key);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const keyFormat = (options) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options });
/** "Nov 10, 2026" */
const fullDay = (key) => keyFormat({ month: "short", day: "numeric", year: "numeric" }).format(keyAtNoon(key));
/** "Nov 10" in lists of dates near today; the year is added when it is not this year. */
const nearDay = (key) =>
  key.slice(0, 4) === dateKey(new Date()).slice(0, 4) ? keyFormat({ month: "short", day: "numeric" }).format(keyAtNoon(key)) : fullDay(key);

const TIME = String.raw`\d{1,2}:\d{2}\s[AP]M`;
const DATE_TIME = String.raw`[A-Z][a-z]{2} \d{1,2}, \d{4}, ${TIME}`;
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ID = "[0-9a-f-]{36}";

/** Keep trying for a few seconds; true as soon as `test` is. */
async function eventually(test, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await test()) return true;
    } catch {
      // Not there yet (for example the page is still changing).
    }
    if (Date.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** True when the whole element is on screen right now, without scrolling. */
function inView(locator) {
  return locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
  });
}

const height = (locator) => locator.evaluate((el) => el.getBoundingClientRect().height);
/** The least height of the links inside the lines of facts of a list (0 when it has none, so that such a check cannot pass on nothing). */
const factLinks = async (list, where = ".record-row-main > p a") => {
  const heights = await list.locator(where).evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height));
  return heights.length > 0 ? Math.min(...heights) : 0;
};
const navOf = (page) => page.getByRole("navigation", { name: "Main" });
const mainOf = (page) => page.getByRole("main");
// (The sidebar has an "Edit" link of its own, for the sections.)
const editLink = (page) => mainOf(page).getByRole("link", { name: "Edit", exact: true });
const alertText = (form) => form.getByRole("alert").innerText().catch(() => "missing");

/** Open a subsection from the sidebar, unfolding its parent first if needed. */
async function goToSection(page, parent, name) {
  const nav = navOf(page);
  const link = nav.getByRole("link", { name });
  if (!(await link.isVisible())) {
    await nav.getByRole("button", { name: `Show subsections of ${parent}` }).click();
  }
  await link.click();
  await page.getByRole("heading", { level: 1, name }).waitFor();
}

/** Go to a list by its address and wait for it. (Until Today links to the lists, they are reached from their home sections.) */
async function openList(page, address, heading) {
  await page.goto(`${BASE_URL}${address}`);
  await page.getByRole("heading", { level: 1, name: heading, exact: true }).waitFor();
}

/**
 * Controls only an Owner may have on the pages of Phase 4: buttons, links
 * and boxes of choices, by name. An Advisor must see none of them,
 * anywhere. Every new one is added here.
 */
const OWNER_CONTROLS =
  /^(Add vendor|Add order deadline|Add quote|Add payment|Add milestone|Add to-do|Add a to-do with every field|To-do from.*|Save|Edit|Edit official|Propose a change|Remove.*|Restore.*|Save changes|Keep it|Status.*|Upload|Add file.*|Rename.*|Take off.*|Link|Link to a section|Choose from Documents|Add|Add a picture|Take this picture out of the text)$/;
async function ownerControls(page) {
  const main = mainOf(page);
  return (
    (await main.getByRole("button", { name: OWNER_CONTROLS }).count()) +
    (await main.getByRole("link", { name: OWNER_CONTROLS }).count()) +
    (await main.getByRole("combobox", { name: OWNER_CONTROLS }).count()) +
    // The checkbox that marks a to-do done.
    (await main.getByRole("checkbox", { name: /^Done: / }).count())
  );
}

/**
 * Everything in the main part of the page that can be pressed, chosen or
 * typed in (links aside), whatever it is called: its kind and its name,
 * joined with "|". Asking for all of them keeps a check from passing while
 * a control nobody thought of is also there.
 */
function controlsOf(page) {
  return mainOf(page).evaluate((main) =>
    [...main.querySelectorAll("button, select, input, textarea, [contenteditable='true']")]
      .map((el) => {
        const kind = el.tagName.toLowerCase();
        // (A button's words are read as written, so that one inside a closed fold is named too.)
        return `${kind}:${el.getAttribute("aria-label") || (kind === "button" ? el.textContent.trim() : el.getAttribute("name") || "")}`;
      })
      .join("|"),
  );
}

/** The names of the links in a part of the page, joined with "|". */
async function linksOf(part) {
  return (await part.getByRole("link").allInnerTexts()).map((text) => text.trim()).join("|");
}

/** What this device holds of text typed but not saved: the keys it is kept under, of one kind ("vendor:", "order:"). */
function draftKeys(page, what = "") {
  return page.evaluate(
    (kind) =>
      Object.keys(window.localStorage).filter(
        (key) => key.startsWith("ppf:draft:") && (kind === "" || new RegExp(`^ppf:draft:[0-9a-f-]{36}:${kind}`).test(key)),
      ),
    what,
  );
}

/**
 * How many times the page sends something to the app (a form, a button)
 * while `action` runs and for a moment after. 0 means nothing was sent.
 */
async function sentWhile(page, action) {
  let sent = 0;
  const count = (request) => {
    if (request.method() === "POST") sent += 1;
  };
  page.on("request", count);
  await action();
  await page.waitForTimeout(500);
  page.off("request", count);
  return sent;
}

/**
 * The dot between two facts on one line is tied to the word before it by a
 * space that does not break (so no line on a phone starts with a dot). For
 * comparing, that space is read as an ordinary one.
 */
const plainSpaces = (text) => text.replace(/\u00a0/g, " ");

/** The rows of a list of records, each as one line: what it says, top to bottom, joined with " / ". */
async function rowsOf(list) {
  const rows = await list.locator(".record-row-main").allInnerTexts();
  return rows.map((row) => plainSpaces(row).split(/\n+/).map((line) => line.trim()).filter(Boolean).join(" / "));
}
/** Only the first line of each row (its name), joined with "|". (Read as written, so that a fold that is closed can be asked too.) */
async function namesOf(list) {
  return (await list.locator(".record-row-main .title").allTextContents()).join("|");
}

/**
 * The facts on a record's page: "Name: Dana Whitfield | Company: ...". A
 * fact that can be changed right there (a box of choices) is written in
 * square brackets with the choice it shows.
 */
function factsOf(page) {
  return page.locator(".record-facts > div").evaluateAll((rows) =>
    rows
      .map((row) => {
        const box = row.querySelector("dd select");
        const says = box
          ? `[${box.selectedOptions[0].textContent}]`
          : row.querySelector("dd").innerText.trim().replace(/\n+/g, " / ");
        return `${row.querySelector("dt").innerText.trim()}: ${says}`;
      })
      .join(" | "),
  );
}
/** The quiet lines under the facts: who added it, who last changed it, who set the status. */
async function historyOf(page) {
  return daysOnly(plainSpaces((await page.locator(".record-history").allInnerTexts()).join(" | ")));
}
/**
 * A record's own page says the time with every day ("Dec 3, 2026, 2:15
 * PM"). The checks compare the days, which the test knows; this takes the
 * times out for them, and marks a day that stands there without its time,
 * so that such a check fails when the time is missing.
 */
function daysOnly(text) {
  const timed = new RegExp(String.raw`([A-Z][a-z]{2} \d{1,2}, \d{4}), ${TIME}`, "g");
  const days = text.replace(timed, "$1");
  const all = (text.match(/[A-Z][a-z]{2} \d{1,2}, \d{4}/g) || []).length;
  const withTime = (text.match(timed) || []).length;
  return all === withTime ? days : `${days} [a day without its time]`;
}
/** What the notice on a removed record's own page says, read the same way. */
const removedSays = async (notice) => daysOnly(plainSpaces(await notice.locator("p").innerText()));

/** What a part of the page says, or "missing" when it is not there (so that a check fails, instead of the test stopping). */
const saysOf = async (part) => ((await part.count()) > 0 ? part.first().innerText() : "missing");
/** Where a link leads, or "no link" when it is not there. */
const leadsTo = async (link) => ((await link.count()) > 0 ? link.first().getAttribute("href") : "no link");

const chosenIn = (group) => group.locator("label").filter({ has: group.page().locator("input:checked") }).innerText();
/** What a box of choices shows right now. */
const shownIn = (box) => box.locator("option:checked").innerText();
const optionsOf = async (box) => (await box.locator("option").allInnerTexts()).join("|");

/** Everything a person can type or choose in the vendor form, as it is right now. */
async function heldByVendorForm(form) {
  return JSON.stringify({
    name: await form.getByLabel("Name", { exact: true }).inputValue(),
    company: await form.getByLabel("Company", { exact: true }).inputValue(),
    phone: await form.getByLabel("Phone", { exact: true }).inputValue(),
    email: await form.getByLabel("Email", { exact: true }).inputValue(),
    handles: await form.getByLabel("What they handle").inputValue(),
    business: await chosenIn(form.getByRole("group", { name: "Business" })),
    lastContacted: await form.getByLabel("Last contacted").inputValue(),
    notes: (await form.getByRole("textbox", { name: "Notes" }).innerText()).trim(),
  });
}

/** The same for the order deadline form. */
async function heldByOrderForm(form) {
  const newVendor = form.getByLabel("Company or name");
  return JSON.stringify({
    vendor: await shownIn(form.getByLabel("Vendor", { exact: true })),
    newVendor: (await newVendor.count()) > 0 ? await newVendor.inputValue() : null,
    what: await form.getByLabel("What is being ordered").inputValue(),
    dueDate: await form.getByLabel("Order by").inputValue(),
    status: await chosenIn(form.getByRole("group", { name: "Status" })),
    business: await chosenIn(form.getByRole("group", { name: "Business" })),
    notes: (await form.getByRole("textbox", { name: "Notes" }).innerText()).trim(),
  });
}

/** What a group of choices shows as chosen, or "nothing chosen" while none of them is. */
async function chosenOrNone(group) {
  const picked = group.locator("label").filter({ has: group.page().locator("input:checked") });
  return (await picked.count()) > 0 ? picked.innerText() : "nothing chosen";
}

/** Everything a person can type or choose in the quote form, as it is right now. */
async function heldByQuoteForm(form) {
  const newVendor = form.getByLabel("Company or name");
  return JSON.stringify({
    project: await form.getByLabel("Project", { exact: true }).inputValue(),
    vendor: await shownIn(form.getByLabel("Vendor", { exact: true })),
    newVendor: (await newVendor.count()) > 0 ? await newVendor.inputValue() : null,
    amount: await form.getByLabel("Amount", { exact: true }).inputValue(),
    receivedOn: await form.getByLabel("Date received").inputValue(),
    validUntil: await form.getByLabel("Valid until").inputValue(),
    workDate: await form.getByLabel("Work date").inputValue(),
    status: await chosenIn(form.getByRole("group", { name: "Status" })),
    business: await chosenOrNone(form.getByRole("group", { name: "Business" })),
    section: await shownIn(form.getByLabel("Linked section")),
    notes: (await form.getByRole("textbox", { name: "Notes" }).innerText()).trim(),
  });
}

/** The same for the payment form. */
async function heldByPaymentForm(form) {
  const newVendor = form.getByLabel("Company or name");
  const typed = form.getByLabel("Who was paid");
  return JSON.stringify({
    paidOn: await form.getByLabel("Paid on").inputValue(),
    paidTo: await shownIn(form.getByLabel("Paid to", { exact: true })),
    newVendor: (await newVendor.count()) > 0 ? await newVendor.inputValue() : null,
    typed: (await typed.count()) > 0 ? await typed.inputValue() : null,
    amount: await form.getByLabel("Amount", { exact: true }).inputValue(),
    method: await shownIn(form.getByLabel("Payment method")),
    purpose: await form.getByLabel("Purpose").inputValue(),
    business: await chosenOrNone(form.getByRole("group", { name: "Business" })),
    quote: await shownIn(form.getByLabel("Quote", { exact: true })),
  });
}

/** The totals above the payments: "Totals for all dates: Garden Center $4,690.00 | Coffee Shop ... | Both ... | All ...". */
async function totalsOf(page) {
  const part = page.locator("section.payment-totals");
  const sums = await part
    .locator("dl.totals > div")
    .evaluateAll((rows) => rows.map((row) => `${row.querySelector("dt").innerText.trim()} ${row.querySelector("dd").innerText.trim()}`).join(" | "));
  return `${await part.getByRole("heading", { level: 2 }).innerText()}: ${sums}`;
}

/**
 * The side-by-side table of a project's quotes, read row by row: the name
 * of each fact (the small line above its row), then what each quote says:
 * "Vendor: A | B | C || Amount: $1 | $2 | $3 || ...".
 */
function compareOf(page) {
  return page.locator("table.compare").evaluate((table) => {
    const lines = [...table.querySelectorAll("tr")];
    const read = [];
    for (let at = 0; at + 1 < lines.length; at += 2) {
      const says = [...lines[at + 1].cells].map((cell) => cell.innerText.trim().replace(/\s*\n+\s*/g, " "));
      read.push(`${lines[at].innerText.trim()}: ${says.join(" | ")}`);
    }
    return read.join(" || ");
  });
}

/** Everything a person can type or choose in the full to-do form, as it is right now. */
async function heldByTodoForm(form) {
  return JSON.stringify({
    title: await form.getByLabel("Title", { exact: true }).inputValue(),
    dueDate: await form.getByLabel("Due date").inputValue(),
    assignedTo: await shownIn(form.getByLabel("Assigned to")),
    status: await chosenIn(form.getByRole("group", { name: "Status" })),
    priority: await chosenIn(form.getByRole("group", { name: "Priority" })),
    business: await chosenIn(form.getByRole("group", { name: "Business" })),
    section: await shownIn(form.getByLabel("Linked section")),
    description: (await form.getByRole("textbox", { name: "Description" }).innerText()).trim(),
  });
}

/** The same for the milestone form. The date and status boxes are there only while it is tied to nothing. */
async function heldByMilestoneForm(form) {
  const date = form.getByLabel("Target date");
  const status = form.getByRole("group", { name: "Status" });
  return JSON.stringify({
    name: await form.getByLabel("Name", { exact: true }).inputValue(),
    tiedTo: await shownIn(form.getByLabel("Tied to")),
    targetDate: (await date.count()) > 0 ? await date.inputValue() : null,
    status: (await status.count()) > 0 ? await chosenIn(status) : null,
    assignedTo: await shownIn(form.getByLabel("Assigned to")),
  });
}

/** The Monday of the week a day is in (weeks run from Monday, as on the timeline). */
const mondayKey = (key) => addDays(key, -((keyAtNoon(key).getUTCDay() + 6) % 7));

/**
 * The "By week" view of the timeline as one line: each week's heading, a
 * colon, and its rows; weeks joined with " ## ". The milestones with no
 * date come last, under their own heading.
 */
async function weeksOf(page) {
  const weeks = page.locator("section.timeline-week");
  const read = [];
  for (let at = 0; at < (await weeks.count()); at += 1) {
    const week = weeks.nth(at);
    read.push(`${(await week.getByRole("heading", { level: 2 }).innerText()).trim()}: ${(await rowsOf(week)).join(" || ")}`);
  }
  return read.join(" ## ");
}
/** What the "By week" view should read for these entries (`{ date, row }`), given in the order they were added. */
function weeksFor(entries, undated = []) {
  const weeks = [];
  // (A sort that keeps entries of the same day in the order given.)
  for (const entry of [...entries].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1))) {
    const monday = mondayKey(entry.date);
    let week = weeks.find((one) => one.monday === monday);
    if (!week) weeks.push((week = { monday, rows: [] }));
    week.rows.push(entry.row);
  }
  const thisWeek = mondayKey(dateKey(new Date()));
  const said = weeks.map((week) => `Week of ${nearDay(week.monday)}${week.monday === thisWeek ? " (this week)" : ""}: ${week.rows.join(" || ")}`);
  if (undated.length > 0) said.push(`No date yet: ${undated.join(" || ")}`);
  return said.join(" ## ");
}
/** The "Timeline" view as one line: each mark on the line with its words, top to bottom. */
async function lineOf(page) {
  const marks = await page.locator("ol.timeline-line > li").allInnerTexts();
  return marks.map((mark) => plainSpaces(mark).split(/\n+/).map((line) => line.trim()).filter(Boolean).join(" / ")).join(" || ");
}
/** The colour and weight of a milestone's name on the timeline, by its name. */
const nameLook = (page, name) =>
  page.locator(".timeline-week .title, .timeline-line .title").filter({ hasText: name }).first().evaluate((el) => getComputedStyle(el).color);

/** The names found by search in one group ("To-dos", "Quotes", ...), joined with "|"; "no group" when the group is not drawn. */
async function hitsOf(page, group) {
  const part = page.getByRole("region", { name: group, exact: true });
  if ((await part.count()) === 0) return "no group";
  return (await part.locator("ul.results > li > a").allInnerTexts()).map((name) => name.trim()).join("|");
}

/** "Remove" on a record's page: it asks in place, and this answers yes. Ends with the page saying it was removed. */
async function removeHere(page, yes) {
  await mainOf(page).getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: yes, exact: true }).click();
  await page.locator(".notice").filter({ hasText: /^Removed by / }).waitFor();
}

async function main() {
  const browser = await chromium.launch();
  const errors = [];
  // What the seed counted its dates from: the day (US Central) and the moment.
  const seed = JSON.parse(fs.readFileSync(path.join(path.dirname(OUTBOX), "phase4-seed.json"), "utf8"));
  const day = (offset) => addDays(seed.today, offset);
  const addedOn = (daysAgo) => shortDate(new Date(seed.at - daysAgo * DAY_MS));
  // Dates are worked out at the moment they are compared, not once at the
  // start, so a run that passes midnight (US Central) does not go wrong.
  const today = () => shortDate(new Date());

  // The order deadlines of the seed, as each reads in the list of an Owner
  // (who has the status in a box beside the row) ...
  const ORDER_BEANS = () => `Coffee beans for opening week / Overdue, was due ${nearDay(day(-8))} / Red River Roasters · Coffee Shop`;
  const ORDER_BASKETS = () => `Hanging baskets / Overdue, was due ${nearDay(day(-2))} / Valley Greenhouse Supply · Garden Center`;
  const ORDER_POTATOES = () => `Seed potatoes / Order by ${nearDay(day(-3))} · Valley Greenhouse Supply`;
  const ORDER_POTS = () => `Clay pots for the patio / Order by ${nearDay(day(5))} · Old Mill Pottery (removed)`;
  const ORDER_ANNUALS = () => `Spring annuals / Order by ${nearDay(day(12))} · Valley Greenhouse Supply · Garden Center`;
  const ORDER_LIGHTS = () => `Patio string lights / Order by ${nearDay(day(30))} · Sam Ortega, Northside Electric`;
  const ORDER_BANNER = () => `Opening banner / Order by ${nearDay(day(-10))} · ${PRAIRIE}`;
  const ORDER_CUPS = () => `Paper cups, first order / Order by ${nearDay(day(3))} · Lena Brandt, Brandt Paper Goods · Coffee Shop`;
  // ... and where the status is said as a word (a home section's page, an Advisor's list).
  const WORD_BEANS = () => `Coffee beans for opening week / Overdue, was due ${nearDay(day(-8))} / Red River Roasters · Not started · Coffee Shop`;
  const WORD_BASKETS = () => `Hanging baskets / Overdue, was due ${nearDay(day(-2))} / Valley Greenhouse Supply · Not started · Garden Center`;
  const WORD_POTATOES = () => `Seed potatoes / Order by ${nearDay(day(-3))} · Valley Greenhouse Supply · Submitted`;
  const WORD_POTS = () => `Clay pots for the patio / Order by ${nearDay(day(5))} · Old Mill Pottery (removed) · Not started`;
  const WORD_ANNUALS = () => `Spring annuals / Order by ${nearDay(day(12))} · Valley Greenhouse Supply · Not started · Garden Center`;

  // The quotes of the seed, as each reads where its status is a word (a home section's
  // page, a vendor's page, an Advisor's list) ...
  // Each row ends with the day the quote stands at when the list is in date order: the date
  // received, or, for a quote that has none, the day it was added.
  const addedDay = (daysAgo) => nearDay(dateKey(new Date(seed.at - daysAgo * DAY_MS)));
  const Q_CUPS = () => `Paper cups, 10 cases / Lena Brandt, Brandt Paper Goods · $486.00 · Declined · Coffee Shop / Date received ${nearDay(day(-8))}`;
  const Q_BASKETS = () => `Spring hanging baskets, 60 / Valley Greenhouse Supply · No amount yet · Requested · Garden Center / No date received, added ${addedDay(10)}`;
  const Q_SIGN_NORTHSIDE = () => `Lighted Sign for the Coffee Window / Sam Ortega, Northside Electric · $2,140.00 · Received · Coffee Shop / Date received ${nearDay(day(-9))} · Valid until ${nearDay(day(-1))}`;
  const Q_SIGN_PRAIRIE = () => `Lighted sign for the coffee window / ${PRAIRIE} · $1,850.00 · Received · Coffee Shop / Date received ${nearDay(day(-11))} · Valid until ${nearDay(day(9))}`;
  const Q_WIRING = () => `Patio wiring / Sam Ortega, Northside Electric · $4,200.50 · Approved · Garden Center / Date received ${nearDay(day(-13))} · Valid until ${nearDay(day(20))}`;
  const Q_PLANTERS = () => `Clay planters for the entrance / Old Mill Pottery (removed) · $640.00 · Received · Garden Center / Date received ${nearDay(day(-24))}`;
  // On an Owner's Quotes list the status is in a box beside the row, not among its words.
  const asOwner = (row) => row.replace(/ · (Requested|Received|Approved|Declined)(?= · )/, "");
  // ... and its payments: on the quote's own page a row does not repeat the quote.
  const P_SECOND_HERE = () => `$900.00 to Sam Ortega, Northside Electric / Paid on ${nearDay(day(-3))} · Card · Garden Center / Second payment`;
  const P_DEPOSIT_HERE = () => `$1,200.00 to Sam Ortega, Northside Electric / Paid on ${nearDay(day(-12))} · Check · Garden Center / Deposit, half up front`;
  const P_PLOWING = () => `$150.00 to Mike / Paid on ${nearDay(day(-2))} · Cash · Both / First plowing / For the quote Snow removal, whole season (Mike) (removed)`;
  const P_SECOND = () => `${P_SECOND_HERE()} / For the quote Patio wiring (Sam Ortega, Northside Electric)`;
  const P_BEANS = () => `$612.40 to Red River Roasters / Paid on ${nearDay(day(-6))} · Bank transfer · Coffee Shop / First bean order`;
  const P_PERMIT = () => `$85.50 to City permit office / Paid on ${nearDay(day(-8))} · Card · Both / Sign permit`;
  const P_DEPOSIT = () => `${P_DEPOSIT_HERE()} / For the quote Patio wiring (Sam Ortega, Northside Electric)`;
  const P_PLANTERS = () => `$340.00 to Old Mill Pottery (removed) / Paid on ${nearDay(day(-20))} · Cash · Garden Center / Sample planters / For the quote Clay planters for the entrance (Old Mill Pottery)`;
  const P_PLANTS = () => `$2,250.00 to Valley Greenhouse Supply / Paid on ${nearDay(day(-40))} · Check · Garden Center / Deposit on spring plants`;

  // (The app emails at most five sign-in links per person in 15 minutes. This file asks for
  // one for Kale and two for Casey; a second page of Kale's is opened in his own browser.)
  const kaleContext = await desktopContext(browser);
  const kale = await kaleContext.newPage();
  trackErrors(kale, errors);
  await signIn(kale, "kale@example.com");

  // Karen, the Advisor, is added in Settings the way an Owner would.
  await navOf(kale).getByRole("link", { name: "Settings" }).click();
  await kale.getByRole("heading", { level: 1, name: "Settings" }).waitFor();
  const inviteSince = Date.now();
  await kale.getByLabel("Name or nickname").fill("Karen");
  await kale.getByLabel("Email", { exact: true }).fill("karen@example.com");
  await kale.locator('select[name="role"]').selectOption({ label: "Advisor" });
  await kale.getByRole("button", { name: "Create user" }).click();
  await kale.getByText("Karen was added.").waitFor();
  const invite = await latestEmail("karen@example.com", inviteSince);
  await kale.getByRole("link", { name: "Back" }).click();
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();

  const caseyContext = await desktopContext(browser);
  const casey = await caseyContext.newPage();
  trackErrors(casey, errors);
  await signIn(casey, "casey@example.com");

  const karenContext = await desktopContext(browser);
  const karen = await karenContext.newPage();
  trackErrors(karen, errors);
  await karen.goto(linkIn(invite));
  await karen.getByRole("heading", { level: 1, name: "Today" }).waitFor();

  // Casey's phone: the part called "Phone", and a phone-sized look at a few states before it.
  const phone = await phoneContext(browser);
  const mobile = await phone.newPage();
  trackErrors(mobile, errors);
  await signIn(mobile, "casey@example.com");
  // No sideways scrolling on the phone's own width (390px), nor on a narrower one (360px).
  const fits = async (name) => {
    const overflow = await sidewaysOverflow(mobile);
    const size = mobile.viewportSize();
    await mobile.setViewportSize({ width: 360, height: size.height });
    const narrow = await sidewaysOverflow(mobile);
    await mobile.setViewportSize(size);
    check(`${name} fits a phone without sideways scrolling`, overflow <= 0 && narrow <= 0, `overflow ${overflow}px at ${size.width}px, ${narrow}px at 360px`);
  };

  // A picture of the phone's whole page. After a tap it waits for the tap's gray
  // flash to fade, and takes the pointer off whatever was tapped last.
  const phoneShot = async (name) => {
    await mobile.mouse.move(1, 1);
    await mobile.waitForTimeout(700);
    await shot(mobile, name, { fullPage: true });
  };

  const vendorList = (page) => page.getByRole("list", { name: "Vendors", exact: true });
  const orderList = (page) => page.getByRole("list", { name: "Order deadlines", exact: true });
  const quoteList = (page) => page.getByRole("list", { name: "Quotes", exact: true });
  const paymentList = (page) => page.getByRole("list", { name: "Payments", exact: true });
  const fold = (page, name) => page.locator("details.records-fold").filter({ has: page.locator("summary", { hasText: name }) });

  // ------------------------------------------------------------------
  section("1. The lists are on the pages of their home sections");
  await goToSection(kale, "Vendors and Purchasing", "7.1 Vendor Contacts");
  const headings = async (page) => (await page.getByRole("heading", { level: 2 }).allInnerTexts()).join("|");
  check("7.1 Vendor Contacts shows the vendors between Official and Discussion", (await headings(kale)) === "Official|Vendors|Discussion", await headings(kale));
  const vendorBlock = kale.getByRole("region", { name: "Vendors", exact: true });
  const blockRows = await rowsOf(vendorBlock.getByRole("list", { name: "Vendors" }));
  check("the block lists the first five vendors, A to Z, as the full list does", blockRows.join(" || ") === [ROW_BRANDT, ROW_MIKE, ROW_NORTHSIDE, ROW_PRAIRIE, ROW_ROASTERS].join(" || "), blockRows.join(" || "));
  check("it says that there are more", (await vendorBlock.locator(".record-list-note").innerText().catch(() => "missing")) === "These are the first 5. The rest are in the full list.");
  check("an Owner gets Open the full list and Add vendor there, as plain links", (await linksOf(vendorBlock.locator(".block-head"))) === "Open the full list|Add vendor", await linksOf(vendorBlock.locator(".block-head")));
  check("the block is drawn like neither Official nor Discussion, and has no button of theirs", (await vendorBlock.locator(".official-box, .discussion-box").count()) === 0 && (await vendorBlock.getByRole("button").count()) === 0 && (await kale.getByRole("button", { name: "Edit official" }).count()) === 1);
  await shot(kale, "p4-desktop-01-home-section-vendors", { fullPage: true });
  await vendorBlock.getByRole("link", { name: "Open the full list" }).click();
  await kale.getByRole("heading", { level: 1, name: "Vendors", exact: true }).waitFor();
  check("Open the full list leads to the vendors", kale.url() === `${BASE_URL}/vendors`);
  check("the list names its home section, as a way back", (await linksOf(kale.getByRole("navigation", { name: "Manual section" }))) === "7.1 Vendor Contacts");

  await goToSection(kale, "Vendors and Purchasing", "7.2 Order Deadlines");
  check("7.2 Order Deadlines shows the order deadlines between Official and Discussion", (await headings(kale)) === "Official|Order deadlines|Discussion", await headings(kale));
  const orderBlock = kale.getByRole("region", { name: "Order deadlines", exact: true });
  const orderBlockRows = await rowsOf(orderBlock.getByRole("list", { name: "Order deadlines" }));
  check("the block lists the first five that are not confirmed, overdue first, each with its status as a word", orderBlockRows.join(" || ") === [WORD_BEANS(), WORD_BASKETS(), WORD_POTATOES(), WORD_POTS(), WORD_ANNUALS()].join(" || "), orderBlockRows.join(" || "));
  check("an Owner gets Open the full list and Add order deadline there", (await linksOf(orderBlock.locator(".block-head"))) === "Open the full list|Add order deadline" && (await orderBlock.getByRole("button").count()) === 0 && (await orderBlock.getByRole("combobox").count()) === 0);
  await shot(kale, "p4-desktop-02-home-section-orders", { fullPage: true });
  await goToSection(kale, "People", "2.1 Wages");
  check("a section that is not the home of a list shows none", (await headings(kale)) === "Official|Discussion", await headings(kale));

  // ------------------------------------------------------------------
  section("2. Vendors: the list, one tap to call, the business filter");
  await openList(kale, "/vendors", "Vendors");
  const allVendors = [ROW_BRANDT, ROW_MIKE, ROW_NORTHSIDE, ROW_PRAIRIE, ROW_ROASTERS, ROW_VALLEY];
  let rows = await rowsOf(vendorList(kale));
  check("vendors are listed A to Z by company, then name, each with what they handle, the business, phone and email", rows.join(" || ") === allVendors.join(" || "), rows.join(" || "));
  const hrefOf = (page, text) => vendorList(page).getByRole("link", { name: text, exact: true }).getAttribute("href");
  check("a phone number is a link that calls it, whatever way it was typed", (await hrefOf(kale, "(701) 555-0142")) === "tel:7015550142" && (await hrefOf(kale, "701.555.0119 ext 4")) === "tel:7015550119" && (await hrefOf(kale, "+1 701 555 0164")) === "tel:+17015550164", `${await hrefOf(kale, "(701) 555-0142")} ${await hrefOf(kale, "701.555.0119 ext 4")} ${await hrefOf(kale, "+1 701 555 0164")}`);
  check("an email address is a link that writes to it", (await hrefOf(kale, "dana@example.com")) === "mailto:dana@example.com");
  check("a phone number that cannot be called is shown as it was typed, without a link", (await vendorList(kale).getByText("ask at the counter", { exact: true }).isVisible()) && (await vendorList(kale).getByRole("link", { name: "ask at the counter" }).count()) === 0);
  check("a removed vendor is not in the list", (await vendorList(kale).getByText("Old Mill Pottery").count()) === 0);
  await shot(kale, "p4-desktop-03-vendors", { fullPage: true });

  await kale.getByText("Filters", { exact: true }).click();
  const filterForm = kale.locator("details.filters-plain form");
  await filterForm.getByLabel("Business").selectOption({ label: "Coffee Shop" });
  await filterForm.getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(/\/vendors\?business=coffee_shop$/);
  check("the Coffee Shop filter keeps the Coffee Shop vendors and the ones tagged Both", await eventually(async () => (await namesOf(vendorList(kale))) === `Lena Brandt, Brandt Paper Goods|${PRAIRIE}|Red River Roasters`), await namesOf(vendorList(kale)));
  check("the filter lives in the address and says it is in use", (await kale.locator("details.filters-plain summary").innerText()) === "Filters (in use)" && (await shownIn(kale.locator("details.filters-plain").getByLabel("Business"))) === "Coffee Shop");
  await kale.locator("details.filters-plain").getByLabel("Business").selectOption({ label: "Garden Center" });
  await kale.locator("details.filters-plain").getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(/business=garden_center$/);
  check("the Garden Center filter does the same", await eventually(async () => (await namesOf(vendorList(kale))) === `Sam Ortega, Northside Electric|${PRAIRIE}|Valley Greenhouse Supply`), await namesOf(vendorList(kale)));
  await kale.locator("details.filters-plain").getByRole("link", { name: "Clear" }).click();
  await kale.waitForURL(`${BASE_URL}/vendors`);
  check("Clear shows every vendor again, with the filters folded away", (await eventually(async () => (await rowsOf(vendorList(kale))).length === 6)) && (await kale.locator("details.filters-plain summary").innerText()) === "Filters" && !(await kale.locator("details.filters-plain").evaluate((el) => el.open)));
  await kale.goto(`${BASE_URL}/vendors?business=both%27--`);
  await kale.getByRole("heading", { level: 1, name: "Vendors", exact: true }).waitFor();
  check("a filter value that is not one of the choices is ignored", (await rowsOf(vendorList(kale))).length === 6 && (await kale.locator("details.filters-plain summary").innerText()) === "Filters");

  const removedVendors = fold(kale, "Removed");
  check("an Owner has the removed vendors folded away at the foot of the list", (await removedVendors.locator("summary").innerText()) === "Removed (1)" && !(await removedVendors.evaluate((el) => el.open)));
  await removedVendors.locator("summary").click();
  rows = await rowsOf(removedVendors.getByRole("list", { name: "Removed vendors" }));
  check("the fold says what removed means, who removed each one and when, and offers Restore", (await removedVendors.locator("p").first().innerText()) === REMOVED_NOTE("vendors") && rows.join(" || ") === `Old Mill Pottery / Removed by Kale, ${addedOn(0)}` && (await removedVendors.getByRole("button", { name: "Restore Old Mill Pottery" }).isVisible()), rows.join(" || "));

  // ------------------------------------------------------------------
  section("3. Adding a vendor: a refused press keeps everything typed");
  await kale.getByRole("link", { name: "Add vendor" }).click();
  await kale.getByRole("heading", { level: 1, name: "New vendor" }).waitFor();
  const newVendor = kale.getByRole("form", { name: "New vendor" });
  const vendorNotes = newVendor.getByRole("textbox", { name: "Notes" });
  await vendorNotes.waitFor();
  const addVendor = newVendor.getByRole("button", { name: "Add vendor" });
  await addVendor.click();
  check("a vendor needs a name or a company, said in place", (await eventually(async () => (await alertText(newVendor)) === NAME_OR_COMPANY)) && kale.url() === `${BASE_URL}/vendors/new`, await alertText(newVendor));
  // Typed the way people type: spaces at the ends and doubled in the middle.
  await newVendor.getByLabel("Name", { exact: true }).fill("  Jo   Nilsen ");
  await newVendor.getByLabel("Company", { exact: true }).fill("Fargo Awning Company");
  await newVendor.getByLabel("Phone", { exact: true }).fill(" 701 555  0101 (cell) ");
  await newVendor.getByLabel("Email", { exact: true }).fill("jo@example.com");
  const sentByReturn = await sentWhile(kale, () => newVendor.getByLabel("Company", { exact: true }).press("Enter"));
  check("Return in a one-line box does not send the form", sentByReturn === 0 && kale.url() === `${BASE_URL}/vendors/new`, `${sentByReturn} sent`);
  await newVendor.getByLabel("What they handle").fill("x".repeat(201));
  await newVendor.getByRole("radio", { name: "Garden Center", exact: true }).check();
  await newVendor.getByLabel("Last contacted").fill(day(-1));
  check("the date box is the browser's own", (await newVendor.getByLabel("Last contacted").getAttribute("type")) === "date");
  // The notes: the small editor, with its formatting buttons behind "Formatting".
  check("the notes box has no Save of its own, and its formatting buttons are folded away", (await newVendor.getByRole("toolbar", { name: "Formatting" }).count()) === 0 && (await newVendor.locator(".editor-block").getByRole("button").allInnerTexts()).join("|") === "Formatting");
  await vendorNotes.click();
  await kale.keyboard.type("Quoted twice.  Prefers a call -- *mornings* ");
  await newVendor.getByRole("button", { name: "Formatting" }).click();
  check("Formatting shows the formatting buttons", await newVendor.getByRole("toolbar", { name: "Formatting" }).isVisible());
  await newVendor.getByRole("button", { name: "Bold" }).click();
  await kale.keyboard.type("only");
  await newVendor.getByRole("button", { name: "Bold" }).click();
  await kale.keyboard.type(".");
  await newVendor.getByRole("button", { name: "Formatting" }).click();
  check("and hides them again", (await newVendor.getByRole("toolbar", { name: "Formatting" }).count()) === 0);
  check("what is typed in the notes is kept on this device until it is saved", await eventually(async () => (await draftKeys(kale, "vendor:new")).length === 1), (await draftKeys(kale)).join(", "));
  const typedVendor = await heldByVendorForm(newVendor);
  await addVendor.click();
  check("a line that is too long is refused with its name and length", (await eventually(async () => (await alertText(newVendor)) === '"What they handle" can be up to 200 characters. This is 201.')), await alertText(newVendor));
  check("and everything typed is still in the form", (await heldByVendorForm(newVendor)) === typedVendor && kale.url() === `${BASE_URL}/vendors/new`, await heldByVendorForm(newVendor));
  await eventually(() => addVendor.isEnabled());
  await shot(kale, "p4-desktop-04-new-vendor-refused", { fullPage: true });
  await newVendor.getByLabel("What they handle").fill("Awnings   and shade sails");
  await addVendor.click();
  await kale.waitForURL(new RegExp(`/vendors/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: JO }).waitFor();
  const joUrl = kale.url();
  check("saving opens the vendor's page, named Name, Company", kale.url().startsWith(`${BASE_URL}/vendors/`));
  const joFacts = `Name: Jo Nilsen | Company: Fargo Awning Company | Phone: 701 555  0101 (cell) | Email: jo@example.com | What they handle: ${JO_HANDLES} | Business: Garden Center | Last contacted: ${fullDay(day(-1))} | Notes: ${JO_NOTES}`;
  check("its page shows all eight fields: names single-spaced, the phone as typed apart from its ends, the notes exactly as typed", (await factsOf(kale)) === joFacts, await factsOf(kale));
  check("formatting chosen in the notes is kept", (await kale.locator(".record-facts .rich strong").innerText()) === "only");
  check("the phone number and the email address are links there too", (await kale.locator(".record-facts").getByRole("link", { name: "701 555 0101 (cell)" }).getAttribute("href")) === "tel:7015550101" && (await kale.locator(".record-facts").getByRole("link", { name: "jo@example.com" }).getAttribute("href")) === "mailto:jo@example.com");
  check("a quiet line says who added it and when", (await historyOf(kale)) === `Added by Kale, ${today()}`, await historyOf(kale));
  check("the copy of the notes kept on the device is gone once saved", (await draftKeys(kale, "vendor:")).length === 0, (await draftKeys(kale)).join(", "));
  check("an Owner has Edit and Remove on a vendor's page", (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove");
  await kale.getByRole("navigation", { name: "Back" }).getByRole("link", { name: "Vendors" }).click();
  await kale.getByRole("heading", { level: 1, name: "Vendors", exact: true }).waitFor();
  check("the new vendor is in the list, in its place by company", (await namesOf(vendorList(kale))) === `Lena Brandt, Brandt Paper Goods|${JO}|Mike|Sam Ortega, Northside Electric|${PRAIRIE}|Red River Roasters|Valley Greenhouse Supply`, await namesOf(vendorList(kale)));

  // ------------------------------------------------------------------
  section("4. Two people change one vendor");
  await kale.goto(`${joUrl}/edit`);
  await kale.getByRole("heading", { level: 1, name: "Edit vendor" }).waitFor();
  const editVendor = kale.getByRole("form", { name: "Edit vendor" });
  await editVendor.getByRole("textbox", { name: "Notes" }).waitFor();
  check("the edit form starts from what is saved", (await heldByVendorForm(editVendor)) === JSON.stringify({ name: "Jo Nilsen", company: "Fargo Awning Company", phone: "701 555  0101 (cell)", email: "jo@example.com", handles: JO_HANDLES, business: "Garden Center", lastContacted: day(-1), notes: JO_NOTES }), await heldByVendorForm(editVendor));
  await editVendor.getByLabel("Phone", { exact: true }).fill("701 555 0102");
  await editVendor.getByLabel("What they handle").fill("Awnings, shade sails and repairs");
  await editVendor.getByRole("textbox", { name: "Notes" }).click();
  await kale.keyboard.press("Control+End");
  await kale.keyboard.type(" Kale typed this.");
  await eventually(async () => (await draftKeys(kale, "vendor:")).length === 1);
  const kaleTyped = await heldByVendorForm(editVendor);
  // Meanwhile Casey changes the same vendor and saves.
  await casey.goto(`${joUrl}/edit`);
  const caseyEdit = casey.getByRole("form", { name: "Edit vendor" });
  await caseyEdit.getByRole("textbox", { name: "Notes" }).waitFor();
  await caseyEdit.getByLabel("Email", { exact: true }).fill("jo.nilsen@example.com");
  await caseyEdit.getByRole("radio", { name: "Both", exact: true }).check();
  await caseyEdit.getByRole("button", { name: "Save changes" }).click();
  await casey.waitForURL(joUrl);
  check("Casey's change is saved, and the quiet line says who last changed the vendor", (await eventually(async () => (await historyOf(casey)) === `Added by Kale, ${today()} · Last changed by Casey, ${today()}`)) && (await factsOf(casey)).includes("Email: jo.nilsen@example.com | What they handle: Awnings and shade sails | Business: Both"), `${await historyOf(casey)} / ${await factsOf(casey)}`);
  const saveVendor = editVendor.getByRole("button", { name: "Save changes" });
  await saveVendor.click();
  check("Kale's Save from the page he had open is refused: it says who changed the vendor, and what he can do", await eventually(async () => (await alertText(editVendor)) === changedBy("Casey", "vendor")), await alertText(editVendor));
  check("nothing he typed is lost, and he is still on the form", (await heldByVendorForm(editVendor)) === kaleTyped && kale.url() === `${joUrl}/edit` && (await draftKeys(kale, "vendor:")).length === 1, await heldByVendorForm(editVendor));
  await eventually(() => saveVendor.isEnabled());
  await shot(kale, "p4-desktop-05-vendor-changed-meanwhile", { fullPage: true });
  await casey.reload();
  check("nothing of his was saved by the refused press", (await factsOf(casey)).includes("Phone: 701 555  0101 (cell) | Email: jo.nilsen@example.com"), await factsOf(casey));
  await saveVendor.click();
  await kale.waitForURL(joUrl);
  check("pressing Save again replaces her changes with what is in his form", (await eventually(async () => (await factsOf(kale)) === `Name: Jo Nilsen | Company: Fargo Awning Company | Phone: 701 555 0102 | Email: jo@example.com | What they handle: Awnings, shade sails and repairs | Business: Garden Center | Last contacted: ${fullDay(day(-1))} | Notes: ${JO_NOTES} Kale typed this.`)) && (await historyOf(kale)) === `Added by Kale, ${today()} · Last changed by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);

  // The same person on two pages: the sentence does not blame "someone".
  await editLink(kale).click();
  await kale.getByRole("heading", { level: 1, name: "Edit vendor" }).waitFor();
  await editVendor.getByRole("textbox", { name: "Notes" }).waitFor();
  await editVendor.getByLabel("Phone", { exact: true }).fill("701 555 0103");
  const kaleTab = await kaleContext.newPage();
  trackErrors(kaleTab, errors);
  await kaleTab.goto(`${joUrl}/edit`);
  const tabEdit = kaleTab.getByRole("form", { name: "Edit vendor" });
  await tabEdit.getByRole("textbox", { name: "Notes" }).waitFor();
  await tabEdit.getByLabel("Last contacted").fill(day(0));
  await tabEdit.getByRole("button", { name: "Save changes" }).click();
  await kaleTab.waitForURL(joUrl);
  await kaleTab.close();
  await saveVendor.click();
  check("a change he made himself on another page is named as his own", await eventually(async () => (await alertText(editVendor)) === changedByYou("vendor")), await alertText(editVendor));
  await eventually(() => saveVendor.isEnabled());
  await saveVendor.click();
  await kale.waitForURL(joUrl);
  check("and Save again goes through there too", await eventually(async () => (await factsOf(kale)).includes(`Phone: 701 555 0103 | Email: jo@example.com`) && (await factsOf(kale)).includes(`Last contacted: ${fullDay(day(-1))}`)), await factsOf(kale));

  // A vendor that is removed while its edit form is open.
  await openList(kale, "/vendors", "Vendors");
  await vendorList(kale).getByRole("link", { name: "Mike", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Mike", exact: true }).waitFor();
  const mikeUrl = kale.url();
  check("a field that was left empty says so, so the page shows every field", (await factsOf(kale)) === "Name: Mike | Company: Not filled in | Phone: ask at the counter | Email: Not filled in | What they handle: Snow removal | Business: None | Last contacted: Not filled in | Notes: Not filled in", await factsOf(kale));
  await editLink(kale).click();
  await kale.getByRole("heading", { level: 1, name: "Edit vendor" }).waitFor();
  await editVendor.getByRole("textbox", { name: "Notes" }).waitFor();
  await editVendor.getByLabel("Company", { exact: true }).fill("Mike's Plowing");
  await editVendor.getByRole("textbox", { name: "Notes" }).click();
  await kale.keyboard.type("Comes after four inches.");
  const mikeTyped = await heldByVendorForm(editVendor);
  await casey.goto(mikeUrl);
  await mainOf(casey).getByRole("button", { name: "Remove", exact: true }).click();
  const removeQuestion = casey.getByRole("group", { name: "Remove" });
  check("Remove asks first, in place, and says that nothing is deleted", (await removeQuestion.locator("p").first().innerText()) === REMOVE_VENDOR && (await removeQuestion.getByRole("button").allInnerTexts()).join("|") === "Remove vendor|Keep it" && (await casey.getByRole("dialog").count()) === 0 && (await editLink(casey).isHidden()), await removeQuestion.locator("p").first().innerText());
  await removeQuestion.getByRole("button", { name: "Keep it" }).click();
  check("Keep it leaves the vendor as it is", (await eventually(async () => (await mainOf(casey).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove")) && (await casey.locator(".notice").count()) === 0);
  await removeHere(casey, "Remove vendor");
  const removedNotice = (page) => page.locator(".notice").filter({ hasText: /^Removed by / });
  check("the removed vendor's page says who removed it and when, and offers Restore instead of Edit and Remove", (await removedSays(removedNotice(casey))) === `Removed by Casey, ${today()}. This vendor is hidden from the list and can no longer be chosen on a form. Nothing was deleted.` && (await removedNotice(casey).getByRole("button").allInnerTexts()).join("|") === "Restore" && (await casey.locator(".record-actions").count()) === 0, await removedNotice(casey).innerText());
  await saveVendor.click();
  check("Save on a vendor that was removed meanwhile says who removed it, and that what was typed is still there", await eventually(async () => (await alertText(editVendor)) === removedBy("Casey", "vendor")), await alertText(editVendor));
  check("the form stays, with everything typed", (await heldByVendorForm(editVendor)) === mikeTyped && kale.url() === `${mikeUrl}/edit` && (await saveVendor.isVisible()), await heldByVendorForm(editVendor));
  // (Opened again by its address, the edit form of a removed vendor is not there any more.)
  await kale.goto(`${mikeUrl}/edit`);
  await kale.getByRole("heading", { level: 1 }).waitFor();
  check("the edit form of a removed vendor cannot be opened: its address leads to the vendor's page, which has Restore", kale.url() === mikeUrl && (await mainOf(kale).locator("form").count()) === 0 && (await removedNotice(kale).getByRole("button", { name: "Restore" }).isVisible()), kale.url());
  await openList(kale, "/vendors", "Vendors");
  check("the removed vendor has left the list", (await namesOf(vendorList(kale))) === `Lena Brandt, Brandt Paper Goods|${JO}|Sam Ortega, Northside Electric|${PRAIRIE}|Red River Roasters|Valley Greenhouse Supply`, await namesOf(vendorList(kale)));
  await fold(kale, "Removed").locator("summary").click();
  check("and is under Removed (2), the latest removal first", (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (2)" && (await namesOf(fold(kale, "Removed"))) === "Mike|Old Mill Pottery", await namesOf(fold(kale, "Removed")));
  await shot(kale, "p4-desktop-06-vendors-removed", { fullPage: true });
  await fold(kale, "Removed").getByRole("button", { name: "Restore Mike" }).click();
  check("Restore puts the vendor back in the list with everything it had", (await eventually(async () => (await rowsOf(vendorList(kale))).includes(ROW_MIKE))) && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)", (await rowsOf(vendorList(kale))).join(" || "));
  // (What he typed for Mike was never saved: the copy of the notes is still on his device.)
  check("the notes typed on the refused form are still kept on the device", (await draftKeys(kale, "vendor:")).length === 1);

  // ------------------------------------------------------------------
  section("5. Order deadlines: the list, overdue first, the status changed in the row");
  await openList(kale, "/orders", "Order deadlines");
  rows = await rowsOf(orderList(kale));
  check("what is not confirmed is listed overdue first, then soonest first, each with its vendor", rows.join(" || ") === [ORDER_BEANS(), ORDER_BASKETS(), ORDER_POTATOES(), ORDER_POTS(), ORDER_ANNUALS(), ORDER_LIGHTS()].join(" || "), rows.join(" || "));
  const flags = orderList(kale).locator(".record-flag");
  const flagLook = (await flags.count()) > 0 ? await flags.first().evaluate((el) => `${getComputedStyle(el).color} ${getComputedStyle(el).fontWeight}`) : "missing";
  check("overdue is said in words that stand out without colour", (await flags.allInnerTexts()).join("|") === `Overdue, was due ${nearDay(day(-8))}|Overdue, was due ${nearDay(day(-2))}` && flagLook === "rgb(0, 0, 0) 700", `${(await flags.allInnerTexts()).join("|")} / ${flagLook}`);
  check("an order that was submitted in time is not overdue, though its day has passed", rows[2] === ORDER_POTATOES() && day(-3) < dateKey(new Date()));
  check("an order from a vendor that was removed since still names it, with (removed)", (await orderList(kale).getByRole("link", { name: "Old Mill Pottery (removed)" }).count()) === 1);
  check("the list names its home section", (await linksOf(kale.getByRole("navigation", { name: "Manual section" }))) === "7.2 Order Deadlines");
  check("it says how it is ordered, and that choosing a status saves it", (await kale.locator(".page-head .meta").innerText()) === "What is not confirmed yet: overdue first, then soonest first. Choosing another status in a row saves it right away.", await kale.locator(".page-head .meta").innerText());
  const statusBoxes = async (page) => (await orderList(page).getByRole("combobox").evaluateAll((boxes) => boxes.map((box) => `${box.getAttribute("aria-label")}: ${box.selectedOptions[0].textContent}`))).join("|");
  check("an Owner has each status in a box in its row, named after the order", (await statusBoxes(kale)) === "Status of Coffee beans for opening week: Not started|Status of Hanging baskets: Not started|Status of Seed potatoes: Submitted|Status of Clay pots for the patio: Not started|Status of Spring annuals: Not started|Status of Patio string lights: Submitted", await statusBoxes(kale));
  const confirmed = fold(kale, "Confirmed");
  check("the confirmed ones are folded away under the list", (await confirmed.locator("summary").innerText()) === "Confirmed (1)" && !(await confirmed.evaluate((el) => el.open)));
  await confirmed.locator("summary").click();
  check("and are there when asked for", (await rowsOf(confirmed.getByRole("list", { name: "Confirmed order deadlines" }))).join(" || ") === ORDER_BANNER(), (await rowsOf(confirmed)).join(" || "));
  await fold(kale, "Removed").locator("summary").click();
  rows = await rowsOf(fold(kale, "Removed").getByRole("list", { name: "Removed order deadlines" }));
  check("removed order deadlines are folded away too, with who removed them", (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)" && rows.join(" || ") === `Paper cups, first order / Lena Brandt, Brandt Paper Goods · Removed by Casey, ${addedOn(0)}` && (await fold(kale, "Removed").locator("p").first().innerText()) === REMOVED_NOTE("order deadlines"), rows.join(" || "));
  await shot(kale, "p4-desktop-07-orders", { fullPage: true });

  // The status, changed right in the row: choose, and it is saved.
  await openList(casey, "/orders", "Order deadlines");
  const sentByStatus = await sentWhile(kale, () => kale.getByRole("combobox", { name: "Status of Hanging baskets" }).selectOption({ label: "Submitted" }));
  check("choosing another status in the row saves it, with nothing else to press", sentByStatus === 1 && (await eventually(async () => (await rowsOf(orderList(kale))).join(" || ") === [ORDER_BEANS(), ORDER_POTATOES(), `Hanging baskets / Order by ${nearDay(day(-2))} · Valley Greenhouse Supply · Garden Center`, ORDER_POTS(), ORDER_ANNUALS(), ORDER_LIGHTS()].join(" || "))), `${sentByStatus} sent / ${(await rowsOf(orderList(kale))).join(" || ")}`);
  check("an order that is submitted is no longer overdue", (await orderList(kale).locator(".record-flag").count()) === 1 && (await kale.getByRole("combobox", { name: "Status of Hanging baskets" }).inputValue()) === "submitted");
  // Casey's list was opened before that. Her press is the later one, and wins.
  await casey.getByRole("combobox", { name: "Status of Seed potatoes" }).selectOption({ label: "Confirmed" });
  check("an order set to Confirmed moves under the fold, the latest date first", (await eventually(async () => (await fold(casey, "Confirmed").locator("summary").innerText()) === "Confirmed (2)")) && (await namesOf(orderList(casey))) === "Coffee beans for opening week|Hanging baskets|Clay pots for the patio|Spring annuals|Patio string lights" && (await namesOf(fold(casey, "Confirmed"))) === "Seed potatoes|Opening banner", `${await namesOf(orderList(casey))} / ${await namesOf(fold(casey, "Confirmed"))}`);
  check("her list shows Kale's change as well, once it is drawn again", (await casey.getByRole("combobox", { name: "Status of Hanging baskets" }).inputValue()) === "submitted");
  await fold(casey, "Confirmed").locator("summary").click();
  await fold(casey, "Confirmed").getByRole("combobox", { name: "Status of Seed potatoes" }).selectOption({ label: "Submitted" });
  check("and it comes back from the fold the same way", (await eventually(async () => (await namesOf(orderList(casey))) === "Coffee beans for opening week|Seed potatoes|Hanging baskets|Clay pots for the patio|Spring annuals|Patio string lights")) && (await fold(casey, "Confirmed").locator("summary").innerText()) === "Confirmed (1)", await namesOf(orderList(casey)));
  await kale.reload();
  await fold(kale, "Removed").locator("summary").click();
  await fold(kale, "Removed").getByRole("button", { name: "Restore Paper cups, first order" }).click();
  check("a restored order deadline is back in the list at its date, and the Removed fold is gone when it is empty", (await eventually(async () => (await rowsOf(orderList(kale))).join(" || ") === [ORDER_BEANS(), ORDER_POTATOES(), `Hanging baskets / Order by ${nearDay(day(-2))} · Valley Greenhouse Supply · Garden Center`, ORDER_CUPS(), ORDER_POTS(), ORDER_ANNUALS(), ORDER_LIGHTS()].join(" || "))) && (await fold(kale, "Removed").count()) === 0, (await rowsOf(orderList(kale))).join(" || "));

  // ------------------------------------------------------------------
  section("6. Adding an order deadline, with a vendor that is not in the list yet");
  await kale.getByRole("link", { name: "Add order deadline" }).click();
  await kale.getByRole("heading", { level: 1, name: "New order deadline" }).waitFor();
  const newOrder = kale.getByRole("form", { name: "New order deadline" });
  await newOrder.getByRole("textbox", { name: "Notes" }).waitFor();
  const vendorBox = newOrder.getByLabel("Vendor", { exact: true });
  const addOrder = newOrder.getByRole("button", { name: "Add order deadline" });
  check("the vendor box offers New vendor and every vendor that is not removed, A to Z", (await optionsOf(vendorBox)) === `Choose a vendor|New vendor|Lena Brandt, Brandt Paper Goods|${JO}|Mike|Sam Ortega, Northside Electric|${PRAIRIE}|Red River Roasters|Valley Greenhouse Supply`, await optionsOf(vendorBox));
  check("the form starts as Not started, with no business", (await heldByOrderForm(newOrder)) === JSON.stringify({ vendor: "Choose a vendor", newVendor: null, what: "", dueDate: "", status: "Not started", business: "None", notes: "" }), await heldByOrderForm(newOrder));
  await addOrder.click();
  check("an order deadline needs a vendor", await eventually(async () => (await alertText(newOrder)) === CHOOSE_A_VENDOR), await alertText(newOrder));
  await vendorBox.selectOption({ label: "New vendor" });
  const newName = newOrder.getByLabel("Company or name");
  check("New vendor opens one box for its company or name, right in the form", (await newName.isVisible()) && (await newOrder.locator(".new-vendor .hint").innerText()) === NEW_VENDOR_HINT);
  await eventually(() => addOrder.isEnabled());
  await addOrder.click();
  check("the new vendor needs a name", await eventually(async () => (await alertText(newOrder)) === fillIn("Company or name")), await alertText(newOrder));
  await newName.fill(` ${DAKOTA} `);
  await eventually(() => addOrder.isEnabled());
  await addOrder.click();
  check("it needs to say what is being ordered", await eventually(async () => (await alertText(newOrder)) === fillIn("What is being ordered")), await alertText(newOrder));
  await newOrder.getByLabel("What is being ordered").fill(MULCH);
  const sentByReturnOrder = await sentWhile(kale, () => newOrder.getByLabel("What is being ordered").press("Enter"));
  check("Return in a one-line box does not send this form either", sentByReturnOrder === 0, `${sentByReturnOrder} sent`);
  await newOrder.getByRole("radio", { name: "Submitted", exact: true }).check();
  await newOrder.getByRole("radio", { name: "Garden Center", exact: true }).check();
  await newOrder.getByRole("textbox", { name: "Notes" }).click();
  await kale.keyboard.type(MULCH_NOTES);
  const typedOrder = await heldByOrderForm(newOrder);
  await eventually(() => addOrder.isEnabled());
  await addOrder.click();
  check("and a date to order by", await eventually(async () => (await alertText(newOrder)) === 'Choose a date for "Order by".'), await alertText(newOrder));
  check("after four refused presses everything typed is still in the form, and no vendor was added", (await heldByOrderForm(newOrder)) === typedOrder && kale.url() === `${BASE_URL}/orders/new`, await heldByOrderForm(newOrder));
  await eventually(() => addOrder.isEnabled());
  await shot(kale, "p4-desktop-08-new-order-new-vendor", { fullPage: true });
  await casey.goto(`${BASE_URL}/vendors`);
  check("a refused press adds no vendor", (await vendorList(casey).getByText(DAKOTA).count()) === 0);
  await newOrder.getByLabel("Order by").fill(day(9));
  await addOrder.click();
  await kale.waitForURL(new RegExp(`/orders/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: MULCH }).waitFor();
  check("saving opens the order deadline's page: the vendor, the date, the status in a box, the business, the notes as typed", (await factsOf(kale)) === `Vendor: ${DAKOTA} | Order by: ${fullDay(day(9))} | Status: [Submitted] | Business: Garden Center | Notes: ${MULCH_NOTES}`, await factsOf(kale));
  check("the quiet line says who added it", (await historyOf(kale)) === `Added by Kale, ${today()}`, await historyOf(kale));
  await shot(kale, "p4-desktop-09-order", { fullPage: true });
  await kale.locator(".record-facts").getByRole("link", { name: DAKOTA }).click();
  await kale.getByRole("heading", { level: 1, name: DAKOTA }).waitFor();
  check("the new vendor was saved with it: its page has the company, and the rest waits to be filled in", (await factsOf(kale)) === `Name: Not filled in | Company: ${DAKOTA} | Phone: Not filled in | Email: Not filled in | What they handle: Not filled in | Business: None | Last contacted: Not filled in | Notes: Not filled in`, await factsOf(kale));
  const dakotaOrders = kale.getByRole("region", { name: "Order deadlines (1)" });
  check("a vendor's page lists its order deadlines", (await rowsOf(dakotaOrders)).join(" || ") === `${MULCH} / Order by ${nearDay(day(9))} · Submitted · Garden Center`, (await rowsOf(dakotaOrders)).join(" || "));
  await shot(kale, "p4-desktop-10-vendor", { fullPage: true });

  // A vendor that is removed while a form that has it chosen is open.
  await kale.goto(`${BASE_URL}/orders/new`);
  await newOrder.getByRole("textbox", { name: "Notes" }).waitFor();
  await vendorBox.selectOption({ label: JO });
  await newOrder.getByLabel("What is being ordered").fill(AWNING);
  await newOrder.getByLabel("Order by").fill(day(20));
  await casey.goto(joUrl);
  await removeHere(casey, "Remove vendor");
  await addOrder.click();
  check("a vendor that was removed meanwhile cannot be chosen, and the form says so by name", await eventually(async () => (await alertText(newOrder)) === `${JO} has been removed, so it can't be chosen. Choose another vendor.`), await alertText(newOrder));
  check("the vendor box now shows the vendors as they are: that one is gone, and nothing is chosen", (await eventually(async () => (await shownIn(vendorBox)) === "Choose a vendor")) && !(await optionsOf(vendorBox)).includes("Jo Nilsen") && (await optionsOf(vendorBox)).includes(DAKOTA), `${await shownIn(vendorBox)} / ${await optionsOf(vendorBox)}`);
  check("the rest of the form is as it was typed", (await newOrder.getByLabel("What is being ordered").inputValue()) === AWNING && (await newOrder.getByLabel("Order by").inputValue()) === day(20));
  await eventually(() => addOrder.isEnabled());
  await addOrder.click();
  check("what the box shows is what is sent: pressing again asks for a vendor", await eventually(async () => (await alertText(newOrder)) === CHOOSE_A_VENDOR), await alertText(newOrder));
  await vendorBox.selectOption({ label: "Sam Ortega, Northside Electric" });
  await eventually(() => addOrder.isEnabled());
  await addOrder.click();
  await kale.waitForURL(new RegExp(`/orders/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: AWNING }).waitFor();
  const awningUrl = kale.url();
  check("with another vendor chosen it is saved", (await factsOf(kale)) === `Vendor: Sam Ortega, Northside Electric | Order by: ${fullDay(day(20))} | Status: [Not started] | Business: None | Notes: Not filled in`, await factsOf(kale));
  // Kale puts Jo back, from the removed vendor's own page.
  await kale.goto(joUrl);
  await removedNotice(kale).getByRole("button", { name: "Restore" }).click();
  check("Restore on a removed vendor's page brings back Edit and Remove", (await eventually(async () => (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove")) && (await removedNotice(kale).count()) === 0);

  // ------------------------------------------------------------------
  section("7. Changing an order deadline");
  await openList(kale, "/orders", "Order deadlines");
  await orderList(kale).getByRole("link", { name: "Clay pots for the patio" }).click();
  await kale.getByRole("heading", { level: 1, name: "Clay pots for the patio" }).waitFor();
  const potsUrl = kale.url();
  await editLink(kale).click();
  await kale.getByRole("heading", { level: 1, name: "Edit order deadline" }).waitFor();
  const editOrder = kale.getByRole("form", { name: "Edit order deadline" });
  await editOrder.getByRole("textbox", { name: "Notes" }).waitFor();
  const editVendorBox = editOrder.getByLabel("Vendor", { exact: true });
  const saveOrder = editOrder.getByRole("button", { name: "Save changes" });
  check("a vendor that was removed since stays the order's choice, named with (removed)", (await shownIn(editVendorBox)) === "Old Mill Pottery (removed)" && (await heldByOrderForm(editOrder)) === JSON.stringify({ vendor: "Old Mill Pottery (removed)", newVendor: null, what: "Clay pots for the patio", dueDate: day(5), status: "Not started", business: "None", notes: "" }), await heldByOrderForm(editOrder));
  await editOrder.getByLabel("Order by").fill(day(6));
  // Saved from the keyboard: Ctrl+Enter in the notes presses the form's button.
  await editOrder.getByRole("textbox", { name: "Notes" }).click();
  await kale.keyboard.press("Control+Enter");
  await kale.waitForURL(potsUrl);
  check("saving something else (with Ctrl+Enter in the notes) leaves that vendor as it is", (await eventually(async () => (await factsOf(kale)) === `Vendor: Old Mill Pottery (removed) | Order by: ${fullDay(day(6))} | Status: [Not started] | Business: None | Notes: Not filled in`)) && (await historyOf(kale)) === `Added by Kale, ${addedOn(20)} · Last changed by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  await kale.locator(".record-facts").getByRole("link", { name: "Old Mill Pottery (removed)" }).click();
  await kale.getByRole("heading", { level: 1, name: "Old Mill Pottery", exact: true }).waitFor();
  check("the link leads to the removed vendor's page, which lists the order", (await removedSays(removedNotice(kale))).startsWith(`Removed by Kale, ${addedOn(0)}.`) && (await namesOf(kale.getByRole("region", { name: "Order deadlines (1)" }))) === "Clay pots for the patio");
  await shot(kale, "p4-desktop-11-removed-vendor", { fullPage: true });

  // Two people: Casey sets the status in her list while Kale has the edit form open.
  await openList(kale, "/orders", "Order deadlines");
  await orderList(kale).getByRole("link", { name: "Spring annuals" }).click();
  await kale.getByRole("heading", { level: 1, name: "Spring annuals" }).waitFor();
  const annualsUrl = kale.url();
  await editLink(kale).click();
  await editOrder.getByRole("textbox", { name: "Notes" }).waitFor();
  await editOrder.getByLabel("What is being ordered").fill(ANNUALS_NOW);
  await editOrder.getByRole("textbox", { name: "Notes" }).click();
  await kale.keyboard.press("Control+End");
  await kale.keyboard.type(" Kale added this.");
  const annualsTyped = await heldByOrderForm(editOrder);
  await openList(casey, "/orders", "Order deadlines");
  await casey.getByRole("combobox", { name: "Status of Spring annuals" }).selectOption({ label: "Submitted" });
  await eventually(async () => (await casey.getByRole("combobox", { name: "Status of Spring annuals" }).inputValue()) === "submitted");
  await saveOrder.click();
  check("a status set by someone else meanwhile counts as a change: Save is refused once, with her name", await eventually(async () => (await alertText(editOrder)) === changedBy("Casey", "order deadline")), await alertText(editOrder));
  check("the form keeps everything typed, the status it showed included", (await heldByOrderForm(editOrder)) === annualsTyped && kale.url() === `${annualsUrl}/edit`, await heldByOrderForm(editOrder));
  await eventually(() => saveOrder.isEnabled());
  await saveOrder.click();
  await kale.waitForURL(annualsUrl);
  check("Save again replaces her change with what is in the form", (await eventually(async () => (await factsOf(kale)) === `Vendor: Valley Greenhouse Supply | Order by: ${fullDay(day(12))} | Status: [Not started] | Business: Garden Center | Notes: Half flats of petunias and marigolds. / Ask for the same mix as last year. Kale added this.`)) && (await kale.getByRole("heading", { level: 1 }).innerText()) === ANNUALS_NOW, await factsOf(kale));
  check("the quiet lines say who last changed it and who set the status it has now", (await historyOf(kale)) === `Added by Kale, ${addedOn(7)} · Last changed by Kale, ${today()} | Status set by Kale, ${today()}`, await historyOf(kale));

  // An order deadline that is removed while its edit form is open.
  await openList(kale, "/orders", "Order deadlines");
  await orderList(kale).getByRole("link", { name: "Patio string lights" }).click();
  await kale.getByRole("heading", { level: 1, name: "Patio string lights" }).waitFor();
  const lightsUrl = kale.url();
  await editLink(kale).click();
  await editOrder.getByRole("textbox", { name: "Notes" }).waitFor();
  await editOrder.getByLabel("What is being ordered").fill("Patio string lights, warm white");
  const lightsTyped = await heldByOrderForm(editOrder);
  await casey.goto(lightsUrl);
  await mainOf(casey).getByRole("button", { name: "Remove", exact: true }).click();
  check("removing an order deadline asks first, in place", (await casey.getByRole("group", { name: "Remove" }).locator("p").first().innerText()) === REMOVE_ORDER && (await casey.getByRole("group", { name: "Remove" }).getByRole("button").allInnerTexts()).join("|") === "Remove order deadline|Keep it" && (await casey.getByRole("dialog").count()) === 0);
  await casey.getByRole("button", { name: "Remove order deadline" }).click();
  await removedNotice(casey).waitFor();
  check("its page then says who removed it, and has Restore in place of every other control", (await removedSays(removedNotice(casey))) === `Removed by Casey, ${today()}. This order deadline is hidden from the list. Nothing was deleted.` && (await controlsOf(casey)) === "button:Restore" && (await factsOf(casey)).includes("Status: Submitted"), `${await removedNotice(casey).innerText()} / ${await controlsOf(casey)}`);
  await saveOrder.click();
  check("Save on an order deadline that was removed meanwhile says who removed it", await eventually(async () => (await alertText(editOrder)) === removedBy("Casey", "order deadline")), await alertText(editOrder));
  check("the form stays, with everything typed", (await heldByOrderForm(editOrder)) === lightsTyped && kale.url() === `${lightsUrl}/edit`, await heldByOrderForm(editOrder));
  await editOrder.getByRole("link", { name: "Cancel" }).click();
  await kale.waitForURL(lightsUrl);
  await removedNotice(kale).getByRole("button", { name: "Restore" }).click();
  check("Restore on its page brings it back as it was saved", (await eventually(async () => (await removedNotice(kale).count()) === 0)) && (await factsOf(kale)) === `Vendor: Sam Ortega, Northside Electric | Order by: ${fullDay(day(30))} | Status: [Submitted] | Business: None | Notes: Not filled in`, await factsOf(kale));

  // ------------------------------------------------------------------
  section("8. An order deadline's own page");
  await kale.goto(awningUrl);
  await kale.getByRole("heading", { level: 1, name: AWNING }).waitFor();
  check("an Owner has Edit and Remove there, and the status in a box", (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove" && (await controlsOf(kale)) === "select:Status|button:Remove", await controlsOf(kale));
  const sentOnPage = await sentWhile(kale, () => kale.getByRole("combobox", { name: "Status" }).selectOption({ label: "Confirmed" }));
  check("the status can be set on the page as well, and the quiet line then says who set it", sentOnPage === 1 && (await eventually(async () => (await historyOf(kale)) === `Added by Kale, ${today()} · Last changed by Kale, ${today()} | Status set by Kale, ${today()}`)) && (await factsOf(kale)).includes("Status: [Confirmed]"), `${sentOnPage} sent / ${await historyOf(kale)}`);
  await kale.goto(potsUrl);
  await kale.getByRole("heading", { level: 1, name: "Clay pots for the patio" }).waitFor();
  check("an order that is not overdue says nothing above its facts", (await kale.locator(".record-head-flag").count()) === 0);
  await openList(kale, "/orders", "Order deadlines");
  await orderList(kale).getByRole("link", { name: "Coffee beans for opening week" }).click();
  await kale.getByRole("heading", { level: 1, name: "Coffee beans for opening week" }).waitFor();
  check("an overdue one says so above its facts, in the same words as the list", (await kale.locator(".record-head-flag").innerText({ timeout: 3000 }).catch(() => "missing")) === `Overdue, was due ${nearDay(day(-8))}` && (await factsOf(kale)) === `Vendor: Red River Roasters | Order by: ${fullDay(day(-8))} | Status: [Not started] | Business: Coffee Shop | Notes: Not filled in`, await factsOf(kale));
  await kale.goto(awningUrl);
  await removeHere(kale, "Remove order deadline");
  await openList(kale, "/orders", "Order deadlines");
  await fold(kale, "Removed").locator("summary").click();
  check("a removed order deadline is in neither the list nor the Confirmed fold, only under Removed", (await kale.getByRole("link", { name: AWNING }).count()) === 1 && (await rowsOf(fold(kale, "Removed"))).join(" || ") === `${AWNING} / Sam Ortega, Northside Electric · Removed by Kale, ${today()}` && (await fold(kale, "Confirmed").locator("summary").innerText()) === "Confirmed (1)", (await rowsOf(fold(kale, "Removed"))).join(" || "));
  await goToSection(kale, "Vendors and Purchasing", "7.2 Order Deadlines");
  rows = await rowsOf(kale.getByRole("region", { name: "Order deadlines", exact: true }));
  check("the home section's block follows the list as it is now", rows.join(" || ") === [WORD_BEANS(), WORD_POTATOES(), `Hanging baskets / Order by ${nearDay(day(-2))} · Valley Greenhouse Supply · Submitted · Garden Center`, `Paper cups, first order / Order by ${nearDay(day(3))} · Lena Brandt, Brandt Paper Goods · Not started · Coffee Shop`, `Clay pots for the patio / Order by ${nearDay(day(6))} · Old Mill Pottery (removed) · Not started`].join(" || "), rows.join(" || "));

  // ------------------------------------------------------------------
  section("9. An Advisor reads everything and changes nothing");
  await goToSection(karen, "Vendors and Purchasing", "7.1 Vendor Contacts");
  const karenBlock = karen.getByRole("region", { name: "Vendors", exact: true });
  check("an Advisor sees the vendors on 7.1, with Open the full list and no Add vendor", (await linksOf(karenBlock.locator(".block-head"))) === "Open the full list" && (await rowsOf(karenBlock)).length === 5 && (await ownerControls(karen)) === 0, await linksOf(karenBlock.locator(".block-head")));
  await karenBlock.getByRole("link", { name: "Open the full list" }).click();
  await karen.getByRole("heading", { level: 1, name: "Vendors", exact: true }).waitFor();
  check("she reads the whole list, phone numbers and email addresses included", (await namesOf(vendorList(karen))) === `Lena Brandt, Brandt Paper Goods|${DAKOTA}|${JO}|Mike|Sam Ortega, Northside Electric|${PRAIRIE}|Red River Roasters|Valley Greenhouse Supply` && (await hrefOf(karen, "(701) 555-0142")) === "tel:7015550142", await namesOf(vendorList(karen)));
  check("the only controls on her list are the filter's", (await controlsOf(karen)) === "select:business|button:Apply" && (await ownerControls(karen)) === 0 && (await mainOf(karen).getByRole("link", { name: /Add/ }).count()) === 0, await controlsOf(karen));
  check("she has no Removed fold", (await fold(karen, "Removed").count()) === 0 && (await karen.getByText("Old Mill Pottery").count()) === 0);
  await vendorList(karen).getByRole("link", { name: PRAIRIE }).click();
  await karen.getByRole("heading", { level: 1, name: PRAIRIE }).waitFor();
  check("a vendor's page shows her every field and the history, with no control at all", (await factsOf(karen)) === `Name: Dana Whitfield | Company: Prairie Sign Works | Phone: (701) 555-0142 | Email: dana@example.com | What they handle: Outdoor signs and banners | Business: Both | Last contacted: ${fullDay(day(-6))} | Notes: ${PRAIRIE_NOTES}` && (await historyOf(karen)) === `Added by Kale, ${addedOn(21)}` && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, `${await factsOf(karen)} / ${await historyOf(karen)} / ${await controlsOf(karen)}`);
  const prairieUrl = karen.url();
  // Where an Advisor ends up when she opens an address by hand, and whether a form is there.
  const landsOn = async (address) => {
    await karen.goto(address);
    await karen.getByRole("heading", { level: 1 }).waitFor();
    return `${karen.url().replace(BASE_URL, "")} ${await karen.getByRole("heading", { level: 1 }).innerText()} (${await mainOf(karen).locator("form").count()} forms)`;
  };
  let landed = await landsOn(`${prairieUrl}/edit`);
  check("the address of the edit form sends her back to the vendor's page", landed === `${prairieUrl.replace(BASE_URL, "")} ${PRAIRIE} (0 forms)`, landed);
  landed = await landsOn(`${BASE_URL}/vendors/new`);
  check("and the address of the New vendor form sends her to the list", landed === "/vendors Vendors (1 forms)" && (await controlsOf(karen)) === "select:business|button:Apply", landed);

  await openList(karen, "/orders", "Order deadlines");
  rows = await rowsOf(orderList(karen));
  check("on her list of order deadlines every status is a word, and nothing can be changed", rows.join(" || ") === [WORD_BEANS(), WORD_POTATOES(), `Hanging baskets / Order by ${nearDay(day(-2))} · Valley Greenhouse Supply · Submitted · Garden Center`, `Paper cups, first order / Order by ${nearDay(day(3))} · Lena Brandt, Brandt Paper Goods · Not started · Coffee Shop`, `Clay pots for the patio / Order by ${nearDay(day(6))} · Old Mill Pottery (removed) · Not started`, `${MULCH} / Order by ${nearDay(day(9))} · ${DAKOTA} · Submitted · Garden Center`, `${ANNUALS_NOW} / Order by ${nearDay(day(12))} · Valley Greenhouse Supply · Not started · Garden Center`, `Patio string lights / Order by ${nearDay(day(30))} · Sam Ortega, Northside Electric · Submitted`].join(" || ") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, `${rows.join(" || ")} / ${await controlsOf(karen)}`);
  check("her list does not speak of choosing a status", (await karen.locator(".page-head .meta").innerText()) === "What is not confirmed yet: overdue first, then soonest first.", await karen.locator(".page-head .meta").innerText());
  await fold(karen, "Confirmed").locator("summary").click();
  check("she can open the Confirmed fold, and has no Removed fold", (await rowsOf(fold(karen, "Confirmed"))).join(" || ") === `Opening banner / Order by ${nearDay(day(-10))} · ${PRAIRIE} · Confirmed` && (await fold(karen, "Removed").count()) === 0 && (await mainOf(karen).getByRole("link", { name: AWNING }).count()) === 0, (await rowsOf(fold(karen, "Confirmed"))).join(" || "));
  await shot(karen, "p4-desktop-12-advisor-orders", { fullPage: true });
  await orderList(karen).getByRole("link", { name: ANNUALS_NOW }).click();
  await karen.getByRole("heading", { level: 1, name: ANNUALS_NOW }).waitFor();
  check("an order deadline's page shows her the status as a word, and no control", (await factsOf(karen)).includes("| Status: Not started |") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0 && (await historyOf(karen)) === `Added by Kale, ${addedOn(7)} · Last changed by Kale, ${today()} | Status set by Kale, ${today()}`, `${await factsOf(karen)} / ${await controlsOf(karen)}`);
  landed = await landsOn(`${annualsUrl}/edit`);
  check("the address of an order deadline's edit form sends her back to its page", landed === `${annualsUrl.replace(BASE_URL, "")} ${ANNUALS_NOW} (0 forms)`, landed);
  landed = await landsOn(`${BASE_URL}/orders/new`);
  check("and the address of the New order deadline form sends her to the list", landed === "/orders Order deadlines (0 forms)", landed);
  await karen.goto(potsUrl);
  await karen.locator(".record-facts").getByRole("link", { name: "Old Mill Pottery (removed)" }).click();
  await karen.getByRole("heading", { level: 1, name: "Old Mill Pottery", exact: true }).waitFor();
  check("a removed vendor that an order still names can be read by her, without Restore", (await removedSays(removedNotice(karen))).startsWith("Removed by Kale, ") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));
  await goToSection(karen, "Vendors and Purchasing", "7.2 Order Deadlines");
  check("on 7.2 she gets the list and Open the full list, and no Add order deadline", (await linksOf(karen.getByRole("region", { name: "Order deadlines", exact: true }).locator(".block-head"))) === "Open the full list" && (await ownerControls(karen)) === 0);

  // ------------------------------------------------------------------
  section("10. Every change is in the activity log, in plain sentences");
  await navOf(kale).getByRole("link", { name: "Settings" }).click();
  await kale.getByRole("heading", { level: 1, name: "Settings" }).waitFor();
  await kale.getByRole("link", { name: "See every change, who made it and when" }).click();
  await kale.getByRole("heading", { level: 1, name: "Activity log" }).waitFor();
  const activity = await kale.getByRole("list", { name: "Activity" }).getByRole("listitem").allInnerTexts();
  const logged = (who, sentence) => activity.some((line) => new RegExp(`^${DATE_TIME} · ${who}\\n+${escapeRe(sentence)}$`).test(line));
  const expected = [
    ["Kale", `Removed the order "${AWNING}" (Sam Ortega, Northside Electric)`],
    ["Kale", `Set the order "${AWNING}" to Confirmed`],
    ["Kale", 'Restored the order "Patio string lights" (Sam Ortega, Northside Electric)'],
    ["Casey", 'Removed the order "Patio string lights" (Sam Ortega, Northside Electric)'],
    ["Kale", `Set the order "${ANNUALS_NOW}" to Not started`],
    ["Kale", `Changed the order "${ANNUALS_NOW}" (Valley Greenhouse Supply): what is being ordered, notes`],
    ["Casey", 'Set the order "Spring annuals" to Submitted'],
    ["Kale", 'Changed the order "Clay pots for the patio" (Old Mill Pottery): order by'],
    ["Kale", `Restored the vendor "${JO}"`],
    ["Kale", `Added the order "${AWNING}" (Sam Ortega, Northside Electric)`],
    ["Casey", `Removed the vendor "${JO}"`],
    ["Kale", `Added the order "${MULCH}" (${DAKOTA}), already Submitted`],
    ["Kale", `Added the vendor "${DAKOTA}"`],
  ];
  const missing = expected.filter(([who, sentence]) => !logged(who, sentence)).map(([, sentence]) => sentence);
  check("adding, changing, setting a status, removing and restoring each leave a line that says what happened", missing.length === 0, `missing: ${missing.join(" | ")} // newest: ${activity.slice(0, 6).join(" | ")}`);
  check("no line carries what was typed in the notes", !activity.some((line) => line.includes("dark brown") || line.includes("Kale added this")));
  await kale.getByRole("link", { name: "Back" }).click();
  await kale.getByRole("heading", { level: 1, name: "Settings" }).waitFor();
  await kale.getByRole("link", { name: "Back" }).click();
  await kale.getByRole("heading", { level: 1 }).waitFor();

  // ------------------------------------------------------------------
  section("11. Quotes and payments are on the pages of their home sections");
  await goToSection(kale, "Finance", "8.2 Quotes");
  check("8.2 Quotes shows the quotes between Official and Discussion", (await headings(kale)) === "Official|Quotes|Discussion", await headings(kale));
  const quoteBlock = kale.getByRole("region", { name: "Quotes", exact: true });
  rows = await rowsOf(quoteBlock.getByRole("list", { name: "Quotes" }));
  check("the block lists the first five quotes by date received, the newest first, each with its vendor, amount, status as a word and business", rows.join(" || ") === [Q_CUPS(), Q_SIGN_NORTHSIDE(), Q_BASKETS(), Q_SIGN_PRAIRIE(), Q_WIRING()].join(" || "), rows.join(" || "));
  check("it says that there are more, and an Owner gets Open the full list and Add quote", (await quoteBlock.locator(".record-list-note").innerText().catch(() => "missing")) === "These are the first 5. The rest are in the full list." && (await linksOf(quoteBlock.locator(".block-head"))) === "Open the full list|Add quote", await linksOf(quoteBlock.locator(".block-head")));
  check("two quotes for one project each offer Compare (2), and the block has no button or box of its own", (await quoteBlock.getByRole("link", { name: "Compare (2)", exact: true }).count()) === 2 && (await quoteBlock.getByRole("button").count()) + (await quoteBlock.getByRole("combobox").count()) === 0 && (await kale.getByRole("button", { name: "Edit official" }).count()) === 1);
  await shot(kale, "p4-desktop-14-home-section-quotes", { fullPage: true });
  await quoteBlock.getByRole("link", { name: "Open the full list" }).click();
  await kale.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  check("Open the full list leads to the quotes, which name their home section", kale.url() === `${BASE_URL}/quotes` && (await linksOf(kale.getByRole("navigation", { name: "Manual section" }))) === "8.2 Quotes");

  await goToSection(kale, "Finance", "8.3 Payments Log");
  check("8.3 Payments Log shows the payments between Official and Discussion", (await headings(kale)) === "Official|Payments|Discussion", await headings(kale));
  const paymentBlock = kale.getByRole("region", { name: "Payments", exact: true });
  rows = await rowsOf(paymentBlock.getByRole("list", { name: "Payments" }));
  check("the block lists the five newest payment dates: the amount and who was paid, the day, how, the business, what for, and the quote", rows.join(" || ") === [P_PLOWING(), P_SECOND(), P_BEANS(), P_PERMIT(), P_DEPOSIT()].join(" || "), rows.join(" || "));
  check("an Owner gets Open the full list and Add payment there", (await linksOf(paymentBlock.locator(".block-head"))) === "Open the full list|Add payment" && (await paymentBlock.getByRole("button").count()) + (await paymentBlock.getByRole("combobox").count()) === 0, await linksOf(paymentBlock.locator(".block-head")));
  await shot(kale, "p4-desktop-15-home-section-payments", { fullPage: true });

  // ------------------------------------------------------------------
  section("12. Quotes: the list, the filters, what was removed");
  await openList(kale, "/quotes", "Quotes");
  rows = await rowsOf(quoteList(kale));
  check("quotes are listed by date received, the newest first, a quote with no date received at the day it was added; a quote with no amount says so, and one from a removed vendor still names it", rows.join(" || ") === [Q_CUPS(), Q_SIGN_NORTHSIDE(), Q_BASKETS(), Q_SIGN_PRAIRIE(), Q_WIRING(), Q_PLANTERS()].map(asOwner).join(" || "), rows.join(" || "));
  const compareLinks = async (page) => (await quoteList(page).getByRole("link", { name: /^Compare/ }).evaluateAll((links) => links.map((link) => `${link.closest("li").querySelector(".title").textContent}: ${link.textContent} ${new URL(link.href).searchParams.get("project")}`))).join(" | ");
  check("the two quotes for one project (typed with different capitals) offer Compare (2); no other quote offers it", (await compareLinks(kale)) === "Lighted Sign for the Coffee Window: Compare (2) Lighted Sign for the Coffee Window | Lighted sign for the coffee window: Compare (2) Lighted sign for the coffee window", await compareLinks(kale));
  const quoteStatusBoxes = async (page) => (await quoteList(page).getByRole("combobox").evaluateAll((boxes) => boxes.map((box) => `${box.getAttribute("aria-label")}: ${box.selectedOptions[0].textContent}`))).join("|");
  check("an Owner has each quote's status in a box in its row, named after the project and the vendor", (await quoteStatusBoxes(kale)) === `Status of Paper cups, 10 cases (Lena Brandt, Brandt Paper Goods): Declined|Status of Lighted Sign for the Coffee Window (Sam Ortega, Northside Electric): Received|Status of Spring hanging baskets, 60 (Valley Greenhouse Supply): Requested|Status of Lighted sign for the coffee window (${PRAIRIE}): Received|Status of Patio wiring (Sam Ortega, Northside Electric): Approved|Status of Clay planters for the entrance (Old Mill Pottery (removed)): Received`, await quoteStatusBoxes(kale));
  check("the status boxes are the only thing in a row that can be changed, and Approved is a plain choice among four", (await quoteList(kale).locator("button, input").count()) === 0 && (await quoteList(kale).locator("select").count()) === 6 && (await optionsOf(quoteList(kale).getByRole("combobox").first())) === "Requested|Received|Approved|Declined" && (await quoteList(kale).locator(".approval, .approved").count()) === 0, await controlsOf(kale));
  check("the vendor in a row leads to the vendor", /^\/vendors\/[0-9a-f-]{36}$/.test(await leadsTo(quoteList(kale).getByRole("link", { name: "Old Mill Pottery (removed)" }))));
  check("the page says how the list is ordered", (await kale.locator(".page-head .meta").innerText()) === "Newest date received first. Where a project has more than one quote, Compare shows them side by side. Choosing another status in a row saves it right away.", await kale.locator(".page-head .meta").innerText());
  await fold(kale, "Removed").locator("summary").click();
  rows = await rowsOf(fold(kale, "Removed").getByRole("list", { name: "Removed quotes" }));
  check("an Owner has the removed quotes folded away at the foot, with who removed each and Restore", (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)" && rows.join(" || ") === `Snow removal, whole season / Mike · Removed by Kale, ${addedOn(0)}` && (await fold(kale, "Removed").locator("p").first().innerText()) === REMOVED_NOTE("quotes") && (await fold(kale, "Removed").getByRole("button", { name: "Restore Snow removal, whole season (Mike)" }).isVisible()), rows.join(" || "));
  await shot(kale, "p4-desktop-16-quotes", { fullPage: true });

  const quoteFilters = kale.locator("details.filters-plain");
  await quoteFilters.locator("summary").click();
  check("the filters are Business and Status", (await optionsOf(quoteFilters.getByLabel("Business"))) === "Any|Garden Center|Coffee Shop" && (await optionsOf(quoteFilters.getByLabel("Status"))) === "Any|Requested|Received|Approved|Declined", `${await optionsOf(quoteFilters.getByLabel("Business"))} / ${await optionsOf(quoteFilters.getByLabel("Status"))}`);
  await quoteFilters.getByLabel("Status").selectOption({ label: "Received" });
  await quoteFilters.getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(/\/quotes\?.*status=received$/);
  check("the Status filter keeps the quotes with that status", await eventually(async () => (await namesOf(quoteList(kale))) === "Lighted Sign for the Coffee Window|Lighted sign for the coffee window|Clay planters for the entrance"), await namesOf(quoteList(kale)));
  await quoteFilters.getByLabel("Business").selectOption({ label: "Coffee Shop" });
  await quoteFilters.getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(/business=coffee_shop&status=received$/);
  check("both filters together narrow it further, live in the address and say they are in use", (await eventually(async () => (await namesOf(quoteList(kale))) === "Lighted Sign for the Coffee Window|Lighted sign for the coffee window")) && (await quoteFilters.locator("summary").innerText()) === "Filters (in use)" && (await shownIn(quoteFilters.getByLabel("Business"))) === "Coffee Shop" && (await shownIn(quoteFilters.getByLabel("Status"))) === "Received", await namesOf(quoteList(kale)));
  await quoteFilters.getByLabel("Status").selectOption({ label: "Approved" });
  await quoteFilters.getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(/status=approved$/);
  check("filters that nothing matches say so, and stay open to be changed", (await eventually(() => mainOf(kale).getByText("No quotes match these filters.", { exact: true }).isVisible())) && (await quoteList(kale).count()) === 0 && (await quoteFilters.evaluate((el) => el.open)));
  await quoteFilters.getByRole("link", { name: "Clear" }).click();
  await kale.waitForURL(`${BASE_URL}/quotes`);
  check("Clear shows every quote again, with the filters folded away", (await eventually(async () => (await rowsOf(quoteList(kale))).length === 6)) && (await quoteFilters.locator("summary").innerText()) === "Filters" && !(await quoteFilters.evaluate((el) => el.open)));
  await kale.goto(`${BASE_URL}/quotes?status=won&business=both%27--`);
  await kale.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  check("filter values that are not among the choices are ignored", (await rowsOf(quoteList(kale))).length === 6 && (await quoteFilters.locator("summary").innerText()) === "Filters");

  // ------------------------------------------------------------------
  section("13. Adding a quote: a refused press keeps everything typed");
  await kale.getByRole("link", { name: "Add quote" }).click();
  await kale.getByRole("heading", { level: 1, name: "New quote" }).waitFor();
  const newQuote = kale.getByRole("form", { name: "New quote" });
  const quoteNotes = newQuote.getByRole("textbox", { name: "Notes" });
  await quoteNotes.waitFor();
  const addQuote = newQuote.getByRole("button", { name: "Add quote" });
  const projectBox = newQuote.getByLabel("Project", { exact: true });
  check("the form starts as Requested, with no business chosen: a quote has to say which business it is for", (await heldByQuoteForm(newQuote)) === JSON.stringify({ project: "", vendor: "Choose a vendor", newVendor: null, amount: "", receivedOn: "", validUntil: "", workDate: "", status: "Requested", business: "nothing chosen", section: "No section", notes: "" }) && (await newQuote.getByRole("group", { name: "Business" }).locator("label").allInnerTexts()).join("|") === "Garden Center|Coffee Shop|Both", await heldByQuoteForm(newQuote));
  check("the New quote form says, right above its button, where the photo or PDF of the quote goes: on the next page", (await newQuote.getByText(FILES_NEXT, { exact: true }).isVisible()) && (await newQuote.locator("input[type=file]").count()) === 0, await newQuote.locator(".record-form-next").innerText().catch(() => "no such line"));
  const offeredProjects = await projectBox.evaluate((box) => (box.list ? [...box.list.options].map((option) => option.value).join("|") : "no list"));
  check("the Project box offers the project names in use, A to Z, each once, without the removed quote's", offeredProjects === "Clay planters for the entrance|Lighted sign for the coffee window|Paper cups, 10 cases|Patio wiring|Spring hanging baskets, 60", offeredProjects);
  check("the Linked section box offers No section and every section in use, with its number, and not the archived one", (await optionsOf(newQuote.getByLabel("Linked section"))).startsWith("No section|1 Company Overview|1.1 Ownership and Roles|") && (await optionsOf(newQuote.getByLabel("Linked section"))).includes("|5.2 Signage|6 Equipment and Technology|") && !(await optionsOf(newQuote.getByLabel("Linked section"))).includes("Offices and Finishing"), await optionsOf(newQuote.getByLabel("Linked section")));
  check("the three date boxes are the browser's own, and the amount box brings up the number keys", (await newQuote.locator('input[type="date"]').count()) === 3 && (await newQuote.getByLabel("Amount", { exact: true }).getAttribute("inputmode")) === "decimal" && (await newQuote.locator(".hint").filter({ hasText: "When the work or delivery is planned." }).count()) === 1);
  await addQuote.click();
  check("a quote needs a project", await eventually(async () => (await alertText(newQuote)) === fillIn("Project")), await alertText(newQuote));
  // Typed with other capitals and with spaces to spare: it is still the same project.
  await projectBox.fill("  LIGHTED SIGN   for the coffee window ");
  await eventually(() => addQuote.isEnabled());
  await addQuote.click();
  check("and a vendor", await eventually(async () => (await alertText(newQuote)) === CHOOSE_A_VENDOR), await alertText(newQuote));
  await newQuote.getByLabel("Vendor", { exact: true }).selectOption({ label: "New vendor" });
  await newQuote.getByLabel("Company or name").fill("Red Valley Neon");
  await newQuote.getByLabel("Amount", { exact: true }).fill("about 2000");
  await newQuote.getByLabel("Date received").fill(day(-1));
  await newQuote.getByLabel("Valid until").fill(day(30));
  await newQuote.getByLabel("Work date").fill(day(21));
  await newQuote.getByRole("radio", { name: "Received", exact: true }).check();
  await newQuote.getByLabel("Linked section").selectOption({ label: "5.2 Signage" });
  await quoteNotes.click();
  await kale.keyboard.type(NEON_NOTES);
  check("what is typed in a quote's notes is kept on this device until it is saved", await eventually(async () => (await draftKeys(kale, "quote:new")).length === 1), (await draftKeys(kale)).join(", "));
  await eventually(() => addQuote.isEnabled());
  await addQuote.click();
  check("an amount that cannot be read is refused in a plain sentence", await eventually(async () => (await alertText(newQuote)) === AMOUNT_NOT_READ), await alertText(newQuote));
  await newQuote.getByLabel("Amount", { exact: true }).fill("1975.5");
  const typedQuote = await heldByQuoteForm(newQuote);
  await eventually(() => addQuote.isEnabled());
  await addQuote.click();
  check("and it has to say which business it is for", await eventually(async () => (await alertText(newQuote)) === CHOOSE_A_BUSINESS), await alertText(newQuote));
  check("after four refused presses everything typed is still in the form", (await heldByQuoteForm(newQuote)) === typedQuote && kale.url() === `${BASE_URL}/quotes/new`, await heldByQuoteForm(newQuote));
  await eventually(() => addQuote.isEnabled());
  await shot(kale, "p4-desktop-17-new-quote-refused", { fullPage: true });
  await casey.goto(`${BASE_URL}/vendors`);
  check("a refused press adds no vendor", (await vendorList(casey).getByText("Red Valley Neon").count()) === 0);
  await newQuote.getByRole("radio", { name: "Coffee Shop", exact: true }).check();
  await addQuote.click();
  await kale.waitForURL(new RegExp(`/quotes/${ID}(#files)?$`));
  await kale.getByRole("heading", { level: 1, name: NEON_PROJECT }).waitFor();
  check("a quote that was just added opens at its files, so Add file is on screen for the photo of the paper", kale.url().endsWith("#files") && (await eventually(() => inView(mainOf(kale).getByRole("button", { name: "Add file", exact: true })))), kale.url());
  const neonUrl = kale.url().split("#")[0];
  check("a record's own page says the time as well as the day it was added", new RegExp(`^Added by Kale, ${DATE_TIME}$`).test(plainSpaces(await kale.locator(".record-history").innerText())), await kale.locator(".record-history").innerText());
  check("its files stand before its payments", (await headings(kale)) === "Files (0)|Payments (0)", await headings(kale));
  check("saving opens the quote's page: the amount is shown as dollars and cents however it was typed, the dates in words, the notes as typed", (await factsOf(kale)) === `Vendor: Red Valley Neon | Amount: $1,975.50 | Date received: ${fullDay(day(-1))} | Valid until: ${fullDay(day(30))} | Work date: ${fullDay(day(21))} | Status: [Received] | Business: Coffee Shop | Linked section: 5.2 Signage | Notes: ${NEON_NOTES}`, await factsOf(kale));
  check("the quiet line says who added it, and the copy of the notes on the device is gone", (await historyOf(kale)) === `Added by Kale, ${today()}` && (await draftKeys(kale, "quote:")).length === 0, `${await historyOf(kale)} / ${(await draftKeys(kale)).join(", ")}`);
  check("the vendor and the linked section are links", /^\/vendors\//.test(await leadsTo(kale.locator(".record-facts").getByRole("link", { name: "Red Valley Neon" }))) && /^\/sections\//.test(await leadsTo(kale.locator(".record-facts").getByRole("link", { name: "5.2 Signage" }))));
  check("its page says the project now has three quotes, and offers Compare (3)", plainSpaces(await saysOf(kale.locator(".record-compare"))) === "There are 3 quotes for this project. Compare (3)", await saysOf(kale.locator(".record-compare")));
  check("an Owner has the status in a box, Edit, Remove, Add payment and Add file there", (await controlsOf(kale)) === "select:Status|button:Remove|button:Add file|input:files|select:|button:Add" && (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove" && (await linksOf(kale.getByRole("region", { name: "Payments (0)" }))) === "Add payment" && (await kale.getByRole("region", { name: "Payments (0)" }).locator("p.muted").innerText()) === "No payments have been recorded for this quote.", await controlsOf(kale));

  // A second new quote, for both businesses, with as little as the form allows.
  await kale.goto(`${BASE_URL}/quotes/new`);
  await quoteNotes.waitFor();
  await projectBox.fill("Parking lot striping");
  await newQuote.getByLabel("Vendor", { exact: true }).selectOption({ label: "New vendor" });
  await newQuote.getByLabel("Company or name").fill("Valley Line Painting");
  await newQuote.getByLabel("Amount", { exact: true }).fill("3,600");
  await newQuote.getByRole("radio", { name: "Both", exact: true }).check();
  await addQuote.click();
  await kale.waitForURL(new RegExp(`/quotes/${ID}(#files)?$`));
  await kale.getByRole("heading", { level: 1, name: "Parking lot striping" }).waitFor();
  check("a quote can be saved with a project, a vendor and a business only; what was left empty says so", (await factsOf(kale)) === "Vendor: Valley Line Painting | Amount: $3,600.00 | Date received: Not filled in | Valid until: Not filled in | Work date: Not filled in | Status: [Requested] | Business: Both | Linked section: No section | Notes: Not filled in" && (await kale.locator(".record-compare").count()) === 0, await factsOf(kale));
  await kale.getByRole("navigation", { name: "Back" }).getByRole("link", { name: "Quotes" }).click();
  await kale.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  check("the new quotes are at the top of the list (one received yesterday, one with no date received and added today), and the project with three quotes offers Compare (3) on each", (await namesOf(quoteList(kale))) === `Parking lot striping|${NEON_PROJECT}|Paper cups, 10 cases|Lighted Sign for the Coffee Window|Spring hanging baskets, 60|Lighted sign for the coffee window|Patio wiring|Clay planters for the entrance` && (await quoteList(kale).getByRole("link", { name: "Compare (3)", exact: true }).count()) === 3 && (await quoteList(kale).getByRole("link", { name: /^Compare/ }).count()) === 3, `${await namesOf(quoteList(kale))} / ${await compareLinks(kale)}`);
  await kale.goto(`${BASE_URL}/quotes?business=garden_center`);
  await kale.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  const gardenQuotes = await namesOf(quoteList(kale));
  await kale.goto(`${BASE_URL}/quotes?business=coffee_shop`);
  await kale.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  check("a quote marked Both shows under either business", gardenQuotes === "Parking lot striping|Spring hanging baskets, 60|Patio wiring|Clay planters for the entrance" && (await namesOf(quoteList(kale))) === `Parking lot striping|${NEON_PROJECT}|Paper cups, 10 cases|Lighted Sign for the Coffee Window|Lighted sign for the coffee window`, `${gardenQuotes} / ${await namesOf(quoteList(kale))}`);
  await casey.reload();
  check("the two new vendors were saved with their quotes", (await vendorList(casey).getByRole("link", { name: "Red Valley Neon", exact: true }).count()) === 1 && (await vendorList(casey).getByRole("link", { name: "Valley Line Painting", exact: true }).count()) === 1);

  // ------------------------------------------------------------------
  section("14. The quotes for one project, side by side");
  await openList(kale, "/quotes", "Quotes");
  await quoteList(kale).getByRole("link", { name: "Compare (3)", exact: true }).first().click();
  await kale.getByRole("heading", { level: 1, name: "Lighted sign for the coffee window", exact: true }).waitFor();
  check("Compare (3) opens the project's quotes, named as its first quote spelled it", new URL(kale.url()).pathname === "/quotes/compare" && new URL(kale.url()).searchParams.get("project") === NEON_PROJECT && (await kale.locator(".page-head .meta").innerText()) === "3 quotes for this project, side by side, lowest amount first.", `${kale.url()} / ${await kale.locator(".page-head .meta").innerText()}`);
  const SIDE_BY_SIDE = () => [
    `Vendor: ${PRAIRIE} | Red Valley Neon | Sam Ortega, Northside Electric`,
    "Amount: $1,850.00 | $1,975.50 | $2,140.00",
    `Date received: ${fullDay(day(-11))} | ${fullDay(day(-1))} | ${fullDay(day(-9))}`,
    `Valid until: ${fullDay(day(9))} | ${fullDay(day(30))} | ${fullDay(day(-1))}`,
    `Work date: Not filled in | ${fullDay(day(21))} | ${fullDay(day(16))}`,
    "Status: Received | Received | Received",
  ].join(" || ");
  check("one column per quote, the cheapest first, and one row per short fact, with the fact's name on a line above its row", (await compareOf(kale)) === SIDE_BY_SIDE(), await compareOf(kale));
  const orderChoices = async (page) => plainSpaces(await saysOf(page.getByRole("navigation", { name: "Order of the quotes" }))).replace(/\s+/g, " ").trim();
  const currentOrder = (page) => page.getByRole("navigation", { name: "Order of the quotes" }).locator("[aria-current]").innerText();
  check("plain choices above the table say it is ordered by Price, and offer Date", (await orderChoices(kale)) === "Sort by: Date · Price" && (await currentOrder(kale)) === "Price" && (await linksOf(kale.getByRole("navigation", { name: "Order of the quotes" }))) === "Date" && (await kale.getByRole("tab").count()) === 0, `${await orderChoices(kale)} / ${await currentOrder(kale)}`);
  const comparedQuotes = kale.locator("section.block");
  check("the long parts follow below, quote by quote, each under its vendor and amount", plainSpaces((await comparedQuotes.getByRole("heading", { level: 2 }).allInnerTexts()).join("|")) === `${PRAIRIE} · $1,850.00|Red Valley Neon · $1,975.50|Sam Ortega, Northside Electric · $2,140.00` && (await factsOf(comparedQuotes.nth(0))) === `Business: Coffee Shop | Linked section: 5.2 Signage | Notes: ${SIGN_NOTES} | Files: None` && (await factsOf(comparedQuotes.nth(1))) === `Business: Coffee Shop | Linked section: 5.2 Signage | Notes: ${NEON_NOTES} | Files: None` && (await factsOf(comparedQuotes.nth(2))) === "Business: Coffee Shop | Linked section: No section | Notes: Not filled in | Files: None", `${plainSpaces((await comparedQuotes.getByRole("heading", { level: 2 }).allInnerTexts()).join("|"))} / ${await factsOf(comparedQuotes.nth(0))} / ${await factsOf(comparedQuotes.nth(1))} / ${await factsOf(comparedQuotes.nth(2))}`);
  const compareBox = kale.getByRole("region", { name: "Quotes side by side" });
  check("nothing can be changed there, each quote can be opened, and on a computer the table needs no scrolling", (await controlsOf(kale)) === "" && (await leadsTo(comparedQuotes.nth(1).getByRole("link", { name: "Open this quote from Red Valley Neon" }))) === new URL(neonUrl).pathname && (await compareBox.evaluate((box) => box.scrollWidth <= box.clientWidth)));
  await shot(kale, "p4-desktop-18-compare", { fullPage: true });
  // The other order: by date received, the newest first.
  await kale.getByRole("navigation", { name: "Order of the quotes" }).getByRole("link", { name: "Date", exact: true }).click();
  await kale.waitForURL(/[?&]order=date$/);
  check("Date puts the newest date received first, keeps the choice in the address, and says so", (await eventually(async () => (await compareOf(kale)).startsWith(`Vendor: Red Valley Neon | Sam Ortega, Northside Electric | ${PRAIRIE} || Amount: $1,975.50 | $2,140.00 | $1,850.00 || Date received: ${fullDay(day(-1))} | ${fullDay(day(-9))} | ${fullDay(day(-11))} || `))) && new URL(kale.url()).searchParams.get("project") === "Lighted sign for the coffee window" && (await kale.locator(".page-head .meta").innerText()) === "3 quotes for this project, side by side, newest date received first." && (await currentOrder(kale)) === "Date", `${await compareOf(kale)} / ${kale.url()}`);
  check("in that order the long parts below follow the columns", plainSpaces((await comparedQuotes.getByRole("heading", { level: 2 }).allInnerTexts()).join("|")) === `Red Valley Neon · $1,975.50|Sam Ortega, Northside Electric · $2,140.00|${PRAIRIE} · $1,850.00`);
  await kale.getByRole("navigation", { name: "Order of the quotes" }).getByRole("link", { name: "Price", exact: true }).click();
  await kale.waitForURL(/\/quotes\/compare\?project=[^&]+$/);
  check("Price is the page's usual order: the address then names the project only, and the cheapest quote is the first column again", (await eventually(async () => (await compareOf(kale)) === SIDE_BY_SIDE())) && (await currentOrder(kale)) === "Price", await compareOf(kale));
  await kale.goto(`${kale.url()}&order=cheapest`);
  await kale.getByRole("heading", { level: 1 }).waitFor();
  check("an order in the address that is not one of the two is ignored", (await compareOf(kale)) === SIDE_BY_SIDE() && (await currentOrder(kale)) === "Price", await compareOf(kale));
  await kale.goto(`${BASE_URL}/quotes/compare?project=patio%20WIRING`);
  await kale.getByRole("heading", { level: 1 }).waitFor();
  check("a project with one quote says there is nothing to compare it with yet", (await kale.getByRole("heading", { level: 1 }).innerText()) === "Patio wiring" && (await kale.locator(".page-head .meta").innerText()) === "This project has one quote, so there is nothing to compare it with yet." && (await compareOf(kale)).startsWith("Vendor: Sam Ortega, Northside Electric || Amount: $4,200.50 || "), `${await kale.getByRole("heading", { level: 1 }).innerText()} / ${await compareOf(kale).catch(() => "no table")}`);
  for (const address of ["/quotes/compare?project=No%20such%20project", "/quotes/compare", "/quotes/compare?project=a&project=b", "/quotes/compare?project=Snow%20removal%2C%20whole%20season"]) {
    await kale.goto(`${BASE_URL}${address}`);
    await kale.getByRole("heading", { level: 1 }).waitFor();
    check(`an address that names no project with quotes says so (${address.replace("/quotes/compare", "") || "no project"})`, (await kale.getByRole("heading", { level: 1 }).innerText()) === "Compare quotes" && (await mainOf(kale).locator("p.muted").innerText()) === "There are no quotes for this project. They may have been removed, or the project given another name." && (await kale.locator("table").count()) === 0, await mainOf(kale).innerText());
  }

  // ------------------------------------------------------------------
  section("15. A quote's own page, and changing a quote");
  await openList(kale, "/quotes", "Quotes");
  await quoteList(kale).getByRole("link", { name: "Patio wiring", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Patio wiring" }).waitFor();
  const wiringUrl = kale.url();
  check("a quote's page shows every field: the vendor, the amount, its three dates, the status, the business, the linked section and the notes", (await factsOf(kale)) === `Vendor: Sam Ortega, Northside Electric | Amount: $4,200.50 | Date received: ${fullDay(day(-13))} | Valid until: ${fullDay(day(20))} | Work date: ${fullDay(day(25))} | Status: [Approved] | Business: Garden Center | Linked section: 5.1 Construction | Notes: Includes trenching to the pergola. / Half up front, half on completion.`, await factsOf(kale));
  check("the quiet lines say who added it, who last changed it, and who set the status it has now", (await historyOf(kale)) === `Added by Kale, ${addedOn(14)} · Last changed by Casey, ${addedOn(0)} | Status set by Casey, ${addedOn(0)}`, await historyOf(kale));
  check("Approved is a plain word in a box of choices: nothing on the page looks like the approval of official text", (await kale.locator(".approval, .approved, .official-box").count()) === 0 && (await optionsOf(kale.getByRole("combobox", { name: "Status" }))) === "Requested|Received|Approved|Declined" && (await kale.locator(".record-compare").count()) === 0);
  const wiringPayments = kale.getByRole("region", { name: "Payments (2)" });
  rows = await rowsOf(wiringPayments);
  check("the page lists the payments made for the quote, the newest first, and what they add up to", rows.join(" || ") === [P_SECOND_HERE(), P_DEPOSIT_HERE()].join(" || ") && (await saysOf(wiringPayments.locator(".record-sum"))) === "Total paid for this quote: $2,100.00", `${rows.join(" || ")} / ${await saysOf(wiringPayments.locator(".record-sum"))}`);
  check("Add payment there carries the quote in its address", (await leadsTo(wiringPayments.getByRole("link", { name: "Add payment" }))) === `/payments/new?quote=${wiringUrl.split("/").pop()}`);
  await shot(kale, "p4-desktop-19-quote", { fullPage: true });

  // The status, set on the quote's page: choose, and it is saved.
  await openList(kale, "/quotes", "Quotes");
  await quoteList(kale).getByRole("link", { name: "Lighted Sign for the Coffee Window", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Lighted Sign for the Coffee Window", exact: true }).waitFor();
  const sentByQuoteStatus = await sentWhile(kale, () => kale.getByRole("combobox", { name: "Status" }).selectOption({ label: "Declined" }));
  check("choosing another status on the quote's page saves it, and the quiet line then says who set it", sentByQuoteStatus === 1 && (await eventually(async () => (await historyOf(kale)) === `Added by Kale, ${addedOn(11)} · Last changed by Kale, ${today()} | Status set by Kale, ${today()}`)) && (await factsOf(kale)).includes("Status: [Declined]"), `${sentByQuoteStatus} sent / ${await historyOf(kale)}`);

  // Two people: Casey sets the status on the quote's page while Kale has its edit form open.
  await openList(kale, "/quotes", "Quotes");
  await quoteList(kale).getByRole("link", { name: "Lighted sign for the coffee window", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Lighted sign for the coffee window", exact: true }).waitFor();
  const signUrl = kale.url();
  await editLink(kale).click();
  await kale.getByRole("heading", { level: 1, name: "Edit quote" }).waitFor();
  const editQuote = kale.getByRole("form", { name: "Edit quote" });
  await editQuote.getByRole("textbox", { name: "Notes" }).waitFor();
  const saveQuote = editQuote.getByRole("button", { name: "Save changes" });
  check("the edit form starts from what is saved, the amount as it is shown", (await heldByQuoteForm(editQuote)) === JSON.stringify({ project: "Lighted sign for the coffee window", vendor: PRAIRIE, newVendor: null, amount: "$1,850.00", receivedOn: day(-11), validUntil: day(9), workDate: "", status: "Received", business: "Coffee Shop", section: "5.2 Signage", notes: SIGN_NOTES }), await heldByQuoteForm(editQuote));
  await editQuote.getByLabel("Amount", { exact: true }).fill("1800");
  await editQuote.getByRole("textbox", { name: "Notes" }).click();
  await kale.keyboard.press("Control+End");
  await kale.keyboard.type(" Kale asked for a better price.");
  await eventually(async () => (await draftKeys(kale, "quote:")).length === 1);
  const signTyped = await heldByQuoteForm(editQuote);
  await casey.goto(signUrl);
  await casey.getByRole("combobox", { name: "Status" }).selectOption({ label: "Approved" });
  await eventually(async () => (await historyOf(casey)).endsWith(`Status set by Casey, ${today()}`));
  await saveQuote.click();
  check("Kale's Save from the page he had open is refused once: it says who changed the quote, and what he can do", await eventually(async () => (await alertText(editQuote)) === changedBy("Casey", "quote")), await alertText(editQuote));
  check("nothing he typed is lost, and he is still on the form", (await heldByQuoteForm(editQuote)) === signTyped && kale.url() === `${signUrl}/edit` && (await draftKeys(kale, "quote:")).length === 1, await heldByQuoteForm(editQuote));
  await eventually(() => saveQuote.isEnabled());
  await shot(kale, "p4-desktop-20-quote-changed-meanwhile", { fullPage: true });
  await saveQuote.click();
  await kale.waitForURL(signUrl);
  check("Save again replaces her change with what is in his form, the status included", (await eventually(async () => (await factsOf(kale)) === `Vendor: ${PRAIRIE} | Amount: $1,800.00 | Date received: ${fullDay(day(-11))} | Valid until: ${fullDay(day(9))} | Work date: Not filled in | Status: [Received] | Business: Coffee Shop | Linked section: 5.2 Signage | Notes: ${SIGN_NOTES} Kale asked for a better price.`)) && (await historyOf(kale)) === `Added by Casey, ${addedOn(12)} · Last changed by Kale, ${today()} | Status set by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  await kale.getByRole("combobox", { name: "Status" }).selectOption({ label: "Approved" });
  await eventually(async () => (await factsOf(kale)).includes("Status: [Approved]"));
  await kale.locator(".record-compare").getByRole("link", { name: "Compare (3)" }).click();
  await kale.getByRole("heading", { level: 1, name: "Lighted sign for the coffee window", exact: true }).waitFor();
  check("the side-by-side page follows: the new amount, and each quote's status as a word", (await compareOf(kale)).includes("Amount: $1,800.00 | $1,975.50 | $2,140.00") && (await compareOf(kale)).endsWith("Status: Approved | Received | Declined"), await compareOf(kale));

  // A quote whose vendor was removed and whose section was archived since: both stay.
  await openList(kale, "/quotes", "Quotes");
  await quoteList(kale).getByRole("link", { name: "Clay planters for the entrance", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Clay planters for the entrance" }).waitFor();
  const plantersUrl = kale.url();
  const sectionFact = (page) => page.locator(".record-facts > div").filter({ hasText: "Linked section" });
  check("a quote whose section was archived still names it, with (archived) and without a link", (await factsOf(kale)) === `Vendor: Old Mill Pottery (removed) | Amount: $640.00 | Date received: ${fullDay(day(-24))} | Valid until: Not filled in | Work date: Not filled in | Status: [Received] | Business: Garden Center | Linked section: Offices and Finishing (archived) | Notes: Not filled in` && (await sectionFact(kale).getByRole("link").count()) === 0, await factsOf(kale));
  await editLink(kale).click();
  await editQuote.getByRole("textbox", { name: "Notes" }).waitFor();
  check("in the edit form the removed vendor and the archived section stay the quote's choices", (await shownIn(editQuote.getByLabel("Vendor", { exact: true }))) === "Old Mill Pottery (removed)" && (await shownIn(editQuote.getByLabel("Linked section"))) === "Offices and Finishing (archived)", `${await shownIn(editQuote.getByLabel("Vendor", { exact: true }))} / ${await shownIn(editQuote.getByLabel("Linked section"))}`);
  await editQuote.getByLabel("Amount", { exact: true }).fill("615");
  await saveQuote.click();
  await kale.waitForURL(plantersUrl);
  check("saving something else leaves both as they are", (await eventually(async () => (await factsOf(kale)).startsWith("Vendor: Old Mill Pottery (removed) | Amount: $615.00 | "))) && (await factsOf(kale)).includes("| Linked section: Offices and Finishing (archived) |") && (await historyOf(kale)) === `Added by Kale, ${addedOn(25)} · Last changed by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  check("its payment, made to the removed vendor, is listed there with its sum", (await rowsOf(kale.getByRole("region", { name: "Payments (1)" }))).join(" || ") === `$340.00 to Old Mill Pottery (removed) / Paid on ${nearDay(day(-20))} · Cash · Garden Center / Sample planters` && (await saysOf(kale.locator(".record-sum"))) === "Total paid for this quote: $340.00", (await rowsOf(kale.getByRole("region", { name: "Payments (1)" }))).join(" || "));

  // A quote that is removed while its edit form is open.
  await openList(kale, "/quotes", "Quotes");
  await quoteList(kale).getByRole("link", { name: "Paper cups, 10 cases", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Paper cups, 10 cases" }).waitFor();
  const cupsQuoteUrl = kale.url();
  await editLink(kale).click();
  await editQuote.getByRole("textbox", { name: "Notes" }).waitFor();
  await editQuote.getByLabel("Project", { exact: true }).fill("Paper cups, 12 cases");
  const cupsTyped = await heldByQuoteForm(editQuote);
  await casey.goto(cupsQuoteUrl);
  await mainOf(casey).getByRole("button", { name: "Remove", exact: true }).click();
  check("removing a quote asks first, in place, and says that nothing is deleted", (await casey.getByRole("group", { name: "Remove" }).locator("p").first().innerText()) === REMOVE_QUOTE && (await casey.getByRole("group", { name: "Remove" }).getByRole("button").allInnerTexts()).join("|") === "Remove quote|Keep it" && (await casey.getByRole("dialog").count()) === 0, await casey.getByRole("group", { name: "Remove" }).locator("p").first().innerText());
  await casey.getByRole("button", { name: "Remove quote" }).click();
  await removedNotice(casey).waitFor();
  check("its page then says who removed it, and has Restore in place of every other control", (await removedSays(removedNotice(casey))) === `Removed by Casey, ${today()}. This quote is hidden from the list and can no longer be chosen on a payment. Nothing was deleted.` && (await controlsOf(casey)) === "button:Restore" && (await factsOf(casey)).includes("Status: Declined") && (await casey.getByRole("link", { name: "Add payment" }).count()) === 0, `${await removedNotice(casey).innerText()} / ${await controlsOf(casey)}`);
  await saveQuote.click();
  check("Save on a quote that was removed meanwhile says who removed it, and the form stays with everything typed", (await eventually(async () => (await alertText(editQuote)) === removedBy("Casey", "quote"))) && (await heldByQuoteForm(editQuote)) === cupsTyped && kale.url() === `${cupsQuoteUrl}/edit`, await alertText(editQuote));
  await kale.goto(`${cupsQuoteUrl}/edit`);
  await kale.getByRole("heading", { level: 1 }).waitFor();
  check("the edit form of a removed quote cannot be opened: its address leads to the quote's page", kale.url() === cupsQuoteUrl && (await mainOf(kale).locator("form").count()) === 0, kale.url());
  await openList(kale, "/quotes", "Quotes");
  await fold(kale, "Removed").locator("summary").click();
  check("the removed quote has left the list and is under Removed (2), the latest removal first", !(await namesOf(quoteList(kale))).includes("Paper cups") && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (2)" && (await namesOf(fold(kale, "Removed"))) === "Paper cups, 10 cases|Snow removal, whole season", await namesOf(fold(kale, "Removed")));
  await fold(kale, "Removed").getByRole("button", { name: "Restore Paper cups, 10 cases (Lena Brandt, Brandt Paper Goods)" }).click();
  check("Restore puts it back in the list where it was, as it was saved", (await eventually(async () => (await rowsOf(quoteList(kale))).includes(asOwner(Q_CUPS())))) && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)", (await rowsOf(quoteList(kale))).join(" || "));
  // The quote the seed removed: its page still opens, for the payment that names it.
  if (!(await fold(kale, "Removed").evaluate((el) => el.open))) await fold(kale, "Removed").locator("summary").click();
  await fold(kale, "Removed").getByRole("link", { name: "Snow removal, whole season" }).click();
  await kale.getByRole("heading", { level: 1, name: "Snow removal, whole season" }).waitFor();
  check("a removed quote's page keeps its payments, and offers no Add payment", (await removedSays(removedNotice(kale))).startsWith(`Removed by Kale, ${addedOn(0)}.`) && (await controlsOf(kale)) === "button:Restore" && (await namesOf(kale.getByRole("region", { name: "Payments (1)" }))) === "$150.00 to Mike" && (await kale.getByRole("link", { name: "Add payment" }).count()) === 0, await controlsOf(kale));

  // ------------------------------------------------------------------
  section("16. Payments: the list, the four totals, the filters");
  await openList(kale, "/payments", "Payments");
  rows = await rowsOf(paymentList(kale));
  check("payments are listed by payment date, the newest first, each with who was paid, how, the business, what for and the quote", rows.join(" || ") === [P_PLOWING(), P_SECOND(), P_BEANS(), P_PERMIT(), P_DEPOSIT(), P_PLANTERS(), P_PLANTS()].join(" || "), rows.join(" || "));
  check("above the list are four totals: Garden Center, Coffee Shop, Both and All", (await totalsOf(kale)) === "Totals for all dates: Garden Center $4,690.00 | Coffee Shop $612.40 | Both $235.50 | All $5,537.90", await totalsOf(kale));
  check("a line under them says how many payments they are over, and how a payment marked Both is counted", (await kale.locator(".totals-note").innerText()) === `Over 7 payments. ${TOTALS_NOTE}`, await kale.locator(".totals-note").innerText());
  const allLook = await kale.locator(".totals .totals-all dd").evaluate((el) => `${getComputedStyle(el).color} ${getComputedStyle(el).fontWeight}`);
  check("All stands out without colour, and the page names its home section", allLook === "rgb(0, 0, 0) 700" && (await linksOf(kale.getByRole("navigation", { name: "Manual section" }))) === "8.3 Payments Log" && (await kale.locator(".page-head .meta").innerText()) === "The newest payment date first.", allLook);
  check("a payment to a removed vendor names it so, a payment for a removed quote too, and the quote in a row leads to the quote", (await paymentList(kale).getByRole("link", { name: "$340.00 to Old Mill Pottery (removed)" }).count()) === 1 && /^\/quotes\/[0-9a-f-]{36}$/.test(await leadsTo(paymentList(kale).getByRole("link", { name: "Snow removal, whole season (Mike) (removed)" }))));
  await fold(kale, "Removed").locator("summary").click();
  rows = await rowsOf(fold(kale, "Removed").getByRole("list", { name: "Removed payments" }));
  check("a removed payment is in no total; an Owner finds it folded away at the foot", (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)" && rows.join(" || ") === `$75.00 to Lena Brandt, Brandt Paper Goods / Paid on ${nearDay(day(-5))} · Removed by Casey, ${addedOn(0)}` && (await fold(kale, "Removed").locator("p").first().innerText()) === REMOVED_NOTE("payments"), rows.join(" || "));
  await shot(kale, "p4-desktop-21-payments", { fullPage: true });

  const paymentFilters = kale.locator("details.filters-plain");
  await paymentFilters.locator("summary").click();
  await paymentFilters.getByLabel("Business").selectOption({ label: "Coffee Shop" });
  await paymentFilters.getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(/\/payments\?business=coffee_shop/);
  check("the Business filter narrows the list (a payment marked Both shows under either business)", await eventually(async () => (await namesOf(paymentList(kale))) === "$150.00 to Mike|$612.40 to Red River Roasters|$85.50 to City permit office"), await namesOf(paymentList(kale)));
  check("and never the totals, which says so", (await totalsOf(kale)) === "Totals for all dates: Garden Center $4,690.00 | Coffee Shop $612.40 | Both $235.50 | All $5,537.90" && (await kale.locator(".totals-note").innerText()) === `Over 7 payments. ${TOTALS_NOTE} The Business filter narrows the list below, not these totals.`, `${await totalsOf(kale)} / ${await kale.locator(".totals-note").innerText()}`);
  check("the date boxes of the filter are the browser's own", (await paymentFilters.locator('input[type="date"]').count()) === 2);
  await paymentFilters.getByLabel("From", { exact: true }).fill(day(-14));
  await paymentFilters.getByLabel("To", { exact: true }).fill(day(-3));
  await paymentFilters.getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(new RegExp(`business=coffee_shop&from=${day(-14)}&to=${day(-3)}$`));
  check("a range of dates narrows the list, both ends included", await eventually(async () => (await namesOf(paymentList(kale))) === "$612.40 to Red River Roasters|$85.50 to City permit office"), await namesOf(paymentList(kale)));
  check("the totals are for those dates and for every business: Garden Center is counted though the list shows none of it", (await totalsOf(kale)) === `Totals from ${fullDay(day(-14))} to ${fullDay(day(-3))}: Garden Center $2,100.00 | Coffee Shop $612.40 | Both $85.50 | All $2,797.90` && (await kale.locator(".totals-note").innerText()).startsWith("Over 4 payments. "), `${await totalsOf(kale)} / ${await kale.locator(".totals-note").innerText()}`);
  check("the filters live in the address and say they are in use", (await paymentFilters.locator("summary").innerText()) === "Filters (in use)" && (await paymentFilters.getByLabel("From", { exact: true }).inputValue()) === day(-14) && (await paymentFilters.getByLabel("To", { exact: true }).inputValue()) === day(-3) && (await shownIn(paymentFilters.getByLabel("Business"))) === "Coffee Shop");
  await shot(kale, "p4-desktop-22-payments-filtered", { fullPage: true });
  const paymentsAt = async (query) => {
    await kale.goto(`${BASE_URL}/payments${query}`);
    await kale.getByRole("heading", { level: 1, name: "Payments", exact: true }).waitFor();
    return `${(await paymentList(kale).count()) > 0 ? await namesOf(paymentList(kale)) : "no list"} // ${await totalsOf(kale)} // ${(await kale.locator(".totals-note").innerText()).split(". ")[0]}`;
  };
  let seen = await paymentsAt(`?from=${day(-14)}&to=${day(-3)}`);
  check("the same dates without the business show all four payments, under the same totals", seen === `$900.00 to Sam Ortega, Northside Electric|$612.40 to Red River Roasters|$85.50 to City permit office|$1,200.00 to Sam Ortega, Northside Electric // Totals from ${fullDay(day(-14))} to ${fullDay(day(-3))}: Garden Center $2,100.00 | Coffee Shop $612.40 | Both $85.50 | All $2,797.90 // Over 4 payments`, seen);
  seen = await paymentsAt(`?from=${day(-6)}`);
  check("a range can be open at its end", seen === `$150.00 to Mike|$900.00 to Sam Ortega, Northside Electric|$612.40 to Red River Roasters // Totals from ${fullDay(day(-6))} onward: Garden Center $900.00 | Coffee Shop $612.40 | Both $150.00 | All $1,662.40 // Over 3 payments`, seen);
  seen = await paymentsAt(`?to=${day(-20)}`);
  check("or at its start", seen === `$340.00 to Old Mill Pottery (removed)|$2,250.00 to Valley Greenhouse Supply // Totals up to ${fullDay(day(-20))}: Garden Center $2,590.00 | Coffee Shop $0.00 | Both $0.00 | All $2,590.00 // Over 2 payments`, seen);
  seen = await paymentsAt(`?from=${day(-8)}&to=${day(-8)}`);
  check("or be one day", seen === `$85.50 to City permit office // Totals for ${fullDay(day(-8))}: Garden Center $0.00 | Coffee Shop $0.00 | Both $85.50 | All $85.50 // Over 1 payment`, seen);
  seen = await paymentsAt(`?from=${day(-3)}&to=${day(-14)}`);
  check("dates that run backwards are said to, in a plain sentence: nothing is listed and every total is zero", seen === `no list // Totals from ${fullDay(day(-3))} to ${fullDay(day(-14))}: Garden Center $0.00 | Coffee Shop $0.00 | Both $0.00 | All $0.00 // No payments in these dates` && (await saysOf(kale.locator(".payment-range-notice"))) === RANGE_RUNS_BACKWARDS && (await mainOf(kale).getByText("No payments match these filters.", { exact: true }).isVisible()), `${seen} / ${await saysOf(kale.locator(".payment-range-notice"))}`);
  seen = await paymentsAt("?from=soon&to=2026-13-45&business=both%27--");
  check("filter values that are no dates and no business are ignored", seen.startsWith("$150.00 to Mike|") && seen.endsWith("// Totals for all dates: Garden Center $4,690.00 | Coffee Shop $612.40 | Both $235.50 | All $5,537.90 // Over 7 payments") && (await paymentFilters.locator("summary").innerText()) === "Filters" && (await kale.locator(".payment-range-notice").count()) === 0, seen);

  // A removed payment counts again once it is restored, and stops counting when it is removed.
  await fold(kale, "Removed").locator("summary").click();
  await fold(kale, "Removed").getByRole("button", { name: /^Restore the payment of \$75\.00 to Lena Brandt, Brandt Paper Goods/ }).click();
  check("a restored payment is back in the list at its date, and in the totals", (await eventually(async () => (await totalsOf(kale)) === "Totals for all dates: Garden Center $4,690.00 | Coffee Shop $687.40 | Both $235.50 | All $5,612.90")) && (await namesOf(paymentList(kale))).includes("$900.00 to Sam Ortega, Northside Electric|$75.00 to Lena Brandt, Brandt Paper Goods|$612.40 to Red River Roasters") && (await fold(kale, "Removed").count()) === 0 && (await kale.locator(".totals-note").innerText()).startsWith("Over 8 payments. "), `${await totalsOf(kale)} / ${await namesOf(paymentList(kale))}`);
  await paymentList(kale).getByRole("link", { name: "$75.00 to Lena Brandt, Brandt Paper Goods" }).click();
  await kale.getByRole("heading", { level: 1, name: "$75.00 to Lena Brandt, Brandt Paper Goods" }).waitFor();
  check("a payment's page shows every field; who was paid is a link to the vendor", (await factsOf(kale)) === `Paid on: ${fullDay(day(-5))} | Paid to: Lena Brandt, Brandt Paper Goods | Amount: $75.00 | Payment method: Card | Purpose: Sample cups | Business: Coffee Shop | Quote: No quote` && /^\/vendors\//.test(await leadsTo(kale.locator(".record-facts").getByRole("link", { name: "Lena Brandt, Brandt Paper Goods" }))) && (await controlsOf(kale)) === "button:Remove|button:Add file|input:files|select:|button:Add", `${await factsOf(kale)} / ${await controlsOf(kale)}`);
  await mainOf(kale).getByRole("button", { name: "Remove", exact: true }).click();
  check("removing a payment asks first, in place, and says it will no longer be counted", (await kale.getByRole("group", { name: "Remove" }).locator("p").first().innerText()) === REMOVE_PAYMENT && (await kale.getByRole("group", { name: "Remove" }).getByRole("button").allInnerTexts()).join("|") === "Remove payment|Keep it" && (await kale.getByRole("dialog").count()) === 0, await kale.getByRole("group", { name: "Remove" }).locator("p").first().innerText());
  await kale.getByRole("button", { name: "Remove payment" }).click();
  await removedNotice(kale).waitFor();
  check("a removed payment's page says who removed it and that it is not counted, with Restore only", (await removedSays(removedNotice(kale))) === `Removed by Kale, ${today()}. This payment is hidden from the list and is not counted in any total. Nothing was deleted.` && (await controlsOf(kale)) === "button:Restore", `${await removedNotice(kale).innerText()} / ${await controlsOf(kale)}`);
  const sampleCupsUrl = kale.url();
  await kale.getByRole("navigation", { name: "Back" }).getByRole("link", { name: "Payments" }).click();
  await kale.getByRole("heading", { level: 1, name: "Payments", exact: true }).waitFor();
  check("and the totals are as before", (await totalsOf(kale)) === "Totals for all dates: Garden Center $4,690.00 | Coffee Shop $612.40 | Both $235.50 | All $5,537.90" && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)", await totalsOf(kale));

  // ------------------------------------------------------------------
  section("17. Adding and changing a payment");
  // From a quote's page: the form starts with that quote, its vendor and its business.
  await kale.goto(wiringUrl);
  await kale.getByRole("region", { name: "Payments (2)" }).getByRole("link", { name: "Add payment" }).click();
  await kale.getByRole("heading", { level: 1, name: "New payment" }).waitFor();
  const newPayment = kale.getByRole("form", { name: "New payment" });
  const addPayment = newPayment.getByRole("button", { name: "Add payment" });
  await eventually(() => addPayment.isEnabled());
  const paidOnStart = await newPayment.getByLabel("Paid on").inputValue();
  check("Add payment on a quote's page starts the form with that quote, its vendor and its business, and with today as the day paid", (await heldByPaymentForm(newPayment)) === JSON.stringify({ paidOn: dateKey(new Date()), paidTo: "Sam Ortega, Northside Electric", newVendor: null, typed: null, amount: "", method: "Choose how it was paid", purpose: "", business: "Garden Center", quote: WIRING_CHOICE }), await heldByPaymentForm(newPayment));
  check("the way back, and Cancel, lead to the quote", (await linksOf(kale.getByRole("navigation", { name: "Back" }))) === "Back to the quote" && (await newPayment.getByRole("link", { name: "Cancel" }).getAttribute("href")) === new URL(wiringUrl).pathname);
  check("the ways to pay are a plain box of choices", (await optionsOf(newPayment.getByLabel("Payment method"))) === "Choose how it was paid|Check|Card|Cash|Bank transfer|Other", await optionsOf(newPayment.getByLabel("Payment method")));
  await addPayment.click();
  check("a payment needs an amount", await eventually(async () => (await alertText(newPayment)) === fillIn("Amount")), await alertText(newPayment));
  await newPayment.getByLabel("Amount", { exact: true }).fill("0");
  await eventually(() => addPayment.isEnabled());
  await addPayment.click();
  check("of more than nothing", await eventually(async () => (await alertText(newPayment)) === "A payment has to be for more than $0.00. Type the amount that was paid."), await alertText(newPayment));
  await newPayment.getByLabel("Amount", { exact: true }).fill("2100.5");
  await newPayment.getByLabel("Purpose").fill("  Final   payment ");
  const typedPayment = await heldByPaymentForm(newPayment);
  await eventually(() => addPayment.isEnabled());
  await addPayment.click();
  check("and a way it was paid", await eventually(async () => (await alertText(newPayment)) === CHOOSE_A_METHOD), await alertText(newPayment));
  check("after three refused presses everything typed is still in the form", (await heldByPaymentForm(newPayment)) === typedPayment && new URL(kale.url()).pathname === "/payments/new", await heldByPaymentForm(newPayment));
  await eventually(() => addPayment.isEnabled());
  await shot(kale, "p4-desktop-23-new-payment-from-quote", { fullPage: true });
  await newPayment.getByLabel("Payment method").selectOption({ label: "Check" });
  await addPayment.click();
  await kale.waitForURL(new RegExp(`/payments/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: "$2,100.50 to Sam Ortega, Northside Electric" }).waitFor();
  check("saving opens the payment's page, named by its amount and who was paid", (await factsOf(kale)) === `Paid on: ${fullDay(paidOnStart)} | Paid to: Sam Ortega, Northside Electric | Amount: $2,100.50 | Payment method: Check | Purpose: Final payment | Business: Garden Center | Quote: Patio wiring (Sam Ortega, Northside Electric)` && (await historyOf(kale)) === `Added by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  check("an Owner has Edit, Remove and Add file on a payment's page", (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove" && (await controlsOf(kale)) === "button:Remove|button:Add file|input:files|select:|button:Add", await controlsOf(kale));
  await shot(kale, "p4-desktop-24-payment", { fullPage: true });
  await kale.locator(".record-facts").getByRole("link", { name: "Patio wiring (Sam Ortega, Northside Electric)" }).click();
  await kale.getByRole("heading", { level: 1, name: "Patio wiring" }).waitFor();
  check("the quote it names leads to the quote, whose page now lists three payments and their sum", kale.url() === wiringUrl && (await namesOf(kale.getByRole("region", { name: "Payments (3)" }))) === "$2,100.50 to Sam Ortega, Northside Electric|$900.00 to Sam Ortega, Northside Electric|$1,200.00 to Sam Ortega, Northside Electric" && (await saysOf(kale.locator(".record-sum"))) === "Total paid for this quote: $4,200.50", `${await namesOf(kale.getByRole("region", { name: /^Payments/ }))} / ${await saysOf(kale.locator(".record-sum"))}`);

  // To someone who is not kept as a vendor.
  await openList(kale, "/payments", "Payments");
  await kale.getByRole("link", { name: "Add payment" }).click();
  await kale.getByRole("heading", { level: 1, name: "New payment" }).waitFor();
  await eventually(() => addPayment.isEnabled());
  const paidToBox = newPayment.getByLabel("Paid to", { exact: true });
  check("from the list the form starts with nobody chosen, no business and no quote", (await heldByPaymentForm(newPayment)) === JSON.stringify({ paidOn: dateKey(new Date()), paidTo: "Choose who was paid", newVendor: null, typed: null, amount: "", method: "Choose how it was paid", purpose: "", business: "nothing chosen", quote: "No quote" }), await heldByPaymentForm(newPayment));
  check("the Paid to box offers New vendor, Someone else, and every vendor that is not removed", (await optionsOf(paidToBox)).startsWith("Choose who was paid|New vendor|Someone else (type the name)|Lena Brandt, Brandt Paper Goods|") && (await optionsOf(paidToBox)).includes("|Red Valley Neon|") && !(await optionsOf(paidToBox)).includes("Old Mill Pottery"), await optionsOf(paidToBox));
  check("the Quote box offers No quote and every quote that is not removed, each with its vendor and amount", (await optionsOf(newPayment.getByLabel("Quote", { exact: true }))) === ["No quote", "Clay planters for the entrance (Old Mill Pottery), $615.00", `Lighted sign for the coffee window (${PRAIRIE}), $1,800.00`, `${NEON_PROJECT} (Red Valley Neon), $1,975.50`, "Lighted Sign for the Coffee Window (Sam Ortega, Northside Electric), $2,140.00", "Paper cups, 10 cases (Lena Brandt, Brandt Paper Goods), $486.00", "Parking lot striping (Valley Line Painting), $3,600.00", WIRING_CHOICE, "Spring hanging baskets, 60 (Valley Greenhouse Supply)"].join("|"), await optionsOf(newPayment.getByLabel("Quote", { exact: true })));
  await newPayment.getByLabel("Paid on").fill("");
  await addPayment.click();
  check("a payment needs the day it was paid", await eventually(async () => (await alertText(newPayment)) === 'Choose a date for "Paid on".'), await alertText(newPayment));
  await newPayment.getByLabel("Paid on").fill(day(-1));
  await eventually(() => addPayment.isEnabled());
  await addPayment.click();
  check("and who was paid", await eventually(async () => (await alertText(newPayment)) === CHOOSE_WHO_WAS_PAID), await alertText(newPayment));
  await paidToBox.selectOption({ label: "Someone else (type the name)" });
  const typedName = newPayment.getByLabel("Who was paid");
  check("Someone else opens one box for the name, right in the form", (await typedName.isVisible()) && (await newPayment.locator(".new-vendor .hint").innerText()) === TYPED_NAME_HINT && (await newPayment.getByLabel("Company or name").count()) === 0);
  await eventually(() => addPayment.isEnabled());
  await addPayment.click();
  check("that name is needed then", await eventually(async () => (await alertText(newPayment)) === fillIn("Who was paid")), await alertText(newPayment));
  await typedName.fill(" State  licensing office ");
  await newPayment.getByLabel("Amount", { exact: true }).fill("$45");
  await newPayment.getByLabel("Payment method").selectOption({ label: "Other" });
  const typedOffice = await heldByPaymentForm(newPayment);
  await eventually(() => addPayment.isEnabled());
  await addPayment.click();
  check("a payment has to say which business it is for", (await eventually(async () => (await alertText(newPayment)) === CHOOSE_A_BUSINESS)) && (await heldByPaymentForm(newPayment)) === typedOffice, await alertText(newPayment));
  await eventually(() => addPayment.isEnabled());
  await shot(kale, "p4-desktop-25-new-payment-someone-else", { fullPage: true });
  await newPayment.getByRole("radio", { name: "Both", exact: true }).check();
  await addPayment.click();
  await kale.waitForURL(new RegExp(`/payments/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: "$45.00 to State licensing office" }).waitFor();
  const officeUrl = kale.url();
  check("a payment to a typed name keeps the name, single-spaced, as plain words: there is no vendor to link to", (await factsOf(kale)) === `Paid on: ${fullDay(day(-1))} | Paid to: State licensing office | Amount: $45.00 | Payment method: Other | Purpose: Not filled in | Business: Both | Quote: No quote` && (await kale.locator(".record-facts").getByRole("link").count()) === 0, await factsOf(kale));
  await casey.goto(`${BASE_URL}/vendors`);
  check("and no vendor was made of it", (await vendorList(casey).getByText("State licensing office").count()) === 0);

  // Two people change one payment.
  await editLink(kale).click();
  await kale.getByRole("heading", { level: 1, name: "Edit payment" }).waitFor();
  const editPayment = kale.getByRole("form", { name: "Edit payment" });
  const savePayment = editPayment.getByRole("button", { name: "Save changes" });
  await eventually(() => savePayment.isEnabled());
  check("the edit form starts from what is saved: Someone else with the name, the amount as it is shown", (await heldByPaymentForm(editPayment)) === JSON.stringify({ paidOn: day(-1), paidTo: "Someone else (type the name)", newVendor: null, typed: "State licensing office", amount: "$45.00", method: "Other", purpose: "", business: "Both", quote: "No quote" }), await heldByPaymentForm(editPayment));
  await editPayment.getByLabel("Amount", { exact: true }).fill("54");
  await editPayment.getByLabel("Purpose").fill("License renewal");
  const officeTyped = await heldByPaymentForm(editPayment);
  await casey.goto(`${officeUrl}/edit`);
  const caseyPayment = casey.getByRole("form", { name: "Edit payment" });
  await eventually(() => caseyPayment.getByRole("button", { name: "Save changes" }).isEnabled());
  await caseyPayment.getByLabel("Payment method").selectOption({ label: "Card" });
  await caseyPayment.getByRole("button", { name: "Save changes" }).click();
  await casey.waitForURL(officeUrl);
  await savePayment.click();
  check("a payment that someone else changed meanwhile is not overwritten unnoticed: Save is refused once, with her name", await eventually(async () => (await alertText(editPayment)) === changedBy("Casey", "payment")), await alertText(editPayment));
  check("the form keeps everything typed", (await heldByPaymentForm(editPayment)) === officeTyped && kale.url() === `${officeUrl}/edit`, await heldByPaymentForm(editPayment));
  await eventually(() => savePayment.isEnabled());
  await savePayment.click();
  await kale.waitForURL(officeUrl);
  await kale.getByRole("heading", { level: 1, name: "$54.00 to State licensing office" }).waitFor();
  check("Save again replaces her change with what is in the form", (await factsOf(kale)) === `Paid on: ${fullDay(day(-1))} | Paid to: State licensing office | Amount: $54.00 | Payment method: Other | Purpose: License renewal | Business: Both | Quote: No quote` && (await historyOf(kale)) === `Added by Kale, ${today()} · Last changed by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  // Removed while its edit form is open.
  await editLink(kale).click();
  await eventually(() => savePayment.isEnabled());
  await editPayment.getByLabel("Purpose").fill("License renewal, two years");
  await casey.goto(officeUrl);
  await removeHere(casey, "Remove payment");
  await savePayment.click();
  check("Save on a payment that was removed meanwhile says who removed it, and the form stays with what was typed", (await eventually(async () => (await alertText(editPayment)) === removedBy("Casey", "payment"))) && (await editPayment.getByLabel("Purpose").inputValue()) === "License renewal, two years" && kale.url() === `${officeUrl}/edit`, await alertText(editPayment));
  await editPayment.getByRole("link", { name: "Cancel" }).click();
  await kale.waitForURL(officeUrl);
  await removedNotice(kale).getByRole("button", { name: "Restore" }).click();
  check("Restore on its page brings it back as it was saved, with Edit and Remove", (await eventually(async () => (await removedNotice(kale).count()) === 0)) && (await factsOf(kale)).includes("Purpose: License renewal |") && (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove", await factsOf(kale));

  // A quote that is removed while a payment form has it chosen.
  await kale.goto(`${BASE_URL}/payments/new`);
  await eventually(() => addPayment.isEnabled());
  await paidToBox.selectOption({ label: "Lena Brandt, Brandt Paper Goods" });
  await newPayment.getByLabel("Amount", { exact: true }).fill("100");
  await newPayment.getByLabel("Payment method").selectOption({ label: "Cash" });
  await newPayment.getByRole("radio", { name: "Coffee Shop", exact: true }).check();
  const quoteBox = newPayment.getByLabel("Quote", { exact: true });
  await quoteBox.selectOption({ label: CUPS_CHOICE });
  await casey.goto(cupsQuoteUrl);
  await removeHere(casey, "Remove quote");
  await addPayment.click();
  check("a quote that was removed meanwhile cannot be chosen, and the form says so by name", await eventually(async () => (await alertText(newPayment)) === 'The quote Paper cups, 10 cases (Lena Brandt, Brandt Paper Goods) has been removed, so it can\'t be chosen. Choose another quote, or "No quote".'), await alertText(newPayment));
  check("the Quote box now shows the quotes as they are: that one is gone, and No quote is what it shows", (await eventually(async () => (await shownIn(quoteBox)) === "No quote")) && !(await optionsOf(quoteBox)).includes("Paper cups") && (await newPayment.getByLabel("Amount", { exact: true }).inputValue()) === "100", `${await shownIn(quoteBox)} / ${await optionsOf(quoteBox)}`);
  await eventually(() => addPayment.isEnabled());
  await addPayment.click();
  await kale.waitForURL(new RegExp(`/payments/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: "$100.00 to Lena Brandt, Brandt Paper Goods" }).waitFor();
  check("what the box shows is what is sent: pressing again saves the payment with no quote", (await factsOf(kale)).endsWith("| Payment method: Cash | Purpose: Not filled in | Business: Coffee Shop | Quote: No quote"), await factsOf(kale));
  // (That quote is removed now. Its Add payment is gone; its address still works.)
  await kale.goto(`${BASE_URL}/payments/new?quote=${cupsQuoteUrl.split("/").pop()}`);
  await eventually(() => addPayment.isEnabled());
  const startsFrom = JSON.parse(await heldByPaymentForm(newPayment));
  check("a removed quote in the address starts nothing: the form opens as from the list", startsFrom.paidTo === "Choose who was paid" && startsFrom.business === "nothing chosen" && startsFrom.quote === "No quote" && (await linksOf(kale.getByRole("navigation", { name: "Back" }))) === "Payments", JSON.stringify(startsFrom));

  // A vendor and a quote that were removed since stay a payment's choices.
  await openList(kale, "/payments", "Payments");
  await paymentList(kale).getByRole("link", { name: "$150.00 to Mike" }).click();
  await kale.getByRole("heading", { level: 1, name: "$150.00 to Mike" }).waitFor();
  const plowingUrl = kale.url();
  await editLink(kale).click();
  await eventually(() => savePayment.isEnabled());
  check("in the edit form a quote that was removed since stays the payment's choice, named with (removed)", (await shownIn(editPayment.getByLabel("Quote", { exact: true }))) === "Snow removal, whole season (Mike) (removed)", await shownIn(editPayment.getByLabel("Quote", { exact: true })));
  await editPayment.getByLabel("Purpose").fill("First plowing, December");
  await savePayment.click();
  await kale.waitForURL(plowingUrl);
  check("saving something else leaves that quote as it is", await eventually(async () => (await factsOf(kale)).endsWith("| Purpose: First plowing, December | Business: Both | Quote: Snow removal, whole season (Mike) (removed)")), await factsOf(kale));
  await openList(kale, "/payments", "Payments");
  await paymentList(kale).getByRole("link", { name: "$340.00 to Old Mill Pottery (removed)" }).click();
  await kale.getByRole("heading", { level: 1, name: "$340.00 to Old Mill Pottery (removed)" }).waitFor();
  const samplesUrl = kale.url();
  await editLink(kale).click();
  await eventually(() => savePayment.isEnabled());
  check("and so does a vendor that was removed since", (await shownIn(editPayment.getByLabel("Paid to", { exact: true }))) === "Old Mill Pottery (removed)", await shownIn(editPayment.getByLabel("Paid to", { exact: true })));
  await editPayment.getByLabel("Payment method").selectOption({ label: "Check" });
  await savePayment.click();
  await kale.waitForURL(samplesUrl);
  check("saving something else leaves that vendor as it is", await eventually(async () => (await factsOf(kale)).includes("Paid to: Old Mill Pottery (removed) | Amount: $340.00 | Payment method: Check |")), await factsOf(kale));
  await openList(kale, "/payments", "Payments");
  check("the totals count every payment that is not removed, the new ones included", (await totalsOf(kale)) === "Totals for all dates: Garden Center $6,790.50 | Coffee Shop $712.40 | Both $289.50 | All $7,792.40" && (await kale.locator(".totals-note").innerText()).startsWith("Over 10 payments. "), `${await totalsOf(kale)} / ${await kale.locator(".totals-note").innerText()}`);

  // ------------------------------------------------------------------
  section("18. A vendor's page lists its quotes, order deadlines and payments");
  await kale.goto(wiringUrl);
  await kale.locator(".record-facts").getByRole("link", { name: "Sam Ortega, Northside Electric" }).click();
  await kale.getByRole("heading", { level: 1, name: "Sam Ortega, Northside Electric" }).waitFor();
  const northsideUrl = kale.url();
  check("a vendor's page has a part for each: its quotes, its order deadlines, the payments made to it", (await headings(kale)) === "Quotes (2)|Order deadlines (1)|Payments (3)", await headings(kale));
  rows = await rowsOf(kale.getByRole("region", { name: "Quotes (2)" }));
  check("its quotes, the newest first, without repeating the vendor", rows.join(" || ") === `Lighted Sign for the Coffee Window / $2,140.00 · Declined · Coffee Shop / Date received ${nearDay(day(-9))} · Valid until ${nearDay(day(-1))} || Patio wiring / $4,200.50 · Approved · Garden Center / Date received ${nearDay(day(-13))} · Valid until ${nearDay(day(20))}`, rows.join(" || "));
  rows = await rowsOf(kale.getByRole("region", { name: "Payments (3)" }));
  check("the payments made to it, the newest payment date first", rows.join(" || ") === [`$2,100.50 to Sam Ortega, Northside Electric / Paid on ${nearDay(paidOnStart)} · Check · Garden Center / Final payment / For the quote Patio wiring (Sam Ortega, Northside Electric)`, P_SECOND(), P_DEPOSIT()].join(" || "), rows.join(" || "));
  check("nothing in those parts can be changed there", (await controlsOf(kale)) === "button:Remove", await controlsOf(kale));
  await shot(kale, "p4-desktop-26-vendor-quotes-orders-payments", { fullPage: true });
  await kale.goto(joUrl);
  await kale.getByRole("heading", { level: 1, name: JO }).waitFor();
  check("a vendor with no quote, order deadline or payment has none of those parts", (await headings(kale)) === "", await headings(kale));

  // ------------------------------------------------------------------
  section("19. An Advisor reads quotes and payments, amounts included, and changes nothing");
  await goToSection(karen, "Finance", "8.2 Quotes");
  const karenQuotes = karen.getByRole("region", { name: "Quotes", exact: true });
  check("an Advisor sees the quotes on 8.2, with Open the full list and no Add quote", (await linksOf(karenQuotes.locator(".block-head"))) === "Open the full list" && (await rowsOf(karenQuotes)).length === 5 && (await ownerControls(karen)) === 0, await linksOf(karenQuotes.locator(".block-head")));
  await karenQuotes.getByRole("link", { name: "Open the full list" }).click();
  await karen.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  rows = await rowsOf(quoteList(karen));
  check("she reads the whole list in date order, amounts and statuses included, each status as a word", rows.join(" || ") === [`Parking lot striping / Valley Line Painting · $3,600.00 · Requested · Both / No date received, added ${addedDay(0)}`, `${NEON_PROJECT} / Red Valley Neon · $1,975.50 · Received · Coffee Shop / Date received ${nearDay(day(-1))} · Valid until ${nearDay(day(30))}`, `Lighted Sign for the Coffee Window / Sam Ortega, Northside Electric · $2,140.00 · Declined · Coffee Shop / Date received ${nearDay(day(-9))} · Valid until ${nearDay(day(-1))}`, Q_BASKETS(), `Lighted sign for the coffee window / ${PRAIRIE} · $1,800.00 · Approved · Coffee Shop / Date received ${nearDay(day(-11))} · Valid until ${nearDay(day(9))}`, Q_WIRING(), `Clay planters for the entrance / Old Mill Pottery (removed) · $615.00 · Received · Garden Center / Date received ${nearDay(day(-24))}`].join(" || "), rows.join(" || "));
  check("the only controls on her list of quotes are the filters', and she has no Removed fold", (await controlsOf(karen)) === "select:business|select:status|button:Apply" && (await ownerControls(karen)) === 0 && (await mainOf(karen).getByRole("link", { name: /Add/ }).count()) === 0 && (await fold(karen, "Removed").count()) === 0 && (await karen.getByText("Snow removal").count()) === 0, await controlsOf(karen));
  await quoteList(karen).getByRole("link", { name: "Compare (3)", exact: true }).first().click();
  await karen.getByRole("heading", { level: 1, name: "Lighted sign for the coffee window", exact: true }).waitFor();
  check("she can compare the quotes for a project", (await compareOf(karen)).startsWith(`Vendor: ${PRAIRIE} | Red Valley Neon | Sam Ortega, Northside Electric || Amount: $1,800.00 | $1,975.50 | $2,140.00 || `) && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await compareOf(karen));
  await karen.goto(wiringUrl);
  await karen.getByRole("heading", { level: 1, name: "Patio wiring" }).waitFor();
  check("a quote's page shows her every field, the status as a word, the payments and their sum, and no control at all", (await factsOf(karen)).includes("| Amount: $4,200.50 |") && (await factsOf(karen)).includes("| Status: Approved |") && (await namesOf(karen.getByRole("region", { name: "Payments (3)" }))).startsWith("$2,100.50 to ") && (await saysOf(karen.locator(".record-sum"))) === "Total paid for this quote: $4,200.50" && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0 && (await karen.getByRole("link", { name: "Add payment" }).count()) === 0, `${await factsOf(karen)} / ${await controlsOf(karen)}`);
  landed = await landsOn(`${wiringUrl}/edit`);
  check("the address of a quote's edit form sends her back to its page", landed === `${new URL(wiringUrl).pathname} Patio wiring (0 forms)`, landed);
  landed = await landsOn(`${BASE_URL}/quotes/new`);
  check("and the address of the New quote form sends her to the list", landed === "/quotes Quotes (1 forms)" && (await controlsOf(karen)) === "select:business|select:status|button:Apply", landed);
  await karen.goto(cupsQuoteUrl);
  await karen.getByRole("heading", { level: 1, name: "Paper cups, 10 cases" }).waitFor();
  check("a removed quote can be read by her at its address, without Restore", (await removedSays(removedNotice(karen))).startsWith("Removed by Casey, ") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));

  await goToSection(karen, "Finance", "8.3 Payments Log");
  const karenPayments = karen.getByRole("region", { name: "Payments", exact: true });
  check("on 8.3 she gets the payments and Open the full list, and no Add payment", (await linksOf(karenPayments.locator(".block-head"))) === "Open the full list" && (await rowsOf(karenPayments)).length === 5 && (await ownerControls(karen)) === 0);
  await karenPayments.getByRole("link", { name: "Open the full list" }).click();
  await karen.getByRole("heading", { level: 1, name: "Payments", exact: true }).waitFor();
  check("she reads every payment and the four totals", (await totalsOf(karen)) === "Totals for all dates: Garden Center $6,790.50 | Coffee Shop $712.40 | Both $289.50 | All $7,792.40" && (await rowsOf(paymentList(karen))).length === 10 && (await namesOf(paymentList(karen))).startsWith("$100.00 to Lena Brandt, Brandt Paper Goods|$2,100.50 to Sam Ortega, Northside Electric|$54.00 to State licensing office|$150.00 to Mike|"), `${await totalsOf(karen)} / ${await namesOf(paymentList(karen))}`);
  check("the only controls on her list of payments are the filters', and she has no Removed fold", (await controlsOf(karen)) === "select:business|input:from|input:to|button:Apply" && (await ownerControls(karen)) === 0 && (await mainOf(karen).getByRole("link", { name: /Add/ }).count()) === 0 && (await fold(karen, "Removed").count()) === 0, await controlsOf(karen));
  await shot(karen, "p4-desktop-27-advisor-payments", { fullPage: true });
  await paymentList(karen).getByRole("link", { name: "$54.00 to State licensing office" }).click();
  await karen.getByRole("heading", { level: 1, name: "$54.00 to State licensing office" }).waitFor();
  check("a payment's page shows her every field and the history, with no control at all", (await factsOf(karen)) === `Paid on: ${fullDay(day(-1))} | Paid to: State licensing office | Amount: $54.00 | Payment method: Other | Purpose: License renewal | Business: Both | Quote: No quote` && (await historyOf(karen)).startsWith(`Added by Kale, ${today()} · Last changed by `) && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, `${await factsOf(karen)} / ${await historyOf(karen)} / ${await controlsOf(karen)}`);
  await karen.goto(sampleCupsUrl);
  await karen.getByRole("heading", { level: 1, name: "$75.00 to Lena Brandt, Brandt Paper Goods" }).waitFor();
  check("a removed payment can be read by her at its address, without Restore", (await removedSays(removedNotice(karen))).startsWith("Removed by Kale, ") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));
  landed = await landsOn(`${officeUrl}/edit`);
  check("the address of a payment's edit form sends her back to its page", landed === `${new URL(officeUrl).pathname} $54.00 to State licensing office (0 forms)`, landed);
  landed = await landsOn(`${BASE_URL}/payments/new?quote=${wiringUrl.split("/").pop()}`);
  check("and the address of the New payment form sends her to the list", landed === "/payments Payments (1 forms)", landed);
  await karen.goto(northsideUrl);
  await karen.getByRole("heading", { level: 1, name: "Sam Ortega, Northside Electric" }).waitFor();
  check("a vendor's page shows her its quotes, order deadlines and payments, with no control", (await headings(karen)) === "Quotes (2)|Order deadlines (1)|Payments (3)" && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, `${await headings(karen)} / ${await controlsOf(karen)}`);

  // ------------------------------------------------------------------
  section("20. Quotes and payments in the activity log");
  await navOf(kale).getByRole("link", { name: "Settings" }).click();
  await kale.getByRole("heading", { level: 1, name: "Settings" }).waitFor();
  await kale.getByRole("link", { name: "See every change, who made it and when" }).click();
  await kale.getByRole("heading", { level: 1, name: "Activity log" }).waitFor();
  // (The log shows a page at a time; the changes of the parts above fill a few.)
  const recent = [];
  for (let pageNumber = 0; pageNumber < 4; pageNumber += 1) {
    recent.push(...(await kale.getByRole("list", { name: "Activity" }).getByRole("listitem").allInnerTexts()));
    const older = kale.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Older" });
    if ((await older.count()) === 0) break;
    const before = kale.url();
    await older.click();
    await kale.waitForURL((url) => url.toString() !== before);
    await kale.getByRole("heading", { level: 1, name: "Activity log" }).waitFor();
  }
  const inLog = (who, sentence) => recent.some((line) => new RegExp(`^${DATE_TIME} · ${who}\\n+${escapeRe(sentence)}$`).test(line));
  const expectedMoney = [
    ["Kale", 'Changed the payment of $340.00 to Old Mill Pottery: payment method'],
    ["Kale", 'Changed the payment of $150.00 to Mike: purpose'],
    ["Kale", 'Added the payment of $100.00 to Lena Brandt, Brandt Paper Goods'],
    ["Casey", 'Removed the quote "Paper cups, 10 cases" (Lena Brandt, Brandt Paper Goods)'],
    ["Kale", 'Restored the payment of $54.00 to State licensing office'],
    ["Casey", 'Removed the payment of $54.00 to State licensing office'],
    ["Kale", 'Changed the payment of $54.00 to State licensing office: amount, payment method, purpose'],
    ["Casey", 'Changed the payment of $45.00 to State licensing office: payment method'],
    ["Kale", 'Added the payment of $45.00 to State licensing office'],
    ["Kale", 'Added the payment of $2,100.50 to Sam Ortega, Northside Electric'],
    ["Kale", 'Removed the payment of $75.00 to Lena Brandt, Brandt Paper Goods'],
    ["Kale", 'Restored the payment of $75.00 to Lena Brandt, Brandt Paper Goods'],
    ["Kale", 'Restored the quote "Paper cups, 10 cases" (Lena Brandt, Brandt Paper Goods)'],
    ["Kale", 'Changed the quote "Clay planters for the entrance" (Old Mill Pottery): amount'],
    ["Kale", `Set the quote "Lighted sign for the coffee window" (${PRAIRIE}) to Approved`],
    ["Kale", `Set the quote "Lighted sign for the coffee window" (${PRAIRIE}) to Received`],
    ["Kale", `Changed the quote "Lighted sign for the coffee window" (${PRAIRIE}): amount, notes`],
    ["Casey", `Set the quote "Lighted sign for the coffee window" (${PRAIRIE}) to Approved`],
    ["Kale", 'Set the quote "Lighted Sign for the Coffee Window" (Sam Ortega, Northside Electric) to Declined'],
    ["Kale", 'Added the quote "Parking lot striping" (Valley Line Painting)'],
    ["Kale", 'Added the vendor "Valley Line Painting"'],
    ["Kale", `Added the quote "${NEON_PROJECT}" (Red Valley Neon), already Received`],
    ["Kale", 'Added the vendor "Red Valley Neon"'],
  ];
  const missingMoney = expectedMoney.filter(([who, sentence]) => !inLog(who, sentence)).map(([, sentence]) => sentence);
  check("adding, changing, setting a status, removing and restoring a quote or a payment each leave a line that says what happened", missingMoney.length === 0, `missing: ${missingMoney.join(" | ")} // newest: ${recent.slice(0, 8).join(" | ")}`);
  check("no line carries what was typed in a quote's notes", !recent.some((line) => line.includes("warranty") || line.includes("better price")));
  await kale.goto(`${BASE_URL}/`);
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();

  // ------------------------------------------------------------------
  section("21. Quotes: ordered by date or by price, and a status changed from the list");
  await openList(kale, "/quotes", "Quotes");
  const orderNav = (page) => page.getByRole("navigation", { name: "Order of the quotes" });
  check("plain choices above the list say it is ordered by Date, and offer Price", (await orderChoices(kale)) === "Sort by: Date · Price" && (await currentOrder(kale)) === "Date" && (await linksOf(orderNav(kale))) === "Price" && (await kale.getByRole("tab").count()) + (await kale.getByRole("tablist").count()) === 0, `${await orderChoices(kale)} / ${await currentOrder(kale)}`);
  const byDate = await namesOf(quoteList(kale));
  check("by Date the newest date received is first, and a quote with no date received stands at the day it was added", byDate === `Parking lot striping|${NEON_PROJECT}|Lighted Sign for the Coffee Window|Spring hanging baskets, 60|Lighted sign for the coffee window|Patio wiring|Clay planters for the entrance`, byDate);
  await orderNav(kale).getByRole("link", { name: "Price", exact: true }).click();
  await kale.waitForURL(`${BASE_URL}/quotes?order=price`);
  const amountsOf = async (page) => (await rowsOf(quoteList(page))).map((row) => (row.match(/\$[\d,]+\.\d\d|No amount yet/) || ["?"])[0]).join("|");
  check("Price puts the lowest amount first and the quote with no amount yet last, and keeps the choice in the address", (await eventually(async () => (await amountsOf(kale)) === "$615.00|$1,800.00|$1,975.50|$2,140.00|$3,600.00|$4,200.50|No amount yet")) && (await namesOf(quoteList(kale))) === `Clay planters for the entrance|Lighted sign for the coffee window|${NEON_PROJECT}|Lighted Sign for the Coffee Window|Parking lot striping|Patio wiring|Spring hanging baskets, 60` && (await currentOrder(kale)) === "Price", `${await amountsOf(kale)} / ${await namesOf(quoteList(kale))}`);
  check("the line under the heading says which order is shown", (await kale.locator(".page-head .meta").innerText()) === "Lowest amount first; quotes with no amount yet are last. Where a project has more than one quote, Compare shows them side by side. Choosing another status in a row saves it right away.", await kale.locator(".page-head .meta").innerText());
  await shot(kale, "p4-desktop-29-quotes-by-price", { fullPage: true });
  // The filters keep the order, and the order keeps the filters.
  await kale.locator("details.filters-plain summary").click();
  await kale.locator("details.filters-plain").getByLabel("Status").selectOption({ label: "Received" });
  await kale.locator("details.filters-plain").getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(/\/quotes\?.*status=received/);
  check("a filter applied while the list is by Price keeps it by Price", (await eventually(async () => (await namesOf(quoteList(kale))) === `Clay planters for the entrance|${NEON_PROJECT}`)) && new URL(kale.url()).searchParams.get("order") === "price" && (await currentOrder(kale)) === "Price", `${await namesOf(quoteList(kale))} / ${kale.url()}`);
  await orderNav(kale).getByRole("link", { name: "Date", exact: true }).click();
  await kale.waitForURL(`${BASE_URL}/quotes?status=received`);
  check("and Date keeps the filter", await eventually(async () => (await namesOf(quoteList(kale))) === `${NEON_PROJECT}|Clay planters for the entrance`), await namesOf(quoteList(kale)));
  await kale.goto(`${BASE_URL}/quotes?order=price&status=received`);
  await kale.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  await kale.locator("details.filters-plain").getByRole("link", { name: "Clear" }).click();
  await kale.waitForURL(`${BASE_URL}/quotes?order=price`);
  check("Clear takes the filters away and leaves the order", (await eventually(async () => (await rowsOf(quoteList(kale))).length === 7)) && (await currentOrder(kale)) === "Price");
  await kale.goto(`${BASE_URL}/quotes?order=cheapest%27--`);
  await kale.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  check("an order in the address that is not one of the two is ignored", (await namesOf(quoteList(kale))) === byDate && (await currentOrder(kale)) === "Date", await namesOf(quoteList(kale)));

  // The status, changed right in the row: choose, and it is saved.
  const signPrairieBox = kale.getByRole("combobox", { name: `Status of Lighted sign for the coffee window (${PRAIRIE})` });
  const sentByListStatus = await sentWhile(kale, () => signPrairieBox.selectOption({ label: "Received" }));
  check("choosing another status in a quote's row saves it, with nothing else to press", sentByListStatus === 1 && (await eventually(async () => (await signPrairieBox.inputValue()) === "received")) && (await kale.getByRole("button", { name: /^Save/ }).count()) === 0, `${sentByListStatus} sent`);
  await kale.getByRole("combobox", { name: "Status of Lighted Sign for the Coffee Window (Sam Ortega, Northside Electric)" }).selectOption({ label: "Received" });
  await eventually(async () => (await quoteStatusBoxes(kale)).includes("Status of Lighted Sign for the Coffee Window (Sam Ortega, Northside Electric): Received"));
  check("the row keeps its place and its words: the status is in the box, not among them", (await rowsOf(quoteList(kale)))[4] === `Lighted sign for the coffee window / ${PRAIRIE} · $1,800.00 · Coffee Shop / Date received ${nearDay(day(-11))} · Valid until ${nearDay(day(9))}`, (await rowsOf(quoteList(kale)))[4]);
  await quoteList(kale).getByRole("link", { name: "Lighted sign for the coffee window", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Lighted sign for the coffee window", exact: true }).waitFor();
  check("the quote's page shows the status set from the list, and who set it and when, as when it is set there", (await factsOf(kale)).includes("| Status: [Received] |") && (await historyOf(kale)) === `Added by Casey, ${addedOn(12)} · Last changed by Kale, ${today()} | Status set by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  await openList(karen, "/quotes", "Quotes");
  check("an Advisor has no status box in any row: each status is a word, and her list does not speak of choosing one", (await quoteList(karen).getByRole("combobox").count()) === 0 && (await rowsOf(quoteList(karen)))[4] === `Lighted sign for the coffee window / ${PRAIRIE} · $1,800.00 · Received · Coffee Shop / Date received ${nearDay(day(-11))} · Valid until ${nearDay(day(9))}` && (await controlsOf(karen)) === "select:business|select:status|button:Apply" && (await ownerControls(karen)) === 0 && (await karen.locator(".page-head .meta").innerText()) === "Newest date received first. Where a project has more than one quote, Compare shows them side by side.", `${(await rowsOf(quoteList(karen)))[4]} / ${await controlsOf(karen)} / ${await karen.locator(".page-head .meta").innerText()}`);
  await orderNav(karen).getByRole("link", { name: "Price", exact: true }).click();
  await karen.waitForURL(`${BASE_URL}/quotes?order=price`);
  check("she can order the list by Price too", await eventually(async () => (await amountsOf(karen)) === "$615.00|$1,800.00|$1,975.50|$2,140.00|$3,600.00|$4,200.50|No amount yet"), await amountsOf(karen));
  await goToSection(kale, "Finance", "8.2 Quotes");
  check("the home section's block shows its first five in the usual order, by date, each status as a word", (await namesOf(kale.getByRole("region", { name: "Quotes", exact: true }))) === `Parking lot striping|${NEON_PROJECT}|Lighted Sign for the Coffee Window|Spring hanging baskets, 60|Lighted sign for the coffee window` && (await kale.getByRole("region", { name: "Quotes", exact: true }).getByRole("combobox").count()) === 0, await namesOf(kale.getByRole("region", { name: "Quotes", exact: true })));

  // ------------------------------------------------------------------
  section("22. To-dos: the quick-add line, the list, ticks");
  await navOf(kale).getByRole("link", { name: "To-do", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "To-do", exact: true }).waitFor();
  const todoList = (page, group = "") => page.getByRole("list", { name: group ? `To-dos: ${group}` : "To-dos", exact: true });
  const T_ELECTRICIAN = () => `Call the electrician about the patio / Overdue, was due ${nearDay(day(-3))} / Kale · High priority · Garden Center · 5.1 Construction`;
  const T_LICENSE = () => `Renew the seed license / Overdue, was due ${nearDay(day(-1))}`;
  const T_ESPRESSO = "Confirm the espresso machine delivery / Due today · Casey · High priority";
  const T_BRACKETS = "Order sign brackets / Due today · Casey · Coffee Shop · 5.2 Signage";
  const T_HOURS = "Hang the hours sign / Due today · Kale";
  const T_PAINT = () => `Pick paint colors for the coffee bar / Due ${nearDay(day(4))} · Casey · In progress · Low priority · Coffee Shop`;
  const T_BAND = () => `Book the opening band / Due ${nearDay(day(10))} · Kale · Both`;
  const T_WALK = "Walk the lot with the plow driver";
  rows = await rowsOf(todoList(kale));
  check("the To-do page lists what is not done by due date: overdue first and named so, High before Normal on the same day, no date last", rows.join(" || ") === [T_ELECTRICIAN(), T_LICENSE(), T_ESPRESSO, T_BRACKETS, T_HOURS, T_PAINT(), T_BAND(), T_WALK].join(" || "), rows.join(" || "));
  check("a priority is said only when it is not Normal, a status only when it is not Open, and the linked section is a link", !rows.join(" ").includes("Normal") && !rows.join(" ").includes("Open") && /^\/sections\/[0-9a-f-]{36}$/.test(await leadsTo(todoList(kale).getByRole("link", { name: "5.2 Signage" }))));
  const todoFlags = todoList(kale).locator(".record-flag");
  check("overdue stands out without colour", (await todoFlags.allInnerTexts()).join("|") === `Overdue, was due ${nearDay(day(-3))}|Overdue, was due ${nearDay(day(-1))}` && (await todoFlags.first().evaluate((el) => `${getComputedStyle(el).color} ${getComputedStyle(el).fontWeight}`)) === "rgb(0, 0, 0) 700");
  check("the page says how the list is ordered, and that a tick marks a to-do done", (await kale.locator(".page-head .meta").innerText()) === "By due date, the soonest first; to-dos with no due date are last. Tick a box to mark a to-do done.", await kale.locator(".page-head .meta").innerText());
  const todoChoices = async (page) => (await page.getByRole("navigation", { name: "Order and filter of the to-dos" }).locator("p").allInnerTexts()).map((line) => plainSpaces(line).replace(/\s+/g, " ").trim()).join(" / ");
  const currentChoices = async (page) => (await page.getByRole("navigation", { name: "Order and filter of the to-dos" }).locator("[aria-current]").allInnerTexts()).join("|");
  check("the order and what is shown are plain choices, not tabs", (await todoChoices(kale)) === "Sort by: Due date · Assigned to · Section / Show: Not done · Open · In progress · Done · All" && (await currentChoices(kale)) === "Due date|Not done" && (await kale.getByRole("tab").count()) === 0, `${await todoChoices(kale)} / ${await currentChoices(kale)}`);
  const ticks = async (page) => (await mainOf(page).getByRole("checkbox", { name: /^Done: / }).evaluateAll((boxes) => boxes.map((box) => `${box.getAttribute("aria-label")}${box.checked ? " (ticked)" : ""}`))).join("|");
  check("an Owner has a checkbox in front of each to-do, named after it", (await ticks(kale)) === "Done: Call the electrician about the patio|Done: Renew the seed license|Done: Confirm the espresso machine delivery|Done: Order sign brackets|Done: Hang the hours sign|Done: Pick paint colors for the coffee bar|Done: Book the opening band|Done: Walk the lot with the plow driver", await ticks(kale));
  await shot(kale, "p4-desktop-30-todo", { fullPage: true });

  // The quick-add line: a title and, if wanted, a date.
  const quickAdd = kale.getByRole("form", { name: "Add a to-do" });
  const quickTitle = quickAdd.getByLabel("New to-do");
  const quickDue = quickAdd.getByLabel("Due", { exact: true });
  const quickSave = quickAdd.getByRole("button", { name: "Save", exact: true });
  check("the page opens on a quick-add line: a title box, the browser's own date box labelled Due, and Save", (await controlsOf(kale)).startsWith("input:|input:|button:Save|") && (await quickDue.getAttribute("type")) === "date" && (await quickDue.inputValue()) === "" && (await leadsTo(mainOf(kale).getByRole("link", { name: "Add a to-do with every field" }))) === "/todo/new", await controlsOf(kale));
  await quickSave.click();
  check("a to-do needs a title, said in place", await eventually(async () => (await alertText(quickAdd)) === fillIn("Title")), await alertText(quickAdd));
  await quickTitle.fill("x".repeat(161));
  await eventually(() => quickSave.isEnabled());
  await quickSave.click();
  check("a title that is too long is refused, and stays in the box", (await eventually(async () => (await alertText(quickAdd)) === '"Title" can be up to 160 characters. This is 161.')) && (await quickTitle.inputValue()) === "x".repeat(161), await alertText(quickAdd));
  // Typed the way people type: spaces at the ends and doubled in the middle.
  await quickTitle.fill("  Buy   stamps ");
  const sentByReturnTodo = await sentWhile(kale, () => quickTitle.press("Enter"));
  check("Return on its own does not send the line", sentByReturnTodo === 0 && (await todoList(kale).getByRole("link", { name: "Buy stamps" }).count()) === 0, `${sentByReturnTodo} sent`);
  await quickTitle.focus();
  await quickTitle.press("Control+Enter");
  check("Ctrl+Enter saves: the new to-do is in the list, last because it has no due date, its title single-spaced", await eventually(async () => (await rowsOf(todoList(kale))).at(-1) === "Buy stamps" && (await rowsOf(todoList(kale))).length === 9), (await rowsOf(todoList(kale))).join(" || "));
  check("the line is ready for the next one: empty, with the cursor in the title box and no refusal left", (await quickTitle.inputValue()) === "" && (await quickDue.inputValue()) === "" && (await quickTitle.evaluate((box) => box === document.activeElement)) && (await quickAdd.getByRole("alert").count()) === 0);
  await quickTitle.fill("Water the display plants");
  await quickDue.fill(day(1));
  await quickSave.click();
  check("with a date, the new to-do stands at its date in the list", await eventually(async () => (await rowsOf(todoList(kale)))[5] === `Water the display plants / Due ${nearDay(day(1))}`), (await rowsOf(todoList(kale))).join(" || "));
  check("after a press on Save the cursor is back in the title box, and both boxes are empty again", (await eventually(() => quickTitle.evaluate((box) => box === document.activeElement))) && (await quickTitle.inputValue()) === "" && (await quickDue.inputValue()) === "");
  await kale.goto(`${BASE_URL}/todo?new=1`);
  await quickTitle.waitFor();
  check("?new=1 puts the cursor in the title box", await eventually(() => quickTitle.evaluate((box) => box === document.activeElement)));
  await kale.goto(`${BASE_URL}/todo?new=1&due=today`);
  await quickTitle.waitFor();
  check("coming from Today's Add to-do, the Due box starts at today", (await quickDue.inputValue()) === dateKey(new Date()) && (await eventually(() => quickTitle.evaluate((box) => box === document.activeElement))), await quickDue.inputValue());
  await kale.goto(`${BASE_URL}/todo?due=2026-13-45`);
  await quickTitle.waitFor();
  check("anything else in the address leaves the Due box empty", (await quickDue.inputValue()) === "");

  // A tick marks a to-do done; unticking sets it back to Open.
  const sentByTick = await sentWhile(kale, () => kale.getByRole("checkbox", { name: "Done: Buy stamps" }).click());
  check("one press on a to-do's checkbox marks it done: it leaves the list of what is not done", sentByTick === 1 && (await eventually(async () => (await todoList(kale).getByRole("link", { name: "Buy stamps" }).count()) === 0)) && (await rowsOf(todoList(kale))).length === 9, `${sentByTick} sent / ${(await rowsOf(todoList(kale))).length} rows`);
  await kale.getByRole("navigation", { name: "Order and filter of the to-dos" }).getByRole("link", { name: "Done", exact: true }).click();
  await kale.waitForURL(`${BASE_URL}/todo?show=done`);
  check("Show: Done lists what is done, ticked, with the word Done; a done to-do whose day has passed is not called overdue", (await eventually(async () => (await rowsOf(todoList(kale))).join(" || ") === `Send the menu to the printer / Due ${nearDay(day(-5))} · Casey · Done || Buy stamps / Done`)) && (await ticks(kale)) === "Done: Send the menu to the printer (ticked)|Done: Buy stamps (ticked)" && (await todoList(kale).locator(".record-flag").count()) === 0 && (await currentChoices(kale)) === "Due date|Done", `${(await rowsOf(todoList(kale))).join(" || ")} / ${await ticks(kale)}`);
  await kale.getByRole("checkbox", { name: "Done: Buy stamps" }).click();
  check("unticking sets it back to Open: it leaves the list of what is done", await eventually(async () => (await namesOf(todoList(kale))) === "Send the menu to the printer"), await namesOf(todoList(kale)));
  const showLink = (page, name) => page.getByRole("navigation", { name: "Order and filter of the to-dos" }).getByRole("link", { name, exact: true });
  await showLink(kale, "In progress").click();
  await kale.waitForURL(`${BASE_URL}/todo?show=in_progress`);
  check("Show: In progress keeps the to-dos with that status", await eventually(async () => (await rowsOf(todoList(kale))).join(" || ") === T_PAINT()), (await rowsOf(todoList(kale))).join(" || "));
  await showLink(kale, "Open").click();
  await kale.waitForURL(`${BASE_URL}/todo?show=open`);
  check("Show: Open leaves out what is in progress and what is done", await eventually(async () => (await namesOf(todoList(kale))) === "Call the electrician about the patio|Renew the seed license|Confirm the espresso machine delivery|Order sign brackets|Hang the hours sign|Water the display plants|Book the opening band|Walk the lot with the plow driver|Buy stamps"), await namesOf(todoList(kale)));
  await showLink(kale, "All").click();
  await kale.waitForURL(`${BASE_URL}/todo?show=all`);
  check("Show: All has every to-do that is not removed, the done ones at their dates", await eventually(async () => (await namesOf(todoList(kale))) === "Send the menu to the printer|Call the electrician about the patio|Renew the seed license|Confirm the espresso machine delivery|Order sign brackets|Hang the hours sign|Water the display plants|Pick paint colors for the coffee bar|Book the opening band|Walk the lot with the plow driver|Buy stamps"), await namesOf(todoList(kale)));

  // The removed one, restored: it is back at its date.
  await fold(kale, "Removed").locator("summary").click();
  rows = await rowsOf(fold(kale, "Removed").getByRole("list", { name: "Removed to-dos" }));
  check("an Owner has the removed to-dos folded away at the foot, with who removed each and Restore", (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)" && rows.join(" || ") === `Buy a second cash drawer / Removed by Kale, ${addedOn(0)}` && (await fold(kale, "Removed").locator("p").first().innerText()) === REMOVED_NOTE("to-dos"), rows.join(" || "));
  await fold(kale, "Removed").getByRole("button", { name: "Restore Buy a second cash drawer" }).click();
  await eventually(async () => (await fold(kale, "Removed").count()) === 0);

  // The other two orderings, each under plain headings.
  await showLink(kale, "Not done").click();
  await kale.waitForURL(`${BASE_URL}/todo`);
  await showLink(kale, "Assigned to").click();
  await kale.waitForURL(`${BASE_URL}/todo?order=assigned`);
  const groupNames = async (page) => (await mainOf(page).locator("section.todo-group > h2").allInnerTexts()).join("|");
  check("Sort by: Assigned to puts the to-dos under each person's name, A to Z, then Unassigned; within a person by due date", (await eventually(async () => (await groupNames(kale)) === "Casey|Kale|Unassigned")) && (await rowsOf(todoList(kale, "Casey"))).join(" || ") === ["Confirm the espresso machine delivery / Due today · High priority", "Order sign brackets / Due today · Coffee Shop · 5.2 Signage", `Pick paint colors for the coffee bar / Due ${nearDay(day(4))} · In progress · Low priority · Coffee Shop`].join(" || ") && (await namesOf(todoList(kale, "Kale"))) === "Call the electrician about the patio|Hang the hours sign|Book the opening band" && (await namesOf(todoList(kale, "Unassigned"))) === "Renew the seed license|Water the display plants|Buy a second cash drawer|Walk the lot with the plow driver|Buy stamps", `${await groupNames(kale)} / ${(await rowsOf(todoList(kale, "Casey"))).join(" || ")} / ${await namesOf(todoList(kale, "Kale"))} / ${await namesOf(todoList(kale, "Unassigned"))}`);
  check("that page says how it is ordered", (await kale.locator(".page-head .meta").innerText()).startsWith("By the person each is assigned to; within a person, by due date."));
  await shot(kale, "p4-desktop-31-todo-by-person", { fullPage: true });
  await showLink(kale, "Section").click();
  await kale.waitForURL(`${BASE_URL}/todo?order=section`);
  check("Sort by: Section puts them under their linked sections, in the order of the manual, then No section", (await eventually(async () => (await groupNames(kale)) === "5.1 Construction|5.2 Signage|No section")) && (await rowsOf(todoList(kale, "5.1 Construction"))).join(" || ") === `Call the electrician about the patio / Overdue, was due ${nearDay(day(-3))} / Kale · High priority · Garden Center` && (await rowsOf(todoList(kale, "5.2 Signage"))).join(" || ") === "Order sign brackets / Due today · Casey · Coffee Shop" && (await namesOf(todoList(kale, "No section"))) === "Renew the seed license|Confirm the espresso machine delivery|Hang the hours sign|Water the display plants|Buy a second cash drawer|Pick paint colors for the coffee bar|Book the opening band|Walk the lot with the plow driver|Buy stamps", `${await groupNames(kale)} / ${(await rowsOf(todoList(kale, "5.1 Construction"))).join(" || ")} / ${await namesOf(todoList(kale, "No section"))}`);
  await showLink(kale, "Done").click();
  await kale.waitForURL(`${BASE_URL}/todo?order=section&show=done`);
  check("both choices live in the address together", (await eventually(async () => (await namesOf(todoList(kale, "No section"))) === "Send the menu to the printer")) && (await currentChoices(kale)) === "Section|Done", await currentChoices(kale));
  await kale.goto(`${BASE_URL}/todo?order=priority&show=late%27--`);
  await quickTitle.waitFor();
  check("choices in the address that are not among the ones offered are ignored", (await currentChoices(kale)) === "Due date|Not done" && (await rowsOf(todoList(kale))).length === 11, await currentChoices(kale));

  // ------------------------------------------------------------------
  section("23. A to-do's own page, the full form, two people");
  await todoList(kale).getByRole("link", { name: "Order sign brackets", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Order sign brackets", exact: true }).waitFor();
  const bracketsUrl = kale.url();
  check("a to-do's page shows every field: the status in a box, who it is assigned to, the due date, the priority, the business, the linked section and the description as typed", new RegExp(`/todo/${ID}$`).test(bracketsUrl) && (await factsOf(kale)) === `Status: [Open] | Assigned to: Casey | Due date: ${fullDay(day(0))} | Priority: Normal | Business: Coffee Shop | Linked section: 5.2 Signage | Description: ${BRACKETS_NOTES}`, await factsOf(kale));
  check("a quiet line says who added it, and an Owner has Edit and Remove", (await historyOf(kale)) === `Added by Casey, ${addedOn(2)}` && (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove" && (await controlsOf(kale)) === "select:Status|button:Remove", `${await historyOf(kale)} / ${await controlsOf(kale)}`);
  check("the status box is where In progress is chosen", (await optionsOf(kale.getByRole("combobox", { name: "Status" }))) === "Open|In progress|Done");
  const sentByTodoStatus = await sentWhile(kale, () => kale.getByRole("combobox", { name: "Status" }).selectOption({ label: "In progress" }));
  check("choosing it saves it, and the quiet line then says who set the status", sentByTodoStatus === 1 && (await eventually(async () => (await historyOf(kale)) === `Added by Casey, ${addedOn(2)} · Last changed by Kale, ${today()} | Status set by Kale, ${today()}`)) && (await factsOf(kale)).startsWith("Status: [In progress] | "), `${sentByTodoStatus} sent / ${await historyOf(kale)}`);
  await shot(kale, "p4-desktop-32-todo-page", { fullPage: true });

  // Two people: Casey ticks the to-do in her list while Kale has its edit form open.
  await editLink(kale).click();
  await kale.getByRole("heading", { level: 1, name: "Edit to-do" }).waitFor();
  const editTodo = kale.getByRole("form", { name: "Edit to-do" });
  await editTodo.getByRole("textbox", { name: "Description" }).waitFor();
  const saveTodo = editTodo.getByRole("button", { name: "Save changes" });
  check("the edit form starts from what is saved", (await heldByTodoForm(editTodo)) === JSON.stringify({ title: "Order sign brackets", dueDate: day(0), assignedTo: "Casey", status: "In progress", priority: "Normal", business: "Coffee Shop", section: "5.2 Signage", description: BRACKETS_NOTES }), await heldByTodoForm(editTodo));
  check("Assigned to offers Unassigned and the Owners, and the date box is the browser's own", (await optionsOf(editTodo.getByLabel("Assigned to"))) === "Unassigned|Casey|Kale" && (await editTodo.getByLabel("Due date").getAttribute("type")) === "date", await optionsOf(editTodo.getByLabel("Assigned to")));
  await editTodo.getByLabel("Title", { exact: true }).fill(`  ${BRACKETS_NOW} `);
  await editTodo.getByLabel("Due date").fill(day(1));
  await editTodo.getByRole("textbox", { name: "Description" }).click();
  await kale.keyboard.press("Control+End");
  await kale.keyboard.type(" Kale added this.");
  check("what is typed in the description is kept on this device until it is saved", await eventually(async () => (await draftKeys(kale, "todo:")).length === 1), (await draftKeys(kale)).join(", "));
  const todoTyped = await heldByTodoForm(editTodo);
  await casey.goto(`${BASE_URL}/todo`);
  await casey.getByRole("checkbox", { name: "Done: Order sign brackets" }).click();
  await eventually(async () => (await casey.getByRole("checkbox", { name: "Done: Order sign brackets" }).count()) === 0);
  await saveTodo.click();
  check("a tick by someone else meanwhile counts as a change: Save is refused once, with her name", await eventually(async () => (await alertText(editTodo)) === changedBy("Casey", "to-do")), await alertText(editTodo));
  check("nothing he typed is lost, and he is still on the form", (await heldByTodoForm(editTodo)) === todoTyped && kale.url() === `${bracketsUrl}/edit`, await heldByTodoForm(editTodo));
  await eventually(() => saveTodo.isEnabled());
  await saveTodo.click();
  await kale.waitForURL(bracketsUrl);
  check("Save again replaces her tick with what is in the form: the title single-spaced, the new date, the status the form showed", (await eventually(async () => (await factsOf(kale)) === `Status: [In progress] | Assigned to: Casey | Due date: ${fullDay(day(1))} | Priority: Normal | Business: Coffee Shop | Linked section: 5.2 Signage | Description: ${BRACKETS_NOTES} Kale added this.`)) && (await kale.getByRole("heading", { level: 1 }).innerText()) === BRACKETS_NOW && (await draftKeys(kale, "todo:")).length === 0, await factsOf(kale));

  // The form with every field, for a new to-do.
  await kale.getByRole("navigation", { name: "Back" }).getByRole("link", { name: "To-do" }).click();
  await quickTitle.waitFor();
  await mainOf(kale).getByRole("link", { name: "Add a to-do with every field" }).click();
  await kale.getByRole("heading", { level: 1, name: "New to-do" }).waitFor();
  const newTodo = kale.getByRole("form", { name: "New to-do" });
  await newTodo.getByRole("textbox", { name: "Description" }).waitFor();
  const addTodo = newTodo.getByRole("button", { name: "Add to-do" });
  check("the full form starts Open, of Normal priority, unassigned, with no business and no section", (await heldByTodoForm(newTodo)) === JSON.stringify({ title: "", dueDate: "", assignedTo: "Unassigned", status: "Open", priority: "Normal", business: "None", section: "No section", description: "" }) && (await newTodo.getByRole("group", { name: "Priority" }).locator("label").allInnerTexts()).join("|") === "High|Normal|Low", await heldByTodoForm(newTodo));
  await newTodo.getByLabel("Due date").fill(day(-1));
  await newTodo.getByLabel("Assigned to").selectOption({ label: "Casey" });
  await newTodo.getByRole("radio", { name: "High", exact: true }).check();
  await newTodo.getByRole("radio", { name: "Garden Center", exact: true }).check();
  await newTodo.getByLabel("Linked section").selectOption({ label: "5.2 Signage" });
  await newTodo.getByRole("textbox", { name: "Description" }).click();
  await kale.keyboard.type(PRICE_SIGNS_NOTES);
  const fullTyped = await heldByTodoForm(newTodo);
  await addTodo.click();
  check("the full form needs a title too, and a refused press keeps everything typed", (await eventually(async () => (await alertText(newTodo)) === fillIn("Title"))) && (await heldByTodoForm(newTodo)) === fullTyped && kale.url() === `${BASE_URL}/todo/new`, await alertText(newTodo));
  await newTodo.getByLabel("Title", { exact: true }).fill(PRICE_SIGNS);
  await eventually(() => addTodo.isEnabled());
  await shot(kale, "p4-desktop-33-new-todo", { fullPage: true });
  await addTodo.click();
  await kale.waitForURL(new RegExp(`/todo/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: PRICE_SIGNS }).waitFor();
  const priceSignsUrl = kale.url();
  check("saving opens the to-do's page: it is overdue, which is said above its facts, and the description is as typed", (await saysOf(kale.locator(".record-head-flag"))) === `Overdue, was due ${nearDay(day(-1))}` && (await factsOf(kale)) === `Status: [Open] | Assigned to: Casey | Due date: ${fullDay(day(-1))} | Priority: High | Business: Garden Center | Linked section: 5.2 Signage | Description: ${PRICE_SIGNS_NOTES}` && (await historyOf(kale)) === `Added by Kale, ${today()}`, `${await saysOf(kale.locator(".record-head-flag"))} / ${await factsOf(kale)}`);

  // Removing asks first; a removed to-do can be restored from its own page.
  await mainOf(kale).getByRole("button", { name: "Remove", exact: true }).click();
  check("removing a to-do asks first, in place, and says that nothing is deleted", (await kale.getByRole("group", { name: "Remove" }).locator("p").first().innerText()) === REMOVE_TODO && (await kale.getByRole("group", { name: "Remove" }).getByRole("button").allInnerTexts()).join("|") === "Remove to-do|Keep it" && (await kale.getByRole("dialog").count()) === 0, await kale.getByRole("group", { name: "Remove" }).locator("p").first().innerText());
  await kale.getByRole("button", { name: "Remove to-do" }).click();
  await removedNotice(kale).waitFor();
  check("its page then says who removed it, and has Restore in place of every other control", (await removedSays(removedNotice(kale))) === `Removed by Kale, ${today()}. This to-do is hidden from the list and from Today. Nothing was deleted.` && (await controlsOf(kale)) === "button:Restore" && (await factsOf(kale)).startsWith("Status: Open | "), `${await removedNotice(kale).innerText()} / ${await controlsOf(kale)}`);
  await kale.goto(`${priceSignsUrl}/edit`);
  await kale.getByRole("heading", { level: 1 }).waitFor();
  check("the edit form of a removed to-do cannot be opened: its address leads to the to-do's page", kale.url() === priceSignsUrl && (await mainOf(kale).locator("form").count()) === 0, kale.url());
  await removedNotice(kale).getByRole("button", { name: "Restore" }).click();
  check("Restore on its page brings it back as it was", (await eventually(async () => (await removedNotice(kale).count()) === 0)) && (await factsOf(kale)).startsWith("Status: [Open] | Assigned to: Casey | "), await factsOf(kale));

  // ------------------------------------------------------------------
  section("24. A to-do made from a Daily Log note");
  const signNoteDay = dateKey(new Date(seed.at - 2 * DAY_MS));
  await kale.goto(`${BASE_URL}/daily-log/${signNoteDay}`);
  const signNote = (page) => page.getByRole("article", { name: /^Note by Casey/ }).filter({ hasText: "bracket size" });
  await signNote(kale).waitFor();
  const noteActionsOf = async (note) => (await note.locator(".note-actions > *").allInnerTexts()).join("|");
  check("a note has To-do beside Propose (its author also has Edit)", (await noteActionsOf(signNote(kale))) === "Sort|Add comment|Propose|To-do|Add file|Remove", await noteActionsOf(signNote(kale)));
  await signNote(kale).getByRole("link", { name: /^To-do from note by Casey/ }).click();
  await kale.waitForURL(new RegExp(`/todo/new\\?note=${ID}$`));
  await kale.getByRole("heading", { level: 1, name: "New to-do" }).waitFor();
  await newTodo.getByRole("textbox", { name: "Description" }).waitFor();
  const madeFrom = `Note by Casey, ${fullDay(signNoteDay)}`;
  check("To-do opens the form with the note as its source, and with the note's business and its one section as starting values", (await saysOf(newTodo.locator(".todo-source"))) === `Made from: ${madeFrom}` && (await leadsTo(newTodo.locator(".todo-source").getByRole("link"))).startsWith(`/daily-log/${signNoteDay}#note-`) && (await heldByTodoForm(newTodo)) === JSON.stringify({ title: "", dueDate: "", assignedTo: "Unassigned", status: "Open", priority: "Normal", business: "Coffee Shop", section: "5.2 Signage", description: "" }), `${await saysOf(newTodo.locator(".todo-source"))} / ${await heldByTodoForm(newTodo)}`);
  await newTodo.getByLabel("Title", { exact: true }).fill(FROM_SIGN_NOTE);
  await shot(kale, "p4-desktop-34-todo-from-note", { fullPage: true });
  await addTodo.click();
  await kale.waitForURL(new RegExp(`/todo/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: FROM_SIGN_NOTE }).waitFor();
  const fromNoteUrl = kale.url();
  check("the to-do keeps the note it was made from, as a link to the note", (await factsOf(kale)) === `Status: [Open] | Assigned to: Unassigned | Due date: No due date | Priority: Normal | Business: Coffee Shop | Linked section: 5.2 Signage | Made from: ${madeFrom} | Description: Not filled in` && (await leadsTo(kale.locator(".record-facts").getByRole("link", { name: madeFrom }))).startsWith(`/daily-log/${signNoteDay}#note-`), await factsOf(kale));
  await kale.locator(".record-facts").getByRole("link", { name: madeFrom }).click();
  await signNote(kale).waitFor();
  const todoLine = async (note) => plainSpaces((await note.locator(".note-proposal").allInnerTexts()).join(" | "));
  check("the note lists the to-do made from it, with its status, on its Daily Log day", (await todoLine(signNote(kale))) === `Proposal: Bracket size goes on every sign order (waiting for approval) | To-do: ${FROM_SIGN_NOTE} (open)` && (await leadsTo(signNote(kale).getByRole("link", { name: FROM_SIGN_NOTE }))) === new URL(fromNoteUrl).pathname, await todoLine(signNote(kale)));
  await goToSection(kale, "Facility and Buildout", "5.2 Signage");
  check("and in the Discussion of the section the note is filed under", (await todoLine(kale.locator(".discussion-box").getByRole("article", { name: /^Note by Casey/ }))) === `Proposal: Bracket size goes on every sign order (waiting for approval) | To-do: ${FROM_SIGN_NOTE} (open)`, await todoLine(kale.locator(".discussion-box").getByRole("article", { name: /^Note by Casey/ })));
  await kale.getByRole("link", { name: "Bracket size goes on every sign order" }).first().click();
  await kale.getByRole("heading", { level: 1, name: "Bracket size goes on every sign order" }).waitFor();
  check("and on the page of a proposal made from the same note", (await todoLine(kale.getByRole("article", { name: /^Note by Casey/ }))) === `To-do: ${FROM_SIGN_NOTE} (open)`, await todoLine(kale.getByRole("article", { name: /^Note by Casey/ })));
  // From a note that is not sorted yet, on Today: no business, no section to start from.
  await navOf(kale).getByRole("link", { name: "Today", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  const snowNote = (page) => page.getByRole("article", { name: /^Note by Kale/ }).filter({ hasText: "plow driver" });
  check("on Today its author has seven actions under a note", (await noteActionsOf(snowNote(kale))) === "Sort|Add comment|Propose|To-do|Add file|Edit|Remove", await noteActionsOf(snowNote(kale)));
  await snowNote(kale).getByRole("link", { name: /^To-do from note by Kale/ }).click();
  await kale.getByRole("heading", { level: 1, name: "New to-do" }).waitFor();
  await newTodo.getByRole("textbox", { name: "Description" }).waitFor();
  check("a note with no business and no section starts the form with neither", (await heldByTodoForm(newTodo)) === JSON.stringify({ title: "", dueDate: "", assignedTo: "Unassigned", status: "Open", priority: "Normal", business: "None", section: "No section", description: "" }), await heldByTodoForm(newTodo));
  await newTodo.getByLabel("Title", { exact: true }).fill(FROM_SNOW_NOTE);
  await addTodo.click();
  await kale.waitForURL(new RegExp(`/todo/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: FROM_SNOW_NOTE }).waitFor();
  await kale.getByRole("combobox", { name: "Status" }).selectOption({ label: "Done" });
  await eventually(async () => (await historyOf(kale)).endsWith(`Status set by Kale, ${today()}`));
  await navOf(kale).getByRole("link", { name: "Today", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  check("on Today the note lists its to-do too, with the status it has now", (await todoLine(snowNote(kale))) === `To-do: ${FROM_SNOW_NOTE} (done)`, await todoLine(snowNote(kale)));
  for (const address of ["/todo/new?note=no-such-note", "/todo/new?note=00000000-0000-4000-8000-000000000000", "/todo/new?note="]) {
    await kale.goto(`${BASE_URL}${address}`);
    await kale.getByRole("heading", { level: 1, name: "New to-do" }).waitFor();
    check(`an address that names no note says so, and shows no form (${address.replace("/todo/new", "")})`, (await mainOf(kale).locator("form").count()) === 0 && (await saysOf(mainOf(kale).locator(".notice"))) === "The note this to-do was to be made from can no longer be found (it may have been removed). A to-do can still be added from the To-do page.", await mainOf(kale).innerText());
  }

  // ------------------------------------------------------------------
  section("25. The timeline: both views, milestones tied to records");
  await navOf(kale).getByRole("link", { name: "10 Opening Timeline" }).click();
  await kale.getByRole("heading", { level: 1, name: "10 Opening Timeline" }).waitFor();
  check("10 Opening Timeline shows the timeline between Official and Discussion", (await headings(kale)) === "Official|Timeline|Discussion", await headings(kale));
  const timelineBlock = (page) => page.getByRole("region", { name: "Timeline", exact: true });
  const TIED_ELECTRICIAN = "Tied to the to-do Call the electrician about the patio";
  rows = await rowsOf(timelineBlock(kale));
  check("the block lists the first five milestones still to come, overdue first, each with its date, its status as a word and who it is given to", rows.join(" || ") === [`Fire inspection / Overdue, was due ${nearDay(day(-4))} / Not started · Casey`, `Electrician booked / Overdue, was due ${nearDay(day(-3))} / Not started / ${TIED_ELECTRICIAN}`, `Staff hired / ${nearDay(day(8))} · In progress · Casey`, `Soft opening for friends / ${nearDay(day(54))} · Not started`, `First week review / ${nearDay(day(67))} · Not started · Kale`].join(" || "), rows.join(" || "));
  check("it says that there are more, and an Owner gets Open the full list and Add milestone, with no button or box", (await saysOf(timelineBlock(kale).locator(".record-list-note"))) === "These are the first 5. The rest are in the full list." && (await linksOf(timelineBlock(kale).locator(".block-head"))) === "Open the full list|Add milestone" && (await timelineBlock(kale).getByRole("button").count()) + (await timelineBlock(kale).getByRole("combobox").count()) === 0, await linksOf(timelineBlock(kale).locator(".block-head")));
  await shot(kale, "p4-desktop-35-home-section-timeline", { fullPage: true });
  await timelineBlock(kale).getByRole("link", { name: "Open the full list" }).click();
  await kale.getByRole("heading", { level: 1, name: "Timeline", exact: true }).waitFor();
  check("Open the full list leads to the timeline, which names its home section", kale.url() === `${BASE_URL}/timeline` && (await linksOf(kale.getByRole("navigation", { name: "Manual section" }))) === "10 Opening Timeline");
  check("the page counts down to opening day in the same sentence as Today", (await saysOf(kale.locator(".timeline-opening"))) === `60 days until opening (${fullDay(day(60))})`, await saysOf(kale.locator(".timeline-opening")));
  const viewNav = (page) => page.getByRole("navigation", { name: "View of the timeline" });
  check("the two views are plain choices, By week first, and not tabs", plainSpaces(await saysOf(viewNav(kale))).replace(/\s+/g, " ").trim() === "View: By week · Timeline" && (await viewNav(kale).locator("[aria-current]").innerText()) === "By week" && (await kale.getByRole("tab").count()) === 0, await saysOf(viewNav(kale)));
  // The seed's milestones as an Owner reads them By week: one that has a status of its own
  // has it in a box beside the row, a tied one says its record's status in words.
  const M_PERMIT = () => ({ date: day(-20), row: `Building permit signed / ${nearDay(day(-20))} · Kale` });
  const M_FIRE = () => ({ date: day(-4), row: `Fire inspection / Overdue, was due ${nearDay(day(-4))} / Casey` });
  const M_ELECTRICIAN = () => ({ date: day(-3), row: `Electrician booked / Overdue, was due ${nearDay(day(-3))} / Not started / ${TIED_ELECTRICIAN}` });
  const M_STAFF = (next = true) => ({ date: day(8), row: `Staff hired / ${next ? "Next · " : ""}${nearDay(day(8))} · Casey` });
  const M_SOFT = () => ({ date: day(54), row: `Soft opening for friends / ${nearDay(day(54))}` });
  const OPENING = () => ({ date: day(60), row: `Opening day / ${nearDay(day(60))}` });
  const M_REVIEW = () => ({ date: day(67), row: `First week review / ${nearDay(day(67))} · Kale` });
  const M_SNOW = "Snow plan agreed / No date yet · Not started / Tied to the to-do Walk the lot with the plow driver";
  let weeks = weeksFor([M_PERMIT(), M_FIRE(), M_ELECTRICIAN(), M_STAFF(), M_SOFT(), OPENING(), M_REVIEW()], [M_SNOW]);
  check("By week: a plain heading per week from Monday, empty weeks left out, past weeks included, opening day in its week and milestones after it too, no date last", (await weeksOf(kale)) === weeks, `${await weeksOf(kale)} // expected ${weeks}`);
  const milestoneBoxes = async (page) => (await mainOf(page).getByRole("combobox").evaluateAll((boxes) => boxes.map((box) => `${box.getAttribute("aria-label")}: ${box.selectedOptions[0].textContent}`))).join("|");
  check("an Owner has the status of each milestone that has one of its own in a box; a tied milestone has none", (await milestoneBoxes(kale)) === "Status of Building permit signed: Done|Status of Fire inspection: Not started|Status of Staff hired: In progress|Status of Soft opening for friends: Not started|Status of First week review: Not started", await milestoneBoxes(kale));
  const looks = async (page, names) => (await Promise.all(names.map((name) => nameLook(page, name)))).join(" | ");
  check("what is done is gray, what is overdue is not gray and says so in words, and only the next milestone is teal", (await looks(kale, ["Building permit signed", "Fire inspection", "Electrician booked", "Staff hired", "Soft opening for friends", "Snow plan agreed"])) === [GRAY, INK, INK, TEAL, INK, INK].join(" | ") && (await mainOf(kale).locator(".record-flag").allInnerTexts()).join("|") === `Overdue, was due ${nearDay(day(-4))}|Overdue, was due ${nearDay(day(-3))}`, await looks(kale, ["Building permit signed", "Fire inspection", "Electrician booked", "Staff hired", "Soft opening for friends", "Snow plan agreed"]));
  check("a tied milestone names its record, as a link to it", /^\/todo\/[0-9a-f-]{36}$/.test(await leadsTo(mainOf(kale).getByRole("link", { name: "Call the electrician about the patio" }))));
  await shot(kale, "p4-desktop-36-timeline-by-week", { fullPage: true });
  const sentByMilestoneStatus = await sentWhile(kale, () => kale.getByRole("combobox", { name: "Status of Fire inspection" }).selectOption({ label: "Done" }));
  weeks = weeksFor([M_PERMIT(), { date: day(-4), row: `Fire inspection / ${nearDay(day(-4))} · Casey` }, M_ELECTRICIAN(), M_STAFF(), M_SOFT(), OPENING(), M_REVIEW()], [M_SNOW]);
  check("choosing Done in a milestone's row saves it: it is no longer overdue, and turns gray", sentByMilestoneStatus === 1 && (await eventually(async () => (await weeksOf(kale)) === weeks)) && (await nameLook(kale, "Fire inspection")) === GRAY, `${sentByMilestoneStatus} sent / ${await weeksOf(kale)}`);

  // The other view: one line down the page.
  await viewNav(kale).getByRole("link", { name: "Timeline", exact: true }).click();
  await kale.waitForURL(`${BASE_URL}/timeline?view=line`);
  check("the timeline says in plain words where a tied milestone's date and status come from", plainSpaces(await kale.locator(".page-head .meta").innerText()) === TIMELINE_SAYS, await kale.locator(".page-head .meta").innerText());
  const LINE_STAFF = () => `Staff hired / Next · ${nearDay(day(8))} · In progress · Casey`;
  const LINE_SOFT = () => `Soft opening for friends / ${nearDay(day(54))} · Not started`;
  const LINE_OPENING = () => `Opening day / ${nearDay(day(60))}`;
  const LINE_REVIEW = () => `First week review / ${nearDay(day(67))} · Not started · Kale`;
  const LINE_TODAY = () => `Today / ${nearDay(dateKey(new Date()))}`;
  let line = [`Electrician booked / Overdue, was due ${nearDay(day(-3))} / Not started / ${TIED_ELECTRICIAN}`, LINE_TODAY(), LINE_STAFF(), LINE_SOFT(), LINE_OPENING(), LINE_REVIEW()].join(" || ");
  check("Timeline: one line from the earliest overdue milestone down past opening day, with Today and Opening day named at their dates", (await eventually(async () => (await lineOf(kale)) === line)) && (await viewNav(kale).locator("[aria-current]").innerText()) === "Timeline", `${await lineOf(kale)} // expected ${line}`);
  const lineLook = await kale.locator("ol.timeline-line").evaluate((list) => `${getComputedStyle(list).borderLeftColor} ${getComputedStyle(list).borderLeftStyle} / ${list.querySelectorAll("li.milestone-next").length} next / ${document.querySelectorAll("main svg, main canvas, main img").length} drawings`);
  check("the line is one light gray rule with a small mark per milestone: no bars, no chart, and one teal mark", lineLook === "rgb(201, 201, 201) solid / 1 next / 0 drawings" && (await nameLook(kale, "Staff hired")) === TEAL && (await nameLook(kale, "Electrician booked")) === INK, lineLook);
  check("milestones that are done and stand before the line are counted, with a way to see them, and those with no date follow the line", plainSpaces(await saysOf(mainOf(kale).locator(".record-list-note"))) === "2 earlier milestones are not on this line. They are in By week." && (await rowsOf(kale.getByRole("region", { name: "No date yet" }))).join(" || ") === M_SNOW && (await mainOf(kale).getByRole("combobox").count()) === 0, await saysOf(mainOf(kale).locator(".record-list-note")));
  await shot(kale, "p4-desktop-37-timeline-line", { fullPage: true });

  // A new milestone, tied to a quote: it takes the quote's work date and status.
  await kale.getByRole("link", { name: "Add milestone" }).click();
  await kale.getByRole("heading", { level: 1, name: "New milestone" }).waitFor();
  const newMilestone = kale.getByRole("form", { name: "New milestone" });
  const addMilestone = newMilestone.getByRole("button", { name: "Add milestone" });
  const tiedBox = newMilestone.getByLabel("Tied to");
  check("the form starts tied to nothing, with a date box and the three statuses of its own", (await heldByMilestoneForm(newMilestone)) === JSON.stringify({ name: "", tiedTo: NOT_TIED, targetDate: "", status: "Not started", assignedTo: "Unassigned" }) && (await newMilestone.getByRole("group", { name: "Status" }).locator("label").allInnerTexts()).join("|") === "Not started|In progress|Done" && (await saysOf(newMilestone.locator(".hint").filter({ hasText: "tied" }))) === TIED_HINT, await heldByMilestoneForm(newMilestone));
  const tieGroups = await tiedBox.evaluate((box) => [...box.querySelectorAll("optgroup")].map((group) => `${group.label} (${group.querySelectorAll("option").length})`).join("|"));
  const tieOptions = await optionsOf(tiedBox);
  check("Tied to offers the to-dos that are not done, the order deadlines that are not confirmed and the quotes that are not declined, each under its heading", /^To-dos \(\d+\)\|Order deadlines \(\d+\)\|Quotes \(\d+\)$/.test(tieGroups) && tieOptions.startsWith(`${NOT_TIED}|`) && tieOptions.includes(`|${BRACKETS_NOW}|`) && tieOptions.includes(`|${CUPS_ORDER}|`) && tieOptions.includes(`|${WIRING_QUOTE}|`) && !tieOptions.includes("Send the menu to the printer") && !tieOptions.includes("Opening banner"), `${tieGroups} / ${tieOptions}`);
  await addMilestone.click();
  check("a milestone needs a name", await eventually(async () => (await alertText(newMilestone)) === fillIn("Name")), await alertText(newMilestone));
  await newMilestone.getByLabel("Name", { exact: true }).fill("  Wiring   finished ");
  await eventually(() => addMilestone.isEnabled());
  await addMilestone.click();
  check("tied to nothing, it needs a date of its own", await eventually(async () => (await alertText(newMilestone)) === 'Choose a date for "Target date".'), await alertText(newMilestone));
  await tiedBox.selectOption({ label: WIRING_QUOTE });
  check("once it is tied to a record the form offers neither a date nor a status, and says where they will come from", (await heldByMilestoneForm(newMilestone)) === JSON.stringify({ name: "  Wiring   finished ", tiedTo: WIRING_QUOTE, targetDate: null, status: null, assignedTo: "Unassigned" }) && (await saysOf(newMilestone.locator(".milestone-tied-note"))) === "The date and status will come from what is chosen above. Change them there.", `${await heldByMilestoneForm(newMilestone)} / ${await saysOf(newMilestone.locator(".milestone-tied-note"))}`);
  await eventually(() => addMilestone.isEnabled());
  await shot(kale, "p4-desktop-38-new-milestone-tied", { fullPage: true });
  await addMilestone.click();
  await kale.waitForURL(new RegExp(`/timeline/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: "Wiring finished", exact: true }).waitFor();
  const wiringMilestoneUrl = kale.url();
  const TIE_WIRING = 'The date and status come from the quote "Patio wiring" (Sam Ortega, Northside Electric). Change them there.';
  check("its page shows the quote's work date and the quote's status, says where they come from, and links to the quote", (await factsOf(kale)) === `Target date: ${fullDay(day(25))} | Status: Approved | Tied to: ${WIRING_QUOTE} / ${TIE_WIRING} | Assigned to: Unassigned` && (await leadsTo(kale.locator(".record-facts").getByRole("link", { name: WIRING_QUOTE }))) === new URL(wiringUrl).pathname, await factsOf(kale));
  check("a tied milestone has no status box: its only controls are Edit and Remove", (await controlsOf(kale)) === "button:Remove" && (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove" && (await historyOf(kale)) === `Added by Kale, ${today()}`, `${await controlsOf(kale)} / ${await historyOf(kale)}`);
  await shot(kale, "p4-desktop-39-milestone-tied-to-a-quote", { fullPage: true });
  await kale.locator(".record-facts").getByRole("link", { name: WIRING_QUOTE }).click();
  await kale.getByRole("heading", { level: 1, name: "Patio wiring" }).waitFor();
  const onTimeline = (page) => page.locator(".record-facts > div").filter({ hasText: "On the timeline" });
  check("the quote's page names the milestone that is tied to it, as a link to the milestone", (await saysOf(onTimeline(kale).locator("dd"))) === "Wiring finished" && (await leadsTo(onTimeline(kale).getByRole("link"))) === new URL(wiringMilestoneUrl).pathname, await saysOf(onTimeline(kale)));
  /** The heading of the week a milestone stands under in By week. */
  const weekHolding = async (page, name) => {
    await page.goto(`${BASE_URL}/timeline`);
    await page.getByRole("heading", { level: 1, name: "Timeline", exact: true }).waitFor();
    return saysOf(page.locator("section.timeline-week").filter({ has: page.locator(".title", { hasText: name }) }).getByRole("heading", { level: 2 }));
  };
  const milestoneRow = async (page, name) => (await rowsOf(mainOf(page))).find((row) => row.startsWith(`${name} / `)) ?? "missing";
  const weekBefore = await weekHolding(kale, "Wiring finished");
  check("on the timeline it stands in the week of the quote's work date", weekBefore === `Week of ${nearDay(mondayKey(day(25)))}` && (await milestoneRow(kale, "Wiring finished")) === `Wiring finished / ${nearDay(day(25))} · Approved / Tied to the quote ${WIRING_QUOTE}`, `${weekBefore} / ${await milestoneRow(kale, "Wiring finished")}`);
  // The acceptance check: changing the quote's work date moves the milestone tied to it.
  await kale.goto(`${wiringUrl}/edit`);
  await kale.getByRole("heading", { level: 1, name: "Edit quote" }).waitFor();
  await editQuote.getByRole("textbox", { name: "Notes" }).waitFor();
  await editQuote.getByLabel("Work date").fill(day(11));
  await saveQuote.click();
  await kale.waitForURL(wiringUrl);
  const weekAfter = await weekHolding(kale, "Wiring finished");
  check("changing the quote's work date moves the milestone tied to it: it now stands in the week of the new date", weekAfter === `Week of ${nearDay(mondayKey(day(11)))}` && weekAfter !== weekBefore && (await milestoneRow(kale, "Wiring finished")) === `Wiring finished / ${nearDay(day(11))} · Approved / Tied to the quote ${WIRING_QUOTE}`, `${weekBefore} -> ${weekAfter} / ${await milestoneRow(kale, "Wiring finished")}`);
  await kale.goto(`${BASE_URL}/timeline?view=line`);
  await kale.locator("ol.timeline-line").waitFor();
  check("on the line it has moved too, between the milestones of the days around it", (await lineOf(kale)).includes(`${LINE_STAFF()} || Wiring finished / ${nearDay(day(11))} · Approved / Tied to the quote ${WIRING_QUOTE} || ${LINE_SOFT()}`), await lineOf(kale));
  await kale.goto(wiringMilestoneUrl);
  await kale.getByRole("heading", { level: 1, name: "Wiring finished", exact: true }).waitFor();
  check("and the milestone's own page shows the new date, though nobody changed the milestone", (await factsOf(kale)).startsWith(`Target date: ${fullDay(day(11))} | Status: Approved | `) && (await historyOf(kale)) === `Added by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  await navOf(kale).getByRole("link", { name: "Today", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  const comingUp = (page) => page.getByRole("list", { name: "Coming up" });
  check("Today lists it under Coming up at the new date, as a milestone", (await rowsOf(comingUp(kale))).includes(`Wiring finished / Milestone · ${nearDay(day(11))}`), (await rowsOf(comingUp(kale))).join(" || "));
  // A work date that has passed: a quote's milestone is then past, never overdue.
  await kale.goto(`${wiringUrl}/edit`);
  await editQuote.getByRole("textbox", { name: "Notes" }).waitFor();
  await editQuote.getByLabel("Work date").fill(day(-2));
  await saveQuote.click();
  await kale.waitForURL(wiringUrl);
  check("once the quote's work date has passed its milestone is gray and is not called overdue", (await weekHolding(kale, "Wiring finished")) === `Week of ${nearDay(mondayKey(day(-2)))}${mondayKey(day(-2)) === mondayKey(dateKey(new Date())) ? " (this week)" : ""}` && (await milestoneRow(kale, "Wiring finished")) === `Wiring finished / ${nearDay(day(-2))} · Approved / Tied to the quote ${WIRING_QUOTE}` && (await nameLook(kale, "Wiring finished")) === GRAY, `${await milestoneRow(kale, "Wiring finished")} / ${await nameLook(kale, "Wiring finished")}`);

  // Tied to an order deadline, then untied again.
  await kale.getByRole("link", { name: "Add milestone" }).click();
  await kale.getByRole("heading", { level: 1, name: "New milestone" }).waitFor();
  await newMilestone.getByLabel("Name", { exact: true }).fill("Cups ordered");
  await tiedBox.selectOption({ label: CUPS_ORDER });
  await newMilestone.getByLabel("Assigned to").selectOption({ label: "Casey" });
  await addMilestone.click();
  await kale.waitForURL(new RegExp(`/timeline/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: "Cups ordered", exact: true }).waitFor();
  const cupsMilestoneUrl = kale.url();
  check("tied to an order deadline it shows the order-by date and the order's status", (await factsOf(kale)) === `Target date: ${fullDay(day(3))} | Status: Not started | Tied to: ${CUPS_ORDER} / The date and status come from the order deadline "Paper cups, first order" (Lena Brandt, Brandt Paper Goods). Change them there. | Assigned to: Casey`, await factsOf(kale));
  await kale.locator(".record-facts").getByRole("link", { name: CUPS_ORDER }).click();
  await kale.getByRole("heading", { level: 1, name: "Paper cups, first order" }).waitFor();
  check("the order deadline's page names the milestone tied to it", (await saysOf(onTimeline(kale).locator("dd"))) === "Cups ordered");
  await navOf(kale).getByRole("link", { name: "Today", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  rows = await rowsOf(comingUp(kale));
  check("on Today a milestone tied to an order deadline that is in the list is not shown twice: the order's row names it", rows.includes(`Paper cups, first order / Order by ${nearDay(day(3))} · Lena Brandt, Brandt Paper Goods (milestone: Cups ordered)`) && !rows.some((row) => row.startsWith("Cups ordered")) && !rows.some((row) => row.startsWith("Wiring finished")), rows.join(" || "));
  await kale.goto(`${cupsMilestoneUrl}/edit`);
  await kale.getByRole("heading", { level: 1, name: "Edit milestone" }).waitFor();
  const editMilestone = kale.getByRole("form", { name: "Edit milestone" });
  const saveMilestone = editMilestone.getByRole("button", { name: "Save changes" });
  check("the edit form of a tied milestone shows its record as chosen and says where the date and status come from, with neither box", (await heldByMilestoneForm(editMilestone)) === JSON.stringify({ name: "Cups ordered", tiedTo: CUPS_ORDER, targetDate: null, status: null, assignedTo: "Casey" }) && (await saysOf(editMilestone.locator(".milestone-tied-note"))) === 'The date and status come from the order deadline "Paper cups, first order" (Lena Brandt, Brandt Paper Goods). Change them there.', `${await heldByMilestoneForm(editMilestone)} / ${await saysOf(editMilestone.locator(".milestone-tied-note"))}`);
  await editMilestone.getByLabel("Tied to").selectOption({ label: NOT_TIED });
  check("untying asks for a date and a status again, starting from the record's", (await heldByMilestoneForm(editMilestone)) === JSON.stringify({ name: "Cups ordered", tiedTo: NOT_TIED, targetDate: day(3), status: "Not started", assignedTo: "Casey" }) && (await editMilestone.locator(".milestone-tied-note").count()) === 0, await heldByMilestoneForm(editMilestone));
  await shot(kale, "p4-desktop-40-milestone-untied", { fullPage: true });
  await saveMilestone.click();
  await kale.waitForURL(cupsMilestoneUrl);
  check("untied, it has a date and a status of its own, with the status in a box", (await eventually(async () => (await factsOf(kale)) === `Target date: ${fullDay(day(3))} | Status: [Not started] | Tied to: Nothing | Assigned to: Casey`)) && (await controlsOf(kale)) === "select:Status|button:Remove" && (await historyOf(kale)) === `Added by Kale, ${today()} · Last changed by Kale, ${today()} | Status set by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  // Tied again, to a to-do this time, and with a new name.
  await editLink(kale).click();
  await kale.getByRole("heading", { level: 1, name: "Edit milestone" }).waitFor();
  await editMilestone.getByLabel("Tied to").selectOption({ label: "Book the opening band" });
  await editMilestone.getByLabel("Name", { exact: true }).fill("Band booked");
  await saveMilestone.click();
  await kale.waitForURL(cupsMilestoneUrl);
  check("tying an existing milestone to a to-do gives it the to-do's due date and status, in a milestone's words", (await eventually(async () => (await factsOf(kale)) === `Target date: ${fullDay(day(10))} | Status: Not started | Tied to: Book the opening band / The date and status come from the to-do "Book the opening band". Change them there. | Assigned to: Casey`)) && (await kale.getByRole("heading", { level: 1 }).innerText()) === "Band booked" && (await controlsOf(kale)) === "button:Remove", await factsOf(kale));

  // A to-do that is ticked done marks the milestone tied to it done.
  await kale.goto(`${BASE_URL}/todo`);
  await kale.getByRole("checkbox", { name: "Done: Call the electrician about the patio" }).click();
  await eventually(async () => (await kale.getByRole("checkbox", { name: "Done: Call the electrician about the patio" }).count()) === 0);
  await kale.goto(`${BASE_URL}/timeline`);
  await kale.getByRole("heading", { level: 1, name: "Timeline", exact: true }).waitFor();
  check("ticking a to-do done turns the milestone tied to it done: gray, and no longer overdue", (await milestoneRow(kale, "Electrician booked")) === `Electrician booked / ${nearDay(day(-3))} · Done / ${TIED_ELECTRICIAN}` && (await nameLook(kale, "Electrician booked")) === GRAY && (await mainOf(kale).locator(".record-flag").count()) === 0, `${await milestoneRow(kale, "Electrician booked")} / ${await nameLook(kale, "Electrician booked")}`);
  await kale.goto(`${BASE_URL}/timeline?view=line`);
  await kale.locator("ol.timeline-line").waitFor();
  line = [LINE_TODAY(), LINE_STAFF(), `Band booked / ${nearDay(day(10))} · Not started · Casey / Tied to the to-do Book the opening band`, LINE_SOFT(), LINE_OPENING(), LINE_REVIEW()].join(" || ");
  check("with nothing overdue the line starts at today, and says how many milestones are behind it", (await lineOf(kale)) === line && plainSpaces(await saysOf(mainOf(kale).locator(".record-list-note"))) === "4 earlier milestones are not on this line. They are in By week.", `${await lineOf(kale)} / ${await saysOf(mainOf(kale).locator(".record-list-note"))}`);

  // Removing and restoring a milestone.
  await kale.getByRole("link", { name: "First week review" }).click();
  await kale.getByRole("heading", { level: 1, name: "First week review" }).waitFor();
  check("a milestone tied to nothing shows its own date and its status in a box", (await factsOf(kale)) === `Target date: ${fullDay(day(67))} | Status: [Not started] | Tied to: Nothing | Assigned to: Kale` && (await historyOf(kale)) === `Added by Kale, ${addedOn(25)}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  await mainOf(kale).getByRole("button", { name: "Remove", exact: true }).click();
  check("removing a milestone asks first, in place", (await kale.getByRole("group", { name: "Remove" }).locator("p").first().innerText()) === REMOVE_MILESTONE && (await kale.getByRole("group", { name: "Remove" }).getByRole("button").allInnerTexts()).join("|") === "Remove milestone|Keep it" && (await kale.getByRole("dialog").count()) === 0, await kale.getByRole("group", { name: "Remove" }).locator("p").first().innerText());
  await kale.getByRole("button", { name: "Remove milestone" }).click();
  await removedNotice(kale).waitFor();
  check("its page then says who removed it, with Restore only", (await removedSays(removedNotice(kale))) === `Removed by Kale, ${today()}. This milestone is hidden from the timeline and from Today. Nothing was deleted.` && (await controlsOf(kale)) === "button:Restore", `${await removedNotice(kale).innerText()} / ${await controlsOf(kale)}`);
  await kale.getByRole("navigation", { name: "Back" }).getByRole("link", { name: "Timeline" }).click();
  await kale.getByRole("heading", { level: 1, name: "Timeline", exact: true }).waitFor();
  await fold(kale, "Removed").locator("summary").click();
  check("it has left the timeline and is under Removed (2), the latest removal first", (await mainOf(kale).locator("section.timeline-week").getByRole("link", { name: "First week review" }).count()) === 0 && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (2)" && (await namesOf(fold(kale, "Removed"))) === "First week review|Tent sale weekend" && (await fold(kale, "Removed").locator("p").first().innerText()) === REMOVED_NOTE("milestones"), await namesOf(fold(kale, "Removed")));
  await fold(kale, "Removed").getByRole("button", { name: "Restore First week review" }).click();
  check("Restore puts it back at its date", (await eventually(async () => (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)")) && (await milestoneRow(kale, "First week review")) === M_REVIEW().row, await milestoneRow(kale, "First week review"));

  // ------------------------------------------------------------------
  section("26. Today: to-dos by person, the tick in one press, what is coming up, the lists");
  await navOf(kale).getByRole("link", { name: "Today", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  const todayHeads = async (page) => (await headings(page)).replace(/ \(\d+\)/g, "");
  check("To-dos and Coming up stand directly under the countdown, above Awaiting approval", (await todayHeads(kale)) === "To-dos|Coming up|Awaiting approval|Decided by one person|Unsorted notes|Stale sections" && (await mainOf(kale).locator(".today-opening + section h2").innerText()).startsWith("To-dos"), await headings(kale));
  check("the countdown is the sentence the timeline page shows", (await saysOf(mainOf(kale).locator(".today-opening"))).startsWith(`60 days until opening (${fullDay(day(60))})`), await saysOf(mainOf(kale).locator(".today-opening")));
  const todayTodos = (page) => page.getByRole("region", { name: /^To-dos \(\d+\)$/ });
  const todayGroups = async (page) => {
    const groups = todayTodos(page).getByRole("group");
    const read = [];
    for (let at = 0; at < (await groups.count()); at += 1) {
      read.push(`${await groups.nth(at).getByRole("heading", { level: 3 }).innerText()}: ${(await rowsOf(groups.nth(at))).join(" || ")}`);
    }
    return read.join(" ## ");
  };
  const T_PRICE_SIGNS = () => `${PRICE_SIGNS} / Overdue, was due ${nearDay(day(-1))} / High priority · Garden Center · 5.2 Signage`;
  let groups = [`Casey: ${T_PRICE_SIGNS()} || Confirm the espresso machine delivery / Due today · High priority`, "Kale: Hang the hours sign / Due today", `Unassigned: ${T_LICENSE()}`].join(" ## ");
  check("To-dos: what is not done and due today or earlier, overdue first and named so, in one group per person, then Unassigned", (await todayGroups(kale)) === groups && (await todayTodos(kale).getByRole("heading", { level: 2 }).innerText()) === "To-dos (4)", `${await todayGroups(kale)} // expected ${groups}`);
  check("a to-do with no due date, one due later and one that is done are not on Today", !(await todayGroups(kale)).includes("Buy stamps") && !(await todayGroups(kale)).includes("Water the display plants") && !(await todayGroups(kale)).includes("Call the electrician"));
  check("the block's head links to To-do and has Add to-do", (await linksOf(todayTodos(kale).locator(".block-head"))) === "To-do|Add to-do" && (await leadsTo(todayTodos(kale).getByRole("link", { name: "To-do", exact: true }))) === "/todo" && (await leadsTo(todayTodos(kale).getByRole("link", { name: "Add to-do" }))) === "/todo?new=1&due=today");
  rows = await rowsOf(comingUp(kale));
  const C_BEANS = () => `Coffee beans for opening week / Overdue, was due ${nearDay(day(-8))} / Order by ${nearDay(day(-8))} · Red River Roasters`;
  const C_SIGN_NORTHSIDE = () => `Lighted Sign for the Coffee Window / No longer valid, was valid until ${nearDay(day(-1))} / Quote valid until ${nearDay(day(-1))} · Sam Ortega, Northside Electric`;
  const C_CUPS = () => `Paper cups, first order / Order by ${nearDay(day(3))} · Lena Brandt, Brandt Paper Goods`;
  const C_POTS = () => `Clay pots for the patio / Order by ${nearDay(day(6))} · Old Mill Pottery (removed)`;
  const C_STAFF = () => `Staff hired / Milestone · ${nearDay(day(8))}`;
  const C_SIGN_PRAIRIE = () => `Lighted sign for the coffee window / Quote valid until ${nearDay(day(9))} · ${PRAIRIE}`;
  const C_BAND = () => `Band booked / Milestone · ${nearDay(day(10))}`;
  const C_ANNUALS = () => `${ANNUALS_NOW} / Order by ${nearDay(day(12))} · Valley Greenhouse Supply`;
  const coming = [C_BEANS(), C_SIGN_NORTHSIDE(), C_CUPS(), C_POTS(), C_STAFF(), C_SIGN_PRAIRIE(), C_BAND(), C_ANNUALS()];
  check("Coming up: one list in date order of what is overdue and the next 14 days, each row saying its kind in words: order deadlines that are not started, quotes to follow up, milestones that are not done", rows.join(" || ") === coming.join(" || ") && (await saysOf(kale.getByRole("region", { name: /^Coming up/ }).locator(".list-note"))) === "What is overdue, and the next 14 days.", `${rows.join(" || ")} // expected ${coming.join(" || ")}`);
  check("an order deadline that was submitted, a quote that was approved, a milestone that is done and one dated later than 14 days are not there", !rows.some((row) => /^(Seed potatoes|Hanging baskets|Patio wiring|Fire inspection|Electrician booked|Soft opening)/.test(row)));
  const comingBlock = kale.getByRole("region", { name: /^Coming up/ });
  check("each row leads to its record, and the block's head links to the lists it shows", /^\/orders\//.test(await leadsTo(comingUp(kale).getByRole("link", { name: "Coffee beans for opening week" }))) && /^\/quotes\//.test(await leadsTo(comingUp(kale).getByRole("link", { name: "Lighted sign for the coffee window", exact: true }))) && /^\/timeline\/[0-9a-f-]{36}$/.test(await leadsTo(comingUp(kale).getByRole("link", { name: "Staff hired" }))) && (await linksOf(comingBlock.locator(".block-head"))) === "Order deadlines|Quotes|Timeline", await linksOf(comingBlock.locator(".block-head")));
  const footLinks = await kale.getByRole("navigation", { name: "Lists" }).getByRole("link").evaluateAll((links) => links.map((link) => `${link.textContent} ${link.getAttribute("href")}`).join("|"));
  check("one plain line at the foot links to all five lists, in place of the sentence about phase 4", plainSpaces(await kale.getByRole("navigation", { name: "Lists" }).innerText()).replace(/\s+/g, " ").trim() === "Lists: Order deadlines · Quotes · Payments · Vendors · Timeline" && footLinks === "Order deadlines /orders|Quotes /quotes|Payments /payments|Vendors /vendors|Timeline /timeline" && !(await mainOf(kale).innerText()).includes("phase 4"), footLinks);
  await shot(kale, "p4-desktop-41-today", { fullPage: true });
  // One press on the checkbox marks a to-do done, right there.
  const sentByTodayTick = await sentWhile(kale, () => kale.getByRole("checkbox", { name: "Done: Hang the hours sign" }).click());
  groups = [`Casey: ${T_PRICE_SIGNS()} || Confirm the espresso machine delivery / Due today · High priority`, `Unassigned: ${T_LICENSE()}`].join(" ## ");
  check("an Owner ticks a to-do done on Today with one press: it leaves the block, and a person with nothing left has no group", sentByTodayTick === 1 && (await eventually(async () => (await todayGroups(kale)) === groups)) && (await todayTodos(kale).getByRole("heading", { level: 2 }).innerText()) === "To-dos (3)", `${sentByTodayTick} sent / ${await todayGroups(kale)}`);
  await todayTodos(kale).getByRole("link", { name: "Add to-do" }).click();
  await kale.waitForURL(`${BASE_URL}/todo?new=1&due=today`);
  await quickTitle.waitFor();
  await eventually(() => quickTitle.evaluate((box) => box === document.activeElement));
  await kale.keyboard.type("Sweep the entry");
  await quickSave.click();
  await eventually(async () => (await namesOf(todoList(kale))).includes("Sweep the entry"));
  check("after a save from Today's Add to-do the Due box is at today again, for the next one", (await quickDue.inputValue()) === dateKey(new Date()) && (await quickTitle.inputValue()) === "");
  await navOf(kale).getByRole("link", { name: "Today", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  check("what is added from Today's Add to-do shows on Today", (await todayGroups(kale)).endsWith(`Unassigned: ${T_LICENSE()} || Sweep the entry / Due today`) && (await todayTodos(kale).getByRole("heading", { level: 2 }).innerText()) === "To-dos (4)", await todayGroups(kale));
  // (What an Advisor's Today is compared with, further down.)
  const todayNow = await todayGroups(kale);

  // ------------------------------------------------------------------
  section("27. Linked records on a section's page, and search");
  await goToSection(kale, "Facility and Buildout", "5.2 Signage");
  check("a section that has records linked to it shows them between Official and Discussion", (await headings(kale)) === "Official|Linked records|Discussion", await headings(kale));
  const linked = (page) => page.getByRole("region", { name: "Linked records" });
  rows = await rowsOf(linked(kale).getByRole("list", { name: "Linked to-dos" }));
  check("its to-dos that are not done, by due date, without repeating the section", (await linked(kale).getByRole("heading", { level: 3 }).allInnerTexts()).join("|") === "To-dos (3)|Quotes (2)" && rows.join(" || ") === [`${PRICE_SIGNS} / Overdue, was due ${nearDay(day(-1))} / Casey · High priority · Garden Center`, `${BRACKETS_NOW} / Due ${nearDay(day(1))} · Casey · In progress · Coffee Shop`, `${FROM_SIGN_NOTE} / Coffee Shop`].join(" || "), `${(await linked(kale).getByRole("heading", { level: 3 }).allInnerTexts()).join("|")} / ${rows.join(" || ")}`);
  rows = await rowsOf(linked(kale).getByRole("list", { name: "Linked quotes" }));
  check("and its quotes, each with its status as a word", rows.join(" || ") === [`${NEON_PROJECT} / Red Valley Neon · $1,975.50 · Received · Coffee Shop / Date received ${nearDay(day(-1))} · Valid until ${nearDay(day(30))}`, `Lighted sign for the coffee window / ${PRAIRIE} · $1,800.00 · Received · Coffee Shop / Date received ${nearDay(day(-11))} · Valid until ${nearDay(day(9))}`].join(" || "), rows.join(" || "));
  check("the block is drawn like neither Official nor Discussion; an Owner can tick a to-do there, and nothing in it is a button", (await linked(kale).locator(".official-box, .discussion-box").count()) === 0 && (await linked(kale).getByRole("button").count()) + (await linked(kale).getByRole("combobox").count()) === 0 && (await linked(kale).getByRole("checkbox", { name: /^Done: / }).count()) === 3 && (await kale.getByRole("button", { name: "Edit official" }).count()) === 1);
  await shot(kale, "p4-desktop-42-linked-records", { fullPage: true });
  await goToSection(kale, "Facility and Buildout", "5.1 Construction");
  check("a to-do that is done is no longer listed: 5.1 shows its quote only", (await linked(kale).getByRole("heading", { level: 3 }).allInnerTexts()).join("|") === "Quotes (1)" && (await namesOf(linked(kale))) === "Patio wiring", `${(await linked(kale).getByRole("heading", { level: 3 }).allInnerTexts()).join("|")} / ${await namesOf(linked(kale))}`);
  await goToSection(kale, "People", "2.1 Wages");
  check("a section with nothing linked to it shows no such block", (await headings(kale)) === "Official|Discussion", await headings(kale));

  const searchFor = async (page, words, more = "") => {
    await page.goto(`${BASE_URL}/search?q=${encodeURIComponent(words)}${more}`);
    await page.getByRole("heading", { level: 1, name: "Search" }).waitFor();
  };
  await searchFor(kale, "bracket");
  check("search finds to-dos by their title and by their description, with a piece of the description", (await hitsOf(kale, "To-dos")) === `${FROM_SIGN_NOTE}|${BRACKETS_NOW}` && (await saysOf(kale.getByRole("region", { name: "To-dos", exact: true }).locator("li").filter({ hasText: BRACKETS_NOW }).locator(".excerpt"))).includes("Two brackets, black."), await hitsOf(kale, "To-dos"));
  check("a hit says what it is in a line of facts, and leads to the record", plainSpaces(await saysOf(kale.getByRole("region", { name: "To-dos", exact: true }).locator("li").filter({ hasText: BRACKETS_NOW }).locator("p.muted"))) === `In progress · Due ${fullDay(day(1))} · Coffee Shop · Added by Casey, ${addedOn(2)}` && (await leadsTo(kale.getByRole("region", { name: "To-dos", exact: true }).getByRole("link", { name: BRACKETS_NOW }))) === new URL(bracketsUrl).pathname, await saysOf(kale.getByRole("region", { name: "To-dos", exact: true }).locator("li").filter({ hasText: BRACKETS_NOW }).locator("p.muted")));
  await searchFor(kale, "northside");
  check("a vendor's name finds the vendor, and its quotes, payments and order deadlines", (await hitsOf(kale, "Vendors")) === "Sam Ortega, Northside Electric" && (await hitsOf(kale, "Quotes")).split("|").sort().join("|") === "Lighted Sign for the Coffee Window|Patio wiring" && (await hitsOf(kale, "Payments")).split("|").every((name) => name.endsWith("to Sam Ortega, Northside Electric")) && (await hitsOf(kale, "Payments")).split("|").length === 3 && (await hitsOf(kale, "Order deadlines")) === "Patio string lights", `${await hitsOf(kale, "Vendors")} / ${await hitsOf(kale, "Quotes")} / ${await hitsOf(kale, "Payments")} / ${await hitsOf(kale, "Order deadlines")}`);
  check("each of those leads to its record", /^\/vendors\//.test(await leadsTo(kale.getByRole("region", { name: "Vendors", exact: true }).locator("ul.results a").first())) && /^\/quotes\//.test(await leadsTo(kale.getByRole("region", { name: "Quotes", exact: true }).locator("ul.results a").first())) && /^\/payments\//.test(await leadsTo(kale.getByRole("region", { name: "Payments", exact: true }).locator("ul.results a").first())) && /^\/orders\//.test(await leadsTo(kale.getByRole("region", { name: "Order deadlines", exact: true }).locator("ul.results a").first())));
  await shot(kale, "p4-desktop-43-search-records", { fullPage: true });
  await searchFor(kale, "permit");
  check("search finds a payment by who was paid and a milestone by its name", (await hitsOf(kale, "Payments")) === "$85.50 to City permit office" && (await hitsOf(kale, "Milestones")) === "Building permit signed", `${await hitsOf(kale, "Payments")} / ${await hitsOf(kale, "Milestones")}`);
  const milestoneHit = kale.getByRole("region", { name: "Milestones", exact: true }).getByRole("link", { name: "Building permit signed" });
  check("a milestone leads to its place on the timeline", /^\/timeline#milestone-[0-9a-f-]{36}$/.test(await leadsTo(milestoneHit)));
  await milestoneHit.click();
  await kale.getByRole("heading", { level: 1, name: "Timeline", exact: true }).waitFor();
  check("where its row carries that mark", (await kale.locator(new URL(kale.url()).hash).locator(".title").innerText()) === "Building permit signed", kale.url());
  await searchFor(kale, "permit", "&business=coffee_shop");
  check("a kind of record that has no business is left out while the Business filter is in use", (await hitsOf(kale, "Milestones")) === "no group" && (await hitsOf(kale, "Payments")) === "$85.50 to City permit office", `${await hitsOf(kale, "Milestones")} / ${await hitsOf(kale, "Payments")}`);
  await searchFor(kale, "tent sale");
  check("a removed record is not found", (await hitsOf(kale, "Milestones")) === "no group" && (await kale.getByRole("status").innerText()).startsWith("Nothing found"), await kale.getByRole("status").innerText());
  await searchFor(kale, "4,200.50");
  check("amounts are not searched", (await hitsOf(kale, "Quotes")) === "no group" && (await kale.getByRole("status").innerText()).startsWith("Nothing found"), await kale.getByRole("status").innerText());
  check("the search page promises nothing for later: its box and its foot say what is searched", (await kale.getByRole("searchbox", { name: "Search for" }).getAttribute("placeholder")) === "Search the manual, notes and records" && (await mainOf(kale).locator("p.muted.small").last().innerText()) === "Search covers section names, official text, proposals, notes and comments, and the records: to-dos, quotes, vendors, payments, order deadlines, the milestones of the timeline and the names of documents. Amounts are not searched, and neither is what is inside a file.", await mainOf(kale).locator("p.muted.small").last().innerText());

  // ------------------------------------------------------------------
  section("28. An Advisor reads to-dos, the timeline and Today, and changes nothing");
  await navOf(karen).getByRole("link", { name: "Today", exact: true }).click();
  await karen.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  check("an Advisor sees Today's to-dos and what is coming up, with no checkbox and no Add to-do", (await todayGroups(karen)) === todayNow && todayNow.startsWith("Casey: ") && (await rowsOf(comingUp(karen))).join(" || ") === coming.join(" || ") && (await linksOf(todayTodos(karen).locator(".block-head"))) === "To-do" && (await mainOf(karen).getByRole("checkbox", { name: /^Done: / }).count()) === 0 && (await ownerControls(karen)) === 0, `${await todayGroups(karen)} / ${await linksOf(todayTodos(karen).locator(".block-head"))}`);
  check("a note on her Today lists its to-do, and has no To-do action", (await todoLine(snowNote(karen))) === `To-do: ${FROM_SNOW_NOTE} (done)` && (await noteActionsOf(snowNote(karen))) === "Add comment", `${await todoLine(snowNote(karen))} / ${await noteActionsOf(snowNote(karen))}`);
  await todayTodos(karen).getByRole("link", { name: "To-do", exact: true }).click();
  await karen.getByRole("heading", { level: 1, name: "To-do", exact: true }).waitFor();
  check("her To-do page has no quick-add line, no checkbox and no Removed fold, and does not speak of ticking", (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0 && (await fold(karen, "Removed").count()) === 0 && (await karen.locator(".page-head .meta").innerText()) === "By due date, the soonest first; to-dos with no due date are last." && (await namesOf(todoList(karen))) === `${PRICE_SIGNS}|Renew the seed license|Confirm the espresso machine delivery|Sweep the entry|${BRACKETS_NOW}|Water the display plants|Buy a second cash drawer|Pick paint colors for the coffee bar|Book the opening band|Walk the lot with the plow driver|Buy stamps|${FROM_SIGN_NOTE}`, `${await controlsOf(karen)} / ${await karen.locator(".page-head .meta").innerText()} / ${await namesOf(todoList(karen))}`);
  check("she can order and filter the list", (await todoChoices(karen)) === "Sort by: Due date · Assigned to · Section / Show: Not done · Open · In progress · Done · All");
  await todoList(karen).getByRole("link", { name: BRACKETS_NOW }).click();
  await karen.getByRole("heading", { level: 1, name: BRACKETS_NOW }).waitFor();
  check("a to-do's page shows her every field, the status as a word, and no control at all", (await factsOf(karen)).startsWith("Status: In progress | Assigned to: Casey | ") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, `${await factsOf(karen)} / ${await controlsOf(karen)}`);
  landed = await landsOn(`${bracketsUrl}/edit`);
  check("the address of a to-do's edit form sends her back to its page", landed === `${bracketsUrl.replace(BASE_URL, "")} ${BRACKETS_NOW} (0 forms)`, landed);
  landed = await landsOn(`${BASE_URL}/todo/new`);
  check("and the addresses of the New to-do form send her to the list", landed === "/todo To-do (0 forms)" && (await landsOn(`${BASE_URL}/todo/new?note=x`)) === "/todo To-do (0 forms)", landed);
  await openList(karen, "/timeline", "Timeline");
  check("on her timeline every status is a word, and there is no Add milestone, no box and no Removed fold", (await milestoneRow(karen, "Staff hired")) === `Staff hired / Next · ${nearDay(day(8))} · In progress · Casey` && (await milestoneRow(karen, "Fire inspection")) === `Fire inspection / ${nearDay(day(-4))} · Done · Casey` && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0 && (await fold(karen, "Removed").count()) === 0, `${await milestoneRow(karen, "Staff hired")} / ${await controlsOf(karen)}`);
  await viewNav(karen).getByRole("link", { name: "Timeline", exact: true }).click();
  await karen.waitForURL(`${BASE_URL}/timeline?view=line`);
  check("she can look at the line too", (await eventually(async () => (await lineOf(karen)) === line)) && (await controlsOf(karen)) === "", await lineOf(karen));
  await karen.goto(wiringMilestoneUrl);
  await karen.getByRole("heading", { level: 1, name: "Wiring finished", exact: true }).waitFor();
  check("a milestone's page shows her its facts and no control", (await factsOf(karen)).startsWith(`Target date: ${fullDay(day(-2))} | Status: Approved | Tied to: ${WIRING_QUOTE} / `) && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, `${await factsOf(karen)} / ${await controlsOf(karen)}`);
  landed = await landsOn(`${wiringMilestoneUrl}/edit`);
  check("the address of a milestone's edit form sends her back to its page", landed === `${wiringMilestoneUrl.replace(BASE_URL, "")} Wiring finished (0 forms)`, landed);
  landed = await landsOn(`${BASE_URL}/timeline/new`);
  check("and the address of the New milestone form sends her to the timeline", landed === "/timeline Timeline (0 forms)", landed);
  await navOf(karen).getByRole("link", { name: "10 Opening Timeline" }).click();
  await karen.getByRole("heading", { level: 1, name: "10 Opening Timeline" }).waitFor();
  check("on 10 Opening Timeline she gets the block and Open the full list, and no Add milestone", (await linksOf(timelineBlock(karen).locator(".block-head"))) === "Open the full list" && (await ownerControls(karen)) === 0);
  await goToSection(karen, "Facility and Buildout", "5.2 Signage");
  check("she sees a section's linked records, with no checkbox", (await linked(karen).getByRole("heading", { level: 3 }).allInnerTexts()).join("|") === "To-dos (3)|Quotes (2)" && (await linked(karen).locator("input, select, button").count()) === 0);
  await searchFor(karen, "bracket");
  check("and search finds records for her as well", (await hitsOf(karen, "To-dos")) === `${FROM_SIGN_NOTE}|${BRACKETS_NOW}`, await hitsOf(karen, "To-dos"));

  // ------------------------------------------------------------------
  section("29. To-dos, milestones and a quote's status in the activity log");
  await navOf(kale).getByRole("link", { name: "Settings" }).click();
  await kale.getByRole("heading", { level: 1, name: "Settings" }).waitFor();
  await kale.getByRole("link", { name: "See every change, who made it and when" }).click();
  await kale.getByRole("heading", { level: 1, name: "Activity log" }).waitFor();
  // (The log shows 20 lines a page: these changes fill more than one.)
  const lines = [];
  for (let turn = 0; turn < 6; turn += 1) {
    lines.push(...(await kale.getByRole("list", { name: "Activity" }).getByRole("listitem").allInnerTexts()));
    const older = kale.getByRole("link", { name: "Older", exact: true });
    if ((await older.count()) === 0) break;
    const from = kale.url();
    await older.click();
    await eventually(() => kale.url() !== from);
    await kale.getByRole("list", { name: "Activity" }).waitFor();
    await kale.waitForTimeout(400);
  }
  const loggedLine = (who, sentence) => lines.some((entry) => new RegExp(`^${DATE_TIME} · ${who}\\n+${escapeRe(sentence)}$`).test(entry));
  const expectedLines = [
    ["Kale", 'Added the to-do "Sweep the entry"'],
    ["Kale", 'Marked the to-do "Hang the hours sign" done'],
    ["Kale", 'Restored the milestone "First week review"'],
    ["Kale", 'Removed the milestone "First week review"'],
    ["Kale", 'Marked the to-do "Call the electrician about the patio" done'],
    ["Kale", 'Tied the milestone "Band booked" to the to-do "Book the opening band"'],
    ["Kale", 'Changed the milestone "Band booked": name'],
    ["Kale", 'Untied the milestone "Cups ordered" from the order deadline "Paper cups, first order" (Lena Brandt, Brandt Paper Goods)'],
    ["Kale", 'Added the milestone "Cups ordered", tied to the order deadline "Paper cups, first order" (Lena Brandt, Brandt Paper Goods)'],
    ["Kale", 'Changed the quote "Patio wiring" (Sam Ortega, Northside Electric): work date'],
    ["Kale", 'Added the milestone "Wiring finished", tied to the quote "Patio wiring" (Sam Ortega, Northside Electric)'],
    ["Kale", 'Set the milestone "Fire inspection" to Done'],
    ["Kale", `Added the to-do "${FROM_SNOW_NOTE}" from a note`],
    ["Kale", `Added the to-do "${FROM_SIGN_NOTE}" from a note`],
    ["Kale", `Restored the to-do "${PRICE_SIGNS}"`],
    ["Kale", `Removed the to-do "${PRICE_SIGNS}"`],
    ["Kale", `Added the to-do "${PRICE_SIGNS}"`],
    ["Kale", `Set the to-do "${BRACKETS_NOW}" to In progress`],
    ["Kale", `Changed the to-do "${BRACKETS_NOW}": title, description, due date`],
    ["Casey", 'Marked the to-do "Order sign brackets" done'],
    ["Kale", 'Set the to-do "Order sign brackets" to In progress'],
    ["Kale", 'Restored the to-do "Buy a second cash drawer"'],
    ["Kale", 'Set the to-do "Buy stamps" to Open'],
    ["Kale", 'Marked the to-do "Buy stamps" done'],
    ["Kale", 'Added the to-do "Water the display plants"'],
    ["Kale", 'Added the to-do "Buy stamps"'],
    ["Kale", 'Set the quote "Lighted Sign for the Coffee Window" (Sam Ortega, Northside Electric) to Received'],
    ["Kale", `Set the quote "Lighted sign for the coffee window" (${PRAIRIE}) to Received`],
  ];
  const notLogged = expectedLines.filter(([who, sentence]) => !loggedLine(who, sentence)).map(([, sentence]) => sentence);
  check("adding, changing, ticking, tying, untying, removing and restoring each leave a line that says what happened", notLogged.length === 0, `missing: ${notLogged.join(" | ")} // newest: ${lines.slice(0, 8).join(" | ")}`);
  check("no line carries what was typed in a description", !lines.some((entry) => entry.includes("big font") || entry.includes("Kale added this")));
  await kale.goto(`${BASE_URL}/`);
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();

  // ------------------------------------------------------------------
  section("30. Documents: the library, uploading, renaming in the row");
  // The files of this part are made here, from nothing (e2e/sample-files.cjs).
  const LEASE_FILE = makePdf([["Lease for the shop", "A made-up page for a test"], ["Page two of the lease"]]);
  const PHOTO_FILE = makePng(320, 200);
  const sizeOf = (bytes) => (bytes.length < 1024 ? "Under 1 KB" : `${Math.round(bytes.length / 1024)} KB`);
  const pdfFile = (name, bytes = LEASE_FILE) => ({ name, mimeType: "application/pdf", buffer: bytes });
  const pngFile = (name, bytes = PHOTO_FILE) => ({ name, mimeType: "image/png", buffer: bytes });
  const docList = (page) => page.getByRole("list", { name: "Documents", exact: true });
  const justAdded = (page) => page.getByRole("list", { name: "Files added just now" });
  const sortNav = (page) => page.getByRole("navigation", { name: "Order of the documents" });
  const metaOf = (page) => page.locator(".page-head .meta").innerText();
  const linesOf = async (items) => (await items.allInnerTexts()).map((text) => plainSpaces(text).split(/\n+/).map((line) => line.trim()).filter(Boolean).join(" / "));
  const openDocuments = async (page, query = "") => {
    await page.goto(`${BASE_URL}/documents${query}`);
    await page.getByRole("heading", { level: 1, name: "Documents", exact: true }).waitFor();
  };
  const openDocument = async (page, name) => {
    await docList(page).getByRole("link", { name, exact: true }).click();
    await page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
  };
  // Pressing a button that opens the computer's or phone's own chooser, and choosing files in it.
  const chooseFiles = async (page, button, files, press = "click") => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button[press]()]);
    await chooser.setFiles(files);
  };
  // How many files a page sends while something is done on it (each file is one PUT).
  const filesSentWhile = async (page, action) => {
    let sent = 0;
    const count = (request) => {
      if (request.method() === "PUT" && request.url().includes("/documents/upload")) sent += 1;
    };
    page.on("request", count);
    await action();
    page.off("request", count);
    return sent;
  };
  const SEED_SIZES = { plan: sizeOf(seedFiles.floorPlan()), wiring: sizeOf(seedFiles.wiringQuote()), counter: sizeOf(seedFiles.frontCounter()), aprons: sizeOf(seedFiles.apronSizes()), handbook: sizeOf(seedFiles.handbook()) };
  const D_APRONS = () => `apron sizes.csv / Spreadsheet · ${SEED_SIZES.aprons} / Uploaded by Kale · Date added ${addedOn(5)}`;
  const D_COUNTER = () => `Front counter.png / Photo · ${SEED_SIZES.counter} · Coffee Shop / Uploaded by Casey · Date added ${addedOn(9)}`;
  const D_PLAN = () => `Greenhouse floor plan.pdf / PDF · ${SEED_SIZES.plan} · Garden Center / Uploaded by Kale · Date added ${addedOn(20)}`;
  const D_WIRING = () => `Patio wiring quote.pdf / PDF · ${SEED_SIZES.wiring} · Garden Center / Uploaded by Casey · Date added ${addedOn(12)} / Linked records: Quote: ${WIRING_QUOTE}`;
  const D_HANDBOOK = () => `Staff handbook draft.docx / Word · ${SEED_SIZES.handbook} · Both / Uploaded by Casey · Date added ${addedOn(3)}`;

  await navOf(kale).getByRole("link", { name: "Documents", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Documents", exact: true }).waitFor();
  rows = await rowsOf(docList(kale));
  check("the library lists every document A to Z by name: its type as a plain word, its size, its business, who uploaded it and when, and the record it is on", rows.join(" || ") === [D_APRONS(), D_COUNTER(), D_PLAN(), D_WIRING(), D_HANDBOOK()].join(" || ") && (await metaOf(kale)) === "By name, A to Z.", `${await metaOf(kale)} / ${rows.join(" || ")}`);
  const sortWords = async (page) => (await sortNav(page).locator("p").allInnerTexts()).map((line) => plainSpaces(line).replace(/\s+/g, " ").trim()).join(" / ");
  check("the six orders are plain choices kept in the address, not tabs", (await sortWords(kale)) === "Sort by: Name A to Z · Name Z to A · Date added · Type · Section · Uploaded by" && (await sortNav(kale).locator("[aria-current]").innerText()) === "Name A to Z" && (await kale.getByRole("tab").count()) === 0, await sortWords(kale));
  const fileInput = mainOf(kale).locator("input[type=file]");
  const inputFacts = (input) => input.evaluate((el) => `${el.multiple ? "several" : "one"} / capture ${el.getAttribute("capture")} / ${el.accept}`);
  const INPUT_FACTS = /^several \/ capture null \/ image\/jpeg,image\/png,image\/webp,application\/pdf,[^*]*\.pdf[^*]*$/;
  const UPLOAD_INPUT = await inputFacts(fileInput);
  check("Upload is one file box: several files at once, never straight to the camera, and it names JPEG, PNG, WebP, PDF, Word, Excel, CSV and text, never HEIC or every picture", (await fileInput.count()) === 1 && INPUT_FACTS.test(UPLOAD_INPUT) && !/heic|heif/i.test(UPLOAD_INPUT) && [".docx", ".xlsx", ".csv", ".txt"].every((ending) => UPLOAD_INPUT.includes(ending)), UPLOAD_INPUT);
  check("the line under Upload says what can be chosen, and that files can be dragged in", plainSpaces(await kale.locator(".upload-hint").innerText()) === "Choose one file or several: each becomes a document of its own. The app keeps PDFs, photos, Word files, Excel and other spreadsheet files, and plain text files, up to 25 MB each. On a computer you can also drag files onto this page.", await kale.locator(".upload-hint").innerText());

  // Four files chosen at once: a PDF, a photo named by a camera, a web page (never kept) and a file that is too big.
  const TOO_BIG = Buffer.alloc(25 * 1024 * 1024 + 1, 1);
  TOO_BIG.write("%PDF-1.4\n");
  const settledUploads = (page, list, count) => eventually(async () => (await list(page).locator(":scope > li").count()) === count && !/Sending|Waiting for its turn/.test(await list(page).innerText()), 60000);
  const sentNow = await filesSentWhile(kale, async () => {
    await chooseFiles(kale, kale.getByRole("button", { name: "Upload", exact: true }), [pdfFile("Lease, signed.pdf"), pngFile("IMG_0001.png"), { name: "page.html", mimeType: "text/html", buffer: Buffer.from("<html><body>Not a document</body></html>") }, pdfFile("Site survey scan.pdf", TOO_BIG)]);
    await settledUploads(kale, justAdded, 4);
  });
  let added = await linesOf(justAdded(kale).locator(":scope > li"));
  check("chosen files are sent at once, with no second press, and each says how it went under Upload", sentNow === 3 && added[0] === "Lease, signed.pdf Added / Rename" && added[1] === "IMG_0001.png Added / Rename", `${sentNow} sent / ${added.join(" || ")}`);
  check("a file that is not a kind the app keeps is refused in a sentence that names it", added[2] === 'page.html / "page.html" is not a kind of file the app keeps, so it was not kept. It keeps PDFs, photos, Word files, Excel and other spreadsheet files, and plain text files.', added[2]);
  check("a file over 25 MB is refused before a byte is sent", added[3] === 'Site survey scan.pdf / "Site survey scan.pdf" is larger than 25 MB, which is the most the app keeps in one file. Nothing was saved.', added[3]);
  check("ACCEPTANCE: a PDF uploaded to Documents appears in the library, each file a document of its own", (await eventually(async () => (await namesOf(docList(kale))) === "apron sizes.csv|Front counter.png|Greenhouse floor plan.pdf|IMG_0001.png|Lease, signed.pdf|Patio wiring quote.pdf|Staff handbook draft.docx")) && (await rowsOf(docList(kale)))[4] === `Lease, signed.pdf / PDF · ${sizeOf(LEASE_FILE)} / Uploaded by Kale · Date added ${today()}`, `${await namesOf(docList(kale))} / ${(await rowsOf(docList(kale)))[4]}`);
  await shot(kale, "p4-desktop-46-documents-uploaded", { fullPage: true });

  // The orders.
  const sortBy = async (page, choice, address) => {
    await sortNav(page).getByRole("link", { name: choice, exact: true }).click();
    await page.waitForURL(`${BASE_URL}/documents${address}`);
    await eventually(async () => (await sortNav(page).locator("[aria-current]").innerText()) === choice);
  };
  await sortBy(kale, "Name Z to A", "?sort=name_desc");
  check("ACCEPTANCE: the library sorts by name, Z to A as well as A to Z", (await namesOf(docList(kale))) === "Staff handbook draft.docx|Patio wiring quote.pdf|Lease, signed.pdf|IMG_0001.png|Greenhouse floor plan.pdf|Front counter.png|apron sizes.csv" && (await metaOf(kale)) === "By name, Z to A.", `${await metaOf(kale)} / ${await namesOf(docList(kale))}`);
  await sortBy(kale, "Date added", "?sort=date");
  check("ACCEPTANCE: and by date added, the newest first: what was uploaded just now stands above what was added days ago", (await namesOf(docList(kale))) === "IMG_0001.png|Lease, signed.pdf|Staff handbook draft.docx|apron sizes.csv|Front counter.png|Patio wiring quote.pdf|Greenhouse floor plan.pdf" && (await metaOf(kale)) === "By the date they were added, the newest first.", `${await metaOf(kale)} / ${await namesOf(docList(kale))}`);
  await sortBy(kale, "Type", "?sort=type");
  check("by type: the plain words A to Z, documents of one type by name", (await namesOf(docList(kale))) === "Greenhouse floor plan.pdf|Lease, signed.pdf|Patio wiring quote.pdf|Front counter.png|IMG_0001.png|apron sizes.csv|Staff handbook draft.docx" && (await metaOf(kale)) === "By type, A to Z; documents of the same type by name.", `${await metaOf(kale)} / ${await namesOf(docList(kale))}`);
  await sortBy(kale, "Uploaded by", "?sort=uploader");
  check("by who uploaded them", (await namesOf(docList(kale))) === "Front counter.png|Patio wiring quote.pdf|Staff handbook draft.docx|apron sizes.csv|Greenhouse floor plan.pdf|IMG_0001.png|Lease, signed.pdf" && (await metaOf(kale)) === "By who uploaded them, A to Z; one person's documents by name.", `${await metaOf(kale)} / ${await namesOf(docList(kale))}`);
  await sortBy(kale, "Name A to Z", "");

  // Renaming, right after sending (a phone's camera names every photo alike) and later.
  const RECEIPT = "Receipt, potting soil.png";
  await justAdded(kale).getByRole("button", { name: "Rename IMG_0001.png" }).click();
  const renameNew = kale.getByRole("form", { name: "Rename IMG_0001.png" });
  const renameBox = renameNew.getByLabel("Name", { exact: true });
  check("Rename opens one box in the row, with the name selected up to its ending", (await eventually(() => renameBox.evaluate((box) => box === document.activeElement))) && (await renameBox.evaluate((box) => `${box.value} ${box.selectionStart}-${box.selectionEnd}`)) === "IMG_0001.png 0-8", await renameBox.evaluate((box) => `${box.value} ${box.selectionStart}-${box.selectionEnd}`));
  await kale.keyboard.type("Receipt, potting soil");
  const docSentByReturn = await sentWhile(kale, () => kale.keyboard.press("Enter"));
  check("Return alone only puts the keyboard away: nothing is sent", docSentByReturn === 0 && (await renameBox.inputValue().catch(() => "the box has closed")) === RECEIPT, `${docSentByReturn} sent`);
  if ((await renameNew.count()) > 0) await renameNew.getByRole("button", { name: "Save", exact: true }).click();
  check("the new name shows in the row it was typed in, and in the library", (await eventually(async () => (await linesOf(justAdded(kale).locator(":scope > li")))[1] === `${RECEIPT} Added / Rename`)) && (await eventually(async () => (await namesOf(docList(kale))).includes(`|Patio wiring quote.pdf|${RECEIPT}|`))) && (await renameNew.count()) === 0, `${(await linesOf(justAdded(kale).locator(":scope > li")))[1]} / ${await namesOf(docList(kale))}`);
  const APRONS = "Apron sizes, staff.csv";
  await docList(kale).getByRole("button", { name: "Rename apron sizes.csv" }).click();
  const renameOld = kale.getByRole("form", { name: "Rename apron sizes.csv" });
  await renameOld.getByLabel("Name", { exact: true }).fill("   ");
  await renameOld.getByRole("button", { name: "Save", exact: true }).click();
  check("an empty name is refused in the row, which stays open", (await eventually(async () => (await alertText(renameOld)) === 'Fill in "Name" before saving.')) && (await renameOld.getByLabel("Name", { exact: true }).isVisible()), await alertText(renameOld));
  await renameOld.getByLabel("Name", { exact: true }).fill("  Apron   sizes,  staff.csv ");
  await renameOld.getByLabel("Name", { exact: true }).press("Control+Enter");
  check("a document is renamed in its row later too (Ctrl+Enter saves); the name is kept as one line", (await eventually(async () => (await namesOf(docList(kale))).startsWith(`${APRONS}|Front counter.png|`))) && (await renameOld.count()) === 0, await namesOf(docList(kale)));
  await docList(kale).getByRole("button", { name: "Rename Front counter.png" }).click();
  await kale.getByRole("form", { name: "Rename Front counter.png" }).getByLabel("Name", { exact: true }).fill("Something else.png");
  await kale.getByRole("form", { name: "Rename Front counter.png" }).getByRole("button", { name: "Cancel" }).click();
  check("Cancel closes the box and changes nothing", (await kale.getByRole("form", { name: /^Rename/ }).count()) === 0 && (await namesOf(docList(kale))).includes("|Front counter.png|"));

  // Dragging a file onto the page (a computer).
  const carried = await kale.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["Soup of the day\nCoffee of the week\n"], "Menu board.txt", { type: "text/plain" }));
    return data;
  });
  await kale.dispatchEvent("main", "dragenter", { dataTransfer: carried });
  check("while files are dragged over the page it says that letting go adds them", (await eventually(async () => (await kale.locator(".upload-hint").innerText()) === "Let go to add these files to Documents.")) && (await kale.locator(".upload.upload-dragging").count()) === 1, await kale.locator(".upload-hint").innerText());
  await kale.dispatchEvent("main", "dragover", { dataTransfer: carried });
  await kale.dispatchEvent("main", "drop", { dataTransfer: carried });
  check("a file dropped on the page is added like a chosen one", (await eventually(async () => (await namesOf(docList(kale))).includes("|Menu board.txt|"), 30000)) && (await kale.locator(".upload.upload-dragging").count()) === 0 && (await rowsOf(docList(kale))).includes(`Menu board.txt / Text · Under 1 KB / Uploaded by Kale · Date added ${today()}`), (await rowsOf(docList(kale))).join(" || "));

  // The search by name and the filters.
  const findForm = (page) => page.locator("form.documents-find");
  const searchDocs = async (page, words) => {
    await findForm(page).getByRole("searchbox", { name: "Search documents by name" }).fill(words);
    await findForm(page).getByRole("button", { name: "Search", exact: true }).click();
    await page.waitForURL(/\/documents\?q=/);
  };
  await searchDocs(kale, "PLAN floor");
  check("the box searches by name: every word must be in it, capitals ignored", (await eventually(async () => (await namesOf(docList(kale))) === "Greenhouse floor plan.pdf")) && (await findForm(kale).getByRole("searchbox").inputValue()) === "PLAN floor", await namesOf(docList(kale)));
  await searchDocs(kale, "zebra");
  check("a search that finds nothing says so, and keeps the box and Clear", (await eventually(() => mainOf(kale).getByText('No documents have a name with "zebra" in it.', { exact: true }).isVisible())) && (await docList(kale).count()) === 0 && (await sortNav(kale).count()) === 0 && (await findForm(kale).getByRole("link", { name: "Clear" }).isVisible()));
  await findForm(kale).getByRole("link", { name: "Clear" }).click();
  await kale.waitForURL(`${BASE_URL}/documents`);
  await findForm(kale).locator("details.filters > summary").click();
  await findForm(kale).getByLabel("Business").selectOption({ label: "Garden Center" });
  await findForm(kale).getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(/business=garden_center/);
  check("the Business filter also shows what is marked Both", (await eventually(async () => (await namesOf(docList(kale))) === "Greenhouse floor plan.pdf|Patio wiring quote.pdf|Staff handbook draft.docx")) && (await findForm(kale).locator("details.filters > summary").innerText()) === "Filters (in use)", await namesOf(docList(kale)));
  await sortNav(kale).getByRole("link", { name: "Date added", exact: true }).click();
  await kale.waitForURL(/sort=date/);
  check("choosing another order keeps the filter", (await eventually(async () => (await namesOf(docList(kale))) === "Staff handbook draft.docx|Patio wiring quote.pdf|Greenhouse floor plan.pdf")) && new URL(kale.url()).search === "?business=garden_center&sort=date", `${kale.url()} / ${await namesOf(docList(kale))}`);
  await shot(kale, "p4-desktop-47-documents-filter", { fullPage: true });

  // ------------------------------------------------------------------
  section("31. A document's page: the file, its facts, Edit, linked sections, Remove and Restore");
  // Which parts of a file the page asks the app for, while a page is opened.
  const fileAsks = [];
  const noteAsks = (response) => {
    if (/\/documents\/[0-9a-f-]{36}\/file/.test(response.url())) fileAsks.push(`${response.status()} ${response.request().headers().range ? "a part" : "the whole file"}`);
  };
  const pdfStatus = (page) => page.locator(".pdf-pages [role=status]");
  const pageDrawn = (page, words) => eventually(async () => (await pdfStatus(page).innerText()) === words, 30000);
  // How much of the canvas is dark: nothing at all on a page that was not drawn.
  const darkDots = (page) =>
    page.locator("canvas.pdf-page").evaluate((canvas) => {
      const dots = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let dark = 0;
      for (let at = 0; at < dots.length; at += 4) if (dots[at + 3] > 0 && dots[at] < 110 && dots[at + 1] < 130) dark += 1;
      return dark;
    });
  const errorsBefore = errors.length;
  await openDocuments(kale);
  kale.on("response", noteAsks);
  await openDocument(kale, "Lease, signed.pdf");
  const leaseUrl = kale.url();
  const leasePath = new URL(leaseUrl).pathname;
  check("a PDF is drawn on the document's own page: page one first, with how many pages there are", (await pageDrawn(kale, "Page 1 of 2")) && (await darkDots(kale)) > 1000 && (await kale.locator("canvas.pdf-page").getAttribute("aria-label")) === "Page 1 of Lease, signed.pdf", `${await saysOf(pdfStatus(kale))} / ${await darkDots(kale).catch(() => "no canvas")} dark dots`);
  kale.off("response", noteAsks);
  check("it is drawn by the page itself, never in a frame, and the file is fetched in parts", (await mainOf(kale).locator("iframe, embed, object").count()) === 0 && fileAsks.length > 0 && fileAsks.every((ask) => ask === "206 a part"), fileAsks.join(", "));
  const pagesOf = async (page) => `${await page.getByRole("button", { name: "Previous page" }).isDisabled() ? "no previous" : "previous"} / ${await page.getByRole("button", { name: "Next page" }).isDisabled() ? "no next" : "next"}`;
  const firstPageDots = await darkDots(kale);
  check("on page one Previous page is grayed out", (await pagesOf(kale)) === "no previous / next", await pagesOf(kale));
  await kale.getByRole("button", { name: "Next page" }).click();
  check("Next page draws page two", (await pageDrawn(kale, "Page 2 of 2")) && (await pagesOf(kale)) === "previous / no next" && (await darkDots(kale)) > 1000 && (await darkDots(kale)) !== firstPageDots, `${await saysOf(pdfStatus(kale))} / ${await pagesOf(kale)} / ${await darkDots(kale)} against ${firstPageDots}`);
  check("showing a PDF reported no error in the browser", errors.length === errorsBefore, errors.slice(errorsBefore).join(" | "));
  const download = mainOf(kale).getByRole("link", { name: "Download", exact: true });
  check("Download stands under the preview and leads to the file itself", (await leadsTo(download)) === `${leasePath}/file?download=1`, await leadsTo(download));
  let served = await kale.request.get(`${BASE_URL}${leasePath}/file?download=1`);
  check("the download is the file byte for byte, sent as a PDF under the document's name, and never kept by the browser", served.status() === 200 && Buffer.compare(await served.body(), LEASE_FILE) === 0 && served.headers()["content-type"] === "application/pdf" && /^attachment; .*Lease, signed\.pdf/.test(served.headers()["content-disposition"]) && served.headers()["x-content-type-options"] === "nosniff" && served.headers()["cache-control"] === "private, no-store", `${served.status()} ${JSON.stringify(served.headers())}`);
  check("its facts: type, size, business, who uploaded it and when", daysOnly(await factsOf(kale)) === `Type: PDF | Size: ${sizeOf(LEASE_FILE)} | Business: None | Uploaded by: Kale | Date added: ${today()}` && (await historyOf(kale)) === `Added by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  check("and where it is used: nowhere yet", (await headings(kale)) === "Linked sections (0)|Linked records (0)" && (await mainOf(kale).getByText("This document is not linked to a section of the manual.", { exact: true }).isVisible()) && (await mainOf(kale).getByText("This document was not added to a note, a quote, a payment or a proposal. To put it on a quote, a payment or a proposal, open that one and use “Choose from Documents” under its files.", { exact: true }).isVisible()), await headings(kale));
  await kale.getByRole("button", { name: "Previous page" }).click();
  await pageDrawn(kale, "Page 1 of 2");
  await shot(kale, "p4-desktop-48-document-pdf", { fullPage: true });

  // A picture is shown; a kind the app does not show is a download.
  await openDocuments(kale);
  await openDocument(kale, "Front counter.png");
  const picture = mainOf(kale).locator("img.document-picture");
  check("a picture is shown on its page", (await eventually(() => picture.evaluate((img) => img.complete && img.naturalWidth === 640))) && (await picture.getAttribute("alt")) === "Front counter.png" && (await mainOf(kale).locator("canvas").count()) === 0 && daysOnly(await factsOf(kale)).startsWith(`Type: Photo | Size: ${SEED_SIZES.counter} | Business: Coffee Shop | Uploaded by: Casey | Date added: ${addedOn(9)}`), await factsOf(kale));
  await shot(kale, "p4-desktop-49-document-picture", { fullPage: true });
  // The picture's room is there before the picture is: the page is opened again with the picture held back.
  {
    let letThrough;
    const held = new Promise((resolve) => (letThrough = resolve));
    const pictureFile = /\/documents\/[0-9a-f-]{36}\/file$/;
    await kale.route(pictureFile, async (route) => {
      await held;
      await route.continue();
    });
    await kale.goto(kale.url(), { waitUntil: "domcontentloaded" });
    const download = mainOf(kale).getByRole("link", { name: "Download", exact: true });
    await download.waitFor();
    const topOf = (part) => part.evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
    const waiting = { arrived: await picture.evaluate((img) => img.complete && img.naturalWidth > 0), download: await topOf(download), facts: await topOf(kale.locator(".record-facts")) };
    letThrough();
    await eventually(() => picture.evaluate((img) => img.complete && img.naturalWidth === 640));
    const shown = { download: await topOf(download), facts: await topOf(kale.locator(".record-facts")) };
    await kale.unroute(pictureFile);
    const inFrame = await picture.evaluate((img) => {
      const frame = img.parentElement.getBoundingClientRect();
      const box = img.getBoundingClientRect();
      return box.bottom <= frame.bottom + 1 && box.right <= frame.right + 1 && Math.abs(img.clientWidth / img.clientHeight - img.naturalWidth / img.naturalHeight) < 0.02;
    });
    check("a picture does not push the page down as it arrives: Download and the facts stand where they stood while it was on its way, and the picture keeps its shape", !waiting.arrived && waiting.download === shown.download && waiting.facts === shown.facts && inFrame, `${JSON.stringify(waiting)} / ${JSON.stringify(shown)} / in its frame: ${inFrame}`);
  }
  await openDocuments(kale);
  await openDocument(kale, APRONS);
  const apronsPath = new URL(kale.url()).pathname;
  served = await kale.request.get(`${BASE_URL}${apronsPath}/file`);
  check("a kind of file the app does not show says so, and is always a download", (await saysOf(kale.locator(".document-preview p.muted"))) === "This kind of spreadsheet file is not shown on this page. Download it to open it on your device." && (await mainOf(kale).locator("canvas, img").count()) === 0 && /^attachment; /.test(served.headers()["content-disposition"]) && (await historyOf(kale)) === `Added by Kale, ${addedOn(5)} · Last changed by Kale, ${today()}`, `${await saysOf(kale.locator(".document-preview p.muted"))} / ${served.headers()["content-disposition"]} / ${await historyOf(kale)}`);

  // Edit: the name and the business.
  const LEASE = "Lease for the shop, signed.pdf";
  await kale.goto(leaseUrl);
  await editLink(kale).click();
  await kale.getByRole("heading", { level: 1, name: "Edit document" }).waitFor();
  const editDoc = (page) => page.getByRole("form", { name: "Edit document" });
  const heldByDocForm = async (form) => `${await form.getByLabel("Name", { exact: true }).inputValue()} / ${await chosenIn(form.getByRole("group", { name: "Business" }))}`;
  check("Edit offers the name and the business, and nothing else", (await heldByDocForm(editDoc(kale))) === "Lease, signed.pdf / None" && (await editDoc(kale).locator("input[type=text], select, textarea, input[type=file]").count()) === 1, await heldByDocForm(editDoc(kale)));
  await editDoc(kale).getByLabel("Name", { exact: true }).fill("");
  await editDoc(kale).getByRole("group", { name: "Business" }).getByText("Both", { exact: true }).click();
  await editDoc(kale).getByRole("button", { name: "Save changes" }).click();
  check("a document cannot lose its name: the refusal keeps what was chosen", (await eventually(async () => (await alertText(editDoc(kale))) === 'Fill in "Name" before saving.')) && (await heldByDocForm(editDoc(kale))) === " / Both", `${await alertText(editDoc(kale))} / ${await heldByDocForm(editDoc(kale))}`);
  await editDoc(kale).getByLabel("Name", { exact: true }).fill(LEASE);
  await editDoc(kale).getByRole("button", { name: "Save changes" }).click();
  await kale.getByRole("heading", { level: 1, name: LEASE, exact: true }).waitFor();
  check("after Save changes the page shows the new name and business, and who changed it", kale.url() === leaseUrl && (await factsOf(kale)).includes("| Business: Both |") && (await historyOf(kale)) === `Added by Kale, ${today()} · Last changed by Kale, ${today()}`, `${await factsOf(kale)} / ${await historyOf(kale)}`);
  // Two people: Casey has the form open while Kale changes the document.
  await casey.goto(`${leaseUrl}/edit`);
  await editDoc(casey).getByLabel("Name", { exact: true }).waitFor();
  await editLink(kale).click();
  await editDoc(kale).getByLabel("Name", { exact: true }).fill("Shop lease.pdf");
  await editDoc(kale).getByRole("button", { name: "Save changes" }).click();
  await kale.getByRole("heading", { level: 1, name: "Shop lease.pdf", exact: true }).waitFor();
  await editDoc(casey).getByRole("group", { name: "Business" }).getByText("Garden Center", { exact: true }).click();
  await editDoc(casey).getByRole("button", { name: "Save changes" }).click();
  check("someone else's change in the meantime is said in a sentence, and the form keeps what was chosen", (await eventually(async () => (await alertText(editDoc(casey))) === "Kale changed this document while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.")) && (await heldByDocForm(editDoc(casey))) === `${LEASE} / Garden Center`, `${await alertText(editDoc(casey))} / ${await heldByDocForm(editDoc(casey))}`);
  await editDoc(casey).getByRole("button", { name: "Save changes" }).click();
  await casey.getByRole("heading", { level: 1, name: LEASE, exact: true }).waitFor();
  check("the second press goes through", (await factsOf(casey)).includes("| Business: Garden Center |") && (await historyOf(casey)) === `Added by Kale, ${today()} · Last changed by Casey, ${today()}`, `${await factsOf(casey)} / ${await historyOf(casey)}`);

  // Link to a section, and Take off.
  await kale.goto(leaseUrl);
  await kale.getByRole("heading", { level: 1, name: LEASE, exact: true }).waitFor();
  const linkForm = (page) => page.getByRole("form", { name: "Link to a section" });
  const sectionBox = (page) => linkForm(page).getByLabel("Link to a section");
  const sectionLinks = (page) => page.getByRole("list", { name: "Linked sections" });
  const linkTo = async (page, name) => {
    await sectionBox(page).selectOption(await sectionBox(page).locator("option").filter({ hasText: name }).getAttribute("value"));
    await linkForm(page).getByRole("button", { name: "Link", exact: true }).click();
  };
  await linkForm(kale).getByRole("button", { name: "Link", exact: true }).click();
  check("Link with no section chosen says to choose one", (await eventually(async () => (await alertText(linkForm(kale))) === "Choose a section to link this document to.")) && (await shownIn(sectionBox(kale))) === "Choose a section", await alertText(linkForm(kale)));
  await linkTo(kale, "5.2 Signage");
  check("a linked section is named on the document's page, with a link to it, and is no longer offered", (await eventually(async () => (await headings(kale)).startsWith("Linked sections (1)|"))) && (await linksOf(sectionLinks(kale))) === "5.2 Signage" && !(await optionsOf(sectionBox(kale))).includes("5.2 Signage") && (await optionsOf(sectionBox(kale))).includes("5.1 Construction") && (await linkForm(kale).getByRole("alert").count()) === 0, `${await headings(kale)} / ${await linksOf(sectionLinks(kale)).catch(() => "no list")}`);
  await linkTo(kale, "5.1 Construction");
  check("a document can be linked to several sections; they stand in the order of the manual", await eventually(async () => (await linksOf(sectionLinks(kale))) === "5.1 Construction|5.2 Signage"), await linksOf(sectionLinks(kale)));
  await shot(kale, "p4-desktop-50-document-linked", { fullPage: true });
  await sectionLinks(kale).getByRole("button", { name: "Take off 5.1 Construction" }).click();
  check("Take off ends one link; the section can be chosen again", (await eventually(async () => (await linksOf(sectionLinks(kale))) === "5.2 Signage")) && (await optionsOf(sectionBox(kale))).includes("5.1 Construction"), await linksOf(sectionLinks(kale)));
  await goToSection(kale, "Facility and Buildout", "5.2 Signage");
  const linkedParts = async (page) => (await linked(page).getByRole("heading", { level: 3 }).allInnerTexts()).join("|");
  rows = await rowsOf(linked(kale).getByRole("list", { name: "Linked documents" }));
  check("the section's page lists the document under Linked records, without repeating the section", (await linkedParts(kale)).endsWith("|Documents (1)") && rows.join(" || ") === `${LEASE} / PDF · ${sizeOf(LEASE_FILE)} · Garden Center / Uploaded by Kale · Date added ${today()}` && (await linked(kale).getByRole("button").count()) === 0, `${await linkedParts(kale)} / ${rows.join(" || ")}`);
  await shot(kale, "p4-desktop-51-linked-documents", { fullPage: true });
  await goToSection(kale, "Facility and Buildout", "5.1 Construction");
  check("a section it was taken off no longer lists it", !(await linkedParts(kale)).includes("Documents"), await linkedParts(kale));
  await openDocuments(kale, "?sort=section");
  check("by section: what is linked stands first, in the order of the manual, and says its sections", (await namesOf(docList(kale))).startsWith(`${LEASE}|${APRONS}|`) && (await rowsOf(docList(kale)))[0] === `${LEASE} / PDF · ${sizeOf(LEASE_FILE)} · Garden Center / Uploaded by Kale · Date added ${today()} / Linked sections: 5.2 Signage` && (await metaOf(kale)) === "By linked section, in the order of the manual; documents linked to no section are last.", `${await metaOf(kale)} / ${(await rowsOf(docList(kale)))[0]}`);
  await findForm(kale).locator("details.filters > summary").click();
  await findForm(kale).getByLabel("Section").selectOption(await findForm(kale).getByLabel("Section").locator("option").filter({ hasText: "5 Facility and Buildout" }).getAttribute("value"));
  await findForm(kale).getByRole("button", { name: "Apply" }).click();
  await kale.waitForURL(/section=/);
  check("the Section filter takes a section and everything under it, and filtering keeps the order the list was in", (await eventually(async () => (await namesOf(docList(kale))) === LEASE)) && new URL(kale.url()).searchParams.get("sort") === "section" && (await sortNav(kale).locator("[aria-current]").innerText()) === "Section", `${kale.url()} / ${await namesOf(docList(kale))}`);

  // Remove and Restore.
  await openDocuments(kale);
  await openDocument(kale, "Menu board.txt");
  const menuUrl = kale.url();
  const menuPath = new URL(menuUrl).pathname;
  await mainOf(kale).getByRole("button", { name: "Remove", exact: true }).click();
  check("Remove asks in place, and says what else it hides", (await kale.locator(".record-remove-question p").innerText()) === "Remove this document? It is hidden, not deleted, and can be restored from the list of documents. Until then it is also hidden on every note, quote, payment, proposal and section it was added to.", await kale.locator(".record-remove-question p").innerText());
  await kale.getByRole("button", { name: "Remove document", exact: true }).click();
  const docRemovedNotice = kale.locator(".notice").filter({ hasText: /^Removed by / });
  await docRemovedNotice.waitFor();
  check("a removed document's page says so, and offers Restore and nothing else to change", (await removedSays(docRemovedNotice)) === `Removed by Kale, ${today()}. This document is hidden from the library, from search and from everywhere it was added. Nothing was deleted.` && (await docRemovedNotice.getByRole("button", { name: "Restore" }).isVisible()) && (await editLink(kale).count()) === 0 && (await linkForm(kale).count()) === 0 && (await mainOf(kale).getByRole("button", { name: /^(Remove|Take off)/ }).count()) === 0, await docRemovedNotice.innerText());
  served = await kale.request.get(`${BASE_URL}${menuPath}/file`);
  check("an Owner can still get the file, to look at it before restoring", served.status() === 200 && (await served.text()).startsWith("Soup of the day"), `${served.status()}`);
  await openDocuments(kale);
  check("it is gone from the library, and in the Removed fold at its foot", !(await namesOf(docList(kale))).includes("Menu board") && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)" && (await namesOf(fold(kale, "Removed"))) === "Menu board.txt" && (await fold(kale, "Removed").locator("p.muted").first().textContent()) === REMOVED_NOTE("documents"), `${await namesOf(docList(kale))} / ${await saysOf(fold(kale, "Removed").locator("summary"))}`);
  await fold(kale, "Removed").locator("summary").click();
  rows = await rowsOf(fold(kale, "Removed"));
  check("its row there says what it is and who removed it", rows.join(" || ") === `Menu board.txt / Text · Under 1 KB · Removed by Kale, ${today()}`, rows.join(" || "));
  await shot(kale, "p4-desktop-52-documents-removed", { fullPage: true });
  await fold(kale, "Removed").getByRole("button", { name: "Restore Menu board.txt" }).click();
  check("Restore puts it back in the library", (await eventually(async () => (await namesOf(docList(kale))).includes("|Menu board.txt|"))) && (await fold(kale, "Removed").count()) === 0, await namesOf(docList(kale)));

  // ------------------------------------------------------------------
  section("32. Files on a quote, a payment, a proposal and a note");
  const filesOf = (page) => page.locator("section.record-files");
  const filesHead = (page) => filesOf(page).getByRole("heading", { level: 2 }).innerText();
  const fileRows = (page) => rowsOf(filesOf(page).locator("ul.record-list"));
  const addFile = (page) => filesOf(page).getByRole("button", { name: "Add file", exact: true });
  // Answering the question a button asks in place.
  const answer = (page, words) => page.locator(".action-confirm").getByRole("button", { name: words, exact: true }).click();
  await openList(kale, "/quotes", "Quotes");
  await quoteList(kale).getByRole("link", { name: "Patio wiring", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Patio wiring", exact: true }).waitFor();
  const wiringQuoteUrl = kale.url();
  const W_QUOTE_FILE = () => `Patio wiring quote.pdf / PDF · ${SEED_SIZES.wiring} · Added by Casey, ${addedOn(12)}`;
  check("a quote's page lists its files, each leading to the document", (await filesHead(kale)) === "Files (1)" && (await fileRows(kale)).join(" || ") === W_QUOTE_FILE() && /^\/documents\/[0-9a-f-]{36}$/.test(await leadsTo(filesOf(kale).getByRole("link", { name: "Patio wiring quote.pdf" }))), `${await filesHead(kale)} / ${(await fileRows(kale)).join(" || ")}`);
  check("Add file is the same file box as Upload, on the quote's page and not in its form", (await filesOf(kale).locator("input[type=file]").count()) === 1 && (await inputFacts(filesOf(kale).locator("input[type=file]"))) === UPLOAD_INPUT, await inputFacts(filesOf(kale).locator("input[type=file]")));
  await kale.goto(`${wiringQuoteUrl}/edit`);
  await kale.getByRole("form", { name: "Edit quote" }).getByLabel("Project").waitFor();
  check("the quote's form has no file box: a phone that reloads the page with its camera open loses nothing typed", (await mainOf(kale).locator("input[type=file]").count()) === 0 && (await mainOf(kale).getByRole("button", { name: /Add file|Upload/ }).count()) === 0 && (await mainOf(kale).getByText(FILES_NEXT, { exact: true }).count()) === 0);
  await kale.goto(wiringQuoteUrl);
  await addFile(kale).waitFor();
  const sentOnQuote = await filesSentWhile(kale, async () => {
    await chooseFiles(kale, addFile(kale), [pngFile("Panel photo.png"), { name: "notes.html", mimeType: "text/html", buffer: Buffer.from("<p>no</p>") }]);
    await eventually(async () => (await filesHead(kale)) === "Files (2)" && !/Sending|Waiting for its turn/.test(await filesOf(kale).innerText()), 60000);
  });
  check("a file chosen with Add file is sent at once and listed on the quote", sentOnQuote === 2 && (await filesHead(kale)) === "Files (2)" && (await fileRows(kale)).join(" || ") === `${W_QUOTE_FILE()} || Panel photo.png / Photo · ${sizeOf(PHOTO_FILE)} · Added by Kale, ${today()}`, `${sentOnQuote} sent / ${await filesHead(kale)} / ${(await fileRows(kale)).join(" || ")}`);
  check("a file that is refused says why right there, and is not added", (await linesOf(filesOf(kale).locator(".upload-list > li"))).join(" || ") === 'notes.html / "notes.html" is not a kind of file the app keeps, so it was not kept. It keeps PDFs, photos, Word files, Excel and other spreadsheet files, and plain text files.', (await linesOf(filesOf(kale).locator(".upload-list > li"))).join(" || "));
  await shot(kale, "p4-desktop-53-quote-files", { fullPage: true });
  await filesOf(kale).getByRole("link", { name: "Panel photo.png" }).click();
  await kale.getByRole("heading", { level: 1, name: "Panel photo.png", exact: true }).waitFor();
  const recordLinks = (page) => page.getByRole("list", { name: "Linked records" });
  check("the document takes the quote's business, and its page names the quote it is on, with a link back", (await factsOf(kale)).includes("| Business: Garden Center |") && (await headings(kale)) === "Linked sections (0)|Linked records (1)" && (await rowsOf(recordLinks(kale))).join(" || ") === `${WIRING_QUOTE} / Quote` && (await leadsTo(recordLinks(kale).getByRole("link", { name: WIRING_QUOTE }))) === new URL(wiringQuoteUrl).pathname, `${await factsOf(kale)} / ${await headings(kale)} / ${(await rowsOf(recordLinks(kale))).join(" || ")}`);
  await kale.goto(wiringQuoteUrl);
  await filesOf(kale).getByRole("button", { name: "Take off Panel photo.png" }).click();
  check("Take off asks first, in place", (await saysOf(kale.locator(".action-confirm p"))) === 'Take "Panel photo.png" off this quote? The file stays in Documents. To have it here again, it has to be added again.', await saysOf(kale.locator(".action-confirm p")));
  await answer(kale, "Keep it");
  check("Keep it leaves the file on the quote", (await filesHead(kale)) === "Files (2)" && (await kale.locator(".action-confirm").count()) === 0);
  await filesOf(kale).getByRole("button", { name: "Take off Panel photo.png" }).click();
  await answer(kale, "Take off");
  check("Take off takes the file off the quote", await eventually(async () => (await filesHead(kale)) === "Files (1)" && (await fileRows(kale)).join(" || ") === W_QUOTE_FILE()), `${await filesHead(kale)} / ${(await fileRows(kale)).join(" || ")}`);
  await openDocuments(kale);
  check("and the document stays in the library, linked to nothing", (await rowsOf(docList(kale))).includes(`Panel photo.png / Photo · ${sizeOf(PHOTO_FILE)} · Garden Center / Uploaded by Kale · Date added ${today()}`), (await rowsOf(docList(kale))).join(" || "));

  // "Choose from Documents": a file that is already in the library is put on the quote, with no second upload.
  await kale.goto(wiringQuoteUrl);
  const chooseForm = (page) => filesOf(page).getByRole("form", { name: "Choose from Documents" });
  const chooseBox = (page) => chooseForm(page).getByLabel("Choose from Documents");
  const chooseAdd = (page) => chooseForm(page).getByRole("button", { name: "Add", exact: true });
  const offeredDocuments = async (page) => (await chooseBox(page).locator("option").allInnerTexts()).map(plainSpaces);
  await chooseBox(kale).waitFor();
  const PANEL_CHOICE = () => `Panel photo.png (Photo, added ${today()})`;
  let offeredNow = await offeredDocuments(kale);
  check("under a quote's files Choose from Documents offers the documents of the library, A to Z, each with its type and the day it was added: the file that was taken off is among them, the one still on the quote is not", offeredNow[0] === "Choose a document" && offeredNow.includes(PANEL_CHOICE()) && offeredNow.includes(`Front counter.png (Photo, added ${addedOn(9)})`) && !offeredNow.some((line) => line.startsWith("Patio wiring quote.pdf")) && offeredNow.slice(1).join("|") === [...offeredNow.slice(1)].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })).join("|"), offeredNow.join(" | "));
  await chooseAdd(kale).click();
  check("Add with no document chosen says what to do, right there", await eventually(async () => (await saysOf(chooseForm(kale).getByRole("alert"))) === "Choose a document to add."), await saysOf(chooseForm(kale).getByRole("alert")));
  const sentChoosing = await filesSentWhile(kale, async () => {
    await chooseBox(kale).selectOption({ label: PANEL_CHOICE() });
    await chooseAdd(kale).click();
    await eventually(async () => (await filesHead(kale)) === "Files (2)");
  });
  offeredNow = await offeredDocuments(kale);
  check("a document chosen there is on the quote again with nothing uploaded: this is how a file taken off by mistake is put back", sentChoosing === 0 && (await filesHead(kale)) === "Files (2)" && (await fileRows(kale)).join(" || ") === `${W_QUOTE_FILE()} || Panel photo.png / Photo · ${sizeOf(PHOTO_FILE)} · Added by Kale, ${today()}` && (await chooseForm(kale).getByRole("alert").count()) === 0, `${sentChoosing} sent / ${await filesHead(kale)} / ${(await fileRows(kale)).join(" || ")}`);
  check("the box is empty again and no longer offers it", (await chooseBox(kale).inputValue()) === "" && !offeredNow.some((line) => line.startsWith("Panel photo.png")), offeredNow.join(" | "));
  await shot(kale, "p4-desktop-62-choose-from-documents", { fullPage: true });
  await openDocuments(kale);
  check("it is still one document in the library, not a second copy, and its row names the quote", (await namesOf(docList(kale))).split("|").filter((name) => name === "Panel photo.png").length === 1 && (await rowsOf(docList(kale))).includes(`Panel photo.png / Photo · ${sizeOf(PHOTO_FILE)} · Garden Center / Uploaded by Kale · Date added ${today()} / Linked records: Quote: ${WIRING_QUOTE}`), (await rowsOf(docList(kale))).join(" || "));
  // (Taken off again, as the parts that follow expect the quote.)
  await kale.goto(wiringQuoteUrl);
  await filesOf(kale).getByRole("button", { name: "Take off Panel photo.png" }).click();
  await answer(kale, "Take off");
  check("a chosen file is taken off like one that was added there", await eventually(async () => (await filesHead(kale)) === "Files (1)" && (await fileRows(kale)).join(" || ") === W_QUOTE_FILE() && (await offeredDocuments(kale)).includes(PANEL_CHOICE())), `${await filesHead(kale)} / ${(await fileRows(kale)).join(" || ")}`);

  // The quotes for one project, side by side: each with its files.
  await openList(kale, "/quotes", "Quotes");
  await quoteList(kale).getByRole("link", { name: "Lighted sign for the coffee window", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Lighted sign for the coffee window", exact: true }).waitFor();
  await chooseFiles(kale, addFile(kale), [pdfFile("Sign drawing.pdf")]);
  await eventually(async () => (await filesHead(kale)) === "Files (1)", 60000);
  await mainOf(kale).getByRole("link", { name: /^Compare \(\d\)$/ }).first().click();
  await kale.waitForURL(/\/quotes\/compare\?/);
  await kale.getByRole("heading", { level: 1 }).filter({ hasText: /lighted sign/i }).waitFor();
  const compareFiles = async (page) => (await page.locator(".record-facts > div").filter({ has: page.locator("dt", { hasText: /^Files$/ }) }).locator("dd").allInnerTexts()).map((text) => plainSpaces(text).replace(/\s+/g, " ").trim()).sort().join(" | ");
  const comparedUrl = kale.url();
  const comparedFiles = await compareFiles(kale);
  check("the side-by-side page lists each quote's files with its long parts, and says None where a quote has none", /^(None \| )+Sign drawing\.pdf \(PDF, Under 1 KB\)$/.test(await compareFiles(kale)) && /^\/documents\/[0-9a-f-]{36}$/.test(await leadsTo(mainOf(kale).getByRole("link", { name: "Sign drawing.pdf" }))) && (await controlsOf(kale)) === "", await compareFiles(kale));
  await shot(kale, "p4-desktop-54-compare-files", { fullPage: true });

  // A payment: the receipt.
  await openList(kale, "/payments", "Payments");
  await paymentList(kale).locator(".title").first().click();
  await kale.waitForURL(new RegExp(`/payments/${ID}$`));
  await addFile(kale).waitFor();
  const paidUrl = kale.url();
  const paidTitle = await kale.getByRole("heading", { level: 1 }).innerText();
  const paidBusiness = (await factsOf(kale)).match(/Business: ([^|]+) \|/)[1];
  check("a payment with no files says so", (await filesHead(kale)) === "Files (0)" && (await filesOf(kale).locator("p.muted").innerText()) === "No files have been added to this payment.", `${await filesHead(kale)} / ${await saysOf(filesOf(kale).locator("p.muted"))}`);
  await chooseFiles(kale, addFile(kale), [pngFile("Receipt 0042.png")]);
  check("the receipt is added to the payment from its page", (await eventually(async () => (await filesHead(kale)) === "Files (1)", 60000)) && (await fileRows(kale)).join(" || ") === `Receipt 0042.png / Photo · ${sizeOf(PHOTO_FILE)} · Added by Kale, ${today()}`, `${await filesHead(kale)} / ${(await fileRows(kale)).join(" || ")}`);
  await shot(kale, "p4-desktop-55-payment-files", { fullPage: true });
  await filesOf(kale).getByRole("link", { name: "Receipt 0042.png" }).click();
  await kale.getByRole("heading", { level: 1, name: "Receipt 0042.png", exact: true }).waitFor();
  check("the receipt's page names the payment, and it has the payment's business", (await rowsOf(recordLinks(kale))).join(" || ") === `${paidTitle} / Payment` && (await factsOf(kale)).includes(`| Business: ${paidBusiness} |`) && (await leadsTo(recordLinks(kale).getByRole("link", { name: paidTitle }))) === new URL(paidUrl).pathname, `${(await rowsOf(recordLinks(kale))).join(" || ")} / ${await factsOf(kale)}`);

  // A note: any Owner adds a file to it, also to a note someone else wrote.
  const fileLines = async (note) => (await linesOf(note.locator(".note-file"))).join(" | ");
  await kale.goto(`${BASE_URL}/daily-log/${signNoteDay}`);
  await signNote(kale).waitFor();
  check("under a note someone else wrote an Owner has Add file too, beside Sort, Add comment, Propose, To-do and Remove", (await noteActionsOf(signNote(kale))) === "Sort|Add comment|Propose|To-do|Add file|Remove", await noteActionsOf(signNote(kale)));
  await chooseFiles(kale, signNote(kale).getByRole("button", { name: /^Add file to / }), [pngFile("Bracket photo.png"), { name: "Bracket sizes.txt", mimeType: "text/plain", buffer: Buffer.from("12 inch, black\n") }]);
  check("files added to a note are listed under it, each a link to the document, with Take off", (await eventually(async () => (await fileLines(signNote(kale))) === `File: Bracket photo.png (Photo, ${sizeOf(PHOTO_FILE)}) / Take off | File: Bracket sizes.txt (Text, Under 1 KB) / Take off`, 60000)) && /^\/documents\/[0-9a-f-]{36}$/.test(await leadsTo(signNote(kale).getByRole("link", { name: "Bracket photo.png" }))), await fileLines(signNote(kale)));
  await signNote(kale).getByRole("button", { name: "Take off Bracket sizes.txt" }).click();
  check("Take off on a note asks first too", (await saysOf(signNote(kale).locator(".action-confirm p"))) === 'Take "Bracket sizes.txt" off this note? The file stays in Documents. To have it here again, it has to be added again.', await saysOf(signNote(kale).locator(".action-confirm p")));
  await answer(kale, "Take off");
  check("and then takes the file off the note", await eventually(async () => (await fileLines(signNote(kale))) === `File: Bracket photo.png (Photo, ${sizeOf(PHOTO_FILE)}) / Take off`), await fileLines(signNote(kale)));
  await shot(kale, "p4-desktop-56-note-files", { fullPage: true });
  await signNote(kale).getByRole("link", { name: "Bracket photo.png" }).click();
  await kale.getByRole("heading", { level: 1, name: "Bracket photo.png", exact: true }).waitFor();
  check("the document takes the note's business, and its page names the note with a link to its day", (await factsOf(kale)).includes("| Business: Coffee Shop |") && (await rowsOf(recordLinks(kale))).join(" || ") === `Note by Casey, ${addedOn(2)} / Note` && (await leadsTo(recordLinks(kale).locator(".title"))).startsWith(`/daily-log/${signNoteDay}`), `${await factsOf(kale)} / ${(await rowsOf(recordLinks(kale))).join(" || ")} / ${await leadsTo(recordLinks(kale).locator(".title"))}`);
  await goToSection(kale, "Facility and Buildout", "5.2 Signage");
  const discussed = (page) => page.locator(".discussion-box").getByRole("article", { name: /^Note by Casey/ }).filter({ hasText: "bracket size" });
  check("the note's file shows in the Discussion of its section too, where nothing is taken off", (await fileLines(discussed(kale))) === `File: Bracket photo.png (Photo, ${sizeOf(PHOTO_FILE)})` && (await discussed(kale).getByRole("button", { name: /Take off|Add file/ }).count()) === 0, await fileLines(discussed(kale)));
  await navOf(kale).getByRole("link", { name: "Today", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  check("a note's author has seven actions under it, Add file among them", (await noteActionsOf(snowNote(kale))) === "Sort|Add comment|Propose|To-do|Add file|Edit|Remove", await noteActionsOf(snowNote(kale)));

  // A proposal: supporting papers. They can no longer be taken off once it is decided.
  await kale.goto(`${BASE_URL}/daily-log/${signNoteDay}`);
  await signNote(kale).getByRole("link", { name: "Bracket size goes on every sign order" }).click();
  await kale.getByRole("heading", { level: 1, name: "Bracket size goes on every sign order" }).waitFor();
  const bracketProposalUrl = kale.url();
  check("a proposal's page has Files too, and shows the files of the notes it was made from", (await filesHead(kale)) === "Files (0)" && (await filesOf(kale).locator("p.muted").innerText()) === "No files have been added to this proposal." && (await fileLines(kale.getByRole("article", { name: /^Note by Casey/ }))) === `File: Bracket photo.png (Photo, ${sizeOf(PHOTO_FILE)})`, `${await filesHead(kale)} / ${await fileLines(kale.getByRole("article", { name: /^Note by Casey/ }))}`);
  check("a proposal's files have Choose from Documents too", (await chooseForm(kale).count()) === 1 && (await offeredDocuments(kale)).includes(PANEL_CHOICE()), (await offeredDocuments(kale).catch(() => ["no such box"])).join(" | "));
  const proposalStatus = await mainOf(kale).locator(".page-head").innerText();
  await chooseFiles(kale, addFile(kale), [pdfFile("Bracket sketch.pdf")]);
  check("a file added to a proposal is listed there, can be taken off while it is open, and changes nothing about the proposal itself", (await eventually(async () => (await filesHead(kale)) === "Files (1)", 60000)) && (await fileRows(kale)).join(" || ") === `Bracket sketch.pdf / PDF · ${sizeOf(LEASE_FILE)} · Added by Kale, ${today()}` && (await filesOf(kale).getByRole("button", { name: "Take off Bracket sketch.pdf" }).isVisible()) && (await mainOf(kale).locator(".page-head").innerText()) === proposalStatus && (await filesOf(kale).locator(".record-files-note").count()) === 0, `${await filesHead(kale)} / ${(await fileRows(kale)).join(" || ")}`);
  await kale.getByRole("button", { name: "Approve", exact: true }).click();
  await eventually(() => kale.getByRole("status").filter({ hasText: "Approved. It is official now." }).isVisible());
  check("once the proposal is decided its files stay with it: no Take off, and the page says why", (await eventually(async () => (await filesOf(kale).getByRole("button", { name: /^Take off/ }).count()) === 0)) && (await saysOf(filesOf(kale).locator(".record-files-note"))) === "This proposal has been decided, so its files stay with it. A file can no longer be taken off." && (await fileRows(kale)).length === 1 && (await addFile(kale).isVisible()), await saysOf(filesOf(kale).locator(".record-files-note")));
  await shot(kale, "p4-desktop-57-proposal-files", { fullPage: true });
  await filesOf(kale).getByRole("link", { name: "Bracket sketch.pdf" }).click();
  await kale.getByRole("heading", { level: 1, name: "Bracket sketch.pdf", exact: true }).waitFor();
  check("on the document's page too, the decided proposal is named without Take off", (await rowsOf(recordLinks(kale))).join(" || ") === "Bracket size goes on every sign order / Proposal" && (await recordLinks(kale).getByRole("button").count()) === 0 && (await leadsTo(recordLinks(kale).locator(".title"))) === new URL(bracketProposalUrl).pathname, (await rowsOf(recordLinks(kale))).join(" || "));

  // ------------------------------------------------------------------
  section("33. Documents in search");
  await searchFor(kale, "lease shop");
  const docHits = (page) => page.getByRole("region", { name: "Documents", exact: true });
  check("search finds a document by its name, says what it is, and leads to it", (await hitsOf(kale, "Documents")) === LEASE && plainSpaces(await saysOf(docHits(kale).locator("li p.muted"))) === `PDF · ${sizeOf(LEASE_FILE)} · Garden Center · Added by Kale, ${today()}` && (await leadsTo(docHits(kale).getByRole("link", { name: LEASE }))) === leasePath, `${await hitsOf(kale, "Documents")} / ${await saysOf(docHits(kale).locator("li p.muted"))}`);
  await searchFor(kale, "bracket");
  check("documents stand in a group of their own, after the other records, the newest first", (await hitsOf(kale, "Documents")) === "Bracket sketch.pdf|Bracket sizes.txt|Bracket photo.png" && (await mainOf(kale).getByRole("heading", { level: 2 }).allInnerTexts()).at(-1).startsWith("Documents"), `${await hitsOf(kale, "Documents")} / ${(await mainOf(kale).getByRole("heading", { level: 2 }).allInnerTexts()).join("|")}`);
  await shot(kale, "p4-desktop-58-search-documents", { fullPage: true });
  await searchFor(kale, "bracket", "&business=garden_center");
  check("the Business filter of search narrows documents as well", (await hitsOf(kale, "Documents")) === "no group" || !(await hitsOf(kale, "Documents")).includes("Bracket photo.png"), await hitsOf(kale, "Documents"));
  await searchFor(kale, "soup of the day");
  check("what is inside a file is not searched", (await hitsOf(kale, "Documents")) === "no group", await hitsOf(kale, "Documents"));
  await kale.goto(menuUrl);
  await mainOf(kale).getByRole("button", { name: "Remove", exact: true }).click();
  await kale.getByRole("button", { name: "Remove document", exact: true }).click();
  await docRemovedNotice.waitFor();
  await searchFor(kale, "menu board");
  check("a removed document is not found", (await hitsOf(kale, "Documents")) === "no group", await hitsOf(kale, "Documents"));
  check("the foot of the search page says that documents are found by their names", (await mainOf(kale).locator("p.muted.small").last().innerText()) === "Search covers section names, official text, proposals, notes and comments, and the records: to-dos, quotes, vendors, payments, order deadlines, the milestones of the timeline and the names of documents. Amounts are not searched, and neither is what is inside a file.", await mainOf(kale).locator("p.muted.small").last().innerText());
  // A removed document also leaves every record it was on, and comes back when restored.
  await kale.goto(paidUrl);
  await addFile(kale).waitFor();
  await filesOf(kale).getByRole("link", { name: "Receipt 0042.png" }).click();
  await kale.getByRole("heading", { level: 1, name: "Receipt 0042.png", exact: true }).waitFor();
  const receiptUrl = kale.url();
  await mainOf(kale).getByRole("button", { name: "Remove", exact: true }).click();
  await kale.getByRole("button", { name: "Remove document", exact: true }).click();
  await docRemovedNotice.waitFor();
  await kale.goto(paidUrl);
  await addFile(kale).waitFor();
  check("a removed document disappears from the record it was on", (await filesHead(kale)) === "Files (0)", await filesHead(kale));
  await kale.goto(receiptUrl);
  await docRemovedNotice.getByRole("button", { name: "Restore" }).click();
  await editLink(kale).waitFor();
  await kale.goto(paidUrl);
  await addFile(kale).waitFor();
  check("and is back there when it is restored", (await filesHead(kale)) === "Files (1)" && (await fileRows(kale))[0].startsWith("Receipt 0042.png / "), `${await filesHead(kale)}`);

  // ------------------------------------------------------------------
  section("34. An Advisor opens every file and uploads nothing");
  await navOf(karen).getByRole("link", { name: "Documents", exact: true }).click();
  await karen.getByRole("heading", { level: 1, name: "Documents", exact: true }).waitFor();
  await openDocuments(kale);
  check("an Advisor sees the whole library, with its search box, filters and orders, and no Upload, no Rename and no Removed fold", (await namesOf(docList(karen))) === (await namesOf(docList(kale))) && (await namesOf(docList(karen))).includes(LEASE) && (await controlsOf(karen)) === "input:Search documents by name|button:Search|select:business|select:section|button:Apply" && (await ownerControls(karen)) === 0 && (await mainOf(karen).locator("input[type=file]").count()) === 0 && (await fold(karen, "Removed").count()) === 0 && (await sortWords(karen)) === (await sortWords(kale)), `${await controlsOf(karen)} / ${await namesOf(docList(karen))}`);
  await shot(karen, "p4-desktop-59-advisor-documents", { fullPage: true });
  await openDocument(karen, LEASE);
  check("she opens a document: the PDF is drawn, and Download is there", (await pageDrawn(karen, "Page 1 of 2")) && (await darkDots(karen)) > 1000 && (await leadsTo(mainOf(karen).getByRole("link", { name: "Download", exact: true }))) === `${leasePath}/file?download=1`, `${await saysOf(pdfStatus(karen))}`);
  served = await karen.request.get(`${BASE_URL}${leasePath}/file?download=1`);
  check("she can download the file itself", served.status() === 200 && Buffer.compare(await served.body(), LEASE_FILE) === 0, `${served.status()}`);
  check("its page shows her the facts and where it is used, with nothing to change: no Edit, Remove, Link or Take off", (await controlsOf(karen)) === "button:Previous page|button:Next page" && (await ownerControls(karen)) === 0 && (await linksOf(sectionLinks(karen))) === "5.2 Signage" && (await factsOf(karen)).startsWith("Type: PDF | "), `${await controlsOf(karen)} / ${await factsOf(karen)}`);
  await shot(karen, "p4-desktop-60-advisor-document", { fullPage: true });
  landed = await landsOn(`${leaseUrl}/edit`);
  check("the address of a document's edit form sends her back to its page", landed === `${leasePath} ${LEASE} (0 forms)`, landed);
  // (Asked for without opening them in her browser: a page that is not there is reported there as an error.)
  const menuPage = await karen.request.get(menuUrl);
  served = await karen.request.get(`${BASE_URL}${menuPath}/file`);
  check("a removed document is not there for her: neither its page nor its file", menuPage.status() === 404 && (await menuPage.text()).includes("Page not found") && !(await menuPage.text()).includes("Menu board") && served.status() === 404 && (await kale.request.get(menuUrl)).status() === 200, `${menuPage.status()} / ${served.status()}`);
  await karen.goto(wiringQuoteUrl);
  await karen.getByRole("heading", { level: 1, name: "Patio wiring", exact: true }).waitFor();
  check("on a quote she sees its files and can open them, with no Add file and no Take off", (await filesHead(karen)) === "Files (1)" && (await fileRows(karen)).join(" || ") === W_QUOTE_FILE() && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0 && (await mainOf(karen).locator("input[type=file]").count()) === 0, `${await filesHead(karen)} / ${await controlsOf(karen)}`);
  await karen.goto(paidUrl);
  await karen.getByRole("heading", { level: 1, name: paidTitle }).waitFor();
  check("the same on a payment", (await filesHead(karen)) === "Files (1)" && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, `${await filesHead(karen)} / ${await controlsOf(karen)}`);
  await karen.goto(comparedUrl);
  await karen.getByRole("heading", { level: 1 }).filter({ hasText: /lighted sign/i }).waitFor();
  check("and on the side-by-side page", (await compareFiles(karen)) === comparedFiles && (await controlsOf(karen)) === "", await compareFiles(karen));
  await karen.goto(bracketProposalUrl);
  await karen.getByRole("heading", { level: 1, name: "Bracket size goes on every sign order" }).waitFor();
  check("on a proposal she sees its files, with no Add file", (await filesHead(karen)) === "Files (1)" && (await mainOf(karen).getByRole("button", { name: /Add file|Take off/ }).count()) === 0 && (await mainOf(karen).locator("input[type=file]").count()) === 0 && (await filesOf(karen).locator(".record-files-note").count()) === 0, await filesHead(karen));
  check("and no Choose from Documents, as on a quote and a payment", (await chooseForm(karen).count()) === 0 && (await ownerControls(karen)) === 0);
  await karen.goto(`${BASE_URL}/daily-log/${signNoteDay}`);
  await signNote(karen).waitFor();
  check("under a note she sees its file, and has no Add file and no Take off", (await fileLines(signNote(karen))) === `File: Bracket photo.png (Photo, ${sizeOf(PHOTO_FILE)})` && (await noteActionsOf(signNote(karen))) === "Add comment" && (await mainOf(karen).locator("input[type=file]").count()) === 0, `${await fileLines(signNote(karen))} / ${await noteActionsOf(signNote(karen))}`);
  await goToSection(karen, "Facility and Buildout", "5.2 Signage");
  await searchFor(karen, "lease shop");
  check("search finds documents for her as well", (await hitsOf(karen, "Documents")) === LEASE, await hitsOf(karen, "Documents"));
  // Her browser sends a file to the app's own address all the same: it is refused.
  const sendFrom = (page) =>
    page.evaluate(async () => {
      const answer = await fetch(`/documents/upload?key=${"a".repeat(32)}`, { method: "PUT", body: new Blob(["%PDF-1.4 not for keeping"]) });
      return `${answer.status} ${await answer.text()}`;
    });
  check("ADVISOR: a file sent from her browser all the same is refused in a sentence, and nothing is kept", (await sendFrom(karen)) === '200 {"ok":false,"error":"You don\'t have permission to do that."}', await sendFrom(karen));
  const stranger = await browser.newContext();
  served = await stranger.request.get(`${BASE_URL}${leasePath}/file`);
  const strangerPage = await stranger.newPage();
  await strangerPage.goto(leaseUrl);
  check("nothing is public: someone who is not signed in gets neither the file nor its page", served.status() === 401 && new URL(strangerPage.url()).pathname === "/login", `${served.status()} / ${strangerPage.url()}`);
  await stranger.close();

  // ------------------------------------------------------------------
  section("35. Documents in the activity log");
  await navOf(kale).getByRole("link", { name: "Settings" }).click();
  await kale.getByRole("heading", { level: 1, name: "Settings" }).waitFor();
  await kale.getByRole("link", { name: "See every change, who made it and when" }).click();
  await kale.getByRole("heading", { level: 1, name: "Activity log" }).waitFor();
  const docLines = [];
  for (let turn = 0; turn < 4; turn += 1) {
    docLines.push(...(await kale.getByRole("list", { name: "Activity" }).getByRole("listitem").allInnerTexts()));
    const older = kale.getByRole("link", { name: "Older", exact: true });
    if ((await older.count()) === 0) break;
    const from = kale.url();
    await older.click();
    await eventually(() => kale.url() !== from);
    await kale.getByRole("list", { name: "Activity" }).waitFor();
    await kale.waitForTimeout(400);
  }
  const docLogged = (who, sentence) => docLines.some((entry) => new RegExp(`^${DATE_TIME} · ${who}\\n+${escapeRe(sentence)}$`).test(entry));
  const expectedDocLines = [
    ["Kale", 'Restored the document "Receipt 0042.png"'],
    ["Kale", 'Removed the document "Receipt 0042.png"'],
    ["Kale", 'Added the document "Bracket sketch.pdf" to the proposal: Bracket size goes on every sign order'],
    ["Kale", `Took the document "Bracket sizes.txt" off a note from ${addedOn(2)}`],
    ["Kale", `Added the document "Bracket photo.png" to a note from ${addedOn(2)}`],
    ["Kale", `Added the document "Receipt 0042.png" to the payment of ${paidTitle}`],
    ["Kale", `Took the document "Panel photo.png" off the quote "Patio wiring" (Sam Ortega, Northside Electric)`],
    ["Kale", `Added the document "Panel photo.png" to the quote "Patio wiring" (Sam Ortega, Northside Electric)`],
    ["Kale", 'Restored the document "Menu board.txt"'],
    ["Kale", 'Removed the document "Menu board.txt"'],
    ["Kale", `Took the document "${LEASE}" off 5.1 Construction`],
    ["Kale", `Linked the document "${LEASE}" to 5.2 Signage`],
    ["Casey", `Renamed the document "Shop lease.pdf" to "${LEASE}", and changed its business`],
    ["Kale", `Renamed the document "${LEASE}" to "Shop lease.pdf"`],
    ["Kale", `Renamed the document "Lease, signed.pdf" to "${LEASE}", and changed its business`],
    ["Kale", 'Added the document "Menu board.txt"'],
    ["Kale", `Renamed the document "apron sizes.csv" to "${APRONS}"`],
    ["Kale", `Renamed the document "IMG_0001.png" to "${RECEIPT}"`],
    ["Kale", 'Added the document "IMG_0001.png"'],
    ["Kale", 'Added the document "Lease, signed.pdf"'],
  ];
  const docNotLogged = expectedDocLines.filter(([who, sentence]) => !docLogged(who, sentence)).map(([, sentence]) => sentence);
  check("uploading, renaming, changing, linking, taking off, removing and restoring each leave a line that says what happened", docNotLogged.length === 0, `missing: ${docNotLogged.join(" | ")} // newest: ${docLines.slice(0, 30).join(" | ")}`);
  check("a file that was refused left no line", !docLines.some((entry) => entry.includes("page.html") || entry.includes("Site survey")));
  await kale.goto(`${BASE_URL}/`);
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();

  // ------------------------------------------------------------------
  section("36. A picture inside a note and a comment");
  // Pictures made for this run: a wide one, a tall one and two small ones that differ.
  const WIDE_PICTURE = makePng(1200, 300, [190, 205, 215]);
  const TALL_PICTURE = makePng(300, 1400, [120, 160, 140]);
  const SAMPLE_PICTURE = makePng(240, 160, [215, 200, 190]);
  const SWATCH_PICTURE = makePng(200, 200, [170, 190, 210]);
  const STILL_SENDING = "A picture is still being sent. Wait a moment, then save.";
  const STAYS = "This picture is shown in text, so it stays in Documents.";
  const notAPicture = (name) => `"${name}" cannot be shown inside text, so it was not added. Choose a photo or a screenshot. Any other file can be added with Upload in Documents.`;
  const FILE_ADDRESS = new RegExp(`^/documents/${ID}/file$`);
  /**
   * Wait until every picture in a text has arrived (or failed), and say how
   * wide each file is: 0 is a picture that could not be loaded. Asked before
   * any position is read and before a picture of the page is taken.
   */
  const picturesDrawn = async (scope) => {
    let widths = [];
    await eventually(async () => {
      widths = await scope.locator("img[data-document-id]").evaluateAll((all) =>
        all.map((img) => {
          img.loading = "eager";
          return img.complete ? img.naturalWidth : -1;
        }),
      );
      return widths.every((wide) => wide >= 0);
    }, 20000);
    return widths.join("|");
  };
  /** The pictures of a text: where each one's file comes from, with the id written as "ID". */
  const pictureAddresses = async (scope) => (await scope.locator("img").evaluateAll((all) => all.map((img) => img.getAttribute("src")))).map((src) => (FILE_ADDRESS.test(src) ? "file of a document" : src)).join("|");
  /** What an editor's text is made of, block by block: P with its words, IMG for a picture. */
  const blocksOf = async (box) => (await box.evaluate((el) => [...el.children].filter((child) => !child.classList.contains("rt-sending")).map((child) => (child.tagName === "IMG" ? "IMG" : `${child.tagName}:${child.textContent}`)))).join("|");
  const pictureTool = (scope) => scope.getByRole("button", { name: "Add a picture" });
  const removePicture = (scope) => scope.getByRole("button", { name: "Take this picture out of the text" });
  const sendingLine = (scope) => scope.locator(".rt-sending");
  /** Hold back every file a page sends until `release()` is called. */
  const holdUploads = async (page) => {
    let open = () => {};
    const gate = new Promise((resolve) => (open = resolve));
    await page.route("**/documents/upload**", async (route) => {
      if (route.request().method() === "PUT") await gate;
      // (A file the person gave up meanwhile is no longer on its way: there is nothing to let through.)
      await route.fallback().catch(() => {});
    });
    return async () => {
      open();
      await page.waitForTimeout(300);
      await page.unroute("**/documents/upload**");
    };
  };
  /** Hold back the next file a page sends, then have it refused with a sentence (as the app refuses one) when `answer()` is called. */
  const refuseUpload = async (page, sentence) => {
    let open = () => {};
    const gate = new Promise((resolve) => (open = resolve));
    await page.route("**/documents/upload**", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await gate;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false, error: sentence }) }).catch(() => {});
    });
    return async () => {
      open();
      await page.waitForTimeout(300);
      await page.unroute("**/documents/upload**");
    };
  };
  /** Drop files onto a text box, as from the computer's folders. */
  const dropOn = (box, files) =>
    box.evaluate(
      (el, given) => {
        const data = new DataTransfer();
        for (const file of given) data.items.add(new File([Uint8Array.from(atob(file.base64), (letter) => letter.charCodeAt(0))], file.name, { type: file.type }));
        const rect = el.getBoundingClientRect();
        const at = { clientX: rect.left + 30, clientY: rect.bottom - 12, dataTransfer: data, bubbles: true, cancelable: true };
        el.dispatchEvent(new DragEvent("dragover", at));
        return !el.dispatchEvent(new DragEvent("drop", at));
      },
      files.map((file) => ({ name: file.name, type: file.mimeType, base64: file.buffer.toString("base64") })),
    );
  const todayLog = () => `${BASE_URL}/daily-log/${dateKey(new Date())}`;
  const noteWith = (page, words) => page.getByRole("article", { name: /^Note by / }).filter({ hasText: words });
  const documentCount = async (page) => {
    await openList(page, "/documents", "Documents");
    return (await rowsOf(docList(page))).length;
  };
  const openDoc = async (page, name) => {
    await openList(page, "/documents", "Documents");
    await openDocument(page, name);
  };
  const documentsBefore = await documentCount(kale);

  await kale.goto(todayLog());
  const entry = kale.locator(".note-entry");
  const noteBox = kale.getByRole("textbox", { name: "New note" });
  /** The box for a new note, open: it stays open after a save, for the next note. */
  const openNoteBox = async (page) => {
    const box = page.getByRole("textbox", { name: "New note" });
    const add = page.getByRole("button", { name: "Add note" });
    await eventually(async () => (await box.count()) + (await add.count()) > 0);
    if ((await box.count()) === 0) await add.click();
    await box.waitFor();
  };
  /** The formatting buttons of a small text box, shown (they are behind "Formatting"). */
  const showTools = async (scope) => {
    if ((await scope.getByRole("toolbar", { name: "Formatting" }).count()) === 0) await scope.getByRole("button", { name: "Formatting" }).click();
    await scope.getByRole("toolbar", { name: "Formatting" }).waitFor();
  };
  await openNoteBox(kale);
  await noteBox.click();
  await kale.keyboard.type("Paint sample for the patio wall.");
  check("in a note's box the Picture button is behind Formatting, like every other one", (await pictureTool(entry).count()) === 0);
  await entry.getByRole("button", { name: "Formatting" }).click();
  check("Formatting shows Picture after Table, in words", (await entry.getByRole("toolbar", { name: "Formatting" }).getByRole("button").allInnerTexts()).join("|").includes("|Table|Picture|Undo|"), (await entry.getByRole("toolbar", { name: "Formatting" }).getByRole("button").allInnerTexts()).join("|"));
  check("the chooser it opens takes one photo or screenshot, and does not go straight to the camera", (await entry.locator('input[type="file"]').evaluate((input) => `${input.accept} / ${input.multiple} / ${input.hasAttribute("capture")}`)) === "image/jpeg,image/png,image/webp / false / false", await entry.locator('input[type="file"]').evaluate((input) => `${input.accept} / ${input.multiple} / ${input.hasAttribute("capture")}`));
  let release = await holdUploads(kale);
  let sentForText = await filesSentWhile(kale, async () => {
    await chooseFiles(kale, pictureTool(entry), [pngFile("Patio wall.png", WIDE_PICTURE)]);
    await sendingLine(entry).waitFor();
    check("while the picture is on its way a line says so, and the text holds no picture yet", (await sendingLine(entry).innerText()) === "Sending picture…" && (await sendingLine(entry).getAttribute("role")) === "status" && (await noteBox.locator("img").count()) === 0 && (await blocksOf(noteBox)).startsWith("P:Paint sample for the patio wall."), `${await saysOf(sendingLine(entry))} / ${await blocksOf(noteBox)}`);
    check("Picture cannot be pressed a second time meanwhile", await pictureTool(entry).isDisabled());
    await shot(kale, "p4-desktop-63-note-picture-sending");
    await release();
    await noteBox.locator("img").waitFor();
  });
  check("then the picture stands in the text on a line of its own, and the line is gone", (await blocksOf(noteBox)) === "P:Paint sample for the patio wall.|IMG|P:" && (await sendingLine(entry).count()) === 0, await blocksOf(noteBox));
  check("one file was sent, and the text refers to it by its document: no picture data in the text", sentForText === 1 && (await pictureAddresses(noteBox)) === "file of a document", `${sentForText} / ${await pictureAddresses(noteBox)}`);
  check("what the device keeps of the unsaved note holds the picture as an id only", await eventually(async () => {
    const kept = await kale.evaluate(() => Object.entries(window.localStorage).filter(([key]) => key.startsWith("ppf:draft:")).map(([, value]) => value).join(""));
    return kept.includes('"type":"picture"') && !kept.includes("data:") && !kept.includes("blob:") && !kept.includes("/file");
  }));
  await picturesDrawn(noteBox);
  await entry.getByRole("button", { name: "Save", exact: true }).click();
  const paintNote = noteWith(kale, "Paint sample for the patio wall.");
  await paintNote.locator(".rich img").waitFor();
  check("the saved note shows its picture, loaded", (await picturesDrawn(paintNote)) === "1200", await picturesDrawn(paintNote));
  const drawnSize = async (img) => img.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const text = el.closest(".rich, .ProseMirror, .diff").getBoundingClientRect();
    return { wide: Math.round(box.width), tall: Math.round(box.height), room: Math.round(text.width), screen: window.innerHeight };
  });
  let size = await drawnSize(paintNote.locator(".rich img"));
  check("a wide picture is no wider than the text, and keeps its shape", size.wide <= size.room && size.wide > 200 && Math.abs(size.wide / size.tall - 4) < 0.1, JSON.stringify(size));
  check("the picture is read out as Picture, cannot be dragged, and is a link to its document's page", (await paintNote.locator(".rich img").getAttribute("alt")) === "Picture" && (await paintNote.locator(".rich img").getAttribute("draggable")) === "false" && new RegExp(`^/documents/${ID}$`).test(await leadsTo(paintNote.locator(".rich a.rt-picture"))), await leadsTo(paintNote.locator(".rich a.rt-picture")));
  await shot(kale, "p4-desktop-64-note-with-picture", { fullPage: true });

  // A comment with a picture, and a note that is only a picture.
  await paintNote.getByRole("button", { name: /^Add comment to / }).click();
  const commentBox = paintNote.getByRole("textbox", { name: /^Comment on / });
  await commentBox.waitFor();
  await commentBox.click();
  await kale.keyboard.type("The darker one is this.");
  await showTools(paintNote);
  await chooseFiles(kale, pictureTool(paintNote), [pngFile("Darker sample.png", SAMPLE_PICTURE)]);
  await commentBox.locator("img").waitFor();
  await kale.keyboard.type("Typed straight after.");
  check("the cursor is on the line under a picture just added: words typed next do not replace it", (await blocksOf(commentBox)) === "P:The darker one is this.|IMG|P:Typed straight after." && (await removePicture(paintNote).count()) === 0, await blocksOf(commentBox));
  await paintNote.getByRole("button", { name: "Save comment" }).click();
  const paintComments = paintNote.getByRole("list", { name: /^Comments on / });
  await paintComments.locator("img").waitFor();
  check("a comment takes a picture too, at its own size when it is small", (await picturesDrawn(paintComments)) === "240" && (await drawnSize(paintComments.locator("img"))).wide === 240, `${await picturesDrawn(paintComments)} / ${JSON.stringify(await drawnSize(paintComments.locator("img")))}`);
  await openNoteBox(kale);
  await showTools(entry);
  await chooseFiles(kale, pictureTool(entry), [pngFile("Only a picture.png", SWATCH_PICTURE)]);
  await noteBox.locator("img").waitFor();
  await entry.getByRole("button", { name: "Save", exact: true }).click();
  check("a note that is only a picture can be saved", await eventually(async () => (await kale.locator("article .rich img").count()) === 3 && (await blocksOf(noteBox)) === "P:"), `${await kale.locator("article .rich img").count()} pictures`);

  // In Documents each is there once; its page says where it is shown and has no Remove.
  check("each picture is in Documents once, under its file's name", (await documentCount(kale)) === documentsBefore + 3, `${await documentCount(kale)} against ${documentsBefore}`);
  check("and their names are in the list", (await namesOf(docList(kale))).split("|").filter((name) => ["Patio wall.png", "Darker sample.png", "Only a picture.png"].includes(name)).length === 3, await namesOf(docList(kale)));
  await kale.goto(todayLog());
  await paintNote.locator(".rich > a.rt-picture, .rich a.rt-picture").first().click();
  await kale.getByRole("heading", { level: 1, name: "Patio wall.png" }).waitFor();
  const shownInText = (page) => page.getByRole("region", { name: /^Shown in text/ });
  const shownRows = async (page) => (await rowsOf(shownInText(page).getByRole("list"))).join(" || ");
  check("a click on the picture opens its document's page, which says which text shows it", (await saysOf(shownInText(kale).getByRole("heading", { level: 2 }))) === "Shown in text (1)" && (await shownRows(kale)).startsWith(`Note by Kale, ${today()}`) && (await leadsTo(shownInText(kale).getByRole("link"))).startsWith(`/daily-log/${dateKey(new Date())}#note-`), `${await saysOf(shownInText(kale).getByRole("heading", { level: 2 }))} / ${await shownRows(kale)} / ${await leadsTo(shownInText(kale).getByRole("link"))}`);
  check("a picture that a text shows has no Remove: a sentence says why in its place", (await mainOf(kale).getByRole("button", { name: /^Remove/ }).count()) === 0 && (await saysOf(mainOf(kale).locator(".stays-in-documents"))) === STAYS && (await editLink(kale).count()) === 1, await saysOf(mainOf(kale).locator(".stays-in-documents")));
  await shot(kale, "p4-desktop-65-document-shown-in-text", { fullPage: true });
  await openDoc(kale, "Darker sample.png");
  check("the comment's picture names the comment and its note", (await shownRows(kale)).startsWith(`Comment by Kale on the note by Kale, ${today()}`), await shownRows(kale));
  await openDoc(kale, "Front counter.png");
  check("a photo that no text shows keeps its Remove and has no such part", (await shownInText(kale).count()) === 0 && (await mainOf(kale).getByRole("button", { name: /^Remove/ }).count()) === 1 && (await mainOf(kale).locator(".stays-in-documents").count()) === 0);

  // ------------------------------------------------------------------
  section("37. A picture that is refused, held back, taken out or thrown away leaves the words alone");
  await kale.goto(todayLog());
  await openNoteBox(kale);
  await noteBox.click();
  await kale.keyboard.type("Words typed before the file.");
  await showTools(entry);
  await chooseFiles(kale, pictureTool(entry), [{ name: "not really.png", mimeType: "image/png", buffer: Buffer.from("Only words in here, whatever the name says.\n") }]);
  check("a file that only has a picture's name is refused with the reason, and the words are still there", (await eventually(async () => (await alertText(entry)) === '"not really.png" is not a kind of file the app keeps, so it was not kept. It keeps PDFs, photos, Word files, Excel and other spreadsheet files, and plain text files.')) && (await blocksOf(noteBox)) === "P:Words typed before the file." && (await sendingLine(entry).count()) === 0, `${await alertText(entry)} / ${await blocksOf(noteBox)}`);
  // (A browser that calls a text file a picture: the app decides from the file itself.)
  await chooseFiles(kale, pictureTool(entry), [{ name: "price list.txt", mimeType: "image/png", buffer: Buffer.from("Soil, 40 bags\nPots, 12\n") }]);
  check("a file the app keeps but that is not a picture is refused for text, with its own sentence", (await eventually(async () => (await alertText(entry)) === notAPicture("price list.txt"))) && (await blocksOf(noteBox)) === "P:Words typed before the file." && (await sendingLine(entry).count()) === 0, `${await alertText(entry)} / ${await blocksOf(noteBox)}`);
  const sentPdf = await filesSentWhile(kale, async () => {
    await chooseFiles(kale, pictureTool(entry), [pdfFile("Lease by mistake.pdf")]);
    await eventually(async () => (await alertText(entry)) === notAPicture("Lease by mistake.pdf"));
  });
  check("a PDF chosen by mistake is refused before any of it is sent", sentPdf === 0 && (await alertText(entry)) === notAPicture("Lease by mistake.pdf") && (await blocksOf(noteBox)) === "P:Words typed before the file.", `${sentPdf} sent / ${await alertText(entry)}`);
  check("neither left a document behind", (await documentCount(kale)) === documentsBefore + 3, `${await documentCount(kale)}`);

  // Save pressed while a picture is still on its way.
  await kale.goto(todayLog());
  check("the words typed came back from the device", (await eventually(async () => (await noteBox.count()) === 1 && (await blocksOf(noteBox)) === "P:Words typed before the file.")), await blocksOf(noteBox).catch(() => "no box"));
  await showTools(entry);
  release = await holdUploads(kale);
  await chooseFiles(kale, pictureTool(entry), [pngFile("Held back.png", SAMPLE_PICTURE)]);
  await sendingLine(entry).waitFor();
  const sentEarly = await sentWhile(kale, () => entry.getByRole("button", { name: "Save", exact: true }).click());
  check("Save pressed while a picture is on its way saves nothing and says to wait", sentEarly === 0 && (await alertText(entry)) === STILL_SENDING && (await noteWith(kale, "Words typed before the file.").count()) === 0, `${sentEarly} sent / ${await alertText(entry)}`);
  const keptMeanwhile = await kale.evaluate(() => Object.entries(window.localStorage).filter(([key]) => key.startsWith("ppf:draft:")).map(([, value]) => value).join(""));
  check("the line that says a picture is on its way is not part of the text kept on the device", !keptMeanwhile.includes("Sending") && !keptMeanwhile.includes('"picture"'), keptMeanwhile.slice(0, 200));
  await release();
  await noteBox.locator("img").waitFor();
  check("once it has arrived the picture is in the text", (await blocksOf(noteBox)) === "P:Words typed before the file.|IMG|P:", await blocksOf(noteBox));

  // Remove picture, and Undo.
  await noteBox.locator("img").click();
  check("a click on a picture in the box selects it and shows Remove picture", (await removePicture(entry).isVisible()) && (await entry.getByRole("toolbar", { name: "Picture" }).innerText()).replace(/\s+/g, " ") === "Picture: Remove picture" && (await noteBox.locator("img").evaluate((img) => getComputedStyle(img).outlineColor)) === TEAL, `${await saysOf(entry.getByRole("toolbar", { name: "Picture" }))} / ${await noteBox.locator("img").evaluate((img) => getComputedStyle(img).outlineColor)}`);
  await shot(kale, "p4-desktop-66-picture-selected");
  // (A person takes longer than this; changes made within half a second count as one for Undo.)
  await kale.waitForTimeout(700);
  await removePicture(entry).click();
  check("Remove picture takes it out of the text and leaves the words", (await blocksOf(noteBox)) === "P:Words typed before the file.|P:" && (await removePicture(entry).count()) === 0, await blocksOf(noteBox));
  await entry.getByRole("button", { name: "Undo", exact: true }).click();
  check("Undo brings it back", (await blocksOf(noteBox)) === "P:Words typed before the file.|IMG|P:", await blocksOf(noteBox));
  // The page is loaded again: the copy on the device comes back with its picture.
  await kale.waitForTimeout(700);
  await kale.goto(todayLog());
  await noteBox.locator("img").waitFor();
  check("after the page is loaded again the unsaved note comes back with its picture, loaded", (await blocksOf(noteBox)) === "P:Words typed before the file.|IMG|P:" && (await picturesDrawn(noteBox)) === "240", `${await blocksOf(noteBox)} / ${await picturesDrawn(noteBox)}`);
  // Throw away while a second picture is on its way: nothing arrives in the next note.
  await showTools(entry);
  release = await holdUploads(kale);
  await chooseFiles(kale, pictureTool(entry), [pngFile("Never used.png", SWATCH_PICTURE)]);
  await sendingLine(entry).waitFor();
  await entry.getByRole("button", { name: "Cancel", exact: true }).click();
  await entry.getByRole("button", { name: "Throw away" }).click();
  await kale.getByRole("button", { name: "Add note" }).waitFor();
  await release();
  await openNoteBox(kale);
  await kale.waitForTimeout(800);
  check("a note thrown away while a picture was on its way: the next note starts empty, with no picture", (await noteBox.locator("img").count()) === 0 && (await noteBox.innerText()).trim() === "", await blocksOf(noteBox));

  // The place of a picture on its way is deleted: that picture is given up, and nothing waits for it.
  const LEAVE_OUT = "Leave the picture out";
  const leaveOut = (scope) => scope.getByRole("button", { name: LEAVE_OUT, exact: true });
  await noteBox.click();
  await kale.keyboard.type("First line to delete.");
  await kale.keyboard.press("Enter");
  await kale.keyboard.type("Second line to delete.");
  await kale.keyboard.press("Control+Home");
  await showTools(entry);
  release = await holdUploads(kale);
  await chooseFiles(kale, pictureTool(entry), [pngFile("Deleted place.png", SWATCH_PICTURE)]);
  await sendingLine(entry).waitFor();
  check("(while a picture is on its way Picture cannot be pressed)", await pictureTool(entry).isDisabled());
  await noteBox.click();
  await kale.keyboard.press("Control+A");
  await kale.keyboard.press("Backspace");
  check("when the place of a picture on its way is deleted, its line goes and Picture can be pressed again", (await eventually(async () => (await sendingLine(entry).count()) === 0 && (await pictureTool(entry).isEnabled()))) && (await blocksOf(noteBox)) === "P:", `${await sendingLine(entry).count()} lines / ${await blocksOf(noteBox)}`);
  await kale.keyboard.type("Saved without its picture.");
  const savedGivenUp = await sentWhile(kale, () => entry.getByRole("button", { name: "Save", exact: true }).click());
  await noteWith(kale, "Saved without its picture.").waitFor();
  await release();
  await kale.waitForTimeout(800);
  check("and Save goes through without waiting for that picture, which never arrives", savedGivenUp >= 1 && (await noteWith(kale, "Saved without its picture.").locator("img").count()) === 0 && (await noteBox.locator("img").count()) === 0 && (await noteBox.innerText()).trim() === "", `${savedGivenUp} sent / ${await blocksOf(noteBox)}`);

  // A picture that is stuck on its way: a second one is refused in words, and the first can be left out.
  await noteBox.click();
  await kale.keyboard.type("The signal is poor out here.");
  await showTools(entry);
  release = await holdUploads(kale);
  await chooseFiles(kale, pictureTool(entry), [pngFile("Stuck on its way.png", SAMPLE_PICTURE)]);
  await sendingLine(entry).waitFor();
  check("the way out is not offered before Save has been refused", (await leaveOut(entry).count()) === 0);
  // (The first picture's own request has gone out before the second is counted.)
  await kale.waitForTimeout(900);
  let droppedSecond = false;
  const sentSecond = await filesSentWhile(kale, async () => {
    droppedSecond = await dropOn(noteBox, [pngFile("second while sending.png", SWATCH_PICTURE)]);
    await kale.waitForTimeout(500);
  });
  check("a second picture dropped while one is on its way is not sent, and a line says to add them one at a time", droppedSecond && sentSecond === 0 && (await alertText(entry)) === "Add pictures one at a time." && (await sendingLine(entry).count()) === 1, `${droppedSecond} / ${sentSecond} sent / ${await alertText(entry)} / ${await sendingLine(entry).count()} lines`);
  await entry.getByRole("button", { name: "Save", exact: true }).click();
  check("Save refused for a picture on its way offers to leave the picture out, right under the sentence", (await alertText(entry)) === STILL_SENDING && (await leaveOut(entry).isVisible()) && (await leaveOut(entry).evaluate((el) => el.getBoundingClientRect().top)) >= (await entry.getByRole("alert").evaluate((el) => el.getBoundingClientRect().bottom)), await alertText(entry));
  await shot(kale, "p4-desktop-66b-picture-stuck-leave-out");
  await leaveOut(entry).click();
  check("Leave the picture out takes the line, the sentence and the button away, and leaves the words", (await sendingLine(entry).count()) === 0 && (await entry.getByRole("alert").count()) === 0 && (await leaveOut(entry).count()) === 0 && (await blocksOf(noteBox)) === "P:The signal is poor out here." && (await pictureTool(entry).isEnabled()), `${await sendingLine(entry).count()} lines / ${await alertText(entry)} / ${await blocksOf(noteBox)}`);
  await entry.getByRole("button", { name: "Save", exact: true }).click();
  await noteWith(kale, "The signal is poor out here.").waitFor();
  await release();
  await kale.waitForTimeout(800);
  check("the note is then saved without it, and the picture does not appear when its sending is let go", (await noteWith(kale, "The signal is poor out here.").locator("img").count()) === 0 && (await noteBox.locator("img").count()) === 0 && (await noteBox.innerText()).trim() === "", await blocksOf(noteBox));

  // A picture that is refused while the person types on: the reason stays until the next picture.
  const REFUSED_LATE = "That file did not arrive whole, so it was not kept. Add it again.";
  await noteBox.click();
  await kale.keyboard.type("Typing while it is sent");
  await showTools(entry);
  release = await refuseUpload(kale, REFUSED_LATE);
  await chooseFiles(kale, pictureTool(entry), [pngFile("Refused late.png", SAMPLE_PICTURE)]);
  await sendingLine(entry).waitFor();
  await noteBox.locator("p").first().click();
  await kale.waitForTimeout(300);
  await kale.keyboard.press("Control+End");
  await kale.keyboard.type(", and on");
  await release();
  check("a picture refused while the person types: its line goes and the reason is said", (await eventually(async () => (await alertText(entry)) === REFUSED_LATE)) && (await sendingLine(entry).count()) === 0 && (await noteBox.locator("img").count()) === 0, `${await alertText(entry)} / ${await blocksOf(noteBox)}`);
  await kale.keyboard.type(" and on.");
  await kale.waitForTimeout(600);
  check("the reason is still there after the next keys pressed, and the words are all there", (await alertText(entry)) === REFUSED_LATE && (await noteBox.innerText()).trim() === "Typing while it is sent, and on and on.", `${await alertText(entry)} / ${await blocksOf(noteBox)}`);
  await chooseFiles(kale, pictureTool(entry), [pdfFile("Not a picture either.pdf")]);
  check("the next picture chosen takes the old reason away (it gets its own)", await eventually(async () => (await alertText(entry)) === notAPicture("Not a picture either.pdf")), await alertText(entry));
  await entry.getByRole("button", { name: "Cancel", exact: true }).click();
  await entry.getByRole("button", { name: "Throw away" }).click();
  await kale.getByRole("button", { name: "Add note" }).waitFor();
  await openNoteBox(kale);
  await entry.getByRole("button", { name: "Cancel", exact: true }).click();

  // Official text: Picture is one press away; a chooser that is closed again changes nothing.
  await goToSection(kale, "Equipment and Technology", "6.2 Coffee Equipment");
  const equipmentUrl = kale.url();
  const officialBox = (page) => page.getByRole("textbox", { name: "Official text" });
  const officialPart = (page) => page.getByRole("region", { name: "Official", exact: true });
  await kale.getByRole("button", { name: "Edit official" }).click();
  await officialBox(kale).waitFor();
  await officialBox(kale).click();
  await kale.keyboard.type("The grinder is cleaned every night.");
  await officialPart(kale).getByRole("button", { name: "Save as official" }).click();
  await kale.getByRole("button", { name: "Edit official" }).waitFor();
  await kale.getByRole("button", { name: "Edit official" }).click();
  await officialBox(kale).waitFor();
  check("in official text Picture is in the row of buttons, one press away", await pictureTool(officialPart(kale)).isVisible());
  await chooseFiles(kale, pictureTool(officialPart(kale)), []);
  await kale.waitForTimeout(700);
  await officialPart(kale).getByRole("button", { name: "Cancel", exact: true }).click();
  await kale.getByRole("button", { name: "Edit official" }).click();
  await officialBox(kale).waitFor();
  await kale.waitForTimeout(400);
  check("opening the chooser and closing it again is no change: nothing is picked up next time", (await officialPart(kale).getByText(/Picked up/).count()) === 0 && (await draftKeys(kale, "official:")).length === 0, (await draftKeys(kale)).join(" "));
  // Start over while a picture is on its way.
  await officialBox(kale).click();
  await kale.keyboard.press("Control+End");
  await kale.keyboard.type(" And the hopper is emptied.");
  await kale.waitForTimeout(700);
  await kale.reload();
  await kale.getByRole("button", { name: "Continue editing" }).click();
  await officialBox(kale).waitFor();
  const startOver = officialPart(kale).getByRole("button", { name: "Start over from the saved text" });
  await startOver.waitFor();
  release = await holdUploads(kale);
  await chooseFiles(kale, pictureTool(officialPart(kale)), [pngFile("Too late.png", SWATCH_PICTURE)]);
  await sendingLine(officialPart(kale)).waitFor();
  await startOver.click();
  check("Start over while a picture is on its way puts the saved text back and takes the line away", (await blocksOf(officialBox(kale))).startsWith("P:The grinder is cleaned every night.") && !(await blocksOf(officialBox(kale))).includes("hopper") && (await sendingLine(officialPart(kale)).count()) === 0, await blocksOf(officialBox(kale)));
  await release();
  await kale.waitForTimeout(1200);
  check("and the picture does not appear when it arrives after all", (await officialBox(kale).locator("img").count()) === 0 && !(await blocksOf(officialBox(kale))).includes("IMG"), await blocksOf(officialBox(kale)));
  await officialPart(kale).getByRole("button", { name: "Cancel", exact: true }).click();

  // ------------------------------------------------------------------
  section("38. Pictures in official text: proposed, approved, swapped, kept in every version, restored");
  const proposedBox = (page) => page.getByRole("textbox", { name: "Proposed official text" });
  await kale.getByRole("link", { name: "Propose a change" }).click();
  const proposalForm = kale.getByRole("form", { name: "New proposal" });
  await proposedBox(kale).waitFor();
  await proposalForm.getByLabel("Title", { exact: true }).fill("Show how the grinder is set");
  await proposedBox(kale).click();
  await kale.keyboard.press("Control+End");
  release = await holdUploads(kale);
  await chooseFiles(kale, pictureTool(proposalForm), [pngFile("Grinder setting.png", SAMPLE_PICTURE)]);
  await sendingLine(proposalForm).waitFor();
  const sentProposal = await sentWhile(kale, () => proposalForm.getByRole("button", { name: "Propose", exact: true }).click());
  check("Propose pressed while a picture is on its way sends nothing and says to wait", sentProposal === 0 && (await alertText(proposalForm)) === STILL_SENDING && /\/proposals\/new/.test(kale.url()), `${sentProposal} / ${await alertText(proposalForm)}`);
  await release();
  await proposedBox(kale).locator("img").waitFor();
  await picturesDrawn(proposedBox(kale));
  await shot(kale, "p4-desktop-67-proposal-form-picture", { fullPage: true });
  await proposalForm.getByRole("button", { name: "Propose", exact: true }).click();
  await kale.waitForURL(new RegExp(`/proposals/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: "Show how the grinder is set" }).waitFor();
  const grinderProposal = kale.url();
  const diffOf = (page) => page.locator(".diff-box").first();
  const diffWords = async (page) => (await diffOf(page).locator(".diff-picture").evaluateAll((all) => all.map((part) => `${part.className.replace("diff-picture ", "")}:${part.querySelector("ins, del")?.textContent ?? ""}`))).join("|");
  await diffOf(kale).waitFor();
  check("a proposal that only adds a picture says Picture added, in words, with the picture small under it", (await diffWords(kale)) === "added:Picture added" && (await picturesDrawn(diffOf(kale))) === "240" && (await drawnSize(diffOf(kale).locator("img"))).tall <= 160 && (await mainOf(kale).getByText(/Only the formatting/).count()) === 0, `${await diffWords(kale)} / ${await picturesDrawn(diffOf(kale))}`);
  check("the picture in the comparison leads to its document's page", new RegExp(`^/documents/${ID}$`).test(await leadsTo(diffOf(kale).locator(".diff-picture a"))));
  await shot(kale, "p4-desktop-68-proposal-picture-added", { fullPage: true });
  await casey.goto(grinderProposal);
  await casey.getByRole("button", { name: "Approve", exact: true }).click();
  await casey.getByRole("status").filter({ hasText: "Approved. It is official now." }).waitFor();
  await casey.goto(equipmentUrl);
  const officialText = (page) => page.locator(".official-box .rich").first();
  await officialText(casey).locator("img").waitFor();
  check("approved, the section shows the picture in its official text", (await picturesDrawn(officialText(casey))) === "240" && (await officialText(casey).innerText()).trim() === "The grinder is cleaned every night.", `${await picturesDrawn(officialText(casey))} / ${await officialText(casey).innerText()}`);
  await shot(casey, "p4-desktop-69-official-text-picture", { fullPage: true });

  // Casey swaps the picture for another one, directly.
  await casey.getByRole("button", { name: "Edit official" }).click();
  await officialBox(casey).locator("img").waitFor();
  await officialBox(casey).locator("img").click();
  await removePicture(officialPart(casey)).click();
  await chooseFiles(casey, pictureTool(officialPart(casey)), [pngFile("Grinder, new setting.png", SWATCH_PICTURE)]);
  await officialBox(casey).locator("img").waitFor();
  await officialPart(casey).getByRole("button", { name: "Save as official" }).click();
  await casey.getByRole("button", { name: "Edit official" }).waitFor();
  check("a picture swapped for another: the section shows the new one", await eventually(async () => (await picturesDrawn(officialText(casey))) === "200"), await picturesDrawn(officialText(casey)));
  await casey.getByRole("link", { name: "Version history" }).click();
  await casey.getByRole("heading", { level: 1, name: "Version history" }).waitFor();
  const versions = (page) => page.locator(".version-list > li");
  check("the history has three versions", (await versions(casey).count()) === 3, `${await versions(casey).count()}`);
  await casey.getByRole("link", { name: "Show version 3" }).click();
  await versions(casey).nth(0).locator(".diff-box").waitFor();
  const versionDiff = async (page, index) => (await versions(page).nth(index).locator(".diff-picture").evaluateAll((all) => all.map((part) => `${part.className.replace("diff-picture ", "")}:${part.querySelector("ins, del")?.textContent ?? ""}`))).join("|");
  check("the swap reads Picture taken out, then Picture added, at the same place, each picture small", (await versionDiff(casey, 0)) === "removed:Picture taken out|added:Picture added" && (await picturesDrawn(versions(casey).nth(0).locator(".diff-box"))) === "240|200" && (await drawnSize(versions(casey).nth(0).locator(".diff-picture.added img"))).tall === 160, `${await versionDiff(casey, 0)} / ${await picturesDrawn(versions(casey).nth(0).locator(".diff-box"))}`);
  check("the picture taken out is drawn at half strength, and the words above it are not colour alone", (await versions(casey).nth(0).locator(".diff-picture.removed img").evaluate((img) => getComputedStyle(img).opacity)) === "0.5");
  await shot(casey, "p4-desktop-70-history-picture-swapped", { fullPage: true });
  await casey.getByRole("link", { name: "Show version 2" }).click();
  const versionText = (page, number) => page.locator(".version-list > li").filter({ has: page.getByRole("heading", { name: new RegExp(`^Version ${number}\\b`) }) }).locator(".rich").first();
  await versionText(casey, 2).locator("img").waitFor();
  check("the earlier version still shows the picture it had, loaded", (await picturesDrawn(versionText(casey, 2))) === "240", await picturesDrawn(versionText(casey, 2)));
  await openDoc(casey, "Grinder setting.png");
  check("the first picture's page says an earlier version shows it and where it was proposed, and has no Remove", (await shownRows(casey)) === "Proposal: Show how the grinder is set || 6.2 Coffee Equipment, version 2" && (await mainOf(casey).getByRole("button", { name: /^Remove/ }).count()) === 0 && (await saysOf(mainOf(casey).locator(".stays-in-documents"))) === STAYS, await shownRows(casey));
  await openDoc(casey, "Grinder, new setting.png");
  check("the new picture's page names the official text of the section", (await shownRows(casey)) === "Official text of 6.2 Coffee Equipment" && (await leadsTo(shownInText(casey).getByRole("link"))) === new URL(equipmentUrl).pathname, await shownRows(casey));
  await casey.goto(`${equipmentUrl}/history`);
  await casey.getByRole("link", { name: "Show version 2" }).click();
  await casey.getByRole("button", { name: "Restore this version (version 2)" }).click();
  await casey.getByRole("button", { name: "Restore", exact: true }).click();
  await casey.getByRole("heading", { name: "Version 4 (current)" }).waitFor();
  await casey.goto(equipmentUrl);
  await officialText(casey).locator("img").waitFor();
  check("restoring the earlier version brings its picture back as a new version", (await picturesDrawn(officialText(casey))) === "240", await picturesDrawn(officialText(casey)));

  // ------------------------------------------------------------------
  section("39. An Advisor sees every picture and adds none");
  await karen.goto(todayLog());
  const paintForKaren = noteWith(karen, "Paint sample for the patio wall.");
  await paintForKaren.waitFor();
  check("an Advisor sees the pictures of a note and its comment, loaded", (await picturesDrawn(paintForKaren)) === "1200|240", await picturesDrawn(paintForKaren));
  await paintForKaren.getByRole("button", { name: /^Add comment to / }).click();
  const karenComment = paintForKaren.getByRole("textbox", { name: /^Comment on / });
  await karenComment.waitFor();
  await showTools(paintForKaren);
  check("her comment box has no Picture button and no second way to choose a file", (await pictureTool(karen).count()) === 0 && (await mainOf(karen).locator('input[type="file"]').count()) === 0 && (await paintForKaren.getByRole("toolbar", { name: "Formatting" }).getByRole("button").allInnerTexts()).join("|").includes("|Table|Undo|"), (await paintForKaren.getByRole("toolbar", { name: "Formatting" }).getByRole("button").allInnerTexts()).join("|"));
  /** Paste into a text box, as the browser would hand it over: html, plain text and files. */
  const pasteInto = (box, { html, text, files = [] }) =>
    box.evaluate(
      (el, given) => {
        const data = new DataTransfer();
        if (given.html) data.setData("text/html", given.html);
        if (given.text) data.setData("text/plain", given.text);
        for (const file of given.files) data.items.add(new File([Uint8Array.from(atob(file.base64), (letter) => letter.charCodeAt(0))], file.name, { type: file.type }));
        el.focus();
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      },
      { html, text, files: files.map((file) => ({ name: file.name, type: file.mimeType, base64: file.buffer.toString("base64") })) },
    );
  /** What copying a piece of a page that shows text puts on the clipboard: its markup. */
  const copiedFrom = (part) => part.evaluate((el) => el.innerHTML);
  const copiedNote = await copiedFrom(paintForKaren.locator(".rich").first());
  check("(what is copied from the note holds its picture)", copiedNote.includes("data-document-id") && copiedNote.includes("<img"));
  await karenComment.click();
  const sentByKaren = await filesSentWhile(karen, async () => {
    await pasteInto(karenComment, { html: copiedNote, text: "Paint sample for the patio wall.", files: [pngFile("pasted.png", SAMPLE_PICTURE)] });
    await karen.waitForTimeout(600);
  });
  check("a note with its picture pasted into her comment leaves only the words, and no file is sent", sentByKaren === 0 && (await blocksOf(karenComment)).startsWith("P:Paint sample for the patio wall.") && (await karenComment.locator("img").count()) === 0, `${sentByKaren} / ${await blocksOf(karenComment)}`);
  await paintForKaren.getByRole("button", { name: "Save comment" }).click();
  check("and it saves, as words", await eventually(async () => (await paintForKaren.getByRole("list", { name: /^Comments on / }).getByRole("listitem").count()) === 2 && (await picturesDrawn(paintForKaren)) === "1200|240"), await picturesDrawn(paintForKaren));
  await paintForKaren.locator(".rich a.rt-picture").first().click();
  await karen.getByRole("heading", { level: 1, name: "Patio wall.png" }).waitFor();
  check("she can open the picture's page and read where it is shown, with nothing to change there", (await shownRows(karen)).startsWith(`Note by Kale, ${today()}`) && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0 && (await mainOf(karen).locator(".stays-in-documents").count()) === 0, `${await shownRows(karen)} / ${await controlsOf(karen)}`);
  await karen.goto(equipmentUrl);
  await officialText(karen).locator("img").waitFor();
  check("she sees the picture in official text, and has no Picture control on the page", (await picturesDrawn(officialText(karen))) === "240" && (await ownerControls(karen)) === 0 && !(await controlsOf(karen)).includes("icture"), await controlsOf(karen));
  await karen.goto(grinderProposal);
  await diffOf(karen).waitFor();
  check("and the picture in a proposal's comparison", (await diffWords(karen)) === "added:Picture added" && (await picturesDrawn(diffOf(karen))) === "240", await diffWords(karen));
  await karen.goto(`${BASE_URL}/`);
  await karen.getByRole("heading", { level: 1, name: "Today" }).waitFor();

  // ------------------------------------------------------------------
  section("40. Where pictures are not taken, and pasting and dropping on a computer");
  const noPictureIn = async (address, formName, boxName) => {
    await kale.goto(`${BASE_URL}${address}`);
    const form = kale.getByRole("form", { name: formName });
    const box = form.getByRole("textbox", { name: boxName });
    await box.waitFor();
    await showTools(form);
    const buttons = (await form.getByRole("toolbar", { name: "Formatting" }).getByRole("button").allInnerTexts()).join("|");
    await box.click();
    const sent = await filesSentWhile(kale, async () => {
      await pasteInto(box, { html: copiedNote, text: "Paint sample for the patio wall." });
      await pasteInto(box, { files: [pngFile("pasted.png", SAMPLE_PICTURE)] });
      await kale.waitForTimeout(500);
    });
    return `${buttons.includes("Picture") ? "Picture offered" : "no Picture"} / ${await form.locator('input[type="file"]').count()} file boxes / ${sent} sent / ${await box.locator("img").count()} pictures / ${(await box.innerText()).trim()}`;
  };
  const NOT_TAKEN = "no Picture / 0 file boxes / 0 sent / 0 pictures / Paint sample for the patio wall.";
  let where = await noPictureIn("/vendors/new", "New vendor", "Notes");
  check("a vendor's notes take no picture: no button, and a pasted one leaves only the words", where === NOT_TAKEN, where);
  where = await noPictureIn("/orders/new", "New order deadline", "Notes");
  check("nor an order deadline's notes", where === NOT_TAKEN, where);
  where = await noPictureIn("/quotes/new", "New quote", "Notes");
  check("nor a quote's notes", where === NOT_TAKEN, where);
  where = await noPictureIn("/todo/new", "New to-do", "Description");
  check("nor a to-do's description", where === NOT_TAKEN, where);
  // A file dropped on a box that takes no pictures: the page stays, with everything typed.
  await kale.goto(`${BASE_URL}/vendors/new`);
  const droppedOnNotes = kale.getByRole("form", { name: "New vendor" }).getByRole("textbox", { name: "Notes" });
  await droppedOnNotes.waitFor();
  await droppedOnNotes.click();
  await kale.keyboard.type("Typed before a file was dropped here.");
  const droppedOnAddress = kale.url();
  let droppedOnForm = false;
  const sentFromForm = await filesSentWhile(kale, async () => {
    droppedOnForm = await dropOn(droppedOnNotes, [pngFile("dropped on a form.png", SAMPLE_PICTURE)]);
    await kale.waitForTimeout(500);
  });
  check("a file dropped on a vendor's notes is taken by the box and goes nowhere: the page stays, nothing is sent, the words are still there", droppedOnForm && sentFromForm === 0 && kale.url() === droppedOnAddress && (await droppedOnNotes.locator("img").count()) === 0 && (await droppedOnNotes.innerText()).includes("Typed before a file was dropped here.") && (await kale.getByRole("form", { name: "New vendor" }).getByRole("alert").count()) === 0, `${droppedOnForm} / ${sentFromForm} sent / ${kale.url()} / ${(await droppedOnNotes.innerText()).trim()}`);
  await kale.goto(`${BASE_URL}/`);
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();

  // Pasting and dropping into a note on a computer.
  const before40 = await documentCount(kale);
  await kale.goto(todayLog());
  await openNoteBox(kale);
  await noteBox.click();
  let sentPasting = await filesSentWhile(kale, async () => {
    await pasteInto(noteBox, { html: "<p>Copied from a <b>spreadsheet</b></p>", text: "Copied from a spreadsheet", files: [pngFile("image.png", SAMPLE_PICTURE)] });
    await kale.waitForTimeout(700);
  });
  check("a paste that holds words and a picture of the same words (as from Word or Excel) arrives as words: no file is sent", sentPasting === 0 && (await blocksOf(noteBox)).startsWith("P:Copied from a spreadsheet") && (await noteBox.locator("img").count()) === 0, `${sentPasting} / ${await blocksOf(noteBox)}`);
  sentPasting = await filesSentWhile(kale, async () => {
    await pasteInto(noteBox, { files: [pngFile("screenshot.png", SWATCH_PICTURE)] });
    await noteBox.locator("img").waitFor();
  });
  check("a screenshot pasted on its own is added as a picture", sentPasting === 1 && (await noteBox.locator("img").count()) === 1 && (await pictureAddresses(noteBox)) === "file of a document", `${sentPasting} / ${await blocksOf(noteBox)}`);
  let handled = false;
  sentPasting = await filesSentWhile(kale, async () => {
    handled = await dropOn(noteBox, [pngFile("dropped.png", WIDE_PICTURE), pngFile("second.png", SAMPLE_PICTURE)]);
    await eventually(async () => (await noteBox.locator("img").count()) === 2);
  });
  check("two pictures dropped at once: the first is added, and a line says to add them one at a time", handled && sentPasting === 1 && (await noteBox.locator("img").count()) === 2 && (await alertText(entry)) === "Add pictures one at a time.", `${handled} / ${sentPasting} / ${await noteBox.locator("img").count()} / ${await alertText(entry)}`);
  const addressBefore = kale.url();
  sentPasting = await filesSentWhile(kale, async () => {
    handled = await dropOn(noteBox, [{ name: "list.txt", mimeType: "text/plain", buffer: Buffer.from("just words\n") }]);
    await kale.waitForTimeout(600);
  });
  check("a text file dropped on the box is refused in words, sends nothing, and the page stays where it is", handled && sentPasting === 0 && kale.url() === addressBefore && (await alertText(entry)) === notAPicture("list.txt") && (await noteBox.locator("img").count()) === 2, `${handled} / ${sentPasting} / ${await alertText(entry)}`);
  // "Copy image" on a picture of the app: the picture's bytes and its address, without the id written out.
  const ownAddress = await paintNote.locator(".rich img").first().evaluate((img) => img.src);
  sentPasting = await filesSentWhile(kale, async () => {
    await pasteInto(noteBox, { html: `<img src="${ownAddress}" alt="Picture">`, files: [pngFile("image.png", WIDE_PICTURE)] });
    await eventually(async () => (await noteBox.locator("img").count()) === 3);
  });
  check("a picture of the app copied with the browser's own Copy image is the same document again: nothing is sent", sentPasting === 0 && (await noteBox.locator("img").count()) === 3 && (await noteBox.locator("img").last().getAttribute("data-document-id")) === ownAddress.match(new RegExp(ID))[0], `${sentPasting} / ${await noteBox.locator("img").count()}`);
  await pasteInto(noteBox, { html: '<p>From a web page <img src="https://example.com/cat.png" alt="x"><img src="data:image/png;base64,AAAA"></p>', text: "From a web page" });
  await kale.waitForTimeout(400);
  check("a picture from anywhere else is dropped from what is pasted, and its words are kept", (await noteBox.locator("img").count()) === 3 && (await noteBox.innerText()).includes("From a web page") && (await pictureAddresses(noteBox)) === "file of a document|file of a document|file of a document", await pictureAddresses(noteBox));
  await picturesDrawn(noteBox);
  await shot(kale, "p4-desktop-71-note-pasted-and-dropped", { fullPage: true });
  await entry.getByRole("button", { name: "Save", exact: true }).click();
  await noteWith(kale, "Copied from a spreadsheet").waitFor();
  check("the note saves with its three pictures, and two documents were added for them", (await picturesDrawn(noteWith(kale, "Copied from a spreadsheet"))) === "200|1200|1200" && (await documentCount(kale)) === before40 + 2, `${await picturesDrawn(noteWith(kale, "Copied from a spreadsheet")).catch(() => "?")} / ${await documentCount(kale)} against ${before40}`);
  await kale.goto(`${BASE_URL}/`);
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();

  // ------------------------------------------------------------------
  section("41. Phone");
  // (Casey's phone, signed in since the start.)
  await mobile.getByRole("button", { name: "Open menu" }).tap();
  await goToSection(mobile, "Vendors and Purchasing", "7.1 Vendor Contacts");
  await phoneShot("p4-phone-01-home-section-vendors");
  await fits("7.1 Vendor Contacts with the vendors");
  const mobileBlock = mobile.getByRole("region", { name: "Vendors", exact: true });
  const blockLinks = mobileBlock.locator(".block-head").getByRole("link");
  check("on a phone the block's two links are easy to tap", (await height(blockLinks.first())) >= 44 && (await height(blockLinks.last())) >= 44, `${await height(blockLinks.first())} and ${await height(blockLinks.last())}`);
  const callLink = mobileBlock.getByRole("link", { name: "701 555 0188" });
  check("a vendor can be called with one tap from there: the number is a link, full size", (await callLink.getAttribute("href")) === "tel:7015550188" && (await height(callLink)) >= 44 && (await height(mobileBlock.getByRole("link", { name: "jo@example.com" }))) >= 44, `${await height(callLink)}`);
  await blockLinks.first().tap();
  await mobile.getByRole("heading", { level: 1, name: "Vendors", exact: true }).waitFor();
  await phoneShot("p4-phone-02-vendors");
  await fits("Vendors");
  const titleHeights = await vendorList(mobile).locator(".title").evaluateAll((links) => links.map((link) => link.getBoundingClientRect().height));
  check("on a phone every vendor's name, Add vendor and Filters are easy to tap", titleHeights.every((tall) => tall >= 44) && (await height(mobile.getByRole("link", { name: "Add vendor" }))) >= 44 && (await height(mobile.locator("details.filters-plain summary"))) >= 44, `${Math.min(...titleHeights)} / ${await height(mobile.getByRole("link", { name: "Add vendor" }))} / ${await height(mobile.locator("details.filters-plain summary"))}`);
  await mobile.locator("details.filters-plain summary").tap();
  await mobile.locator("details.filters-plain").getByLabel("Business").selectOption({ label: "Coffee Shop" });
  await mobile.locator("details.filters-plain").getByRole("button", { name: "Apply" }).tap();
  await mobile.waitForURL(/business=coffee_shop$/);
  await eventually(async () => (await rowsOf(vendorList(mobile))).length === 3);
  await phoneShot("p4-phone-03-vendors-filter");
  await fits("Vendors with the filter open");
  check("on a phone the filter's box, Apply and Clear are full size", (await height(mobile.locator("details.filters-plain").getByLabel("Business"))) >= 42 && (await height(mobile.locator("details.filters-plain").getByRole("button", { name: "Apply" }))) >= 44 && (await height(mobile.locator("details.filters-plain").getByRole("link", { name: "Clear" }))) >= 44);
  await vendorList(mobile).getByRole("link", { name: PRAIRIE }).tap();
  await mobile.getByRole("heading", { level: 1, name: PRAIRIE }).waitFor();
  await phoneShot("p4-phone-04-vendor");
  await fits("A vendor's page");
  const mobileActions = mainOf(mobile).locator(".record-actions");
  check("on a phone Edit and Remove are full size", (await height(mobileActions.getByRole("link", { name: "Edit" }))) >= 44 && (await height(mobileActions.getByRole("button", { name: "Remove" }))) >= 44);
  await mobileActions.getByRole("link", { name: "Edit" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "Edit vendor" }).waitFor();
  const mobileVendor = mobile.getByRole("form", { name: "Edit vendor" });
  await mobileVendor.getByRole("textbox", { name: "Notes" }).waitFor();
  await mobileVendor.getByRole("button", { name: "Formatting" }).tap();
  await mobileVendor.getByRole("toolbar", { name: "Formatting" }).waitFor();
  await phoneShot("p4-phone-05-vendor-form");
  await fits("The vendor form with the formatting buttons showing");
  const boxHeights = await mobileVendor.locator("input.input").evaluateAll((boxes) => boxes.map((box) => box.getBoundingClientRect().height));
  const radioHeights = await mobileVendor.locator("label.check").evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().height));
  check("on a phone every box, every choice, Formatting, Save changes and Cancel are full size", boxHeights.every((tall) => tall >= 44) && radioHeights.every((tall) => tall >= 44) && (await height(mobileVendor.getByRole("button", { name: "Formatting" }))) >= 44 && (await height(mobileVendor.getByRole("button", { name: "Save changes" }))) >= 44 && (await height(mobileVendor.getByRole("link", { name: "Cancel" }))) >= 44, `${Math.min(...boxHeights)} / ${Math.min(...radioHeights)} / ${await height(mobileVendor.getByRole("button", { name: "Formatting" }))}`);
  check("the boxes bring up the right keyboard: numbers for the phone, an address for the email", (await mobileVendor.getByLabel("Phone", { exact: true }).getAttribute("type")) === "tel" && (await mobileVendor.getByLabel("Email", { exact: true }).getAttribute("type")) === "email" && (await mobileVendor.getByLabel("Email", { exact: true }).getAttribute("autocapitalize")) === "none");

  // Two people, on the phone: Kale changes the vendor while Casey has the form open.
  await mobileVendor.getByLabel("What they handle").fill("Outdoor signs, banners and window lettering");
  const phoneTyped = await heldByVendorForm(mobileVendor);
  await kale.goto(`${prairieUrl}/edit`);
  await editVendor.getByRole("textbox", { name: "Notes" }).waitFor();
  await editVendor.getByLabel("Last contacted").fill(day(0));
  await saveVendor.click();
  await kale.waitForURL(prairieUrl);
  const mobileSave = mobileVendor.getByRole("button", { name: "Save changes" });
  await mobileSave.scrollIntoViewIfNeeded();
  await mobileSave.tap();
  const mobileAlert = mobileVendor.getByRole("alert");
  await mobileAlert.waitFor();
  check("on a phone the refusal appears on screen, right above the button", (await mobileAlert.innerText()) === changedBy("Kale", "vendor") && (await inView(mobileAlert)), await mobileAlert.innerText());
  check("on a phone nothing typed is lost", (await heldByVendorForm(mobileVendor)) === phoneTyped, await heldByVendorForm(mobileVendor));
  await eventually(() => mobileSave.isEnabled());
  await phoneShot("p4-phone-06-vendor-changed-meanwhile");
  await fits("The vendor form with a refusal");
  await mobileSave.tap();
  await mobile.waitForURL(prairieUrl);
  check("on a phone the second tap on Save changes goes through", await eventually(async () => (await factsOf(mobile)).includes("What they handle: Outdoor signs, banners and window lettering") && (await factsOf(mobile)).includes(`Last contacted: ${fullDay(day(-6))}`)), await factsOf(mobile));

  // Order deadlines on the phone.
  await mobile.getByRole("button", { name: "Open menu" }).tap();
  await goToSection(mobile, "Vendors and Purchasing", "7.2 Order Deadlines");
  await phoneShot("p4-phone-07-home-section-orders");
  await fits("7.2 Order Deadlines with the order deadlines");
  await mobile.getByRole("region", { name: "Order deadlines", exact: true }).getByRole("link", { name: "Open the full list" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "Order deadlines", exact: true }).waitFor();
  await phoneShot("p4-phone-08-orders");
  await fits("Order deadlines");
  // "Order by Dec 3 · Coffee Shop": where such a line is too long for the phone, it breaks after a dot, never before one.
  const dotsTied = await mainOf(mobile).evaluate((main) => {
    const dots = [...main.querySelectorAll(".record-row-main p")].flatMap((line) => [...line.innerText.matchAll(/(.)·/g)].map((found) => found[1]));
    return dots.length > 0 && dots.every((before) => before === "\u00a0");
  });
  check("on a phone no line of a row can start with the dot that stands between two facts", dotsTied);
  const mobileStatus = mobile.getByRole("combobox", { name: "Status of Coffee beans for opening week" });
  const statusHeights = await orderList(mobile).getByRole("combobox").evaluateAll((boxes) => boxes.map((box) => box.getBoundingClientRect().height));
  check("on a phone the vendor in a row of order deadlines is as tall to tap as a button", (await factLinks(orderList(mobile))) >= 44, `${await factLinks(orderList(mobile))}`);
  check("on a phone each status box sits under its row's words, full size", statusHeights.every((tall) => tall >= 44) && (await mobileStatus.evaluate((box) => box.getBoundingClientRect().top > box.closest("li").querySelector(".record-row-main").getBoundingClientRect().bottom - 1)), `${Math.min(...statusHeights)}`);
  // Two taps: one on the box, which opens the phone's own list of choices, one on the choice.
  let taps = 0;
  const sentByTaps = await sentWhile(mobile, async () => {
    await mobileStatus.tap();
    taps += 1;
    await mobileStatus.selectOption({ label: "Submitted" });
    taps += 1;
  });
  check("on a phone a status is changed in two taps, from the list", taps === 2 && sentByTaps === 1 && (await eventually(async () => (await orderList(mobile).locator(".record-flag").count()) === 0 && (await mobileStatus.inputValue()) === "submitted")), `${taps} taps, ${sentByTaps} sent`);
  await mobileStatus.selectOption({ label: "Not started" });
  await eventually(async () => (await orderList(mobile).locator(".record-flag").count()) === 1);
  await orderList(mobile).getByRole("link", { name: "Coffee beans for opening week" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "Coffee beans for opening week" }).waitFor();
  await phoneShot("p4-phone-09-order");
  await fits("An order deadline's page");
  check("on a phone the status box on the page, Edit and Remove are full size", (await height(mobile.getByRole("combobox", { name: "Status" }))) >= 44 && (await height(mobileActions.getByRole("link", { name: "Edit" }))) >= 44 && (await height(mobileActions.getByRole("button", { name: "Remove" }))) >= 44);
  await mobileActions.getByRole("button", { name: "Remove" }).tap();
  const mobileQuestion = mobile.getByRole("group", { name: "Remove" });
  await mobileQuestion.waitFor();
  check("on a phone Remove asks in place, on screen, with two full-size buttons", (await inView(mobileQuestion)) && (await height(mobileQuestion.getByRole("button", { name: "Remove order deadline" }))) >= 44 && (await height(mobileQuestion.getByRole("button", { name: "Keep it" }))) >= 44 && (await mobile.getByRole("dialog").count()) === 0);
  await phoneShot("p4-phone-10-order-remove-question");
  await fits("An order deadline's page with the question");
  await mobileQuestion.getByRole("button", { name: "Keep it" }).tap();

  // A new order deadline on the phone, with a new vendor.
  await mobile.goto(`${BASE_URL}/orders`);
  await mobile.getByRole("link", { name: "Add order deadline" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "New order deadline" }).waitFor();
  const mobileOrder = mobile.getByRole("form", { name: "New order deadline" });
  await mobileOrder.getByRole("textbox", { name: "Notes" }).waitFor();
  await mobileOrder.getByLabel("Vendor", { exact: true }).selectOption({ label: "New vendor" });
  await mobileOrder.getByLabel("Company or name").fill("Sunrise Seed Company");
  await mobileOrder.getByLabel("What is being ordered").fill("Seed packets for the front rack");
  const mobileAdd = mobileOrder.getByRole("button", { name: "Add order deadline" });
  await mobileAdd.scrollIntoViewIfNeeded();
  await mobileAdd.tap();
  const orderAlert = mobileOrder.getByRole("alert");
  await orderAlert.waitFor();
  check("on a phone the form's refusal is on screen when it appears", (await orderAlert.innerText()) === 'Choose a date for "Order by".' && (await inView(orderAlert)), await orderAlert.innerText());
  await eventually(() => mobileAdd.isEnabled());
  await phoneShot("p4-phone-11-new-order-new-vendor");
  await fits("The order deadline form with New vendor");
  const orderBoxHeights = await mobileOrder.locator("input.input, select.select").evaluateAll((boxes) => boxes.map((box) => box.getBoundingClientRect().height));
  check("on a phone the form's boxes are full size, and the date box is the phone's own", orderBoxHeights.every((tall) => tall >= 44) && (await mobileOrder.getByLabel("Order by").getAttribute("type")) === "date", `${Math.min(...orderBoxHeights)}`);
  await mobileOrder.getByLabel("Order by").fill(day(15));
  await mobileAdd.tap();
  await mobile.waitForURL(new RegExp(`/orders/${ID}$`));
  check("on a phone the order deadline and its new vendor are saved together", (await eventually(async () => (await factsOf(mobile)).startsWith(`Vendor: Sunrise Seed Company | Order by: ${fullDay(day(15))} | Status: [Not started]`))) && (await historyOf(mobile)) === `Added by Casey, ${today()}`, await factsOf(mobile));

  // Names that are one long word must not push the page sideways.
  const LONG_NAME = "Northwoodsgreenhouseandlandscapesupplycooperativeoftheredrivervalley";
  const LONG_EMAIL = "purchasing.department.frontdesk@northwoods-landscape-cooperative.example.com";
  await mobile.goto(`${BASE_URL}/vendors/new`);
  const mobileNew = mobile.getByRole("form", { name: "New vendor" });
  await mobileNew.getByRole("textbox", { name: "Notes" }).waitFor();
  await mobileNew.getByLabel("Company", { exact: true }).fill(LONG_NAME);
  await mobileNew.getByLabel("Email", { exact: true }).fill(LONG_EMAIL);
  await mobileNew.getByLabel("Phone", { exact: true }).fill("7015550199701555019970155501997015550199");
  await mobileNew.getByLabel("What they handle").fill(`${LONG_NAME}${LONG_NAME}`);
  await mobileNew.getByRole("textbox", { name: "Notes" }).tap();
  await mobile.keyboard.type(`${LONG_NAME}${LONG_NAME}`);
  await mobileNew.getByRole("button", { name: "Add vendor" }).tap();
  await mobile.waitForURL(new RegExp(`/vendors/${ID}$`));
  await mobile.getByRole("heading", { level: 1, name: LONG_NAME }).waitFor();
  const longUrl = mobile.url();
  await phoneShot("p4-phone-12-long-names");
  await fits("A vendor's page with a name, an address and notes that are one long word each");
  await mobile.goto(`${BASE_URL}/vendors`);
  await mobile.getByRole("heading", { level: 1, name: "Vendors", exact: true }).waitFor();
  await fits("Vendors with such a vendor in the list");
  await mobile.goto(`${BASE_URL}/orders/new`);
  await mobileOrder.getByRole("textbox", { name: "Notes" }).waitFor();
  await mobileOrder.getByLabel("Vendor", { exact: true }).selectOption({ label: LONG_NAME });
  await mobileOrder.getByLabel("What is being ordered").fill(`${LONG_NAME}${LONG_NAME}`);
  await mobileOrder.getByLabel("Order by").fill(day(40));
  await fits("The order deadline form with that vendor chosen");
  await mobileAdd.tap();
  await mobile.waitForURL(new RegExp(`/orders/${ID}$`));
  await mobile.getByRole("heading", { level: 1 }).waitFor();
  await fits("An order deadline's page with a long name and vendor");
  const longOrderUrl = mobile.url();
  await mobile.goto(`${BASE_URL}/orders`);
  await mobile.getByRole("heading", { level: 1, name: "Order deadlines", exact: true }).waitFor();
  await fits("Order deadlines with such an order in the list");
  // (Taken out again, so the lists read as before.)
  await mobile.goto(longOrderUrl);
  await mainOf(mobile).getByRole("button", { name: "Remove", exact: true }).tap();
  await mobile.getByRole("button", { name: "Remove order deadline" }).tap();
  await mobile.locator(".notice").filter({ hasText: /^Removed by / }).waitFor();
  await fits("A removed order deadline's page");
  await mobile.goto(longUrl);
  await mainOf(mobile).getByRole("button", { name: "Remove", exact: true }).tap();
  await mobile.getByRole("button", { name: "Remove vendor" }).tap();
  await mobile.locator(".notice").filter({ hasText: /^Removed by / }).waitFor();
  await mobile.goto(`${BASE_URL}/vendors`);
  await mobile.locator("details.records-fold summary").tap();
  await mobile.waitForTimeout(700);
  await fits("Vendors with the Removed fold open");
  check("on a phone the Removed fold and its Restore buttons are full size", (await height(mobile.locator("details.records-fold summary"))) >= 44 && (await height(mobile.getByRole("button", { name: /^Restore / }).first())) >= 44);

  // ---- Quotes and payments on the phone (slice 2).
  const tall = async (locators) => Math.min(...(await locators.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))));
  await mobile.getByRole("button", { name: "Open menu" }).tap();
  await goToSection(mobile, "Finance", "8.2 Quotes");
  await phoneShot("p4-phone-13-home-section-quotes");
  await fits("8.2 Quotes with the quotes");
  const mobileQuotes = mobile.getByRole("region", { name: "Quotes", exact: true });
  check("on a phone the quotes block's links, and Compare beside a quote, are easy to tap", (await tall(mobileQuotes.locator(".block-head").getByRole("link"))) >= 44 && (await mobileQuotes.getByRole("link", { name: /^Compare/ }).count()) > 0 && (await tall(mobileQuotes.getByRole("link", { name: /^Compare/ }))) >= 44, `${await tall(mobileQuotes.locator(".block-head").getByRole("link"))} / ${await tall(mobileQuotes.getByRole("link", { name: /^Compare/ }))}`);
  await mobileQuotes.getByRole("link", { name: "Open the full list" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  await phoneShot("p4-phone-14-quotes");
  await fits("Quotes");
  check("on a phone every quote's name, Add quote and Filters are easy to tap", (await tall(quoteList(mobile).locator(".title"))) >= 44 && (await height(mobile.getByRole("link", { name: "Add quote" }))) >= 44 && (await height(mobile.locator("details.filters-plain summary"))) >= 44, `${await tall(quoteList(mobile).locator(".title"))} / ${await height(mobile.getByRole("link", { name: "Add quote" }))}`);
  check("on a phone the vendor in a row of quotes is as tall to tap as a button", (await factLinks(quoteList(mobile))) >= 44, `${await factLinks(quoteList(mobile))}`);
  const compareUnder = await quoteList(mobile).getByRole("link", { name: /^Compare/ }).evaluateAll((links) => links.every((link) => link.getBoundingClientRect().height >= 44 && link.getBoundingClientRect().top > link.closest("li").querySelector(".record-row-main").getBoundingClientRect().bottom - 1));
  check("on a phone Compare sits under its quote's words, full size", compareUnder);
  const quoteDotsTied = await mainOf(mobile).evaluate((main) => {
    const dots = [...main.querySelectorAll(".record-row-main p")].flatMap((line) => [...line.innerText.matchAll(/(.)·/g)].map((found) => found[1]));
    return dots.length > 0 && dots.every((before) => before === " ");
  });
  check("on a phone no line of a quote's row can start with the dot between two facts", quoteDotsTied);
  await mobile.locator("details.filters-plain summary").tap();
  await fits("Quotes with the filters open");
  check("on a phone the two filter boxes, Apply and Clear are full size", (await tall(mobile.locator("details.filters-plain select"))) >= 42 && (await height(mobile.locator("details.filters-plain").getByRole("button", { name: "Apply" }))) >= 44 && (await height(mobile.locator("details.filters-plain").getByRole("link", { name: "Clear" }))) >= 44, `${await tall(mobile.locator("details.filters-plain select"))}`);

  // Three quotes side by side, on the phone's own width and on a narrower one.
  await quoteList(mobile).getByRole("link", { name: "Compare (3)", exact: true }).first().tap();
  await mobile.getByRole("heading", { level: 1, name: "Lighted sign for the coffee window", exact: true }).waitFor();
  await phoneShot("p4-phone-15-compare");
  await fits("Three quotes side by side");
  const mobileBox = mobile.getByRole("region", { name: "Quotes side by side" });
  const columns = () =>
    mobileBox.evaluate((box) => ({
      scrolls: box.scrollWidth > box.clientWidth,
      widths: [...box.querySelectorAll("tr:nth-child(2) td")].map((cell) => Math.round(cell.getBoundingClientRect().width)),
      right: Math.round(Math.max(...[...box.querySelectorAll("td")].map((cell) => cell.getBoundingClientRect().right))),
      screen: document.documentElement.clientWidth,
      spilling: [...box.querySelectorAll("td")].filter((cell) => cell.scrollWidth > cell.clientWidth + 1).length,
      // A date takes one line of its column: its row is no taller than the row of the amounts.
      datesOnOneLine: box.querySelectorAll("tr")[5].getBoundingClientRect().height <= box.querySelectorAll("tr")[3].getBoundingClientRect().height + 1,
    }));
  const phoneSize = mobile.viewportSize();
  let fit = await columns();
  check("on a phone three quotes stand side by side with nothing to scroll, each date on one line", !fit.scrolls && fit.widths.length === 3 && fit.right <= fit.screen && fit.spilling === 0 && fit.datesOnOneLine, JSON.stringify(fit));
  await mobile.setViewportSize({ width: 360, height: phoneSize.height });
  fit = await columns();
  check("three quotes also fit side by side at 360 pixels", !fit.scrolls && fit.widths.length === 3 && fit.widths.every((wide) => wide >= 100) && fit.right <= fit.screen && fit.spilling === 0, JSON.stringify(fit));
  await phoneShot("p4-phone-16-compare-360");
  await mobile.setViewportSize(phoneSize);
  check("on a phone each Open this quote is full size", (await tall(mobile.getByRole("link", { name: /^Open this quote/ }))) >= 44 && (await mobile.getByRole("link", { name: /^Open this quote/ }).count()) === 3);

  // A fourth quote for the same project, added on the phone.
  await mobile.goto(`${BASE_URL}/quotes`);
  await mobile.getByRole("link", { name: "Add quote" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "New quote" }).waitFor();
  const mobileQuote = mobile.getByRole("form", { name: "New quote" });
  await mobileQuote.getByRole("textbox", { name: "Notes" }).waitFor();
  await mobileQuote.getByLabel("Project", { exact: true }).fill("lighted sign for the coffee window");
  await mobileQuote.getByLabel("Vendor", { exact: true }).selectOption({ label: JO });
  await mobileQuote.getByLabel("Amount", { exact: true }).fill("2300");
  const mobileAddQuote = mobileQuote.getByRole("button", { name: "Add quote" });
  await mobileAddQuote.scrollIntoViewIfNeeded();
  await mobileAddQuote.tap();
  const quoteAlert = mobileQuote.getByRole("alert");
  await quoteAlert.waitFor();
  check("on a phone the quote form's refusal is on screen when it appears", (await quoteAlert.innerText()) === CHOOSE_A_BUSINESS && (await inView(quoteAlert)), await quoteAlert.innerText());
  await eventually(() => mobileAddQuote.isEnabled());
  await phoneShot("p4-phone-17-new-quote");
  await fits("The quote form with a refusal");
  check("on a phone the New quote form says where the photo of the quote goes, right above Add quote", (await mobileQuote.getByText(FILES_NEXT, { exact: true }).isVisible()) && (await mobileQuote.getByText(FILES_NEXT, { exact: true }).evaluate((line) => line.getBoundingClientRect().bottom)) <= (await mobileAddQuote.evaluate((button) => button.getBoundingClientRect().top)));
  check("on a phone the quote form's boxes, choices, Formatting, Add quote and Cancel are full size", (await tall(mobileQuote.locator("input.input, select.select"))) >= 44 && (await tall(mobileQuote.locator("label.check"))) >= 44 && (await height(mobileQuote.getByRole("button", { name: "Formatting" }))) >= 44 && (await height(mobileAddQuote)) >= 44 && (await height(mobileQuote.getByRole("link", { name: "Cancel" }))) >= 44, `${await tall(mobileQuote.locator("input.input, select.select"))} / ${await tall(mobileQuote.locator("label.check"))}`);
  await mobileQuote.getByRole("radio", { name: "Coffee Shop", exact: true }).check();
  await mobileAddQuote.tap();
  await mobile.waitForURL(new RegExp(`/quotes/${ID}(#files)?$`));
  await mobile.getByRole("heading", { level: 1, name: "lighted sign for the coffee window", exact: true }).waitFor();
  check("on a phone the quote is saved, and its page says the project now has four", (await factsOf(mobile)).startsWith(`Vendor: ${JO} | Amount: $2,300.00 | `) && plainSpaces(await saysOf(mobile.locator(".record-compare"))) === "There are 4 quotes for this project. Compare (4)" && (await historyOf(mobile)) === `Added by Casey, ${today()}`, `${await factsOf(mobile)} / ${await saysOf(mobile.locator(".record-compare"))}`);
  check("on a phone a quote that was just added opens at its files: Add file is on screen without scrolling, for the photo of the paper", mobile.url().endsWith("#files") && (await eventually(() => inView(mainOf(mobile).getByRole("button", { name: "Add file", exact: true })))), `${mobile.url()} / Add file at ${await mainOf(mobile).getByRole("button", { name: "Add file", exact: true }).evaluate((el) => Math.round(el.getBoundingClientRect().top))} of ${await mobile.evaluate(() => window.innerHeight)}`);
  await fits("A quote's page with the line about its project");
  check("on a phone Compare on a quote's page is full size", (await height(mobile.locator(".record-compare").getByRole("link"))) >= 44);
  await mobile.locator(".record-compare").getByRole("link", { name: "Compare (4)" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "Lighted sign for the coffee window", exact: true }).waitFor();
  fit = await columns();
  check("a fourth quote does not fit beside the others on a phone: the table scrolls inside its own box", fit.scrolls && fit.widths.length === 4 && fit.widths.every((wide) => wide >= 100) && fit.spilling === 0, JSON.stringify(fit));
  await fits("Four quotes side by side (the table scrolls, the page does not)");
  // Scrolled to the last quote, the name of each fact is still at the left edge of the box.
  const namesStay = await mobileBox.evaluate((box) => {
    box.scrollLeft = box.scrollWidth;
    const left = box.getBoundingClientRect().left;
    return box.scrollLeft > 0 && [...box.querySelectorAll("th > span")].every((name) => Math.abs(name.getBoundingClientRect().left - left) <= 4);
  });
  check("scrolled sideways, each fact's name stays in view at the left of the box, which can be reached from the keyboard", namesStay && (await mobileBox.getAttribute("tabindex")) === "0");
  await phoneShot("p4-phone-18-compare-four");

  // A quote's page, and a payment added from it with a vendor that is not in the list yet.
  await mobile.goto(wiringUrl);
  await mobile.getByRole("heading", { level: 1, name: "Patio wiring" }).waitFor();
  await phoneShot("p4-phone-19-quote");
  await fits("A quote's page with its payments");
  check("on a phone the files of a quote stand before its payments, however many payments there are", (await headings(mobile)) === "Files (1)|Payments (3)" && (await mainOf(mobile).getByRole("button", { name: "Add file", exact: true }).evaluate((button) => button.getBoundingClientRect().top)) < (await mobile.getByRole("region", { name: "Payments (3)" }).evaluate((block) => block.getBoundingClientRect().top)), await headings(mobile));
  const wiringOnPhone = mobile.getByRole("region", { name: "Payments (3)" });
  check("on a phone the status box, Edit, Remove and Add payment on a quote's page are full size", (await height(mobile.getByRole("combobox", { name: "Status" }))) >= 44 && (await height(mobileActions.getByRole("link", { name: "Edit" }))) >= 44 && (await height(mobileActions.getByRole("button", { name: "Remove" }))) >= 44 && (await height(wiringOnPhone.getByRole("link", { name: "Add payment" }))) >= 44 && (await tall(wiringOnPhone.locator(".title"))) >= 44);
  await wiringOnPhone.getByRole("link", { name: "Add payment" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "New payment" }).waitFor();
  const mobilePayment = mobile.getByRole("form", { name: "New payment" });
  const mobileAddPayment = mobilePayment.getByRole("button", { name: "Add payment" });
  await eventually(() => mobileAddPayment.isEnabled());
  await mobilePayment.getByLabel("Paid to", { exact: true }).selectOption({ label: "New vendor" });
  await mobilePayment.getByLabel("Company or name").fill("Prairie Trenching");
  await mobilePayment.getByLabel("Payment method").selectOption({ label: "Cash" });
  await mobilePayment.getByLabel("Purpose").fill("Trenching to the pergola");
  await mobileAddPayment.scrollIntoViewIfNeeded();
  await mobileAddPayment.tap();
  const paymentAlert = mobilePayment.getByRole("alert");
  await paymentAlert.waitFor();
  check("on a phone the payment form's refusal is on screen when it appears", (await paymentAlert.innerText()) === fillIn("Amount") && (await inView(paymentAlert)), await paymentAlert.innerText());
  await eventually(() => mobileAddPayment.isEnabled());
  await phoneShot("p4-phone-20-new-payment");
  await fits("The payment form with New vendor and a refusal");
  check("on a phone the payment form's boxes and choices are full size, the date box is the phone's own and the amount box brings up the number keys", (await tall(mobilePayment.locator("input.input, select.select"))) >= 44 && (await tall(mobilePayment.locator("label.check"))) >= 44 && (await height(mobileAddPayment)) >= 44 && (await height(mobilePayment.getByRole("link", { name: "Cancel" }))) >= 44 && (await mobilePayment.getByLabel("Paid on").getAttribute("type")) === "date" && (await mobilePayment.getByLabel("Amount", { exact: true }).getAttribute("inputmode")) === "decimal", `${await tall(mobilePayment.locator("input.input, select.select"))} / ${await tall(mobilePayment.locator("label.check"))}`);
  await mobilePayment.getByLabel("Amount", { exact: true }).fill("300");
  await mobileAddPayment.tap();
  await mobile.waitForURL(new RegExp(`/payments/${ID}$`));
  await mobile.getByRole("heading", { level: 1, name: "$300.00 to Prairie Trenching" }).waitFor();
  check("on a phone the payment and its new vendor are saved together, for the quote it was started from", (await factsOf(mobile)).endsWith("| Paid to: Prairie Trenching | Amount: $300.00 | Payment method: Cash | Purpose: Trenching to the pergola | Business: Garden Center | Quote: Patio wiring (Sam Ortega, Northside Electric)") && /^\/vendors\//.test(await leadsTo(mobile.locator(".record-facts").getByRole("link", { name: "Prairie Trenching" }))) && (await historyOf(mobile)) === `Added by Casey, ${today()}`, await factsOf(mobile));
  await phoneShot("p4-phone-21-payment");
  await fits("A payment's page");
  check("on a phone Edit and Remove on a payment's page are full size", (await height(mobileActions.getByRole("link", { name: "Edit" }))) >= 44 && (await height(mobileActions.getByRole("button", { name: "Remove" }))) >= 44);
  await mobile.goto(`${BASE_URL}/payments/new`);
  await eventually(() => mobileAddPayment.isEnabled());
  await mobilePayment.getByLabel("Paid to", { exact: true }).selectOption({ label: "Someone else (type the name)" });
  await mobilePayment.getByLabel("Who was paid").waitFor();
  await fits("The payment form with Someone else");
  check("on a phone the box for the typed name is full size", (await height(mobilePayment.getByLabel("Who was paid"))) >= 44);

  // The payments log on the phone.
  await mobile.getByRole("button", { name: "Open menu" }).tap();
  await goToSection(mobile, "Finance", "8.3 Payments Log");
  await phoneShot("p4-phone-22-home-section-payments");
  await fits("8.3 Payments Log with the payments");
  await mobile.getByRole("region", { name: "Payments", exact: true }).getByRole("link", { name: "Open the full list" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "Payments", exact: true }).waitFor();
  await phoneShot("p4-phone-23-payments");
  await fits("Payments");
  const totalsInside = await mobile.locator("dl.totals > div").evaluateAll((rows) => rows.length === 4 && rows.every((row) => row.querySelector("dd").getBoundingClientRect().right <= document.documentElement.clientWidth && row.querySelector("dd").getBoundingClientRect().top < row.querySelector("dt").getBoundingClientRect().bottom));
  check("on a phone the four totals are one under the other, each with its amount on the same line", totalsInside && (await totalsOf(mobile)) === "Totals for all dates: Garden Center $7,090.50 | Coffee Shop $712.40 | Both $289.50 | All $8,092.40", await totalsOf(mobile));
  check("on a phone every payment's name, Add payment and Filters are easy to tap", (await tall(paymentList(mobile).locator(".title"))) >= 44 && (await height(mobile.getByRole("link", { name: "Add payment" }))) >= 44 && (await height(mobile.locator("details.filters-plain summary"))) >= 44);
  check("on a phone the quote named in a row of payments is as tall to tap as a button", (await factLinks(paymentList(mobile))) >= 44, `${await factLinks(paymentList(mobile))}`);
  await mobile.locator("details.filters-plain summary").tap();
  await mobile.locator("details.filters-plain").getByLabel("From", { exact: true }).fill(day(-14));
  await mobile.locator("details.filters-plain").getByLabel("To", { exact: true }).fill(day(-3));
  await mobile.locator("details.filters-plain").getByRole("button", { name: "Apply" }).tap();
  await mobile.waitForURL(new RegExp(`from=${day(-14)}&to=${day(-3)}$`));
  await eventually(async () => (await totalsOf(mobile)).startsWith(`Totals from ${fullDay(day(-14))}`));
  await phoneShot("p4-phone-24-payments-filter");
  await fits("Payments with the filters open and a range of dates");
  check("on a phone the three filter boxes, Apply and Clear are full size, and the totals follow the dates", (await tall(mobile.locator("details.filters-plain").locator("select, input"))) >= 42 && (await height(mobile.locator("details.filters-plain").getByRole("button", { name: "Apply" }))) >= 44 && (await height(mobile.locator("details.filters-plain").getByRole("link", { name: "Clear" }))) >= 44 && (await totalsOf(mobile)) === `Totals from ${fullDay(day(-14))} to ${fullDay(day(-3))}: Garden Center $2,100.00 | Coffee Shop $612.40 | Both $85.50 | All $2,797.90`, `${await tall(mobile.locator("details.filters-plain").locator("select, input"))} / ${await totalsOf(mobile)}`);

  // A project and a payee that are one long word each, and the largest amount there is.
  await mobile.goto(`${BASE_URL}/quotes/new`);
  await mobileQuote.getByRole("textbox", { name: "Notes" }).waitFor();
  await mobileQuote.getByLabel("Project", { exact: true }).fill(`${LONG_NAME}${LONG_NAME}`);
  await mobileQuote.getByLabel("Vendor", { exact: true }).selectOption({ label: "Valley Greenhouse Supply" });
  await mobileQuote.getByLabel("Amount", { exact: true }).fill("999,999,999.99");
  await mobileQuote.getByRole("radio", { name: "Both", exact: true }).check();
  await mobileQuote.getByRole("textbox", { name: "Notes" }).tap();
  await mobile.keyboard.type(`${LONG_NAME}${LONG_NAME}`);
  await mobileAddQuote.tap();
  await mobile.waitForURL(new RegExp(`/quotes/${ID}(#files)?$`));
  await mobile.getByRole("heading", { level: 1 }).waitFor();
  const longQuoteUrl = mobile.url().split("#")[0];
  await fits("A quote's page with a project that is one long word and the largest amount");
  await mobile.goto(`${BASE_URL}/quotes`);
  await mobile.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  await fits("Quotes with such a quote in the list");
  await mobile.goto(`${BASE_URL}/quotes/compare?project=${LONG_NAME}${LONG_NAME}`);
  await mobile.getByRole("heading", { level: 1 }).waitFor();
  await fits("The side-by-side page of such a project");
  await mobile.goto(`${BASE_URL}/payments/new?quote=${longQuoteUrl.split("/").pop()}`);
  await eventually(() => mobileAddPayment.isEnabled());
  await fits("The payment form with such a quote chosen");
  await mobilePayment.getByLabel("Paid to", { exact: true }).selectOption({ label: "Someone else (type the name)" });
  await mobilePayment.getByLabel("Who was paid").fill(LONG_NAME);
  await mobilePayment.getByLabel("Amount", { exact: true }).fill("999,999,999.99");
  await mobilePayment.getByLabel("Payment method").selectOption({ label: "Bank transfer" });
  await mobilePayment.getByLabel("Purpose").fill(`${LONG_NAME}${LONG_NAME}`);
  await mobileAddPayment.tap();
  await mobile.waitForURL(new RegExp(`/payments/${ID}$`));
  await mobile.getByRole("heading", { level: 1 }).waitFor();
  await phoneShot("p4-phone-25-long-payment");
  await fits("A payment's page with a long name, a long purpose and the largest amount");
  await mobile.goto(`${BASE_URL}/payments`);
  await mobile.getByRole("heading", { level: 1, name: "Payments", exact: true }).waitFor();
  check("totals of ten digits are added up to the cent", (await totalsOf(mobile)) === "Totals for all dates: Garden Center $7,090.50 | Coffee Shop $712.40 | Both $1,000,000,289.49 | All $1,000,008,092.39", await totalsOf(mobile));
  await fits("Payments with such a payment in the list, and totals of ten digits");
  await mobile.goto(longQuoteUrl);
  await mobile.getByRole("heading", { level: 1 }).waitFor();
  await fits("A quote's page that lists such a payment");

  // ---- To-dos, the timeline, Today and search on the phone (slice 3).
  await mobile.goto(`${BASE_URL}/`);
  await mobile.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  await phoneShot("p4-phone-26-today");
  await fits("Today with its to-dos and what is coming up");
  const mobileTodos = mobile.getByRole("region", { name: /^To-dos \(\d+\)$/ });
  const tapAreas = async (locators) => (await locators.evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map((box) => Math.min(box.width, box.height)))).reduce((least, side) => Math.min(least, side), 999);
  check("on a phone each to-do's checkbox has a tap area of 44 pixels, and the links in the heads of the two blocks are full size", (await tapAreas(mobileTodos.locator(".todo-tick"))) >= 44 && (await tall(mobileTodos.locator(".block-head").getByRole("link"))) >= 44 && (await tall(mobile.getByRole("region", { name: /^Coming up/ }).locator(".block-head").getByRole("link"))) >= 44, `${await tapAreas(mobileTodos.locator(".todo-tick"))} / ${await tall(mobileTodos.locator(".block-head").getByRole("link"))}`);
  check("on a phone the names in both blocks and the links to the five lists are easy to tap", (await tall(mobileTodos.locator(".title"))) >= 44 && (await tall(mobile.getByRole("list", { name: "Coming up" }).locator(".title"))) >= 44 && (await tall(mobile.getByRole("navigation", { name: "Lists" }).getByRole("link"))) >= 44, `${await tall(mobileTodos.locator(".title"))} / ${await tall(mobile.getByRole("navigation", { name: "Lists" }).getByRole("link"))}`);
  const todayDotsTied = await mainOf(mobile).evaluate((main) => {
    const dots = [...main.querySelectorAll(".record-row-main p, .today-lists")].flatMap((line) => [...line.innerText.matchAll(/(.)·/g)].map((found) => found[1]));
    return dots.length > 0 && dots.every((before) => before === " ");
  });
  check("on a phone no line on Today can start with the dot between two facts", todayDotsTied);
  // Ticking a to-do on Today is one tap.
  const tapsToTick = await sentWhile(mobile, () => mobile.getByRole("checkbox", { name: "Done: Confirm the espresso machine delivery" }).tap());
  check("on a phone ticking a to-do on Today is one tap", tapsToTick === 1 && (await eventually(async () => (await mobileTodos.getByRole("link", { name: "Confirm the espresso machine delivery" }).count()) === 0)) && (await mobileTodos.getByRole("heading", { level: 2 }).innerText()) === "To-dos (3)", `${tapsToTick} sent / ${await mobileTodos.getByRole("heading", { level: 2 }).innerText()}`);
  await mobileTodos.getByRole("link", { name: "Add to-do" }).tap();
  await mobile.waitForURL(`${BASE_URL}/todo?new=1&due=today`);
  const mobileQuick = mobile.getByRole("form", { name: "Add a to-do" });
  await mobileQuick.getByLabel("New to-do").waitFor();
  check("on a phone Add to-do opens the To-do page with the cursor in the title box and Due at today", (await eventually(() => mobileQuick.getByLabel("New to-do").evaluate((box) => box === document.activeElement))) && (await mobileQuick.getByLabel("Due", { exact: true }).inputValue()) === dateKey(new Date()));
  await mobile.keyboard.type("Wipe the menu board");
  await mobileQuick.getByRole("button", { name: "Save", exact: true }).tap();
  const mobileTodoList = mobile.getByRole("list", { name: "To-dos", exact: true });
  check("on a phone the quick-add line saves with one tap on Save", await eventually(async () => (await mobileTodoList.getByRole("link", { name: "Wipe the menu board" }).count()) === 1));
  await mobile.locator("h1").click();
  await phoneShot("p4-phone-27-todo");
  await fits("To-do");
  check("on a phone the quick-add boxes and Save are full size, and the date box is the phone's own", (await height(mobileQuick.getByLabel("New to-do"))) >= 44 && (await height(mobileQuick.getByLabel("Due", { exact: true }))) >= 44 && (await height(mobileQuick.getByRole("button", { name: "Save", exact: true }))) >= 44 && (await mobileQuick.getByLabel("Due", { exact: true }).getAttribute("type")) === "date", `${await height(mobileQuick.getByLabel("New to-do"))} / ${await height(mobileQuick.getByLabel("Due", { exact: true }))} / ${await height(mobileQuick.getByRole("button", { name: "Save", exact: true }))}`);
  const mobileChoices = mobile.getByRole("navigation", { name: "Order and filter of the to-dos" });
  check("on a phone every choice of order and of what is shown is full size, as is each checkbox's tap area and each name", (await tall(mobileChoices.locator("a, .current"))) >= 44 && (await tapAreas(mobileTodoList.locator(".todo-tick"))) >= 44 && (await tall(mobileTodoList.locator(".title"))) >= 44 && (await height(mainOf(mobile).getByRole("link", { name: "Add a to-do with every field" }))) >= 44, `${await tall(mobileChoices.locator("a, .current"))} / ${await tapAreas(mobileTodoList.locator(".todo-tick"))} / ${await tall(mobileTodoList.locator(".title"))}`);
  check("on a phone the section named in a row of to-dos is as tall to tap as a button", (await factLinks(mobileTodoList)) >= 44, `${await factLinks(mobileTodoList)}`);
  const tickBesideName = await mobileTodoList.locator("li").evaluateAll((rows) => rows.every((row) => {
    const tick = row.querySelector(".todo-tick").getBoundingClientRect();
    const name = row.querySelector(".title").getBoundingClientRect();
    // (A long title takes two lines: the box stands beside the first.)
    return tick.right <= name.left + 1 && tick.top <= name.top + 1 && tick.bottom >= name.top + 30;
  }));
  check("on a phone each checkbox stands in front of its to-do's name, on the same line", tickBesideName);
  await mobileChoices.getByRole("link", { name: "Assigned to", exact: true }).tap();
  await mobile.waitForURL(`${BASE_URL}/todo?order=assigned`);
  await mobile.getByRole("heading", { level: 2, name: "Unassigned" }).waitFor();
  await phoneShot("p4-phone-28-todo-by-person");
  await fits("To-do, by the person assigned");
  await mobile.getByRole("link", { name: BRACKETS_NOW }).tap();
  await mobile.getByRole("heading", { level: 1, name: BRACKETS_NOW }).waitFor();
  await phoneShot("p4-phone-29-todo-page");
  await fits("A to-do's page");
  check("on a phone the status box, Edit and Remove on a to-do's page are full size", (await height(mobile.getByRole("combobox", { name: "Status" }))) >= 44 && (await height(editLink(mobile))) >= 44 && (await height(mainOf(mobile).getByRole("button", { name: "Remove", exact: true }))) >= 44);
  await editLink(mobile).tap();
  await mobile.getByRole("heading", { level: 1, name: "Edit to-do" }).waitFor();
  const mobileTodoForm = mobile.getByRole("form", { name: "Edit to-do" });
  await mobileTodoForm.getByRole("textbox", { name: "Description" }).waitFor();
  await phoneShot("p4-phone-30-todo-form");
  await fits("The to-do form");
  check("on a phone every box and choice of the to-do form is full size", (await tall(mobileTodoForm.locator("input.input, select"))) >= 44 && (await tall(mobileTodoForm.locator("label.check"))) >= 44 && (await height(mobileTodoForm.getByRole("button", { name: "Save changes" }))) >= 44, `${await tall(mobileTodoForm.locator("input.input, select"))} / ${await tall(mobileTodoForm.locator("label.check"))}`);

  // The seven actions under a note of her own (Add file is the seventh, slice 4).
  await mobile.goto(`${BASE_URL}/daily-log/${signNoteDay}`);
  await signNote(mobile).waitFor();
  const phoneNoteActions = await signNote(mobile).locator(".note-actions > *").evaluateAll((items) =>
    items.map((el) => ({ name: el.textContent.trim(), top: Math.round(el.getBoundingClientRect().top), height: el.getBoundingClientRect().height })),
  );
  check("on a phone a note's author has seven actions, To-do and Add file among them, each at least 44 pixels tall, on at most two rows", phoneNoteActions.map((action) => action.name).join("|") === "Sort|Add comment|Propose|To-do|Add file|Edit|Remove" && phoneNoteActions.every((action) => action.height >= 44) && new Set(phoneNoteActions.map((action) => action.top)).size <= 2, JSON.stringify(phoneNoteActions));
  await phoneShot("p4-phone-31-note-with-to-do");
  await fits("A Daily Log day with To-do on its notes and the to-do made from one");

  // The timeline, in both views.
  await mobile.goto(`${BASE_URL}/timeline`);
  await mobile.getByRole("heading", { level: 1, name: "Timeline", exact: true }).waitFor();
  await phoneShot("p4-phone-32-timeline-by-week");
  await fits("The timeline, by week");
  const mobileView = mobile.getByRole("navigation", { name: "View of the timeline" });
  check("on a phone the two views, Add milestone, each milestone's name and each status box are easy to tap", (await tall(mobileView.locator("a, .current"))) >= 44 && (await height(mobile.getByRole("link", { name: "Add milestone" }))) >= 44 && (await tall(mainOf(mobile).locator("section.timeline-week .title"))) >= 44 && (await tall(mainOf(mobile).locator("select.status-select"))) >= 44, `${await tall(mobileView.locator("a, .current"))} / ${await tall(mainOf(mobile).locator("section.timeline-week .title"))} / ${await tall(mainOf(mobile).locator("select.status-select"))}`);
  check("on a phone what a milestone is tied to is as tall to tap as a button", (await factLinks(mainOf(mobile).locator("section.timeline-week"))) >= 44, `${await factLinks(mainOf(mobile).locator("section.timeline-week"))}`);
  // The status of a milestone, changed in two taps: the box, then the choice.
  const tapsForStatus = await sentWhile(mobile, () => mobile.getByRole("combobox", { name: "Status of Soft opening for friends" }).selectOption({ label: "In progress" }));
  check("on a phone a milestone's status is changed from the timeline in two taps: its box, then the choice", tapsForStatus === 1 && (await eventually(async () => (await mobile.getByRole("combobox", { name: "Status of Soft opening for friends" }).inputValue()) === "in_progress")), `${tapsForStatus} sent`);
  await mobileView.getByRole("link", { name: "Timeline", exact: true }).tap();
  await mobile.waitForURL(`${BASE_URL}/timeline?view=line`);
  await mobile.locator("ol.timeline-line").waitFor();
  await phoneShot("p4-phone-33-timeline-line");
  await fits("The timeline, as a line");
  const lineFits = await mobile.locator("ol.timeline-line").evaluate((list) => {
    const edge = document.documentElement.clientWidth;
    return [...list.querySelectorAll("li")].every((mark) => mark.getBoundingClientRect().right <= edge && mark.getBoundingClientRect().left > list.getBoundingClientRect().left) && [...list.querySelectorAll(".title")].every((name) => name.getBoundingClientRect().height >= 44);
  });
  check("on a phone every mark's words stand to the right of the line, inside the screen, and each name is easy to tap", lineFits);
  check("on the line too, each name and what it is tied to are 44 pixels tall to tap", (await tall(mobile.locator("ol.timeline-line .title"))) >= 44 && (await factLinks(mobile.locator("ol.timeline-line"), "p a")) >= 44, `${await tall(mobile.locator("ol.timeline-line .title"))} / ${await factLinks(mobile.locator("ol.timeline-line"), "p a")}`);
  // (A milestone that is behind the line is reached from By week.)
  await mobileView.getByRole("link", { name: "By week", exact: true }).tap();
  await mobile.waitForURL(`${BASE_URL}/timeline`);
  await mobile.getByRole("link", { name: "Wiring finished" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "Wiring finished", exact: true }).waitFor();
  await phoneShot("p4-phone-34-milestone");
  await fits("A milestone's page");
  await editLink(mobile).tap();
  await mobile.getByRole("heading", { level: 1, name: "Edit milestone" }).waitFor();
  const mobileMilestoneForm = mobile.getByRole("form", { name: "Edit milestone" });
  await phoneShot("p4-phone-35-milestone-form-tied");
  await fits("The milestone form, tied to a quote");
  check("on a phone the boxes of the milestone form are full size, and the Tied to box does not push the page wider", (await tall(mobileMilestoneForm.locator("input.input, select"))) >= 44 && (await mobileMilestoneForm.getByLabel("Tied to").evaluate((box) => box.getBoundingClientRect().right <= document.documentElement.clientWidth)), `${await tall(mobileMilestoneForm.locator("input.input, select"))}`);
  await mobileMilestoneForm.getByLabel("Tied to").selectOption({ label: NOT_TIED });
  await mobileMilestoneForm.getByLabel("Target date").waitFor();
  await fits("The milestone form, tied to nothing");
  await mobile.getByRole("button", { name: "Open menu" }).tap();
  await navOf(mobile).getByRole("link", { name: "10 Opening Timeline" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "10 Opening Timeline" }).waitFor();
  await phoneShot("p4-phone-36-home-section-timeline");
  await fits("10 Opening Timeline with the milestones still to come");
  check("on a phone the timeline block's links are full size", (await tall(mobile.getByRole("region", { name: "Timeline", exact: true }).locator(".block-head").getByRole("link"))) >= 44);

  // Linked records, and search.
  await mobile.getByRole("button", { name: "Open menu" }).tap();
  await goToSection(mobile, "Facility and Buildout", "5.2 Signage");
  await phoneShot("p4-phone-37-linked-records");
  await fits("5.2 Signage with its linked records");
  await mobile.goto(`${BASE_URL}/search?q=sign`);
  await mobile.getByRole("heading", { level: 1, name: "Search" }).waitFor();
  await phoneShot("p4-phone-38-search-records");
  await fits("Search with records among the results");
  check("on a phone the records found are in groups of their own", (await hitsOf(mobile, "To-dos")).includes(PRICE_SIGNS) && (await hitsOf(mobile, "Vendors")).includes("Prairie Sign Works") && (await hitsOf(mobile, "Milestones")) === "Building permit signed", `${await hitsOf(mobile, "To-dos")} / ${await hitsOf(mobile, "Vendors")} / ${await hitsOf(mobile, "Milestones")}`);

  // The Quotes list by price, with a status changed from the list.
  await mobile.goto(`${BASE_URL}/quotes?order=price`);
  await mobile.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  await phoneShot("p4-phone-39-quotes-by-price");
  await fits("Quotes, by price");
  const phoneOrderNav = mobile.getByRole("navigation", { name: "Order of the quotes" });
  check("on a phone the two orders and every status box in the list are full size, each box under its quote's words", (await tall(phoneOrderNav.locator("a, .current"))) >= 44 && (await tall(quoteList(mobile).locator("select.status-select"))) >= 44 && (await quoteList(mobile).locator("li").evaluateAll((rows) => rows.every((row) => row.querySelector("select").getBoundingClientRect().top >= row.querySelector(".record-row-main").getBoundingClientRect().bottom - 1))), `${await tall(phoneOrderNav.locator("a, .current"))} / ${await tall(quoteList(mobile).locator("select.status-select"))}`);
  const basketsBox = mobile.getByRole("combobox", { name: "Status of Spring hanging baskets, 60 (Valley Greenhouse Supply)" });
  const tapsForQuoteStatus = await sentWhile(mobile, () => basketsBox.selectOption({ label: "Received" }));
  check("on a phone a quote's status is changed from the list in two taps: its box, then the choice", tapsForQuoteStatus === 1 && (await eventually(async () => (await basketsBox.inputValue()) === "received")), `${tapsForQuoteStatus} sent`);
  await phoneOrderNav.getByRole("link", { name: "Date", exact: true }).tap();
  await mobile.waitForURL(`${BASE_URL}/quotes`);
  check("on a phone Date puts the list back in its usual order", await eventually(async () => (await phoneOrderNav.locator("[aria-current]").innerText()) === "Date"));

  // Documents (slice 4). A file to Documents in three taps before the phone's own chooser: the menu, Documents, Upload.
  await mobile.goto(`${BASE_URL}/`);
  await mobile.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  let tapsToChooser = 0;
  await mobile.getByRole("button", { name: "Open menu" }).tap();
  tapsToChooser += 1;
  await navOf(mobile).getByRole("link", { name: "Documents", exact: true }).tap();
  tapsToChooser += 1;
  await mobile.getByRole("heading", { level: 1, name: "Documents", exact: true }).waitFor();
  const phoneUpload = mobile.getByRole("button", { name: "Upload", exact: true });
  await phoneUpload.waitFor();
  await phoneShot("p4-phone-40-documents");
  const [phoneChooser] = await Promise.all([mobile.waitForEvent("filechooser"), phoneUpload.tap()]);
  tapsToChooser += 1;
  check("TAPS: on a phone a file goes to Documents in three taps before the phone's own chooser (menu, Documents, Upload), and the chooser takes several files", tapsToChooser === 3 && phoneChooser.isMultiple(), `${tapsToChooser} taps`);
  check("on a phone nothing is said about dragging, and Upload is easy to tap", !(await mobile.locator(".upload-drag-hint").isVisible()) && (await height(phoneUpload)) >= 44, `${await height(phoneUpload)}`);
  // A photo the phone's camera named like every other.
  await phoneChooser.setFiles([pngFile("image.png", makePng(600, 2400, [226, 220, 205]))]);
  await mobile.getByRole("button", { name: "Rename image.png" }).first().waitFor({ timeout: 60000 });
  await justAdded(mobile).getByRole("button", { name: "Rename image.png" }).tap();
  const phoneRename = mobile.getByRole("form", { name: "Rename image.png" });
  await phoneRename.getByLabel("Name", { exact: true }).waitFor();
  await phoneShot("p4-phone-41-documents-rename");
  await fits("Documents with a photo just added and its name being changed");
  check("on a phone the name box, Save and Cancel of Rename are full size", (await tall(phoneRename.locator("input.input, button"))) >= 44, `${await tall(phoneRename.locator("input.input, button"))}`);
  await phoneRename.getByLabel("Name", { exact: true }).fill("Delivery slip, mulch.png");
  await phoneRename.getByRole("button", { name: "Save", exact: true }).tap();
  check("on a phone a photo is given a name of its own right after it is sent", await eventually(async () => (await namesOf(docList(mobile))).includes("Delivery slip, mulch.png") && !(await namesOf(docList(mobile))).includes("image.png")), await namesOf(docList(mobile)));
  await phoneShot("p4-phone-42-documents-list");
  await fits("Documents");
  check("on a phone the orders, Rename in every row, the search box and Filters are easy to tap", (await tall(sortNav(mobile).locator("a, .current"))) >= 44 && (await tall(docList(mobile).getByRole("button", { name: /^Rename / }))) >= 44 && (await tall(findForm(mobile).locator("input.input, button, summary"))) >= 44, `${await tall(sortNav(mobile).locator("a, .current"))} / ${await tall(docList(mobile).getByRole("button", { name: /^Rename / }))} / ${await tall(findForm(mobile).locator("input.input, button, summary"))}`);
  check("on a phone each document's name, and the sections and records named in its row, are 44 pixels tall to tap", (await tall(docList(mobile).locator(".title"))) >= 44 && (await factLinks(docList(mobile))) >= 44, `${await tall(docList(mobile).locator(".title"))} / ${await factLinks(docList(mobile))}`);
  await findForm(mobile).locator("details.filters > summary").tap();
  await findForm(mobile).getByLabel("Business").selectOption({ label: "Garden Center" });
  await findForm(mobile).getByRole("button", { name: "Apply" }).tap();
  await mobile.waitForURL(/business=garden_center/);
  await sortNav(mobile).getByRole("link", { name: "Date added", exact: true }).tap();
  await mobile.waitForURL(/sort=date/);
  await phoneShot("p4-phone-43-documents-filter");
  await fits("Documents by date, with a filter in use");
  check("on a phone the filter boxes and Apply are full size", (await tall(findForm(mobile).locator("select, details .btn"))) >= 44, `${await tall(findForm(mobile).locator("select, details .btn"))}`);

  // A document's page: the PDF drawn to the width of the phone.
  await openDocument(mobile, LEASE);
  check("on a phone a PDF is drawn on its page, no wider than the screen", (await pageDrawn(mobile, "Page 1 of 2")) && (await darkDots(mobile)) > 500 && (await mobile.locator("canvas.pdf-page").evaluate((canvas) => canvas.getBoundingClientRect().right <= document.documentElement.clientWidth && canvas.getBoundingClientRect().width > 300)), `${await saysOf(pdfStatus(mobile))}`);
  // (A phone's screen has up to three dots for each point; the run draws for as many as its phone has: SHOT_SCALE 2 gives three.)
  const pdfDots = await mobile.locator("canvas.pdf-page").evaluate((canvas) => ({ dots: canvas.width, wide: canvas.getBoundingClientRect().width, dense: window.devicePixelRatio }));
  check("on a phone a PDF is drawn with as many dots as the screen has, up to three for each point, so small print stays sharp when zoomed", pdfDots.dots >= Math.floor((pdfDots.wide - 2) * Math.min(pdfDots.dense, 3)) - 2, JSON.stringify(pdfDots));
  await phoneShot("p4-phone-44-document-pdf");
  await fits("A document's page with a PDF");
  check("on a phone Download, the page buttons, Edit, Remove, Take off and Link are full size", (await tall(mainOf(mobile).locator(".document-download .btn, .pdf-pages .btn, .record-actions .btn, .link-section .btn, .link-section select"))) >= 44 && (await height(sectionLinks(mobile).getByRole("button", { name: "Take off 5.2 Signage" }))) >= 44, `${await tall(mainOf(mobile).locator(".document-download .btn, .pdf-pages .btn, .record-actions .btn, .link-section .btn, .link-section select"))} / ${await height(sectionLinks(mobile).getByRole("button", { name: "Take off 5.2 Signage" }))}`);
  await mobile.getByRole("button", { name: "Next page" }).tap();
  check("on a phone Next page draws the next page", await pageDrawn(mobile, "Page 2 of 2"));
  await editLink(mobile).tap();
  await editDoc(mobile).getByLabel("Name", { exact: true }).waitFor();
  await phoneShot("p4-phone-45-document-edit");
  await fits("The form that changes a document");
  check("on a phone the document form's box, choices and button are full size", (await tall(editDoc(mobile).locator("input.input"))) >= 44 && (await tall(editDoc(mobile).locator("label.check"))) >= 44 && (await height(editDoc(mobile).getByRole("button", { name: "Save changes" }))) >= 44);
  await openDocuments(mobile);
  await openDocument(mobile, "Delivery slip, mulch.png");
  await eventually(() => mainOf(mobile).locator("img.document-picture").evaluate((img) => img.complete && img.naturalWidth > 0));
  await phoneShot("p4-phone-46-document-picture");
  await fits("A document's page with a tall photo");
  check("on a phone a tall photo stays inside the screen", await mainOf(mobile).locator("img.document-picture").evaluate((img) => img.getBoundingClientRect().right <= document.documentElement.clientWidth && img.getBoundingClientRect().height <= window.innerHeight && Math.abs(img.clientHeight / img.clientWidth - 4) < 0.05));
  await openDocuments(mobile);
  await openDocument(mobile, "Staff handbook draft.docx");
  await phoneShot("p4-phone-47-document-word");
  await fits("A document's page of a kind that is not shown");
  check("on a phone a Word file says it is not shown, and Download is full size", (await saysOf(mobile.locator(".document-preview p.muted"))) === "A Word file is not shown on this page. Download it to open it on your device." && (await height(mainOf(mobile).getByRole("link", { name: "Download", exact: true }))) >= 44);

  // A file onto a quote from its page: one tap before the phone's own chooser.
  await mobile.goto(wiringQuoteUrl);
  await addFile(mobile).waitFor();
  const [quoteChooser] = await Promise.all([mobile.waitForEvent("filechooser"), addFile(mobile).tap()]);
  check("TAPS: on a phone a file goes onto a quote from its page in one tap before the phone's own chooser", quoteChooser.isMultiple() && (await height(addFile(mobile))) >= 44, `${await height(addFile(mobile))}`);
  await quoteChooser.setFiles([pngFile("Breaker box.png")]);
  check("and is listed on the quote", await eventually(async () => (await filesHead(mobile)) === "Files (2)", 60000), await filesHead(mobile));
  await filesOf(mobile).scrollIntoViewIfNeeded();
  await phoneShot("p4-phone-48-quote-files");
  await fits("A quote's page with its files");
  check("on a phone Choose from Documents under the files is full size and stays inside the screen", (await height(chooseBox(mobile))) >= 44 && (await height(chooseAdd(mobile))) >= 44 && (await chooseBox(mobile).evaluate((box) => box.getBoundingClientRect().right <= document.documentElement.clientWidth)), `${await height(chooseBox(mobile))} / ${await height(chooseAdd(mobile))}`);
  check("on a phone Take off under a file is easy to tap, and stands under the file's words", (await tall(filesOf(mobile).getByRole("button", { name: /^Take off / }))) >= 44 && (await filesOf(mobile).locator("ul.record-list > li").evaluateAll((rows) => rows.every((row) => row.querySelector(".record-row-side").getBoundingClientRect().top >= row.querySelector(".record-row-main").getBoundingClientRect().bottom - 1))), `${await tall(filesOf(mobile).getByRole("button", { name: /^Take off / }))}`);
  await filesOf(mobile).getByRole("button", { name: "Take off Breaker box.png" }).tap();
  await mobile.locator(".action-confirm p").waitFor();
  await phoneShot("p4-phone-49-quote-take-off");
  await fits("A quote's page asking before a file is taken off");
  check("on a phone both answers to Take off are full size", (await tall(mobile.locator(".action-confirm button"))) >= 44);
  await answer(mobile, "Keep it");
  await mobile.goto(paidUrl);
  await addFile(mobile).waitFor();
  await phoneShot("p4-phone-50-payment-files");
  await fits("A payment's page with its receipt");
  await mobile.goto(comparedUrl);
  await mobile.getByRole("heading", { level: 1 }).filter({ hasText: /lighted sign/i }).waitFor();
  await phoneShot("p4-phone-51-compare-files");
  await fits("Quotes side by side with their files");
  await mobile.goto(bracketProposalUrl);
  await addFile(mobile).waitFor();
  await phoneShot("p4-phone-52-proposal-files");
  await fits("A proposal's page with its files");

  // A note with a file.
  await mobile.goto(`${BASE_URL}/daily-log/${signNoteDay}`);
  await signNote(mobile).waitFor();
  check("on a phone Take off beside a note's file is easy to tap", (await height(signNote(mobile).getByRole("button", { name: "Take off Bracket photo.png" }))) >= 44, `${await height(signNote(mobile).getByRole("button", { name: "Take off Bracket photo.png" }))}`);
  const [noteChooser] = await Promise.all([mobile.waitForEvent("filechooser"), signNote(mobile).getByRole("button", { name: /^Add file to / }).tap()]);
  await noteChooser.setFiles([pngFile("Sign from the road.png"), { name: "clip.mov", mimeType: "video/quicktime", buffer: Buffer.from("not kept") }]);
  await eventually(async () => (await signNote(mobile).locator(".note-file").count()) === 2 && (await signNote(mobile).locator(".upload-list .notice").count()) === 1, 60000);
  await phoneShot("p4-phone-53-note-files");
  await fits("A Daily Log day with files on a note, one refused");
  check("on a phone a refused file says why under the note", (await saysOf(signNote(mobile).locator(".upload-list .notice"))) === '"clip.mov" is not a kind of file the app keeps, so it was not kept. It keeps PDFs, photos, Word files, Excel and other spreadsheet files, and plain text files.', await saysOf(signNote(mobile).locator(".upload-list .notice")));

  // Documents under Linked records, and in search.
  await mobile.getByRole("button", { name: "Open menu" }).tap();
  await goToSection(mobile, "Facility and Buildout", "5.2 Signage");
  await linked(mobile).getByRole("list", { name: "Linked documents" }).scrollIntoViewIfNeeded();
  await phoneShot("p4-phone-54-linked-documents");
  await fits("5.2 Signage with a linked document");
  await mobile.goto(`${BASE_URL}/search?q=bracket`);
  await mobile.getByRole("heading", { level: 1, name: "Search" }).waitFor();
  await phoneShot("p4-phone-55-search-documents");
  await fits("Search with documents among the results");
  check("on a phone the documents found are in a group of their own", (await hitsOf(mobile, "Documents")).includes("Bracket photo.png"), await hitsOf(mobile, "Documents"));

  {
  // Pictures inside text (slice 5). (Casey's phone; the notes, the proposal and the section are those of parts 36 to 40.)
  /** Something measured at the phone's own width and at the narrower one. */
  const atBothWidths = async (measure) => {
    const size = mobile.viewportSize();
    const wide = await measure();
    await mobile.setViewportSize({ width: 360, height: size.height });
    const narrow = await measure();
    await mobile.setViewportSize(size);
    return [wide, narrow];
  };
  /** Every picture of a part of the page: no wider than its text, no taller than 70% of the screen (or `tallest`). */
  const picturesFit = async (scope, tallest = null) => {
    await picturesDrawn(scope);
    const sizes = [];
    for (const size of await atBothWidths(() => scope.locator("img[data-document-id]").evaluateAll((all) => all.map((img) => {
      const box = img.getBoundingClientRect();
      const text = img.closest("td, th, .rich, .ProseMirror, .diff").getBoundingClientRect();
      return { wide: Math.round(box.width), tall: Math.round(box.height), room: Math.round(text.width), screen: window.innerHeight, page: document.documentElement.clientWidth };
    })))) sizes.push(...size);
    const ok = sizes.length > 0 && sizes.every((size) => size.wide > 0 && size.wide <= size.room && size.wide <= size.page && size.tall <= (tallest ?? Math.ceil(size.screen * 0.7)));
    return { ok, said: JSON.stringify(sizes) };
  };
  await mobile.goto(todayLog());
  const paintOnPhone = noteWith(mobile, "Paint sample for the patio wall.");
  await paintOnPhone.waitFor();
  let fitted = await picturesFit(paintOnPhone);
  check("on a phone a wide picture in a note and a small one in its comment are no wider than the text", fitted.ok, fitted.said);
  await phoneShot("p4-phone-56-note-with-picture");
  await fits("A Daily Log day with pictures in its notes");
  check("on a phone a picture in a note is a link to its document, large enough to tap", (await height(paintOnPhone.locator(".rich a.rt-picture").first())) >= 44, `${await height(paintOnPhone.locator(".rich a.rt-picture").first())}`);

  // A new note: Formatting, Picture, and the phone's own chooser.
  const mobileEntry = mobile.locator(".note-entry");
  const mobileBox = mobile.getByRole("textbox", { name: "New note" });
  await openNoteBox(mobile);
  check("in a note Picture is two taps away: it is not there before Formatting is tapped", (await pictureTool(mobileEntry).count()) === 0);
  await mobileEntry.getByRole("button", { name: "Formatting" }).tap();
  await chooseFiles(mobile, pictureTool(mobileEntry), [pngFile("Tall shelf.png", TALL_PICTURE)], "tap");
  await mobileBox.locator("img").waitFor();
  check("the second tap opens the phone's chooser, and the picture chosen is in the note", (await blocksOf(mobileBox)) === "IMG|P:", await blocksOf(mobileBox));
  check("on a phone Picture is easy to tap", (await height(pictureTool(mobileEntry))) >= 44, `${await height(pictureTool(mobileEntry))}`);
  await chooseFiles(mobile, pictureTool(mobileEntry), [pngFile("Wide shelf.png", WIDE_PICTURE)], "tap");
  await eventually(async () => (await mobileBox.locator("img").count()) === 2);
  fitted = await picturesFit(mobileBox);
  check("in the box a tall picture is no taller than 70% of the screen and a wide one no wider than the text", fitted.ok, fitted.said);
  // With a picture first in the text and two in a row, a tap puts the cursor above and between them.
  // (The page is moved as a person would move it: the top of the box in view for a tap above the first picture.)
  const tapAndType = async (where, words) => {
    if (where === "above") await mobileEntry.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 90));
    else await mobileBox.locator("img").nth(1).evaluate((img) => window.scrollBy(0, img.getBoundingClientRect().top - window.innerHeight * 0.6));
    await mobile.waitForTimeout(200);
    const first = await mobileBox.locator("img").nth(0).boundingBox();
    const second = await mobileBox.locator("img").nth(1).boundingBox();
    const box = await mobileBox.boundingBox();
    const at = where === "above" ? Math.max(box.y + 3, first.y - 6) : (first.y + first.height + second.y) / 2;
    await mobile.touchscreen.tap(first.x + 20, at);
    await mobile.waitForTimeout(300);
    await mobile.keyboard.type(words);
  };
  await tapAndType("between", "between");
  await tapAndType("above", "above");
  check("a tap above a picture that is first, and one between two pictures in a row, puts the cursor there: typed words land there", (await blocksOf(mobileBox)) === "P:above|IMG|P:between|IMG|P:", await blocksOf(mobileBox));
  // A tall picture whose top has scrolled away: Remove picture stays on screen, under the bar at the top.
  await mobileBox.locator("img").nth(0).evaluate((img) => window.scrollBy(0, img.getBoundingClientRect().top + 120));
  await mobile.waitForTimeout(200);
  await mobile.touchscreen.tap((await mobileBox.locator("img").nth(0).boundingBox()).x + 30, 260);
  await removePicture(mobileEntry).waitFor();
  check("Remove picture stays on screen when the top of the text has scrolled away", (await inView(removePicture(mobileEntry))) && (await removePicture(mobileEntry).evaluate((el) => el.getBoundingClientRect().top)) >= 52 && (await mobileBox.evaluate((el) => el.getBoundingClientRect().top)) < 0, `${await removePicture(mobileEntry).evaluate((el) => el.getBoundingClientRect().top)} / ${await mobileBox.evaluate((el) => el.getBoundingClientRect().top)}`);
  // (Formatting is open here: its buttons and the picture's row stay on screen as one piece, the one under the other.)
  const rowsOnScreen = await mobileEntry.evaluate((el) => {
    const formatting = el.querySelector('[role="toolbar"][aria-label="Formatting"]').getBoundingClientRect();
    const picture = el.querySelector('[role="toolbar"][aria-label="Picture"]').getBoundingClientRect();
    return { formattingTop: Math.round(formatting.top), formattingBottom: Math.round(formatting.bottom), pictureTop: Math.round(picture.top), pictureBottom: Math.round(picture.bottom), screen: window.innerHeight };
  });
  check("the row of a selected picture stands under the formatting buttons, never over them, with both on screen", rowsOnScreen.formattingTop >= 52 && rowsOnScreen.formattingBottom > rowsOnScreen.formattingTop + 40 && rowsOnScreen.pictureTop >= rowsOnScreen.formattingBottom - 1 && rowsOnScreen.pictureBottom <= rowsOnScreen.screen, JSON.stringify(rowsOnScreen));
  // A tap on a picture selects it: Remove picture is there without the keyboard.
  await mobileBox.locator("img").nth(1).evaluate((img) => img.scrollIntoView({ block: "center" }));
  await mobileBox.locator("img").nth(1).tap();
  await removePicture(mobileEntry).waitFor();
  check("a tap on a picture shows Remove picture, easy to tap, whether or not Formatting is open", (await height(removePicture(mobileEntry))) >= 44 && (await inView(removePicture(mobileEntry))), `${await height(removePicture(mobileEntry))}`);
  await phoneShot("p4-phone-57-note-box-pictures");
  await fits("A note being written with two pictures, one selected");
  await mobile.waitForTimeout(700);
  await removePicture(mobileEntry).tap();
  check("Remove picture takes that one out and leaves the rest", (await blocksOf(mobileBox)) === "P:above|IMG|P:between|P:", await blocksOf(mobileBox));
  await mobileEntry.getByRole("button", { name: "Save", exact: true }).tap();
  const shelfNote = noteWith(mobile, "above");
  await shelfNote.locator(".rich img").waitFor();
  fitted = await picturesFit(shelfNote);
  check("saved, the tall picture is no taller than 70% of the screen in the note", fitted.ok && (await picturesDrawn(shelfNote)) === "300", `${fitted.said} / ${await picturesDrawn(shelfNote)}`);
  await phoneShot("p4-phone-58-note-tall-picture");
  await fits("A note with a tall picture");
  // The same two taps on a narrower phone, in a new note that starts with two pictures in a row.
  const shelfId = await shelfNote.locator(".rich img").getAttribute("data-document-id");
  await openNoteBox(mobile);
  await mobile.setViewportSize({ width: 360, height: mobile.viewportSize().height });
  await mobileBox.tap();
  await pasteInto(mobileBox, { html: `<img data-document-id="${shelfId}"><img data-document-id="${shelfId}">` });
  await eventually(async () => (await blocksOf(mobileBox)) === "IMG|IMG|P:");
  await picturesDrawn(mobileBox);
  await tapAndType("between", "between");
  await tapAndType("above", "above");
  check("and on a narrower phone too", (await blocksOf(mobileBox)) === "P:above|IMG|P:between|IMG|P:", await blocksOf(mobileBox));
  await mobile.setViewportSize({ width: 390, height: mobile.viewportSize().height });
  await mobileEntry.getByRole("button", { name: "Cancel", exact: true }).tap();
  await mobileEntry.getByRole("button", { name: "Throw away" }).tap();
  await mobile.getByRole("button", { name: "Add note" }).waitFor();

  // Official text: Picture is one tap away. A wide picture inside a table cell.
  await mobile.goto(equipmentUrl);
  await mobile.getByRole("button", { name: "Edit official" }).tap();
  await officialBox(mobile).waitFor();
  check("in official text Picture is one tap away, and easy to tap", (await pictureTool(officialPart(mobile)).isVisible()) && (await height(pictureTool(officialPart(mobile)))) >= 44, `${await height(pictureTool(officialPart(mobile))).catch(() => "missing")}`);
  await officialBox(mobile).locator("p").last().tap();
  await officialPart(mobile).getByRole("button", { name: "Insert a table" }).tap();
  await officialBox(mobile).locator("table").waitFor();
  await mobile.keyboard.type("Setting");
  await chooseFiles(mobile, pictureTool(officialPart(mobile)), [pngFile("Dial, wide.png", WIDE_PICTURE)], "tap");
  await officialBox(mobile).locator("table img").waitFor();
  fitted = await picturesFit(officialBox(mobile));
  check("in the box a picture inside a table cell stays within the screen", fitted.ok, fitted.said);
  await phoneShot("p4-phone-59-official-box-picture-in-table");
  await fits("Official text being edited with a picture in a table");
  await officialPart(mobile).getByRole("button", { name: "Save as official" }).tap();
  await mobile.getByRole("button", { name: "Edit official" }).waitFor();
  await officialText(mobile).locator("table img").waitFor();
  fitted = await picturesFit(officialText(mobile));
  check("official text with a picture and a picture inside a table: both within the text and the screen", fitted.ok && (await picturesDrawn(officialText(mobile))) === "240|1200", `${fitted.said} / ${await picturesDrawn(officialText(mobile))}`);
  await phoneShot("p4-phone-60-official-text-pictures");
  await fits("A section whose official text has pictures");
  // The comparison of versions.
  await mobile.getByRole("link", { name: "Version history" }).tap();
  await mobile.getByRole("heading", { level: 1, name: "Version history" }).waitFor();
  const newestDiff = mobile.locator(".version-list > li").first().locator(".diff-box");
  await mobile.getByRole("link", { name: /^Show version/ }).first().tap();
  await newestDiff.waitFor();
  fitted = await picturesFit(newestDiff, 160);
  check("in the comparison of versions pictures are small, with the words Picture added above the new one", fitted.ok && (await newestDiff.locator(".diff-picture.added ins").allInnerTexts()).join("|") === "Picture added" && (await newestDiff.locator(".diff-picture.same").count()) === 1, `${fitted.said} / ${(await newestDiff.locator(".diff-picture").evaluateAll((all) => all.map((part) => part.className))).join("|")}`);
  await phoneShot("p4-phone-61-history-pictures");
  await fits("Version history with pictures in the comparison");
  await mobile.goto(grinderProposal);
  await diffOf(mobile).waitFor();
  fitted = await picturesFit(diffOf(mobile), 160);
  check("a proposal's comparison shows its picture the same way on a phone", fitted.ok && (await diffWords(mobile)) === "added:Picture added", `${fitted.said} / ${await diffWords(mobile)}`);
  await phoneShot("p4-phone-62-proposal-picture-added");
  await fits("A proposal that adds a picture");
  // The picture's own page.
  await mobile.goto(todayLog());
  await paintOnPhone.locator(".rich a.rt-picture").first().tap();
  await mobile.getByRole("heading", { level: 1, name: "Patio wall.png" }).waitFor();
  await shownInText(mobile).scrollIntoViewIfNeeded();
  check("on a phone a tap on the picture opens its page, which says where it is shown, in rows that are easy to tap", (await shownRows(mobile)).startsWith(`Note by Kale, ${today()}`) && (await tall(shownInText(mobile).getByRole("link"))) >= 44 && (await saysOf(mainOf(mobile).locator(".stays-in-documents"))) === STAYS, `${await shownRows(mobile)} / ${await tall(shownInText(mobile).getByRole("link"))}`);
  await phoneShot("p4-phone-63-document-shown-in-text");
  await fits("A picture's page with the texts that show it");
  }
  await phone.close();

  // ------------------------------------------------------------------
  section("42. Lists with nothing in them");
  // Kale confirms every order deadline that is waiting, from the list.
  await openList(kale, "/orders", "Order deadlines");
  for (let turn = 0; turn < 30; turn += 1) {
    const waiting = orderList(kale).getByRole("combobox");
    const left = await waiting.count();
    if (left === 0) break;
    await waiting.first().selectOption({ label: "Confirmed" });
    await eventually(async () => (await orderList(kale).getByRole("combobox").count()) === left - 1);
  }
  check("with every order confirmed the list says so, and points to the fold", (await mainOf(kale).getByText("No order deadlines are waiting. The confirmed ones are below.", { exact: true }).isVisible()) && (await orderList(kale).count()) === 0 && (await fold(kale, "Confirmed").locator("summary").innerText()) === "Confirmed (10)", await fold(kale, "Confirmed").locator("summary").innerText());
  await goToSection(kale, "Vendors and Purchasing", "7.2 Order Deadlines");
  check("the home section still draws its block, with one sentence and both links", (await kale.getByRole("region", { name: "Order deadlines", exact: true }).locator("p.muted").innerText()) === "No order deadlines are waiting. The confirmed ones are in the full list." && (await linksOf(kale.getByRole("region", { name: "Order deadlines", exact: true }))) === "Open the full list|Add order deadline" && (await headings(kale)) === "Official|Order deadlines|Discussion");
  // Then he removes them all, and every vendor, each from its own page.
  const removeAll = async (address, heading, list, yes) => {
    for (let turn = 0; turn < 30; turn += 1) {
      await openList(kale, address, heading);
      if (list === "confirmed" && (await fold(kale, "Confirmed").count()) > 0) await fold(kale, "Confirmed").locator("summary").click();
      const from = { confirmed: fold(kale, "Confirmed"), vendors: vendorList(kale), quotes: quoteList(kale), payments: paymentList(kale) }[list];
      const links = from.locator(".title");
      if ((await links.count()) === 0) break;
      await links.first().click();
      await kale.waitForURL(new RegExp(`${address}/${ID}$`));
      await removeHere(kale, yes);
    }
  };
  await removeAll("/orders", "Order deadlines", "confirmed", "Remove order deadline");
  check("with every order deadline removed the list says there are none yet, and keeps Add order deadline and the Removed fold", (await mainOf(kale).getByText("No order deadlines yet.", { exact: true }).isVisible()) && (await fold(kale, "Confirmed").count()) === 0 && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (12)" && (await kale.getByRole("link", { name: "Add order deadline" }).isVisible()), await fold(kale, "Removed").locator("summary").innerText().catch(() => "missing"));
  await removeAll("/vendors", "Vendors", "vendors", "Remove vendor");
  check("with every vendor removed the list says there are none yet, without the filters", (await mainOf(kale).getByText("No vendors yet.", { exact: true }).isVisible()) && (await kale.locator("details.filters-plain").count()) === 0 && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (14)", await fold(kale, "Removed").locator("summary").innerText().catch(() => "missing"));
  await goToSection(kale, "Vendors and Purchasing", "7.1 Vendor Contacts");
  check("an empty list still has its block on the home section, so the first vendor can be added from there", (await kale.getByRole("region", { name: "Vendors", exact: true }).locator("p.muted").innerText()) === "No vendors yet." && (await linksOf(kale.getByRole("region", { name: "Vendors", exact: true }))) === "Open the full list|Add vendor" && (await headings(kale)) === "Official|Vendors|Discussion");
  await shot(kale, "p4-desktop-13-home-section-empty", { fullPage: true });
  await goToSection(kale, "Vendors and Purchasing", "7.2 Order Deadlines");
  check("and so has the other", (await kale.getByRole("region", { name: "Order deadlines", exact: true }).locator("p.muted").innerText()) === "No order deadlines yet.");
  await goToSection(karen, "Vendors and Purchasing", "7.2 Order Deadlines");
  check("an Advisor sees the empty block with Open the full list only", (await karen.getByRole("region", { name: "Order deadlines", exact: true }).locator("p.muted").innerText()) === "No order deadlines yet." && (await linksOf(karen.getByRole("region", { name: "Order deadlines", exact: true }))) === "Open the full list" && (await ownerControls(karen)) === 0);
  await openList(karen, "/vendors", "Vendors");
  check("and an empty list with no control at all", (await mainOf(karen).getByText("No vendors yet.", { exact: true }).isVisible()) && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));

  // Then every quote and every payment, each from its own page.
  await removeAll("/quotes", "Quotes", "quotes", "Remove quote");
  check("with every quote removed the list says there are none yet, without the filters, and keeps Add quote and the Removed fold", (await mainOf(kale).getByText("No quotes yet.", { exact: true }).isVisible()) && (await kale.locator("details.filters-plain").count()) === 0 && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (11)" && (await kale.getByRole("link", { name: "Add quote" }).isVisible()), await fold(kale, "Removed").locator("summary").innerText().catch(() => "missing"));
  await removeAll("/payments", "Payments", "payments", "Remove payment");
  check("with every payment removed the list says there are none yet, and every total is zero", (await mainOf(kale).getByText("No payments yet.", { exact: true }).isVisible()) && (await totalsOf(kale)) === "Totals for all dates: Garden Center $0.00 | Coffee Shop $0.00 | Both $0.00 | All $0.00" && (await kale.locator(".totals-note").innerText()).startsWith("No payments in these dates. ") && (await kale.locator("details.filters-plain").count()) === 0 && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (13)" && (await kale.getByRole("link", { name: "Add payment" }).isVisible()), `${await totalsOf(kale)} / ${await fold(kale, "Removed").locator("summary").innerText().catch(() => "missing")}`);
  await shot(kale, "p4-desktop-28-payments-empty", { fullPage: true });
  await goToSection(kale, "Finance", "8.2 Quotes");
  check("the empty quotes list still has its block on 8.2, so the first quote can be added from there", (await kale.getByRole("region", { name: "Quotes", exact: true }).locator("p.muted").innerText()) === "No quotes yet." && (await linksOf(kale.getByRole("region", { name: "Quotes", exact: true }))) === "Open the full list|Add quote" && (await headings(kale)) === "Official|Quotes|Discussion");
  await goToSection(kale, "Finance", "8.3 Payments Log");
  check("and so has the payments list on 8.3", (await kale.getByRole("region", { name: "Payments", exact: true }).locator("p.muted").innerText()) === "No payments yet." && (await linksOf(kale.getByRole("region", { name: "Payments", exact: true }))) === "Open the full list|Add payment" && (await headings(kale)) === "Official|Payments|Discussion");
  await goToSection(karen, "Finance", "8.3 Payments Log");
  check("an Advisor sees the empty payments block with Open the full list only", (await karen.getByRole("region", { name: "Payments", exact: true }).locator("p.muted").innerText()) === "No payments yet." && (await linksOf(karen.getByRole("region", { name: "Payments", exact: true }))) === "Open the full list" && (await ownerControls(karen)) === 0);
  await openList(karen, "/payments", "Payments");
  check("and an empty payments list with four totals of zero and no control at all", (await mainOf(karen).getByText("No payments yet.", { exact: true }).isVisible()) && (await totalsOf(karen)).endsWith("All $0.00") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));
  await openList(karen, "/quotes", "Quotes");
  check("and an empty quotes list with no control at all", (await mainOf(karen).getByText("No quotes yet.", { exact: true }).isVisible()) && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));

  // Then every to-do and every milestone (slice 3), each from its own page.
  for (let turn = 0; turn < 40; turn += 1) {
    await kale.goto(`${BASE_URL}/todo?show=all`);
    await kale.getByRole("heading", { level: 1, name: "To-do", exact: true }).waitFor();
    const names = mainOf(kale).locator("ul[aria-label='To-dos'] .title");
    if ((await names.count()) === 0) break;
    await names.first().click();
    await kale.waitForURL(new RegExp(`/todo/${ID}$`));
    await removeHere(kale, "Remove to-do");
  }
  check("with every to-do removed the To-do page says there are none yet, keeps the quick-add line and the Removed fold, and offers no choices", (await mainOf(kale).getByText("No to-dos yet.", { exact: true }).isVisible()) && (await kale.getByRole("form", { name: "Add a to-do" }).isVisible()) && (await kale.getByRole("navigation", { name: "Order and filter of the to-dos" }).count()) === 0 && /^Removed \(\d+\)$/.test(await fold(kale, "Removed").locator("summary").innerText()), await mainOf(kale).innerText());
  for (let turn = 0; turn < 40; turn += 1) {
    await openList(kale, "/timeline", "Timeline");
    const names = mainOf(kale).locator("section.timeline-week .title");
    if ((await names.count()) === 0) break;
    await names.first().click();
    await kale.waitForURL(new RegExp(`/timeline/${ID}$`));
    await removeHere(kale, "Remove milestone");
  }
  check("with every milestone removed the timeline says there are none yet, and keeps the countdown, Add milestone and the Removed fold", (await mainOf(kale).getByText("No milestones yet.", { exact: true }).isVisible()) && (await saysOf(kale.locator(".timeline-opening"))).startsWith("60 days until opening") && (await kale.getByRole("link", { name: "Add milestone" }).isVisible()) && (await kale.getByRole("navigation", { name: "View of the timeline" }).count()) === 0 && /^Removed \(\d+\)$/.test(await fold(kale, "Removed").locator("summary").innerText()), await mainOf(kale).innerText());
  await shot(kale, "p4-desktop-44-timeline-empty", { fullPage: true });
  await navOf(kale).getByRole("link", { name: "10 Opening Timeline" }).click();
  await kale.getByRole("heading", { level: 1, name: "10 Opening Timeline" }).waitFor();
  check("the empty timeline still has its block on 10 Opening Timeline, so the first milestone can be added from there", (await kale.getByRole("region", { name: "Timeline", exact: true }).locator("p.muted").innerText()) === "No milestones yet." && (await linksOf(kale.getByRole("region", { name: "Timeline", exact: true }))) === "Open the full list|Add milestone" && (await headings(kale)) === "Official|Timeline|Discussion");
  await navOf(kale).getByRole("link", { name: "Today", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  const emptyTodos = kale.getByRole("region", { name: "To-dos (0)" });
  const emptyComing = kale.getByRole("region", { name: "Coming up (0)" });
  check("with nothing due and nothing coming up, Today still draws both blocks: each keeps its heading, its links and one muted sentence", (await saysOf(emptyTodos.locator("p.muted"))) === "Nothing is due today, and nothing is overdue." && (await linksOf(emptyTodos)) === "To-do|Add to-do" && (await saysOf(emptyComing.locator("p.muted"))) === "Nothing is overdue, and nothing comes up in the next 14 days." && (await linksOf(emptyComing)) === "Order deadlines|Quotes|Timeline" && (await linksOf(kale.getByRole("navigation", { name: "Lists" }))) === "Order deadlines|Quotes|Payments|Vendors|Timeline", `${await saysOf(emptyTodos.locator("p.muted"))} / ${await saysOf(emptyComing.locator("p.muted"))}`);
  await shot(kale, "p4-desktop-45-today-empty", { fullPage: true });
  // Then every document (slice 4), each from its own page. A picture that a text shows (slice 5)
  // has no Remove and stays: nothing a text ever showed may disappear.
  let staying = 0;
  for (let turn = 0; turn < 60; turn += 1) {
    await openDocuments(kale);
    const names = docList(kale).locator(".title");
    if ((await names.count()) <= staying) break;
    await names.nth(staying).click();
    await kale.waitForURL(new RegExp(`/documents/${ID}$`));
    await editLink(kale).waitFor();
    if ((await mainOf(kale).locator(".stays-in-documents").count()) > 0) {
      staying += 1;
      continue;
    }
    await mainOf(kale).getByRole("button", { name: "Remove", exact: true }).click();
    await kale.getByRole("button", { name: "Remove document", exact: true }).click();
    await kale.locator(".notice").filter({ hasText: /^Removed by / }).waitFor();
  }
  await openDocuments(kale);
  const SHOWN_IN_TEXT = ["Darker sample.png", "Dial, wide.png", "Grinder setting.png", "Grinder, new setting.png", "Only a picture.png", "Patio wall.png", "Tall shelf.png", "dropped.png", "screenshot.png"];
  const leftOf = async (page) => (await namesOf(docList(page))).split("|").sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join("|");
  check("with every document removed that can be, what is left are the pictures that a saved text shows; a picture that never reached a saved text was removed like any document", (await leftOf(kale)) === [...SHOWN_IN_TEXT].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join("|") && (await kale.getByRole("button", { name: "Upload", exact: true }).isVisible()) && /^Removed \(\d+\)$/.test(await fold(kale, "Removed").locator("summary").innerText()), await leftOf(kale));
  await shot(kale, "p4-desktop-61-documents-only-pictures-in-text", { fullPage: true });
  await openDocuments(karen);
  check("an Advisor sees those too, with nothing to change", (await leftOf(karen)) === (await leftOf(kale)) && (await ownerControls(karen)) === 0, await controlsOf(karen));
  await goToSection(kale, "Facility and Buildout", "5.2 Signage");
  check("a section whose linked records were all removed shows no Linked records any more", (await headings(kale)) === "Official|Discussion", await headings(kale));
  await navOf(karen).getByRole("link", { name: "Today", exact: true }).click();
  await karen.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  check("an Advisor sees the two empty blocks too, without Add to-do", (await linksOf(karen.getByRole("region", { name: "To-dos (0)" }))) === "To-do" && (await saysOf(karen.getByRole("region", { name: "Coming up (0)" }).locator("p.muted"))) === "Nothing is overdue, and nothing comes up in the next 14 days." && (await ownerControls(karen)) === 0);
  await openList(karen, "/timeline", "Timeline");
  check("and an empty timeline and an empty To-do page with no control at all", (await mainOf(karen).getByText("No milestones yet.", { exact: true }).isVisible()) && (await controlsOf(karen)) === "" && (await landsOn(`${BASE_URL}/todo`)) === "/todo To-do (0 forms)" && (await mainOf(karen).getByText("No to-dos yet.", { exact: true }).isVisible()) && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));

  // ------------------------------------------------------------------
  section("An Add whose answer is lost on the way");
  // A phone with a poor connection: the press reaches the app and is saved, and the answer never arrives.
  // (On a tab of its own: the browser itself reports a request that got no answer, which is no error of the app.)
  const lostTab = await kale.context().newPage();
  /** Let the next thing this page sends reach the app, and lose the answer. Hands back how many answers were lost. */
  const loseNextAnswer = async (page) => {
    let lost = 0;
    await page.route("**/*", async (route) => {
      if (route.request().method() !== "POST" || lost > 0) return route.fallback();
      lost += 1;
      await route.fetch().catch(() => null);
      return route.abort();
    });
    return () => lost;
  };
  await lostTab.goto(`${BASE_URL}/payments/new`);
  const lostPayment = lostTab.getByRole("form", { name: "New payment" });
  const addLostPayment = lostPayment.getByRole("button", { name: "Add payment" });
  await eventually(() => addLostPayment.isEnabled());
  await lostPayment.getByLabel("Paid to", { exact: true }).selectOption({ label: "New vendor" });
  await lostPayment.getByLabel("Company or name").fill("Lost Answer Supply");
  await lostPayment.getByLabel("Amount", { exact: true }).fill("60");
  await lostPayment.getByLabel("Payment method").selectOption({ label: "Cash" });
  await lostPayment.getByRole("radio", { name: "Coffee Shop", exact: true }).check();
  let lostAnswers = await loseNextAnswer(lostTab);
  await addLostPayment.click();
  check("a payment whose answer is lost: the form says it did not go through, and keeps what was typed", (await eventually(async () => (await alertText(lostPayment)) === "That did not go through. Check your connection and try again. Nothing you typed is lost.")) && lostAnswers() === 1 && (await lostPayment.getByLabel("Amount", { exact: true }).inputValue()) === "60", `${await alertText(lostPayment)} / ${lostAnswers()} lost`);
  await lostTab.unroute("**/*");
  await openList(kale, "/payments", "Payments");
  check("it was saved all the same: the payment is in the list", (await namesOf(paymentList(kale))) === "$60.00 to Lost Answer Supply", await namesOf(paymentList(kale)));
  await eventually(() => addLostPayment.isEnabled());
  await addLostPayment.click();
  await lostTab.waitForURL(new RegExp(`/payments/${ID}$`));
  await lostTab.getByRole("heading", { level: 1, name: "$60.00 to Lost Answer Supply" }).waitFor();
  await openList(kale, "/payments", "Payments");
  check("pressing Add payment again adds no second payment: the list has it once and the sums count it once", (await namesOf(paymentList(kale))) === "$60.00 to Lost Answer Supply" && (await totalsOf(kale)).endsWith("| All $60.00"), `${await namesOf(paymentList(kale))} / ${await totalsOf(kale)}`);
  await openList(kale, "/vendors", "Vendors");
  check("and no second new vendor", (await namesOf(vendorList(kale))) === "Lost Answer Supply", await namesOf(vendorList(kale)));
  // Any other new record has nothing to tell a second press from the first, so its form says what may have happened.
  await lostTab.goto(`${BASE_URL}/vendors/new`);
  const lostVendor = lostTab.getByRole("form", { name: "New vendor" });
  await lostVendor.getByRole("textbox", { name: "Notes" }).waitFor();
  await lostVendor.getByLabel("Company", { exact: true }).fill("Twice Asked Greenhouse");
  lostAnswers = await loseNextAnswer(lostTab);
  await lostVendor.getByRole("button", { name: "Add vendor" }).click();
  check("a new vendor whose answer is lost: the form says it may have been saved, and to look at the list before trying again", (await eventually(async () => (await alertText(lostVendor)) === "That did not go through, or its answer was lost on the way. It may have been saved all the same: check your connection and look at the list before trying again, so it is not added twice. What you typed is still on this page.")) && lostAnswers() === 1 && (await lostVendor.getByLabel("Company", { exact: true }).inputValue()) === "Twice Asked Greenhouse", `${await alertText(lostVendor)} / ${lostAnswers()} lost`);
  await lostTab.unroute("**/*");
  await openList(kale, "/vendors", "Vendors");
  check("and it was saved: the list has it, once", (await namesOf(vendorList(kale))) === "Lost Answer Supply|Twice Asked Greenhouse", await namesOf(vendorList(kale)));
  await lostTab.close();

  check("no page of this test opened a pop-up", (await kale.getByRole("dialog").count()) + (await casey.getByRole("dialog").count()) + (await karen.getByRole("dialog").count()) === 0);
  check("no errors were reported by the browser", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}

run(main);
