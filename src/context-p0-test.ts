import assert from 'node:assert/strict';
import {fitBudget,estimate} from './context-budget.js';
import {resumeTask,workingHistory} from './task-memory.js';
import {checkpoint} from './turn-context.js';
const state={...checkpoint('a',undefined,'查订单事务',[],'确认了保存点'),taskId:'A'};
for(const q of ['好的，你进行修改这个代码吧','那你帮我修复一下','继续上次调查','你刚刚查询了数据库是吗'])assert.equal(resumeTask(state,'a',q),state,q);
for(const q of ['客户说订单总价被改小','购物车重复','那你查一下支付接口'])assert.equal(resumeTask(state,'a',q),undefined);
assert.equal(resumeTask(state,'b','继续'),undefined);
const history=Array.from({length:80},(_,i)=>[{role:'user',content:'q'+i},{role:'assistant',content:'answer'+i+'!'.repeat(500)}].map(m=>({...m,traceId:String(i),taskId:'A',triageProject:'a'}))).flat();
const ctx=workingHistory(history,'a');assert.equal(ctx.length,160);assert.equal(ctx.at(-1).traceId,'79');assert.equal(history.length,160);
const mixed=[...history.slice(-4),...[{role:'user',content:'微信支付为什么没扣款'},{role:'assistant',content:'起始过程'},{role:'assistant',content:'提交订单按钮 #order_btn 请求 /order/push/'}].map(m=>({...m,triageProject:'a',taskId:'payment',traceId:'p'})),...history.slice(-2).map(m=>({...m,triageProject:'b',traceId:'foreign'}))];
for(const q of ['你确定吗？把刚才查询的实际数据列出来给我看看。','具体是哪个页面、哪个按钮触发的？','把刚才这个问题的调查结果总结一下']){
  assert.equal(resumeTask(state,'a',q),undefined,q);
  const context=fitBudget([...workingHistory(mixed,'a'),{role:'user',content:q}],32000);
  assert(context.some(m=>m.traceId==='p'&&JSON.stringify(m.content).includes('#order_btn')),q);
  assert(!context.some(m=>m.traceId==='foreign' || JSON.stringify(m.content).includes('起始过程')),q);
  assert(context.some(m=>m.taskId==='A'),q);
}
assert.deepEqual(workingHistory(mixed,'unrelated'),[]);
const input=[...ctx,{role:'user',content:'继续'},...['1','2'].flatMap(id=>[{role:'assistant',content:[{type:'toolCall',id}]},{role:'toolResult',toolCallId:id,content:[{type:'text',text:id==='1'?'旧'.repeat(30000):'最新'}]}])];
const orig=JSON.stringify(input);const result=fitBudget(input,2048);assert.equal(orig,JSON.stringify(input));assert(estimate(result)<=2048);assert.deepEqual(result.slice(-5).map(m=>m.role),['user','assistant','toolResult','assistant','toolResult']);assert.equal(result.at(-3).toolCallId,'1');assert.equal(result.at(-1).content[0].text,'最新');console.log('P0 OK',estimate(input),estimate(result));
const long=[{role:'user',content:'现在的问题'},...Array.from({length:40},(_,i)=>[{role:'assistant',content:[{type:'toolCall',id:String(i)}]},{role:'toolResult',toolName:'code_read',toolCallId:String(i),content:[{type:'text',text:'数据'.repeat(500)}]}]).flat()];
const slim=fitBudget(long,3000);assert(estimate(slim)<=3000);assert.equal(slim.at(-1).toolCallId,'39');assert.match(slim[0].content,/现在的问题/);for(let i=1;i<slim.length;i+=2)assert.equal(slim[i].content[0].id,slim[i+1].toolCallId);console.log('batch pressure',estimate(slim));
