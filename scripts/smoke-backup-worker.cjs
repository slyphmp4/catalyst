const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const AdmZip = require("adm-zip");

function runWorker(workerPath, workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData });
    const messages = [];
    let failure;
    const timeout = setTimeout(() => {
      failure = new Error("Compiled backup worker timed out");
      void worker.terminate().catch(reject);
    }, 30_000);
    worker.on("message", message => messages.push(message));
    worker.on("error", error => { failure = error; });
    worker.once("exit", code => {
      clearTimeout(timeout);
      if (failure) reject(failure);
      else resolve({ code, messages });
    });
  });
}

async function main() {
  const workerPath = path.resolve(__dirname, "../out/main/backup-worker.js");
  await fs.access(workerPath);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-built-worker-"));
  try {
    const serverPath = path.join(temp, "server");
    const excludeDir = path.join(serverPath, "backups");
    const zipPath = path.join(temp, "success.zip");
    await fs.mkdir(path.join(serverPath, "world", "empty"), { recursive: true });
    await fs.mkdir(excludeDir);
    await fs.writeFile(path.join(serverPath, "world", "level.dat"), "disposable world");
    await fs.writeFile(path.join(serverPath, "server.properties"), "motd=smoke");
    await fs.writeFile(path.join(excludeDir, "previous.zip"), "excluded");

    const result = await runWorker(workerPath, { serverPath, zipPath, excludeDir });
    assert.equal(result.code, 0, JSON.stringify(result.messages));
    assert.equal(result.messages.filter(message => message.type === "error").length, 0);
    const completed = result.messages.filter(message => message.type === "complete");
    assert.equal(completed.length, 1);
    assert.equal(completed[0].data.size, (await fs.stat(zipPath)).size);
    const zip = new AdmZip(zipPath);
    assert.equal(zip.readAsText("world/level.dat"), "disposable world");
    assert.equal(zip.readAsText("server.properties"), "motd=smoke");
    assert.equal(zip.getEntry("world/empty/")?.isDirectory, true);
    assert.equal(zip.getEntries().some(entry => entry.entryName.startsWith("backups/")), false);
    console.log("Compiled backup worker: success ZIP verified");

    await fs.symlink(excludeDir, path.join(serverPath, "unsafe-link"), process.platform === "win32" ? "junction" : "dir");
    const rejectedPath = path.join(temp, "rejected.zip");
    const rejected = await runWorker(workerPath, { serverPath, zipPath: rejectedPath, excludeDir });
    assert.notEqual(rejected.code, 0);
    assert.equal(rejected.messages.some(message => message.type === "complete"), false);
    assert.equal(rejected.messages.some(message => message.type === "error"), true);
    await assert.rejects(fs.stat(rejectedPath), { code: "ENOENT" });
    console.log("Compiled backup worker: unsafe linked source rejected");
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
