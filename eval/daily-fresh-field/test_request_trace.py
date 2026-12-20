from request_trace import correlate,fingerprint
s={'steps':[dict(step=1,callId='a',tool='code_read',outputHash=fingerprint('abc'))],'complete':True}
k=fingerprint('a'); result=lambda t:dict(id=k,digest=fingerprint(t))
e=[dict(n=1,calls=[],tools=[]),dict(n=2,calls=[k],tools=[result('abc')]),dict(n=3,calls=[k],tools=[result('ab')]),dict(n=4,calls=[],tools=[]),dict(n=5,unknown=True)]
x=correlate(s,e);assert not x['coverageComplete'];assert x['links'][0]['states']=={'exact':[2],'different':[3],'not_present_by_id':[4],'unknown':[5]}
assert not correlate(s,[])['coverageComplete'];assert correlate(s,e[:2]+[dict(n=1,http=200),dict(n=2,http=200)])['coverageComplete']
assert not correlate(dict(steps=s['steps']*2,complete=True),e)['coverageComplete']
print('trace regression passed')
