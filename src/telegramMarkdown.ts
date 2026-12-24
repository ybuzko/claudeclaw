/**
 * Agent Markdown → Telegram rich-message Markdown.
 *
 * Agents write GitHub-style Markdown. Telegram's Rich Markdown is close to it but reads more
 * syntax ($math$, ||spoiler||, ==mark==, [^1], HTML tags) and disagrees on some of the rest
 * (single newlines, `*` in globs, tables right after a paragraph). So the text is parsed here the
 * GitHub way and written out again with everything that is meant literally escaped and everything
 * that is formatting made unambiguous. Splitting works on the parsed blocks.
 *
 * Statements about what Telegram does were checked against the live API (Bot API 10.5).
 * No runtime dependencies and no network; telegram.ts does the sending.
 */

/**
 * Telegram's rich-message limits. It documents 32,768 characters, and refuses more; but it also
 * accepts a message and drops the end of it once text and formatting come to about 35,000 bytes.
 * So `size` is measured in bytes, the way COST describes, and covers both.
 */
export const RICH_LIMITS = { size: 32_768, blocks: 500, columns: 20 };

/** Bytes things take besides their text: measured with the live API, rounded up. */
const COST = { block: 4, format: 8, link: 16, label: 16, row: 4, cell: 4 };
export type RichLimits = typeof RICH_LIMITS;

/** Telegram refuses lists and quotes nested deeper than this; further markers are shown as text. */
const MAX_DEPTH = 16;

type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "br" }
  | { t: "strong" | "em" | "strike"; c: Inline[] }
  | { t: "link"; url: string; c: Inline[] };

type Align = "left" | "center" | "right" | null;
interface ListItem { task: boolean | null; blocks: Block[] }
type Block =
  | { t: "para"; c: Inline[] }
  | { t: "heading"; level: number; c: Inline[] }
  | { t: "code"; lang: string; text: string }
  | { t: "table"; align: Align[]; header: Inline[][]; rows: Inline[][][]; source: string }
  | { t: "list"; ordered: boolean; start: number; delim: string; items: ListItem[] }
  | { t: "quote"; blocks: Block[] }
  | { t: "hr" }
  /** A link reference definition; dropped when something refers to it, shown as text otherwise. */
  | { t: "def"; label: string; c: Inline[] };

interface Refs { defs: Map<string, string>; used: Set<string> }

// --- Inline parsing ---

const PUNCT = /[\p{P}\p{S}]/u;
const ASCII_PUNCT = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;

interface InlineOptions { refs: Refs; inLink?: boolean; inCell?: boolean }
type Delim = { t: "delim"; ch: string; n: number; size: number; open: boolean; close: boolean };

/**
 * Whether a run of `*`, `_` or `~` can open / close emphasis: CommonMark's flanking rules, minus
 * the places where the characters belong to a path, glob, call or product.
 */
function flanking(ch: string, n: number, before: string, after: string, afterNext: string): { open: boolean; close: boolean } {
  const space = (c: string) => c === "" || /\s/.test(c);
  const left = !space(after) && (!PUNCT.test(after) || space(before) || PUNCT.test(before));
  const right = !space(before) && (!PUNCT.test(before) || space(after) || PUNCT.test(after));
  let open = left;
  let close = right;
  if (ch === "_") {
    open = left && (!right || PUNCT.test(before));
    close = right && (!left || PUNCT.test(after));
    if (/[/\\.]/.test(before)) open = false; // pkg/__init__.py, obj.__dict__
    if (/[/\\([=]/.test(after) || (after === "." && WORD.test(afterNext))) close = false; // __init__.py, __init__(self)
  } else if (ch === "*") {
    if (before === "/") open = false; // src/*.ts, src/**/x
    if (after === "/") close = false;
    if (n === 1) {
      if (after === "." && WORD.test(afterNext)) open = close = false; // *.ts
      if (/\d/.test(before) && /\d/.test(after)) open = close = false; // 2*3*4
      if (before === "(" && after === ")") open = close = false; // count(*)
    }
  } else if (n !== 2) {
    open = close = false; // only ~~ strikes
  }
  return { open, close };
}

/** Index of the matching `]` for every `[`, ignoring escaped brackets and code spans. */
function matchBrackets(src: string): Map<number, number> {
  const pairs = new Map<number, number>();
  const stack: number[] = [];
  const codeEnd = codeSpanFinder(src);
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") i++;
    else if (ch === "`") i = (codeEnd(i)?.end ?? i + runLength(src, i)) - 1;
    else if (ch === "[") stack.push(i);
    else if (ch === "]" && stack.length > 0) pairs.set(stack.pop()!, i);
  }
  return pairs;
}

function runLength(src: string, at: number): number {
  let end = at + 1;
  while (src[end] === src[at]) end++;
  return end - at;
}

/** Finds the code span opened by the backtick run at an index. Calls must go left to right. */
function codeSpanFinder(src: string): (at: number) => { text: string; end: number } | null {
  const hopeless = new Set<number>(); // run lengths with no closer further on
  return (at) => {
    const n = runLength(src, at);
    if (hopeless.has(n)) return null;
    for (let i = src.indexOf("`", at + n); i !== -1; i = src.indexOf("`", i)) {
      const m = runLength(src, i);
      if (m === n) return { text: src.slice(at + n, i), end: i + n };
      i += m;
    }
    hopeless.add(n);
    return null;
  };
}

/** `(target "title")` starting at an index. */
function linkTarget(src: string, at: number): { url: string; end: number } | null {
  if (src[at] !== "(") return null;
  let i = at + 1;
  while (/\s/.test(src[i] ?? "")) i++;
  let url = "";
  if (src[i] === "<") {
    const close = src.indexOf(">", i);
    if (close === -1 || src.slice(i, close).includes("\n")) return null;
    url = src.slice(i + 1, close);
    i = close + 1;
  } else {
    let depth = 0;
    for (; i < src.length && !/\s/.test(src[i]); i++) {
      if (src[i] === "\\" && ASCII_PUNCT.test(src[i + 1] ?? "")) { url += src[++i]; continue; }
      if (src[i] === "(") depth++;
      else if (src[i] === ")" && depth-- === 0) break;
      url += src[i];
    }
  }
  const rest = /^\s*(?:\s(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^)\\]|\\.)*\))\s*)?\)/.exec(src.slice(i, i + 2000));
  return rest ? { url, end: i + rest[0].length } : null;
}

