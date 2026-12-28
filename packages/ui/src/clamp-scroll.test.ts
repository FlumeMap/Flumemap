import { describe, expect, it } from "vitest";
import { clampDescendantScrolls, clampScrollTop } from "./clamp-scroll.js";
import { installJsdomGlobals } from "./test-setup.js";

function makeScrollable(
  doc: Document,
  props: { scrollHeight: number; clientHeight: number; scrollTop: number },
): HTMLElement {
  const el = doc.createElement("div");
  el.className = "overflow-y-auto";
  Object.defineProperty(el, "scrollHeight", { value: props.scrollHeight, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: props.clientHeight, configurable: true });
  el.scrollTop = props.scrollTop;
  return el;
}

describe("clampScrollTop", () => {
  it("clamps stale scrollTop down to scrollHeight - clientHeight", () => {
    const dom = installJsdomGlobals();
    const el = makeScrollable(dom.window.document, {
      scrollHeight: 600,
      clientHeight: 500,
      scrollTop: 320,
    });

    clampScrollTop(el);
    expect(el.scrollTop).toBe(100);
  });

  it("clamps scrollTop to 0 when all content fits within the viewport", () => {
    const dom = installJsdomGlobals();
    const el = makeScrollable(dom.window.document, {
      scrollHeight: 400,
      clientHeight: 600,
      scrollTop: 220,
    });

    clampScrollTop(el);
    expect(el.scrollTop).toBe(0);
  });

  it("preserves a valid scrollTop without jumping to top", () => {
    const dom = installJsdomGlobals();
    const el = makeScrollable(dom.window.document, {
      scrollHeight: 800,
      clientHeight: 300,
      scrollTop: 150,
    });

    clampScrollTop(el);
    expect(el.scrollTop).toBe(150);
  });

  it("clamps all .overflow-y-auto descendants of a container", () => {
    const dom = installJsdomGlobals();
    const doc = dom.window.document;
    const root = doc.createElement("div");
    const left = makeScrollable(doc, { scrollHeight: 400, clientHeight: 500, scrollTop: 180 });
    const right = makeScrollable(doc, { scrollHeight: 700, clientHeight: 500, scrollTop: 400 });
    root.append(left, right);

    clampDescendantScrolls(root);
    expect(left.scrollTop).toBe(0);
    expect(right.scrollTop).toBe(200);
  });
});
