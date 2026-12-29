import { readFileSync } from "node:fs";
import path from "node:path";
import { create } from "fontkit";
import pdfmake from "pdfmake";
import type { Content, ContentText, TDocumentDefinitions, TableCell } from "pdfmake/interfaces";
import { formatDate, formatWrittenDate } from "../time";
import { type Block, type Run, exportText, tableGrid, toBlocks } from "./blocks";
import { BRAND, FONTS_DIR, FONT_FILES } from "./brand";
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
import { ExportProblem } from "./problems";

/**
 * Writes an export as a PDF.
 *
 * A PDF has to carry its fonts, so here (and only here) a character can be
 * one that cannot be drawn. Every stretch of words is split by which of
 * the fonts kept in `assets/fonts` has its characters: DejaVu Sans in the
 * look asked for, else plain DejaVu Sans, else Noto Emoji. If none has a
 * character, no PDF is made and the person is told which section and
 * which character, and that Word keeps everything. Nothing is ever dropped
 * silently.
 *
 * The PDF writer is set up once, in this module, to read nothing but the
 * font files: it never fetches an address, and pictures are handed over as
 * bytes.
 */

const FAMILY = "DejaVu";
/** Plain DejaVu Sans under every look: for a character the bold or slanted file lacks. */
const PLAIN = "DejaVuPlain";
const EMOJI = "NotoEmoji";

const all = (file: string) => ({ normal: file, bold: file, italics: file, bolditalics: file });

pdfmake.setFonts({
  [FAMILY]: { normal: FONT_FILES.normal, bold: FONT_FILES.bold, italics: FONT_FILES.italics, bolditalics: FONT_FILES.bolditalics },
  [PLAIN]: all(FONT_FILES.normal),
  [EMOJI]: all(FONT_FILES.emoji),
});
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((file) => path.dirname(path.resolve(file)) === FONTS_DIR);

type Face = { hasGlyphForCodePoint(codePoint: number): boolean };
const faces = new Map<string, Face>();
function face(file: string): Face {
  let opened = faces.get(file);
  if (!opened) {
    opened = create(readFileSync(file)) as unknown as Face;
    faces.set(file, opened);
  }
  return opened;
}

function styled(bold: boolean, italic: boolean): Face {
  return face(bold ? (italic ? FONT_FILES.bolditalics : FONT_FILES.bold) : italic ? FONT_FILES.italics : FONT_FILES.normal);
}

/** A joiner or a mark that only changes how the character before it is drawn: it goes with that character, whatever its font. */
function goesWithTheLast(codePoint: number): boolean {
  return codePoint === 0x200d || (codePoint >= 0xfe00 && codePoint <= 0xfe0f) || (codePoint >= 0xe0100 && codePoint <= 0xe01ef);
}

type Look = { bold?: boolean; italics?: boolean; decoration?: "underline"; link?: string; color?: string; fontSize?: number };

/**
 * Words as pieces of one font each. A tab is drawn as a gap and a line
 * break as a new line; every other character is drawn as it is, or the
 * PDF is refused.
 */
function pieces(words: string, look: Look, where: string): ContentText[] {
  const text = exportText(words).replace(/\r\n|\r/g, "\n").replace(/\t/g, "    ");
  const out: { font: string; text: string }[] = [];
  const plain = face(FONT_FILES.normal);
  const emoji = face(FONT_FILES.emoji);
  const own = styled(look.bold === true, look.italics === true);
  for (const character of text) {
    const codePoint = character.codePointAt(0) as number;
    const last = out.at(-1);
    let font: string;
    if (character === "\n" || (last && goesWithTheLast(codePoint))) font = last?.font ?? FAMILY;
    else if (own.hasGlyphForCodePoint(codePoint)) font = FAMILY;
    else if (plain.hasGlyphForCodePoint(codePoint)) font = PLAIN;
    else if (emoji.hasGlyphForCodePoint(codePoint)) font = EMOJI;
    else if (goesWithTheLast(codePoint)) font = FAMILY;
    else throw new ExportProblem("character", { where, character });
    if (last && last.font === font) last.text += character;
    else out.push({ font, text: character });
  }
  return out.map((piece) => ({ ...look, text: piece.text, font: piece.font }));
}

