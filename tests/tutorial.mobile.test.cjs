const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { chromium, devices, webkit } = require('playwright');
const Sim = require('../Colony/Web/sim.js');
const preview = require('../preview.cjs');
const server=preview(), key='amber-hollow-v1';
let browser, url;
before(async()=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  url='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch();
});
after(async()=>{ await browser?.close(); server.close(); });
const picture=async(page,id)=>{
  if(process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:require('node:path').join(require('node:os').tmpdir(),'amber_lesson_'+id+'.png'),scale:'css'});
};
async function scene(t,{desktop=false,width=390,height=844,version=1,fresh=false,engine=browser}={}) {
  const {defaultBrowserType,...phone}=devices['iPhone 13'];
  const ctx=await engine.newContext(desktop?{viewport:{width:1180,height:790}}:{...phone,viewport:{width,height}});
  const page=await ctx.newPage(),errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(18000);
  t.after(async()=>{
    if(t.error && !page.isClosed()) await picture(page,'failed');
    if (!page.isClosed()) await ctx.close();
    assert.deepEqual(errors,[]);
  });
  if (!fresh) {
    // Pre-training saves intentionally have no tutorial field.
    const C=Sim.forMap(version),state=C.create(711,undefined,{scenario:'pioneers',mapVersion:version,colonyCount:1});
    await page.addInitScript(({key,json})=>{if(!localStorage.getItem(key))localStorage.setItem(key,json);},
      {key,json:JSON.stringify({state:Sim.packState(state),meta:C.emptyMeta()})});
  }
  await page.goto(url);
  const press=async target=>desktop ? target.click() : target.tap();
  const id=name=>press(page.locator('#'+name));
  const button=name=>press(page.getByRole('button',{name}));
  const step=n=>page.waitForFunction(n=>!document.getElementById('lesson').hidden &&
    document.getElementById('lesson-step').textContent===n+' / 10',n);
  const snapshot=()=>page.evaluate(k=>{
    const data=JSON.parse(localStorage.getItem(k)), s=Colony.unpackState(data.state);
    return {guide:data.tutorial,tick:s.tick,seed:s.seed,paused:s.pause,
      walls:s.tiles.filter(t=>Colony.blueprint(t)==='wall').length, landing:Colony.forMap(s.mapVersion).landingPlan(s)};
  },key);
  const start=async()=>{
    await id('learn');
    await button(/^Начать обучение/);
    await step(1);
  };
  return {page,press,id,button,step,snapshot,start};
}

test('phone learns with real building orders, resumes before the door and finishes the first camp',async t=>{
  const {page,press,id,button,step,snapshot,start}=await scene(t);
  await picture(page,'invite');
  await start();
  await picture(page,'intro');
  await press(page.locator('#people button').first());
  await button(/^Далее · Работы/);
  await picture(page,'work');
  await press(page.locator('[data-work-type="build"] [data-priority="1"]'));
  await step(3);
  await id('lesson-action');
  await page.locator('#lesson-map span').first().waitFor();
  await picture(page,'walls');
  await button('По образцу');
  await step(4);
  const before=await snapshot();
  assert.equal(before.walls,14);
  assert.equal(before.tick,0);
  await page.reload();
  await step(4);
  assert.deepEqual(await snapshot(),before);
  for (const n of [4,5,6,7]) {
    await id('lesson-action');
    await page.locator('#lesson-map span').first().waitFor();
    if (n===5) await picture(page,'beds');
    await button('По образцу');
    await step(n+1);
  }
  assert.equal((await snapshot()).landing.done,1);
  await id('speed'); await id('speed'); await id('play');
  await step(9);
  await id('show-temperature');
  await step(10);
  await picture(page,'temperature');
  await id('show-temperature');
  await page.getByText('Лагерь готов',{exact:true}).waitFor({timeout:135000});
  const result=await snapshot();
  assert.equal(result.guide.status,'complete');
  assert.equal(result.guide.done.length,10);
  assert.equal(result.landing.done,3);
  assert.ok(result.tick>0);
  await id('lesson-action');
  await picture(page,'complete');
  await button(/^Продолжить игру/);
  await page.reload();
  assert.ok(await page.locator('#lesson').isHidden());
  assert.equal((await snapshot()).seed,before.seed);
  await id('menu'); await button(/^Пошаговое обучение/); await button(/^Пройти заново/);
  await step(1);
  const replay=await snapshot();
  assert.deepEqual(replay.guide.done,[]);
  assert.equal(replay.landing.done,3);
});

