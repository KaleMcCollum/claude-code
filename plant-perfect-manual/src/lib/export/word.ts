import {
  AlignmentType,
  Bookmark,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  HeadingLevel,
  type ILevelsOptions,
  type IRunOptions,
  ImageRun,
  InternalHyperlink,
  LevelFormat,
  LineRuleType,
  Packer,
  PageNumber,
  Paragraph,
  type ParagraphChild,
  ShadingType,
  Tab,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import { formatDate, formatWrittenDate } from "../time";
import { type Block, type Run, exportText, tableGrid, toBlocks } from "./blocks";
import { BRAND, hex } from "./brand";
import {
  CONTENTS_HEADING,
  DISCUSSION_HEADING,
  type ExportModel,
  type ExportPart,
  INTERNAL_COPY,
  MANUAL_TITLE,
  NO_DISCUSSION,
  NO_OFFICIAL_TEXT,
  partLabel,
} from "./model";
import { type Logo, type Pictures, missingLine } from "./pictures";

/**
 * Writes an export as a Word file (.docx).
 *
 * Every text run is handed to the file as it is stored (`blocks.ts`):
 * nothing is trimmed, joined or re-spaced, and the file marks every run
 * "keep the spaces". A tab typed inside a text becomes Word's tab, a line
 * break Word's line break. The file names its font (Arial) and carries
 * none, so every character a person typed survives, whatever it is.
 */

/** Sizes in twips (a twentieth of a point): US Letter with one-inch margins. */
const PAGE = { width: 12240, height: 15840, margin: 1440 };
const TEXT_WIDTH = PAGE.width - 2 * PAGE.margin;
/** One step of indent (a list level). */
const STEP = 360;
/** A picture's dots are counted at 96 to the inch: 15 twips each. */
const TWIPS_PER_DOT = 15;

const TEAL = hex(BRAND.teal);
const GREEN = hex(BRAND.green);
const GRAY = hex(BRAND.gray);
const LINE = hex(BRAND.line);

type Numbering = { reference: string; levels: ILevelsOptions[] };

type Context = {
  /** Left indent of what is being written, in twips. */
  indent: number;
  /** The width there is for it, in twips. */
  width: number;
  /** Inside a header cell: everything is bold. */
  bold: boolean;
  pictures: Pictures;
  /** One numbering definition per numbered list, so each starts where its text says. */
  numbering: Numbering[];
};

type Look = Pick<IRunOptions, "bold" | "italics" | "underline" | "color" | "size">;

/**
 * Words as Word runs. A tab becomes a tab and a line break a break; every
 * other character goes in as it is.
 */
function wordsAsRuns(words: string, look: Look): TextRun[] {
  const lines = exportText(words).split(/\r\n|\r|\n/);
  return lines.map((line, index) => {
    const pieces = line.split("\t");
    const children = pieces.flatMap((piece, at) => [...(at > 0 ? [new Tab()] : []), ...(piece.length > 0 ? [piece] : [])]);
    return new TextRun({ ...look, ...(index > 0 ? { break: 1 } : {}), children });
  });
}

function toChildren(runs: Run[], ctx: Context): ParagraphChild[] {
  const children: ParagraphChild[] = [];
  for (const run of runs) {
    if (run.kind === "break") {
      children.push(new TextRun({ break: 1 }));
      continue;
    }
    const look: Look = {
      bold: run.bold || ctx.bold || undefined,
      italics: run.italic || undefined,
      underline: run.underline || run.link ? {} : undefined,
      color: run.link ? TEAL : undefined,
    };
    const made = wordsAsRuns(run.text, look);
    if (run.link) children.push(new ExternalHyperlink({ link: run.link, children: made }));
    else children.push(...made);
  }
  return children;
}

/** The tallest a picture is written, in dots: the page's text height less some room, so that it fits a page with a heading above it or inside a table cell. */
const PICTURE_MAX_HEIGHT = Math.floor((PAGE.height - 2 * PAGE.margin) / TWIPS_PER_DOT) - 64;

const TEXT_HEADING = { 1: "TextHeading1", 2: "TextHeading2", 3: "TextHeading3" } as const;

function pictureParagraph(documentId: string, ctx: Context): Paragraph {
  const picture = ctx.pictures.get(documentId);
  const indent = ctx.indent > 0 ? { left: ctx.indent } : undefined;
  if (!picture || !picture.ok) {
    return new Paragraph({ indent, children: [new TextRun({ text: exportText(missingLine(picture?.name ?? null)), italics: true })] });
  }
  // Never wider than the place it stands in, never enlarged, never taller than a page
  // (Word does not make a picture smaller to fit: what is below the page's end is cut off).
  let width = Math.max(1, Math.min(picture.width, Math.floor(ctx.width / TWIPS_PER_DOT)));
  let height = Math.max(1, Math.round((picture.height * width) / picture.width));
  if (height > PICTURE_MAX_HEIGHT) {
    height = PICTURE_MAX_HEIGHT;
    width = Math.max(1, Math.round((picture.width * height) / picture.height));
  }
  return new Paragraph({ indent, children: [new ImageRun({ type: picture.type, data: picture.data, transformation: { width, height } })] });
}

function tableOf(block: Extract<Block, { kind: "table" }>, ctx: Context): Table {
  const { columns, grid } = tableGrid(block.rows);
  const column = Math.floor(ctx.width / columns);
  const border = { style: BorderStyle.SINGLE, size: 4, color: LINE };
  return new Table({
    layout: TableLayoutType.FIXED,
    width: { size: column * columns, type: WidthType.DXA },
    indent: ctx.indent > 0 ? { size: ctx.indent, type: WidthType.DXA } : undefined,
    columnWidths: Array.from({ length: columns }, () => column),
    borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
    rows: grid.map(
      (row) =>
        new TableRow({
          cantSplit: true,
          children: row.flatMap((cell) => {
            // (Where a cell from above or from the left reaches in, there is nothing to write: the file works that out.)
            if (!cell) return [];
            const width = column * cell.colspan;
            const inside = toWord(cell.blocks, { ...ctx, indent: 0, width: width - 240, bold: cell.header });
            return [
              new TableCell({
                columnSpan: cell.colspan > 1 ? cell.colspan : undefined,
                rowSpan: cell.rowspan > 1 ? cell.rowspan : undefined,
                width: { size: width, type: WidthType.DXA },
                margins: { top: 60, bottom: 60, left: 120, right: 120 },
                shading: cell.header ? { type: ShadingType.CLEAR, color: "auto", fill: hex(BRAND.headerFill) } : undefined,
                // (A cell of a Word table always holds at least one paragraph.)
                children: inside.length > 0 ? inside : [new Paragraph({})],
              }),
            ];
          }),
        }),
    ),
  });
}

function listOf(block: Extract<Block, { kind: "list" }>, ctx: Context): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  const indent = { left: ctx.indent + STEP, hanging: STEP };
  const inner: Context = { ...ctx, indent: ctx.indent + STEP, width: ctx.width - STEP };
  let reference = "bullets";
  if (block.style === "ordered") {
    reference = `list${ctx.numbering.length + 1}`;
    ctx.numbering.push({
      reference,
      levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.START, start: block.start }],
    });
  }
  for (const item of block.items) {
    const [first, ...rest] = item.blocks;
    const lead = first?.kind === "paragraph" ? first.runs : [];
    if (block.style === "task") {
      // The box as a character, so it is the same in Word, Pages, Google Docs and on a phone.
      out.push(new Paragraph({ indent, children: [new TextRun({ text: item.checked ? "\u2611 " : "\u2610 ", bold: ctx.bold || undefined }), ...toChildren(lead, ctx)] }));
    } else {
      out.push(new Paragraph({ numbering: { reference, level: 0 }, indent, children: toChildren(lead, ctx) }));
    }
    out.push(...toWord(first?.kind === "paragraph" ? rest : item.blocks, inner));
  }
  return out;
}

