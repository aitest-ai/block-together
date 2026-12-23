import asyncio, json, os, sys, urllib.request
from playwright.async_api import async_playwright
U=os.environ.get('BT_URL','http://localhost:8787')
H='''
window.T={
 ws(){return __bt.workspace().ws}, SB(){return __bt.workspace().SB},
 add(xml){const {ws,SB}=__bt.workspace();SB.Xml.domToWorkspace(SB.utils.xml.textToDom('<xml xmlns="http://www.w3.org/1999/xhtml">'+xml+'</xml>'),ws)},
 doc(){return JSON.stringify([...__bt.sync.capture()].filter(([k])=>k[0]!='m').sort((a,b)=>a[0]<b[0]?-1:1))},
 blocks(){return Object.values(__bt.vm.editingTarget.blocks._blocks).filter(b=>!b.shadow).map(b=>b.opcode).sort().join()},
 view(){return T.ws().getAllBlocks(false).filter(b=>!b.isShadow()).map(b=>b.type).sort().join()},
 sprites(){return __bt.vm.runtime.targets.filter(t=>t.isOriginal).map(t=>t.sprite.name).join()},
 idle(){const s=__bt.sync;return !s.inflight&&!s.ticking&&s.stale().size==0&&s.local(s.capture()).size==0&&s.lag()!=2}
}'''
async def join(b,code,name,**k):
    c=await b.new_context(viewport={'width':1280,'height':760},**k); p=await c.new_page()
    p.logs=[]
    p.on('console',lambda m:p.logs.append(m.type+': '+m.text) if m.type in('error','warning') else None)
    p.on('pageerror',lambda e:p.logs.append('PAGEERR '+str(e)))
    await p.goto(f'{U}/r/{code}'); await p.fill('#name',name); await p.click('#gate button')
    await p.wait_for_selector('#gate',state='hidden',timeout=60000); await p.evaluate(H); return p
async def settle(*ps):
    for i in range(80):
        await asyncio.sleep(.15)
        if all([await p.evaluate('T.idle()') for p in ps]):
            await asyncio.sleep(.3)
            if all([await p.evaluate('T.idle()') for p in ps]): return
    print('!! not settled',[await p.evaluate('[!!__bt.sync.inflight,[...__bt.sync.stale()].slice(0,5),[...__bt.sync.local(__bt.sync.capture())].slice(0,5)]') for p in ps])
async def same(tag,*ps):
    await settle(*ps); d=[await p.evaluate('T.doc()') for p in ps]; ok=len(set(d))==1
    v=[await p.evaluate('[T.blocks(),T.view()]') for p in ps]; vis=all(a==b for a,b in v)
    print(('PASS ' if ok and vis else 'FAIL ')+tag, '' if ok and vis else [(len(a.split(',')),len(b.split(','))) for a,b in v])
    if not ok:
        a,b=[dict(json.loads(x)) for x in d[:2]]
        for k in list({**a,**b}):
            if a.get(k)!=b.get(k): print('   ',repr(k),a.get(k),'|',b.get(k))
def new(): return json.load(urllib.request.urlopen(urllib.request.Request(U+'/api/rooms',method='POST',data=b'')))['code']
async def browser(pw): return await pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--use-gl=swiftshader','--enable-webgl','--ignore-gpu-blocklist','--enable-unsafe-swiftshader'],**({'proxy':{'server':os.environ['HTTPS_PROXY']}} if U.startswith('https') and os.environ.get('HTTPS_PROXY') else {}))
