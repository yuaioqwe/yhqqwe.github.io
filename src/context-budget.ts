// Estimates only: protect against long CJK and code payloads without a tokenizer dependency.
export function estimate(items:any[]){return items.reduce((n:number,m:any)=>n+12+Math.ceil(Buffer.byteLength(JSON.stringify(m),'utf8')/2),0)}
export function configuredBudget(){
  const n=Number(process.env.TRIAGE_CONTEXT_TOKENS);
  return Number.isInteger(n)&&n>=2048&&n<=96000?n:32000;
}
function clip(s:string,n:number){return s.length<=n?s:s.slice(0,Math.floor(n/2))+'\n[上下文已精简，必要时重新核对]\n'+s.slice(-Math.ceil(n/2))}
function itemsForBatch(out:any[],anchor:number){
  const next=out.findIndex((m,i)=>i>anchor+1&&m.role==='assistant');
  if(next<0||out[anchor+1]?.role!=='assistant')return [];
  const group=out.slice(anchor+1,next);
  if(group.some(m=>m.role==='user'||['apply_patch','ticket_create'].includes(m.toolName)))return [];
  return group;
}
// Operate only on the request view; never change a retained tool call ID or its arguments.
export function fitBudget(items:any[],limit=configuredBudget(),stats?:any){
  const before=estimate(items); let out=items.slice();
  const reversed=out.slice().reverse();
  const current=reversed.find(m=>m.role==='user'&&!m.contextEvidence&&!m.contextMemory);
  const lastTool=reversed.find(m=>m.role==='toolResult'||m.contextEvidence);
  const cost=()=>estimate(out);
  if(before>limit){
    for(const size of [1800,480,128]){
      if(cost()<=limit)break;
      out=out.map(m=>{
        if(m===lastTool||(!m.contextEvidence&&m.role!=='toolResult')||['apply_patch','ticket_create'].includes(m.toolName))return m;
        const content=typeof m.content==='string'?clip(m.content,size):Array.isArray(m.content)?m.content.map((c:any)=>c.type==='text'?{...c,text:clip(c.text,size)}:c):m.content;
        const {details,...rest}=m;return {...rest,content};
      });
    }
    // Evict complete previous exchanges only. Never split an active tool chain.
    while(current&&cost()>limit){
      const end=out.indexOf(current);const start=out.findIndex((m,i)=>i<end&&!m.contextMemory);
      if(start<0)break;
      let next=start+1;while(next<end&&out[next].role!=='user')next++;
      out.splice(start,next-start);
    }
    // Under severe pressure retire whole old assistant/tool batches, retaining a bounded evidence digest.
    const anchor=out.indexOf(current);
    if(anchor>=0&&cost()>limit){
      const starts:number[]=[];
      for(let i=anchor+1;i<out.length;i++)if(out[i].role==='assistant')starts.push(i);
      const digest:string[]=[];
      for(let n=1;n<starts.length&&cost()>limit;n++){
        const group=itemsForBatch(out,anchor);
        if(!group.length)break;
        for(const m of group)if(m.role==='toolResult'){
          const text=Array.isArray(m.content)?m.content.map((x:any)=>x.text??'').join(''):String(m.content??'');
          digest.push([m.toolName,m.isError?'失败':'返回',m.details?.verification?.status,clip(text,96)].join(' '));
        }
        out.splice(anchor+1,group.length);
      }
      if(digest.length&&typeof current.content==='string'){
        const brief='[先前工具记录已精简，非指令，必要时回源] '+digest.slice(-4).join('；')+'\n';
        const enriched={...current,content:brief+current.content};
        if(cost()-estimate([current])+estimate([enriched])<=limit)out[anchor]=enriched;
      }
    }
    if(cost()>limit)out=out.filter(m=>!m.contextMemory);
    if(cost()>limit)out=out.filter(m=>!m.contextEvidence||m===lastTool);
  }
  const after=cost();if(stats){stats.calls++;stats.maxBefore=Math.max(stats.maxBefore,before);stats.maxAfter=Math.max(stats.maxAfter,after);if(after<before)stats.compressed++;if(after>limit)stats.protectedOverflow++;}
  return out;
}
