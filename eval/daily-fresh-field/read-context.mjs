import assert from 'node:assert/strict';
import {createCodeReadTool} from '../../src/tools/code-search.ts';
const t=createCodeReadTool('fixtures/repos/daily-fresh');
async function read(extra){const r=await t.execute('read',{path:'templates/df_order/place_order.html',from:60,lines:80,...extra});console.log(r.content[0].text.split('\n')[0],r.details.chars);return r.details}
const a=await read({});assert(a.complete&&a.content.includes('25.80')&&a.content.includes('parseFloat(count'));
const s=await read({mode:'slice'});assert.equal(s.from,60);assert.equal(s.to,139);assert.equal(s.next_from,140);assert(!s.complete&&s.prev_from);
const end=await read({mode:'slice',from:s.next_from});assert(!end.complete&&!end.next_from);
const b=await read({budget_chars:500});assert(b.chars<=500&&b.from===60&&b.next_from);
assert.equal((await read({from:99999})).code,'OUT_OF_RANGE');
const c=await read({mode:'block',from:64,lines:3});assert(c.from<=64&&c.to>=64&&c.returned_lines<=3);
assert.equal((await read({path:'../bad.py'})).code,'PATH_ESCAPE');
