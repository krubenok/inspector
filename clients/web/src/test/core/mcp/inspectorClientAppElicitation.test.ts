import { describe, expect, it, vi } from "vitest";
import type {
  ElicitRequest,
  JSONRPCMessage,
  Transport,
} from "@modelcontextprotocol/client";
import { InspectorClient } from "@inspector/core/mcp/inspectorClient.js";
import type {
  AppElicitationBridgeSession,
  AppElicitationHost,
} from "@inspector/core/mcp/appElicitation.js";
import { AppElicitationCancelledError } from "@inspector/core/mcp/appElicitation.js";

const SERVER_CAPABILITIES = {
  extensions: {
    "io.modelcontextprotocol/ui": { elicitation: {} },
  },
};

const appRequest: ElicitRequest = {
  method: "elicitation/create",
  params: {
    mode: "form",
    message: "Approve the operation",
    requestedSchema: {
      type: "object",
      properties: { approved: { type: "boolean" } },
      required: ["approved"],
    },
    _meta: { ui: { resourceUri: "ui://demo/confirmation" } },
  },
};

class PeerRequestTransport implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  initializeCapabilities: unknown;
  private readonly responseWaiters = new Map<
    number,
    (message: JSONRPCMessage) => void
  >();
  private readonly serverCapabilities: Record<string, unknown>;

  constructor(
    serverCapabilities: Record<string, unknown> = SERVER_CAPABILITIES,
  ) {
    this.serverCapabilities = serverCapabilities;
  }

  async start(): Promise<void> {}
  async close(): Promise<void> {}

  async send(message: JSONRPCMessage): Promise<void> {
    if (
      "method" in message &&
      message.method === "initialize" &&
      "id" in message
    ) {
      this.initializeCapabilities = (
        message.params as { capabilities: unknown }
      ).capabilities;
      this.onmessage?.({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: "2025-11-25",
          capabilities: this.serverCapabilities,
          serverInfo: { name: "app-server", version: "1" },
        },
      });
      return;
    }
    if (
      "id" in message &&
      typeof message.id === "number" &&
      ("result" in message || "error" in message)
    ) {
      this.responseWaiters.get(message.id)?.(message);
      this.responseWaiters.delete(message.id);
    }
  }

  inject(request: ElicitRequest, id = 42): Promise<JSONRPCMessage> {
    const response = new Promise<JSONRPCMessage>((resolve) => {
      this.responseWaiters.set(id, resolve);
    });
    this.onmessage?.({ jsonrpc: "2.0", id, ...request });
    return response;
  }
}

function createSession(
  result: unknown,
  appCapabilities: ReturnType<
    AppElicitationBridgeSession["getAppCapabilities"]
  > = { elicitation: {} },
): {
  session: AppElicitationBridgeSession;
  requestElicitation: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
} {
  const requestElicitation = vi.fn().mockResolvedValue(result);
  const close = vi.fn().mockResolvedValue(undefined);
  return {
    session: {
      getAppCapabilities: () => appCapabilities,
      requestElicitation,
      close,
    },
    requestElicitation,
    close,
  };
}

async function createConnectedClient(
  host: AppElicitationHost | undefined,
  onError = vi.fn(),
  serverCapabilities: Record<string, unknown> = SERVER_CAPABILITIES,
  elicit: { form?: boolean; url?: boolean } = { form: true, url: true },
) {
  const transport = new PeerRequestTransport(serverCapabilities);
  const client = new InspectorClient(
    { type: "stdio", command: "noop", args: [] },
    {
      environment: { transport: () => ({ transport }) },
      elicit,
      ...(host ? { appElicitation: { host, onError } } : {}),
    },
  );
  await client.connect();
  return { client, transport, onError };
}

