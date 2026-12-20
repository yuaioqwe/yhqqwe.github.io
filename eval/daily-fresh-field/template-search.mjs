import assert from 'node:assert/strict';
import {codeSearch,createCodeSearchTool,repoRevision} from '../../src/tools/code-search.ts';
const root='fixtures/repos/daily-fresh', tool=createCodeSearchTool(root);
for(const [pattern,glob] of [['pay_style',undefined],['pay','*.html'],['pay','**/*.html'],['支付','templates/**/*.html'],['savepoint','apps/df_order']]){
 const a={pattern,glob,context:1,max_results:20}; const s=(await tool.execute('check',a)).content[0].text;
 console.log(pattern,glob,s.split('分类')[0]);assert(s.includes(pattern==='savepoint'?'apps/df_order/views.py':'place_order.html'));assert(s.includes('扫描'));
}
const search=(glob,offset=0)=>codeSearch({pattern:'pay_style',glob,offset,max_results:1},root);
assert.equal((await search('apps/**/*.html')).total,0);
assert.equal((await search('templates/*.html')).total,0);
const x=await search('*.html');assert.equal(x.next_offset,1);assert.notEqual(x.hits[0].line,(await search('*.html',1)).hits[0].line);
console.log('OK',await repoRevision(root));