/** Telegram silently drops links it cannot open, e.g. relative paths and single-label hosts. */
function isTelegramLink(url: string): boolean {
  if (/^(?:mailto:[^\s@]+@[^\s@]+|tel:\+?[\d\s()-]+|tg:\/\/\S+)$/i.test(url)) return true;
  const host = /^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)(?::\d+)?(?:[/?#]|$)/i.exec(url)?.[1];
  return host !== undefined && /[^.]\.[^.]/.test(host);
}

function plainText(nodes: Inline[]): string {
  return nodes.map((n) => (n.t === "br" ? "\n" : "v" in n ? n.v : plainText(n.c))).join("");
}

/** A link, or its text with the target beside it when Telegram would drop the target. */
function makeLink(url: string, children: Inline[]): Inline[] {
  const c: Inline[] = plainText(children).trim() ? children : [{ t: "text", v: url }];
  if (isTelegramLink(url)) return [{ t: "link", url, c }];
  if (!url || plainText(c) === url) return c;
  return [...c, { t: "text", v: ` (${url})` }];
}

const refKey = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();

function parseInline(src: string, opts: InlineOptions): Inline[] {
  const out: Array<Inline | Delim> = [];
  const openers: Record<string, number> = {};
  const brackets = matchBrackets(src);
  const codeEnd = codeSpanFinder(src);
  let text = "";
  const flush = () => { if (text) { out.push({ t: "text", v: text }); text = ""; } };
  const settle = (items: Array<Inline | Delim>): Inline[] =>
    items.map((x) => {
      if (x.t !== "delim") return x;
      if (x.open) openers[x.ch]--;
      return { t: "text", v: x.ch.repeat(x.n) };
    });

  for (let i = 0; i < src.length; ) {
    const ch = src[i];

    if (ch === "\\" && i + 1 < src.length && (src[i + 1] === "\n" || ASCII_PUNCT.test(src[i + 1]))) {
      if (src[i + 1] === "\n") { i++; continue; } // the newline is a line break either way
      text += src[i + 1];
      i += 2;
      continue;
    }

    if (ch === "\n") {
      text = text.replace(/[ \t]+$/, "");
      flush();
      out.push({ t: "br" });
      i++;
      while (src[i] === " " || src[i] === "\t") i++;
      continue;
    }

    if (ch === "`") {
      const span = codeEnd(i);
      if (!span) { const n = runLength(src, i); text += src.slice(i, i + n); i += n; continue; }
      let v = span.text.replace(/\n/g, " ");
      if (v.startsWith(" ") && v.endsWith(" ") && v.trim()) v = v.slice(1, -1);
      flush();
      out.push({ t: "code", v });
      i = span.end;
      continue;
    }

    if (ch === "<") {
      const rest = src.slice(i, i + 2100);
      const br = opts.inCell ? /^<br\s*\/?>/i.exec(rest) : null;
      if (br) { flush(); out.push({ t: "br" }); i += br[0].length; continue; }
      const auto = opts.inLink ? null : /^<([a-z][a-z0-9+.-]{1,31}:[^\s<>]*)>/i.exec(rest);
      if (auto) { flush(); out.push(...makeLink(auto[1], [])); i += auto[0].length; continue; }
      text += ch; // any other tag is text: agents write <tag> and Map<K, V>, not HTML
      i++;
      continue;
    }

    const image = ch === "!" && src[i + 1] === "[";
    if (ch === "[" || image) {
      const start = image ? i + 1 : i;
      const close = brackets.get(start);
      if (close !== undefined) {
        const label = src.slice(start + 1, close);
        let target = linkTarget(src, close + 1);
        if (!target && !label.startsWith("^")) {
          const full = /^\[([^\][]*)\]/.exec(src.slice(close + 1, close + 1000));
          const key = refKey(full?.[1] || label);
          const url = opts.refs.defs.get(key);
          if (url !== undefined && !(opts.inLink && !image)) {
            opts.refs.used.add(key);
            target = { url, end: close + 1 + (full?.[0].length ?? 0) };
          }
        }
        if (target && (image || !opts.inLink)) {
          const children = parseInline(label, { ...opts, inLink: true });
          flush();
          // An image becomes a link; one that is itself a link's text keeps only its description.
          out.push(...(opts.inLink ? children : makeLink(target.url, children)));
          i = target.end;
          continue;
        }
      }
      text += src.slice(i, start + 1);
      i = start + 1;
      continue;
    }

    if ((ch === "h" || ch === "H") && !WORD.test(src[i - 1] ?? "")) {
      const m = /^https?:\/\/[^\s<\]`]+/i.exec(src.slice(i, i + 4000));
      if (m) {
        let url = m[0];
        for (;;) {
          const trimmed = url.replace(/[?!.,:;*_~'"]+$/, "");
          const unbalanced = trimmed.endsWith(")") && trimmed.split(")").length > trimmed.split("(").length;
          const next = unbalanced ? trimmed.slice(0, -1) : trimmed;
          if (next === url) break;
          url = next;
        }
        text += url; // Telegram makes the link itself
        i += url.length;
        continue;
      }
    }

    if (ch === "*" || ch === "_" || ch === "~") {
      const n = runLength(src, i);
      const before = /[\s\S]$/u.exec(src.slice(Math.max(0, i - 2), i))?.[0] ?? "";
      const [after = "", afterNext = ""] = [...src.slice(i + n, i + n + 4)];
      const { open, close } = flanking(ch, n, before, after, afterNext);
      i += n;
      if (!open && !close) { text += ch.repeat(n); continue; }
      flush();
      let left = n;
      while (close && left > 0 && (openers[ch] ?? 0) > 0) {
        let k = out.length - 1;
        for (; k >= 0; k--) {
          const o = out[k];
          if (o.t !== "delim" || o.ch !== ch || !o.open) continue;
          // CommonMark's "multiple of 3" rule.
          if ((o.close || open) && (o.size + n) % 3 === 0 && !(o.size % 3 === 0 && n % 3 === 0)) continue;
          break;
        }
        if (k < 0) break;
        const opener = out[k] as Delim;
        const use = left >= 2 && opener.n >= 2 ? 2 : 1;
        const c = settle(out.splice(k + 1));
        opener.n -= use;
        left -= use;
        if (opener.n === 0) { out.pop(); openers[ch]--; }
        out.push({ t: ch === "~" ? "strike" : use === 2 ? "strong" : "em", c });
      }
      if (left > 0) {
        if (open) {
          out.push({ t: "delim", ch, n: left, size: n, open, close });
          openers[ch] = (openers[ch] ?? 0) + 1;
        } else text += ch.repeat(left);
      }
      continue;
    }

    text += ch;
    i++;
  }
  flush();
  return mergeText(settle(out));
}

function mergeText(nodes: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (n.t === "text" && last?.t === "text") out[out.length - 1] = { t: "text", v: last.v + n.v };
    else out.push("c" in n ? { ...n, c: mergeText(n.c) } : n);
  }
  return out;
}

// --- Block parsing ---

const FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const QUOTE_RE = /^ {0,3}>/;
const ITEM_RE = /^( {0,3})([-+*]|\d{1,9}[.)])(?:([ \t]+)(\S.*)|[ \t]*)$/;
const DELIMITER_ROW_RE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const DEF_RE = /^ {0,3}\[([^\][^][^\][]*)\]:[ \t]*(?:<([^<>\s]+)>|([^\s<]\S*))(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;

const isBlank = (line: string) => line.trim() === "";

/** Tabs in the indentation as spaces, tab stops every 4 columns. */
function detab(line: string): string {
  if (!/^ *\t/.test(line)) return line;
  let col = 0;
  let i = 0;
  for (; line[i] === " " || line[i] === "\t"; i++) col += line[i] === "\t" ? 4 - (col % 4) : 1;
  return " ".repeat(col) + line.slice(i);
}

function indentOf(line: string): number {
  return /^ */.exec(detab(line))![0].length;
}

/** The line without its first `cols` columns of indentation; the rest is untouched. */
function outdent(line: string, cols: number): string {
  if (cols === 0 || !/^[ \t]/.test(line)) return line;
  const plain = /^ */.exec(line)![0].length;
  if (plain >= cols) return line.slice(cols);
  const flat = detab(line);
  return flat.slice(Math.min(cols, indentOf(line)));
}

function fenceStart(line: string): { indent: number; mark: string; info: string } | null {
  const m = FENCE_RE.exec(detab(line));
  if (!m || (m[2][0] === "`" && m[3].includes("`"))) return null;
  return { indent: m[1].length, mark: m[2], info: m[3].trim() };
}

function isFenceEnd(line: string, mark: string): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return m !== null && m[1][0] === mark[0] && m[1].length >= mark.length;
}

/** Stands in for an escaped pipe while a row is split. */
const PIPE = "\uE000";

/** Cell sources of a table row. GitHub splits at every unescaped pipe, even inside code. */
function splitRow(line: string, keepCode = false): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  const cells: string[] = [];
  const codeEnd = codeSpanFinder(row);
  let cell = "";
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "\\" && row[i + 1] === "|") { cell += PIPE; i++; }
    else if (row[i] === "\\" && i + 1 < row.length) { cell += row[i] + row[i + 1]; i++; }
    else if (keepCode && row[i] === "`") {
      const end = codeEnd(i)?.end ?? i + runLength(row, i);
      cell += row.slice(i, end).replace(/\\\|/g, PIPE);
      i = end - 1;
    } else if (row[i] === "|") { cells.push(cell); cell = ""; }
    else cell += row[i];
  }
  if (cell.trim() || !row.endsWith("|")) cells.push(cell);
  return cells.map((c) => c.trim().replaceAll(PIPE, "|"));
}

/** The row's cells, reading pipes inside code as text when only that gives the expected count. */
function rowCells(line: string, count: number): string[] {
  const cells = splitRow(line);
  if (cells.length <= count) return cells;
  const lenient = splitRow(line, true);
  if (lenient.length === count) return lenient;
  // GitHub drops surplus cells; keep their text in the last column.
  return [...cells.slice(0, count - 1), cells.slice(count - 1).filter(Boolean).join(" | ")];
}

function tableAt(lines: string[], i: number): { header: string[]; align: Align[] } | null {
  const next = lines[i + 1];
  if (next === undefined || !lines[i].includes("|") || !next.includes("-")) return null;
  if (!next.includes("|") || !DELIMITER_ROW_RE.test(next) || indentOf(lines[i]) > 3) return null;
  const align = splitRow(next).map((c): Align =>
    c.startsWith(":") ? (c.endsWith(":") ? "center" : "left") : c.endsWith(":") ? "right" : null);
  let header = splitRow(lines[i]);
  if (header.length !== align.length) header = splitRow(lines[i], true);
  return header.length === align.length ? { header, align } : null;
}

function startsBlock(lines: string[], i: number, inParagraph: boolean): boolean {
  const line = detab(lines[i]);
  if (fenceStart(line) || HR_RE.test(line) || HEADING_RE.test(line) || QUOTE_RE.test(line)) return true;
  const item = ITEM_RE.exec(line);
  // Inside a paragraph only a non-empty item starts a list, and a numbered one only from 1.
  if (item && (!inParagraph || (item[4] !== undefined && (!/\d/.test(item[2]) || parseInt(item[2], 10) === 1)))) return true;
  return tableAt(lines, i) !== null;
}

/** Follows open code fences through a container's lines, where text cannot continue lazily. */
class FenceTracker {
  private mark: string | null = null;
  see(line: string): void {
    if (this.mark) { if (isFenceEnd(line, this.mark)) this.mark = null; return; }
    this.mark = fenceStart(line)?.mark ?? null;
  }
  /** For a line still carrying its list markers, quote marks and indentation. */
  seeNested(line: string): void {
    this.see(line.replace(this.mark ? /^[\s>]+/ : /^[\s>]*(?:(?:[-+*]|\d{1,9}[.)])\s+)*/, ""));
  }
  get open(): boolean { return this.mark !== null; }
}

