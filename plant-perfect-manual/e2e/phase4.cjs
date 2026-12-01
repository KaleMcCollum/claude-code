/**
 * Browser test for Phase 4 (Operations records). Each slice of the phase
 * adds its parts here. Slice 1: the lists on their home sections' pages,
 * vendors, order deadlines.
 * Run with scripts/run-e2e.sh (see e2e/helpers.cjs). The vendors and order
 * deadlines that are already there when the test starts come from
 * e2e/phase4.seed.ts. Everything in both files is made up.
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
  /^(Add vendor|Add order deadline|Edit|Edit official|Propose a change|Remove.*|Restore.*|Save changes|Keep it|Status.*)$/;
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

  // Casey's phone: part 11, and a phone-sized look at a few states before it.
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
  section("11. Phone");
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
  await phone.close();

  // ------------------------------------------------------------------
  section("12. Lists with nothing in them");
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
      const links = list === "confirmed" ? fold(kale, "Confirmed").locator(".title") : vendorList(kale).locator(".title");
      if ((await links.count()) === 0) break;
      await links.first().click();
      await kale.waitForURL(new RegExp(`${address}/${ID}$`));
      await removeHere(kale, yes);
    }
  };
  await removeAll("/orders", "Order deadlines", "confirmed", "Remove order deadline");
  check("with every order deadline removed the list says there are none yet, and keeps Add order deadline and the Removed fold", (await mainOf(kale).getByText("No order deadlines yet.", { exact: true }).isVisible()) && (await fold(kale, "Confirmed").count()) === 0 && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (12)" && (await kale.getByRole("link", { name: "Add order deadline" }).isVisible()), await fold(kale, "Removed").locator("summary").innerText().catch(() => "missing"));
  await removeAll("/vendors", "Vendors", "vendors", "Remove vendor");
  check("with every vendor removed the list says there are none yet, without the filters", (await mainOf(kale).getByText("No vendors yet.", { exact: true }).isVisible()) && (await kale.locator("details.filters-plain").count()) === 0 && (await fold(kale, "Removed").locator("summary").innerText()) === "Removed (11)", await fold(kale, "Removed").locator("summary").innerText().catch(() => "missing"));
  await goToSection(kale, "Vendors and Purchasing", "7.1 Vendor Contacts");
  check("an empty list still has its block on the home section, so the first vendor can be added from there", (await kale.getByRole("region", { name: "Vendors", exact: true }).locator("p.muted").innerText()) === "No vendors yet." && (await linksOf(kale.getByRole("region", { name: "Vendors", exact: true }))) === "Open the full list|Add vendor" && (await headings(kale)) === "Official|Vendors|Discussion");
  await shot(kale, "p4-desktop-13-home-section-empty", { fullPage: true });
  await goToSection(kale, "Vendors and Purchasing", "7.2 Order Deadlines");
  check("and so has the other", (await kale.getByRole("region", { name: "Order deadlines", exact: true }).locator("p.muted").innerText()) === "No order deadlines yet.");
  await karen.reload();
  check("an Advisor sees the empty block with Open the full list only", (await karen.getByRole("region", { name: "Order deadlines", exact: true }).locator("p.muted").innerText()) === "No order deadlines yet." && (await linksOf(karen.getByRole("region", { name: "Order deadlines", exact: true }))) === "Open the full list" && (await ownerControls(karen)) === 0);
  await openList(karen, "/vendors", "Vendors");
  check("and an empty list with no control at all", (await mainOf(karen).getByText("No vendors yet.", { exact: true }).isVisible()) && (await controlsOf(karen)) === "" && (await ownerControls(karen)) === 0, await controlsOf(karen));

  check("no page of this test opened a pop-up", (await kale.getByRole("dialog").count()) + (await casey.getByRole("dialog").count()) + (await karen.getByRole("dialog").count()) === 0);
  check("no errors were reported by the browser", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}

run(main);
