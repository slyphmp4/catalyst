// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { commitAddonChanges } from "../../../main/lib/addon-transaction";

describe("add-on transactions", () => {
  let root: string, recovery: string, old: string, next: string, staged: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-addon-"));
    recovery = path.join(root, "recovery");
    await fs.mkdir(recovery);
    old = path.join(root, "old.jar");
    next = path.join(root, "new.jar");
    staged = path.join(recovery, "staged");
    await fs.writeFile(old, "old");
    await fs.writeFile(staged, "new");
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  test("replaces old file only when staged file is available", async () => {
    await commitAddonChanges([{previous: old, target: next, staged}], recovery, async () => {});
    expect(await fs.readFile(next, "utf8")).toBe("new");
    await expect(fs.stat(old)).rejects.toMatchObject({code: "ENOENT"});
    expect(await fs.readFile(path.join(recovery, "previous-0"), "utf8")).toBe("old");
  });
  test("rolls back same-name replacement on metadata failure", async () => {
    await expect(commitAddonChanges([{previous: old, target: old, staged}], recovery, async () => {
      throw new Error("metadata failed");
    })).rejects.toThrow("metadata failed");
    expect(await fs.readFile(old, "utf8")).toBe("old");
  });
  test("rejects collision with unmanaged files", async () => {
    await fs.writeFile(next, "unmanaged");
    await expect(commitAddonChanges([{previous: old, target: next, staged}], recovery, async () => {})).rejects.toThrow("Destination already exists");
    expect(await fs.readFile(old, "utf8")).toBe("old");
    expect(await fs.readFile(next, "utf8")).toBe("unmanaged");
  });
  test("leaves all existing files untouched if any download is missing", async () => {
    await expect(commitAddonChanges([{previous: old, target: next, staged}, {target: path.join(root, "dependency.jar"), staged: path.join(recovery, "missing")}], recovery, async () => {})).rejects.toThrow("Missing staged download");
    expect(await fs.readFile(old, "utf8")).toBe("old");
    await expect(fs.stat(next)).rejects.toMatchObject({code: "ENOENT"});
  });
  test("rolls back removal if metadata commit fails", async () => {
    await expect(commitAddonChanges([{previous: old}], recovery, async () => { throw new Error("write failed"); })).rejects.toThrow("write failed");
    expect(await fs.readFile(old, "utf8")).toBe("old");
  });
  test("rolls back a batch of dependencies and add-ons together", async () => {
    const dep = path.join(root, "dependency.jar");
    const depStaged = path.join(recovery, "dep");
    await fs.writeFile(depStaged, "dep");
    await expect(commitAddonChanges([{target: dep, staged: depStaged}, {previous: old, target: next, staged}], recovery, async () => { throw new Error("metadata failed"); })).rejects.toThrow("metadata failed");
    expect(await fs.readFile(old, "utf8")).toBe("old");
    await expect(fs.stat(dep)).rejects.toMatchObject({code: "ENOENT"});
    await expect(fs.stat(next)).rejects.toMatchObject({code: "ENOENT"});
  });
  test("rejects a hard-linked installed add-on without touching its original", async () => {
    const alias = path.join(root, "alias.jar");
    await fs.link(old, alias);
    await expect(commitAddonChanges([{previous: alias, target: next, staged}], recovery, async () => {})).rejects.toThrow("Not a regular file");
    expect(await fs.readFile(old, "utf8")).toBe("old");
    expect(await fs.readFile(alias, "utf8")).toBe("old");
    await expect(fs.stat(next)).rejects.toMatchObject({code: "ENOENT"});
  });

});
