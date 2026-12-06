'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {TaskProgress}=require('../app/src/main/assets/task-progress.cjs');
const event=(method,id='one',extra={})=>({method,params:{threadId:'thread',turnId:id,turn:{id,status:'completed'},...extra}});
test('progress follows actual stages, approval waiting and completion without exposing task contents',()=>{
 let now=1000;const p=new TaskProgress(()=>now);
 p.receive(event('turn/started'));p.receive(event('item/started','one',{item:{type:'fileChange',changes:[{path:'private-name'}]}}));
 assert.equal(p.snapshot().current.label,'编写文件');assert.equal(p.snapshot().current.startedAt,1000);
 p.receive({...event('item/commandExecution/requestApproval'),id:'approval-a'});
 p.receive({...event('item/permissions/requestApproval'),id:'approval-b'});
 assert.equal(p.snapshot().current.label,'等待你的确认');p.respond('approval-a');assert.equal(p.snapshot().current.waiting,true);p.respond('approval-b');assert.equal(p.snapshot().current.waiting,false);
 now=5000;p.receive(event('turn/completed'));const done=p.snapshot();assert.equal(done.active,0);assert.equal(done.completions[0].finishedAt,5000);assert.equal(done.sequence,1);assert.ok(!JSON.stringify(done).includes('private-name'));
 p.receive(event('turn/completed'));p.receive(event('turn/started'));assert.equal(p.snapshot().sequence,1);assert.equal(p.snapshot().active,0);
});
test('progress retains concurrent tasks, separates interruption and failure, and ignores historical completion',()=>{
 const p=new TaskProgress();p.receive(event('turn/completed','historical'));assert.equal(p.snapshot().sequence,0);
 p.receive(event('turn/started','one'));p.receive(event('turn/started','two'));
 p.receive({...event('item/permissions/requestApproval','two'),id:'a'});assert.match(p.snapshot().current.id,/two$/);
 p.receive(event('turn/completed','two',{turn:{id:'two',status:'interrupted'}}));assert.equal(p.snapshot().active,1);assert.equal(p.snapshot().completions[0].status,'interrupted');
 p.receive({method:'bridge/coreExited'});assert.equal(p.snapshot().active,0);assert.equal(p.snapshot().completions[1].status,'failed');
});
test('terminal commands report once and snapshots keep a bounded replay buffer',()=>{
 const p=new TaskProgress();for(let i=0;i<40;i++){p.terminal({type:'started',id:String(i)});p.terminal({type:'completed',id:String(i),code:i===0?1:0});}
 assert.equal(p.snapshot().sequence,40);assert.equal(p.snapshot().completions.length,32);assert.equal(p.snapshot().active,0);
 p.terminal({type:'started',id:'cancel'});p.terminal({type:'completed',id:'cancel',code:0,stopped:true});assert.equal(p.snapshot().completions.at(-1).status,'interrupted');
});
test('manual interruption stays attached to the exact turn even if the core reports completion or failure',()=>{
 const p=new TaskProgress();p.receive(event('turn/started','one'));p.receive(event('turn/started','two'));
 p.interrupt('thread','one');p.receive(event('turn/completed','one'));
 p.receive(event('turn/completed','two',{turn:{id:'two',status:'failed'}}));
 assert.equal(p.snapshot().completions[0].manualStop,true);assert.equal(p.snapshot().completions[0].status,'completed');
 assert.equal(p.snapshot().completions[1].manualStop,false);
 p.interrupt('thread','not-started');p.receive(event('turn/started','not-started'));p.receive(event('turn/completed','not-started'));
 assert.equal(p.snapshot().completions.at(-1).manualStop,false);
});
test('terminal close Ctrl-C and approval cancellation are manual but natural interruption is not',()=>{
 const p=new TaskProgress();
 p.terminal({type:'started',id:'close'});p.terminal({type:'completed',id:'close',code:0,stopped:true});
 p.terminal({type:'started',id:'ctrl-c'});p.manualStop('terminal:ctrl-c');p.terminal({type:'completed',id:'ctrl-c',code:130});
 p.receive(event('turn/started','cancel'));p.receive({...event('item/commandExecution/requestApproval','cancel'),id:'cancel-a'});p.respond('cancel-a',{decision:'cancel'});p.receive(event('turn/completed','cancel'));
 p.receive(event('turn/started','natural'));p.receive(event('turn/completed','natural',{turn:{id:'natural',status:'interrupted'}}));
 assert.deepEqual(p.snapshot().completions.map(done=>done.manualStop),[true,true,true,false]);
});
