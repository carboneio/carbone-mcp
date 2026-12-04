# Carbone `:html` Formatter

Read this file when the data holds HTML (from a rich-text editor, a CRM, an e-mail or an AI model) that must render as formatted content in a DOCX, ODT, PPTX, ODP, XLSX, ODS, Markdown, TXT or CSV report: turning on the v5.19 engine with `{o.preReleaseFeatureIn=5019000}`, what `:html` writes in each format, the options (`inline`, `nospace`, `nostyle`, `headingtheme`, `quotetheme`, `tabletheme`, `oltheme`, `ultheme`, `codetheme`, `pretheme`), style priority between the HTML and the template, block vs inline placement, spacing, supported elements and inline CSS, lists and legal numbering, tables, headings, links, images, checkboxes, page breaks, entities, whitespace and tabs, or common `:html` patterns. Inserting HTML into an **HTML template** → `html-templates.md`.

ENTERPRISE, v5+ (not in Embedded Carbone JS).

---


`:html` turns an HTML string into native content of the template: paragraphs, headings, lists, tables, links, images and inline CSS. Without `:html`, `<` and `>` are escaped and the raw HTML prints as text.

```
{d.richContent:html}
{d.notes:convCRLF:html}    ← convert \r\n / \n to <br> first (v3.5.3+)
```

**Turn on the v5.19 engine with `{o.preReleaseFeatureIn=5019000}`** (v5.19.0+), written once anywhere in the template. Everything below assumes it unless a line says otherwise. Without it, `:html` keeps its previous rendering: DOCX/ODT only, the elements of `5002000`/`5011000`, only `color` and `background-color` read from CSS, and an empty paragraph after each block. Templates using `5000009`, `5002000` or `5011000` keep working; switching them to `5019000` changes spacing, inherited styles and the placement of blocks, so tell the user to test before deploying.

### What `:html` writes, per template format

| Template | Result | Without `5019000` |
|---|---|---|
| DOCX, ODT | Native paragraphs, headings, lists, tables, links and images, in the styles of the template | Previous rendering |
| PPTX, ODP (beta) | Formatted text in the text box or placeholder of the tag: headings, native bullets, bold, colors, links. Tables become lines aligned with tab stops; images are left out (use a picture placeholder); theme options are ignored | HTML printed as text |
| XLSX, ODS (beta) | Rich text in the cell, in the cell's font: bold, italic, colors, links, `•` bullets written as text, a blank line between paragraphs. Tables become aligned lines; images are anchored to the cell (they follow sorting and filtering); only the first link of a cell is clickable; in XLSX the rich text of a cell stops at 32,767 characters, Excel's limit (ODS has no cut) | HTML printed as text |
| MD (beta) | Markdown syntax: headings, lists, task lists, quotes, links, images `![alt](url)`, fenced code blocks with their language, tables, superscripts. No raw HTML | HTML printed as escaped text (`&lt;p&gt;…`) |
| TXT (beta) | Plain text, like a copy from a browser: list markers, link URLs in parentheses (`guide (https://…)`), `m²` `CO₂`, tables as tab-separated lines | HTML printed as escaped text |
| CSV (beta) | Plain text on **one line** (paragraphs, breaks, list items and cells separated by a space) so the value stays in its cell; a link becomes `text (url)`. Inside a quoted field: `"{d.desc:html:replace('"','""')}"` | HTML printed as escaped text |
| HTML | The string is inserted as is, no option or flag needed. Only for trusted HTML: scripts are written too (`html-templates.md`) | Same |
| PDF form, XML, SVG, IDML, ODG | Not available | — |

A PDF is reached by converting a DOCX, ODT, PPTX, XLSX or Markdown report. Per-format examples: `xlsx-templates.md`, `pptx-templates.md`, `markdown-templates.md`, `csv-templates.md`, `txt-templates.md`.

