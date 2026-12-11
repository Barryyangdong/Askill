import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {beginProgress,progressOf,resetGuidedProgressForTest} from '../src/guided_progress.ts';
const tmpRoot=(t:{after:(fn:()=>void)=>void})=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'askill-guided-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
test('progress rejects overlapping sessions and isolates roots without retaining inputs',async t=>{
 const a=tmpRoot(t),b=tmpRoot(t);
 const update=await beginProgress(a,'sample','session-1');
 await assert.rejects(beginProgress(a,'sample','session-1'));
 await update('execute');assert.equal((await progressOf(a,'sample','session-1'))?.phase,'execute');
 assert.equal(await progressOf(b,'sample','session-1'),null);
 await update('complete');assert.equal((await progressOf(a,'sample','session-1'))?.phase,'complete');
 await (await beginProgress(a,'sample','session-1'))('cancelled');
 await assert.rejects(progressOf(a,'sample','../outside'));
 assert.deepEqual(Object.keys((await progressOf(a,'sample','session-1'))!).sort(),['phase','started_at','updated_at']);
});
test('another process sees the progress and cannot start the same session while it runs',async t=>{
 const root=tmpRoot(t);
 const update=await beginProgress(root,'sample','s-2');
 await update('plan');
 resetGuidedProgressForTest(); // 换成「另一个进程」:只能从共享存储读
 assert.equal((await progressOf(root,'sample','s-2'))?.phase,'plan');
 await assert.rejects(beginProgress(root,'sample','s-2'),/already running/);
 const [x,y]=await Promise.allSettled([beginProgress(root,'sample','s-3'),beginProgress(root,'sample','s-3')]);
 assert.equal([x,y].filter(r=>r.status==='fulfilled').length,1,'同一会话两边同时开始只有一个能进');
 await update('complete');
 resetGuidedProgressForTest();
 assert.equal((await progressOf(root,'sample','s-2'))?.phase,'complete');
 await (await beginProgress(root,'sample','s-2'))('failed');
});
