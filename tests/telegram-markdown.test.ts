import { describe, expect, test } from "bun:test";
import {
  htmlToPlain, quoteText, RICH_LIMITS, richMessageText, splitTelegramHtml, tidyAroundDirectives, toRichChunks,
} from "../src/telegramMarkdown";

const md = (text: string) => {
  const chunks = toRichChunks(text);
  expect(chunks.length).toBe(1);
  expect(chunks[0].source).toBe(text);
  return chunks[0].markdown;
};
const split = (text: string, limits: Partial<typeof RICH_LIMITS>) => toRichChunks(text, { ...RICH_LIMITS, ...limits });

describe("text that is not meant as formatting", () => {
  // Each expected string was sent to Telegram and came back reading like the input.
  const literal: [string, string][] = [
    ["$5 and $10, $x^2$", "\\$5 and \\$10, \\$x^2\\$"],
    ["a || b || c, ||s||", "a \\|\\| b \\|\\| c, \\|\\|s\\|\\|"],
    ["x == y, ==m==, a = b", "x \\=\\= y, \\=\\=m\\=\\=, a = b"],
    ["see[^1]", "see\\[^1\\]"],
    ["[^1]: not a note", "\\[^1\\]: not a note"],
    ["a <tag> and <b>x</b> &amp; <!-- c -->", "a &lt;tag&gt; and &lt;b&gt;x&lt;/b&gt; &amp;amp; &lt;!-- c --&gt;"],
    ["Map<K, V>", "Map&lt;K, V&gt;"],
    ["snake_case_names", "snake\\_case\\_names"],
    ["*.ts and *.js", "\\*.ts and \\*.js"],
    ["src/**/a and lib/**/b", "src/\\*\\*/a and lib/\\*\\*/b"],
    ["a/__init__.py __main__.py", "a/\\_\\_init\\_\\_.py \\_\\_main\\_\\_.py"],
    ["2*3*4 count(*) sum(*)", "2\\*3\\*4 count(\\*) sum(\\*)"],
    ["C:\\new\\dir", "C:\\\\new\\\\dir"],
    ["a [x] b", "a \\[x\\] b"],
    ["#tag", "\\#tag"],
    ["~one~ ~ two", "\\~one\\~ \\~ two"],
    ["https://e.com/a_b?x=*1*", "https://e.com/a\\_b?x=\\*1\\*"],
  ];
  for (const [input, want] of literal) test(input, () => expect(md(input)).toBe(want));

  test("single newlines stay line breaks, and a line cannot turn into a block", () => {
    expect(md("a\nb  \nc\\\nd")).toBe("a\\\nb\\\nc\\\nd");
    expect(md("in\n2. x\n#y")).toBe("in\\\n2\\. x\\\n\\#y");
    expect(md("- a\n  b\n\n> c\n> d")).toBe("- a\\\n  b\n\n> c\\\n> d");
  });
});

