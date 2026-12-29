import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The database decides who may do what from the signed-in person's id, which
 * the app states at the start of every request. That only holds while no
 * database command is ever built by gluing text together: every value the
 * app sends goes as a separate, labelled value, never as part of the
 * command.
 *
 * This scan is a tripwire, not a guarantee. It looks through the app's
 * source for the three ways of running glued-together text that the
 * database library offers, and fails when it finds one:
 *  - `sql.raw(...)` (one use is allowed: the fixed time-zone name in
 *    src/lib/sqltime.ts);
 *  - `.unsafe(...)`;
 *  - `.execute(...)` given anything other than a `sql` template written
 *    right there (it also accepts plain text).
 * It reads the source as text, so code written to get around it (the
 * library imported under another name, say) would slip past. It is there to
 * catch an honest mistake, and to make whoever adds such a line stop and
 * think.
 */

const SRC = path.join(process.cwd(), "src");
const ALLOWED = new Set(["src/lib/sqltime.ts"]);
const FORBIDDEN = ["sql.raw(", ".unsafe("];

/** `sql.raw(` and `.unsafe(`, written with any spacing: sql.raw(, sql . raw (, client.unsafe ( */
const forbiddenPatterns = FORBIDDEN.map((call) => ({
  call,
  pattern: new RegExp(
    call
      .split(/([.(])/)
      .filter(Boolean)
      .map((piece) => (piece === "." || piece === "(" ? `\\s*\\${piece}\\s*` : piece))
      .join(""),
  ),
}));

/**
 * Every `.execute(` in `text` whose first argument is not a `sql` template
 * written in place. Hands back the start of each such call.
 */
function executesWithoutTemplate(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\.\s*execute\s*\(/g)) {
    const after = text.slice(match.index + match[0].length);
    if (!/^\s*sql`/.test(after)) found.push(`${match[0]}${after.slice(0, 30).split("\n")[0]}`);
  }
  return found;
}

async function sourceFiles(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await sourceFiles(full)));
    else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) found.push(full);
  }
  return found;
}

describe("the app's source", () => {
  it("never builds a database command from pieces of text", async () => {
    const files = await sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(50);
    const uses: string[] = [];
    let executesWithTemplate = 0;
    for (const file of files) {
      const text = await readFile(file, "utf8");
      const name = path.relative(process.cwd(), file).split(path.sep).join("/");
      for (const { call, pattern } of forbiddenPatterns) {
        if (pattern.test(text)) uses.push(`${name}: ${call}`);
      }
      for (const call of executesWithoutTemplate(text)) uses.push(`${name}: ${call}`);
      executesWithTemplate += [...text.matchAll(/\.\s*execute\s*\(\s*sql`/g)].length;
    }
    // The one use that is allowed is found (so the search works), and it is the only one.
    expect(uses).toEqual([...ALLOWED].map((file) => `${file}: sql.raw(`));
    // The app does run commands with `.execute(sql\`...\`)`, so that search works too.
    expect(executesWithTemplate).toBeGreaterThanOrEqual(2);
  });

  it("the search for commands given as plain text notices each way of writing one", () => {
    const glued = [
      "await tx.execute(`select * from users where name = '${name}'`);",
      'await db.execute("select 1");',
      "await db.execute('select ' + column + ' from users');",
      "await tx . execute ( query );",
      "await tx.execute(\n  command,\n);",
      // Not a template written in place either: the library's own way of gluing.
      "await tx.execute(sql.raw(text));",
      "await tx.execute(sqlText);",
    ];
    for (const line of glued) expect(executesWithoutTemplate(line), line).toHaveLength(1);
    const fine = [
      "await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);",
      "await tx.execute(\n      sql`set local role ppf_app`,\n    );",
      "await tx . execute ( sql`select 1` );",
      "const executed = true; // nothing is run here",
    ];
    for (const line of fine) expect(executesWithoutTemplate(line), line).toEqual([]);
    expect(executesWithoutTemplate(`${fine[0]}\n${glued[0]}\n${glued[3]}`)).toHaveLength(2);
  });
});

