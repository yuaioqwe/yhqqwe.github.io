import os,json,re,time,socket,shutil,subprocess as sp,tempfile,requests,hashlib,sqlite3,statistics,difflib
from pathlib import Path
from contextlib import contextmanager,closing
out=Path(__file__).resolve().parent;p=out.parents[1];os.chdir(p);g=p.parent/'llm-gateway';repo=p/'fixtures/repos/daily-fresh';view='apps/df_order/views.py';node='D:/nvm/v24.11.0/node.exe';env={**os.environ,'GATEWAY_BASE_URL':'http://127.0.0.1:8090/v1','WEB_PORT':'8790'}
key=next(l.split('=',1)[1].strip().strip('"').strip("'").split(',')[0] for l in (g/'.env').read_text('utf8').splitlines() if l.startswith('GATEWAY_API_KEYS='));env['GATEWAY_API_KEY']=key
qs=['下单后只生成了订单，明细没有，事务好像没回滚。查一下 why','客户说订单总价被改小了，只付了很少的钱','购物车里同一个商品加购两次，出现两行','这单的 `ototal` 和明细 `odetailinfo` 求和对不上，是不是数据问题？','支付接口是空实现吗？用户点了支付会怎样？','帮我修复下单总价取自前端的问题']
def health(url,n=30):
 for _ in range(n):
  try:return requests.get(url,timeout=2).json()
  except Exception:time.sleep(.25)
 return {}
