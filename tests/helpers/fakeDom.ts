/**
 * A small hand-made DOM, just enough to execute the web UI's inline script in a test
 * (the repo has no jsdom, and the page has no build step to import pieces from).
 *
 * It is deliberately dumb about HTML: assigning `innerHTML` does NOT parse anything, it is
 * only recorded in `innerHtmlWrites`, so a test can assert that server data never went
 * through an HTML string. Text set through `textContent` / `createTextNode` is kept as
 * text nodes, which is what the assertions read back.
 */

type Listener = (ev: any) => void;

export class FakeNode {
  parentNode: FakeElement | null = null;
  childNodes: FakeNode[] = [];
  nodeType = 1;

  get nextSibling(): FakeNode | null {
    const p = this.parentNode;
    if (!p) return null;
    return p.childNodes[p.childNodes.indexOf(this) + 1] ?? null;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
}

export class FakeText extends FakeNode {
  nodeType = 3;
  constructor(public data: string) {
    super();
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = String(v);
  }
}

class FakeClassList {
  constructor(private el: FakeElement) {}
  private list(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  contains(c: string): boolean {
    return this.list().includes(c);
  }
  add(...cs: string[]): void {
    const l = this.list();
    for (const c of cs) if (!l.includes(c)) l.push(c);
    this.el.className = l.join(" ");
  }
  remove(...cs: string[]): void {
    this.el.className = this.list().filter((c) => !cs.includes(c)).join(" ");
  }
  toggle(c: string, force?: boolean): boolean {
    const on = force === undefined ? !this.contains(c) : !!force;
    if (on) this.add(c);
    else this.remove(c);
    return on;
  }
}

export class FakeElement extends FakeNode {
  className = "";
  id = "";
  hidden = false;
  open = false;
  disabled = false;
  value = "";
  type = "";
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, any> = { setProperty() {} };
  classList = new FakeClassList(this);
  listeners = new Map<string, Listener[]>();

  constructor(
    public doc: FakeDocument,
    public tagName: string,
  ) {
    super();
  }

  get href(): string {
    return this.attributes.get("href") ?? "";
  }
  set href(v: string) {
    this.attributes.set("href", String(v));
  }

  get children(): FakeElement[] {
    return this.childNodes.filter((c): c is FakeElement => c instanceof FakeElement);
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get lastElementChild(): FakeElement | null {
    const c = this.children;
    return c[c.length - 1] ?? null;
  }

  get textContent(): string {
    return super.textContent;
  }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    const text = v == null ? "" : String(v);
    if (text) this.appendChild(new FakeText(text));
  }

  get innerHTML(): string {
    return "";
  }
  set innerHTML(v: string) {
    this.doc.innerHtmlWrites.push(String(v));
    this.textContent = "";
  }

