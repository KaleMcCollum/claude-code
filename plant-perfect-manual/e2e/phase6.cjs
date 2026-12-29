/**
 * Browser test for Phase 6 (output and safety). Run with
 * scripts/run-e2e.sh (see e2e/helpers.cjs), which gives the app no key for
 * the email service (every email lands in the test's own outbox folder), a
 * secret for the daily address made at random for this run, and a folder
 * of the test's own for backups.
 *
 * Parts: 1 export section 2 to Word: official text only; 2 the same as a
 * PDF, then with discussion, Select all and Clear, and a refused PDF;
 * 3 a table and a picture inside the text; 4 the handbook; 5 the Advisor; 6 emails and Your emails; 7 the daily
 * address and the backup status; 8 the full export; 9 the phone.
 * The downloaded files are opened and read here. What is there at the
 * start comes from e2e/phase6.seed.ts. Everything in these files is made up.
 */
const fs = require("node:fs");
const path = require("node:path");
const yauzl = require("yauzl");
const {
  BASE_URL,
  OUTBOX,
  OUT,
  chromium,
  check,
  section,
  shot,
  signIn,
  desktopContext,
  phoneContext,
  trackErrors,
  sidewaysOverflow,
  run,
} = require("./helpers.cjs");

const SAMPLES = path.join(OUT, "samples");
const SECRET = process.env.CRON_SECRET || "";
const BACKUPS = process.env.BACKUP_DIR || "";

// ---- Words the starting data holds (e2e/phase6.seed.ts).
const OFFICIAL = ["P6-OFFICIAL-PEOPLE", "P6-OFFICIAL-WAGES", "P6-OFFICIAL-BENEFITS", "P6-AFTER-PICTURE"];
const TABLE = ["P6-HEAD Made-up role", "Made-up rate", "P6-CELL Register helper", "Posted rate"];
const DISCUSSION = ["P6-NOTE-DISCUSSION", "P6-COMMENT-DISCUSSION", "Endorsed by Karen", "Internal copy"];
const OTHER_SECTION = "P6-OTHER-SECTION";

// ---- What the test types.
const HANDBOOK_TITLE = "Made-up Staff Handbook";
const HANDBOOK_LINE = "For the made-up spring crew";
const BENEFITS_NEW = "P6-BENEFITS-CHANGED The made-up discount now starts on day one.";
const PROPOSAL_TITLE = "Made-up hiring age for the registers";
const PROPOSAL_TEXT = "P6-PROPOSED Register helpers are at least a made-up sixteen.";
const TODO_FOR_CASEY = "Made-up: call the sign maker back";
const TODO_FOR_SELF = "Made-up: water the display bench";
const TODO_AFTER_OFF = "Made-up: count the seed trays";

const navOf = (page) => page.getByRole("navigation", { name: "Main" });
const mainOf = (page) => page.getByRole("main");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function eventually(test, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await test()) return true;
    } catch {
      // Not there yet.
    }
    if (Date.now() > end) return false;
    await pause(150);
  }
}

async function goToSection(page, parent, name) {
  const nav = navOf(page);
  const link = nav.getByRole("link", { name });
  if (!(await link.isVisible())) {
    await nav.getByRole("button", { name: `Show subsections of ${parent}` }).click();
  }
  await link.click();
  await page.getByRole("heading", { level: 1, name }).waitFor();
}

// ------------------------------------------------- reading downloaded files

/** Press something that answers with a file. Hands back its name and bytes. */
async function download(page, press) {
  const [got] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), press()]);
  const file = await got.path();
  return { name: got.suggestedFilename(), bytes: fs.readFileSync(file) };
}

