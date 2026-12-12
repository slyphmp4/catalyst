// @vitest-environment node
import { expect, test, vi } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
vi.mock("electron", () => ({ app: { getPath: () => "unused-electron-profile" } }));
import { installManagedJavaRuntime, getJavaVersion, getRequiredJavaVersion } from "../../../main/lib/java-manager";

const exec = promisify(execFile);
const enabled = process.env.CATALYST_JAVA_LIVE_TEST === "1";

test.skipIf(!enabled)("installs checksum-verified Java 25 and initializes Minecraft 26.4", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-java-live-"));
  try {
    const runtimes = path.join(temp, "runtimes");
    const server = path.join(temp, "server");
    await fs.mkdir(server);
    let downloaded = 0;
    const bin = await installManagedJavaRuntime(25, runtimes, (stage, _percent, bytes) => {
      if (stage === "downloading" && bytes) downloaded = bytes;
    });
    expect(downloaded).toBeGreaterThan(0);
    expect(await getJavaVersion(bin)).toBe(25);
    expect(await fs.readdir(runtimes)).toEqual(["java-25"]);
    const cached = await installManagedJavaRuntime(25, runtimes, stage => {
      if (stage === "downloading") throw new Error("Existing runtime should not download again");
    });
    expect(cached).toBe(bin);
    const java = await exec(bin, ["-version"], { timeout: 15_000, windowsHide: true });
    console.log("Managed Java 25 installed and reused:", java.stderr.trim());

    const version = "26.4";
    const manifest = await fetch("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json", { signal: AbortSignal.timeout(30_000), redirect: "error" });
    expect(manifest.ok).toBe(true);
    const data = await manifest.json() as { versions: { id: string; url: string; sha1: string }[] };
    const entry = data.versions.find(item => item.id === version);
    if (!entry) throw new Error("Minecraft " + version + " not present in official manifest");
    const metadataUrl = new URL(entry.url);
    expect(["piston-meta.mojang.com", "launchermeta.mojang.com"]).toContain(metadataUrl.hostname);
    expect(metadataUrl.protocol).toBe("https:");
    const metadataResponse = await fetch(metadataUrl, { signal: AbortSignal.timeout(30_000), redirect: "error" });
    expect(metadataResponse.ok).toBe(true);
    const raw = Buffer.from(await metadataResponse.arrayBuffer());
    expect(crypto.createHash("sha1").update(raw).digest("hex")).toBe(entry.sha1);
    const metadata = JSON.parse(raw.toString("utf8")) as {
      id: string; javaVersion: { majorVersion: number };
      downloads: { server: { url: string; sha1: string; size: number } }
    };
    expect(metadata.id).toBe(version);
    expect(metadata.javaVersion.majorVersion).toBe(25);
    expect(await getRequiredJavaVersion(version)).toBe(25);
    const artifact = metadata.downloads.server;
    const jarUrl = new URL(artifact.url);
    expect(["piston-data.mojang.com", "launcher.mojang.com"]).toContain(jarUrl.hostname);
    expect(jarUrl.protocol).toBe("https:");
    expect(artifact.size).toBeLessThan(256 * 1024 ** 2);
    const jarResponse = await fetch(jarUrl, { signal: AbortSignal.timeout(120_000), redirect: "error" });
    expect(jarResponse.ok).toBe(true);
    const jar = Buffer.from(await jarResponse.arrayBuffer());
    expect(jar.length).toBe(artifact.size);
    expect(crypto.createHash("sha1").update(jar).digest("hex")).toBe(artifact.sha1);
    const jarPath = path.join(server, "server.jar");
    await fs.writeFile(jarPath, jar, { flag: "wx" });

    // Initialize server settings only. Do not accept the EULA or start a public server.
    const result = await exec(bin, ["-Xmx512M", "-jar", jarPath, "--initSettings", "nogui"], {
      cwd: server, timeout: 120_000, windowsHide: true, maxBuffer: 8 * 1024 ** 2
    });
    expect((await fs.stat(path.join(server, "server.properties"))).isFile()).toBe(true);
    expect(await fs.readFile(path.join(server, "eula.txt"), "utf8")).toMatch(/eula=false/);
    console.log("Verified official Minecraft", version, "server initialization using managed Java 25");
    console.log(result.stdout.trim().slice(-1500));
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
}, 900_000);