describe("formatting", () => {
  test("emphasis, also across lines and next to letters", () => {
    expect(md("**a** __b__ *c* _d_ ~~e~~")).toBe("<b>a</b> <b>b</b> <i>c</i> <i>d</i> <s>e</s>");
    expect(md("***x*** **a *b* c** x**y**z")).toBe("<i><b>x</b></i> <b>a <i>b</i> c</b> x<b>y</b>z");
    expect(md("**a\nb**")).toBe("<b>a\\\nb</b>");
    expect(md("**open and * loose_")).toBe("\\*\\*open and \\* loose\\_");
  });

  test("links; targets Telegram drops are written out", () => {
    expect(md("[a](https://e.com/x_y?a=1&copy=2)")).toBe('<a href="https://e.com/x&#95;y?a&#61;1&#38;copy&#61;2">a</a>');
    expect(md("[f.ts](src/f.ts) [l](http://localhost:3/)")).toBe("f.ts (src/f.ts) l (http://localhost:3/)");
    expect(md("[a](https://e.com/(b) \"title\") <https://e.com>")).toBe(
      '<a href="https://e.com/&#40;b&#41;">a</a> <a href="https://e.com">https://e.com</a>');
    expect(md("[t][1], [T]\n\n[1]: https://e.com/1\n[t]: https://e.com/2\n[unused]: https://e.com/3")).toBe(
      '<a href="https://e.com/1">t</a>, <a href="https://e.com/2">T</a>\n\n\\[unused\\]: https://e.com/3');
  });

  test("images become links, so Telegram fetches nothing", () => {
    expect(md("![alt](https://e.com/x.png)")).toBe('<a href="https://e.com/x.png">alt</a>');
    expect(md("![](https://e.com/x.png)")).toBe('<a href="https://e.com/x.png">https://e.com/x.png</a>');
    expect(md("![p](img/x.png)")).toBe("p (img/x.png)");
    expect(md("[![badge](https://i.co/b)](https://e.com)")).toBe('<a href="https://e.com">badge</a>');
  });

  test("code spans keep every character", () => {
    expect(md("`$a || <b> *x* \\n`")).toBe("`$a || <b> *x* \\n`");
    expect(md("``a`b``")).toBe("``a`b``");
    // Telegram collapses repeated spaces between backticks.
    expect(md("`a  b`")).toBe("<code>a&#31;&#31;b</code>");
    expect(md("an `unclosed")).toBe("an \\`unclosed");
  });

  test("headings, rules, quotes, lists", () => {
    expect(md("# A `b` #\ntext\n\n---\n\nsub\n---")).toBe("# A `b`\n\ntext\n\n***\n\n## sub");
    expect(md("### in C#")).toBe("### in C\\#");
    expect(md("> a\n>\n> - b\n\n> c")).toBe("> a\n>\n> - b\n\n> c");
    expect(md("- a\n  - b\n    1. c\n- [x] d\n- [ ] e")).toBe("- a\n\n  - b\n\n    1. c\n- [x] d\n- [ ] e");
    expect(md("3) a\n4) b\n\n   more")).toBe("3) a\n4) b\n\n   more");
    expect(md("- a\n\n* b")).toBe("- a\n\n+ b");
    expect(md("1. a\n   text\n2. b")).toBe("1. a\\\n   text\n2. b");
  });

  test("nesting goes as deep as Telegram allows", () => {
    expect(md("> ".repeat(16) + "x")).toBe("> ".repeat(16) + "x");
    expect(md("> ".repeat(17) + "x")).toBe("> ".repeat(16) + "&gt; x");
  });

  test("tables: right after a paragraph, pipes in code, uneven rows, line breaks", () => {
    expect(md("para\n| a | b |\n|:--|--:|\n| `x \\| y` | **c** |\n| $1 |\nafter")).toBe(
      "para\n\n| a | b |\n| :--- | ---: |\n| <code>x&#31;&#124;&#31;y</code> | <b>c</b> |\n| \\$1 |  |\n\nafter");
    expect(md("| a | `b|c` |\n|---|---|\n| 1<br>2 | <br |")).toBe(
      "| a | <code>b&#124;c</code> |\n| --- | --- |\n| 1<br>2 | &lt;br |");
    expect(md("| a |\n|---|\n| 1 | 2 | 3 |")).toBe("| a |\n| --- |\n| 1 \\| 2 \\| 3 |");
  });

  test("a table wider than Telegram allows is shown as typed", () => {
    const row = (x: string) => "|" + Array(21).fill(x).join("|") + "|";
    const table = [row("a"), row("---"), row("b")].join("\n");
    expect(md(table)).toBe("```\n" + table + "\n```");
  });
});

