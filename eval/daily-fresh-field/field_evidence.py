"""Collect bounded evidence from an isolated field session, never raw tool payloads."""
import hashlib, json, re
from pathlib import Path

def fingerprint(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False).encode()).hexdigest()[:20]

def extract(messages, row):
    steps, pending = [], {}
    for m in messages:
        if m.get('role')=='user':
            steps, pending = [], {}
        parts=m.get('content',[])
        if not isinstance(parts,list): continue
        if m.get('role')=='assistant':
            for part in parts:
                if part.get('type')!='toolCall':continue
                name=part.get('name');args=part.get('arguments') or {};cid=part.get('id')
                step={'step':len(steps)+1,'callId':cid,'tool':name,'status':'missing_result','inputHash':fingerprint(args),'params':{}}
                for k,v in args.items():
                    if name not in ('wiki_lookup','code_read','code_search'):continue
                    if k in ('start','end','from','to','startLine','endLine','limit','offset','line','maxLines') and type(v)==int:step['params'][k]=v
                    if k in ('file','path','scene','level','kind','symbol','query','pattern','id','sceneId','project') and isinstance(v,str) and re.fullmatch(r'[\w\u4e00-\u9fff ./，。？、()_-]{1,120}',v) and not re.search(r'(?i)password|secret|key|token|bearer|\.env|密码|密钥|\d{8}',v):step['params'][k]=v
                steps.append(step)
                if cid:pending[cid]=step
        if m.get('role')!='toolResult':continue
        cid=m.get('toolCallId');step=pending.pop(cid,None)
        if not step:continue
        text='\n'.join(x.get('text','') for x in parts if x.get('type')=='text');d=m.get('details') or {};d=d if isinstance(d,dict) else {}
        step.update(status='error' if m.get('isError') else 'returned',chars=len(text),outputHash=fingerprint(text))
        if step['tool'] in ('wiki_lookup','code_read','code_search'):
            step['sources']=sorted(set(re.findall(r'(?:apps/|daily-fresh/)[\w./-]+\.(?:py|md)(?::\d+(?:-\d+)?)?',text)))[:12]
            step['revisions']=sorted(set(re.findall(r'\b[0-9a-f]{7,40}\b',text)))[:4]
            step['markers']=[k for k in ('运费','trans_cost','total_trans_price','ototal','STALE','截断','下单与订单落库') if k in text]
            step['freightValues']=sorted(set(re.findall(r'(?:trans_cost\s*=\s*|运费[：:为固定 ]{0,5})(\d{1,4})\b',text)))
            lines=[int(x) for x in re.findall(r'(?m)^\s*(\d{1,6})\s*[:|｜\t ]',text)]
            if lines:step['observedLineBounds']=[min(lines),max(lines)]
            for key in ('revision','commit','level','truncated','startLine','endLine','sceneId','stale'):
                val=d.get(key)
                if type(val) in (int,bool) or isinstance(val,str) and re.fullmatch(r'[a-f0-9]{7,40}|links|deps|summary|order-submit|cart',val):step[key]=val
        if step['tool']=='apply_patch':step['verification']=(d.get('verification') or {}).get('status')
    return {'trace':row['trace'],'session':row['session'],'steps':steps,'complete':bool(steps) and [x['tool'] for x in steps]==row['tools'] and all(x['status']!='missing_result' for x in steps),'context':'persisted tool results only; subsequent model input not observed'}

def collect(t,row):
    data=json.loads((t/'data/sessions/cs.json').read_text('utf8'))
    return extract(data[row['session']]['messages'],row)