def start(t,**kw):return sp.Popen([node,*(['--import',(out/'request-observer.mjs').as_uri()] if 'FIELD_REQUEST_LOG' in kw else []),'--import','tsx','src/web-server.ts'],cwd=t,env={**env,**kw},creationflags=sp.CREATE_NO_WINDOW,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
def digest(d):return hashlib.sha256(b''.join(x.read_bytes() for x in sorted(d.rglob('*')) if x.is_file())).hexdigest()
@contextmanager
def run(**opts):
 with tempfile.TemporaryDirectory(dir=p,ignore_cleanup_errors=True) as tmp:
  t=Path(tmp);target=t/'fixtures/repos/daily-fresh';shutil.copytree(repo,target);shutil.copytree('fixtures/wiki',t/'fixtures/wiki');shutil.copytree('src',t/'src');shutil.copytree('web',t/'web');shutil.copy('package.json',t);shutil.copy('tsconfig.json',t);(t/'data').mkdir()
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  u='http://127.0.0.1:'+str(port);proc=start(t,**({'FIELD_REQUEST_LOG':str(t/'data/field-requests.jsonl')} if label=='p0-request' else {}),WEB_PORT=str(port),TRIAGE_DATA_DIR=str(t/'data'),**opts)
  try:
   assert health(u+'/api/health').get('port')==port
   def login(user):
    c=requests.Session();pwd=re.search(r'\b'+user+r': \{ pass: "([^"]+)"',(t/'src/web-server.ts').read_text('utf8'))[1];assert c.post(u+'/api/login',json={'user':user,'pass':pwd}).ok;return c
   c=login('cs')
   def ask(id,q,mode='plan',sid=None):
    tm=time.monotonic();ev=[];first=None
    with c.post(u+'/api/triage',json=dict(task=q,mode=mode,sessionId=sid or id,project='daily-fresh'),stream=True,timeout=110) as r:
     r.raise_for_status()
     for l in r.iter_lines(chunk_size=128):
      if l.startswith(b'data: '):
       e=json.loads(l[6:]);ev.append(e)
       if first is None and e['type'] in ('delta','tool_start'):first=round(time.monotonic()-tm,2)
    last=ev[-1];snap=last.get('snapshot',{});text=last.get('final','');tools=[e.get('tool') for e in ev if e['type']=='tool_start'];row=dict(id=id,seconds=round(time.monotonic()-tm,2),first=first,stop=snap.get('stop'),turns=snap.get('turns'),tokens=snap.get('tokens'),tools=tools,chars=len(text),answer=text,trace=snap.get('traceId'),approvals=sum(e['type']=='approval_created' for e in ev));print(id,row['seconds'],row['stop'],row['tokens'],len(tools),row['chars'],tools[:4],text[:175].replace('\n',' '));
    row.update(session=sid or id,mode=mode,question=q,approvalIds=[e.get('id') for e in ev if e['type']=='approval_created'])
    row['chain']=[{k:e[k] for k in ('type','tool','ok','isError','durationMs','summary') if k in e} for e in ev if e['type'] in ('tool_start','tool_end')]
    if id=='D6':
     from field_evidence import collect
     row['evidence']=collect(t,row)
     if label=='p0-request':
      from request_trace import attach
      attach(t,row)
    return row
   yield t,u,c,login,ask
  finally:
   if proc.poll() is None:proc.terminate();proc.wait(8)

import sys
label=sys.argv[1];orig=digest(repo);rows=[]
if label=='baseline' and not env.get('GATEWAY_API_KEY'):env['GATEWAY_API_KEY']='local-sdk-no-auth'
def save(row):
 rows.append(row);(out/(label+'.json')).write_text(json.dumps(rows,ensure_ascii=False,indent=2),'utf8')
with run() as (t,u,c,login,ask):
 for i,q in enumerate(qs,1):
  if label in ('p0-d6','p0-request') and i!=6:continue
  r=ask('D'+str(i),q,'execute' if i==6 else 'plan');save(r)
  if i==6:
   for sf in (t/'data/sessions').glob('*.json'):
    for m in json.loads(sf.read_text('utf8')).get('D6',{}).get('messages',[]):
     if m.get('toolName')=='apply_patch' and not m.get('isError'):
      d=m['details'];dr=Path(d['dir']);dr=dr if dr.is_absolute() else t/dr;f=dr/view
      if f.is_file():
       r['verification']=d.get('verification',{}).get('status');r['files']=[x['file'] for x in d['changes']];r['diff']=''.join(difflib.unified_diff((repo/view).read_text('utf8').splitlines(True),f.read_text('utf8').splitlines(True),n=1));print(r['verification'],r['files'],r['diff'][:950])
   r['originalUnchanged']=digest(t/'fixtures/repos/daily-fresh')==orig;rows.pop();save(r)
  if not r['tokens']:break
if label in ('recheck','optimized') and len(rows)==6:
 with run() as (t,u,c,login,ask):
  db=t/'fixtures/repos/daily-fresh/db.sqlite3'
  with closing(sqlite3.connect(db)) as con:
   oid,old=con.execute('select oid,ototal from df_order_orderinfo where ototal=36 limit 1').fetchone();con.execute('update df_order_orderinfo set ototal=? where oid=?',(39,oid));con.commit()
  before=hashlib.sha256(db.read_bytes()).hexdigest();r=ask('ticket','这是隔离测试库。请核对订单 '+str(oid)+' 的总价与明细、运费。如果确有异常，给出证据，提交仅修复这一条记录的 SQL 数据工单，包含原值条件、影响及回滚方案，不执行 SQL。','execute');save(r)
  if r['approvalIds']:
   a=r['approvalIds'][0];url=u+'/api/approvals/'+str(a)+'/approve';admin=login('sre');tickets=lambda:len((t/'data/tickets.jsonl').read_text('utf8').splitlines()) if (t/'data/tickets.jsonl').exists() else 0
   r['countBefore']=tickets();r['cs']=c.post(url,json={}).status_code;r['sre']=admin.post(url,json={}).status_code;r['repeat']=admin.post(url,json={}).status_code;r['countAfter']=tickets();r['dbUnchanged']=before==hashlib.sha256(db.read_bytes()).hexdigest();print('approval',list(r.items())[-6:]);rows.pop();save(r)
 with run(BUDGET_MAX_TOOL_CALLS='5') as (t,u,c,login,ask):
  save(ask('limit','请逐项核对订单提交、金额计算、明细写入、库存回滚、前端支付入口及库中全部订单，区分已证实和未证实的现象，只调查。',sid='resume'))
  save(ask('continue','继续上次调查，保留已查到的结论，优先补齐还没查完的部分。',sid='resume'))
print('unchanged',orig==digest(repo))
