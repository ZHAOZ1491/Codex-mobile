'use strict';
// Optional build-device download accelerator. APT still validates the repository
// signature and each archive before installation in the private test prefix.
const fs=require('node:fs');const fsp=fs.promises;const path=require('node:path');
const crypto=require('node:crypto');const{execFile}=require('node:child_process');const{promisify}=require('node:util');
const run=promisify(execFile),ROOT=path.resolve(__dirname,'../..'),HOST='/data/data/com.termux/files/usr';
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function main(){
 const index=new Map();
 for(const block of (await fsp.readFile(path.join(ROOT,'build/runtime-packages/Packages'),'utf8')).split('\n\n')){
  const info=Object.fromEntries(block.split('\n').filter(line=>/^[\w-]+:/.test(line)).map(line=>{const i=line.indexOf(':');return[line.slice(0,i),line.slice(i+1).trim()];}));if(info.Package)index.set(info.Package,info);
 }
 const destination=path.join(ROOT,'build/runtime-check/packages/cache/apt/archives');await fsp.mkdir(destination,{recursive:true});
 async function download(name){
  const info=index.get(name);if(!info)throw new Error('No metadata for '+name);
  const cache=path.join(ROOT,'build/runtime-packages',path.basename(info.Filename));
  if(!fs.existsSync(cache)||hash(cache)!==info.SHA256){
   let valid=false;
   for(const base of ['https://mirrors.cernet.edu.cn/termux/apt/termux-main/','https://packages.termux.dev/apt/termux-main/']){
    try{await run(HOST+'/bin/curl',['-fsSL','--connect-timeout','10','--max-time','180','--speed-time','20','--speed-limit','4096','-o',cache+'.partial',base+info.Filename],{timeout:185000});if(hash(cache+'.partial')!==info.SHA256)throw new Error('Hash mismatch');await fsp.rename(cache+'.partial',cache);valid=true;break;}
    catch(error){console.log(name,base,error.message.split('\n')[0]);}
   }
   if(!valid)throw new Error('Download failed '+name);
  }
  await fsp.copyFile(cache,path.join(destination,path.basename(cache)));console.log('Cached verified package',name,info.Version);
 }
 const queue=process.argv.slice(2);await Promise.all([0,1,2].map(async()=>{while(queue.length)await download(queue.shift());}));
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
