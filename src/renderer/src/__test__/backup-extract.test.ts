// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import AdmZip from "adm-zip";
import { extractBackupArchive } from "../../../main/lib/backup-extract";
import { createBackupArchive } from "../../../main/lib/backup-archive";

describe("backup extraction", () => {
  let temp: string, source: string, stage: string, archive: string;
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-extract-"));
    source = path.join(temp, "server");
    stage = path.join(temp, "stage");
    archive = path.join(temp, "archive.zip");
    await fs.mkdir(source);
    await fs.mkdir(stage);
    await fs.writeFile(path.join(source, "level.dat"), "original");
  });
  afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }); });

  function zipEntries(entries: Record<string, string>) {
    const zip = new AdmZip();
    for (const [name, content] of Object.entries(entries)) zip.addFile(name, Buffer.from(content));
    zip.writeZip(archive);
  }

  test("round trips real backup data, empty files and directories", async () => {
    await fs.mkdir(path.join(source, "empty"));
    await fs.writeFile(path.join(source, "zero"), "");
    await createBackupArchive(source, archive, "backups");
    await extractBackupArchive(archive, stage);
    expect(await fs.readFile(path.join(stage, "level.dat"), "utf8")).toBe("original");
    expect(await fs.readFile(path.join(stage, "zero"), "utf8")).toBe("");
    expect(await fs.readdir(path.join(stage, "empty"))).toEqual([]);
  });

  test("rejects reserved backup directories and Windows device names", async () => {
    zipEntries({ "BACKUPS/snapshot.zip": "bad" });
    await expect(extractBackupArchive(archive, stage)).rejects.toThrow();
    zipEntries({ "NUL.jar": "bad" });
    await expect(extractBackupArchive(archive, stage)).rejects.toThrow();
    expect(await fs.readdir(stage)).toEqual([]);
  });

  test("rejects case collisions in implicit directories", async () => {
    zipEntries({ "World/a": "a", "world/b": "b" });
    await expect(extractBackupArchive(archive, stage)).rejects.toThrow("Conflicting backup path");
    expect(await fs.readFile(path.join(source, "level.dat"), "utf8")).toBe("original");
  });

  test("rejects a wrong CRC even when the archive can be opened", async () => {
    zipEntries({ "level.dat": "new world" });
    const data = await fs.readFile(archive);
    const central = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(central).toBeGreaterThanOrEqual(0);
    data.writeUInt32LE((data.readUInt32LE(central + 16) ^ 1) >>> 0, central + 16);
    await fs.writeFile(archive, data);
    await expect(extractBackupArchive(archive, stage)).rejects.toThrow("CRC or size mismatch");
    expect(await fs.readFile(path.join(source, "level.dat"), "utf8")).toBe("original");
  });

  test("rejects a truncated archive before touching live files", async () => {
    zipEntries({ "level.dat": "new world" });
    const data = await fs.readFile(archive);
    await fs.writeFile(archive, data.subarray(0, data.length - 22));
    await expect(extractBackupArchive(archive, stage)).rejects.toThrow();
    expect(await fs.readFile(path.join(source, "level.dat"), "utf8")).toBe("original");
  });

  test("rejects a symbolic link entry", async () => {
    zipEntries({ "alias": "../outside" });
    const data = await fs.readFile(archive);
    const central = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    data.writeUInt32LE((0xa1ff << 16) >>> 0, central + 38);
    await fs.writeFile(archive, data);
    await expect(extractBackupArchive(archive, stage)).rejects.toThrow("Unsupported backup entry");
    expect(await fs.readdir(stage)).toEqual([]);
  });
});
