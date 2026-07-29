import { useEffect, useMemo, useState } from "react";
import { Modal, Paper, Stack, Text } from "@mantine/core";
import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { Tool } from "@modelcontextprotocol/client";
import { ReadResourceResultSchema } from "@modelcontextprotocol/core";
import type { PendingAppElicitation } from "../../../lib/appElicitationHost";
import {
  AppRenderer,
  type AppRendererStatus,
  type BridgeFactory,
} from "../../elements/AppRenderer/AppRenderer";
import { createAppBridgeFactory } from "../../elements/AppRenderer/createAppBridgeFactory";

export interface AppElicitationModalProps {
  request: PendingAppElicitation | null;
  sandboxPath?: string;
}

const ElicitationModal = Modal.withProps({
  withCloseButton: false,
  closeOnClickOutside: false,
  closeOnEscape: false,
  size: "xl",
});

const ModalContent = Stack.withProps({
  gap: "md",
  h: "min(75vh, 720px)",
});

const AppFrame = Paper.withProps({
  withBorder: true,
  radius: "md",
  flex: 1,
  mih: 0,
});

/* v8 ignore next -- every modal dismissal mechanism is disabled; Mantine
   requires an onClose callback even though the user cannot invoke it. */
function ignoreClose(): void {}

function buildSyntheticTool(request: PendingAppElicitation): Tool {
  return {
    name: request.id,
    title: "App-rendered elicitation",
    description: request.request.params.message,
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { resourceUri: request.resourceUri } },
  };
}

function buildBridgeFactory(request: PendingAppElicitation): BridgeFactory {
  const baseFactory = createAppBridgeFactory({
    getClient: () => request.rendererClient,
    readResource: (uri) =>
      request.client.request(
        { method: "resources/read", params: { uri } },
        ReadResourceResultSchema,
      ),
    onResourceError: (error) => request.fail(error),
    enableElicitation: true,
  });
  return async (iframe, tool): Promise<AppBridge> => {
    const bridge = await baseFactory(iframe, tool);
    request.attachBridge(bridge);
    return bridge;
  };
}

function AppElicitationBody({
  request,
  sandboxPath,
}: {
  request: PendingAppElicitation;
  sandboxPath: string;
}) {
  const [status, setStatus] = useState<AppRendererStatus>("loading");
  const tool = useMemo(() => buildSyntheticTool(request), [request]);
  const bridgeFactory = useMemo(() => buildBridgeFactory(request), [request]);

  const handleStatusChange = (next: AppRendererStatus): void => {
    setStatus(next);
    if (next === "ready") request.markReady();
  };

  return (
    <ModalContent data-app-elicitation-status={status}>
      <Text>{request.request.params.message}</Text>
      <AppFrame>
        <AppRenderer
          sandboxPath={sandboxPath}
          tool={tool}
          bridgeFactory={bridgeFactory}
          onAppStatusChange={handleStatusChange}
          onError={(error) => request.fail(error)}
        />
      </AppFrame>
    </ModalContent>
  );
}

export function AppElicitationModal({
  request,
  sandboxPath,
}: AppElicitationModalProps) {
  useEffect(() => {
    if (request && !sandboxPath) {
      request.fail(new Error("MCP Apps sandbox is unavailable"));
    }
  }, [request, sandboxPath]);

  return (
    <ElicitationModal
      opened={request !== null}
      onClose={ignoreClose}
      title="App Elicitation Request"
    >
      {request && sandboxPath && (
        <AppElicitationBody
          key={request.id}
          request={request}
          sandboxPath={sandboxPath}
        />
      )}
    </ElicitationModal>
  );
}