type Context = {
  /** The width there is, in points. */
  width: number;
  bold: boolean;
  /** The part being written, for the sentence that refuses a character. */
  where: string;
  pictures: Pictures;
  /** The pictures of the file by a short name; each is put in once. */
  images: Record<string, string>;
  /** Counts the approval lines of the file, to name each with the end of its text. */
  kept: { count: number };
};

function runsToText(runs: Run[], ctx: Context): ContentText[] {
  return runs.flatMap((run): ContentText[] => {
    if (run.kind === "break") return [{ text: "\n" }];
    return pieces(
      run.text,
      {
        bold: run.bold || ctx.bold || undefined,
        italics: run.italic || undefined,
        decoration: run.underline || run.link ? "underline" : undefined,
        link: run.link ?? undefined,
        color: run.link ? BRAND.teal : undefined,
      },
      ctx.where,
    );
  });
}

/** A line of words; an empty one keeps its height, as on screen. */
const line = (text: ContentText[], more: Record<string, unknown> = {}): Content => ({ text: text.length > 0 ? text : " ", margin: [0, 0, 0, 6], ...more }) as Content;

const TEXT_HEADING_SIZE = { 1: 14, 2: 12, 3: 11 } as const;
/** A picture's dots are counted at 96 to the inch; a PDF counts 72 points. */
const POINTS_PER_DOT = 0.75;
const PAGE_MARGIN = 72;
const TEXT_WIDTH = 612 - 2 * PAGE_MARGIN;
const TEXT_HEIGHT = 792 - 2 * PAGE_MARGIN;

function pictureOf(documentId: string, ctx: Context): Content {
  const picture = ctx.pictures.get(documentId);
  if (!picture || !picture.ok) return line(pieces(missingLine(picture?.name ?? null), { italics: true }, ctx.where));
  const name = `picture-${documentId}`;
  ctx.images[name] ??= `data:image/${picture.type === "jpg" ? "jpeg" : "png"};base64,${picture.data.toString("base64")}`;
  // Never wider than the place it stands in, never enlarged, never taller than a page.
  const width = Math.max(1, Math.min(picture.width * POINTS_PER_DOT, ctx.width));
  return { image: name, fit: [width, TEXT_HEIGHT - 80], margin: [0, 2, 0, 8] };
}

/** The lines of a table are half a point wide, and each cell keeps 5 points clear on its left and right. */
const TABLE_LINE = 0.5;
const CELL_PADDING = 5;

const TABLE_LAYOUT = {
  hLineWidth: () => TABLE_LINE,
  vLineWidth: () => TABLE_LINE,
  hLineColor: () => BRAND.line,
  vLineColor: () => BRAND.line,
  paddingLeft: () => CELL_PADDING,
  paddingRight: () => CELL_PADDING,
  paddingTop: () => 4,
  paddingBottom: () => 1,
};

function tableOf(block: Extract<Block, { kind: "table" }>, ctx: Context): Content {
  const { columns, grid } = tableGrid(block.rows);
  // Every column has a set width, and together they fill the place the table
  // stands in and no more: a word too long for its column is broken inside
  // the cell. (Left to the PDF writer, a column is as wide as its longest
  // word, and the table runs off the paper with the words of its last columns.)
  const column = Math.max(1, (ctx.width - (columns + 1) * TABLE_LINE) / columns - 2 * CELL_PADDING);
  const body: TableCell[][] = grid.map((row) =>
    row.map((cell): TableCell => {
      // (Where a cell from above or from the left reaches in, the PDF writer wants an empty place.)
      if (!cell) return {};
      return {
        stack: toPdf(cell.blocks, { ...ctx, width: column * cell.colspan + (cell.colspan - 1) * (2 * CELL_PADDING + TABLE_LINE), bold: cell.header }),
        colSpan: cell.colspan > 1 ? cell.colspan : undefined,
        rowSpan: cell.rowspan > 1 ? cell.rowspan : undefined,
        fillColor: cell.header ? BRAND.headerFill : undefined,
      };
    }),
  );
  return {
    table: { widths: Array.from({ length: columns }, () => column), body, dontBreakRows: true },
    layout: TABLE_LAYOUT,
    margin: [0, 2, 0, 8],
  };
}

