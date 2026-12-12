// @vitest-environment node
import { describe, expect, test } from "vitest";
import { isTrustedRendererUrl } from "../../../main/lib/renderer-trust";

describe("trusted renderer document", () => {
  const prod = "file:///C:/Users/Test/App%20Data/Catalyst/resources/app.asar/out/renderer/index.html";
  const dev = "http://localhost:5173/";
  test("allows the packaged document and hash routes", () => {
    expect(isTrustedRendererUrl(prod, prod)).toBe(true);
    expect(isTrustedRendererUrl(prod + "#/servers/123", prod)).toBe(true);
  });
  test("rejects other local documents and unexpected query strings", () => {
    expect(isTrustedRendererUrl(prod.replace("index.html", "other.html"), prod)).toBe(false);
    expect(isTrustedRendererUrl(prod + "?remote=true", prod)).toBe(false);
    expect(isTrustedRendererUrl("file:///C:/other/index.html", prod)).toBe(false);
  });
  test("allows only the configured development document", () => {
    expect(isTrustedRendererUrl(dev + "#/settings", dev)).toBe(true);
    expect(isTrustedRendererUrl("http://localhost:5174/", dev)).toBe(false);
    expect(isTrustedRendererUrl("http://127.0.0.1:5173/", dev)).toBe(false);
    expect(isTrustedRendererUrl(dev + "other", dev)).toBe(false);
  });
  test("rejects remote lookalikes, credentials and non-document protocols", () => {
    expect(isTrustedRendererUrl("http://localhost:5173.evil.example/", dev)).toBe(false);
    expect(isTrustedRendererUrl("http://evil@localhost:5173/", dev)).toBe(false);
    expect(isTrustedRendererUrl("https://example.com/", prod)).toBe(false);
    expect(isTrustedRendererUrl("about:blank", "about:blank")).toBe(false);
    expect(isTrustedRendererUrl("not a url", prod)).toBe(false);
  });
});
