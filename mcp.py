import json, sys, subprocess, os
URL="https://agent.bitget.com/mcp"
SIDF="/home/claude/premortem/data_raw/mcp_sid.txt"
def _curl(payload, sid=None, headers_out=False):
    cmd=['curl','-sS','-m','90','-X','POST',URL,'-H','Content-Type: application/json','-H','Accept: application/json, text/event-stream','-d',json.dumps(payload)]
    if sid: cmd+=['-H',f'mcp-session-id: {sid}']
    if headers_out: cmd+=['-D','-']
    r=subprocess.run(cmd,capture_output=True,text=True)
    return r.stdout
def init():
    out=_curl({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"premortem","version":"0.1"}}}, headers_out=True)
    sid=None
    for l in out.splitlines():
        if l.lower().startswith('mcp-session-id:'): sid=l.split(':',1)[1].strip()
    _curl({"jsonrpc":"2.0","method":"notifications/initialized"}, sid)
    open(SIDF,'w').write(sid)
    return sid
def _parse(body):
    lines=[l[5:].strip() for l in body.splitlines() if l.startswith('data:')]
    if not lines:
        try: return json.loads(body)
        except: return None
    return json.loads(lines[-1])
_n=[100]
def call(name,args,retry=True):
    sid=open(SIDF).read().strip() if os.path.exists(SIDF) else init()
    _n[0]+=1
    body=_curl({"jsonrpc":"2.0","id":_n[0],"method":"tools/call","params":{"name":name,"arguments":args}}, sid)
    d=_parse(body)
    if d is None:
        if retry:
            init(); return call(name,args,False)
        return body
    if 'error' in d:
        if retry:
            init(); return call(name,args,False)
        return json.dumps(d['error'])
    res=d['result']
    return '\n'.join(c['text'] for c in res.get('content',[]) if c.get('type')=='text')
if __name__=='__main__':
    print(call(sys.argv[1], json.loads(sys.argv[2]) if len(sys.argv)>2 else {}))
