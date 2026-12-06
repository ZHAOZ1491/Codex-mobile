'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createBridge } = require('../app/src/main/assets/bridge.cjs');
const packages = require('../app/src/main/assets/package-runtime.cjs');
const {execFileSync} = require('node:child_process');

async function exerciseTool(t,{install=false}={}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'codex-runtime-tool-'));
  const bridge = await createBridge({home:root,workspace:root});
  const events=[]; const emit=bridge.rpc.emit;
  bridge.rpc.emit=event=>{events.push(event);emit(event);};
  let requests=0, toolName, handlerError;
  if(install){
    const target=packages.invocation(packages.USR+'/bin/bash',['-c','if dpkg-query -W -f=\'${Status}\' hello 2>/dev/null | grep -q "install ok installed"; then apt-get remove -y hello; fi'],{cwd:root,stdio:'pipe'});
    execFileSync(target.command,target.args,{...target.options,timeout:60000});
  }
  const server=http.createServer(async(req,res)=>{
    try {
      if(req.url!='/v1/responses'){res.writeHead(404);res.end();return;}
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks)); requests++;
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      let seq=0;const event=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,sequence_number:++seq,...data})+'\n\n');
      const response={id:'resp_runtime_'+requests,object:'response',created_at:Math.floor(Date.now()/1000),model:'runtime-test',status:'in_progress',output:[]};
      event('response.created',{response});
      let output;
       const results=(body.input||[]).filter(item=>item.type==='function_call_output');
       const toolOutput=results.length?JSON.stringify(results.at(-1).output):'';
       const expected=install?'package-installed-by-agent':'python-child-ok';
       const session=/Process running with session ID (\d+)/.exec(toolOutput);
       if(requests===1 || !toolOutput.includes(expected)&&session){
        const names=body.tools.map(tool=>tool.name).filter(Boolean);
        toolName=names.find(name=>['exec_command','shell_command','shell'].includes(name));
        assert.ok(toolName,'No supported shell tool: '+names.join(','));
         const command=(install?'pkg install -y hello && hello && ':'')+'node -e \'require("fs").writeFileSync("runtime-tool.txt","embedded-tool-ok")\' && python3 -c \'print("python-child-ok")\' && git --version && npm --version'+(install?' && printf package-installed-by-agent':'');
         if(install)assert.ok(JSON.stringify(body).includes('pkg install -y'),'Package-install instructions were not sent to the model');
         let args=toolName==='exec_command'?{cmd:command,workdir:root,yield_time_ms:install?10000:1000,max_output_tokens:2048}:
           toolName==='shell_command'?{command,workdir:root,timeout_ms:install?90000:15000}:{command:['bash','-lc',command],workdir:root,timeout_ms:install?90000:15000};
         let name=toolName;
         if(requests>1){assert.ok(names.includes('write_stdin'));name='write_stdin';args={session_id:Number(session[1]),chars:'',yield_time_ms:1000,max_output_tokens:2048};}
         output={id:'fc_runtime_'+requests,type:'function_call',call_id:'call_runtime_'+requests,name,arguments:JSON.stringify(args)};
        event('response.output_item.added',{output_index:0,item:{...output,arguments:''}});
        event('response.function_call_arguments.delta',{item_id:output.id,output_index:0,delta:output.arguments});
        event('response.function_call_arguments.done',{item_id:output.id,output_index:0,arguments:output.arguments});
      }else{
         assert.ok(toolOutput.includes(expected),'Shell did not report success: '+toolOutput.slice(-3000));
        output={id:'msg_runtime',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'runtime-tool-ok',annotations:[]}]};
        event('response.output_item.added',{output_index:0,item:{...output,status:'in_progress',content:[]}});
        event('response.content_part.added',{item_id:output.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
        event('response.output_text.delta',{item_id:output.id,output_index:0,content_index:0,delta:'runtime-tool-ok'});
        event('response.output_text.done',{item_id:output.id,output_index:0,content_index:0,text:'runtime-tool-ok'});
      }
      event('response.output_item.done',{output_index:0,item:output});
      event('response.completed',{response:{...response,status:'completed',output:[output],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}});res.end();
    }catch(error){handlerError=error;res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await bridge.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await fs.rm(root,{recursive:true,force:true});});
  await bridge.providers.save({revision:0,name:'Local runtime test',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'runtime-test-only',model:'runtime-test'});
  const thread=await bridge.rpc.request('thread/start',{cwd:root,ephemeral:true,sandbox:'workspace-write',approvalPolicy:'never'});
  await bridge.rpc.request('turn/start',{threadId:thread.thread.id,input:[{type:'text',text:'Run the provided local shell test.'}]});
  const deadline=Date.now()+(install?100000:20000);
  while(!events.some(e=>e.method==='turn/completed')&&Date.now()<deadline&&!handlerError)await new Promise(resolve=>setTimeout(resolve,50));
  if(handlerError)throw handlerError;
  assert.ok(requests>=2,'Core did not return a function call result');
  assert.equal(events.find(e=>e.method==='turn/completed')?.params.turn.status,'completed');
  assert.equal(await fs.readFile(path.join(root,'runtime-tool.txt'),'utf8'),'embedded-tool-ok');
  if(install){const target=packages.invocation(packages.USR+'/bin/hello',[],{cwd:root,encoding:'utf8'});assert.match(execFileSync(target.command,target.args,{...target.options,timeout:10000}),/Hello, world!/);}
}
test('embedded Codex executes a model tool call using bundled Node, Python, Git and npm', {skip:process.env.CODEX_MOBILE_STANDALONE !== '1',timeout:30000},t=>exerciseTool(t));
test('Codex installs a missing repository package through its real shell tool', {skip:!process.env.CODEX_PACKAGE_ROOT||process.env.CODEX_PACKAGE_TESTS!=='1',timeout:140000},t=>exerciseTool(t,{install:true}));
