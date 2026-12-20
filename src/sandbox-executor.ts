import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {realpath,readdir,lstat} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const exec=promisify(execFile);
export interface SandboxExecutor {verify(dir:string,files:string[]):Promise<{backend:string;status:string;reason?:string;tests?:unknown}>}
export async function guardWorkspace(dir:string,files:string[]){
 const root=await realpath(path.resolve(process.env.TRIAGE_DATA_DIR??'data','workspaces'));
 const actual=await realpath(dir);
 if(path.dirname(actual)!==root||!/^fix-[a-f0-9-]{36}$/i.test(path.basename(actual))||!files.length||actual.includes(',')||path.resolve(dir)!==actual)throw new Error('INVALID_WORKSPACE');
 for(const f of files){if(!/^[\w/-][\w./-]*$/.test(f)||f.startsWith('/')||f.split('/').some(x=>!x||x.startsWith('.'))||await realpath(path.join(actual,f))!==path.join(actual,f))throw new Error('INVALID_SOURCE_PATH');}
 async function inspect(base:string){for(const e of await readdir(base,{withFileTypes:true})){const f=path.join(base,e.name);if(e.isSymbolicLink()||/^(\.env.*|\.git|\.ssh|\.aws|\.codex|\.pi|id_rsa|.*\.(pem|key|pfx|sqlite3?|db))$/i.test(e.name))throw new Error('DENIED_ENTRY');if(e.isDirectory())await inspect(f);else if(!e.isFile()||(await lstat(f)).nlink!==1)throw new Error('DENIED_LINK')}}
 await inspect(actual);return actual;
}
async function run(bin:string,args:string[],timeout=12000){
 const start=Date.now();const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|SystemRoot|TEMP|TMP|LOCALAPPDATA|USERPROFILE|ProgramData|HOME)$/i.test(k)));
 try {const r=await exec(bin,args,{shell:false,windowsHide:true,timeout,maxBuffer:524288,encoding:'utf8',env});return {exitCode:0,timedOut:false,log:(r.stdout+'\n'+r.stderr).slice(-1500),ms:Date.now()-start}}
 catch(e:any){return {exitCode:typeof e.code==='number'?e.code:-1,timedOut:!!e.killed,log:[e.stdout,e.stderr,e.code].filter(Boolean).join('\n').slice(-1500),ms:Date.now()-start}}
}
export class ProjectSandbox implements SandboxExecutor {
 async verify(dir:string,files:string[]){
 const actual=await guardWorkspace(dir,files);
 const py=files.some(f=>f.endsWith('.py'));const js=files.every(f=>f.endsWith('.js'));const java=existsSync(path.join(actual,'pom.xml'));
 const kind=py?'python':java?'maven':js?'node':'';
 if(!kind)return {backend:'none',status:'CHECKS_INCOMPLETE',reason:'不支持该项目类型'};
 const test=py?'python -I -B -m pytest -q -p no:cacheprovider -o "python_files=test_*.py *_test.py tests.py" -o pythonpath=.':java?'mvn -o -B test':'node --test --test-reporter=tap';
 const script='set -eu; mkdir /tmp/work; cp -R /source/. /tmp/work/; cd /tmp/work; '+test;
 const runners=['docker','podman'].filter(b=>!process.env.TRIAGE_EXECUTOR||process.env.TRIAGE_EXECUTOR===b);
 for(const bin of runners){const image='triage-'+kind+':local';const probe=await run(bin,['image','inspect','--format','{{.Id}}',image],5000);if(probe.exitCode!==0)continue;
 const name='triage-'+randomUUID();let result;let cleaned=false;
 try{result=await run(bin,['run','--pull=never','--name',name,'--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=128','--memory=768m','--cpus=1','--user=65534:65534','--tmpfs','/tmp:rw,nosuid,nodev,size=256m','--mount',`type=bind,source=${actual},target=/source,readonly`,'-e','HOME=/tmp','--entrypoint','/bin/sh',image,'-c',script],90000)}finally{cleaned=(await run(bin,['rm','-f',name])).exitCode===0}
 const log=result.log;const passed=py?/\b[1-9]\d* passed\b/.test(log):java?/Tests run: [1-9]\d*/.test(log):/^# pass [1-9]\d*/m.test(log);
 const status=!cleaned?'CLEANUP_UNCONFIRMED':result.timedOut?'TIMEOUT':result.exitCode===0&&passed?'TESTS_PASSED':/no tests ran|^# tests 0\b|No tests to run/i.test(log)?'NO_TESTS':result.exitCode===0?'CHECKS_INCOMPLETE':/\d+ failed|^# fail [1-9]|Failures: [1-9]/m.test(log)?'TESTS_FAILED':'EXECUTION_ERROR';return {backend:bin,status,tests:{...result,cleaned}};
 }
 return {backend:'none',status:'SANDBOX_UNAVAILABLE',reason:'没有就绪的隔离后端及 '+kind+' 镜像；未执行项目测试，不回退宿主机'};
 }
}
