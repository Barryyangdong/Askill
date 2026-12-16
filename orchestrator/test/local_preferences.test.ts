import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {once} from "node:events";
import {createApiServer} from "../src/api.ts";
import {preference,savePreference,preferenceBackup,restorePreferences} from "../src/local_preferences.ts";
import {setUserStoreBackend,userStore} from "../src/user_store.ts";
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
  for(const key of ["workbench","workspace","chart-settings"])await savePreference(dataRoot,key,"测".repeat(32000),0);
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
  assert.equal((await preference(dataRoot,"workbench")).revision,2);
});
test("settings reject concurrent overwrite and validate restore before writing",async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"askill-prefs-"));
  try {
    await savePreference(root,"workbench",{symbol:"600825"},0);
    await assert.rejects(savePreference(root,"workbench",{symbol:"600519"},0));
    const backup=await preferenceBackup(root);
    await savePreference(root,"workbench",{symbol:"600519"},1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,"preferences","workbench.json.backup"),"utf8")),{revision:1,value:{symbol:"600825"}});
    await restorePreferences(root,backup);
    assert.deepEqual((await preference(root,"workbench")).value,{symbol:"600825"});
    await assert.rejects(restorePreferences(root,{version:1,preferences:{workbench:{revision:1,value:"bad"},"../outside":{revision:0,value:{}}}}));
    assert.deepEqual((await preference(root,"workbench")).value,{symbol:"600825"});
    assert.ok(fs.existsSync(path.join(root,"preferences","before-restore.json")));
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test("同时保存同一版本:只有一个成功",async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"askill-prefs-race-"));
  try {
    const results=await Promise.allSettled(Array.from({length:6},(_,i)=>savePreference(root,"workspace",{i},0)));
    assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
    assert.equal((await preference(root,"workspace")).revision,1);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test("换一个存储:读写、备份、恢复都走它,原数据目录下不落文件",async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"askill-prefs-a-"));
  const other=fs.mkdtempSync(path.join(os.tmpdir(),"askill-prefs-b-"));
  setUserStoreBackend(r=>r===root?userStore(other):null);
  try {
    await savePreference(root,"chart-settings",{a:1},0);
    const backup=await preferenceBackup(root);
    await savePreference(root,"chart-settings",{a:2},1);
    await restorePreferences(root,backup);
    assert.deepEqual(await preference(root,"chart-settings"),{revision:3,value:{a:1}});
    assert.deepEqual(fs.readdirSync(root),[]);
    const saved=fs.readdirSync(path.join(other,"preferences"));
    for(const n of ["before-restore.json","chart-settings.json","chart-settings.json.backup"])assert.ok(saved.includes(n),n);
  } finally {setUserStoreBackend(null);fs.rmSync(root,{recursive:true,force:true});fs.rmSync(other,{recursive:true,force:true});}
});

test("面板偏好按用户与页面独立保存，旧版本不能覆盖新布局", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "panel-preferences-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = path.join(root, "a"), b = path.join(root, "b");
  for (const key of ["panel-order", "panel-history", "panel-detail"]) {
    const layout = { order: [key, "next"], overview: false, wide: [key] };
    await savePreference(a, key, layout, 0);
    assert.deepEqual(await preference(b, key), { revision: 0, value: null });
    await assert.rejects(savePreference(a, key, {}, 0));
    assert.deepEqual((await preferenceBackup(a)).preferences[key], { revision: 1, value: layout });
  }
});
