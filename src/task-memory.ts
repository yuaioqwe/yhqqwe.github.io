import {compactMessages,type TaskState} from './turn-context.js';
// New explicit subjects take priority; never carry an edit or approval across projects.
export function resumeTask(prior:TaskState|undefined,project:string,task:string){
  if(!prior||prior.project!==project)return;
  const q=task.trim();
  if(/^(另一个|新问题|换个|切换|重新开始|不要继续|不再|另外|接下来查)/.test(q))return;
  // An explicit change of subject beats a generic conversational prefix.
  const subject=(s:string)=>s.match(/支付|购物车|库存|事务|运费|金额|总价|对账/)?.[0];
  const next=subject(q),old=subject(prior.objective);
  if(next&&old&&next!==old&&!(['金额','总价'].includes(next)&&['金额','总价'].includes(old)))return;
  const ref=/^(继续|接着|刚才|上次|上一|这个|那个|那你|这次|刚刚|你刚|你上|你具体|对此|基于上述|为什么这么|能否继续|再查一下|还有呢)/i.test(q);
  const follow=/^(?:好的?[，, ]*)?(?:请|麻烦|帮我|你|给我|把|进行|再|先|直接|帮忙|我想|一下|那|就|可以|\s)*(?:修改|改|修复|修|验证|测试|运行|执行|回滚|解释|说说|继续|查一下|检查|提交|确认)(?:一下|吧|这个|那个|这段|它|代码|问题|上面|刚才|上次|结果|改动|变更|[，,。？? ]|下|了|好|吗|呢|$)/.test(q);
  if(ref||follow||/^(?:user_id|订单号|单号|id)\s*(?:为|是|[:=：]|\d)|^(依据呢|为什么|怎么证明|然后呢|确定吗|有证据吗|改了什么)[?？。]*$/i.test(q))return prior;
}
// Task identity is bookkeeping only. The working window follows the session,
// with project isolation enforced independently and the request budget applied downstream.
export function workingHistory(history:any[],project:string){
  const scoped=history.filter(m=>m.triageProject===project&&!m.runtimeNotice);
  const exchanges:{user:any,answer:any,batches:{call:any,results:any[]}[]}[]=[];
  let user:any, answer:any, batches:{call:any,results:any[]}[]=[];
  const flush=()=>{if(user&&answer)exchanges.push({user,answer,batches});user=undefined;answer=undefined;batches=[];};
  for(let i=0;i<scoped.length;i++){
    const m=scoped[i];
    if(m.role==='user'){flush();user=m;continue;}
    if(!user||m.traceId!==user.traceId||m.role!=='assistant')continue;
    const calls=Array.isArray(m.content)?m.content.filter((x:any)=>x.type==='toolCall'):[];
    if(calls.length){
      // Retain only complete successful read-only evidence pairs, not an earlier action or its authorization.
      const results:any[]=[];
      for(let j=i+1;j<scoped.length&&scoped[j].role==='toolResult'&&scoped[j].traceId===m.traceId;j++){
        const r=scoped[j];
        if(!r.isError&&r.details?.ok===true&&['db_query','code_read'].includes(r.toolName)&&calls.some((x:any)=>x.id===r.toolCallId&&x.name===r.toolName)&&!results.some(x=>x.toolCallId===r.toolCallId))results.push(r);
      }
      if(results.length)batches.push({call:m,results});
    }else{const [final]=compactMessages([m]);if(final)answer=final;}
  }
  flush();
  // Prefer the latest source evidence. Keep the normal budget and do not resend the full audit trail.
  let remaining=10000, count=0;
  const keep=new Map<any,any[]>();
  for(const turn of exchanges.slice(-5).reverse())for(const batch of turn.batches.slice().reverse())for(const r of batch.results.slice().reverse()){
    if(count>=5)break;
    const bytes=Buffer.byteLength(JSON.stringify(r.content),'utf8');
    if(bytes>remaining||bytes>6200)continue;
    remaining-=bytes;count++;keep.set(batch,[r,...keep.get(batch)??[]]);
  }
  return exchanges.flatMap(({user,answer,batches})=>[user,...batches.flatMap(batch=>{
    const chosen=keep.get(batch);if(!chosen)return [];
    const ids=new Set(chosen.map(x=>x.toolCallId));
    return [{...batch.call,content:batch.call.content.filter((x:any)=>x.type==='toolCall'&&ids.has(x.id))},...chosen.map(({details,...result})=>result)];
  }),answer]);
}
