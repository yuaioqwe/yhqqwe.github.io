export function validChange(name: string, args: unknown): boolean {
  if (!['ticket.create','ticket_create'].includes(name) || !args || typeof args !== 'object') return false;
  const a = args as Record<string, unknown>;
  if (typeof a.project !== 'string' || !a.project.trim() || typeof a.title !== 'string' || a.title.trim().length < 4 || typeof a.detail !== 'string' || a.detail.trim().length < 10 || typeof a.sql !== 'string' || !/^P[0-3]$/.test(String(a.severity))) return false;
  // 数据变更必须写清影响范围和回退方案，不能只塞在自由文本里。
  if (typeof a.impact !== 'string' || a.impact.trim().length < 6 || typeof a.rollback !== 'string' || a.rollback.trim().length < 8) return false;
  const sql = a.sql.trim().replace(/;$/, '').trim();
  if (sql.length > 4000 || /;|--|\/\*|\?|\b(?:drop|alter|attach|pragma|create|truncate)\b/i.test(sql)) return false;
  // 只审核单条 DML 草案，不作为执行器或 SQL 语义证明。
  return /^(?:update\s+\w+\s+set\s+\w+\s*=\s*.+?|delete\s+from\s+\w+)\s+where\s+\w+\s*(?:=|in\s*\()\s*\S.*$/is.test(sql) || /^insert\s+into\s+\w+\s*\([^)]+\)\s*values\s*\(.+\)$/is.test(sql);
}
export function publicHistory(items:any[]) {
  return items.filter(m=>m.role !== 'user' || typeof m.content !== 'string' || !/^（系统）(?:工单\/改动已提交审批，循环暂停。|上一轮模型调用中断了，没有输出。|本轮已到执行上限，不能再调用任何工具。)/.test(m.content));
}