describe("fenced code", () => {
  test("is untouched, whatever it contains", () => {
    const body = "const a = `x` && $1; // **b** <i>\n\n\n\t tab  \n# no heading\n| a | b |";
    expect(md("```ts\n" + body + "\n```")).toBe("```ts\n" + body + "\n```");
    expect(md("~~~\n```\nx\n```\n~~~")).toBe("````\n```\nx\n```\n````");
  });
  test("an unclosed fence is closed", () => expect(md("a\n```sh\nls *")).toBe("a\n\n```sh\nls *\n```"));
  test("math stays code", () => expect(md("```math\nx^2\n```")).toBe("```latex\nx^2\n```"));
  test("inside a list", () => expect(md("- a\n  ```\n  x\n\n    y\n  ```\n- b")).toBe("- a\n\n  ```\n  x\n\n    y\n  ```\n- b"));
});

describe("splitting", () => {
  const words = (t: string) => t.match(/[a-z0-9]+/gi) ?? [];

  test("exactly at Telegram's limits it stays one message", () => {
    expect(toRichChunks("a".repeat(RICH_LIMITS.size - 4)).length).toBe(1);
    expect(toRichChunks("a".repeat(RICH_LIMITS.size + 1)).length).toBe(2);
    const items = (n: number) => Array.from({ length: n }, (_, i) => `- i${i}`).join("\n");
    expect(toRichChunks(items(499)).length).toBe(1);
    expect(toRichChunks(items(500)).length).toBe(2);
    // Accepted by the live API at the first count, refused at the second.
    for (const [unit, sep, most] of [["- a\n  - b", "\n", 124], ["- a\n\n  b", "\n", 166], ["- # x", "\n", 249], ["> a\n>\n> b", "\n\n", 166], ["p", "\n\n", 500]] as const) {
      expect(toRichChunks(Array(most).fill(unit).join(sep)).length).toBe(1);
      expect(toRichChunks(Array(most + 1).fill(unit).join(sep)).length).toBe(2);
    }
    const rows = (n: number) => "| a |\n|---|\n" + Array.from({ length: n }, () => "| r |").join("\n");
    expect(toRichChunks(rows(498)).length).toBe(1);
    expect(toRichChunks(rows(499)).length).toBe(2);
  });

  test("leaves room for what formatting, bytes, cells and labels cost, or Telegram drops the end", () => {
    // Sent whole, Telegram accepted each of these and returned it without its end.
    const table = "| a | b |\n|---|---|\n" + Array(450).fill(`| ${"a".repeat(36)} | ${"b".repeat(36)} |`).join("\n");
    const list = Array.from({ length: 450 }, (_, i) => `${100_000_000 + i}. [x] ${"a".repeat(72)}`).join("\n");
    const formatted = "**ab** ".repeat(4000);
    const cyrillic = "ж".repeat(20_000);
    for (const text of [table, list, formatted, cyrillic]) expect(toRichChunks(text).length).toBe(2);
    expect(md("999999999. a\n999999999. b")).toBe("999999999. a\n\n999999999. b");
  });

  test("breaks between blocks, keeping tables and code whole where they fit", () => {
    const code = "```\n" + "c".repeat(50) + "\n```";
    const table = "| a | b |\n| --- | --- |\n| 1 | 2 |";
    const chunks = split(["p".repeat(60), code, table, "end"].join("\n\n"), { size: 100 });
    expect(chunks.map((c) => c.markdown)).toEqual(["p".repeat(60), code + "\n\n" + table + "\n\nend"]);
  });

  test("a table over the limit repeats its header", () => {
    const rows = Array.from({ length: 25 }, (_, i) => `| r${i} | v${i} |`);
    const chunks = split(["| k | v |", "|---|:-:|", ...rows].join("\n"), { blocks: 12 });
    expect(chunks.length).toBe(3);
    for (const c of chunks) expect(c.markdown.startsWith("| k | v |\n| --- | :---: |\n| r")).toBe(true);
    expect(chunks.flatMap((c) => c.markdown.split("\n").slice(2))).toEqual(rows);
    expect(chunks[1].source).toBe(chunks[1].markdown);
  });

  test("code over the limit is closed and reopened, with its language", () => {
    const lines = Array.from({ length: 30 }, (_, i) => (i % 7 ? `  line ${i}` : ""));
    const chunks = split("```py\n" + lines.join("\n") + "\n```", { size: 100 });
    expect(chunks.length).toBeGreaterThan(2);
    const bodies = chunks.map((c) => /^```py\n([\s\S]*)\n```$/.exec(c.markdown)![1]);
    expect(bodies.join("\n")).toBe(lines.join("\n"));
    const long = split("```\n" + "x".repeat(250) + "\n```", { size: 100 });
    expect(long.map((c) => c.markdown.replace(/```|\n/g, "")).join("")).toBe("x".repeat(250));
  });

  test("lists go on counting, and one huge item goes on without a new marker", () => {
    const list = split(Array.from({ length: 9 }, (_, i) => `${i + 3}. n${i}`).join("\n"), { blocks: 5 });
    expect(list.map((c) => c.markdown.split("\n")[0])).toEqual(["3. n0", "7. n4", "11. n8"]);
    const item = split("- one\n\n  " + "two ".repeat(60).trim() + "\n- three", { size: 150 });
    expect(words(item.map((c) => c.markdown).join(" "))).toEqual(["one", ...Array(60).fill("two"), "three"]);
    expect(item.map((c) => c.markdown).join("\n").match(/^- /gm)?.length).toBe(2);
  });

  test("formatting continues on both sides of a cut", () => {
    const chunks = split("**" + "word ".repeat(40).trim() + "**", { size: 60 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.markdown).toMatch(/^<b>[^<]+<\/b>$/);
    expect(words(chunks.map((c) => htmlToPlain(c.markdown)).join(" ")).length).toBe(40);
  });

  test("nothing is lost, doubled or reordered, at any limit", () => {
    let n = 0;
    const w = () => `w${n++}`;
    const para = (k: number) => Array.from({ length: k }, w).join(" ");
    const text = [
      `# ${w()}`, para(80), `**${para(30)}** _${para(5)}_ [${para(3)}](https://e.com)`,
      `- ${w()}\n  - ${para(40)}\n\n    ${para(3)}\n- ${w()}`, `> ${para(50)}\n>\n> - ${w()}`,
      `| ${w()} | ${w()} |\n|---|---|\n` + Array.from({ length: 20 }, () => `| ${w()} | ${para(3)} |`).join("\n"),
      "```js\n" + Array.from({ length: 30 }, () => para(4)).join("\n") + "\n```", para(10),
    ].join("\n\n");
    for (const [size, blocks] of [[200, 500], [300, 6], [1000, 12], [5000, 20], [32768, 500]]) {
      for (const key of ["markdown", "source"] as const) {
        const seen = words(split(text, { size, blocks }).map((c) => c[key]).join("\n")).filter((x) => /^w\d+$/.test(x));
        const once = seen.filter((x, i) => seen.indexOf(x) === i); // a repeated table header is the only repetition
        expect(once).toEqual(Array.from({ length: n }, (_, i) => `w${i}`));
        expect(seen.length - once.length).toBeLessThanOrEqual(2 * 20);
      }
    }
  });

  test("hostile input is handled in reasonable time", () => {
    const start = Date.now();
    for (const s of ["[", "*", "* a", "`", "``` ", "> ", "- ", "a_", "|", "![", "<", "**a ", "(", "\t"]) toRichChunks(s.repeat(15_000));
    expect(Date.now() - start).toBeLessThan(5_000);
  });
});

describe("HTML fallback", () => {
  test("never cuts a tag or an entity, and reopens what is open", () => {
    const html = `<b>${"bold &amp; ".repeat(30)}</b> <a href="https://e.com/?a=1">${"link ".repeat(30)}</a><pre><code>${"x &lt;\n".repeat(40)}</code></pre>`;
    const pieces = splitTelegramHtml(html, 120);
    for (const p of pieces) {
      expect(p.length).toBeLessThanOrEqual(120);
      const stack: string[] = [];
      for (const [, close, name] of p.matchAll(/<(\/?)([a-z]+)[^>]*>/g)) close ? expect(stack.pop()).toBe(name) : stack.push(name);
      expect(stack).toEqual([]);
      expect(p.replace(/<[^>]*>|&(amp|lt);/g, "")).not.toMatch(/[<>&]/);
    }
    const strip = (h: string) => h.replace(/<[^>]*>/g, "");
    expect(pieces.map(strip).join("")).toBe(strip(html));
  });
  test("a link target too long for a message is written out", () => {
    const url = "https://e.com/" + "a".repeat(300);
    expect(splitTelegramHtml(`<a href="${url}">x</a>`, 120).join("")).toBe(`x (${url})`);
  });
  test("plain text keeps link targets", () => {
    expect(htmlToPlain('<b>a</b> &lt;x&gt; <a href="https://e.com">l</a>')).toBe("a <x> l (https://e.com)");
  });
});

test("cleaning up after directives leaves fenced code alone", () => {
  expect(tidyAroundDirectives("a  \n\n\n\nb\n```\nx  \n\n\n\ny\n```\n\n\nc \n")).toBe("a\n\nb\n```\nx  \n\n\n\ny\n```\n\nc");
  expect(tidyAroundDirectives("- a\n    ```\n    x  \n\n\n\n    ```\n")).toBe("- a\n    ```\n    x  \n\n\n\n    ```");
});

test("reading a received rich message", () => {
  // As returned by the live API.
  const cell = (text: unknown, more = {}) => ({ text, align: "left", valign: "middle", ...more });
  const blocks = [
    { type: "heading", text: "T", size: 1 },
    { type: "paragraph", text: ["hello ", { type: "bold", text: ["b ", { type: "code", text: "c" }] }, " ", { type: "url", text: "l", url: "https://e.com/" }] },
    { type: "table", cells: [[cell("a", { is_header: true }), cell("b")], [cell({ type: "italic", text: "1" }), { align: "left" }]], is_bordered: true },
    { type: "list", items: [
      { label: "•", blocks: [{ type: "paragraph", text: "x" }, { type: "list", items: [{ label: "1.", value: 1, blocks: [{ type: "paragraph", text: "y" }] }] }] },
      { label: "•", has_checkbox: true, is_checked: true, blocks: [{ type: "paragraph", text: "z" }] },
    ] },
    { type: "blockquote", blocks: [{ type: "paragraph", text: "q1\nq2" }] },
    { type: "pre", text: "ls\n  x", language: "sh" },
    { type: "divider" },
    { type: "photo", photo: [], caption: { text: "cap" } },
  ];
  expect(richMessageText({ blocks })).toBe(
    "T\n\nhello b c l\n\na | b\n1 | \n\n• x\n  1. y\n• [x] z\n\n> q1\n> q2\n\nls\n  x\n\n---\n\n[photo] cap");
  for (const junk of [undefined, null, "x", {}, { blocks: [] }, { blocks: [null, 3, { type: "new" }] }]) expect(richMessageText(junk)).toBeUndefined();
});

describe("the excerpt of a replied-to message", () => {
  // As in handleMessage: the quote's words, else the whole message.
  const full = "the whole message";
  const excerpt = (quote?: Parameters<typeof quoteText>[0]) => quoteText(quote) ?? full;

  test("a plain quote is used as it is", () => {
    expect(excerpt({ text: " some words" })).toBe(" some words");
  });
  test("a rich quote joins its non-empty parts", () => {
    const rich_texts = ["", ["some ", { type: "bold", text: ["bold ", { type: "italic", text: "words" }] }, " here"], "", { type: "bold", text: "item" }, " ", "last"];
    expect(excerpt({ text: "", rich_texts })).toBe("some bold words here\nitem\nlast");
  });
  test("a quote without words falls back to the full message", () => {
    for (const quote of [{}, { text: "" }, { text: " \n" }, { text: "", rich_texts: [] }, { text: "", rich_texts: ["", [], { type: "bold", text: "" }] }]) {
      expect(excerpt(quote)).toBe(full);
    }
  });
  test("a reply without a quote gives the full message", () => {
    expect(excerpt()).toBe(full);
  });
});
