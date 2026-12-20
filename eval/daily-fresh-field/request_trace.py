"""Join actual SDK outbound bodies to the isolated run, not to reconstructed history."""
import json
from field_evidence import fingerprint

def correlate(evidence,events):
    requests=[x for x in events if 'http' not in x]
    statuses={x['n']:x['http'] for x in events if 'http' in x}
    steps=evidence['steps'];ids=[fingerprint(s['callId']) for s in steps]
    unique=len(set(ids))==len(ids) and all(s['callId'] for s in steps)
    complete=bool(requests) and unique and evidence['complete'] and all(not r.get('unknown') and r['n'] in statuses for r in requests)
    links=[]
    for step,key in zip(steps,ids):
        first=next((r['n'] for r in requests if key in r.get('calls',[]) or any(t['id']==key for t in r.get('tools',[]))),None)
        states={};values=[]
        for req in requests:
            n=req['n'];matches=[t for t in req.get('tools',[]) if t['id']==key]
            if first is None or n<first:continue
            if not unique or req.get('unknown') or not step.get('outputHash') or len(matches)>1:state='unknown'
            elif not matches:state='not_present_by_id'
            elif not matches[0]['digest']:state='unknown'
            else:
                state='exact' if matches[0]['digest']==step['outputHash'] else 'different'
                if matches[0].get('freight10'):values.append(n)
            states.setdefault(state,[]).append(n)
        links.append(dict(step=step['step'],tool=step['tool'],firstObserved=first,states=states,freight10=values))
    return dict(observation='agent -> gateway; ID match only; missing before first sighting is unknown',coverageComplete=complete and all(x['firstObserved'] for x in links),requests=[dict(n=r['n'],http=statuses.get(r['n']),tools=len(r.get('tools',[])),unknown=r.get('unknown',False)) for r in requests],links=links)

def attach(t,row):
    f=t/'data/field-requests.jsonl';events=[json.loads(l) for l in f.read_text('utf8').splitlines()] if f.exists() else []
    row['requestTrace']=correlate(row['evidence'],events)
