import json, datetime as dt, statistics as st
snap=json.load(open('data_raw/snapshot.json'))
raw=json.load(open('data_raw/earn_raw.json'))
rows=snap['rows']
EQ=['NVDA','TSLA','AAPL','MSFT','AMZN','META','GOOGL','AMD','AVGO','MU','PLTR','COIN','MSTR','HOOD','SPY','QQQ']
NAMES={'NVDA':'NVIDIA','TSLA':'Tesla','AAPL':'Apple','MSFT':'Microsoft','AMZN':'Amazon','META':'Meta Platforms','GOOGL':'Alphabet','AMD':'AMD','AVGO':'Broadcom','MU':'Micron','PLTR':'Palantir','COIN':'Coinbase','MSTR':'Strategy (MicroStrategy)','HOOD':'Robinhood','SPY':'S&P 500 ETF','QQQ':'Nasdaq-100 ETF'}
def rnd(x):
    m=abs(x)
    if m>=1000: return round(x,1)
    if m>=100: return round(x,2)
    if m>=1: return round(x,3)
    return round(x,5)
today=dt.date(2026,10,10)
# earnings from raw with correct priority
import sys
sys.path.insert(0,'/home/claude/premortem')
def events_for(s):
    res=raw.get(s) or []
    if s in ('MSFT','HOOD') and not res:
        import mcp
        txt=mcp.call('do_query',{'entry_id':'equity_calendar','params':{'symbol':s}})
        try: res=json.loads(txt)['data']['results']
        except Exception: res=[]
    byp={}
    for x in res:
        d=x.get('perf_brief_dsclsr_date') or x.get('perf_briefing_fore_dsclsr_date') or x.get('perf_report_dsclsr_date') or x.get('perf_report_fore_dsclsr_date')
        if not d: continue
        tm=x.get('is_trading_time'); t='amc' if tm=='盘后' else ('bmo' if tm=='盘前' else 'unk')
        conf=bool(x.get('perf_brief_dsclsr_date') or x.get('perf_report_dsclsr_date'))
        pe=x.get('period_ending')
        e={'d':d,'t':t,'c':conf}
        k=pe
        if k in byp:
            p=byp[k]
            # prefer brief (earliest confirmed) date
            if (conf and not p['c']) or (conf==p['c'] and d<p['d']): 
                if e['t']=='unk': e['t']=p['t']
                byp[k]=e
            elif p['t']=='unk' and t!='unk': p['t']=t
        else: byp[k]=e
    lst=sorted(byp.values(), key=lambda e:e['d'])
    out=[]
    for e in lst:
        if out and (dt.date.fromisoformat(e['d'])-dt.date.fromisoformat(out[-1]['d'])).days<=25:
            p=out[-1]
            if e['c'] and not p['c']: out[-1]={**e,'t':e['t'] if e['t']!='unk' else p['t']}
            elif p['t']=='unk' and e['t']!='unk': p['t']=e['t']
            continue
        out.append(e)
    return out
meta={'asof':snap['asof'],'universe':[],'source':{}}
for s in EQ:
    R=rows[s]
    dates=[r[0] for r in R]
    idx={d:i for i,d in enumerate(dates)}
    o=[rnd(r[1]) for r in R]; h=[rnd(r[2]) for r in R]; l=[rnd(r[3]) for r in R]; c=[rnd(r[4]) for r in R]
    earn=[]; nxt=None
    if s not in ('SPY','QQQ'):
        evs=events_for(s)
        known=[e['t'] for e in evs if e['t']!='unk']
        dom=max(set(known), key=known.count) if known else 'amc'
        for e in evs:
            if e['t']=='unk': e['t']=dom
            d=e['d']
            dd=dt.date.fromisoformat(d)
            if dd>dt.date.fromisoformat(dates[-1]):
                if nxt is None: nxt={'d':d,'t':e['t'],'est':not e['c'] and False}
                continue
            # find first trading index >= d
            if d < dates[0] or d > dates[-1]: continue
            j=next((i for i,x in enumerate(dates) if x>=d), None)
            if j is None or j==0: continue
            # reaction day: amc -> next trading day after announce date; bmo -> announce date itself
            if e['t']=='amc': rx = j+1 if dates[j]==d else j
            elif e['t']=='bmo': rx = j
            else:
                cand=[k for k in (j, j+1) if 0<k<len(dates)]
                rx=max(cand, key=lambda k: abs(o[k]/c[k-1]-1))
            # sanity: verify the reaction day has an unusually large gap vs neighbors; if not, search +-2 days
            if 0<rx<len(dates):
                win=[k for k in range(max(1,rx-2), min(len(dates),rx+3))]
                best=max(win, key=lambda k: abs(c[k]/c[k-1]-1))
                # only override when the declared day looks quiet compared to best
                if e['t']=='unk' and abs(c[rx]/c[rx-1]-1) < 0.35*abs(c[best]/c[best-1]-1): rx=best
                earn.append({'d':d,'t':e['t'],'rx':dates[rx]})
        if nxt is None and earn:
            last=dt.date.fromisoformat(earn[-1]['d'])
            est=last+dt.timedelta(days=91)
            while est<=today: est+=dt.timedelta(days=91)
            nxt={'d':est.isoformat(),'t':earn[-1]['t'],'est':True}
        elif nxt is not None:
            nxt['est']=False
    out={'t':s,'name':NAMES[s],'dates':dates,'o':o,'h':h,'l':l,'c':c,'earn':earn,'next':nxt,'rtoken':'R'+s+'USDT','perp':s+'USDT'}
    json.dump(out,open(f'site/data/{s}.json','w'),separators=(',',':'))
    meta['universe'].append({'t':s,'name':NAMES[s],'n':len(dates),'from':dates[0],'to':dates[-1],'next':nxt,'nearn':len(earn)})
    print(s,len(dates),'earn',len(earn),'next',nxt)
# market file: SPY, QQQ closes aligned + VIX + BTC + ETH by date
mk={}
for s in ['VIX','BTC','ETH']:
    R=rows[s]
    mk[s]={'dates':[r[0] for r in R],'c':[rnd(r[4]) for r in R]}
    if s in ('BTC','ETH'): mk[s]['o']=[rnd(r[1]) for r in R]
json.dump(mk,open('site/data/market.json','w'),separators=(',',':'))
json.dump(meta,open('site/data/meta.json','w'),separators=(',',':'),ensure_ascii=False)
