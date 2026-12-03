// macOS counterpart of player_sync_schedule.ps1: a per-user LaunchAgent that runs the
// sync worker on weekdays. launchd starts a run missed during sleep once the Mac wakes.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

export interface LaunchdJob {label:string;node:string;worker:string;dataRoot:string;repoRoot:string;time:string}
export type Launchctl = (args:string[]) => Promise<unknown>;

export const launchdLabel = (key:string) => "ai.askill.player-sync."+key;
export const launchAgentsDir = () => path.join(os.homedir(),"Library","LaunchAgents");

const xml = (value:string) => value.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"})[c]!);
const str = (value:string) => "<string>"+xml(value)+"</string>";

export function launchdPlist(job:LaunchdJob) {
  const [hour,minute]=job.time.split(":").map(Number);
  // Weekday 1–5 is Monday–Friday, matching the Windows trigger.
  const days=[1,2,3,4,5].map(d=>`<dict><key>Weekday</key><integer>${d}</integer><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>`).join("");
  return '<?xml version="1.0" encoding="UTF-8"?>\n'+
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'+
    '<plist version="1.0"><dict>'+
    "<key>Label</key>"+str(job.label)+
    "<key>ProgramArguments</key><array>"+[job.node,job.worker,"scheduled",job.dataRoot,job.repoRoot].map(str).join("")+"</array>"+
    "<key>WorkingDirectory</key>"+str(job.repoRoot)+
    "<key>StartCalendarInterval</key><array>"+days+"</array>"+
    // The worker records progress and failures in the store; launchd output is discarded.
    "<key>StandardOutPath</key><string>/dev/null</string><key>StandardErrorPath</key><string>/dev/null</string>"+
    "</dict></plist>\n";
}

const defaultLaunchctl:Launchctl = args => promisify(execFile)("launchctl",args,{timeout:15000});

/** Registers the job for the logged-in user, or removes it when time is empty. */
export async function applyLaunchd(job:LaunchdJob,{dir=launchAgentsDir(),launchctl=defaultLaunchctl,uid=process.getuid?.() ?? 0}:{dir?:string;launchctl?:Launchctl;uid?:number}={}) {
  const file=path.join(dir,job.label+".plist");
  const domain="gui/"+uid;
  // Unload any earlier registration first; it is absent on the first run.
  await launchctl(["bootout",domain+"/"+job.label]).catch(()=>{});
  if(!job.time){fs.rmSync(file,{force:true});return;}
  fs.mkdirSync(dir,{recursive:true});
  // launchd refuses agents that other users can modify.
  fs.writeFileSync(file,launchdPlist(job),{mode:0o644});
  fs.chmodSync(file,0o644);
  try {await launchctl(["bootstrap",domain,file]);}
  catch(e){fs.rmSync(file,{force:true});throw e;}
}