/** An unindented line right after a container's paragraph text still belongs to that paragraph. */
function continuesLazily(lines: string[], i: number, prev: string, fence: FenceTracker): boolean {
  if (fence.open || isBlank(prev) || isBlank(lines[i])) return false;
  const p = detab(prev);
  if (isFenceEnd(p, "```") || isFenceEnd(p, "~~~") || HR_RE.test(p) || HEADING_RE.test(p) || p.trim().startsWith("|")) return false;
  return !startsBlock(lines, i, false);
}

function parseBlocks(lines: string[], refs: Refs, depth = 0): Block[] {
  const blocks: Block[] = [];
  const inline = (src: string, inCell = false) => parseInline(src, { refs, inCell });
  let i = 0;
  while (i < lines.length) {
    if (isBlank(lines[i])) { i++; continue; }
    const line = detab(lines[i]);

    const fence = fenceStart(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !isFenceEnd(lines[i], fence.mark); i++) body.push(outdent(lines[i], fence.indent));
      i++;
      blocks.push({ t: "code", lang: fence.info.split(/\s+/)[0], text: body.join("\n") });
      continue;
    }

    if (indentOf(line) >= 4) {
      const body: string[] = [];
      for (; i < lines.length && (isBlank(lines[i]) || indentOf(lines[i]) >= 4); i++) body.push(outdent(lines[i], 4));
      while (isBlank(body[body.length - 1])) body.pop();
      blocks.push({ t: "code", lang: "", text: body.join("\n") });
      continue;
    }

    if (HR_RE.test(line)) { blocks.push({ t: "hr" }); i++; continue; }

    const heading = HEADING_RE.exec(line);
    if (heading && heading[2]) {
      blocks.push({ t: "heading", level: heading[1].length, c: inline(heading[2]) });
      i++;
      continue;
    }

    if (QUOTE_RE.test(line) && depth < MAX_DEPTH) {
      const body: string[] = [];
      const open = new FenceTracker();
      for (; i < lines.length; i++) {
        const l = detab(lines[i]);
        const quoted = QUOTE_RE.test(l);
        if (!quoted && !continuesLazily(lines, i, body[body.length - 1], open)) break;
        body.push(quoted ? l.replace(/^ {0,3}> ?/, "") : lines[i]);
        open.see(body[body.length - 1]);
      }
      blocks.push({ t: "quote", blocks: parseBlocks(body, refs, depth + 1) });
      continue;
    }

    const first = ITEM_RE.exec(line);
    if (first && depth < MAX_DEPTH) {
      const kind = first[2].slice(-1);
      const ordered = /\d/.test(first[2]);
      const items: ListItem[] = [];
      while (i < lines.length) {
        const l = detab(lines[i]);
        const m = HR_RE.test(l) ? null : ITEM_RE.exec(l);
        if (!m || m[2].slice(-1) !== kind || /\d/.test(m[2]) !== ordered) break;
        // Markdown numbers have at most nine digits; count on in a new list.
        if (ordered && parseInt(first[2], 10) + items.length > 999_999_999) break;
        // One to four spaces after the marker set the content's column; more are indented code.
        const gap = m[4] === undefined ? 1 : detab(m[3]).length <= 4 ? detab(m[3]).length : 1;
        const width = m[1].length + m[2].length + gap;
        let head = m[4] === undefined ? "" : detab(m[3]).slice(gap) + m[4];
        let task: boolean | null = null;
        const box = /^\[([ xX])\][ \t]+(?=\S)/.exec(head);
        if (box) { task = box[1] !== " "; head = head.slice(box[0].length); }
        const body = [head];
        const open = new FenceTracker();
        open.see(head);
        let end = ++i;
        for (; i < lines.length; i++) {
          if (isBlank(lines[i])) { body.push(outdent(lines[i], width)); continue; }
          if (indentOf(lines[i]) < width && !continuesLazily(lines, i, body[body.length - 1], open)) break;
          body.push(outdent(lines[i], width));
          open.see(body[body.length - 1]);
          end = i + 1;
        }
        body.length -= i - end; // blank lines after the item are not part of it
        while (i < lines.length && isBlank(lines[i])) i++;
        items.push({ task, blocks: parseBlocks(body, refs, depth + 1) });
      }
      blocks.push({ t: "list", ordered, start: ordered ? parseInt(first[2], 10) : 1, delim: ordered ? kind : "-", items });
      continue;
    }

    const table = tableAt(lines, i);
    if (table) {
      const from = i;
      const count = table.header.length;
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && !isBlank(lines[i]); i++) {
        if (startsBlock(lines, i, true)) break;
        rows.push(rowCells(lines[i], count).map((c) => inline(c, true)));
      }
      blocks.push({
        t: "table", align: table.align, header: table.header.map((c) => inline(c, true)), rows,
        source: lines.slice(from, i).join("\n"),
      });
      continue;
    }

    const def = DEF_RE.exec(line);
    if (def) {
      blocks.push({ t: "def", label: refKey(def[1]), c: [{ t: "text", v: line.trim() }] });
      i++;
      continue;
    }

    const para = [lines[i].trim()];
    let level = 0;
    for (i++; i < lines.length && !isBlank(lines[i]); i++) {
      const underline = /^ {0,3}(=+|-+)[ \t]*$/.exec(lines[i]);
      if (underline) { level = underline[1][0] === "=" ? 1 : 2; i++; break; }
      if (startsBlock(lines, i, true)) break;
      para.push(lines[i].trim());
    }
    const c = inline(para.join("\n"));
    blocks.push(level ? { t: "heading", level, c } : { t: "para", c });
  }
  return blocks;
}

