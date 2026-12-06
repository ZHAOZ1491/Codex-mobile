'use strict';
// An official, pinned Termux bootstrap plus app-owned PRoot path translation.
// Package archives keep their upstream paths, package database and scripts.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const ROOT = path.resolve(__dirname, '../..');
const HOST = '/data/data/com.termux/files/usr';
const LEGACY = HOST;
const BOOTSTRAP = {
  release:'bootstrap-2026.11.29-r1+apt.android-7',
  url:'https://github.com/termux/termux-packages/releases/download/bootstrap-2026.11.29-r1%2Bapt.android-7/bootstrap-aarch64.zip',
  assetUrl:'https://api.github.com/repos/termux/termux-packages/releases/assets/806486505?download=1',
  sha256:'a8f258ab7f34d004c58d82c816040c8829e274ca1d22bcb2dec4b0beaade5be1'
};
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function prepareBootstrap(destination) {
  const cache = path.join(ROOT,'build/runtime-packages/bootstrap-aarch64.zip');
  if(!fs.existsSync(cache) || hash(cache)!==BOOTSTRAP.sha256) {
    console.log('Download official Termux bootstrap',BOOTSTRAP.release);
    execFileSync(HOST+'/bin/curl',['-fsSL','--connect-timeout','12','--retry','1','--max-time','180','-H','Accept: application/octet-stream','-o',cache+'.partial',BOOTSTRAP.assetUrl],{stdio:'inherit'});
    if(hash(cache+'.partial')!==BOOTSTRAP.sha256) throw new Error('Bootstrap SHA-256 mismatch');
    await fsp.rename(cache+'.partial',cache);
  }
  await fsp.copyFile(cache,destination);
  return {...BOOTSTRAP};
}
async function extractBootstrap(archive,prefix) {
  await fsp.mkdir(prefix,{recursive:true});
  execFileSync(HOST+'/bin/unzip',['-qo',archive,'-d',prefix]);
  const links=await fsp.readFile(path.join(prefix,'SYMLINKS.txt'),'utf8');
  for(const line of links.trim().split('\n')) {
    if(!line)continue;
    const [target,name]=line.split('←');
    if(!target||!name||path.isAbsolute(name)||name.split('/').includes('..'))throw new Error('Invalid bootstrap link');
    const dest=path.join(prefix,name);await fsp.mkdir(path.dirname(dest),{recursive:true});
    await fsp.rm(dest,{force:true});await fsp.symlink(target,dest);
  }
  await fsp.unlink(path.join(prefix,'SYMLINKS.txt'));
}
module.exports={BOOTSTRAP,LEGACY,prepareBootstrap,extractBootstrap};
