import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { PendingAppElicitation } from "../../../lib/appElicitationHost";
import {
  fireEvent,
  renderWithMantine,
  screen,
  waitFor,
} from "../../../test/renderWithMantine";
import { AppElicitationModal } from "./AppElicitationModal";

const { bridge, bridgeFactory, factoryDeps, clientRequest } = vi.hoisted(() => {
  const bridgeValue = Object.assign(Object.create(null), {
    getAppCapabilities: () => ({ elicitation: {} }),
    request: vi.fn(),
    close: vi.fn(),
  }) as AppBridge;
  return {
    bridge: bridgeValue,
    bridgeFactory: vi.fn().mockResolvedValue(bridgeValue),
    factoryDeps: {
      current: null as null | {
        getClient: () => unknown;
        readResource: (uri: string) => Promise<unknown>;
        onResourceError?: (error: Error) => void;
      },
    },
    clientRequest: vi.fn().mockResolvedValue({ contents: [] }),
  };
});

vi.mock("../../elements/AppRenderer/createAppBridgeFactory", () => ({
  createAppBridgeFactory: vi.fn(
    (deps: {
      getClient: () => unknown;
      readResource: (uri: string) => Promise<unknown>;
      onResourceError?: (error: Error) => void;
    }) => {
      factoryDeps.current = deps;
      return async (iframe: HTMLIFrameElement, tool: unknown) => {
        deps.getClient();
        await deps.readResource("ui://demo/confirmation");
        return bridgeFactory(iframe, tool);
      };
    },
  ),
}));

vi.mock("../../elements/AppRenderer/AppRenderer", () => ({
  AppRenderer: ({
    bridgeFactory: factory,
    tool,
    onAppStatusChange,
    onError,
  }: {
    bridgeFactory: (
      iframe: HTMLIFrameElement,
      tool: unknown,
    ) => Promise<AppBridge>;
    tool: unknown;
    onAppStatusChange?: (status: "ready" | "error") => void;
    onError?: (error: Error) => void;
  }) => {
    useEffect(() => {
      void factory(document.createElement("iframe"), tool).then(
        () => onAppStatusChange?.("ready"),
        (error: Error) => onError?.(error),
      );
    }, [factory, onAppStatusChange, onError, tool]);
    return (
      <>
        <div data-testid="app-renderer" />
        <button onClick={() => onAppStatusChange?.("error")}>
          Report status error
        </button>
        <button onClick={() => onError?.(new Error("renderer failed"))}>
          Report renderer error
        </button>
      </>
    );
  },
}));

function createPending(): PendingAppElicitation {
  return {
    id: "elicitation-1",
    client: Object.assign(Object.create(null), { request: clientRequest }),
    rendererClient: Object.create(null),
    request: {
      method: "elicitation/create",
      params: {
        mode: "form",
        message: "Review the requested action",
        requestedSchema: {
          type: "object",
          properties: { approved: { type: "boolean" } },
        },
      },
    },
    resourceUri: "ui://demo/confirmation",
    attachBridge: vi.fn(),
    markReady: vi.fn(),
    fail: vi.fn(),
  };
}

describe("AppElicitationModal", () => {
  beforeEach(() => {
    bridgeFactory.mockReset().mockResolvedValue(bridge);
    clientRequest.mockClear();
    factoryDeps.current = null;
  });

  it("loads the bound app and marks it ready after initialization", async () => {
    const pending = createPending();

    renderWithMantine(
      <AppElicitationModal
        request={pending}
        sandboxPath="/sandbox_proxy.html"
      />,
    );

    expect(screen.getByText("Review the requested action")).toBeInTheDocument();
    expect(screen.getByTestId("app-renderer")).toBeInTheDocument();
    await waitFor(() => {
      expect(pending.attachBridge).toHaveBeenCalledWith(bridge);
      expect(pending.markReady).toHaveBeenCalledOnce();
      expect(clientRequest).toHaveBeenCalledWith(
        {
          method: "resources/read",
          params: { uri: "ui://demo/confirmation" },
        },
        expect.anything(),
      );
    });
  });

  it("reports renderer status, bridge, and resource failures", async () => {
    const pending = createPending();
    renderWithMantine(
      <AppElicitationModal
        request={pending}
        sandboxPath="/sandbox_proxy.html"
      />,
    );
    await waitFor(() => expect(pending.markReady).toHaveBeenCalledOnce());

    fireEvent.click(
      screen.getByRole("button", { name: "Report status error" }),
    );
    await waitFor(() =>
      expect(
        document.querySelector("[data-app-elicitation-status='error']"),
      ).toBeInTheDocument(),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Report renderer error" }),
    );
    expect(pending.fail).toHaveBeenCalledWith(
      expect.objectContaining({ message: "renderer failed" }),
    );

    factoryDeps.current?.onResourceError?.(new Error("resource failed"));
    expect(pending.fail).toHaveBeenCalledWith(
      expect.objectContaining({ message: "resource failed" }),
    );
  });

  it("reports a bridge factory rejection", async () => {
    bridgeFactory.mockRejectedValueOnce(new Error("bridge failed"));
    const pending = createPending();

    renderWithMantine(
      <AppElicitationModal
        request={pending}
        sandboxPath="/sandbox_proxy.html"
      />,
    );

    await waitFor(() =>
      expect(pending.fail).toHaveBeenCalledWith(
        expect.objectContaining({ message: "bridge failed" }),
      ),
    );
  });

  it("fails the app route when the sandbox is unavailable", async () => {
    const pending = createPending();

    renderWithMantine(
      <AppElicitationModal request={pending} sandboxPath={undefined} />,
    );

    await waitFor(() =>
      expect(pending.fail).toHaveBeenCalledWith(
        expect.objectContaining({ message: "MCP Apps sandbox is unavailable" }),
      ),
    );
  });

  it("stays closed when no app elicitation is pending", () => {
    renderWithMantine(
      <AppElicitationModal request={null} sandboxPath="/sandbox_proxy.html" />,
    );

    expect(
      screen.queryByText("App Elicitation Request"),
    ).not.toBeInTheDocument();
  });
});
