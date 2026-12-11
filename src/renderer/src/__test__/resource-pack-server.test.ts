// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import http from "http";
import os from "os";
import path from "path";
import { createResourcePackHandler, resolveResourcePackPath } from "../../../main/services/hosting/resource-pack-server";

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
    for (const url of ["/../secret.zip", "/%2e%2e/secret.zip", "/..%2fsecret.zip", "/..%5csecret.zip", "/%ZZ.zip", "/config.json", "/NUL.zip", "/file.zip%3Astream"]) {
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
});
