// @vitest-environment node
import path from "path";
import fs from "fs/promises";
import os from "os";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "fs";

import { describe, expect, test } from "vitest";

import {
  getSafeExternalUrl,
  resolveSafeServerPath,
  renameWithoutOverwrite,
  sanitizeDownloadFileName,
  verifyBufferHash,
} from "../../../main/lib/safety";

describe("main process safety helpers", () => {
  test("allows only http and https external URLs", () => {
    expect(getSafeExternalUrl("https://example.com/docs")).toBe("https://example.com/docs");
    expect(getSafeExternalUrl("http://localhost:3000")).toBe("http://localhost:3000/");

    expect(getSafeExternalUrl("file:///C:/Windows/System32/calc.exe")).toBeNull();
    expect(getSafeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(getSafeExternalUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(getSafeExternalUrl("not a url")).toBeNull();
  });

  test("resolves relative server paths without allowing root, absolute, or traversal targets", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "catalyst-safety-"));
    try {

    expect(resolveSafeServerPath(root, "world/level.dat")).toBe(path.join(root, "world", "level.dat"));
    expect(resolveSafeServerPath(root, "world", { allowRoot: false })).toBe(path.join(root, "world"));
    expect(resolveSafeServerPath(root, "", { allowRoot: true })).toBe(root);

    expect(() => resolveSafeServerPath(root, "")).toThrow(/root/i);
    expect(() => resolveSafeServerPath(root, ".")).toThrow(/root/i);
    expect(() => resolveSafeServerPath(root, "..")).toThrow(/outside/i);
    expect(() => resolveSafeServerPath(root, "../outside")).toThrow(/outside/i);
    expect(() => resolveSafeServerPath(root, "C:/outside")).toThrow(/absolute/i);
    expect(() => resolveSafeServerPath(root, "..\\outside")).toThrow(/outside/i);
    expect(resolveSafeServerPath(root, "..config")).toBe(path.join(root, "..config"));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("rejects links and junctions to external directories, even for missing children", () => {
    const temp = mkdtempSync(path.join(os.tmpdir(), "catalyst-links-"));
    const root = path.join(temp, "server");
    const outside = path.join(temp, "outside");
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(path.join(outside, "config.yml"), "external");
    try {
      symlinkSync(outside, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
      expect(() => resolveSafeServerPath(root, "linked")).toThrow(/links|junctions/i);
      expect(() => resolveSafeServerPath(root, "linked/config.yml")).toThrow(/links|junctions/i);
      expect(() => resolveSafeServerPath(root, "linked/new.yml")).toThrow(/links|junctions/i);
      expect(() => resolveSafeServerPath(path.join(root, "linked"), "config.yml")).toThrow(/links|junctions/i);
      expect(resolveSafeServerPath(root, "new.yml")).toBe(path.join(root, "new.yml"));
    } finally { rmSync(temp, { recursive: true, force: true }); }
  });

  test("rejects a regular file as the server root", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "catalyst-root-"));
    try {
      const file = path.join(root, "not-a-directory");
      writeFileSync(file, "data");
      expect(() => resolveSafeServerPath(file, "", { allowRoot: true })).toThrow(/directory/i);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("renames files without overwriting existing files or directories", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-rename-"));
    try {
      const source = path.join(root, "source.txt");
      const existing = path.join(root, "existing.txt");
      const directory = path.join(root, "directory");
      const dest = path.join(root, "renamed.txt");
      await fs.writeFile(source, "original");
      await fs.writeFile(existing, "do not replace");
      await fs.mkdir(directory);
      await expect(renameWithoutOverwrite(source, existing)).rejects.toThrow("Destination already exists");
      await expect(renameWithoutOverwrite(source, directory)).rejects.toThrow("Destination already exists");
      expect(await fs.readFile(source, "utf8")).toBe("original");
      expect(await fs.readFile(existing, "utf8")).toBe("do not replace");
      await renameWithoutOverwrite(source, source);
      await renameWithoutOverwrite(source, dest);
      expect(await fs.readFile(dest, "utf8")).toBe("original");
      await expect(fs.stat(source)).rejects.toMatchObject({code: "ENOENT"});
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  test("accepts only plain download filenames", () => {
    expect(sanitizeDownloadFileName("Plugin-1.0.0.jar")).toBe("Plugin-1.0.0.jar");

    expect(() => sanitizeDownloadFileName("")).toThrow(/filename/i);
    expect(() => sanitizeDownloadFileName(".")).toThrow(/filename/i);
    expect(() => sanitizeDownloadFileName("../Plugin.jar")).toThrow(/filename/i);
    expect(() => sanitizeDownloadFileName("plugins/Plugin.jar")).toThrow(/filename/i);
    expect(() => sanitizeDownloadFileName("C:/temp/Plugin.jar")).toThrow(/filename/i);
    for (const name of ["NUL.jar", "COM1", "config.yml:stream", "foo.", "foo ", "foo?.jar"]) {
      expect(() => sanitizeDownloadFileName(name)).toThrow(/filename/i);
    }
  });

  test("verifies expected download hashes", () => {
    const content = Buffer.from("hello");

    expect(verifyBufferHash(content, "sha1", "aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d")).toBe(true);
    expect(verifyBufferHash(content, "sha1", "0000000000000000000000000000000000000000")).toBe(false);
    expect(verifyBufferHash(content, "sha512", undefined)).toBe(true);
    expect(verifyBufferHash(content, "sha1", "")).toBe(false);
    expect(verifyBufferHash(content, "sha1", " ")).toBe(false);
    expect(verifyBufferHash(content, "sha1", "aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434dzz")).toBe(false);
  });
});
