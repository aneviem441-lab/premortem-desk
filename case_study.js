const fs=require('fs');
const PM=require('./site/engine.js'), PP=require('./site/parser.js');
const D='./site/data/'; const mk=JSON.parse(fs.readFileSync(D+'market.json'));
const load=(t)=>JSON.parse(fs.readFileSync(D+t+'.json'));
const SPY=load('SPY'); PM.prepare(SPY,{VIX:mk.VIX,BTC:mk.BTC}); const M={SPY,VIX:mk.VIX,BTC:mk.BTC};
const S=load('NVDA'); PM.prepare(S,M);
const idea='Long NVDA 3x over the weekend with $2k margin, account $10k';
const p=PP.parse(idea);
const asOf=S._p.idxOf.get('2025-01-24');
const r=PM.analyze(S,M,p.spec,{asOf});
const real=PM.simulate(S,asOf,r.spec,{});
console.log('asOf',S.dates[asOf],'close',S.c[asOf],'next open',S.o[asOf+1],'next close',S.c[asOf+1]);
console.log('verdict',r.verdict.level,r.verdict.reasons);
console.log('stats',JSON.stringify(r.stats));
console.log('raw',JSON.stringify(r.statsRaw));
console.log('pLiq',r.pLiq,'gapShare',r.gapShare,'maeWinP80',r.maeWinP80);
console.log('sizing',JSON.stringify(r.sizing));
console.log('stress',r.stress.map(s=>`${s.key}:${s.move==null?'NA':(s.move*100).toFixed(1)}% ${s.date||''} → ${s.pnl==null?'NA':(s.pnl*100).toFixed(0)}%`).join(' | '));
console.log('REAL',JSON.stringify({rom:real.rom, how:real.how, price:real.priceRetSide, gap:real.firstGap}));
// with suggested 2x
const r2=PM.analyze(S,M,Object.assign({},p.spec,{leverage:2}),{asOf});
const real2=PM.simulate(S,asOf,r2.spec,{});
console.log('2x verdict',r2.verdict.level,'cvar$',r2.stats.cvar95*2000,'real2',real2.rom);
// live
const rl=PM.analyze(S,M,p.spec,{});
console.log('\nLIVE',rl.asOfDate,rl.verdict.level,rl.verdict.reasons, 'cvar$',rl.stats.cvar95*2000,'n',rl.stats.n);
console.log('stress',rl.stress.map(s=>`${s.key}:${s.move==null?'NA':(s.move*100).toFixed(1)}% ${s.date||''} → ${s.pnl==null?'NA':(s.pnl*100).toFixed(0)}%`).join(' | '));
