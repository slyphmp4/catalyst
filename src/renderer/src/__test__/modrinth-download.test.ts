// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";
import { downloadModrinthFile } from "../../../main/lib/modrinth-download";

describe("verified Modrinth download", () => {
  const url = "https://cdn.modrinth.com/data/test/versions/v1/mod.jar";
  const bytes = Buffer.from("disposable test artifact");
  const hashes = { sha1: crypto.createHash("sha1").update(bytes).digest("hex"),
    sha512: crypto.createHash("sha512").update(bytes).digest("hex") };
  let root: string;
  let target: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-mod-download-"));
    target = path.join(root, "download");
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.rm(root, { recursive: true, force: true });
  });

  test("writes exact verified bytes and closes the file", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(bytes));
    vi.stubGlobal("fetch", fetchMock);
    await downloadModrinthFile(url, target, hashes, bytes.length);
    expect(await fs.readFile(target)).toEqual(bytes);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await fs.rename(target, target + "-moved");
  });

  test("rejects missing checksums without making a network request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(downloadModrinthFile(url, target)).rejects.toThrow("checksum");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("cleans up a checksum mismatch", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(bytes)));
    await expect(downloadModrinthFile(url, target, { ...hashes, sha512: "0".repeat(128) }, bytes.length)).rejects.toThrow("integrity");
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("rejects overlong or truncated responses and removes partial files", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response(bytes))));
    await expect(downloadModrinthFile(url, target, hashes, bytes.length - 1)).rejects.toThrow("size");
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(downloadModrinthFile(url, target, hashes, bytes.length + 1)).rejects.toThrow("integrity");
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("rejects cross-origin redirects before fetching their destination", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://example.com/mod.jar" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(downloadModrinthFile(url, target, hashes, bytes.length)).rejects.toThrow("Unsafe Modrinth download URL");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("accepts a validated same-host redirect", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/data/test/versions/v2/mod.jar" } }))
      .mockResolvedValueOnce(new Response(bytes));
    vi.stubGlobal("fetch", fetchMock);
    await downloadModrinthFile(url, target, hashes, bytes.length);
    expect(await fs.readFile(target)).toEqual(bytes);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("does not delete or overwrite a preexisting destination", async () => {
    await fs.writeFile(target, "previous file");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(bytes)));
    await expect(downloadModrinthFile(url, target, hashes, bytes.length)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await fs.readFile(target, "utf8")).toBe("previous file");
  });
});
