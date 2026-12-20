import {createAssistantMessageEventStream,type StreamFunction} from '@earendil-works/pi-ai';

export const WINDOW_STOP = 'CONTEXT_WINDOW_EXCEEDED';
export const WINDOW_NOTICE = '本轮未完成：当前问题和调查证据超过可用上下文窗口。原始问答和工具记录已保留；请缩小日志时间窗、限定单个请求链路，或分步骤继续调查。';
export function inputCapacity(modelWindow:number, output:number, configured=process.env.TRIAGE_CONTEXT_TOKENS){
  const hint=Number(configured);
  const window=Number.isInteger(hint)&&hint>=2048 ? Math.min(modelWindow,hint) : modelWindow;
  const reserve=Math.max(1024,Math.ceil(window*0.05));
  const available=Math.max(0,window-output-reserve);
  return {window,output,reserve,available};
}
export function checkWindow(modelWindow:number, output:number, input:unknown, configured=process.env.TRIAGE_CONTEXT_TOKENS){
  const {window,output:out,reserve,available}=inputCapacity(modelWindow,output,configured);
  // Conservative wire-size proxy, not provider tokenization. Exclude runtime-only metadata.
  const estimatedInput=Buffer.byteLength(JSON.stringify(input),'utf8')+128;
  return {window,output:out,reserve,estimatedInput,blocked:estimatedInput+out+reserve>window || available<=0};
}
export function guardWindow(upstream:StreamFunction, observe:(check:ReturnType<typeof checkWindow>)=>void):StreamFunction{
  return (model,context,options)=>{
    const messages=context.messages.map(m=>m.role==='toolResult'?{role:m.role,toolCallId:m.toolCallId,content:m.content}:{role:m.role,content:m.content});
    const tools=context.tools?.map(t=>({name:t.name,description:t.description,parameters:t.parameters}));
    const output=options?.maxTokens??model.maxTokens;
    const check=checkWindow(model.contextWindow,output,{system:context.systemPrompt,messages,tools});
    observe(check);
    if(!check.blocked)return upstream(model,context,options);
    const stream=createAssistantMessageEventStream();
    stream.push({type:'error',reason:'error',error:{role:'assistant',content:[],api:model.api,provider:model.provider,model:model.id,
      usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},
      timestamp:Date.now(),stopReason:'error',errorMessage:WINDOW_STOP}});
    return stream;
  };
}
