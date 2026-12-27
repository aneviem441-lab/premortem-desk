import json, subprocess, time, math, datetime as dt, sys
sys.path.insert(0,'/home/claude/premortem')
import mcp
EQ=['NVDA','TSLA','AAPL','MSFT','AMZN','META','GOOGL','AMD','AVGO','MU','PLTR','COIN','MSTR','HOOD','SPY','QQQ']
EXTRA={'BTC':'BTC-USD','ETH':'ETH-USD','VIX':'^VIX'}
P1=int(dt.datetime(2015,10,1).timestamp()); P2=int(time.time())
def yahoo(sym):
    url=f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?period1={P1}&period2={P2}&interval=1d&events=div%2Csplits&includeAdjustedClose=true"
    out=subprocess.run(['curl','-sS','-m','60','-A','Mozilla/5.0',url],capture_output=True,text=True).stdout
    d=json.loads(out)['chart']['result'][0]
    ts=d['timestamp']; q=d['indicators']['quote'][0]
    tz=d['meta'].get('gmtoffset',0)
    rows=[]
    for i,t in enumerate(ts):
        o,h,l,c,v=q['open'][i],q['high'][i],q['low'][i],q['close'][i],q['volume'][i]
        if None in (o,h,l,c): continue
        day=(dt.datetime.utcfromtimestamp(t+tz)).strftime('%Y-%m-%d')
        rows.append((day,o,h,l,c,v or 0))
    # dedupe by day keep last
    seen={}
    for r in rows: seen[r[0]]=r
    rows=[seen[k] for k in sorted(seen)]
    return rows, d['meta']
def rnd(x):
    if x==0: return 0
    m=abs(x)
    if m>=1000: return round(x,1)
    if m>=100: return round(x,2)
    if m>=1: return round(x,3)
    return round(x,5)
allrows={}
for s in EQ+list(EXTRA):
    ys=EXTRA.get(s,s)
    rows,meta=yahoo(ys)
    allrows[s]=rows
    print(s,len(rows),rows[0][0],rows[-1][0],rows[-1][4])
    time.sleep(0.4)
# earnings from bitget-mcp-server
earn={}
for s in EQ:
    if s in ('SPY','QQQ'): continue
    try:
        r=json.loads(mcp.call('equity_calendar',{'symbol':s,'start_date':'2015-01-01','end_date':'2027-12-31'}))
        res=r['data']['results'] if r.get('data') else []
    except Exception as e:
        print('earn fail',s,e); res=[]
    evs={}
    for x in res:
        d=x.get('perf_report_dsclsr_date') or x.get('perf_brief_dsclsr_date') or x.get('perf_briefing_fore_dsclsr_date') or x.get('perf_report_fore_dsclsr_date')
        if not d: continue
        tm=x.get('is_trading_time')
        timing='amc' if tm=='盘后' else ('bmo' if tm=='盘前' else 'unk')
        confirmed=bool(x.get('perf_report_dsclsr_date') or x.get('perf_brief_dsclsr_date'))
        prev=evs.get(d)
        if prev is None or (timing!='unk' and prev['t']=='unk') or (confirmed and not prev['c']):
            evs[d]={'d':d,'t':timing,'c':confirmed}
    # collapse events within 3 days (forecast vs actual duplicates) keep confirmed
    lst=sorted(evs.values(), key=lambda e:e['d'])
    out=[]
    for e in lst:
        if out and (dt.date.fromisoformat(e['d'])-dt.date.fromisoformat(out[-1]['d'])).days<=20:
            # keep the confirmed one / later actual
            if e['c'] and not out[-1]['c']: out[-1]=e
            elif e['c'] and out[-1]['c']:
                out.append(e)
            continue
        out.append(e)
    earn[s]=out
    print('earn',s,len(out),out[-3:] if out else None)
    time.sleep(0.3)
json.dump({'rows':allrows,'earn':earn,'asof':dt.datetime.utcnow().isoformat()+'Z'},open('data_raw/snapshot.json','w'))
print('saved')