describe("InspectorClient app-rendered elicitation", () => {
  it("does not advertise app-rendered elicitation without a renderer host", async () => {
    const { client } = await createConnectedClient(undefined);

    expect(
      client.getClientCapabilities().extensions?.["io.modelcontextprotocol/ui"],
    ).not.toHaveProperty("elicitation");
    await client.disconnect();
  });

  it("does not advertise app-rendered elicitation when form mode is disabled", async () => {
    const host = { open: vi.fn() };
    const { client } = await createConnectedClient(
      host,
      vi.fn(),
      SERVER_CAPABILITIES,
      { url: true },
    );

    expect(
      client.getClientCapabilities().extensions?.["io.modelcontextprotocol/ui"],
    ).not.toHaveProperty("elicitation");
    await client.disconnect();
  });

  it("advertises the MCP Apps capability and forwards the request params to the bound app", async () => {
    const app = createSession({
      action: "accept",
      content: { approved: true },
    });
    const host = { open: vi.fn().mockResolvedValue(app.session) };
    const { client, transport } = await createConnectedClient(host);

    const response = await transport.inject(appRequest);

    expect(client.getClientCapabilities()).toMatchObject({
      extensions: {
        "io.modelcontextprotocol/ui": {
          mimeTypes: ["text/html;profile=mcp-app"],
          elicitation: {},
        },
      },
    });
    expect(transport.initializeCapabilities).toMatchObject({
      elicitation: { form: {} },
      extensions: {
        "io.modelcontextprotocol/ui": {
          mimeTypes: ["text/html;profile=mcp-app"],
          elicitation: {},
        },
      },
    });
    expect(host.open).toHaveBeenCalledWith(
      expect.objectContaining({
        request: appRequest,
        resourceUri: "ui://demo/confirmation",
      }),
    );
    expect(app.requestElicitation).toHaveBeenCalledWith(
      appRequest.params,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(response).toMatchObject({
      result: { action: "accept", content: { approved: true } },
    });
    expect(app.close).toHaveBeenCalledOnce();
    await client.disconnect();
  });

  it.each(["decline", "cancel"] as const)(
    "returns an app %s result and cleans up the session",
    async (action) => {
      const app = createSession({ action });
      const host = { open: vi.fn().mockResolvedValue(app.session) };
      const { client, transport } = await createConnectedClient(host);

      await expect(transport.inject(appRequest)).resolves.toMatchObject({
        result: { action },
      });
      expect(app.close).toHaveBeenCalledOnce();
      await client.disconnect();
    },
  );

  it("falls back to the unchanged native request when app result validation fails", async () => {
    const app = createSession({
      action: "accept",
      content: { approved: "not-a-boolean" },
    });
    const host = { open: vi.fn().mockResolvedValue(app.session) };
    const { client, transport, onError } = await createConnectedClient(host);
    const response = transport.inject(appRequest);

    await vi.waitFor(() => {
      expect(client.getPendingElicitations()).toHaveLength(1);
    });
    const pending = client.getPendingElicitations()[0];
    expect(pending?.request).toEqual(appRequest);
    await pending?.respond({
      action: "accept",
      content: { approved: true },
    });

    await expect(response).resolves.toMatchObject({
      result: { action: "accept", content: { approved: true } },
    });
    expect(onError).toHaveBeenCalledOnce();
    expect(app.close).toHaveBeenCalledOnce();
    await client.disconnect();
  });

  it("falls back to the unchanged native request when a base App omits elicitation capability", async () => {
    const app = createSession(
      { action: "accept", content: { approved: true } },
      {},
    );
    const host = { open: vi.fn().mockResolvedValue(app.session) };
    const { client, transport, onError } = await createConnectedClient(host);
    const response = transport.inject(appRequest);

    await vi.waitFor(() => {
      expect(client.getPendingElicitations()).toHaveLength(1);
    });
    expect(app.requestElicitation).not.toHaveBeenCalled();
    await client.getPendingElicitations()[0]?.respond({ action: "decline" });

    await expect(response).resolves.toMatchObject({
      result: { action: "decline" },
    });
    expect(onError).toHaveBeenCalledOnce();
    expect(app.close).toHaveBeenCalledOnce();
    await client.disconnect();
  });

  it("uses native elicitation without opening an app for an invalid resource URI", async () => {
    const host = { open: vi.fn() };
    const { client, transport } = await createConnectedClient(host);
    const nativeRequest: ElicitRequest = {
      ...appRequest,
      params: {
        ...appRequest.params,
        _meta: { ui: { resourceUri: "https://example.com/not-an-app" } },
      },
    };
    const response = transport.inject(nativeRequest);

    await vi.waitFor(() => {
      expect(client.getPendingElicitations()).toHaveLength(1);
    });
    expect(host.open).not.toHaveBeenCalled();
    await client.getPendingElicitations()[0]?.respond({ action: "decline" });

    await expect(response).resolves.toMatchObject({
      result: { action: "decline" },
    });
    await client.disconnect();
  });

  it("uses native elicitation when the server did not negotiate the MCP Apps capability", async () => {
    const app = createSession({
      action: "accept",
      content: { approved: true },
    });
    const host = { open: vi.fn().mockResolvedValue(app.session) };
    const { client, transport } = await createConnectedClient(
      host,
      vi.fn(),
      {},
    );
    const response = transport.inject(appRequest);

    await vi.waitFor(() => {
      expect(client.getPendingElicitations()).toHaveLength(1);
    });
    expect(host.open).not.toHaveBeenCalled();
    await client.getPendingElicitations()[0]?.respond({ action: "decline" });

    await expect(response).resolves.toMatchObject({
      result: { action: "decline" },
    });
    await client.disconnect();
  });

  it("does not create a native fallback when the bound app is cancelled by teardown", async () => {
    const host = {
      open: vi
        .fn()
        .mockRejectedValue(new AppElicitationCancelledError("disconnected")),
    };
    const { client, transport, onError } = await createConnectedClient(host);

    await expect(transport.inject(appRequest)).resolves.toMatchObject({
      error: expect.objectContaining({ message: "disconnected" }),
    });
    expect(client.getPendingElicitations()).toHaveLength(0);
    expect(onError).not.toHaveBeenCalled();
    await client.disconnect();
  });
});
