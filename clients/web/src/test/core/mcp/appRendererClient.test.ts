import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { createAppRendererClientProxy } from "@inspector/core/mcp/appRendererClient.js";

describe("createAppRendererClientProxy", () => {
  it("translates schema-first notification registration to a method string", () => {
    const target = new Client({ name: "test", version: "1" });
    const setNotificationHandler = vi
      .spyOn(target, "setNotificationHandler")
      .mockImplementation(() => {});
    const proxy = createAppRendererClientProxy(target);
    const handler = vi.fn();

    Reflect.apply(proxy.setNotificationHandler, proxy, [
      { shape: { method: { value: "notifications/tools/list_changed" } } },
      handler,
    ]);

    expect(setNotificationHandler).toHaveBeenCalledWith(
      "notifications/tools/list_changed",
      handler,
    );
  });

  it("preserves native method-string registration and other properties", () => {
    const target = new Client({ name: "test", version: "1" });
    const setNotificationHandler = vi
      .spyOn(target, "setNotificationHandler")
      .mockImplementation(() => {});
    const proxy = createAppRendererClientProxy(target);
    const handler = vi.fn();

    proxy.setNotificationHandler(
      "notifications/resources/list_changed",
      handler,
    );

    expect(setNotificationHandler).toHaveBeenCalledWith(
      "notifications/resources/list_changed",
      handler,
    );
    expect(proxy.getServerCapabilities()).toBeUndefined();
  });
});
