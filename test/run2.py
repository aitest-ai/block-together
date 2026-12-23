from e2e import *
import random
async def main():
  async with async_playwright() as pw:
    b=await browser(pw); code=new(); print(code)
    A=await join(b,code,'小明'); B=await join(b,code,'小華'); C=await join(b,code,'老師'); await same('加入',A,B,C)
    print('  ',await C.evaluate('T.sprites()'))
    await A.evaluate('''T.add('<block type="event_whenflagclicked" id="h" x="60" y="60"><next><block type="control_repeat" id="rp"><value name="TIMES"><shadow type="math_whole_number" id="rn"><field name="NUM">10</field></shadow></value><statement name="SUBSTACK"><block type="motion_movesteps" id="mv"><value name="STEPS"><shadow type="math_number" id="mn"><field name="NUM">10</field></shadow></value></block></statement></block></next></block>')''')
    await same('準備',A,B,C)
    rect=lambda p,id:p.evaluate("id=>{const r=T.ws().getBlockById(id).pathObject.svgPath.getBoundingClientRect();return [r.left,r.top,r.width,r.height]}",id)
    # A 真的用滑鼠拖住一塊，B 同時改數字：A 手上的東西不能被搶走
    x,y,w,h=await rect(A,'mv'); await A.mouse.move(x+8,y+12); await A.mouse.down(); await A.mouse.move(x+60,y+60,steps=5); await A.mouse.move(x+260,y+190,steps=8)
    await B.evaluate("T.ws().getBlockById('rn').setFieldValue('99','NUM')"); await asyncio.sleep(.8)
    print('  A 拖曳中',await A.evaluate("[T.ws().isDragging(),__bt.vm.editingTarget.blocks._blocks.rn.fields.NUM.value]"),' C 已看到',await C.evaluate("__bt.vm.editingTarget.blocks._blocks.rn.fields.NUM.value"))
    await A.mouse.up(); await same('拖曳與改數字同時',A,B,C)
    print('  ',await B.evaluate("[__bt.vm.editingTarget.blocks._blocks.mv.topLevel,__bt.vm.editingTarget.blocks._blocks.rn.fields.NUM.value]"))
    # 從積木盒真的拖一塊出來
    f=await B.evaluate("(()=>{const r=T.ws().getFlyout().getWorkspace().getTopBlocks(true)[1].pathObject.svgPath.getBoundingClientRect();return [r.left,r.top]})()")
    await B.mouse.move(f[0]+8,f[1]+12); await B.mouse.down(); await B.mouse.move(f[0]+90,f[1]+60,steps=6); await B.mouse.move(f[0]+420,f[1]+260,steps=10); await B.mouse.up(); await same('從積木盒拖出',A,B,C); print('  ',await A.evaluate('T.view()'))
    # 打字
    x,y,w,h=await rect(C,'mn'); await C.mouse.click(x+w/2,y+h/2); await C.keyboard.type('123'); await A.evaluate("T.ws().getBlockById('rn').setFieldValue('5','NUM')"); await asyncio.sleep(.7)
    print('  打字中沒被打斷',await C.evaluate("T.SB().WidgetDiv.isVisible()")); await C.keyboard.press('Enter'); await same('打字與改數字同時',A,B,C)
    print('  ',await A.evaluate("[__bt.vm.editingTarget.blocks._blocks.mn.fields.NUM.value,__bt.vm.editingTarget.blocks._blocks.rn.fields.NUM.value]"))
    # 舞台上拖角色
    s=await A.evaluate("(()=>{const r=document.querySelector('[class*=stage_stage] canvas').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()")
    await A.mouse.move(*s); await A.mouse.down(); await A.mouse.move(s[0]+80,s[1]-50,steps=8); await asyncio.sleep(.5); await A.mouse.up(); await same('舞台拖角色',A,B,C)
    print('  ',await B.evaluate("(()=>{const t=__bt.vm.runtime.targets[1];return [t.x,t.y,t.visible]})()"))
    # 斷線編輯
    await A.evaluate('''__bt.drop();T.add('<block type="looks_nextcostume" id="off" x="400" y="60"/>');T.ws().getBlockById('mn').setFieldValue('7','NUM')'''); await B.evaluate('''T.add('<block type="looks_hide" id="onl" x="400" y="160"/>')'''); await asyncio.sleep(1.5); await same('斷線期間兩邊都改',A,B,C); print('  ',await C.evaluate('T.view()'))
    # 截圖：位置提示
    for p,id in((B,'h'),(C,'off')):
        x,y,w,h=await rect(p,id); await p.mouse.click(x+12,y+h-12); await asyncio.sleep(.2)
        for i in range(8): await p.mouse.move(x+w+30+i*3,y+20+i*3); await asyncio.sleep(.12)
    await asyncio.sleep(.8); await A.screenshot(path='/tmp/a.png'); await A.click('#share'); await asyncio.sleep(.4); await A.screenshot(path='/tmp/share.png'); await A.keyboard.press('Escape')
    # 亂數壓力測試
    ACT='''async n=>{const {ws,SB}=__bt.workspace();const R=a=>a[Math.floor(Math.random()*a.length)];const ops=['motion_movesteps','looks_show','looks_hide','control_forever','control_if','motion_ifonedgebounce','looks_nextcostume'];
      for(let i=0;i<n;i++){try{const all=ws.getAllBlocks(false).filter(b=>!b.isShadow());const r=Math.random();
        if(r<.35||all.length<4)T.add('<block type="'+R(ops)+'" x="'+Math.floor(Math.random()*500)+'" y="'+Math.floor(Math.random()*500)+'"/>');
        else if(r<.7){const a=R(all),c=R(all);if(a!==c&&!a.getDescendants(false).includes(c)&&a.previousConnection){a.unplug(true);const k=(Math.random()<.4&&c.getInput('SUBSTACK')?.connection)||c.nextConnection;if(k)k.connect(a.previousConnection)}}
        else if(r<.85){const a=R(all);if(all.length>10)a.dispose(true)}
        else if(r<.95)R(all).moveBy(10,10); else ws.undo(false);
      }catch(e){console.warn('act',e.message)}await new Promise(z=>setTimeout(z,Math.random()*60))}}'''
    for r in range(8):
        await asyncio.gather(*[p.evaluate(ACT,40) for p in(A,B,C)]); await same(f'三人各亂做 40 步 #{r+1}',A,B,C)
    print('  積木數',await A.evaluate('T.ws().getAllBlocks(false).length'))
    # 舊版本
    await A.click('#history'); await asyncio.sleep(.6); await A.screenshot(path='/tmp/hist.png'); print('  版本數',await A.locator('#snaps li button').count())
    bt=A.locator('#snaps li button').last; await bt.click(); await bt.click(); await same('還原舊版本',A,B,C); print('  ',await B.evaluate('T.view()'))
    # 開啟 sb3 取代全部
    await B.evaluate('''__bt.vm.saveProjectSb3().then(x=>x.arrayBuffer()).then(x=>__bt.vm.loadProject(x))'''); await same('從電腦開啟 sb3',A,B,C)
    D=await join(b,code,'晚到'); await same('最後加入',A,D)
    for n,p in zip('ABC',(A,B,C)): print(n,[l[:260] for l in dict.fromkeys(p.logs) if not any(s in l for s in('Keyboard shortcut','ReadPixels','readback','flyoutinflater','variable blocks'))][:12])
    H1=await (await b.new_context(viewport={'width':1000,'height':760})).new_page(); await H1.goto(U); await asyncio.sleep(.5); await H1.screenshot(path='/tmp/home.png')
asyncio.run(main())
