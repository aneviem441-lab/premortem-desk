import json, re, os, hashlib
SITE='/home/claude/premortem/site'
html=open(f'{SITE}/index.html').read()
# data payload
data={}
for f in sorted(os.listdir(f'{SITE}/data')):
    if not f.endswith('.json'): continue
    d=json.load(open(f'{SITE}/data/{f}'))
    if f=='market.json':
        d={'VIX':d['VIX'],'BTC':{'dates':d['BTC']['dates'],'c':d['BTC']['c']}}
    data['data/'+f]=d
payload=json.dumps(data,separators=(',',':')).replace('</','<\\/')
# inline scripts
def inline(m):
    src=m.group(1)
    js=open(f'{SITE}/{src}').read().replace('</script','<\\/script')
    return f'<script>/* {src} */\n{js}\n</script>'
html=re.sub(r'<script src="([a-z]+\.js)"></script>', inline, html)
html=html.replace('<script>/* engine.js */', '<script>window.PM_DATA='+payload+';</script>\n<script>/* engine.js */',1)
# method tab: code links -> embedded note
html=re.sub(r'<h2>Code</h2>\s*<p>.*?</p>', '<h2>Code</h2>\n      <p>All the code is plain JavaScript embedded in this page. Use <em>View page source</em> to read <code>engine.js</code> (analogs, replay, stress, verdict), <code>parser.js</code>, <code>llm.js</code> (prompts, grounding check, template memo), <code>charts.js</code> and <code>app.js</code>. Nothing is minified. The walk-forward validation (Node) runs the same engine.js over 6,000 random historical trade ideas; its results are embedded as <code>data/validation.json</code> and shown on the Validation tab.</p>', html, flags=re.S)
html=html.replace('Source: <a href="validate.js">validate.js</a>, raw numbers in <a href="data/validation.json">validation.json</a>.','Source: the validation script runs the same engine.js shipped in this page.')
html=re.sub(r'\s*<meta property="og:image" content="og.png">','',html)
open('/home/claude/premortem/premortem.html','w').write(html)
print('bundle bytes', len(html.encode()), 'sha1', hashlib.sha1(html.encode()).hexdigest())
