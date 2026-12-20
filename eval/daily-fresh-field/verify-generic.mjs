import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {verifyCopy} from '../../src/verify-copy.ts';
const tmp=fs.mkdtempSync(path.resolve('data','check-generic-'));
process.env.TRIAGE_DATA_DIR=tmp;
try {
 const dir=path.join(tmp,'workspaces','fix-'+randomUUID());
 const order='apps/df_order/views.py';
 for(const name of [order,'apps/df_cart/views.py','other/views.py']){
  const dst=path.join(dir,name);fs.mkdirSync(path.dirname(dst),{recursive:true});fs.writeFileSync(dst,'def amount():\n    return 1\n');
 }
 for(const name of [order,'other/views.py']){
  const v=await verifyCopy(dir,[name]);assert(!('formula' in v));assert(v.checks[0].ok);assert(v.status!=='TESTS_PASSED');console.log(name,v.backend,v.status);
 }
 fs.writeFileSync(path.join(dir,order),'def amount(:');assert.equal((await verifyCopy(dir,[order])).status,'COMPILE_FAILED');console.log('invalid syntax blocked');
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
