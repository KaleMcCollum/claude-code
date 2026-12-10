/**
 * Browser test for Phase 4 (Operations records). Each slice of the phase
 * adds its parts here. Slice 1 (parts 1 to 10): the lists on their home
 * sections' pages, vendors, order deadlines. Slice 2 (parts 11 to 20):
 * quotes with the side-by-side page, payments with their totals, and a
 * vendor's page listing its quotes, order deadlines and payments. Both
 * slices share "Phone" and "Lists with nothing in them" at the end.
 * Run with scripts/run-e2e.sh (see e2e/helpers.cjs). The vendors, order
 * deadlines, quotes and payments that are already there when the test
 * starts come from e2e/phase4.seed.ts. Everything in both files is made up.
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
  /^(Add vendor|Add order deadline|Add quote|Add payment|Edit|Edit official|Propose a change|Remove.*|Restore.*|Save changes|Keep it|Status.*)$/;
async function ownerControls(page) {
  const main = mainOf(page);
  return (
    (await main.getByRole("button", { name: OWNER_CONTROLS }).count()) +
    (await main.getByRole("link", { name: OWNER_CONTROLS }).count()) +
    (await main.getByRole("combobox", { name: OWNER_CONTROLS }).count())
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
  return plainSpaces((await page.locator(".record-history").allInnerTexts()).join(" | "));
}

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

  // The quotes of the seed, as each reads in a list (the same for an Owner and an Advisor:
  // in a list a quote's status is a word) ...
  const Q_CUPS = "Paper cups, 10 cases / Lena Brandt, Brandt Paper Goods · $486.00 · Declined · Coffee Shop";
  const Q_BASKETS = "Spring hanging baskets, 60 / Valley Greenhouse Supply · No amount yet · Requested · Garden Center";
  const Q_SIGN_NORTHSIDE = () => `Lighted Sign for the Coffee Window / Sam Ortega, Northside Electric · $2,140.00 · Received · Coffee Shop / Valid until ${nearDay(day(-1))}`;
  const Q_SIGN_PRAIRIE = () => `Lighted sign for the coffee window / ${PRAIRIE} · $1,850.00 · Received · Coffee Shop / Valid until ${nearDay(day(9))}`;
  const Q_WIRING = () => `Patio wiring / Sam Ortega, Northside Electric · $4,200.50 · Approved · Garden Center / Valid until ${nearDay(day(20))}`;
  const Q_PLANTERS = "Clay planters for the entrance / Old Mill Pottery (removed) · $640.00 · Received · Garden Center";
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
  check("the removed vendor's page says who removed it and when, and offers Restore instead of Edit and Remove", (await removedNotice(casey).locator("p").innerText()) === `Removed by Casey, ${today()}. This vendor is hidden from the list and can no longer be chosen on a form. Nothing was deleted.` && (await removedNotice(casey).getByRole("button").allInnerTexts()).join("|") === "Restore" && (await casey.locator(".record-actions").count()) === 0, await removedNotice(casey).innerText());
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
  check("the link leads to the removed vendor's page, which lists the order", (await removedNotice(kale).locator("p").innerText()).startsWith(`Removed by Kale, ${addedOn(0)}.`) && (await namesOf(kale.getByRole("region", { name: "Order deadlines (1)" }))) === "Clay pots for the patio");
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
  check("its page then says who removed it, and has Restore in place of every other control", (await removedNotice(casey).locator("p").innerText()) === `Removed by Casey, ${today()}. This order deadline is hidden from the list. Nothing was deleted.` && (await controlsOf(casey)) === "button:Restore" && (await factsOf(casey)).includes("Status: Submitted"), `${await removedNotice(casey).innerText()} / ${await controlsOf(casey)}`);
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
  check("a removed vendor that an order still names can be read by her, without Restore", (await removedNotice(karen).locator("p").innerText()).startsWith("Removed by Kale, ") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));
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
  check("the block lists the five newest quotes, each with its vendor, amount, status as a word and business", rows.join(" || ") === [Q_CUPS, Q_BASKETS, Q_SIGN_NORTHSIDE(), Q_SIGN_PRAIRIE(), Q_WIRING()].join(" || "), rows.join(" || "));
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
  check("quotes are listed newest first; a quote with no amount says so, and one from a removed vendor still names it", rows.join(" || ") === [Q_CUPS, Q_BASKETS, Q_SIGN_NORTHSIDE(), Q_SIGN_PRAIRIE(), Q_WIRING(), Q_PLANTERS].join(" || "), rows.join(" || "));
  const compareLinks = async (page) => (await quoteList(page).getByRole("link", { name: /^Compare/ }).evaluateAll((links) => links.map((link) => `${link.closest("li").querySelector(".title").textContent}: ${link.textContent} ${new URL(link.href).searchParams.get("project")}`))).join(" | ");
  check("the two quotes for one project (typed with different capitals) offer Compare (2); no other quote offers it", (await compareLinks(kale)) === "Lighted Sign for the Coffee Window: Compare (2) Lighted Sign for the Coffee Window | Lighted sign for the coffee window: Compare (2) Lighted sign for the coffee window", await compareLinks(kale));
  check("in the list a status is a word: nothing in a row can be changed", (await quoteList(kale).locator("select, button, input").count()) === 0 && (await controlsOf(kale)) === "select:business|select:status|button:Apply|button:Restore Snow removal, whole season (Mike)", await controlsOf(kale));
  check("the vendor in a row leads to the vendor", /^\/vendors\/[0-9a-f-]{36}$/.test(await leadsTo(quoteList(kale).getByRole("link", { name: "Old Mill Pottery (removed)" }))));
  check("the page says how the list is ordered", (await kale.locator(".page-head .meta").innerText()) === "Newest first. Where a project has more than one quote, Compare shows them side by side.", await kale.locator(".page-head .meta").innerText());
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
  await kale.waitForURL(new RegExp(`/quotes/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: NEON_PROJECT }).waitFor();
  const neonUrl = kale.url();
  check("saving opens the quote's page: the amount is shown as dollars and cents however it was typed, the dates in words, the notes as typed", (await factsOf(kale)) === `Vendor: Red Valley Neon | Amount: $1,975.50 | Date received: ${fullDay(day(-1))} | Valid until: ${fullDay(day(30))} | Work date: ${fullDay(day(21))} | Status: [Received] | Business: Coffee Shop | Linked section: 5.2 Signage | Notes: ${NEON_NOTES}`, await factsOf(kale));
  check("the quiet line says who added it, and the copy of the notes on the device is gone", (await historyOf(kale)) === `Added by Kale, ${today()}` && (await draftKeys(kale, "quote:")).length === 0, `${await historyOf(kale)} / ${(await draftKeys(kale)).join(", ")}`);
  check("the vendor and the linked section are links", /^\/vendors\//.test(await leadsTo(kale.locator(".record-facts").getByRole("link", { name: "Red Valley Neon" }))) && /^\/sections\//.test(await leadsTo(kale.locator(".record-facts").getByRole("link", { name: "5.2 Signage" }))));
  check("its page says the project now has three quotes, and offers Compare (3)", plainSpaces(await saysOf(kale.locator(".record-compare"))) === "There are 3 quotes for this project. Compare (3)", await saysOf(kale.locator(".record-compare")));
  check("an Owner has the status in a box, Edit, Remove and Add payment there", (await controlsOf(kale)) === "select:Status|button:Remove" && (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove" && (await linksOf(kale.getByRole("region", { name: "Payments (0)" }))) === "Add payment" && (await kale.getByRole("region", { name: "Payments (0)" }).locator("p.muted").innerText()) === "No payments have been recorded for this quote.", await controlsOf(kale));

  // A second new quote, for both businesses, with as little as the form allows.
  await kale.goto(`${BASE_URL}/quotes/new`);
  await quoteNotes.waitFor();
  await projectBox.fill("Parking lot striping");
  await newQuote.getByLabel("Vendor", { exact: true }).selectOption({ label: "New vendor" });
  await newQuote.getByLabel("Company or name").fill("Valley Line Painting");
  await newQuote.getByLabel("Amount", { exact: true }).fill("3,600");
  await newQuote.getByRole("radio", { name: "Both", exact: true }).check();
  await addQuote.click();
  await kale.waitForURL(new RegExp(`/quotes/${ID}$`));
  await kale.getByRole("heading", { level: 1, name: "Parking lot striping" }).waitFor();
  check("a quote can be saved with a project, a vendor and a business only; what was left empty says so", (await factsOf(kale)) === "Vendor: Valley Line Painting | Amount: $3,600.00 | Date received: Not filled in | Valid until: Not filled in | Work date: Not filled in | Status: [Requested] | Business: Both | Linked section: No section | Notes: Not filled in" && (await kale.locator(".record-compare").count()) === 0, await factsOf(kale));
  await kale.getByRole("navigation", { name: "Back" }).getByRole("link", { name: "Quotes" }).click();
  await kale.getByRole("heading", { level: 1, name: "Quotes", exact: true }).waitFor();
  check("the new quotes are at the top of the list, and the project with three quotes offers Compare (3) on each", (await namesOf(quoteList(kale))) === `Parking lot striping|${NEON_PROJECT}|Paper cups, 10 cases|Spring hanging baskets, 60|Lighted Sign for the Coffee Window|Lighted sign for the coffee window|Patio wiring|Clay planters for the entrance` && (await quoteList(kale).getByRole("link", { name: "Compare (3)", exact: true }).count()) === 3 && (await quoteList(kale).getByRole("link", { name: /^Compare/ }).count()) === 3, `${await namesOf(quoteList(kale))} / ${await compareLinks(kale)}`);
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
  check("Compare (3) opens the project's quotes, named as its first quote spelled it", new URL(kale.url()).pathname === "/quotes/compare" && new URL(kale.url()).searchParams.get("project") === NEON_PROJECT && (await kale.locator(".page-head .meta").innerText()) === "3 quotes for this project, side by side, in the order they were added.", `${kale.url()} / ${await kale.locator(".page-head .meta").innerText()}`);
  const SIDE_BY_SIDE = () => [
    `Vendor: ${PRAIRIE} | Sam Ortega, Northside Electric | Red Valley Neon`,
    "Amount: $1,850.00 | $2,140.00 | $1,975.50",
    `Date received: ${fullDay(day(-11))} | ${fullDay(day(-9))} | ${fullDay(day(-1))}`,
    `Valid until: ${fullDay(day(9))} | ${fullDay(day(-1))} | ${fullDay(day(30))}`,
    `Work date: Not filled in | ${fullDay(day(16))} | ${fullDay(day(21))}`,
    "Status: Received | Received | Received",
  ].join(" || ");
  check("one column per quote and one row per short fact, with the fact's name on a line above its row", (await compareOf(kale)) === SIDE_BY_SIDE(), await compareOf(kale));
  const comparedQuotes = kale.locator("section.block");
  check("the long parts follow below, quote by quote, each under its vendor and amount", plainSpaces((await comparedQuotes.getByRole("heading", { level: 2 }).allInnerTexts()).join("|")) === `${PRAIRIE} · $1,850.00|Sam Ortega, Northside Electric · $2,140.00|Red Valley Neon · $1,975.50` && (await factsOf(comparedQuotes.nth(0))) === `Business: Coffee Shop | Linked section: 5.2 Signage | Notes: ${SIGN_NOTES}` && (await factsOf(comparedQuotes.nth(1))) === "Business: Coffee Shop | Linked section: No section | Notes: Not filled in" && (await factsOf(comparedQuotes.nth(2))) === `Business: Coffee Shop | Linked section: 5.2 Signage | Notes: ${NEON_NOTES}`, `${plainSpaces((await comparedQuotes.getByRole("heading", { level: 2 }).allInnerTexts()).join("|"))} / ${await factsOf(comparedQuotes.nth(0))} / ${await factsOf(comparedQuotes.nth(1))} / ${await factsOf(comparedQuotes.nth(2))}`);
  const compareBox = kale.getByRole("region", { name: "Quotes side by side" });
  check("nothing can be changed there, each quote can be opened, and on a computer the table needs no scrolling", (await controlsOf(kale)) === "" && (await leadsTo(comparedQuotes.nth(2).getByRole("link", { name: "Open this quote from Red Valley Neon" }))) === new URL(neonUrl).pathname && (await compareBox.evaluate((box) => box.scrollWidth <= box.clientWidth)));
  await shot(kale, "p4-desktop-18-compare", { fullPage: true });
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
  check("the side-by-side page follows: the new amount, and each quote's status as a word", (await compareOf(kale)).includes("Amount: $1,800.00 | $2,140.00 | $1,975.50") && (await compareOf(kale)).endsWith("Status: Approved | Declined | Received"), await compareOf(kale));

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
  check("its page then says who removed it, and has Restore in place of every other control", (await removedNotice(casey).locator("p").innerText()) === `Removed by Casey, ${today()}. This quote is hidden from the list and can no longer be chosen on a payment. Nothing was deleted.` && (await controlsOf(casey)) === "button:Restore" && (await factsOf(casey)).includes("Status: Declined") && (await casey.getByRole("link", { name: "Add payment" }).count()) === 0, `${await removedNotice(casey).innerText()} / ${await controlsOf(casey)}`);
  await saveQuote.click();
  check("Save on a quote that was removed meanwhile says who removed it, and the form stays with everything typed", (await eventually(async () => (await alertText(editQuote)) === removedBy("Casey", "quote"))) && (await heldByQuoteForm(editQuote)) === cupsTyped && kale.url() === `${cupsQuoteUrl}/edit`, await alertText(editQuote));
  await kale.goto(`${cupsQuoteUrl}/edit`);
  await kale.getByRole("heading", { level: 1 }).waitFor();
  check("the edit form of a removed quote cannot be opened: its address leads to the quote's page", kale.url() === cupsQuoteUrl && (await mainOf(kale).locator("form").count()) === 0, kale.url());
  await openList(kale, "/quotes", "Quotes");
  await fold(kale, "Removed").locator("summary").click();
  check("the removed quote has left the list and is under Removed (2), the latest removal first", !(await namesOf(quoteList(kale))).includes("Paper cups") && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (2)" && (await namesOf(fold(kale, "Removed"))) === "Paper cups, 10 cases|Snow removal, whole season", await namesOf(fold(kale, "Removed")));
  await fold(kale, "Removed").getByRole("button", { name: "Restore Paper cups, 10 cases (Lena Brandt, Brandt Paper Goods)" }).click();
  check("Restore puts it back in the list where it was, as it was saved", (await eventually(async () => (await rowsOf(quoteList(kale))).includes(Q_CUPS))) && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (1)", (await rowsOf(quoteList(kale))).join(" || "));
  // The quote the seed removed: its page still opens, for the payment that names it.
  if (!(await fold(kale, "Removed").evaluate((el) => el.open))) await fold(kale, "Removed").locator("summary").click();
  await fold(kale, "Removed").getByRole("link", { name: "Snow removal, whole season" }).click();
  await kale.getByRole("heading", { level: 1, name: "Snow removal, whole season" }).waitFor();
  check("a removed quote's page keeps its payments, and offers no Add payment", (await removedNotice(kale).locator("p").innerText()).startsWith(`Removed by Kale, ${addedOn(0)}.`) && (await controlsOf(kale)) === "button:Restore" && (await namesOf(kale.getByRole("region", { name: "Payments (1)" }))) === "$150.00 to Mike" && (await kale.getByRole("link", { name: "Add payment" }).count()) === 0, await controlsOf(kale));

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
  check("a payment's page shows every field; who was paid is a link to the vendor", (await factsOf(kale)) === `Paid on: ${fullDay(day(-5))} | Paid to: Lena Brandt, Brandt Paper Goods | Amount: $75.00 | Payment method: Card | Purpose: Sample cups | Business: Coffee Shop | Quote: No quote` && /^\/vendors\//.test(await leadsTo(kale.locator(".record-facts").getByRole("link", { name: "Lena Brandt, Brandt Paper Goods" }))) && (await controlsOf(kale)) === "button:Remove", `${await factsOf(kale)} / ${await controlsOf(kale)}`);
  await mainOf(kale).getByRole("button", { name: "Remove", exact: true }).click();
  check("removing a payment asks first, in place, and says it will no longer be counted", (await kale.getByRole("group", { name: "Remove" }).locator("p").first().innerText()) === REMOVE_PAYMENT && (await kale.getByRole("group", { name: "Remove" }).getByRole("button").allInnerTexts()).join("|") === "Remove payment|Keep it" && (await kale.getByRole("dialog").count()) === 0, await kale.getByRole("group", { name: "Remove" }).locator("p").first().innerText());
  await kale.getByRole("button", { name: "Remove payment" }).click();
  await removedNotice(kale).waitFor();
  check("a removed payment's page says who removed it and that it is not counted, with Restore only", (await removedNotice(kale).locator("p").innerText()) === `Removed by Kale, ${today()}. This payment is hidden from the list and is not counted in any total. Nothing was deleted.` && (await controlsOf(kale)) === "button:Restore", `${await removedNotice(kale).innerText()} / ${await controlsOf(kale)}`);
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
  check("an Owner has Edit and Remove on a payment's page", (await mainOf(kale).locator(".record-actions").locator("a, button").allInnerTexts()).join("|") === "Edit|Remove" && (await controlsOf(kale)) === "button:Remove");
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
  check("its quotes, the newest first, without repeating the vendor", rows.join(" || ") === `Lighted Sign for the Coffee Window / $2,140.00 · Declined · Coffee Shop / Valid until ${nearDay(day(-1))} || Patio wiring / $4,200.50 · Approved · Garden Center / Valid until ${nearDay(day(20))}`, rows.join(" || "));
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
  check("she reads the whole list, amounts and statuses included", rows.join(" || ") === ["Parking lot striping / Valley Line Painting · $3,600.00 · Requested · Both", `${NEON_PROJECT} / Red Valley Neon · $1,975.50 · Received · Coffee Shop / Valid until ${nearDay(day(30))}`, Q_BASKETS, `Lighted Sign for the Coffee Window / Sam Ortega, Northside Electric · $2,140.00 · Declined · Coffee Shop / Valid until ${nearDay(day(-1))}`, `Lighted sign for the coffee window / ${PRAIRIE} · $1,800.00 · Approved · Coffee Shop / Valid until ${nearDay(day(9))}`, Q_WIRING(), "Clay planters for the entrance / Old Mill Pottery (removed) · $615.00 · Received · Garden Center"].join(" || "), rows.join(" || "));
  check("the only controls on her list of quotes are the filters', and she has no Removed fold", (await controlsOf(karen)) === "select:business|select:status|button:Apply" && (await ownerControls(karen)) === 0 && (await mainOf(karen).getByRole("link", { name: /Add/ }).count()) === 0 && (await fold(karen, "Removed").count()) === 0 && (await karen.getByText("Snow removal").count()) === 0, await controlsOf(karen));
  await quoteList(karen).getByRole("link", { name: "Compare (3)", exact: true }).first().click();
  await karen.getByRole("heading", { level: 1, name: "Lighted sign for the coffee window", exact: true }).waitFor();
  check("she can compare the quotes for a project", (await compareOf(karen)).startsWith(`Vendor: ${PRAIRIE} | Sam Ortega, Northside Electric | Red Valley Neon || Amount: $1,800.00 | $2,140.00 | $1,975.50 || `) && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await compareOf(karen));
  await karen.goto(wiringUrl);
  await karen.getByRole("heading", { level: 1, name: "Patio wiring" }).waitFor();
  check("a quote's page shows her every field, the status as a word, the payments and their sum, and no control at all", (await factsOf(karen)).includes("| Amount: $4,200.50 |") && (await factsOf(karen)).includes("| Status: Approved |") && (await namesOf(karen.getByRole("region", { name: "Payments (3)" }))).startsWith("$2,100.50 to ") && (await saysOf(karen.locator(".record-sum"))) === "Total paid for this quote: $4,200.50" && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0 && (await karen.getByRole("link", { name: "Add payment" }).count()) === 0, `${await factsOf(karen)} / ${await controlsOf(karen)}`);
  landed = await landsOn(`${wiringUrl}/edit`);
  check("the address of a quote's edit form sends her back to its page", landed === `${new URL(wiringUrl).pathname} Patio wiring (0 forms)`, landed);
  landed = await landsOn(`${BASE_URL}/quotes/new`);
  check("and the address of the New quote form sends her to the list", landed === "/quotes Quotes (1 forms)" && (await controlsOf(karen)) === "select:business|select:status|button:Apply", landed);
  await karen.goto(cupsQuoteUrl);
  await karen.getByRole("heading", { level: 1, name: "Paper cups, 10 cases" }).waitFor();
  check("a removed quote can be read by her at its address, without Restore", (await removedNotice(karen).locator("p").innerText()).startsWith("Removed by Casey, ") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));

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
  check("a removed payment can be read by her at its address, without Restore", (await removedNotice(karen).locator("p").innerText()).startsWith("Removed by Kale, ") && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));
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
  section("21. Phone");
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
  check("on a phone every vendor's name, Add vendor and Filters are easy to tap", titleHeights.every((tall) => tall >= 36) && (await height(mobile.getByRole("link", { name: "Add vendor" }))) >= 44 && (await height(mobile.locator("details.filters-plain summary"))) >= 44, `${Math.min(...titleHeights)} / ${await height(mobile.getByRole("link", { name: "Add vendor" }))} / ${await height(mobile.locator("details.filters-plain summary"))}`);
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
  check("on a phone every quote's name, Add quote and Filters are easy to tap", (await tall(quoteList(mobile).locator(".title"))) >= 36 && (await height(mobile.getByRole("link", { name: "Add quote" }))) >= 44 && (await height(mobile.locator("details.filters-plain summary"))) >= 44, `${await tall(quoteList(mobile).locator(".title"))} / ${await height(mobile.getByRole("link", { name: "Add quote" }))}`);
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
  check("on a phone the quote form's boxes, choices, Formatting, Add quote and Cancel are full size", (await tall(mobileQuote.locator("input.input, select.select"))) >= 44 && (await tall(mobileQuote.locator("label.check"))) >= 44 && (await height(mobileQuote.getByRole("button", { name: "Formatting" }))) >= 44 && (await height(mobileAddQuote)) >= 44 && (await height(mobileQuote.getByRole("link", { name: "Cancel" }))) >= 44, `${await tall(mobileQuote.locator("input.input, select.select"))} / ${await tall(mobileQuote.locator("label.check"))}`);
  await mobileQuote.getByRole("radio", { name: "Coffee Shop", exact: true }).check();
  await mobileAddQuote.tap();
  await mobile.waitForURL(new RegExp(`/quotes/${ID}$`));
  await mobile.getByRole("heading", { level: 1, name: "lighted sign for the coffee window", exact: true }).waitFor();
  check("on a phone the quote is saved, and its page says the project now has four", (await factsOf(mobile)).startsWith(`Vendor: ${JO} | Amount: $2,300.00 | `) && plainSpaces(await saysOf(mobile.locator(".record-compare"))) === "There are 4 quotes for this project. Compare (4)" && (await historyOf(mobile)) === `Added by Casey, ${today()}`, `${await factsOf(mobile)} / ${await saysOf(mobile.locator(".record-compare"))}`);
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
  const wiringOnPhone = mobile.getByRole("region", { name: "Payments (3)" });
  check("on a phone the status box, Edit, Remove and Add payment on a quote's page are full size", (await height(mobile.getByRole("combobox", { name: "Status" }))) >= 44 && (await height(mobileActions.getByRole("link", { name: "Edit" }))) >= 44 && (await height(mobileActions.getByRole("button", { name: "Remove" }))) >= 44 && (await height(wiringOnPhone.getByRole("link", { name: "Add payment" }))) >= 44 && (await tall(wiringOnPhone.locator(".title"))) >= 36);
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
  check("on a phone every payment's name, Add payment and Filters are easy to tap", (await tall(paymentList(mobile).locator(".title"))) >= 36 && (await height(mobile.getByRole("link", { name: "Add payment" }))) >= 44 && (await height(mobile.locator("details.filters-plain summary"))) >= 44);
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
  await mobile.waitForURL(new RegExp(`/quotes/${ID}$`));
  await mobile.getByRole("heading", { level: 1 }).waitFor();
  const longQuoteUrl = mobile.url();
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
  await phone.close();

  // ------------------------------------------------------------------
  section("22. Lists with nothing in them");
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

  check("no page of this test opened a pop-up", (await kale.getByRole("dialog").count()) + (await casey.getByRole("dialog").count()) + (await karen.getByRole("dialog").count()) === 0);
  check("no errors were reported by the browser", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}

run(main);
