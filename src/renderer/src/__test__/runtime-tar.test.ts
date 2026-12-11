// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { gzipSync } from "zlib";
import { execFile } from "child_process";
import { promisify } from "util";
import { extractRuntimeTar } from "../../../main/lib/runtime-tar";

type Item = { name: string; body?: string; type?: string; link?: string };
function tarFixture(items: Item[]): Buffer {
  const blocks: Buffer[] = [];
  for (const item of items) {
    const body = Buffer.from(item.body ?? "");
    const header = Buffer.alloc(512);
    header.write(item.name, 0, 100, "utf8");
    header.write("0000755\0", 100, "ascii");
    header.write("0000000\0", 108, "ascii");
    header.write("0000000\0", 116, "ascii");
    header.write(body.length.toString(8).padStart(11, "0") + "\0", 124, "ascii");
    header.write("00000000000\0", 136, "ascii");
    header.fill(32, 148, 156);
    header.write(item.type ?? "0", 156, "ascii");
    if (item.link) header.write(item.link, 157, 100, "utf8");
    header.write("ustar\0", 257, "ascii");
    header.write("00", 263, "ascii");
    const sum = header.reduce((a, n) => a + n, 0);
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
    blocks.push(header, body, Buffer.alloc((512 - body.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

describe("Java runtime tar extraction", () => {
  let root: string, dest: string, archive: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-runtime-"));
    dest = path.join(root, "jdk");
    archive = path.join(root, "jdk.tar.gz");
    await fs.mkdir(dest);
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  test("extracts regular executable files and directories", async () => {
    await fs.writeFile(archive, tarFixture([{name: "jdk/bin/", type: "5"}, {name: "jdk/bin/java", body: "binary"}]));
    await extractRuntimeTar(archive, dest);
    const executable = path.join(dest, "jdk/bin/java");
    expect(await fs.readFile(executable, "utf8")).toBe("binary");
    if (process.platform !== "win32") expect((await fs.stat(executable)).mode & 0o111).toBe(0o111);
  });

  test("rejects escaping paths without touching the outside file", async () => {
    await fs.writeFile(path.join(root, "outside"), "original");
    await fs.writeFile(archive, tarFixture([{name: "../outside", body: "bad"}]));
    await expect(extractRuntimeTar(archive, dest)).rejects.toThrow();
    expect(await fs.readFile(path.join(root, "outside"), "utf8")).toBe("original");
  });

  test("rejects links outside the runtime directory", async () => {
    await fs.writeFile(archive, tarFixture([{name: "link", type: "2", link: "../outside"}]));
    await expect(extractRuntimeTar(archive, dest)).rejects.toThrow("Unsafe runtime archive link");
  });

  test("supports internal hard links, including links before their targets", async () => {
    await fs.writeFile(archive, tarFixture([{name: "alias", type: "1", link: "jdk/lib/data"}, {name: "jdk/lib/data", body: "data"}]));
    await extractRuntimeTar(archive, dest);
    expect(await fs.readFile(path.join(dest, "alias"), "utf8")).toBe("data");
  });

  test.skipIf(process.platform === "win32")("supports internal relative symbolic links", async () => {
    await fs.writeFile(archive, tarFixture([{name: "jdk/lib/alias", type: "2", link: "../data"}, {name: "jdk/data", body: "data"}]));
    await extractRuntimeTar(archive, dest);
    expect(await fs.readFile(path.join(dest, "jdk/lib/alias"), "utf8")).toBe("data");
  });

  test("rejects link chains and duplicate file writes", async () => {
    await fs.writeFile(archive, tarFixture([{name: "alias", type: "2", link: "second"}, {name: "second", type: "2", link: "data"}, {name: "data", body: "data"}]));
    await expect(extractRuntimeTar(archive, dest)).rejects.toThrow();
    await fs.rm(dest, {recursive: true, force: true});
    await fs.mkdir(dest);
    await fs.writeFile(archive, tarFixture([{name: "data", body: "one"}, {name: "data", body: "two"}]));
    await expect(extractRuntimeTar(archive, dest)).rejects.toThrow();
    expect(await fs.readFile(path.join(dest, "data"), "utf8")).toBe("one");
  });

  test.skipIf(!process.env.CATALYST_JDK_ARCHIVE)("extracts a genuine vendor JDK and starts its Java executable", async () => {
    const input = process.env.CATALYST_JDK_ARCHIVE!;
    const major = process.env.CATALYST_JDK_MAJOR;
    if (!major || !/^[0-9]+$/.test(major)) throw new Error("Missing expected Java major");
    await extractRuntimeTar(input, dest);
    const roots = await fs.readdir(dest, { withFileTypes: true });
    const homes = roots.filter(entry => entry.isDirectory());
    expect(homes).toHaveLength(1);
    const java = path.join(dest, homes[0].name, "bin", "java");
    const result = await promisify(execFile)(java, ["-version"], { timeout: 15_000 });
    expect(result.stderr + result.stdout).toMatch(new RegExp('version "' + major + '(?:[."]|-)'));
  }, 300_000);

});
