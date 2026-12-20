import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {outcomeNotice} from '../../src/outcome-notice.js';
const [d]=JSON.parse(readFileSync(new URL('./before.json',import.meta.url),'utf8'));
assert.equal(d.chars,0);const text=outcomeNotice(d.stop,d.tools.length,d.approvals,false);assert.match(text,/模型调用中断.*尚未执行/);console.log(text);
assert.match(outcomeNotice('TOKEN_BUDGET_EXCEEDED',12,0,true),/执行上限.*已有代码副本/);
assert.match(outcomeNotice('AWAITING_APPROVAL',3,1,false),/审批.*未执行 SQL/);
assert.doesNotMatch(outcomeNotice('UPSTREAM_ERROR',1,0,false),/尚未执行任何工具/);