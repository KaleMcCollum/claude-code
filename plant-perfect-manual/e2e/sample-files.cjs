/**
 * Small real files for the browser test of documents (e2e/phase4.cjs and
 * its seed): a PDF with as many pages as wanted and a PNG picture, made
 * from nothing when the test runs. No file is kept in the repository, and
 * everything written on them is made up.
 */
const zlib = require("node:zlib");

/**
 * A PDF with one page per entry of `pages`. Each entry is the lines of
 * text on that page; under them the page has one dark block, so a test can
 * tell a drawn page from an empty one whatever fonts the machine has.
 */
function makePdf(pages) {
  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add("");
  const tree = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (const lines of pages) {
    const text = lines
      .map((line, index) => `BT /F1 ${index === 0 ? 22 : 13} Tf 72 ${700 - index * 30} Td (${line.replace(/([\\()])/g, "\\$1")}) Tj ET`)
      .join("\n");
    const drawing = `${text}\n0.06 0.36 0.36 rg 72 300 468 120 re f\n`;
    const content = add(`<< /Length ${Buffer.byteLength(drawing)} >>\nstream\n${drawing}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((kid) => `${kid} 0 R`).join(" ")}] >>`;

  let file = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(file));
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const table = Buffer.byteLength(file);
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) file += `${String(offset).padStart(10, "0")} 00000 n \n`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(file, "latin1");
}

/** A PNG picture of one colour with a darker band across it. `rgb` is [red, green, blue]. */
function makePng(width, height, rgb = [200, 215, 205]) {
  const piece = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // bits for each colour
  head[9] = 2; // red, green, blue
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const band = y > height * 0.4 && y < height * 0.6;
    for (let x = 0; x < width; x += 1) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      rows[at] = band ? 15 : rgb[0];
      rows[at + 1] = band ? 92 : rgb[1];
      rows[at + 2] = band ? 92 : rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    piece("IHDR", head),
    piece("IDAT", zlib.deflateSync(rows)),
    piece("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * The files of the five documents the seed starts with (e2e/phase4.seed.ts).
 * The browser test makes them again to know how big each one is.
 */
const seedFiles = {
  floorPlan: () => makePdf([["Greenhouse floor plan", "Benches, aisles and the hose line"], ["Page two: the potting corner"], ["Page three: the cold frame"]]),
  wiringQuote: () => makePdf([["Quote for patio wiring", "Made-up numbers for a test"]]),
  frontCounter: () => makePng(640, 420),
  apronSizes: () => Buffer.from("Name,Size\nSample person,M\n"),
  // (A Word file starts like a zip folder; what follows is never opened by the app.)
  handbook: () => Buffer.from([0x50, 0x4b, 0x03, 0x04, ...new Array(2000).fill(7)]),
};

module.exports = { makePdf, makePng, seedFiles };
