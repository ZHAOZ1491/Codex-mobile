'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {TaskProgress}=require('../app/src/main/assets/task-progress.cjs');
const event=(method,id='one',extra={})=>({method,params:{threadId:'thread',turnId:id,turn:{id,status:'completed'},...extra}});
test('progress follows actual stages, approval waiting and completion without exposing task contents',()=>{
 let now=1000;const p=new TaskProgress(()=>now);
 p.receive(event('turn/started'));p.receive(event('item/started','one',{item:{type:'fileChange',changes:[{path:'private-name'}]}}));
  assert.equal(p.snapshot().current.label,'编写文件中');assert.equal(p.snapshot().current.stage,'writing');assert.equal(p.snapshot().current.startedAt,1000);
 p.receive({...event('item/commandExecution/requestApproval'),id:'approval-a'});
 p.receive({...event('item/permissions/requestApproval'),id:'approval-b'});
 assert.equal(p.snapshot().current.label,'等待你的确认');p.respond('approval-a');assert.equal(p.snapshot().current.waiting,true);p.respond('approval-b');assert.equal(p.snapshot().current.waiting,false);
 now=5000;p.receive(event('turn/completed'));const done=p.snapshot();assert.equal(done.active,0);assert.equal(done.completions[0].finishedAt,5000);assert.equal(done.sequence,1);assert.ok(!JSON.stringify(done).includes('private-name'));
 p.receive(event('turn/completed'));p.receive(event('turn/started'));assert.equal(p.snapshot().sequence,1);assert.equal(p.snapshot().active,0);
});
test('structured plans take priority in activity snapshots and update the current Todo label',()=>{
  const p=new TaskProgress();p.receive(event('turn/started','todo-turn'));
  p.receive({method:'turn/plan/updated',params:{threadId:'thread',turnId:'todo-turn',plan:[
    {step:'检查项目结构',status:'completed'},{step:'修改核心逻辑',status:'inProgress'},{step:'运行测试',status:'pending'}
  ]}});
  let current=p.snapshot().current;assert.equal(current.label,'Todo 2/3 · 修改核心逻辑');assert.deepEqual(current.todo,{index:1,total:3,title:'修改核心逻辑',status:'inProgress'});
  p.receive({method:'item/started',params:{threadId:'thread',turnId:'todo-turn',item:{id:'search',type:'webSearch',action:{type:'search'}}}});
  current=p.snapshot().current;assert.equal(current.label,'Todo 2/3 · 修改核心逻辑');assert.equal(current.stage,'webSearch');
  p.receive({method:'turn/plan/updated',params:{threadId:'thread',turnId:'todo-turn',plan:[
    {step:'检查项目结构',status:'completed'},{step:'修改核心逻辑',status:'completed'},{step:'运行测试',status:'inProgress'}
  ]}});
  current=p.snapshot().current;assert.equal(current.label,'Todo 3/3 · 运行测试');assert.equal(current.todo.index,2);
  p.receive({method:'turn/plan/updated',params:{threadId:'thread',turnId:'todo-turn',plan:[
    {step:'检查项目结构',status:'completed'},{step:'修改核心逻辑',status:'completed'},{step:'运行测试',status:'completed'}
  ]}});
  current=p.snapshot().current;assert.equal(current.todo,null);assert.notEqual(current.label,'Todo 3/3 · 运行测试');
});
test('without a plan detailed stage labels remain available for the notification capsule',()=>{
  const p=new TaskProgress();p.receive(event('turn/started','stages'));
  for(const [type,label] of [['reasoning','思考中'],['webSearch','网络搜索中'],['commandExecution','执行命令中']]){
    p.receive({method:'item/started',params:{threadId:'thread',turnId:'stages',item:{id:type,type}}});assert.equal(p.snapshot().current.label,label);
  }
});
test('text plan deltas provide the same current Todo label without exposing plan text',()=>{
  const p=new TaskProgress();p.receive(event('turn/started','text-plan'));
  p.receive({method:'item/plan/delta',params:{threadId:'thread',turnId:'text-plan',delta:'[x] 检查\n[~] 修复\n'}});
  assert.equal(p.snapshot().current.label,'Todo 2/2 · 修复');
  assert.deepEqual(p.snapshot().current.todo,{index:1,total:2,title:'修复',status:'inProgress'});
  assert.ok(!JSON.stringify(p.snapshot()).includes('[x]'));
});
test('text plans use authoritative completed items and keep separate item streams',()=>{
  const p=new TaskProgress();p.receive(event('turn/started','text-plan-items'));
  const emit=(method,extra)=>p.receive(event(method,'text-plan-items',extra));
  emit('item/plan/delta',{itemId:'plan-a',delta:'[~] 临时文本\n'});
  emit('item/completed',{item:{id:'plan-a',type:'plan',text:'[x] 检查\n'}});
  assert.equal(p.snapshot().current.todo,null);
  emit('item/plan/delta',{itemId:'plan-b',delta:'[~] 修复\n'});
  assert.equal(p.snapshot().current.label,'Todo 1/1 · 修复');
  emit('item/plan/delta',{itemId:'plan-a',delta:'[~] 延迟输出\n'});
  emit('item/completed',{item:{id:'plan-a',type:'plan',text:'[x] 检查\n'}});
  assert.equal(p.snapshot().current.label,'Todo 1/1 · 修复');
  emit('item/completed',{item:{id:'plan-b',type:'plan',text:'[x] 修复\n'}});
  assert.equal(p.snapshot().current.todo,null);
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