function collectDefs(lines: string[]): Refs {
  const defs = new Map<string, string>();
  const fence = new FenceTracker();
  for (const line of lines) {
    fence.seeNested(line);
    const m = fence.open ? null : DEF_RE.exec(line);
    if (m && !defs.has(refKey(m[1]))) defs.set(refKey(m[1]), m[2] ?? m[3]);
  }
  return { defs, used: new Set() };
}

function settleDefs(blocks: Block[], used: Set<string>): Block[] {
  return blocks.flatMap((b): Block[] => {
    if (b.t === "def") return used.has(b.label) ? [] : [{ t: "para", c: b.c }];
    if (b.t === "quote") return [{ ...b, blocks: settleDefs(b.blocks, used) }];
    if (b.t === "list") return [{ ...b, items: b.items.map((it) => ({ ...it, blocks: settleDefs(it.blocks, used) })) }];
    // Too wide for a Telegram table: show it as the agent typed it.
    if (b.t === "table" && b.align.length > RICH_LIMITS.columns) return [{ t: "code", lang: "", text: b.source }];
    return [b];
  });
}

function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const refs = collectDefs(lines);
  return settleDefs(parseBlocks(lines, refs), refs.used);
}

// --- Rendering ---

type Mode = "telegram" | "github";

/** Prose as Telegram will show it unchanged. Backslashes work on punctuation, but not on < and &. */
export function escapeRichText(text: string): string {
  return text.replace(/[\\`*_~|$[\]=<>&]/g, (ch, at: number) => {
    if (ch === "<") return "&lt;";
    if (ch === ">") return "&gt;";
    if (ch === "&") return "&amp;";
    if (ch === "=" && text[at - 1] !== "=" && text[at + 1] !== "=") return ch;
    return `\\${ch}`;
  });
}

function codeSpan(v: string, inCell: boolean, mode: Mode): string {
  if (mode === "telegram" && ((inCell && v.includes("|")) || /^\s|\s$|\s\s/.test(v))) {
    // Backticks cannot carry a pipe in a table, and Telegram collapses repeated spaces in them.
    // In a <code> tag every character can be a numeric entity; control character 31 arrives as a
    // plain space, after the point where spaces are collapsed.
    return `<code>${v.replace(/[^\p{L}\p{N}]/gu, (c) => `&#${/\s/.test(c) ? 31 : c.codePointAt(0)};`)}</code>`;
  }
  const ticks = "`".repeat(longestRun(v) + 1);
  const pad = /^`|`$/.test(v) ? " " : "";
  return ticks + pad + v + pad + ticks;
}

function longestRun(text: string): number {
  return Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
}

const TAGS = { strong: ["b", "**"], em: ["i", "_"], strike: ["s", "~~"] } as const;

function renderInline(nodes: Inline[], mode: Mode, place: "line" | "cell" | "heading"): string {
  const inCell = place === "cell";
  return nodes.map((n): string => {
    switch (n.t) {
      case "text": return mode === "github" ? n.v : escapeRichText(n.v);
      case "code": return codeSpan(n.v, inCell, mode);
      case "br":
        if (inCell) return "<br>";
        return place === "heading" ? " " : mode === "github" ? "\n" : "\\\n";
      case "link": {
        const c = renderInline(n.c, mode, place);
        if (mode === "github") return `[${c}](${n.url})`;
        // Telegram looks for emphasis inside the attribute too, so punctuation goes in as entities.
        const url = n.url.replace(/[\s"<>\\|]/g, (ch) => encodeURIComponent(ch))
          .replace(/[&*_~$=[\]`!()]/g, (ch) => `&#${ch.charCodeAt(0)};`);
        return `<a href="${url}">${c}</a>`;
      }
      default: {
        // Tags rather than **: Telegram's idea of where emphasis starts and ends is not GitHub's.
        const [tag, mark] = TAGS[n.t];
        const c = renderInline(n.c, mode, place);
        return mode === "github" ? mark + c + mark : `<${tag}>${c}</${tag}>`;
      }
    }
  }).join("");
}

/** Keeps text at the start of a line from becoming a heading, list, quote or underline. */
function guardLineStarts(text: string): string {
  return text
    .replace(/^([#+=-])/gm, "\\$1")
    .replace(/^(\d{1,9})([.)])(?=\s|$)/gm, "$1\\$2");
}

function indentLines(text: string, prefix: string): string {
  return text.replace(/\n(?=[^\n])/g, `\n${prefix}`);
}

function renderBlock(b: Block, mode: Mode, bullet: string): string {
  switch (b.t) {
    case "para":
    case "def": {
      const s = renderInline(b.c, mode, "line");
      return mode === "github" ? s : guardLineStarts(s);
    }
    case "heading": {
      const s = renderInline(b.c, mode, "heading");
      return `${"#".repeat(b.level)} ${mode === "github" ? s : s.replace(/#(?=#*$)/g, "\\#")}`;
    }
    case "code": {
      const fence = "`".repeat(Math.max(3, longestRun(b.text) + 1));
      // A ```math fence becomes a formula instead of code.
      const lang = b.lang.replace(/`/g, "");
      const shown = mode === "telegram" && lang.toLowerCase() === "math" ? "latex" : lang;
      return `${fence}${shown}\n${b.text}\n${fence}`;
    }
    case "hr": return "***";
    case "table": {
      const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
      const cells = (r: Inline[][]) => b.align.map((_, k) => {
        const s = renderInline(r[k] ?? [], mode, "cell");
        return mode === "github" ? s.replace(/\|/g, "\\|") : s;
      });
      const rule = b.align.map((a) => (a === "center" ? ":---:" : a === "left" ? ":---" : a === "right" ? "---:" : "---"));
      return [row(cells(b.header)), row(rule), ...b.rows.map((r) => row(cells(r)))].join("\n");
    }
    case "quote":
      return renderBlocks(b.blocks, mode).split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
    case "list":
      return b.items.map((item, k) => {
        const marker = b.ordered ? `${b.start + k}${b.delim} ` : `${bullet} `;
        const box = item.task === null ? "" : item.task ? "[x] " : "[ ] ";
        return (marker + box + indentLines(renderBlocks(item.blocks, mode), " ".repeat(marker.length))).trimEnd();
      }).join("\n");
  }
}

function renderBlocks(blocks: Block[], mode: Mode): string {
  let bullet = "-";
  return blocks.map((b, i) => {
    const prev = blocks[i - 1];
    // Two neighbouring lists stay two lists only with different markers.
    bullet = b.t === "list" && prev?.t === "list" && bullet === "-" ? "+" : "-";
    return renderBlock(b, mode, bullet);
  }).join("\n\n");
}

// --- Measuring and splitting ---

interface Size { size: number; blocks: number }

function charSize(ch: string): number {
  const code = ch.codePointAt(0)!;
  if (ch === "\n") return 2;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}
const textSize = (s: string) => { let n = 0; for (const ch of s) n += charSize(ch); return n; };

/** What a node takes besides its content. */
const ownSize = (n: Inline) => (n.t === "link" ? COST.link + textSize(n.url) : n.t === "text" || n.t === "br" ? 0 : COST.format);

function inlineSize(nodes: Inline[]): number {
  return nodes.reduce((n, x) => n + ownSize(x) + (x.t === "br" ? 2 : "v" in x ? textSize(x.v) : inlineSize(x.c)), 0);
}

function sizeOf(b: Block): Size {
  switch (b.t) {
    case "hr": return { size: COST.block, blocks: 1 };
    case "code": return { size: COST.block + textSize(b.text), blocks: 1 };
    case "table": return { size: [b.header, ...b.rows].reduce((n, r) => n + rowSize(r), COST.block), blocks: 2 + b.rows.length };
    case "quote": return containerSize(b.blocks, COST.block);
    case "list": return b.items.reduce((s, it) => add(s, itemSize(it)), { size: COST.block, blocks: 1 });
    default: return { size: COST.block + inlineSize(b.c), blocks: 1 };
  }
}
const add = (a: Size, b: Size): Size => ({ size: a.size + b.size, blocks: a.blocks + b.blocks });
const sizeOfAll = (blocks: Block[]) => blocks.reduce((s, b) => add(s, sizeOf(b)), { size: 0, blocks: 0 });
const rowSize = (row: Inline[][]) => row.reduce((n, c) => n + inlineSize(c) + COST.cell, COST.row);
/** A list item or quote is a block and so is everything in it, except a paragraph that is all it holds. */
function containerSize(blocks: Block[], own: number): Size {
  const s = sizeOfAll(blocks);
  return { size: s.size + own, blocks: blocks.length === 1 && blocks[0].t === "para" ? 1 : s.blocks + 1 };
}
const itemSize = (it: ListItem) => containerSize(it.blocks, COST.label);
const fits = (s: Size, max: Size) => s.size <= max.size && s.blocks <= max.blocks;

/** Cuts text into pieces of at most `max` code points (or `weigh` units), at a newline or space where there is one. */
export function cutText(text: string, max: number, first = max, weigh: (ch: string) => number = () => 1): string[] {
  const pieces: string[] = [];
  const chars = [...text];
  let start = 0;
  let room = first;
  while (start < chars.length) {
    let end = start;
    let used = 0;
    let newline = 0;
    let space = 0;
    for (; end < chars.length; end++) {
      const w = weigh(chars[end]);
      if (used + w > room && end > start) break;
      used += w;
      if (used < room / 2) continue;
      if (chars[end] === "\n") newline = end + 1;
      else if (chars[end] === " ") space = end + 1;
    }
    if (end < chars.length) end = newline || space || end;
    pieces.push(chars.slice(start, end).join(""));
    start = end;
    room = max;
  }
  return pieces.length > 0 ? pieces : [""];
}

/** Cuts formatted text; formatting that spans a cut continues on both sides. */
function cutInline(nodes: Inline[], max: number): Inline[][] {
  const pieces: Inline[][] = [[]];
  let used = 0;
  const next = () => { pieces.push([]); used = 0; };
  const put = (n: Inline) => { pieces[pieces.length - 1].push(n); used += inlineSize([n]); };
  for (const n of nodes) {
    const size = inlineSize([n]);
    if (used + size <= max) { put(n); continue; }
    if (n.t === "br") { next(); continue; }
    const own = ownSize(n);
    if ("v" in n) {
      if (n.t === "code" && used > 0) next();
      cutText(n.v, max - own, Math.max(1, max - own - used), charSize).forEach((v, k) => {
        if (k > 0) next();
        put({ t: n.t, v });
      });
      continue;
    }
    if (used > 0) next();
    // A target that alone fills most of a message is written out as text.
    const parts = n.t === "link" && own >= max / 2
      ? cutInline([...n.c, { t: "text", v: ` (${n.url})` }], max)
      : cutInline(n.c, max - own).map((c): Inline[] => [{ ...n, c }]);
    parts.forEach((p, k) => {
      if (k > 0) next();
      p.forEach(put);
    });
  }
  return pieces.filter((p) => p.length > 0);
}

/** Groups consecutive things so that each group fits; one that never fits is a group of its own. */
function group<T>(items: T[], measure: (x: T) => Size, max: Size): T[][] {
  const groups: T[][] = [];
  let total: Size = { size: 0, blocks: 0 };
  for (const x of items) {
    const s = measure(x);
    if (groups.length > 0 && fits(add(total, s), max)) { groups[groups.length - 1].push(x); total = add(total, s); }
    else { groups.push([x]); total = s; }
  }
  return groups;
}

/** Breaks a block that is over the limit by itself into blocks that are not. */
function breakBlock(b: Block, max: Size): Block[] {
  switch (b.t) {
    case "hr": return [b];
    case "para":
    case "def":
    case "heading":
      return cutInline(b.c, max.size - COST.block).map((c) => ({ ...b, c }));
    case "code": {
      const line = (l: string) => ({ size: textSize(l) + 2, blocks: 0 });
      const room = { size: max.size - COST.block, blocks: max.blocks };
      const whole: string[] = [];
      const texts: string[] = [];
      const flush = () => { for (const g of group(whole.splice(0), line, room)) texts.push(g.join("\n")); };
      for (const l of b.text.split("\n")) {
        if (line(l).size <= room.size) { whole.push(l); continue; }
        flush();
        texts.push(...cutText(l, room.size, room.size, charSize));
      }
      flush();
      return texts.map((text) => ({ ...b, text }));
    }
    case "table": {
      const room: Size = { size: max.size - COST.block - rowSize(b.header), blocks: max.blocks - 2 };
      // A header that leaves little room for rows cannot be repeated.
      if (room.size < max.size / 2 || room.blocks < 1) return breakBlock({ t: "code", lang: "", text: b.source }, max);
      const perCell = Math.floor((room.size - COST.row) / b.align.length) - COST.cell;
      const rows = b.rows.flatMap((r) => {
        if (rowSize(r) <= room.size) return [r];
        const cut = r.map((c) => cutInline(c, perCell));
        return Array.from({ length: Math.max(...cut.map((c) => c.length)) }, (_, k) => cut.map((c) => c[k] ?? []));
      });
      return group(rows, (r) => ({ size: rowSize(r), blocks: 1 }), room).map((g) => ({ ...b, rows: g }));
    }
    case "quote":
      return splitBlocks(b.blocks, { size: max.size - COST.block, blocks: max.blocks - 1 }).map((blocks) => ({ ...b, blocks }));
    case "list": {
      const room: Size = { size: max.size - COST.block, blocks: max.blocks - 1 };
      const out: Block[] = [];
      let at = b.start;
      for (const g of group(b.items, itemSize, room)) {
        const start = at;
        at += g.length;
        if (fits(itemSize(g[0]), room)) { out.push({ ...b, start, items: g }); continue; }
        // One item over the limit: the rest of its content follows without a marker of its own.
        const parts = splitBlocks(g[0].blocks, { size: room.size - COST.label, blocks: room.blocks - 1 });
        out.push({ ...b, start, items: [{ ...g[0], blocks: parts[0] }] });
        for (const p of parts.slice(1)) out.push(...p);
      }
      return out;
    }
  }
}

function splitBlocks(blocks: Block[], max: Size): Block[][] {
  const pieces = blocks.flatMap((b) => (fits(sizeOf(b), max) ? [b] : breakBlock(b, max)));
  return group(pieces, sizeOf, max);
}

export interface RichChunk {
  /** For `rich_message.markdown`. */
  markdown: string;
  /** The same content as ordinary Markdown, for the HTML fallback. */
  source: string;
}

/** The messages a reply is sent as. Empty when there is nothing to send. */
export function toRichChunks(text: string, limits: RichLimits = RICH_LIMITS): RichChunk[] {
  const chunks = splitBlocks(parseMarkdown(text), limits);
  return chunks.map((blocks) => ({
    markdown: renderBlocks(blocks, "telegram"),
    source: chunks.length === 1 ? text : renderBlocks(blocks, "github"),
  }));
}

// --- Directive cleanup ---

/** Tidies the whitespace that removed [directives] leave behind, without touching fenced code. */
export function tidyAroundDirectives(text: string): string {
  const parts: Array<{ code: boolean; lines: string[] }> = [{ code: false, lines: [] }];
  const fence = new FenceTracker();
  for (const line of text.split("\n")) {
    const wasOpen = fence.open;
    fence.seeNested(line);
    const code = wasOpen && fence.open; // the fence lines themselves count as prose
    if (parts[parts.length - 1].code !== code) parts.push({ code, lines: [] });
    parts[parts.length - 1].lines.push(line);
  }
  return parts
    .map((p) => (p.code ? p.lines.join("\n") : p.lines.join("\n").replace(/[ \t]+(?=\n)/g, "").replace(/\n{3,}/g, "\n\n")))
    .join("\n")
    .trim();
}

// --- HTML fallback ---

/**
 * Splits Telegram HTML into messages of at most `max` characters without cutting a tag or an
 * entity. Tags open at a cut are closed and opened again.
 */
export function splitTelegramHtml(html: string, max: number): string[] {
  const tokens: string[] = [];
  const longLinks: Array<string | null> = [];
  for (const [tok] of html.matchAll(/<\/?[a-z][^>]*>|&(?:[a-z]+|#\d+);|[\s\S]/giu)) {
    if (/^<a\s/i.test(tok)) {
      const long = tok.length > max / 4;
      longLinks.push(long ? tok.slice(tok.indexOf('"') + 1, tok.lastIndexOf('"')) : null);
      if (long) continue;
    } else if (/^<\/a>/i.test(tok)) {
      const url = longLinks.pop();
      // The target alone would crowd out the text: write it out instead.
      if (url) { tokens.push(...(` (${url})`.match(/&(?:[a-z]+|#\d+);|[\s\S]/giu) ?? [])); continue; }
    }
    tokens.push(tok);
  }

  const pieces: string[] = [];
  const closers = (stack: string[]) => [...stack].reverse().map((t) => `</${/^<([a-z]+)/i.exec(t)![1]}>`).join("");
  let stack: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    let cur = stack.join("");
    let best: { i: number; cur: string; stack: string[] } | null = null;
    const start = i;
    for (; i < tokens.length; i++) {
      const tok = tokens[i];
      const isTag = tok.length > 1 && tok[0] === "<";
      const after = !isTag ? stack : tok[1] === "/" ? stack.slice(0, -1) : [...stack, tok];
      if (cur.length + tok.length + closers(after).length > max && i > start) break;
      cur += tok;
      stack = after;
      if (tok === "\n" && cur.length > max / 2) best = { i: i + 1, cur, stack };
    }
    if (i < tokens.length && best) ({ i, cur, stack } = best);
    pieces.push(cur + closers(stack));
  }
  return pieces.filter((p) => htmlToPlain(p).trim() !== "");
}

/** What a reader sees of Telegram HTML; link targets are written out. */
export function htmlToPlain(html: string): string {
  return html
    .replace(/<a\s+href="([^"]*)">([\s\S]*?)<\/a>/gi, (_m, url: string, text: string) => (text === url ? text : `${text} (${url})`))
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// --- Reading received rich messages ---

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Text of a RichText value: a string, an array, or an object wrapping more of the same. */
function richText(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(richText).join("");
  if (!isObject(v)) return "";
  if (v.type === "mathematical_expression") return String(v.expression ?? "");
  if (v.type === "custom_emoji") return String(v.alternative_text ?? "");
  if (v.type === "button") return isObject(v.button) ? `[${richText(v.button.text)}]` : "";
  return richText(v.text);
}

function blockText(b: unknown): string {
  if (!isObject(b)) return "";
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const caption = () => (isObject(b.caption) && "credit" in b.caption
    ? [richText(b.caption.text), richText(b.caption.credit)].filter(Boolean).join(" - ")
    : richText(b.caption));
  const nested = () => blocksText(list(b.blocks));
  switch (b.type) {
    case "divider": return "---";
    case "mathematical_expression": return String(b.expression ?? "");
    case "list":
      return list(b.items).filter(isObject).map((it) => {
        const box = it.has_checkbox ? (it.is_checked ? "[x] " : "[ ] ") : "";
        return `${it.label ?? "•"} ${box}${blocksText(list(it.blocks), "\n").replace(/\n(?=.)/g, "\n  ")}`;
      }).join("\n");
    case "table":
      return [caption(), ...list(b.cells).map((row) => list(row).map((c) => (isObject(c) ? richText(c.text).replace(/\n/g, " ") : "")).join(" | "))]
        .filter((l, i) => i > 0 || l).join("\n");
    case "blockquote":
    case "expandable_blockquote":
      return [nested(), richText(b.credit)].filter(Boolean).join("\n").replace(/^/gm, "> ");
    case "pullquote": return [richText(b.text), richText(b.credit)].filter(Boolean).join("\n").replace(/^/gm, "> ");
    case "details": return [richText(b.summary), nested()].filter(Boolean).join("\n");
    case "collage":
    case "slideshow": return [nested(), caption()].filter(Boolean).join("\n");
    case "buttons": return list(b.buttons).map((x) => (isObject(x) ? `[${richText(x.text)}]` : "")).join(" ");
    case "photo": case "video": case "animation": case "audio": case "document": case "voice_note": case "map":
      return [`[${String(b.type).replace("_", " ")}]`, caption()].filter(Boolean).join(" ");
    default: return richText(b.text);
  }
}

function blocksText(blocks: unknown[], gap = "\n\n"): string {
  return blocks.map(blockText).filter(Boolean).join(gap);
}

/** Readable text of a received `rich_message`, or undefined when there is none. */
export function richMessageText(rich: unknown): string | undefined {
  if (!isObject(rich) || !Array.isArray(rich.blocks)) return undefined;
  return blocksText(rich.blocks) || undefined;
}

/** The words picked out by a received `quote`, or undefined when it holds none. A quote from a rich
 *  message has them in `rich_texts`: one element per quotable text of the original, some empty. */
export function quoteText(quote: { text?: string; rich_texts?: unknown[] } | undefined): string | undefined {
  if (quote?.text?.trim()) return quote.text;
  return quote?.rich_texts?.map(richText).filter((t) => t.trim()).join("\n") || undefined;
}
