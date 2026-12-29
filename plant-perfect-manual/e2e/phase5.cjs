/**
 * Browser test for Phase 5 (AI). Run with scripts/run-e2e.sh (see
 * e2e/helpers.cjs), which gives the app the test stand-in for the AI
 * service and no key: nothing here reaches the real service. The stand-in
 * (src/lib/ai/fake.ts) answers from the words it is sent: it files a note
 * under every section whose name the note mentions, makes a to-do of a
 * sentence with "we need to", a decision of one with "decided", a proposal
 * for a new section of "nowhere fits", and fails on "no service". It
 * writes one line per call into the file named by AI_FAKE_LOG.
 *
 * Parts: 1 with AI off (the way the app starts) everything else works and
 * nothing is sent; 2 a saved note is sorted on its own; 3 by hand only,
 * with Sort with AI; 4 the two kinds of proposal the AI makes; 5 Undo and
 * the activity log; 6 Draft with AI, Suggest wording, the suggestion for an
 * uploaded file; 7 the service failing, the Advisor, and the phone.
 * The one official text that is there at the start comes from
 * e2e/phase5.seed.ts. Everything in these files is made up.
 */
const fs = require("node:fs");
const {
  BASE_URL,
  chromium,
  devices,
  SCALE,
  check,
  section,
  shot,
  latestEmail,
  linkIn,
  signIn,
  desktopContext,
  trackErrors,
  sidewaysOverflow,
  run,
} = require("./helpers.cjs");
const { makePdf } = require("./sample-files.cjs");

// ---- What the test types.
const NOTE_OFF = "The Signage company called back. We need to pick the letter color.";
const NOTE_AUTO = "Scheduling for the Coffee Shop: we need to post the first week by 2027-01-31.";
const TODO_AUTO = "Scheduling for the Coffee Shop: we need to post the first week by 2027-01-31";
const NOTE_HIRING = "Hiring: two seasonal people for spring, one for the registers.";
const NOTE_BUDGET = "Budget: the mulch order came in under what we planned.";
const NOTE_TRAINING = "Training day for the new people is a Tuesday morning.";
const NOTE_NOWHERE = "Nowhere fits this one: who plows the lot after a storm.";
const NOTE_DECIDED = "Store Hours: we decided to open at 8 on Saturdays in May.";
const DECIDED_TITLE = "Store Hours: we decided to open at 8 on Saturdays in May";
const NOTE_FAILS = "No service at the plow company today, try them tomorrow.";
const OWN_BOLD_LINE = "Swaps are agreed two days ahead.";
const NOTE_PHONE = "Benefits question from the phone: when does the store discount start.";
const SEEDED_OFFICIAL = "The schedule is posted on the back door every Thursday.";
const OWN_WORDS = "The schedule goes up on Wednesdays from now on.";

// ---- Sentences the app answers with.
const KEY_STAND_IN = "Key: test stand-in, no real AI";
const DRAFT_NOTICE =
  "The AI wrote this draft from the discussion. Nobody has approved it yet, you included. Read it first; Edit lets you change it. Bold and italics were not kept.";
const AI_BUTTONS = /^(Sort with AI|Draft with AI|Suggest wording.*|Undo: .*|Link it|Make a quote from it)$/;

const ID = "[0-9a-f-]{36}";
const navOf = (page) => page.getByRole("navigation", { name: "Main" });
const mainOf = (page) => page.getByRole("main");
const noteWith = (scope, words) => scope.getByRole("article", { name: /^Note by/ }).filter({ hasText: words });
const newNoteBox = (page) => page.getByRole("textbox", { name: "New note" });
const wordsOf = (note) => note.locator(":scope > .rich").innerText();
const aiButtons = (page) => mainOf(page).getByRole("button", { name: AI_BUTTONS }).count();
const marksOn = (scope) => scope.locator(".ai-mark").count();