/** Every file inside a zip (a Word file is one), by its name. */
function unzip(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error || new Error("Not a zip file."));
      const files = new Map();
      zip.on("error", reject);
      zip.on("end", () => resolve(files));
      zip.on("entry", (entry) => {
        if (entry.fileName.endsWith("/")) return zip.readEntry();
        zip.openReadStream(entry, (problem, stream) => {
          if (problem || !stream) return reject(problem || new Error("Could not read an entry."));
          const pieces = [];
          stream.on("data", (piece) => pieces.push(piece));
          stream.on("error", reject);
          stream.on("end", () => {
            files.set(entry.fileName, Buffer.concat(pieces));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

const unescapeXml = (text) =>
  text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** A Word file opened: its words (one paragraph a line), its XML and its pictures. */
async function openWord(bytes) {
  const files = await unzip(bytes);
  const xml = (files.get("word/document.xml") || Buffer.alloc(0)).toString("utf8");
  const paragraphs = [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((paragraph) =>
    [...paragraph[0].matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((piece) => unescapeXml(piece[1])).join(""),
  );
  return { xml, words: paragraphs.join("\n"), media: [...files.keys()].filter((name) => name.startsWith("word/media/")) };
}

/** A PDF read back: its words, with every run of spaces and line ends counted as one space, and its page count. */
async function openPdf(bytes) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const content = await (await pdf.getPage(number)).getTextContent();
    pages.push(content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join(""));
  }
  await task.destroy();
  return { pages: pages.length, words: pages.join("\n").replace(/\s+/g, " ") };
}

const hasAll = (words, list) => list.every((piece) => words.includes(piece));
const hasNone = (words, list) => list.every((piece) => !words.includes(piece));
const missing = (words, list) => list.filter((piece) => !words.includes(piece)).join(", ") || "none missing";
const found = (words, list) => list.filter((piece) => words.includes(piece)).join(", ") || "none found";

function keepSample(name, bytes) {
  fs.mkdirSync(SAMPLES, { recursive: true });
  fs.writeFileSync(path.join(SAMPLES, name), bytes);
}

// ------------------------------------------------------------------ emails

/** Every email in the outbox written at or after `sinceMs` that is not a sign-in email, oldest first. */
function emailsAbout(sinceMs) {
  if (!fs.existsSync(OUTBOX)) return [];
  const all = [];
  for (const file of fs.readdirSync(OUTBOX).sort()) {
    if (Number(file.split("-")[0]) < sinceMs) continue;
    try {
      all.push(JSON.parse(fs.readFileSync(path.join(OUTBOX, file), "utf8")));
    } catch {
      // Still being written.
    }
  }
  return all.filter((email) => !/auth\/confirm\?token=/.test(email.text));
}
const linesOf = (emails) => emails.map((email) => `${email.to}: ${email.subject}`).sort().join(" | ");

/** Call the daily address the way the hosting service's scheduler does. */
async function callDaily(authorization) {
  const response = await fetch(`${BASE_URL}/api/daily`, { headers: authorization ? { authorization } : {} });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: a refusal.
  }
  return { status: response.status, text, body };
}

const backupsThere = () => (fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).sort() : []);

async function exportForm(page) {
  const form = page.getByRole("form", { name: "Export" });
  await form.waitFor();
  return form;
}

async function addTodoFor(page, title, person, { dueToday = false } = {}) {
  await page.goto(`${BASE_URL}/todo/new`);
  const form = page.getByRole("form", { name: "New to-do" });
  await form.getByRole("textbox", { name: "Description" }).waitFor();
  await form.getByLabel("Title", { exact: true }).fill(title);
  await form.getByLabel("Assigned to").selectOption({ label: person });
  if (dueToday) {
    // The US Central day, as the app counts it.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    await form.getByLabel("Due date").fill(today);
  }
  const add = form.getByRole("button", { name: "Add to-do" });
  await eventually(() => add.isEnabled());
  await add.click();
  await page.getByRole("heading", { level: 1, name: title }).waitFor();
}

async function main() {
  if (SECRET.length < 32 || !BACKUPS) throw new Error("CRON_SECRET and BACKUP_DIR are not set (scripts/run-e2e.sh sets them).");
  const browser = await chromium.launch();
  const errors = [];
  const kaleContext = await desktopContext(browser);
  const kale = await kaleContext.newPage();
  trackErrors(kale, errors);
  await signIn(kale, "kale@example.com");

  // ------------------------------------------------------------------
  section("1. Export section 2 to Word: the official text, and nothing else");
  await goToSection(kale, "People", "People");
  const exportLink = mainOf(kale).getByRole("link", { name: "Export", exact: true });
  const exportOfTwo = await exportLink.getAttribute("href");
  await exportLink.click();
  await kale.getByRole("heading", { level: 1, name: "Export" }).waitFor();
  let form = await exportForm(kale);
  const ticked = await form.locator(".export-ticks input:checked").evaluateAll((boxes) => boxes.map((box) => box.closest("label").innerText.replace(/\s+/g, " ").trim()));
  check("Export from section 2 opens with 2 and everything under it ticked, and nothing else", ticked.join("|") === "2 People|2.1 Wages|2.2 Benefits|2.3 Hiring|2.4 Training|2.5 Policies and Expectations", ticked.join("|"));
  const discussionBox = form.getByRole("checkbox", { name: "Also include discussion and endorsements (for internal use)" });
  check("the box for discussion is not ticked, and Word is chosen", !(await discussionBox.isChecked()) && (await form.getByRole("radio", { name: "Word" }).isChecked()));
  check("the page says exporting changes nothing", await kale.getByText("Exporting changes nothing in the manual.").isVisible());
  await shot(kale, "p6-desktop-01-export", { fullPage: true });

  const wordFile = await download(kale, () => form.getByRole("button", { name: "Export", exact: true }).click());
  keepSample("section-2-official.docx", wordFile.bytes);
  const word = await openWord(wordFile.bytes);
  check("the file is a Word file named for the section", wordFile.name === "2-People.docx", wordFile.name);
  check("it holds the official text of 2 and of everything under it", hasAll(word.words, OFFICIAL), missing(word.words, OFFICIAL));
  check("it holds no discussion, no endorsement, and does not say internal copy", hasNone(word.words, DISCUSSION), found(word.words, DISCUSSION));
  check("it holds nothing of another section", !word.words.includes(OTHER_SECTION) && !word.words.includes("Store Hours"));
  check("each part says who approved it", word.words.includes("Approved by Kale") && word.words.includes("Approved by Casey"), word.words.slice(0, 600));
  check("the page is still the Export page afterwards", kale.url().startsWith(`${BASE_URL}/export`) && (await form.isVisible()));

  // ------------------------------------------------------------------
  section("2. The same as a PDF, then with discussion");
  await form.getByRole("radio", { name: "PDF" }).check();
  const pdfFile = await download(kale, () => form.getByRole("button", { name: "Export", exact: true }).click());
  keepSample("section-2-official.pdf", pdfFile.bytes);
  const pdf = await openPdf(pdfFile.bytes);
  check("the PDF is named for the section and opens", pdfFile.name === "2-People.pdf" && pdf.pages >= 1, `${pdfFile.name}, ${pdf.pages} pages`);
  check("the PDF holds the same official text", hasAll(pdf.words, OFFICIAL) && hasAll(pdf.words, TABLE), missing(pdf.words, [...OFFICIAL, ...TABLE]));
  check("the PDF holds no discussion and nothing of another section", hasNone(pdf.words, DISCUSSION) && !pdf.words.includes(OTHER_SECTION), found(pdf.words, DISCUSSION));

  await discussionBox.check();
  const internalFile = await download(kale, () => form.getByRole("button", { name: "Export", exact: true }).click());
  const internal = await openPdf(internalFile.bytes);
  check("with the box ticked the file is named as an internal copy", internalFile.name === "2-People-internal.pdf", internalFile.name);
  check("it has the note, the comment and the endorsement, and says it is an internal copy", hasAll(internal.words, [...DISCUSSION, "Internal copy. Includes discussion."]), missing(internal.words, DISCUSSION));
  check("and still the official text, and still nothing of another section", hasAll(internal.words, OFFICIAL) && !internal.words.includes(OTHER_SECTION));
  await kale.goto(`${BASE_URL}/export`);
  form = await exportForm(kale);
  check("the box for discussion is never ticked beforehand: opening Export again shows it empty", !(await form.getByRole("checkbox", { name: /^Also include discussion/ }).isChecked()));

  // Select all and Clear leave the file type as the person chose it.
  await form.getByRole("radio", { name: "PDF" }).check();
  const tickCounts = async () => form.locator(".export-ticks input").evaluateAll((boxes) => `${boxes.filter((box) => box.checked).length} of ${boxes.length}`);
  const allBoxes = await form.locator(".export-ticks input").count();
  await form.getByRole("link", { name: "Select all" }).click();
  check("Select all ticks every section and keeps the chosen file type", (await tickCounts()) === `${allBoxes} of ${allBoxes}` && (await form.getByRole("radio", { name: "PDF" }).isChecked()) && kale.url() === `${BASE_URL}/export`, `${await tickCounts()} at ${kale.url()}`);
  await form.getByRole("link", { name: "Clear" }).click();
  check("Clear unticks every section and keeps the chosen file type", (await tickCounts()) === `0 of ${allBoxes}` && (await form.getByRole("radio", { name: "PDF" }).isChecked()), await tickCounts());

  // A refusal says why; the reason goes away when the next export works.
  await form.locator(".export-ticks label").filter({ hasText: "3.4 Scheduling" }).locator("input").check();
  await form.getByRole("button", { name: "Export", exact: true }).click();
  const refusal = kale.getByRole("alert").filter({ hasText: "A PDF can't be made" });
  await refusal.waitFor();
  form = await exportForm(kale);
  check("a PDF with a character it cannot draw is refused, naming the section, with the way out", (await refusal.innerText()).includes('"3.4 Scheduling" has a character a PDF made here cannot draw') && (await refusal.innerText()).includes("Export to Word instead."), await refusal.innerText());
  check("the person's tick and file type are kept, and the reason is taken out of the address", (await tickCounts()) === `1 of ${allBoxes}` && (await form.getByRole("radio", { name: "PDF" }).isChecked()) && (await eventually(() => !kale.url().includes("problem=") && kale.url().includes("s="))), kale.url());
  await form.getByRole("radio", { name: "Word" }).check();
  const afterRefusal = await download(kale, () => form.getByRole("button", { name: "Export", exact: true }).click());
  const afterRefusalWord = await openWord(afterRefusal.bytes);
  check("the same export to Word works and keeps the character", afterRefusal.name === "3.4-Scheduling.docx" && afterRefusalWord.words.includes("P6-CANNOT-DRAW") && afterRefusalWord.words.includes("\u6F22"), afterRefusal.name);
  check("and the red reason is gone from the page once that export worked", await eventually(async () => (await kale.getByRole("alert").filter({ hasText: "A PDF can't be made" }).count()) === 0));

  // ------------------------------------------------------------------
  section("3. A table and a picture inside the text come out in Word");
  check("the table is a table in the Word file, with its cells", /<w:tbl>/.test(word.xml) && hasAll(word.words, TABLE), missing(word.words, TABLE));
  await goToSection(kale, "People", "Benefits");
  await mainOf(kale).getByRole("link", { name: "Export", exact: true }).click();
  form = await exportForm(kale);
  const plainFile = await download(kale, () => form.getByRole("button", { name: "Export", exact: true }).click());
  const plain = await openWord(plainFile.bytes);
  check("the picture inside the text is in the Word file (one more picture than a file without it)", word.media.length === plain.media.length + 1 && !/<w:tbl>/.test(plain.xml), `${word.media.length} against ${plain.media.length}`);
  check("an export of 2.2 alone holds 2.2 alone", plainFile.name === "2.2-Benefits.docx" && plain.words.includes("P6-OFFICIAL-BENEFITS") && !plain.words.includes("P6-OFFICIAL-WAGES"), plainFile.name);

  // ------------------------------------------------------------------
  section("4. The employee handbook");
  await kale.goto(`${BASE_URL}/export`);
  await mainOf(kale).getByRole("link", { name: "Employee handbook" }).click();
  await kale.getByRole("heading", { level: 1, name: "Employee handbook" }).waitFor();
  check("there are no handbooks at first", await kale.getByText("No handbooks yet.").isVisible());
  await kale.getByRole("link", { name: "New handbook" }).click();
  const handbookForm = kale.getByRole("form", { name: "New handbook" });
  await handbookForm.waitFor();
  await handbookForm.getByLabel("Title", { exact: true }).fill(HANDBOOK_TITLE);
  await handbookForm.getByLabel("Line under the title").fill(HANDBOOK_LINE);
  const partsBox = handbookForm.getByLabel("Add a part");
  const optionFor = (label) => partsBox.locator("option").filter({ hasText: label }).first();
  const addPart = async (label) => {
    await partsBox.selectOption(await optionFor(label).getAttribute("value"));
    await handbookForm.getByRole("button", { name: "Add", exact: true }).click();
  };
  const hiringOption = optionFor("2.3 Hiring");
  check("a section with no official text cannot be a part", (await hiringOption.isDisabled()) && /no official text/.test(await hiringOption.innerText()), await hiringOption.innerText());
  await addPart("2.1 Wages");
  await addPart("2.2 Benefits");
  await addPart("3.1 Store Hours");
  const partsNow = async (scope) => (await scope.locator("li .handbook-part-name").allInnerTexts()).join("|");
  check("the parts are listed in the order they were added", (await partsNow(handbookForm)) === "2.1 Wages|2.2 Benefits|3.1 Store Hours", await partsNow(handbookForm));
  await handbookForm.getByRole("button", { name: "Move 2.2 Benefits up" }).click();
  await handbookForm.getByRole("button", { name: "Take out 3.1 Store Hours" }).click();
  check("Up moves a part and Take out takes one out", (await partsNow(handbookForm)) === "2.2 Benefits|2.1 Wages", await partsNow(handbookForm));
  await shot(kale, "p6-desktop-02-handbook-form", { fullPage: true });
  await handbookForm.getByRole("button", { name: "Save", exact: true }).click();
  await kale.getByRole("heading", { level: 1, name: HANDBOOK_TITLE }).waitFor();
  const handbookUrl = kale.url();
  const shownParts = (await kale.locator(".handbook-parts-shown li").allInnerTexts()).join("|");
  check("the saved handbook shows its parts in the saved order", shownParts === "2.2 Benefits|2.1 Wages", shownParts);
  await shot(kale, "p6-desktop-03-handbook", { fullPage: true });

  const handbookWord = await download(kale, () => kale.getByRole("button", { name: "Export to Word" }).click());
  const book = await openWord(handbookWord.bytes);
  check("the handbook's Word file has the title, the line under it and a contents list", hasAll(book.words, [HANDBOOK_TITLE, HANDBOOK_LINE, "Contents"]) && /\.docx$/.test(handbookWord.name), `${handbookWord.name}: ${book.words.slice(0, 200)}`);
  check("its parts are in the handbook's order, not the manual's", book.words.indexOf("P6-OFFICIAL-BENEFITS") > 0 && book.words.indexOf("P6-OFFICIAL-BENEFITS") < book.words.indexOf("P6-OFFICIAL-WAGES"));
  check("it has no discussion and no section that is not a part", hasNone(book.words, DISCUSSION) && !book.words.includes("P6-OFFICIAL-PEOPLE") && !book.words.includes(OTHER_SECTION), found(book.words, DISCUSSION));
  const handbookPdf = await download(kale, () => kale.getByRole("button", { name: "Export to PDF" }).click());
  keepSample("handbook.pdf", handbookPdf.bytes);
  const bookPdf = await openPdf(handbookPdf.bytes);
  check("the handbook's PDF has a title page, a contents page and the parts", bookPdf.pages >= 3 && hasAll(bookPdf.words, [HANDBOOK_TITLE, "Contents", "P6-OFFICIAL-BENEFITS", "P6-OFFICIAL-WAGES"]), `${bookPdf.pages} pages`);

  // The official text changes; the saved handbook gives the new words.
  await goToSection(kale, "People", "Benefits");
  await kale.getByRole("button", { name: "Edit official" }).click();
  const officialBox = kale.getByRole("textbox", { name: "Official text" });
  await officialBox.waitFor();
  await officialBox.click();
  await kale.keyboard.press("Control+A");
  await kale.keyboard.type(BENEFITS_NEW);
  await kale.getByRole("button", { name: "Save as official" }).click();
  await kale.locator(".official-box .rich").filter({ hasText: BENEFITS_NEW }).first().waitFor();
  await kale.goto(handbookUrl);
  const handbookAgain = await download(kale, () => kale.getByRole("button", { name: "Export to Word" }).click());
  const bookAgain = await openWord(handbookAgain.bytes);
  check("exported again after the official text changed, the handbook has the new words and not the old", bookAgain.words.includes(BENEFITS_NEW) && !bookAgain.words.includes("P6-OFFICIAL-BENEFITS"));

  // ------------------------------------------------------------------
  section("5. Karen, the Advisor");
  const karenContext = await desktopContext(browser);
  const karen = await karenContext.newPage();
  trackErrors(karen, errors);
  await signIn(karen, "karen@example.com");
  await goToSection(karen, "People", "Wages");
  await mainOf(karen).getByRole("link", { name: "Export", exact: true }).click();
  const karenForm = await exportForm(karen);
  const karenFile = await download(karen, () => karenForm.getByRole("button", { name: "Export", exact: true }).click());
  const karenWord = await openWord(karenFile.bytes);
  check("an Advisor can export a section she can read", karenFile.name === "2.1-Wages.docx" && karenWord.words.includes("P6-OFFICIAL-WAGES") && hasNone(karenWord.words, DISCUSSION), karenFile.name);
  check("she has no link to the handbook", (await karen.getByRole("link", { name: "Employee handbook" }).count()) === 0);
  await karen.goto(`${BASE_URL}/export/handbook`);
  check("the handbook page sends her back to Export", await eventually(() => karen.url() === `${BASE_URL}/export`), karen.url());
  await karen.goto(handbookUrl);
  check("so does the saved handbook's own page", await eventually(() => karen.url() === `${BASE_URL}/export`), karen.url());
  const karenHandbookFile = await karen.request.post(`${handbookUrl}/file`, { form: { format: "word" }, headers: { origin: BASE_URL }, maxRedirects: 0 });
  check("and asking for its file gives her no file", !(karenHandbookFile.headers()["content-disposition"] || "").includes("attachment"), String(karenHandbookFile.status()));
  await karen.goto(`${BASE_URL}/settings`);
  check("Settings is not hers to open", (await eventually(() => karen.url() === `${BASE_URL}/`)) && (await karen.getByText("Backups and export").count()) === 0, karen.url());
  const karenFull = await karen.request.post(`${BASE_URL}/settings/export`, { headers: { origin: BASE_URL }, maxRedirects: 0 });
  check("the full export refuses her", karenFull.status() === 403 && (await karenFull.text()) === "You don't have permission to do that.", `${karenFull.status()}`);
  await karen.goto(`${BASE_URL}/your-emails`);
  const karenEmails = karen.getByRole("form", { name: "Your emails" });
  await karenEmails.waitFor();
  const karenBoxes = (await karenEmails.locator("label").allInnerTexts()).join("|");
  check("Your emails offers her the morning email only, switched off", karenBoxes === "Each morning: your to-dos that are due, and what is coming up" && !(await karenEmails.getByRole("checkbox").isChecked()), karenBoxes);

  // ------------------------------------------------------------------
  section("6. Emails about the manual, and Your emails");
  let since = Date.now();
  await goToSection(kale, "People", "Hiring");
  await kale.getByRole("link", { name: "Propose a change" }).click();
  const proposalForm = kale.getByRole("form", { name: "New proposal" });
  await proposalForm.getByLabel("Title", { exact: true }).fill(PROPOSAL_TITLE);
  const proposed = proposalForm.getByRole("textbox", { name: "Proposed official text" });
  await proposed.click();
  await kale.keyboard.type(PROPOSAL_TEXT);
  await proposalForm.getByRole("button", { name: "Propose", exact: true }).click();
  await kale.waitForURL(/\/proposals\/[0-9a-f-]{36}$/);
  await kale.getByRole("heading", { level: 1, name: PROPOSAL_TITLE }).waitFor();
  const proposalUrl = kale.url();
  check("after Kale proposes, Casey gets one email that it waits for her approval, and nobody else gets one", await eventually(() => linesOf(emailsAbout(since)) === `casey@example.com: Waiting for your approval: ${PROPOSAL_TITLE}`), linesOf(emailsAbout(since)));
  const waiting = emailsAbout(since)[0] || { text: "", html: "" };
  check("the email names the title and links to the proposal, and holds none of the proposed text", waiting.text.includes(`Open the proposal: ${proposalUrl}`) && waiting.text.startsWith("Hi Casey,") && !waiting.text.includes("P6-PROPOSED") && !waiting.html.includes("P6-PROPOSED"), waiting.text);
  check("it says why she gets it and where to switch it off", waiting.text.includes(`You get this email because "A proposal is waiting for your approval" is switched on. To change that, open Your emails in the manual: ${BASE_URL}/your-emails`), waiting.text);

  since = Date.now();
  await kale.getByRole("button", { name: "Approve on my own" }).click();
  await kale.getByText("Make this official now with only your approval?").waitFor();
  await kale.getByRole("button", { name: "Approve on my own" }).click();
  check("after Kale approves alone, Casey gets one email saying so", await eventually(() => linesOf(emailsAbout(since)) === `casey@example.com: Approved by Kale alone: ${PROPOSAL_TITLE}`), linesOf(emailsAbout(since)));

  since = Date.now();
  await addTodoFor(kale, TODO_FOR_CASEY, "Casey");
  check("a to-do given to Casey emails Casey", await eventually(() => linesOf(emailsAbout(since)) === `casey@example.com: To-do for you: ${TODO_FOR_CASEY}`), linesOf(emailsAbout(since)));
  since = Date.now();
  await addTodoFor(kale, TODO_FOR_SELF, "Kale", { dueToday: true });
  await pause(1500);
  check("a to-do Kale takes himself emails nobody", linesOf(emailsAbout(since)) === "", linesOf(emailsAbout(since)));

  // Casey switches the to-do email off.
  const caseyContext = await desktopContext(browser);
  const casey = await caseyContext.newPage();
  trackErrors(casey, errors);
  await signIn(casey, "casey@example.com");
  await casey.getByRole("link", { name: "Your emails" }).click();
  await casey.getByRole("heading", { level: 1, name: "Your emails" }).waitFor();
  const caseyEmails = casey.getByRole("form", { name: "Your emails" });
  const boxes = (await caseyEmails.locator("label").allInnerTexts()).join("|");
  check("Your emails lists the four kinds for an Owner, all switched on", boxes === "A proposal is waiting for your approval|Something was approved by one Owner alone|Someone gives you a to-do|Each morning: your to-dos that are due, and what is coming up" && (await caseyEmails.getByRole("checkbox").evaluateAll((all) => all.every((box) => box.checked))), boxes);
  check("the page names her address and says sign-in emails are always sent", (await casey.getByText("The manual can email casey@example.com when:").isVisible()) && (await casey.getByText("Sign-in emails are always sent.").isVisible()));
  await caseyEmails.getByRole("checkbox", { name: "Someone gives you a to-do" }).uncheck();
  await caseyEmails.getByRole("button", { name: "Save" }).click();
  await caseyEmails.getByRole("status").waitFor();
  check("Save says Saved.", (await caseyEmails.getByRole("status").innerText()) === "Saved.");
  await shot(casey, "p6-desktop-04-your-emails", { fullPage: true });
  await casey.reload();
  check("the choice is kept", !(await casey.getByRole("checkbox", { name: "Someone gives you a to-do" }).isChecked()) && (await casey.getByRole("checkbox", { name: "A proposal is waiting for your approval" }).isChecked()));
  since = Date.now();
  await addTodoFor(kale, TODO_AFTER_OFF, "Casey");
  await pause(1500);
  check("with that email switched off, a to-do given to Casey emails nobody", linesOf(emailsAbout(since)) === "", linesOf(emailsAbout(since)));

  // ------------------------------------------------------------------
  section("7. The daily address: the backup and the morning email");
  await kale.goto(`${BASE_URL}/settings`);
  const statusOf = (page) => page.getByRole("status", { name: "Backup status" });
  await statusOf(kale).waitFor();
  check("before the first backup, Settings says none has been made", (await statusOf(kale).innerText()).trim() === "No backup has been made yet.", await statusOf(kale).innerText());
  check("without the secret the daily address refuses, and does nothing", (await callDaily()).status === 401 && (await callDaily("Bearer not-the-secret")).status === 401 && (await callDaily(SECRET)).status === 401 && backupsThere().length === 0);
  const inAddress = await fetch(`${BASE_URL}/api/daily?secret=${SECRET}`);
  check("the secret in the address counts for nothing", inAddress.status === 401 && backupsThere().length === 0, String(inAddress.status));

  since = Date.now();
  const first = await callDaily(`Bearer ${SECRET}`);
  check("with the secret it answers with counts: the backup made, one morning email sent", first.status === 200 && first.body && first.body.backup === "made" && first.body.digest.sent === 1 && first.body.digest.failed === 0 && first.body.notices.failed === 0, first.text);
  const archives = backupsThere();
  check("one backup archive is in the place for backups, named for the day", archives.length === 1 && /^plant-perfect-backup-\d{4}-\d{2}-\d{2}\.zip$/.test(archives[0]), archives.join(" "));
  const backup = archives.length === 1 ? await unzip(fs.readFileSync(path.join(BACKUPS, archives[0]))) : new Map();
  const backupNames = [...backup.keys()];
  check("the archive holds the records, the uploaded files and a manifest, and no sign-in table", ["manifest.json", "README.txt", "data/users.json", "data/official_versions.json", "data/activity_log.json"].every((name) => backup.has(name)) && backupNames.some((name) => name.startsWith("files/") && name.endsWith("Made-up pay chart.png")) && !backupNames.some((name) => /sessions|login_tokens|system_flags/.test(name)), backupNames.slice(0, 8).join(" "));
  const morning = emailsAbout(since);
  check("the morning email goes to Kale, who has a to-do due today, and to nobody with nothing to list", linesOf(morning).startsWith("kale@example.com: Coming up: ") && morning.length === 1, linesOf(morning));
  check("it lists his to-do that is due and links to Today", morning.length === 1 && morning[0].text.includes("Your to-dos due today or overdue") && morning[0].text.includes(`${TODO_FOR_SELF}. Due today`) && morning[0].text.includes(`Open Today: ${BASE_URL}/`) && !morning[0].text.includes(TODO_FOR_CASEY), morning[0] ? morning[0].text : "no email");

  await kale.reload();
  await statusOf(kale).waitFor();
  const statusWords = (await statusOf(kale).innerText()).trim();
  check("Settings now says when the last backup was and that it worked", /^Last backup: [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M\. It worked\.$/.test(statusWords), statusWords);
  check("above it, what a backup is and how long it is kept", await kale.getByText("A copy of everything (all records and uploaded files) is made once a day and kept for at least 30 days.").isVisible());
  await kale.getByRole("heading", { name: "Backups and export" }).scrollIntoViewIfNeeded();
  await shot(kale, "p6-desktop-05-settings-backups");

  since = Date.now();
  const second = await callDaily(`Bearer ${SECRET}`);
  await pause(500);
  check("called a second time the same day it does nothing more", second.status === 200 && second.body && second.body.backup === "already made" && second.body.digest.sent === 0 && second.body.notices.sent === 0 && backupsThere().length === 1 && emailsAbout(since).length === 0, second.text);

  // ------------------------------------------------------------------
  section("8. The full export");
  const fullForm = kale.getByRole("form", { name: "Full export" });
  const full = await download(kale, () => fullForm.getByRole("button", { name: "Download a full export" }).click());
  const everything = await unzip(full.bytes);
  const fullNames = [...everything.keys()];
  check("the full export is one .zip named for the day", /^plant-perfect-export-\d{4}-\d{2}-\d{2}\.zip$/.test(full.name), full.name);
  check("it opens, with the records as readable files and the uploaded files", fullNames.includes("README.txt") && fullNames.includes("manifest.json") && fullNames.filter((name) => name.startsWith("data/") && name.endsWith(".json")).length > 20 && fullNames.some((name) => name.startsWith("files/")), fullNames.slice(0, 6).join(" "));
  check("it has no sign-in links and no signed-in devices", !fullNames.some((name) => /sessions|login_tokens|system_flags/.test(name)) && !fullNames.includes("data/sessions.json"));
  const notesFile = (everything.get("data/notes.json") || Buffer.alloc(0)).toString("utf8");
  const usersFile = JSON.parse((everything.get("data/users.json") || Buffer.from("[]")).toString("utf8"));
  check("the files can be read: the note's words are in notes.json and the three people in users.json", notesFile.includes("P6-NOTE-DISCUSSION") && usersFile.map((user) => user.name).sort().join("|") === "Casey|Kale|Karen", usersFile.map((user) => user.name).join("|"));
  check("the page is still Settings afterwards, and the export made no backup of its own", kale.url() === `${BASE_URL}/settings` && backupsThere().length === 1);
  // What Settings says when the full export could not be made (the address the export sends the person back to).
  await kale.goto(`${BASE_URL}/settings?problem=full_export`);
  const fullFailed = kale.getByRole("alert").filter({ hasText: "The full export could not be made." });
  await fullFailed.waitFor();
  check("a full export that could not be made is said on Settings itself, above the button", (await fullFailed.innerText()) === "The full export could not be made. Nothing in the manual was changed. Try again." && (await eventually(() => kale.url() === `${BASE_URL}/settings`)), kale.url());
  await download(kale, () => kale.getByRole("form", { name: "Full export" }).getByRole("button", { name: "Download a full export" }).click());
  check("and it goes away when the next try works", await eventually(async () => (await fullFailed.count()) === 0));
  await kale.goto(`${BASE_URL}/settings?problem=made-up`);
  await statusOf(kale).waitFor();
  check("any other word in the address shows nothing", (await kale.getByRole("alert").filter({ hasText: "could not be made" }).count()) === 0);

  // ------------------------------------------------------------------
  section("9. On a phone");
  const phoneContextOfKale = await phoneContext(browser);
  const phone = await phoneContextOfKale.newPage();
  trackErrors(phone, errors);
  await signIn(phone, "kale@example.com");
  const flat = async (name) => check(`${name}: no sideways scrolling on a phone`, (await sidewaysOverflow(phone)) <= 0, String(await sidewaysOverflow(phone)));

  await phone.goto(`${BASE_URL}/export?all=1`);
  await exportForm(phone);
  await flat("Export");
  await shot(phone, "p6-phone-01-export", { fullPage: true });
  await phone.goto(`${BASE_URL}/export`);
  const phoneExport = await exportForm(phone);
  await phoneExport.locator(".export-ticks label").filter({ hasText: "2.1 Wages" }).locator("input").check();
  await phoneExport.getByRole("radio", { name: "PDF" }).check();
  await shot(phone, "p6-phone-02-export-chosen", { fullPage: true });
  const phoneFile = await download(phone, () => phoneExport.getByRole("button", { name: "Export", exact: true }).click());
  const phonePdf = await openPdf(phoneFile.bytes);
  check("an export works from a phone", phoneFile.name === "2.1-Wages.pdf" && phonePdf.words.includes("P6-OFFICIAL-WAGES") && hasNone(phonePdf.words, DISCUSSION), phoneFile.name);

  // From a section's page: the button is on the first screen, with what is ticked.
  await phone.goto(`${BASE_URL}${exportOfTwo}`);
  await exportForm(phone);
  const startBlock = phone.locator(".export-start");
  const topButton = startBlock.getByRole("button", { name: "Export", exact: true });
  const topBox = await topButton.boundingBox();
  const phoneHeight = phone.viewportSize().height;
  check("opened from a section's page, the top of the page says what is ticked", (await startBlock.innerText()).replace(/\s+/g, " ").includes("This page opened with 2 People and everything under it ticked."), await startBlock.innerText());
  check("and an Export button is on the first screen, full size", !!topBox && topBox.y + topBox.height <= phoneHeight && topBox.height >= 44, JSON.stringify(topBox));
  check("the link to the handbooks is on the first screen too", ((await phone.getByRole("main").getByRole("link", { name: "Employee handbook" }).boundingBox()) || { y: 9999 }).y < phoneHeight);
  await shot(phone, "p6-phone-02b-export-from-section");
  const fromTop = await download(phone, () => topButton.click());
  const fromTopWord = await openWord(fromTop.bytes);
  check("pressing it downloads that section's official text", fromTop.name === "2-People.docx" && hasAll(fromTopWord.words, ["P6-OFFICIAL-PEOPLE", "P6-OFFICIAL-WAGES"]) && hasNone(fromTopWord.words, DISCUSSION), fromTop.name);
  await phone.goto(`${BASE_URL}/export`);
  check("opened any other way, the page has the one Export button only", (await phone.locator(".export-start").count()) === 0 && (await phone.getByRole("button", { name: "Export", exact: true }).count()) === 1);

  await phone.goto(`${BASE_URL}/export/handbook`);
  await phone.getByRole("heading", { level: 1, name: "Employee handbook" }).waitFor();
  await flat("Employee handbook");
  await shot(phone, "p6-phone-03-handbooks", { fullPage: true });
  await phone.goto(handbookUrl);
  await phone.getByRole("heading", { level: 1, name: HANDBOOK_TITLE }).waitFor();
  await flat("A handbook");
  const partHeights = await phone.locator(".handbook-parts-shown li > a").evaluateAll((links) => links.map((link) => Math.round(link.getBoundingClientRect().height)));
  check("each part of a handbook is a link 44 pixels tall on a phone", partHeights.length === 2 && partHeights.every((height) => height >= 44), partHeights.join(" "));
  await shot(phone, "p6-phone-04-handbook", { fullPage: true });
  await phone.goto(`${handbookUrl}/edit`);
  await phone.getByRole("form", { name: "Edit handbook" }).waitFor();
  await flat("Edit handbook");
  await shot(phone, "p6-phone-05-handbook-edit", { fullPage: true });

  await phone.goto(`${BASE_URL}/your-emails`);
  await phone.getByRole("form", { name: "Your emails" }).waitFor();
  await flat("Your emails");
  await shot(phone, "p6-phone-06-your-emails", { fullPage: true });

  await phone.goto(`${BASE_URL}/settings`);
  await phone.getByRole("status", { name: "Backup status" }).waitFor();
  await flat("Settings");
  await phone.getByRole("heading", { name: "Backups and export" }).scrollIntoViewIfNeeded();
  await shot(phone, "p6-phone-07-settings-backups");
  await phone.getByRole("heading", { name: "Exports", exact: true }).scrollIntoViewIfNeeded();
  await shot(phone, "p6-phone-08-settings-exports");

  check("no errors in the browser", errors.length === 0, errors.slice(0, 3).join(" / "));
  await browser.close();
}

run(main);