/**
 * The editor hands out the settings of a block or of a link (a link's
 * address, a ticked checkbox, the size of a heading) as objects of a special
 * kind. Sent to the app as they are, those settings are silently left out,
 * and the link is saved as plain words. So the editor's document is read in
 * exactly one place, `docOf` in src/components/RichTextEditor.tsx, which
 * turns it into plain data first. The browser test saves a link, a checkbox
 * and a small heading (e2e/phase3.cjs, part 19); this is the tripwire for a
 * second place that reads the document directly.
 */
describe("the editor's document", () => {
  it("is read in one place only, which turns it into plain data", async () => {
    const reads: string[] = [];
    for (const file of await sourceFiles(SRC)) {
      const text = await readFile(file, "utf8");
      const name = path.relative(process.cwd(), file).split(path.sep).join("/");
      for (const match of text.matchAll(/\.\s*getJSON\s*\(/g)) {
        const line = text.slice(text.lastIndexOf("\n", match.index) + 1, text.indexOf("\n", match.index)).trim();
        reads.push(`${name}: ${line}`);
      }
    }
    expect(reads).toEqual([
      "src/components/RichTextEditor.tsx: return JSON.parse(JSON.stringify(editor.getJSON())) as RichDoc;",
    ]);
  });
});

/**
 * A picture inside text is itself a link (to its document's page), and a
 * link inside a link or a button is not valid and not tappable. So text is
 * never drawn inside one. Like the scans above this reads the source as
 * text: it looks for `<RichText` between the opening and the closing of a
 * `<Link>`, an `<a>` or a `<button>` in one file.
 */
function textInsideLinks(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/<(Link|a|button)\b[^>]*[^/]>((?:(?!<\/\1>)[\s\S])*?)<RichText\b/g)) found.push(`<${match[1]}> around <RichText>`);
  return found;
}

/** True when a file's source draws an `<img>` itself (a mention in a comment does not count). */
function drawsAnImage(text: string): boolean {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return /<img\b/.test(code);
}

describe("text that may hold pictures", () => {
  it("is never drawn inside a link or a button, and pictures are drawn by the text, the comparison and a document's own page only", async () => {
    const inside: string[] = [];
    const images: string[] = [];
    for (const file of await sourceFiles(SRC)) {
      const text = await readFile(file, "utf8");
      const name = path.relative(process.cwd(), file).split(path.sep).join("/");
      inside.push(...textInsideLinks(text).map((what) => `${name}: ${what}`));
      // (`<img` drawn by a page; the editor writes its own through the text's schema.)
      if (name.endsWith(".tsx") && drawsAnImage(text)) images.push(name);
    }
    expect(inside).toEqual([]);
    // The whole list: a new place that draws a picture has to be looked at (no stored address, never inside a link) and added here.
    expect(images.sort()).toEqual([
      "src/app/(app)/documents/[id]/page.tsx",
      "src/components/RichText.tsx",
      "src/components/decisions/DiffView.tsx",
    ]);
  });

  it("the search for a drawn picture sees one in a page's markup, and not one that is only mentioned in a comment", () => {
    expect(drawsAnImage('return <img src={address} alt="Picture" />;')).toBe(true);
    expect(drawsAnImage("<div>\n  <img\n    src={address}\n  />\n</div>")).toBe(true);
    expect(drawsAnImage("/**\n * A picture is a plain <img> on the file route.\n */\nexport const x = 1;")).toBe(false);
    expect(drawsAnImage("// drawn as <img> elsewhere\nexport const x = 1;")).toBe(false);
    expect(drawsAnImage("{/* an <img> used to stand here */}")).toBe(false);
  });

  it("the search notices text drawn inside a link, a button, and leaves text beside one alone", () => {
    expect(textInsideLinks('<Link href="/x">\n  <RichText doc={doc} />\n</Link>')).toEqual(["<Link> around <RichText>"]);
    expect(textInsideLinks("<button type=\"button\"><span><RichText doc={doc} /></span></button>")).toEqual(["<button> around <RichText>"]);
    expect(textInsideLinks('<a href="/x">words</a>\n<RichText doc={doc} />')).toEqual([]);
    expect(textInsideLinks('<Link href="/x" />\n<RichText doc={doc} />')).toEqual([]);
  });
});