async function eventually(test, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await test()) return true;
    } catch {
      // Not there yet.
    }
    if (Date.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The lines the stand-in wrote: one per call, the job's name. */
function callLog() {
  const file = process.env.AI_FAKE_LOG;
  if (!file || !fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
}

async function openToday(page) {
  await page.goto(`${BASE_URL}/daily-log/today?new=1`);
  await newNoteBox(page).waitFor();
}

/** Type a note into today's log and save it. Hands back its block. */
async function writeNote(page, words) {
  await openToday(page);
  const box = newNoteBox(page);
  await box.click();
  await page.keyboard.type(words);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const note = noteWith(page, words);
  await note.waitFor();
  return note;
}

/** Reload until the note shows what the AI did (it is sorted after the save has answered). */
async function waitForAiLine(page, words) {
  return eventually(async () => {
    if ((await noteWith(page, words).locator(".ai-line").count()) > 0) return true;
    await pause(500);
    await page.reload();
    await noteWith(page, words).waitFor();
    return false;
  }, 20000);
}

async function setAi(page, { on, auto }) {
  await page.goto(`${BASE_URL}/settings`);
  const form = page.getByRole("form", { name: "AI" });
  await form.waitFor();
  const use = form.getByRole("checkbox", { name: "Use AI" });
  if (on) await use.check();
  else await use.uncheck();
  if (on) {
    await form.getByRole("radio", { name: auto ? "Sort a note when it is saved" : "Sort only when someone presses Sort with AI" }).check();
  }
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await form.getByRole("status").waitFor();
  return form;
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

async function chooseFiles(page, button, files, press = "click") {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button[press]()]);
  await chooser.setFiles(files);
}

const pdfFile = (name) => ({ name, mimeType: "application/pdf", buffer: makePdf([[name, "Made-up words for a test"]]) });

async function main() {
  const browser = await chromium.launch();
  const errors = [];

  const kaleContext = await desktopContext(browser);
  const kale = await kaleContext.newPage();
  trackErrors(kale, errors);
  await signIn(kale, "kale@example.com");

  // Karen, the Advisor, is added in Settings the way an Owner would.
  await kale.goto(`${BASE_URL}/settings`);
  const inviteSince = Date.now();
  await kale.getByLabel("Name or nickname").fill("Karen");
  await kale.getByLabel("Email", { exact: true }).fill("karen@example.com");
  await kale.locator('select[name="role"]').selectOption({ label: "Advisor" });
  await kale.getByRole("button", { name: "Create user" }).click();
  await kale.getByText("Karen was added.").waitFor();
  const invite = await latestEmail("karen@example.com", inviteSince);

  const caseyContext = await desktopContext(browser);
  const casey = await caseyContext.newPage();
  trackErrors(casey, errors);
  await signIn(casey, "casey@example.com");

  // Kale's phone: the same sign-in, on a screen 390 wide.
  const phoneContext = await browser.newContext({
    ...devices["iPhone 13"],
    ...(SCALE === 1 ? { deviceScaleFactor: 1 } : {}),
    storageState: await kaleContext.storageState(),
  });
  const phone = await phoneContext.newPage();
  trackErrors(phone, errors);

  // ------------------------------------------------------------------ 1
  section("1. With AI off (the way the app starts)");
  await kale.goto(`${BASE_URL}/settings`);
  const aiForm = kale.getByRole("form", { name: "AI" });
  await aiForm.waitFor();
  check("Settings has an AI part, and AI starts switched off", !(await aiForm.getByRole("checkbox", { name: "Use AI" }).isChecked()));
  check("the two ways of sorting cannot be chosen while AI is off", await aiForm.getByRole("radio", { name: "Sort a note when it is saved" }).isDisabled());
  const keyLine = (await aiForm.locator(".ai-key").innerText()).trim();
  check("Settings says which key is in use, and shows no key", keyLine === KEY_STAND_IN && !/sk-/.test(await mainOf(kale).innerText()), keyLine);
  await phone.goto(`${BASE_URL}/settings`);
  await phone.getByRole("form", { name: "AI" }).scrollIntoViewIfNeeded();
  await shot(phone, "p5-phone-01-settings-ai-off");

  let off = await writeNote(kale, NOTE_OFF);
  await pause(1500);
  await kale.reload();
  off = noteWith(kale, NOTE_OFF);
  await off.waitFor();
  check("a note saved with AI off stays unsorted, with nothing from the AI on it", !(await off.getByRole("checkbox", { name: /^Sorted/ }).isChecked()) && (await off.locator(".ai-line").count()) === 0 && (await marksOn(off)) === 0);
  check("today's log has no AI button", (await aiButtons(kale)) === 0);
  await off.getByRole("button", { name: /^Sort note/ }).click();
  const sortForm = off.getByRole("form", { name: /^Sort note/ });
  await sortForm.getByLabel("Find a section").pressSequentially("signage");
  await sortForm.getByRole("checkbox", { name: /Signage$/ }).check();
  await sortForm.getByRole("button", { name: "Save" }).click();
  await sortForm.waitFor({ state: "detached" });
  check("the note is sorted by hand as before", await eventually(() => off.getByText(/^Filed under .*Signage/).isVisible()));

  await kale.goto(`${BASE_URL}/`);
  await kale.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  check("Today has no Sort with AI", (await aiButtons(kale)) === 0);
  await kale.goto(`${BASE_URL}/todo`);
  const quick = kale.getByRole("form", { name: "Add a to-do" });
  await quick.getByLabel("New to-do").fill("Measure the sign post");
  await quick.getByRole("button").click();
  check("a to-do is added as before", await eventually(() => mainOf(kale).getByRole("link", { name: /Measure the sign post/ }).first().isVisible()));

  // A proposal, approved by the other Owner.
  await goToSection(kale, "Hours and Daily Operations", "Scheduling");
  check("a section page has no Draft with AI", (await aiButtons(kale)) === 0);
  await mainOf(kale).getByRole("link", { name: "Propose a change" }).click();
  const newForm = kale.getByRole("form", { name: "New proposal" });
  await newForm.getByLabel("Title", { exact: true }).fill("Post the schedule a day earlier");
  const proposedBox = newForm.getByRole("textbox", { name: "Proposed official text" });
  await proposedBox.waitFor();
  check("the proposal form has no Suggest wording", (await aiButtons(kale)) === 0);
  await proposedBox.click();
  await kale.keyboard.press("Control+A");
  await kale.keyboard.type(OWN_WORDS);
  await newForm.getByRole("button", { name: "Propose", exact: true }).click();
  await kale.waitForURL(new RegExp(`/proposals/${ID}$`));
  const handUrl = kale.url();
  await casey.goto(handUrl);
  await casey.getByRole("button", { name: "Approve", exact: true }).click();
  check("a proposal is made and approved as before", await eventually(() => casey.getByRole("status").filter({ hasText: "Approved. It is official now." }).isVisible()));

  await kale.goto(`${BASE_URL}/documents`);
  await chooseFiles(kale, kale.getByRole("button", { name: "Upload", exact: true }), [pdfFile("Awning quote, first.pdf")]);
  const added = kale.getByRole("list", { name: "Files added just now" });
  await added.getByText("Added").waitFor();
  await pause(1500);
  check("a file is uploaded as before, and nothing is suggested for it", (await kale.getByText(/AI suggestion|looks like a quote/).count()) === 0 && (await aiButtons(kale)) === 0);

  await kale.goto(`${BASE_URL}/search?q=letter+color`);
  check("search finds the note", await eventually(() => mainOf(kale).getByText(/letter color/).first().isVisible()));
  check("with AI off nothing at all was sent to the AI", callLog().length === 0, callLog().join(","));

  // ------------------------------------------------------------------ 2
  section("2. AI on: a note is sorted when it is saved");
  const onForm = await setAi(kale, { on: true, auto: true });
  check("AI is switched on in Settings and stays on after a reload", await eventually(async () => {
    await kale.reload();
    return kale.getByRole("form", { name: "AI" }).getByRole("checkbox", { name: "Use AI" }).isChecked();
  }));
  await shot(kale, "p5-desktop-01-settings-ai-on", { fullPage: true });
  void onForm;

  let auto = await writeNote(kale, NOTE_AUTO);
  check("the note is on the page at once, before the AI has answered", (await wordsOf(auto)) === NOTE_AUTO);
  check("a moment later the note shows what the AI did", await waitForAiLine(kale, NOTE_AUTO));
  auto = noteWith(kale, NOTE_AUTO);
  const autoLine = (await auto.locator(".ai-line").first().innerText()).replace(/\s+/g, " ").trim();
  check("the line says AI, where it filed the note and how it tagged it, with Undo", /^AI AI filed this under 3\.4 Scheduling, 4\.7 Coffee Shop and tagged it Coffee Shop\. Undo$/.test(autoLine), autoLine);
  check("the note's words are exactly what was typed", (await wordsOf(auto)) === NOTE_AUTO, await wordsOf(auto));
  check("the note is ticked as sorted", await auto.getByRole("checkbox", { name: /^Sorted/ }).isChecked());
  const todoLine = auto.locator(".ai-line").filter({ hasText: TODO_AUTO });
  check("a to-do was made from the note, marked AI, with its own Undo", (await todoLine.count()) === 1 && (await marksOn(todoLine)) === 1 && (await todoLine.getByRole("button", { name: /^Undo: to-do/ }).count()) === 1);
  check("the mark is the two plain letters AI, with no picture", (await auto.locator(".ai-mark").first().innerText()) === "AI" && (await auto.locator(".ai-mark svg, .ai-mark img").count()) === 0);
  await shot(kale, "p5-desktop-02-note-sorted-by-ai");
  await todoLine.getByRole("link").first().click();
  await kale.waitForURL(new RegExp(`/todo/${ID}`));
  const madeBy = (await mainOf(kale).locator(".ai-line").first().innerText()).replace(/\s+/g, " ").trim();
  check("the to-do's page says the AI made it and from which note", /^AI Made by AI from the note .*\. Undo$/.test(madeBy), madeBy);
  const todoFacts = await mainOf(kale).innerText();
  check("the to-do is due on the day written in the note", /Jan 31, 2027/.test(todoFacts));
  await phone.goto(kale.url());
  await shot(phone, "p5-phone-02-todo-made-by-ai");

  // ------------------------------------------------------------------ 3
  section("3. Sorting only when someone presses Sort with AI");
  await setAi(kale, { on: true, auto: false });
  await writeNote(kale, NOTE_HIRING);
  await writeNote(kale, NOTE_BUDGET);
  await pause(2500);
  await kale.reload();
  check("saved notes stay unsorted until someone presses", (await noteWith(kale, NOTE_HIRING).locator(".ai-line").count()) === 0 && !(await noteWith(kale, NOTE_BUDGET).getByRole("checkbox", { name: /^Sorted/ }).isChecked()));
  const before = callLog().length;
  await kale.goto(`${BASE_URL}/`);
  await kale.getByRole("heading", { name: "Unsorted notes (2)" }).waitFor();
  await phone.goto(`${BASE_URL}/`);
  await phone.getByRole("button", { name: "Sort with AI" }).scrollIntoViewIfNeeded();
  await shot(phone, "p5-phone-03-today-sort-with-ai");
  await kale.getByRole("button", { name: "Sort with AI" }).click();
  const answer = mainOf(kale).locator(".ai-sort").getByRole("status");
  await answer.waitFor();
  check("Sort with AI on Today sorts the waiting notes and says how many", (await answer.innerText()) === "Sorted 2 notes." && callLog().length === before + 2, await answer.innerText());
  check("Today then has no unsorted notes, and the answer stays on the page", await eventually(() => kale.getByRole("heading", { name: "Unsorted notes (0)" }).isVisible()) && (await answer.isVisible()));
  await shot(kale, "p5-desktop-03-today-sorted");

  await writeNote(kale, NOTE_TRAINING);
  await kale.goto(`${BASE_URL}/daily-log`);
  await kale.getByRole("button", { name: "Sort with AI" }).click();
  const logAnswer = mainOf(kale).locator(".ai-sort").getByRole("status");
  await logAnswer.waitFor();
  check("Sort with AI on the Daily Log page does the same", (await logAnswer.innerText()) === "Sorted 1 note.", await logAnswer.innerText());
  await openToday(kale);
  const hiring = noteWith(kale, NOTE_HIRING);
  check("each note says where the AI filed it", /AI filed this under .*Hiring/.test(await hiring.locator(".ai-line").first().innerText()) && /AI filed this under .*Training/.test(await noteWith(kale, NOTE_TRAINING).locator(".ai-line").first().innerText()));

  // ------------------------------------------------------------------ 4
  section("4. What the AI may only propose");
  await setAi(kale, { on: true, auto: true });
  await writeNote(kale, NOTE_NOWHERE);
  check("a note that fits nowhere gets a proposal for a new section", await waitForAiLine(kale, NOTE_NOWHERE));
  const nowhere = noteWith(kale, NOTE_NOWHERE);
  const nowhereLines = (await nowhere.locator(".ai-line").allInnerTexts()).map((line) => line.replace(/\s+/g, " ").trim());
  check("the note stays unsorted, and its proposal carries the mark", !(await nowhere.getByRole("checkbox", { name: /^Sorted/ }).isChecked()) && nowhereLines.some((line) => /Notes that fit nowhere/.test(line) && /AI/.test(line)), nowhereLines.join(" || "));
  await nowhere.locator(".ai-line").filter({ hasText: "Notes that fit nowhere" }).getByRole("link").first().click();
  await kale.waitForURL(new RegExp(`/proposals/${ID}`));
  const nowhereUrl = kale.url();
  const nowhereHead = (await mainOf(kale).locator(".page-head, header").first().innerText()).replace(/\s+/g, " ");
  check("the proposal's page says the AI proposed it from Kale's note, and it is open", /Proposed by AI from Kale.s note\./.test(nowhereHead) && /Proposed by AI, /.test(nowhereHead), nowhereHead);
  check("no section was added: it is only proposed", (await navOf(kale).getByRole("link", { name: /Notes that fit nowhere/ }).count()) === 0);

  await writeNote(kale, NOTE_DECIDED);
  check("a note with a decision in it gets a proposal for that decision", await waitForAiLine(kale, NOTE_DECIDED));
  const decided = noteWith(kale, NOTE_DECIDED);
  check("the note with the decision has its words unchanged", (await wordsOf(decided)) === NOTE_DECIDED);
  await kale.goto(`${BASE_URL}/`);
  const awaiting = mainOf(kale).locator("section").filter({ has: kale.getByRole("heading", { name: /^Awaiting approval/ }) });
  const awaitingText = (await awaiting.innerText()).replace(/\s+/g, " ");
  check("Today lists both under Awaiting approval, as proposed by AI", awaitingText.includes(DECIDED_TITLE) && /Notes that fit nowhere/.test(awaitingText) && (await marksOn(awaiting)) === 2 && /Proposed by AI/.test(awaitingText), awaitingText);
  await phone.goto(`${BASE_URL}/`);
  await phone.getByRole("heading", { name: /^Awaiting approval/ }).scrollIntoViewIfNeeded();
  await shot(phone, "p5-phone-04-today-awaiting-approval");
  await awaiting.getByRole("link", { name: new RegExp(DECIDED_TITLE) }).first().click();
  await kale.waitForURL(new RegExp(`/proposals/${ID}`));
  const decidedUrl = kale.url().split("?")[0];
  await shot(kale, "p5-desktop-04-proposal-by-ai", { fullPage: true });
  await phone.goto(decidedUrl);
  await shot(phone, "p5-phone-05-proposal-by-ai", { fullPage: true });
  check("the proposal page fits a phone", (await sidewaysOverflow(phone)) <= 0);
  // Both Owners approve it, as for any proposal a person made: the AI's proposal has nobody's approval to start with.
  for (const page of [casey, kale]) {
    await page.goto(decidedUrl);
    const approve = page.getByRole("button", { name: /^(Approve|I approve too.*|Approve on my own)$/ }).first();
    if (await eventually(() => approve.isVisible(), 3000)) {
      await approve.click();
      await pause(800);
      const sure = page.getByRole("button", { name: /^(Approve|Yes, approve.*|I approve too.*)$/ }).first();
      if ((await page.locator(".proposal-status").innerText()).startsWith("Waiting") && (await sure.count()) > 0) await sure.click().catch(() => {});
      await pause(800);
    }
  }
  await casey.goto(decidedUrl);
  const decidedStatus = await casey.locator(".proposal-status").innerText();
  check("the Owners approve the AI's proposal, and only then is it a decision", /^Approved by /.test(decidedStatus), decidedStatus);

  // ------------------------------------------------------------------ 5
  section("5. Undo, and the activity log");
  await phone.goto(`${BASE_URL}/daily-log/today`);
  await noteWith(phone, NOTE_AUTO).waitFor();
  const undoSizes = await phone.getByRole("button", { name: /^Undo: / }).evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().height)));
  check("on a phone every Undo is a full-size press", undoSizes.length >= 3 && undoSizes.every((height) => height >= 44), undoSizes.join(","));
  await openToday(kale);
  const autoAgain = noteWith(kale, NOTE_AUTO);
  await autoAgain.getByRole("button", { name: /^Undo: to-do/ }).click();
  check("Undo on the to-do removes it, in one press: its line is gone from the note", await eventually(async () => (await autoAgain.locator(".ai-line").filter({ hasText: TODO_AUTO }).count()) === 0));
  await kale.goto(`${BASE_URL}/todo`);
  check("the to-do is gone from the To-do list", (await mainOf(kale).getByRole("link", { name: new RegExp(TODO_AUTO) }).count()) === 0 && (await mainOf(kale).getByRole("link", { name: /Measure the sign post/ }).count()) > 0);
  await openToday(kale);
  const hiringAgain = noteWith(kale, NOTE_HIRING);
  await hiringAgain.getByRole("button", { name: /^Undo: sorting/ }).click();
  check("Undo on the sorting puts the note back among the unsorted", await eventually(async () => /^Undone by Kale, .*\d\d [AP]M\.$/.test(await hiringAgain.locator(".ai-undone").first().innerText()) && !(await hiringAgain.getByRole("checkbox", { name: /^Sorted/ }).isChecked())));
  check("the note's words are still exactly what was typed", (await wordsOf(hiringAgain)) === NOTE_HIRING);
  await kale.goto(nowhereUrl);
  await mainOf(kale).getByRole("button", { name: "Undo: this proposal" }).click();
  check("Undo on an open proposal of the AI withdraws it", await eventually(async () => /^Undone by Kale, .*\. The proposal was withdrawn\.$/.test(await mainOf(kale).locator(".ai-undone").first().innerText())) && (await eventually(async () => /^Withdrawn/.test(await kale.locator(".proposal-status").innerText()))), await kale.locator(".proposal-status").innerText());
  await openToday(kale);
  const decidedAgain = noteWith(kale, NOTE_DECIDED);
  await decidedAgain.getByRole("button", { name: /^Undo: proposal/ }).click();
  const kept = decidedAgain.locator(".ai-undone").filter({ hasText: "so it is a decision now" });
  check("Undo on what the Owners have approved since takes nothing back and says why", await eventually(async () => /^Undo pressed by Kale, .*\. This was approved on .*, so it is a decision now\. To change it, propose a change\.$/.test(await kept.innerText())), await kept.innerText().catch(() => "missing"));
  await shot(kale, "p5-desktop-05-undone");
  await phone.goto(`${BASE_URL}/daily-log/today`);
  await noteWith(phone, NOTE_AUTO).scrollIntoViewIfNeeded();
  await shot(phone, "p5-phone-06-notes-with-ai-lines", { fullPage: true });
  check("today's log fits a phone", (await sidewaysOverflow(phone)) <= 0);

  await kale.goto(`${BASE_URL}/settings/activity`);
  const activity = (await mainOf(kale).innerText()).replace(/\s+/g, " ");
  check("the activity log has the AI's lines, each for the person it ran for", /AI for Kale/.test(activity) && /AI proposed: /.test(activity) && /from the note of /.test(activity), activity.slice(0, 400));
  check("the activity log has each Undo, with what it did", /Pressed Undo on what the AI did \(.*\)\. Undone\. The to-do was removed\./.test(activity) && /Undone by Kale, /.test(activity));
  await shot(kale, "p5-desktop-06-activity-log", { fullPage: true });
  await phone.goto(`${BASE_URL}/settings/activity`);
  await shot(phone, "p5-phone-07-activity-log");
  check("the activity log fits a phone", (await sidewaysOverflow(phone)) <= 0);

  // ------------------------------------------------------------------ 6
  section("6. Draft with AI, Suggest wording, and an uploaded file");
  await kale.goto(`${BASE_URL}/`);
  await goToSection(kale, "Hours and Daily Operations", "Scheduling");
  const sectionUrl = kale.url();
  const officialBefore = await mainOf(kale).locator("section").filter({ has: kale.getByRole("heading", { name: "Official" }) }).locator(".rich").first().innerText();
  await phone.goto(sectionUrl);
  await shot(phone, "p5-phone-08-section-draft-with-ai", { fullPage: true });
  await kale.getByRole("button", { name: "Draft with AI" }).click();
  await kale.waitForURL(new RegExp(`/proposals/${ID}\\?drafted=1$`));
  await kale.getByRole("heading", { level: 1, name: "Draft for Scheduling" }).waitFor();
  const draftUrl = kale.url();
  check("Draft with AI opens a proposal, and says nobody has approved it", (await mainOf(kale).getByRole("status").filter({ hasText: "The AI wrote this draft" }).innerText()) === DRAFT_NOTICE);
  const draftText = (await mainOf(kale).innerText()).replace(/\s+/g, " ");
  check("the draft is made of the discussion's notes, and the page says who asked for it", draftText.includes(NOTE_AUTO) && /Drafted by AI from the discussion, asked for by Kale\./.test(draftText) && /^Waiting for approval/.test(await kale.locator(".proposal-status").innerText()), await kale.locator(".proposal-status").innerText());
  await shot(kale, "p5-desktop-07-draft-with-ai", { fullPage: true });
  await phone.goto(draftUrl);
  await shot(phone, "p5-phone-09-draft-with-ai", { fullPage: true });
  await kale.goto(sectionUrl);
  const officialAfter = await mainOf(kale).locator("section").filter({ has: kale.getByRole("heading", { name: "Official" }) }).locator(".rich").first().innerText();
  check("the official text is what it was: the draft waits for approval", officialAfter === officialBefore && officialAfter.includes(OWN_WORDS) && !officialAfter.includes(NOTE_AUTO), officialAfter);
  void SEEDED_OFFICIAL;

  // Suggest wording on one's own note: the three buttons.
  await openToday(kale);
  let budget = noteWith(kale, NOTE_BUDGET);
  const callsBeforeWording = callLog().length;
  await budget.getByRole("button", { name: /^Suggest wording for/ }).click();
  let compare = budget.getByRole("group", { name: "Wording suggestion" });
  await compare.waitFor();
  const sides = (await compare.locator(".wording-box").allInnerTexts()).map((text) => text.trim());
  check("the suggestion is shown beside the note's own words", sides.length === 2 && sides[0] === NOTE_BUDGET && sides[1] === `${NOTE_BUDGET} (reworded)`, sides.join(" || "));
  check("under it are Use this wording, Change it first and Keep mine", (await compare.getByRole("button").allInnerTexts()).join("|") === "Use this wording|Change it first|Keep mine");
  await shot(kale, "p5-desktop-08-suggest-wording");
  await compare.getByRole("button", { name: "Keep mine" }).click();
  await compare.waitFor({ state: "detached" });
  await kale.reload();
  budget = noteWith(kale, NOTE_BUDGET);
  check("Keep mine leaves the note as it was: asking saved nothing", (await wordsOf(budget)) === NOTE_BUDGET && callLog().length === callsBeforeWording + 1);
  await budget.getByRole("button", { name: /^Suggest wording for/ }).click();
  compare = budget.getByRole("group", { name: "Wording suggestion" });
  await compare.getByRole("button", { name: "Use this wording" }).click();
  check("Use this wording puts the suggestion in the note, as the person's own edit", await eventually(async () => (await wordsOf(noteWith(kale, NOTE_BUDGET))) === `${NOTE_BUDGET} (reworded)`));
  budget = noteWith(kale, NOTE_BUDGET);
  const edited = (await budget.locator("details").filter({ hasText: "Edited" }).first().innerText()).replace(/\s+/g, " ");
  check("the note says its wording was suggested by AI, and keeps the earlier wording", /Wording suggested by AI/.test(edited), edited);
  await budget.getByRole("button", { name: /^Suggest wording for/ }).click();
  compare = budget.getByRole("group", { name: "Wording suggestion" });
  await compare.getByRole("button", { name: "Change it first" }).click();
  const changeBox = budget.getByRole("textbox", { name: /^Change the suggested wording for/ });
  await changeBox.waitFor();
  check("Change it first opens the suggestion in the editor, nothing saved yet", (await changeBox.innerText()).trim() === `${NOTE_BUDGET} (reworded) (reworded)`, await changeBox.innerText());
  await changeBox.click();
  await kale.keyboard.press("Control+End");
  await kale.keyboard.type(" Checked by Kale.");
  await budget.getByRole("button", { name: "Save", exact: true }).click();
  check("what the person made of it is what is saved", await eventually(async () => (await wordsOf(noteWith(kale, NOTE_BUDGET))) === `${NOTE_BUDGET} (reworded) (reworded) Checked by Kale.`), await wordsOf(noteWith(kale, NOTE_BUDGET)));
  check("a note of someone else has no Suggest wording", await (async () => {
    await casey.goto(`${BASE_URL}/daily-log/today`);
    await noteWith(casey, NOTE_BUDGET).waitFor();
    return (await casey.getByRole("button", { name: /^Suggest wording/ }).count()) === 0;
  })());

  // Suggest wording in the proposal form.
  await kale.goto(sectionUrl);
  await mainOf(kale).getByRole("link", { name: "Propose a change" }).click();
  const form2 = kale.getByRole("form", { name: "New proposal" });
  const box2 = form2.getByRole("textbox", { name: "Proposed official text" });
  await box2.waitFor();
  // Kale adds a line of his own, in bold, before asking.
  await box2.click();
  await kale.keyboard.press("Control+End");
  await kale.keyboard.press("Enter");
  await kale.keyboard.press("Control+b");
  await kale.keyboard.type(OWN_BOLD_LINE);
  await kale.keyboard.press("Control+b");
  await form2.getByRole("button", { name: "Suggest wording" }).click();
  const formCompare = form2.getByRole("group", { name: "Wording suggestion" });
  await formCompare.waitFor();
  check("the suggestion says that bold and italics are not kept, when the person's words have some", await formCompare.getByText("Bold and italics are not kept in the suggestion.").isVisible());
  await phone.goto(`${BASE_URL}/daily-log/today`);
  await formCompare.getByRole("button", { name: "Use this wording" }).click();
  check("in the proposal form the suggestion goes into the box, and the person's words can be put back", await eventually(async () => (await box2.innerText()).includes("(reworded)")) && (await form2.getByRole("button", { name: "Put my words back" }).isVisible()));
  // The page is loaded again (a phone that dropped it): the AI's wording comes back from the device, and so does the fact that it is the AI's.
  await pause(900);
  await kale.reload();
  await box2.waitFor();
  check("after a reload the AI's wording is still in the box, and the form still knows it is the AI's", await eventually(async () => (await box2.innerText()).includes("(reworded)")) && (await eventually(() => form2.getByRole("button", { name: "Put my words back" }).isVisible())), await box2.innerText());
  await form2.getByLabel("Title", { exact: true }).fill("Schedule wording");
  await form2.getByRole("button", { name: "Propose", exact: true }).click();
  await kale.waitForURL(new RegExp(`/proposals/${ID}$`));
  const formHead = (await mainOf(kale).innerText()).replace(/\s+/g, " ");
  check("the proposal is Kale's own, marked as worded with the AI's help", /Wording suggested by AI/.test(formHead) && /Proposed by Kale, /.test(formHead) && !/Proposed by AI/.test(formHead));
  const originalFold = mainOf(kale).locator("details.wording-original");
  check("the words from before are folded away under View original", (await originalFold.count()) === 1 && !(await originalFold.locator(".rich").isVisible()));
  await originalFold.locator("summary").click();
  const originalWords = await originalFold.locator(".rich").innerText();
  check("View original shows what Kale had written, bold line included, without the AI's wording", originalWords.includes(OWN_BOLD_LINE) && !originalWords.includes("(reworded)") && (await originalFold.locator(".rich strong").innerText()) === OWN_BOLD_LINE, originalWords);
  await shot(kale, "p5-desktop-10-view-original");
  await phone.goto(kale.url());
  await phone.locator("details.wording-original summary").tap();
  await shot(phone, "p5-phone-13-view-original");
  check("the proposal with its original fits a phone", (await sidewaysOverflow(phone)) <= 0);

  // Wording on the phone, for the picture.
  const phoneNote = await writeNote(phone, NOTE_PHONE);
  await waitForAiLine(phone, NOTE_PHONE);
  await noteWith(phone, NOTE_PHONE).getByRole("button", { name: /^Suggest wording for/ }).tap();
  const phoneCompare = noteWith(phone, NOTE_PHONE).getByRole("group", { name: "Wording suggestion" });
  await phoneCompare.waitFor();
  await phoneCompare.scrollIntoViewIfNeeded();
  await shot(phone, "p5-phone-10-suggest-wording");
  const boxes = await phoneCompare.locator(".wording-side").evaluateAll((sides) => sides.map((side) => side.getBoundingClientRect().top));
  check("plain words get no line about bold and italics", (await phoneCompare.getByText(/Bold and italics/).count()) === 0);
  check("on a phone the suggestion stands under the person's words, not beside them", boxes.length === 2 && boxes[1] > boxes[0] && (await sidewaysOverflow(phone)) <= 0, boxes.join(","));
  await phoneCompare.getByRole("button", { name: "Keep mine" }).tap();
  void phoneNote;

  // An uploaded file.
  await kale.goto(`${BASE_URL}/documents`);
  await chooseFiles(kale, kale.getByRole("button", { name: "Upload", exact: true }), [pdfFile("Patio heater quote.pdf"), pdfFile("Floor plan.pdf")]);
  const addedNow = kale.getByRole("list", { name: "Files added just now" });
  const forQuote = addedNow.getByRole("group", { name: "AI suggestion for Patio heater quote.pdf" });
  const forPlan = addedNow.getByRole("group", { name: "AI suggestion for Floor plan.pdf" });
  await forQuote.waitFor();
  await forPlan.waitFor();
  const quoteWords = (await forQuote.innerText()).replace(/\s+/g, " ").trim();
  check("under an uploaded file the AI suggests a section, and says when it looks like a quote", /^AI AI suggestion: link this to .*Company Overview\. Link it No thanks AI This looks like a quote\. Make a quote from it No thanks$/.test(quoteWords), quoteWords);
  check("a file that is no quote gets only the section", !(await forPlan.innerText()).includes("quote"));
  await shot(kale, "p5-desktop-09-upload-suggestions");
  await forPlan.getByRole("button", { name: /^No thanks/ }).click();
  check("No thanks takes the suggestion away and links nothing", await eventually(async () => (await forPlan.count()) === 0));
  await forQuote.getByRole("button", { name: /^Link Patio heater quote.pdf to/ }).click();
  check("Link it links the file to the section", await eventually(() => forQuote.getByText(/^Linked to .*Company Overview\.$/).isVisible()));
  await forQuote.getByRole("link", { name: "Make a quote from Patio heater quote.pdf" }).click();
  await kale.waitForURL(/\/quotes\/new\?file=/);
  const quoteForm = kale.getByRole("form", { name: "New quote" });
  await quoteForm.waitFor();
  check("Make a quote from it opens the usual form, empty, and says the file comes along", (await quoteForm.getByText(/The file .Patio heater quote\.pdf. will be added to this quote when you save it\./).isVisible()) && (await quoteForm.getByLabel("Project", { exact: true }).inputValue()) === "");
  await quoteForm.getByLabel("Project", { exact: true }).fill("Patio heaters");
  await quoteForm.getByLabel("Vendor", { exact: true }).selectOption({ label: "New vendor" });
  await quoteForm.getByLabel("Company or name").fill("Northwind Heating");
  await quoteForm.getByRole("group", { name: "Business" }).getByRole("radio", { name: "Coffee Shop", exact: true }).check();
  await quoteForm.getByRole("button", { name: "Add quote" }).click();
  await kale.waitForURL(new RegExp(`/quotes/${ID}`));
  check("the saved quote has the file on it", await eventually(() => mainOf(kale).getByRole("link", { name: /Patio heater quote\.pdf/ }).first().isVisible()));

  await phone.goto(`${BASE_URL}/documents`);
  await chooseFiles(phone, phone.getByRole("button", { name: "Upload", exact: true }), [pdfFile("Mulch quote.pdf")], "tap");
  const phoneSuggestion = phone.getByRole("group", { name: "AI suggestion for Mulch quote.pdf" });
  await phoneSuggestion.waitFor();
  await phoneSuggestion.scrollIntoViewIfNeeded();
  await shot(phone, "p5-phone-11-upload-suggestions");
  check("the suggestions for a file fit a phone", (await sidewaysOverflow(phone)) <= 0);

  // ------------------------------------------------------------------ 7
  section("7. The service failing, the Advisor, and switching off again");
  // First everything the AI can still be sent is sent, so that what follows is about one note only.
  await kale.goto(`${BASE_URL}/`);
  await kale.getByRole("heading", { name: /^Unsorted notes \(\d+\)$/ }).waitFor();
  if ((await kale.getByRole("button", { name: "Sort with AI" }).count()) > 0) {
    await kale.getByRole("button", { name: "Sort with AI" }).click();
    await mainOf(kale).locator(".ai-sort").locator(".notice").waitFor();
    await kale.reload();
  }
  const leftForPeople = await kale.getByRole("heading", { name: /^Unsorted notes \(\d+\)$/ }).innerText();
  check("a note whose sorting was undone is not sent again: it is still unsorted, and Sort with AI is not offered for it", (await noteWith(mainOf(kale), NOTE_HIRING).count()) === 1 && (await kale.getByRole("button", { name: "Sort with AI" }).count()) === 0, leftForPeople);
  const kaleErrors = errors.length;
  await writeNote(kale, NOTE_FAILS);
  await pause(3000);
  await kale.reload();
  const fails = noteWith(kale, NOTE_FAILS);
  await fails.waitFor();
  check("when the AI cannot be reached the note is saved all the same and stays unsorted", (await wordsOf(fails)) === NOTE_FAILS && !(await fails.getByRole("checkbox", { name: /^Sorted/ }).isChecked()) && (await fails.locator(".ai-line").count()) === 0);
  check("and nothing on the page complains", (await mainOf(kale).getByRole("alert").count()) === 0 && errors.length === kaleErrors);
  await kale.goto(`${BASE_URL}/`);
  await kale.getByRole("button", { name: "Sort with AI" }).click();
  const failAnswer = mainOf(kale).locator(".ai-sort").locator(".notice");
  await failAnswer.waitFor();
  const failWords = await failAnswer.innerText();
  check("Sort with AI then says that the AI could not be reached and nothing was sorted", failWords === "The AI could not be reached, so nothing was sorted. The notes are still here. Try again later, or sort them by hand." && (await failAnswer.getAttribute("role")) === "alert", failWords);
  const failsOnToday = noteWith(mainOf(kale), NOTE_FAILS);
  check("the note is still unsorted, with no AI line, and can be tried again or sorted by hand", (await failsOnToday.count()) === 1 && (await failsOnToday.locator(".ai-line").count()) === 0 && (await kale.getByRole("button", { name: "Sort with AI" }).isVisible()));

  const karenContext = await desktopContext(browser);
  const karen = await karenContext.newPage();
  trackErrors(karen, errors);
  await karen.goto(linkIn(invite));
  await karen.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  const karenToday = await aiButtons(karen);
  await karen.goto(`${BASE_URL}/daily-log/today`);
  await noteWith(karen, NOTE_AUTO).waitFor();
  const karenLog = await aiButtons(karen);
  const karenMarks = await marksOn(mainOf(karen));
  await karen.goto(sectionUrl);
  const karenSection = await aiButtons(karen);
  await karen.goto(draftUrl.split("?")[0]);
  const karenProposal = await aiButtons(karen);
  check("an Advisor sees what the AI did, with the mark", karenMarks > 0 && /AI filed this under/.test(await (async () => { await karen.goto(`${BASE_URL}/daily-log/today`); return mainOf(karen).innerText(); })()));
  check("an Advisor has no AI button and no Undo anywhere", karenToday + karenLog + karenSection + karenProposal === 0, `${karenToday} ${karenLog} ${karenSection} ${karenProposal}`);

  const calls = callLog();
  check("every kind of AI job went through the stand-in", ["sortNote", "draftOfficial", "suggestWording", "lookAtUpload"].every((job) => calls.includes(job)), [...new Set(calls)].join(","));
  const callsBeforeOff = calls.length;
  await setAi(kale, { on: false, auto: false });
  await phone.goto(`${BASE_URL}/settings`);
  await writeNote(kale, "One more note after AI was switched off again.");
  await pause(1500);
  await kale.goto(`${BASE_URL}/`);
  check("switched off again: no AI button, the earlier marks stay, and nothing more is sent", (await mainOf(kale).getByRole("button", { name: /^(Sort with AI|Draft with AI|Suggest wording.*)$/ }).count()) === 0 && callLog().length === callsBeforeOff);
  await setAi(kale, { on: true, auto: true });
  await phone.goto(`${BASE_URL}/settings`);
  await phone.getByRole("form", { name: "AI" }).scrollIntoViewIfNeeded();
  await shot(phone, "p5-phone-12-settings-ai-on");
  check("Settings fits a phone", (await sidewaysOverflow(phone)) <= 0);

  check("the browser reported no errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}

run(main);
