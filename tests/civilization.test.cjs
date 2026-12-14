const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../Colony/Web/sim.js');
const Civ = require('../Colony/Web/civilization.js');

function reload(s) {
  const copy = C.unpackState(JSON.parse(JSON.stringify(C.packState(s))));
  C.expandSave(copy);
  return copy;
}

for (const mapVersion of [1, 3]) test('personal history and the shared clock reload on map ' + mapVersion, () => {
  const s = C.create(711, undefined, { mapVersion, colonyCount: 2 });
  for (const seat of C.colonies(s)) {
    const [first, second] = seat.colonists;
    delete first.history;
    delete first.generation;
    for (let i = 0; i < 30; i++) Civ.remember(seat, second, String(i));
  }
  const saved = reload(s);
  assert.equal(C.colonies(saved).length, 2);
  saved.pause = false;
  assert.ok(C.advance(saved, C.emptyMeta()));
  for (const seat of C.colonies(saved)) {
    const [first, second] = seat.colonists;
    assert.equal(first.generation, 1);
    assert.deepEqual(first.history, []);
    assert.equal(second.history.length, 24);
    assert.deepEqual(second.history[0], { tick: 0, text: '29' });
    assert.equal(seat.tick, 1);
  }
});

function camp() {
  const s = C.create(711, undefined, { mapVersion: 1 });
  s.animals = [];
  s.threats.next = s.incidents.next = 100000;
  for (let y = -5; y <= 5; y++) for (let x = -6; x <= 6; x++)
    s.tiles[C.home + x + C.W * y] = { type: 'grass', variant: 0 };
  s.stock.food = 200;
  s.tick = 6;
  s.pause = false;
  const [c, ...others] = s.colonists;
  c.pos = c.from = C.home;
  for (const other of others) C.setDraft(s, other.id, true);
  return { s, c, step: () => assert.ok(C.advance(s, C.emptyMeta())) };
}

test('a skilled worker prefers familiar work but obeys a higher priority', () => {
  for (const [level, high, expected] of [[1, false, 'build'], [6, false, 'wood'], [6, true, 'build']]) {
    const { s, c, step } = camp();
    c.job = 'heal';
    c.skills.wood.level = level;
    s.tiles[C.home - 2].type = 'tree';
    assert.ok(C.setOrder(s, C.home + 4, 'floor'));
    if (high) C.setWorkPriority(s, c.id, 'build', 1);
    step();
    assert.equal(c.task?.job, expected);
    if (expected === 'wood') assert.match(C.decisionReason(s, c), /навык ур. 6/);
    if (high) assert.match(C.decisionReason(s, c), /Высокий/);
  }
});

function lab() {
  const setup = camp(), { s, c } = setup;
  const pos = C.home - 2 * C.W;
  s.tiles[pos].type = 'researchBench';
  c.pos = c.from = C.productionCell(s, pos);
  C.setWorkPriority(s, c.id, 'research', 1);
  C.setResearch(s, 'preservation');
  return setup;
}

test('research credits survive a switch, and old craft priorities migrate only once', () => {
  const { s, c, step } = lab();
  for (let i = 0; i < 6; i++) step();
  assert.equal(c.task.job, 'research');
  assert.equal(c.skills.research.xp, 1);
  assert.equal(c.skills.craft.xp, 0);
  assert.ok(C.setResearch(s, 'irrigation'));
  const restored = reload(s);
  for (let i = 0; i < 2; i++) C.advance(restored, C.emptyMeta());
  assert.equal(restored.colonists[0].skills.research.xp, 2);
  delete c.skills.research;
  c.work = { craft: 0 };
  C.expandSave(s);
  assert.equal(C.workPriority(c, 'research'), 0);
  C.setWorkPriority(s, c.id, 'craft', 1);
  C.expandSave(s);
  assert.equal(C.workPriority(c, 'research'), 0);
});