function toWord(blocks: Block[], ctx: Context): (Paragraph | Table)[] {
  const indent = ctx.indent > 0 ? { left: ctx.indent } : undefined;
  return blocks.flatMap((block): (Paragraph | Table)[] => {
    switch (block.kind) {
      case "paragraph":
        return [new Paragraph({ indent, children: toChildren(block.runs, ctx) })];
      case "heading":
        return [new Paragraph({ style: TEXT_HEADING[block.level], indent, children: toChildren(block.runs, ctx) })];
      case "list":
        return listOf(block, ctx);
      case "table":
        return [tableOf(block, ctx)];
      case "picture":
        return [pictureParagraph(block.documentId, ctx)];
    }
  });
}

const quiet = (words: string, indent = 0) =>
  new Paragraph({ style: "Quiet", indent: indent > 0 ? { left: indent } : undefined, children: wordsAsRuns(words, {}) });

const HEADING = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 } as const;

const anchorOf = (index: number) => `part${index + 1}`;

function partOf(part: ExportPart, index: number, model: ExportModel, ctx: Context): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [
    new Paragraph({
      heading: HEADING[part.level],
      pageBreakBefore: model.handbook,
      children: [new Bookmark({ id: anchorOf(index), children: wordsAsRuns(partLabel(part), {}) })],
    }),
  ];
  if (part.official) out.push(...toWord(toBlocks(part.official), ctx));
  else out.push(quiet(NO_OFFICIAL_TEXT));
  if (part.approval) out.push(quiet(part.approval));
  if (!model.internal) return out;

  for (const line of part.endorsements) out.push(quiet(line));
  out.push(new Paragraph({ style: "DiscussionHeading", children: [new TextRun(DISCUSSION_HEADING)] }));
  if (part.discussion.length === 0) out.push(quiet(NO_DISCUSSION));
  for (const note of part.discussion) {
    out.push(new Paragraph({ style: "NoteHeading", children: wordsAsRuns(note.heading, {}) }));
    out.push(...toWord(toBlocks(note.body), ctx));
    const inner: Context = { ...ctx, indent: ctx.indent + STEP, width: ctx.width - STEP };
    for (const comment of note.comments) {
      out.push(new Paragraph({ style: "NoteHeading", indent: { left: inner.indent }, children: wordsAsRuns(comment.heading, {}) }));
      out.push(...toWord(toBlocks(comment.body), inner));
    }
  }
  return out;
}

