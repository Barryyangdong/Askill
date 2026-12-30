/** 假上游:取数脚本换成一个读 cfg.json 的小脚本,每次真取数在 calls.log 里记一行(端点、代码、参数) */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ServiceContext } from "../../src/service.ts";

const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
export const FAKE_PY = "/usr/bin/python3";
const SCRIPT = String.raw`import json,sys,os,time
a=sys.argv; ep=a[a.index('--endpoint')+1] if '--endpoint' in a else os.path.basename(a[0])[:-3]; out=a[a.index('--out-dir')+1]
sym=a[a.index('--symbol')+1] if '--symbol' in a else ''
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'sym':sym,'args':args})+'\n')
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
def done(env,code=0): print(json.dumps(env)); sys.exit(code)
t=time.time()
while cfg.get('hold') and time.time()-t<15:
  time.sleep(0.02)
  try: cfg=json.load(open('cfg.json'))
  except ValueError: pass
at='%s|%s'%(ep,sym or args.get('date') or args.get('day') or '')
if ep=='tx_kline' and sym in cfg.get('bars',{}):
  ref='raw/extracted_k_%d.json'%os.getpid(); rows=cfg['bars'][sym]
  json.dump({'rows':[{'date':d,'open':c,'high':h,'low':l,'close':c,'volume':1} for d,c,h,l in rows]},open(os.path.join(out,ref),'w'))
  bar=cfg.get('today',{}).get(sym)
  done({'status':'partial' if bar else 'ok','extra':{'today_bar':bar},'evidence':[{'field':'kline_points','value':len(rows),'raw_ref':ref}]},2 if bar else 0)
if at in cfg.get('raw',{}):
  ref='raw/%s_%d.json'%(ep,os.getpid())
  json.dump(cfg['raw'][at],open(os.path.join(out,ref),'w'))
  done({'status':'ok','evidence':[{'field':'rows','value':1,'raw_ref':ref}]})
if ep=='tx_kline' and cfg.get('klines'):
  ref='raw/extracted_k_%d.json'%os.getpid()
  json.dump({'rows':[{'date':d,'close':1} for d in cfg['klines']]},open(os.path.join(out,ref),'w'))
  done({'status':'ok','evidence':[{'field':'kline_points','value':1,'raw_ref':ref}]})
rep=cfg.get('reply',{})
env=rep.get(at,rep.get(ep))
if env is None: done({'status':'failed','reason':'源站没回','evidence':[]},3)
done(env)
`;

/** hold:取数先卡住,去掉以后才回(上游很慢);bars:逐只日 K [日, 收, 高, 低];today:哪只今天那根还没拿到(late / unknown);raw:「端点|代码或日期」对应的源站原文 */
export interface FakeCfg { klines?: string[]; reply?: Record<string, unknown>; hold?: boolean; bars?: Record<string, [string, number, number, number][]>; today?: Record<string, string>; raw?: Record<string, unknown> }
export interface FakeCall { ep: string; sym: string; args: Record<string, unknown> }
export type FakeCtx = ServiceContext & { set: (c: FakeCfg) => void; calls: () => FakeCall[]; close: () => void };

export function fakeUpstream(cfg: FakeCfg = {}): FakeCtx {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "vra-up-"));
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  for (const f of ["fetch_endpoint", "fetch_announcements", "fetch_estimates", "fetch_financials"]) fs.writeFileSync(path.join(scripts, `${f}.py`), SCRIPT);
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot);
  const set = (c: FakeCfg) => fs.writeFileSync(path.join(repo, "cfg.json"), JSON.stringify(c));
  set(cfg);
  return {
    repoRoot: repo, dataRoot, python: FAKE_PY, node: process.execPath, set,
    calls: () => { try { return fs.readFileSync(path.join(repo, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as FakeCall); } catch { return []; } },
    close: () => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  };
}

/** 等到条件成立(后台补数做完),最多 20 秒 */
export async function until(ok: () => boolean | Promise<boolean>, what = "等的事"): Promise<void> {
  const end = Date.now() + 20_000;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`${what}没等到`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