test('a science level offers three distinct choices and accepts just one after reload', () => {
  const { s, c, step } = lab();
  c.skills.research.xp = C.xpTarget(1) - 1;
  for (let i = 0; i < 4; i++) step();
  const saved = reload(s), [offer] = saved.offers;
  assert.equal(offer.job, 'research');
  assert.equal(new Set(offer.cards).size, 3);
  assert.ok(offer.cards.every(id => C.perks.find(p => p.id === id).job === 'research'));
  assert.ok(C.pick(saved, offer.cards[0], offer));
  assert.equal(C.pick(saved, offer.cards[1], offer), false);
  assert.deepEqual(saved.colonists[0].perks, [offer.cards[0]]);
  assert.match(saved.colonists[0].history[0].text, /способность/);
});

test('science cards change actual work, energy and the first contribution only', () => {
  function study(perks, tick = 12) {
    const { s, c, step } = lab();
    c.perks = perks;
    s.tick = tick;
    step(); step();
    return { work: s.research.progress.preservation, energy: c.energy };
  }
  assert.equal(study(['daylight']).work, 2.5);
  assert.equal(study(['daylight'], 26).work, 2);
  const pair = study(['daylight', 'quietStudy']);
  assert.equal(pair.work, 2.9);
  assert.ok(pair.energy > study([]).energy);
  assert.equal(study(['firstDraft']).work, 7);
});

test('completed talks with a more experienced friend teach once per day', () => {
  const { s, c, step } = camp(), b = s.colonists[1];
  b.drafted = false;
  b.pos = b.from = c.pos + 1;
  s.bonds['0:1'] = 2;
  b.skills.mine.level = 3;
  for (let i = 0; i < 2; i++) {
    for (const [person, other] of [[c,b],[b,c]]) person.task = {
      job:'leisure', kind:'talk', partner:other.id, path:[], pos:person.pos, until:20, work:2, duration:3
    };
    step();
  }
  assert.equal(c.skills.mine.xp, 3);
  assert.match(c.history[0].text, /Добыча/);
  assert.ok(c.history.some(event => event.text.includes('дружба')));
});

function householdCamp() {
  const setup = camp(), { s, c } = setup;
  c.skills.farm.level = 2;
  for (let i = 0; i < 3; i++) s.tiles[C.home - 3 * C.W + i].type = 'hut';
  return setup;
}

test('a winter planner switches the next sowing, protects a ripe crop and restores full meals', () => {
  const {s,c,step} = householdCamp();
  const fields = [C.home+2,C.home+3];
  for (const pos of fields) Object.assign(s.tiles[pos],{type:'field',fieldCrop:'greens',fieldZoneId:1,plantedCrop:'greens',ready:1});
  s.tick = 8*C.DAY;
  s.stock.wood = 40;
  s.rations = 'light';
  c.mood = 43;
  assert.ok(C.setAutoColony(s,true));
  step();
  for (const pos of fields) {
    assert.equal(s.tiles[pos].fieldCrop,'roots');
    assert.equal(s.tiles[pos].plantedCrop,'greens');
  }
  assert.equal(s.rations,'full');
  assert.ok(c.leisurePlan || c.task?.job === 'leisure');
});

test('a small camp with two days of food keeps its farmer home before a long winter scouting trip', () => {
  const s = C.create(42,undefined,{scenario:'pioneers',mapVersion:3,colonyCount:3,eraProgression:true});
  s.visionEnabled = true;
  s.pause = false;
  s.animals = [];
  s.stock.food = 18;
  s.tick = 7*C.DAY + 4;
  s.incidents.next = s.threats.next = 100000;
  const [first,farmer,last] = s.colonists;
  first.energy = last.energy = 45;
  C.setWorkPriority(s,farmer.id,'farm',1);
  assert.ok(C.setAutoColony(s,true));
  assert.ok(C.advance(s,C.emptyMeta()));
  assert.equal(C.colonies(s).length,3);
  assert.ok(C.colonies(s).slice(1).every(other => !C.acquainted(s,other)));
  assert.equal(s.colonists.some(c=>c.task?.job === 'move'),false);
});

