'use strict';
const{test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs/promises');const path=require('node:path');const os=require('node:os');
const repo=require('../app/src/main/assets/repository.cjs');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'codex-repo-'));await fs.mkdir(path.join(root,'etc/apt'),{recursive:true});t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
test('new installations use the TUNA repository without disabling APT verification',async t=>{
 const root=await fixture(t);assert.equal(await repo.ensureRepository(root),true);const source=await fs.readFile(path.join(root,'etc/apt/sources.list'),'utf8');assert.equal(source,repo.DEFAULT_SOURCE);assert.ok(!source.includes('trusted=yes'));assert.equal(repo.repositoryState(root).mirror,'清华 TUNA');
});
test('the old app source migrates once with a backup and later mirror choices survive',async t=>{
 const root=await fixture(t),filename=path.join(root,'etc/apt/sources.list'),original='deb https://packages.termux.dev/apt/termux-main stable main\n';await fs.writeFile(filename,original);
 await repo.ensureRepository(root);assert.equal(await fs.readFile(filename,'utf8'),repo.DEFAULT_SOURCE);assert.equal(await fs.readFile(filename+'.codex-before-tuna','utf8'),original);
 const custom='deb https://example.invalid/termux stable main\n';await fs.writeFile(filename,custom);await repo.ensureRepository(root);assert.equal(await fs.readFile(filename,'utf8'),custom);assert.equal(repo.repositoryState(root).mirror,'自定义软件源');
});
test('an existing custom repository is retained during migration',async t=>{
 const root=await fixture(t),filename=path.join(root,'etc/apt/sources.list'),custom='deb https://example.invalid/custom stable main\n';await fs.writeFile(filename,custom);assert.equal(await repo.ensureRepository(root),false);assert.equal(await fs.readFile(filename,'utf8'),custom);
});
