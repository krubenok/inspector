import type {
  ClientCapabilities,
  ElicitRequest,
  ServerCapabilities,
} from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import {
  AppElicitationCancelledError,
  MCP_APP_RESOURCE_MIME_TYPE,
  MCP_APPS_EXTENSION_ID,
  getElicitationUiResourceUri,
  supportsAppElicitation,
  withAppElicitationClientCapabilities,
} from "@inspector/core/mcp/appElicitation.js";

const negotiatedClient: ClientCapabilities = {
  elicitation: { form: {} },
  extensions: {
    [MCP_APPS_EXTENSION_ID]: {
      mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
      elicitation: {},
    },
  },
};

const negotiatedServer: ServerCapabilities = {
  extensions: {
    [MCP_APPS_EXTENSION_ID]: {
      elicitation: {},
    },
  },
};

function uncheckedCapability<T>(value: unknown): T {
  return value as T;
}

function elicitationParams(resourceUri?: unknown): ElicitRequest["params"] {
  return {
    mode: "form",
    message: "Review this request",
    requestedSchema: {
      type: "object",
      properties: {},
    },
    ...(resourceUri === undefined
      ? {}
      : {
          _meta: {
            ui: { resourceUri },
          },
        }),
  } as ElicitRequest["params"];
}

describe("app elicitation capability helpers", () => {
  it("adds the MCP Apps MIME type and elicitation capability", () => {
    expect(withAppElicitationClientCapabilities({})).toEqual({
      extensions: {
        [MCP_APPS_EXTENSION_ID]: {
          mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
          elicitation: {},
        },
      },
    });
  });

  it("preserves extensions and valid MIME types while removing duplicates", () => {
    const capabilities = {
      sampling: {},
      extensions: {
        "example.test/other": { enabled: true },
        [MCP_APPS_EXTENSION_ID]: {
          futureField: "preserved",
          mimeTypes: [
            "text/example",
            42,
            MCP_APP_RESOURCE_MIME_TYPE,
            MCP_APP_RESOURCE_MIME_TYPE,
          ],
        },
      },
    } as ClientCapabilities;

    expect(withAppElicitationClientCapabilities(capabilities)).toEqual({
      sampling: {},
      extensions: {
        "example.test/other": { enabled: true },
        [MCP_APPS_EXTENSION_ID]: {
          futureField: "preserved",
          mimeTypes: ["text/example", MCP_APP_RESOURCE_MIME_TYPE],
          elicitation: {},
        },
      },
    });
  });

  it("replaces malformed MCP Apps extension fields safely", () => {
    const capabilities = uncheckedCapability<ClientCapabilities>({
      extensions: {
        [MCP_APPS_EXTENSION_ID]: ["not", "an", "object"],
      },
    });

    expect(withAppElicitationClientCapabilities(capabilities)).toEqual({
      extensions: {
        [MCP_APPS_EXTENSION_ID]: {
          mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
          elicitation: {},
        },
      },
    });
  });

  it("requires the complete two-sided negotiation", () => {
    expect(supportsAppElicitation(negotiatedClient, negotiatedServer)).toBe(
      true,
    );

    const negativeCases: [
      ClientCapabilities | null | undefined,
      ServerCapabilities | null | undefined,
    ][] = [
      [undefined, negotiatedServer],
      [negotiatedClient, null],
      [{ extensions: negotiatedClient.extensions }, negotiatedServer],
      [
        {
          elicitation: { form: {} },
          extensions: {
            [MCP_APPS_EXTENSION_ID]: {
              mimeTypes: ["text/example"],
              elicitation: {},
            },
          },
        },
        negotiatedServer,
      ],
      [
        {
          elicitation: { form: {} },
          extensions: {
            [MCP_APPS_EXTENSION_ID]: {
              mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
            },
          },
        },
        negotiatedServer,
      ],
      [
        negotiatedClient,
        {
          extensions: {
            [MCP_APPS_EXTENSION_ID]: {},
          },
        },
      ],
      [
        uncheckedCapability<ClientCapabilities>({
          elicitation: { form: {} },
          extensions: {
            [MCP_APPS_EXTENSION_ID]: [],
          },
        }),
        negotiatedServer,
      ],
      [
        negotiatedClient,
        uncheckedCapability<ServerCapabilities>({
          extensions: {
            [MCP_APPS_EXTENSION_ID]: [],
          },
        }),
      ],
    ];

    for (const [client, server] of negativeCases) {
      expect(supportsAppElicitation(client, server)).toBe(false);
    }
  });
});

describe("elicitation UI resource metadata", () => {
  it("returns undefined when no app resource is requested", () => {
    expect(getElicitationUiResourceUri(elicitationParams())).toBeUndefined();
  });

  it("returns an absolute ui URI", () => {
    expect(
      getElicitationUiResourceUri(
        elicitationParams("ui://examples/review-request"),
      ),
    ).toBe("ui://examples/review-request");
  });

  it("rejects non-string, relative, and non-ui resource URIs", () => {
    expect(() => getElicitationUiResourceUri(elicitationParams(42))).toThrow(
      "Elicitation UI resourceUri must be a string",
    );
    expect(() =>
      getElicitationUiResourceUri(elicitationParams("review-request")),
    ).toThrow("Elicitation UI resourceUri must be an absolute ui:// URI");
    expect(() =>
      getElicitationUiResourceUri(
        elicitationParams("https://example.com/review-request"),
      ),
    ).toThrow("Elicitation UI resourceUri must be an absolute ui:// URI");
  });
});

describe("AppElicitationCancelledError", () => {
  it("has a stable name and default or caller-provided message", () => {
    const defaultError = new AppElicitationCancelledError();
    expect(defaultError).toBeInstanceOf(Error);
    expect(defaultError.name).toBe("AppElicitationCancelledError");
    expect(defaultError.message).toBe("MCP App elicitation cancelled");

    expect(new AppElicitationCancelledError("disconnected").message).toBe(
      "disconnected",
    );
  });
});