test('a bot plans a generator through normal building orders and cannot power a new grid for free', () => {
  const {s,step} = householdCamp();
  s.stock.wood = 60;
  s.stock.copper = 3;
  s.research = {completed:['grid'], active:'irrigation', progress:{irrigation:0}};
  s.grid = {installed:true,line:null,charge:0,batches:0};
  s.tiles[C.home - 2*C.W].type = 'researchBench';
  s.tick = 8;
  assert.ok(C.setAutoColony(s,true));
  step();
  assert.ok(s.tiles.some(tile => tile.order === 'generator'));
  assert.equal(s.grid.charge,0);
  assert.equal(C.gridStatus(s).legacy,false);
});

test('apprentices use real provisions and inherit the mentor’s strongest trade', () => {
  const { s, c } = householdCamp();
  const order = { kind:'apprentice', person:c.id };
  assert.ok(C.colonyCommand(s, -1, order));
  assert.equal(C.colonyCommand(s, -1, order), false);
  assert.equal(s.stock.food, 194);
  const apprentice = s.colonists.at(-1);
  assert.equal(apprentice.job, 'farm');
  assert.equal(C.bond(s, apprentice, c), 2);
  assert.equal(apprentice.generation, 1);
  assert.equal(C.workPriority(apprentice, 'farm'), 1);
});

test('a foster child needs meals and grows into an independent second generation after reload', () => {
  const { s, c, step } = householdCamp();
  assert.ok(C.colonyCommand(s, -1, { kind:'foster', person:c.id }));
  assert.equal(C.foodOutlook(s).foodPerDay, 10);
  const [child] = s.children;
  s.stock.food = 0;
  s.tick = C.DAY - 1;
  step();
  assert.ok(child.hungry);
  assert.equal(child.raised, 0);
  child.raised = 27;
  const saved = reload(s);
  saved.stock.food = 40;
  saved.tick = C.DAY * 2 - 1;
  C.advance(saved, C.emptyMeta());
  const adult = saved.colonists.at(-1);
  assert.equal(adult.id, child.id);
  assert.equal(adult.generation, 2);
  assert.equal(adult.skills.farm.xp, 14);
  assert.equal(saved.children.length, 0);
  assert.equal(C.bond(saved, adult, c), 4);
});

test('a powered workshop debits real stacks, waits for hauling and can be stopped', () => {
  const { s, c, step } = camp(), pos = C.home - 3 * C.W;
  C.setDraft(s, c.id, true);
  const select = line => C.colonyCommand(s, -1, { kind:'industry', line });
  assert.equal(select('iron'), false);
  s.research = { completed:['grid'], progress:{}, active:null };
  assert.ok(select('iron'));
  assert.equal(select('meal'), false);
  assert.match(C.industryStatus(s).reason, /Плавильня/);
  s.tiles[pos].type = 'smelter';
  s.stock.ironOre = 4;
  s.stacks.push({ pos: C.home + 3, key:'ironOre', amount:4 });
  s.stock.wood = 0;
  assert.match(C.industryStatus(s).reason, /генератора/);
  s.stock.wood = 1;
  step(); step();
  assert.equal(s.stock.wood, 0);
  assert.equal(s.stock.ironOre, 2);
  assert.equal(s.stacks[0].amount, 2);
  assert.equal(s.stock.iron, 0);
  assert.equal(s.piles.find(item => item.key === 'iron').amount, 2);
  assert.equal(s.grid.charge, 4);
  assert.match(C.industryStatus(s).reason, /выгрузки/);
  for (let i = 0; i < 8; i++) step();
  assert.equal(s.grid.batches, 1);
  assert.ok(select(null));
  assert.equal(reload(s).grid.charge, 4);
});

test('a project checks dependencies and supplies before a one-time withdrawal', () => {
  const { s } = lab();
  assert.equal(C.setResearch(s, 'robotics'), false);
  assert.equal(C.setResearch(s, 'stonecraft'), false);
  s.research.completed.push('preservation');
  s.stock.stone = 2;
  assert.equal(C.setResearch(s, 'stonecraft'), false);
  assert.deepEqual(C.researchStatus(s, 'stonecraft').shortage, ['stone']);
  s.stock.stone++;
  assert.ok(C.setResearch(s, 'stonecraft'));
  assert.equal(s.stock.stone, 0);
  assert.ok(C.setResearch(s, null));
  const saved = reload(s);
  assert.ok(C.setResearch(saved, 'stonecraft'));
  assert.equal(saved.stock.stone, 0);
});

