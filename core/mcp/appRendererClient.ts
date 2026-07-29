import type { Client } from "@modelcontextprotocol/client";

/**
 * Extract the method literal from an MCP notification Zod schema. ext-apps
 * still uses the SDK v1 schema-first notification registration API while the
 * Inspector uses the SDK v2 method-string API.
 */
function notificationMethodFromSchema(schema: unknown): string | undefined {
  if (schema !== null && typeof schema === "object") {
    const literal = (schema as { shape?: { method?: { value?: unknown } } })
      .shape?.method?.value;
    if (typeof literal === "string") return literal;
  }
  return undefined;
}

/**
 * Create the connection-preserving client adapter consumed by AppBridge.
 * Every operation still targets the supplied SDK client; only the legacy
 * schema-first notification registration call is translated.
 */
export function createAppRendererClientProxy(client: Client): Client {
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === "setNotificationHandler" && typeof value === "function") {
        return (schemaOrMethod: unknown, ...rest: unknown[]) => {
          const method =
            typeof schemaOrMethod === "string"
              ? schemaOrMethod
              : (notificationMethodFromSchema(schemaOrMethod) ??
                schemaOrMethod);
          return (value as (...args: unknown[]) => unknown).apply(target, [
            method,
            ...rest,
          ]);
        };
      }
      return value;
    },
  });
}
