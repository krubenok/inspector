import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { Client, type ElicitRequest } from "@modelcontextprotocol/client";
import { WebAppElicitationHost } from "./appElicitationHost";

const request: ElicitRequest = {
  method: "elicitation/create",
  params: {
    mode: "form",
    message: "Approve this action",
    requestedSchema: {
      type: "object",
      properties: { approved: { type: "boolean" } },
      required: ["approved"],
    },
    _meta: { ui: { resourceUri: "ui://demo/confirmation" } },
  },
};

function createBridge() {
  const requestFn = vi.fn().mockResolvedValue({
    action: "accept",
    content: { approved: true },
  });
  const close = vi.fn().mockResolvedValue(undefined);
  const bridge = Object.assign(Object.create(null), {
    getAppCapabilities: () => ({ elicitation: {} }),
    requestElicitation: requestFn,
    close,
  }) as AppBridge;
  return { bridge, requestFn, close };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("WebAppElicitationHost", () => {
  it("binds a session to the originating client, request, and resource", async () => {
    const host = new WebAppElicitationHost();
    const client = new Client({ name: "test", version: "1" });
    const controller = new AbortController();
    const sessionPromise = host.open({
      client,
      request,
      resourceUri: "ui://demo/confirmation",
      signal: controller.signal,
    });
    const pending = host.getPending()[0];
    const { bridge, requestFn, close } = createBridge();

    expect(pending).toMatchObject({
      client,
      request,
      resourceUri: "ui://demo/confirmation",
    });
    expect(pending?.rendererClient).not.toBe(client);

    pending?.attachBridge(bridge);
    pending?.markReady();
    const session = await sessionPromise;
    await expect(
      session.requestElicitation(request.params, {
        signal: controller.signal,
      }),
    ).resolves.toEqual({
      action: "accept",
      content: { approved: true },
    });
    expect(requestFn).toHaveBeenCalledWith(
      request.params,
      expect.objectContaining({ signal: controller.signal }),
    );

    await session.close();
    expect(close).toHaveBeenCalledOnce();
    expect(host.getPending()).toHaveLength(0);
  });

  it("serializes concurrent app sessions and activates the next after cleanup", async () => {
    vi.useFakeTimers();
    const host = new WebAppElicitationHost(100);
    const client = new Client({ name: "test", version: "1" });
    const first = host.open({
      client,
      request,
      resourceUri: "ui://first",
      signal: new AbortController().signal,
    });
    const second = host.open({
      client,
      request,
      resourceUri: "ui://second",
      signal: new AbortController().signal,
    });
    const secondRejection = expect(second).rejects.toThrow(
      "did not initialize within 100ms",
    );
    const [firstPending, secondPending] = host.getPending();
    const firstBridge = createBridge();

    await vi.advanceTimersByTimeAsync(99);
    firstPending?.attachBridge(firstBridge.bridge);
    firstPending?.markReady();
    const firstSession = await first;
    await firstSession.close();

    await vi.advanceTimersByTimeAsync(100);
    await secondRejection;
    expect(secondPending?.resourceUri).toBe("ui://second");
    expect(host.getPending()).toHaveLength(0);
  });

  it("rejects and removes an aborted pending session", async () => {
    const host = new WebAppElicitationHost();
    const controller = new AbortController();
    const session = host.open({
      client: new Client({ name: "test", version: "1" }),
      request,
      resourceUri: "ui://demo/confirmation",
      signal: controller.signal,
    });

    controller.abort(new Error("tool call cancelled"));

    await expect(session).rejects.toThrow("tool call cancelled");
    expect(host.getPending()).toHaveLength(0);
  });

  it("clears every queued session on connection teardown", async () => {
    const host = new WebAppElicitationHost();
    const client = new Client({ name: "test", version: "1" });
    const sessions = ["ui://one", "ui://two"].map((resourceUri) =>
      host.open({
        client,
        request,
        resourceUri,
        signal: new AbortController().signal,
      }),
    );

    host.clear("disconnected");

    await expect(Promise.all(sessions)).rejects.toThrow("disconnected");
    expect(host.getPending()).toHaveLength(0);
  });

  it("cancels a ready bridge request and removes it on connection teardown", async () => {
    const host = new WebAppElicitationHost();
    const client = new Client({ name: "test", version: "1" });
    const sessionPromise = host.open({
      client,
      request,
      resourceUri: "ui://demo/confirmation",
      signal: new AbortController().signal,
    });
    const pending = host.getPending()[0];
    const close = vi.fn().mockResolvedValue(undefined);
    const bridge = Object.assign(Object.create(null), {
      getAppCapabilities: () => ({ elicitation: {} }),
      requestElicitation: vi.fn(() => new Promise(() => {})),
      close,
    }) as AppBridge;
    pending?.attachBridge(bridge);
    pending?.markReady();
    const session = await sessionPromise;
    const response = session.requestElicitation(request.params, {
      signal: new AbortController().signal,
    });

    host.clear("disconnected");

    await expect(response).rejects.toThrow("disconnected");
    expect(close).toHaveBeenCalledOnce();
    expect(host.getPending()).toHaveLength(0);
  });

  it("rejects app rendering while another bridge owns the connection", async () => {
    const host = new WebAppElicitationHost(100, () => false);

    await expect(
      host.open({
        client: new Client({ name: "test", version: "1" }),
        request,
        resourceUri: "ui://demo/confirmation",
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Another MCP App is already running");
    expect(host.getPending()).toHaveLength(0);
  });

  it("ignores duplicate lifecycle signals and closes a late bridge", async () => {
    const host = new WebAppElicitationHost();
    const session = host.open({
      client: new Client({ name: "test", version: "1" }),
      request,
      resourceUri: "ui://demo/confirmation",
      signal: new AbortController().signal,
    });
    const pending = host.getPending()[0];
    pending?.markReady();
    host.clear();
    pending?.fail("already removed");
    const close = vi.fn().mockRejectedValue(new Error("already closed"));
    const lateBridge = Object.assign(Object.create(null), {
      close,
    }) as AppBridge;

    pending?.attachBridge(lateBridge);

    await expect(session).rejects.toThrow("MCP connection closed");
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  });

  it("removes the binding when normal session close fails", async () => {
    const host = new WebAppElicitationHost();
    const sessionPromise = host.open({
      client: new Client({ name: "test", version: "1" }),
      request,
      resourceUri: "ui://demo/confirmation",
      signal: new AbortController().signal,
    });
    const pending = host.getPending()[0];
    const bridge = Object.assign(Object.create(null), {
      getAppCapabilities: () => ({ elicitation: {} }),
      requestElicitation: vi.fn(),
      close: vi.fn().mockRejectedValue(new Error("close failed")),
    }) as AppBridge;
    pending?.attachBridge(bridge);
    pending?.markReady();
    pending?.markReady();
    const session = await sessionPromise;

    await expect(session.close()).rejects.toThrow("close failed");
    await expect(session.close()).resolves.toBeUndefined();
    expect(host.getPending()).toHaveLength(0);
  });

  it("absorbs a synchronous late-bridge close failure", async () => {
    const host = new WebAppElicitationHost();
    const session = host.open({
      client: new Client({ name: "test", version: "1" }),
      request,
      resourceUri: "ui://demo/confirmation",
      signal: new AbortController().signal,
    });
    const pending = host.getPending()[0];
    host.clear("gone");
    const bridge = Object.assign(Object.create(null), {
      close: vi.fn(() => {
        throw new Error("sync close");
      }),
    }) as AppBridge;

    expect(() => pending?.attachBridge(bridge)).not.toThrow();
    pending?.attachBridge(bridge);
    await expect(session).rejects.toThrow("gone");
  });

  it("normalizes non-Error failures and an abort without a reason", async () => {
    const host = new WebAppElicitationHost();
    const first = host.open({
      client: new Client({ name: "test", version: "1" }),
      request,
      resourceUri: "ui://demo/confirmation",
      signal: new AbortController().signal,
    });
    host.getPending()[0]?.fail("string failure");
    await expect(first).rejects.toThrow("string failure");

    const controller = new AbortController();
    Object.defineProperty(controller.signal, "reason", { value: undefined });
    const second = host.open({
      client: new Client({ name: "test", version: "1" }),
      request,
      resourceUri: "ui://demo/confirmation",
      signal: controller.signal,
    });
    controller.abort();
    await expect(second).rejects.toThrow("App elicitation cancelled");
  });
});
