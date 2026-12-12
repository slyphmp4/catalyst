// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { replaceServerFiles } from "../../../main/lib/backup-restore";
import { acquireServerLifecycleLock, withServerLifecycleLock } from "../../../main/lib/server-lifecycle-lock";

describe("backup restoration", () => {
  let temp: string;
  let server: string;
  let staging: string;
  let recovery: string;
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-restore-"));
    server = path.join(temp, "server");
    staging = path.join(temp, "staging");
    recovery = path.join(temp, "recovery");
    await Promise.all([server, staging, recovery].map(dir => fs.mkdir(dir)));
    await fs.mkdir(path.join(server, "backups"));
    await fs.writeFile(path.join(server, "backups", "keep.zip"), "backup");
    await fs.writeFile(path.join(server, "world.dat"), "old world");
    await fs.writeFile(path.join(staging, "world.dat"), "new world");
    await fs.writeFile(path.join(staging, "server.properties"), "new config");
  });
  afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }); });

  test("replaces staged files and preserves backups and original files until commit", async () => {
    await replaceServerFiles(server, staging, recovery, "backups");
    expect(await fs.readFile(path.join(server, "world.dat"), "utf8")).toBe("new world");
    expect(await fs.readFile(path.join(recovery, "world.dat"), "utf8")).toBe("old world");
    expect(await fs.readFile(path.join(server, "backups", "keep.zip"), "utf8")).toBe("backup");
  });

  test("rolls back after a partial installation", async () => {
    let calls = 0;
    await expect(replaceServerFiles(server, staging, recovery, "backups", async (a, b) => {
      if (++calls === 3) throw new Error("simulated write failure");
      await fs.rename(a, b);
    })).rejects.toThrow("original server restored");
    expect(await fs.readFile(path.join(server, "world.dat"), "utf8")).toBe("old world");
    expect((await fs.readdir(server)).sort()).toEqual(["backups", "world.dat"]);
  });

  test("retains original data when rollback also fails", async () => {
    let calls = 0;
    await expect(replaceServerFiles(server, staging, recovery, "backups", async (a, b) => {
      if (++calls >= 3) throw new Error("simulated disk failure");
      await fs.rename(a, b);
    })).rejects.toThrow(recovery);
    expect(await fs.readFile(path.join(recovery, "world.dat"), "utf8")).toBe("old world");
  });

  test("rejects staged backups without touching the original", async () => {
    await fs.mkdir(path.join(staging, "BACKUPS"));
    await expect(replaceServerFiles(server, staging, recovery, "backups")).rejects.toThrow("reserved");
    expect(await fs.readFile(path.join(server, "world.dat"), "utf8")).toBe("old world");
  });

  test("serializes startup and restore for a server", () => {
    const release = acquireServerLifecycleLock("test-server");
    expect(release).not.toBeNull();
    try {
      expect(acquireServerLifecycleLock("test-server")).toBeNull();
    } finally { release?.(); }
    const next = acquireServerLifecycleLock("test-server");
    expect(next).not.toBeNull();
    next?.();
  });

  test("rejects conflicting file operations while a restore is locked", async () => {
    const release = acquireServerLifecycleLock("restore-test");
    let executed = false;
    try {
      const result = await withServerLifecycleLock("restore-test", async () => {
        executed = true;
        return { success: true };
      });
      expect(result.success).toBe(false);
      expect(executed).toBe(false);
      expect(await withServerLifecycleLock("another-server", async () => ({ success: true }))).toEqual({ success: true });
    } finally { release?.(); }
  });

  test("releases file operation locks even when an operation throws", async () => {
    const result = await withServerLifecycleLock("mutation-test", async () => { throw new Error("disk failure"); });
    expect(result).toEqual({ success: false, error: "disk failure" });
    expect(await withServerLifecycleLock("mutation-test", async () => ({ success: true }))).toEqual({ success: true });
  });

});
