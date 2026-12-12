// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import path from "path";
import os from "os";
import AdmZip from "adm-zip";
import { installNgrokArchive } from "../../../main/lib/ngrok-archive";

describe("ngrok archive installation", () => {
  let root: string, dest: string, archive: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-ngrok-"));
    dest = path.join(root, "install");
    archive = path.join(root, "ngrok.zip");
    await fs.mkdir(dest);
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  function createArchive(entries: Record<string, string>) {
    const zip = new AdmZip();
    for (const [name, content] of Object.entries(entries)) zip.addFile(name, Buffer.from(content));
    zip.writeZip(archive);
  }

  test("extracts only the requested executable, not unrelated archive entries", async () => {
    createArchive({ "ngrok": "binary", "config/overwrite.yml": "unexpected", "README": "text" });
    await installNgrokArchive(archive, dest, "ngrok");
    expect(await fs.readdir(dest)).toEqual(["ngrok"]);
    expect(await fs.readFile(path.join(dest, "ngrok"), "utf8")).toBe("binary");
    if (process.platform !== "win32") expect((await fs.stat(path.join(dest, "ngrok"))).mode & 0o111).toBe(0o111);
  });

  test("supports the Windows executable filename", async () => {
    createArchive({ "ngrok.exe": "windows binary" });
    await installNgrokArchive(archive, dest, "ngrok.exe");
    expect(await fs.readFile(path.join(dest, "ngrok.exe"), "utf8")).toBe("windows binary");
  });

  test("rejects a missing or empty executable without publishing files", async () => {
    createArchive({ "other.exe": "other" });
    await expect(installNgrokArchive(archive, dest, "ngrok.exe")).rejects.toThrow("expected ngrok binary");
    createArchive({ "ngrok.exe": "" });
    await expect(installNgrokArchive(archive, dest, "ngrok.exe")).rejects.toThrow("Invalid ngrok binary entry");
    expect(await fs.readdir(dest)).toEqual([]);
  });

  test("preserves an existing binary and cleans staging on collision", async () => {
    createArchive({ "ngrok": "new" });
    await fs.writeFile(path.join(dest, "ngrok"), "old");
    await expect(installNgrokArchive(archive, dest, "ngrok")).rejects.toMatchObject({code: "EEXIST"});
    expect(await fs.readFile(path.join(dest, "ngrok"), "utf8")).toBe("old");
    expect(await fs.readdir(dest)).toEqual(["ngrok"]);
  });
});
