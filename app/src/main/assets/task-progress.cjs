'use strict';
const crypto=require('node:crypto');
const LABELS={reasoning:'思考方案',commandExecution:'执行命令',fileChange:'编写文件',agentMessage:'整理回复',mcpToolCall:'调用工具',webSearch:'搜索资料'};
class TaskProgress{
 constructor(clock=Date.now){this.clock=clock;this.instance=crypto.randomUUID();this.active=new Map();this.finished=[];this.sequence=0;this.seen=new Set();this.approvals=new Map();}
 key(thread,id){return String(thread||'')+':'+String(id||'');}
 start(key,kind='chat',label='分析任务'){
  if(this.seen.has(key))return;
  if(!this.active.has(key))this.active.set(key,{id:key,kind,label,startedAt:this.clock(),updatedAt:this.clock(),waiting:false});
 }
 complete(key,status='completed'){
  const task=this.active.get(key);if(!task)return;
  this.active.delete(key);this.seen.add(key);
  if(this.seen.size>512)this.seen.delete(this.seen.values().next().value);
  for(const[id,target]of this.approvals)if(target===key)this.approvals.delete(id);
   this.finished.push({id:key,sequence:++this.sequence,status,manualStop:Boolean(task.manualStop),startedAt:task.startedAt,finishedAt:this.clock()});
  if(this.finished.length>32)this.finished.shift();
 }
 receive(message){
  const p=message.params||{},key=this.key(p.threadId,p.turn?.id||p.turnId);
  if(message.method==='turn/started')this.start(key);
  if(message.method==='turn/completed')this.complete(key,p.turn?.status||'completed');
  if(message.method==='bridge/coreExited'){for(const id of [...this.active.keys()])if(this.active.get(id).kind==='chat')this.complete(id,'failed');}
  const task=this.active.get(key)||[...this.active.values()].find(task=>task.kind==='chat'&&task.id.startsWith(String(p.threadId)+':'));
  if(!task)return;
  if(message.id!==undefined){this.approvals.set(String(message.id),task.id);task.waiting=true;task.label='等待你的确认';}
  else if(message.method==='item/started'&&!task.waiting)task.label=LABELS[p.item?.type]||'处理任务';
  else if(message.method==='item/agentMessage/delta'&&!task.waiting)task.label='整理回复';
  task.updatedAt=this.clock();
 }
  manualStop(key){const task=this.active.get(key);if(task)task.manualStop=true;}
  interrupt(threadId,turnId){if(turnId)this.manualStop(this.key(threadId,turnId));else for(const task of this.active.values())if(task.kind==='chat'&&task.id.startsWith(String(threadId)+':'))this.manualStop(task.id);}
  respond(id,result){const key=this.approvals.get(String(id));this.approvals.delete(String(id));const task=this.active.get(key);if(task){if(result?.decision==='cancel')task.manualStop=true;task.waiting=[...this.approvals.values()].includes(key);task.label=task.waiting?'等待你的确认':'继续执行';}}
  terminal(event){const key='terminal:'+event.id;if(event.type==='started')this.start(key,'command','运行终端命令');else{if(event.stopped)this.manualStop(key);this.complete(key,event.stopped?'interrupted':event.code===0?'completed':'failed');}}
 snapshot(){const tasks=[...this.active.values()].sort((a,b)=>Number(b.waiting)-Number(a.waiting)||a.startedAt-b.startedAt);return {instance:this.instance,sequence:this.sequence,active:tasks.length,current:tasks[0]?{...tasks[0]}:null,completions:this.finished.map(task=>({...task}))};}
}
module.exports={TaskProgress};
