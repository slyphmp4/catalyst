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
  assertRegularServerFile,
  copyWithoutOverwrite,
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

  test("rejects hard-linked files in reads and copies", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-hardlink-"));
    try {
      const original = path.join(root, "original.txt");
      const linked = path.join(root, "linked.txt");
      await fs.writeFile(original, "original");
      await fs.link(original, linked);
      await expect(assertRegularServerFile(linked)).rejects.toThrow("multiply-linked");
      await expect(copyWithoutOverwrite(linked, path.join(root, "copy.txt"))).rejects.toThrow("multiply-linked");
      expect(await fs.readFile(original, "utf8")).toBe("original");
      await expect(fs.stat(path.join(root, "copy.txt"))).rejects.toMatchObject({code: "ENOENT"});
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  test("publishes complete directory copies and preserves an existing destination", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-copy-"));
    try {
      const source = path.join(root, "source");
      const destination = path.join(root, "destination");
      await fs.mkdir(source);
      await fs.writeFile(path.join(source, "level.dat"), "world");
      await copyWithoutOverwrite(source, destination);
      expect(await fs.readFile(path.join(destination, "level.dat"), "utf8")).toBe("world");
      await fs.writeFile(path.join(source, "level.dat"), "changed");
      await expect(copyWithoutOverwrite(source, destination)).rejects.toThrow("Destination already exists");
      expect(await fs.readFile(path.join(destination, "level.dat"), "utf8")).toBe("world");
      expect((await fs.readdir(root)).sort()).toEqual(["destination", "source"]);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  test("does not leave a partial directory copy if a nested link is rejected", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-copy-failure-"));
    try {
      const source = path.join(root, "source");
      const external = path.join(root, "external");
      const destination = path.join(root, "destination");
      await fs.mkdir(source);
      await fs.mkdir(external);
      await fs.writeFile(path.join(source, "a.txt"), "valid");
      await fs.symlink(external, path.join(source, "z-link"), process.platform === "win32" ? "junction" : "dir");
      await expect(copyWithoutOverwrite(source, destination)).rejects.toThrow("non-regular");
      await expect(fs.stat(destination)).rejects.toMatchObject({code: "ENOENT"});
      expect((await fs.readdir(root)).sort()).toEqual(["external", "source"]);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  test("accepts only plain download filenames", () => {
    expect(sanitizeDownloadFileName("Plugin-1.0.0.jar")).toBe("Plugin-1.0.0.jar");

    expect(() => sanitizeDownloadFileName("")).toThrow(/filename/i);
    expect(() => sanitizeDownloadFileName(".")).toThrow(/filename/i);
    expect(() => sanitizeDownloadFileName("../Plugin.jar")).toThrow(/filename/i);
    expect(() => sanitizeDownloadFileName("plugins/Plugin.jar")).toThrow(/filename/i);
    expect(() => sanitizeDownloadFileName("C:/temp/Plugin.jar")).toThrow(/filename/i);
    for (const name of ["NUL.jar", "NUL .jar", "COM1", "config.yml:stream", "foo.", "foo ", "foo?.jar"]) {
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