**DOCX example**: a statement of work whose clauses are HTML:
```
Velmont Advisory {d.number}{o.preReleaseFeatureIn=5019000}
{d.terms:html(oltheme:LegalClauses,tabletheme:SowTable)}
```
```json
{ "number": "SOW-2026-0412", "terms": "<p>Velmont Advisory provides the services below.</p><h2>Scope of services</h2><ol><li><strong>Services.</strong> Migration of the warehouse system.<ol><li>Discovery of the three distribution centers.</li></ol></li><li><strong>Acceptance.</strong> <span style=\"background-color: #FDF1D3; color: #8A5300;\">Cutover window to be confirmed.</span></li></ol><table><thead><tr><th>Deliverable</th><th style=\"text-align: right;\">Fee (USD)</th></tr></thead><tbody><tr><td>Discovery report</td><td style=\"text-align: right;\">18,500.00</td></tr></tbody></table>" }
```
→ the body paragraph in the template's body style, "Scope of services" in its Heading 2 style, clauses numbered 1. / 1.1 by the `LegalClauses` list style, the amber span kept (inline CSS wins), and the fee table in the `SowTable` table style with its header row repeated on each page.

### Options (combine with commas)

| Option | Effect | Formats |
|---|---|---|
| `inline` | Keep the HTML inside the tag paragraph (see "Block and inline") | All |
| `nospace` | Remove the automatic spacing (template and browser); spacing written in the HTML's CSS is kept | DOCX, ODT, PPTX, ODP, XLSX, ODS, TXT |
| `nostyle` | Ignore the look written in the HTML (fonts, colors, sizes, spacing, alignment, borders, backgrounds): the HTML takes the look of the template. Hidden content stays hidden | DOCX, ODT, PPTX, ODP, XLSX, ODS, MD, TXT, CSV |
| `headingtheme:Prefix` | `<h1>`…`<h6>` use the paragraph styles `Prefix1`…`Prefix6`; a missing one falls back to Heading N | DOCX, ODT |
| `quotetheme:Name` | Paragraph style for `<blockquote>` (e.g. `Quote`, `Intense Quote`) | DOCX, ODT |
| `tabletheme:Name` | Table style for `<table>` (e.g. `GridTable4-Accent1`) | DOCX |
| `oltheme:Name` | List style for numbered lists (legal numbering 1. / 1.1 / 1.1.1) | DOCX, ODT |
| `ultheme:Name` | List style for bulleted lists | DOCX, ODT |
| `codetheme:Name` | Character style for `<code>` | DOCX, ODT |
| `pretheme:Name` | Paragraph style for `<pre>` | DOCX, ODT |

```
{d.note:html(nospace,headingtheme:CorpHeading)}
{d.note:html(oltheme:Legal List)}
```
- A style name is written as shown in Word or LibreOffice, or by its internal name; spaces and case don't matter (`Intense Quote`, `Code Char`). The style must exist in the template; a missing one silently keeps the default look.
- Without `5019000`: `inline`, `nospace`, `headingtheme`, `quotetheme` and `tabletheme` exist, but style names with spaces must use the internal form (ODT `Intense_20_Quote`); `nostyle`, `oltheme`, `ultheme`, `codetheme` and `pretheme` do not.
- Create the styles: list style in Word via Home > Multilevel List > Define New List Style (level 2 "Include level number from" Level 1), in LibreOffice via Styles (F11) > List Styles; heading styles based on Heading 1…6 so the table of contents still lists them; table style via Table Design > New Table Style. Making a table style "Set as Default > This document only" applies it to every HTML table without `tabletheme`.

### Style priority

