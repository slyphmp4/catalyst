// @vitest-environment node
import { expect,test,vi } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { spawn, type ChildProcess } from "child_process";
import net from "net";
vi.mock("electron",()=>({app:{getPath:()=>"unused-electron-profile"}}));
import { installManagedJavaRuntime } from "../../../main/lib/java-manager";
import { listServerVersions } from "../../../main/lib/server-version-catalog";
import { resolveVelocityDownload,downloadVelocityArtifact } from "../../../main/lib/velocity-download";
import { initializeVelocityConfig,readVelocityConnection,selectVelocityPort } from "../../../main/lib/velocity-config";
import { isVelocityListeningLine,isVelocityReadyLine } from "../../../main/lib/startup-policy";
import { velocityJavaArgs,velocityJavaMajor,parseVelocityPlayerCount } from "@shared/velocity-policy";
import { searchModrinthProjects,listModrinthVersions,installModrinthProject,removeModrinthInstall } from "../../../main/lib/modrinth";

const live=process.env.CATALYST_VELOCITY_LIVE_TEST==="1";
function delay(ms:number) { return new Promise<void>(resolve=>setTimeout(resolve,ms)); }
async function until(predicate:()=>boolean,ms:number,log:()=>string) {
 const end=Date.now()+ms;
 while (Date.now()<end) {if(predicate())return;await delay(100);}
 throw new Error("Timed out: "+log().slice(-8000));
}
async function canConnect(port:number) {
 return new Promise<boolean>(resolve=>{
   const socket=net.createConnection({host:"127.0.0.1",port});
   socket.setTimeout(3000);
   socket.once("connect",()=>{socket.destroy();resolve(true);});
   socket.once("error",()=>{socket.destroy();resolve(false);});
   socket.once("timeout",()=>{socket.destroy();resolve(false);});
 });
}

test.skipIf(!live)("real official Velocity artifact, local startup, glist, shutdown and real Velocity plugin",async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),"catalyst-velocity-live-"));
 let child:ChildProcess|undefined;
 let exited=false;
 let code:number|null=null;
 let output="";
 try {
  const root=path.join(temp,"proxy");
  await fs.mkdir(root);
  const catalog=await listServerVersions("Velocity");
  const version=catalog.versions.find(v=>!v.endsWith("-SNAPSHOT"));
  if(!version)throw new Error("No stable Velocity release");
  const artifact=await resolveVelocityDownload(version);
  const jar=path.join(root,"velocity.jar");
  await downloadVelocityArtifact(artifact,jar);
  const port=await selectVelocityPort(new Set());
  await initializeVelocityConfig(root,jar,port);
  expect(await readVelocityConnection(root)).toMatchObject({host:"127.0.0.1",port});
  const java=await installManagedJavaRuntime(velocityJavaMajor(version),path.join(temp,"runtimes"),()=>{});
  child=spawn(java,velocityJavaArgs(1024,"velocity.jar"),{cwd:root,stdio:["pipe","pipe","pipe"],windowsHide:true,env:{...process.env}});
  let error="";
  child.on("error",e=>{error=e.message;});
  child.once("close",c=>{exited=true;code=c;});
  child.stdout?.on("data",b=>{output+=String(b);});
  child.stderr?.on("data",b=>{output+=String(b);});
  await until(()=>output.split(/\r?\n/).some(isVelocityListeningLine)&&output.split(/\r?\n/).some(isVelocityReadyLine)||exited||!!error,120000,()=>output+error);
  expect(error).toBe("");
  expect(exited,output).toBe(false);
  expect(await canConnect(port)).toBe(true);
  child.stdin?.write("glist\n");
  await until(()=>output.split(/\r?\n/).some(line=>parseVelocityPlayerCount(line)===0)||exited,15000,()=>output);
  expect(output.split(/\r?\n/).some(line=>parseVelocityPlayerCount(line)===0),output).toBe(true);
  child.stdin?.write("shutdown\n");
  await until(()=>exited,20000,()=>output);
  expect(code,output).toBe(0);
  expect(await canConnect(port)).toBe(false);
  console.log("Verified real Velocity",version,"build",artifact.build,"local boot, player count and graceful shutdown");
  const results=await searchModrinthProjects({query:"LuckPerms",projectType:"plugin",loader:"velocity"});
  expect(results.hits.length).toBeGreaterThan(0);
  expect(results.hits.every(hit=>hit.categories?.includes("velocity"))).toBe(true);
  const project=results.hits.find(hit=>hit.slug==="luckperms");
  if(!project)throw new Error("LuckPerms Velocity project not found");
  const versions=await listModrinthVersions(project.projectId,"velocity");
  expect(versions.length).toBeGreaterThan(0);
  expect(versions.every(v=>v.loaders.includes("velocity"))).toBe(true);
  const chosen=versions.find(v=>v.versionType==="release")??versions[0];
  const installed=await installModrinthProject(root,{projectId:project.projectId,projectType:"plugin",loader:"velocity",versionId:chosen.id,title:project.title});
  expect(installed.success,installed.error).toBe(true);
  expect(installed.entry?.loader).toBe("velocity");
  expect((await fs.stat(path.join(root,"plugins",installed.entry!.fileName))).isFile()).toBe(true);
  const removed=await removeModrinthInstall(root,project.projectId);
  expect(removed.success,removed.error).toBe(true);
  console.log("Verified actual Velocity plugin download, descriptor and removal");
 } finally {
  if(child&&!exited) {child.kill("SIGKILL");await until(()=>exited,10000,()=>output).catch(()=>{});}
  await fs.rm(temp,{recursive:true,force:true});
 }
},900000);
