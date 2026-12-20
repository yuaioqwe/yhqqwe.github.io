// Preload only in the single-task field instance. Never read headers or consume a stream.
import {appendFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const original=globalThis.fetch, log=process.env.FIELD_REQUEST_LOG;
let seq=0;
const hash=s=>createHash('sha256').update(JSON.stringify(s)).digest('hex').slice(0,20);
function record(row){try{appendFileSync(log,JSON.stringify(row)+'\n',{encoding:'utf8',mode:0o600})}catch{}}
if(log) globalThis.fetch=async function(input,init){
 let n;
 try{
  const url=new URL(input?.url??input);
  if(url.href==='http://127.0.0.1:8090/v1/chat/completions'){
   n=++seq;
   const {messages}=JSON.parse(init.body);
   const tools=messages.filter(m=>m.role==='tool').map(m=>{
    const text=typeof m.content==='string'?m.content:Array.isArray(m.content)&&m.content.every(c=>c.type==='text')?m.content.map(c=>c.text).join('\n'):null;
    return {id:hash(m.tool_call_id??''),digest:text===null?null:hash(text),bytes:text===null?null:Buffer.byteLength(text),freight10:text!==null&&/trans_cost\s*=\s*10\b/.test(text)};
   });
   const calls=messages.flatMap(m=>m.role==='assistant'?(m.tool_calls??[]).map(c=>hash(c.id??'')):[]);
   record({n,tools,calls});
  }
 }catch{if(n)record({n,unknown:true})}
 try{const res=await Reflect.apply(original,this,arguments);if(n)record({n,http:res.status});return res}
 catch(err){if(n)record({n,http:0});throw err}
};