1. The inline CSS of the HTML (`<span style="color:#C00000">`)
2. The tag and its paragraph in the template: font, size, color, bold/italic/underline of the tag; paragraph style, spacing and left indent of its paragraph (list items and table cells take the tag's character formatting only). `<h1>`…`<h6>` take the Heading 1…6 styles (localized names such as "Titre 1" work), links the Hyperlink style
3. Defaults of Word, LibreOffice and browsers (bold `<th>`, italic `<cite>`)

To force the template's look over an editor that writes `font-family:Arial`, use `nostyle`. Formatting applied to the tag itself (a font color) applies to every table cell and overrides the colors of a table style: leave the tag unformatted to keep them. Without `5019000`, the tag's style wins over the HTML's `color` and `background-color`.

### Block and inline

- **Block mode (default)**: text (bold, links) stays in the sentence and blocks (paragraphs, headings, lists, tables) start on a new line, the text after the tag continuing below. `Review: {d.review:html} (Finance team)` with `"<p>Approved.</p><ul><li>Budget: <b>$12,000</b></li></ul>"` → `Review:`, `Approved.`, the bullet, then `(Finance team)` on its own line.
- **DOCX and ODT** always start a new paragraph, even for plain text: use `inline` to stay in the sentence. **PPTX/ODP**: text around inline HTML stays on its line (`Owner: {d.owner:html}`), and several `:html` tags in one paragraph each start a new line. **CSV**: always one line.
- **`inline`**: everything stays in the sentence; blocks are separated by line breaks (a space in MD and TXT), list markers are written as text (`1.`, `•`) except in MD and TXT, table cells separated by a tab (DOCX, ODT, PPTX, ODS) or spaces (XLSX, MD, TXT), headings keep bold and size, images are kept in DOCX, ODT, XLSX and MD. Rich-text editors wrap even one line in `<p>`, so their HTML is a block: use `inline` to keep it in a sentence.
- **Tag inside a list item of the template** (DOCX, ODT, PPTX, ODP): the HTML stays in the item; its first paragraph takes the bullet or number, its lists nest one level below.

### Spacing

The gap between blocks comes from the first source that defines it: (1) the CSS margins of the HTML, which win even with `nospace`; (2) `nospace`: none; (3) the spacing of the tag paragraph, else its paragraph style, else the document default (an explicit 0 stays 0); (4) the browser's one blank line. `<div>`, plain text and list items have no gap; headings keep their style's spacing; XLSX/ODS cells, MD and TXT separate blocks with a blank line. Without `5019000`, an empty paragraph follows each block and `nospace` removes it.

### Supported HTML elements

| Category | Elements | Available from |
|---|---|---|
| Basic text | `<b>` `<strong>` `<i>` `<em>` `<u>` `<s>` `<del>` | always |
| Structure, lists, links, images | `<p>` `<br>`, `<ul>` `<ol>` `<li>`, `<a href>`, `<img>` sized by `width`/`height` | always |
| Tables | `<table>` `<tr>` `<th>` `<td>` with `colspan`/`rowspan`, `tabletheme` | `5000009` |
| Headings, page breaks on `<p>` | `<h1>`…`<h6>`, `headingtheme`; `break-before`/`break-after: page` | `5002000` |
| Rich inline, code, rule, quote, checkbox | `<sup>` `<sub>` `<mark>` `<code>` `<kbd>` `<samp>` `<pre>` `<hr>` `<blockquote>` `<input type="checkbox">`, `quotetheme` | `5011000` |
| Everything else | `<ins>` `<strike>` `<small>` `<big>` `<tt>` `<var>` `<cite>` `<dfn>` `<q>` `<font>` `<span>`; `<wbr>` `<div>` `<section>` `<article>` `<header>` `<footer>` `<main>` `<nav>` `<aside>` `<center>` `<address>` `<figure>` `<figcaption>` `<details>` `<summary>` `<fieldset>` `<legend>` `<form>` `<dl>` `<dt>` `<dd>` `<hgroup>`; `<caption>` `<colgroup>` `<col>` `<thead>` `<tbody>` `<tfoot>`; `<select>`; internal `#id` links; inline CSS | `5019000` |

Rendering notes:
- `<mark>` yellow highlight; `<code>` `<kbd>` `<samp>` `<tt>` and `<pre>` in Courier New (or `codetheme`/`pretheme`); `<q>` adds quotation marks; `<center>` centers; `<address>`, `<cite>`, `<dfn>`, `<var>` are italic; `<dl>` indents each `<dd>`; a closed `<details>` shows its content; `<select>` shows its selected option, or the first one
- **Checkbox** (task lists): ticked by `checked` in any form (`checked`, `checked=""`, `checked="checked"`). Clickable in a DOCX opened in Word; `☒` / `☐` in ODT, PDF and other editors; `- [x]` / `- [ ]` in MD. The bullet of a task item is not rendered. Other `<input>` types are left out
- **Quote**: indented `40px` per level, added to the list indentation inside a list item; `quotetheme` replaces the indentation with a paragraph style
- **Lists**: native lists with `<ol start>`, `<ol reversed>`, `<li value>`, `type` (`1` `a` `A` `i` `I`) and `list-style-type`; numbers from -32,767 to 32,767; DOCX stops at 9 levels. Each HTML list restarts at 1 (or its `start`), even with `oltheme`. DOCX, ODT and ODP native lists start at 0 or more: keep one `type` per list. XLSX, ODS, TXT and `inline` write the numbers as text. A table in a list item stays in the item in DOCX; in ODT it sits between the items
- **Tables** (native in DOCX/ODT): look from inline CSS, else `tabletheme`, else the document's default table style (DOCX), else thin grid borders. `<thead>` rows repeat at the top of each page, `<tfoot>` is written last, `<caption>` centered above, `rowspan="0"` merges like a browser, `<col>`/`width` set column widths (else content-based; a table wider than the page is reduced). Layout tables of e-mails (one column, `role="presentation"`) become paragraphs in PPTX, ODP, XLSX, ODS, MD and TXT
- **Headings**: Heading 1…6 styles, so they appear in a table of contents. In DOCX a heading inside a list item is written as the item's text: keep headings outside lists
- **Links**: schemes `http`, `https`, `mailto`, `tel` (international format `tel:+33612345678`), `sms`, `ftp`, `ftps`; a missing scheme gets `https://`; `<a href="#terms">` links to `id="terms"`. Any other scheme (`javascript:`) or URL without a domain becomes `https://carbone.io/hyperlink-validation`; chain `:defaultURL('https://example.com')` **before** `:html` for your own fallback. Links take the Hyperlink style; a CSS color on the link wins
- **Images**: public `http(s)` URL or Base64 data URI (else the placeholder image); JPEG, PNG, GIF, BMP, SVG, EMF; size from `width`/`height` or CSS in px or % (else the image's own size, never wider than the page or cell); `alt` becomes the alternative text. Kept in DOCX, ODT, XLSX/ODS (anchored to the cell) and MD (`![alt](url)`), also with `inline` in DOCX, ODT, XLSX and MD; left out in PPTX, ODP, TXT and CSV. Embed an SVG with `<img>`: an inline `<svg>` keeps only its text. Without `5019000`: size from `width`/`height` attributes only, default 5 cm
- **Skipped with their content**: `<script>` `<style>` `<template>` `<noscript>` `<head>` `<title>` `<iframe>` `<object>` `<video>` `<audio>` `<canvas>` `<map>` `<datalist>`, and anything hidden (`display:none`, `visibility:hidden`, `opacity:0`, `hidden`). Unknown elements keep their text; malformed HTML is repaired like a browser and the document stays valid

### Supported CSS (`style` attribute only)

`<style>` elements, classes and external stylesheets are ignored. In an HTML template any CSS works (rendered by Chromium). In the other formats, with `5019000`:

| Group | Properties |
|---|---|
| Font | `font-family`, `font-size` (lengths, %, `xx-small`…`xxx-large`, `smaller`, `larger`), `font-weight` (600+ or `bold` = bold), `font-style`, `font-variant`/`font-variant-caps` (`small-caps`), `font` shorthand |
| Text | `color`, `background-color`/`background` (color only), `text-decoration`(`-line`) with style and color, `text-transform`, `letter-spacing`, `vertical-align` (`super`, `sub`) |
| Paragraph | `text-align` (incl. `start`/`end`), `text-indent`, `line-height`, `margin`(`-*`), `padding`(`-*`), `border`(`-*`) |
| Tables and cells | `width`, `min-width`, `max-width`, `height`, `vertical-align`, `border-collapse`, `border-spacing`, borders, padding, background |
| Lists | `list-style-type` (`decimal`, `lower-alpha`, `upper-roman`, `disc`, `circle`, `square`, `none`…) |
| Page breaks | `break-before`/`page-break-before`, `break-after`/`page-break-after` (`page`, `always`, `left`, `right`, `recto`, `verso`), `break-inside`/`page-break-inside` (`avoid`) |
| Right-to-left | `direction` and the `dir` attribute |
| Hiding | `display:none`, `visibility:hidden`/`collapse`, `opacity:0`, `hidden` attribute |

Lengths `px` `pt` `em` `rem` `%` `cm` `mm` `in` `pc`; colors by name, `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, `transparent` (alpha blended on white). The last declaration wins, `!important` wins, invalid values are ignored. Legacy attributes work like their CSS: `align`, `valign`, `bgcolor`, `width`, `border`, `cellspacing`, and `color`/`face`/`size` on `<font>`. Without `5019000`, only `color`, `background-color` and (from `5002000`) `break-before`/`break-after: page` on `<p>` are read.

**Page breaks** apply to paragraphs, headings, tables, rows, list items and containers such as `<div>`, never inside a table cell:
```html
<h2 style="break-before:page">Appendix</h2>
<div style="page-break-after:always">Summary</div>
<table style="break-inside:avoid">...</table>
```

### Performance and robustness

With `5019000`, `:html` in a loop of thousands of rows, or on large or deeply nested HTML, renders fast: no need to avoid it in long tables. Very large or malformed HTML always gives a valid document.

### Entities, whitespace and tabs
- Named (`&amp;` `&copy;` `&nbsp;`), decimal (`&#169;` `&#128512;`) and hexadecimal (`&#xA9;` `&#x1F600;`) entities and literal emoji work in every version
- Whitespace follows the browser (`5011000`+): consecutive spaces and line breaks collapse to one space (use `&nbsp;` to keep several); with `5019000`, a `<br>` ending a block adds no empty line and the editors' empty paragraph `<p><br></p>` between two paragraphs is not kept, so space paragraphs with CSS margins
- Tabs: `&ensp;`, `&emsp;` or `<tab>`, never `&#9;` (collapsed to a space). They use the tab stops of the tag paragraph's style: set a right tab stop in that style to align amounts (`<p>Subtotal&emsp;$1,200.00</p>`)
- Write the payload with lowercase element names, double-quoted attributes and closed tags when the template has no pre-release code: uppercase names and single-quoted or unquoted attributes are read from `5011000`

### Common patterns

**Wrap dynamic HTML content before rendering**: `:prepend` and `:append` operate on the raw string; `:html` then renders the assembled result. Order matters, because reversing it would render HTML before the wrapper tags are added:
```
{d.htmlContent:prepend('<ul>'):append('</ul>'):html}
```

**Choose between HTML blocks via a condition**: `:show` / `:elseShow` select which raw HTML to render, then `:html` renders the chosen branch:
```
{d.displayNote:ifEQ(true):show(d.noteSection):elseShow(d.nothingSection):html}
{d.isAdmin:ifEQ(true):show(d.adminPanel):elseShow(d.userPanel):html}
{d.showComment:ifEQ(true):show(.comment):elseShow(''):html}
```

**Render plain-text line breaks as HTML breaks**: chain `:convCRLF` before `:html` so `\n` becomes `<br>`:
```
{d.notes:convCRLF:html}
```

**Fallback URL for embedded links**: place `:defaultURL` before `:html`:
```
{d.content:defaultURL(.urlOnError):html}
```

**One rich-text cell per loop row** (XLSX/ODS): `{d.items[i].description:html}` in the repeated row, cell set to Wrap text and the row height left on automatic unless the HTML holds images (`xlsx-templates.md`).
