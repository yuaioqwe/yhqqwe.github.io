import type {BudgetShortfall} from './budget-guard.js';
/** Derive a visible outcome from runtime evidence when the provider or wrap-up returns no text. */
export function outcomeNotice(stop:string, calls:number, approvals:number, edited:boolean){
 const why=stop==='UPSTREAM_ERROR'?'模型调用中断':stop==='AWAITING_APPROVAL'?'等待审批':stop==='REPEATED_ACTION'?'重复操作已停止':stop.includes('EXCEEDED')?'达到执行上限':'没有收到完整回答';
 const progress=calls===0?'尚未执行任何工具，无法给出调查结论。':`已调用 ${calls} 次工具，调查可能未完成。`;
 const action=edited?'已有代码副本，请先查看差异和验证结果，不要重复提交。':approvals?'已提交数据工单审批，请先核对审批记录，未执行 SQL。':calls?'请先核对本轮执行记录，再决定是否继续。':'请在本会话重试原问题，无需补充业务信息。';
 return `${why}。${progress}${action}`;
}


const amount=(currency:string,value:number)=>{
 const symbol=currency==='CNY'?'¥':currency==='USD'?'$':`${currency} `;
 return symbol+value.toFixed(2);
};
export function budgetShortfallNotice(s:BudgetShortfall){
 return `⚠️ **本轮未完成 · 模型预算不足**\n\n可用额度 **${amount(s.currency,s.available)}**，低于本次任务所需 **${amount(s.currency,s.required)}**。为避免继续消耗，**本轮没有发送模型请求**。\n\n已有问答和执行记录已保留；请补充预算或缩小调查范围后在本会话继续。`;
}
export function costLimitNotice(usedUsd:number, limitUsd:number){
 return `⚠️ **本轮未完成 · 费用预算已用尽**\n\n本轮累计费用 **${amount('USD',usedUsd)}**，已达到上限 **${amount('USD',limitUsd)}**。已停止继续调用模型，工具调用和原始记录已保留。\n\n请先核对已有证据，补充预算后可在本会话继续。`;
}
