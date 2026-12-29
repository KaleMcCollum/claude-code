import path from "node:path";

/**
 * The brand, for exported files only: the one place in the app where the
 * logo and its colours may appear. The two colours are the logo's own.
 */
export const BRAND = {
  /** The logo's dark teal (titles, headings, links). */
  teal: "#004050",
  /** The logo's green (the thin line under a title). */
  green: "#70b818",
  /** Near-black text, as on screen. */
  text: "#1a1a1a",
  /** Quiet lines: approval lines, footers. */
  gray: "#666666",
  /** Table lines. */
  line: "#cccccc",
  /** The background of a table's header cells. */
  headerFill: "#f2f2f2",
} as const;

/** "#004050" as Word wants it: "004050". */
export const hex = (colour: string) => colour.replace("#", "").toUpperCase();

// (The comments inside the calls tell the build not to bundle these folders; next.config.ts ships them with the export routes.)
const ASSETS = path.join(/*turbopackIgnore: true*/ process.cwd(), "assets");

/** The built-in logo: the wide one. */
export const LOGO_FILE = path.join(ASSETS, "brand", "plant-perfect-logo-wide.png");

/** Where the fonts a PDF carries are kept. Nothing else is ever read by the PDF writer. */
export const FONTS_DIR = path.join(ASSETS, "fonts");

export const FONT_FILES = {
  normal: path.join(FONTS_DIR, "DejaVuSans.ttf"),
  bold: path.join(FONTS_DIR, "DejaVuSans-Bold.ttf"),
  italics: path.join(FONTS_DIR, "DejaVuSans-Oblique.ttf"),
  bolditalics: path.join(FONTS_DIR, "DejaVuSans-BoldOblique.ttf"),
  emoji: path.join(FONTS_DIR, "NotoEmoji-Regular.ttf"),
} as const;
