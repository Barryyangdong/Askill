import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { applyLaunchd, launchAgentsDir, launchdLabel, launchdPlist, type LaunchdJob } from "../src/finance/player_sync_launchd.ts";
import { recordContest, syncAction, syncKey, syncStatus } from "../src/finance/player_sync.ts";

const job:LaunchdJob={label:launchdLabel("abc"),node:"/opt/node/bin/node",worker:"/repo/a&b/player_sync_worker.ts",
  dataRoot:"/data/<root>",repoRoot:"/repo/a&b",time:"16:05"};

test("Mac 定时任务：周一至周五按设定时间启动采集程序，路径按 XML 转义",()=>{
  const plist=launchdPlist(job);
  assert.match(plist,/<key>Label<\/key><string>ai\.askill\.player-sync\.abc<\/string>/);
  assert.match(plist,/<string>\/opt\/node\/bin\/node<\/string><string>\/repo\/a&amp;b\/player_sync_worker\.ts<\/string><string>scheduled<\/string><string>\/data\/&lt;root&gt;<\/string>/);
  const days=[...plist.matchAll(/<key>Weekday<\/key><integer>(\d)<\/integer><key>Hour<\/key><integer>16<\/integer><key>Minute<\/key><integer>5<\/integer>/g)].map(m=>m[1]);
  assert.deepEqual(days,["1","2","3","4","5"]);
  if(process.platform==="darwin"){
    const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),"askill-plist-")),"job.plist");
    fs.writeFileSync(file,plist);
    execFileSync("plutil",["-lint",file]);
    fs.rmSync(path.dirname(file),{recursive:true,force:true});
  }
});

test("Mac 定时任务：启用先卸旧再登记，关闭卸载并删文件，登记失败不留残余",async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"askill-agents-"));
  const calls:string[][]=[];
  const ok=async(args:string[])=>{calls.push(args);};
  const file=path.join(dir,job.label+".plist");
  try {
    await applyLaunchd(job,{dir,launchctl:ok,uid:501});
    assert.deepEqual(calls,[["bootout","gui/501/"+job.label],["bootstrap","gui/501",file]]);
    assert.equal(fs.statSync(file).mode & 0o777,0o644);
    calls.length=0;
    await applyLaunchd({...job,time:""},{dir,launchctl:ok,uid:501});
    assert.deepEqual(calls,[["bootout","gui/501/"+job.label]]);
    assert.equal(fs.existsSync(file),false);
    const refuse=async(args:string[])=>{if(args[0]==="bootstrap")throw new Error("denied");};
    await assert.rejects(applyLaunchd(job,{dir,launchctl:refuse,uid:501}),/denied/);
    assert.equal(fs.existsSync(file),false);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test("Mac 以当前用户登记定时入口，系统可启动且可撤销",{skip:process.platform!=="darwin"||process.env.ASKILL_TEST_LAUNCHD!=="1"},async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"askill-launchd-"));
  const ctx={repoRoot:path.resolve(fileURLToPath(new URL("../../",import.meta.url))),dataRoot:dir,python:"",node:process.execPath};
  const label=launchdLabel(syncKey(ctx));
  const target="gui/"+process.getuid!()+"/"+label;
  try {
    recordContest(ctx,"fixture","fixture",{userId:"10",paused:false});
    await syncAction(ctx,{action:"schedule",time:"18:30"});
    assert.equal(syncStatus(ctx).time,"18:30");
    assert.ok(fs.existsSync(path.join(launchAgentsDir(),label+".plist")));
    recordContest(ctx,"fixture","fixture",{paused:true}); // The OS smoke test never opens a website.
    execFileSync("launchctl",["kickstart",target]);
    let info="";
    for(let i=0;i<120;i++){
      await delay(500);
      info=execFileSync("launchctl",["print",target],{encoding:"utf8"});
      if(/runs = [1-9]/.test(info) && !/state = running/.test(info))break;
    }
    assert.match(info,/last exit code = 0/);
  } finally {
    await syncAction(ctx,{action:"schedule",time:""});
    assert.equal(fs.existsSync(path.join(launchAgentsDir(),label+".plist")),false);
    assert.throws(()=>execFileSync("launchctl",["print",target],{stdio:"ignore"}));
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