  setAttribute(name: string, value: string): void {
    if (name === "class") this.className = String(value);
    else if (name === "id") this.id = String(value);
    else this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    if (name === "class") return this.className;
    if (name === "id") return this.id;
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  appendChild<T extends FakeNode>(node: T): T {
    return this.insertBefore(node, null);
  }

  insertBefore<T extends FakeNode>(node: T, ref: FakeNode | null): T {
    const incoming = node instanceof FakeFragment ? node.childNodes.splice(0) : [node as FakeNode];
    for (const n of incoming) {
      if (n.parentNode) n.parentNode.childNodes.splice(n.parentNode.childNodes.indexOf(n), 1);
      n.parentNode = this;
      const at = ref ? this.childNodes.indexOf(ref) : -1;
      if (at === -1) this.childNodes.push(n);
      else this.childNodes.splice(at, 0, n);
    }
    return node;
  }

  removeChild<T extends FakeNode>(node: T): T {
    const at = this.childNodes.indexOf(node);
    if (at !== -1) this.childNodes.splice(at, 1);
    node.parentNode = null;
    return node;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  addEventListener(type: string, fn: Listener): void {
    const l = this.listeners.get(type) ?? [];
    l.push(fn);
    this.listeners.set(type, l);
  }
  removeEventListener(): void {}

  /** Runs this element's own listeners, then bubbles (enough for delegated click handlers). */
  dispatch(type: string, extra: Record<string, unknown> = {}): any {
    const ev = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...extra };
    for (let el: FakeElement | null = this; el; el = el.parentNode) {
      for (const fn of el.listeners.get(type) ?? []) fn(ev);
    }
    return ev;
  }
  click(): any {
    return this.dispatch("click");
  }
  focus(): void {
    this.doc.activeElement = this;
  }
  blur(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  matches(selector: string): boolean {
    return selector.split(",").some((part) => matchCompound(this, part.trim().split(/\s+/).pop() ?? ""));
  }
  closest(selector: string): FakeElement | null {
    for (let el: FakeElement | null = this; el; el = el.parentNode) if (el.matches(selector)) return el;
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement) => {
      for (const c of el.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

/** tag, #id, .class, [attr] in one compound; descendant combinators are reduced to their last part. */
function matchCompound(el: FakeElement, sel: string): boolean {
  if (!sel) return false;
  const tokens = sel.match(/^[a-zA-Z0-9*-]+|#[\w-]+|\.[\w-]+|\[[^\]]+\]/g);
  if (!tokens || tokens.join("") !== sel) return false;
  return tokens.every((t) => {
    if (t[0] === "#") return el.id === t.slice(1);
    if (t[0] === ".") return el.classList.contains(t.slice(1));
    if (t[0] === "[") {
      const name = t.slice(1, -1).split(/[~^$*|]?=/)[0];
      if (name.startsWith("data-")) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        return key in el.dataset || el.attributes.has(name);
      }
      return el.attributes.has(name);
    }
    return t === "*" || el.tagName.toLowerCase() === t.toLowerCase();
  });
}

export class FakeFragment extends FakeElement {
  nodeType = 11;
  constructor(doc: FakeDocument) {
    super(doc, "#fragment");
  }
}

export class FakeDocument {
  innerHtmlWrites: string[] = [];
  createdTags: string[] = [];
  visibilityState = "visible";
  activeElement: FakeElement | null = null;
  listeners = new Map<string, Listener[]>();
  body: FakeElement;
  documentElement: FakeElement;

  constructor() {
    this.documentElement = new FakeElement(this, "html");
    this.body = new FakeElement(this, "body");
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): FakeElement {
    this.createdTags.push(String(tag).toLowerCase());
    return new FakeElement(this, String(tag).toUpperCase());
  }
  createTextNode(text: string): FakeText {
    return new FakeText(String(text));
  }
  createDocumentFragment(): FakeFragment {
    return new FakeFragment(this);
  }
  getElementById(id: string): FakeElement | null {
    return this.body.querySelector("#" + id);
  }
  querySelector(selector: string): FakeElement | null {
    return this.body.querySelector(selector);
  }
  querySelectorAll(selector: string): FakeElement[] {
    return this.body.querySelectorAll(selector);
  }
  addEventListener(type: string, fn: Listener): void {
    const l = this.listeners.get(type) ?? [];
    l.push(fn);
    this.listeners.set(type, l);
  }
  removeEventListener(): void {}
}

/**
 * Builds the element tree of the served page (tags, ids, classes, `hidden`, nesting).
 * Text and scripts in the markup are ignored; only structure matters to the script.
 */
export function buildDocument(html: string): FakeDocument {
  const doc = new FakeDocument();
  const bodyStart = html.indexOf("<body");
  const scriptStart = html.lastIndexOf("<script>");
  const markup = html.slice(html.indexOf(">", bodyStart) + 1, scriptStart);
  const bodyTag = html.slice(bodyStart, html.indexOf(">", bodyStart) + 1);
  const bodyClass = /class="([^"]*)"/.exec(bodyTag);
  if (bodyClass) doc.body.className = bodyClass[1];
  const VOID = new Set(["input", "br", "img", "hr", "meta", "link"]);
  const stack: FakeElement[] = [doc.body];
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z0-9]+)((?:\s+[^\s=>\/]+(?:="[^"]*")?)*)\s*(\/?)>/g;
  for (let m = tagRe.exec(markup); m; m = tagRe.exec(markup)) {
    if (m[1]) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName.toLowerCase() === m[1].toLowerCase()) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    if (!m[2]) continue;
    const el = new FakeElement(doc, m[2].toUpperCase());
    for (const a of m[3].matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) {
      if (a[1] === "hidden") el.hidden = true;
      else el.setAttribute(a[1], a[2] ?? "");
    }
    stack[stack.length - 1].appendChild(el);
    if (!m[4] && !VOID.has(m[2].toLowerCase())) stack.push(el);
  }
  return doc;
}

export interface FakeFetchCall {
  url: string;
  init: any;
}

export interface PageHarness {
  doc: FakeDocument;
  calls: FakeFetchCall[];
  location: { hash: string; href: string; pathname: string; search: string };
  /** Navigate like a link click / the back button would. */
  go(hash: string): Promise<void>;
  back(): Promise<void>;
  /** Fire the pending timeouts once (polls), then let promises settle. */
  runTimers(): Promise<void>;
  flush(): Promise<void>;
  $(id: string): FakeElement;
  scrolls: number[];
  /** The page's localStorage; pass it to a second loadPage() to simulate a reload. */
  local: Map<string, string>;
  /** Fires a window event (e.g. "storage"). */
  fire(type: string, extra?: Record<string, unknown>): void;
}

export interface PageOptions {
  /** Media queries that match, by substring (e.g. "min-width: 900px"). */
  media?: string[];
  local?: Map<string, string>;
}

export type FakeRoute = (url: URL, call: FakeFetchCall) => { status?: number; body?: unknown; networkError?: boolean } | undefined;

/** Executes the page's inline script against the fake DOM. `route` answers its fetches. */
export async function loadPage(html: string, route: FakeRoute, startHash = "", opts: PageOptions = {}): Promise<PageHarness> {
  const doc = buildDocument(html);
  const script = html.slice(html.lastIndexOf("<script>") + "<script>".length, html.lastIndexOf("</script>"));
  const calls: FakeFetchCall[] = [];
  const scrolls: number[] = [];
  const windowListeners = new Map<string, Listener[]>();
  const timeouts = new Map<number, () => void>();
  let timerId = 0;
  const stack: string[] = [startHash];

  const fire = (type: string, extra: Record<string, unknown> = {}) => {
    for (const fn of windowListeners.get(type) ?? []) fn({ type, ...extra });
  };
  const location = {
    pathname: "/",
    search: "",
    get href() {
      return "http://test.local/" + stack[stack.length - 1];
    },
    get hash() {
      return stack[stack.length - 1];
    },
    set hash(v: string) {
      const next = v && v[0] !== "#" ? "#" + v : v;
      if (next === stack[stack.length - 1]) return;
      stack.push(next);
      fire("hashchange");
    },
  };
  const history = {
    pushState(_s: unknown, _t: string, url: string) {
      const i = String(url).indexOf("#");
      stack.push(i === -1 ? "" : String(url).slice(i));
    },
    replaceState() {},
    back() {
      if (stack.length > 1) stack.pop();
      fire("popstate");
      fire("hashchange");
    },
  };
  const storage = (m = new Map<string, string>()) => {
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k) };
  };
  const local = opts.local ?? new Map<string, string>();
  const sessionStorage = storage();
  sessionStorage.setItem("__claw_tok", "test-token");
  const fetchFn = (input: any, init?: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    const call = { url, init };
    calls.push(call);
    const answer: any = route(new URL(url, "http://test.local"), call) ?? { status: 404, body: { ok: false, error: "not found" } };
    if (answer.networkError) return Promise.reject(new TypeError("Failed to fetch"));
    const status = answer.status ?? 200;
    return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(answer.body), text: () => Promise.resolve(JSON.stringify(answer.body)), body: null });
  };
  const win: any = {
    document: doc,
    location,
    history,
    sessionStorage,
    localStorage: storage(local),
    crypto: globalThis.crypto,
    innerHeight: 844,
    scrollY: 0,
    scrollTo(_x: number, y: number) {
      win.scrollY = y;
      scrolls.push(y);
    },
    matchMedia: (q: string) => ({ matches: (opts.media ?? []).some((m) => q.includes(m)), addEventListener() {}, addListener() {} }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    addEventListener(type: string, fn: Listener) {
      const l = windowListeners.get(type) ?? [];
      l.push(fn);
      windowListeners.set(type, l);
    },
    removeEventListener() {},
    fetch: fetchFn,
  };
  // A zero delay ("do it now, but not re-entrantly") runs on the next flush; real delays
  // (poll intervals, animations) wait until the test calls runTimers().
  const fakeSetTimeout = (fn: () => void, delay?: number) => {
    const id = ++timerId;
    timeouts.set(id, fn);
    if (!delay) {
      setImmediate(() => {
        if (!timeouts.has(id)) return;
        timeouts.delete(id);
        fn();
      });
    }
    return id;
  };
  const fakeClear = (id: number) => void timeouts.delete(id);
  const globals: Record<string, unknown> = {
    window: win,
    document: doc,
    location,
    history,
    sessionStorage,
    localStorage: win.localStorage,
    fetch: (input: any, init?: any) => win.fetch(input, init),
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClear,
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    HTMLElement: FakeElement,
    navigator: { userAgent: "fake" },
    performance: { now: () => 0 },
  };
  const flush = async () => {
    for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
  };
  new Function(...Object.keys(globals), script)(...Object.values(globals));
  await flush();

  return {
    doc,
    calls,
    location,
    scrolls,
    local,
    fire,
    flush,
    async go(hash: string) {
      location.hash = hash;
      // The same-hash case (a tab button's "go to where we already are") has nothing to fire.
      await flush();
    },
    async back() {
      history.back();
      await flush();
    },
    async runTimers() {
      const pending = [...timeouts.entries()];
      for (const [id, fn] of pending) {
        if (!timeouts.has(id)) continue;
        timeouts.delete(id);
        fn();
      }
      await flush();
    },
    $(id: string) {
      const el = doc.getElementById(id);
      if (!el) throw new Error("no element #" + id);
      return el;
    },
  };
}
