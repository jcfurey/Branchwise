import { afterEach, expect, it, vi } from "vitest";

const standard = Object.getOwnPropertyDescriptor(globalThis, "acquireVsCodeApi");

afterEach(() => {
  if (standard !== undefined) {
    Object.defineProperty(globalThis, "acquireVsCodeApi", standard);
  }
});

it("acquires the API once, while loading, and passes everything on to it", async () => {
  const api = { getState: () => "state", setState: vi.fn(), postMessage: vi.fn() };
  const acquire = vi.fn(() => api);
  Object.defineProperty(globalThis, "acquireVsCodeApi", { value: acquire, configurable: true });
  vi.resetModules();

  const { host } = await import("@/webview/lib/host");
  expect(acquire).toHaveBeenCalledOnce();
  expect(acquire).toHaveBeenCalledWith();
  host.setState({ saved: true });
  expect(api.setState).toHaveBeenCalledExactlyOnceWith({ saved: true });
  const message = { kind: "rpc.cancel", id: "1" } as const;
  host.postMessage(message);
  expect(api.postMessage).toHaveBeenCalledExactlyOnceWith(message);
  expect(host.getState()).toBe("state");

  await import("@/webview/lib/host");
  expect(acquire).toHaveBeenCalledOnce();
});