const LIST_INDENT = 16;

function listOf(block: Extract<Block, { kind: "list" }>, ctx: Context): Content {
  const inner: Context = { ...ctx, width: Math.max(20, ctx.width - LIST_INDENT) };
  if (block.style === "task") {
    // The box as a character of the font, beside what the item says.
    return {
      stack: block.items.map(
        (item): Content => ({
          columns: [
            { width: LIST_INDENT - 2, text: item.checked ? "\u2611" : "\u2610" },
            { width: "*", stack: toPdf(item.blocks, inner) },
          ],
          columnGap: 2,
        }),
      ),
    };
  }
  const items = block.items.map((item): Content => ({ stack: toPdf(item.blocks, inner) }));
  return block.style === "ordered" ? { ol: items, start: block.start } : { ul: items };
}

function toPdf(blocks: Block[], ctx: Context): Content[] {
  return blocks.map((block): Content => {
    switch (block.kind) {
      case "paragraph":
        return line(runsToText(block.runs, ctx));
      case "heading":
        return line(runsToText(block.runs, { ...ctx, bold: true }), { fontSize: TEXT_HEADING_SIZE[block.level], margin: [0, 8, 0, 4] });
      case "list":
        return listOf(block, ctx);
      case "table":
        return tableOf(block, ctx);
      case "picture":
        return pictureOf(block.documentId, ctx);
    }
  });
}

const TEXT_END = "text-end-";
const APPROVAL = "approval-";

type NodeOnPage = { id?: string; pageNumbers: number[]; startPosition?: { verticalRatio?: number } };

/**
 * Asked by the PDF writer for every piece once the pages are laid out:
 * should this piece start a new page? Yes for the last piece of a part's
 * official text when its approval line did not fit under it, so that the
 * line never stands alone at the top of the next page, above the next
 * part's heading. A piece that itself runs over a page end is left as it
 * is (its last lines are on the page of the approval line anyway, unless
 * it ends exactly at the foot of a page), and so is one already at the
 * top of its page.
 */
function keepsApprovalWithItsText(node: NodeOnPage, others: { getFollowingNodesOnPage(): NodeOnPage[] }): boolean {
  if (!node.id?.startsWith(TEXT_END) || node.pageNumbers.length !== 1) return false;
  if ((node.startPosition?.verticalRatio ?? 0) < 0.05) return false;
  const approval = `${APPROVAL}${node.id.slice(TEXT_END.length)}`;
  return !others.getFollowingNodesOnPage().some((other) => other.id === approval);
}

const PART_HEADING_SIZE = { 1: 16, 2: 13, 3: 12 } as const;

/** One part; a character that cannot be drawn is refused with the part it is in. */
function partOf(part: ExportPart, model: ExportModel, base: Omit<Context, "where">): Content[] {
  try {
    return partContent(part, model, base);
  } catch (error) {
    if (error instanceof ExportProblem && error.code === "character" && error.detail) {
      throw new ExportProblem("character", { ...error.detail, sectionId: part.id });
    }
    throw error;
  }
}

