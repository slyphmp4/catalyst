// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import http from "http";
import AdmZip from "adm-zip";
import crypto from "crypto";
import os from "os";
import path from "path";
import { createResourcePackHandler, resolveResourcePackPath, ResourcePackServer } from "../../../main/services/hosting/resource-pack-server";

describe("resource pack HTTP server", () => {
  let temp: string;
  let packs: string;
  let server: http.Server;
  let port: number;
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-packs-"));
    packs = path.join(temp, "packs");
    await fs.mkdir(packs);
    await fs.writeFile(path.join(packs, "My pack.zip"), "pack contents");
    await fs.writeFile(path.join(temp, "secret.zip"), "outside");
    await fs.writeFile(path.join(packs, "config.json"), "private");
    server = http.createServer(createResourcePackHandler(packs));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });
  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await fs.rm(temp, { recursive: true, force: true });
  });
  function request(url: string, method = "GET"): Promise<{status: number; body: string}> {
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port, path: url, method }, response => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", chunk => body += chunk);
        response.on("end", () => resolve({status: response.statusCode || 0, body}));
        response.on("error", reject);
      });
      req.on("error", reject);
      req.end();
    });
  }
  test("serves a ZIP with an encoded filename and supports HEAD", async () => {
    expect(await request("/My%20pack.zip")).toEqual({status: 200, body: "pack contents"});
    expect(await request("/My%20pack.zip", "HEAD")).toEqual({status: 200, body: ""});
  });
  test("rejects traversal, encoded separators, malformed encoding and non-ZIP files", async () => {
    for (const url of ["/../secret.zip", "/%2e%2e/secret.zip", "/..%2fsecret.zip", "/..%5csecret.zip", "/%ZZ.zip", "/config.json", "/NUL.zip", "/NUL%20.zip", "/file.zip%3Astream"]) {
      expect(resolveResourcePackPath(packs, url)).toBeNull();
      expect((await request(url)).status).toBe(404);
    }
  });
  test("rejects directory junctions and nested paths", async () => {
    await fs.symlink(temp, path.join(packs, "linked.zip"), process.platform === "win32" ? "junction" : "dir");
    expect((await request("/linked.zip")).status).toBe(404);
    expect((await request("/linked.zip/secret.zip")).status).toBe(404);
  });
  test("rejects unsupported methods", async () => {
    expect((await request("/My%20pack.zip", "POST")).status).toBe(405);
  });

  test("rejects a hard link to a file outside the resource directory", async () => {
    await fs.link(path.join(temp, "secret.zip"), path.join(packs, "alias.zip"));
    expect((await request("/alias.zip")).status).toBe(404);
    expect((await request("/alias.zip", "HEAD")).status).toBe(404);
  });

  test("serves zero-byte files without a hanging stream", async () => {
    await fs.writeFile(path.join(packs, "empty.zip"), "");
    expect(await request("/empty.zip")).toEqual({status: 200, body: ""});
  });

  test("serves a real ZIP resource pack with unchanged bytes and correct headers", async () => {
    const zip = new AdmZip();
    zip.addFile("pack.mcmeta", Buffer.from(JSON.stringify({pack: {pack_format: 34, description: "Catalyst test"}})));
    zip.addFile("assets/minecraft/textures/block/test.txt", Buffer.from("disposable fixture"));
    const bytes = zip.toBuffer();
    const filename = "Test pack ü.zip";
    await fs.writeFile(path.join(packs, filename), bytes);
    const packUrl = "/" + encodeURIComponent(filename);
    const res = await fetch("http://127.0.0.1:" + port + packUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-length")).toBe(String(bytes.length));
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const downloaded = Buffer.from(await res.arrayBuffer());
    const sha1 = (data: Buffer) => crypto.createHash("sha1").update(data).digest("hex");
    expect(sha1(downloaded)).toBe(sha1(bytes));
    expect(new AdmZip(downloaded).readAsText("pack.mcmeta")).toContain("Catalyst test");
    const head = await fetch("http://127.0.0.1:" + port + packUrl, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(bytes.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  test("rejects a symlinked resource root", async () => {
    await fs.rename(packs, packs + "-original");
    await fs.symlink(packs + "-original", packs, process.platform === "win32" ? "junction" : "dir");
    expect((await request("/My%20pack.zip")).status).toBe(404);
  });

  test("generates encoded IPv4 and IPv6 URLs and rejects unsafe filenames", () => {
    const packsServer = new ResourcePackServer(packs);
    expect(packsServer.getPackUrl("My pack.zip", "127.0.0.1")).toBe("http://127.0.0.1:24464/My%20pack.zip");
    expect(packsServer.getPackUrl("My pack.zip", "::1")).toBe("http://[::1]:24464/My%20pack.zip");
    expect(() => packsServer.getPackUrl("../secret.zip", "127.0.0.1")).toThrow();
    expect(() => packsServer.getPackUrl("config.json", "127.0.0.1")).toThrow();
  });

});