test('research leaves reserved construction supplies on the correct shelf', () => {
  const { s, c } = camp();
  s.research = { completed:['preservation'], progress:{}, active:null };
  s.stock.stone = 5;
  s.stacks = [{ key:'stone', amount:3, pos:1 }, { key:'stone', amount:2, pos:2 }];
  c.task = { job:'build', input:{ key:'stone', amount:3, stored:true, source:1 } };
  assert.equal(C.setResearch(s, 'stonecraft'), false);
  s.stock.stone++;
  s.stacks[1].amount++;
  assert.ok(C.setResearch(s, 'stonecraft'));
  assert.equal(s.stock.stone, 3);
  assert.deepEqual(s.stacks, [{ key:'stone', amount:3, pos:1 }]);
});

test('three builders construct desks and research every era across a frontier reload', () => {
  const meta = C.emptyMeta(), engine = C.forMap(3);
  let s = C.create(711, meta, { colonyCount:1 });
  const home = engine.campPosition(s);
  s.incidents.next = s.threats.next = 100000;
  s.animals = [];
  for (let y = -7; y <= 7; y++) for (let x = -7; x <= 7; x++)
    s.tiles[home + x + y * engine.W] = { type:'grass', variant:0 };
  for (let i = 0; i < 2; i++) s.tiles[home - 3 * engine.W + i].type = 'hut';
  s = reload(s);
  Object.assign(s.stock, { wood:1000, food:5000, stone:100, iron:100, copper:100, blocks:100, meds:20 });
  s.pause = false;
  for (const [i, c] of s.colonists.entries()) {
    C.setWorkPriority(s, c.id, 'research', 1);
    assert.ok(C.setOrder(s, home + 2 + engine.W * 2 * i, 'researchBench'));
  }
  const eras = new Set([0]);
  for (let i = 0; i < 1200; i++) {
    if (!s.research?.active) {
      const next = Object.keys(C.technologies).find(id => {
        const project = C.researchStatus(s, id);
        return !project.completed && project.available;
      });
      if (!next) break;
      assert.ok(C.setResearch(s, next));
    }
    while (s.offers.length) assert.ok(C.pick(s, s.offers[0].cards[0]));
    assert.ok(C.advance(s, meta));
    eras.add(C.eraIndex(s));
    if (i === 250) s = reload(s);
  }
  assert.equal(C.buildings(s, 'researchBench'), 3);
  assert.ok(s.colonists.every(c => c.skills.research.level > 1));
  assert.deepEqual(new Set(s.research.completed), new Set(Object.keys(C.technologies)));
  assert.equal(eras.size, 10);
  assert.equal(C.eraIndex(reload(s)), 9);
  assert.equal(C.gridStatus(reload(s)).legacy,false);
});

test('atomic power runs a robotic line without fuel and a freight order arrives only once', () => {
  const { s, c, step } = camp();
  C.setDraft(s, c.id, true);
  s.research = { completed:Object.keys(C.technologies), progress:{}, active:null };
  s.tiles[C.home - 3 * C.W].type = 'stonecutter';
  Object.assign(s.stock, { wood:0, iron:2, stone:4 });
  assert.ok(C.colonyCommand(s, -1, { kind:'industry', line:'blocks' }));
  s.grid.charge = 5;
  s.tick = 11;
  step();
  assert.equal(s.grid.charge, 6);
  assert.equal(s.stock.stone, 2);
  assert.ok(C.colonyCommand(s, -1, { kind:'flight' }));
  assert.equal(C.colonyCommand(s, -1, { kind:'flight' }), false);
  assert.equal(s.stock.iron, 0);
  const saved = reload(s);
  saved.tick = saved.flight.due - 1;
  for (let i = 0; i < 2; i++) C.advance(saved, C.emptyMeta());
  assert.equal(saved.flight, undefined);
  assert.equal(saved.piles.filter(item => item.key === 'jerky').reduce((n, item) => n + item.amount, 0), 12);
});

