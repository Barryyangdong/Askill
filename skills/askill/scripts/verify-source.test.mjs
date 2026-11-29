import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {verifySource} from './verify-source.mjs';
test('source verification detects changed/missing files and traversal without executing source',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'askill-source-'));
 assert.equal(verifySource(root).verified,false);
 fs.writeFileSync(path.join(root,'sample.txt'),'known source');
 const hash=crypto.createHash('sha256').update('known source').digest('hex');
 const save=files=>fs.writeFileSync(path.join(root,'source-manifest.json'),JSON.stringify({format:1,product:'Askill',release:false,files}));
 save({'sample.txt':hash});assert.equal(verifySource(root).verified,true);
 fs.writeFileSync(path.join(root,'sample.txt'),'modified');assert.throws(()=>verifySource(root),/changed/);
 save({'missing.txt':hash});assert.throws(()=>verifySource(root),/missing/);
 save({'../outside.txt':hash});assert.throws(()=>verifySource(root),/Invalid/);
});

test('an older valid installation is compared to the incoming bundle without changing it', t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'askill-upgrade-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const [installed,bundled]=['installed','bundled'].map(name=>path.join(base,name));
 for(const [root,contents] of [[installed,'old'],[bundled,'new']]){
   fs.mkdirSync(root);
   fs.writeFileSync(path.join(root,'app.txt'),contents);
   const hash=crypto.createHash('sha256').update(contents).digest('hex');
   fs.writeFileSync(path.join(root,'source-manifest.json'),JSON.stringify({format:1,product:'Askill',files:{'app.txt':hash}}));
 }
 assert.equal(verifySource(installed).verified,true);
 assert.throws(()=>verifySource(installed,bundled),/changed/);
 assert.equal(fs.readFileSync(path.join(installed,'app.txt'),'utf8'),'old');
 fs.writeFileSync(path.join(installed,'app.txt'),'new');
 assert.equal(verifySource(installed,bundled).verified,true);
 fs.unlinkSync(path.join(bundled,'source-manifest.json'));
 assert.throws(()=>verifySource(installed,bundled),/Missing bundled/);
});