/**
 * The AI service is reached through one door (Phase 5): src/lib/ai/client.ts
 * is the only file that imports the Anthropic SDK and the only place the
 * key's environment variable is named, and nothing that runs in a browser
 * imports anything from src/lib/ai. So the key cannot reach a browser, and
 * no second path to the service can appear unnoticed. Like the scans above
 * this reads the source as text: a tripwire for an honest mistake.
 */
describe("the door to the AI service", () => {
  const DOOR = "src/lib/ai/client.ts";
  const read = async () =>
    Promise.all(
      (await sourceFiles(SRC)).map(async (file) => ({
        name: path.relative(process.cwd(), file).split(path.sep).join("/"),
        text: await readFile(file, "utf8"),
      })),
    );

  it("is the only file that imports the SDK, and it is server-only", async () => {
    const files = await read();
    expect(files.filter((file) => file.text.includes("@anthropic-ai/sdk")).map((file) => file.name)).toEqual([DOOR]);
    const door = files.find((file) => file.name === DOOR)!;
    expect(door.text.startsWith('import "server-only";')).toBe(true);
    // No other way of reaching the service by hand either.
    expect(files.filter((file) => /api\.anthropic\.com/.test(file.text)).map((file) => file.name)).toEqual([]);
  });

  it("is the only place the key's environment variable is named, and the key is never read into a value that travels", async () => {
    const files = await read();
    expect(files.filter((file) => file.text.includes("ANTHROPIC_API_KEY")).map((file) => file.name)).toEqual([DOOR]);
    const door = files.find((file) => file.name === DOOR)!;
    const uses = [...door.text.matchAll(/^.*process\.env\.ANTHROPIC_API_KEY.*$/gm)].map((match) => match[0].trim());
    // One use: is it there, yes or no.
    expect(uses).toEqual(['return (process.env.ANTHROPIC_API_KEY ?? "").trim() !== "";']);
    expect(door.text).not.toMatch(/apiKey\s*:/);
  });

  it("is never imported by anything that runs in a browser", async () => {
    const files = await read();
    const inBrowser = files.filter((file) => /^\s*["']use client["']/.test(file.text));
    expect(inBrowser.length).toBeGreaterThan(5);
    const reaching = inBrowser.filter((file) => /from\s+["'](@\/lib\/ai\/|[./]+\/(lib\/)?ai\/)/.test(file.text)).map((file) => file.name);
    expect(reaching).toEqual([]);
    // The look at an uploaded file is asked by the page itself, with no press, and can take long. A tab sends
    // its actions one at a time, so it is asked with a plain request and never through the AI's action file.
    const upload = files.find((file) => file.name === "src/components/records/LibraryUpload.tsx")!;
    expect(upload.text).not.toMatch(/ai-actions/);
    const actions = files.find((file) => file.name === "src/app/(app)/ai-actions.ts")!;
    expect(actions.text).not.toMatch(/suggestForDocument|ai\/upload/);
    // The stand-in for tests is chosen in the door and nowhere else.
    expect(files.filter((file) => file.text.includes("AI_FAKE") && !file.name.startsWith("src/lib/ai/")).map((file) => file.name)).toEqual([]);
  });
});

/**
 * Exports (Phase 6). Word files, PDFs and the work on pictures are made on
 * the server by four libraries, and only the files under `src/lib/export/`
 * use them: so there is one place where an exported file is made, and
 * nothing of it can end up in a page sent to a browser. Like the scans
 * above this reads the source as text: a tripwire for an honest mistake.
 */
describe("the libraries that make exported files", () => {
  const HOME = "src/lib/export/";
  const LIBRARIES = ["docx", "pdfmake", "sharp", "fontkit"];
  const imports = (text: string, library: string) =>
    new RegExp(`(from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*|import\\s+)["']${library}(/[^"']*)?["']`).test(text);
  const read = async () =>
    Promise.all(
      (await sourceFiles(SRC)).map(async (file) => ({
        name: path.relative(process.cwd(), file).split(path.sep).join("/"),
        text: await readFile(file, "utf8"),
      })),
    );

  it("are imported only under src/lib/export", async () => {
    const files = await read();
    for (const library of LIBRARIES) {
      const users = files.filter((file) => imports(file.text, library)).map((file) => file.name);
      // Each is found where it belongs (so the search works), and nowhere else.
      expect(users.length, library).toBeGreaterThan(0);
      expect(users.filter((name) => !name.startsWith(HOME)), library).toEqual([]);
    }
  });

  it("the search notices each way of importing one", () => {
    expect(imports('import sharp from "sharp";', "sharp")).toBe(true);
    expect(imports("import { Document } from 'docx';", "docx")).toBe(true);
    expect(imports('const pdf = await import("pdfmake");', "pdfmake")).toBe(true);
    expect(imports('const kit = require("fontkit");', "fontkit")).toBe(true);
    expect(imports('import type { Content } from "pdfmake/interfaces";', "pdfmake")).toBe(true);
    expect(imports('import "sharp";', "sharp")).toBe(true);
    expect(imports("// a sharp turn in the docx story", "sharp")).toBe(false);
    expect(imports('import { x } from "./sharpen";', "sharp")).toBe(false);
  });

  it("are never reached from anything that runs in a browser", async () => {
    const files = await read();
    const inBrowser = files.filter((file) => /^\s*["']use client["']/.test(file.text));
    expect(inBrowser.length).toBeGreaterThan(5);
    const reaching = inBrowser.filter((file) => /from\s+["'](@\/lib\/export(\/|["'])|[./]+\/(lib\/)?export(\/|["']))/.test(file.text)).map((file) => file.name);
    expect(reaching).toEqual([]);
    // The PDF writer fetches nothing and reads nothing but its fonts: both are said where it is set up.
    const pdf = files.find((file) => file.name === `${HOME}pdf.ts`)!;
    expect(pdf.text).toContain("pdfmake.setUrlAccessPolicy(() => false)");
    expect(pdf.text).toContain("pdfmake.setLocalAccessPolicy(");
  });
});

/**
 * The daily address (Phase 6) is guarded by a secret from the environment.
 * Its name stands in one file, the address itself: nothing else reads it,
 * so nothing else can log it, store it or send it anywhere. And the key of
 * the email service is read in one file, the email module.
 */
describe("the secret of the daily address and the key of the email service", () => {
  it("are each named in one file only", async () => {
    const naming = async (name: string) => {
      const found: string[] = [];
      for (const file of await sourceFiles(SRC)) {
        if ((await readFile(file, "utf8")).includes(name)) found.push(path.relative(process.cwd(), file).split(path.sep).join("/"));
      }
      return found;
    };
    expect(await naming("CRON_SECRET")).toEqual(["src/app/api/daily/route.ts"]);
    expect(await naming("RESEND_API_KEY")).toEqual(["src/lib/mailer.ts"]);
  });

  it("the secret is taken from the request's header, never from its address", async () => {
    const route = await readFile(path.join(SRC, "app/api/daily/route.ts"), "utf8");
    expect(route).toContain('request.headers.get("authorization")');
    expect(route).not.toMatch(/searchParams|request\.url|nextUrl/);
    expect(route).not.toMatch(/console\.(log|error|warn)/);
  });

  it("no test file can send a real email: the key is taken out of the environment before each one", async () => {
    const setup = await readFile(path.join(process.cwd(), "tests/setup.ts"), "utf8");
    expect(setup).toContain("delete process.env.RESEND_API_KEY");
    expect(await readFile(path.join(process.cwd(), "vitest.config.mts"), "utf8")).toContain('setupFiles: ["tests/setup.ts"]');
    expect(process.env.RESEND_API_KEY).toBeUndefined();
    expect(await readFile(path.join(process.cwd(), "scripts/run-e2e.sh"), "utf8")).toContain("unset RESEND_API_KEY");
  });
});
