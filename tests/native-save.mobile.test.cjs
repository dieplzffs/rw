'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {resolve} = require('node:path');
const {pathToFileURL} = require('node:url');
const {webkit} = require('playwright');
const Sim = require('../Colony/Web/sim.js');

test('a failed native write is visible, can be retried and a stale reply cannot overwrite success',async t=>{
  const browser=await webkit.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:568},isMobile:true,hasTouch:true});
  const s=Sim.create(42,undefined,{mapVersion:1,scenario:'pioneers',colonyCount:1});
  await page.addInitScript(saved=>{
    window.colonyNativeSave=saved;
    window.mode='ok';
    window.webkit={messageHandlers:{colonySave:{postMessage:value=>{
      if(window.mode==='defer') return new Promise((resolve,reject)=>{window.rejectOld=reject;});
      if(window.mode==='full') return Promise.reject(new Error('Save write failed'));
      window.committed=value;
      return Promise.resolve(true);
    }}}};
  },JSON.stringify({state:s,meta:Sim.emptyMeta()}));
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(pathToFileURL(resolve(__dirname,'../Colony/Web/index.html')).href);
  await page.locator('#play').waitFor();
  await page.evaluate(()=>{
    window.mode='defer';
    window.dispatchEvent(new Event('pagehide'));
    window.mode='full';
    window.dispatchEvent(new Event('pagehide'));
  });
  const alert=page.locator('#save-error');
  await alert.waitFor();
  assert.ok(await alert.evaluate(el=>el.clientWidth>=el.scrollWidth));
  await page.evaluate(()=>{window.mode='ok';});
  await page.getByRole('button',{name:'Повторить сохранение'}).tap();
  await alert.waitFor({state:'hidden'});
  await page.evaluate(()=>window.rejectOld(new Error('Old failure')));
  assert.ok(await alert.isHidden());
  assert.equal(await page.evaluate(()=>JSON.parse(window.committed).state.seed),s.seed);
  assert.deepEqual(errors,[]);
});

// Exercise the file:// entry point and the Swift shell's JSON interface.
// Each launch gets an empty browser store. Only the native message survives.
test('offline WebKit restores a ward and light duty from the native save message',async t=>{
  const browser=await webkit.launch();
  t.after(()=>browser.close());
  const errors=[];
  const launch=async snapshot=>{
    const context=await browser.newContext({viewport:{width:320,height:568},isMobile:true,hasTouch:true});
    // WebKit's offline flag also blocks the initial file:// navigation.
    await context.route(/^https?:/,request=>request.abort());
    await context.addInitScript(saved=>{
      window.colonyNativeSave=saved;
      window.webkit={messageHandlers:{colonySave:{postMessage:value=>{window.lastMessage=value;}}}};
    },snapshot);
    const page=await context.newPage();
    page.setDefaultTimeout(18000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(pathToFileURL(resolve(__dirname,'../Colony/Web/index.html')).href);
    await page.locator('#play').waitFor();
    return page;
  };
  const meta=Sim.emptyMeta();
  const state=Sim.create(711,meta,{mapVersion:1,scenario:'pioneers',colonyCount:1});
  const first=state.colonists[0];
  for(let i=0;i<3;i++) state.tiles[Sim.home-3*Sim.W+i].type='hut';
  state.stock.food=100;
  first.skills.farm.level=3;
  first.injuries={leg:26};
  assert.ok(Sim.colonyCommand(state,-1,{kind:'foster',person:first.id}));
  const child=state.children[0];
  const page=await launch(JSON.stringify({state,meta}));
  await page.locator('.person').first().tap();
  await page.getByRole('button',{name:/^Лёгкая смена/}).tap();
  const message=await page.evaluate(()=>window.lastMessage);
  const saved=JSON.parse(message).state;
  assert.ok(saved.colonists[0].lightDuty);
  assert.equal(saved.children[0].mentor,first.id);
  await page.context().close();

  const restored=await launch(message);
  await restored.getByRole('button',{name:'Время и цель экспедиции'}).tap();
  await restored.getByRole('button',{name:/^Дети под опекой/}).tap();
  await restored.getByRole('button',{name:new RegExp('^'+child.name)}).tap();
  const sheet=restored.locator('#sheet[data-panel=family]');
  await sheet.getByText('Сытые дни · 0 из 28').waitFor();
  assert.ok(await sheet.evaluate(el=>el.clientWidth>=el.scrollWidth));
  await sheet.getByRole('button',{name:/^Опекун/}).tap();
  await restored.getByRole('button',{name:/^Снять лёгкую смену/}).waitFor();
  assert.deepEqual(errors,[]);
});
