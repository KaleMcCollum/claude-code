# Fonts carried inside exported PDFs

A PDF has to carry its fonts. These files are read by the PDF writer
(`src/lib/export/pdf.ts`) and by nothing else. Word exports carry no font.

- `DejaVuSans*.ttf`: DejaVu Sans, regular, bold, oblique and bold oblique,
  as shipped in the npm package `dejavu-fonts-ttf`. Licence:
  `DejaVuSans-LICENSE.txt`.
- `NotoEmoji-Regular.ttf`: Noto Emoji, regular weight, from the npm package
  `@fontsource/noto-emoji` (its `noto-emoji-emoji-400-normal.woff2`), saved
  as a plain TrueType file with nothing else changed. Licence (SIL Open
  Font License 1.1): `NotoEmoji-LICENSE.txt`.

Why the emoji font is kept as `.ttf` and not as the smaller `.woff2`: the
PDF writer puts only the characters a file uses into the PDF, and from a
`.woff2` file those characters come out empty (a blank where the emoji
should be). `tests/export-pdf.test.ts` checks this.
