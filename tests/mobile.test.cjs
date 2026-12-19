const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const { chromium, webkit, devices } = require('playwright');
const preview = require('../preview.cjs');
const Sim = require('../Colony/Web/sim.js');
const C = { ...Sim, create: (seed, meta, options) => Sim.create(seed, meta, { mapVersion: 1, ...options }) };

const gameWait = milliseconds => milliseconds * .5 / Sim.gameTimeScale;
// Long gameplay checks need every simulation step, but rendering every
// intermediate 16 ms canvas frame can time out on a busy test machine.
// Stay below the game's catch-up cap, even at 6x. Animation and speed
// checks use the normal frame-by-frame clock.
async function advancePlayClock(page, duration, state) {
  const interval = Math.min(256, Math.floor(C.tickDuration(state)/6));
  // The first callback after a reload establishes the frame origin.
  const warmup = Math.min(32, Math.ceil(duration));
  await page.clock.runFor(warmup);
  for(let remaining=Math.ceil(duration)-warmup; remaining>0; remaining-=interval) {
    await page.clock.fastForward(Math.min(remaining,interval));
  }
}
const key = 'amber-hollow-v1';
const server = preview();
const fixture = { state: C.create(711, C.emptyMeta(), { scenario: 'pioneers' }), meta: C.emptyMeta() };
let browser, url;
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server.close();
});

async function mobile(t, saved = fixture, desktop = false, engine = browser) {
  const { defaultBrowserType, ...device } = devices['iPhone 13'];
  const context = await engine.newContext(desktop ? { viewport: { width: 1100, height: 780 } } :
    { ...device, viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  if (saved) {
    await context.addInitScript(({ key, data }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data));
    }, { key, data: saved });
  }
  const page = await context.newPage();
  page.setDefaultTimeout(gameWait(6000));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(url);
  return page;
}
const snapshot = page => page.evaluate(k => {
  const save = JSON.parse(localStorage.getItem(k));
  save.state = Colony.unpackState(save.state);
  return save;
}, key);
const tap = (page, text) => page.getByRole('button', { name: text }).tap();
function discover(state, pos) {
  const scout = state.colonists.find(person => !person.dead);
  const original = scout.pos;
  scout.pos = pos;
  state.visionEnabled = true;
  Sim.forMap(state.mapVersion).vision(state);
  scout.pos = original;
}

test('the colony bot starts planning from the menu and can return time control to the player', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const page = await mobile(t, { state, meta });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await tap(page, 'Меню');
  await tap(page, /^Автобот/);
  assert.equal((await snapshot(page)).state.autoColony, true);
  await page.clock.runFor(C.tickDuration(state) * 2);
  await tap(page, 'Остановить автобота');
  const saved = (await snapshot(page)).state;
  assert.equal(saved.autoColony, false);
  assert.equal(saved.pause, true);
  assert.ok(saved.tiles.some(tile => tile.order === 'field' || tile.type === 'field'));
  assert.ok(saved.tiles.some(tile => tile.stockpile));
});

test('the storm forecast locates a fire and lets the player prioritize firefighters after reload', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  for (let dy = -6; dy <= 6; dy++) for (let dx = -5; dx <= 5; dx++) {
    state.tiles[camp + dx + dy * C.W] = { type: 'grass', variant: 0 };
  }
  state.tiles[camp + 2].type = 'tree';
  state.tick = 11;
  state.weather = 'storm';
  const page = await mobile(t, { state, meta });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      window.sawLightning = args[10].some(effect => effect.kind === 'lightning');
      render(...args);
    };
  });
  await page.locator('#play').evaluate(button => button.click());
  await page.clock.runFor(C.tickDuration(state) + 80);
  assert.ok(await page.evaluate(() => window.sawLightning));
  assert.equal((await snapshot(page)).state.fires[0].pos, camp + 2);
  await page.clock.runFor(gameWait(500));
  assert.ok(await page.evaluate(() => window.sawLightning));
  await page.clock.runFor(gameWait(450));
  assert.equal(await page.evaluate(() => window.sawLightning), false);
  await page.reload();
  await tap(page, 'Время и цель экспедиции');
  await tap(page, /^Показать пожар/);
  await tap(page, /^Потушить в первую очередь/);
  assert.equal((await snapshot(page)).state.fires[0].urgent, true);
  await page.locator('#play').evaluate(button => button.click());
  await page.clock.runFor(C.tickDuration(state) * 5);
  const after = (await snapshot(page)).state;
  // The storm also starts independent fires at the neighboring camps.
  assert.ok(after.tick > state.tick);
  assert.equal(C.fireAt(after, camp + 2), undefined);
  assert.ok(after.fires.every(fire => C.distance(camp, fire.pos) > 6));
});

test('a phone player opens the field forecast and changes the next crop without replacing the current one', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), field = camp + 3;
  for (let x = 0; x <= 4; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
  assert.equal(C.queuePlacement(state, [field, field + 1], 'field'), 2);
  assert.ok(C.setFieldCrop(state, field, 'greens'));
  const [grower, ...others] = state.colonists;
  grower.pos = grower.from = camp + 2;
  state.animals = [];
  state.incidents.next = state.threats.next = 10000;
  for (const work of Object.keys(C.workTypes)) C.setWorkPriority(state, grower.id, work, work === 'farm' ? 1 : 0);
  others.forEach(person => C.setDraft(state, person.id, true));
  state.pause = false;
  for (let i = 0; i < 10 && !state.tiles[field].cropNeed; i++) assert.ok(C.advance(state, meta));
  assert.equal(C.plantedCrop(state.tiles[field]), 'greens');
  const page = await mobile(t, { state, meta });
  const sheet = page.locator('#sheet');
  await page.locator('#materials').tap();
  await tap(page, /^Посевы/);
  await sheet.getByRole('button', { name: /Поле 1.*Зелень.*до ближайшего сбора/ }).tap();
  await sheet.getByText('Следующий посев · Зелень', { exact: true }).tap();
  await sheet.getByRole('button', { name: /^Корнеплоды/ }).tap();
  await sheet.getByText('Следующий посев · Корнеплоды', { exact: true }).waitFor();
  await sheet.getByText(/^Зелень · Обычная почва/).waitFor();
  const saved = (await snapshot(page)).state;
  assert.equal(C.fieldCrop(saved.tiles[field + 1]), 'roots');
  assert.equal(C.plantedCrop(saved.tiles[field]), 'greens');
});

test('phone frost advice changes only the next sowing across several fields', async t => {
  const state = C.create(711), camp = C.campPosition(state);
  state.tick = C.DAY * 8;
  state.weather = 'clear';
  state.pause = true;
  for (const [i,crop] of ['greens','grain'].entries()) {
    state.tiles[camp+2+i] = {type:'field',variant:0,fieldZoneId:i+1,fieldCrop:crop,plantedCrop:crop,ready:state.tick+5};
  }
  const page = await mobile(t,{state,meta:C.emptyMeta()});
  await page.locator('#materials').tap();
  await tap(page,/^Посевы/);
  await page.getByText(/Мороз · день 10/).waitFor();
  await tap(page,/Корнеплоды на всех полях/);
  const saved = (await snapshot(page)).state;
  assert.deepEqual([2,3].map(offset=>C.fieldCrop(saved.tiles[camp+offset])),['roots','roots']);
  assert.deepEqual([2,3].map(offset=>C.plantedCrop(saved.tiles[camp+offset])),['greens','grain']);
  assert.equal(await page.getByRole('button',{name:/Корнеплоды на всех полях/}).count(),0);
});

test('the phone defense plan sends civilians to a marked indoor shelter while a guard holds a post', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const cell = (x, y) => camp + x + y * C.W;
  for (let y = -4; y <= 2; y++) for (let x = -2; x <= 10; x++) state.tiles[cell(x,y)] = { type: 'grass', variant: 0 };
  for (let y = -4; y <= -1; y++) for (let x = -1; x <= 3; x++) {
    if (y === -1 && x === 0) state.tiles[cell(x,y)].type = 'door';
    else if (x === -1 || x === 3 || y === -4 || y === -1) state.tiles[cell(x,y)].type = 'wall';
  }
  const [guard, ...civilians] = state.colonists;
  guard.pos = guard.from = camp + 1;
  civilians.forEach((person, i) => { person.pos = person.from = camp - i; });
  assert.ok(C.setGuardPost(state, guard.id, camp + 1));
  assert.ok(C.setGuardPlanAuto(state, true));
  const hostile = camp + 9;
  state.animals = [{ id: 1500, kind: 'raider', pos: hostile, from: hostile, origin: hostile, threat: true, behavior: 'waiting' }];
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 14, count: 1, pos: hostile, stolen: 0 };
  state.incidents.next = 10000;
  state.speed = 7;
  const page = await mobile(t, { state, meta });
  const sheet = page.locator('#sheet');
  await tap(page, /^Лагерь$/);
  await tap(page, /^План обороны/);
  await tap(page, /^Отметить убежище/);
  await page.touchscreen.tap(195,422);
  await page.getByText('Выберите свободную клетку в закрытой комнате.', { exact: true }).waitFor();
  await page.touchscreen.tap(195,350);
  await sheet.getByText('Убежище · 6 мест', { exact: true }).waitFor();
  assert.equal((await snapshot(page)).state.guardPlan.shelter, cell(0,-2));
  await page.locator('#play').evaluate(button => button.click());
  await sheet.getByText(/укрылись 2/).waitFor();
  await page.locator('#play').evaluate(button => button.click());
  const saved = (await snapshot(page)).state;
  assert.equal(saved.colonists[0].task.job, 'guard');
  assert.deepEqual(saved.colonists.slice(1).map(person => person.task.job), ['hide','hide']);
  assert.equal(await sheet.evaluate(dialog => dialog.matches(':modal')), false);
});

test('the kitchen opens the cooking priorities for the whole crew when nobody is assigned', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  state.tiles[camp + 3] = { type: 'kitchen', variant: 0 };
  state.animals = [];
  const [first, second] = state.colonists;
  state.colonists.forEach(person => C.setWorkPriority(state, person.id, 'cook', 0));
  const page = await mobile(t, { state, meta });
  const sheet = page.locator('#sheet');
  await page.touchscreen.tap(304,422);
  await tap(page, /^Назначить исполнителя/);
  await sheet.getByRole('heading', { name: 'Готовка', exact: true }).waitFor();
  const priority = second.name + ' · Готовка · Высокий';
  await tap(page, priority);
  const saved = (await snapshot(page)).state;
  assert.equal(C.workPriority(saved.colonists.find(person => person.id === first.id), 'cook'), 0);
  assert.equal(C.workPriority(saved.colonists.find(person => person.id === second.id), 'cook'), 1);
  await tap(page, 'Все виды работ');
  await sheet.getByRole('button', { name: /Готовка.*Назначено в лагере · 1/ }).tap();
  assert.equal(await sheet.getByRole('button', { name: priority }).getAttribute('aria-pressed'), 'true');
});

test('the mobile wildlife directory saves the optional food hunt and shows its missing butcher table', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const page = await mobile(t, { state, meta });
  const sheet = page.locator('#sheet');
  const wildlife = async () => {
    await page.locator('#materials').tap();
    await tap(page, 'Живность и рудники');
  };
  await wildlife();
  const toggle = sheet.getByRole('button', { name: /^Охота при нехватке еды/ });
  await toggle.tap();
  await sheet.getByText('Для автоматической охоты нужен разделочный стол.', { exact: true }).waitFor();
  assert.equal((await snapshot(page)).state.foodHunt, true);
  await page.reload();
  await wildlife();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  await toggle.tap();
  assert.equal((await snapshot(page)).state.foodHunt, false);
});

test('a phone player saves multiple filters on a named reserve and reopens it from the inventory', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const camp = C.campPosition(state), root = camp + 3;
  for (const pos of [root, root + 1]) state.tiles[pos] = { type: 'grass', variant: 0 };
  assert.equal(C.queuePlacement(state, [root, root + 1], 'stockpile'), 2);
  const page = await mobile(t, { state, meta });
  const sheet = page.locator('#sheet');
  const directory = async () => {
    await page.locator('#materials').tap();
    await tap(page, /^Склады/);
  };
  await directory();
  await sheet.getByRole('button', { name: /^Склад 1/ }).tap();
  await tap(page, 'Переименовать склад');
  await sheet.getByRole('textbox', { name: 'Название склада' }).fill('Ужины у входа');
  await tap(page, 'Сохранить название');
  await sheet.getByRole('heading', { name: 'Ужины у входа' }).waitFor();
  await sheet.getByText('Отдельные виды еды', { exact: true }).tap();
  const meals = sheet.getByRole('button', { name: 'Готовые блюда', exact: true });
  const meds = sheet.getByRole('button', { name: 'Лекарства', exact: true });
  await meals.tap();
  await meds.tap();
  await tap(page, 'Запасной');
  await page.reload();
  await directory();
  await sheet.getByRole('button', { name: /^Ужины у входа.*Лекарства, Готовые блюда/ }).tap();
  assert.equal(await sheet.getByRole('button', { name: 'Запасной' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await meds.getAttribute('aria-pressed'), 'true');
  assert.equal(await meals.getAttribute('aria-pressed'), 'true');
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[root + 1].stockpilePriority, 'reserve');
  assert.deepEqual(saved.tiles[root + 1].stockpileFilter, ['meds', 'meals']);
  await meds.tap();
  assert.equal((await snapshot(page)).state.tiles[root + 1].stockpileFilter, 'meals');
  await meals.tap();
  assert.deepEqual((await snapshot(page)).state.tiles[root + 1].stockpileFilter, []);
  assert.equal(await meals.getAttribute('aria-pressed'), 'false');
  await tap(page, 'Любые припасы');
  assert.equal((await snapshot(page)).state.tiles[root + 1].stockpileFilter, undefined);
});

test('the phone kitchen inspector follows its cook from collecting ingredients to carrying them', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), kitchen = camp + 3;
  for (let x = -4; x <= 5; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
  const [cook, ...others] = state.colonists;
  cook.pos = cook.from = camp;
  for (const branch of Object.keys(C.workTypes)) C.setWorkPriority(state, cook.id, branch, branch === 'cook' ? 1 : 0);
  // Loading clears the obsolete draft flag. Disable jobs explicitly so a
  // second worker cannot add berries during this single-ingredient recipe.
  for (const person of others) for (const branch of Object.keys(C.workTypes)) C.setWorkPriority(state,person.id,branch,0);
  state.animals = []; state.piles = [];
  state.stacks = [{ pos: camp - 3, key: 'meat-boar', amount: 1 }];
  state.stock.food = 1;
  state.tiles[kitchen] = { type: 'kitchen', variant: 0 };
  state.tiles[kitchen + C.W] = { type:'grass', floor:true, variant:0 };
  // Keep the walk back and three cooking ticks within the real-time browser timeout.
  assert.ok(C.setSpeed(state,3));
  state.incidents.next = state.threats.next = 10000;
  const page = await mobile(t, { state, meta });
  const sheet = page.locator('#sheet');
  await page.touchscreen.tap(304, 422);
  await sheet.getByRole('heading', { name: 'Плита для готовки' }).waitFor();
  await page.locator('#play').evaluate(button => button.click());
  await sheet.getByText(/Идёт за продуктами/).waitFor();
  await sheet.getByText(/Несёт продукты/).waitFor();
  await sheet.getByText('Сырая еда: 0 · Готовые блюда: 1 / 3').waitFor();
  assert.equal(await sheet.evaluate(dialog => dialog.matches(':modal')), false);
  await page.keyboard.press('Escape');
  await page.touchscreen.tap(304,458);
  await sheet.getByText(/Пролитая еда · -3/).waitFor();
  await sheet.getByRole('button',{name:/Срочно убрать здесь/}).waitFor();
});

test('phone inspects a private washroom, habits, trust and prisoner decisions',async t=>{
  const state=C.create(711,undefined,{scenario:'pioneers',colonyCount:2});
  const pos=C.home-C.W, guest=state.valley.groups[0].members.pop();
  state.animals=[{id:90,kind:'deer',pos:pos+2,origin:pos+2,from:pos+2,temperament:1}];
  state.pause=true;
  for(let i=-2;i<=3;i++) state.tiles[pos+i]={type:'grass',variant:0};
  state.tiles[pos].type='latrine';
  state.tiles[pos-1].type='privacyScreen';
  state.tiles[pos+1].type='washstand';
  Object.assign(guest,{hp:42,pos:pos-2,from:pos-2});
  state.valley.prisoners=[{person:guest,faction:state.valley.groups[0].id,pos:pos-2,status:'captive',since:0}];
  state.colonists.forEach((c,i)=>c.pos=c.from=C.home+C.W+i);
  const page=await mobile(t,{state,meta:C.emptyMeta()});
  await page.touchscreen.tap(195,386);
  await page.getByText(/Есть уединение · Есть вода/).waitFor();
  await page.keyboard.press('Escape');
  await page.touchscreen.tap(267,386);
  await page.getByText(/Характер · Осторожный/).waitFor();
  await tap(page,'Приглядеться издали');
  assert.equal((await snapshot(page)).state.animals[0].approach,'watch');
  await page.touchscreen.tap(123,386);
  await tap(page,'Обратить в рабство');
  assert.equal((await snapshot(page)).state.valley.prisoners[0].policy,'forced');
  await tap(page,'Отменить принудительный труд');
  assert.equal((await snapshot(page)).state.valley.prisoners[0].policy,undefined);
  await page.keyboard.press('Escape');
  await page.locator('#people button').first().tap();
  await page.locator('.daily-needs summary').tap();
  assert.match(await page.locator('.daily-needs').innerText(),/Потребность в уборной/);
});

test('phone opens the correct prisoner at a marked bed, verifies status and releases the same person',async t=>{
  const state=C.create(711,undefined,{scenario:'pioneers',colonyCount:2});
  const pos=C.home-C.W, origin=state.valley.groups[0], person=origin.members.pop();
  origin.met=true;
  state.animals=[];
  state.pause=true;
  for(let x=-2;x<=2;x++) for(let y=-2;y<=2;y++) state.tiles[pos+x+y*C.W]={
    type:!x && y===2 ? 'door':Math.abs(x)===2 || Math.abs(y)===2 ? 'wall':'grass',variant:0};
  Object.assign(state.tiles[pos],{type:'bed',medical:true,forPrisoners:true});
  Object.assign(person,{hp:91,sick:0,pos,from:pos});
  state.valley.prisoners=[{person,faction:origin.id,pos,bed:pos,status:'captive',since:0}];
  state.colonists.forEach((c,i)=>c.pos=c.from=C.home+2*C.W+i);
  const page=await mobile(t,{state,meta:C.emptyMeta()});
  await page.touchscreen.tap(195,386);
  const heading=page.locator('[data-captive="'+person.id+'"]');
  await page.waitForFunction(el=>{
    const box=el.getBoundingClientRect(), panel=el.parentNode.getBoundingClientRect();
    return box.top>=panel.top-1 && box.bottom<=panel.bottom;
  },await heading.elementHandle());
  await tap(page,'Обратить в рабство');
  await page.keyboard.press('Escape');
  const face=page.locator('#people [data-person="'+person.id+'"]');
  await face.tap();
  await page.getByText(/Кандалы · скорость −35%/).waitFor();
  await tap(page,'Дать свободу');
  const {state:after}=await snapshot(page);
  assert.equal(after.valley.groups[0].members.filter(c=>c.id===person.id && !c.bondage).length,1);
  assert.equal(after.colonists.some(c=>c.id===person.id),false);
  assert.equal(after.valley.prisoners.length,0);
});

test('phone finds the only casualty among 100 residents using the folded roster',async t=>{
  const state=require('./population.cjs').district();
  state.pause=true;
  const patient=state.colonists.at(-1);
  patient.hp=14;
  patient.casualty={deadline:32};
  const page=await mobile(t,{state:Sim.packState(state),meta:C.emptyMeta()});
  const faces=page.locator('#people button:visible');
  assert.equal(await faces.count(),100);
  await tap(page,'Свернуть портреты');
  assert.match(await page.locator('#roster-fold').innerText(),/⚠ 1$/);
  await tap(page,'Развернуть портреты');
  await page.selectOption('#roster-view','help');
  assert.equal(await faces.count(),1);
  assert.equal(await faces.getAttribute('data-person'),String(patient.id));
  await faces.tap();
  await page.getByRole('button',{name:/Спасти в первую очередь/}).waitFor();
});

test('top roster filters, pins and folds on phone and desktop',async t=>{
  const page=await mobile(t);
  const controls=page.locator('#roster'), faces=page.locator('#people button:visible');
  for(const width of [320,390,1100]){
    await page.setViewportSize({width,height:800});
    const box=await controls.boundingBox();
    assert.ok(box.y<105 && Math.abs(box.x+box.width/2-width/2)<2);
    assert.ok(box.width<=width-12);
  }
  await page.setViewportSize({width:390,height:844});
  await faces.nth(1).tap();
  await tap(page,'В избранные');
  await page.keyboard.press('Escape');
  await page.selectOption('#roster-view','pins');
  assert.equal(await faces.count(),1);
  await tap(page,'Свернуть портреты');
  assert.equal(await faces.count(),0);
  await tap(page,'Развернуть портреты');
  assert.equal(await faces.count(),1);
  if(process.env.AMBER_SCREENSHOTS){
    await page.selectOption('#roster-view','all');
    await page.screenshot({path:resolve(require('node:os').tmpdir(),'amber_roster.png'),scale:'css'});
  }
});

test('either half of a sleeping spot opens the same saved assignment on a phone', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), spot = camp + 3;
  const wing = spot + C.W;
  for (const pos of [spot, wing]) state.tiles[pos] = { type: 'grass', variant: 0 };
  assert.ok(C.setOrder(state, spot, 'sleepSpot', 0));
  assert.deepEqual(C.buildingCells(state, wing), [spot, wing]);
  state.animals = [];
  const page = await mobile(t, { state, meta });
  const sheet = page.locator('#sheet');
  const [person] = state.colonists;
  await page.touchscreen.tap(304, 458);
  await sheet.getByRole('heading', { name: 'Спальное место' }).waitFor();
  await tap(page, 'Назначить спальное место');
  await sheet.getByRole('button', { name: person.name, exact: true }).tap();
  await sheet.getByText('Закреплено · ' + person.name, { exact: true }).waitFor();
  assert.equal((await snapshot(page)).state.tiles[spot].bedOwner, person.id);
  await page.reload();
  await page.touchscreen.tap(304, 422);
  await sheet.getByText('Закреплено · ' + person.name, { exact: true }).waitFor();
  await tap(page, 'Назначить спальное место');
  await tap(page, 'Любой поселенец');
  await sheet.getByText('Общее спальное место', { exact: true }).waitFor();
  assert.equal((await snapshot(page)).state.tiles[spot].bedOwner, undefined);
  await tap(page,'Для пленников');
  await tap(page,'Для лечения');
  const tile=(await snapshot(page)).state.tiles[spot];
  assert.ok(tile.forPrisoners && tile.medical);
});

test('phone housing forecast finds a free horizontal pair and marks just that sleeping spot', async t => {
  const meta = C.emptyMeta(), state = C.create(711,meta,{scenario:'pioneers'});
  const right = C.campPosition(state) + 4;
  for (const pos of [right-1,right]) state.tiles[pos] = {type:'grass',variant:0};
  state.roofs = { [right]:true, [right-1]:true };
  const page = await mobile(t,{state,meta});
  await tap(page,'Время и цель экспедиции');
  await tap(page,/^Ночлег к морозу.*Есть место для лежанки/);
  const button = page.getByRole('button',{name:/^Отметить место под крышей/});
  await button.waitFor();
  assert.match(await button.innerText(),/Ночлег · 0 \/ 3/);
  assert.ok((await button.boundingBox()).height >= 44);
  await button.tap();
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[right].type,'sleepSpot');
  assert.equal(saved.tiles[right-1].partOf,right);
  assert.equal(C.shelters(saved),1);
  assert.equal(saved.stock.wood,state.stock.wood);
  assert.equal(saved.tick,state.tick);
});

test('phone housing queue points out a sealed approach and a material shortage', async t => {
  const meta = C.emptyMeta(), state = C.create(711,meta,{scenario:'pioneers'});
  const start = C.campPosition(state), corner = start + 4;
  for (const pos of [corner+1,corner-1,corner+C.W,corner-C.W]) state.tiles[pos] = {type:'wall',variant:0};
  state.tiles[corner] = {type:'rock',variant:0,order:'mineRock',afterCut:'wall'};
  state.tiles[start-3] = {type:'grass',variant:0,order:'door'};
  state.stacks = []; state.piles = []; state.stock.wood = 0;
  const page = await mobile(t,{state,meta});
  await tap(page,'Стройка');
  await tap(page,'Очередь');
  const rows = page.locator('.construction-entries');
  await rows.getByRole('button',{name:/Деревянная дверь.*Не хватает материалов/}).waitFor();
  const bad = rows.getByRole('button',{name:/Деревянная стена.*Нет прохода от лагеря/});
  await bad.waitFor();
  assert.equal(await rows.evaluate(el=>el.scrollWidth>el.clientWidth),false);
  if (process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber_housing.png'),scale:'css'
  });
  await bad.tap();
  await page.locator('#sheet[data-panel="tile"]').waitFor();
  assert.equal((await snapshot(page)).state.tiles[corner].afterCut,'wall');
});

test('a phone blueprint has live worker and partial delivery status', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), kitchen = camp + 3;
  for (let x = -6; x <= 5; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
  state.animals = [];
  state.incidents.next = state.threats.next = 10000;
  state.stacks = [{ pos: camp + 1, key: 'wood', amount: 2 }];
  state.piles = [{ pos: camp - 5, key: 'wood', amount: 4 }];
  state.stock.wood = 2;
  assert.ok(C.setOrder(state, kitchen, 'kitchen'));
  const [builder, ...others] = state.colonists;
  builder.pos = builder.from = camp;
  for (const branch of Object.keys(C.workTypes)) C.setWorkPriority(state, builder.id, branch, branch === 'build' ? 1 : 0);
  others.forEach(person => C.setDraft(state, person.id, true));
  const page = await mobile(t, { state, meta });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  const sheet = page.locator('#sheet');
  const waitForStatus = async text => {
    const status = sheet.getByText(text, { exact: true });
    for (let frame = 0; frame < 60 && !(await status.isVisible()); frame++) await page.clock.runFor(gameWait(128));
    assert.ok(await status.isVisible(), text);
  };
  await page.touchscreen.tap(304, 422);
  await sheet.getByText('В очереди · Плита для готовки', { exact: true }).waitFor();
  await sheet.getByText('Завезено 0 / 6 древесины', { exact:true }).waitFor();
  await page.locator('#play').evaluate(button => button.click());
  await waitForStatus(builder.name + ' · Идёт за материалами');
  await waitForStatus(builder.name + ' · Несёт материалы');
  await waitForStatus('Завезено 2 / 6 древесины');
  await waitForStatus(builder.name + ' · Идёт за материалами');
  await page.locator('#play').evaluate(button => button.click());
  const underway = (await snapshot(page)).state;
  assert.equal(underway.tiles[kitchen].delivered, 2);
  assert.equal(underway.colonists[0].task.input.source, camp - 5);
  assert.equal(underway.colonists[0].task.input.stored, false);
  await tap(page, 'Стройка');
  await tap(page, 'Очередь');
  await sheet.locator('.construction-entries').getByText(new RegExp(builder.name + ' · Идёт за материалами')).waitFor();
  await sheet.getByRole('button', { name: /Плита для готовки.*Завезено 2 \/ 6 древесины/ }).tap();
  await tap(page, 'Снять задание');
  const saved = (await snapshot(page)).state;
  assert.ok(saved.piles.some(item => item.pos === kitchen && item.key === 'wood' && item.amount === 2));
  assert.equal(saved.tiles[kitchen].order, undefined);
});

test('a narrow phone can inspect a known den from the paused construction queue',async t=>{
  const engine=await webkit.launch();
  t.after(()=>engine.close());
  const meta=C.emptyMeta(),state=C.create(711,meta,{scenario:'pioneers'});
  const camp=C.campPosition(state),site=camp+5,den=camp+12;
  state.tiles[site]={type:'grass',variant:0};
  state.outposts.watchDen={pos:den};
  state.visionEnabled=true;
  state.colonists[0].pos=state.colonists[0].from=camp+6;
  state.pause=true;
  assert.ok(C.setOrder(state,site,'wall'));
  assert.equal(C.constructionQueue(state,true).find(row=>row.pos===site).den,'watchDen');
  const page=await mobile(t,{state,meta},false,engine);
  await page.setViewportSize({width:320,height:568});
  await tap(page,'Стройка');
  await tap(page,'Очередь');
  const sheet=page.locator('#sheet');
  const button=sheet.getByRole('button',{name:/^Показать логово/});
  await button.waitFor();
  assert.match(await sheet.innerText(),/Работы приостановлены · рядом логово/);
  assert.ok(await button.evaluate(n=>n.clientHeight>=44 && n.scrollWidth<=n.clientWidth));
  assert.ok(await sheet.evaluate(n=>n.scrollWidth<=n.clientWidth));
  if(process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber-den.png'),scale:'css'
  });
  await button.tap();
  await page.locator('#sheet[data-panel="patrol"]').waitFor();
  assert.match(await sheet.innerText(),/В радиусе 9 клеток/);
  assert.equal((await snapshot(page)).state.tiles[site].order,'wall');
});

test('a completed blueprint leaves the open construction queue while the next row stays in place', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), kitchen = camp + 3;
  const floor = camp + 2 * C.W;
  for (const pos of [camp + 2, kitchen, kitchen + 1, kitchen + 2, floor]) state.tiles[pos] = { type: 'grass', variant: 0 };
  assert.ok(C.setOrder(state, kitchen, 'kitchen'));
  assert.ok(C.setOrder(state, floor, 'floor'));
  Object.assign(state.tiles[kitchen], { delivered: 6, buildCost: 6, buildWork: 5 });
  const [builder, ...others] = state.colonists;
  builder.pos = builder.from = camp + 2;
  builder.task = { job: 'build', pos: kitchen, path: [], project: 'kitchen', work: 5 };
  for (const work of Object.keys(C.workTypes)) C.setWorkPriority(state, builder.id, work, work === 'build' ? 1 : 0);
  others.forEach(person => C.setDraft(state, person.id, true));
  state.animals = []; state.piles = []; state.stacks = [];
  state.stock.wood = 0;
  state.speed = 7;
  const page = await mobile(t, { state, meta });
  const sheet = page.locator('#sheet');
  await tap(page, 'Стройка');
  await tap(page, 'Очередь');
  const complete = sheet.getByRole('button', { name: /^Плита для готовки/ });
  const waiting = sheet.getByRole('button', { name: /^Дощатый пол/ });
  await complete.waitFor();
  const firstRow = await waiting.elementHandle();
  await page.locator('#play').evaluate(button => button.click());
  await complete.waitFor({ state: 'detached' });
  assert.equal(await waiting.evaluate((row, original) => row === original, firstRow), true);
});

test('a phone player can move an undrafted settler through obstacles and inspect the route', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), dest = camp + 4;
  const [person] = state.colonists;
  person.pos = person.from = camp;
  for (let x = 0; x <= 6; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
  for (let x = 0; x <= 4; x++) {
    state.tiles[camp + x - C.W] = { type: 'rock' };
    state.tiles[camp + x + C.W] = { type: 'rock' };
  }
  state.tiles[camp + 1].type = 'tree';
  state.tiles[camp + 2].type = 'boulder';
  state.tiles[dest].type = 'path';
  state.piles = []; state.animals = [];
  const page = await mobile(t, { state, meta });
  await page.evaluate(() => {
    const ctx = document.querySelector('#world').getContext('2d');
    const stroke = ctx.stroke.bind(ctx);
    ctx.stroke = (...args) => {
      if (ctx.strokeStyle === '#f4d288' && ctx.getLineDash().length) window.routeDrawn = true;
      stroke(...args);
    };
  });
  await tap(page, new RegExp('^' + person.name + ' · '));
  await tap(page, 'Указать клетку для перемещения');
  await page.touchscreen.tap(339, 422);
  const [moved] = (await snapshot(page)).state.colonists;
  assert.equal(moved.task?.pos, dest);
  assert.deepEqual(moved.task.path, [camp + 1, camp + 2, camp + 3, dest]);
  assert.ok(!moved.drafted);
  await tap(page, new RegExp('^' + person.name + ' · '));
  await page.waitForFunction(() => window.routeDrawn);
  await tap(page, 'Показать, куда идёт');
  await page.touchscreen.tap(195, 422);
  await page.locator('#sheet').getByRole('heading', { name: 'Тропа', exact: true }).waitFor();
});

test('phone science panel locates a desk hemmed in by two buildings', async t => {
  const meta = C.emptyMeta(), state = C.create(711,meta,{scenario:'pioneers'});
  const desk = C.campPosition(state)+3;
  state.tiles[desk] = {type:'researchBench',rotation:0,variant:0};
  state.tiles[desk+1] = {type:'buildingPart',partOf:desk,variant:0};
  state.tiles[desk+1-C.W] = {type:'kitchen',variant:0};
  state.tiles[desk+1+C.W] = {type:'latrine',variant:0};
  const page = await mobile(t,{state,meta});
  await tap(page,/^Лагерь$/);
  await tap(page,/^Исследования$/);
  await page.getByText('Нет прохода к рабочему месту исследователя.').waitFor();
  await tap(page,/^Показать стол исследователя/);
  await page.locator('#sheet[data-panel="tile"]').getByRole('heading',{name:'Стол исследователя'}).waitFor();
});

test('a phone player opens a locked project, builds a research table and unlocks the recipe while time runs', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' }), camp = C.campPosition(state);
  for (let y = -3; y <= 3; y++) for (let x = -4; x <= 6; x++) state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  const [worker, ...other] = state.colonists;
  worker.pos = worker.from = camp;
  other.forEach(c => C.setDraft(state, c.id, true));
  C.setWorkPriority(state, worker.id, 'build', 1);
  C.setWorkPriority(state, worker.id, 'craft', 1);
  state.stock.wood = state.stock.food = 100;
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  state.speed = 4;
  const page = await mobile(t, { state, meta });
  page.setDefaultTimeout(gameWait(12000));
  const sheet = page.locator('#sheet');
  await tap(page, /^Стройка$/);
  await tap(page, /^Хозяйство$/);
  const locked = page.locator('#build-tools').getByRole('button', { name: 'Сушилка для мяса' });
  assert.match(await locked.getAttribute('aria-description'), /Сухие припасы/);
  await locked.tap();
  assert.equal(await sheet.evaluate(dialog => dialog.matches(':modal')), false);
  await sheet.getByRole('button', { name: /^Сухие припасы/ }).tap();
  await sheet.getByText('В работе · 0%').waitFor();
  await sheet.getByRole('button', { name: /^Поставить стол исследователя/ }).tap();
  await page.touchscreen.tap(268, 422);
  assert.equal((await snapshot(page)).state.tiles[camp + 2].order, 'researchBench');
  await tap(page, /^Лагерь$/);
  await tap(page, /^Исследования$/);
  await page.locator('#play').evaluate(button => button.click());
  await sheet.getByText('Изучено', { exact: true }).waitFor();
  assert.equal((await snapshot(page)).state.research.completed[0], 'preservation');
  await sheet.getByRole('button', { name: 'Построить · Сушилка для мяса' }).tap();
  await page.touchscreen.tap(123, 422);
  await page.locator('#play').evaluate(button => button.click());
  await page.reload();
  const saved = (await snapshot(page)).state;
  assert.ok(saved.research.completed.includes('preservation'));
  assert.equal(saved.tiles[camp - 2].order, 'dryingRack');
  assert.equal(saved.tiles[camp + 2].type, 'researchBench');
});

test('repeated selection cycles through a building, cargo, wildlife and each settler on its second cell', async t => {
  for (const desktop of [false, true]) await t.test(desktop ? 'mouse' : 'touch', async t => {
    const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
    const anchor = C.home, pos = anchor + C.W;
    state.tiles[anchor] = { type: 'grass', variant: 0 };
    state.tiles[pos] = { type: 'grass', variant: 0 };
    assert.ok(C.setOrder(state, anchor, 'sleepSpot', 0));
    assert.deepEqual(C.buildingCells(state, pos), [anchor, pos]);
    const [first, second, third] = state.colonists;
    for (const c of [first, second]) {
      c.pos = c.from = pos;
      c.task = { job: 'move', pos: pos + 1, path: [pos + 1] };
    }
    const other = pos + 1;
    state.tiles[other] = { type: 'grass', variant: 0 };
    third.pos = third.from = other;
    const goat = state.animals.find(animal => animal.kind === 'goat');
    goat.pos = goat.from = pos;
    state.animals = [goat];
    state.piles = [{ pos, key: 'wood', amount: 4 }];
    state.stacks = [];
    const page = await mobile(t, { state, meta }, desktop);
    const { width, height } = page.viewportSize(), x = width / 2, step = desktop ? 53 : 36, y = height / 2 + step;
    const click = (column = x) => desktop ? page.mouse.click(column, y) : page.touchscreen.tap(column, y);
    const sheet = page.locator('#sheet');
    const portrait = person => page.locator(`#people [data-person="${person.id}"]`);
    const expectSettler = async person => {
      assert.equal(await portrait(person).getAttribute('aria-pressed'), 'true');
      assert.equal(await sheet.isVisible(), false);
    };
    const expectSelection = async (panel, title) => {
      assert.equal(await sheet.getAttribute('data-panel'), panel);
      assert.match(await page.locator('#sheet-title').innerText(), title);
      assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).id, { x, y }), 'world');
    };
    await click();
    await expectSelection('tile', /Спальное место/);
    await click();
    await expectSelection('cargo', /^Древесина$/);
    await page.getByText('4 древесины', { exact: true }).waitFor();
    await click();
    await expectSelection('animal', /коза/i);
    await click();
    await expectSettler(first);
    await click();
    await expectSettler(second);
    await click();
    await expectSelection('tile', /Спальное место/);

    await click(x + step);
    await expectSettler(third);
    if (desktop) await portrait(third).click();
    else await portrait(third).tap();
    assert.equal(await sheet.getAttribute('data-panel'), 'person');
    assert.match(await page.locator('#sheet-title').innerText(), new RegExp('^' + third.name));
    await page.locator('#close').click();
    await page.locator('#center').click();
    await click();
    await expectSelection('tile', /Спальное место/);
  });
});

test('build previews, blueprints and selection outlines cover every cell of rotated buildings', async t => {
  const page = await mobile(t);
  const issues = await page.evaluate(() => {
    const engine = Colony.forMap(1), { T, render } = ColonyArt;
    const base = engine.create(711, engine.emptyMeta(), { mapVersion: 1, scenario: 'pioneers' });
    const anchor = engine.campPosition(base);
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      base.tiles[anchor + y * engine.W + x] = { type: 'grass', variant: 0 };
    }
    const canvas = document.createElement('canvas');
    canvas.width = 280;
    canvas.height = 280;
    const view = { width: 280, height: 280, scale: 1, ratio: 1,
      x: 140 - (anchor % engine.W + .5) * T, y: 140 - (Math.floor(anchor / engine.W) + .5) * T };
    const expected = { sleepSpot: [1, 2], bed: [1, 2], hospitalBed: [1, 2], table: [1, 2], shelf: [2, 1],
      kitchen: [3, 1], butcherTable: [3, 1], stonecutter: [3, 1], smelter: [3, 1], gearBench: [3, 1] };
    const issues = [], strokes = [];
    const original = CanvasRenderingContext2D.prototype.strokeRect;
    CanvasRenderingContext2D.prototype.strokeRect = function (x, y, width, height) {
      strokes.push([this.strokeStyle, x, y, width, height]);
      original.call(this, x, y, width, height);
    };
    try {
      for (const [type, size] of Object.entries(expected)) for (const turn of [0, 1, 2, 3]) {
        const state = structuredClone(base);
        const [cols, rows] = turn % 2 ? [...size].reverse() : size;
        const planned = engine.buildingFootprint(anchor, type, turn);
        const left = Math.min(...planned.map(pos => pos % engine.W)) * T + .5;
        const top = Math.min(...planned.map(pos => Math.floor(pos / engine.W))) * T + .5;
        const covers = color => strokes.some(([ink, x, y, width, height]) =>
          ink === color && x === left && y === top && width === cols * T - 1 && height === rows * T - 1);
        strokes.length = 0;
        render(canvas, state, view, 0, 1, null, null, type, [anchor], [anchor], [], true, 'pixel', { rotation: turn });
        if (!covers('#d9ffe3')) issues.push([type, turn, 'preview']);
        if (!engine.setOrder(state, anchor, type, turn)) { issues.push([type, turn, 'placement']); continue; }
        const cells = engine.buildingCells(state, anchor);
        if (cells.length !== cols * rows) issues.push([type, turn, 'reserved cells']);
        ColonyArt.invalidateTerrain();
        strokes.length = 0;
        render(canvas, state, view, 0, 1, null, cells.at(-1), null, [], [], [], true);
        if (type !== 'sleepSpot' && !covers('#b2e5cd')) issues.push([type, turn, 'blueprint']);
        if (!covers('#e7bd88')) issues.push([type, turn, 'selection from far end']);
      }
    } finally {
      CanvasRenderingContext2D.prototype.strokeRect = original;
    }
    return issues;
  });
  assert.deepEqual(issues, []);
});

test('turning workshops end for end keeps the same camera-facing edge at every build stage', async t => {
  const page = await mobile(t);
  const mismatches = await page.evaluate(() => {
    const art = ColonyArt, C = Colony.forMap(1), meta = C.emptyMeta();
    const base = C.create(711, meta, { mapVersion: 1, scenario: 'pioneers' });
    const center = C.campPosition(base), col = center % C.W, row = Math.floor(center / C.W);
    base.colonists = base.animals = base.stacks = base.piles = [];
    for (let dy = -3; dy <= 4; dy++) for (let dx = -3; dx <= 4; dx++) {
      base.tiles[center + dx + dy * C.W] = { type: 'grass', variant: 0 };
    }
    const canvas = document.createElement('canvas'), width = 128, height = 128;
    canvas.width = width; canvas.height = height;
    const view = { x: 16 - col * art.T, y: 16 - row * art.T, width, height, scale: 1, ratio: 1 };
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const read = () => g.getImageData(10, 10, 86, 86).data;
    const same = (a, b) => a.every((value, i) => value === b[i]);
    base.research = { completed: ['preservation'] };
    function stages(type, turn, mode) {
      const state = structuredClone(base);
      const cells = C.buildingFootprint(center, type, turn);
      const anchor = center + col - Math.min(...cells.map(pos => pos % C.W)) +
        (row - Math.min(...cells.map(pos => Math.floor(pos / C.W)))) * C.W;
      art.render(canvas, state, view, 0, 1, null, null, type, [anchor], [anchor], [], true, mode, { rotation: turn });
      const preview = read();
      if (!C.setOrder(state, anchor, type, turn)) throw new Error('Cannot queue ' + type);
      art.invalidateTerrain();
      art.render(canvas, state, view, 0, 1, null, null, null, [], [], [], true, mode);
      const plan = read();
      const built = C.buildingCells(state, anchor);
      state.tiles[anchor] = { ...base.tiles[anchor], type, rotation: turn };
      for (const pos of built.slice(1)) state.tiles[pos] = { ...base.tiles[pos], type: 'furniturePart', partOf: anchor };
      art.invalidateTerrain();
      art.render(canvas, state, view, 0, 1, null, null, null, [], [], [], true, mode);
      return [preview, plan, read()];
    }
    const issues = [];
    for (const mode of ['pixel','story']) {
      const types = ['table','researchBench','butcherTable','stonecutter','kitchen','smelter','gearBench'];
      if (mode === 'story') types.push('shelf','dryingRack');
      for (const type of types) {
        const frames = [0, 1, 2, 3].map(turn => stages(type, turn, mode));
        for (const [i, stage] of ['preview', 'blueprint', 'built'].entries()) {
          if (!same(frames[0][i], frames[2][i]) || !same(frames[1][i], frames[3][i])) {
            issues.push([mode, type, stage, 'opposite anchors']);
          }
          if (same(frames[0][i], frames[1][i])) issues.push([mode, type, stage, 'same image on both axes']);
        }
      }
    }
    return issues;
  });
  assert.deepEqual(mismatches, []);
});

test('a phone player sees shelter and can persist or cancel a recuperation order', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), patient = state.colonists[0];
  const start = C.home - C.W * 4 - 1;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const tile = state.tiles[start + y * C.W + x];
    tile.type = y === 3 && x === 1 ? 'door' : !y || !x || y === 3 || x === 3 ? 'wall' : 'grass';
  }
  patient.pos = patient.from = start + C.W + 1;
  state.tiles[patient.pos].type = 'hospitalBed';
  patient.hp = 56;
  const page = await mobile(t, { state, meta });
  const portrait = page.locator('#people button').first();
  await portrait.tap();
  await page.getByText('Укрытие · Под крышей').waitFor();
  await tap(page, /^Отправить на восстановление/);
  await page.getByText('Восстанавливается', { exact: true }).waitFor();
  await tap(page, 'Закрыть');
  const badge = portrait.locator('.settler-need');
  assert.equal(await badge.getAttribute('data-need'), 'recovery');
  assert.match(await portrait.getAttribute('aria-label'), /Восстанавливается/);
  await page.reload();
  await portrait.tap();
  assert.equal((await snapshot(page)).state.colonists[0].task.job, 'convalesce');
  await tap(page, /^Вернуть к работе/);
  await page.getByRole('button', { name: /^Отправить на восстановление/ }).waitFor();
  assert.equal(C.isRecovering((await snapshot(page)).state.colonists[0]), false);
});

test('phone triage shows a casualty, saves rescue priority and keeps time running during treatment', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const [patient, rescuer, other] = state.colonists;
  const start = camp - 4 * C.W - 1, bed = start + C.W + 1;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const pos = start + y * C.W + x;
    state.tiles[pos] = { variant: 0, type: pos === bed ? 'hospitalBed' :
      y === 3 && x === 1 ? 'door' : !x || !y || x === 3 || y === 3 ? 'wall' : 'grass' };
  }
  state.tiles[camp] = { type: 'grass', variant: 0 };
  state.tiles[camp + 1] = { type: 'grass', variant: 0 };
  patient.pos = patient.from = camp + 1;
  patient.hp = 20;
  patient.casualty = { deadline: 24 };
  rescuer.pos = rescuer.from = camp;
  rescuer.perks.push('stretcher');
  C.setWorkPriority(state, rescuer.id, 'heal', 1);
  assert.ok(C.setDraft(state, other.id, true));
  state.animals = [];
  state.incidents.next = state.threats.next = 1000;
  state.stock.meds = 0;
  state.speed = 3;
  const safari = await webkit.launch();
  t.after(() => safari.close());
  const page = await mobile(t, { state, meta }, false, safari);
  page.setDefaultTimeout(gameWait(12000));
  const badge = page.locator('#people button').first().locator('.settler-need');
  await badge.waitFor();
  assert.equal(await badge.getAttribute('data-need'), 'downed');
  const counter = page.locator('#casualty-count');
  assert.equal(await counter.textContent(), '1');
  await tap(page, 'Меню');
  await tap(page, /^Раненые и больные/);
  const sheet = page.locator('#sheet');
  await sheet.getByText(/^Ждёт помощи/).waitFor();
  assert.equal(await sheet.evaluate(dialog => dialog.matches(':modal')), false);
  await sheet.getByRole('button', { name: new RegExp(patient.name) }).tap();
  assert.equal(await sheet.getByRole('button', { name: 'Боевой режим' }).count(), 0);
  await tap(page, /^Спасти в первую очередь/);
  assert.equal((await snapshot(page)).state.colonists[0].casualty.urgent, true);
  await tap(page, 'Закрыть');
  await tap(page, /^Лекарства.*Открыть раненых/);
  await sheet.getByText(/^Ждёт помощи/).waitFor();
  await page.locator('#play').evaluate(button => button.click());
  await sheet.getByText(/несёт раненого/).waitFor();
  const underway = (await snapshot(page)).state;
  assert.equal(underway.colonists[1].task?.pos, bed);
  assert.ok(underway.colonists[1].task?.carrying);
  await sheet.getByText(/% здоровья · Восстанавливается/).waitFor();
  assert.equal(await sheet.getAttribute('data-panel'), 'triage');
  assert.equal(await counter.isVisible(), false);
  await sheet.getByRole('button', { name: new RegExp(patient.name) }).tap();
  assert.equal(await sheet.getByRole('button', { name: /^Снять приоритет спасения/ }).count(), 0);
  await tap(page, 'Закрыть');
  await page.locator('#play').evaluate(button => button.click());
  await page.reload();
  const savedPatient = (await snapshot(page)).state.colonists[0];
  assert.equal(savedPatient.casualty, undefined);
  assert.ok(savedPatient.hp >= 38);
  assert.equal(savedPatient.pos, bed);
  assert.equal(savedPatient.task.job, 'convalesce');
});

test('phone triage explains delays, previews a route and sends a selected responder on narrow WebKit', async t=>{
  const meta=C.emptyMeta(),state=C.create(711,meta,{scenario:'pioneers',colonyCount:1});
  const [patient,near,far]=state.colonists, camp=C.campPosition(state);
  for(let i=0;i<10;i++) state.tiles[camp+i]={variant:0,type:'grass'};
  for (const [c,cell] of [[patient,camp],[near,camp+2],[far,camp+9]]) {
    c.pos=c.from=cell;
    C.setWorkPriority(state,c.id,'heal',0);
  }
  Object.assign(patient,{hp:18,casualty:{deadline:6}});
  state.animals=[];
  state.pause=false;
  assert.ok(C.advance(state,meta));
  state.pause=true;
  const safari=await webkit.launch();
  t.after(()=>safari.close());
  const page=await mobile(t,{state,meta},false,safari);
  page.setDefaultTimeout(gameWait(14000));
  await page.setViewportSize({width:320,height:568});
  const openTriage=async()=>{
    await tap(page,'Меню');
    await tap(page,/^Раненые и больные/);
  };
  await openTriage();
  const sheet=page.locator('#sheet');
  await sheet.getByText(/Включите работу «Медицина»/).waitFor();
  await tap(page,/^Назначить медиков/);
  await page.locator('.work-list .work-row').first().waitFor();
  await tap(page,'Закрыть');
  await openTriage();
  await sheet.getByRole('button',{name:new RegExp(patient.name)}).tap();
  const select=sheet.getByRole('combobox',{name:'Выбрать спасателя'});
  const send=sheet.getByRole('button',{name:/^Отправить на помощь/});
  await select.selectOption(String(far.id));
  assert.ok(await send.isDisabled());
  assert.match(await send.innerText(),/Не успевает/);
  await select.selectOption(String(near.id));
  assert.ok(await send.isEnabled());
  assert.match(await send.innerText(),/примерно через 1,5 ч.*осталось 2,5 ч/);
  await send.scrollIntoViewIfNeeded();
  for (const control of [select,send]) {
    const box=await control.boundingBox();
    assert.ok(box.height>=44 && box.x>=0 && box.x+box.width<=320);
  }
  assert.ok(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth));
  if (process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber_rescue.png'),scale:'css'
  });
  await send.tap();
  await sheet.getByText(/идёт на помощь.*1,5 ч.*осталось 2,5 ч/).waitFor();
  await page.reload();
  const saved=(await snapshot(page)).state;
  assert.equal(saved.colonists[1].task.patient,patient.id);
  assert.equal(saved.colonists[1].task.manual,true);
  await openTriage();
  await sheet.getByText(/идёт на помощь.*1,5 ч/).waitFor();
});

test('phone triage replaces a stalled manual rescue only after the player confirms a second helper',async t=>{
  const meta=C.emptyMeta(),state=C.create(711,meta,{scenario:'pioneers',colonyCount:1});
  const [patient,first,second]=state.colonists, camp=C.campPosition(state);
  for(let i=-1;i<=3;i++) state.tiles[camp+i]={variant:0,type:'grass'};
  for(const [c,pos] of [[patient,camp+2],[first,camp],[second,camp+3]]) c.pos=c.from=pos;
  state.animals=[];
  state.pause=true;
  Object.assign(patient,{hp:18,casualty:{deadline:24}});
  first.task={job:'rescue',manual:true,patient:patient.id,path:[camp+1,patient.pos],pos:patient.pos,blockedTicks:2};
  const page=await mobile(t,{state,meta});
  const sheet=page.locator('#sheet');
  await tap(page,'Меню');
  await tap(page,/^Раненые и больные/);
  const row=sheet.getByRole('button',{name:new RegExp(patient.name)});
  assert.match(await row.innerText(),/проход занят/);
  assert.doesNotMatch(await row.innerText(),/примерно через/);
  await row.tap();
  await sheet.getByRole('combobox',{name:'Выбрать спасателя'}).selectOption(String(second.id));
  const send=sheet.getByRole('button',{name:/^Отправить на помощь/});
  assert.match(await send.innerText(),/Заменит другого спасателя/);
  assert.equal((await snapshot(page)).state.colonists[1].task.patient,patient.id);
  await send.tap();
  const after=(await snapshot(page)).state;
  assert.equal(after.colonists[1].task,null);
  assert.equal(after.colonists[2].task.patient,patient.id);
  assert.ok(after.colonists[2].task.manual);
});

test('the touch speed button cycles through 1×, 3× and 6× and restores the choice on reload', async t => {
  const page = await mobile(t);
  for (const speed of [1, 3]) await tap(page, `Скорость ${speed}×`);
  await page.getByRole('button', { name: 'Скорость 6×' }).waitFor();
  await page.reload();
  assert.equal((await snapshot(page)).state.speed, 6);
  await tap(page, 'Скорость 6×');
  const { state } = await snapshot(page);
  assert.equal(state.speed, 1);
  assert.equal(state.tick, 0);
  assert.equal(state.pause, true);
});

test('tempos are adjustable independently of the clock and survive a reload', async t => {
  const page = await mobile(t);
  await page.keyboard.press('F2');
  const move = page.getByRole('slider', { name: 'Перемещение' });
  const attack = page.getByRole('slider', { name: 'Атака' });
  assert.equal(await move.inputValue(), '1.5');
  assert.equal(await attack.inputValue(), '0.75');
  await move.evaluate(slider => {
    slider.value = '1.85';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.equal((await snapshot(page)).state.tempo.move, 1.85);
  assert.equal((await snapshot(page)).state.speed, 1);
  await page.reload();
  await page.keyboard.press('F2');
  assert.equal(await move.inputValue(), '1.85');
  assert.equal(await attack.inputValue(), '0.75');
});

test('numeric speed shortcuts scale the 250-cell frontier clock at 1×, 3× and 6×', async t => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const page = await mobile(t, { state: Sim.packState(state), meta }, true);
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, time, ...args) => {
      window.frontierTick = state.tick;
      window.frontierFrame = { time, realTime: performance.now(), speed: state.speed, pause: state.pause,
        synced: state.valley.groups.length > 0 && state.valley.groups.every(g =>
          g.tick === state.tick && g.speed === state.speed && g.pause === state.pause) };
      render(canvas, state, view, time, ...args);
    };
  });
  const liveTick = () => page.evaluate(() => window.frontierTick);
  const liveFrame = () => page.evaluate(() => window.frontierFrame);
  await page.clock.runFor(64);
  for (const [key, speed] of [['Digit1', 1], ['Digit2', 3], ['Numpad3', 6]]) {
    await page.keyboard.press(key);
    const { state } = await snapshot(page);
    assert.equal(state.speed, speed);
    assert.equal(state.pause, false);
    const before = await liveTick();
    const first = await liveFrame();
    await page.clock.runFor(Sim.tickDuration(state) * 3);
    const advanced = (await liveTick()) - before;
    assert.ok(Math.abs(advanced - speed * 3) <= 1, `${speed}× advanced ${advanced} ticks`);
    const last = await liveFrame();
    assert.ok(last.synced && !last.pause && last.speed === speed);
    assert.ok(last.realTime > first.realTime);
    assert.equal(last.time - first.time, (last.realTime - first.realTime) / 8);
  }
  await page.keyboard.press('Space');
  await page.clock.runFor(64);
  const paused = await liveTick();
  await page.clock.runFor(500);
  assert.equal(await liveTick(), paused);
  const stopped = await liveFrame();
  assert.ok(stopped.synced && stopped.pause);
});

test('a new critical hunger alert pauses once and opens the affected settler', async t => {
  const state = C.create(711), meta = C.emptyMeta();
  const settler = state.colonists[0];
  state.animals = [];
  state.incidents.next = state.threats.next = 10000;
  state.stock.food = 0;
  state.tick = 15;
  state.speed = 6;
  settler.hunger = 32;
  for (const person of state.colonists) {
    C.setWorkPriority(state, person.id, 'farm', 0);
    C.setWorkPriority(state, person.id, 'forage', 0);
  }
  const page = await mobile(t, { state, meta });
  const alert = page.locator('#health-alert');
  assert.equal(await alert.isVisible(), false);
  await tap(page, 'Запустить время');
  await alert.getByText('Сильный голод', { exact: true }).waitFor();
  assert.match(await alert.innerText(), /Автопауза/);
  let saved = (await snapshot(page)).state;
  assert.equal(saved.pause, true);
  assert.equal(saved.tick, 16);
  await alert.tap();
  const sheet = page.locator('#sheet');
  await sheet.getByRole('heading', { name: settler.name + ' · ' + C.jobs[settler.job], exact: true }).waitFor();
  await sheet.getByText('Сильный голод', { exact: true }).waitFor();
  await tap(page, 'Закрыть');
  await tap(page, 'Запустить время');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('amber-hollow-v1')).state.tick >= 24);
  saved = (await snapshot(page)).state;
  assert.equal(saved.pause, false);
  assert.equal(await alert.isVisible(), true);
});

test('an incoming raid can be inspected on iPhone without stopping the countdown', async t => {
  const state = C.create(711);
  state.threats.next = 1;
  state.incidents.next = 1000;
  state.speed = 3;
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  const alert = page.locator('#threat-alert');
  assert.equal(await alert.isVisible(), false);
  await tap(page, 'Запустить время');
  await alert.getByText('Налётчики').waitFor();
  await alert.tap();
  const sheet = page.locator('#sheet');
  await sheet.getByText(/^Атака через.*Противников/).waitFor();
  assert.equal(await sheet.evaluate(dialog => dialog.matches(':modal')), false);
  await sheet.getByText(/^Атака · Противников/).waitFor();
  assert.equal(await alert.getAttribute('data-phase'), 'attack');
  assert.equal((await snapshot(page)).state.pause, false);
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      const pos = Colony.threatStatus(state)?.pos;
      if (pos !== undefined) window.hostilePoint = {
        x: view.x + (pos % Colony.W + .5) * ColonyArt.T * view.scale,
        y: view.y + (Math.floor(pos / Colony.W) + .5) * ColonyArt.T * view.scale
      };
      render(canvas, state, view, ...args);
    };
  });
  await tap(page, 'Показать на карте');
  assert.equal(await sheet.isVisible(), false);
  await page.waitForFunction(() => Math.abs(window.hostilePoint?.x - innerWidth / 2) < 70 &&
    Math.abs(window.hostilePoint?.y - innerHeight / 2) < 70);
  await page.reload();
  await alert.getByText('Налётчики').waitFor();
  assert.equal(await alert.getAttribute('data-phase'), 'attack');
  assert.equal(await sheet.isVisible(), false);
});

test('a phone player can reopen the raid aftermath and inspect a wounded settler', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const pos = 0, person = state.colonists[0];
  state.tiles[pos] = { type: 'grass', variant: 0 };
  state.animals = [{ id: 1014, kind: 'raider', pos, from: pos, origin: pos, threat: true, behavior: 'withdrawing' }];
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'retreat', until: 30, count: 1, pos,
    stolen: 4, breaches: 1, wounds: { [person.id]: { damage: 23, downed: true } },
    combat: { [person.id]: { id: person.id, name: person.name, damage: 12, prevented: 6, blocks: 2 } } };
  state.incidents.next = 10000;
  const page = await mobile(t, { state, meta });
  await tap(page, 'Запустить время');
  const alert = page.locator('#threat-alert[data-phase="report"]');
  await alert.tap();
  await page.getByRole('heading', { name: 'После нападения' }).waitFor();
  const summary = page.locator('#sheet-body .brief-grid');
  assert.match(await summary.innerText(), /Порций унесено\s4[\s\S]*Взломов входа\s1/);
  const actions = page.locator('#sheet-body details');
  assert.equal(await actions.locator('.raid-combat-row').isVisible(), false);
  await actions.locator('summary').tap();
  assert.match(await actions.innerText(), /Нанесено 12 · Заблокировано 6 · 2 блока/);
  await tap(page, new RegExp(person.name + '.*Урон 23'));
  await page.getByRole('heading', { name: person.name }).waitFor();
  await page.reload();
  assert.equal(await alert.isVisible(), false);
  await tap(page, 'Время и цель экспедиции');
  await tap(page, /^Последнее нападение/);
  await page.getByRole('heading', { name: 'После нападения' }).waitFor();
  await actions.locator('summary').tap();
  assert.match(await actions.innerText(), /Заблокировано 6/);
  await tap(page, /^Раненые и больные/);
  await page.getByRole('heading', { name: 'Раненые и больные' }).waitFor();
});

test('a phone player places defense posts through the threat alert and can recall the group', async t => {
  const state = C.create(711, C.emptyMeta(), { scenario: 'pioneers' });
  state.threats.next = 1;
  state.incidents.next = 1000;
  state.speed = 3;
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await tap(page, 'Запустить время');
  const alert = page.locator('#threat-alert');
  await alert.waitFor();
  await tap(page, 'Пауза');
  await alert.tap();
  await tap(page, 'Выставить защиту');
  await page.getByText('Выберите точку обороны на карте').waitFor();
  await page.touchscreen.tap(195, 422);
  await page.getByText('Защитники идут на позиции · 3').waitFor();

  const saved = (await snapshot(page)).state;
  const posts = C.guardStatus(saved).posts;
  assert.equal(posts.length, 3);
  assert.equal(new Set(posts.map(({ pos }) => pos)).size, 3);
  await page.reload();
  await alert.tap();
  await page.getByRole('button', { name: 'Перенести позиции' }).waitFor();
  await tap(page, 'Запустить время');
  await page.getByText('На позициях 3 из 3').waitFor();
  await tap(page, 'Отозвать защитников');
  await page.getByRole('button', { name: 'Выставить защиту' }).waitFor();
  assert.equal(C.guardStatus((await snapshot(page)).state), null);
});

test('phone defense planning assigns exact saved posts and can recall one guard during an alert', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const camp = C.campPosition(state), [first, second, reserved] = state.colonists;
  for (const [i, c] of state.colonists.entries()) c.pos = c.from = camp + i * C.W;
  for (let y = -3; y <= 3; y++) for (let x = -4; x <= 6; x++) state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  assert.ok(C.setDraft(state, reserved.id, true));
  state.threats.next = 1;
  state.incidents.next = 1000;
  state.speed = 2;
  const page = await mobile(t, { state, meta });
  await page.evaluate(cells => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      const W = Colony.forMap(state.mapVersion).W;
      window.defensePoints = cells.map(cell => [view.x + (cell % W + .5) * ColonyArt.T * view.scale,
        view.y + (Math.floor(cell / W) + .5) * ColonyArt.T * view.scale]);
      render(canvas, state, view, ...args);
    };
  }, [camp + 1, camp - 1, camp + 2]);
  const sheet = page.locator('#sheet');
  const points = async index => {
    await page.waitForFunction(() => !!window.defensePoints);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return page.evaluate(i => window.defensePoints[i], index);
  };
  const row = c => sheet.getByRole('button', { name: new RegExp('^' + c.name) });
  await tap(page, /^Лагерь$/);
  await tap(page, /^План обороны/);
  assert.equal(await sheet.evaluate(dialog => dialog.matches(':modal')), false);
  await row(first).tap();
  await tap(page, 'Назначить клетку поста');
  await page.touchscreen.tap(...await points(0));
  await row(first).getByText('Готов выйти на пост').waitFor();
  await row(second).tap();
  await tap(page, 'Назначить клетку поста');
  await page.touchscreen.tap(...await points(0));
  await page.getByText('На этой клетке уже назначен пост.').waitFor();
  await page.touchscreen.tap(...await points(1));
  await row(second).getByText('Готов выйти на пост').waitFor();
  await tap(page, /^Занимать посты автоматически/);
  assert.equal(await sheet.getByRole('button', { name: /^Занимать посты автоматически/ }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual((await snapshot(page)).state.guardPlan.posts, [{ id: first.id, pos: camp + 1 }, { id: second.id, pos: camp - 1 }]);

  await tap(page, 'Показать посты на карте');
  await page.touchscreen.tap(...await points(0));
  await sheet.getByRole('heading', { name: first.name + ' · Пост обороны' }).waitFor();
  await tap(page, 'Назад к плану обороны');
  await tap(page, /^Поставить плетёные заслоны/);
  await page.touchscreen.tap(...await points(2));
  assert.equal((await snapshot(page)).state.tiles[camp + 2].order, 'barricade');
  await page.reload();
  await tap(page, /^Лагерь$/);
  await tap(page, /^План обороны/);
  await page.locator('#play').evaluate(button => button.click());
  await row(first).getByText('На посту', { exact: true }).waitFor();
  await row(second).getByText('На посту', { exact: true }).waitFor();
  await row(first).tap();
  await tap(page, 'Отозвать с позиции');
  const current = (await snapshot(page)).state;
  assert.equal(current.pause, false);
  assert.equal(current.colonists[0].task, null);
  assert.equal(current.colonists[1].task.job, 'guard');
  assert.equal(current.colonists[2].drafted, undefined);
  assert.equal(current.guardPlan.posts.length, 2);
  await tap(page, 'Отправить на пост');
  await sheet.getByText('На посту', { exact: true }).waitFor();
  assert.equal((await snapshot(page)).state.colonists[1].task.pos, camp - 1);
});

test('the raid alert leads to a door under attack and its forced-open time survives reload', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const camp = C.home, door = camp + 2, outside = door + 1;
  for (let y = -4; y <= 4; y++) for (let x = -4; x <= 6; x++) {
    const pos = camp + y * C.W + x, wall = Math.max(Math.abs(x), Math.abs(y)) === 2;
    state.tiles[pos] = { type: pos === door ? 'door' : wall ? 'wall' : 'grass', variant: 0 };
  }
  for (const c of state.colonists) {
    c.pos = c.from = camp;
    C.setDraft(state, c.id, true);
  }
  state.stacks = [{ pos: camp, key: 'food', amount: 8 }];
  state.stock.food = 50;
  state.animals = [{ id: 1020, kind: 'raider', name: 'Седой', pos: outside, from: outside, origin: outside, threat: true,
    behavior: 'raiding', appearance: state.colonists[0].appearance, color: '#914d4b' }];
  state.threats.active = { kind: 'raid', name: 'Налётчики', pos: outside, until: 55, count: 1, phase: 'attack', stolen: 0 };
  state.incidents.next = 10000;
  state.pause = false;
  state.speed = 3;
  assert.ok(C.advance(state, meta));
  const page = await mobile(t, { state, meta });
  await page.locator('#threat-alert').tap();
  await tap(page, /^Показать вход под атакой/);
  await page.getByText('Под атакой · 1 из 3 ударов', { exact: true }).waitFor();
  await tap(page, 'Запустить время');
  await page.getByText(/^Взломана · ещё /).waitFor();
  await tap(page, 'Пауза');
  const forced = (await snapshot(page)).state.tiles[door].raidOpenUntil;
  assert.ok(forced > state.tick);
  await page.reload();
  await page.touchscreen.tap(268, 422);
  if (await page.locator('#sheet').getAttribute('data-panel') === 'animal') await page.touchscreen.tap(268, 422);
  assert.equal(await page.locator('#sheet').getAttribute('data-panel'), 'tile');
  await page.getByText(/^Взломана · ещё /).waitFor();
  assert.equal((await snapshot(page)).state.tiles[door].raidOpenUntil, forced);
});

test('a fresh install generates and saves its own map before the first move', async t => {
  const first = await mobile(t, null), second = await mobile(t, null);
  const packed = page => page.evaluate(k => JSON.parse(localStorage.getItem(k)).state, key);
  const a = await packed(first), b = await packed(second);
  assert.equal(a.tick, 0);
  assert.equal(b.tick, 0);
  assert.notEqual(a.seed, b.seed);
  assert.equal(a.mapVersion, 3);
  assert.equal(b.mapVersion, 3);
  assert.equal(a.terrain.cells.length, 62500);
  assert.equal(b.terrain.cells.length, 62500);
  assert.notEqual(a.terrain.cells, b.terrain.cells);
  await first.reload();
  const restored = await packed(first);
  assert.equal(restored.seed, a.seed);
  assert.deepEqual(restored.terrain, a.terrain);
});

test('F10 reveals the map and restores the exploration mask when toggled again', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  state.visionEnabled = true;
  C.vision(state);
  assert.equal(C.exploredCell(state, 0), false);
  const page = await mobile(t, { state, meta }, true);

  await page.keyboard.press('F10');
  await page.getByText('Туман войны отключён', { exact: true }).waitFor();
  const revealed = (await snapshot(page)).state;
  assert.equal(C.exploredCell(revealed, 0), true);
  assert.equal(revealed.explored, state.explored);

  await page.reload();
  await page.keyboard.press('F10');
  await page.getByText('Туман войны включён', { exact: true }).waitFor();
  const restored = (await snapshot(page)).state;
  assert.equal(C.exploredCell(restored, 0), false);
  assert.equal(restored.explored, state.explored);
});

test('the 250-cell map overview toggles with O and F8 and restores the previous camera', async t => {
  const page = await mobile(t, null, true);
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      window.largeView = { x: view.x, y: view.y, scale: view.scale, width: view.width, height: view.height };
      render(canvas, state, view, ...args);
    };
  });
  await page.waitForFunction(() => window.largeView?.scale > 1);
  const startingScale = await page.evaluate(() => window.largeView.scale);
  await page.keyboard.press('PageDown');
  await page.waitForFunction(scale => window.largeView.scale > scale, startingScale);
  const previous = await page.evaluate(() => window.largeView);
  await page.keyboard.press('KeyO');
  await page.waitForFunction(() => window.largeView?.scale < .2);
  const overview = await page.evaluate(() => window.largeView);
  assert.ok(overview.x > 0 && overview.y > 0);
  assert.ok(overview.x + 6000 * overview.scale < overview.width);
  assert.ok(overview.y + 6000 * overview.scale < overview.height);
  await page.setViewportSize({ width: 960, height: 640 });
  await page.waitForFunction(() => window.largeView.height === 640);
  const resized = await page.evaluate(() => window.largeView);
  assert.ok(resized.y > 0 && resized.y + 6000 * resized.scale < resized.height);
  await page.setViewportSize({ width: 1100, height: 780 });
  await page.waitForFunction(() => window.largeView.height === 780);
  await page.keyboard.press('F8');
  await page.waitForFunction(previous => ['x', 'y', 'scale'].every(key => Math.abs(window.largeView[key] - previous[key]) < .001), previous);
  await page.keyboard.press('F8');
  await page.waitForFunction(() => window.largeView?.scale < .2);
  await page.keyboard.press('Home');
  await page.waitForFunction(() => window.largeView?.scale > 1);
  await page.keyboard.press('KeyB');
  await page.getByRole('button', { name: 'Мебель', exact: true }).click();
  await page.getByRole('button', { name: 'Кровать', exact: true }).click();
  await page.mouse.click(550, 337);
  const saved = await page.evaluate(k => JSON.parse(localStorage.getItem(k)).state, key);
  assert.ok(saved.terrain.details.some(([pos, tile]) => pos === saved.camp - 250 && C.blueprint(tile) === 'bed'));
});

test('iPhone 13 viewport, touch construction, skill choice and reload', { timeout: gameWait(25000) }, async t => {
  const state = C.create(711, C.emptyMeta(), { scenario: 'pioneers' });
  for (const person of state.colonists) {
    for (const skill of Object.values(person.skills)) skill.xp = C.xpTarget(skill.level) - 1;
  }
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  assert.equal(await page.locator('.person').count(), 3);
  assert.deepEqual(await page.locator('#world').boundingBox(), { x: 0, y: 0, width: 390, height: 844 });
  assert.deepEqual(await page.locator('#world').evaluate(canvas => [canvas.width, canvas.height]), [585, 1266]);
  const dock = await page.locator('.dock').boundingBox();
  assert.ok(dock.y >= 775 && dock.y + dock.height <= 844);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

  await tap(page, 'Стройка');
  await tap(page, 'Мебель');
  await tap(page, /^Кровать$/);
  const map = await page.locator('#world').boundingBox();
  await page.touchscreen.tap(map.x + map.width / 2, map.y + map.height / 2 - 23);
  await page.getByText('Кровать · 1 × 2 · Добавлено в очередь').waitFor();
  assert.ok((await snapshot(page)).state.tiles.some(t => t.order === 'bed'));
  await tap(page, 'Готово');

  await tap(page, 'Скорость 1×');
  await tap(page, 'Скорость 3×');
  await tap(page, 'Запустить время');
  await page.getByRole('heading', { name: 'Новый уровень' }).waitFor({ timeout: gameWait(16000) });
  const cards = page.locator('#sheet-body .perk-options button');
  assert.equal(await cards.count(), 3);
  const offered = (await snapshot(page)).state.offers[0];
  await cards.first().tap();
  await page.reload();
  const saved = await snapshot(page);
  assert.ok(saved.state.colonists.find(c => c.id === offered.id).perks.includes(offered.cards[0]));
  assert.ok(saved.state.tiles.some(t => t.order === 'bed' || t.type === 'bed'));
  assert.ok(saved.state.tick > 0);
  assert.equal(await page.getByRole('button', { name: 'Запустить время' }).count(), 1);
});

test('a hundred residents leave the phone dock accessible and can be found by name', async t => {
  const state = require('./population.cjs').district();
  const page = await mobile(t, { state: Sim.packState(state), meta: C.emptyMeta() });
  const last = state.colonists.at(-1);
  const dock = await page.locator('.dock').boundingBox();
  const play = await page.locator('#play').boundingBox();
  assert.ok(dock.x >= 0 && dock.x + dock.width <= 390 && play.x + play.width <= 390);
  assert.equal(await page.locator('.person').count(), 100);
  await tap(page, /^Работы$/);
  await page.getByRole('searchbox').fill(last.name);
  await page.locator('.work-person').getByText(last.name, { exact:true }).tap();
  assert.equal(await page.locator('.work-person[aria-pressed=true]').innerText(), last.name);
  await page.locator('[data-work-type=research] [data-priority="1"]').tap();
  assert.equal((await snapshot(page)).state.colonists.at(-1).work.research, 1);
});

test('phone primitive start persists and a locked smelter leads to the stone age', async t => {
  const page = await mobile(t);
  await tap(page, 'Меню');
  await tap(page, /^Перезапустить забег/);
  const option = page.getByRole('button', { name: /^Путь цивилизации/ });
  assert.equal(await option.getAttribute('aria-pressed'), 'false');
  await option.tap();
  await tap(page, 'Начать заново');
  await page.reload();
  assert.equal((await snapshot(page)).state.eraProgression, true);
  await tap(page, /^Стройка$/);
  await tap(page, /^Хозяйство$/);
  await page.locator('#build-tools').getByRole('button', { name:'Плавильня' }).tap();
  const card = page.locator('[data-topic=stonecraft]');
  assert.ok(await card.isVisible());
  assert.match(await card.innerText(), /Сначала · Сухие припасы/);
  assert.ok(await card.isDisabled());
});

test('phone science panel explains costs, powers a line and remembers a paused project', async t => {
  const state = C.create(711), meta = C.emptyMeta();
  state.research = { active:null, completed:['preservation', 'grid'], progress:{} };
  state.stock.stone = 3;
  const page = await mobile(t, { state, meta });
  await page.keyboard.press('F3');
  const sheet = page.locator('#sheet');
  await sheet.getByText('Шлифовка камня', { exact:true }).tap();
  assert.equal((await snapshot(page)).state.stock.stone, 0);
  await sheet.getByText('Шлифовка камня', { exact:true }).tap();
  await sheet.locator('summary').filter({ hasText:'Автоматика' }).tap();
  await sheet.getByRole('button', { name:/^Каменные блоки/ }).tap();
  await sheet.getByText(/Нужна постройка/).waitFor();
  assert.ok(await sheet.evaluate(box => box.scrollWidth <= box.clientWidth));
  await page.reload();
  const snapshotState = (await snapshot(page)).state;
  assert.equal(snapshotState.grid.line, 'blocks');
  assert.equal(snapshotState.research.active, null);
  assert.equal(snapshotState.research.progress.stonecraft, 0);
  await page.keyboard.press('F3');
  await sheet.getByText('Шлифовка камня', { exact:true }).tap();
  assert.equal((await snapshot(page)).state.research.active, 'stonecraft');
});

test('phone workshop supply marks nearby storage without opening the build menu',async t=>{
  const engine=await webkit.launch();
  t.after(()=>engine.close());
  const {s,meta,C}=require('./workshop-fixture.cjs').joinedWorkshops(1,{warehouse:false});
  const {spot}=C.industryStatus(s).supplyRun;
  s.pause=true;
  const page=await mobile(t,{state:s,meta},false,engine);
  await page.setViewportSize({width:320,height:568});
  await page.keyboard.press('F3');
  const panel=page.locator('.power-panel');
  await panel.locator('summary').tap();
  const action=panel.locator('.line-supply');
  assert.match(await action.innerText(),/Разметить склад у цеха/);
  await action.tap();
  assert.match(await action.innerText(),/Показать сырьё/);
  assert.match(await action.innerText(),/0 \/ 2 железной руды/);
  assert.ok(await action.evaluate(n=>n.scrollWidth<=n.clientWidth && n.clientHeight>=44));
  const next=(await snapshot(page)).state;
  assert.equal(next.tiles[spot].stockpile,true);
  assert.deepEqual([next.stock.ironOre,next.grid.batches,next.grid.charge],[6,0,4]);
});

test('phone workshop points to a trapped carrier or opens hauling assignments when nobody is on duty',async t=>{
  const {s,meta,home,C}=require('./workshop-fixture.cjs').joinedWorkshops();
  const [worker,...others]=s.colonists;
  for(const person of others) C.setWorkPriority(s,person.id,'haul',0);
  worker.pos=worker.from=home+8;
  for(const offset of [1,-1,C.W,-C.W]) s.tiles[worker.pos+offset].type='wall';
  s.pause=true;
  const page=await mobile(t,{state:s,meta});
  await page.setViewportSize({width:320,height:568});
  const supply=page.locator('.line-supply');
  const openLine=async()=>{
    await page.keyboard.press('F3');
    await page.locator('.power-panel summary').tap();
  };
  await openLine();
  assert.match(await supply.innerText(),/Откройте проход/);
  assert.ok((await supply.innerText()).includes(worker.name));
  assert.ok(await supply.evaluate(n=>n.scrollWidth<=n.clientWidth));
  await supply.tap();
  await page.locator('#sheet[data-panel="person"]').waitFor();
  C.setWorkPriority(s,worker.id,'haul',0);
  await page.evaluate(({key,value})=>localStorage.setItem(key,JSON.stringify(value)),{key,value:{state:s,meta}});
  await page.reload();
  await openLine();
  assert.match(await supply.innerText(),/Назначить переносчика/);
  await supply.tap();
  await page.locator('#sheet[data-panel="workBranch"]').waitFor();
  assert.ok((await page.locator('#sheet').innerText()).includes(C.workTypes.haul.name));
});

test('phone workshop explains a paused shipment instead of reporting a walk to an unknown destination',async t=>{
  const {s,meta,C}=require('./workshop-fixture.cjs').joinedWorkshops();
  assert.ok(C.advance(s,meta));
  const worker=s.colonists.find(c=>c.task?.freight);
  s.weather='cold';
  worker.task={job:'shelter',pos:worker.pos,path:[]};
  s.pause=true;
  const page=await mobile(t,{state:s,meta});
  await page.setViewportSize({width:320,height:568});
  await page.keyboard.press('F3');
  await page.locator('.power-panel summary').tap();
  const supply=page.locator('.line-supply');
  assert.equal(await supply.getAttribute('data-status'),'paused');
  assert.match(await supply.innerText(),/2 железной руды · Пережидает мороз/);
  assert.ok(await supply.evaluate(n=>n.scrollWidth<=n.clientWidth));
  await supply.tap();
  await page.locator('#sheet[data-panel="person"]').waitFor();
  assert.ok((await page.locator('#sheet').innerText()).includes(worker.name));
});

test('phone workshop freight links to the carrier and gives a priority action for a blocked outlet',async t=>{
  const {s,meta,C,station}=require('./workshop-fixture.cjs').joinedWorkshops();
  assert.ok(C.advance(s,meta));
  const carrier=s.colonists.find(c=>c.task?.freight);
  s.pause=true;
  const page=await mobile(t,{state:s,meta});
  await page.setViewportSize({width:320,height:568});
  const openLine=async()=>{
    await page.keyboard.press('F3');
    await page.locator('.power-panel summary').tap();
  };
  await openLine();
  const supply=page.locator('.line-supply');
  assert.ok((await supply.innerText()).includes(carrier.name));
  assert.match(await supply.innerText(),/2 железной руды · до склада/);
  await supply.evaluate(n=>n.scrollIntoView({block:'center'}));
  assert.ok(await page.locator('#sheet').evaluate(n=>n.scrollWidth<=n.clientWidth));
  if(process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber-workshop.png'),scale:'css'
  });
  await supply.tap();
  await page.locator('#sheet[data-panel="person"]').waitFor();
  assert.ok((await page.locator('#sheet').innerText()).includes(carrier.name));
  s.pause=false;
  for(let i=0;i<80 && !s.grid.batches;i++) assert.ok(C.advance(s,meta));
  assert.equal(s.grid.batches,1);
  s.pause=true;
  await page.evaluate(({key,value})=>localStorage.setItem(key,JSON.stringify(value)),{key,value:{state:s,meta}});
  await page.reload();
  await openLine();
  assert.match(await supply.innerText(),/Унести продукцию в первую очередь/);
  await supply.tap();
  const saved=(await snapshot(page)).state;
  assert.ok(saved.piles.find(item=>item.pos===C.productionCell(s,station)).urgent);
});

test('phone grid controls open from a generator and persist dispatch and fuel choices', async t => {
  const state = C.create(711, undefined, { scenario:'pioneers', colonyCount:1 });
  const pos = C.home - C.W;
  state.animals = []; state.piles = []; state.stacks = [];
  state.research = { completed:['grid','computing','atomic'], active:null, progress:{} };
  state.grid = { installed:true, charge:12, line:null, batches:0 };
  state.tick = 12; state.weather = 'clear'; state.pause = true;
  for (const [i,type] of ['generator','battery','powerStation','heater','cooler'].entries()) {
    state.tiles[pos+i] = {type,variant:0};
  }
  state.colonists.forEach((c,i) => c.from = c.pos = pos + 3*C.W + i);
  const page = await mobile(t, {state,meta:C.emptyMeta()});
  await page.touchscreen.tap(195,386);
  await tap(page,/Управление сетью/);
  const panel = page.locator('.power-panel[open]');
  assert.match(await panel.innerText(), /12\/24/);
  await tap(page,'Сначала цех');
  await tap(page,'В запас');
  assert.equal(await panel.locator('.priority .chosen').innerText(),'Сначала цех');
  assert.ok(await panel.evaluate(box => box.scrollWidth <= box.clientWidth));
  if (process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber_grid.png'), scale:'css'
  });
  await page.reload();
  const { grid } = (await snapshot(page)).state;
  assert.equal(grid.priority,'industry');
  assert.equal(grid.fuelMode,'reserve');
  await page.keyboard.press('F3');
  await page.locator('.power-panel summary').tap();
  await tap(page,'Не топить');
  assert.equal((await snapshot(page)).state.grid.fuelMode,'off');
});

test('phone generations show the child in three lighting conditions and let the family change guardian', async t => {
  const state=C.create(711), meta=C.emptyMeta(), camp=C.campPosition(state);
  state.stock.food=100;
  const [first,other]=state.colonists;
  for (const p of [first,other]) p.skills.farm.level=3;
  for (let i=0;i<3;i++) state.tiles[camp-3*C.W+i].type='hut';
  assert.ok(C.colonyCommand(state,-1,{kind:'foster',person:first.id}));
  const [child]=state.children;
  child.pos=child.from=camp+2;
  child.outing={pos:child.pos,path:[],kind:'study',planned:0};
  child.raised=9;
  child.lessons=4;
  state.tiles[child.pos]={type:'grass',variant:0};
  for (const [sky,tick] of [['clear',12],['storm',16],['cold',38]]) {
    state.weather=sky; state.tick=tick;
    const page=await mobile(t,{state,meta});
    const shot=async label=>{
      if (process.env.AMBER_SCREENSHOTS) await page.screenshot({
        path:resolve(require('node:os').tmpdir(),'amber_family_'+label+'.png'),scale:'css'
      });
    };
    await page.locator('#play').waitFor();
    await shot(sky);
    if (sky!=='clear') continue;
    await page.touchscreen.tap(268,422);
    const sheet=page.locator('#sheet[data-panel=family]');
    await sheet.getByText('Сытые дни · 9 из 28').waitFor();
    await sheet.getByText(/18 опыта при взрослении/).waitFor();
    assert.ok(await sheet.evaluate(el=>el.clientWidth>=el.scrollWidth));
    await shot('card');
    await sheet.getByText('Сменить опекуна').tap();
    await sheet.getByRole('button',{name:new RegExp('^'+other.name)}).tap();
    assert.equal((await snapshot(page)).state.children[0].mentor,other.id);
    await page.reload();
    await tap(page,'Время и цель экспедиции');
    await tap(page,/^Дети под опекой/);
    await tap(page,new RegExp('^'+child.name));
    await tap(page,new RegExp('^Опекун.*'+other.name));
    await page.locator('#sheet[data-panel=person]').getByRole('heading',{name:new RegExp(other.name)}).waitFor();
  }
});

test('phone family planning reserves one place and the family tree links both parents after birth', async t => {
  const state=C.create(711), meta=C.emptyMeta(), [a,b]=state.colonists;
  state.stock.food=100;
  state.incidents.next=state.threats.next=99999;
  a.skills.farm.level=3;
  a.skills.research.level=2;
  a.spouse=b.id; b.spouse=a.id;
  state.bonds={'0:1':6};
  for(let i=0;i<3;i++) state.tiles[C.home-3*C.W+i].type='hut';
  const safari=await webkit.launch();
  t.after(()=>safari.close());
  const page=await mobile(t,{state,meta},false,safari);
  const narrow={width:320,height:568};
  await page.setViewportSize(narrow);
  await tap(page,'Время и цель экспедиции');
  await tap(page,/^Семьи и дети/);
  await tap(page,new RegExp('^'+a.name+' и '+b.name));
  const plan=page.locator('.family-home');
  await plan.getByText('В паре · '+b.name).waitFor();
  await plan.getByRole('button',{name:/Планировать ребёнка/}).tap();
  await plan.getByText('Ждём ребёнка · день 7').waitFor();
  await page.reload();
  const saved=await snapshot(page);
  assert.equal(saved.state.expecting.length,1);
  assert.equal(saved.state.stock.food,94);
  await tap(page,'Время и цель экспедиции');
  await tap(page,/^Семьи и дети/);
  await page.getByText('Ждут ребёнка · день 7').waitFor();
  assert.equal(await page.locator('#sheet .family-list .action').count(),1);
  const world=saved.state;
  world.pause=false;
  for(let n=1;n<=C.pregnancyDays;n++) {
    world.tick=n*C.DAY-1;
    assert.ok(C.advance(world,meta));
  }
  world.pause=true;
  const child=world.children[0];
  const screen=await mobile(t,{state:world,meta},false,safari);
  await screen.setViewportSize(narrow);
  await tap(screen,'Время и цель экспедиции');
  await tap(screen,/^Дети под опекой/);
  await tap(screen,new RegExp('^'+child.name));
  const sheet=screen.locator('#sheet[data-panel=family]');
  await sheet.getByText('Сытые дни · 0 из 63').waitFor();
  assert.equal(await sheet.getByText('Ночлег без крыши',{exact:false}).count(),0);
  await sheet.getByText('Семейное древо').tap();
  await sheet.getByText('Родители · поколение 1').first().waitFor();
  assert.equal(await sheet.locator('.family-tree .kin').count(),2);
  assert.ok(await sheet.evaluate(el=>el.clientWidth>=el.scrollWidth));
  if (process.env.AMBER_SCREENSHOTS) await screen.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber_family_tree.png'),scale:'css'
  });
  await sheet.locator('.family-tree').getByRole('button',{name:new RegExp(b.name)}).tap();
  const person=screen.locator('#sheet[data-panel=person]');
  await person.getByRole('heading',{name:new RegExp(b.name)}).waitFor();
  await person.getByText('Семья и ученики').tap();
  await person.getByText('Семейное древо').tap();
  await person.locator('.family-tree').getByRole('button',{name:new RegExp(child.name)}).tap();
  await sheet.getByText('Сытые дни · 0 из 63').waitFor();
  await sheet.getByText('Выбрать ремесло').tap();
  await sheet.getByRole('button',{name:/^Наука/}).tap();
  await sheet.getByText('Уроки с шести лет · Наука').waitFor();
  assert.equal((await snapshot(screen)).state.children[0].job,'research');
  const school=(await snapshot(screen)).state;
  const pupil=school.children[0];
  pupil.raised=C.growingDays(pupil)-1;
  pupil.lessons=7;
  school.pause=false;
  school.tick+=C.DAY-1;
  assert.ok(C.advance(school,meta));
  school.pause=true;
  const graduate=await mobile(t,{state:school,meta},false,safari);
  await graduate.setViewportSize(narrow);
  await graduate.locator('.person').last().tap();
  await graduate.getByText(/Любознательность · Наука/).waitFor();
  await graduate.getByText('Семья и ученики').tap();
  const graduatePanel=graduate.locator('#sheet[data-panel=person]');
  assert.ok(await graduatePanel.evaluate(el=>el.clientWidth>=el.scrollWidth));
  if (process.env.AMBER_SCREENSHOTS) {
    child.pos=child.from=C.home+2;
    child.outing={pos:child.pos,path:[],kind:'sleep',planned:world.tick};
    world.tiles[child.pos]={type:'grass',variant:0};
    for (const [sky,tick] of [['clear',12],['storm',16],['cold',38]]) {
      world.weather=sky;
      world.tick=child.bornAt+tick;
      const scene=await mobile(t,{state:world,meta});
      await scene.locator('#play').waitFor();
      await scene.screenshot({path:resolve(require('node:os').tmpdir(),'amber_infant_'+sky+'.png'),scale:'css'});
    }
  }
});

test('phone household shows history, recruits a skilled apprentice and saves the roster', async t => {
  const state = C.create(711), meta = C.emptyMeta();
  state.stock.food = 60;
  state.colonists[0].skills.research.level = 3;
  state.colonists[0].history.push({ tick:0, text:'Открытие · Полив полей' });
  for (let i = 0; i < 3; i++) state.tiles[C.home - 3 * C.W + i].type = 'hut';
  const page = await mobile(t, { state, meta });
  await page.locator('.person').first().tap();
  const sheet = page.locator('#sheet');
  await sheet.getByText(/История жизни · поколение/).tap();
  await sheet.getByText(/Открытие · Полив полей/).waitFor();
  await sheet.getByText('Семья и ученики').tap();
  await sheet.getByRole('button', { name:/^Пригласить ученика/ }).tap();
  await page.reload();
  assert.equal(await page.locator('.person').count(), 4);
  assert.equal((await snapshot(page)).state.colonists[3].job, 'research');
  await page.locator('.person').first().tap();
  await sheet.getByText('Семья и ученики').tap();
  await sheet.getByRole('button',{name:/^Передать дело/}).tap();
  const loaded=(await snapshot(page)).state;
  assert.equal(loaded.colonists[3].inherited.from,loaded.colonists[0].id);
  assert.equal(loaded.colonists[3].skills.research.xp,13);
  await page.locator('#close').tap();
  await page.locator('.person').last().tap();
  await sheet.getByText('Семья и ученики').tap();
  await sheet.getByText('Наука · '+loaded.colonists[0].name+' → '+loaded.colonists[3].name).waitFor();
});

test('equipment slots show a live outfit and remember independent orders on a phone', async t => {
  const state = C.create(711), c = state.colonists[0];
  c.gear = 'staff';
  c.apparel = { torso:{ kind:'surcoat', wear:0 }, legs:{ kind:'greaves', wear:0 } };
  const page = await mobile(t, { state, meta:C.emptyMeta() });
  await page.locator('.person').first().tap();
  await tap(page, /^Снаряжение .*Лазурная накидка/);
  const panel = page.locator('#sheet');
  const slot = id => panel.locator('[data-slot=' + id + ']');
  assert.equal(await panel.locator('.equipment-slot').count(), 4);
  const before = await panel.locator('.outfit-preview').evaluate(canvas => canvas.toDataURL());
  await slot('head').tap();
  await tap(page, /^Шляпа из лыка/);
  await slot('legs').tap();
  await tap(page, /^Плетёные сапоги/);
  await slot('torso').tap();
  await tap(page, /^Снять снаряжение/);
  assert.notEqual(await panel.locator('.outfit-preview').evaluate(canvas => canvas.toDataURL()), before);
  await page.reload();
  const restored = (await snapshot(page)).state.colonists[0];
  assert.deepEqual(restored.apparelOrders, { head:'strawHat', legs:'bastBoots' });
  assert.equal(restored.gear, 'staff');
  assert.equal(restored.apparel.torso, undefined);
  assert.equal(restored.apparel.legs.kind, 'greaves');
});

test('a free grave blueprint explicitly displays zero delivered and zero required', async t => {
  const state = C.create(711), pos = C.campPosition(state) + 3;
  state.tiles[pos] = { type:'grass', variant:0 };
  assert.ok(C.setOrder(state, pos, 'grave'));
  const page = await mobile(t, { state, meta:C.emptyMeta() });
  await page.touchscreen.tap(304,422);
  await page.getByText('Завезено 0 / 0 · Без затрат', { exact:true }).waitFor();
});

test('a phone player can build a gear bench, equip a settler and leave the shield on the ground', { timeout: gameWait(30000) }, async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const recipient = state.colonists[0];
  Object.assign(state.stock, { wood: 45, stone: 10, food: 75 });
  state.animals = [];
  state.speed = 7;
  state.threats.next = state.incidents.next = 10000;
  for (let y = -4; y <= 2; y++) for (let x = -4; x <= 4; x++) {
    state.tiles[C.home + y * C.W + x] = { type: 'grass', variant: 0 };
  }
  const page = await mobile(t, { state, meta });
  await tap(page, 'Стройка');
  await tap(page, 'Хозяйство');
  await tap(page, /^Верстак снаряжения$/);
  await page.touchscreen.tap(195, 350);
  await page.getByText('Верстак снаряжения в очереди на постройку').waitFor();

  await page.locator('.person').first().tap();
  await tap(page, /^Снаряжение Нет надетого снаряжения$/);
  const shield = page.getByRole('button', { name: /^Круглый щит/ });
  assert.ok((await shield.boundingBox()).height >= 44);
  await shield.tap();
  await page.getByText('Круглый щит · Нужен верстак снаряжения', { exact: true }).waitFor();
  assert.equal((await snapshot(page)).state.colonists[0].gearOrder, 'buckler');
  await tap(page, 'Запустить время');
  await page.getByText('Надето · Круглый щит', { exact: true }).waitFor({ timeout: gameWait(13000) });
  await tap(page, 'Пауза');
  await page.reload();
  await page.locator('.person').first().tap();
  await tap(page, /^Снаряжение Круглый щит$/);
  await tap(page, /^Снять снаряжение/);
  const saved = (await snapshot(page)).state;
  const wearer = saved.colonists.find(person => person.id === recipient.id);
  assert.equal(wearer.gear, undefined);
  assert.equal(saved.piles.find(pile => pile.key === 'gear-buckler').amount, 1);
});

test('a phone player orders a sling and sees its firing lanes by selecting the wearer', { timeout: gameWait(35000) }, async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const [wearer, craftsman] = state.colonists;
  Object.assign(state.stock, { wood: 48, stone: 10, food: 75 });
  state.animals = [];
  state.speed = 7;
  state.threats.next = state.incidents.next = 10000;
  for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++) {
    state.tiles[C.home + y * C.W + x] = { type: 'grass', variant: 0 };
  }
  assert.ok(C.setOrder(state, C.home - 3 * C.W - 1, 'gearBench'));
  C.setWorkPriority(state, craftsman.id, 'craft', 1);
  const page = await mobile(t, { state, meta });
  await page.locator(`.person[data-person="${wearer.id}"]`).tap();
  await tap(page, /^Снаряжение Нет надетого снаряжения$/);
  await tap(page, /^Дозорная праща /);
  await page.getByText('Дозорная праща · Нужен верстак снаряжения', { exact: true }).waitFor();
  await tap(page, 'Запустить время');
  await page.getByText('Надето · Дозорная праща', { exact: true }).waitFor({ timeout: gameWait(16000) });
  await tap(page, 'Пауза');
  assert.equal((await snapshot(page)).state.colonists[0].gear, 'sling');
  await tap(page, 'Закрыть');
  await page.locator(`.person[data-person="${wearer.id}"]`).tap();
  await page.evaluate(() => {
    const ctx = document.querySelector('#world').getContext('2d'), ellipse = ctx.ellipse.bind(ctx);
    window.firingDots = new Set();
    ctx.ellipse = (x, y, rx, ry, ...rest) => {
      if (rx === 1.9 && ry === 1.9) window.firingDots.add(x + ',' + y);
      ellipse(x, y, rx, ry, ...rest);
    };
  });
  assert.equal(await page.getByRole('button', {name:'Боевой режим'}).count(),0);
  await page.getByText(/точки на карте показывают свободную линию броска/).waitFor();
  await page.waitForFunction(() => window.firingDots.size > 5);
});

test('a player chooses a wounded ally by touch for the staff or marks an enemy with T', async t => {
  const safari = await webkit.launch();
  t.after(() => safari.close());
  for (const [desktop, engine] of [[false, safari], [true, browser]]) {
    const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
    const [caster, patient, third] = state.colonists;
    const center = C.campPosition(state), target = center + 2;
    for (let x = -3; x <= 3; x++) state.tiles[center + x] = { type: 'grass', variant: 0 };
    Object.assign(caster, { gear: desktop ? 'pike' : 'staff', pos: center, from: center });
    Object.assign(patient, { hp: 72, pos: desktop ? center - 2 : target, from: desktop ? center - 2 : target });
    Object.assign(third, { pos: center - 3, from: center - 3 });
    state.threats.next = state.incidents.next = 10000;
    state.animals = desktop ? [{ id: 501, kind: 'wolf', pos: target, from: target, origin: target, hp: 30, staggerUntil: 100 }] : [];
    const page = await mobile(t, { state, meta }, desktop, engine);
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await page.reload();
    await page.evaluate(({ target, W }) => {
      const render = ColonyArt.render;
      ColonyArt.render = (...args) => {
        render(...args);
        const [canvas, , view] = args, bounds = canvas.getBoundingClientRect();
        const T = ColonyArt.T;
        window.orderedCell = [bounds.left + view.x + (target % W + .5) * T * view.scale,
          bounds.top + view.y + (Math.floor(target / W) + .5) * T * view.scale];
        window.tacticalMarker = args[13].tactic?.targets.some(actor => actor.pos === target);
        if (args[10].some(effect => effect.staff)) window.seenStaffCast = true;
      };
    }, { target, W: C.W });
    const portrait = page.locator(`.person[data-person="${caster.id}"]`);
    if (desktop) { await portrait.click(); await page.keyboard.press('t'); }
    else {
      await portrait.tap();
      assert.equal(await page.locator('.tactic[data-role="heal"] .tactic-badge canvas').count(), 1);
      await tap(page, 'Направить лечение');
    }
    await page.clock.runFor(80);
    assert.ok(await page.evaluate(() => window.tacticalMarker));
    const point = await page.evaluate(() => window.orderedCell);
    if (desktop) {
      await page.mouse.click(...point);
      assert.equal((await snapshot(page)).state.colonists[0].combatFocus, 501);
      await page.keyboard.press('t');
      await page.mouse.click(...point);
      assert.equal((await snapshot(page)).state.colonists[0].combatFocus, undefined);
    } else {
      await page.touchscreen.tap(...point);
      assert.equal((await snapshot(page)).state.colonists[0].staffCast.recipient, patient.id);
      await page.reload();
      await page.evaluate(() => {
        const render = ColonyArt.render;
        ColonyArt.render = (...args) => {
          render(...args);
          if (args[10].some(effect => effect.staff)) window.seenStaffCast = true;
        };
      });
      await page.locator('#play').evaluate(button => button.click());
      await page.clock.runFor(C.tickDuration(state) * 2 + 120);
      await page.locator('#play').evaluate(button => button.click());
      const saved = (await snapshot(page)).state;
      assert.ok(saved.colonists[1].hp > 79);
      assert.ok(await page.evaluate(() => window.seenStaffCast));
    }
  }
});

test('right click opens a keyboard-operable menu for objects and moves immediately on empty ground', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const center = C.campPosition(state), [worker] = state.colonists;
  const tree = center + 2, bush = center + 3, goal = center + 4, stop = goal + C.W;
  for (let y = -1; y <= 2; y++) for (let x = -2; x <= 5; x++) state.tiles[center + y * C.W + x] = { type: 'grass', variant: 0 };
  state.tiles[tree].type = 'tree';
  state.tiles[bush].variant = 5;
  Object.assign(worker, { pos: center, from: center, energy:0, work:{wood:0,build:0},
    task:{job:'rest',pos:center,path:[]} });
  state.stock.wood=10;
  state.tiles[center+3+C.W].order='roof';
  state.animals = []; state.piles = []; state.stacks = [];
  const page = await mobile(t, { state, meta }, true);
  await page.evaluate(({ W, plots }) => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      render(...args);
      const [canvas, , view] = args, bounds = canvas.getBoundingClientRect();
      const T = ColonyArt.T;
      window.contextCells = plots.map(pos => [bounds.left + view.x + (pos % W + .5) * T * view.scale,
        bounds.top + view.y + (Math.floor(pos / W) + .5) * T * view.scale]);
    };
  }, { W: C.W, plots: [tree, bush, goal, stop, center+3+C.W] });
  await page.locator(`.person[data-person="${worker.id}"]`).click();
  await page.waitForFunction(() => window.contextCells);
  const [chop, berry, go, end, roof] = await page.evaluate(() => window.contextCells);
  await page.mouse.click(...roof, { button: 'right' });
  const menu = page.getByRole('menu', { name: 'Действия на карте' });
  assert.equal(await menu.getByRole('menuitem',{name:/приоритет|в первую очередь/i}).count(),0);
  await menu.getByRole('menuitem',{name:'Построить крышу',exact:true}).click();
  const assigned=(await snapshot(page)).state.colonists[0].task;
  assert.equal(assigned.project,'roof');
  assert.equal(assigned.manual,true);
  await page.mouse.click(...chop, { button: 'right' });
  assert.ok(await menu.getByRole('menuitem', { name: 'Расчистить с корнем' }).isVisible());
  assert.ok(await menu.getByRole('menuitem', { name: 'Выбрать постройку' }).isVisible());
  await menu.getByRole('menuitem', { name: 'Срубить дерево' }).click();
  assert.ok(!(await snapshot(page)).state.tiles[tree].uproot);
  assert.equal((await snapshot(page)).state.colonists[0].task.job, 'wood');
  assert.equal(await page.getByRole('menu', { name: 'Действия на карте' }).isVisible(), false);

  await page.mouse.click(...berry, { button: 'right' });
  await menu.getByRole('menuitem', { name: 'Собрать ягоды' }).waitFor();
  assert.ok(await menu.getByRole('menuitem', { name: 'Расчистить с корнем' }).isVisible());
  await page.keyboard.press('Escape');
  assert.equal(await menu.isVisible(), false);
  assert.equal((await snapshot(page)).state.tiles[bush].order, undefined);
  await page.mouse.move(...berry);
  await page.keyboard.press('Shift+F10');
  await menu.getByRole('menuitem', { name: 'Собрать ягоды' }).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  const harvested = (await snapshot(page)).state;
  assert.equal(harvested.tiles[bush].order, 'forage');
  assert.equal(harvested.colonists[0].task.job, 'forage');

  await page.mouse.click(...go, { button: 'right' });
  await page.keyboard.down('Shift');
  await page.mouse.click(...end, { button: 'right' });
  await page.keyboard.up('Shift');
  assert.deepEqual((await snapshot(page)).state.colonists[0].task.waypoints, [goal, stop]);
});

test('a phone tree inspector shows the real percentage and leaves the bar above the tree visible', async t => {
  const state = C.create(711), tree=C.home, c=state.colonists[0];
  state.tiles[tree]={type:'tree',order:'wood',variant:0};
  c.pos=c.from=tree-1;
  c.task={job:'wood',pos:tree,path:[],work:2};
  const page=await mobile(t,{state,meta:C.emptyMeta()});
  await page.touchscreen.tap(195,422);
  const bar=page.getByRole('progressbar',{name:'Ход работы'});
  await bar.waitFor();
  assert.equal(await bar.getAttribute('aria-valuenow'),'40');
  assert.match(await bar.innerText(),/Ива.*40%/);
  assert.match(await page.locator('.object-beauty').innerText(),/Красота \+2/);
  const sheet=await page.locator('#sheet').boundingBox();
  assert.ok(sheet.y+sheet.height<370 || sheet.y>440);
});

test('the phone frame measurement can start, pause and clear without saving timing samples',async t=>{
  const page=await mobile(t);
  await page.setViewportSize({width:320,height:568});
  const graphics=async()=>{
    await tap(page,'Меню');
    await tap(page,/^Графика/);
  };
  await graphics();
  await tap(page,/^Измерить плавность/);
  await tap(page,'Запустить время');
  await page.waitForFunction(()=>document.querySelector('#play').getAttribute('aria-label')==='Пауза');
  await page.waitForTimeout(1400);
  await tap(page,'Пауза');
  await graphics();
  const sheet=page.locator('#sheet');
  assert.match(await sheet.innerText(),/Идёт замер.*кадр\/с/);
  assert.match(await sheet.innerText(),/интервалов между кадрами/);
  assert.ok(await sheet.evaluate(el=>el.clientWidth>=el.scrollWidth));
  await tap(page,/^Отменить замер/);
  await sheet.getByRole('button',{name:/^Измерить плавность/}).waitFor();
  assert.doesNotMatch(JSON.stringify(await snapshot(page)),/drawP95|frameP95|tickP95/);
});

test('browser storage refusal leaves the last save intact and offers a working retry', async t=>{
  const page=await mobile(t);
  const before=await snapshot(page);
  await page.evaluate(()=>{
    window.restoreStorage=Storage.prototype.setItem;
    Storage.prototype.setItem=()=>{throw new DOMException('Full','QuotaExceededError');};
  });
  await tap(page,/^Лагерь$/);
  await tap(page,/^Беречь пищу/);
  assert.equal((await snapshot(page)).state.rations,before.state.rations);
  await tap(page,'Закрыть');
  await page.locator('#save-error').waitFor();
  await tap(page,/^Скрыть ошибку/);
  assert.ok(await page.locator('#save-error').isHidden());
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await page.locator('#save-error').waitFor();
  await page.evaluate(()=>{Storage.prototype.setItem=window.restoreStorage;});
  await tap(page,'Повторить сохранение');
  assert.ok(await page.locator('#save-error').isHidden());
  assert.equal((await snapshot(page)).state.rations,'light');
});

test('a resident at risk shows the departure deadline on the phone and can plan a break', async t => {
  const state=C.create(711), c=state.colonists[0];
  Object.assign(c,{mood:9,distress:15,recreation:10,energy:90,hunger:0});
  const page=await mobile(t,{state,meta:C.emptyMeta()});
  await page.setViewportSize({width:320,height:568});
  const person=page.locator('.person').first();
  await person.locator('[data-need="departure"]').waitFor();
  await person.tap();
  await tap(page,/Может уйти · через 4,5 ч/);
  const panel=page.locator('.pastime-detail');
  assert.match(await panel.innerText(),/выше 12.*тихий отдых/);
  assert.ok(await panel.evaluate(el=>el.clientWidth>=el.scrollWidth));
  await panel.getByRole('button',{name:'Тихий отдых'}).tap();
  assert.equal((await snapshot(page)).state.colonists[0].leisurePlan,'view');
});

test('a phone leisure card shows memories and persists a single planned outing', async t => {
  const state=C.create(711), c=state.colonists[0];
  c.recreation=32;
  c.memory={kind:'talk',tick:0,name:'Марта',mood:7};
  const page=await mobile(t,{state,meta:C.emptyMeta()});
  await page.locator('.person').first().tap();
  await tap(page,/^Досуг 32%/);
  const panel=page.locator('.pastime-detail');
  assert.match(await panel.innerText(),/Марта.*\+7/);
  const explore=panel.getByRole('button',{name:'Разведка'});
  await explore.tap();
  assert.equal(await explore.getAttribute('aria-pressed'),'true');
  await explore.tap();
  assert.equal((await snapshot(page)).state.colonists[0].leisurePlan,undefined);
  await panel.getByRole('button',{name:'Прогулка'}).tap();
  await page.reload();
  assert.equal((await snapshot(page)).state.colonists[0].leisurePlan,'walk');
});

test('a tree and a berry bush offer uprooting alongside normal harvest on the phone', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const tree = C.home - C.W, bush = tree + 1;
  state.tiles[tree] = { type: 'tree', variant: 0 };
  state.tiles[bush] = { type: 'grass', variant: 5 };
  const page = await mobile(t, { state, meta });
  for (const [x, harvest] of [[195, 'Пометить для рубки'], [231, 'Собрать ягоды']]) {
    await page.touchscreen.tap(x, 386);
    await page.getByRole('button', { name: harvest }).waitFor();
    await tap(page, 'Расчистить с корнем');
  }
  await page.reload();
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[tree].order, 'wood');
  assert.equal(saved.tiles[tree].uproot, true);
  assert.equal(saved.tiles[bush].order, 'clearPlants');
});

test('a selected resident can attack visitors or neighbours and control furniture from the context menu', async t => {
  const state = C.create(711, undefined, {scenario:'pioneers',colonyCount:2});
  const [actor, neighbour] = state.colonists, group = state.valley.groups[0], guest = group.members[0];
  const at = C.home - C.W;
  for (let x=-3;x<=3;x++) state.tiles[at+x] = {type:'grass',variant:0};
  actor.pos = actor.from = C.home;
  neighbour.pos = neighbour.from = at-1;
  guest.pos = guest.from = at;
  group.met = true;
  const goat = {id:555, kind:'goat', pos:at+2, from:at+2, origin:at+2};
  state.animals = [goat]; state.piles = []; state.stacks = [];
  state.tiles[at+1].type = 'bed';
  state.pause = true;
  const page = await mobile(t,{state,meta:C.emptyMeta()},true);
  const portrait = page.locator('.person[data-person="0"]');
  await portrait.click();
  assert.equal(await page.getByRole('button',{name:/боевой режим/i}).count(),0);
  const menu = page.getByRole('menu');
  await page.mouse.click(550,337,{button:'right'});
  const attack = menu.getByRole('menuitem',{name:/^Атаковать/});
  assert.match(await attack.innerText(),/отношения −15/);
  assert.equal((await snapshot(page)).state.valley.groups[0].reputation,group.reputation);
  await attack.click();
  const saved = (await snapshot(page)).state;
  assert.equal(saved.colonists[0].task.settler,guest.id);
  assert.equal(saved.valley.groups[0].reputation,group.reputation-15);
  await portrait.click();
  await page.getByRole('button',{name:/Прекратить атаку/}).click();
  assert.equal((await snapshot(page)).state.colonists[0].task,null);
  await page.mouse.click(497,337,{button:'right'});
  assert.match(await attack.innerText(),/Свой поселенец/);
  await page.keyboard.press('Escape');
  await page.mouse.click(603,337,{button:'right'});
  await menu.getByRole('menuitem',{name:'Разобрать'}).waitFor();
  await menu.getByRole('menuitem',{name:'Перенести',exact:true}).waitFor();
  await menu.getByRole('menuitem',{name:/Закрепить место/}).click();
  assert.equal((await snapshot(page)).state.tiles[at+1].bedOwner,actor.id);
  await page.mouse.click(656,337,{button:'right'});
  await menu.getByRole('menuitem',{name:/Охотиться/}).waitFor();
  await menu.getByRole('menuitem',{name:/Осмотреть · Дикая коза/}).waitFor();
  assert.equal((await snapshot(page)).state.colonists[0].task,null);
  await attack.click();
  assert.equal((await snapshot(page)).state.colonists[0].task.animal,goat.id);
});

test('phone long press wakes a sleeper for a marked tree and explains a breakdown',async t=>{
  for (const breakdown of [false,true]) {
    const state=C.create(711,undefined,{scenario:'pioneers',colonyCount:1});
    const [actor]=state.colonists, pos=C.home-5*C.W;
    for(let y=-6;y<=0;y++) for(let x=-3;x<=3;x++) state.tiles[C.home+y*C.W+x]={type:'grass',variant:0};
    state.tiles[pos]={type:'tree',order:'wood',variant:0};
    state.pause=true;
    state.animals=[]; state.stacks=[]; state.piles=[];
    Object.assign(actor,{pos:C.home,from:C.home,work:{wood:0},energy:0,
      task:{job:breakdown?'leisure':'rest',kind:breakdown?'quiet':undefined,pos:C.home,path:[],until:18}});
    const page=await mobile(t,{state,meta:C.emptyMeta()});
    await page.locator('.person[data-person="0"]').tap();
    const menu=page.getByRole('menu',{name:'Действия на карте'});
    const touch=await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:195,y:241}]});
    await menu.waitFor();
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await touch.detach();
    const chop=menu.getByRole('menuitem',{name:'Срубить дерево'});
    if (breakdown) {
      assert.equal(await chop.count(),0);
      assert.ok(await menu.getByRole('menuitem',{name:/Нервный срыв/}).isDisabled());
    } else {
      await chop.tap();
      const task=(await snapshot(page)).state.colonists[0].task;
      assert.equal(task.job,'wood');
      assert.equal(task.manual,true);
    }
  }
});

test('right click and long press offer direct rescue and capture for both types of fallen visitor', async t => {
  const state=C.create(711,undefined,{scenario:'pioneers',colonyCount:2});
  const [actor,patient]=state.colonists, faction=state.valley.groups[0], guest=faction.members[0];
  const prisoner=faction.members.pop(), pos=C.home-5*C.W;
  for(let y=-6;y<=0;y++) for(let x=-3;x<=3;x++) state.tiles[C.home+y*C.W+x]={type:'grass',variant:0};
  actor.pos=actor.from=C.home;
  for (const [c,cell] of [[patient,pos],[guest,pos-1]]) Object.assign(c,{from:cell,pos:cell,hp:18,casualty:{deadline:42}});
  state.valley.prisoners.push({person:prisoner,pos:pos+1,status:'down',until:28,faction:faction.id});
  state.pause=true; state.animals=[]; state.stacks=[]; state.piles=[];
  for (const desktop of [true,false]) {
    const page=await mobile(t,{state,meta:C.emptyMeta()},desktop);
    const menu=page.getByRole('menu',{name:'Действия на карте'});
    const open=async dx=>{
      await page.locator('.person[data-person="0"]').click();
      if (desktop) await page.mouse.click(550+53*dx,126,{button:'right'});
      else {
        const touch=await page.context().newCDPSession(page);
        await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:195+36*dx,y:241}]});
        await menu.waitFor();
        await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await touch.detach();
      }
    };
    await open(0);
    assert.equal(await menu.getByRole('menuitem',{name:/^Захватить/}).count(),0);
    await menu.getByRole('menuitem',{name:/^Перенести ·/}).click();
    assert.equal((await snapshot(page)).state.colonists[0].task.patient,patient.id);
    for (const [dx,person] of [[-1,guest],[1,prisoner]]) {
      await page.evaluate(({state,key})=>localStorage.setItem(key,JSON.stringify({state,meta:Colony.emptyMeta()})),{state,key});
      await page.reload();
      await open(dx);
      await menu.getByRole('menuitem',{name:/^Захватить/}).click();
      const saved=(await snapshot(page)).state;
      assert.equal(saved.colonists[0].task.prisoner,person.id);
      assert.equal(saved.colonists[0].task.job,'capture');
    }
  }
});

test('right click moves a generator and directly assigns a loose stack to the selected hauler',async t=>{
  const state=C.create(711,undefined,{scenario:'pioneers',colonyCount:1});
  const pos=C.home-C.W;
  for(let x=-3;x<=3;x++) state.tiles[pos+x]={type:'grass',variant:0};
  state.tiles[pos].type='generator';
  state.colonists.forEach((c,i)=>c.from=c.pos=C.home+i);
  state.research={completed:['grid'],active:null,progress:{}};
  state.grid={installed:true,charge:6,batches:0,line:null};
  state.pause=true;
  state.animals=[]; state.stacks=[]; state.piles=[{pos:pos+2,key:'stone',amount:3}];
  const page=await mobile(t,{state,meta:C.emptyMeta()},true);
  const menu=page.getByRole('menu');
  await page.mouse.click(550,337,{button:'right'});
  await menu.getByRole('menuitem',{name:'Перенести',exact:true}).click();
  await page.mouse.click(497,337);
  assert.equal((await snapshot(page)).state.reinstalls[pos].target,pos-1);
  await page.locator('.person[data-person="0"]').click();
  await page.mouse.click(656,337,{button:'right'});
  await menu.getByRole('menuitem',{name:/^Перенести ·/}).click();
  const [actor]=(await snapshot(page)).state.colonists;
  assert.equal(actor.task.job,'haul');
  assert.equal(actor.task.key,'stone');
});

test('phone recovery explains both injuries, estimates bed rest and saves light duty', async t=>{
  const state=C.create(711,undefined,{scenario:'pioneers',colonyCount:1});
  const c=state.colonists[0];
  c.injuries={leg:48,hand:32};
  state.pause=true;
  const page=await mobile(t,{state,meta:C.emptyMeta()});
  await tap(page,'Меню');
  await tap(page,/^Раненые и больные/);
  await page.locator('.care-queue button:visible').first().tap();
  const box=page.locator('.injury-card');
  assert.match(await box.innerText(),/Кисть.*Нога/);
  assert.match(await box.innerText(),/без нагрузки 12 ч, в кровати 6 ч, в лазарете 4 ч/);
  await tap(page,/^Лёгкая смена/);
  assert.equal((await snapshot(page)).state.colonists[0].lightDuty,true);
  if (process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber_recovery.png'),scale:'css'
  });
  await page.reload();
  await page.locator('.person').first().tap();
  await tap(page,/^Снять лёгкую смену/);
  assert.equal((await snapshot(page)).state.colonists[0].lightDuty,undefined);
});

test('phone triage prioritizes the nearest deadline and calls a medic for illness', async t=>{
  const state=C.create(711,undefined,{scenario:'pioneers',colonyCount:1});
  const [sick,urgent,medic]=state.colonists;
  Object.assign(sick,{ailment:'fever',sick:61,hp:57});
  Object.assign(urgent,{casualty:{deadline:13},hp:14});
  medic.job='heal';
  state.pause=true;
  state.stock.meds=1;
  const page=await mobile(t,{state,meta:C.emptyMeta()});
  await tap(page,'Меню');
  await tap(page,/^Раненые и больные/);
  const rows=page.locator('.care-queue button:visible');
  assert.match(await rows.first().innerText(),/6,5 ч/);
  assert.match(await rows.nth(1).innerText(),/Лихорадка/);
  if (process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber_triage.png'),scale:'css'
  });
  await rows.nth(1).tap();
  await tap(page,/Позвать медика/);
  const saved=(await snapshot(page)).state;
  assert.equal(saved.colonists[2].task.patient,sick.id);
  assert.equal(saved.colonists[0].task.healer,medic.id);
  assert.equal(saved.stock.meds,1);
});

test('a retreating wolf can be inspected or attacked by right click and long press', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const center = C.campPosition(state), [fighter] = state.colonists, pos = center - 5 * C.W;
  for (let y = 0; y <= 5; y++) state.tiles[center - y * C.W] = { type: 'grass', variant: 0 };
  Object.assign(fighter, { pos: center, from: center });
  const wolf = { id: 501, kind: 'wolf', pos, from: pos, origin: center - 10 * C.W, hp: 1, threat: true, behavior: 'withdrawing' };
  state.animals = [wolf];
  state.threats.active = { kind: 'pack', name: 'Волчья стая', phase: 'retreat', until: 36, count: 1, pos };
  state.pause = true;
  for (const desktop of [true, false]) {
    const page = await mobile(t, { state, meta }, desktop);
    await page.locator(`.person[data-person="${fighter.id}"]`).click();
    if (desktop) await page.mouse.click(550, 126, { button: 'right' });
    else {
      const touch = await page.context().newCDPSession(page);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 241 }] });
      await page.getByRole('menu', { name: 'Действия на карте' }).waitFor({ timeout: 3000 });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    const menu = page.getByRole('menu', { name: 'Действия на карте' });
    assert.equal(await page.locator('#sheet').isVisible(), false);
    assert.ok(await menu.getByRole('menuitem', { name: 'Осмотреть · Волк' }).isVisible());
    assert.ok(await menu.getByRole('menuitem', { name: 'Сведения об угрозе' }).isVisible());
    await menu.getByRole('menuitem', { name: 'Атаковать · Волк' }).click();
    const [saved] = (await snapshot(page)).state.colonists;
    assert.equal(saved.task.job, 'engage');
    assert.equal(saved.task.animal, wolf.id);
  }
});

test('holding a berry bush on the phone opens the same contextual commands', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const pos = C.campPosition(state) + 2;
  state.tiles[pos] = { type: 'grass', variant: 5 };
  state.animals = []; state.piles = []; state.stacks = [];
  const page = await mobile(t, { state, meta });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await page.evaluate(({ W, pos }) => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      render(...args);
      const [canvas, , view] = args, bounds = canvas.getBoundingClientRect();
      const T = ColonyArt.T;
      window.heldCell = { x: bounds.left + view.x + (pos % W + .5) * T * view.scale,
        y: bounds.top + view.y + (Math.floor(pos / W) + .5) * T * view.scale };
    };
  }, { W: C.W, pos });
  await page.clock.runFor(90);
  const point = await page.evaluate(() => window.heldCell);
  const touch = await page.context().newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.clock.runFor(550);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const menu = page.getByRole('menu', { name: 'Действия на карте' });
  await menu.getByRole('menuitem', { name: 'Собрать ягоды' }).tap();
  assert.equal((await snapshot(page)).state.tiles[pos].order, 'forage');
});

test('visitors on a colony floor have read-only cards and never receive player orders', async t => {
  for (const desktop of [false, true]) await t.test(desktop ? 'mouse' : 'touch', async t => {
    const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers', colonyCount: 2 });
    const pos = C.home - C.W, g = state.valley.groups[0], resident = g.members[0];
    Object.assign(g, { met: true, autoColony: false, pos });
    Object.assign(resident, { pos, from: pos, hp: 72, mood: 65, energy: 55, hunger: 14, sick: 8, ailment: 'fever' });
    resident.skills.build = { level: 3, xp: 2 };
    state.tiles[pos] = { type: 'grass', floor: true, floorKind: 'floor', colony: g.id };
    state.animals = []; state.piles = []; state.stacks = [];
    const page = await mobile(t, { state, meta }, desktop);
    const click = () => desktop ? page.mouse.click(550, 337) : page.touchscreen.tap(195, 386);
    await click();
    const sheet = page.locator('#sheet');
    assert.equal(await sheet.getAttribute('data-panel'), 'visitor');
    assert.ok((await page.locator('#sheet-title').innerText()).includes(resident.name));
    assert.ok((await sheet.innerText()).includes(g.name));
    assert.ok((await sheet.innerText()).includes(C.ailments.fever));
    assert.ok((await sheet.innerText()).includes('ур. 3'));
    assert.deepEqual(await sheet.locator('.stat > b').allTextContents(), ['72%', '65%', '55%', '14%']);
    assert.equal(await page.locator('#sheet-body button').count(), 0);
    await page.keyboard.press('KeyR');
    assert.ok(!(await snapshot(page)).state.valley.groups[0].members[0].drafted);
    await click();
    assert.equal(await sheet.getAttribute('data-panel'), 'factions');
    await page.locator('#close').click();
    if (desktop) {
      await page.mouse.click(550, 337, { button: 'right' });
      await page.getByRole('menuitem', { name: 'Карточка · ' + resident.name }).click();
      assert.equal(await sheet.getAttribute('data-panel'), 'visitor');
      await page.locator('#close').click();
    }
    await page.locator('.person[data-person="0"]').click();
    assert.equal(await sheet.getAttribute('data-panel'), 'person');
    await sheet.getByRole('button', { name: 'Назначить работы' }).waitFor();
  });
});

test('wanderers, faction raiders and fallen prisoners can be inspected at their actual cells', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers', colonyCount: 2 });
  const faction = state.valley.groups[0], pos = C.home - C.W;
  const [roamer, prisoner] = faction.members.splice(1);
  const fighter = faction.members[0];
  for (const cell of [pos - 1, pos, pos + 1]) state.tiles[cell] = { type: 'grass', variant: 0 };
  roamer.pos = roamer.from = pos - 1;
  state.valley.wanderers.push({ person: roamer, leftAt: 0, origin: faction.id, feral: true });
  state.valley.prisoners.push({ person: prisoner, pos, faction: faction.id, status: 'down', until: 30 });
  state.animals = [{ id: 501, kind: 'raider', name: fighter.name, appearance: fighter.appearance, hp: 11,
    settler: fighter.id, faction: faction.id, pos: pos + 1, from: pos + 1, origin: pos + 1, threat: true, behavior: 'raiding' }];
  const page = await mobile(t, { state, meta });
  for (const [x, c, label] of [[159, roamer, 'Одичал'], [195, prisoner, 'Ранен'], [231, fighter, 'Налётчик']]) {
    await page.touchscreen.tap(x, 386);
    assert.ok((await page.locator('#sheet-title').innerText()).includes(c.name));
    assert.ok((await page.locator('#sheet-body').innerText()).includes(label));
    if (c === fighter) assert.equal(await page.locator('.stat > b').first().textContent(), '50%');
    await tap(page, 'Закрыть');
  }
});

test('a moving outsider can be inspected at the drawn position until hidden by fog of war', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers', colonyCount: 2 });
  const g = state.valley.groups[0], resident = g.members[0], pos = C.home + 8;
  g.autoColony = false;
  state.animals = [];
  state.visionEnabled = false;
  for (let x = 7; x <= 14; x++) state.tiles[C.home + x] = { type: 'grass', variant: 0 };
  for (const c of state.colonists) {
    c.pos = c.from = C.home - c.id * C.W - 2;
    state.tiles[c.pos] = { type: 'grass', variant: 0 };
    c.drafted = true;
  }
  resident.pos = resident.from = pos;
  assert.ok(C.orderMove(g, resident.id, pos + 6));
  const page = await mobile(t, { state, meta }, true);
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      render(...args);
      const [canvas, s, view, , blend, selected] = args;
      const engine = Colony.forMap(s.mapVersion), c = s.valley.groups[0].members[0];
      const b = canvas.getBoundingClientRect(), [x, y] = engine.settlerPoint(s, c, blend);
      window.outsider = { selected, pos: c.pos, painted: Math.round(y) * engine.W + Math.round(x),
        point: [b.left + view.x + (x + .5) * ColonyArt.T * view.scale, b.top + view.y + (y + .5) * ColonyArt.T * view.scale] };
    };
  });
  await page.locator('#play').click();
  await page.clock.runFor(C.tickDuration(state) + 100);
  const frame = await page.evaluate(() => window.outsider);
  assert.notEqual(frame.pos, frame.painted);
  await page.mouse.click(...frame.point);
  await page.clock.runFor(90);
  assert.equal(await page.locator('#sheet').getAttribute('data-panel'), 'visitor');
  assert.equal(await page.evaluate(() => window.outsider.selected), resident.id);
  await page.keyboard.press('F10');
  assert.equal(await page.locator('#sheet').isVisible(), false);
  await page.clock.runFor(90);
  assert.equal(await page.evaluate(() => window.outsider.selected), null);
});

test('a fourth bed can be planned by touch across storage on a wooden floor', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const anchor = C.home - 2 * C.W + 1;
  for (let i = 0; i <= 3; i++) {
    state.tiles[anchor - i] = { type: i ? 'bed' : 'grass', floor: true, floorKind: 'floor' };
    state.tiles[anchor - i + C.W] = { type: i ? 'furniturePart' : 'grass', floor: true, floorKind: 'floor',
      ...(i ? { partOf: anchor - i } : {}) };
  }
  assert.equal(C.queuePlacement(state, [anchor + C.W], 'stockpile'), 1);
  const page = await mobile(t, { state, meta });
  await tap(page, 'Стройка');
  await tap(page, 'Мебель');
  await tap(page, /^Кровать$/);
  const touch = await page.context().newCDPSession(page);
  const press = x => touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: 350 }] });
  const lift = () => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await press(195);
  assert.match(await page.locator('#draft-total').textContent(), /Часть контура занята/);
  await lift();
  await press(231);
  assert.match(await page.locator('#draft-total').textContent(), /склад −1 кл/);
  await lift();
  const { state: saved } = await snapshot(page);
  assert.equal(saved.tiles[anchor].order, 'bed');
  assert.equal(saved.tiles[anchor + C.W].partOf, anchor);
  assert.ok(saved.tiles[anchor].floor && saved.tiles[anchor + C.W].floor);
  assert.equal(saved.tiles[anchor + C.W].stockpile, undefined);
  assert.equal(C.zoneAt(saved, anchor + C.W), null);
});

test('a furniture move previews the lost stockpile cells and releases the whole destination on confirmation', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const source = C.home - C.W - 2, dest = C.home - C.W + 1;
  state.tiles[source] = { type: 'table' };
  state.tiles[source + C.W] = { type: 'furniturePart', partOf: source };
  const cells = [dest, dest + C.W, dest + 1];
  for (const pos of cells) state.tiles[pos] = { type: 'grass', variant: 0, floor: true };
  assert.equal(C.queuePlacement(state, cells, 'stockpile'), 3);
  const page = await mobile(t, { state, meta }, true);
  await page.mouse.click(444, 337);
  await page.keyboard.press('KeyM');
  await page.mouse.move(603, 337);
  assert.match(await page.locator('#draft-total').textContent(), /склад −2 кл/);
  await page.mouse.click(603, 337);
  assert.equal(await page.locator('#draft-total').isVisible(), false);
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[dest].reinstallFrom, source);
  assert.deepEqual(C.stockpileCells(saved, dest + 1), [dest + 1]);
});

test('a moving settler can be selected at the position drawn between ticks', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const center = C.campPosition(state), [worker, ...others] = state.colonists, stop = center + 4;
  for (let x = 0; x <= 4; x++) state.tiles[center + x] = { type: 'grass', variant: 0 };
  Object.assign(worker, { pos: center, from: center, drafted: true });
  for (const other of others) other.dead = true;
  state.animals = []; state.piles = []; state.stacks = [];
  state.threats.next = state.incidents.next = 10000;
  const page = await mobile(t, { state, meta }, true);
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await page.evaluate(({ id, stop }) => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      render(...args);
      const [canvas, state, view, , blend, selected] = args;
      const bounds = canvas.getBoundingClientRect(), engine = Colony.forMap(state.mapVersion), T = ColonyArt.T;
      const person = state.colonists.find(c => c.id === id), [x, y] = engine.settlerPoint(state, person, blend);
      const point = (col, row) => [bounds.left + view.x + (col + .5) * T * view.scale,
        bounds.top + view.y + (row + .5) * T * view.scale];
      window.movingView = { selected, actual: person.pos, visible: Math.round(y) * engine.W + Math.round(x),
        figure: point(x, y), goal: point(stop % engine.W, Math.floor(stop / engine.W)) };
    };
  }, { id: worker.id, stop });
  await page.locator(`.person[data-person="${worker.id}"]`).click();
  await page.clock.runFor(90);
  const goal = await page.evaluate(() => window.movingView.goal);
  await page.mouse.click(...goal, { button: 'right' });
  await page.keyboard.press('Escape');
  await page.locator('#play').evaluate(button => button.click());
  await page.clock.runFor(C.tickDuration(state) + 120);
  const before = await page.evaluate(() => window.movingView);
  assert.notEqual(before.actual, before.visible);
  assert.equal(before.selected, null);
  await page.mouse.click(...before.figure);
  await page.clock.runFor(90);
  assert.equal(await page.evaluate(() => window.movingView.selected), worker.id);
});

test('a phone player strips a deceased settler, digs a grave and finds it after reload', { timeout: gameWait(35000) }, async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const [person, worker] = state.colonists, key = C.bodyKey(person), pos = C.home - C.W, grave = pos + 1;
  for (let y = -4; y <= 2; y++) for (let x = -4; x <= 4; x++) {
    state.tiles[C.home + y * C.W + x] = { type: 'grass', variant: 0 };
  }
  Object.assign(person, { pos, from: pos, hp: .3, hunger: 80, gear: 'buckler' });
  worker.pos = worker.from = C.home;
  C.setWorkPriority(state, worker.id, 'haul', 1);
  state.stock.food = 75;
  state.speed = 7;
  state.threats.next = state.incidents.next = 10000;
  const page = await mobile(t, { state, meta });
  await tap(page, 'Запустить время');
  await page.locator('#people .dead').first().waitFor();
  await tap(page, 'Пауза');
  await page.touchscreen.tap(195, 386);
  await page.getByRole('heading', { name: person.name + ' · тело' }).waitFor();
  await page.getByText('Снаряжение · Круглый щит', { exact: true }).waitFor();
  await tap(page, /^Раздеть /);
  assert.equal((await snapshot(page)).state.colonists[0].body.order, 'strip');
  await page.reload();
  await page.touchscreen.tap(195, 386);
  await page.getByText(/^Раздеть · /).waitFor();
  await tap(page, 'Запустить время');
  await page.getByText('Одежда снята', { exact: true }).waitFor();
  await tap(page, 'Пауза');
  const stripped = (await snapshot(page)).state;
  assert.ok(stripped.piles.some(pile => pile.key === key));
  const recovered = [...stripped.piles, ...stripped.stacks, ...stripped.colonists.map(c => c.carry)];
  for (const item of ['clothing', 'gear-buckler']) assert.ok(recovered.some(cargo => cargo?.key === item));

  await tap(page, /^Разметить могилу /);
  await page.touchscreen.tap(231, 386);
  assert.equal((await snapshot(page)).state.tiles[grave].order, 'grave');
  await tap(page, 'Готово');
  await page.touchscreen.tap(195, 386);
  await tap(page, /^Похоронить /);
  await tap(page, 'Запустить время');
  await page.getByText('Похоронен', { exact: true }).waitFor({ timeout: gameWait(12000) });
  await tap(page, 'Пауза');
  await page.reload();
  await page.touchscreen.tap(231, 386);
  await page.getByText('Здесь покоится ' + person.name + '.', { exact: true }).waitFor();
  assert.equal(C.bodyLocation((await snapshot(page)).state, key), null);
});

test('touch drag and pinch move the map without opening a tile sheet', async t => {
  const page = await mobile(t);
  const canvas = page.locator('#world');
  const rect = await canvas.boundingBox();
  const x = Math.round(rect.x + rect.width / 2);
  const y = Math.round(rect.y + rect.height / 2);
  const client = await page.context().newCDPSession(page);
  const dispatch = (type, touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      window.touchCamera = [view.x, view.y, view.scale];
      render(canvas, state, view, ...args);
    };
  });
  const sampleCamera = () => page.evaluate(() => window.touchCamera);
  await page.waitForFunction(() => window.touchCamera);
  const original = await sampleCamera();
  await dispatch('touchStart', [{ x: x - 24, y, id: 1 }, { x: x + 24, y, id: 2 }]);
  await dispatch('touchMove', [{ x: x - 67, y, id: 1 }, { x: x + 67, y, id: 2 }]);
  await dispatch('touchEnd', []);
  await page.waitForFunction(scale => window.touchCamera[2] > scale, original[2]);
  const zoomed = await sampleCamera();
  await dispatch('touchStart', [{ x, y, id: 1 }]);
  await dispatch('touchMove', [{ x: x + 60, y: y + 26, id: 1 }]);
  await dispatch('touchEnd', []);
  await page.waitForFunction(([x, y]) => window.touchCamera[0] !== x || window.touchCamera[1] !== y, zoomed);
  assert.equal((await sampleCamera())[2], zoomed[2]);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await tap(page, 'Центрировать карту');
  await page.waitForFunction(original => window.touchCamera.every((value, i) => value === original[i]), original);
});

test('the first camp tools let a touch player enclose a room, sow fields and designate storage', async t => {
  const page = await mobile(t);
  const client = await page.context().newCDPSession(page);
  const drag = async (start, end) => {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await page.locator('#arrival').tap();
  await page.getByRole('heading', { name: 'Первый лагерь' }).waitFor();
  await page.getByText('0 из 4 клеток под посевы').waitFor();
  await tap(page, 'Стены');
  assert.equal(await page.getByRole('button', { name: 'Контур стен' }).getAttribute('aria-pressed'), 'true');
  await drag({ x: 159, y: 277 }, { x: 304, y: 386 });
  await tap(page, 'Готово');
  await page.locator('#arrival').tap();
  await tap(page, 'Дверь');
  await page.touchscreen.tap(195, 386);
  await tap(page, 'Готово');
  await page.locator('#arrival').tap();
  await tap(page, 'Спальные места');
  for (const x of [195, 231, 268]) await page.touchscreen.tap(x, 313);
  await tap(page, 'Готово');
  await page.locator('#arrival').tap();
  await tap(page, /^Разметить посевы/);
  await drag({ x: 159, y: 459 }, { x: 195, y: 495 });
  await tap(page, 'Готово');
  await page.locator('#arrival').tap();
  await tap(page, /^Складская зона/);
  await drag({ x: 231, y: 459 }, { x: 304, y: 459 });
  await tap(page, 'Готово');
  const { state } = await snapshot(page);
  assert.equal(state.scenario, 'pioneers');
  assert.equal(state.tiles.filter(tile => tile.order === 'wall').length, 13);
  assert.equal(state.tiles[C.home - C.W].order, 'door');
  assert.equal(state.tiles.filter(tile => tile.type === 'sleepSpot' || C.blueprint(tile) === 'sleepSpot').length, 3);
  assert.equal(state.tiles.filter(tile => C.blueprint(tile) === 'field').length, 4);
  assert.equal(state.tiles.filter(tile => tile.stockpile).length, 3);
  assert.equal(state.tiles[C.home].type, 'grass');
  assert.deepEqual(state.stacks.map(stack => stack.key), ['wood', 'food', 'meds']);
  assert.equal(state.stock.wood, 32);
  await page.locator('#arrival').tap();
  await page.locator('#sheet-body').getByRole('button', { name: /^Запустить время/ }).tap();
  await page.getByRole('button', { name: 'Пауза', exact: true }).waitFor();
  assert.equal(await page.locator('#sheet').isVisible(), false);
});

test('a phone player can hold a door open, reload and restore automatic closing', async t => {
  const state = C.create(711), door = C.home - C.W;
  state.tiles[door].type = 'door';
  state.animals = [];
  for (const person of state.colonists) person.drafted = true;
  const person = state.colonists[0];
  person.pos = person.from = C.home;
  assert.ok(C.orderMove(state, person.id, door - C.W));
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  const hold = page.getByRole('button', { name: /^Держать открытой/ });
  const selectDoor = () => page.touchscreen.tap(195, 386);

  await selectDoor();
  await page.getByText('Закрыта · открывается при проходе').waitFor();
  await hold.tap();
  assert.equal(await hold.getAttribute('aria-pressed'), 'true');
  await page.getByText('Закрыта · останется открытой после прохода').waitFor();
  await page.reload();
  await selectDoor();
  assert.equal(await hold.getAttribute('aria-pressed'), 'true');
  await tap(page, 'Запустить время');
  await page.getByText('Открыта · удерживается').waitFor();
  await hold.tap();
  assert.equal(await hold.getAttribute('aria-pressed'), 'false');
  await page.getByText('Закрыта · открывается при проходе').waitFor();
  assert.equal((await snapshot(page)).state.tiles[door].doorHold, undefined);
});

test('full-screen map keeps the roster, objective and hidden HUD accessible', async t => {
  const page = await mobile(t);
  const canvas = page.locator('#world');
  const bounds = await canvas.boundingBox();
  assert.equal(await page.locator('#notice').isVisible(), false);

  await tap(page, /^Лагерь$/);
  await page.getByRole('heading', { name: 'Лагерь' }).waitFor();
  assert.equal(await page.locator('.crew-list button').count(), 3);
  assert.match(await page.locator('#sheet-body').innerText(), /0 мест для сна/);
  await page.locator('dialog').getByRole('button', { name: /^Ива/ }).tap();
  await page.getByRole('heading', { name: 'Ива · Лесоруб' }).waitFor();
  await tap(page, 'Закрыть');

  await tap(page, 'Время и цель экспедиции');
  await page.getByRole('heading', { name: 'Экспедиция' }).waitFor();
  assert.match(await page.locator('#sheet-body').innerText(), /Путь к эвакуации/);
  await tap(page, 'Закрыть');

  await tap(page, 'Скрыть интерфейс');
  assert.equal(await page.locator('.hud-top').isVisible(), false);
  assert.equal(await page.locator('.dock').isVisible(), false);
  assert.deepEqual(await canvas.boundingBox(), bounds);
  await tap(page, 'Показать интерфейс');
  assert.ok(await page.locator('.dock').isVisible());
  assert.equal(await page.locator('#immersive').getAttribute('aria-pressed'), 'false');
});

test('a phone player can set rules for one stockpile without changing the adjoining zone', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const zone = C.home - C.W;
  assert.equal(C.queuePlacement(state, [zone, zone + 1], 'stockpile'), 2);
  assert.equal(C.queuePlacement(state, [zone + 2], 'stockpile'), 1);
  const page = await mobile(t, { state, meta });
  await page.touchscreen.tap(195, 386);
  await page.getByRole('heading', { name: 'Складская зона' }).waitFor();
  await tap(page, 'Еда и блюда');
  await tap(page, 'Сначала сюда');
  const priority = page.getByRole('button', { name: 'Сначала сюда' });
  assert.equal(await priority.getAttribute('aria-pressed'), 'true');
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[zone + 1].stockpileFilter, 'food');
  assert.equal(saved.tiles[zone + 1].stockpilePriority, true);
  assert.equal(saved.tiles[zone + 2].stockpileFilter, undefined);
  await page.reload();
  await page.touchscreen.tap(231, 386);
  assert.equal(await page.getByRole('button', { name: 'Еда и блюда' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await priority.getAttribute('aria-pressed'), 'true');
  await tap(page, 'Закрыть');
  await page.touchscreen.tap(268, 386);
  assert.equal(await page.getByRole('button', { name: 'Любые припасы' }).getAttribute('aria-pressed'), 'true');
});

test('room inspector on a phone previews a cleanup, saves its priority and explains both mood memories', async t => {
  const state = C.create(711), entry = C.home - 2*C.W;
  state.animals = []; state.piles = []; state.stacks = [];
  for (let y=-5;y<=-1;y++) for (let x=-3;x<=3;x++) {
    const wall = y === -5 || y === -1 || Math.abs(x) === 3;
    state.tiles[C.home+x+y*C.W] = {type:wall ? x === 0 && y === -1 ? 'door' : 'wall' : 'grass',floor:!wall,variant:0};
  }
  state.tiles[entry-2*C.W-1].type = 'bed';
  state.tiles[entry-2*C.W+1].type = 'table';
  state.grime = { [entry]:{kind:'mud',amount:2,owner:-1}, [entry+1]:{kind:'food',amount:1,owner:-1} };
  state.colonists[0].roomThoughts = {
    sleep:{label:'Уютно',mood:3,until:state.tick+32},
    meal:{label:'Неуютно',mood:-2,until:state.tick+13}
  };
  const page = await mobile(t,{state,meta:C.emptyMeta()});
  await tap(page,'Показать красоту');
  await page.touchscreen.tap(195,350);
  const caption = page.locator('#beauty-room');
  await caption.waitFor();
  assert.match(await caption.innerText(),/Спальня · Столовая.*Чистота 64%/);
  await page.touchscreen.tap(195,350);
  const room = page.locator('.room-report');
  await room.waitFor();
  assert.match(await room.innerText(),/Уборка повысит уют с \d+ до \d+/);
  assert.match(await room.innerText(),/Следы грязи · -6/);
  assert.ok(await room.evaluate(e => e.scrollWidth <= e.clientWidth+1));
  await tap(page,/Убрать комнату в первую очередь/);
  assert.equal((await snapshot(page)).state.grime[entry+1].urgent,true);
  await page.reload();
  await page.touchscreen.tap(195,350);
  await tap(page,/Снять приоритет уборки/);
  assert.equal((await snapshot(page)).state.grime[entry].urgent,false);
  await page.keyboard.press('Escape');
  await page.locator('.person').first().tap();
  await tap(page,/^Досуг/);
  const detail = await page.locator('.pastime-detail').innerText();
  assert.match(detail,/Сон · Уютно · \+0,13.*16 ч/);
  assert.match(detail,/Обед · Неуютно · -0,17.*6,5 ч/);
});

test('phone controls the fire and exterior vent before electricity and keeps them after reload', async t => {
  const state = C.create(711, undefined, { scenario:'pioneers', colonyCount:1 });
  const pos = C.home - C.W, door = pos + 2*C.W;
  state.animals = []; state.piles = []; state.stacks = [];
  state.tick = 18; state.weather = 'cold'; state.pause = true;
  for (let y=-2; y<=2; y++) for (let x=-2; x<=2; x++) {
    const type = y===2 && !x ? 'door' : Math.abs(x) === 2 || Math.abs(y) === 2 ? 'wall' : 'grass';
    state.tiles[pos+x+y*C.W] = {type,variant:0};
  }
  Object.assign(state.tiles[pos],{type:'hearth',burning:true,fuel:8});
  Object.assign(state.tiles[pos+1],{type:'stove',fuel:0});
  state.colonists.forEach((c,i) => c.from = c.pos = pos + 3*C.W + i);
  const page = await mobile(t, {state,meta:C.emptyMeta()});
  const selected = page.locator('.climate-modes [aria-pressed=true]');
  await page.touchscreen.tap(195,386);
  assert.equal(await selected.innerText(),'Слабый');
  await tap(page,'Сильный');
  assert.equal((await snapshot(page)).state.tiles[pos].fireMode,'high');
  assert.match(await page.locator('.manual-climate small').innerText(),/Осталось 2 ч/);
  if (process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber_hearth.png'), scale:'css'
  });
  await page.keyboard.press('Escape');
  await page.touchscreen.tap(195,458);
  await tap(page,'На ночь');
  assert.equal((await snapshot(page)).state.tiles[door].ventMode,'night');
  assert.ok(await page.locator('.climate-modes button').evaluateAll(buttons =>
    buttons.length === 3 && buttons.every(b => b.offsetHeight >= 44 && b.scrollWidth <= b.clientWidth)));
  await page.reload();
  await page.touchscreen.tap(195,458);
  assert.equal(await selected.innerText(),'На ночь');
  await page.keyboard.press('Escape');
  await page.touchscreen.tap(195,386);
  assert.equal(await selected.innerText(),'Сильный');
  await tap(page,'Погасить');
  assert.equal((await snapshot(page)).state.tiles[pos].burning,false);
});

test('phone temperature layer reads the room and opens a persistent thermostat on the second tap', async t => {
  const state = C.create(711, undefined, { scenario:'pioneers', colonyCount:1 });
  const pos = C.home - C.W;
  state.animals = []; state.piles = []; state.stacks = [];
  state.research = { completed:['grid'], active:null, progress:{} };
  state.tick = 18; state.weather = 'heat'; state.pause = true;
  for (let y=-2; y<=2; y++) for (let x=-2; x<=2; x++) {
    const type = y===2 && !x ? 'door' : Math.abs(x) === 2 || Math.abs(y) === 2 ? 'wall' : 'grass';
    state.tiles[pos+x+y*C.W] = {type,variant:0};
  }
  Object.assign(state.tiles[pos], {type:'cooler', air:22});
  state.colonists.forEach((c,i) => c.from = c.pos = pos + 3*C.W + i);
  const page = await mobile(t, {state,meta:C.emptyMeta()});
  assert.equal(await page.locator('#outdoor-value').innerText(), '40°');
  await tap(page,'Показать крыши');
  await tap(page,'Показать температуру');
  assert.equal(await page.locator('#show-roofs').getAttribute('aria-pressed'),'false');
  await page.touchscreen.tap(195,386);
  await page.locator('#temperature-panel').waitFor();
  assert.match(await page.locator('#air-reading').innerText(), /22 °C/);
  assert.match(await page.locator('#air-effect').innerText(), /Закрытая комната/);
  assert.equal(await page.locator('#sheet').isVisible(),false);
  await page.touchscreen.tap(195,386);
  await page.locator('.thermostat').waitFor();
  await tap(page,'Снизить температуру');
  await tap(page,'Выключить');
  assert.deepEqual((await snapshot(page)).state.tiles[pos].thermostat, {target:23,enabled:false});
  await page.reload();
  await page.touchscreen.tap(195,386);
  assert.equal(await page.locator('.thermostat strong').innerText(), '23 °C');
  await tap(page,'Включить');
  await tap(page,'Повысить температуру');
  assert.deepEqual((await snapshot(page)).state.tiles[pos].thermostat, {target:24,enabled:true});
  await page.keyboard.press('Escape');
  await page.keyboard.press('u');
  await page.locator('#temperature-panel').waitFor();
  await tap(page,'Показать красоту');
  await page.locator('#temperature-panel').waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  await tap(page,'Время и цель экспедиции');
  assert.match(await page.locator('.forecast-day').first().innerText(),/Зной\s+26…40°/);
});

test('beauty mode shows local scores, pins touch targets, and keeps normal inspection on a second tap', async t => {
  const state = C.create(711, C.emptyMeta(), { scenario:'pioneers' });
  const center = C.home - C.W;
  for (let y=-3; y<=3; y++) for (let x=-3; x<=3; x++) state.tiles[center+y*C.W+x] = { type:'grass', variant:0 };
  state.animals = []; state.piles = []; state.stacks = [];
  state.tiles[center].floor = true;
  state.tiles[center+1] = {type:'lamp'};
  state.tiles[center-1] = {type:'boulder'};
  state.piles.push({key:'stone',amount:3,pos:center-C.W});
  const page = await mobile(t, {state, meta:C.emptyMeta()});
  const button = page.locator('#show-beauty'), legend = page.locator('#beauty-panel');
  assert.equal(await button.getAttribute('aria-pressed'),'false');
  await tap(page,'Показать красоту');
  await page.touchscreen.tap(195,386);
  await legend.waitFor();
  await page.waitForFunction(() => document.getElementById('beauty-score').textContent === '+2');
  assert.equal(await button.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#beauty-rank').innerText(),'Приятно');
  assert.match(await page.locator('#beauty-effect').innerText(),/\+0,06/);
  assert.equal(await page.locator('#sheet').isVisible(),false);
  assert.equal(await page.locator('#show-roofs').getAttribute('aria-pressed'),'false');
  assert.equal(await page.locator('#show-stockpiles').getAttribute('aria-pressed'),'false');
  await page.touchscreen.tap(195,386);
  await page.locator('.object-beauty').waitFor();
  assert.match(await page.locator('.object-beauty').textContent(),/Вокруг \+2.*Приятно/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('f');
  await legend.waitFor({state:'hidden'});
  assert.equal(await button.getAttribute('aria-pressed'),'false');
});

test('beauty hotkey follows the mouse and skips cells hidden by fog even at the edge of vision', async t => {
  const state = C.create(711, C.emptyMeta(), {scenario:'pioneers'});
  state.visionEnabled = true;
  state.animals = [];
  state.colonists.length = 1;
  state.colonists[0].pos = state.colonists[0].from = C.home;
  for (let x=-2; x<=10; x++) for (let y=-2; y<=2; y++) state.tiles[C.home+x+y*C.W] = {type:'grass',variant:0};
  state.tiles[C.home+9] = {type:'lamp'};
  const page = await mobile(t, {state,meta:C.emptyMeta()}, true);
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      const [canvas,,view] = args;
      const C = Colony.forMap(1), step = ColonyArt.T*view.scale;
      window.testSpot = { x:view.x + (C.home%C.W+.5)*step, y:view.y+(Math.floor(C.home/C.W)+.5)*step, step };
      render(...args);
      const ratio = canvas.width/view.width;
      const data = canvas.getContext('2d').getImageData((window.testSpot.x+step*4)*ratio,window.testSpot.y*ratio,1,1);
      window.beautyPixel = String(data.data);
    };
  });
  await page.waitForFunction(() => window.testSpot);
  const {x,y,step} = await page.evaluate(() => window.testSpot);
  const original = await page.evaluate(() => window.beautyPixel);
  await page.keyboard.press('f');
  await page.mouse.move(x+8*step,y);
  await page.waitForFunction(() => document.querySelector('#beauty-effect').textContent.includes('Неполный обзор'));
  assert.equal(await page.locator('#beauty-score').innerText(),'0');
  assert.notEqual(await page.evaluate(() => window.beautyPixel),original);
  await page.mouse.move(x+9*step,y);
  await page.waitForFunction(() => document.querySelector('#beauty-rank').textContent === 'Нет обзора');
  await page.keyboard.press('F10');
  await page.waitForFunction(() => document.querySelector('#beauty-score').textContent === '+4');
  await page.keyboard.press('u');
  await page.waitForFunction(() => document.querySelector('#air-reading').textContent.includes('°C'));
  await page.keyboard.press('F10');
  await page.waitForFunction(() => document.querySelector('#air-reading').textContent === 'Нет обзора');
  await page.keyboard.press('Escape');
  await page.locator('#temperature-panel').waitFor({state:'hidden'});
  await page.locator('#beauty-panel').waitFor({state:'hidden'});
});

test('the stockpile overlay toggles by touch and keyboard independently of roofs', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const pos = C.campPosition(state) - 2;
  state.tiles[pos] = { type: 'grass', biome: 'meadow', variant: 0 };
  assert.ok(C.setOrder(state, pos, 'stockpile'));
  const page = await mobile(t, { state, meta, settings: { lighting: false } });
  await page.evaluate(({ pos, W }) => {
    const render = ColonyArt.render, T = ColonyArt.T;
    ColonyArt.render = (...args) => {
      render(...args);
      const [canvas, , view] = args;
      const density = canvas.width / view.width;
      const x = Math.round(density * (Math.round(view.x) + (pos % W * T + 4) * view.scale));
      const y = Math.round(density * (Math.round(view.y) + (Math.floor(pos / W) * T + 4) * view.scale));
      window.stockpileSample = Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data).join(',');
    };
  }, { pos, W: C.W });
  await page.waitForFunction(() => window.stockpileSample);
  const hidden = await page.evaluate(() => window.stockpileSample);

  await tap(page, 'Показать складские зоны');
  await page.waitForFunction(hidden => window.stockpileSample !== hidden, hidden);
  assert.equal(await page.locator('#show-stockpiles').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#show-roofs').getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('z');
  await page.waitForFunction(hidden => window.stockpileSample === hidden, hidden);
  assert.equal(await page.locator('#show-stockpiles').getAttribute('aria-pressed'), 'false');
  assert.equal((await snapshot(page)).state.tiles[pos].stockpile, true);
});

test('dragging the stockpile tool from an existing cell extends that stockpile in either direction', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const root = C.home - C.W, adjacent = root + 2;
  for (let x = -2; x <= 2; x++) state.tiles[root + x] = { type: 'grass', variant: 0, floor: true, floorKind: 'floor' };
  assert.ok(C.setOrder(state, root, 'stockpile'));
  assert.ok(C.setStockpileRules(state, root, 'materials', true));
  assert.ok(C.renameStockpile(state, root, 'Бревна'));
  assert.ok(C.setOrder(state, adjacent, 'stockpile'));
  state.pause = true;
  const page = await mobile(t, { state, meta });
  await tap(page, 'Стройка');
  await page.locator('#build-categories').getByRole('button', { name: 'Зоны', exact: true }).tap();
  await tap(page, /^Складская зона$/);
  const touch = await page.context().newCDPSession(page);
  for (const x of [159, 268]) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 386 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 386 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  await page.touchscreen.tap(123, 386);
  await tap(page, 'Готово');
  const saved = (await snapshot(page)).state;
  for (const pos of [root - 1, root + 1]) {
    assert.equal(saved.tiles[pos].stockpileId, state.tiles[root].stockpileId);
    assert.equal(saved.tiles[pos].stockpileFilter, 'materials');
    assert.equal(saved.tiles[pos].stockpilePriority, true);
  }
  assert.equal(saved.tiles[adjacent].stockpileId, state.tiles[adjacent].stockpileId);
  assert.ok(saved.tiles[root - 2].stockpile);
  assert.notEqual(saved.tiles[root - 2].stockpileId, state.tiles[root].stockpileId);
  await page.reload();
  await page.touchscreen.tap(159, 386);
  await page.getByRole('heading', { name: 'Бревна' }).waitFor();
  const expand = page.getByRole('button', { name: 'Расширить зону' });
  assert.ok(await expand.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
  }));
});

test('the stockpile context menu expands into a gap on a wooden floor without replacing another stockpile', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const root = C.home - C.W;
  for (const pos of [root, root + 1, root + 2]) state.tiles[pos] = { type: 'grass', variant: 0, floor: true, floorKind: 'floor' };
  state.tiles[root - 1] = { type: 'bed', floor: true };
  state.tiles[root - 1 + C.W] = { type: 'furniturePart', partOf: root - 1, floor: true };
  assert.ok(C.setOrder(state, root, 'stockpile'));
  assert.ok(C.setOrder(state, root + 2, 'stockpile'));
  state.pause = true;
  const page = await mobile(t, { state, meta }, true);
  await page.mouse.click(550, 337, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Расширить склад' }).click();
  await page.mouse.move(497, 337);
  assert.equal(await page.locator('#draft-total').textContent(), 'Клетка занята · Кровать');
  await page.mouse.click(656, 337);
  await page.locator('#map-tip').getByText('Эта клетка относится к другому складу').waitFor();
  await page.mouse.click(603, 337);
  await page.getByText('Склад расширен · +1 клетка').waitFor();
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[root + 1].stockpileId, state.tiles[root].stockpileId);
  assert.equal(saved.tiles[root + 2].stockpileId, state.tiles[root + 2].stockpileId);
});

test('touch expansion, trimming and deletion edit only the selected stockpile', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const root = C.home - C.W, adjacent = root + 3;
  assert.equal(C.queuePlacement(state, [root], 'stockpile'), 1);
  assert.equal(C.queuePlacement(state, [adjacent], 'stockpile'), 1);
  assert.ok(C.setStockpileRules(state, root, 'materials', true));
  const page = await mobile(t, { state, meta });
  const client = await page.context().newCDPSession(page);
  const drag = async (from, to) => {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await page.touchscreen.tap(195, 386);
  await tap(page, 'Расширить зону');
  await drag({ x: 195, y: 386 }, { x: 268, y: 386 });
  await tap(page, 'Готово');
  let saved = (await snapshot(page)).state;
  assert.deepEqual(C.stockpileCells(saved, root), [root, root + 1, root + 2]);
  assert.equal(saved.tiles[root + 2].stockpileFilter, 'materials');
  assert.equal(saved.tiles[root + 2].stockpilePriority, true);
  await page.touchscreen.tap(268, 386);
  await tap(page, 'Сократить зону');
  await drag({ x: 231, y: 386 }, { x: 304, y: 386 });
  await tap(page, 'Готово');
  saved = (await snapshot(page)).state;
  assert.deepEqual(C.stockpileCells(saved, root), [root]);
  assert.equal(saved.tiles[adjacent].stockpile, true);
  await page.touchscreen.tap(195, 386);
  await tap(page, 'Удалить зону');
  assert.equal((await snapshot(page)).state.tiles[root].stockpile, true);
  await tap(page, 'Да, удалить');
  saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[root].stockpile, undefined);
  assert.equal(saved.tiles[adjacent].stockpile, true);
});

test('a planned growing zone can be expanded and removed by touch before sowing', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const root = C.home + C.W - 1, wing = root + C.W;
  assert.equal(C.queuePlacement(state, [root], 'field'), 1);
  const page = await mobile(t, { state, meta });
  await page.touchscreen.tap(159, 459);
  await page.getByRole('heading', { name: 'Посевная зона' }).waitFor();
  await tap(page, 'Расширить зону');
  await page.touchscreen.tap(159, 495);
  await tap(page, 'Готово');
  let saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[wing].order, 'field');
  assert.equal(saved.tiles[wing].fieldZoneId, saved.tiles[root].fieldZoneId);
  await page.reload();
  await page.touchscreen.tap(159, 495);
  await tap(page, 'Удалить зону');
  await tap(page, 'Да, удалить');
  saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[root].order, undefined);
  assert.equal(saved.tiles[wing].order, undefined);
});

test('building can be queued from a selected tile without a second map tap', async t => {
  const page = await mobile(t);
  const map = await page.locator('#world').boundingBox();
  await page.touchscreen.tap(map.width / 2, map.height / 2 - 28);
  await page.getByRole('heading', { name: 'Поляна' }).waitFor();
  await tap(page, 'Выбрать постройку');
  await tap(page, /^Грядка/);
  await page.getByText('Грядка в очереди на постройку').waitFor();
  assert.equal((await snapshot(page)).state.tiles[C.home - C.W].order, 'plot');
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('loss screen, meta unlock and a new expedition with different supplies', async t => {
  const meta = C.emptyMeta();
  const state = C.create(711, meta);
  state.tick = C.DAY * 7;
  C.finish(state, meta);
  const page = await mobile(t, { state, meta });
  await page.getByRole('heading', { name: 'Экспедиция завершена' }).waitFor();
  await page.locator('dialog').getByRole('button', { name: /^Наследие/ }).tap();
  await tap(page, /^Брошенный обоз/);
  assert.ok((await snapshot(page)).meta.unlocked.includes('wagon'));
  await tap(page, 'Подготовить экспедицию');
  await tap(page, /^Брошенный обоз/);
  await tap(page, 'Разжечь огонь');
  const next = (await snapshot(page)).state;
  assert.notEqual(next.seed, state.seed);
  assert.deepEqual(next.stock,
    { wood: 28, food: 10, meds: 4, stone: 0, copperOre: 0, ironOre: 0, copper: 0, iron: 0, blocks: 0 });
  assert.equal(await page.locator('#day').innerText(), 'День 1');
});

test('after the final death the player can review causes, inspect the frozen map and reopen the summary', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const [legacy, hungry, sick] = state.colonists;
  Object.assign(legacy, { dead: true, hp: 0 });
  Object.assign(hungry, { hp: 1, hunger: 80 });
  Object.assign(sick, { hp: .2, sick: 8, ailment: 'fever' });
  state.tick = C.DAY * 12 + 12;
  state.speed = 7;
  state.animals = [];
  state.stock.food = 0;
  state.piles = [];
  state.stacks = [];
  state.log.unshift({ tick: state.tick - 4, text: legacy.name + ' погибает.', kind: 'bad', scope: 'people' });
  state.tiles[C.home - C.W] = { type: 'wall', variant: 0 };
  const page = await mobile(t, { state, meta });
  const sheet = page.locator('#sheet');
  await tap(page, 'Запустить время');
  await sheet.getByRole('heading', { name: 'Экспедиция завершена' }).waitFor();
  assert.equal(await sheet.evaluate(dialog => dialog.matches(':modal')), false);
  await sheet.getByRole('button', { name: /Ива.*День 13, 10:00.*Причина не записана/ }).waitFor();
  await sheet.getByRole('button', { name: /Тихон.*День 13, 12:30.*Голод/ }).waitFor();
  await sheet.getByRole('button', { name: /Марта.*Лихорадка/ }).waitFor();
  await tap(page, 'Осмотреть карту');
  await page.touchscreen.tap(195, 386);
  await sheet.getByRole('heading', { name: 'Деревянная стена' }).waitFor();
  await tap(page, 'Закрыть');
  await page.keyboard.press('F9');
  await sheet.getByRole('heading', { name: 'Летопись' }).waitFor();
  await sheet.getByText('Тихон погибает. Голод.', { exact: true }).waitFor();
  await tap(page, 'Закрыть');
  await tap(page, 'Итоги');
  await sheet.getByRole('button', { name: /Марта.*Лихорадка/ }).tap();
  await sheet.getByRole('heading', { name: 'Марта · тело' }).waitFor();
  await sheet.getByText(/Лихорадка/).waitFor();
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tick, state.tick + 1);
  assert.equal(saved.pause, true);
  assert.equal(saved.result.ending, 'lost');
});

test('menu restart configures bot and open slots and keeps unlocks and settings', async t => {
  const meta = C.emptyMeta();
  meta.embers = 7;
  meta.unlocked.push('medic');
  const state = C.create(1234, meta, { scenario: 'pioneers', profession: 'medic', kit: 'builder' });
  state.tick = C.DAY * 3;
  state.stock.wood = 3;
  const settings = { sound: false, music: true, graphics: 'ink', lighting: false };
  const page = await mobile(t, { state, meta, settings });
  await tap(page, 'Меню');
  await tap(page, /^Перезапустить забег/);
  await page.getByRole('heading', { name: 'Перезапустить забег?' }).waitFor();
  const secondSlot = page.getByRole('combobox', { name: 'Место 2', exact: true });
  assert.equal(await secondSlot.inputValue(), 'bot');
  await secondSlot.selectOption('open');
  await tap(page, 'Отмена');
  assert.equal((await snapshot(page)).state.tick, state.tick);
  await tap(page, /^Перезапустить забег/);
  assert.equal(await secondSlot.inputValue(), 'bot');
  for (const seat of [2, 4, 6]) await page.getByRole('combobox', { name: 'Место ' + seat, exact: true }).selectOption('open');
  await tap(page, 'Начать заново');
  const saved = await snapshot(page);
  assert.equal(saved.state.tick, 0);
  assert.notEqual(saved.state.seed, state.seed);
  assert.equal(saved.state.mapVersion, 3);
  assert.equal(saved.state.tiles.length, 62500);
  assert.equal(saved.state.profession, 'medic');
  assert.equal(saved.state.kit, 'builder');
  assert.equal(saved.state.colonyCount, 3);
  assert.deepEqual(saved.state.colonySlots, ['open', 'bot', 'open', 'bot', 'open']);
  assert.deepEqual(saved.state.valley.groups.map(group => group.id), [1, 3]);
  assert.equal(saved.state.stock.wood, C.pioneerKits.builder.stock.wood);
  assert.deepEqual(saved.meta, meta);
  assert.deepEqual(saved.settings, settings);
  await page.reload();
  await page.getByRole('button', { name: 'Запустить время' }).waitFor();
  assert.equal(await page.locator('#day').textContent(), 'День 1');
  assert.equal((await snapshot(page)).state.seed, saved.state.seed);
  await tap(page, 'Меню');
  await tap(page, /^Перезапустить забег/);
  assert.equal(await secondSlot.inputValue(), 'open');
});

test('desktop Build Copy preserves shape, lets the player rotate, and queues copies without charging early', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const source = C.home - C.W, first = source - 1, second = source + 1, wall = source - C.W;
  state.tiles[source] = { type: 'table', rotation: 1, variant: 0 };
  state.tiles[wall] = { type: 'grass', order: 'stoneWall', buildWork: 2, delivered: 3, variant: 0 };
  const page = await mobile(t, { state, meta }, true);
  const press = key => page.keyboard.press(key);
  await press('Tab');
  assert.ok(await page.locator('#build-palette').isVisible());
  await press('Tab');
  assert.equal(await page.locator('#build-palette').isVisible(), false);
  await page.mouse.click(550, 337);
  await page.getByRole('button', { name: /^Построить копию/ }).waitFor();
  await press('KeyB');
  await page.getByText(/Обеденный стол · 2 × 1 · 90° · копия/).waitFor();
  await page.mouse.move(497, 337);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(500, 337);
  await page.mouse.up({ button: 'middle' });
  await page.getByText(/Обеденный стол · 2 × 1 · 90° · копия/).waitFor();
  assert.equal((await snapshot(page)).state.tiles[first].order, undefined);
  await press('Home');
  await page.mouse.click(497, 337);
  await press('KeyE');
  await page.getByText(/Обеденный стол · 1 × 2 · 180° · копия/).waitFor();
  await page.mouse.click(603, 337, { button: 'middle' });
  await page.getByText(/Обеденный стол · 2 × 1 · 270° · копия/).waitFor();
  await page.mouse.click(603, 337);
  await page.mouse.click(603, 337, { button: 'right' });

  await page.mouse.click(550, 284);
  await page.getByRole('button', { name: /^Построить копию.*Каменная стена/ }).click();
  await page.mouse.click(603, 284);
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[first].order, 'table');
  assert.equal(saved.tiles[first].orderRotation, 1);
  assert.equal(saved.tiles[second].orderRotation, 3);
  assert.equal(saved.tiles[wall + 1].order, 'stoneWall');
  assert.equal(saved.tiles[wall + 1].delivered, undefined);
  assert.equal(saved.tiles[wall + 1].buildWork, undefined);
  assert.equal(saved.stock.wood, state.stock.wood);
});

test('desktop camera and selected settlers accept mouse and keyboard commands without a mode switch', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const person = state.colonists[0];
  person.pos = person.from = C.home;
  const page = await mobile(t, { state, meta }, true);
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      window.camera = { x: view.x, scale: view.scale };
      render(canvas, state, view, ...args);
    };
    document.addEventListener('mousedown', event => {
      if (event.button === 1) window.middleDefaultPrevented = event.defaultPrevented;
    });
  });
  const press = key => page.keyboard.press(key);
  await page.waitForFunction(() => window.camera?.scale > 0);
  const original = await page.evaluate(() => window.camera);
  await page.mouse.move(560, 390);
  await page.mouse.down({ button: 'middle' });
  assert.equal(await page.locator('.game.camera-panning').count(), 1);
  assert.ok(await page.evaluate(() => window.middleDefaultPrevented));
  await page.mouse.move(510, 390);
  await page.mouse.up({ button: 'middle' });
  await page.waitForFunction(x => window.camera.x < x - 30, original.x);
  assert.equal(await page.locator('.game.camera-panning').count(), 0);
  const menu = await page.locator('#menu').boundingBox();
  await page.mouse.move(menu.x + menu.width / 2 - 80, 115);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(menu.x + menu.width / 2, menu.y + menu.height / 2);
  await page.mouse.up({ button: 'middle' });
  await page.waitForFunction(x => window.camera.x > x + 15, original.x);
  assert.equal(await page.locator('.game.camera-panning').count(), 0);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await press('PageUp');
  await page.waitForFunction(scale => window.camera.scale < scale, original.scale);
  await press('Home');
  await page.waitForFunction(scale => window.camera.scale === scale, original.scale);
  await press('F5');
  await page.getByRole('heading', { name: 'Живность и рудники' }).waitFor();
  await press('F5');
  assert.equal(await page.locator('dialog[open]').count(), 0);

  await press('Period');
  await page.getByRole('heading', { name: /^Ива ·/ }).waitFor();
  await press('KeyR');
  assert.equal(await page.getByRole('button',{name:/боевой режим/i}).count(),0);
  await page.mouse.click(603, 390, { button: 'right' });
  await page.keyboard.down('Shift');
  await page.mouse.click(603, 443, { button: 'right' });
  await page.keyboard.up('Shift');
  const moved = (await snapshot(page)).state.colonists[0];
  assert.equal(moved.drafted,undefined);
  assert.equal(moved.task.pos, C.home + C.W + 1);
  assert.deepEqual(moved.task.path, [C.home + 1, C.home + C.W + 1]);
});

test('desktop box selection and shift click can move an undrafted squad', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const positions = [C.home, C.home + 1, C.home + C.W];
  state.colonists.forEach((person, i) => { person.pos = person.from = positions[i]; });
  const page = await mobile(t, { state, meta }, true);
  await page.mouse.move(525, 414);
  await page.mouse.down();
  await page.mouse.move(625, 363);
  await page.mouse.up();
  assert.equal(await page.locator('#people [aria-pressed=true]').count(), 2);
  await page.keyboard.down('Shift');
  await page.mouse.click(550, 443);
  await page.keyboard.up('Shift');
  assert.equal(await page.locator('#people [aria-pressed=true]').count(), 3);
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      if (args[13].formation) window.groupTargets = args[13].formation;
      return render(...args);
    };
  });
  await page.mouse.move(603, 443);
  await page.waitForFunction(() => window.groupTargets?.length === 3);
  const preview = await page.evaluate(() => window.groupTargets);
  await page.mouse.click(603, 443, { button: 'right' });
  const people = (await snapshot(page)).state.colonists;
  for (const { id, end } of preview) assert.equal(people.find(p => p.id === id).task.pos, end);
  const destination = C.home + C.W + 1;
  assert.ok(people.every(person => !person.drafted && person.task?.job === 'move'));
  assert.ok(people.some(person => person.task.pos === destination));
  assert.ok(people.every(person => C.distance(person.task.pos, destination) <= 1));
  assert.equal(new Set(people.map(person => person.task.pos)).size, people.length);
});

test('a phone player can copy a built bed and rotate it without a keyboard', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const source = C.home - C.W, next = source - 1;
  state.tiles[source].type = 'bed';
  const page = await mobile(t, { state, meta });
  await page.touchscreen.tap(195, 386);
  await tap(page, /^Построить копию/);
  await tap(page, 'Повернуть');
  await page.touchscreen.tap(159, 386);
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[next].order, 'bed');
  assert.equal(saved.tiles[next].orderRotation, 1);
  assert.equal(saved.tiles[next - 1].partOf, next);
});

test('keyboard construction controls cancel orders and back out of tools', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const wall = C.home - C.W, floor = wall + 1, tree = wall - C.W;
  Object.assign(state.tiles[wall], { order: 'wall', delivered: 2, buildWork: 1 });
  Object.assign(state.tiles[floor], { type: 'grass', floor: true, floorKind: 'floor' });
  Object.assign(state.tiles[tree], { type: 'tree', order: 'wood' });
  state.stock.wood -= 2;
  const page = await mobile(t, { state, meta });
  const press = key => page.keyboard.press(key);
  await press('KeyB');
  assert.ok(await page.locator('#build-palette').isVisible());
  await press('Escape');
  assert.equal(await page.locator('#build-palette').isVisible(), false);
  await press('F1');
  await page.getByRole('heading', { name: 'Назначение работ' }).waitFor();
  await press('Escape');

  await press('KeyC');
  await page.getByText(/^Отмена чертежей и работ/).waitFor();
  await page.touchscreen.tap(195, 350);
  await page.waitForFunction(({ key, tree }) => !Colony.unpackState(JSON.parse(localStorage.getItem(key)).state).tiles[tree].order,
    { key, tree });
  assert.equal((await snapshot(page)).state.tiles[tree].order, undefined);
  await page.mouse.move(195, 386);
  await page.mouse.down();
  await page.mouse.move(231, 386);
  await press('Escape');
  await page.mouse.up();
  assert.equal(await page.locator('#map-tip').isVisible(), false);
  assert.equal((await snapshot(page)).state.tiles[wall].order, 'wall');

  await page.touchscreen.tap(195, 386);
  await page.getByText('В очереди · Деревянная стена').waitFor();
  await press('KeyC');
  const cancelled = (await snapshot(page)).state;
  assert.equal(cancelled.tiles[wall].order, undefined);
  assert.equal(cancelled.stock.wood, state.stock.wood + 2);
  await press('KeyX');
  await page.getByText(/^Разобрать ·/).waitFor();
  await page.touchscreen.tap(231, 386);
  assert.equal((await snapshot(page)).state.tiles[floor].order, 'dismantle');
  await page.mouse.click(231, 386, { button: 'right' });
  assert.equal(await page.locator('#map-tip').isVisible(), false);
});

test('camera and time shortcuts respect map-code text entry', async t => {
  const page = await mobile(t);
  const press = key => page.keyboard.press(key);
  await page.evaluate(() => {
    const draw = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      window.cameraX = view.x;
      draw(canvas, state, view, ...args);
    };
  });
  await page.waitForFunction(() => Number.isFinite(window.cameraX));
  const startX = await page.evaluate(() => window.cameraX);
  await page.keyboard.down('KeyD');
  await page.waitForFunction(start => window.cameraX < start - 10, startX);
  await page.keyboard.up('KeyD');
  await press('Home');
  await page.waitForFunction(start => window.cameraX === start, startX);

  await press('Escape');
  await tap(page, /^Настроить первый забег/);
  const input = page.getByRole('textbox', { name: 'Код карты' });
  await input.focus();
  for (const key of ['KeyC', 'KeyX', 'KeyB', 'Digit3', 'Space']) await press(key);
  assert.equal(await input.inputValue(), 'cxb3 ');
  assert.equal((await snapshot(page)).state.speed, 1);
  assert.ok((await snapshot(page)).state.pause);
  await press('Escape');
  assert.equal(await page.locator('dialog[open]').count(), 0);

  await press('Digit2');
  assert.equal((await snapshot(page)).state.speed, 3);
  await page.getByRole('button', { name: 'Пауза' }).waitFor();
  await press('Space');
  assert.ok((await snapshot(page)).state.pause);
});

test('a pending event restores and prevents an unaffordable trade', async t => {
  const meta = C.emptyMeta();
  const state = C.create(711, meta);
  state.tick = C.DAY * 9;
  state.event = 'merchant';
  state.stock.wood = 9;
  const page = await mobile(t, { state, meta });
  await page.getByRole('heading', { name: 'Меняла в лагере' }).waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('KeyC');
  assert.ok(await page.getByRole('heading', { name: 'Меняла в лагере' }).isVisible());
  assert.ok(await page.getByRole('button', { name: 'Отдать 10 древесины' }).isDisabled());
  await tap(page, 'Оставить древесину');
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert.equal((await snapshot(page)).state.event, null);
  assert.equal((await snapshot(page)).state.stock.wood, 9);
});

test('a WebKit event dialog still accepts touch when the phone turns back to portrait', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  state.event = 'merchant';
  state.stock.wood = 9;
  const safari = await webkit.launch();
  t.after(() => safari.close());
  const { defaultBrowserType, ...device } = devices['iPhone 13'];
  const context = await safari.newContext({ ...device, viewport: { width: 844, height: 390 } });
  await context.addInitScript(({ key, data }) => localStorage.setItem(key, data),
    { key, data: JSON.stringify({ state, meta }) });
  const page = await context.newPage();
  await page.goto(url);
  const choice = page.getByRole('button', { name: 'Оставить древесину' });
  await choice.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => innerWidth === 390);
  await choice.tap({ timeout: gameWait(8000) });
  assert.equal((await snapshot(page)).state.event, null);
  assert.equal(await page.locator('#sheet').evaluate(dialog => dialog.open), false);
});

test('a cold snap shows a temporary warning and marks the journal unread', async t => {
  const meta = C.emptyMeta();
  const state = C.create(711, meta);
  state.tick = C.DAY * 3 - 1;
  const page = await mobile(t, { state, meta });
  await tap(page, 'Запустить время');
  await page.locator('#notice').waitFor();
  assert.ok(await page.locator('#journal-badge').isVisible());
  await page.locator('#notice').tap();
  await page.getByRole('heading', { name: 'Летопись' }).waitFor();
  assert.match(await page.locator('#sheet-body').innerText(), /Холодная ночь/);
  await tap(page, 'Закрыть');
  assert.equal(await page.locator('#journal-badge').isVisible(), false);
});

test('a generated trade keeps its quoted price and supplies across a reload', async t => {
  const meta = C.emptyMeta(), state = C.create(1, meta);
  state.tick = state.incidents.next - 1;
  state.stock.food = 20;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.equal(state.event, 'merchant');
  const offer = state.incidents.active;
  const quote = C.describeIncident(state).options[0];
  const page = await mobile(t, { state, meta });
  const button = page.getByRole('button', { name: new RegExp('^' + quote.name) });
  assert.match(await button.innerText(), new RegExp(quote.detail));
  await page.reload();
  assert.match(await button.innerText(), new RegExp(quote.detail));
  await button.tap();
  const saved = (await snapshot(page)).state;
  assert.equal(saved.event, null);
  assert.equal(saved.incidents.active, undefined);
  assert.equal(saved.stock.wood, state.stock.wood - offer.wood);
  for (const [key, amount] of Object.entries(offer.stock)) assert.equal(saved.stock[key], state.stock[key] + amount);
});

test('a story choice updates character relationships and the journal', async t => {
  const meta = C.emptyMeta();
  const state = C.create(711, meta);
  state.tick = C.DAY * 4;
  state.event = 'story';
  state.story = { kind: 'hearth', ids: [0, 1] };
  const page = await mobile(t, { state, meta });
  await page.getByRole('heading', { name: 'Вечер в мастерской' }).waitFor();
  assert.deepEqual(await page.locator('.participant b').allTextContents(), ['Ива', 'Тихон']);
  await tap(page, /^Дать древесину для работы/);
  const saved = (await snapshot(page)).state;
  assert.equal(saved.stock.wood, 14);
  assert.equal(saved.bonds['0:1'], 3);
  await tap(page, /^Ива · Лесоруб/);
  assert.match(await page.locator('.relations').innerText(), /Дружба · Рядом работают на 10% быстрее/);
  await page.locator('.relations').getByRole('button', { name: /^Тихон/ }).tap();
  await page.getByRole('heading', { name: 'Тихон · Фермер' }).waitFor();
  await tap(page, 'Закрыть');
  await tap(page, 'Летопись');
  assert.match(await page.locator('#sheet-body').innerText(), /Ива и Тихон сдружились/);
});

test('dispatch, encounter and arrival work from the touch interface', { timeout: gameWait(25000) }, async t => {
  const page = await mobile(t);
  await page.clock.install();
  await tap(page, 'Походы');
  await tap(page, /^Старый причал/);
  await tap(page, /^Налегке/);
  assert.equal((await snapshot(page)).state.trails.active.stage, 'walking');
  assert.ok(await page.locator('#trail-badge').isVisible());
  await tap(page, 'Скорость 1×');
  await tap(page, 'Скорость 3×');
  await tap(page, 'Запустить время');

  const sheet = page.locator('dialog[open]');
  let foundLoot = false;
  for (let i = 0; i < 16; i++) {
    await page.clock.runFor(gameWait(1100));
    if (await sheet.isVisible()) {
      const safeChoice = sheet.getByRole('button', { name: /^Забрать ящики с берега/ });
      if (await safeChoice.count()) {
        assert.match(await sheet.innerText(), /45% риск/);
        await safeChoice.tap();
        foundLoot = true;
      } else await sheet.locator('.action:not(:disabled)').first().tap();
    }
    if ((await snapshot(page)).state.trails.completed.length) break;
  }
  assert.ok(foundLoot);
  assert.deepEqual((await snapshot(page)).state.trails.completed[0].loot, { wood: 9, food: 4 });
  while (await sheet.isVisible()) await sheet.locator('.action:not(:disabled)').first().tap();
  await tap(page, 'Пауза');
  assert.equal(await page.locator('#trail-badge').isVisible(), false);
  await tap(page, 'Походы');
  assert.match(await page.locator('#sheet-body').innerText(), /Осмотрено · 9 древесины/);
  await tap(page, 'Закрыть');
  await tap(page, 'Летопись');
  await page.locator('.journal-filters').getByRole('button', { name: 'Походы' }).tap();
  assert.match(await page.locator('.journal-entries').innerText(), /Старый причал/);
  assert.doesNotMatch(await page.locator('.journal-entries').innerText(), /Трое путников/);
});

test('forecast opens the wall layout tool without placing a whole building', async t => {
  const meta = C.emptyMeta();
  const page = await mobile(t, { state: C.create(711, meta, { scenario: 'pioneers' }), meta });
  await tap(page, 'Время и цель экспедиции');
  await page.locator('.brief-grid').getByText('Склад', { exact: true }).waitFor();
  assert.match(await page.locator('.forecast').innerText(), /День 4\sПохолодание/);
  await tap(page, /^Разметить стены/);
  await page.getByText('Деревянная стена · касание или протяжка').waitFor();
  const state = (await snapshot(page)).state;
  assert.equal(state.tiles.some(tile => tile.order), false);
  assert.equal(state.stock.wood, 32);
});

test('the first camp forecast opens work priorities and points to the nearest crop', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const camp = C.campPosition(state);
  state.tick = C.DAY;
  state.stock.food = 2;
  state.tiles[camp - 2] = { type: 'sleepSpot', variant: 0 };
  state.tiles[camp + 2] = { type: 'field', variant: 0, ready: state.tick + C.DAY };
  for (const person of state.colonists) assert.ok(C.setWorkPriority(state, person.id, 'build', 0));
  const page = await mobile(t, { state, meta });
  await tap(page, 'Время и цель экспедиции');
  const forecast = page.locator('.readiness-cards');
  const frost = forecast.getByRole('button', { name: /^Ночлег к морозу/ });
  const food = forecast.getByRole('button', { name: /^Еда до урожая/ });
  assert.equal(await frost.getAttribute('data-risk'), 'true');
  assert.match(await frost.innerText(), /Похолодание с дня 4[\s\S]*проверьте стены и вход[\s\S]*Нужен строитель/);
  assert.match(await food.innerText(), /До урожая[\s\S]*Запас закончится раньше/);
  await frost.tap();
  await page.locator('#sheet[data-panel="workBranch"]').waitFor();
  await tap(page, 'Время и цель экспедиции');
  await food.tap();
  await page.locator('#sheet[data-panel="fields"]').waitFor();
});

test('a narrow phone can preview the frost meal, save a lighter ration and restore lunch', async t => {
  const engine=await webkit.launch();
  t.after(()=>engine.close());
  const meta=C.emptyMeta(),state=C.create(711,meta,{scenario:'pioneers'});
  state.tick=3*C.DAY-4;
  state.stock.food=9;
  state.weather='clear';
  state.pause=true;
  const page=await mobile(t,{state,meta},false,engine);
  await page.setViewportSize({width:320,height:668});
  const openBudget=async()=>{
    await page.locator('#food-supplies').tap();
    await tap(page,/^Питание на сутки/);
  };
  await openBudget();
  const forecast=page.locator('.meal-forecast');
  const rows=page.locator('.meal-schedule > div');
  assert.equal(await rows.count(),4);
  assert.match(await forecast.innerText(),/День 4 · 02:00 · не хватит 3 порций/);
  assert.match(await rows.last().innerText(),/Мороз/);
  assert.ok(await forecast.evaluate(node=>node.scrollWidth<=node.clientWidth));
  assert.match(await page.getByRole('button',{name:/^Беречь пищу/}).innerText(),/сэкономим 3 порции · хватит на сутки/);
  if (process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber-meal-forecast.png')
  });
  await tap(page,/^Беречь пищу/);
  assert.equal(await rows.count(),3);
  assert.equal(await forecast.getAttribute('data-risk'),'false');
  await page.reload();
  await openBudget();
  assert.match(await page.getByRole('button',{name:/^Вернуть полный паёк/}).innerText(),/На обед ещё 3 порции · не хватит 3 порций/);
  await tap(page,/^Вернуть полный паёк/);
  assert.equal(await forecast.getAttribute('data-risk'),'true');
  const saved=(await snapshot(page)).state;
  assert.equal(saved.rations,'full');
  assert.equal(saved.tick,state.tick);
  assert.equal(saved.stock.food,9);
});

test('a food shortage offers nearby supplies, berries and a ration decision without unpausing', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const camp = C.campPosition(state), pile = camp + C.W;
  state.tiles[pile] = { type: 'grass', variant: 0 };
  state.tiles[camp + 1] = { type: 'grass', variant: 5 };
  state.stock.food = 2;
  state.piles = [{ pos: pile, key: 'jerky', amount: 5 }];
  const source = C.foodRecovery(state).berry;
  assert.notEqual(source, undefined);
  const page = await mobile(t, { state, meta });
  await tap(page, 'Время и цель экспедиции');
  await tap(page, /^Найти еду сейчас/);
  const pickup=page.getByRole('button',{name:/^Перенести пищу первой/});
  assert.match(await pickup.innerText(),/после доставки не хватит 2 порций/);
  await tap(page, /^Перенести пищу первой/);
  assert.equal(await pickup.count(),0);
  assert.match(await page.locator('.food-delivery').innerText(),/Еда в очереди на переноску/);
  assert.match(await page.locator('.meal-forecast').innerText(),/Запас 2 · нужно 9 · дефицит 7/);
  await tap(page, /^Собрать ближайшие ягоды/);
  await tap(page, /^Беречь пищу/);
  const picked = (await snapshot(page)).state;
  assert.equal(picked.piles.find(item => item.pos === pile).urgent, true);
  assert.equal(picked.tiles[source].order, 'forage');
  assert.equal(picked.rations, 'light');
  assert.equal(picked.tick, state.tick);
  assert.equal(picked.pause, true);
});

test('food deliveries on a narrow phone show the carrier and keep cargo out of stock in transit',async t=>{
  const engine=await webkit.launch();
  t.after(()=>engine.close());
  const meta=C.emptyMeta(),state=C.create(711,meta,{scenario:'pioneers'});
  const worker=state.colonists[0],camp=C.campPosition(state);
  state.stock.food=2;
  state.pause=true;
  worker.carry={key:'roots',amount:6};
  worker.pos=worker.from=camp+3;
  worker.task={job:'deliver',pos:camp,amount:6,path:[camp+2,camp+1,camp]};
  const page=await mobile(t,{state,meta},false,engine);
  await page.setViewportSize({width:320,height:568});
  await page.locator('#food-supplies').tap();
  await tap(page,/^Питание на сутки/);
  const status=page.locator('.food-delivery');
  assert.match(await status.innerText(),/несёт еду[\s\S]*осталось 3 клетки/);
  assert.ok((await status.innerText()).includes(worker.name));
  assert.match(await page.locator('.meal-forecast').innerText(),/Запас 2 · нужно 9/);
  assert.ok(await status.evaluate(n=>n.scrollWidth<=n.clientWidth && n.clientHeight>=44));
  assert.ok(await status.evaluate(n=>{
    const area=n.closest('#sheet').getBoundingClientRect(), box=n.getBoundingClientRect();
    return box.top>=area.top && box.bottom<=area.bottom;
  }));
  if(process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber-haul.png'),scale:'css'
  });
  await status.tap();
  await page.locator('#sheet[data-panel="person"]').waitFor();
  assert.equal((await snapshot(page)).state.tick,state.tick);
});

test('food delivery on a phone explains the tradeoff of an emergency harvest',async t=>{
  const meta=C.emptyMeta(),state=C.create(711,meta,{scenario:'pioneers'});
  const pos=C.campPosition(state)+1,worker=state.colonists[0];
  state.stock.food=0;
  state.cropClock=660;
  state.tiles[pos]={type:'field',fieldCrop:'roots',plantedCrop:'roots',fieldZoneId:1,cropStart:0,cropNeed:1000};
  worker.task={job:'farm',pos,path:[pos],work:0,emergencyGather:true};
  const page=await mobile(t,{state,meta});
  await page.locator('#food-supplies').tap();
  await tap(page,/^Питание на сутки/);
  const emergency=page.locator('.food-delivery');
  assert.match(await emergency.innerText(),/срочный сбор[\s\S]*половину урожая/);
  await emergency.tap();
  await page.locator('#sheet[data-panel="person"]').waitFor();
  assert.equal((await snapshot(page)).state.stock.food,0);
});

test('food delivery on a phone opens storage settings when filters block the haul',async t=>{
  const meta=C.emptyMeta(),state=C.create(711,meta,{scenario:'pioneers'});
  const camp=C.campPosition(state),store=camp+2;
  state.stock.food=0;
  state.tiles[store]={type:'grass',variant:0};
  state.tiles[camp+1]={type:'grass',variant:0};
  assert.ok(C.setOrder(state,store,'stockpile'));
  assert.ok(C.setStockpileRules(state,store,'materials',false));
  state.piles=[{pos:camp+1,key:'berries',amount:5}];
  const page=await mobile(t,{state,meta});
  await page.locator('#food-supplies').tap();
  await tap(page,/^Питание на сутки/);
  assert.equal(await page.getByRole('button',{name:/^Перенести пищу первой/}).count(),0);
  await tap(page,/^Нет места для еды/);
  await page.locator('#sheet[data-panel="stockpiles"]').waitFor();
  assert.equal((await snapshot(page)).state.pause,true);
});

test('a phone player accepts the ferry agreement and tracks a delivery after reload', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  state.ferry = { offeredAt: 0 };
  state.event = 'ferry';
  state.speed = 6;
  state.threats.next = state.incidents.next = 10000;
  const page = await mobile(t, { state, meta });
  await tap(page, /^Послать древесину/);
  const accepted = (await snapshot(page)).state;
  assert.equal(accepted.stock.wood, state.stock.wood - 8);
  assert.deepEqual(accepted.ferry.shipment.goods, { jerky: 8, meds: 1 });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await tap(page, 'Походы');
  await tap(page, /^Переправа Марфы.*Посылка через/);
  await page.getByRole('heading', { name: 'Переправа Марфы' }).waitFor();
  assert.match(await page.locator('#sheet-body').innerText(), /8 порций сушёного мяса/);
  await tap(page, 'Запустить время');
  await advancePlayClock(page,C.tickDuration(accepted) * C.DAY / accepted.speed + 100,accepted);
  await page.getByText(/^Следующий обмен через/).waitFor();
  assert.equal((await snapshot(page)).state.ferry.shipment, undefined);
  assert.equal(await page.getByRole('button', { name: /^Заказать лекарства/ }).isEnabled(), false);
});

test('a phone player can continue or archive a permanent settlement after the thaw', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const camp = C.campPosition(state), corner = camp - 4 * C.W - 1;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 5; x++) {
    const edge = x === 0 || x === 4 || y === 0 || y === 3;
    const type = y === 3 && x === 1 ? 'door' : edge ? 'wall' : y === 1 ? 'bed' : 'grass';
    state.tiles[corner + y * C.W + x] = { type, variant: 0 };
  }
  state.tick = C.DAY * 16 + 5;
  const since = state.tick - (C.DAY * 2 - 2);
  state.homestead = { startedAt: since, since };
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  state.stacks = [{ pos: corner + 2 * C.W + 1, key: 'jerky', amount: 60 }];
  state.stock.food = 60;
  const page = await mobile(t, { state, meta });
  await tap(page, 'Время и цель экспедиции');
  await tap(page, /^Постоянное поселение/);
  const progress = page.getByText(/^Условия держатся/);
  await progress.waitFor();
  await tap(page, 'Запустить время');
  await page.getByText(/^Поселение выдержало проверку/).waitFor();
  await tap(page, 'Продолжить жить в долине');
  assert.equal((await snapshot(page)).state.result, null);
  await page.reload();
  await tap(page, 'Время и цель экспедиции');
  await tap(page, /^Постоянное поселение/);
  await tap(page, /^Завершить как поселение/);
  await page.getByRole('heading', { name: 'Долина стала домом' }).waitFor();
  const saved = await snapshot(page);
  assert.equal(saved.state.result.ending, 'settled');
  assert.equal(saved.meta.history[0].ending, 'settled');
  assert.equal(saved.meta.rescues, 0);
});

test('a phone player assigns a station warehouse, saves a promise and archives the winter delivery', async t => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const E = Sim.forMap(state.mapVersion), camp = E.campPosition(state), cell = (x, y) => camp + x + y * E.W;
  const stock = [cell(0, -2), cell(1, -2)];
  for (let y = -4; y <= 0; y++) for (let x = -2; x <= 6; x++) {
    let type = 'grass';
    if (x >= -1 && x <= 3 && y < 0 && (x === -1 || x === 3 || y === -4 || y === -1)) type = x === 0 && y === -1 ? 'door' : 'wall';
    state.tiles[cell(x, y)] = { type, variant: 0 };
  }
  state.ferry = { joinedAt: 0 };
  state.tick = E.DAY * 28;
  state.speed = 6;
  state.animals = []; state.piles = [];
  state.threats.next = state.incidents.next = 100000;
  for (const group of state.valley.groups) {
    if (group.id === 0) group.pos = cell(4, 0);
    else group.disbanded = true;
  }
  assert.equal(E.queuePlacement(state, stock, 'stockpile'), 2);
  assert.ok(E.renameStockpile(state, stock[0], 'Сухой амбар'));
  state.stacks = [{ pos: stock[0], key: 'grain', amount: 24 }];
  state.stock.food = 85;
  const page = await mobile(t, { state: Sim.packState(state), meta });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await tap(page, 'Время и цель экспедиции');
  await tap(page, /^Дорожная станция/);
  await tap(page, /^Сухой амбар/);
  await tap(page, 'Пообещать припасы');
  const promise = (await snapshot(page)).state.roadStation.promise;
  assert.equal(promise.kind, 'ridge');
  assert.equal(promise.courier.pos, cell(4, 0));
  const saved = await snapshot(page);
  saved.state.roadStation.receipts = { ridge: 1, quarry: 1 };
  await page.evaluate(({ key, saved }) => localStorage.setItem(key, JSON.stringify({ ...saved, state: Colony.packState(saved.state) })), { key, saved });
  await page.reload();
  await tap(page, 'Время и цель экспедиции');
  await tap(page, /^Дорожная станция/);
  await page.getByText(/^Гонец в пути/).waitFor();
  await page.locator('#play').evaluate(button => button.click());
  await page.clock.runFor(E.tickDuration(state) * 14 / 6);
  await page.getByText('Поставки 3 из 3 · Зимняя поставка выполнена').waitFor();
  await tap(page, /^Завершить как дорожная станция/);
  await page.getByRole('heading', { name: 'Дорога через долину открыта' }).waitFor();
  assert.equal((await snapshot(page)).meta.history[0].ending, 'station');
});

test('new expedition keeps the chosen colony count and reveals actual neighboring camps', async t => {
  const page = await mobile(t);
  await tap(page, 'Меню');
  await tap(page, /^Настроить первый забег/);
  for (const seat of [4, 5, 6]) await page.getByRole('combobox', { name: 'Место ' + seat, exact: true }).selectOption('open');
  await tap(page, 'Разжечь огонь');
  let { state } = await snapshot(page);
  assert.equal(state.colonyCount, 3);
  assert.equal(state.valley.groups.length, 2);
  assert.ok(state.valley.groups.every(g => g.members.length === 3));
  await page.reload();
  await page.keyboard.press('F10');
  await page.keyboard.press('KeyL');
  await page.getByText(state.valley.groups[0].name, { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: /^На карте/ }).count(), 2);
  assert.equal(await page.getByRole('button', { name: /^Отправить в набег/ }).count(), 2);
});

test('phone research points to the missing smelter and the ore offer starts a real shipment', async t => {
  const meta = C.emptyMeta(), state = C.create(711,meta), camp = C.campPosition(state);
  const group = C.prepareFactions(state).groups[0];
  state.research = {completed:['stonecraft','preservation','irrigation'],progress:{}};
  state.stock.wood = 30;
  state.stock.copper = 0;
  group.met = true;
  group.stock.copperOre = 6;
  group.pos = camp+5;
  for (let x=0;x<=9;x++) state.tiles[camp+x]={type:'grass',variant:0};
  for (const [i,p] of group.members.entries()) p.pos=p.from=group.pos+i;
  const page = await mobile(t,{state,meta});
  await tap(page,/^Лагерь$/);
  await tap(page,/^Исследования$/);
  await tap(page,/^Построить · Плавильня.*2 медной руды/);
  assert.equal(await page.locator('#sheet').evaluate(d=>d.matches(':modal')),false);
  await page.reload();
  await tap(page,'Меню');
  await tap(page,/^Поселения и пленники/);
  await tap(page,/^Заказать 4 медной руды/);
  await page.getByText(/^Груз в пути к лагерю ·/).waitFor();
  const after = (await snapshot(page)).state;
  assert.equal(after.stock.wood,22);
  assert.equal(after.valley.groups[0].visit.cargo,'copperOre');
});

test('faction offers show the named courier and wait for an actual delivery', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const valley = C.prepareFactions(state), group = valley.groups[0];
  group.met = true; group.food = 25; group.pos = camp + 4;
  for (const [i, person] of group.members.entries()) person.pos = person.from = group.pos + i;
  for (let x = 0; x <= 6; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
  state.animals = [];
  const page = await mobile(t, { state, meta });
  await tap(page, 'Меню');
  await tap(page, /^Поселения и пленники/);
  await tap(page, /^Заказать обмен.*порций зерна/);
  await page.getByText(/^Груз в пути к лагерю ·/).waitFor();
  const pending = (await snapshot(page)).state;
  assert.equal(pending.valley.groups[0].visit.cargo, 'grain');
  assert.equal(pending.stock.food, state.stock.food);
  await page.reload();
  await tap(page, 'Меню');
  await tap(page, /^Поселения и пленники/);
  await page.getByText(/^Груз в пути к лагерю ·/).waitFor();
});

test('past expedition can be read and replayed with its map code', async t => {
  const meta = C.emptyMeta();
  const state = C.create(711, meta, { mode: 'gentle' });
  state.tick = C.DAY * 7;
  C.finish(state, meta);
  const page = await mobile(t, { state, meta });
  await page.locator('dialog').getByRole('button', { name: /^Наследие/ }).tap();
  await tap(page, 'Архив экспедиций');
  await tap(page, /^Экспедиция 1 ·/);
  assert.equal(await page.locator('.seed-code').textContent(), 'JR');
  assert.match(await page.locator('#sheet-body').innerText(), /Ива · Лесоруб/);
  await tap(page, /^Повторить карту/);
  const input = page.getByRole('textbox', { name: 'Код карты' });
  assert.equal(await input.inputValue(), 'JR');
  await tap(page, 'Закрыть');
  await tap(page, 'Меню');
  await tap(page, 'Подготовить экспедицию');
  assert.equal(await input.inputValue(), '');
  await tap(page, 'Закрыть');
  await tap(page, 'Меню');
  await tap(page, 'Архив экспедиций');
  await tap(page, /^Экспедиция 1 ·/);
  await tap(page, /^Повторить карту/);
  await input.fill('!');
  await tap(page, 'Разжечь огонь');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  await input.fill('JR');
  await tap(page, 'Разжечь огонь');
  const saved = (await snapshot(page)).state;
  assert.equal(saved.seed, state.seed);
  assert.equal(saved.mode, 'gentle');
  assert.deepEqual(saved.tiles, state.tiles);
});

test('wind and rain follow the same sky after reopening the sound settings during a thaw', async t => {
  const page = await mobile(t);
  const levels = await page.evaluate(() => {
    const sound = ColonySound.create(true);
    const state = {weather:'clear', weatherShift:{tick:672,from:'cold',to:'clear'}};
    const levels = [];
    const record = AudioParam.prototype.setTargetAtTime;
    AudioParam.prototype.setTargetAtTime = function(value,...args) {
      levels.push(value);
      return record.call(this,value,...args);
    };
    try {
      for (const age of [0,4,8]) {
        state.tick = state.weatherShift.tick+age;
        sound.update(state.weather,'day',false,Colony.seasonTransition(state));
        sound.wake();
      }
    } finally {
      AudioParam.prototype.setTargetAtTime = record;
      sound.suspend();
    }
    return levels;
  });
  assert.equal(levels.length,6);
  for (const i of [0,1]) {
    assert.ok(levels[i]>levels[i+4]);
    assert.ok(Math.abs(levels[i+2]-(levels[i]+levels[i+4])/2)<.00001);
  }
});

test('sound is opt-in and its preference survives reloading the app', async t => {
  const page = await mobile(t);
  await page.addInitScript(() => {
    const Audio = window.AudioContext;
    window.AudioContext = class extends Audio {
      constructor(...args) {
        super(...args);
        window.testAudio = this;
      }
    };
  });
  await page.reload();
  assert.equal(await page.evaluate(() => !!window.testAudio), false);
  await tap(page, 'Меню');
  await tap(page, /^Звук выключен/);
  await page.getByRole('button', { name: /^Звук включён/ }).waitFor();
  assert.equal((await snapshot(page)).settings.sound, true);
  await page.waitForFunction(() => window.testAudio?.state === 'running');
  await page.reload();
  await tap(page, 'Меню');
  await tap(page, /^Звук включён/);
  assert.equal((await snapshot(page)).settings.sound, false);
});

test('music and combat effects play independently and save their settings', async t => {
  const state = C.create(711), hunter = state.colonists[0];
  const boar = state.animals.find(animal => animal.kind === 'boar');
  hunter.pos = hunter.from = C.home;
  state.colonists[1].dead = state.colonists[2].dead = true;
  state.tiles[C.home + 1].type = 'grass';
  boar.pos = boar.from = boar.origin = C.home + 1;
  assert.ok(C.orderAnimal(state, boar.id, 'hunt'));
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await page.addInitScript(() => {
    const Audio = window.AudioContext;
    window.heard = { notes: [], samples: 0 };
    window.AudioContext = class extends Audio {
      constructor(...args) {
        super(...args);
        window.heard.context = this;
      }
      createOscillator() {
        const oscillator = super.createOscillator();
        const setFrequency = oscillator.frequency.setValueAtTime.bind(oscillator.frequency);
        oscillator.frequency.setValueAtTime = (frequency, time) => {
          window.heard.notes.push(frequency);
          return setFrequency(frequency, time);
        };
        return oscillator;
      }
      createBufferSource() { window.heard.samples++; return super.createBufferSource(); }
    };
  });
  await page.reload();
  assert.equal(await page.evaluate(() => window.heard.context), undefined);
  await tap(page, 'Меню');
  await page.waitForFunction(() => window.heard.notes.length > 0 && window.heard.context?.state === 'running');
  const firstNote = await page.evaluate(() => window.heard.notes[0]);
  assert.ok(Math.abs(firstNote - 73.416) < .01, 'the dawn score begins with a low D');
  await tap(page, /^Музыка включена/);
  assert.deepEqual((await snapshot(page)).settings, { sound: false, music: false, graphics: 'story', lighting: true });
  await page.reload();
  await tap(page, 'Меню');
  await page.getByRole('button', { name: /^Музыка выключена/ }).waitFor();
  assert.equal(await page.evaluate(() => window.heard.context), undefined);
  await tap(page, /^Музыка выключена/);
  await page.waitForFunction(() => window.heard.notes.length > 0);
  assert.deepEqual((await snapshot(page)).settings, { sound: false, music: true, graphics: 'story', lighting: true });
  await tap(page, /^Звук выключен/);
  await tap(page, /^Музыка включена/);
  assert.deepEqual((await snapshot(page)).settings, { sound: true, music: false, graphics: 'story', lighting: true });
  assert.equal(await page.evaluate(() => window.heard.context.state), 'running');
  const ambient = await page.evaluate(() => window.heard.samples);
  await tap(page, 'Закрыть');
  await tap(page, 'Запустить время');
  await page.waitForFunction(previous => window.heard.samples > previous, ambient);
});

test('bundled local files restore an older native save without network access', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  delete meta.history;
  delete state.trails;
  delete state.mode;
  state.stock.food = 12;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  await context.route(/^https?:/, route => route.abort());
  await context.addInitScript(data => {
    window.colonyNativeSave = data;
    window.webkit = { messageHandlers: {
      colonySave: { postMessage: message => { window.nativeSnapshot = JSON.parse(message); } }
    } };
  }, JSON.stringify({ meta, state }));
  const page = await context.newPage();
  page.setDefaultTimeout(gameWait(4500));
  await page.goto(pathToFileURL(resolve(__dirname, '../Colony/Web/index.html')).href);
  assert.equal(await page.locator('#food').textContent(), '12');
  await tap(page, 'Походы');
  await tap(page, /^Старый причал/);
  await tap(page, /^Налегке/);
  assert.equal(await page.evaluate(() => window.nativeSnapshot.state.trails.active.site), 'landing');
  assert.equal(await page.evaluate(() => window.nativeSnapshot.state.stock.food), 9);
});

test('camp ration controls update the food forecast at a narrow phone width', async t => {
  const page = await mobile(t);
  await page.setViewportSize({ width: 320, height: 568 });
  await tap(page, /^Лагерь$/);
  await tap(page, /^Беречь пищу/);
  assert.equal((await snapshot(page)).state.rations, 'light');
  await tap(page, 'Закрыть');
  await tap(page, 'Время и цель экспедиции');
  assert.match(await page.locator('.brief-grid').innerText(), /≈ 6 · экономия/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test('camera can follow a settler and return to the camp', async t => {
  const page = await mobile(t, { state: C.create(711), meta: C.emptyMeta() });
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...rest) => {
      window.testCamera = { x: view.x, y: view.y, follow: view.follow };
      render(canvas, state, view, ...rest);
    };
  });
  await tap(page, /^Ива · Лесоруб/);
  await tap(page, /^Следить за поселенцем/);
  await page.waitForFunction(() => window.testCamera?.follow === 0);
  const initial = await page.evaluate(() => window.testCamera);
  await tap(page, 'Запустить время');
  await page.waitForFunction(initial => Math.abs(initial.x - window.testCamera.x) > 5 ||
    Math.abs(initial.y - window.testCamera.y) > 5, initial);
  await tap(page, 'Центрировать карту');
  await page.waitForFunction(() => window.testCamera?.follow === null);
});

test('settler movement stays continuous after reload, pause and a modal', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const person = state.colonists[0];
  Object.assign(person, { from: C.home - 1, pos: C.home, drafted: true,
    task: { job: 'move', pos: C.home + 2, path: [C.home + 1, C.home + 2] } });
  const page = await mobile(t, { state, meta });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await page.evaluate(id => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, now, blend, ...args) => {
      const { from, pos } = state.colonists.find(person => person.id === id);
      window.step = { tick: state.tick, from, pos, blend };
      render(canvas, state, view, now, blend, ...args);
    };
  }, person.id);
  const sample = async ms => {
    await page.clock.runFor(ms);
    return page.evaluate(() => window.step);
  };
  const click = locator => locator.evaluate(button => button.click());
  const play = page.locator('#play');
  const loaded = await sample(64);
  assert.deepEqual(loaded, { tick: 0, from: C.home - 1, pos: C.home, blend: 1 });
  await click(play);
  assert.deepEqual(await sample(32), loaded, 'starting a loaded save must not replay its last step');

  const walking = await sample(C.tickDuration(state) + 32);
  assert.equal(walking.tick, 1);
  assert.equal(walking.pos, C.home + 1);
  assert.ok(walking.blend > 0 && walking.blend < 1);
  await click(play);
  const paused = await sample(200);
  assert.equal(paused.tick, walking.tick);
  assert.ok(paused.blend >= walking.blend && paused.blend < 1);
  assert.deepEqual(await sample(200), paused, 'pausing freezes the visible stride');
  await click(play);
  const resumed = await sample(32);
  assert.equal(resumed.tick, walking.tick);
  assert.ok(resumed.blend > paused.blend && resumed.blend < 1);

  await click(page.locator('#menu'));
  await click(page.getByRole('button', { name: /^Перезапустить забег/ }));
  const inModal = await sample(200);
  assert.equal(inModal.tick, resumed.tick);
  assert.ok(inModal.blend >= resumed.blend && inModal.blend < 1);
  assert.deepEqual(await sample(200), inModal, 'the modal also freezes the stride');
  await click(page.getByRole('button', { name: 'Отмена', exact: true }));
  const afterModal = await sample(32);
  assert.equal(afterModal.tick, inModal.tick);
  assert.ok(afterModal.blend > inModal.blend);
  const next = await sample(C.tickDuration(state));
  assert.equal(next.from, walking.pos);
  assert.equal(next.pos, C.home + 2);
});

test('a walking settler and the following camera retain subpixel positions at 1× and 6×', async t => {
  for (const speed of [1, 6]) {
    const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
    const [walker, ...others] = state.colonists, camp = C.campPosition(state);
    for (let x = 0; x <= 16; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
    for (const person of others) person.dead = true;
    Object.assign(walker, { pos: camp, from: camp, drafted: true });
    Object.assign(state, { speed, animals: [], piles: [], stacks: [] });
    state.threats.next = state.incidents.next = 10000;
    assert.ok(C.orderMove(state, walker.id, camp + 16));
    const page = await mobile(t, { state, meta, settings: { lighting: false, ambientMotion: false } });
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await page.reload();
    await page.evaluate(() => {
      const canvas = document.getElementById('world'), ctx = canvas.getContext('2d');
      const ellipse = ctx.ellipse.bind(ctx), render = ColonyArt.render;
      let step;
      window.motionSamples = [];
      ColonyArt.render = (...args) => {
        step = { tick: args[1].tick, blend: args[4] };
        render(...args);
      };
      ctx.ellipse = (x, y, rx, ry, ...rest) => {
        // The story atlas draws a broad outline and a one-unit selection
        // ring. Sample the ring once per frame, independently of its color.
        if (rx === 8 && ry === 4 && ctx.lineWidth === 1 && step.tick >= 2 && step.tick <= 4) {
          const transform = ctx.getTransform(), density = canvas.width / canvas.clientWidth;
          window.motionSamples.push({ ...step, x, screen: (transform.e + x * transform.a) / density });
        }
        ellipse(x, y, rx, ry, ...rest);
      };
    });
    await page.locator(`.person[data-person="${walker.id}"]`).tap();
    await tap(page, /^Следить за поселенцем/);
    await page.locator('#play').evaluate(button => button.click());
    await page.clock.runFor(C.tickDuration(state) * 5 / speed + 200);
    const samples = await page.evaluate(() => window.motionSamples);
    assert.ok(samples.length > (speed === 1 ? 300 : 60), `${speed}× samples: ${samples.length}`);
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1], current = samples[i];
      assert.ok(current.x > prev.x, `${speed}× held or reversed in the world`);
      assert.ok(current.screen >= prev.screen - .15, `${speed}× snapped backwards on screen`);
      const elapsed = current.tick + current.blend - prev.tick - prev.blend;
      assert.ok(Math.abs((current.x - prev.x) / elapsed - 1.5 * 24) < .02, `${speed}× uneven speed between frames`);
    }
  }
});

test('a landmark can be opened with a thumb-sized tap from the overview', async t => {
  const page = await mobile(t);
  await tap(page, 'Походы');
  await tap(page, /^Обзор долины/);
  const site = C.create(711).trails.locations.find(s => s.id === 'landing').pos;
  const width = 390, height = 844, size = 24;
  const scale = Math.min(width / (C.W * size + size), height / (C.H * size + size));
  const x = (width - C.W * size * scale) / 2 + (site % C.W * size + 12) * scale;
  const y = (height - C.H * size * scale) / 2 + (Math.floor(site / C.W) * size + 11) * scale;
  await page.touchscreen.tap(x + 18, y);
  await page.getByRole('heading', { name: 'Старый причал' }).waitFor();
});

test('the map overview leaves smooth fog beyond the playable tiles in snowy weather', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  state.weather = 'cold';
  const page = await mobile(t, { state, meta });
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      render(canvas, state, view, ...args);
      if (view.scale <= view.min * 1.01) {
        window.overview = { top: Math.round(view.y), labels: ColonyArt.siteLabels(canvas, view, state) };
      }
    };
  });
  await tap(page, 'Походы');
  await tap(page, /^Обзор долины/);
  await page.waitForFunction(() => window.overview?.top > 30);
  const [outside, inside] = await page.locator('#world').evaluate(canvas => {
    const g = canvas.getContext('2d');
    const { top, labels } = window.overview;
    const ratio = canvas.width / canvas.clientWidth;
    function spread(y) {
      const row = Math.round(y * ratio), left = 8 * ratio;
      const { data } = g.getImageData(left, row, canvas.width - left * 2, 1);
      const overlaps = labels.filter(label => row + 1 > label.y * ratio && row < (label.y + label.height) * ratio);
      return Math.max(...[0, 1, 2].map(channel => {
        const colors = data.filter((_, index) => {
          const x = left + Math.floor(index / 4);
          return index % 4 === channel && !overlaps.some(label => x + 1 > label.x * ratio && x < (label.x + label.width) * ratio);
        });
        return Math.max(...colors) - Math.min(...colors);
      }));
    }
    return [[-27, -15, -3].map(offset => spread(top + offset)), spread(top + 15)];
  });
  assert.ok(outside.every(spread => spread <= 2), 'outside color variation: ' + outside.join(', '));
  assert.ok(inside > 16, 'playable terrain remains visible');
});

test('the large map overview uses winter ground colors on the first cold frame', async t => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const pos = state.tiles.findIndex(tile => tile.type === 'grass' && !tile.order);
  state.weather = 'cold';
  state.visionEnabled = false;
  const page = await mobile(t, { state: Sim.packState(state), meta });
  await page.evaluate(pos => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      if (source instanceof HTMLCanvasElement && source.width === 250 && source.height === 250) {
        window.winterGround = [...source.getContext('2d').getImageData(pos % 250, Math.floor(pos / 250), 1, 1).data];
      }
      return draw.call(this, source, ...args);
    };
  }, pos);
  await page.keyboard.press('F8');
  await page.waitForFunction(() => window.winterGround?.length === 4);
  const [red, green, blue, alpha] = await page.evaluate(() => window.winterGround);
  assert.ok(red > 140 && green > 155 && blue >= red, JSON.stringify([red, green, blue]));
  assert.equal(alpha, 255);
});

test('an old thaw save opens on day 15 and can continue past it', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  state.tick = 14 * C.DAY;
  state.weather = 'cold';
  state.result = { ending: 'thaw', won: true, survived: 14, embers: 8 };
  delete state.incidents;
  state.stock.food = 60;
  state.speed = 3;
  meta.embers = 8;
  const page = await mobile(t, { state, meta });
  assert.equal(await page.locator('#day').textContent(), 'День 15');
  assert.equal(await page.locator('#sheet').isVisible(), false);
  const clockStart = new Date('2025-01-01T00:00:00Z');
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  await tap(page, 'Запустить время');
  await advancePlayClock(page,(C.DAY + 8) * C.tickDuration(state) / state.speed,state);
  assert.equal(await page.locator('#day').textContent(), 'День 16');
  await page.reload();
  assert.equal(await page.locator('#day').textContent(), 'День 16');
  const resumed = await snapshot(page);
  assert.equal(resumed.state.result, null);
  assert.equal(resumed.state.seed, state.seed);
  assert.equal(resumed.meta.embers, 8);
});

test('a player can recover the lens, build the tower and choose to evacuate after help arrives', { timeout: gameWait(45000) }, async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  state.tick = 7 * C.DAY + 8;
  state.speed = 7;
  state.stock = { wood: 72, food: 84, meds: 4 };
  state.tiles[C.home + C.W - 1].type = 'hut';
  const page = await mobile(t, { state, meta });
  const clockStart = new Date('2025-01-01T00:00:00Z');
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  await tap(page, 'Походы');
  await tap(page, /^Сторожка на гребне/);
  await tap(page, /^Налегке/);
  await tap(page, 'Запустить время');

  const sheet = page.locator('dialog[open]');
  const eventSheet = page.locator('dialog[data-panel=event][open]');
  async function advanceUntil(check) {
    for (let step = 0; step < 26; step++) {
      await advancePlayClock(page,gameWait(1280),state);
      const live = (await snapshot(page)).state;
      if (live.result) { assert.ok(check(live)); return live; }
      if (await eventSheet.isVisible()) await eventSheet.locator('.action:not(:disabled)').first().tap();
      else if (live.pause) {
        if (await sheet.isVisible()) await page.locator('#close').click();
        await page.locator('#play').evaluate(button => button.click());
      }
      if (check((await snapshot(page)).state) && !(await sheet.isVisible())) return (await snapshot(page)).state;
    }
    const live = (await snapshot(page)).state;
    const tower = live.tiles.find(tile => tile.type === 'beacon' || tile.order === 'beacon');
    assert.fail('expedition did not reach the next objective · ' + JSON.stringify({
      tick: live.tick, paused: live.pause, tower, status: C.signalStatus(live), wood: live.stock.wood,
      crew: C.campCrew(live).map(c => [c.id, c.pos, c.hp, c.task])
    }));
  }
  await advanceUntil(C.hasLens);
  await tap(page, 'Стройка');
  await tap(page, 'Хозяйство');
  await tap(page, /^Сигнальная башня/);
  const map = await page.locator('#world').boundingBox();
  await page.touchscreen.tap(map.width / 2, map.height / 2 - 28);
  assert.ok((await snapshot(page)).state.tiles.some(tile => tile.order === 'beacon'), 'the selected tile accepts the tower');
  await advanceUntil(live => C.buildings(live, 'beacon') > 0 && !C.signalStatus(live).reason);
  await tap(page, 'Время и цель экспедиции');
  await tap(page, /^Зажечь сигнальный огонь/);
  const arrived = await advanceUntil(live => C.signalStatus(live).arrived);
  assert.equal(arrived.result, null);
  await tap(page, 'Время и цель экспедиции');
  await tap(page, /^Эвакуироваться/);
  await page.getByRole('heading', { name: 'Помощь пришла' }).waitFor();
  const progress = await snapshot(page);
  assert.equal(progress.state.result.ending, 'rescue');
  assert.equal(progress.meta.history[0].ending, 'rescue');
  assert.equal(progress.meta.history[0].trail[0].site, 'ridge');
});

test('an older browser tab pauses instead of overwriting a newer save', async t => {
  const page = await mobile(t);
  const older = await page.context().newPage();
  older.setDefaultTimeout(5000);
  await older.goto(url);
  await tap(page, 'Скорость 1×');
  await older.getByRole('heading', { name: 'Сохранение обновилось' }).waitFor();
  await older.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  assert.equal((await snapshot(page)).state.speed, 3);
  await tap(older, 'Загрузить сохранение');
  await older.getByRole('button', { name: 'Скорость 3×' }).waitFor();
  assert.equal(await older.locator('dialog[open]').count(), 0);
});

test('a tap on a scorched floor places a wall, but an occupied tile explains the obstruction', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const pos = C.home - 4 * C.W;
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
    state.tiles[pos + y * C.W + x] = { type: Math.max(Math.abs(x), Math.abs(y)) === 2 ? 'wall' : 'grass', floor: true };
  }
  state.tiles[pos].scorchedUntil = state.tick + C.DAY;
  state.tiles[pos - C.W].type = 'door';
  state.tiles[pos + C.W].type = 'bench';
  discover(state, pos);
  const page = await mobile(t, { state, meta });
  await tap(page, 'Стройка');
  await tap(page, /^Деревянная стена/);
  await page.touchscreen.tap(195, 313);
  assert.match(await page.locator('#map-tip').textContent(), /Клетка занята · Лавка/);
  await page.touchscreen.tap(195, 277);
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[pos].order, 'wall');
  assert.ok(saved.tiles[pos].floor);
  assert.equal(saved.tiles[pos + C.W].order, undefined);
  assert.doesNotMatch(await page.locator('#map-tip').textContent(), /Клетка занята/);
});

test('a wall stroke queues a row of sections and keeps the tool open for another stroke', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const root = C.home - C.W;
  assert.equal(C.queuePlacement(state, [root, root + 2, root + 3], 'stockpile'), 3);
  const page = await mobile(t, { state, meta });
  await tap(page, 'Стройка');
  await tap(page, /^Деревянная стена/);
  const map = await page.locator('#world').boundingBox();
  const client = await page.context().newCDPSession(page);
  const x = Math.round(map.width / 2), y = Math.round(map.height / 2 - 37);
  const dispatch = (type, touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
  await dispatch('touchStart', [{ x, y }]);
  await dispatch('touchMove', [{ x: x + 72, y }]);
  assert.match(await page.locator('#draft-total').textContent(), /склад −2 кл/);
  await dispatch('touchEnd', []);
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles.filter(tile => tile.order === 'wall').length, 3);
  assert.deepEqual(C.stockpileCells(saved, root + 3), [root + 3]);
  await tap(page, 'Готово');
  assert.equal(await page.locator('#map-tip').isVisible(), false);
});

test('the mouse wheel scrolls the build catalog without Shift only while hovering it', async t => {
  const page = await mobile(t, fixture, true);
  await page.getByRole('button', { name: 'Стройка', exact: true }).click();
  const tools = page.locator('#build-tools');
  await page.evaluate(() => {
    window.mapWheels = 0;
    document.getElementById('world').addEventListener('wheel', () => window.mapWheels++);
  });
  await tools.locator('button').first().hover();
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => document.getElementById('build-tools').scrollLeft > 0);
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => document.getElementById('build-tools').scrollLeft === 0);
  assert.equal(await page.evaluate(() => window.mapWheels), 0);
  await page.mouse.move(550, 300);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => window.mapWheels === 1);
  assert.equal(await tools.evaluate(row => row.scrollLeft), 0);
});

test('construction categories show separate room parts and hide ready-made buildings', async t => {
  const page = await mobile(t);
  await tap(page, 'Стройка');
  const tools = page.locator('#build-tools');
  assert.equal((await tools.getByRole('button').all()).length, 15);
  const names = [];
  for (const group of ['Конструкции', 'Мебель', 'Хозяйство', 'Зоны', 'Приказы']) {
    await page.locator('#build-categories').getByRole('button', { name: group, exact: true }).tap();
    names.push(...await tools.getByRole('button').evaluateAll(cards => cards.map(card => card.getAttribute('aria-label'))));
  }
  for (const name of ['Деревянная стена', 'Деревянная дверь', 'Дощатый пол', 'Платформа на воде', 'Кровать', 'Спальное место', 'Складская полка', 'Обеденный стол', 'Лавка',
    'Больничная кровать', 'Плита для готовки', 'Складская зона', 'Посевная зона', 'Деревянная ограда', 'Калитка',
    'Метка загона', 'Плетёный заслон', 'Крыша', 'Снять пол', 'Снять крышу', 'Обогреватель', 'Охладитель']) assert.ok(names.includes(name), name);
  assert.equal(names.some(name => /Хижина|Амбар|Лазарет|4×4/.test(name)), false);

  await tap(page, 'Мебель');
  await tap(page, 'Обеденный стол');
  await page.touchscreen.tap(195, 313);
  await tap(page, 'Готово');
  await tap(page, 'Стройка');
  await tap(page, 'Лавка');
  await page.touchscreen.tap(231, 313);
  await tap(page, 'Готово');
  await page.reload();
  const { state } = await snapshot(page);
  const table = C.home - 3 * C.W, bench = table + 1;
  assert.equal(state.tiles[table].order, 'table');
  assert.equal(state.tiles[bench].order, 'bench');
  assert.deepEqual(C.buildingCells(state, table), [table, table + C.W]);
  assert.deepEqual(C.buildingCells(state, bench), [bench]);
});

test('touch builds a fenced pen and an animal handler leads a goat through the gate', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const goat = state.animals.find(animal => animal.kind === 'goat');
  goat.pos = goat.from = goat.origin = C.home + C.W;
  state.animals = [goat];
  state.stock.wood = 40;
  state.speed = 6;
  const page = await mobile(t, { state, meta });
  const client = await page.context().newCDPSession(page);
  const livestock = async () => {
    await tap(page, 'Меню');
    await tap(page, /^Домашние животные/);
  };
  await livestock();
  await tap(page, 'Разметить ограду');
  assert.equal(await page.getByRole('button', { name: 'Контур ограды' }).getAttribute('aria-pressed'), 'true');
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 159, y: 277 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 304, y: 386 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await tap(page, 'Готово');
  await livestock();
  await tap(page, 'Поставить калитку');
  await page.touchscreen.tap(195, 386);
  await tap(page, 'Готово');
  await livestock();
  await tap(page, 'Поставить метку загона');
  await page.touchscreen.tap(231, 350);
  const marker = C.home - 2 * C.W + 1;
  let saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[C.home - C.W].order, 'fenceGate');
  assert.equal(saved.tiles[marker].order, 'pen');
  assert.equal(saved.tiles.filter(tile => C.blueprint(tile) === 'fence').length, 13);

  await tap(page, 'Походы');
  await tap(page, /^Живность и рудники/);
  await tap(page, /^Дикая коза/);
  await tap(page, /^Приручить/);
  await page.locator('#center').tap();
  await page.evaluate(() => {
    const g = document.querySelector('#world').getContext('2d'), stroke = g.stroke.bind(g);
    g.stroke = (...args) => { if (g.strokeStyle === '#d3b786') window.sawLead = true; stroke(...args); };
  });
  await tap(page, 'Запустить время');
  await page.waitForFunction(pos => {
    const { state } = JSON.parse(localStorage.getItem('amber-hollow-v1'));
    return window.sawLead && state.animals.some(animal => animal.pen === pos);
  }, marker, { timeout: gameWait(12000) });
  await tap(page, 'Пауза');
  saved = (await snapshot(page)).state;
  assert.ok(C.penInfo(saved, marker).cells.has(saved.animals[0].pos));
  assert.equal(C.penInfo(saved, marker).capacity, 1);
  await page.reload();
  await livestock();
  await tap(page, /^Домашняя коза/);
  await tap(page, 'Открыть загон');
  // The footprint encloses six tiles. The berry bush inside the fence survives the build.
  assert.equal(C.penInfo(saved, marker).region.size, 6);
  assert.equal(saved.tiles[C.home - 3 * C.W + 2].variant, 5);
  await page.getByText('1 / 1 животных · 5 кл.', { exact: true }).waitFor();
});

test('a map double click selects matching visible buildings and the roof toggle controls the roof layer', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const first = C.home + C.W, second = first + 1, different = first + 2;
  const distant = first + 14;
  for (const pos of [first, second, distant]) state.tiles[pos] = { type: 'wall', variant: 0 };
  state.tiles[different] = { type: 'door', variant: 0 };
  state.roofs = { [second]: true };
  state.animals = [];
  const page = await mobile(t, { state, meta }, true);
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      const { x, y, scale } = args[2], options = args[13];
      window.mapRender = { x, y, step: ColonyArt.T * scale, roofs: options?.showRoofs,
        tiles: [...(options?.objectSelection?.tiles ?? [])] };
      return render(...args);
    };
  });
  await page.waitForFunction(() => window.mapRender);
  const { x, y, step } = await page.evaluate(() => window.mapRender);
  await page.mouse.dblclick(x + (first % C.W + .5) * step, y + (Math.floor(first / C.W) + .5) * step);
  await page.waitForFunction(() => window.mapRender.tiles.length > 0);
  assert.deepEqual((await page.evaluate(() => window.mapRender.tiles)).sort((a, b) => a - b), [first, second]);
  await page.getByRole('heading', { name: 'Выделено · 2' }).waitFor();
  await page.getByRole('button', { name: 'Показать крыши' }).click();
  await page.waitForFunction(() => window.mapRender.roofs === true);
  await page.getByRole('button', { name: 'Скрыть крыши' }).click();
  await page.waitForFunction(() => window.mapRender.roofs === false);
});

test('double click and double tap can give one berry order to matching visible bushes', async t => {
  for (const [desktop, title] of [[true, 'mouse'], [false, 'touch']]) await t.test(title, async t => {
    const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
    const camp = C.campPosition(state), first = camp - C.W, second = first + 1, bare = first + 2;
    const distant = first + 18;
    for (let dy = -16; dy <= 16; dy++) for (let dx = -17; dx <= 19; dx++) {
      state.tiles[camp + dx + dy * C.W] = { type: 'grass', variant: 0 };
    }
    for (const pos of [first, second, bare, distant]) state.tiles[pos].variant = 5;
    state.tiles[bare].bareUntil = 120;
    state.animals = []; state.piles = []; state.stacks = [];
    const page = await mobile(t, { state, meta }, desktop);
    await page.evaluate(() => {
      const render = ColonyArt.render;
      ColonyArt.render = (...args) => {
        const { x, y, scale } = args[2];
        window.berryCamera = { x, y, step: ColonyArt.T * scale };
        render(...args);
      };
    });
    await page.waitForFunction(() => window.berryCamera);
    const { x, y, step } = await page.evaluate(() => window.berryCamera);
    const point = [x + (first % C.W + .5) * step, y + (Math.floor(first / C.W) + .5) * step];
    if (desktop) await page.mouse.dblclick(...point);
    else {
      await page.touchscreen.tap(...point);
      await page.touchscreen.tap(...point);
    }
    await page.getByRole('heading', { name: 'Выделено · 3' }).waitFor();
    const berries = page.getByRole('button', { name: 'Собрать ягоды Доступно · 2' });
    await berries.click();
    const { tiles } = (await snapshot(page)).state;
    assert.deepEqual([first, second, bare, distant].map(pos => tiles[pos].order), ['forage', 'forage', undefined, undefined]);
  });
});

test('a floor gesture fills a rectangular area', async t => {
  const page = await mobile(t);
  await tap(page, 'Стройка');
  await tap(page, /^Дощатый пол/);
  const map = await page.locator('#world').boundingBox();
  const client = await page.context().newCDPSession(page);
  const x = Math.round(map.width / 2), y = Math.round(map.height / 2 - 72);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{x, y}] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{x: x + 36, y: y + 36}] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const s = (await snapshot(page)).state;
  assert.equal(s.tiles.filter(tile => tile.order === 'floor').length, 4);
});

test('the dock plans a perimeter, prioritizes a blueprint and cancels the whole area', async t => {
  const state = C.create(711);
  state.stock.wood = 11;
  for (let y = 1; y <= 3; y++) for (let x = 0; x <= 2; x++) {
    state.tiles[C.home - y * C.W + x].type = 'grass';
  }
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await tap(page, 'Стройка');
  const palette = page.locator('#build-palette');
  const bounds = await palette.boundingBox();
  assert.ok(bounds.height < 185 && bounds.y > 620);
  assert.equal(await page.locator('#sheet').isVisible(), false);
  await tap(page, 'Деревянная стена');
  await tap(page, 'Контур стен');
  assert.equal(await page.getByRole('button', { name: 'Контур стен' }).getAttribute('aria-pressed'), 'true');
  const client = await page.context().newCDPSession(page);
  const dispatch = (type, touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
  const begin = { x: 195, y: 313 }, end = { x: 265, y: 386 };
  await page.evaluate(() => {
    const engine = Colony.forMap(1), place = engine.placementCells;
    window.placementChecks = 0;
    engine.placementCells = (...args) => {
      window.placementChecks++;
      return place(...args);
    };
  });
  const drag = async preview => {
    await dispatch('touchStart', [begin]);
    await dispatch('touchMove', [end]);
    if (preview) {
      assert.match(await page.locator('#draft-total').textContent(), /8 клеток · до 16 древесины · не хватает 5/);
      const checks = await page.evaluate(() => window.placementChecks);
      await dispatch('touchMove', [{ x: end.x + 2, y: end.y + 1 }]);
      assert.equal(await page.evaluate(() => window.placementChecks), checks);
    }
    await dispatch('touchEnd', []);
  };
  await drag(true);
  let saved = (await snapshot(page)).state;
  assert.equal(saved.tiles.filter(tile => C.blueprint(tile) === 'wall').length, 8);
  assert.equal(saved.stock.wood, 11);
  assert.equal(saved.tiles[C.home - 2 * C.W + 1].order, undefined);
  await tap(page, 'Готово');
  await tap(page, 'Стройка');
  await tap(page, 'Очередь');
  await page.getByRole('button', { name: /^Деревянная стена/ }).first().tap();
  await tap(page, 'Сделать срочным');
  assert.ok((await snapshot(page)).state.tiles.some(tile => tile.urgent));
  await tap(page, 'Закрыть');
  await tap(page, 'Стройка');
  await tap(page, 'Приказы');
  await tap(page, 'Отмена чертежей');
  await tap(page, 'Центрировать карту');
  await drag(false);
  saved = (await snapshot(page)).state;
  assert.equal(saved.tiles.filter(tile => C.blueprint(tile) === 'wall' || tile.urgent).length, 0);
});

test('ordinary river water can be marked for fishing from its cell and the order palette', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const camp = C.campPosition(state), river = camp - 2 * C.W;
  for (const pos of [river, river + 1]) state.tiles[pos] = { type: 'water', variant: 0 };
  for (const pos of [river + C.W, river + C.W + 1]) state.tiles[pos] = { type: 'grass', variant: 0 };
  const page = await mobile(t, { state, meta });
  await page.touchscreen.tap(195, 349);
  await page.getByText('Улов · 4 порции пищи.').waitFor();
  await tap(page, 'Отправить на рыбалку');
  await tap(page, 'Стройка');
  await tap(page, 'Приказы');
  await tap(page, 'Рыбалка');
  await page.touchscreen.tap(231, 349);
  await tap(page, 'Готово');
  await page.reload();
  const saved = (await snapshot(page)).state;
  for (const pos of [river, river + 1]) {
    assert.equal(saved.tiles[pos].type, 'water');
    assert.equal(saved.tiles[pos].order, 'fish');
  }
});

test('the map directory jumps to the pond and queues a fishing job by touch', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const site = C.landmarkPosition(C.landmarks.find(site => site.id === 'pond'));
  discover(state, site);
  const page = await mobile(t, { state, meta });
  await tap(page, 'Походы');
  await tap(page, /^Тростниковый пруд/);
  await page.locator('#map-tip').getByText('Тростниковый пруд', {exact: true}).waitFor();
  const map = await page.locator('#world').boundingBox();
  await page.touchscreen.tap(map.width / 2, map.height / 2);
  await page.getByRole('heading', {name: 'Рыбное место'}).waitFor();
  await tap(page, 'Отправить на рыбалку');
  assert.equal((await snapshot(page)).state.tiles[site].order, 'fish');
});

test('the material inventory opens the wildlife directory and marks a hunt, an ore vein and ordinary stone', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const rock = C.home - C.W;
  state.tiles[rock].type = 'rock';
  const page = await mobile(t, { state, meta });
  await tap(page, /Открыть запасы материалов/);
  await page.getByRole('heading', { name: 'Запасы материалов' }).waitFor();
  await page.getByText(/^Запас еды · около /).waitFor();
  await page.getByText('Железная руда', { exact: true }).waitFor();
  await tap(page, 'Живность и рудники');
  await page.getByRole('button', { name: /^Заяц/ }).first().tap();
  await tap(page, /^Отметить для охоты/);
  assert.ok((await snapshot(page)).state.animals.some(animal => animal.kind === 'rabbit' && animal.order === 'hunt'));
  await tap(page, 'Походы');
  await tap(page, /^Живность и рудники/);
  await tap(page, /^Медные жилы/);
  await page.getByRole('heading', { name: 'Медная жила' }).waitFor();
  await tap(page, 'Добыть медную руду');
  assert.ok((await snapshot(page)).state.tiles.some(tile => tile.order === 'mineCopper'));
  await tap(page, /Открыть запасы материалов/);
  await tap(page, 'Живность и рудники');
  await tap(page, /^Каменные залежи/);
  await page.getByRole('heading', { name: 'Камень', exact: true }).waitFor();
  await tap(page, 'Добыть камень');
  assert.equal((await snapshot(page)).state.tiles[rock].order, 'mineRock');
});

test('a tree or a bush already marked for harvest offers construction in the tile menu', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const tree = C.home - C.W, bush = tree + 1;
  state.tiles[tree] = { type: 'tree', variant: 0 };
  state.tiles[bush] = { type: 'grass', variant: 5 };
  assert.ok(C.setOrder(state, tree, 'wood'));
  assert.ok(C.setOrder(state, bush, 'forage'));
  const page = await mobile(t, { state, meta });
  for (const [pos, x, order] of [[tree, 195, 'wood'], [bush, 231, 'clearPlants']]) {
    await page.touchscreen.tap(x, 386);
    await tap(page, 'Выбрать постройку');
    await tap(page, /^Деревянная стена/);
    const tile = (await snapshot(page)).state.tiles[pos];
    assert.equal(tile.order, order);
    assert.equal(C.blueprint(tile), 'wall');
  }
});

test('dragging a wall across trees and berry bushes previews and saves the clearance', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const tree = C.home - C.W, bush = tree + 1;
  state.tiles[tree] = { type: 'tree', variant: 0 };
  state.tiles[bush] = { type: 'grass', variant: 5 };
  assert.ok(C.setOrder(state, bush, 'forage'));
  const page = await mobile(t, { state, meta });
  await tap(page, 'Стройка');
  await tap(page, 'Деревянная стена');
  const client = await page.context().newCDPSession(page);
  const dispatch = (type, touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
  await dispatch('touchStart', [{ x: 195, y: 386 }]);
  await dispatch('touchMove', [{ x: 231, y: 386 }]);
  assert.match(await page.locator('#draft-total').textContent(), /2 клетки.*под срез 2/);
  await dispatch('touchEnd', []);
  await page.keyboard.press('Escape');
  await page.reload();
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[tree].order, 'wood');
  assert.equal(saved.tiles[bush].order, 'clearPlants');
  assert.ok([tree, bush].every(pos => C.blueprint(saved.tiles[pos]) === 'wall'));
  await page.touchscreen.tap(231, 386);
  await page.getByText('В очереди · Деревянная стена', { exact: true }).waitFor();
  await page.getByText('Перед стройкой поселенцы расчистят клетку от растений.', { exact: true }).waitFor();
  await tap(page, 'Снять задание');
  const cancelled = (await snapshot(page)).state;
  assert.equal(C.berryBush(cancelled.tiles[bush]), true);
  assert.equal(C.blueprint(cancelled.tiles[bush]), null);
  assert.equal(C.blueprint(cancelled.tiles[tree]), 'wall');
});

test('a phone player can clear a berry bush through Orders and cut wild herbs from their cell', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const bush = C.home - C.W, herbs = bush + 1;
  state.tiles[bush] = { type: 'grass', variant: 5 };
  state.tiles[herbs] = { type: 'wildHerbs', variant: 0 };
  const page = await mobile(t, { state, meta });
  await tap(page, 'Стройка');
  await tap(page, 'Приказы');
  await tap(page, 'Расчистить с корнем');
  await page.touchscreen.tap(195, 386);
  assert.equal((await snapshot(page)).state.tiles[bush].order, 'clearPlants');
  await page.keyboard.press('Escape');
  await page.touchscreen.tap(231, 386);
  await page.getByRole('heading', { name: 'Дикие травы' }).waitFor();
  await tap(page, 'Расчистить с корнем');
  assert.equal((await snapshot(page)).state.tiles[herbs].order, 'clearPlants');
});

test('a phone player can order a water platform directly from the bank', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const pos = C.home - C.W;
  state.tiles[pos] = { type: 'water', variant: 0 };
  const page = await mobile(t, { state, meta });
  await page.touchscreen.tap(195, 386);
  await tap(page, /^Построить платформу/);
  assert.equal((await snapshot(page)).state.tiles[pos].order, 'platform');
});

test('Chop Wood in Orders marks trees by touch drag and has a keyboard shortcut', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const first = C.home - C.W, second = first + 2, third = first + 3;
  for (const pos of [first, second, third]) state.tiles[pos] = { type: 'tree', variant: 0 };
  state.tiles[first + 1] = { type: 'grass', variant: 5 };
  const page = await mobile(t, { state, meta });
  await tap(page, 'Стройка');
  await tap(page, 'Приказы');
  await tap(page, 'Срубить дерево');
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 386 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 268, y: 386 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(({ key, first, second }) => {
    const saved = Colony.unpackState(JSON.parse(localStorage.getItem(key)).state);
    return saved.tiles[first].order === 'wood' && saved.tiles[second].order === 'wood';
  }, { key, first, second });
  const before = (await snapshot(page)).state.tiles;
  assert.equal(before[first].order, 'wood');
  assert.equal(before[second].order, 'wood');
  assert.equal(before[first + 1].order, undefined);
  await page.keyboard.press('Escape');
  await page.keyboard.press('KeyH');
  await page.touchscreen.tap(304, 386);
  assert.equal((await snapshot(page)).state.tiles[third].order, 'wood');
});

test('berry orders skip bare bushes, and crop growth updates while the tile is open', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const bush = C.home - C.W, bare = bush + 1, other = bush + 2, field = bush - C.W;
  for (const pos of [bush, bare, other]) state.tiles[pos] = { type: 'grass', variant: 5 };
  state.tiles[bare].bareUntil = 120;
  state.tiles[field] = { type: 'field', biome: 'meadow', variant: 0, cropStart: 0, cropNeed: 200 };
  state.animals = [];
  state.speed = 3;
  const page = await mobile(t, { state, meta });
  await tap(page, 'Стройка');
  await tap(page, 'Приказы');
  await tap(page, 'Собирать ягоды');
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 386 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 268, y: 386 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(({ key, bush, other }) => {
    const saved = Colony.unpackState(JSON.parse(localStorage.getItem(key)).state);
    return saved.tiles[bush].order === 'forage' && saved.tiles[other].order === 'forage';
  }, { key, bush, other });
  const { tiles } = (await snapshot(page)).state;
  assert.deepEqual([bush, bare, other].map(pos => tiles[pos].order), ['forage', undefined, 'forage']);
  await tap(page, 'Готово');
  await page.touchscreen.tap(231, 386);
  assert.ok(await page.getByRole('button', { name: 'Собрать ягоды' }).isDisabled());
  await page.keyboard.press('Escape');
  await page.touchscreen.tap(195, 350);
  await page.getByText('Посеяно · 0%', { exact: true }).waitFor();
  await tap(page, 'Запустить время');
  await page.getByText(/^Появились всходы · /).waitFor();
  await page.getByText(/^Набирает силу · /).waitFor();
  await page.getByText('Урожай готов к сбору', { exact: true }).waitFor();
});

test('the touch build menu and pantry lead to a cooking stove that cooks the last ingredient', async t => {
  const state = C.create(711, C.emptyMeta(), { scenario: 'pioneers' });
  const builder = state.colonists.find(person => person.job === 'build');
  const pos = C.home - C.W;
  const wing = pos - C.W, far = pos - 2 * C.W;
  state.tiles[wing].type = 'grass';
  state.tiles[far].type = 'grass';
  state.tiles[C.home].type = 'sleepSpot';
  for (const person of state.colonists) if (person !== builder) person.dead = true;
  for (const job of Object.keys(C.workTypes)) if (job !== 'build' && job !== 'cook') C.setWorkPriority(state, builder.id, job, 0);
  builder.pos = builder.from = C.home;
  state.stock.food = 1;
  state.stacks.find(stack => stack.key === 'food').amount = 1;
  state.speed = 3;

  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await tap(page, 'Стройка');
  await tap(page, 'Хозяйство');
  assert.match(await page.getByRole('button', { name: 'Плита для готовки', exact: true }).innerText(), /6 древесины/);
  await tap(page, /Открыть запасы материалов/);
  await tap(page, /^Поставить плиту для готовки/);
  const map = await page.locator('#world').boundingBox();
  await tap(page, 'Повернуть');
  await page.touchscreen.tap(map.width / 2, map.height / 2 - 30);
  assert.equal((await snapshot(page)).state.tiles[pos].order, undefined);
  await tap(page, 'Повернуть');
  await tap(page, 'Повернуть');
  await page.touchscreen.tap(map.width / 2, map.height / 2 - 30);
  const planned = (await snapshot(page)).state;
  assert.equal(planned.tiles[pos].order, 'kitchen');
  assert.equal(planned.tiles[pos].orderRotation, 3);
  assert.deepEqual(C.kitchenCells(planned, pos), [pos, wing, far]);

  await tap(page, /Открыть запасы материалов/);
  await tap(page, 'Найти плиту для готовки');
  await page.getByText('В очереди · Плита для готовки').waitFor();
  const clockStart = new Date('2025-01-01T00:00:00Z');
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  await tap(page, 'Запустить время');
  const cooked = page.getByText('Сырая еда: 0 · Готовые блюда: 1 / 1', { exact: true });
  for (let i = 0; i < 75 && !(await cooked.isVisible()); i++) await page.clock.runFor(gameWait(310));
  assert.ok(await cooked.isVisible());
  await tap(page, 'Пауза');
  const done = (await snapshot(page)).state;
  assert.equal(done.tiles[pos].type, 'kitchen');
  assert.equal(done.tiles[wing].type, 'kitchenPart');
  assert.equal(done.tiles[far].type, 'kitchenPart');
  assert.equal(C.mealCount(done), 1);
  assert.ok(done.piles.some(pile => pile.key === 'meal' && pile.amount === 1));
  assert.equal(done.stock.wood, state.stock.wood - C.builds.kitchen.cost);
  assert.equal(done.colonists.find(person => person.id === builder.id).skills.cook.xp, 2);
});

test('selecting the far kitchen cell opens Build Copy and preserves its orientation', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const source = C.home - C.W, copy = source + 2;
  for (const anchor of [source, copy]) for (let offset = 0; offset < 3; offset++) state.tiles[anchor - offset * C.W].type = 'grass';
  assert.ok(C.setOrder(state, source, 'kitchen', 3));
  const page = await mobile(t, { state, meta }, true);
  await page.mouse.click(550, 231);
  await page.getByText('В очереди · Плита для готовки').waitFor();
  await page.keyboard.press('KeyB');
  await page.mouse.click(656, 337);
  const saved = (await snapshot(page)).state;
  assert.deepEqual(C.kitchenCells(saved, copy), [copy, copy - C.W, copy - 2 * C.W]);
  assert.equal(saved.tiles[copy].orderRotation, 3);
  assert.equal(saved.tiles[copy].delivered, undefined);
});

test('a double portion draws a readable perk callout on the mobile map', async t => {
  const state = C.create(711), cook = state.colonists[0];
  const pos = C.home - C.W;
  state.tiles[pos].type = 'kitchen';
  state.colonists[1].dead = state.colonists[2].dead = true;
  cook.pos = C.home;
  cook.perks.push('doubleDish');
  cook.task = { job: 'cook', pos, path: [], work: 2 };
  state.rng = 2000;
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await page.evaluate(() => {
    window.drawnLabels = new Set();
    const context = document.getElementById('world').getContext('2d');
    const fillText = context.fillText.bind(context);
    context.fillText = (label, ...args) => { window.drawnLabels.add(label); fillText(label, ...args); };
  });
  await tap(page, 'Запустить время');
  await page.waitForFunction(() => window.drawnLabels.has('Две миски!'));
  await tap(page, 'Пауза');
  assert.equal(C.mealCount((await snapshot(page)).state), 2);
});

test('a phone player can use either cell of a legacy two-cell kitchen', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const kitchen = C.home - C.W, wing = kitchen - C.W;
  Object.assign(state.tiles[kitchen], { type: 'kitchen', rotation: 3 });
  Object.assign(state.tiles[wing], { type: 'kitchenPart', kitchenLink: 3 });
  const page = await mobile(t, { state, meta });
  await page.touchscreen.tap(195, 350);
  await tap(page, '2 на человека');
  await page.getByText(/Готовые блюда: 0 \/ 6/).waitFor();
  assert.equal((await snapshot(page)).state.tiles[kitchen].mealPolicy, 'reserve');
  await page.reload();
  await page.touchscreen.tap(195, 386);
  assert.equal(await page.getByRole('button', { name: '2 на человека' }).getAttribute('aria-pressed'), 'true');
  await tap(page, 'Готовка выключена');
  await page.getByText('Готовка приостановлена.').waitFor();
  const saved = (await snapshot(page)).state;
  assert.equal(saved.tiles[kitchen].mealPolicy, 'paused');
  assert.deepEqual(C.kitchenCells(saved, kitchen), [kitchen, wing]);
});

test('stove and butcher table animate at their centers after rotation, with a still reduced-motion pose', async t => {
  const page = await mobile(t);
  const samples = await page.evaluate(() => {
    const C = Colony.forMap(1), A = ColonyArt;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const g = canvas.getContext('2d');
    const results = [];
    for (const rotation of [0,1,2,3]) for (const job of ['cook','butcher']) {
      const type = job === 'cook' ? 'kitchen' : 'butcherTable';
      const meta = Colony.emptyMeta(), s = Colony.create(711,meta,{mapVersion:1});
      s.tick = 8; s.pause = false; s.animals = []; s.piles = []; s.stacks = [];
      s.colonists.length = 1;
      const pos = C.home, person = s.colonists[0];
      for (let y=-4;y<=4;y++) for (let x=-4;x<=4;x++) s.tiles[pos + y*C.W + x] = {type:'grass',variant:0};
      const cells = C.buildingFootprint(pos,type,rotation);
      s.tiles[pos] = {type,rotation,variant:0};
      for (const cell of cells.slice(1)) s.tiles[cell] = {type:job === 'cook' ? 'kitchenPart' : 'buildingPart', partOf:pos};
      person.pos = person.from = C.productionCell(s,pos);
      person.task = {job,pos,path:[],work:0};
      if (job === 'cook') person.task.input = {virtual:true,amount:1};
      else person.carry = {key:'carcass-boar',amount:1};
      C.advance(s,meta);
      const center = cells[1];
      const view = { x:128-(center%C.W+.5)*A.T*3, y:128-(Math.floor(center/C.W)+.5)*A.T*3,scale:3 };
      const frame = (blend,reduce) => {
        A.render(canvas,s,view,500,blend,null,null,null,[],[],[],reduce,'story',{lighting:false,ambientMotion:false});
        return String(g.getImageData(77,65,102,62).data);
      };
      results.push({ job:C.workActivity(s)[0]?.job, rotation, motion:frame(.31,false)!==frame(.72,false),
        still:frame(.31,true)===frame(.72,true) });
    }
    return results;
  });
  assert.equal(samples.length,8);
  for (const [i, sample] of samples.entries()) {
    assert.equal(sample.job,i%2 ? 'butcher' : 'cook');
    assert.ok(sample.motion && sample.still, JSON.stringify(sample));
  }
});

test('work makes the target move and keeps a still pose in reduced motion', async t => {
  const page = await mobile(t);
  const result = await page.evaluate(() => {
    const meta = Colony.emptyMeta(), state = Colony.create(711, meta, { mapVersion: 1 });
    const C = Colony.forMap(state.mapVersion), A = ColonyArt;
    const [woodcutter, cook] = state.colonists;
    state.colonists = [woodcutter, cook];
    state.animals = []; state.piles = []; state.stacks = [];
    for (let dy = -3; dy <= 3; dy++) for (let dx = -4; dx <= 4; dx++) {
      state.tiles[C.home + dy * C.W + dx] = { type: 'grass', variant: 0 };
    }
    const tree = C.home - 2, stove = C.home + 2;
    state.tiles[tree] = { type: 'tree', variant: 1, biome: 'pinewood' };
    state.tiles[stove] = { type: 'kitchen', variant: 0 };
    woodcutter.pos = C.home - 1;
    cook.pos = C.productionCell(state, stove);
    woodcutter.task = { job: 'wood', pos: tree, path: [], work: 0 };
    cook.task = { job: 'cook', pos: stove, path: [], work: 0, input: { virtual: true, amount: 1 } };
    state.pause = false;
    C.advance(state, meta);

    const canvas = document.createElement('canvas'), scale = 2;
    canvas.width = 352; canvas.height = 192;
    const g = canvas.getContext('2d');
    const view = { x: 176 - (C.home % C.W + .5) * A.T * scale,
      y: 112 - (Math.floor(C.home / C.W) + .5) * A.T * scale, scale };
    const sample = (blend, reduced) => {
      A.render(canvas, state, view, 500, blend, null, null, null, [], [], [], reduced);
      return [80, 272].map(x => String(g.getImageData(x - 24, 43, 48, 86).data));
    };
    const start = sample(.12, false), strike = sample(.57, false);
    const quiet = sample(.12, true), quietLater = sample(.57, true);
    return {
      jobs: C.workActivity(state).map(work => work.job).sort(),
      moves: start.map((frame, i) => frame !== strike[i]),
      still: quiet.map((frame, i) => frame === quietLater[i])
    };
  });
  assert.deepEqual(result, { jobs: ['cook', 'wood'], moves: [true, true], still: [true, true] });
});

test('a woodcutting impact waits for the axe to land even across a pause', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const [worker, ...others] = state.colonists;
  for (const person of others) person.dead = true;
  worker.pos = worker.from = C.home;
  const tree = C.home - 1;
  state.tiles[tree] = { type: 'tree', order: 'wood', variant: 1, biome: 'pinewood' };
  worker.task = { job: 'wood', pos: tree, path: [], work: 0 };
  const page = await mobile(t, { state, meta });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      if (args[10].some(effect => effect.axe && effect.kind === 'hit')) window.axeContact ??= args[4];
      render(...args);
    };
  });
  const tick = C.tickDuration(state), play = page.locator('#play');
  await play.evaluate(button => button.click());
  await page.clock.runFor(tick * 1.22);
  await play.evaluate(button => button.click());
  await page.clock.runFor(tick);
  assert.equal(await page.evaluate(() => window.axeContact), undefined);
  await play.evaluate(button => button.click());
  await page.clock.runFor(tick * .27);
  const contact = await page.evaluate(() => window.axeContact);
  assert.ok(contact >= .39 && contact < .46, `axe contact at phase ${contact}`);
});

test('a rabbit hunt keeps the windup, strike and fall without an attack arc', async t => {
  const state = C.create(711), hunter = state.colonists[0];
  const rabbit = state.animals.find(animal => animal.kind === 'rabbit');
  hunter.pos = hunter.from = C.home;
  state.colonists[1].dead = state.colonists[2].dead = true;
  rabbit.pos = rabbit.from = rabbit.origin = C.home + 1;
  assert.ok(C.orderAnimal(state, rabbit.id, 'hunt'));
  hunter.task = { job: 'hunt', pos: rabbit.pos, animal: rabbit.id, path: [], work: 0 };
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await page.evaluate(() => {
    const render = ColonyArt.render, arcs = new Set();
    const context = document.getElementById('world').getContext('2d');
    const arc = context.arc.bind(context);
    context.arc = (x, y, radius, ...args) => {
      if (radius === 11) arcs.add(context.lineWidth);
      arc(x, y, radius, ...args);
    };
    window.huntAnimations = { arcs, windup:false, strike:false, fallen:false };
    ColonyArt.render = (canvas, state, view, now, blend, selected, target, placing, draft, valid, effects, ...rest) => {
      render(canvas, state, view, now, blend, selected, target, placing, draft, valid, effects, ...rest);
      if (effects.some(event => event.kind === 'windup')) window.huntAnimations.windup = true;
      if (effects.some(event => event.kind === 'meleeHit')) window.huntAnimations.strike = true;
      if (effects.some(event => event.fallen?.kind === 'rabbit')) window.huntAnimations.fallen = true;
    };
  });
  await tap(page, 'Запустить время');
  await page.waitForFunction(() => window.huntAnimations.fallen && window.huntAnimations.strike && window.huntAnimations.windup);
  assert.deepEqual(await page.evaluate(() => [...window.huntAnimations.arcs]), []);
  await tap(page, 'Пауза');
  assert.ok((await snapshot(page)).state.animals.find(animal => animal.id === rabbit.id).returnAt);
});

test('touch can hunt a boar, store its carcass and build a butcher table from the carcass card', async t => {
  const state = C.create(711), hunter = state.colonists[0];
  const boar = state.animals.find(animal => animal.kind === 'boar');
  hunter.pos = hunter.from = C.home;
  state.colonists[1].dead = state.colonists[2].dead = true;
  boar.pos = boar.from = boar.origin = C.home + 1;
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await tap(page, 'Стройка');
  await page.locator('#build-categories').getByRole('button', { name: 'Зоны', exact: true }).tap();
  await tap(page, /^Складская зона$/);
  await page.touchscreen.tap(195, 386);
  assert.equal((await snapshot(page)).state.tiles[C.home - C.W].stockpile, true);
  await tap(page, 'Готово');
  await tap(page, 'Походы');
  await tap(page, /^Живность и рудники/);
  await page.getByRole('button', { name: /^Кабан/ }).first().tap();
  await tap(page, /^Отметить для охоты/);
  await tap(page, 'Скорость 1×');
  await tap(page, 'Запустить время');
  const carcassInStorage = async () => (await snapshot(page)).state.stacks.find(stack => stack.pos === C.home - C.W);
  let stored;
  for (let i = 0; i < 250 && !stored; i++) {
    await page.clock.runFor(gameWait(64));
    stored = await carcassInStorage();
  }
  assert.ok(stored);
  await page.locator('#play').evaluate(button => button.click());
  assert.equal(stored.key, 'carcass-boar');
  assert.equal(stored.amount, 1);
  assert.ok(stored.wear > 0);
  await page.locator('#center').tap();
  await page.touchscreen.tap(195, 386);
  await page.getByText('Хранится в ячейке').waitFor();
  await page.getByText('1 / 1 туша кабана', { exact: true }).waitFor();
  await page.getByText(/^Состояние · \d+% · до порчи/).waitFor();
  await tap(page, /^Поставить разделочный стол/);
  await page.touchscreen.tap(231, 386);
  const table = C.home - C.W + 1;
  assert.equal((await snapshot(page)).state.tiles[table].order, 'butcherTable');
  await page.evaluate(table => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      const state = args[1];
      if (state.piles.some(pile => pile.key === 'meat-boar')) window.butcheredBoar = true;
      window.butcherStatus = { tick: state.tick, pause: state.pause, pending: state.offers, task: state.colonists[0].task,
        table: state.tiles[table].type, order: state.tiles[table].order, wood: state.stock.wood };
      render(...args);
    };
  }, table);
  await tap(page, 'Запустить время');
  for (let i = 0; i < 250 && !(await page.evaluate(() => window.butcheredBoar)); i++) {
    await page.clock.runFor(gameWait(64));
  }
  assert.ok(await page.evaluate(() => window.butcheredBoar), JSON.stringify(await page.evaluate(() => window.butcherStatus)));
  await page.locator('#play').evaluate(button => button.click());
  const butchered = (await snapshot(page)).state;
  assert.equal(butchered.tiles[C.home - C.W + 1].type, 'butcherTable');
  assert.equal(C.carcassCount(butchered), 0);
  assert.ok(butchered.piles.some(pile => pile.key === 'meat-boar' && pile.amount === 16));
  await page.touchscreen.tap(231, 386);
  await page.getByText('16 мяса кабана', { exact: true }).waitFor();
  await page.clock.resume();
  await tap(page, 'Запустить время');
  await page.waitForFunction(() => {
    const { state } = JSON.parse(localStorage.getItem('amber-hollow-v1'));
    return state.stacks.some(stack => stack.key === 'meat-boar');
  });
  await tap(page, 'Пауза');
  await page.locator('#food-supplies').tap();
  await page.getByText('Мясо кабана', { exact: true }).waitFor();
});

test('tapping a marked boar keeps the camera in place and refreshes its card during combat', async t => {
  const state = C.create(711), hunter = state.colonists[0];
  const boar = state.animals.find(animal => animal.kind === 'boar');
  hunter.pos = hunter.from = C.home;
  state.colonists[1].dead = state.colonists[2].dead = true;
  state.tiles[C.home + 1].type = 'grass';
  boar.pos = boar.from = boar.origin = C.home + 1;
  assert.ok(C.orderAnimal(state, boar.id, 'hunt'));
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      window.animalView = { camera: [view.x, view.y, view.scale], id: args.at(-1).animal };
      render(canvas, state, view, ...args);
    };
  });
  await page.waitForFunction(() => window.animalView);
  const camera = await page.evaluate(() => window.animalView.camera);
  const card = page.locator('#sheet');
  await page.touchscreen.tap(231, 422);
  await page.getByRole('heading', { name: 'Кабан', exact: true }).waitFor();
  await page.waitForFunction(id => window.animalView.id === id, boar.id);
  assert.deepEqual(await page.evaluate(() => window.animalView.camera), camera);
  assert.equal(await card.evaluate(dialog => dialog.matches(':modal')), false);
  await page.waitForTimeout(550);
  await page.getByText(/Здоровье 16 из 16/).waitFor();
  await tap(page, 'Закрыть');
  await tap(page, 'Запустить время');
  await page.touchscreen.tap(231, 422);
  await card.getByText('Готовится отбиваться').waitFor();
  await card.getByText(/Здоровье (12|8|4) из 16/).waitFor();
  await card.getByText(/Охота завершена/).waitFor();
  assert.equal(await card.isVisible(), true);
  assert.equal(await card.getByRole('button', { name: 'Снять задание' }).count(), 0);
});

test('the frontier directory takes a phone player to a new fishing site', async t => {
  const meta = C.emptyMeta(), initial = C.create(711, meta, { mapVersion: 2 });
  discover(initial, initial.frontierSites.willow);
  const page = await mobile(t, { state: initial, meta });
  await page.evaluate(() => {
    const render = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      const pos = state.frontierSites.willow;
      window.fishingPoint = {
        x: view.x + (pos % Colony.W + .5) * ColonyArt.T * view.scale,
        y: view.y + (Math.floor(pos / Colony.W) + .5) * ColonyArt.T * view.scale
      };
      render(canvas, state, view, ...args);
    };
  });
  await tap(page, 'Походы');
  await tap(page, /^Ивовая заводь/);
  await page.locator('#map-tip').getByText('Ивовая заводь', { exact: true }).waitFor();
  await page.waitForFunction(() => window.fishingPoint?.x > 0 && window.fishingPoint?.x < 390 &&
    window.fishingPoint?.y > 0 && window.fishingPoint?.y < 844);
  const point = await page.evaluate(() => window.fishingPoint);
  await page.touchscreen.tap(point.x, point.y);
  await page.getByRole('heading', { name: 'Рыбное место' }).waitFor();
  await tap(page, 'Отправить на рыбалку');
  const { state } = await snapshot(page);
  assert.equal(state.tiles[state.frontierSites.willow].order, 'fish');
});

test('a phone player can dispatch and recall settlers from a den patrol', async t => {
  const meta = C.emptyMeta(), initial = C.create(711, meta);
  discover(initial, initial.outposts.wolfRun.pos);
  const page = await mobile(t, { state: initial, meta });
  await tap(page, 'Походы');
  await tap(page, /^Волчий лог/);
  await page.getByRole('heading', { name: 'Волчий лог', exact: true }).waitFor();
  await tap(page, /^Ива.*Отправить в дозор/);
  await tap(page, /^Марта.*Отправить в дозор/);
  let { state } = await snapshot(page);
  assert.equal(state.colonists[0].patrol, state.outposts.wolfRun.pos);
  assert.equal(state.colonists[2].task.job, 'patrol');
  await tap(page, /^Ива.*Отозвать/);
  ({ state } = await snapshot(page));
  assert.equal(state.colonists[0].patrol, undefined);
  assert.equal(state.colonists[0].task.job, 'retreat');
  assert.equal(state.colonists[2].patrol, state.outposts.wolfRun.pos);
});

test('work assignments persist and a mining level focuses the worker and pauses for the animated choice', async t => {
  const state = C.create(711), miner = state.colonists[1], rock = C.home + 1;
  state.colonists[0].dead = state.colonists[2].dead = true;
  miner.pos = miner.from = C.home;
  miner.skills.mine.xp = C.xpTarget(1) - 1;
  miner.skills.forage.level = 2;
  state.offers.push({ id: miner.id, job: 'forage', level: 2, cards: ['satchel', 'pack', 'trailfood'] });
  state.tiles[rock].type = 'copperVein';
  assert.ok(C.setOrder(state, rock, 'mineCopper'));
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await tap(page, 'Работы');
  const high = page.getByRole('button', { name: 'Добыча · Высокий' });
  assert.ok((await high.boundingBox()).height >= 44);
  await high.tap();
  await tap(page, 'Рубка · Выключен');
  assert.equal(await high.getAttribute('aria-pressed'), 'true');
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await page.getByRole('button', { name: 'Работы' }).evaluate(button => button.click());
  assert.equal(await high.getAttribute('aria-pressed'), 'true');
  assert.equal((await snapshot(page)).state.colonists[1].work.wood, 0);
  await page.locator('#speed').evaluate(button => { button.click(); button.click(); });
  await page.locator('#play').evaluate(button => button.click());
  await page.evaluate(id => {
    const render = ColonyArt.render;
    ColonyArt.render = (...args) => {
      render(...args);
      const { x, y, scale } = args[2], state = args[1];
      const person = state.colonists.find(person => person.id === id), { W } = Colony.forMap(state.mapVersion);
      window.levelUpView = { tick: state.tick, selected: args[5], scale,
        x: Math.round(x) + (person.pos % W + .5) * ColonyArt.T * scale,
        y: Math.round(y) + (Math.floor(person.pos / W) + .5) * ColonyArt.T * scale };
    };
  }, miner.id);
  await page.clock.runFor(C.tickDuration(state) * 3 + 500);
  const sheet = page.locator('#sheet');
  assert.equal(await sheet.evaluate(dialog => dialog.matches(':modal')), true);
  assert.ok(await page.getByText('Добыча · уровень 2', { exact: true }).isVisible());
  const marker = page.locator('#level-up-marker');
  assert.match(await marker.textContent(), /Добыча.*Ур\. 2/);
  const focus = await page.evaluate(() => window.levelUpView);
  assert.equal(focus.selected, miner.id);
  assert.ok(Math.abs(focus.x - 195) < 3);
  assert.ok(focus.y > 105 && focus.y < (await sheet.boundingBox()).y);
  const cards = sheet.locator('.perk-options button');
  assert.deepEqual(await cards.evaluateAll(choices => choices.map(card => getComputedStyle(card).animationDelay)), ['0.13s', '0.21s', '0.29s']);
  const hour = await page.locator('#hour').textContent();
  await page.clock.runFor(C.tickDuration(state));
  assert.equal(await page.locator('#hour').textContent(), hour);
  assert.equal(await page.evaluate(() => window.levelUpView.tick), focus.tick);
  const offer = (await snapshot(page)).state.offers.find(offer => offer.job === 'mine');
  assert.ok(offer);
  assert.equal(offer.id, miner.id);
  assert.equal(offer.job, 'mine');
  assert.ok(offer.cards.every(id => C.perks.find(perk => perk.id === id).job === 'mine'));
  await cards.first().evaluate(button => button.click());
  assert.equal(await cards.first().getAttribute('data-picked'), 'true');
  assert.equal(await cards.last().isDisabled(), true);
  assert.ok((await snapshot(page)).state.colonists[1].perks.includes(offer.cards[0]));
  await page.clock.runFor(450);
  assert.ok(await page.getByText('Собирательство · уровень 2', { exact: true }).isVisible());
  assert.equal((await snapshot(page)).state.offers[0].job, 'forage');
  await page.locator('#perk-defer').evaluate(button => button.click());
  await page.clock.runFor(C.tickDuration(state));
  assert.equal(await sheet.isVisible(), false);
  assert.equal(await marker.isVisible(), false);
  assert.ok(await page.evaluate(() => window.levelUpView.tick) > focus.tick);
});

test('combat cards explain gear, pair gains and a second target before a phone player chooses', async t => {
  const engine=await webkit.launch();
  t.after(()=>engine.close());
  const state=C.create(711),person=state.colonists[0];
  person.gear='buckler';
  person.perks=['braceShield'];
  person.skills.combat.level=4;
  state.pause=true;
  state.offers=[{id:person.id,job:'combat',level:4,cards:['riposte','sweep','rally']}];
  const page=await mobile(t,{state,meta:C.emptyMeta()},false,engine);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('#perk-queue').tap();
  const options=page.locator('.perk-options');
  await options.waitFor();
  assert.doesNotMatch(await options.innerText(),/вол[кч]|укус/i);
  assert.match(await options.innerText(),/второй враг/);
  const reaction=options.locator('[data-perk="riposte"]');
  assert.equal(await reaction.getAttribute('data-equipped'),'true');
  assert.equal(await reaction.locator('.perk-gear').textContent(),'Щит');
  assert.match(await reaction.locator('.perk-description').textContent(),/50%/);
  assert.match(await reaction.innerText(),/30% → 50%/);
  for (const [width,height] of [[320,568],[390,844]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>document.fonts.ready);
    // Let the canvas repaint after the viewport and hero focus both change.
    await page.evaluate(async()=>{
      for (let frame=0;frame<3;frame++) await new Promise(done=>requestAnimationFrame(done));
    });
    const layout=await options.evaluate(node=>{
      const footer=document.querySelector('#perk-footer').getBoundingClientRect();
      return [...node.children].map(card=>{
        const r=card.getBoundingClientRect();
        return r.bottom<=footer.top+1 && r.left>=0 && r.right<=innerWidth &&
          card.scrollWidth<=card.clientWidth+1 && card.scrollHeight<=card.clientHeight+1;
      });
    });
    if(process.env.AMBER_SCREENSHOTS) await page.screenshot({
      path:resolve(require('node:os').tmpdir(),'amber-combat-cards-'+width+'.png'),scale:'css'
    });
    assert.deepEqual(layout,[true,true,true],width+'px');
  }
  await reaction.tap();
  await page.reload();
  const saved=(await snapshot(page)).state;
  assert.equal(saved.offers.length,0);
  assert.equal(C.perkValue(saved.colonists[0],'riposte'),50);
  assert.equal(saved.tick,state.tick);
});

test('a deferred combat card warns about missing gear and explains combat ranks', async t => {
  const state=C.create(711),person=state.colonists[0];
  person.perks=['combat.pace'];
  state.offers=[{id:person.id,job:'combat',level:3,cards:['braceShield','combat.pace','combat.rhythm']}];
  const page=await mobile(t,{state,meta:C.emptyMeta()});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('#perk-queue').tap();
  const options=page.locator('.perk-options');
  const block=options.locator('[data-perk="braceShield"]');
  assert.equal(await block.getAttribute('data-equipped'),'false');
  assert.match(await block.textContent(),/Нужен щит/);
  assert.match(await block.textContent(),/Ответный выпад.*50%/);
  assert.match(await options.innerText(),/Скорость атак · 5% →/);
  assert.match(await options.innerText(),/паузу после удара/);
  await block.tap();
  assert.ok((await snapshot(page)).state.colonists[0].perks.includes('braceShield'));
});

test('a combat card names an available partner, excluding a wounded or unequipped one', async t => {
  const state=C.create(711),[hero,patient,ally]=state.colonists;
  hero.gear='pike';
  patient.gear=ally.gear='sling';
  patient.perks=ally.perks=['breakStride'];
  patient.casualty={deadline:42,attacker:'raider'};
  state.pause=true;
  state.offers=[{id:hero.id,job:'combat',level:3,cards:['pikeVolley','breakStride','measuredThrust']}];
  const page=await mobile(t,{state,meta:C.emptyMeta()});
  await page.setViewportSize({width:320,height:568});
  await page.emulateMedia({reducedMotion:'reduce'});
  const open=async()=>{
    await page.locator('#perk-queue').tap();
    const card=page.locator('.perk-options [data-perk="pikeVolley"]');
    await card.waitFor();
    return card;
  };
  const card=await open();
  assert.equal(await card.getAttribute('data-linked'),'true');
  assert.match(await card.textContent(),new RegExp(ally.name+' · «Сбить шаг»'));
  if(process.env.AMBER_SCREENSHOTS) await page.screenshot({
    path:resolve(require('node:os').tmpdir(),'amber-team-cards.png'),scale:'css'
  });
  assert.equal(await page.locator('.perk-options').evaluate(node=>
    node.getBoundingClientRect().bottom<=document.querySelector('#perk-footer').getBoundingClientRect().top+1),true);
  await page.getByRole('button',{name:'Выбрать позже'}).tap();
  await page.evaluate(k=>{
    const save=JSON.parse(localStorage.getItem(k));
    delete save.state.colonists[2].gear;
    localStorage.setItem(k,JSON.stringify(save));
  },key);
  await page.reload();
  assert.equal(await (await open()).getAttribute('data-linked'),'false');
});

test('ability cards show distinct art, current ranks and a pairing, then support keyboard selection', async t => {
  const state = C.create(711), person = state.colonists[0];
  person.perks = ['doubleStrike','wood.rhythm'];
  state.offers = [{ id:person.id, job:'wood', level:4, cards:['axeCrit','wood.rhythm','coppice'] }];
  const page = await mobile(t, { state, meta:C.emptyMeta() });
  await page.emulateMedia({ reducedMotion:'reduce' });
  await page.locator('#perk-queue').evaluate(b => b.click());
  const cards = page.locator('.perk-options button');
  const data = await page.evaluate(() => {
    const tiers = { 'Обычная':'common', 'Редкая':'rare', 'Эпическая':'epic' };
    const seen = new Map(), duplicates = [];
    for (const perk of Colony.perks) {
      const tile = ColonyArt.perkIllustration(perk, tiers[perk.rarity]);
      const marker = ColonyAbilities.signal({perk:perk.id,kind:'learned'});
      if (marker.label !== perk.name) throw Error(perk.id);
      const art = tile.toDataURL();
      if (seen.has(art)) duplicates.push([seen.get(art),perk.id]);
      seen.set(art,perk.id);
    }
    const bounds = document.querySelector('#sheet').getBoundingClientRect();
    const status = [...document.querySelectorAll('.perk-options button')].map(button => {
      const rect = button.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.y >= bounds.top &&
        rect.bottom <= document.querySelector('#perk-footer').getBoundingClientRect().top + 1;
    });
    return { status, duplicates };
  });
  assert.deepEqual(data.duplicates, []);
  assert.deepEqual(data.status, [true,true,true]);
  assert.match(await cards.nth(1).textContent(), /12% → 19,2%/);
  assert.match(await cards.first().textContent(), /20% → 30%/);
  await page.keyboard.press('ArrowDown');
  assert.equal(await cards.first().evaluate(b => b.matches(':focus')), true);
  await page.keyboard.press('1');
  const result = await snapshot(page);
  assert.equal(result.state.offers.length, 0);
  assert.equal(result.state.colonists[0].perks.filter(id => id === 'axeCrit').length, 1);
  assert.equal(result.state.tick, state.tick);
});

test('ability redraw works once across reload and never spends time', async t => {
  const state = C.create(711);
  state.offers = [{ id:state.colonists[0].id, job:'wood', level:2, cards:['grain','cleave','timberRelay'] }];
  const page = await mobile(t, { state, meta:C.emptyMeta() });
  await page.locator('#perk-queue').evaluate(b => b.click());
  await page.keyboard.press('r');
  const offer = (await snapshot(page)).state.offers[0];
  assert.ok(offer.redrawn);
  assert.ok(offer.cards.every(id => !state.offers[0].cards.includes(id)));
  await page.reload();
  await page.locator('#perk-queue').evaluate(b => b.click());
  assert.ok(await page.locator('#perk-redraw').isDisabled());
  await page.keyboard.press('r');
  const saved = (await snapshot(page)).state;
  assert.deepEqual(saved.offers[0], offer);
  assert.equal(saved.tick, state.tick);
});


test('a queued level can be postponed or chosen from a paused map with reduced motion', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [woodcutter, miner] = state.colonists;
  state.offers = [
    { id: woodcutter.id, job: 'wood', level: 2, cards: ['grain', 'doubleStrike', 'axeCrit'] },
    { id: miner.id, job: 'mine', level: 2, cards: ['richSeam', 'faultLine', 'mine.pace'] }
  ];
  for (const offer of state.offers) state.colonists.find(c => c.id === offer.id).skills[offer.job].level = offer.level;
  const page = await mobile(t, { state, meta }, true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const queue = page.locator('#perk-queue');
  await queue.click();
  const sheet = page.locator('#sheet'), first = sheet.locator('.perk-options button').first();
  assert.equal(await first.evaluate(button => getComputedStyle(button).animationName), 'none');
  await page.getByRole('button', { name: 'Выбрать позже' }).click();
  assert.equal(await sheet.isVisible(), false);
  assert.equal(await queue.locator('b').textContent(), '2');
  await queue.click();
  await first.click();
  assert.ok(await page.getByText('Добыча · уровень 2', { exact: true }).isVisible());
  assert.match(await page.locator('#level-up-marker').textContent(), /Добыча.*Ур\. 2/);
  await page.keyboard.press('Escape');
  assert.equal(await sheet.isVisible(), false);
  const saved = (await snapshot(page)).state;
  assert.equal(saved.offers[0].id, miner.id);
  assert.ok(saved.pause);
  assert.equal(saved.tick, state.tick);
});

test('copper, iron and the surrounding rock connect across terrain chunk boundaries', async t => {
  const page = await mobile(t);
  const colors = await page.evaluate(() => {
    const state = Colony.create(711, Colony.emptyMeta(), { mapVersion: 3 });
    const A = ColonyArt, { W } = Colony.forMap(3), size = A.T;
    for (let row = 61; row <= 69; row++) for (let col = 60; col <= 68; col++) {
      state.tiles[row * W + col] = { type: 'grass', biome: 'meadow', variant: 0 };
    }
    for (const [col, row, type] of [[63, 63, 'copperVein'], [64, 63, 'copperVein'], [65, 63, 'rock'],
      [66, 63, 'ironVein'], [66, 64, 'ironVein']]) state.tiles[row * W + col].type = type;
    const canvas = document.createElement('canvas');
    const view = { x: -61 * size, y: -62 * size, scale: 1, width: 7 * size, height: 6 * size, ratio: 2 };
    canvas.width = view.width * view.ratio;
    canvas.height = view.height * view.ratio;
    for (let frame = 0; frame < 8; frame++) A.render(canvas, state, view, 0, 1, null, null, null, [], [], [], true);
    const g = canvas.getContext('2d');
    const rgb = (x, y) => [...g.getImageData(x * 2, y * 2, 1, 1).data].slice(0, 3);
    return {
      copper: [rgb(3 * size - 1, 1.5 * size), rgb(3 * size + 1, 1.5 * size)],
      iron: [rgb(5.5 * size, 2 * size - 1), rgb(5.5 * size, 2 * size + 1)],
      stone: [rgb(4 * size - 1, 1.5 * size), rgb(4 * size + 1, 1.5 * size)]
    };
  });
  assert.ok(colors.copper.every(([red, , blue]) => red > blue + 38), JSON.stringify(colors.copper));
  assert.ok(colors.iron.every(([red, , blue]) => blue > red + 14), JSON.stringify(colors.iron));
  assert.ok(colors.stone.every(([red, green, blue]) => Math.max(red, green, blue) - Math.min(red, green, blue) < 30),
    JSON.stringify(colors.stone));
});

test('paths and shorelines stay connected across high-density terrain chunks', async t => {
  const page = await mobile(t);
  const colors = await page.evaluate(() => {
    const state = Colony.create(711, Colony.emptyMeta(), { mapVersion: 3 });
    const A = ColonyArt, { W } = Colony.forMap(3), size = A.T;
    for (let row = 61; row <= 68; row++) for (let col = 60; col <= 67; col++) {
      const type = row === 63 ? 'path' : row >= 65 && row <= 66 && col >= 64 ? 'pond' : 'grass';
      state.tiles[row * W + col] = { type, biome: 'meadow', variant: 0 };
    }
    const canvas = document.createElement('canvas');
    const view = { x: -61 * size, y: -62 * size, scale: 1, min: .01, width: 6 * size, height: 6 * size, ratio: 2 };
    canvas.width = view.width * view.ratio;
    canvas.height = view.height * view.ratio;
    for (let frame = 0; frame < 6; frame++) {
      A.render(canvas, state, view, 0, 1, null, null, null, [], [], [], true);
    }
    const g = canvas.getContext('2d');
    function rgb(x, y) { return [...g.getImageData(x * 2, y * 2, 1, 1).data].slice(0, 3); }
    return {
      path: [rgb(3 * size - 1, 1.5 * size), rgb(3 * size + 1, 1.5 * size)],
      verge: rgb(3.5 * size, size + 2),
      bank: rgb(4.5 * size, 3 * size + 1),
      water: [rgb(4.5 * size, 4 * size - 1), rgb(4.5 * size, 4 * size + 1)]
    };
  });
  assert.ok(colors.path.every(([red, green]) => red > green + 6), JSON.stringify(colors.path));
  assert.ok(colors.verge[0] < colors.verge[1], JSON.stringify(colors.verge));
  assert.ok(colors.bank[0] > colors.water[0][0] + 36, JSON.stringify(colors.bank));
  assert.ok(colors.water[0].every((channel, i) => Math.abs(channel - colors.water[1][i]) < 10), JSON.stringify(colors.water));
});

test('water, bushes and trees animate independently and respect reduced motion', async t => {
  const page = await mobile(t);
  const result = await page.evaluate(() => {
    const C = Colony.forMap(1), A = ColonyArt;
    const state = C.create(711, C.emptyMeta(), { mapVersion: 1 });
    const base = C.campPosition(state), size = A.T * 3;
    state.colonists = []; state.animals = []; state.piles = []; state.stacks = [];
    for (let dy = -3; dy <= 2; dy++) for (let dx = -1; dx <= 7; dx++) {
      state.tiles[base + dy * C.W + dx] = { type: 'grass', variant: 0 };
    }
    state.tiles[base] = { type: 'tree', variant: 1, biome: 'pinewood' };
    state.tiles[base + 2] = { type: 'grass', variant: 5 };
    for (const dx of [4, 5, 6]) for (const dy of [0, 1]) {
      state.tiles[base + dx + dy * C.W] = { type: 'pond', variant: 0 };
    }
    const canvas = document.createElement('canvas'), g = canvas.getContext('2d');
    canvas.width = 540; canvas.height = 295;
    const view = { x: 12 - (base % C.W) * size, y: 138 - Math.floor(base / C.W) * size, scale: 3 };
    const sample = (time, reduced) => {
      A.render(canvas, state, view, time, 1, null, null, null, [], [], [], reduced);
      return [[10, 30, 78, 177], [150, 150, 78, 62], [307, 151, 196, 128]]
        .map(region => String(g.getImageData(...region).data));
    };
    const first = sample(0, false), later = sample(1820, false);
    const quiet = sample(0, true), quietLater = sample(1820, true);
    return first.map((frame, i) => [frame !== later[i], quiet[i] === quietLater[i]]);
  });
  assert.deepEqual(result, [[true, true], [true, true], [true, true]]);
});

test('frontier water and marked plants move within one second at the phone camera scale', async t => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), camp = engine.campPosition(state), { W } = engine;
  const tree = camp - 3 - W, bush = camp + 1 - W, river = camp + 3;
  for (let dy = -5; dy <= 5; dy++) for (let dx = -8; dx <= 8; dx++) {
    state.tiles[camp + dx + dy * W] = { type: 'grass', variant: 0 };
  }
  state.tiles[tree] = { type: 'tree', variant: 1, biome: 'pinewood', order: 'wood' };
  state.tiles[bush] = { type: 'grass', variant: 5, order: 'forage' };
  for (const pos of [river, river + 1, river + W, river + W + 1]) state.tiles[pos] = { type: 'water', variant: 0 };
  state.animals = []; state.piles = []; state.stacks = [];
  const page = await mobile(t, { state, meta, settings: { lighting: false } });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  await page.evaluate(({ tree, bush, river, W }) => {
    const render = ColonyArt.render, canvas = document.getElementById('world');
    const g = canvas.getContext('2d');
    ColonyArt.render = (...args) => { render(...args); window.windView = { ...args[2] }; };
    window.sampleWind = (baseline = false) => {
      const { x, y, scale, width } = window.windView;
      const density = canvas.width / width, size = ColonyArt.T;
      const regions = [[tree, -10, -26, 44, 44], [bush, 1, 2, 25, 21], [river, 2, 2, 42, 42]];
      const samples = regions.map(([cell, dx, dy, wide, high]) => g.getImageData(
        Math.round((Math.round(x) + (cell % W * size + dx) * scale) * density),
        Math.round((Math.round(y) + (Math.floor(cell / W) * size + dy) * scale) * density),
        Math.round(wide * scale * density), Math.round(high * scale * density)
      ).data);
      if (baseline) { window.windBaseline = samples; return; }
      return samples.map((pixels, region) => {
        const before = window.windBaseline[region];
        let changed = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (Math.abs(pixels[i] - before[i]) + Math.abs(pixels[i + 1] - before[i + 1]) + Math.abs(pixels[i + 2] - before[i + 2]) >= 36) changed++;
        }
        return changed;
      });
    };
  }, { tree, bush, river, W });
  await page.clock.runFor(500);
  assert.equal(await page.locator('#speed').textContent(), '1×');
  assert.equal(await page.locator('#play').getAttribute('aria-label'), 'Запустить время');
  await page.evaluate(() => window.sampleWind(true));
  await page.clock.runFor(780);
  const moving = await page.evaluate(() => window.sampleWind());
  assert.ok(moving[0] > 170 && moving[1] > 85 && moving[2] > 110, JSON.stringify(moving));

  const hour = await page.locator('#hour').textContent();
  await page.locator('#play').evaluate(button => button.click());
  await page.evaluate(() => window.sampleWind(true));
  await page.clock.runFor(780);
  assert.ok((await page.evaluate(() => window.sampleWind())).every(changed => changed > 0));
  assert.equal(await page.locator('#hour').textContent(), hour);
  await page.locator('#play').evaluate(button => button.click());

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.runFor(100);
  await page.evaluate(() => window.sampleWind(true));
  await page.clock.runFor(780);
  assert.deepEqual(await page.evaluate(() => window.sampleWind()), [0, 0, 0]);

  await page.locator('#menu').evaluate(button => button.click());
  await page.getByRole('button', { name: /^Графика/ }).evaluate(button => button.click());
  const toggle = page.getByRole('button', { name: /^Ветер и вода/ });
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.evaluate(button => button.click());
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  await page.locator('#close').evaluate(button => button.click());
  await page.clock.runFor(100);
  await page.evaluate(() => window.sampleWind(true));
  await page.clock.runFor(780);
  assert.ok((await page.evaluate(() => window.sampleWind())).every(changed => changed > 0));
  assert.equal((await snapshot(page)).settings.ambientMotion, true);
});

test('terrain chunks cover every pixel at shared edges and corners at fractional zoom', async t => {
  const safari = await webkit.launch();
  t.after(() => safari.close());
  const page = await mobile(t, null, false, safari);
  const seams = await page.evaluate(() => {
    // A structured clone strips the linked colony accessors used by the renderer.
    const state = Colony.create(711, Colony.emptyMeta(), { mapVersion: 3 });
    const A = ColonyArt, engine = Colony.forMap(3), { W } = engine;
    state.weather = 'clear';
    state.colonists = state.animals = state.piles = state.stacks = [];
    for (let y = 59; y <= 69; y++) for (let x = 59; x <= 69; x++) {
      const outer = x === 59 || x === 69 || y === 59 || y === 69;
      state.tiles[y * W + x] = { type: outer ? 'wall' : 'grass', biome: 'meadow', variant: 0 };
    }
    if (!engine.indoorTiles(state)[64 * W + 64]) throw new Error('Test room is not enclosed');
    const canvas = document.createElement('canvas'), width = 151, height = 143, edge = 64 * A.T;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const failures = [];
    for (const [ratio, scale, panX, panY] of [[1, 1.173, 0, 0], [1.25, .917, 3, -8], [3, 1.329, -11, 5], [2, .781, 6, -7]]) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const view = { width, height, ratio, scale, x: width / 2 + panX - edge * scale, y: height / 2 + panY - edge * scale };
      for (let frame = 0; frame < 5; frame++) A.render(canvas, state, view, 0, 1, null, null, null, [], [], [], true);
      const x = Math.round((Math.round(view.x) + edge * scale) * canvas.width / width);
      const y = Math.round((Math.round(view.y) + edge * scale) * canvas.height / height);
      const area = g.getImageData(x - 20, y - 20, 40, 40).data;
      let offColor = 0;
      const samples = [];
      for (let i = 0; i < area.length; i += 4) {
        if (area[i] !== 136 || area[i + 1] !== 114 || area[i + 2] !== 82) {
          offColor++;
          if (samples.length < 8) samples.push([i / 4 % 40, Math.floor(i / 160), ...area.slice(i, i + 3)]);
        }
      }
      if (offColor) failures.push({ ratio, scale, offColor, samples });
    }
    return failures;
  });
  assert.deepEqual(seams, []);
});

test('floor boards meet walls and doors without spilling onto the outside', async t => {
  const page = await mobile(t);
  const colors = await page.evaluate(() => {
    const C = Colony.forMap(1), A = ColonyArt;
    const state = C.create(711, C.emptyMeta(), { mapVersion: 1, scenario: 'pioneers' });
    const start = C.home - 5 * C.W;
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
      state.tiles[start + x + y * C.W] = { type: 'grass', biome: 'meadow', variant: 0 };
    }
    state.tiles[start + 1 + C.W].floor = true;
    Object.assign(state.tiles[start + 2 + C.W], { type: 'wall', floor: true });
    Object.assign(state.tiles[start + 1 + 2 * C.W], { type: 'door', floor: true, doorOpen: true });
    const canvas = document.createElement('canvas'), scale = 2;
    canvas.width = canvas.height = A.T * 5 * scale;
    const view = { x: -(start % C.W) * A.T * scale, y: -Math.floor(start / C.W) * A.T * scale, scale };
    A.render(canvas, state, view, 0, 1, null, null, null);
    const sample = (x, y) => [...canvas.getContext('2d').getImageData(x * scale, y * scale, 1, 1).data].slice(0, 3);
    return [
      sample(A.T * 2 + 2, A.T + 8), sample(A.T + 11, A.T * 2 + 2),
      sample(A.T * 3 - 2, A.T + 8), sample(A.T + 11, A.T * 3 - 2),
    ];
  });
  assert.ok(colors.slice(0, 2).every(([red, green, blue]) => red > green + 10 && green > blue), JSON.stringify(colors));
  assert.ok(colors.slice(2).every(([red, green]) => green > red), JSON.stringify(colors));
});

test('door panels open along both wall axes and keep the passage centered', async t => {
  const page = await mobile(t);
  const frames = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const g = canvas.getContext('2d', { willReadFrequently:true });
    g.setTransform(4, 0, 0, 4, 64, 64);
    const frames = [];
    for (const vertical of [false, true]) for (const open of [0, .5, 1]) {
      g.clearRect(-16, -16, 32, 32);
      ColonyIllustration.portal(g, vertical, open, false);
      const pixels = g.getImageData(0, 0, 128, 128).data;
      const opaque = (along, across) => {
        const x = vertical ? across : along, y = vertical ? along : across;
        return pixels[((64 + 4*y) * 128 + 64 + 4*x) * 4 + 3] > 200;
      };
      for (const across of [-3, 3]) frames.push([-10, -6, -2, 2, 6, 10].map(x => opaque(x, across)));
    }
    return frames;
  });
  const closed = [true, true, true, true, true, true];
  const halfway = [true, true, false, false, true, true];
  const open = [true, false, false, false, false, true];
  const run = [closed, closed, halfway, halfway, open, open];
  assert.deepEqual(frames, [...run, ...run]);
});

test('wall runs render flush with corners, doors, mixed materials and queued sections', async t => {
  const page = await mobile(t);
  const pixels = await page.evaluate(() => {
    const state = Colony.create(711, Colony.emptyMeta(), { mapVersion: 1, scenario: 'pioneers' });
    const { T } = ColonyArt, { W } = Colony, left = 34, top = 30;
    const canvas = document.createElement('canvas'), scale = 2;
    canvas.width = 6 * T * scale;
    canvas.height = 6 * T * scale;
    const view = { x: -left * T * scale, y: -top * T * scale, scale, min: .1 };
    const pos = (x, y) => (top + y) * W + left + x;
    for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) {
      state.tiles[pos(x, y)] = { type: 'grass', biome: 'pinewood', variant: 0 };
    }
    const paint = (blend = 1) => ColonyArt.render(canvas, state, view, 0, blend, null, null, null);
    const sample = (x, y) => [...canvas.getContext('2d').getImageData(x * scale, y * scale, 1, 1).data].slice(0, 3);
    paint();
    const emptySide = sample(T * 1.5 + 9, T * 1.5);
    for (const [x, y, type] of [
      [0, 0, 'wall'], [1, 0, 'wall'], [2, 0, 'wall'], [3, 0, 'stoneWall'],
      [1, 1, 'wall'], [1, 2, 'door'], [1, 3, 'wall'], [2, 3, 'blockWall'], [3, 3, 'ironWall']
    ]) state.tiles[pos(x, y)].type = type;
    state.tiles[pos(1, 4)].order = 'wall';
    state.tiles[pos(1, 5)].order = 'wall';
    ColonyArt.invalidateTerrain();
    paint();
    const result = {
      emptySide, wallSide: sample(T * 1.5 + 9, T * 1.5),
      seam: [-3, -1, 0, 1, 3].map(offset => sample(T + offset, T / 2)),
      junction: sample(T * 1.5, T),
      doorJoin: sample(T * 1.5, T * 2),
      stoneJoin: sample(T * 3 + 2, T / 2),
      planJoin: sample(T * 1.5, T * 5 + 1)
    };
    const doorSample = () => sample(T * 1.5, T * 2.5 + 3.5);
    const door = state.tiles[pos(1, 2)];
    result.closed = doorSample();
    Object.assign(door, { doorOpen: true, doorChangedAt: state.tick });
    paint(0);
    result.startOpening = doorSample();
    paint();
    result.opened = doorSample();
    result.openJoin = sample(T * 1.5, T * 2);
    return result;
  });
  const matches = (pixel, color) => pixel.every((value, channel) => Math.abs(value - color[channel]) <= 2);
  assert.deepEqual(pixels.wallSide, pixels.emptySide);
  assert.ok(pixels.seam.every(pixel => matches(pixel, [171, 129, 91])), JSON.stringify(pixels.seam));
  assert.ok(matches(pixels.junction, [171, 129, 91]), JSON.stringify(pixels.junction));
  assert.ok(pixels.doorJoin[0] > pixels.doorJoin[1] && pixels.doorJoin[1] > pixels.doorJoin[2], JSON.stringify(pixels.doorJoin));
  assert.ok(matches(pixels.openJoin, [152, 113, 79]), JSON.stringify(pixels.openJoin));
  assert.ok(matches(pixels.stoneJoin, [135, 135, 127]), JSON.stringify(pixels.stoneJoin));
  assert.ok(matches(pixels.planJoin, [178, 229, 205]), JSON.stringify(pixels.planJoin));
  assert.deepEqual(pixels.startOpening, pixels.closed);
  assert.notDeepEqual(pixels.opened, pixels.closed);
});

test('walk and work sprites mirror to the left in both graphics modes', async t => {
  const page = await mobile(t);
  const result = await page.evaluate(() => {
    const C = Colony.forMap(), A = ColonyArt;
    const state = C.create(711, C.emptyMeta(), { mapVersion: 1 });
    const [person] = state.colonists;
    state.colonists = [person];
    state.animals = [];
    person.pos = C.home - 3 * C.W;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 148;
    const view = { x: 60 - (person.pos % C.W) * A.T, y: 55 - Math.floor(person.pos / C.W) * A.T, scale: 1, min: .01 };
    const g = canvas.getContext('2d'), scale = g.scale.bind(g), mirrors = [];
    g.scale = (x, y) => { if (x === -1) mirrors.push(g.getTransform().e); scale(x, y); };
    const paint = (from, task, mode) => {
      mirrors.length = 0;
      person.from = from;
      person.task = task;
      A.render(canvas, state, view, 180, 1, null, null, null, [], [], [], false, mode);
      return [...mirrors];
    };
    return ['pixel', 'ink'].map(mode => ({
      left: paint(person.pos + 1, null, mode),
      right: paint(person.pos - 1, null, mode),
      chop: paint(person.pos, { job: 'wood', pos: person.pos - 1, path: [] }, mode)
    }));
  });
  for (const mode of result) assert.deepEqual(mode, { left: [72], right: [], chop: [72, 69] });
});

test('sleeping settlers close their eyes and animate only after arriving at their bed', async t => {
  const page = await mobile(t);
  const modes = await page.evaluate(() => {
    const C = Colony.forMap(), A = ColonyArt;
    const state = C.create(711, C.emptyMeta(), { mapVersion: 1, scenario: 'pioneers' });
    const [person] = state.colonists, bed = C.home - C.W;
    state.colonists = [person];
    state.animals = [];
    const wing = bed - 1;
    Object.assign(state.tiles[bed], { type: 'bed', rotation: 1 });
    Object.assign(state.tiles[wing], { type: 'furniturePart', partOf: bed });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 144;
    const view = { x: 60 - (bed % C.W) * A.T, y: 55 - Math.floor(bed / C.W) * A.T, scale: 1 };
    const g = canvas.getContext('2d'), stroke = g.stroke.bind(g);
    let glyphs, eyes;
    g.stroke = (...args) => {
      const { a, b, e, f } = g.getTransform();
      if (['#ecf0db', '#f5dfbf'].includes(g.strokeStyle)) glyphs.push([e, f]);
      if (g.strokeStyle === '#352c27') eyes.push([a, b]);
      stroke(...args);
    };
    const paint = (mode, timestamp, reduced = false, blend = 1) => {
      glyphs = []; eyes = [];
      A.render(canvas, state, view, timestamp, blend, null, null, null, [], [], [], reduced, mode);
      return { glyphs, eyes };
    };
    return ['pixel', 'ink'].map(mode => {
      person.pos = person.from = bed + C.W;
      person.task = { job: 'rest', pos: bed, path: [bed] };
      const walking = paint(mode, 200);
      person.pos = bed; person.task.path = [];
      const arriving = paint(mode, 200, false, .5);
      person.from = bed;
      const resting = paint(mode, 200);
      const animated = paint(mode, 650);
      const reduced = [paint(mode, 200, true), paint(mode, 650, true)];
      person.task = null;
      const awake = paint(mode, 650);
      return { walking, arriving, resting, animated, reduced, awake };
    });
  });
  for (const mode of modes) {
    for (const phase of ['walking', 'arriving', 'awake']) assert.deepEqual(mode[phase], { glyphs: [], eyes: [] });
    assert.equal(mode.resting.eyes.length, 1);
    assert.ok(Math.abs(mode.resting.eyes[0][0]) < .001 && mode.resting.eyes[0][1] > 0);
    assert.equal(mode.resting.glyphs.length, 2);
    assert.notDeepEqual(mode.resting.glyphs, mode.animated.glyphs);
    assert.equal(mode.reduced[0].glyphs.length, 1);
    assert.deepEqual(mode.reduced[0], mode.reduced[1]);
  }
});

test('a meal bowl rises only once the settler starts eating and stays still with reduced motion', async t => {
  const page = await mobile(t);
  const modes = await page.evaluate(() => {
    const C = Colony.forMap(), A = ColonyArt;
    const state = C.create(711, C.emptyMeta(), { mapVersion: 1 });
    const [person] = state.colonists;
    state.colonists = [person];
    state.animals = []; state.piles = []; state.stacks = [];
    person.pos = person.from = C.home;
    person.carry = { key: 'meal', amount: 1 };
    person.task = { job: 'eat', pos: C.home + 1, path: [] };
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 144;
    const view = { x: 60 - (C.home % C.W) * A.T, y: 55 - Math.floor(C.home / C.W) * A.T, scale: 1 };
    const g = canvas.getContext('2d'), fill = g.fill.bind(g), drawImage = g.drawImage.bind(g);
    let bowl;
    const sampleBowl = () => {
      const { a, e, f } = g.getTransform();
      bowl = { size: a, x: e, y: f };
    };
    g.fill = (...args) => {
      if (g.fillStyle === '#f0cb80') sampleBowl();
      fill(...args);
    };
    g.drawImage = (source, ...args) => {
      if (source.width === 55 && source.height === 42) sampleBowl();
      drawImage(source, ...args);
    };
    const frame = (mode, timestamp, reduced = false) => {
      bowl = undefined;
      A.render(canvas, state, view, timestamp, 1, null, null, null, [], [], [], reduced, mode);
      return bowl;
    };
    return ['pixel', 'ink'].map(mode => {
      person.task.eating = false;
      const carrying = [frame(mode, 100), frame(mode, 200)];
      person.task.eating = true;
      const eating = [frame(mode, 100), frame(mode, 200)];
      const reduced = [frame(mode, 100, true), frame(mode, 200, true)];
      return { carrying, eating, reduced };
    });
  });
  for (const { carrying, eating, reduced } of modes) {
    assert.deepEqual(carrying[0], carrying[1]);
    assert.ok(eating[1].size < carrying[1].size && eating[1].y < eating[0].y);
    assert.deepEqual(reduced[0], reduced[1]);
  }
});

test('illustrated settlers share their faces with portraits when wildlife is on the map', async t => {
  const state = C.create(711), camp = C.campPosition(state);
  state.piles = []; state.stacks = [];
  state.animals = ['rabbit', 'goat', 'deer', 'boar', 'wolf'].map((kind, i) => {
    const pos = camp - 2 + i - 2 * C.W;
    return { kind, id: 7000 + i, pos, from: pos, origin: pos };
  });
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  await page.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.drawImage;
    const portraits = new Set(), actors = new Set();
    window.actorArt = { portraits, actors };
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      if (source instanceof HTMLCanvasElement && args.length === 4 && source.width === 72 && source.height === 72 &&
          this.canvas.classList.contains('portrait')) {
        portraits.add(source);
      }
      if (source instanceof HTMLCanvasElement && this.canvas.id === 'world' && args.length === 4 &&
          source.width === 72 && source.height === 72) actors.add(source);
      return paint.call(this, source, ...args);
    };
  });
  await page.reload();
  const shareFaces = () => {
    const { portraits, actors } = window.actorArt;
    return portraits.size === 3 && [...portraits].every(source => actors.has(source));
  };
  await page.waitForFunction(shareFaces).catch(async error => {
    const counts = await page.evaluate(() => {
      const { portraits, actors } = window.actorArt;
      return [portraits.size, actors.size, [...portraits].filter(source => actors.has(source)).length];
    });
    throw new Error('Portrait, world and shared face counts: ' + counts.join(', '), { cause: error });
  });
});

test('workwear is distinct by job and portraits follow a change to winter clothing', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  state.tick = C.DAY * 3 - 1;
  state.weather = 'clear';
  state.animals = []; state.threats.next = state.incidents.next = 10000;
  state.stock.food = 40;
  const page = await mobile(t, { state, meta });
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.reload();
  const roster = page.locator('#people'), first = roster.locator('.portrait').first();
  const coats = await roster.locator('.portrait').evaluateAll(canvases => canvases.map(canvas => {
    const data = canvas.getContext('2d').getImageData(20, 59, 31, 16).data;
    return String(data);
  }));
  assert.equal(new Set(coats).size, state.colonists.length);
  await roster.locator('.person').first().evaluate(button => button.click());
  await page.getByRole('heading', { name: /Ива/ }).waitFor();
  const inspector = page.locator('.person-heading .portrait');
  const summer = await first.evaluate(canvas => canvas.toDataURL());
  assert.equal(await inspector.evaluate(canvas => canvas.toDataURL()), summer);
  const seasonal = await page.evaluate(person => ['clear', 'rain', 'cold'].map(weather =>
    ColonyArt.portrait(person, 'story', weather).toDataURL()), state.colonists[0]);
  assert.equal(new Set(seasonal).size, 3);

  await page.locator('#play').evaluate(button => button.click());
  await page.clock.runFor(C.tickDuration(state) + 100);
  assert.equal(await first.getAttribute('data-weather'), 'cold');
  assert.equal(await inspector.getAttribute('data-weather'), 'cold');
  const winter = await first.evaluate(canvas => canvas.toDataURL());
  assert.equal(winter, seasonal[2]);
  assert.equal(await inspector.evaluate(canvas => canvas.toDataURL()), winter);
});

test('wildfire has a readable warm core by day and night and moves during a pause', async t => {
  const page = await mobile(t);
  const result = await page.evaluate(() => {
    const A = ColonyArt, C = Colony.forMap(1);
    const state = C.create(711, C.emptyMeta(), { mapVersion: 1, scenario: 'pioneers' });
    const pos = C.campPosition(state), x = pos % C.W * A.T, y = Math.floor(pos / C.W) * A.T;
    state.tiles[pos] = { type: 'tree', variant: 1, biome: 'birch' };
    state.fires = [{ pos, until: 60 }];
    state.colonists = state.animals = state.piles = state.stacks = [];
    const canvas = document.createElement('canvas'), g = canvas.getContext('2d');
    canvas.width = canvas.height = 180;
    const view = { x: 68 - x * 1.5, y: 120 - y * 1.5, scale: 1.5 };
    const paint = (time, reduced) => {
      A.render(canvas, state, view, 0, 1, null, null, null, [], [], [], reduced, 'story',
        { ambientTime: time, ambientMotion: false });
      const { data } = g.getImageData(56, 88, 59, 70);
      let embers = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 128 && data[i] - data[i + 1] > 35 && data[i + 1] - data[i + 2] > 18) embers++;
      }
      return { frame: String(data), embers };
    };
    const daylight = paint(150, false);
    state.tick = 39;
    state.weather = 'cold';
    const night = paint(150, false);
    const later = paint(775, false);
    const still = paint(150, true), stillLater = paint(775, true);
    return { dayPixels: daylight.embers, nightPixels: night.embers, animated: night.frame !== later.frame,
      reduced: still.frame === stillLater.frame };
  });
  assert.ok(result.dayPixels > 90 && result.nightPixels > 90, JSON.stringify(result));
  assert.equal(result.animated, true);
  assert.equal(result.reduced, true);
});

test('lighting can be switched off and stays off after reload without WebGL', async t => {
  const page = await mobile(t);
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type === 'webgl' ? null : getContext.call(this, type, ...args);
    };
  });
  await page.reload();
  await page.evaluate(() => {
    const draw = ColonyLighting.draw;
    window.lightPasses = 0;
    ColonyLighting.draw = (...args) => { window.lightPasses++; draw(...args); };
  });
  await page.waitForFunction(() => window.lightPasses > 0);
  await tap(page, 'Меню');
  await tap(page, /^Графика/);
  const lighting = page.getByRole('button', { name: /^Свет и атмосфера/ });
  assert.equal(await lighting.getAttribute('aria-pressed'), 'true');
  await lighting.tap();
  assert.equal(await lighting.getAttribute('aria-pressed'), 'false');
  const last = await page.evaluate(() => window.lightPasses);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => window.lightPasses), last);
  await page.reload();
  assert.equal((await snapshot(page)).settings.lighting, false);
});

test('storybook fields join across a chunk edge and show the planted crop through harvest', async t => {
  const page = await mobile(t);
  const result = await page.evaluate(() => {
    const C = Colony.forMap(3), A = ColonyArt;
    const state = C.create(711, C.emptyMeta(), { mapVersion: 3, colonyCount: 1 });
    state.visionEnabled = false;
    state.colonists = state.piles = state.stacks = state.animals = [];
    state.tick = 12;
    state.weather = 'clear';
    for (let y=58; y<=68; y++) for (let x=58; x<=68; x++) {
      state.tiles[y*C.W+x] = { type: 'grass', variant: 0 };
    }
    const a = 62*C.W+63;
    const field = state.tiles[a] = { type: 'field' };
    state.tiles[a+1] = { type: 'field' };
    const canvas = document.createElement('canvas'), size = A.T * 2;
    canvas.width = canvas.height = size * 4;
    const view = { x: -62*size, y: -61*size, scale: 2, min: .1 };
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const draw = () => {
      A.invalidateTerrain();
      for (let i=0; i<2; i++) A.render(canvas, state, view, 0, 1, null, null, null, [], [], [], true, 'story');
      return canvas.toDataURL();
    };
    const images = [draw()];
    const seam = [-1,0].map(side => [...g.getImageData(size*2+side, size+12, 1, 1).data].slice(0,3));
    for (const ready of [44,32,19,12]) { field.ready = ready; images.push(draw()); }
    field.fieldCrop = 'roots';
    const same = draw() === images.at(-1);
    for (const plantedCrop of ['roots','greens']) { field.plantedCrop = plantedCrop; images.push(draw()); }
    return { seam, same, distinct: new Set(images).size };
  });
  assert.ok(result.seam.every(([r,g,b]) => r > g && g > b), JSON.stringify(result.seam));
  assert.ok(result.same, 'choosing the next crop must leave the standing plants unchanged');
  assert.equal(result.distinct, 7);
});

test('storybook lamplight stops at a closed door and the sun casts shadows on opposite sides of a tree', async t => {
  const page = await mobile(t);
  const result = await page.evaluate(() => {
    const C = Colony.forMap(3), A = ColonyArt;
    const state = C.create(711, C.emptyMeta(), { mapVersion: 3, colonyCount: 1 });
    state.visionEnabled = false;
    state.colonists = state.piles = state.stacks = state.animals = [];
    state.weather = 'clear';
    const at = (x,y) => (72+y)*C.W + 72+x;
    const clear = () => {
      for (let y=-4; y<=11; y++) for (let x=-4; x<=11; x++) {
        state.tiles[at(x,y)] = { type: 'grass', biome: 'meadow', variant: 0 };
      }
    };
    clear();
    const canvas = document.createElement('canvas'), size = A.T * 2;
    canvas.width = canvas.height = size * 7;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const view = { x: -72 * size, y: -72 * size, scale: 2, min: .1 };
    const draw = (tick, time=0) => {
      state.tick = tick;
      A.render(canvas, state, view, time, 1, null, null, null, [], [], [], true, 'story');
    };
    const average = (x,y) => {
      const px = g.getImageData(x*size-5,y*size-5,10,10).data;
      let red=0, green=0, blue=0;
      for (let i=0; i<px.length; i+=4) { red+=px[i]; green+=px[i+1]; blue+=px[i+2]; }
      return { warm:(red-blue)/100, green:green/100 };
    };
    state.tiles[at(2,3)].type = 'lamp';
    for (let y=0; y<7; y++) state.tiles[at(3,y)].type = y===3 ? 'door' : 'wall';
    draw(36);
    const closed = average(4.21,3.38).warm;
    state.tiles[at(3,3)].doorOpen = true;
    draw(36);
    const open = average(4.21,3.38).warm;
    clear();
    const ground = tick => {
      draw(tick);
      return [average(2.77,4.32).green, average(4.46,4.32).green];
    };
    const dawn = ground(2), dusk = ground(27);
    state.tiles[at(3,3)] = { type: 'tree', biome: 'birch', variant: 1 };
    const morning = ground(2), evening = ground(27);
    const still = canvas.toDataURL();
    draw(27,2700);
    return { open, closed, left: dusk[0]-evening[0], right: dawn[1]-morning[1],
      dawnLeft: dawn[0]-morning[0], duskRight: dusk[1]-evening[1], stable: still===canvas.toDataURL() };
  });
  assert.ok(result.open > result.closed + 12, JSON.stringify(result));
  assert.ok(result.left > result.dawnLeft + 8 && result.right > result.duskRight + 8, JSON.stringify(result));
  assert.ok(result.stable);
});

test('storybook water, mineral seams and lanterns survive camera chunk and style changes', async t => {
  const page = await mobile(t);
  const result = await page.evaluate(() => {
    const C = Colony.forMap(3), A = ColonyArt;
    const state = C.create(711, C.emptyMeta(), { mapVersion: 3, colonyCount: 1 });
    state.visionEnabled = false;
    state.colonists = state.piles = state.stacks = state.animals = [];
    state.weather = 'clear';
    state.tick = 12;
    for (let y = -2; y <= 8; y++) for (let x = -2; x <= 8; x++) {
      const type = y === 1 ? 'water' : y === 2 ? 'copperVein' : y === 3 ? 'ironVein' :
        x === 2 && y === 5 ? 'lamp' : 'grass';
      state.tiles[(61 + y) * C.W + 61 + x] = { type, biome: 'meadow', variant: 0 };
    }
    const canvas = document.createElement('canvas'), size = A.T * 2;
    canvas.width = canvas.height = size * 7;
    const view = { x: -61 * size, y: -61 * size, scale: 2, min: .1 };
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const rgb = (x,y) => [...g.getImageData(x * size, y * size, 1, 1).data].slice(0,3);
    const render = (mode, time) => {
      for (let i=0; i<6; i++) A.render(canvas, state, view, time, 1, null, null, null, [], [], [], true, mode);
      return canvas.toDataURL();
    };
    const day = render('story', 0);
    const seam = y => [2.98, 3.02].map(x => rgb(x,y));
    const water = seam(1.5), copper = seam(2.5), iron = seam(3.5);
    const alternate = render('ink', 0), again = render('story', 3500);
    state.tick = 36;
    const night = render('story', 0), lit = rgb(2.9,5.5), unlit = rgb(5.5,5.5);
    state.weather = 'cold';
    state.tick = 60;
    const snow = render('story', 0);
    return { water, copper, iron, lit, unlit, stable: day === again,
      variants: new Set([day, alternate, night, snow]).size };
  });
  assert.ok(result.water.every(([r,g,b]) => g > r && b > r + 30), JSON.stringify(result.water));
  assert.ok(result.copper.every(([r,,b]) => r > b + 40), JSON.stringify(result.copper));
  assert.ok(result.iron.every(([r,,b]) => b > r + 18), JSON.stringify(result.iron));
  assert.ok(result.lit[0] - result.lit[2] > result.unlit[0] - result.unlit[2], JSON.stringify(result));
  assert.equal(result.variants, 4);
  assert.ok(result.stable, 'reduced motion and a round trip through another mode preserve the scene');
});

test('phone-sized landmarks and appliances remain distinct by day, at night and in bad weather', async t => {
  const page = await mobile(t);
  const { failures, frames } = await page.evaluate(capture => {
    const C = Colony.forMap(1), A = ColonyArt;
    const s = C.create(711, undefined, {mapVersion:1, scenario:'pioneers', colonyCount:1});
    s.visionEnabled = false;
    s.animals = []; s.piles = []; s.stacks = []; s.colonists = [];
    const size = 36, canvas = document.createElement('canvas'), start = C.W * 44 + 48;
    const types = ['hut','damagedHut','pantry','infirmary','beacon','pen','grave','lamp','heater','cooler','hearth','stove',
      'ruins','spring','oldMill','reeds','generator','battery','powerStation','smelter','cistern','latrine','privacyScreen','washstand','bathroom'];
    const pos = i => start + (i % 4) * 2 + Math.floor(i / 4) * C.W * 2;
    for (let y=-3;y<=15;y++) for (let x=-3;x<=9;x++) {
      s.tiles[start+y*C.W+x] = {type:'grass', biome:'meadow', variant:0};
    }
    canvas.width = size*8; canvas.height = size*14;
    const g = canvas.getContext('2d',{willReadFrequently:true});
    const view = { x: -(start%C.W)*size, y: -(Math.floor(start/C.W)-1)*size, scale:size/A.T, min:.1 };
    const paint = occupied => {
      types.forEach((type,i) => { s.tiles[pos(i)].type = occupied ? type : 'grass'; });
      A.invalidateTerrain();
      A.render(canvas,s,view,0,1,null,null,null,[],[],[],true,'story');
      return types.map((_,i) => g.getImageData(i%4*2*size,(1+Math.floor(i/4)*2)*size,size,size).data);
    };
    const different = (a,b) => {
      let n=0;
      for (let i=0;i<a.length;i+=4) {
        if (Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>72) n++;
      }
      return n;
    };
    const failures = [], frames = {};
    for (const [tick,weather] of [[12,'clear'],[36,'clear'],[36,'storm'],[12,'cold']]) {
      s.tick=tick; s.weather=weather;
      const empty = paint(false), scene = paint(true);
      if (capture) frames[weather+tick] = canvas.toDataURL().split(',')[1];
      for (const [i,type] of types.entries()) {
        const area = different(empty[i],scene[i]);
        if (area<85) failures.push({weather,tick,type,area});
      }
      for (const [a,b] of [['hut','damagedHut'],['hut','pantry'],['hut','infirmary'],['heater','cooler'],['stove','heater'],
        ['latrine','hut'],['latrine','bathroom'],['privacyScreen','latrine'],['washstand','cistern'],['bathroom','cooler'],
        ['hearth','stove'],['hearth','heater'],['hearth','smelter'],['stove','generator'],['heater','generator'],
        ['generator','battery'],['battery','powerStation'],['cooler','powerStation']]) {
        const area = different(scene[types.indexOf(a)],scene[types.indexOf(b)]);
        if (area<110) failures.push({weather,tick,a,b,area});
      }
    }
    return { failures, frames };
  }, !!process.env.AMBER_SCREENSHOTS);
  for (const [name,data] of Object.entries(frames)) {
    require('node:fs').writeFileSync(resolve(require('node:os').tmpdir(),'amber_'+name+'.png'),Buffer.from(data,'base64'));
  }
  assert.deepEqual(failures, []);
});

test('all professions keep a distinct roster portrait for the same resident and weather', async t => {
  const page = await mobile(t);
  const matches = await page.evaluate(() => {
    const C=Colony.forMap(1), person=C.create(711).colonists[0];
    const canvas = document.createElement('canvas');
    canvas.width=31; canvas.height=33;
    const g=canvas.getContext('2d',{willReadFrequently:true}), matches=[];
    for (const weather of ['clear','rain','cold']) {
      const seen=new Map();
      for (const job of Object.keys(C.jobs)) {
        const portrait=ColonyArt.portrait({...person, job},'story',weather);
        g.clearRect(0,0,31,33);
        g.drawImage(portrait,0,0,31,33);
        const key=canvas.toDataURL();
        if (seen.has(key)) matches.push([weather,job,seen.get(key)]);
        seen.set(key,job);
      }
    }
    return matches;
  });
  assert.deepEqual(matches, []);
});

test('storybook atlas marks only explored settlements and keeps labels off their flags', async t => {
  const page = await mobile(t, fixture, true);
  const counts = await page.evaluate(() => {
    const A = ColonyArt, C = Colony.forMap(3);
    const state = C.create(711, C.emptyMeta(), { mapVersion: 3, colonyCount: 6 });
    const canvas = document.createElement('canvas');
    canvas.width = 900; canvas.height = 640;
    const view = { x: 150, y: 20, min: .1, scale: .1 };
    const pin = ColonyIllustration.pin, seen = [];
    ColonyIllustration.pin = (g, x, y, color, own) => {
      seen.push({ x, y, own });
      pin(g, x, y, color, own);
    };
    const paint = fog => {
      seen.length = 0;
      state.visionEnabled = fog;
      A.render(canvas, state, view, 0, 1, null, null, null, [], [], [], true, 'story');
      const labels = A.siteLabels(canvas, view, state);
      const overlaps = seen.some(p => labels.some(l => l.x < p.x + 10 && l.x+l.width > p.x-10 &&
        l.y < p.y && l.y+l.height > p.y-22));
      return [seen.length, seen.filter(p => p.own).length, overlaps];
    };
    try { return [paint(true), paint(false), paint(true)]; }
    finally { ColonyIllustration.pin = pin; }
  });
  assert.deepEqual(counts, [[1,1,false],[6,1,false],[1,1,false]]);
});

test('storybook menu descriptions fit the controls at a narrow phone width', async t => {
  const page = await mobile(t);
  await page.setViewportSize({ width: 320, height: 640 });
  await tap(page, 'Меню');
  const heights = await page.locator('#sheet-body .action').evaluateAll(buttons =>
    buttons.map(button => button.scrollHeight - button.clientHeight));
  assert.ok(heights.length && heights.every(extra => extra <= 1), JSON.stringify(heights));
});

test('graphics swaps the live world and portraits without resetting the colony', async t => {
  const state = C.create(711);
  const page = await mobile(t, { state, meta: C.emptyMeta() });
  const previews = await page.evaluate(() => Object.keys(Colony.builds).map(type => {
    const canvas = ColonyArt.buildThumb(type);
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    return { image: canvas.toDataURL(), visible: data.some((value, index) => index % 4 === 3 && value > 0) };
  }));
  assert.ok(previews.every(preview => preview.visible));
  assert.equal(new Set(previews.map(preview => preview.image)).size, previews.length);
  const world = page.locator('#world');
  const raster = () => world.evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(20, 120, 30, 30);
    return data.reduce((sum, byte, index) => sum + byte * (index % 13), 0);
  });
  const portrait = () => page.locator('#people .portrait').first().evaluate(canvas =>
    canvas.getContext('2d').getImageData(1, 1, 1, 1).data[0]);
  await page.waitForFunction(() => document.querySelector('#world').getContext('2d').getImageData(20, 120, 1, 1).data[3]);
  const pixel = await raster();
  const face = await portrait();
  const bounds = await world.boundingBox();
  await tap(page, 'Запустить время');
  await tap(page, 'Меню');
  await tap(page, /^Графика/);
  await tap(page, /^Тушь/);
  await page.waitForFunction(previous => {
    const { data } = document.querySelector('#world').getContext('2d').getImageData(20, 120, 30, 30);
    return previous !== data.reduce((sum, byte, index) => sum + byte * (index % 13), 0);
  }, pixel);
  assert.equal(await page.locator('.game').getAttribute('data-graphics'), 'ink');
  assert.equal(await page.getByRole('button', { name: 'Пауза', exact: true }).count(), 1);
  assert.notEqual(await portrait(), face);
  assert.deepEqual(await world.boundingBox(), bounds);
  const saved = await snapshot(page);
  assert.equal(saved.state.seed, state.seed);
  assert.equal(saved.settings.graphics, 'ink');
  await page.reload();
  assert.equal(await page.locator('.game').getAttribute('data-graphics'), 'ink');
  await tap(page, 'Меню');
  await tap(page, /^Графика/);
  await tap(page, /^Долина/);
  assert.equal(await page.locator('.game').getAttribute('data-graphics'), 'pixel');
  await tap(page, 'Меню');
  await tap(page, /^Графика/);
  await tap(page, /^Сказка/);
  await page.reload();
  assert.equal(await page.locator('.game').getAttribute('data-graphics'), 'story');
});

test('labels on the full map lead directly to a point of interest', async t => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const site = C.landmarkPosition(C.landmarks.find(site => site.id === 'rocks'));
  discover(state, site);
  const page = await mobile(t, { state, meta });
  await page.evaluate(() => {
    const paint = ColonyArt.render;
    ColonyArt.render = (canvas, state, view, ...args) => {
      window.mapLabels = ColonyArt.siteLabels(canvas, view, state);
      paint(canvas, state, view, ...args);
    };
  });
  await tap(page, 'Походы');
  await tap(page, /^Обзор долины/);
  await page.waitForFunction(pos => window.mapLabels?.some(label => label.pos === pos), site);
  const marker = await page.evaluate(pos => window.mapLabels.find(label => label.pos === pos), site);
  await page.touchscreen.tap(marker.x + marker.width / 2, marker.y + 8);
  await page.getByRole('heading', {name: 'Валун'}).waitFor();
  await tap(page, 'Добыть камень');
  assert.equal((await snapshot(page)).state.tiles[site].order, 'mine');
});