test('a neighboring camp pays from its own stock and cannot skip a prerequisite', () => {
  const s = C.create(711, undefined, { mapVersion: 1, colonyCount: 2 });
  const [, bot] = C.colonies(s);
  bot.research = { completed:['preservation'], progress:{}, active:null };
  bot.stock.stone = 3;
  assert.equal(C.colonyCommand(s, bot.id, { kind:'research', topic:'grid' }), false);
  assert.ok(C.colonyCommand(s, bot.id, { kind:'research', topic:'stonecraft' }));
  assert.equal(bot.stock.stone, 0);
  assert.equal(s.research, undefined);
});

test('one hundred frontier residents walk, work and survive the winter across a reload', () => {
  const { measure } = require('./population.cjs');
  const report = measure();
  assert.equal(report.population, 100);
  assert.equal(report.ticks, C.DAY * C.WINTER_DAYS);
  assert.equal(report.veryHungry, 0);
  assert.equal(report.workers, 100);
  assert.equal(report.moved, 100);
  assert.ok(report.fields > 0 && report.floors > 0);
});

test('primitive rules apply to both seats and leave standard starts alone', () => {
  const s = reload(C.create(711, undefined, { mapVersion:1, colonyCount:2, eraProgression:true }));
  const [, bot] = C.colonies(s);
  for (const seat of [s, bot]) {
    assert.match(C.buildRestriction(seat, 'hospitalBed'), /Больничное дело/);
    assert.match(C.buildRestriction(seat, 'smelter'), /Шлифовка/);
    assert.equal(C.buildRestriction(seat, 'researchBench'), '');
  }
  s.research = { completed:['preservation', 'stonecraft'], progress:{}, active:null };
  assert.equal(C.buildRestriction(s, 'smelter'), '');
  assert.match(C.buildRestriction(bot, 'smelter'), /Шлифовка/);
  assert.equal(C.buildRestriction(camp().s, 'smelter'), '');
});

test('a primitive camp mines stone, builds its first smelter and funds bronze with local copper', () => {
  const meta = C.emptyMeta();
  const s = C.create(711, meta, { mapVersion:1, eraProgression:true });
  const home = C.campPosition(s), kiln = home + 2;
  for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++)
    s.tiles[home + x + C.W * y] = { type:'grass', variant:0 };
  s.pause = false;
  s.incidents.next = s.threats.next = 100000;
  s.animals = [];
  s.stock.food = 200;
  s.stock.wood = 100;
  const until = ready => {
    for (let i = 0; i < 250 && !ready(); i++) {
      assert.ok(C.advance(s, meta));
      while (s.offers.length) C.pick(s, s.offers[0].cards[0]);
    }
    assert.ok(ready());
  };
  assert.equal(C.setOrder(s, kiln, 'smelter'), false);
  assert.ok(C.setOrder(s, home - 3 * C.W, 'researchBench'));
  for (const [pos, type] of [[home-2,'boulder'], [home-3,'boulder'], [home-4,'copperVein']]) {
    s.tiles[pos].type = type;
    assert.ok(C.queuePlacement(s, [pos], 'mineArea'));
  }
  assert.ok(C.setResearch(s, 'preservation'));
  until(() => !s.research.active && s.stock.stone >= 11);
  assert.ok(C.setResearch(s, 'stonecraft'));
  until(() => !s.research.active);
  assert.ok(C.setOrder(s, kiln, 'smelter'));
  assert.ok(C.setResearch(s, 'irrigation'));
  until(() => s.tiles[kiln].type === 'smelter' && s.stock.copperOre >= 2);
  assert.ok(C.setSmelt(s, kiln, 'copper'));
  until(() => s.stock.copper === 2 && !s.research.active);
  assert.ok(C.setResearch(s, 'bronze'));
  assert.equal(s.stock.copper, 0);
  until(() => C.eraIndex(s) === 2);
  assert.equal(C.buildRestriction(s, 'stove'), '');
});
