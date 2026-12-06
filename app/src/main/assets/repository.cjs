'use strict';
const fs=require('node:fs');const fsp=fs.promises;const path=require('node:path');
const REPOSITORY='https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main';
const DEFAULT_SOURCE='deb '+REPOSITORY+' stable main\n';
const REVISION=1;
async function writeJson(filename,value){await fsp.writeFile(filename+'.partial',JSON.stringify(value));await fsp.rename(filename+'.partial',filename);}
async function ensureRepository(prefix){
 const marker=path.join(prefix,'.codex-repository.json');
 if(fs.existsSync(marker)&&JSON.parse(await fsp.readFile(marker,'utf8')).revision===REVISION)return false;
 const filename=path.join(prefix,'etc/apt/sources.list');await fsp.mkdir(path.dirname(filename),{recursive:true});
 const previous=await fsp.readFile(filename,'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});
 const entries=previous.split('\n').filter(line=>line.trim()&&!line.trim().startsWith('#'));
 // Migrate the previous app default once; later user-selected mirrors stay selected.
 const migrate=!entries.length||entries.every(line=>/^deb\s+https?:\/\/packages\.termux\.(?:dev|org)\/apt\/termux-main\/?\s+stable\s+main\s*$/.test(line.trim()));
 if(migrate&&previous!==DEFAULT_SOURCE){
  if(previous)await fsp.writeFile(filename+'.codex-before-tuna',previous,{flag:'wx'}).catch(error=>{if(error.code!=='EEXIST')throw error;});
  await fsp.writeFile(filename+'.partial',DEFAULT_SOURCE);await fsp.rename(filename+'.partial',filename);
 }
 await writeJson(marker,{revision:REVISION,defaultRepository:REPOSITORY});return migrate;
}
function repositoryState(prefix){
 let status={phase:'pending',lastSuccess:null};
 try{status=JSON.parse(fs.readFileSync(path.join(prefix,'.codex-repository-status.json'),'utf8'));}catch{}
 let source='';try{source=fs.readFileSync(path.join(prefix,'etc/apt/sources.list'),'utf8');}catch{}
 return {...status,mirror:source.includes(REPOSITORY)?'清华 TUNA':'自定义软件源',url:source.includes(REPOSITORY)?REPOSITORY:null};
}
module.exports={REPOSITORY,DEFAULT_SOURCE,ensureRepository,repositoryState,writeJson};