function partContent(part: ExportPart, model: ExportModel, base: Omit<Context, "where">): Content[] {
  const where = partLabel(part);
  const ctx: Context = { ...base, where };
  const quiet = (words: string, more: Record<string, unknown> = {}) => line(pieces(words, {}, where), { fontSize: 9, color: BRAND.gray, ...more });
  const out: Content[] = [
    {
      text: pieces(where, { bold: true }, where),
      fontSize: PART_HEADING_SIZE[part.level],
      color: BRAND.teal,
      margin: [0, model.handbook ? 0 : 14, 0, 6],
      tocItem: model.handbook,
      pageBreak: model.handbook ? "before" : undefined,
    } as Content,
  ];
  if (part.official) out.push(...toPdf(toBlocks(part.official), ctx));
  else out.push(quiet(NO_OFFICIAL_TEXT));
  if (part.approval) {
    // The line that says who approved the text stays on the page where the text ends (`keepsApprovalWithItsText`).
    const number = (base.kept.count += 1);
    const last = out.at(-1);
    if (last && typeof last === "object" && !Array.isArray(last)) (last as { id?: string }).id = `${TEXT_END}${number}`;
    out.push(quiet(part.approval, { id: `${APPROVAL}${number}` }));
  }
  if (!model.internal) return out;

  for (const endorsement of part.endorsements) out.push(quiet(endorsement));
  out.push(line(pieces(DISCUSSION_HEADING, { bold: true }, where), { fontSize: 12, margin: [0, 12, 0, 4] }));
  if (part.discussion.length === 0) out.push(quiet(NO_DISCUSSION));
  for (const note of part.discussion) {
    out.push(line(pieces(note.heading, { bold: true }, where), { fontSize: 10, margin: [0, 8, 0, 2] }));
    out.push(...toPdf(toBlocks(note.body), ctx));
    const inner: Context = { ...ctx, width: ctx.width - LIST_INDENT };
    for (const comment of note.comments) {
      out.push({
        margin: [LIST_INDENT, 0, 0, 0],
        stack: [line(pieces(comment.heading, { bold: true }, where), { fontSize: 10, margin: [0, 6, 0, 2] }), ...toPdf(toBlocks(comment.body), inner)],
      });
    }
  }
  return out;
}

const greenLine = (): Content => ({
  canvas: [{ type: "line", x1: 0, y1: 0, x2: TEXT_WIDTH, y2: 0, lineWidth: 1, lineColor: BRAND.green }],
  margin: [0, 6, 0, 14],
});

function opening(model: ExportModel): Content[] {
  const title = (size: number, more: Record<string, unknown> = {}): Content =>
    ({ text: pieces(model.title, { bold: true }, model.title), fontSize: size, color: BRAND.teal, ...more }) as Content;
  if (!model.handbook) {
    return [
      { image: "logo", width: 128, margin: [0, 0, 0, 12] },
      title(20),
      ...(model.internal ? [line(pieces(INTERNAL_COPY, {}, model.title), { fontSize: 9, color: BRAND.gray, margin: [0, 4, 0, 0] })] : []),
      greenLine(),
    ];
  }
  return [
    { image: "logo", width: 240, alignment: "center", margin: [0, 150, 0, 40] },
    title(28, { alignment: "center" }),
    ...(model.subtitle ? [line(pieces(model.subtitle, {}, model.title), { fontSize: 14, alignment: "center", margin: [0, 8, 0, 0] })] : []),
    greenLine(),
    { text: formatWrittenDate(model.madeAt), alignment: "center", color: BRAND.gray },
    // The PDF writer's own contents list, with page numbers (what a printed copy needs).
    {
      toc: { title: { text: CONTENTS_HEADING, bold: true, fontSize: 20, color: BRAND.teal, margin: [0, 0, 0, 12] } },
      pageBreak: "before",
    },
  ];
}

export async function buildPdf(model: ExportModel, pictures: Pictures, logo: Logo): Promise<Buffer> {
  const images: Record<string, string> = { logo: `data:image/png;base64,${logo.data.toString("base64")}` };
  const base = { width: TEXT_WIDTH, bold: false, pictures, images, kept: { count: 0 } };
  const content: Content[] = [...opening(model), ...model.parts.flatMap((part) => partOf(part, model, base))];
  const exported = `${model.internal ? `${INTERNAL_COPY} · ` : ""}Exported ${formatDate(model.madeAt)}`;
  const definition: TDocumentDefinitions = {
    pageSize: "LETTER",
    pageMargins: PAGE_MARGIN,
    info: { title: exportText(model.title), creator: MANUAL_TITLE, producer: MANUAL_TITLE },
    defaultStyle: { font: FAMILY, fontSize: 10.5, color: BRAND.text, lineHeight: 1.2, preserveLeadingSpaces: true, preserveTrailingSpaces: true },
    footer: (currentPage: number, pageCount: number): Content => ({
      text: `${exported} · Page ${currentPage} of ${pageCount}`,
      fontSize: 9,
      color: BRAND.gray,
      margin: [PAGE_MARGIN, 28, PAGE_MARGIN, 0],
    }),
    images,
    content,
    pageBreakBefore: keepsApprovalWithItsText as TDocumentDefinitions["pageBreakBefore"],
  };
  return pdfmake.createPdf(definition).getBuffer();
}
