'use strict';
// A full active sample on the packaged offline entry point. Desktop WebKit
// exercises UI and sampling logic only. Compare performance on real devices.
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const { readFileSync } = require('node:fs');
const { webkit } = require('playwright');
const { benchmarkSave } = require('./benchmark-save.cjs');

async function run() {
  const bundle = process.env.AMBER_IOS_BUNDLE;
  const city = process.env.AMBER_IOS_CITY === '1';
  if (city) assert.ok(bundle,'Set AMBER_IOS_BUNDLE to an extracted -IncludeCity package');
  const web = bundle ? resolve(bundle,'Colony/Web') : resolve(__dirname,'../Colony/Web');
  const file = city ? 'benchmark-city.json' : 'benchmark-100.json';
  const snapshot = bundle ? readFileSync(resolve(web,file),'utf8') : benchmarkSave();
  const initial = JSON.parse(snapshot).state;
  if (city) assert.ok(initial.research.completed.includes('robotics'));
  else assert.equal(initial.colonists.length,100);
  const browser = await webkit.launch();
  try {
    const viewport = {width:320,height:568};
    const context = await browser.newContext({ viewport, isMobile:true, hasTouch:true });
    await context.route(/^https?:/,request => request.abort());
    await context.addInitScript(saved => {
      window.colonyNativeSave = saved;
      window.webkit = { messageHandlers:{ colonySave:{ postMessage:async value => {
        window.latest = JSON.parse(value);
        return true;
      } } } };
    },snapshot);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    page.setDefaultTimeout(20000);
    await page.goto(pathToFileURL(resolve(web,'index.html')).href);
    const tap = name => page.getByRole('button',{name,exact:typeof name==='string'}).tap();
    const graphics = async () => {
      await tap('Меню');
      await tap(/^Графика/);
    };
    await graphics();
    await tap(/^Измерить плавность/);
    await tap('Запустить время');
    await page.waitForTimeout(33000);
    await tap('Пауза');
    await graphics();
    const sheet = page.locator('#sheet');
    await sheet.getByRole('button',{name:/^Повторить замер/}).scrollIntoViewIfNeeded();
    const text = await sheet.innerText();
    assert.match(text,/Замер завершён.*кадр\/с/);
    assert.match(text,/такт симуляции/);
    assert.ok(await sheet.evaluate(el=>el.clientWidth>=el.scrollWidth));
    assert.deepEqual(errors,[]);
    const stats = await page.evaluate(()=>({
      residents:window.latest.state.colonists.length,
      tick:window.latest.state.tick,
      seed:window.latest.state.seed,
      robotics:window.latest.state.research?.completed.includes('robotics') ?? false,
      savedTimings:/drawP95|frameP95|tickP95/.test(JSON.stringify(window.latest))
    }));
    assert.equal(stats.seed,initial.seed);
    assert.equal(stats.robotics,city);
    assert.ok(stats.residents>0);
    if (!city) assert.equal(stats.residents,100);
    assert.ok(stats.tick>initial.tick);
    assert.equal(stats.savedTimings,false);
    console.log({viewport,...stats,sample:text.split('\n').filter(line=>/Замер завершён|интервалов между кадрами/.test(line))});
    if (process.argv[2]) await page.screenshot({path:process.argv[2]});
  } finally { await browser.close(); }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
