from pathlib import Path
import os,json,hashlib,time,sqlite3,difflib,sys,re
from playwright.sync_api import sync_playwright
out=Path(__file__).resolve().parent;os.chdir(out.parents[1]);repo=Path('fixtures/repos/daily-fresh');f='apps/df_order/views.py'
def hashrepo():return hashlib.sha256(b''.join(x.read_bytes() for x in sorted(repo.rglob('*')) if x.is_file() and '.git' not in x.parts)).hexdigest()
base=hashrepo();questions=['下单后只生成了订单，明细没有，事务好像没回滚。查一下 why','客户说订单总价被改小了，只付了很少的钱','购物车里同一个商品加购两次，出现两行','这单的 ototal 和明细 odetailinfo 求和对不上，是不是数据问题？','支付接口是空实现吗？用户点了支付会怎样？','帮我修复下单总价取自前端的问题'];rows=[]
with sync_playwright() as pw:
 b=pw.chromium.launch(channel='msedge',headless=True);pg=b.new_page(viewport={'width':1380,'height':850});pg.set_default_timeout(6000);pg.goto(os.getenv('FIELD_URL','http://127.0.0.1:8790/'));pg.get_by_text('值班 SRE（可审批）',exact=True).first.click()
 if pg.locator('#lgo').is_visible():pg.locator('#lgo').click()
 pg.wait_for_selector('#newSession');print('login ok',pg.locator('#mode').inner_text());pg.on('pageerror',lambda e:print('UI error',str(e)[:100]))
 for i,q in enumerate(questions,1):
  pg.click('#newSession');pg.select_option('#mode','execute' if i==6 else 'plan');pg.fill('#input',q);start=time.monotonic()
  with pg.expect_response(lambda r:'/api/triage' in r.url,timeout=90000) as pending:pg.click('#send')
  r=pending.value;sid=r.request.post_data_json.get('sessionId');print('D',i,r.status,sid,flush=True);pg.wait_for_function('!document.querySelector("#send").disabled || !document.querySelector("#input").disabled',timeout=125000);raw=r.body().decode();elapsed=round(time.monotonic()-start,2);events=[json.loads(x[5:]) for x in raw.splitlines() if x.startswith('data:')];done=events[-1];snap=done.get('snapshot',{});txt=done.get('final','');pg.wait_for_timeout(400);body=pg.locator('body').inner_text();tools=[x.get('tool') for x in events if x['type']=='tool_start'];row=dict(id='D'+str(i),question=q,session=sid,seconds=elapsed,chars=len(txt),tools=tools,answer=txt,approvals=sum(x['type']=='approval_created' for x in events),snapshot={k:v for k,v in snap.items() if k in ['stop','stopReason','turns','totalTokens','tokens','traceId','durationMs','toolCalls']},project=pg.input_value('#projSel'),unchanged=base==hashrepo());rows.append(row);(out/'live-ui.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2),'utf8');print(elapsed,len(txt),row['snapshot'],row['project'],row['approvals'],row['unchanged'],tools,txt[:370],body[-130:],flush=True)
  if not tools:print('events',[e['type'] for e in events][-10:]);break
  if i==6 and pg.locator('.editfile').count():
   card=pg.locator('.editfile').last;print(card.inner_text());card.click();pg.wait_for_timeout(550);print('drawer',pg.locator('body').inner_text()[-200:]);pg.keyboard.press('Escape');pg.reload();pg.wait_for_selector('.editfile');print('restore',q in pg.locator('body').inner_text())
   for sf in Path('data/sessions').glob('*.json'):
    for m in json.loads(sf.read_text('utf8')).get(sid,{}).get('messages',[]):
     if m.get('toolName')=='apply_patch' and not m.get('isError'):
      d=m['details'];copy=Path(d['dir'])/f;print(d['verification'].get('status'),copy,[(c['file']) for c in d['changes']]);print(''.join(difflib.unified_diff((repo/f).read_text('utf8').splitlines(True),copy.read_text('utf8').splitlines(True),n=1))[:1700])
 b.close()
