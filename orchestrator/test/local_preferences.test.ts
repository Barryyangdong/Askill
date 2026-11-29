import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {once} from "node:events";
import {createApiServer} from "../src/api.ts";
import {preference,savePreference,preferenceBackup,restorePreferences} from "../src/local_preferences.ts";
test("导出后经同一 HTTP 入口恢复跨过默认请求上限的合法备份",async t=>{
  const dataRoot=fs.mkdtempSync(path.join(os.tmpdir(),"askill-prefs-http-"));
  const token="isolated-preference-test";
  const server=createApiServer({repoRoot:path.resolve(".."),dataRoot,python:"python",node:process.execPath},{token});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
    fs.rmSync(dataRoot,{recursive:true,force:true});
  });
  for(const key of ["workbench","workspace","chart-settings"])savePreference(dataRoot,key,"测".repeat(32000),0);
  const address=server.address();
  assert.ok(address && typeof address==="object");
  const url=`http://127.0.0.1:${address.port}/preference-backup`;
  const headers={Authorization:"Bearer "+token,"Content-Type":"application/json"};
  const exported=await fetch(url,{headers});
  assert.equal(exported.status,200);
  const body=await exported.text();
  assert.ok(Buffer.byteLength(body)>256*1024);
  const restored=await fetch(url,{method:"POST",headers,body});
  assert.equal(restored.status,200);
  assert.equal(preference(dataRoot,"workbench").revision,2);
});
test("settings reject concurrent overwrite and validate restore before writing",()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"askill-prefs-"));
  try {
    savePreference(root,"workbench",{symbol:"600825"},0);
    assert.throws(()=>savePreference(root,"workbench",{symbol:"600519"},0));
    const backup=preferenceBackup(root);
    savePreference(root,"workbench",{symbol:"600519"},1);
    restorePreferences(root,backup);
    assert.deepEqual(preference(root,"workbench").value,{symbol:"600825"});
    assert.throws(()=>restorePreferences(root,{version:1,preferences:{workbench:{revision:1,value:"bad"},"../outside":{revision:0,value:{}}}}));
    assert.deepEqual(preference(root,"workbench").value,{symbol:"600825"});
    assert.ok(fs.existsSync(path.join(root,"preferences","before-restore.json")));
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
