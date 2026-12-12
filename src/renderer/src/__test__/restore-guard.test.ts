// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { assertNoPendingRestore, markRestorePending, clearPendingRestore } from "../../../main/lib/restore-guard";

describe("interrupted restore guard", () => {
  let temp: string, server: string, staging: string, recovery: string;
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-restore-guard-"));
    server = path.join(temp, "server");
    staging = path.join(temp, "staging");
    recovery = path.join(temp, "recovery");
    await fs.mkdir(path.join(server, "backups"), { recursive: true });
    await fs.mkdir(staging);
    await fs.mkdir(recovery);
  });
  afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }); });

  test("persists recovery paths and prevents startup until explicitly cleared", async () => {
    await expect(assertNoPendingRestore(server)).resolves.toBeUndefined();
    const marker = await markRestorePending(server, staging, recovery);
    expect(JSON.parse(await fs.readFile(marker, "utf8"))).toMatchObject({ serverPath: server, stagingPath: staging, recoveryPath: recovery });
    await expect(assertNoPendingRestore(server)).rejects.toThrow("Unfinished server restore");
    await clearPendingRestore(marker);
    await expect(assertNoPendingRestore(server)).resolves.toBeUndefined();
  });

  test("never replaces a previous unfinished restore record", async () => {
    const marker = await markRestorePending(server, staging, recovery);
    const original = await fs.readFile(marker, "utf8");
    await expect(markRestorePending(server, staging + "-new", recovery + "-new")).rejects.toMatchObject({ code: "EEXIST" });
    expect(await fs.readFile(marker, "utf8")).toBe(original);
  });

  test("blocks a corrupt or empty marker rather than assuming recovery completed", async () => {
    const marker = await markRestorePending(server, staging, recovery);
    await fs.writeFile(marker, "");
    await expect(assertNoPendingRestore(server)).rejects.toThrow("Unfinished server restore");
  });

  test("allows a server with no backup directory yet", async () => {
    await fs.rm(path.join(server, "backups"), { recursive: true, force: true });
    await expect(assertNoPendingRestore(server)).resolves.toBeUndefined();
  });
});