function logoRun(logo: Logo, width: number): ImageRun {
  return new ImageRun({
    type: "png",
    data: logo.data,
    transformation: { width, height: Math.max(1, Math.round((logo.height * width) / logo.width)) },
  });
}

/** The thin green line under a title. */
const greenLine = () =>
  new Paragraph({
    spacing: { before: 0, after: 240 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: GREEN, space: 1 } },
    children: [new TextRun({ text: "", size: 4 })],
  });

function opening(model: ExportModel, logo: Logo): Paragraph[] {
  if (!model.handbook) {
    return [
      new Paragraph({ spacing: { after: 200 }, children: [logoRun(logo, 170)] }),
      new Paragraph({ style: "ExportTitle", children: wordsAsRuns(model.title, {}) }),
      ...(model.internal ? [quiet(INTERNAL_COPY)] : []),
      greenLine(),
    ];
  }
  const centered = { alignment: AlignmentType.CENTER } as const;
  return [
    new Paragraph({ ...centered, spacing: { before: 2600, after: 600 }, children: [logoRun(logo, 320)] }),
    new Paragraph({ ...centered, style: "ExportTitle", children: wordsAsRuns(model.title, { size: 56 }) }),
    ...(model.subtitle ? [new Paragraph({ ...centered, children: wordsAsRuns(model.subtitle, { size: 28 }) })] : []),
    greenLine(),
    new Paragraph({ ...centered, style: "Quiet", children: [new TextRun({ text: formatWrittenDate(model.madeAt), size: 22 })] }),
    // The contents list: plain linked lines, right in every program, never asking to be "updated".
    new Paragraph({ style: "ExportTitle", pageBreakBefore: true, children: [new TextRun(CONTENTS_HEADING)] }),
    ...model.parts.map(
      (part, index) =>
        new Paragraph({
          spacing: { after: 100 },
          children: [new InternalHyperlink({ anchor: anchorOf(index), children: wordsAsRuns(partLabel(part), { color: TEAL }) })],
        }),
    ),
  ];
}

export async function buildWord(model: ExportModel, pictures: Pictures, logo: Logo): Promise<Buffer> {
  const ctx: Context = { indent: 0, width: TEXT_WIDTH, bold: false, pictures, numbering: [] };
  const children = [...opening(model, logo), ...model.parts.flatMap((part, index) => partOf(part, index, model, ctx))];
  const footerWords = `${model.internal ? `${INTERNAL_COPY} · ` : ""}Exported ${formatDate(model.madeAt)} · Page `;
  const heading = (size: number) => ({
    run: { font: "Arial", size, bold: true, color: TEAL },
    paragraph: { spacing: { before: 360, after: 120 }, keepNext: true },
  });
  const textHeading = (level: 1 | 2 | 3, size: number) => ({
    id: TEXT_HEADING[level],
    name: `Text heading ${level}`,
    basedOn: "Normal",
    next: "Normal",
    run: { bold: true, size },
    paragraph: { spacing: { before: 240, after: 80 }, keepNext: true },
  });

  const document = new Document({
    creator: MANUAL_TITLE,
    title: exportText(model.title),
    styles: {
      default: {
        document: { run: { font: "Arial", size: 22, color: hex(BRAND.text) }, paragraph: { spacing: { after: 120, line: 276, lineRule: LineRuleType.AUTO } } },
        heading1: heading(32),
        heading2: heading(26),
        heading3: heading(24),
      },
      paragraphStyles: [
        // Headings a person typed inside a text: not Word's own heading styles, so they stay out of any contents list.
        textHeading(1, 28),
        textHeading(2, 24),
        textHeading(3, 22),
        { id: "Quiet", name: "Quiet line", basedOn: "Normal", next: "Normal", run: { size: 18, color: GRAY } },
        { id: "ExportTitle", name: "Export title", basedOn: "Normal", next: "Normal", run: { size: 40, bold: true, color: TEAL }, paragraph: { spacing: { after: 80 } } },
        { id: "DiscussionHeading", name: "Discussion heading", basedOn: "Normal", next: "Normal", run: { size: 24, bold: true }, paragraph: { spacing: { before: 280, after: 80 }, keepNext: true } },
        { id: "NoteHeading", name: "Note heading", basedOn: "Normal", next: "Normal", run: { size: 20, bold: true }, paragraph: { spacing: { before: 200, after: 40 }, keepNext: true } },
      ],
    },
    numbering: {
      config: [
        { reference: "bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "\u2022", alignment: AlignmentType.START }] },
        ...ctx.numbering,
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: PAGE.width, height: PAGE.height },
            margin: { top: PAGE.margin, right: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin },
          },
        },
        footers: {
          default: new Footer({
            children: [new Paragraph({ style: "Quiet", children: [new TextRun({ children: [footerWords, PageNumber.CURRENT] })] })],
          }),
        },
        children,
      },
    ],
  });
  return Packer.toBuffer(document);
}
