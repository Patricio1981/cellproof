/**
 * Just enough DOM for the app.html runtime (it uses createElement/textContent/events only).
 * Shared by the export/app.html regression tests.
 */
import { runInNewContext } from "node:vm";

export class FakeNode {
  children: FakeNode[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<() => void>> = {};
  className = "";
  textContent = "";
  hidden = false;
  value = "";
  checked = false;
  id = "";
  name = "";
  type = "";
  htmlFor = "";
  autocomplete = "";
  title = "";
  constructor(public tag: string) {}
  get options() {
    return this.children.filter((c) => c.tag === "option");
  }
  appendChild(c: FakeNode) {
    this.children.push(c);
    return c;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  addEventListener(type: string, fn: () => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  fire(type: string) {
    for (const fn of this.listeners[type] ?? []) fn();
  }
  find(pred: (n: FakeNode) => boolean): FakeNode | null {
    if (pred(this)) return this;
    for (const c of this.children) {
      const hit = c.find(pred);
      if (hit) return hit;
    }
    return null;
  }
  findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode) => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(this);
    return out;
  }
}

export function bootAppHtml(html: string, calculate: (inputs: Record<string, unknown>) => unknown) {
  const data = /<script type="application\/json" id="cellproof-data">([\s\S]*?)<\/script>/.exec(html)![1]!;
  const runtime = /<script id="cellproof-app">([\s\S]*?)<\/script>/.exec(html)![1]!;
  const byId: Record<string, FakeNode> = {};
  for (const id of ["inputs", "outputs", "reset", "calc-error"]) byId[id] = new FakeNode("div");
  byId["cellproof-data"] = Object.assign(new FakeNode("script"), { textContent: data });
  const root = new FakeNode("root");
  root.appendChild(byId.inputs!);
  root.appendChild(byId.outputs!);
  const calls: Array<Record<string, { kind: string; value?: unknown }>> = [];
  const document = { getElementById: (id: string) => byId[id] ?? null, createElement: (tag: string) => new FakeNode(tag) };
  const window = {
    CellProofCalc: {
      calculate: (inputs: Record<string, { kind: string; value?: unknown }>) => {
        calls.push(inputs);
        return calculate(inputs);
      },
    },
  };
  runInNewContext(runtime, { document, window, Intl, JSON, isFinite, Number, String, Math });
  const byTestId = (id: string) => root.find((n) => n.attrs["data-testid"] === id);
  const control = (fieldId: string) => root.find((n) => n.id === `in-${fieldId}`)!;
  return { calls, byTestId, control, root, data: JSON.parse(data) as {
    fields: Array<{ id: string; valueType: string; tested: { min: number; max: number } | null }>;
    cards: Array<{ outputId: string; label: string; primary: boolean; stress: boolean }>;
  } };
}
