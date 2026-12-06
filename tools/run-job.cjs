'use strict';
// Run long build/test commands with bounded, inspectable logs and exit status.
const fs=require('node:fs');const path=require('node:path');const{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..');
if(process.argv[2]==='--stop'){
 const name=process.argv[3];if(!/^[\w-]+$/.test(name||''))throw new Error('Invalid job name');
 const state=path.join(root,'build',name+'.state.json'),previous=JSON.parse(fs.readFileSync(state));
 if(previous.status==='running'){try{process.kill(-previous.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}}
 fs.writeFileSync(state,JSON.stringify({...previous,status:'cancelled',finished:new Date().toISOString()}));console.log('Stopped '+name);
}else if(process.argv[2]==='--worker'){
 const[name,command,...args]=process.argv.slice(3),state=path.join(root,'build',name+'.state.json');
 const child=spawn(command,args,{cwd:root,stdio:'inherit'});
 const write=value=>fs.writeFileSync(state,JSON.stringify({name,pid:process.pid,...value}));
 write({status:'running',started:new Date().toISOString()});
 child.on('error',error=>{write({status:'failed',error:error.message});process.exitCode=1;});
 child.on('exit',(code,signal)=>{write({status:code===0?'completed':'failed',exitCode:code,signal,finished:new Date().toISOString()});process.exitCode=code||0;});
}else{
 const[name,command,...args]=process.argv.slice(2);if(!/^[\w-]+$/.test(name||'')||!command)throw new Error('Usage: run-job.cjs name command [args]');
 const state=path.join(root,'build',name+'.state.json');
 if(fs.existsSync(state)){
  const previous=JSON.parse(fs.readFileSync(state));
  if(previous.status==='running'){try{process.kill(previous.pid,0);throw new Error('Job is already running');}catch(error){if(error.code!=='ESRCH')throw error;}}
 }
 const log=path.join(root,'build',name+'.log'),fd=fs.openSync(log,'w');
 const child=spawn(process.execPath,[__filename,'--worker',name,command,...args],{cwd:root,detached:true,stdio:['ignore',fd,fd]});
 child.unref();fs.closeSync(fd);console.log(JSON.stringify({pid:child.pid,log,state}));
}
