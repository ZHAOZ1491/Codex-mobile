'use strict';
// Exercise the same launcher used by the Android bridge, with no host tools.
const fs=require('node:fs');const path=require('node:path');const{execFileSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'../..');
const packages=require('../../app/src/main/assets/package-runtime.cjs');
function environment(){
 const root=path.join(ROOT,'build/runtime-check/packages'),config=JSON.parse(fs.readFileSync(path.join(root,'launch.json')));
 const p=config.seedPrefix,h=config.home,n=config.nativeDir,manifest=JSON.parse(fs.readFileSync(path.join(p,'runtime-manifest.json')));
 return {ANDROID_ROOT:'/system',ANDROID_DATA:'/data',HOME:h,PREFIX:p,TMPDIR:p+'/tmp',TMP:p+'/tmp',TEMP:p+'/tmp',
  PATH:p+'/bin:/system/bin',SHELL:p+'/bin/bash',LD_LIBRARY_PATH:p+'/lib:'+n,LD_PRELOAD:n+'/libcodex_compat.so',
  LANG:'C.UTF-8',TERM:'xterm-256color',COLORTERM:'truecolor',TERMINFO:p+'/share/terminfo',TERMINFO_DIRS:p+'/share/terminfo',
  SSL_CERT_FILE:p+'/etc/tls/cert.pem',CURL_CA_BUNDLE:p+'/etc/tls/cert.pem',NODE_EXTRA_CA_CERTS:p+'/etc/tls/cert.pem',OPENSSL_CONF:p+'/etc/tls/openssl.cnf',
  PYTHONHOME:p,PYTHONUSERBASE:h+'/.local',GIT_EXEC_PATH:p+'/libexec/git-core',GIT_TEMPLATE_DIR:p+'/share/git-core/templates',GIT_CONFIG_NOSYSTEM:'1',
  npm_config_prefix:p,npm_config_cache:h+'/.npm',CODEX_MOBILE_STANDALONE:'1',CODEX_MOBILE_BINARY:p+'/bin/codex',CODEX_MOBILE_CORE_VERSION:manifest.coreVersion,
  CODEX_NATIVE_DIR:n,CODEX_PACKAGE_ROOT:root,CODEX_PACKAGE_TESTS:process.env.CODEX_PACKAGE_TESTS||''};
}
function main(){
 const env=environment(),args=process.argv.slice(2);Object.assign(process.env,env);
 if(args[0]==='--host'){
  args.shift();const command=args.shift();execFileSync(command,args,{env,cwd:ROOT,stdio:'inherit',timeout:600000});
 }else{
  const target=packages.invocation(packages.USR+'/bin/bash',['-lc',args.join(' ')||'pkg --help'],{env,cwd:env.HOME,stdio:'inherit',bindPaths:[ROOT]});
  execFileSync(target.command,target.args,{...target.options,timeout:600000});
 }
}
module.exports={environment};
if(require.main===module)try{main();}catch(error){console.error(error.message);process.exitCode=1;}
