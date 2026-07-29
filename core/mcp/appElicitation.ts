import type {
  Client,
  ClientCapabilities,
  ElicitRequest,
  ElicitResult,
  ServerCapabilities,
} from "@modelcontextprotocol/client";

export const MCP_APPS_EXTENSION_ID = "io.modelcontextprotocol/ui";
export const MCP_APP_RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";

interface McpAppsClientCapabilities {
  mimeTypes?: string[];
  elicitation?: Record<string, never>;
}

interface McpAppsServerCapabilities {
  elicitation?: Record<string, never>;
}

interface McpAppCapabilities {
  elicitation?: Record<string, never>;
}

export interface AppElicitationBridgeSession {
  getAppCapabilities(): McpAppCapabilities | undefined;
  requestElicitation(
    params: ElicitRequest["params"],
    options?: { signal?: AbortSignal },
  ): Promise<ElicitResult>;
  close(): Promise<void>;
}

export interface OpenAppElicitationOptions {
  client: Client;
  request: ElicitRequest;
  resourceUri: string;
  signal: AbortSignal;
}

export interface AppElicitationHost {
  open(
    options: OpenAppElicitationOptions,
  ): Promise<AppElicitationBridgeSession>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Advertise the client half of the app-rendered elicitation contract from
 * ext-apps#733. This is enabled only by clients with a real MCP App renderer;
 * the CLI and TUI never pass an app host and therefore do not advertise it.
 */
export function withAppElicitationClientCapabilities(
  capabilities: ClientCapabilities,
): ClientCapabilities {
  const extensions = capabilities.extensions ?? {};
  const existingUi = asRecord(extensions[MCP_APPS_EXTENSION_ID]) ?? {};
  const existingMimeTypes = Array.isArray(existingUi.mimeTypes)
    ? existingUi.mimeTypes.filter(
        (value): value is string => typeof value === "string",
      )
    : [];

  return {
    ...capabilities,
    extensions: {
      ...extensions,
      [MCP_APPS_EXTENSION_ID]: {
        ...existingUi,
        mimeTypes: [
          ...new Set([...existingMimeTypes, MCP_APP_RESOURCE_MIME_TYPE]),
        ],
        elicitation: {},
      },
    },
  };
}

/**
 * Require both peers to opt into app-rendered form elicitation through the
 * existing MCP Apps extension. A MIME-type match alone is not sufficient.
 */
export function supportsAppElicitation(
  clientCapabilities: ClientCapabilities | null | undefined,
  serverCapabilities: ServerCapabilities | null | undefined,
): boolean {
  const clientUi = asRecord(
    clientCapabilities?.extensions?.[MCP_APPS_EXTENSION_ID],
  ) as McpAppsClientCapabilities | undefined;
  const serverUi = asRecord(
    serverCapabilities?.extensions?.[MCP_APPS_EXTENSION_ID],
  ) as McpAppsServerCapabilities | undefined;

  return Boolean(
    clientCapabilities?.elicitation?.form &&
    clientUi?.mimeTypes?.includes(MCP_APP_RESOURCE_MIME_TYPE) &&
    clientUi.elicitation &&
    serverUi?.elicitation,
  );
}

/**
 * Read the absolute ui:// resource associated with a standard elicitation.
 * Missing metadata is not an error; malformed metadata is, so the caller can
 * report it before falling back to the unchanged native form.
 */
export function getElicitationUiResourceUri(
  params: ElicitRequest["params"],
): string | undefined {
  const ui = asRecord(params._meta?.ui);
  const resourceUri = ui?.resourceUri;
  if (resourceUri === undefined) return undefined;
  if (typeof resourceUri !== "string") {
    throw new Error("Elicitation UI resourceUri must be a string");
  }

  let parsed: URL;
  try {
    parsed = new URL(resourceUri);
  } catch {
    throw new Error("Elicitation UI resourceUri must be an absolute ui:// URI");
  }
  if (parsed.protocol !== "ui:") {
    throw new Error("Elicitation UI resourceUri must be an absolute ui:// URI");
  }
  return resourceUri;
}

/** Cancellation used when the Inspector tears down an app-bound request. */
export class AppElicitationCancelledError extends Error {
  constructor(message = "MCP App elicitation cancelled") {
    super(message);
    this.name = "AppElicitationCancelledError";
  }
}
