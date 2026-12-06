'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),out=path.join(root,'build/notification-policy');
fs.mkdirSync(out,{recursive:true});
execFileSync('javac',['-encoding','UTF-8','-d',out,path.join(root,'app/src/main/java/app/codex/termux/NativeTaskSpec.java'),path.join(root,'tests/java/NativeTaskSpecCheck.java')],{stdio:'inherit'});
execFileSync('java',['-cp',out,'app.codex.termux.NativeTaskSpecCheck'],{stdio:'inherit'});
