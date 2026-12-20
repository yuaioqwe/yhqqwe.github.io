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
def start(t,**kw):return sp.Popen([node,'--import','tsx','src/web-server.ts'],cwd=t,env={**env,**kw},creationflags=sp.CREATE_NO_WINDOW,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
def digest(d):return hashlib.sha256(b''.join(x.read_bytes() for x in sorted(d.rglob('*')) if x.is_file())).hexdigest()
@contextmanager
def run(**opts):
 with tempfile.TemporaryDirectory(dir=p,ignore_cleanup_errors=True) as tmp:
  t=Path(tmp);target=t/'fixtures/repos/daily-fresh';shutil.copytree(repo,target);shutil.copytree('fixtures/wiki',t/'fixtures/wiki');shutil.copytree('src',t/'src');shutil.copytree('web',t/'web');shutil.copy('package.json',t);shutil.copy('tsconfig.json',t);(t/'data').mkdir()
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  u='http://127.0.0.1:'+str(port);proc=start(t,WEB_PORT=str(port),TRIAGE_DATA_DIR=str(t/'data'),**opts)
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
    if id.startswith('D6'):
     for pair in (t/'data/review-pairs').glob('*.json'):
      for item in json.loads(pair.read_text('utf8')):
       if item['file']==view:
        row['diff']='\n'.join(difflib.unified_diff(item['before'].splitlines(),item['after'].splitlines(),n=0));print(row['diff'][:850]);row['written']=(t/'data/workspaces'/pair.stem/view).read_text('utf8')==item['after'].replace('\r\n','\n')
     row['verify']=[e['status'] for m in last.get('transcript',[]) for e in m.get('edits',[])];row['untouched']=digest(target)==digest(repo);print(row['verify'],row['untouched'])
    return row
   yield t,u,c,login,ask
  finally:
   if proc.poll() is None:proc.terminate();proc.wait(8)
def suite(label):
 rows=[];orig=digest(repo)
 with run() as (t,u,c,login,ask):
  for i,q in enumerate(qs,1):
   rows.append(ask('D'+str(i),q,'execute' if i==6 else 'plan'));(out/(label+'.json')).write_text(json.dumps(rows,ensure_ascii=False,indent=2),'utf8')
   if not rows[-1]['tokens']:break
 print('count',len(rows),'unchanged',digest(repo)==orig);return rows
