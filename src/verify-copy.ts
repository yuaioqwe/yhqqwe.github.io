import {ProjectSandbox,guardWorkspace,type SandboxExecutor} from './sandbox-executor.js';
const executor:SandboxExecutor=new ProjectSandbox();
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
import path from 'node:path';
const exec=promisify(execFile);
async function run(bin:string,args:string[],cwd:string,timeout=30000){
 try {
  const r=await exec(bin,args,{cwd,shell:false,windowsHide:true,timeout,maxBuffer:1024*1024,encoding:'utf8',env:Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|SystemRoot|TEMP|TMP|LOCALAPPDATA|USERPROFILE|ProgramData)$/i.test(k)))});
  return {ok:true,log:(r.stdout+r.stderr).slice(-1200)};
 }catch(e:any){return {ok:false,log:String(e.stdout||e.stderr||e.code||'execution failed').slice(-1200)}}
}
export async function verifyCopy(dir:string,files:string[]){
 await guardWorkspace(dir,files);
 const checks=[];const py=files.filter(f=>f.endsWith('.py'));
 if(py.length) checks.push({kind:'Python compile',...await run(process.env.TRIAGE_PYTHON || 'D:/001-conda/envs/assist_gen/python.exe',['-I','-S','-m','compileall','-q','--',...py],dir)});
 for(const f of files.filter(x=>/\.js$/.test(x)))checks.push({kind:'JS syntax',...await run(process.execPath,['--check',path.resolve(dir,f)],dir)});
 if(checks.some(c=>!c.ok))return {backend:'static',checks,status:'COMPILE_FAILED',reason:'检查失败，未运行测试'};
 const verdict=await executor.verify(dir,files);

 return {checks,...verdict};
}
