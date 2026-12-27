import json, time, datetime as dt, sys
sys.path.insert(0,'/home/claude/premortem')
import mcp
snap=json.load(open('data_raw/snapshot.json'))
EQ=['NVDA','TSLA','AAPL','MSFT','AMZN','META','GOOGL','AMD','AVGO','MU','PLTR','COIN','MSTR','HOOD']
earn={}
rawall={}
for s in EQ:
    res=[]
    for attempt in range(3):
        try:
            txt=mcp.call('do_query',{'entry_id':'equity_calendar','params':{'symbol':s,'start_date':'2015-01-01','end_date':'2027-12-31'}})
            r=json.loads(txt)
            res=r['data']['results'] if r.get('data') else []
            break
        except Exception as e:
            print('retry',s,e, txt[:200] if 'txt' in dir() else ''); time.sleep(1)
    rawall[s]=res
    evs={}
    for x in res:
        actual=x.get('perf_report_dsclsr_date') or x.get('perf_brief_dsclsr_date')
        fore=x.get('perf_briefing_fore_dsclsr_date') or x.get('perf_report_fore_dsclsr_date')
        d=actual or fore
        if not d: continue
        tm=x.get('is_trading_time')
        timing='amc' if tm=='盘后' else ('bmo' if tm=='盘前' else 'unk')
        rt=x.get('report_type_name') or ''
        e={'d':d,'t':timing,'c':bool(actual),'rt':rt}
        evs.setdefault(d,[]).append(e)
    # merge same date
    merged=[]
    for d in sorted(evs):
        L=evs[d]
        t=next((e['t'] for e in L if e['t']!='unk'),'unk')
        c=any(e['c'] for e in L)
        merged.append({'d':d,'t':t,'c':c})
    # collapse events within 20 days: prefer confirmed actual; if both confirmed keep the earlier (annual report filings often come later)
    out=[]
    for e in merged:
        if out and (dt.date.fromisoformat(e['d'])-dt.date.fromisoformat(out[-1]['d'])).days<=25:
            prev=out[-1]
            if (not prev['c']) and e['c']:
                out[-1]=e if prev['t']=='unk' or e['t']!='unk' else {**e,'t':prev['t']}
            elif prev['t']=='unk' and e['t']!='unk' and prev['c']==e['c']:
                out[-1]={**prev,'t':e['t']}
            continue
        out.append(e)
    earn[s]=out
    print(s,len(out),'last:',out[-4:])
    time.sleep(0.3)
snap['earn']=earn
json.dump(snap,open('data_raw/snapshot.json','w'))
json.dump(rawall,open('data_raw/earn_raw.json','w'),ensure_ascii=False)
