import json
rows=json.load(open('/home/claude/premortem/validation_rows.json'))
v=json.load(open('/home/claude/premortem/site/data/validation.json'))
def m(rs,key):
    n=len(rs)
    if not n: return None
    br=cov=pin=bri=0
    for r in rs:
        x=r[key]; y=r['real']
        br+= y<x['p5']; cov+= x['p5']<=y<=x['p95']
        pin+= 0.05*(y-x['p5']) if y>=x['p5'] else 0.95*(x['p5']-y)
        bri+= (x['ploss']-(1 if y<0 else 0))**2
    return {'n':n,'breach95':br/n,'cover90':cov/n,'pinball05':pin/n,'brier':bri/n}
out={'generated':v['generated'],'N':len(rows),'tailK':{'normal':1.25,'event':1.4},'note':'Tail factor k fit on 2018-2022 entries only; OOS = entries on/after 2023-01-01. Analogs are always drawn from windows that closed before the entry date.','methods':v['methods'],'sets':{}}
for name,rs in [('dev',[r for r in rows if not r['oos']]),('oos',[r for r in rows if r['oos']])]:
    ev=[r for r in rs if r['ev']]
    d={'n':len(rs),'from':min(r['date'] for r in rs),'to':max(r['date'] for r in rs),
       'A':m(rs,'A'),'B':m(rs,'B'),'C':m(rs,'C'),
       'earningsWindow':{'n':len(ev),'A':m(ev,'A'),'B':m(ev,'B'),'C':m(ev,'C')},
       'byHorizon':{h:{'A':m([r for r in rs if r['htype']==h],'A'),'B':m([r for r in rs if r['htype']==h],'B')} for h in ['days','weekend','overnight','earnings']},
       'byVerdict':{}}
    for lv in ['PASS','HEDGE','RESIZE','RETHINK']:
        g=[r for r in rs if r['verdict']==lv]
        if not g: continue
        d['byVerdict'][lv]={'n':len(g),'meanROM':sum(r['real'] for r in g)/len(g),'liqRate':sum(r['realLiq'] for r in g)/len(g),
            'budgetBreach':sum((-r['real']*r['margin'])>200 for r in g)/len(g),'bigLoss50':sum(r['real']<=-0.5 for r in g)/len(g)}
    out['sets'][name]=d
json.dump(out,open('/home/claude/premortem/site/data/validation.json','w'))
for name in ['dev','oos']:
    s=out['sets'][name]; print(f"\n== {name} n={s['n']} {s['from']}..{s['to']}")
    for k in 'ABC': x=s[k]; print(f"  {k}: breach95={x['breach95']*100:.1f}% cover90={x['cover90']*100:.1f}% pinball={x['pinball05']:.4f} brier={x['brier']:.4f}")
    e=s['earningsWindow']; print('  earnings window n',e['n'])
    for k in 'ABC': x=e[k]; print(f"    {k}: breach95={x['breach95']*100:.1f}% cover90={x['cover90']*100:.1f}% pinball={x['pinball05']:.4f}")
    for h,dd in s['byHorizon'].items(): a=dd['A']; print(f"  {h:9s} n={a['n']} A breach={a['breach95']*100:.1f}% B breach={dd['B']['breach95']*100:.1f}%")
    for lv,dd in s['byVerdict'].items(): print(f"  {lv:8s} n={dd['n']:5d} meanROM={dd['meanROM']*100:6.1f}% liq={dd['liqRate']*100:5.1f}% budgetBreach={dd['budgetBreach']*100:5.1f}% loss>50%={dd['bigLoss50']*100:5.1f}%")
