import { JSDOM } from "jsdom";

/**
 * Installs a JSDOM window/document + React Flow shims (`ResizeObserver`,
 * `requestAnimationFrame`, `cancelAnimationFrame`) on `globalThis` for UI tests.
 */
export function installJsdomGlobals(url = "http://127.0.0.1:4310/") {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url,
    pretendToBeVisual: true,
  });

  const globals = globalThis as Record<string, unknown>;
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.HTMLElement = dom.window.HTMLElement;
  globals.Element = dom.window.Element;
  globals.Node = dom.window.Node;
  globals.SVGElement = dom.window.SVGElement;
  globals.MouseEvent = dom.window.MouseEvent;
  globals.KeyboardEvent = dom.window.KeyboardEvent;
  globals.PointerEvent = dom.window.MouseEvent;
  globals.Event = dom.window.Event;
  globals.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0);
  globals.cancelAnimationFrame = (id: number) => clearTimeout(id);
  globals.IS_REACT_ACT_ENVIRONMENT = true;

  if (!dom.window.ResizeObserver) {
    class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    dom.window.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    globals.ResizeObserver = ResizeObserverMock;
  }

  return dom;
}
