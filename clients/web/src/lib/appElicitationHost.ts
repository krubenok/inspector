import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import type {
  Client,
  ElicitRequest,
  ElicitResult,
} from "@modelcontextprotocol/client";
import type {
  AppElicitationBridgeSession,
  AppElicitationHost,
  OpenAppElicitationOptions,
} from "@inspector/core/mcp/appElicitation.js";
import { AppElicitationCancelledError } from "@inspector/core/mcp/appElicitation.js";
import { createAppRendererClientProxy } from "@inspector/core/mcp/appRendererClient.js";

const DEFAULT_INITIALIZATION_TIMEOUT_MS = 15_000;

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export interface PendingAppElicitation {
  readonly id: string;
  readonly client: Client;
  readonly rendererClient: Client;
  readonly request: ElicitRequest;
  readonly resourceUri: string;
  attachBridge(bridge: AppBridge): void;
  markReady(): void;
  fail(error: unknown): void;
}

class AppElicitationBinding implements PendingAppElicitation {
  readonly id = `app-elicitation-${crypto.randomUUID()}`;
  readonly rendererClient: Client;
  private bridge: AppBridge | undefined;
  private initializationTimer: ReturnType<typeof setTimeout> | undefined;
  private ready = false;
  private removed = false;
  private bridgeCloseStarted = false;
  private readonly sessionPromise: Promise<AppElicitationBridgeSession>;
  private readonly cancellationPromise: Promise<never>;
  private resolveSession!: (session: AppElicitationBridgeSession) => void;
  private rejectSession!: (error: Error) => void;
  private rejectCancellation!: (error: Error) => void;
  readonly client: Client;
  readonly request: ElicitRequest;
  readonly resourceUri: string;
  private readonly signal: AbortSignal;
  private readonly initializationTimeoutMs: number;
  private readonly onRemove: (id: string) => void;

  constructor(
    client: Client,
    request: ElicitRequest,
    resourceUri: string,
    signal: AbortSignal,
    initializationTimeoutMs: number,
    onRemove: (id: string) => void,
  ) {
    this.client = client;
    this.request = request;
    this.resourceUri = resourceUri;
    this.signal = signal;
    this.initializationTimeoutMs = initializationTimeoutMs;
    this.onRemove = onRemove;
    this.rendererClient = createAppRendererClientProxy(client);
    this.sessionPromise = new Promise((resolve, reject) => {
      this.resolveSession = resolve;
      this.rejectSession = reject;
    });
    this.cancellationPromise = new Promise((_, reject) => {
      this.rejectCancellation = reject;
    });
    signal.addEventListener("abort", this.handleAbort, { once: true });
  }

  get session(): Promise<AppElicitationBridgeSession> {
    return this.sessionPromise;
  }

  activate(): void {
    if (this.removed || this.initializationTimer) return;
    this.initializationTimer = setTimeout(() => {
      this.fail(
        new Error(
          `MCP App elicitation did not initialize within ${this.initializationTimeoutMs}ms`,
        ),
      );
    }, this.initializationTimeoutMs);
  }

  attachBridge(bridge: AppBridge): void {
    if (this.removed) {
      this.closeBridgeBestEffort(bridge);
      return;
    }
    this.bridge = bridge;
  }

  markReady(): void {
    if (this.ready || this.removed || !this.bridge) return;
    this.ready = true;
    this.clearInitialization();
    const bridge = this.bridge;
    this.resolveSession({
      getAppCapabilities: () => bridge.getAppCapabilities(),
      requestElicitation: (params, options) =>
        Promise.race([
          // ext-apps currently peers on SDK v1 while Inspector uses SDK v2.
          // The wire shapes are identical; keep the compatibility cast at this
          // single bridge boundary until ext-apps moves to the v2 SDK.
          bridge.requestElicitation(
            params as unknown as Parameters<AppBridge["requestElicitation"]>[0],
            options as Parameters<AppBridge["requestElicitation"]>[1],
          ) as unknown as Promise<ElicitResult>,
          this.cancellationPromise,
        ]),
      close: () => this.closeSession(bridge),
    });
  }

  fail(error: unknown): void {
    if (this.removed) return;
    const reason = toError(error);
    this.clearInitialization();
    if (this.ready) {
      this.rejectCancellation(reason);
    } else {
      this.rejectSession(reason);
    }
    if (this.bridge) this.closeBridgeBestEffort(this.bridge);
    this.remove();
  }

  private readonly handleAbort = (): void => {
    this.fail(this.signal.reason ?? new Error("App elicitation cancelled"));
  };

  private clearInitialization(): void {
    if (this.initializationTimer) {
      clearTimeout(this.initializationTimer);
      this.initializationTimer = undefined;
    }
    this.signal.removeEventListener("abort", this.handleAbort);
  }

  private async closeSession(bridge: AppBridge): Promise<void> {
    if (this.bridgeCloseStarted) {
      this.remove();
      return;
    }
    this.bridgeCloseStarted = true;
    try {
      await bridge.close();
    } finally {
      this.remove();
    }
  }

  private closeBridgeBestEffort(bridge: AppBridge): void {
    if (this.bridgeCloseStarted) return;
    this.bridgeCloseStarted = true;
    const closable = bridge as AppBridge & { close(): Promise<void> };
    try {
      void closable.close().catch(() => {});
    } catch {
      // The request is already failed/cancelled; removal is the remaining step.
    }
  }

  private remove(): void {
    if (this.removed) return;
    this.removed = true;
    this.onRemove(this.id);
  }
}

/**
 * Queue of explicitly bound SEP-3118 app sessions. Only the head is activated
 * and rendered, so concurrent server requests cannot share or steal a bridge.
 */
export class WebAppElicitationHost
  extends EventTarget
  implements AppElicitationHost
{
  private readonly pending: AppElicitationBinding[] = [];
  private readonly initializationTimeoutMs: number;
  private readonly canOpen: () => boolean;

  constructor(
    initializationTimeoutMs = DEFAULT_INITIALIZATION_TIMEOUT_MS,
    canOpen: () => boolean = () => true,
  ) {
    super();
    this.initializationTimeoutMs = initializationTimeoutMs;
    this.canOpen = canOpen;
  }

  open(
    options: OpenAppElicitationOptions,
  ): Promise<AppElicitationBridgeSession> {
    if (!this.canOpen()) {
      return Promise.reject(
        new Error(
          "Another MCP App is already running on this connection; close it to use the app-rendered elicitation",
        ),
      );
    }
    const binding = new AppElicitationBinding(
      options.client,
      options.request,
      options.resourceUri,
      options.signal,
      this.initializationTimeoutMs,
      (id) => this.remove(id),
    );
    this.pending.push(binding);
    if (this.pending.length === 1) binding.activate();
    this.dispatchEvent(new Event("change"));
    return binding.session;
  }

  getPending(): readonly PendingAppElicitation[] {
    return this.pending;
  }

  clear(reason = "MCP connection closed"): void {
    for (const binding of [...this.pending]) {
      binding.fail(new AppElicitationCancelledError(reason));
    }
  }

  private remove(id: string): void {
    const index = this.pending.findIndex((binding) => binding.id === id);
    if (index === -1) return;
    this.pending.splice(index, 1);
    this.pending[0]?.activate();
    this.dispatchEvent(new Event("change"));
  }
}