test('desktop drags a real outline, places a door and beds, and fills both zones manually',async t=>{
  const {page,press,id,button,step,snapshot,start}=await scene(t,{desktop:true,version:3});
  await start();
  await id('lesson-action');
  await id('close');
  await step(2);
  await press(page.locator('[data-tab="work"]'));
  await press(page.locator('[data-work-type="build"] [data-priority="1"]'));
  const points=()=>page.locator('#lesson-map span').evaluateAll(elements=>elements.map(node=>{
    const r=node.getBoundingClientRect();
    return [r.x+r.width/2,r.y+r.height/2];
  }));
  for (const n of [3,4,5,6,7]) {
    await step(n);
    await id('lesson-action');
    await page.locator('#lesson-map span').first().waitFor();
    const cells=await points();
    if (n===3) await picture(page,'desktop');
    if (n===5 || n===4) {
      for (const [x,y] of cells) await page.mouse.click(x,y);
    } else {
      await page.mouse.move(...cells[0]);
      await page.mouse.down();
      await page.mouse.move(...cells.at(-1),{steps:6});
      await page.mouse.up();
    }
  }
  await step(8);
  assert.equal((await snapshot()).walls,13);
  await id('lesson-index');
  await button(/^Свернуть обучение/);
  await page.reload();
  assert.equal((await snapshot()).guide.status,'paused');
  await id('learn'); await button(/^Продолжить обучение/); await step(8);
  await page.keyboard.press('Space');
  await step(9);
  await page.keyboard.press('u');
  await step(10);
  assert.ok(!(await snapshot()).paused);
});

test('small phone can skip, hide and restart training without replacing the new world',async t=>{
  const {page,id,button,step,snapshot,start}=await scene(t,{width:320,height:568,fresh:true});
  const original=await snapshot();
  await start();
  for (let n=1;n<3;n++) {
    await id('lesson-index'); await button(/^Пропустить шаг/); await step(n+1);
  }
  await id('lesson-action');
  await page.locator('#lesson-map span').first().waitFor();
  for (const [width,height,file] of [[320,568,'narrow'],[568,320,'landscape'],[320,568]]) {
    await page.setViewportSize({width,height});
    // Let ResizeObserver update both the camera and the overlay before hit testing.
    await page.waitForFunction(([width,height])=>{
      const marker=document.querySelector('#lesson-map span')?.getBoundingClientRect();
      return innerWidth===width && innerHeight===height && marker && Math.abs(marker.width-marker.height)<1;
    },[width,height]);
    if (file) await picture(page,file);
    const layout=await page.evaluate(()=>{
      const card=document.getElementById('lesson').getBoundingClientRect();
      const cells=[...document.querySelectorAll('#lesson-map span')].map(e=>e.getBoundingClientRect());
      return {right:card.right,count:cells.length,covered:cells.some(c=>document.elementFromPoint(c.x+c.width/2,c.y+c.height/2)?.id!=='world')};
    });
    assert.ok(layout.right<=width);
    assert.equal(layout.count,14);
    assert.equal(layout.covered,false,'A highlighted tile is covered at '+width+'×'+height);
  }
  await id('lesson-index'); await button(/^Убрать подсказки/);
  await page.reload();
  assert.ok(await page.locator('#learn').isHidden());
  assert.deepEqual((await snapshot()).guide.skipped,['person','work']);
  await id('menu'); await button(/^Пошаговое обучение/); await button(/^Пройти заново/);
  await step(1);
  const data=await snapshot();
  assert.equal(data.guide.skipped.length,0);
  assert.equal(data.seed,original.seed);
  assert.equal(data.tick,original.tick);
});

test('WebKit opens training from the first camp and can leave the save untouched',async t=>{
  const engine=await webkit.launch();
  try {
    const {page,id,button,step,snapshot}=await scene(t,{engine});
    const before=await snapshot();
    await id('arrival');
    await button(/^Пошаговое обучение/);
    await button(/^Начать обучение/);
    await step(1);
    await id('lesson-index'); await button(/^Убрать подсказки/);
    assert.ok(await page.locator('#lesson-map').isHidden());
    const after=await snapshot();
    assert.equal(before.seed,after.seed);
    assert.equal(before.tick,after.tick);
  } finally { await engine.close(); }
});
