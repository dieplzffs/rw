'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit, devices } = require('playwright');
const { once } = require('node:events');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const preview = require('../preview.cjs');
const { attach } = require('../server/rooms.cjs');

for (const engine of [chromium, webkit]) test(engine.name() + ' · лобби на телефоне, приглашение и возврат в игру', { timeout: 180000 }, async t => {
  const server = preview(), hub = attach(server, { database: ':memory:' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const errors = [];
  let browser, desktop;
  t.after(async () => {
    await browser?.close();
    if (desktop !== browser) await desktop?.close();
    await hub.close();
    server.close();
    assert.deepEqual(errors, []);
  });
  browser = await engine.launch();
  desktop = engine === chromium ? browser : await chromium.launch();
  const host = await browser.newPage({ ...devices['iPhone 13'] });
  const guest = await desktop.newPage({ viewport: { width: 1100, height: 780 } });
  for (const page of [host, guest]) {
    page.setDefaultTimeout(30000);
    page.on('pageerror', e => { errors.push(e.stack); console.error(e.stack); });
  }
  async function shot(page, name) {
    if (process.env.AMBER_SCREENSHOTS) await page.screenshot({ path: join(tmpdir(), 'amber_' + name + '_' + engine.name() + '.png'), scale: 'css' });
  }
  const offline = page => page.evaluate(() => localStorage.getItem('amber-hollow-v1'));
  await host.goto(url);
  await host.click('#learn');
  await host.getByRole('button',{name:/^Начать обучение/}).click();
  await host.waitForSelector('#lesson');
  const localSave = await offline(host);
  await host.click('#menu');
  await host.click('.network-entry');
  await host.fill('#net-name', 'Ясень');
  await host.fill('#net-room-name', 'Долина янтарных сосен');
  await host.click('#net-create button');
  await host.click('#net-slots li:nth-child(4) button');
  await host.waitForSelector('#net-slots li:nth-child(4) em');
  const code = (await host.innerText('#net-copy')).slice(-6);
  await guest.goto(url + '/?room=' + code);
  await guest.fill('#net-name', 'Лиса');
  await guest.click('#net-join button');
  await guest.waitForSelector('#net-ready');
  assert.equal(await guest.locator('#net-slots button').count(), 0);
  assert.ok(await host.isDisabled('#net-ready'));
  await guest.fill('#net-text', 'Привет, соседи!');
  await guest.click('#net-chat button');
  await host.waitForSelector('#net-log p');
  await guest.click('#net-ready');
  await host.waitForSelector('#net-ready:enabled');
  assert.ok(await host.locator('#network').evaluate(d => d.scrollWidth === d.clientWidth));
  await shot(host, 'lobby_phone');
  await shot(guest, 'lobby_desktop');
  await host.click('#net-ready');
  for (const page of [host, guest]) await page.waitForSelector('.game[data-network=true] #people .person');
  for (const page of [host, guest]) {
    await page.waitForSelector('#lesson',{state:'hidden'});
    assert.ok(await page.locator('#learn').isHidden());
    assert.ok(await page.locator('#lesson-map').isHidden());
  }
  assert.ok(await guest.isDisabled('#play'));
  assert.ok(await host.isEnabled('#play'));
  await host.click('#play');
  await guest.waitForSelector('#play[data-label="Пауза у хозяина"]');
  await host.click('#speed');
  await guest.waitForFunction(() => document.getElementById('speed').textContent.includes('3'));
  await shot(guest, 'first_camp');
  await guest.click('[data-tab=work]');
  const task = guest.locator('.work-list .work-options').first();
  const priority = await task.locator('button[aria-pressed=false]').first().getAttribute('data-priority');
  await task.locator('[data-priority="' + priority + '"]').click();
  await guest.click('#close');
  await guest.reload();
  await guest.waitForSelector('.game[data-network=true] #people .person');
  assert.ok(await guest.isDisabled('#speed'));
  await guest.click('[data-tab=work]');
  assert.equal(await task.locator('button[aria-pressed=true]').getAttribute('data-priority'), priority);
  await guest.click('#close');
  // Give a real map order from the second browser while the owner is connected.
  await guest.evaluate(()=>{
    const render=ColonyArt.render;
    ColonyArt.render=(canvas,state,view,...rest)=>{
      render(canvas,state,view,...rest);
      const {left,top}=canvas.getBoundingClientRect();
      const {W,standable}=Colony.forMap(state.mapVersion);
      const worker=state.colonists[0];
      const cell=[1,-W,W,-1].map(d=>worker.pos+d).find(p=>standable(state.tiles[p],state.tiles) &&
        !state.colonists.some(c=>c.pos===p) && !state.animals.some(a=>a.pos===p));
      window.moveCheck={pos:worker.pos,goal:worker.task?.pos,cell,
        x:left+view.x+(cell%W+.5)*ColonyArt.T*view.scale,
        y:top+view.y+(Math.floor(cell/W)+.5)*ColonyArt.T*view.scale};
    };
  });
  await guest.click('#people .person:first-child');
  await guest.waitForFunction(()=>Number.isFinite(window.moveCheck?.x));
  const {x,y,cell}=await guest.evaluate(()=>window.moveCheck);
  await guest.mouse.click(x,y,{button:'right'});
  const move=guest.getByRole('menuitem',{name:'Идти сюда'});
  if (await move.isVisible()) await move.click();
  await guest.waitForFunction(p=>window.moveCheck.goal===p && window.moveCheck.pos!==p,cell);
  await host.click('#play');
  await guest.waitForSelector('#play[data-label="Время идёт"]');
  await guest.waitForFunction(p=>window.moveCheck.pos===p,cell);
  const hour = await guest.innerText('#hour');
  await guest.waitForFunction(previous => document.getElementById('hour').textContent !== previous, hour);
  await guest.click('#people .person:first-child');
  await guest.waitForSelector('#sheet[open]');
  await shot(host, 'camp_phone');
  assert.equal(await offline(host), localSave);
  await host.click('#menu');
  await host.click('.network-entry');
  await host.click('#net-leave');
  await host.waitForSelector('.game:not([data-network])');
  assert.equal(await offline(host), localSave);
  await host.waitForSelector('#lesson');
  assert.equal(await host.innerText('#lesson-step'),'1 / 10');
  await guest.waitForSelector('#play:disabled');
  assert.ok(await guest.isDisabled('#speed'));
  await guest.keyboard.press('1');
  assert.equal(await guest.innerText('#speed'),'3×');
  await host.click('#menu');
  await host.click('.network-entry');
  await host.click('#net-restore button');
  await host.waitForSelector('.game[data-network=true] #play:enabled');
  await guest.waitForSelector('#play:disabled');
  await host.click('#play');
  await host.click('#menu');
  await host.click('.network-entry');
  await host.click('#net-export summary');
  await host.click('#net-issue');
  await host.waitForSelector('#net-secret');
  const transferKey = await host.innerText('#net-secret');
  assert.match(transferKey, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  await shot(host, 'export');
  const receiver = await desktop.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  receiver.on('pageerror', e => { errors.push(e.stack); console.error(e.stack); });
  await receiver.goto(url);
  await receiver.click('#menu');
  await receiver.click('.network-entry');
  await receiver.click('#net-import summary');
  await receiver.fill('#net-key', transferKey);
  await shot(receiver, 'import');
  await receiver.click('#net-claim button');
  await receiver.waitForSelector('.game[data-network=true] #play:enabled');
  assert.equal(await receiver.getAttribute('#play', 'data-label'), 'Запустить время');
  await host.waitForSelector('.game:not([data-network])');
  assert.equal(await offline(host), localSave);
  await host.close();
  if (await guest.isVisible('#sheet[open] #close')) await guest.click('#close');
  for (const page of [receiver, guest]) {
    await page.click('#menu');
    await page.click('.network-entry');
    await page.click('#net-finish summary');
    await page.click('#net-vote');
  }
  for (const page of [receiver, guest]) {
    await page.waitForSelector('#net-finale');
    assert.equal(await page.innerText('#net-outcome'), 'Партия завершена');
    assert.equal(await page.locator('#net-slots li.net-report').count(), 3);
    assert.ok(await page.locator('#network').evaluate(d => d.scrollWidth === d.clientWidth));
  }
  await shot(receiver, 'finale');
  await receiver.click('#net-ready');
  assert.ok(await receiver.isDisabled('#play'));
  await receiver.reload();
  await receiver.waitForSelector('#net-finale');
  assert.equal(await receiver.innerText('#net-outcome'), 'Партия завершена');
});

test('победа в прежнем сохранении и продолжение со своим нерешённым событием', async t => {
  const { DatabaseSync } = require('node:sqlite');
  const { mkdtempSync, rmSync } = require('node:fs');
  const Sim = require('../Colony/Web/sim.js');
  const C = Sim.forMap(3);
  const dir = mkdtempSync(join(tmpdir(), 'amber-finale-'));
  const database = join(dir, 'test.sqlite');
  const server = preview(), hub = attach(server, { database });
  const errors = [];
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const world = C.create(2026, undefined, { scenario: 'pioneers', eraProgression: true, colonySlots: ['bot'] });
  world.visionEnabled = world.multiplayer = true;
  world.name = 'Ясень';
  world.event = 'cache';
  world.pause = false;
  world.research = { completed: ['robotics'] };
  const db = new DatabaseSync(database);
  try {
    const slots = [{ name: 'Ясень', token: 'fixture', ready: true }, { name: 'Лён', bot: true, ready: true }];
    const state = { world: Sim.packState(world), terrain: [[], []], meta: C.emptyMeta() };
    db.prepare('INSERT INTO games VALUES (?, ?, ?, ?)').run('ABCD12', 'Лесной берег', JSON.stringify(slots), JSON.stringify(state));
  } finally { db.close(); }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true });
  page.on('pageerror', e => errors.push(e.stack));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('amber-network-session')) {
      sessionStorage.setItem('amber-network-session', JSON.stringify({ code: 'ABCD12', token: 'fixture' }));
    }
  });
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.waitForSelector('#net-extend');
  assert.match(await page.innerText('#net-record'), /Ясень/);
  assert.match(await page.innerText('#net-outcome'), /Научная победа/);
  assert.match(await page.innerText('#net-slots'), /Высокотехнологическая эпоха/);
  assert.ok(await page.locator('#network .net-content').evaluate(d => d.scrollWidth === d.clientWidth));
  assert.ok(await page.locator('#network').evaluate(d => d.scrollWidth === d.clientWidth));
  if (process.env.AMBER_SCREENSHOTS) await page.screenshot({ path: join(tmpdir(), 'amber_victory.png'), scale: 'css' });
  await page.click('#net-extend');
  await page.waitForSelector('#sheet[open][data-panel=event]');
  assert.equal(await page.isVisible('#network'), false);
  await page.click('#sheet-body button.action:last-of-type');
  await page.waitForSelector('#sheet:not([open])', { state: 'attached' });
  await page.reload();
  await page.waitForSelector('.game[data-network=true] #play:enabled');
  await page.click('#menu');
  await page.click('.network-entry');
  assert.match(await page.innerText('#net-goal'), /Свободная игра/);
});
