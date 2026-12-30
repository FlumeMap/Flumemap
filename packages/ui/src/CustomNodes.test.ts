import type { JSDOM } from "jsdom";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileContainerNodeCard, type FileFunctionItem } from "./CustomNodes.js";
import { installJsdomGlobals } from "./test-setup.js";

function makeFileNodeProps(
  overrides: Record<string, unknown> = {},
): NodeProps {
  const fnItem: FileFunctionItem = {
    fn: {
      id: "fn:src/utils/Helpers.ts#getBaseUrl",
      kind: "function",
      parentId: "file:src/utils/Helpers.ts",
      startLine: 10,
      endLine: 18,
    },
    unresolvedCount: 0,
    inDegree: 2,
    outDegree: 0,
    inCycle: false,
  };

  return {
    id: "file:src/utils/Helpers.ts",
    type: "fileContainer",
    selected: false,
    dragging: false,
    zIndex: 1,
    selectable: true,
    deletable: false,
    draggable: true,
    isConnectable: false,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    data: {
      file: {
        id: "file:src/utils/Helpers.ts",
        kind: "file",
        role: "utility",
      },
      functions: [fnItem],
      functionCount: 1,
      viewMode: "plain",
      isCollapsed: false,
      isSelected: false,
      hoveredFunctionId: null,
      ...overrides,
    },
  } as unknown as NodeProps;
}

describe("FileContainerNodeCard", () => {
  let dom: JSDOM;
  let root: Root;

  beforeEach(() => {
    dom = installJsdomGlobals();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.restoreAllMocks();
  });

  it("highlights the matching function row when hoveredFunctionId matches fn.id", async () => {
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(
        createElement(
          ReactFlowProvider,
          null,
          createElement(
            FileContainerNodeCard,
            makeFileNodeProps({
              hoveredFunctionId: "fn:src/utils/Helpers.ts#getBaseUrl",
            }),
          ),
        ),
      );
    });

    const row = container.querySelector('[role="button"]')!;
    expect(row).not.toBeNull();
    expect(row.className).toContain("border-cyan-400/70");
    expect(row.className).toContain("bg-cyan-500/10");
    expect(row.className).toContain("ring-1");
    expect(row.className).toContain("ring-cyan-400/30");
  });

  it("does not apply hover highlight when hoveredFunctionId does not match", async () => {
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(
        createElement(
          ReactFlowProvider,
          null,
          createElement(
            FileContainerNodeCard,
            makeFileNodeProps({
              hoveredFunctionId: "fn:src/other.ts#somethingElse",
            }),
          ),
        ),
      );
    });

    const row = container.querySelector('[role="button"]')!;
    expect(row).not.toBeNull();
    expect(row.className).not.toContain("ring-cyan-400/30");
    expect(row.className).not.toContain("border-cyan-400/70");
  });
});
