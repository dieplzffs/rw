const { test } = require('node:test');
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');
const C = { ...Sim, create: (seed, meta, options) => Sim.create(seed, meta, { mapVersion: 1, ...options }) };
const T = require('../Colony/Web/trail.js');

function play(s, meta, observe = () => {}, days = C.WINTER_DAYS) {
  s.pause = false;
  const target = days * C.DAY;
  for (let steps = 0; !s.result && s.tick < target && steps < target * 2; steps++) {
    observe(s);
    if (s.offers.length) {
      assert.equal(new Set(s.offers[0].cards).size, 3);
      C.pick(s, s.offers[0].cards[0]);
    } else if (s.event) assert.ok(C.chooseEvent(s, 0) || C.chooseEvent(s, 1));
    else assert.ok(C.advance(s, meta));
  }
  assert.ok(s.result || s.tick >= target, 'the run reaches the checkpoint or ends');
  return s;
}

function roomLayout(contents = ['bed', 'bed', 'floor', 'floor'], width = 4) {
  const anchor = C.home - 4 * C.W - 1;
  const plan = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < width; x++) {
    const wall = x === 0 || x === width - 1 || y === 0 || y === 3;
    const type = y === 3 && x === 1 ? 'door' : wall ? 'wall' : contents[(y - 1) * (width - 2) + x - 1];
    plan.push({ pos: anchor + y * C.W + x, type });
  }
  return plan;
}

function queueRoomParts(s, plan) {
  const boundary = plan.filter(({type}) => ['wall', 'door'].includes(type)).map(({pos}) => pos);
  assert.equal(C.queuePlacement(s, boundary, 'wall'), boundary.length);
  for (const {pos, type} of plan) if (type && type !== 'wall') assert.ok(C.setOrder(s, pos, type), type);
}

function peacefulCamp(count = 3) {
  const meta = C.emptyMeta(), s = C.create(711,meta);
  s.colonists.length = count;
  s.animals = []; s.piles = []; s.stacks = [];
  for (let pos = 0; pos < s.tiles.length; pos++) s.tiles[pos] = { type:'grass', variant:0 };
  s.tick = 6; s.weather = 'clear'; s.pause = false;
  s.threats.next = s.incidents.next = 10000;
  for (const [i,c] of s.colonists.entries()) {
    c.pos = c.from = C.home + i;
    for (const job of Object.keys(C.workTypes)) C.setWorkPriority(s,c.id,job,0);
  }
  return { s, meta };
}

test('recreation pairs meet before talking, keep one clock on reload and form a friendship', () => {
  const {s,meta} = peacefulCamp(2);
  const [a,b] = s.colonists;
  b.pos = b.from = a.pos + 3;
  s.bonds['0:1'] = 2;
  a.recreation = b.recreation = 20;
  C.advance(s,meta);
  assert.equal(a.task.kind, 'talk');
  assert.equal(b.task.partner, a.id);
  assert.equal(C.bond(s,a,b), 2);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(restored);
  const [p,q] = restored.colonists;
  restored.pause = false;
  until(restored,meta,() => !!p.memory, 7);
  assert.equal(C.distance(p.pos,q.pos),1);
  assert.equal(C.bond(restored,p,q), 3);
  assert.equal(p.memory.partner,q.id);
  assert.equal(q.memory.topic,p.memory.topic);
  assert.ok(p.recreation > 45 && q.recreation > 45);
});

test('recreation interruption frees both participants without rewarding an unfinished conversation', () => {
  const {s,meta} = peacefulCamp(2);
  const [a,b] = s.colonists;
  assert.ok(C.colonyCommand(s,C.colonyId(s),{kind:'leisure',person:a.id,activity:'talk'}));
  C.advance(s,meta);
  assert.equal(a.task.kind,'talk');
  assert.ok(C.setDraft(s,b.id,true));
  C.advance(s,meta);
  assert.equal(a.task,null);
  assert.equal(C.bond(s,a,b),0);
  assert.equal(a.memory,undefined);
  assert.equal(C.planLeisure(s,b.id,'explore'),false);
});

test('recreation scouting reveals terrain on foot and returns to the departure cell', () => {
  const {s,meta} = peacefulCamp(1);
  s.visionEnabled = true;
  C.vision(s);
  const original = s.explored, c = s.colonists[0], start = c.pos;
  assert.ok(C.planLeisure(s,c.id,'explore'));
  assert.equal(original,s.explored);
  C.advance(s,meta);
  assert.equal(c.task.kind,'explore');
  assert.ok(C.distance(c.pos,start) <= 1);
  assert.ok(C.distance(c.task.pos,start)>8);
  until(s,meta,()=>c.memory?.kind==='explore' && !c.task,32);
  assert.equal(c.pos,start);
  assert.notEqual(s.explored,original);
});

test('recreation mental breaks have warnings, two behaviors, a cooldown and help from friends', () => {
  for (const trait of ['calm','hardy']) {
    const {s,meta} = peacefulCamp(2);
    const [a,b] = s.colonists;
    a.trait=trait; a.mood=9; a.strain=3; a.nextLeisure=60;
    b.nextLeisure=60;
    C.advance(s,meta);
    assert.ok(s.log.some(entry=>entry.text.includes('на грани срыва')));
    a.strain=14;
    s.bonds['0:1']=3;
    C.advance(s,meta);
    assert.equal(a.task.kind,trait==='calm'?'quiet':'restless');
    until(s,meta,()=>!!a.composedUntil,14);
    assert.equal(a.memory.partner,b.id);
    assert.equal(b.memory.kind,'support');
    assert.ok(C.bond(s,a,b)>3);
    assert.ok(a.mood>18);
    assert.ok(a.composedUntil>s.tick);
  }
});

test('beauty survey matches the mood calculation, credits each tile once and respects fog', () => {
  const {s} = peacefulCamp(1);
  const pos = C.home;
  s.tiles[pos] = {type:'grass',floor:true,floorKind:'tileFloor'};
  s.tiles[pos + 1] = {type:'table',floor:true};
  s.tiles[pos + 2] = {type:'furniturePart',partOf:pos + 1};
  s.tiles[pos - 1] = {type:'wall'};
  s.tiles[pos - 2] = {type:'lamp'};
  s.animals = [{id:100,kind:'deer',pos:pos+C.W}];
  s.piles.push({key:'stone',amount:3,pos:pos+C.W});
  s.fires = [{pos:pos-C.W,until:30}];
  const survey = C.beautySurvey(s);
  for (const cell of [pos, pos+2, pos-C.W, pos+C.W, pos-2, 0, C.W-1, s.tiles.length-1]) {
    const current = survey.read(cell,true);
    assert.deepEqual(survey.read(cell),C.surroundings(s,cell));
    assert.equal(current.cells.reduce((total,t)=>total+t.value,0),current.score);
    assert.equal(current.partial,false);
  }
  assert.equal(survey.read(pos,true).cells.some(t=>t.pos===pos-2),false);
  assert.equal(survey.read(pos).score,2+1+3+3-2-10);
  s.visionEnabled=true;
  const edge = pos+8;
  s.tiles[edge+1] = {type:'lamp'};
  const limited = C.beautySurvey(s);
  assert.equal(limited.read(edge+1,true),null);
  assert.ok(limited.read(edge,true).partial);
  assert.equal(limited.read(edge).score,0);
  assert.equal(limited.read(edge,true).cells.some(t=>t.pos===edge+1),false);
  s.visionEnabled=false;
  assert.equal(C.beautySurvey(s).read(edge).score,C.beauty.lamp);
});

test('beauty counts furniture once, excludes hidden clutter and changes mood', () => {
  const {s,meta} = peacefulCamp(1), other = structuredClone(s);
  assert.ok(Object.values(C.builds).every(obj=>Number.isFinite(obj.beauty)));
  const pos = C.home;
  s.tiles[pos+1] = {type:'table'};
  s.tiles[pos+2] = {type:'furniturePart',partOf:pos+1};
  assert.equal(C.surroundings(s,pos).score,C.beauty.table);
  s.tiles[pos+1] = {type:'wall'};
  s.tiles[pos+2] = {type:'lamp'};
  assert.equal(C.surroundings(s,pos).score,0);
  s.tiles[pos+1] = {type:'grass',variant:5};
  assert.equal(C.surroundings(s,pos).score,C.beauty.lamp+C.beauty.berries);
  other.piles.push({key:'stone',amount:3,pos:pos+1});
  assert.ok(C.surroundings(other,pos).clutter<0);
  C.advance(s,meta); C.advance(other,structuredClone(meta));
  assert.ok(s.colonists[0].mood>other.colonists[0].mood);
});

test('work progress reads the actual woodcutting and station timers, including a linked cell', () => {
  const {s} = peacefulCamp(1), c = s.colonists[0];
  const pos = c.pos+1;
  s.tiles[pos] = {type:'tree',order:'wood'};
  c.task = {job:'wood',pos,path:[],work:2};
  assert.equal(C.workProgress(s,pos).fraction, .4);
  s.tiles[pos] = {type:'butcherTable'};
  s.tiles[pos+1] = {type:'furniturePart',partOf:pos};
  c.task = {job:'butcher',pos,path:[],work:3};
  assert.equal(C.workProgress(s,pos+1).fraction,.75);
  c.task=null;
  assert.equal(C.workProgress(s,pos),null);
});

function furnishedCamp(count = 1) {
  const {s,meta} = peacefulCamp(count), at = (x,y) => C.home + x + C.W*y;
  for (let y=-5; y<=-1; y++) for (let x=-3; x<=3; x++) {
    const wall = Math.abs(x) === 3 || y === -5 || y === -1;
    s.tiles[at(x,y)] = wall ? { type:x === 0 && y === -1 ? 'door' : 'wall' } : { type:'grass', floor:true };
  }
  const bed = at(-2,-4), table = at(1,-4), seat = at(2,-4), entry = at(0,-2);
  s.tiles[bed].type = 'bed';
  s.tiles[bed+C.W] = { type:'furniturePart', partOf:bed, floor:true };
  s.tiles[table].type = 'table';
  s.tiles[table+C.W] = { type:'furniturePart', partOf:table, floor:true };
  s.tiles[seat].type = 'bench';
  s.tiles[at(-2,-2)].type = 'lamp';
  return {s,meta,at,bed,table,seat,entry};
}

test('room report follows the walls, roles, free floor and fog without double-counting furniture', () => {
  const {s,at,bed,table,entry} = furnishedCamp();
  const r = C.roomReport(s,bed+C.W);
  assert.deepEqual(r.roles,['Спальня','Столовая']);
  assert.equal(r.area,15);
  assert.equal(r.free,9);
  assert.equal(r.decor,15+3+3+1+4);
  assert.equal(r.cleanliness,100);
  assert.ok(r.sleep > 0 && r.meal > 0);
  const visibility = new Uint8Array(s.tiles.length).fill(1);
  visibility[entry] = 0;
  assert.equal(C.roomReport(s,entry,visibility),null);
  assert.deepEqual(C.roomReport(s,bed,visibility),{partial:true});
  s.tiles[at(0,-1)].doorOpen = true;
  s.roofs = { [entry]:false };
  assert.equal(C.roomReport(s,table).roof,14);
  for (let y=-4;y<=-2;y++) s.tiles[at(0,y)].type = 'wall';
  assert.deepEqual(C.roomReport(s,bed).roles,['Спальня']);
  assert.deepEqual(C.roomReport(s,table).roles,['Столовая']);
  s.tiles[at(-3,-3)].type = 'grass';
  assert.equal(C.roomReport(s,bed),null);
  assert.equal(C.roomReport(s,table).area,6);
});

test('room impressions come from completed activities, persist on reload and expire separately', () => {
  const {s,meta,bed,seat,table} = furnishedCamp(), c = s.colonists[0];
  c.pos = c.from = bed;
  c.energy = 80;
  c.task = { job:'rest',pos:bed,path:[] };
  C.advance(s,meta);
  assert.equal(C.roomMood(s,c),0);
  until(s,meta,() => !!c.roomThoughts?.sleep,4);
  assert.ok(C.roomMood(s,c) > 0);
  c.pos = c.from = seat;
  c.carry = {key:'meal',amount:1};
  c.task = {job:'eat',pos:table,seat,path:[]};
  C.advance(s,meta);
  assert.equal(c.roomThoughts.meal,undefined);
  C.advance(s,meta);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(restored);
  const p = restored.colonists[0], {sleep,meal} = p.roomThoughts;
  assert.ok(meal.mood > 0);
  assert.equal(C.roomMood(restored,p),sleep.mood/C.DAY + meal.mood/(C.DAY/2));
  restored.tick = meal.until;
  assert.equal(C.roomMood(restored,p),sleep.mood/C.DAY);
  restored.tick = sleep.until;
  assert.equal(C.roomMood(restored,p),0);
});

test('rain tracks mud through a door, haulers reserve it, walk to it and clean after reload', () => {
  const {s,meta,entry,bed} = furnishedCamp(2), [a,b] = s.colonists;
  s.weather = 'rain';
  const before = C.roomReport(s,entry), beauty = C.beautySurvey(s).read(entry).score;
  a.task = {job:'move',path:[C.home-C.W,entry],pos:entry};
  until(s,meta,() => a.pos === entry,5);
  assert.equal(s.grime[entry].kind,'mud');
  assert.equal(C.beautySurvey(s).read(entry).score,beauty-3);
  assert.ok(C.roomReport(s,bed).score < before.score);
  C.advance(s,meta);
  assert.equal(C.workProgress(s,entry),null,'disabled hauling includes cleaning');
  assert.ok(C.colonyCommand(s,-1,{kind:'clean',pos:bed,urgent:true}));
  assert.equal(s.grime[entry].urgent,true);
  assert.ok(C.setWorkPriority(s,b.id,'haul',1));
  C.advance(s,meta);
  assert.equal(b.task.job,'clean');
  assert.equal(C.workProgress(s,entry).done,0);
  C.setWorkPriority(s,a.id,'haul',1);
  until(s,meta,() => C.workProgress(s,entry)?.done > 0,5);
  assert.notEqual(a.task?.job,'clean');
  assert.ok(C.distance(b.pos,entry) <= 1);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(restored);
  restored.pause = false;
  until(restored,meta,() => !restored.grime[entry],5);
  assert.equal(C.roomReport(restored,bed).cleanliness,100);
  assert.equal(C.surroundings(restored,entry).score,beauty);
});

test('food preparation leaves real waste, room priority stays local and rain washes exposed dirt', () => {
  const {s,meta,at,bed,entry} = furnishedCamp(), c = s.colonists[0];
  const kitchen = at(-1,-4), spot = at(-1,-3);
  s.tiles[kitchen].type = 'kitchen';
  c.pos = c.from = spot;
  c.task = {job:'cook',pos:kitchen,workCell:spot,work:2.99,path:[],input:{virtual:true,key:'food',amount:1}};
  C.advance(s,meta);
  assert.equal(s.grime[spot].kind,'food');
  s.tiles[kitchen].type = 'butcherTable';
  c.carry = {key:'carcass-rabbit',amount:1};
  c.task = {job:'butcher',pos:kitchen,workCell:spot,work:3.99,path:[]};
  C.advance(s,meta);
  assert.equal(s.grime[spot].kind,'scraps');
  assert.equal(s.grime[spot].amount,3);
  s.grime[entry] = {kind:'mud',amount:3,owner:-1};
  s.grime[C.home] = {kind:'mud',amount:1,owner:-1};
  assert.ok(C.roomReport(s,bed).sleep < 0);
  assert.ok(C.colonyCommand(s,-1,{kind:'clean',pos:bed,urgent:true}));
  assert.equal(s.grime[entry].urgent,true);
  assert.equal(s.grime[spot].urgent,true);
  assert.equal(s.grime[C.home].urgent,undefined);
  s.weather = 'rain';
  until(s,meta,() => !s.grime[C.home],8);
  assert.equal(s.grime[C.home],undefined);
  assert.equal(s.grime[spot].amount,3);
});

test('research slows down only for a dirty lab in the same room', () => {
  function study(dirtPos) {
    const {s,meta,at} = furnishedCamp(), c = s.colonists[0];
    const desk = at(-1,-4);
    s.tiles[desk].type = 'researchBench';
    if (dirtPos) s.grime = { [dirtPos]:{ kind:'mud', amount:3, owner:-1 } };
    s.research = { active:'preservation',progress:{},completed:[] };
    c.pos = c.from = C.productionCell(s,desk);
    c.task = {job:'research',pos:desk,topic:'preservation',work:0,path:[]};
    C.advance(s,meta);
    return s.research.progress.preservation;
  }
  const normal = study();
  assert.ok(normal > 0);
  assert.equal(study(C.home),normal);
  assert.ok(study(C.home-2*C.W) < normal);
});

test('room choice favours the cleaner nearby bedroom and dining room, with assigned beds first', () => {
  function choose(meal, assigned) {
    const {s,meta,at,bed,table} = furnishedCamp(), c = s.colonists[0];
    for (let y=-4;y<=-1;y++) s.tiles[at(0,y)].type = 'wall';
    s.tiles[at(1,-1)].type = s.tiles[at(-1,-1)].type = 'door';
    s.tiles[bed].type = s.tiles[table].type = meal ? 'table' : 'bed';
    s.tiles[at(-1,-4)].type = s.tiles[at(2,-4)].type = meal ? 'bench' : 'lamp';
    s.grime = { [at(1,-2)]:{kind:'mud',owner:-1,amount:3} };
    if (assigned) assert.ok(C.setBedOwner(s,table,c.id));
    if (meal) {
      s.tick = 15;
      c.carry = {key:'meal',amount:1};
    } else c.energy = 20;
    C.advance(s,meta);
    assert.equal(c.task.job,meal ? 'eat' : 'rest');
    assert.equal(c.task.pos,assigned ? table : bed);
  }
  choose(false,false);
  choose(false,true);
  choose(true,false);
});

test('room hygiene affects hospital bed recovery, leaving ordinary rest unchanged', () => {
  function heal(hospital,dirty) {
    const {s,meta,bed,entry} = furnishedCamp(), c = s.colonists[0];
    if (hospital) s.tiles[bed].type = 'hospitalBed';
    if (dirty) s.grime = { [entry]:{kind:'mud',owner:-1,amount:3} };
    c.pos = c.from = bed;
    c.hp = 42;
    c.recovery = 'requested';
    c.task = {job:'convalesce',pos:bed,path:[],covered:true};
    C.advance(s,meta);
    return c.hp;
  }
  assert.ok(heal(true,false) > heal(true,true));
  assert.equal(heal(false,false),heal(false,true));
});

test('housekeeping belongs to the occupying colony and shares one map across a frontier save', () => {
  const meta = Sim.emptyMeta(), initial = Sim.create(711,meta,{scenario:'pioneers',colonyCount:2});
  const bot = initial.valley.groups[0], pos = bot.members[0].pos;
  initial.tiles[pos] = {type:'grass',floor:true,colony:bot.id};
  initial.grime = { [pos]:{kind:'mud',amount:2,owner:bot.id} };
  const s = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(initial))));
  Sim.expandSave(s);
  s.pause = false;
  s.visionEnabled = false;
  const g = s.valley.groups[0];
  assert.equal(s.grime,g.grime);
  assert.equal(Sim.colonyCommand(s,-1,{kind:'clean',pos,urgent:true}),false);
  assert.ok(Sim.colonyCommand(s,g.id,{kind:'clean',pos,urgent:true}));
  until(s,meta,() => g.members.some(p => p.task?.job === 'clean'),10);
  assert.equal(s.colonists.some(p => p.task?.job === 'clean'),false);
  until(s,meta,() => !s.grime[pos],12);
});

test('the colony bot resumes a compact save and reaches evacuation on a frontier map', () => {
  const meta = Sim.emptyMeta(), first = Sim.create(711, meta, { scenario: 'pioneers' });
  assert.equal(!!first.autoColony, false);
  assert.ok(Sim.setAutoColony(first, true, false));
  assert.equal(Sim.advance(first, meta), false, 'a paused bot does not advance');
  first.pause = false;
  while (first.tick < 144) assert.ok(Sim.advance(first, meta));
  assert.ok(Sim.buildings(first, 'field') >= 3);
  assert.ok(Sim.shelters(first) >= 3);

  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(first))));
  assert.equal(restored.autoColony, true);
  Sim.expandSave(restored);
  while (!restored.result && restored.tick < Sim.DAY * 21) assert.ok(Sim.advance(restored, meta));
  assert.equal(restored.result?.ending, 'rescue');
  assert.ok(Sim.hasLens(restored));
  assert.equal(Sim.buildings(restored, 'beacon'), 1);
});

test('a frontier research table opens new construction and retains each project across switches and reload', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), W = engine.W, camp = engine.campPosition(state), bench = camp + 2;
  for (let y = -3; y <= 3; y++) for (let x = -3; x <= 6; x++) state.tiles[camp + y * W + x] = { type: 'grass', variant: 0 };
  const [worker, ...others] = state.colonists;
  worker.pos = worker.from = camp;
  for (const c of others) assert.ok(engine.setDraft(state, c.id, true));
  engine.setWorkPriority(state, worker.id, 'craft', 1);
  engine.setWorkPriority(state, worker.id, 'build', 1);
  state.stock.wood = state.stock.food = 100;
  state.animals = [];
  state.incidents.next = state.threats.next = 10000;
  state.pause = false;
  assert.match(engine.buildRestriction(state, 'dryingRack'), /Сухие припасы/);
  assert.equal(engine.setOrder(state, camp + 4, 'dryingRack'), false);
  assert.ok(engine.setResearch(state, 'preservation'));
  assert.ok(engine.setOrder(state, bench, 'researchBench', 1));
  for (let i = 0; i < 28 && engine.researchStatus(state, 'preservation').progress < 3; i++) assert.ok(engine.advance(state, meta));
  assert.equal(state.tiles[bench].type, 'researchBench');
  assert.deepEqual(engine.buildingCells(state, bench), [bench, bench + W]);
  const prior = engine.researchStatus(state, 'preservation').progress;
  assert.ok(prior >= 3);
  assert.ok(engine.setResearch(state, 'irrigation'));
  assert.equal(worker.task, null);
  for (let i = 0; i < 4; i++) assert.ok(engine.advance(state, meta));
  assert.equal(engine.researchStatus(state, 'preservation').progress, prior);
  assert.ok(engine.researchStatus(state, 'irrigation').progress > 0);
  assert.ok(engine.setResearch(state, 'preservation'));

  const saved = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(saved);
  assert.equal(engine.researchStatus(saved, 'preservation').progress, prior);
  assert.ok(engine.researchStatus(saved, 'preservation').active);
  for (let i = 0; i < 75 && !engine.researchStatus(saved, 'preservation').completed; i++) assert.ok(engine.advance(saved, meta));
  assert.ok(engine.researchStatus(saved, 'preservation').completed);
  assert.equal(saved.research.active, null);
  assert.equal(engine.setResearch(saved, 'preservation'), false);
  assert.equal(engine.buildRestriction(saved, 'dryingRack'), '');
  assert.ok(engine.setOrder(saved, camp + 4, 'dryingRack'));
  assert.match(engine.buildRestriction(saved, 'cistern'), /Полив полей/);
});

test('a large blueprint stages wood from two stacks and returns delivered wood when cancelled', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), W = engine.W, camp = engine.campPosition(state), bench = camp + 3;
  for (let y = -4; y <= 4; y++) for (let x = -6; x <= 6; x++) state.tiles[camp + y * W + x] = { type: 'grass', variant: 0 };
  const [worker, ...others] = state.colonists;
  worker.pos = worker.from = camp;
  for (const job of Object.keys(engine.workTypes)) engine.setWorkPriority(state, worker.id, job, job === 'build' ? 1 : 0);
  for (const c of others) assert.ok(engine.setDraft(state, c.id, true));
  state.animals = []; state.piles = [];
  state.stacks = [{ pos: camp - W, key: 'wood', amount: 2 }, { pos: camp - 4, key: 'wood', amount: 4 }];
  state.stock.wood = 6; state.stock.food = 25;
  state.incidents.next = state.threats.next = 10000;
  state.pause = false;
  assert.ok(engine.setOrder(state, bench, 'researchBench'));
  assert.ok(engine.advance(state, meta));
  assert.equal(worker.task.input.source, camp - W);
  assert.equal(state.stock.wood, 6);
  assert.ok(engine.advance(state, meta));
  assert.deepEqual(worker.carry, { key: 'wood', amount: 2 });
  assert.deepEqual(engine.buildingSupply(state, bench), { received: 0, required: 6 });
  for (let i = 0; i < 10 && !state.tiles[bench].delivered; i++) assert.ok(engine.advance(state, meta));
  assert.deepEqual(engine.buildingSupply(state, bench), { received: 2, required: 6 });
  assert.equal(state.tiles[bench].buildWork, undefined);
  assert.deepEqual(engine.constructionQueue(state), [{ pos: bench, type: 'researchBench', urgent: false, clearing: false,
    progress: 0, supply: { received: 2, required: 6 } }]);

  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(restored);
  assert.deepEqual(engine.buildingSupply(restored, bench), { received: 2, required: 6 });
  const cancelled = JSON.parse(JSON.stringify(restored));
  engine.expandSave(cancelled);
  assert.ok(engine.setOrder(cancelled, bench, null));
  assert.equal(cancelled.stock.wood, 4);
  assert.equal(cancelled.piles.find(item => item.key === 'wood')?.amount, 2);
  assert.equal(engine.buildingSupply(cancelled, bench), null);
  for (let i = 0; i < 35 && restored.tiles[bench].type !== 'researchBench'; i++) assert.ok(engine.advance(restored, meta));
  assert.equal(restored.tiles[bench].type, 'researchBench');
  assert.equal(restored.tiles[bench].builtCost, 6);
  assert.equal(restored.stock.wood, 0);
  assert.ok(!restored.stacks.some(stack => stack.key === 'wood'));
  assert.deepEqual(engine.constructionQueue(restored), []);
});

test('a cook converts stored meat into visible dry rations that survive spoilage and ordinary rationing', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const rack = camp + 2, storage = camp - 1;
  for (let y = -2; y <= 2; y++) for (let x = -3; x <= 4; x++) state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  const [cook, ...others] = state.colonists;
  cook.pos = cook.from = camp + 1;
  C.setWorkPriority(state, cook.id, 'cook', 1);
  others.forEach(c => C.setDraft(state, c.id, true));
  state.tiles[rack].type = 'dryingRack';
  state.piles = [];
  state.stacks = [{ pos: storage, key: 'meat-boar', amount: 3 }];
  state.stock.food = 12;
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  state.pause = false;
  for (let i = 0; i < 12 && !state.piles.some(p => p.key === 'jerky'); i++) assert.ok(C.advance(state, meta));
  assert.equal(state.piles.find(p => p.key === 'jerky')?.amount, 2);
  assert.equal(C.meatStock(state)['meat-boar'], 1);
  assert.equal(state.stock.food, 10);

  const saved = JSON.parse(JSON.stringify(state));
  saved.piles = [];
  saved.stacks = [{ pos: storage, key: 'jerky', amount: 8 }, { pos: camp, key: 'food', amount: 75, wear: 16 * C.DAY * 4 - 1 }];
  saved.stock.food = 83;
  saved.weather = 'clear';
  saved.colonists.forEach(c => { c.drafted = true; c.task = null; });
  assert.ok(C.advance(saved, meta));
  assert.ok(saved.log.some(e => e.text.includes('Потери от порчи')));
  assert.equal(C.driedStock(saved), 8);
  assert.equal(saved.stock.food, 8);
});

test('frontier camps stay apart, cover the map and have a route to the player', () => {
  const map = Sim.forMap(3), { W, H } = map;
  const squared = (a, b) => (a % W - b % W) ** 2 + (Math.floor(a / W) - Math.floor(b / W)) ** 2;
  // With the old brush-blocking flood fill, every camp on 37 was east of x = 120.
  for (const seed of [37, 711, 712, 9999, 24]) {
    const state = Sim.create(seed, Sim.emptyMeta(), { scenario: 'pioneers', colonyCount: 6 });
    const camp = map.campPosition(state), sites = [camp, ...state.valley.groups.map(g => g.pos)];
    assert.equal(sites.length, 6);
    const span = values => Math.max(...values) - Math.min(...values);
    assert.ok(span(sites.map(pos => pos % W)) >= 150);
    assert.ok(span(sites.map(pos => Math.floor(pos / W))) >= 150);
    for (const [i, pos] of sites.entries()) {
      for (const other of sites.slice(0, i)) {
        assert.ok(squared(pos, other) >= 95 ** 2, `crowded camps on seed ${seed}`);
      }
    }
    let farthest = 0;
    for (let cell = 0; cell < W * H; cell++) {
      let nearest = Infinity;
      for (const pos of sites) nearest = Math.min(nearest, squared(pos, cell));
      farthest = Math.max(farthest, nearest);
    }
    assert.ok(farthest <= 115 ** 2, `empty region on seed ${seed}`);
    for (const group of state.valley.groups) {
      assert.ok(map.standable(state.tiles[group.pos], state.tiles));
      assert.ok(group.members.every(c => map.standable(state.tiles[c.pos], state.tiles)));
      assert.ok(map.orderMove(group, group.members[0].id, camp));
      assert.equal(group.members[0].task.pos, camp);
    }
  }
});

test('open slots do not leave gaps in the frontier layout or change the map on reload', () => {
  const meta = Sim.emptyMeta(), options = { scenario: 'pioneers' };
  const sparse = Sim.create(37, meta, { ...options, colonySlots: ['open', 'bot', 'open', 'open', 'bot'] });
  const dense = Sim.create(37, meta, { ...options, colonyCount: 3 });
  const positions = state => [state.camp, ...state.valley.groups.map(group => group.pos)];
  assert.deepEqual(sparse.valley.groups.map(g => g.id), [1, 4]);
  assert.deepEqual(positions(sparse), positions(dense));
  const copy = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(sparse))));
  assert.deepEqual(positions(copy), positions(sparse));
});

test('colonies share terrain and work rules but have independent supplies, orders and zones', () => {
  const meta = Sim.emptyMeta(), initial = Sim.create(711, meta, { scenario: 'pioneers', colonyCount: 4 });
  assert.equal(Sim.colonies(initial).length, 4);
  const [a, b, d] = initial.valley.groups;
  assert.equal(new Set(Sim.colonies(initial).flatMap(g => g.colonists.map(c => c.id))).size, 12);
  for (const seat of Sim.colonies(initial)) {
    assert.equal(seat.tiles, initial.tiles);
    assert.deepEqual(seat.stock, initial.stock);
    assert.equal(seat.stacks.length, initial.stacks.length);
    assert.equal(seat.colonists.length, 3);
    seat.autoColony = false;
    seat.threats.next = seat.incidents.next = 10000;
  }
  const pos = a.pos;
  const place = (issuer, type, cell = pos) => Sim.colonyCommand(initial, issuer, { kind: 'place', type, cells: [cell] });
  assert.ok(place(a.id, 'field'));
  assert.ok(!place(-1, 'cancel'));
  assert.ok(!place(b.id, 'cancel'));
  assert.ok(place(b.id, 'field', b.pos));
  assert.ok(Sim.setFieldCrop(a, pos, 'roots'));
  assert.equal(Sim.fieldCrop(initial.tiles[b.pos]), 'grain');
  assert.equal(Sim.setFieldCrop(initial, pos, 'greens'), false);
  assert.ok(place(a.id, 'stockpile', a.pos - 1));
  assert.ok(!place(b.id, 'removeStockpile', a.pos - 1));
  const copy = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(initial))));
  assert.equal(copy.valley.groups[0].tiles, copy.tiles);
  for (const world of [initial, copy]) {
    world.pause = false;
    for (let tick = 0; tick < 40; tick++) assert.ok(Sim.advance(world, meta));
    assert.equal(Sim.buildings(world, 'field'), 0);
    assert.equal(Sim.buildings(world.valley.groups[0], 'field'), 1);
    assert.equal(Sim.buildings(world.valley.groups[1], 'field'), 1);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(Sim.packState(initial))), JSON.parse(JSON.stringify(Sim.packState(copy))));
  assert.equal(d.members.length, 3);
});

test('disabled work produces no free stock, houses or immigrants for any controller', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { colonyCount: 2, scenario: 'pioneers' });
  const neighbor = state.valley.groups[0];
  state.pause = false;
  for (const seat of C.colonies(state)) {
    seat.autoColony = false;
    seat.threats.next = seat.incidents.next = 10000;
    for (const person of seat.colonists) for (const job of Object.keys(C.workTypes)) C.setWorkPriority(seat, person.id, job, 0);
  }
  for (let i = 0; i < C.DAY; i++) C.advance(state, meta);
  assert.deepEqual(neighbor.stock, state.stock);
  assert.equal(neighbor.food, 11);
  assert.equal(neighbor.wood, 32);
  assert.equal(C.shelters(neighbor), 0);
  assert.equal(neighbor.members.length, 3);
  assert.equal(C.create(711, meta, { colonyCount: 1 }).valley.groups.length, 0);
});

test('a mental break preserves the identity of a settler through departure and rejoining', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { colonyCount: 2 });
  const g = state.valley.groups[0], person = state.colonists[0];
  g.autoColony = false;
  state.pause = false;
  person.distress = C.DAY / 2 - 1;
  person.mood = 0;
  C.advance(state, meta);
  assert.ok(!state.colonists.includes(person));
  const trip = state.valley.wanderers[0];
  assert.equal(trip.person, person);
  trip.target = g.id;
  person.pos = g.pos;
  C.advance(state, meta);
  assert.ok(g.members.includes(person));
  assert.equal(state.valley.wanderers.length, 0);
  assert.equal(C.colonies(state).flatMap(g => g.colonists).filter(c => c.id === person.id).length, 1);
});

test('a union transfers existing stocks, workers and building orders exactly once', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { colonyCount: 3 });
  const [a, b] = s.valley.groups;
  const before = s.stock.wood + a.stock.wood;
  assert.ok(C.queuePlacement(a, [a.pos], 'wall'));
  a.stance = 'allied'; a.reputation = 80;
  assert.ok(C.factionAction(s, a.id, 'unite'));
  assert.equal(s.stock.wood, before);
  assert.equal(a.stock.wood, 0);
  assert.equal(s.colonists.length, 6);
  assert.equal(C.ownerOf(s, a.pos), -1);
  assert.ok(!C.setOrder(b, a.pos, null));
  assert.ok(!C.factionAction(s, a.id, 'unite'));
});


test('a raider walks back to work if the defending colony disappears', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { colonyCount: 2, scenario: 'pioneers' });
  const neighbor = s.valley.groups[0], camp = C.campPosition(s);
  s.pause = false;
  neighbor.autoColony = false;
  neighbor.pos = camp + 4;
  neighbor.stance = 'hostile';
  for (let x = 0; x <= 4; x++) s.tiles[camp + x] = { type: 'grass', variant: 0 };
  assert.ok(C.factionAction(s, neighbor.id, 'raid'));
  const person = s.colonists.find(c => c.id === s.mission.envoy);
  C.advance(s, meta);
  assert.ok(neighbor.threats.active);
  assert.equal(C.campCrew(s).includes(person), false);
  neighbor.members = [];
  C.advance(s, meta);
  assert.ok(neighbor.disbanded);
  assert.ok(s.mission.returning);
  assert.ok(!s.animals.some(animal => animal.settler === person.id));
  until(s, meta, () => !s.mission, 12);
  assert.ok(C.campCrew(s).includes(person));
});

test('stumps can regrow outdoors but never on floors, in storage or under a roof', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { colonyCount: 2, scenario: 'pioneers' });
  s.pause = false;
  const g = s.valley.groups[0];
  g.autoColony = false;
  const cells = [g.pos - 2, g.pos - 3, g.pos - 4, g.pos + 3];
  for (const pos of cells) s.tiles[pos] = { type: 'stump', variant: 0, regrow: 1 };
  s.tiles[cells[0]].floor = true;
  s.tiles[cells[1]].stockpile = true;
  s.roofs = { [cells[2]]: true };
  C.advance(s, meta);
  assert.deepEqual(cells.map(pos => s.tiles[pos].type), ['stump', 'stump', 'stump', 'tree']);
});

test('autonomous colonies plan different homes and build them using their own workers', () => {
  const meta = Sim.emptyMeta(), s = Sim.create(711, meta, { scenario: 'pioneers', colonyCount: 4 });
  s.pause = false;
  Sim.advance(s, meta);
  const groups = s.valley.groups;
  assert.equal(new Set(groups.map(g => g.plan.style)).size, 3);
  assert.ok(groups.every(g => g.members.some(c => c.task)));
  const orders = s.tiles.filter(tile => tile.colony >= 0 && tile.order);
  assert.ok(orders.some(tile => tile.order === 'wall'));
  assert.ok(orders.some(tile => tile.order === 'field'));
  assert.equal(Sim.buildings(s, 'wall'), 0);
  for (let i = 1; i < 80; i++) Sim.advance(s, meta);
  assert.ok(groups.every(g => Sim.buildings(g, 'field') > 0));
  assert.ok(groups.some(g => Sim.buildings(g, 'wall') > 0));
  assert.equal(Sim.buildings(s, 'wall'), 0);
  assert.equal(Sim.buildings(s, 'field'), 0);
});

test('legacy neighbors keep their people and stores and a lone deserter can go feral', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { colonyCount: 2 });
  const g = s.valley.groups[0];
  const old = { id: g.id, name: g.name, pos: g.pos, members: g.members.slice(0, 2), links: {},
    reputation: 0, stance: 'neutral', food: 7, wood: 12, meds: 1, plots: 8, shelters: 4 };
  s.valley.groups = [old];
  delete s.valley.wanderers;
  const loaded = C.unpackState(JSON.parse(JSON.stringify(s)));
  const neighbor = loaded.valley.groups[0];
  assert.equal(neighbor.stock.food, 7);
  assert.equal(neighbor.stock.wood, 12);
  assert.deepEqual(neighbor.colonists.map(c => c.id), old.members.map(c => c.id));
  assert.equal(C.shelters(neighbor), 0);
  loaded.pause = false;
  neighbor.stance = 'hostile';
  const person = loaded.colonists[1];
  person.mood = 0;
  person.distress = C.DAY / 2 - 1;
  C.advance(loaded, meta);
  const trip = loaded.valley.wanderers[0];
  assert.equal(trip.target, undefined);
  trip.leftAt -= 3 * C.DAY;
  C.advance(loaded, meta);
  assert.ok(trip.feral);
  assert.equal(trip.person, person);
});

test('only the player advances the shared clock or changes speed and work tempo', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { colonyCount: 3 });
  const [a, b] = s.valley.groups;
  assert.ok(C.setSpeed(s, 6));
  assert.ok(C.setTempo(s, 'move', .75));
  assert.ok(!C.setSpeed(s, 99));
  assert.ok(!C.setSpeed(a, 3));
  assert.ok(!C.setTempo(b, 'move', 2));
  assert.ok(!C.colonyCommand(s, b.id, { kind: 'speed', speed: 1 }));
  assert.ok(!C.advance(s, meta));
  assert.ok(a.pause && b.pause);
  s.pause = false;
  assert.ok(!C.advance(a, meta));
  assert.ok(C.advance(s, meta));
  for (const seat of [s, a, b]) {
    assert.equal(seat.tick, 1);
    assert.equal(seat.speed, 6);
    assert.equal(seat.pause, false);
    assert.equal(C.tempo(seat, 'move'), .75);
  }
  const save = JSON.parse(JSON.stringify(C.packState(s)));
  for (const seat of save.valley.groups) {
    for (const key of ['tick', 'pause', 'speed', 'tempo']) assert.ok(!Object.hasOwn(seat, key));
  }
  const loaded = C.unpackState(save);
  assert.ok(C.setSpeed(loaded, 3));
  loaded.pause = true;
  assert.ok(loaded.valley.groups.every(g => g.speed === 3 && g.pause && g.tick === loaded.tick));
});

test('a trade envoy never replays previous steps when leaving a job or reloading mid-route', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { colonyCount: 2 });
  const g = s.valley.groups[0], camp = C.campPosition(s);
  Object.assign(g, { pos: camp + 20, autoColony: false, met: true, food: 100 });
  for (let x = 0; x <= 24; x++) s.tiles[camp + x] = { type: 'grass', variant: 0 };
  g.members.forEach((c, i) => { c.pos = c.from = g.pos + i; });
  const envoy = g.members[0];
  Object.assign(envoy, { pos: camp + 15, from: camp + 15, moveCredit: .5 });
  s.animals = [];
  s.pause = false;
  assert.ok(C.orderMove(g, envoy.id, g.pos));
  assert.ok(C.advance(s, meta));
  assert.deepEqual(envoy.stepVia, [camp + 16]);
  assert.ok(C.factionAction(s, g.id, 'trade'));
  const checkTrip = (world, c, ticks) => {
    for (let i = 0; i < ticks; i++) {
      const start = c.pos;
      assert.ok(C.advance(world, meta));
      const cells = C.settlerMotion(world, c, .5).cells;
      assert.equal(c.from, start);
      assert.ok(cells.length <= 3, cells.join(' → '));
      for (let j = 1; j < cells.length; j++) assert.equal(C.distance(cells[j - 1], cells[j]), 1);
      assert.equal(cells.at(-1), c.pos);
    }
  };
  checkTrip(s, envoy, 5);
  assert.equal(envoy.pos, camp + 10);
  const loaded = C.unpackState(JSON.parse(JSON.stringify(C.packState(s))));
  const trader = loaded.valley.groups[0].members[0];
  // Earlier versions stored an ever-growing history on travelling settlers.
  trader.stepVia = [camp + 16, camp + 17, camp + 16, camp + 15];
  loaded.valley.groups[0].visit.path.shift(); // A stale path must be recomputed instead of skipping a cell.
  assert.ok(C.setTempo(loaded, 'move', 1));
  checkTrip(loaded, trader, 10);
  assert.equal(trader.pos, camp);
  assert.ok(loaded.valley.groups[0].visit.delivered);
  checkTrip(loaded, trader, 5);
  assert.equal(trader.pos, camp + 5);
});

test('wanderers discard stale steps while waiting and walk into their new colony once', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { colonyCount: 2 });
  const g = s.valley.groups[0], person = s.colonists.pop();
  g.autoColony = false;
  g.pos = C.home + 6;
  for (let x = 0; x <= 6; x++) s.tiles[C.home + x] = { type: 'grass', variant: 0 };
  Object.assign(person, { pos: C.home, from: C.home - 2, stepVia: [C.home - 1] });
  const trip = { origin: -1, person, leftAt: 0 };
  s.valley.wanderers.push(trip);
  s.pause = false;
  assert.ok(C.advance(s, meta));
  assert.deepEqual(C.settlerMotion(s, person, .5).cells, [C.home]);
  trip.target = g.id;
  for (let i = 0; i < 4; i++) assert.ok(C.advance(s, meta));
  assert.equal(person.pos, g.pos);
  assert.equal(s.valley.wanderers.length, 0);
  assert.equal(g.members.filter(c => c.id === person.id).length, 1);
});

test('bot seats can issue the same diplomatic commands to each other without charging the player', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { colonyCount: 3 });
  const [a, b] = s.valley.groups;
  const act = action => C.colonyCommand(s, a.id, { kind: 'diplomacy', target: b.id, action });
  const player = { ...s.stock }, food = a.stock.food;
  a.links[b.id] = b.links[a.id] = 45;
  assert.ok(act('ally'));
  assert.equal(a.treaties[b.id], 'allied');
  assert.equal(b.treaties[a.id], 'allied');
  s.tick += 8;
  assert.ok(act('trade'));
  assert.equal(a.stock.food, food - 5);
  assert.equal(b.stock.wood, 12);
  assert.deepEqual(s.stock, player);
  assert.equal(b.visit.buyer, a.id);
  assert.ok(!C.campCrew(b).some(c => c.id === b.visit.envoy));
});

test('a faction raider can be escorted to camp and later recruited under the same identity', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const valley = C.prepareFactions(state), faction = valley.groups[0], camp = C.campPosition(state);
  faction.met = true;
  assert.ok(C.factionAction(state, faction.id, 'war'));
  state.pause = false;
  state.threats.next = state.incidents.next = 1000;
  state.tick = faction.nextContact;
  assert.ok(C.colonyCommand(state, faction.id, { kind: 'diplomacy', target: -1, action: 'raid' }));
  const traveler = faction.members.find(c => c.id === faction.mission.envoy);
  assert.ok(!C.campCrew(faction).includes(traveler));
  until(state, meta, () => !!state.threats.active, 180);
  assert.equal(state.threats.active.name, faction.name);
  const raider = state.animals.find(animal => animal.faction === faction.id);
  const guard = state.colonists[0];
  assert.ok(faction.members.some(person => person.id === raider.settler));
  guard.pos = guard.from = camp;
  raider.pos = raider.from = camp + 1;
  raider.hp = 1;
  raider.behavior = 'attacking';
  state.tiles[raider.pos] = { type: 'grass', variant: 0 };
  state.threats.active.phase = 'attack';
  state.threats.active.until = state.tick + 25;
  C.setDraft(state, guard.id, true);
  until(state, meta, () => raider.defeated, 5);
  assert.ok(!faction.members.some(person => person.id === raider.settler));
  const captive = valley.prisoners.find(entry => entry.person.id === raider.settler);
  assert.equal(captive.status, 'down');
  state.animals = [];
  delete state.threats.active;
  state.threats.next = 1000;
  C.setDraft(state, guard.id, false);
  C.setWorkPriority(state, guard.id, 'combat', 1);
  assert.ok(C.prisonerAction(state, raider.settler, 'capture'));
  until(state, meta, () => captive.status === 'captive', 24);
  assert.equal(captive.pos, camp);
  assert.ok(!C.prisonerAction(state, raider.settler, 'recruit'));
  state.tick = captive.since + C.DAY;
  state.stock.food = 30;
  assert.ok(C.prisonerAction(state, raider.settler, 'recruit'));
  assert.ok(state.colonists.some(person => person.id === raider.settler));
  assert.ok(!valley.prisoners.includes(captive));
});

test('storm lightning ignites a tile, spreads to nearby fuel and persists through compact saves', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const map = Sim.forMap(state.mapVersion), camp = map.campPosition(state);
  for (let dy = -6; dy <= 6; dy++) for (let dx = -5; dx <= 5; dx++) {
    state.tiles[camp + dx + dy * map.W] = { type: 'grass', variant: 0 };
  }
  const trees = [camp + 2, camp + 3];
  for (const pos of trees) state.tiles[pos].type = 'tree';
  state.animals = [];
  state.incidents.next = state.threats.next = 10000;
  for (const person of state.colonists) person.drafted = true;
  state.tick = 5 * Sim.DAY - 1;
  state.pause = false;
  assert.ok(Sim.advance(state, meta));
  assert.equal(state.weather, 'storm');
  while (state.tick % Sim.DAY < 12) assert.ok(Sim.advance(state, meta));
  const [fire] = state.fires;
  assert.ok(trees.includes(fire.pos));
  assert.ok(Sim.takeEffects(state).some(event => event.kind === 'lightning' && event.pos === fire.pos));
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  assert.deepEqual(restored.fires, state.fires);
  while (restored.tick < fire.spreadAt) assert.ok(Sim.advance(restored, meta));
  const other = trees.find(pos => pos !== fire.pos);
  assert.ok(Sim.fireAt(restored, other));
  assert.equal(map.prioritizeFire(restored, other), true);
  assert.equal(map.prioritizeFire(restored, other), false);
  assert.ok(Sim.fireAt(restored, other));
  const [worker] = restored.colonists;
  assert.ok(map.setDraft(restored, worker.id, false));
  worker.pos = worker.from = other + map.W;
  assert.ok(Sim.advance(restored, meta));
  assert.equal(map.fireStatus(restored, other).worker, worker.name);
  assert.equal(map.fireStatus(restored, other).progress, 1);
  assert.ok(Sim.advance(restored, meta));
  assert.equal(map.fireStatus(restored, other), null);
  assert.ok(map.setDraft(restored, worker.id, true));
  while (restored.tick < fire.until) assert.ok(Sim.advance(restored, meta));
  assert.equal(restored.tiles[fire.pos].type, 'stump');
  assert.ok(restored.tiles[fire.pos].scorchedUntil > restored.tick);
  assert.equal(restored.tiles[other].type, 'tree');
});

test('only available firefighters approach a fire and resume unfinished work after reload', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const C = Sim.forMap(state.mapVersion), camp = C.campPosition(state), fire = camp + 3;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -4; dx <= 5; dx++) {
    state.tiles[camp + dx + dy * C.W] = { type: 'grass', variant: 0 };
  }
  state.tiles[fire].type = 'tree';
  state.fires = [{ pos: fire, until: 20 }];
  state.animals = [];
  state.incidents.next = state.threats.next = 10000;
  state.pause = false;
  const [drafted, disabled, worker] = state.colonists;
  drafted.pos = drafted.from = fire - C.W;
  disabled.pos = disabled.from = fire + 1;
  worker.pos = worker.from = camp;
  C.setDraft(state, drafted.id, true);
  C.setWorkPriority(state, disabled.id, 'firefight', 0);

  const blocked = structuredClone(state);
  for (const pos of [fire - 1, fire + 1, fire - C.W, fire + C.W]) blocked.tiles[pos].type = 'rock';
  assert.ok(C.advance(blocked, meta));
  assert.equal(C.fireStatus(blocked, fire).worker, undefined);
  assert.equal(C.fireStatus(blocked, fire).progress, 0);

  assert.ok(C.advance(state, meta));
  assert.equal(C.fireStatus(state, fire).worker, worker.name);
  assert.equal(worker.pos, camp + 1);
  assert.equal(C.fireStatus(state, fire).progress, 0);
  assert.ok(C.advance(state, meta));
  assert.equal(worker.pos, fire - 1);
  assert.ok(C.advance(state, meta));
  assert.equal(C.fireStatus(state, fire).progress, 1);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  C.expandSave(restored);
  assert.equal(C.fireStatus(restored, fire).progress, 1);
  assert.ok(C.advance(restored, meta));
  assert.equal(C.fireAt(restored, fire), undefined);
  assert.equal(restored.tiles[fire].type, 'tree');
});

test('firefighting gains a skill in old saves, can delay a spread and earns a new choice for a double extinguish', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), worker = state.colonists[0];
  const camp = C.campPosition(state), fire = camp + 1, neighbor = camp + 2;
  for (const other of state.colonists.slice(1)) other.dead = true;
  Object.assign(worker, { pos: camp, from: camp, perks: ['wetLine'] });
  delete worker.skills.firefight;
  C.expandSave(state);
  assert.deepEqual(worker.skills.firefight, { level: 1, xp: 0 });
  worker.skills.firefight.xp = 21;
  for (const pos of [camp, fire, neighbor]) state.tiles[pos] = { type: pos === camp ? 'grass' : 'tree', variant: 0 };
  Object.assign(state, { animals: [], pause: false, weather: 'clear', fires: [{ pos: fire, until: 20, spreadAt: 4 }] });

  assert.ok(C.advance(state, meta));
  assert.equal(C.fireAt(state, fire).spreadAt, 7);
  assert.equal(C.fireAt(state, fire).work, 1);
  assert.equal(worker.skills.firefight.xp, 21);
  worker.perks.push('waterBarrel', 'waterRelay');
  state.fires = [{ pos: fire, until: 20 }, { pos: neighbor, until: 20 }];
  state.weather = 'rain';
  assert.ok(C.advance(state, meta));
  assert.equal(state.fires.length, 0);
  assert.deepEqual(worker.skills.firefight, { level: 2, xp: 2 });
  assert.equal(state.offers[0].job, 'firefight');
  assert.ok(C.takeEffects(state).some(effect => effect.label === 'Цепочка вёдер!'));
});

test('rain speeds up spoilage, while roofed storage and frost preserve vulnerable cargo', () => {
  const meta = C.emptyMeta(), initial = C.create(711, meta, { scenario: 'pioneers' });
  const camp = C.campPosition(initial), roofed = camp - 2 * C.W;
  for (const { pos, type } of roomLayout([])) initial.tiles[pos] = { type: type ?? 'grass', variant: 0 };
  const outside = camp + 1;
  initial.tiles[outside] = { type: 'grass', variant: 0 };
  const nearExpiry = 2 * C.DAY * 4 - 5;
  initial.stacks = [{ pos: roofed, key: 'milk', amount: 4, wear: nearExpiry }, { pos: outside, key: 'milk', amount: 4, wear: nearExpiry }];
  initial.stock.food = 8;
  initial.piles = [{ pos: camp, key: 'wood', amount: 2, wear: 24 * C.DAY * 4 - 1 },
    { pos: roofed + 1, key: 'jerky', amount: 2, wear: 6 * C.DAY * 4 - 1 },
    { pos: camp - 1, key: 'stone', amount: 2 }, { pos: camp + C.W, key: 'ironOre', amount: 2 }];
  initial.animals = [];
  initial.incidents.next = initial.threats.next = 10000;
  initial.colonists.forEach(person => C.setDraft(initial, person.id, true));
  initial.pause = false;
  assert.equal(C.roofedFood(initial), 4);
  for (const [weather, outdoorRate, roofedRate] of [['clear', 4, 2], ['rain', 6, 2], ['cold', 1, 1]]) {
    const state = structuredClone(initial);
    state.weather = weather;
    assert.ok(C.advance(state, meta));
    assert.equal(C.stackAt(state, roofed).wear, nearExpiry + roofedRate);
    assert.equal(C.stackAt(state, outside)?.wear, weather === 'rain' ? undefined : nearExpiry + outdoorRate);
    assert.equal(state.stock.food, weather === 'rain' ? 4 : 8);
    assert.deepEqual(state.piles.map(item => item.key), weather === 'rain' ? ['jerky', 'stone', 'ironOre'] : ['wood', 'jerky', 'stone', 'ironOre']);
    const dried = state.piles.find(item => item.key === 'jerky');
    assert.equal(dried.wear, 6 * C.DAY * 4 - 1);
    assert.equal(C.cargoCondition(state, dried).remaining, null);
    for (const item of state.piles.filter(item => ['stone', 'ironOre'].includes(item.key))) assert.equal(C.cargoCondition(state, item), null);
  }
});

test('two kitchens reserve different inputs and the last ingredient stays physical across a save', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), W = engine.W, camp = engine.campPosition(state);
  for (let y = -5; y <= 5; y++) for (let x = -6; x <= 6; x++) state.tiles[camp + y * W + x] = { type: 'grass', variant: 0 };
  const [first, second, third] = state.colonists;
  const rack = camp + 3 * W, kitchens = [camp + 4, camp - 4];
  for (const pos of kitchens) state.tiles[pos].type = 'kitchen';
  for (const c of [first, second]) {
    c.pos = c.from = camp;
    for (const job of Object.keys(engine.workTypes)) engine.setWorkPriority(state, c.id, job, job === 'cook' ? 1 : 0);
  }
  assert.ok(engine.setDraft(state, third.id, true));
  state.animals = [];
  state.piles = [];
  state.stacks = [{ pos: rack, key: 'meat-goat', amount: 1 }];
  state.stock.food = 1;
  state.threats.next = state.incidents.next = 10000;
  state.pause = false;
  assert.ok(engine.advance(state, meta));
  assert.equal(first.task?.input.source, rack);
  assert.notEqual(second.task?.job, 'cook');
  assert.equal(state.stock.food, 1);
  for (let i = 0; i < 10 && !first.carry; i++) assert.ok(engine.advance(state, meta));
  assert.equal(first.carry.key, 'meat-goat');
  assert.equal(first.carry.amount, 1);
  assert.ok(first.carry.wear > 0);
  assert.equal(state.stock.food, 0);
  assert.equal(engine.mealCount(state), 0);

  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(restored);
  const worker = restored.colonists[0];
  assert.deepEqual(worker.carry, first.carry);
  assert.ok(worker.task.path.length);
  const interrupted = JSON.parse(JSON.stringify(restored));
  assert.ok(engine.setMealPolicy(interrupted, worker.task.pos, 'paused'));
  assert.ok(engine.advance(interrupted, meta));
  assert.equal(interrupted.colonists[0].task, null);
  assert.deepEqual(interrupted.colonists[0].carry, { ...first.carry, wear: first.carry.wear + 4 });
  assert.equal(engine.mealCount(interrupted), 0);

  for (let i = 0; i < 14 && !engine.mealCount(restored); i++) assert.ok(engine.advance(restored, meta));
  assert.equal(engine.mealCount(restored), 1);
  assert.equal(worker.carry, undefined);
  assert.ok(!restored.stacks.some(stack => stack.key === 'meat-goat'));
});

test('a cook picks up loose ingredients next to the kitchen even when the camp has no stored food', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const kitchen = camp + 3, pickup = camp - 1;
  for (let x = -3; x <= 5; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
  const [cook, ...others] = state.colonists;
  cook.pos = cook.from = camp;
  for (const job of Object.keys(C.workTypes)) C.setWorkPriority(state, cook.id, job, job === 'cook' ? 1 : 0);
  others.forEach(person => C.setDraft(state, person.id, true));
  state.animals = [];
  state.stacks = [];
  state.piles = [{ pos: pickup, key: 'berries', amount: 1 }];
  state.stock.food = 0;
  state.threats.next = state.incidents.next = 10000;
  state.tiles[kitchen].type = 'kitchen';
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.deepEqual(cook.task.input, { key: 'berries', amount: 1, source: pickup, stored: false });
  for (let i = 0; i < 10 && !C.mealCount(state); i++) assert.ok(C.advance(state, meta));
  assert.equal(C.mealCount(state), 1);
  assert.equal(state.stock.food, 0);
  assert.ok(!state.piles.some(item => item.key === 'berries'));
});

test('diners reserve separate benches at a roofed table and finish the same meals after reloading', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const [first, second, third] = state.colonists;
  const layout = roomLayout(['table', 'bench', 'furniturePart', 'bench']);
  const table = layout.find(cell => cell.type === 'table').pos;
  for (const { pos, type } of layout) state.tiles[pos] = { type, variant: 0 };
  state.tiles[table + C.W].partOf = table;
  for (const pos of [camp, camp + 1, camp - 1]) state.tiles[pos] = { type: 'grass', variant: 0 };
  for (const c of [first, second]) {
    c.from = c.pos = camp;
    c.hunger = 30;
    for (const job of Object.keys(C.workTypes)) C.setWorkPriority(state, c.id, job, 0);
  }
  assert.ok(C.setDraft(state, third.id, true));
  const kitchen = camp + 2;
  state.tiles[kitchen] = { type: 'kitchen', variant: 0, mealPolicy: 'paused' };
  state.piles = [{ pos: camp + 1, key: 'meal', amount: 2 }];
  state.stock.food = 2;
  state.pause = false;
  state.tick = 15;
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  assert.ok(C.advance(state, meta));
  assert.ok([first, second].every(c => c.task?.job === 'eat' && c.task.pos === table));
  assert.notEqual(first.task.seat, second.task.seat);
  assert.ok([first, second].every(c => state.tiles[c.task.seat].type === 'bench'));
  assert.ok([first, second].every(c => C.shelterAt(state, c.task.seat) === 'covered'));
  const saved = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  C.expandSave(saved);
  for (let i = 0; i < 13 && C.mealCount(saved); i++) assert.ok(C.advance(saved, meta));
  assert.equal(C.mealCount(saved), 0);
  assert.ok(saved.colonists.slice(0, 2).every(c => c.hunger === 2));
});

test('a meal stays with its diner when a kitchen is closed and can be eaten without a table', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const [diner, ...others] = state.colonists;
  for (const pos of [camp - 1, camp, camp + 1, camp + 2]) state.tiles[pos] = { type: 'grass', variant: 0 };
  diner.from = diner.pos = camp;
  diner.hunger = 30;
  others.forEach(c => C.setDraft(state, c.id, true));
  const kitchen = camp + 2;
  state.tiles[kitchen].type = 'kitchen';
  state.piles = [{ pos: camp - 1, key: 'meal', amount: 1 }];
  state.stock.food = 0;
  state.pause = false;
  state.tick = 15;
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  assert.ok(C.advance(state, meta) && C.advance(state, meta));
  assert.equal(diner.carry.key, 'meal');
  assert.ok(C.setOrder(state, kitchen, 'dismantle'));
  assert.ok(C.advance(state, meta));
  assert.ok(diner.task.ground);
  assert.equal(diner.carry.key, 'meal');
  assert.ok(C.advance(state, meta) && C.advance(state, meta));
  assert.equal(diner.carry, undefined);
  assert.equal(diner.hunger, 2);
});

test('assigned sleeping places survive a save and a second settler chooses the shared bed', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const plan = roomLayout(['bed', 'bed', 'floor', 'floor']);
  for (const { pos, type } of plan) state.tiles[pos] = { type: type === 'floor' ? 'grass' : type, variant: 0 };
  const [shared, personal] = plan.filter(cell => cell.type === 'bed').map(cell => cell.pos);
  const [owner, companion, standby] = state.colonists;
  owner.pos = owner.from = companion.pos = companion.from = camp;
  owner.energy = companion.energy = 20;
  assert.ok(C.setDraft(state, standby.id, true));
  assert.ok(C.setBedOwner(state, personal, owner.id));
  state.animals = []; state.pause = false;
  state.threats.next = state.incidents.next = 10000;
  const saved = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  C.expandSave(saved);
  assert.equal(C.assignedBed(saved, owner.id), personal);
  assert.equal(C.bedOwner(saved, personal).id, owner.id);
  assert.ok(C.advance(saved, meta));
  assert.equal(saved.colonists[0].task.pos, personal);
  assert.equal(saved.colonists[1].task.pos, shared);
  assert.ok(C.setBedOwner(saved, shared, owner.id));
  assert.equal(C.assignedBed(saved, owner.id), shared);
  assert.equal(C.bedOwner(saved, personal), undefined);
  assert.ok(C.setBedOwner(saved, shared, null));
  assert.equal(C.assignedBed(saved, owner.id), undefined);
});

test('firm paths speed up hauling without taking two steps around a corner in one tick', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  C.setTempo(state, 'move', 1);
  for (let x = 0; x <= 8; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
  state.tiles[camp + 1 + C.W] = { type: 'grass', variant: 0 };
  const [carrier, ...others] = state.colonists;
  others.forEach(c => C.setDraft(state, c.id, true));
  carrier.pos = carrier.from = camp;
  carrier.carry = { key: 'wood', amount: 4 };
  carrier.task = { job: 'deliver', pos: camp + 8, path: Array.from({ length: 8 }, (_, i) => camp + i + 1) };
  state.animals = []; state.pause = false;
  state.threats.next = state.incidents.next = 10000;
  const paved = JSON.parse(JSON.stringify(state)), corner = JSON.parse(JSON.stringify(state));
  for (let x = 0; x <= 8; x++) paved.tiles[camp + x].floor = true;
  const runner = structuredClone(paved);
  runner.colonists[0].perks.push('trailRunner');
  assert.ok(C.advance(runner, meta));
  assert.equal(runner.colonists[0].pos, camp + 2);
  for (let i = 0; i < 5; i++) { assert.ok(C.advance(state, meta)); assert.ok(C.advance(paved, meta)); }
  assert.equal(state.colonists[0].pos, camp + 5);
  assert.ok(paved.colonists[0].pos > state.colonists[0].pos);
  corner.colonists[0].task = { job: 'deliver', pos: camp + C.W + 1, path: [camp + 1, camp + C.W + 1], stride: 1.4 };
  assert.ok(C.advance(corner, meta));
  assert.equal(corner.colonists[0].pos, camp + 1);
});

test('named stockpiles keep multiple filters and reserve priority through expansion and reload', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), camp = engine.campPosition(state), root = camp + 2;
  for (const pos of [root, root + 1, root + 2, camp - 2]) state.tiles[pos] = { type: 'grass', variant: 0 };
  assert.equal(engine.queuePlacement(state, [root, root + 1], 'stockpile'), 2);
  const zone = engine.zoneAt(state, root);
  assert.ok(engine.renameStockpile(state, root + 1, '  Запас   ужинов  '));
  assert.ok(engine.setStockpileRules(state, root, ['meals', 'meds', 'meals'], 'reserve'));
  assert.equal(engine.editZone(state, [root + 2], zone, true), 1);
  assert.equal(state.tiles[root + 2].stockpilePriority, 'reserve');
  assert.deepEqual(state.tiles[root + 2].stockpileFilter, ['meds', 'meals']);
  const saved = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(saved);
  const entry = engine.stockpileDirectory(saved).find(info => info.id === zone.id);
  assert.equal(entry.name, 'Запас ужинов');
  assert.equal(entry.cells, 3);
  assert.equal(entry.priority, 'reserve');
  assert.deepEqual(entry.filter, ['meds', 'meals']);
  assert.equal(engine.queuePlacement(saved, [root, root + 1, root + 2], 'removeStockpile'), 3);
  assert.equal(saved.stockpileNames, undefined);
});

test('a stockpile accepts cargo matching any selected filter', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const [worker, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  for (const job of Object.keys(C.workTypes)) C.setWorkPriority(state, worker.id, job, job === 'haul' ? 1 : 0);
  worker.pos = worker.from = camp;
  const zone = [camp - C.W, camp - C.W + 1];
  assert.equal(C.queuePlacement(state, zone, 'stockpile'), 2);
  assert.ok(C.setStockpileRules(state, zone[0], ['materials', 'meds'], false));
  state.animals = [];
  state.piles = [{ pos: camp - 1, key: 'wood', amount: 4 }, { pos: camp + 1, key: 'meds', amount: 2 },
    { pos: camp + C.W - 1, key: 'berries', amount: 6 }];
  state.pause = false;
  until(state, meta, () => zone.every(pos => C.stackAt(state, pos)), 24);
  assert.deepEqual(zone.map(pos => C.stackAt(state, pos).key).sort(), ['meds', 'wood']);
  assert.deepEqual(state.piles.map(({ pos, key, amount }) => ({ pos, key, amount })),
    [{ pos: camp + C.W - 1, key: 'berries', amount: 6 }]);
});

test('haulers separate meal and ingredient stacks and prefer regular storage to a closer reserve', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  for (let y = -4; y <= 4; y++) for (let x = -6; x <= 6; x++) state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  const [carrier, ...others] = state.colonists;
  for (const branch of Object.keys(C.workTypes)) C.setWorkPriority(state, carrier.id, branch, branch === 'haul' ? 1 : 0);
  others.forEach(c => C.setDraft(state, c.id, true));
  carrier.from = carrier.pos = camp;
  const reserve = camp - 1, regular = camp - 3, meals = camp + 3, preserved = camp + 2 * C.W;
  for (const [pos, filter, priority] of [[reserve, 'ingredients', 'reserve'], [regular, 'ingredients', false],
    [meals, 'meals', false], [preserved, 'preserved', false]]) {
    assert.equal(C.queuePlacement(state, [pos], 'stockpile'), 1);
    assert.ok(C.setStockpileRules(state, pos, filter, priority));
  }
  state.animals = [];
  state.stacks = [];
  state.piles = [{ pos: camp + 1, key: 'berries', amount: 8 }, { pos: camp + C.W, key: 'meal', amount: 5 },
    { pos: camp + C.W + 1, key: 'jerky', amount: 6 }];
  state.stock.food = 25;
  state.threats.next = state.incidents.next = 10000;
  state.pause = false;
  for (let i = 0; i < 38 && ![regular, meals, preserved].every(pos => C.stackAt(state, pos)); i++) assert.ok(C.advance(state, meta));
  assert.equal(C.stackAt(state, reserve), undefined);
  assert.equal(C.stackAt(state, regular)?.key, 'berries');
  assert.equal(C.stackAt(state, meals)?.key, 'meal');
  assert.equal(C.stackAt(state, preserved)?.key, 'jerky');
});

test('rain barrels distribute water from the nearest dry plots outward and freeze with inventory intact', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), barrel = camp + 2;
  for (let y = -4; y <= 4; y++) for (let x = -4; x <= 6; x++) state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  state.tiles[barrel].type = 'cistern';
  const fields = [barrel + 1, barrel - 1, barrel + 3 * C.W];
  for (const pos of fields) state.tiles[pos] = { type: 'field', variant: 0, cropStart: 0, cropNeed: 240 };
  state.colonists.forEach(c => C.setDraft(state, c.id, true));
  state.threats.next = state.incidents.next = 10000;
  state.animals = [];
  state.weather = 'rain';
  state.pause = false;
  for (let i = 0; i < 12; i++) assert.ok(C.advance(state, meta));
  assert.ok(fields.every(pos => state.tiles[pos].cropStart === -24));
  assert.equal(C.cisternStatus(state, barrel).water, 6);
  assert.equal(C.cisternStatus(state, barrel).source, 'rain');
  assert.ok(C.cropStatus(state, state.tiles[fields[2]]).watered);
  const saved = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  C.expandSave(saved);
  saved.weather = 'cold';
  for (let i = 0; i < 4; i++) assert.ok(C.advance(saved, meta));
  assert.equal(C.cisternStatus(saved, barrel).water, 6);
  assert.equal(C.cisternStatus(saved, barrel).frozen, true);
  assert.ok(fields.every(pos => saved.tiles[pos].cropStart === -24));
});

test('a growing zone keeps the planted crop, inherits its next crop and places the harvest on the ground', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), camp = engine.campPosition(state), root = camp + 1, W = engine.W;
  for (let y = -2; y <= 2; y++) for (let x = -3; x <= 5; x++) state.tiles[camp + y * W + x] = { type: 'grass', variant: 0 };
  const [worker, ...others] = state.colonists;
  worker.pos = worker.from = camp;
  others.forEach(person => engine.setDraft(state, person.id, true));
  for (const work of Object.keys(engine.workTypes)) engine.setWorkPriority(state, worker.id, work, ['build', 'farm'].includes(work) ? 1 : 0);
  state.animals = []; state.piles = []; state.stacks = [];
  state.stock.food = 8;
  state.threats.next = state.incidents.next = 10000;
  assert.equal(engine.queuePlacement(state, [root], 'field'), 1);
  assert.ok(engine.setFieldCrop(state, root, 'greens'));
  const zone = engine.zoneAt(state, root);
  assert.equal(engine.editZone(state, [root + 1], zone, true), 1);
  assert.equal(engine.fieldCrop(state.tiles[root + 1]), 'greens');
  state.pause = false;
  until(state, meta, s => s.tiles[root].cropNeed !== undefined, 24);
  assert.equal(state.tiles[root].cropNeed, 140);
  assert.equal(engine.plantedCrop(state.tiles[root]), 'greens');
  assert.ok(engine.setFieldCrop(state, root + 1, 'roots'));
  const saved = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(saved);
  assert.equal(engine.fieldCrop(saved.tiles[root]), 'roots');
  assert.equal(engine.plantedCrop(saved.tiles[root]), 'greens');
  saved.cropClock = saved.tiles[root].cropStart + saved.tiles[root].cropNeed;
  until(saved, meta, s => s.piles.some(item => item.pos === root && item.key === 'greens'), 12);
  assert.equal(saved.piles.find(item => item.pos === root && item.key === 'greens').amount, 3);
  const stored = camp - 2;
  assert.equal(engine.queuePlacement(saved, [stored], 'stockpile'), 1);
  assert.ok(engine.setStockpileRules(saved, stored, 'ingredients', false));
  const grower = saved.colonists[0];
  engine.setWorkPriority(saved, grower.id, 'haul', 1);
  engine.setWorkPriority(saved, grower.id, 'farm', 0);
  engine.setWorkPriority(saved, grower.id, 'build', 0);
  until(saved, meta, s => engine.cropStock(s).greens === 3, 30);
  assert.equal(engine.stackAt(saved, stored).key, 'greens');
});

test('a drafted settler can use a nearby prepared ration while the raw stock is empty', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const [guard, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  guard.pos = guard.from = camp;
  guard.hunger = 30;
  state.tick = 15; state.pause = false;
  state.stock.food = 0;
  state.piles = [];
  state.stacks = [{ pos: camp + 1, key: 'meal', amount: 1 }];
  state.tiles[camp + 1].type = 'grass';
  assert.ok(C.setDraft(state, guard.id, true));
  assert.ok(C.advance(state, meta));
  assert.ok(guard.drafted);
  assert.equal(guard.hunger, 2);
  assert.equal(C.mealCount(state), 0);
  assert.equal(state.stock.food, 0);
});

test('a hungry settler walks to loose grain and eats a portion without a cook or hauler', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), grain = camp - 6;
  const [diner, ...others] = state.colonists;
  for (const other of others) other.dead = true;
  for (let pos = grain; pos <= camp; pos++) state.tiles[pos] = { type: 'grass', variant: 0 };
  Object.assign(diner, { pos: camp, from: camp, hunger: 30 });
  assert.ok(C.setWorkPriority(state, diner.id, 'haul', 0));
  assert.ok(C.setWorkPriority(state, diner.id, 'cook', 0));
  state.animals = []; state.stacks = []; state.stock.food = 0;
  state.piles = [{ pos: grain, key: 'grain', amount: 3 }];
  state.tick = 15; state.pause = false;

  assert.ok(C.advance(state, meta));
  assert.equal(diner.task?.job, 'eat');
  assert.equal(diner.task.source, grain);
  assert.equal(diner.hunger, 30);

  const saved = C.unpackState(JSON.parse(JSON.stringify(C.packState(state))));
  C.expandSave(saved);
  until(saved, meta, s => s.colonists[0].hunger === 8, 12);
  assert.equal(saved.colonists[0].pos, grain);
  assert.deepEqual(saved.piles, [{ pos: grain, key: 'grain', amount: 2 }]);
  assert.equal(saved.stock.food, 0);
});

test('a starving settler eats stored grain between regular mealtimes', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const [diner, ...others] = state.colonists;
  for (const other of others) other.dead = true;
  Object.assign(diner, { pos: camp, from: camp, hunger: 69, hp: 1 });
  state.animals = []; state.piles = [];
  state.stacks = [{ pos: camp, key: 'grain', amount: 2 }];
  state.stock.food = 2;
  state.tick = 17; state.pause = false;

  assert.ok(C.advance(state, meta));
  assert.equal(diner.dead, false);
  assert.equal(diner.hunger, 47);
  assert.equal(state.stacks[0].amount, 1);
  assert.equal(state.stock.food, 1);
});

test('a winter meal can interrupt weather shelter for a reachable crop, but never cross a sealed wall', () => {
  for (const sealed of [false,true]) {
    const {s,meta} = peacefulCamp(1);
    for (const {pos,type} of roomLayout()) s.tiles[pos].type = sealed && type === 'door' ? 'wall' : type === 'floor' ? 'grass' : type;
    const [c] = s.colonists, bed = C.home - 3*C.W;
    Object.assign(c, { pos:bed, from:bed, hunger:30, task:{job:'shelter',pos:bed,path:[]} });
    s.weather = 'cold'; s.tick = 39; s.stock.food = 0;
    s.piles.push({ pos:C.home+1, key:'roots', amount:1 });
    assert.ok(C.advance(s,meta));
    if (sealed) {
      assert.equal(c.task.job,'shelter');
      assert.ok(c.hunger >= 52);
      assert.equal(s.piles[0].amount,1);
    } else {
      assert.equal(c.task.source,C.home+1);
      until(s,meta,()=>c.hunger===8,7);
      assert.equal(s.piles.length,0);
      assert.equal(c.carry,undefined);
    }
  }
});

test('neighbors share spare cargo once and keep the last portion for the carrier', () => {
  const {s,meta} = peacefulCamp(3);
  const [first,carrier,last] = s.colonists;
  for (const c of s.colonists) {
    c.hunger = 30;
    c.drafted = true;
  }
  carrier.carry = {key:'roots',amount:2};
  s.tick = 15; s.stock.food = 0;
  assert.ok(C.advance(s,meta));
  assert.equal(first.hunger,8);
  assert.equal(carrier.hunger,8);
  assert.ok(last.hunger >= 52);
  assert.equal(carrier.carry,undefined);
  assert.equal(s.stock.food,0);
});

test('a hauler cannot take the loose portion that a diner is already walking to', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), grain = camp - 6;
  const [diner, carrier, other] = state.colonists;
  other.dead = true;
  for (let pos = grain; pos <= camp; pos++) state.tiles[pos] = { type: 'grass', variant: 0 };
  Object.assign(diner, { pos: camp, from: camp, hunger: 30 });
  Object.assign(carrier, { pos: grain, from: grain, task: { job: 'haul', pos: grain, key: 'grain', path: [] } });
  assert.ok(C.setWorkPriority(state, diner.id, 'haul', 0));
  state.animals = []; state.stacks = []; state.stock.food = 0;
  state.piles = [{ pos: grain, key: 'grain', amount: 1 }];
  state.tick = 15; state.pause = false;

  assert.ok(C.advance(state, meta));
  assert.equal(diner.task?.source, grain);
  assert.equal(carrier.carry, undefined);
  assert.equal(state.piles[0]?.amount, 1);
  until(state, meta, () => diner.hunger === 8, 12);
  assert.equal(state.piles.length, 0);
  assert.equal(state.stock.food, 0);
});

test('emergency hunting uses a table or field butcher and releases its own order when a raid starts', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  for (let y = -2; y <= 3; y++) for (let x = -6; x <= 10; x++) state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  const animals = [['boar', 2], ['rabbit', 4], ['deer', 7]].map(([kind, step], i) => {
    const pos = camp + step;
    return { kind, id: 700 + i, pos, from: pos, origin: pos };
  });
  state.animals = animals; state.piles = []; state.stacks = [];
  state.stock.food = 2;
  state.incidents.next = state.threats.next = 10000;
  state.pause = false;
  assert.ok(C.setFoodHunt(state, true));
  assert.equal(C.foodHuntStatus(state), 'butcher');
  assert.ok(C.advance(state, meta));
  assert.ok(animals.every(animal => !animal.order));
  const field = structuredClone(state), hunter = field.colonists[2];
  hunter.pos = hunter.from = camp + 1;
  hunter.task = null;
  hunter.perks.push('trailButcher', 'quietStalk');
  for (const person of field.colonists) {
    C.setWorkPriority(field, person.id, 'cook', 0);
    person.task = null;
  }
  assert.equal(C.foodHuntStatus(field), 'looking');
  assert.ok(C.advance(field, meta));
  assert.equal(hunter.task?.job, 'hunt');
  assert.ok(field.animals.some(animal => animal.fieldHunt));
  assert.ok(field.colonists.slice(0, 2).every(person => person.task?.job !== 'hunt'));
  until(field, meta, s => s.piles.some(item => item.key === 'meat-rabbit'), 15);
  assert.ok(field.animals.every(animal => !animal.fieldHunt));

  state.tiles[camp - 2 * C.W] = { type: 'butcherTable', variant: 0 };
  assert.ok(C.advance(state, meta));
  const [boar, rabbit, deer] = animals;
  assert.equal(rabbit.order, 'hunt');
  assert.ok(rabbit.foodHunt);
  assert.equal(boar.order, undefined);
  assert.ok(C.orderAnimal(state, deer.id, 'hunt'));
  const saved = structuredClone(state);
  assert.ok(C.setFoodHunt(saved, false));
  assert.equal(saved.animals.find(animal => animal.id === rabbit.id).order, undefined);
  assert.equal(saved.animals.find(animal => animal.id === deer.id).order, 'hunt');

  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 30, count: 1, pos: camp + 9, stolen: 0 };
  assert.ok(C.advance(state, meta));
  assert.equal(C.foodHuntStatus(state), 'danger');
  assert.equal(rabbit.order, undefined);
  assert.equal(deer.order, 'hunt');
});

test('ordinary food hauling can outrank another job during a shortage while a low assignment stays low', () => {
  const firstJob = priority => {
    const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
    for (let x = -3; x <= 3; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
    state.tiles[camp + 2].type = 'tree';
    state.piles = [{ pos: camp - 1, key: 'greens', amount: 4 }];
    state.stacks = []; state.stock.food = 1; state.animals = [];
    state.pause = false;
    const [worker, ...others] = state.colonists;
    worker.pos = worker.from = camp;
    others.forEach(person => C.setDraft(state, person.id, true));
    for (const work of Object.keys(C.workTypes)) C.setWorkPriority(state, worker.id, work, work === 'wood' ? 1 : work === 'haul' ? priority : 0);
    assert.ok(C.setOrder(state, camp + 2, 'wood'));
    assert.ok(C.advance(state, meta));
    return worker.task.job;
  };
  assert.equal(firstJob(2), 'haul');
  assert.equal(firstJob(3), 'wood');
});

test('a kitchen with ingredients gets a first batch ahead of routine harvesting at the same work priority', () => {
  const firstJob = cookPriority => {
    const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
    for (let x = -4; x <= 4; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
    state.tiles[camp - 1] = { type: 'field', variant: 0, fieldZoneId: 1, ready: 0 };
    state.tiles[camp + 2].type = 'kitchen';
    state.piles = []; state.animals = [];
    state.stacks = [{ pos: camp, key: 'greens', amount: 8 }];
    state.stock.food = 8; state.pause = false;
    const [worker, ...others] = state.colonists;
    worker.pos = worker.from = camp;
    others.forEach(person => C.setDraft(state, person.id, true));
    for (const work of Object.keys(C.workTypes)) C.setWorkPriority(state, worker.id, work, work === 'farm' ? 2 : work === 'cook' ? cookPriority : 0);
    assert.ok(C.advance(state, meta));
    return worker.task.job;
  };
  assert.equal(firstJob(2), 'cook');
  assert.equal(firstJob(3), 'farm');
});

test('the seed pocket perk can replant the selected crop immediately without consuming the harvest', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), field = camp + 1;
  const [grower, ...others] = state.colonists;
  others.forEach(person => C.setDraft(state, person.id, true));
  state.tiles[field] = { type: 'field', variant: 0, fieldZoneId: 1, fieldCrop: 'roots', plantedCrop: 'greens', cropStart: 0, cropNeed: 100 };
  state.cropClock = 100; state.rng = 0;
  state.animals = []; state.piles = []; state.stock.food = 8;
  state.incidents.next = state.threats.next = 10000;
  state.pause = false;
  grower.task = { job: 'farm', pos: field, path: [], work: 3.9 };
  grower.pos = grower.from = field;
  grower.perks = ['seedPocket'];
  assert.ok(C.advance(state, meta));
  assert.equal(C.plantedCrop(state.tiles[field]), 'roots');
  assert.equal(state.tiles[field].cropNeed, 420);
  assert.ok(state.piles.some(item => item.key === 'greens' && item.amount === 3));
  assert.ok(C.takeEffects(state).some(effect => effect.label === 'Посеяно сразу!'));
});

test('a rotation fertilizes both harvested beds and keeps their separate crops through a compact save', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), worker = state.colonists[0];
  const first = C.home - C.W, second = first + 1;
  for (const other of state.colonists.slice(1)) other.dead = true;
  for (const pos of [first, second]) state.tiles[pos] = {
    type: 'field', variant: 0, fieldZoneId: 1, fieldCrop: 'roots', plantedCrop: 'greens', cropStart: 0, cropNeed: 100
  };
  Object.assign(worker, { pos: first, from: first, perks: ['seedExchange', 'greenManure', 'rowHarvest'],
    task: { job: 'farm', pos: first, path: [], work: 4 } });
  Object.assign(state, { cropClock: 100, rng: 0, animals: [], pause: false });

  assert.ok(C.advance(state, meta));
  const restored = C.unpackState(JSON.parse(JSON.stringify(C.packState(state))));
  C.expandSave(restored);
  for (const pos of [first, second]) {
    const tile = restored.tiles[pos];
    assert.equal(C.plantedCrop(tile), 'roots');
    assert.equal(C.cropStatus(restored, tile).soil, 'rich');
    assert.equal(tile.cropNeed, 29 * 9);
  }
  assert.equal(restored.piles.filter(item => item.key === 'greens').reduce((n, item) => n + item.amount, 0), 6);
});

test('studied trail marking unlocks a third expedition plan with a shorter return and reduced risk', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [guide] = state.colonists;
  const site = 'ridge';
  state.stock.food = 30;
  const base = C.journeyQuote(state, site, guide.id, 'quick');
  const locked = C.journeyQuote(state, site, guide.id, 'survey');
  assert.match(locked.reason, /Разметка троп/);
  assert.equal(C.sendJourney(state, site, guide.id, 'survey'), false);
  state.research = { active: null, progress: { trailcraft: C.technologies.trailcraft.work }, completed: ['trailcraft'] };
  const ready = C.journeyQuote(state, site, guide.id, 'survey');
  assert.equal(ready.reason, '');
  assert.equal(ready.food, base.food + 1);
  assert.ok(ready.inbound < base.inbound);
  assert.ok(T.odds(T.routes[site].choices[1], 'survey', guide) < T.odds(T.routes[site].choices[1], 'quick', guide));
  assert.ok(T.odds(T.routes[site].choices[1], 'survey', guide) > T.odds(T.routes[site].choices[1], 'careful', guide));
  assert.ok(C.sendJourney(state, site, guide.id, 'survey'));
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  C.expandSave(restored);
  assert.equal(restored.trails.active.plan, 'survey');
  assert.ok(C.researchStatus(restored, 'trailcraft').completed);
});

test('frost follows actual position and heated shelter is lost when a wall is breached', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const plan = roomLayout(['bed', 'sleepSpot', 'floor', 'floor']);
  const bed = plan.find(cell => cell.type === 'bed').pos;
  const stove = plan.find(cell => cell.type === 'floor').pos;
  for (const { pos, type } of plan) state.tiles[pos].type = pos === stove ? 'stove' : type === 'floor' ? 'grass' : type;
  const [person] = state.colonists;
  state.tick = 37;
  state.pause = false;
  state.weather = 'cold';
  person.hp = 80;
  person.drafted = true;
  person.from = person.pos = bed;
  const outside = JSON.parse(JSON.stringify(state));
  outside.colonists[0].from = outside.colonists[0].pos = C.home;
  assert.equal(C.shelters(state), C.shelters(outside));
  assert.equal(C.shelterAt(state, bed), 'heated');
  assert.equal(C.shelterAt(outside, C.home), 'outside');
  assert.ok(C.advance(state, meta) && C.advance(outside, meta));
  assert.ok(state.colonists[0].hp > 80);
  assert.ok(outside.colonists[0].hp < 80);
  const wall = plan.find((cell, index) => cell.type === 'wall' && index === 1).pos;
  state.tiles[wall].type = 'grass';
  assert.equal(C.shelterAt(state, bed), 'outside');
});

test('room detection on the frontier handles a room at the edge and a second room across the valley', () => {
  const state = Sim.create(711, Sim.emptyMeta(), { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), { W, H } = engine;
  const rooms = [0, (H - 5) * W + W - 5];
  function layout() {
    for (const start of rooms) for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
      const pos = start + y * W + x;
      state.tiles[pos].type = !x || !y || x === 4 || y === 4 ? 'wall' : 'grass';
    }
  }
  const restore = () => {
    const saved = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
    engine.expandSave(saved);
    return saved;
  };
  layout();
  const intact = engine.indoorTiles(restore());
  assert.ok(rooms.every(start => intact[start + W + 1]));
  assert.equal(intact[engine.campPosition(state)], false);
  state.tiles[1].type = 'grass';
  const breached = engine.indoorTiles(restore());
  assert.equal(breached[W + 1], false);
  assert.equal(breached[rooms[1] + W + 1], true);
});

test('undrafted settlers claim separate shelter positions before the frost and leave them after dawn', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  for (const { pos, type } of roomLayout()) state.tiles[pos].type = type === 'floor' ? 'grass' : type;
  const [manual, ...others] = state.colonists;
  manual.drafted = true;
  state.tick = 32;
  state.pause = false;
  state.weather = 'cold';
  state.animals = [];
  assert.ok(C.advance(state, meta));
  assert.equal(manual.task, null);
  assert.ok(others.every(c => c.task?.job === 'shelter'));
  assert.notEqual(others[0].task.pos, others[1].task.pos);
  while (state.tick < 44) assert.ok(C.advance(state, meta));
  assert.ok(others.every(c => C.shelterAt(state, c.pos) !== 'outside'));
  while (state.tick < C.DAY + 4) assert.ok(C.advance(state, meta));
  assert.ok(others.every(c => c.task?.job !== 'shelter'));
});

test('ongoing hunger keeps one missed-meal alert for the same group within a day', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  state.stock.food = 0;
  state.pause = false;
  state.animals = [];
  for (const c of state.colonists) assert.ok(C.setDraft(state, c.id, true));
  for (let i = 0; i < 32; i++) assert.ok(C.advance(state, meta));
  assert.ok(state.colonists.every(c => c.hunger >= 44));
  assert.equal(state.log.filter(entry => entry.text.startsWith('Без трапезы остались')).length, 1);
});

test('recovery claims separate medical beds, heals without medicine and respects cancellation after reload', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const plan = roomLayout(['hospitalBed', 'hospitalBed', 'floor', 'floor']);
  for (const { pos, type } of plan) state.tiles[pos].type = type === 'floor' ? 'grass' : type;
  const [wounded, second] = state.colonists;
  state.stock.food = 70;
  state.stock.meds = 0;
  state.pause = false;
  state.animals = [];
  wounded.hp = 28;
  second.hp = 62;
  assert.ok(C.advance(state, meta));
  assert.equal(wounded.recovery, 'auto');
  assert.ok(C.setRecovery(state, second.id, true));
  assert.notEqual(wounded.task.pos, second.task.pos);
  assert.ok([wounded, second].every(c => state.tiles[c.task.pos].type === 'hospitalBed'));
  const loaded = JSON.parse(JSON.stringify(state));
  C.expandSave(loaded);
  assert.ok(C.isRecovering(loaded.colonists[0]));
  assert.ok(C.setRecovery(loaded, wounded.id, false));
  assert.equal(loaded.colonists[0].recovery, 'deferred');
  assert.ok(C.advance(loaded, C.emptyMeta()));
  assert.notEqual(loaded.colonists[0].task?.job, 'convalesce');
  const startingHP = wounded.hp;
  for (let i = 0; i < 23; i++) assert.ok(C.advance(state, meta));
  assert.ok(wounded.hp > startingHP + 12);
  assert.equal(state.stock.meds, 0);
  assert.equal(C.isRecovering(second), false);
});

test('a raid incapacitates a settler, blocks rescues in danger and leaves a body when help comes too late', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const [patient, rescuer, other] = state.colonists;
  const pos = camp + 1;
  for (const cell of [camp, pos, camp - 1]) state.tiles[cell] = { type: 'grass', variant: 0 };
  patient.pos = patient.from = camp;
  patient.hp = 27;
  patient.carry = { key: 'wood', amount: 2 };
  rescuer.pos = rescuer.from = camp - 1;
  assert.ok(C.setWorkPriority(state, rescuer.id, 'heal', 1));
  assert.ok(C.setDraft(state, patient.id, true));
  assert.ok(C.setDraft(state, other.id, true));
  assert.ok(C.setWorkPriority(state, rescuer.id, 'combat', 0));
  state.animals = [{ id: 1201, kind: 'raider', pos, from: pos, origin: pos, threat: true, behavior: 'charging',
    readyAt: 100, victim: patient.id, biteAt: 1 }];
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'attack', until: 60, count: 1, pos, stolen: 0 };
  state.incidents.next = 1000;
  state.pause = false;
  const struck = structuredClone(state);
  struck.colonists[0].hp = 6;
  assert.ok(C.advance(struck, C.emptyMeta()));
  assert.equal(struck.colonists[0].hp, 1);
  assert.equal(struck.colonists[0].casualty?.attacker, 'raider');
  assert.ok(C.advance(state, meta));
  assert.equal(patient.hp, 20);
  assert.equal(patient.drafted, undefined);
  assert.equal(patient.carry, undefined);
  assert.ok(state.piles.some(pile => pile.key === 'wood' && pile.pos === camp && pile.amount === 2));
  assert.deepEqual(C.casualtyStatus(state, patient), { worker: undefined, carrying: false, urgent: false, unsafe: true, remaining: 42 });
  assert.equal(C.setDraft(state, patient.id, true), false);
  assert.notEqual(rescuer.task?.job, 'rescue');
  assert.ok(C.setDraft(state, rescuer.id, true));
  state.animals = [];
  while (state.tick < 43) assert.ok(C.advance(state, meta));
  assert.ok(patient.dead);
  assert.deepEqual(patient.death, { tick: 43, causes: ['untreated'], attacker: 'raider' });
  assert.equal(C.casualtyStatus(state, patient), null);
  assert.equal(C.bodyLocation(state, C.bodyKey(patient)).pos, camp);
});

test('a death records hunger, cold and illness and carries the record into the archived expedition', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const [patient, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  Object.assign(patient, { hp: 1, hunger: 80, sick: 8, ailment: 'frost' });
  state.animals = [];
  state.weather = 'cold';
  state.tick = 36;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  const death = { tick: 37, causes: ['hunger', 'cold', 'frost'] };
  assert.deepEqual(patient.death, death);
  assert.match(state.log[0].text, /Голод · Переохлаждение · Обморожение/);
  assert.equal(state.result.ending, 'lost');
  const saved = JSON.parse(JSON.stringify({ state, meta }));
  C.expandSave(saved.state);
  assert.deepEqual(C.settlerDeath(saved.state, saved.state.colonists[0]), death);
  assert.deepEqual(saved.meta.history[0].party[0].death, death);
});

test('health alerts identify starvation, untreated wounds and frost outside shelter', () => {
  const state = C.create(711, C.emptyMeta(), { scenario: 'pioneers' });
  const [hungry, casualty, cold] = state.colonists;
  hungry.hunger = 48;
  Object.assign(casualty, { hp: 24, casualty: { deadline: 52 } });
  Object.assign(cold, { hp: 64, sick: 20, ailment: 'frost' });
  state.tick = 37;
  state.weather = 'cold';
  assert.deepEqual(C.healthAlerts(state), [
    { id: hungry.id, reasons: ['hunger'] },
    { id: casualty.id, reasons: ['downed', 'critical'] },
    { id: cold.id, reasons: ['frost', 'cold'] }
  ]);
  state.weather = 'clear';
  hungry.hunger = 0;
  casualty.casualty.stabilizedAt = state.tick;
  assert.deepEqual(C.healthAlerts(state), [
    { id: casualty.id, reasons: ['critical'] },
    { id: cold.id, reasons: ['frost'] }
  ]);
});

test('a frontier patient is carried to a hospital, and the trip survives a compact save', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), W = engine.W, camp = engine.campPosition(state);
  const start = camp - 4 * W - 1, bed = start + W + 1, spot = camp + 1;
  for (let y = 0; y < 5; y++) for (let x = 0; x < 4; x++) {
    const pos = start + y * W + x;
    state.tiles[pos] = { variant: 0, type: pos === bed ? 'hospitalBed' :
      y === 3 && x === 1 ? 'door' : y < 4 && (!x || !y || x === 3 || y === 3) ? 'wall' : 'grass' };
  }
  const [patient, rescuer, other] = state.colonists;
  patient.pos = patient.from = spot;
  patient.hp = 20;
  patient.sick = 14;
  patient.ailment = 'bruise';
  patient.casualty = { deadline: 24 };
  rescuer.pos = rescuer.from = camp;
  rescuer.perks.push('firstAid', 'herbal');
  assert.ok(engine.setWorkPriority(state, rescuer.id, 'heal', 1));
  assert.ok(engine.setDraft(state, other.id, true));
  state.animals = [];
  state.incidents.next = state.threats.next = 1000;
  state.pause = false;
  assert.ok(engine.advance(state, meta));
  assert.equal(engine.casualtyStatus(state, patient).worker, rescuer.name);
  assert.ok(engine.advance(state, meta));
  assert.equal(rescuer.task?.pos, bed);
  assert.equal(engine.casualtyStatus(state, patient).remaining, null);
  assert.equal(patient.sick, 1);
  assert.ok(engine.advance(state, meta));
  assert.notEqual(patient.from, patient.pos);
  assert.equal(patient.pos, rescuer.pos);

  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(restored);
  const [savedPatient, savedRescuer] = restored.colonists;
  assert.ok(engine.casualtyStatus(restored, savedPatient).carrying);
  const meds = restored.stock.meds;
  assert.ok(meds > 0);
  for (let i = 0; i < 9 && savedPatient.casualty; i++) assert.ok(engine.advance(restored, meta));
  assert.equal(savedPatient.casualty, undefined);
  assert.equal(savedPatient.pos, bed);
  assert.equal(savedPatient.task.job, 'convalesce');
  assert.ok(savedPatient.hp >= 60);
  assert.ok(savedRescuer.skills.heal.xp >= 4);
  assert.equal(restored.stock.meds, meds - 1);

  const interrupted = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(interrupted);
  const [waiting, interruptedRescuer, backup] = interrupted.colonists;
  const handoff = waiting.pos;
  assert.ok(engine.setDraft(interrupted, interruptedRescuer.id, true));
  assert.equal(engine.casualtyStatus(interrupted, waiting).carrying, false);
  assert.equal(engine.casualtyStatus(interrupted, waiting).remaining, null);
  assert.equal(waiting.pos, handoff);
  assert.ok(engine.setDraft(interrupted, backup.id, false));
  engine.setWorkPriority(interrupted, backup.id, 'heal', 1);
  for (let i = 0; i < 18 && waiting.casualty; i++) assert.ok(engine.advance(interrupted, meta));
  assert.equal(waiting.casualty, undefined);
  assert.equal(waiting.pos, bed);
  assert.equal(interrupted.stock.meds, meds - 1);
  assert.ok(backup.skills.heal.xp >= 4);
});

test('rescuers follow patient priority, and field aid works without a hospital or medicine', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const [near, urgent, rescuer] = state.colonists;
  for (let x = 0; x < 5; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
  rescuer.pos = rescuer.from = camp;
  near.pos = near.from = camp + 1;
  urgent.pos = urgent.from = camp + 3;
  for (const patient of [near, urgent]) {
    patient.hp = 20;
    patient.casualty = { deadline: 24 };
  }
  state.stock.meds = 0;
  state.animals = [];
  state.incidents.next = state.threats.next = 1000;
  state.pause = false;
  assert.ok(C.setWorkPriority(state, rescuer.id, 'heal', 1));
  const withPoultice = structuredClone(state);
  withPoultice.colonists[2].perks.push('fieldPoultice');
  assert.ok(C.prioritizeRescue(withPoultice, urgent.id));
  until(withPoultice, meta, s => !s.colonists[1].casualty, 10);
  assert.equal(withPoultice.colonists[1].hp, 42);
  assert.ok(C.takeEffects(withPoultice).some(effect => effect.label === 'Полевая припарка!'));
  assert.ok(C.prioritizeRescue(state, urgent.id));
  assert.ok(C.advance(state, meta));
  assert.equal(rescuer.task?.patient, urgent.id);
  for (let i = 0; i < 10 && urgent.casualty; i++) assert.ok(C.advance(state, meta));
  assert.equal(urgent.casualty, undefined);
  assert.ok(urgent.hp >= 30);
  assert.equal(urgent.task.job, 'convalesce');
  assert.ok(near.casualty);
  assert.equal(state.stock.meds, 0);
  const [deed] = state.incidents.followups;
  assert.equal(deed.actor, rescuer.id);
  assert.equal(deed.patient, urgent.id);
  const restored = C.unpackState(JSON.parse(JSON.stringify(C.packState(state))));
  restored.tick = deed.after - 1;
  restored.incidents.next = deed.after;
  assert.ok(C.advance(restored, meta));
  assert.equal(restored.event, 'deed');
  assert.deepEqual(C.describeIncident(restored).people.map(c => c.id), [rescuer.id, urgent.id]);
  const medicine = restored.colonists[2].skills.heal;
  const xp = medicine.xp;
  assert.ok(C.chooseEvent(restored, 0));
  assert.equal(medicine.xp, xp + 8);
  assert.equal(restored.incidents.followups.length, 0);
});

test('rescue dispatch uses the assigned medicine priority across the crew', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const [helper, medic, patient] = state.colonists;
  for (const cell of [camp - 1, camp, camp + 1, camp + 2]) state.tiles[cell] = { type: 'grass', variant: 0 };
  helper.pos = helper.from = camp;
  medic.pos = medic.from = camp - 1;
  patient.pos = patient.from = camp + 2;
  patient.hp = 20;
  patient.casualty = { deadline: 24 };
  C.setWorkPriority(state, helper.id, 'heal', 2);
  C.setWorkPriority(state, medic.id, 'heal', 1);
  state.animals = [];
  state.incidents.next = state.threats.next = 1000;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.equal(medic.task?.patient, patient.id);
  assert.notEqual(helper.task?.job, 'rescue');
});

test('a rescue can detour around a nearby hostile without walking into its reach', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  for (let y = -4; y <= 4; y++) for (let x = -6; x <= 6; x++) {
    state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  }
  const [patient, rescuer, other] = state.colonists;
  patient.pos = patient.from = camp + 4;
  patient.hp = 20;
  patient.casualty = { deadline: 24 };
  rescuer.pos = rescuer.from = camp - 4;
  state.animals = [{ id: 1301, kind: 'wolf', pos: camp, from: camp, origin: camp, staggerUntil: 100 }];
  state.incidents.next = state.threats.next = 1000;
  state.pause = false;
  assert.ok(C.setWorkPriority(state, rescuer.id, 'heal', 1));
  assert.ok(C.setDraft(state, other.id, true));
  other.pos = other.from = camp + 6;
  assert.ok(C.advance(state, meta));
  assert.equal(rescuer.task?.job, 'rescue');
  assert.ok(rescuer.task.path.length >= 12);
  assert.ok([rescuer.pos, ...rescuer.task.path].every(pos => C.distance(pos, camp) > 2));
  while (patient.casualty && state.tick < 24) assert.ok(C.advance(state, meta));
  assert.equal(patient.casualty, undefined);
  assert.ok(patient.hp >= 30);
  assert.ok(!patient.dead);
});

test('medical perks stabilize a second casualty and let a stretcher use the prepared route', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const plan = roomLayout(['hospitalBed', 'floor', 'floor', 'floor']);
  for (const { pos, type } of plan) state.tiles[pos] = { type: type === 'floor' ? 'grass' : type, variant: 0 };
  for (let x = 0; x <= 4; x++) state.tiles[camp + x] = { type: 'grass', variant: 0, floor: true };
  const [patient, second, rescuer] = state.colonists;
  patient.pos = patient.from = rescuer.pos = rescuer.from = camp + 2;
  second.pos = second.from = camp + 3;
  patient.casualty = { deadline: 24, urgent: true };
  second.casualty = { deadline: 2 };
  patient.hp = second.hp = 20;
  rescuer.perks.push('triageSweep', 'stretcher');
  assert.ok(C.setWorkPriority(state, rescuer.id, 'heal', 1));
  state.animals = [];
  state.incidents.next = state.threats.next = 1000;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.ok(rescuer.task.carrying);
  assert.equal(second.casualty.stabilizedAt, state.tick);
  assert.ok(C.takeEffects(state).some(event => event.actor === second.id && event.label === 'Перевязка на ходу!'));
  assert.ok(C.advance(state, meta));
  assert.equal(patient.pos, camp);
  assert.equal(patient.from, camp + 2);
  assert.equal(second.dead, false);
  assert.equal(C.casualtyStatus(state, second).remaining, null);
  state.tiles[plan[1].pos].type = 'grass';
  assert.ok(C.advance(state, meta));
  assert.equal(patient.casualty, undefined, 'a newly exposed bed sends the rescuer to safe field care');
  assert.equal(patient.pos, camp);
  assert.equal(patient.task.covered, false);
});

test('a doctor leaves a drafted patient in position and treats them at a warm bed after release', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const plan = roomLayout(['hospitalBed', 'sleepSpot', 'floor', 'floor']);
  const bed = plan.find(cell => cell.type === 'hospitalBed').pos;
  for (const { pos, type } of plan) state.tiles[pos].type = type === 'floor' ? 'grass' : type;
  const [patient, doctor, other] = state.colonists;
  patient.pos = patient.from = bed;
  patient.hp = 58;
  patient.sick = 55;
  patient.ailment = 'bruise';
  other.drafted = true;
  doctor.job = 'heal';
  doctor.pos = doctor.from = bed - 1;
  state.animals = [];
  state.pause = false;
  assert.ok(C.setDraft(state, patient.id, true));
  assert.ok(C.advance(state, meta));
  assert.equal(patient.task, null);
  assert.notEqual(doctor.task?.job, 'heal');
  assert.ok(C.setDraft(state, patient.id, false));
  assert.ok(C.setRecovery(state, patient.id, true));
  doctor.task = null;
  assert.ok(C.advance(state, meta));
  assert.equal(doctor.task?.job, 'heal');
  assert.equal(doctor.task.pos, bed);
  assert.equal(patient.pos, bed);
  assert.equal(patient.task?.job, 'recover');
});

function threatFixture(seed, mapVersion = 1) {
  const state = Sim.create(seed, C.emptyMeta(), { mapVersion });
  state.threats.next = 1;
  state.incidents.next = 1000;
  state.pause = false;
  return state;
}

test('raid pressure grows over the run and an injured colony gets a recovery day', () => {
  function warning(mode, date, hp = 100) {
    const meta = C.emptyMeta();
    meta.unlocked.push('severe');
    const state = C.create(711, meta, { mode });
    state.tick = (date - 1) * C.DAY + 1;
    state.pause = false;
    state.incidents.next = 10000;
    state.threats.next = state.tick + 1;
    state.threats.last = 'frenzy';
    for (const c of state.colonists) c.hp = hp;
    assert.ok(C.advance(state, meta));
    const threat = C.threatStatus(state);
    for (const animal of state.animals.filter(actor => actor.threat)) animal.defeated = true;
    state.tick = threat.until - 1;
    assert.ok(C.advance(state, meta));
    assert.equal(C.threatStatus(state), null);
    return { count: threat.count, rest: state.threats.next - state.tick };
  }
  assert.equal(warning('gentle', 4).count, 1);
  assert.equal(warning('valley', 4).count, 1);
  assert.equal(warning('severe', 4).count, 2);
  assert.equal(warning('valley', 9).count, 2);
  const healthy = warning('valley', 16), hurt = warning('valley', 16, 38);
  assert.equal(healthy.count, 4);
  assert.equal(hurt.count, 1);
  assert.equal(hurt.rest, healthy.rest + C.DAY);
  assert.ok(warning('gentle', 4).rest > warning('severe', 4).rest);
});

test('food outlook counts meals in the reserve, tracks loose food and reflects winter rationing', () => {
  const state = C.create(711);
  state.stock.food = 10;
  state.piles = [{ pos: C.home, key: 'berries', amount: 4 }, { pos: C.home + 1, key: 'meal', amount: 2 }];
  assert.deepEqual(C.foodOutlook(state), { foodPerDay: 9, foodReserve: 12, foodDays: 12 / 9, foodLoose: 4 });
  state.weather = 'cold';
  assert.equal(C.foodOutlook(state).foodDays, 1);
  assert.ok(C.setRations(state, 'light'));
  assert.equal(C.foodOutlook(state).foodDays, 12 / 9);
  assert.equal(C.landingPlan(state).targetFields, 4);
  state.mode = 'severe';
  assert.equal(C.landingPlan(state).targetFields, 6);
});

test('workers prioritize collecting loose food before wood when the next meal is at risk', () => {
  function firstJob(reserve) {
    const meta = C.emptyMeta(), state = C.create(711, meta);
    const [worker, ...others] = state.colonists;
    for (const c of others) c.dead = true;
    worker.pos = worker.from = C.home;
    state.stock.food = reserve;
    state.piles = [{ pos: C.home - 1, key: 'wood', amount: 5 }, { pos: C.home + C.W + 1, key: 'berries', amount: 4 }];
    state.pause = false;
    assert.ok(C.advance(state, meta));
    assert.equal(worker.task.job, 'haul');
    return worker.task.key;
  }
  assert.equal(firstJob(12), 'wood');
  assert.equal(firstJob(0), 'berries');
});

test('guard orders assign different reachable posts and preserve manual orders and carried supplies', () => {
  const state = threatFixture(711, 3), meta = C.emptyMeta();
  assert.ok(Sim.advance(state, meta));
  const center = Sim.campPosition(state), { W, distance } = Sim.forMap(state.mapVersion);
  const [manual, carrier, defender] = state.colonists;
  assert.ok(Sim.setDraft(state, manual.id, true));
  manual.pos = manual.from = center;
  carrier.carry = { key: 'wood', amount: 4 };
  const door = center + W * 2;
  state.tiles[door].type = 'door';
  assert.equal(Sim.orderGuard(state, door), 0);
  assert.ok(carrier.carry);
  assert.equal(Sim.orderGuard(state, center), 2);
  const initial = Sim.guardStatus(state);
  assert.equal(new Set(initial.posts.map(({ pos }) => pos)).size, 2);
  assert.ok(initial.posts.every(({ pos }) => distance(center, pos) <= 2));
  assert.ok(initial.posts.every(({ pos }) => pos !== manual.pos && pos !== door));
  assert.equal(manual.task, null);
  assert.ok(manual.drafted);
  assert.equal(carrier.carry, undefined);
  assert.ok(state.piles.some(pile => pile.key === 'wood' && pile.amount === 4 && pile.pos === carrier.pos));
  assert.equal(defender.task.job, 'guard');

  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  Sim.expandSave(restored);
  assert.deepEqual(Sim.guardStatus(restored), initial);
  for (let i = 0; i < 8; i++) assert.ok(Sim.advance(restored, meta));
  assert.ok(Sim.guardStatus(restored).posts.every(post => post.ready));
  assert.equal(Sim.releaseGuard(restored), 2);
  assert.equal(Sim.guardStatus(restored), null);
  assert.ok(restored.colonists[0].drafted);
});

test('named defense posts survive a compact frontier save and deploy only their available defenders', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), W = engine.W, camp = engine.campPosition(state);
  const [shield, slinger, manual] = state.colonists;
  for (let y = -4; y <= 4; y++) for (let x = -4; x <= 8; x++) state.tiles[camp + y * W + x] = { type: 'grass', variant: 0 };
  for (const c of state.colonists) c.pos = c.from = camp;
  shield.gear = 'buckler';
  slinger.gear = 'sling';
  assert.ok(engine.setGuardPost(state, shield.id, camp + 1));
  assert.equal(engine.setGuardPost(state, slinger.id, camp + 1), false);
  assert.ok(engine.setGuardPost(state, slinger.id, camp));
  assert.ok(engine.setGuardPost(state, manual.id, camp - 2));
  assert.ok(engine.setDraft(state, manual.id, true));
  manual.pos = manual.from = camp - 3;
  const lane = engine.plannedSlingCells(state, slinger.id);
  assert.ok(lane.includes(camp + 2 * W));
  assert.ok(!lane.includes(camp + 3), 'the allied front post blocks a straight shot');
  assert.equal(engine.deployGuardPlan(state), 0);
  assert.ok(engine.setGuardPlanAuto(state, true));

  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(restored);
  assert.deepEqual(restored.guardPlan, state.guardPlan);
  restored.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 25, count: 1, pos: camp + 7, stolen: 0 };
  restored.animals = [{ id: 1601, kind: 'raider', pos: camp + 7, from: camp + 7, origin: camp + 7, threat: true, behavior: 'waiting' }];
  restored.pause = false;
  restored.incidents.next = 10000;
  assert.ok(engine.advance(restored, meta));
  const [savedShield, savedSlinger, savedManual] = restored.colonists;
  assert.equal(savedShield.task.pos, camp + 1);
  assert.equal(savedSlinger.task.pos, camp);
  assert.equal(savedManual.task, null);
  assert.ok(savedManual.drafted);
  assert.ok(restored.threats.active.planDispatched);
  assert.ok(engine.recallGuardPost(restored, savedShield.id));
  assert.ok(engine.advance(restored, meta));
  assert.notEqual(savedShield.task?.job, 'guard');
  assert.equal(savedSlinger.task.job, 'guard');
  const holdOrder = savedSlinger.task;
  assert.equal(engine.deployGuardPlan(restored, savedShield.id), 1);
  assert.equal(savedSlinger.task, holdOrder);
  assert.equal(engine.releaseGuard(restored), 2);
  assert.ok(engine.advance(restored, meta));
  assert.equal(engine.guardStatus(restored), null);
  assert.equal(engine.guardPlanPosts(restored).length, 3);
  assert.equal(engine.deployGuardPlan(restored), 2);
});

test('the raid shelter reserves separate spaces, preserves carried items and releases survivors after a retreat', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const engine = Sim.forMap(state.mapVersion), camp = engine.campPosition(state), W = engine.W;
  const cell = (x, y) => camp + x + y * W;
  for (let y = -5; y <= 5; y++) for (let x = -6; x <= 15; x++) state.tiles[cell(x,y)] = { type: 'grass', variant: 0 };
  for (let y = -4; y <= -1; y++) for (let x = -1; x <= 3; x++) {
    if (y === -1 && x === 0) state.tiles[cell(x,y)].type = 'door';
    else if (x === -1 || x === 3 || y === -4 || y === -1) state.tiles[cell(x,y)].type = 'wall';
  }
  const [guard, carrier, farmer] = state.colonists;
  guard.pos = guard.from = camp + 1;
  carrier.pos = carrier.from = camp;
  farmer.pos = farmer.from = camp - 1;
  assert.equal(engine.setRaidShelter(state, camp + 1), false);
  const refuge = cell(0,-2);
  assert.ok(engine.setRaidShelter(state, refuge));
  assert.ok(engine.setGuardPost(state, guard.id, camp + 1));
  assert.ok(engine.setGuardPlanAuto(state, true));
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 25, count: 1, pos: camp + 13, stolen: 0 };
  state.animals = [{ id: 1601, kind: 'raider', pos: camp + 13, from: camp + 13, origin: camp + 13, threat: true, behavior: 'waiting' }];
  state.pause = false;
  state.incidents.next = 10000;
  const unavailable = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(unavailable);
  unavailable.colonists[0].hp = 40;
  unavailable.threats.active.until = 5;
  assert.ok(engine.advance(unavailable, meta));
  assert.equal(unavailable.colonists[0].task.job, 'hide');
  assert.ok(unavailable.colonists[0].task.withdrew);

  assert.ok(engine.advance(state, meta));
  assert.equal(guard.task.job, 'guard');
  assert.notEqual(carrier.task?.job, 'hide');
  assert.notEqual(farmer.task?.job, 'hide');
  carrier.task = farmer.task = null;
  carrier.carry = { key: 'wood', amount: 4 };
  state.threats.active.until = state.tick + 5;
  assert.ok(engine.advance(state, meta));
  assert.equal(carrier.task.job, 'hide');
  assert.equal(farmer.task.job, 'hide');
  assert.notEqual(carrier.task.pos, farmer.task.pos);
  assert.equal(engine.raidShelterStatus(state).slots, 6);
  assert.deepEqual(carrier.carry, { key: 'wood', amount: 4 });

  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  engine.expandSave(restored);
  until(restored, meta, live => engine.raidShelterStatus(live).sheltered === 2, 20);
  assert.equal(restored.colonists[1].carry.amount, 4);
  restored.colonists[0].hp = 40;
  assert.ok(engine.advance(restored, meta));
  assert.equal(restored.colonists[0].task.job, 'guard');
  restored.colonists[0].hp = 25;
  assert.ok(engine.advance(restored, meta));
  assert.equal(restored.colonists[0].task.job, 'hide');
  restored.threats.active.phase = 'retreat';
  assert.ok(engine.advance(restored, meta));
  assert.equal(engine.raidShelterStatus(restored).sheltered, 0);
  assert.ok(restored.colonists.every(c => c.task?.job !== 'hide'));
  assert.ok(engine.setRaidShelter(restored, null));
  assert.equal(engine.raidShelterStatus(restored), null);
});

test('a defender reroutes to their named post when a route changes and removing the post recalls only them', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  for (let y = -3; y <= 3; y++) for (let x = -4; x <= 8; x++) state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  const [front, reserve, extra] = state.colonists;
  for (const c of state.colonists) c.pos = c.from = camp;
  assert.ok(C.setDraft(state, extra.id, true));
  assert.ok(C.setGuardPost(state, reserve.id, camp + C.W));
  assert.ok(C.setGuardPost(state, front.id, camp + 3));
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 28, count: 1, pos: camp + 8, stolen: 0 };
  state.animals = [{ id: 1610, kind: 'raider', pos: camp + 8, from: camp + 8, origin: camp + 8, threat: true, behavior: 'waiting' }];
  state.incidents.next = 10000;
  assert.equal(C.deployGuardPlan(state), 2);
  assert.equal(front.task.path[0], camp + 1);
  state.tiles[camp + 1].type = 'wall';
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.notEqual(front.pos, camp + 1);
  assert.ok(!front.task.path.includes(camp + 1));
  for (let i = 0; i < 8 && front.pos !== camp + 3; i++) assert.ok(C.advance(state, meta));
  assert.equal(front.pos, camp + 3);
  assert.equal(C.guardPlanEntry(state, front).status, 'ready');
  assert.ok(C.removeGuardPost(state, front.id));
  assert.equal(front.task, null);
  assert.equal(reserve.task.job, 'guard');
  assert.equal(C.guardPlanPosts(state).length, 1);
});

test('an automatic defense plan leaves an assigned rescuer with their casualty', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  for (let y = -2; y <= 2; y++) for (let x = -3; x <= 8; x++) state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  const [patient, medic, fighter] = state.colonists;
  patient.pos = patient.from = camp - 2;
  patient.hp = 20;
  patient.casualty = { deadline: 24 };
  medic.pos = medic.from = camp;
  fighter.pos = fighter.from = camp + 1;
  C.setWorkPriority(state, medic.id, 'heal', 1);
  C.setWorkPriority(state, fighter.id, 'heal', 0);
  assert.ok(C.setGuardPost(state, medic.id, camp + 2));
  assert.ok(C.setGuardPost(state, fighter.id, camp + 3));
  assert.ok(C.setGuardPlanAuto(state, true));
  const pos = camp + 8;
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 28, count: 1, pos, stolen: 0 };
  state.animals = [{ id: 1611, kind: 'raider', pos, from: pos, origin: pos, threat: true, behavior: 'waiting' }];
  state.pause = false;
  state.incidents.next = 10000;
  assert.ok(C.advance(state, meta));
  assert.equal(medic.task.job, 'rescue');
  assert.equal(medic.task.patient, patient.id);
  assert.equal(fighter.task.job, 'guard');
  assert.equal(fighter.task.pos, camp + 3);
});

test('a hand-built barricade keeps the route open but a raider crosses only after the saved delay', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), hurdle = camp + 4;
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 7; x++) state.tiles[camp + y * C.W + x] = { type: 'grass', variant: 0 };
  const [builder, ...crew] = state.colonists;
  builder.pos = builder.from = camp + 1;
  for (const c of crew) { c.pos = c.from = camp; assert.ok(C.setDraft(state, c.id, true)); }
  state.stock.wood = 80;
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  state.pause = false;
  C.setWorkPriority(state, builder.id, 'build', 1);
  assert.ok(C.setOrder(state, hurdle, 'barricade'));
  for (let i = 0; i < 18 && state.tiles[hurdle].type !== 'barricade'; i++) assert.ok(C.advance(state, meta));
  assert.equal(state.tiles[hurdle].type, 'barricade');
  assert.deepEqual(C.findPath(state, hurdle - 1, hurdle + 1), [hurdle, hurdle + 1]);
  assert.equal(C.setGuardPost(state, builder.id, hurdle), false);
  assert.ok(C.setDraft(state, builder.id, true));
  builder.pos = builder.from = camp + 1;
  state.stacks = [];
  const pos = hurdle + 1;
  state.animals = [{ id: 1604 + (state.tick + 1) % 2, kind: 'raider', pos, from: pos, origin: pos, threat: true, behavior: 'raiding' }];
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'attack', until: state.tick + 35, count: 1, pos, stolen: 0 };
  assert.ok(C.advance(state, meta));
  assert.equal(state.animals[0].pos, pos);
  assert.equal(state.animals[0].behavior, 'crossing');
  assert.ok(C.takeEffects(state).some(e => e.kind === 'barricade' && e.pos === hurdle));
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  C.expandSave(restored);
  assert.ok(restored.animals[0].appearance, 'older raiders with missing appearance load with an original sprite');
  assert.ok(restored.animals[0].color);
  assert.ok(C.advance(restored, meta));
  assert.equal(restored.animals[0].pos, pos);
  assert.ok(C.advance(restored, meta));
  assert.equal(restored.animals[0].pos, hurdle);
  assert.equal(restored.animals[0].crossing, undefined);
});

test('mixed defenses put the shield on the approach and leave firing lanes for the slinger', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), center = C.home;
  for (let row = -5; row <= 5; row++) for (let col = -4; col <= 10; col++) {
    state.tiles[center + row * C.W + col] = { type: 'grass', variant: 0 };
  }
  const [shield, pike, shooter] = state.colonists;
  for (const person of state.colonists) person.pos = person.from = center;
  shield.gear = 'buckler'; pike.gear = 'pike'; shooter.gear = 'sling';
  const pos = center + 8;
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 18, count: 1, pos, stolen: 0 };
  state.animals = [{ id: 1001, kind: 'raider', pos, from: pos, origin: pos, threat: true, behavior: 'waiting' }];
  assert.equal(C.orderGuard(state, center), 3);
  assert.equal(shield.task.pos, center + 1);
  assert.notEqual(Math.floor(shooter.task.pos / C.W), Math.floor(center / C.W));
  assert.equal(new Set(state.colonists.map(person => person.task.pos)).size, 3);
  for (const person of state.colonists) person.pos = person.task.pos;
  assert.ok(C.slingCells(state, shooter).some(cell => cell % C.W === (center + 4) % C.W));
  state.incidents.next = 10000;
  state.pause = false;
  let fired = false;
  for (let i = 0; i < 40 && !fired; i++) {
    assert.ok(C.advance(state, meta));
    fired = C.takeEffects(state).some(event => event.sling && event.attacker === shooter.id);
  }
  assert.ok(fired);
});

test('guard posts hold through a real attack and the order clears when the threat passes', () => {
  const state = threatFixture(42), meta = C.emptyMeta();
  state.stock.food = 100;
  assert.ok(C.advance(state, meta));
  assert.equal(C.orderGuard(state, C.campPosition(state)), 3);
  assert.equal(C.threatStatus(state).kind, 'pack');
  let held = false, fought = false;
  for (let tick = 0; tick < 120 && C.threatStatus(state); tick++) {
    assert.ok(C.advance(state, meta));
    held ||= C.threatStatus(state)?.phase === 'attack' && C.guardStatus(state)?.posts.every(post => post.ready);
    fought ||= C.takeEffects(state).some(effect => effect.kind === 'meleeHit');
  }
  assert.ok(held && fought);
  assert.equal(C.threatStatus(state), null);
  assert.equal(state.guardPoint, undefined);
  assert.ok(state.colonists.every(c => c.task?.job !== 'guard' && !c.drafted));
  assert.equal(C.orderGuard(state, C.campPosition(state)), 0);
});

test('major threats have an opening grace period and an independent seeded schedule', () => {
  const dates = new Set(), kinds = new Set();
  for (const seed of [1, 2, 3, 4, 5, 42, 711, 712]) {
    const state = C.create(seed);
    const due = state.threats.next;
    dates.add(due);
    assert.ok(due >= C.DAY * 3 && due <= C.DAY * 4);
    state.tick = due - 1;
    state.incidents.next = due + 100;
    state.pause = false;
    assert.ok(C.advance(state, C.emptyMeta()));
    const warning = C.threatStatus(state);
    assert.equal(warning.phase, 'warning');
    assert.equal(warning.count, warning.remaining);
    assert.equal(state.event, null);
    assert.equal(state.pause, false);
    kinds.add(warning.kind);
  }
  assert.ok(dates.size >= 5);
  assert.deepEqual([...kinds].sort(), ['frenzy', 'pack', 'raid']);
});

test('a raid warning and its actors survive a compact frontier save', () => {
  const state = threatFixture(711, 3), meta = C.emptyMeta();
  assert.ok(Sim.advance(state, meta));
  const before = Sim.threatStatus(state);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  Sim.expandSave(restored);
  assert.equal(before.kind, 'raid');
  const actors = state.animals.filter(animal => animal.threat);
  assert.equal(new Set(actors.map(actor => actor.name)).size, actors.length);
  assert.ok(actors.every(actor => actor.appearance && !Sim.orderAnimal(state, actor.id, 'hunt')));
  assert.deepEqual(Sim.threatStatus(restored), before);
  for (let i = 0; i <= before.time; i++) {
    assert.ok(Sim.advance(state, meta));
    assert.ok(Sim.advance(restored, C.emptyMeta()));
  }
  assert.equal(Sim.threatStatus(restored).phase, 'attack');
  assert.deepEqual(Sim.threatStatus(restored), Sim.threatStatus(state));
  assert.deepEqual(restored.animals, state.animals);
});

test('raiders steal from a real stack, retreat with the amount and leave no huntable carcasses', () => {
  const state = threatFixture(3), meta = C.emptyMeta();
  for (const [i, person] of state.colonists.entries()) {
    person.drafted = true;
    person.pos = person.from = C.home + C.W * (i + 5);
    state.tiles[person.pos].type = 'grass';
  }
  assert.ok(C.advance(state, meta));
  assert.equal(C.threatStatus(state).kind, 'raid');
  const raider = state.animals.find(actor => actor.kind === 'raider');
  const pos = raider.pos = raider.from = C.home;
  state.stock.food = 10;
  state.stacks = [{ pos, key: 'berries', amount: 10 }];
  state.tick = state.threats.active.until - 1;
  assert.ok(C.advance(state, meta));
  const retreat = C.threatStatus(state);
  assert.equal(retreat.phase, 'retreat');
  assert.equal(retreat.stolen, 4);
  assert.equal(C.stackAt(state, pos).amount, 6);
  assert.equal(state.stock.food, 6);
  until(state, meta, current => !C.threatStatus(current), 2 * (C.W + C.H));
  assert.equal(C.threatStatus(state), null);
  assert.ok(state.threats.next >= state.tick + C.DAY * 2);
  assert.ok(state.log.some(entry => entry.text.includes('припасы (4)')));
  assert.equal(state.threats.report.stolen, 4);
  assert.equal(state.animals.some(actor => actor.kind === 'raider'), false);
  assert.equal(state.piles.some(pile => pile.key === 'carcass-raider'), false);
});

test('a retreating raider can exit a room from inside without blocking its doorway forever', () => {
  const s = threatFixture(711), meta = C.emptyMeta(), center = C.W * 12 + 5;
  for (let x = 0; x < 5; x++) s.tiles[center-5+x] = { type:'grass' };
  for (let y=-1; y<=1; y++) for (let x=-1; x<=1; x++) {
    s.tiles[center + y*C.W + x] = { type: (x || y) ? 'wall' : 'grass' };
  }
  const door = s.tiles[center - 1] = { type:'door' };
  const raider = { id:1001, kind:'raider', pos:center, from:center, origin:center, threat:true, behavior:'withdrawing' };
  s.animals = [raider];
  s.threats.active = { kind:'raid', name:'Налётчики', phase:'retreat', count:1, pos:center };
  until(s, meta, () => raider.pos === center - 1, 4);
  assert.ok(door.doorOpen);
  until(s, meta, () => !s.animals.includes(raider), 20);
  assert.ok(!door.doorOpen);
});

test('retreating raiders survive the old timeout and leave individually by the map edge', () => {
  const state = threatFixture(3), meta = C.emptyMeta();
  const trapped = 12 * C.W + 5, route = 16 * C.W;
  for (const pos of [trapped - 1, trapped + 1, trapped - C.W, trapped + C.W]) state.tiles[pos] = { type: 'rock' };
  state.tiles[trapped] = { type: 'grass' };
  for (let x = 0; x <= 3; x++) state.tiles[route + x] = { type: 'grass' };
  const raider = (id, pos) => ({ id, kind: 'raider', pos, from: pos, origin: pos, threat: true, behavior: 'withdrawing' });
  const first = raider(1003, route + 3), second = raider(1004, trapped);
  state.animals = [first, second];
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'retreat', until: 1, count: 2, pos: first.pos };
  until(state, meta, s => first.pos === route, 12);
  assert.ok(state.animals.includes(first));
  until(state, meta, s => !s.animals.includes(first), 3);
  assert.equal(C.threatStatus(state).remaining, 1);
  assert.equal(second.pos, trapped);
  assert.ok(state.tick > state.threats.active.until);

  for (let x = 0; x < 5; x++) state.tiles[12 * C.W + x] = { type: 'grass' };
  until(state, meta, s => !C.threatStatus(s), 20);
  assert.equal(second.pos, 12 * C.W);
  assert.equal(state.animals.length, 0);
});

test('a threat report attributes wounds to the attackers and the ferry remembers a costly raid', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const camp = C.campPosition(s), pos = camp + 1;
  s.tiles[camp].type = s.tiles[pos].type = 'grass';
  const [patient, ...others] = s.colonists;
  patient.pos = patient.from = camp;
  patient.hp = 5;
  for (const [i, other] of others.entries()) other.pos = other.from = camp - (i + 2) * C.W;
  s.stacks = [];
  s.animals = [{ id: 1001, kind: 'raider', pos, from: pos, origin: pos, threat: true,
    behavior: 'charging', victim: patient.id, biteAt: 1 }];
  s.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'attack', until: 30, count: 1, pos, stolen: 0 };
  s.ferry = { offeredAt: 0, joinedAt: 0, nextAt: C.DAY };
  s.incidents.next = 10000;
  s.pause = false;
  assert.ok(C.advance(s, meta));
  assert.ok(patient.casualty, 'this attack left the patient unable to walk');
  assert.equal(patient.hp, 1);
  assert.equal(patient.casualty.deadline - s.tick, 42);
  s.animals[0].defeated = true;
  assert.ok(C.advance(s, meta));
  assert.equal(s.threats.active, null);
  const report = s.threats.report;
  assert.deepEqual(report.people, [{ id: patient.id, name: patient.name, damage: 4, downed: true }]);
  assert.equal(report.tick, s.tick);
  assert.equal(C.ferryStatus(s).credit, true);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(restored);
  assert.deepEqual(restored.threats.report, report);
  assert.equal(C.ferryStatus(restored).credit, true);
  const wood = restored.stock.wood;
  assert.ok(C.sendFerryParcel(restored, 'medicine'));
  assert.deepEqual(restored.ferry.shipment.goods, { meds: 2 });
  assert.equal(restored.stock.wood, wood);
  assert.equal(restored.ferry.creditUsed, true);
  assert.equal(C.ferryStatus(restored).credit, false);
  assert.equal(C.sendFerryParcel(restored, 'medicine'), false);
});

test('raiders telegraph a breach and temporarily open a closed door through a compact reload', () => {
  const engine = Sim.forMap(3), meta = engine.emptyMeta();
  let state = engine.create(42, meta, { scenario: 'pioneers' });
  const camp = state.camp, door = camp + 2, outside = door + 1, { W } = engine;
  for (let y = -4; y <= 4; y++) for (let x = -4; x <= 5; x++) {
    const pos = camp + y * W + x, wall = Math.max(Math.abs(x), Math.abs(y)) === 2;
    state.tiles[pos] = { type: pos === door ? 'door' : wall ? 'wall' : 'grass', variant: 0 };
  }
  for (const c of state.colonists) {
    c.pos = c.from = camp;
    assert.ok(engine.setDraft(state, c.id, true));
  }
  state.stacks = [{ pos: camp, key: 'food', amount: 8 }];
  state.stock.food = 50;
  state.animals = [{ id: 1020, kind: 'raider', pos: outside, from: outside, origin: outside, threat: true, behavior: 'raiding' }];
  state.threats.active = { kind: 'raid', name: 'Налётчики', pos: outside, until: 55, count: 1, phase: 'attack', stolen: 0 };
  state.incidents.next = 10000;
  state.pause = false;
  const fenced = structuredClone(state);
  fenced.tiles[door].type = 'fenceGate';
  assert.ok(engine.advance(fenced, meta));
  assert.equal(engine.threatStatus(fenced).breach.required, 2);
  until(fenced, meta, s => s.tiles[door].doorOpen, 6);
  assert.equal(fenced.tick, 4);
  assert.ok(engine.advance(state, meta));
  assert.deepEqual(engine.threatStatus(state).breach, { pos: door, progress: 1, required: 3, nextAt: 4 });
  assert.ok(!state.tiles[door].doorOpen);
  state = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  Sim.expandSave(state);
  assert.equal(engine.threatStatus(state).breach.progress, 1);
  until(state, meta, s => s.tiles[door].doorOpen, 15);
  assert.equal(state.tiles[door].type, 'door');
  assert.equal(state.tiles[door].raidOpenUntil, state.tick + 9);
  assert.equal(engine.threatStatus(state).breach, undefined);
  const raider = state.animals.find(animal => animal.kind === 'raider');
  until(state, meta, () => raider.pos === door, 4);
  state.threats.active.phase = 'retreat';
  raider.pos = raider.from = outside;
  until(state, meta, s => !s.tiles[door].doorOpen, 15);
  assert.equal(state.tiles[door].raidOpenUntil, undefined);
});

test('a roaming pack reaches defenders, inflicts injuries and leaves animal carcasses when repelled', () => {
  const state = threatFixture(42), meta = C.emptyMeta();
  state.stock.food = 100;
  let windup = false, hit = false;
  for (let i = 0; i < 110; i++) {
    assert.ok(C.advance(state, meta));
    const actors = state.animals.filter(animal => animal.threat);
    const effects = C.takeEffects(state);
    windup ||= effects.some(effect => effect.kind === 'windup' && actors.some(actor => actor.id === effect.actor));
    hit ||= effects.some(effect => effect.kind === 'counter');
    if (!C.threatStatus(state)) break;
  }
  assert.equal(state.threats.last, 'pack');
  assert.equal(C.threatStatus(state), null);
  assert.ok(windup && hit);
  assert.ok(state.piles.some(pile => ['carcass-boar', 'carcass-wolf'].includes(pile.key)) ||
    state.stacks.some(stack => ['carcass-boar', 'carcass-wolf'].includes(stack.key)));
  assert.ok(state.colonists.some(person => person.skills.combat.xp > 0));
});

test('a frenzied local boar cannot enter a closed room and calms down as the same animal', () => {
  const state = threatFixture(2), meta = C.emptyMeta();
  const boar = state.animals.find(animal => animal.kind === 'boar');
  const plan = roomLayout();
  const door = plan.find(cell => cell.type === 'door').pos;
  const outside = door + C.W;
  for (const { pos, type } of plan) state.tiles[pos].type = type === 'floor' ? 'grass' : type;
  state.animals = [boar];
  boar.pos = boar.from = boar.origin = outside;
  for (const person of state.colonists) {
    person.drafted = true;
    person.pos = person.from = door - C.W;
  }
  assert.ok(C.orderAnimal(state, boar.id, 'hunt'));
  assert.ok(C.advance(state, meta));
  assert.equal(C.threatStatus(state).kind, 'frenzy');
  assert.equal(boar.order, undefined);
  while (C.threatStatus(state)) {
    assert.ok(state.tick < 60);
    assert.ok(C.advance(state, meta));
    assert.equal(boar.pos, outside);
    assert.equal(state.colonists.some(person => person.ailment === 'bruise'), false);
  }
  assert.ok(C.activeAnimals(state).includes(boar));
  assert.equal(boar.threat, undefined);
  assert.ok(C.orderAnimal(state, boar.id, 'hunt'));
  assert.ok(state.log.some(entry => entry.text.includes('успокоился')));
});

test('procedural maps move the camp, river and points of interest while keeping both banks reachable', () => {
  const starts = new Set(), biomes = new Set(), rivers = new Set(), sites = new Set();
  for (const seed of [0, 1, 28, 42, 711, 712, 716055, 0xffffffff]) {
    const state = Sim.create(seed, C.emptyMeta(), { scenario: 'pioneers', mapVersion: 2 });
    assert.equal(state.mapVersion, 2);
    const camp = Sim.campPosition(state);
    starts.add(camp);
    biomes.add(state.tiles[camp].biome);
    rivers.add(state.tiles.slice(0, C.W).findIndex(tile => tile.type === 'water'));
    sites.add(state.landmarkSites.pond);
    assert.equal(state.tiles[camp].type, 'grass');
    assert.equal(C.mapSites(state).length, 13);
    assert.equal(state.trails.locations.length, 3);
    const landing = state.trails.locations.find(site => site.id === 'landing').pos;
    assert.ok(Sim.findPath(state, camp, landing).some(pos => state.tiles[pos].type === 'bridge'));
    for (const [id, site] of Object.entries(state.outposts)) {
      assert.ok(C.distance(camp, site.pos) >= 23);
      assert.ok(Sim.findPath(state, camp, site.pos, id === 'outlandRuins'), id);
    }
    const code = Sim.codeFor(seed, state.mapVersion);
    const decoded = Sim.mapFromCode(code);
    assert.deepEqual(decoded, { seed, mapVersion: 2 });
    const replay = Sim.create(decoded.seed, C.emptyMeta(), { ...decoded, scenario: 'pioneers' });
    assert.deepEqual(replay.tiles, state.tiles);
    assert.deepEqual(replay.trails, state.trails);
    assert.ok(C.journeyQuote(state, 'landing', 0, 'quick').walk);
    state.event = 'flood';
    assert.ok(C.chooseEvent(state, 1));
    assert.equal(C.journeyQuote(state, 'landing', 0, 'quick').walk, null);
  }
  for (const set of [starts, biomes, rivers, sites]) assert.ok(set.size >= 4);
  assert.deepEqual(Sim.mapFromCode('JR'), { seed: 711, mapVersion: 1 });
});

test('hierarchical routes stay contiguous when crossing or blocking a cluster entrance', () => {
  const state = { mapVersion: 2, tiles: Array.from({ length: C.W * C.H }, () => ({ type: 'grass' })) };
  const barrier = 12;
  for (let y = 0; y < C.H; y++) state.tiles[y * C.W + barrier].type = 'wall';
  const start = C.W * 10 + 2, goal = C.W * 10 + 53;
  const check = y => {
    const crossing = C.W * y + barrier;
    state.tiles[crossing].type = 'door';
    const path = Sim.findPath(state, start, goal);
    assert.equal(path.at(-1), goal);
    assert.ok(path.includes(crossing));
    assert.ok(path.every((pos, i) => C.distance(pos, i ? path[i - 1] : start) === 1 && state.tiles[pos].type !== 'wall'));
    state.tiles[crossing].type = 'wall';
    assert.equal(Sim.findPath(state, start, goal), null);
  };
  check(12);
  check(40);
});

test('a settler faces a tree on the left, then turns with movement and keeps the last direction when still', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const [worker, ...others] = state.colonists, tree = C.home - 1;
  for (const person of others) person.dead = true;
  state.tiles[tree].type = 'tree';
  worker.pos = worker.from = C.home;
  worker.task = { job: 'wood', pos: tree, path: [], work: 0 };
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.equal(worker.facing, -1);
  assert.ok(C.setDraft(state, worker.id, true));
  assert.ok(C.orderMove(state, worker.id, C.home + 1));
  assert.ok(C.advance(state, meta));
  assert.equal(worker.pos, C.home + 1);
  assert.equal(worker.facing, 1);
  assert.ok(C.advance(state, meta));
  assert.equal(C.settlerFacing(worker), 1);
});

test('frontier opening work keeps its tick count at the slower real-time pace', () => {
  const meta = C.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const { W } = Sim.forMap(state.mapVersion);
  const worker = state.colonists[0], pos = state.camp - W;
  for (const person of state.colonists.slice(1)) person.dead = true;
  state.tiles[pos].type = 'tree';
  worker.pos = state.camp;
  worker.task = { job: 'wood', pos, path: [], work: 0 };
  state.pause = false;
  until(state, meta, live => live.tiles[pos].type === 'stump', 12);
  assert.equal(state.tick, 7);
  assert.equal(state.tick * Sim.tickDuration(state), 20552);
  assert.equal(Sim.DAY * Sim.tickDuration(state), 140928);
});

test('the default 250-square frontier can replay its terrain and retain construction after compact saves', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(42, meta, { scenario: 'pioneers' });
  const map = Sim.forMap(state.mapVersion), { W, H } = map;
  assert.deepEqual([W, H, state.tiles.length], [250, 250, 62500]);
  assert.deepEqual(Sim.mapFromCode('3-16'), { seed: 42, mapVersion: 3 });
  assert.equal(Sim.codeFor(state.seed, state.mapVersion), '3-16');
  const other = Sim.create(711, meta, { scenario: 'pioneers' });
  assert.notEqual(state.camp, other.camp);
  const copied = Sim.create(42, meta, { scenario: 'pioneers', mapVersion: 3 });
  assert.deepEqual(copied.tiles, state.tiles);
  assert.deepEqual(copied.trails, state.trails);
  const far = Object.values(state.outposts).sort((a, b) => map.distance(b.pos, state.camp) - map.distance(a.pos, state.camp))[0];
  const route = Sim.findPath(state, state.camp, far.pos, true);
  assert.ok(route.length > 60 && route.every((pos, i) => map.distance(pos, i ? route[i - 1] : state.camp) === 1));
  assert.equal(map.distance(route.at(-1), far.pos), 1);
  const kitchen = state.camp - W;
  assert.ok(Sim.setOrder(state, kitchen, 'kitchen', 3));
  const serialized = JSON.stringify(Sim.packState(state));
  assert.ok(serialized.length < 110000);
  const restored = Sim.unpackState(JSON.parse(serialized));
  Sim.expandSave(restored);
  assert.deepEqual(restored, state);
  assert.deepEqual(Sim.kitchenCells(restored, kitchen), [kitchen, kitchen - W, kitchen - 2 * W]);
});

test('walls can be replanned on a burnt wooden floor even when camp is cut off from the builder', () => {
  for (const mapVersion of [1, 3]) {
    const meta = Sim.emptyMeta(), map = Sim.forMap(mapVersion);
    const s = Sim.create(711, meta, { mapVersion, colonyCount: 1 });
    const pos = map.campPosition(s) + 8, W = map.W;
    for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
      const border = Math.max(Math.abs(x), Math.abs(y)) === 3;
      s.tiles[pos + y * W + x] = border ? { type: 'wall' } : { type: 'grass', variant: 0, floor: true, floorKind: 'floor' };
    }
    const [builder, ...others] = s.colonists;
    for (const person of others) person.dead = true;
    Object.assign(builder, { pos: pos + 1, from: pos + 1, job: 'build' });
    Object.assign(s.tiles[pos], { type: 'wall', foundation: 'grass', floorCost: 1 });
    s.tiles[pos - W].type = 'door';
    s.tiles[pos + W].type = 'bench';
    s.threats.next = s.incidents.next = 10000;
    s.fires = [{ pos, until: s.tick + 1 }];
    s.animals = [];
    s.pause = false;
    assert.ok(map.advance(s, meta));
    const tile = s.tiles[pos];
    assert.ok(tile.scorchedUntil > s.tick && tile.floor);
    assert.equal(tile.type, 'grass');
    assert.equal(map.findPath(s, map.campPosition(s), pos), null);
    assert.deepEqual(map.placementCells(s, [pos], 'wall'), [pos]);
    assert.ok(map.setOrder(s, pos, 'wall'));
    until(s, meta, () => tile.type === 'wall', 24);
    assert.ok(tile.floor);
    assert.equal(tile.floorKind, 'floor');
    assert.equal(tile.floorCost, 1);
  }
});

test('wall plans can wait for access and still reject occupied or foreign floors', () => {
  const s = C.create(711), pos = C.home + 8;
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
    s.tiles[pos + y * C.W + x] = { type: Math.max(Math.abs(x), Math.abs(y)) === 2 ? 'wall' : 'grass', floor: true };
  }
  s.tiles[pos - 1].type = 'bench';
  s.tiles[pos + 1].colony = 4;
  assert.equal(C.queuePlacement(s, [pos - 1, pos, pos + 1], 'wall'), 1);
  assert.equal(s.tiles[pos].order, 'wall');
  assert.equal(s.tiles[pos - 1].order, undefined);
  assert.equal(s.tiles[pos + 1].order, undefined);
  assert.ok(C.setOrder(s, pos, null));
  assert.ok(s.tiles[pos].floor);
});

test('a wall on a large map still evacuates a settler before closing the only exit', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(42, meta, { scenario: 'pioneers' });
  const { W } = Sim.forMap(state.mapVersion);
  const exit = state.camp - W, pocket = exit - W;
  for (const pos of [pocket - W, pocket - 1, pocket + 1]) state.tiles[pos].type = 'wall';
  const [settler, other, builder] = state.colonists;
  settler.pos = settler.from = pocket;
  builder.pos = builder.from = state.camp;
  other.dead = true;
  assert.ok(Sim.setDraft(state, settler.id, true));
  assert.ok(Sim.setOrder(state, exit, 'wall'));
  state.pause = false;
  state.focus = 'build';
  until(state, meta, s => s.tiles[exit].type === 'wall', 24);
  assert.notEqual(settler.pos, pocket);
  assert.notEqual(settler.pos, exit);
  assert.equal(Sim.findPath(state, state.camp, pocket), null);
});

test('seeded colony survives saving and restoring without diverging', () => {
  const meta = C.emptyMeta(), original = C.create(711, meta);
  original.pause = false;
  for (let i = 0; i < 25 && !original.offers.length; i++) C.advance(original, meta);
  const snapshot = JSON.parse(JSON.stringify(original));
  assert.deepEqual(play(original, meta), play(snapshot, C.emptyMeta()));
  assert.notDeepEqual(C.create(711).tiles, C.create(712).tiles);
});

test('settlers get distinct modular looks without changing simulation randomness', () => {
  const state = C.create(711);
  const looks = state.colonists.map(c => c.appearance);
  for (const part of ['head', 'body', 'hair']) {
    assert.equal(new Set(looks.map(look => look[part])).size, state.colonists.length);
  }
  assert.deepEqual(C.create(711).colonists.map(c => c.appearance), looks);
  assert.notDeepEqual(C.create(712).colonists.map(c => c.appearance), looks);
  const saved = JSON.parse(JSON.stringify(state));
  for (const person of saved.colonists) delete person.appearance;
  C.expandSave(saved);
  assert.deepEqual(saved.colonists.map(c => c.appearance), looks);
  assert.equal(saved.rng, state.rng);
  saved.event = 'traveler';
  assert.ok(C.chooseEvent(saved, 0));
  const arrived = saved.colonists.at(-1);
  assert.ok(looks.every(look => look.hair !== arrived.appearance.hair));
  const restored = JSON.parse(JSON.stringify(saved));
  C.expandSave(restored);
  assert.deepEqual(restored.colonists.at(-1).appearance, arrived.appearance);
});

test('construction reserves no prepaid resources and charges the builder perk once', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const table = C.home - C.W;
  assert.equal(C.setOrder(s, s.tiles.findIndex(tile => tile.type === 'water'), 'table'), false);
  assert.equal(C.setOrder(s, table, 'table', -1), true);
  assert.equal(C.setOrder(s, table, 'plot'), false);
  assert.equal(s.stock.wood, 18);
  const builder = s.colonists[2];
  s.colonists[0].dead = s.colonists[1].dead = true;
  builder.pos = C.home;
  builder.perks.push('frugal');
  s.focus = 'build';
  s.pause = false;
  for (let i = 0; i < 30 && s.tiles[table].order; i++) C.advance(s, meta);
  assert.equal(s.tiles[table].type, 'table');
  assert.equal(s.tiles[table].rotation, 3);
  assert.equal(s.tiles[table].orderRotation, undefined);
  assert.equal(s.stock.wood, 15);
  const plot = C.home + C.W - 1;
  assert.equal(C.setOrder(s, plot, 'plot'), true);
  assert.equal(C.setOrder(s, plot, null), true);
  assert.equal(s.tiles[plot].order, undefined);
});

test('a partially built blueprint keeps its materials and progress when the worker changes', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const pos = C.home - C.W;
  const builder = state.colonists[2];
  state.colonists[0].dead = state.colonists[1].dead = true;
  builder.pos = C.home;
  state.focus = 'build';
  state.stock.wood = C.builds.kitchen.cost;
  assert.ok(C.setOrder(state, pos, 'kitchen'));
  state.pause = false;
  until(state, meta, live => live.tiles[pos].buildWork > 0, 10);
  assert.equal(state.tiles[pos].delivered, C.builds.kitchen.cost);
  assert.equal(state.stock.wood, 0);

  const restored = JSON.parse(JSON.stringify(state));
  restored.colonists[2].task = null;
  const progress = restored.tiles[pos].buildWork;
  until(restored, meta, live => live.tiles[pos].buildWork > progress, 10);
  assert.equal(restored.stock.wood, 0);
  assert.equal(C.queuePlacement(restored, [pos + 1, pos], 'cancel'), 1);
  assert.equal(restored.tiles[pos + 1].kitchenLink, undefined);
  assert.equal(restored.tiles[pos + 1].partOf, undefined);
  assert.equal(restored.tiles[pos + 2].partOf, undefined);
  assert.equal(restored.stock.wood, C.builds.kitchen.cost);
  assert.equal(restored.tiles[pos].buildWork, undefined);
  assert.equal(restored.colonists[2].task, null);
  assert.equal(C.queuePlacement(restored, [pos], 'cancel'), 0);
  assert.equal(restored.stock.wood, C.builds.kitchen.cost);
});

test('a three-cell kitchen reserves its full rotated footprint and dismantles once from the far cell', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const pos = C.home - C.W, wing = pos - C.W, far = pos - 2 * C.W;
  const [settler, idle, builder] = state.colonists;
  idle.dead = true;
  builder.pos = builder.from = C.home;
  state.tiles[pos + 2].type = 'wall';
  assert.equal(C.setOrder(state, pos, 'kitchen'), false);
  assert.equal(C.canPlace(state, C.W * 3 - 1, 'kitchen'), false);
  assert.equal(C.setOrder(state, pos, 'kitchen', 3), true);
  assert.deepEqual(C.kitchenCells(state, pos), [pos, wing, far]);
  assert.equal(C.setOrder(state, far, 'wall'), false);
  assert.equal(C.queuePlacement(state, [wing], 'stockpile'), 0);
  assert.ok(C.prioritizeOrder(state, wing));

  const restored = structuredClone(state);
  C.expandSave(restored);
  restored.tiles[wing].floor = true;
  restored.tiles[wing].floorKind = 'floor';
  restored.colonists[0].pos = restored.colonists[0].from = wing;
  assert.ok(C.setDraft(restored, settler.id, true));
  restored.pause = false;
  restored.focus = 'build';
  until(restored, meta, s => s.tiles[pos].type === 'kitchen', 24);
  assert.equal(restored.tiles[wing].type, 'kitchenPart');
  assert.equal(restored.tiles[far].type, 'kitchenPart');
  assert.ok(!C.kitchenCells(restored, pos).includes(restored.colonists[0].pos));
  assert.ok(C.findPath(restored, C.home, wing, false));
  assert.equal(C.orderMove(restored, restored.colonists[0].id, wing), false);
  assert.equal(C.kitchenAnchor(restored, wing), pos);
  assert.equal(C.kitchenAnchor(restored, far), pos);

  const wood = restored.stock.wood;
  assert.equal(C.queuePlacement(restored, [far, wing, pos], 'dismantle'), 1);
  until(restored, meta, s => s.tiles[pos].type === 'grass', 16);
  assert.equal(restored.stock.wood, wood + Math.floor(C.builds.kitchen.cost / 2));
  assert.equal(restored.tiles[wing].type, 'grass');
  assert.ok(restored.tiles[wing].floor);
  assert.equal(C.kitchenAnchor(restored, wing), wing);
  assert.equal(restored.tiles[far].type, 'grass');
  assert.equal(C.kitchenAnchor(restored, far), far);
});

test('a wall blueprint can be replaced by a door before construction', () => {
  const state = C.create(711);
  const pos = C.home - C.W;
  assert.equal(C.queuePlacement(state, [pos], 'wall'), 1);
  assert.ok(C.setOrder(state, pos, 'door'));
  assert.equal(C.blueprint(state.tiles[pos]), 'door');
  assert.equal(state.stock.wood, 18);

  const wooded = state.tiles.findIndex((tile, index) => tile.type === 'tree' && C.placementCells(state, [index], 'wall').length);
  assert.ok(C.setOrder(state, wooded, 'wall'));
  assert.ok(C.setOrder(state, wooded, 'door'));
  assert.equal(state.tiles[wooded].order, 'wood');
  assert.equal(state.tiles[wooded].afterCut, 'door');
});

test('ability redraws are single-use, deterministic and survive a compact save', () => {
  const state = Sim.create(711, Sim.emptyMeta(), { mapVersion:3, colonyCount:1 }), worker = state.colonists[0];
  const cards = ['coppice', 'axeCrit', 'wood.pace'];
  const offer = { id: worker.id, job: 'wood', level: 2, cards };
  state.offers = [offer];
  const before = structuredClone(state);
  assert.equal(C.redraw(state, structuredClone(offer)), false);
  assert.ok(C.redraw(state));
  assert.equal(state.rng, before.rng);
  assert.equal(state.tick, before.tick);
  assert.ok(C.redraw(before));
  assert.deepEqual(before.offers, state.offers);
  assert.equal(new Set(offer.cards).size, 3);
  assert.ok(offer.cards.every(id => !cards.includes(id) && C.perks.find(p => p.id === id).job === 'wood'));
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  assert.equal(C.redraw(restored), false);
  assert.equal(C.pick(restored, cards[1]), false);
  assert.ok(C.pick(restored, offer.cards[0]));
  assert.equal(C.pick(restored, offer.cards[0]), false);
  worker.perks = C.perks.map(perk => perk.id);
  for (const job of Object.keys(C.workTypes)) {
    const repeats = ['pace', 'ease', 'focus'].map(key => job + '.' + key);
    const last = { id: worker.id, job, level: 24, cards: repeats };
    state.offers = [last];
    assert.ok(C.redraw(state));
    assert.equal(new Set(last.cards).size, 3);
    assert.ok(last.cards.includes(job + '.rhythm'));
    assert.ok(last.cards.every(id => id.startsWith(job + '.')));
  }
});

test('each ability branch has one symmetric pairing derived only from owned perks', () => {
  const jobs = new Set();
  for (const perk of C.perks) {
    const c = { perks: [perk.id] };
    const link = C.perkLink(c, perk.id);
    if (!link || link.id !== perk.id) continue;
    assert.equal(link.active, false);
    assert.equal(C.perkValue(c, perk.id), link.base);
    assert.equal(C.perks.find(p => p.id === link.partner).job, perk.job);
    assert.equal(C.perkLink(c, link.partner).ready, true);
    c.perks.unshift(link.partner);
    assert.equal(C.perkLink(c, link.partner).active, true);
    assert.equal(C.perkValue(c, perk.id), link.enhanced);
    assert.ok(link.enhanced > link.base);
    assert.ok(!jobs.has(perk.job));
    jobs.add(perk.job);
  }
  assert.deepEqual(jobs, new Set(Object.keys(C.workTypes)));
  assert.ok(Math.abs(C.rankValue('pace', 1) - .05) < 1e-10);
  assert.equal(C.rankValue('rhythm', 2), .192);
});

test('an ability pairing changes an actual strike and marks its effect', () => {
  const state = C.create(711), pos = C.home - C.W;
  state.tiles[pos].type = 'tree';
  state.colonists[1].dead = state.colonists[2].dead = true;
  Object.assign(state.colonists[0], { pos:C.home, perks:['axeCrit'], task:{ job:'wood', pos, path:[], work:0 } });
  state.rng = 44;
  state.pause = false;
  const linked = structuredClone(state);
  linked.colonists[0].perks.push('doubleStrike');
  for (const s of [state, linked]) C.advance(s, C.emptyMeta());
  assert.equal(C.takeEffects(state).some(event => event.perk === 'axeCrit'), false);
  assert.ok(C.takeEffects(linked).some(event => event.perk === 'axeCrit' && event.linked && event.kind === 'crit'));
  assert.equal(state.tiles[pos].type, 'tree');
  assert.equal(linked.tiles[pos].type, 'stump');
});

test('skill offers have three distinct choices even with a saturated perk pool', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const known = C.perks.map(p => p.id);
  for (const person of s.colonists) {
    person.perks = [...known];
    for (const skill of Object.values(person.skills)) skill.xp = C.xpTarget(skill.level) - 1;
  }
  let offers = 0;
  let offersWithoutEpic = 0;
  play(s, meta, state => {
    if (!state.offers.length || state.offers[0].id === 3) return;
    offers++;
    const { id, job, cards } = state.offers[0];
    const person = state.colonists.find(c => c.id === id);
    assert.equal(C.pick(s, 'unknown'), false);
    assert.equal(new Set(cards).size, 3);
    assert.ok(cards.every(id => C.perks.find(p => p.id === id).job === job));
    assert.ok(cards.every(id => person.perks.includes(id)));
    if (!cards.some(id => C.perks.find(p => p.id === id).rarity === 'Эпическая')) offersWithoutEpic++;
  });
  assert.ok(offers > 0);
  assert.ok(offersWithoutEpic > 0);
});

test('perk offers roll different rarity mixes and order while keeping cards unique and skill-specific', () => {
  const state = C.create(711), person = state.colonists[0];
  const perks = new Map(C.perks.map(perk => [perk.id, perk]));
  const mixes = new Set();
  let withEpic = 0;
  for (let seed = 1; seed <= 120; seed++) {
    state.perkRng = { rng: Math.imul(seed, 0x9e3779b1) >>> 0 };
    const worldRng = state.rng;
    person.perks = [];
    person.skills.wood = { level: 2, xp: C.xpTarget(2) };
    state.offers = [{ id: person.id, job: 'wood', level: 2, cards: ['grain'] }];
    assert.ok(C.pick(state, 'grain'));
    const cards = state.offers[0].cards;
    assert.equal(cards.length, 3);
    assert.equal(new Set(cards).size, 3);
    assert.ok(cards.every(id => id !== 'grain' && perks.get(id).job === 'wood'));
    assert.ok(cards.some(id => !perks.get(id).repeatable));
    assert.equal(state.rng, worldRng);
    const rarities = cards.map(id => perks.get(id).rarity);
    assert.ok(rarities.filter(rarity => rarity === 'Эпическая').length <= 1);
    mixes.add(rarities.join('/'));
    if (rarities.includes('Эпическая')) withEpic++;
  }
  assert.ok(mixes.has('Обычная/Обычная/Обычная'));
  assert.ok(mixes.has('Редкая/Обычная/Обычная'));
  assert.ok(withEpic > 0 && withEpic < 60);
});

test('every trained branch can deal an unlearned signature and keeps the next roll after saving', () => {
  const state = C.create(711), person = state.colonists[0];
  const specs = new Map(C.perks.map(perk => [perk.id, perk]));
  for (const [job, work] of Object.entries(C.workTypes)) {
    if (work.skill === false) continue;
    const card = job + '.pace';
    person.perks = [];
    person.skills[job] = { level: 2, xp: C.xpTarget(2) };
    state.offers = [{ id: person.id, job, level: 2, cards: [card] }];
    const restored = JSON.parse(JSON.stringify(state));
    assert.ok(C.pick(state, card));
    assert.ok(C.pick(restored, card));
    const { cards } = state.offers[0];
    assert.deepEqual(state.offers, restored.offers);
    assert.ok(cards.some(id => specs.get(id).job === job && specs.get(id).specialization), job);
    assert.ok(cards.filter(id => !specs.get(id).repeatable).length >= 2, job);
  }
});

test('ordinary opening play has time to settle before the first skill offer', () => {
  assert.deepEqual([1, 2, 3, 4].map(C.xpTarget), [28, 54, 86, 124]);
  for (const seed of [0, 12, 42, 711, 712, 9934]) {
    const meta = Sim.emptyMeta(), state = Sim.create(seed, meta, { scenario: 'pioneers' });
    const map = Sim.forMap(state.mapVersion);
    assert.ok(map.setOrder(state, state.camp - map.W, 'bed'));
    assert.ok(map.setOrder(state, state.camp + map.W - 1, 'field'));
    state.pause = false;
    for (let tick = 0; tick < 2 * map.DAY; tick++) {
      assert.ok(map.advance(state, meta));
      assert.equal(state.offers.length, 0, 'seed ' + seed);
    }
  }
});

test('a pending perk allows time to advance and preserves further experience', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), person = state.colonists[0];
  person.skills.forage = { level: 2, xp: C.xpTarget(2) };
  state.offers.push({ id: person.id, job: 'forage', level: 2, cards: ['satchel', 'pack', 'trailfood'] });
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.equal(state.tick, 1);
  assert.equal(state.offers.length, 1);
  assert.ok(C.pick(state, 'pack'));
  assert.equal(person.skills.forage.level, 3);
  assert.equal(person.skills.forage.xp, 0);
  assert.equal(state.offers.length, 1);
  assert.equal(state.offers[0].level, 3);
});

test('old saves keep their skill level, pending cards and fractional progress on the slower curve', () => {
  for (const [version, previousTarget] of [[undefined, 10], [2, 30]]) {
    const state = C.create(711), person = state.colonists[0];
    state.skillCurve = version;
    person.skills.wood = { level: 2, xp: previousTarget * 1.5 };
    person.skills.mine = { level: 2, xp: previousTarget / 2 };
    person.perks.push('faultLine');
    const offer = { id: person.id, job: 'wood', level: 2, cards: ['grain', 'axeCrit', 'cleave'] };
    state.offers.push(offer);
    for (let reload = 0; reload < 2; reload++) {
      C.expandSave(state);
      assert.deepEqual(person.skills.wood, { level: 2, xp: C.xpTarget(2) * 1.5 });
      assert.deepEqual(person.skills.mine, { level: 2, xp: C.xpTarget(2) / 2 });
      assert.deepEqual(state.offers, [offer]);
      assert.deepEqual(person.perks, ['faultLine']);
    }
  }
});

test('a miner earns three mining perks even when construction and woodcutting are queued', () => {
  const state = C.create(711), meta = C.emptyMeta(), miner = state.colonists[0];
  state.colonists[1].dead = state.colonists[2].dead = true;
  miner.pos = C.home;
  const wall = C.home - C.W, rock = C.home + 1, tree = C.home + C.W;
  state.tiles[rock].type = 'ironVein';
  state.tiles[tree].type = 'tree';
  assert.ok(C.setOrder(state, wall, 'wall'));
  assert.ok(C.setOrder(state, rock, 'mineIron'));
  assert.ok(C.setOrder(state, tree, 'wood'));
  assert.ok(C.setWorkPriority(state, miner.id, 'mine', 1));
  assert.ok(C.setWorkPriority(state, miner.id, 'wood', 0));
  assert.ok(C.setWorkPriority(state, miner.id, 'build', 3));
  assert.equal(C.setWorkPriority(state, miner.id, 'inexistent', 1), false);
  miner.skills.mine.xp = C.xpTarget(1) - 1;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.equal(miner.task.job, 'mineIron');
  while (!state.offers.length && state.tick < 16) assert.ok(C.advance(state, meta));
  const offer = state.offers[0];
  assert.equal(offer.job, 'mine');
  assert.equal(offer.level, 2);
  assert.ok(offer.cards.every(id => C.perks.find(p => p.id === id).job === 'mine'));
  assert.deepEqual(miner.skills.build, { level: 1, xp: 0 });
  assert.deepEqual(miner.skills.wood, { level: 1, xp: 0 });
  assert.ok(C.pick(state, offer.cards[0]));
  const restored = JSON.parse(JSON.stringify(state));
  C.expandSave(restored);
  assert.equal(C.workPriority(restored.colonists[0], 'mine'), 1);
  assert.equal(C.workPriority(restored.colonists[0], 'wood'), 0);
  assert.equal(restored.tiles[tree].order, 'wood');
  assert.equal(restored.stock.ironOre, 0);
  assert.deepEqual(restored.piles, [{ pos: rock, key: 'ironOre', amount: 6 }]);
  until(restored, meta, current => current.stock.ironOre === 6, 12);
  assert.equal(restored.stock.ironOre, 6);
});

test('disabling hauling finishes the load in hand and sends no new carrier', () => {
  const state = C.create(711), worker = state.colonists[0], meta = C.emptyMeta();
  state.colonists[1].dead = state.colonists[2].dead = true;
  worker.pos = C.home + 1;
  worker.carry = { key: 'stone', amount: 5 };
  worker.task = { job: 'deliver', pos: C.home, path: [C.home] };
  state.piles.push({ pos: C.home + 1, key: 'stone', amount: 4 });
  assert.ok(C.setWorkPriority(state, worker.id, 'haul', 0));
  state.pause = false;
  until(state, meta, () => !worker.carry, 8);
  assert.equal(state.stock.stone, 5);
  assert.equal(worker.skills.haul.xp, 2);
  assert.ok(C.advance(state, meta));
  assert.equal(state.piles[0].amount, 4);
  assert.notEqual(worker.task?.job, 'haul');
});

test('older settlers keep past skill choices and get independent entries for new branches', () => {
  const state = C.create(711), person = state.colonists[0];
  delete person.skills.mine;
  delete person.skills.haul;
  person.skills.build = { level: 4, xp: 6 };
  person.perks.push('frugal', 'bright');
  state.offers.push({ id: person.id, job: 'wood', level: 2, cards: ['grain', 'vigor', 'heart'] });
  C.expandSave(state);
  assert.equal(C.workPriority(person, 'mine'), 2);
  assert.deepEqual(person.skills.mine, { level: 1, xp: 0 });
  assert.deepEqual(person.skills.haul, { level: 1, xp: 0 });
  assert.deepEqual(person.skills.build, { level: 4, xp: 6 });
  assert.ok(C.pick(state, 'heart'));
  assert.deepEqual(person.perks, ['frugal', 'bright', 'heart']);
});

test('axe perks produce distinct work events and resolve their impact exactly once', () => {
  const meta = C.emptyMeta();
  for (const [perk, kind, expectedWork] of [
    ['doubleStrike', 'doubleHit', 4], ['axeCrit', 'crit', null], ['cleave', 'fell', null], ['timberCache', 'bonus', null]
  ]) {
    const state = C.create(711), woodcutter = state.colonists[0];
    const pos = C.home - C.W;
    state.tiles[pos].type = 'tree';
    state.colonists[1].dead = state.colonists[2].dead = true;
    woodcutter.pos = C.home;
    woodcutter.perks.push(perk);
    woodcutter.task = { job: 'wood', pos, path: [], work: perk === 'timberCache' ? 4 : 0 };
    state.rng = 2000;
    state.pause = false;
    assert.ok(C.advance(state, meta));
    assert.ok(C.takeEffects(state).some(event => event.pos === pos && event.kind === kind));
    assert.deepEqual(C.takeEffects(state), []);
    if (expectedWork === null) {
      assert.equal(state.tiles[pos].type, 'stump');
      assert.equal(state.stock.wood, 18);
      assert.deepEqual(state.piles, [{ pos, key: 'wood', amount: perk === 'timberCache' ? 8 : 5 }]);
    } else {
      assert.equal(woodcutter.task.work, expectedWork);
      assert.equal(state.tiles[pos].type, 'tree');
      assert.equal(state.stock.wood, 18);
    }
  }
});

test('specialist perks change outputs without counting the same harvest twice', () => {
  function workplace(job, perks, tile) {
    const meta = C.emptyMeta(), state = C.create(711, meta), [worker, ...others] = state.colonists;
    const pos = C.home - C.W;
    state.animals = [];
    state.rng = 0;
    state.pause = false;
    others.forEach(person => { person.dead = true; });
    worker.pos = worker.from = C.home;
    worker.task = { job, pos, path: [], work: 20 };
    worker.perks = perks;
    Object.assign(state.tiles[pos], tile);
    return { state, worker, pos, tick: () => assert.ok(C.advance(state, meta)) };
  }

  const logging = workplace('wood', ['logStacker'], { type: 'tree', order: 'wood' });
  const yard = logging.pos + 1;
  assert.equal(C.queuePlacement(logging.state, [yard], 'stockpile'), 1);
  logging.tick();
  assert.deepEqual(C.stackAt(logging.state, yard), { pos: yard, key: 'wood', amount: 4 });
  assert.deepEqual(logging.state.piles, [{ pos: logging.pos, key: 'wood', amount: 1 }]);

  const farming = workplace('farm', ['frostHarvest', 'double', 'basket'], { type: 'field', ready: 0 });
  farming.state.weather = 'cold';
  farming.tick();
  assert.equal(farming.state.stock.food, 16 + 2 * 4 + 1);

  const copper = workplace('mineCopper', ['oreSifter'], { type: 'copperVein', order: 'mineCopper' });
  copper.tick();
  assert.deepEqual(copper.state.piles.map(({ key, amount }) => [key, amount]), [['copperOre', 6], ['stone', 2]]);

  const cook = workplace('butcher', ['cleanCuts'], { type: 'butcherTable' });
  cook.worker.carry = { key: 'carcass-goat', amount: 1 };
  cook.tick();
  assert.deepEqual(cook.state.piles.map(({ pos, key, amount }) => ({ pos, key, amount })),
    [{ pos: cook.pos, key: 'meat-goat', amount: 11 }]);

  const mason = workplace('cutStone', ['stoneReuse'], { type: 'stonecutter', cutNow: true });
  mason.state.stock.stone = 2;
  mason.tick();
  assert.equal(mason.state.stock.stone, 1);
  assert.equal(mason.state.stock.blocks, 3);

  const angler = workplace('fish', ['secondCast'], { type: 'fishing', ready: 0, order: 'fish' });
  angler.tick();
  assert.equal(angler.state.stock.food, 16 + 12);

  const coppice = workplace('wood', ['coppice', 'timberRelay'], { type: 'tree', order: 'wood', biome: 'birch' });
  const next = coppice.pos + 1;
  coppice.state.tiles[next] = { type: 'tree', order: 'wood', variant: 0 };
  coppice.tick();
  assert.equal(coppice.state.tiles[coppice.pos].regrow, coppice.state.tick + 45);
  assert.equal(coppice.worker.task?.pos, next);
  assert.equal(coppice.worker.task.work, 2);

  const block = workplace('mineRock', ['cutBlock'], { type: 'rock', order: 'mineRock' });
  block.tick();
  assert.deepEqual(block.state.piles.map(({ key, amount }) => [key, amount]), [['stone', 1], ['blocks', 2]]);

  const sample = workplace('mineIron', ['smeltingSamples'], { type: 'ironVein', order: 'mineIron' });
  sample.state.tiles[sample.pos - C.W].type = 'smelter';
  sample.tick();
  assert.deepEqual(sample.state.piles.map(({ key, amount }) => [key, amount]), [['ironOre', 4], ['iron', 1]]);

  const kiln = workplace('smelt', ['kilnCycle'], { type: 'smelter' });
  kiln.state.stock.copperOre = 4;
  for (const expected of [2, 5]) {
    kiln.worker.task = { job: 'smelt', pos: kiln.pos, path: [], work: 5, metal: 'copper' };
    kiln.tick();
    assert.equal(kiln.state.stock.copper, expected);
  }
  assert.equal(kiln.state.stock.copperOre, 0);

  const design = workplace('makeGear', ['studiedHands'], { type: 'gearBench' });
  design.state.stock.stone = 2;
  assert.ok(C.setEquipmentOrder(design.state, design.worker.id, 'buckler'));
  design.worker.task.gear = 'buckler';
  assert.ok(C.setResearch(design.state, 'preservation'));
  design.state.research.progress.preservation = 21;
  design.tick();
  assert.ok(C.researchStatus(design.state, 'preservation').completed);
  assert.equal(design.state.research.active, null);
  assert.equal(design.state.piles.find(item => item.key === 'gear-buckler').amount, 1);

  const smoke = workplace('butcher', ['smokeKnife'], { type: 'butcherTable' });
  smoke.state.tiles[smoke.pos - C.W].type = 'dryingRack';
  smoke.worker.carry = { key: 'carcass-goat', amount: 1 };
  smoke.tick();
  assert.deepEqual(smoke.state.piles.map(({ key, amount }) => [key, amount]), [['meat-goat', 7], ['jerky', 2]]);

  const berries = workplace('forage', ['berryCircuit'], { type: 'grass', variant: 5, order: 'forage' });
  berries.tick();
  assert.equal(berries.state.tiles[berries.pos].bareUntil, berries.state.tick + 130 - C.DAY);
});

test('a courier feeds one hungry neighbor out of the physical delivery and stores the remainder', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [carrier, diner, other] = state.colonists;
  const storage = C.home - C.W;
  other.dead = true;
  state.tiles[storage] = { type: 'grass', variant: 0 };
  state.tiles[storage + 1] = { type: 'grass', variant: 0 };
  assert.equal(C.queuePlacement(state, [storage], 'stockpile'), 1);
  assert.ok(C.setDraft(state, diner.id, true));
  Object.assign(diner, { pos: storage + 1, from: storage + 1, hunger: 54 });
  Object.assign(carrier, { pos: storage, from: storage, perks: ['supplyShare'], carry: { key: 'grain', amount: 3 },
    task: { job: 'deliver', pos: storage, path: [] } });
  Object.assign(state, { piles: [], stacks: [], animals: [], pause: false });
  state.stock.food = 0;

  assert.ok(C.advance(state, meta));
  assert.equal(diner.hunger, 32);
  assert.equal(state.stock.food, 2);
  assert.deepEqual(C.stackAt(state, storage), { pos: storage, key: 'grain', amount: 2 });
  assert.equal(carrier.carry, undefined);
});

test('a camp cook feeds a crowd from one ingredient and a risky expedition advertises its extra loot', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [cook, ...others] = state.colonists;
  const kitchen = C.home - C.W;
  state.tiles[kitchen] = { type: 'kitchen', variant: 0 };
  Object.assign(cook, { pos: C.home, from: C.home, perks: ['stewLine'], task: { job: 'cook', pos: kitchen, path: [], work: 3 } });
  for (const [index, person] of others.entries()) {
    Object.assign(person, { pos: kitchen + index + 1, from: kitchen + index + 1, hunger: 30 });
    assert.ok(C.setDraft(state, person.id, true));
  }
  Object.assign(state, { animals: [], pause: false });
  assert.ok(C.advance(state, meta));
  assert.equal(C.mealCount(state), 2);
  assert.equal(state.stock.food, 15);

  const [safe, risky] = T.routes.landing.choices;
  cook.perks = ['riskRunner', 'trailfood'];
  assert.deepEqual(T.spoils(safe, cook), { wood: 9, food: 8 });
  assert.deepEqual(T.spoils(risky, cook), { wood: 17, meds: 2, food: 7 });
});

test('first aid relieves symptoms once before the treatment consumes medicine', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [worker, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  worker.pos = worker.from = C.home;
  worker.hp = 35;
  worker.sick = 30;
  worker.perks.push('firstAid');
  worker.task = { job: 'heal', patient: worker.id, pos: worker.pos, path: [], work: 0 };
  state.animals = [];
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.equal(worker.sick, 14);
  assert.equal(state.stock.meds, 2);
  assert.ok(C.takeEffects(state).some(effect => effect.label === 'Первая помощь!'));
  assert.ok(C.advance(state, meta));
  assert.equal(worker.sick, 13);
  assert.equal(C.takeEffects(state).filter(effect => effect.label === 'Первая помощь!').length, 0);
});

test('backhaul respects work priorities and keeps differently typed supplies separate', () => {
  for (const enabled of [true, false]) {
    const meta = C.emptyMeta(), s = C.create(711, meta), [carrier, ...others] = s.colonists;
    others.forEach(person => { person.dead = true; });
    const destination = C.home - C.W, source = destination - C.W;
    assert.equal(C.queuePlacement(s, [destination, destination + 1], 'stockpile'), 2);
    s.animals = [];
    s.rng = 0;
    s.pause = false;
    s.piles = [{ pos: source, key: 'stone', amount: 2 }];
    carrier.pos = carrier.from = destination;
    carrier.perks.push('backhaul');
    carrier.carry = { key: 'wood', amount: 1 };
    carrier.task = { job: 'deliver', pos: destination, path: [] };
    if (!enabled) assert.ok(C.setWorkPriority(s, carrier.id, 'haul', 0));
    assert.ok(C.advance(s, meta));
    assert.deepEqual(C.stackAt(s, destination), { pos: destination, key: 'wood', amount: 1 });
    assert.equal(s.piles.length, enabled ? 0 : 1);
    if (enabled) {
      assert.deepEqual(carrier.carry, { key: 'stone', amount: 2 });
      until(s, meta, () => C.stackAt(s, destination + 1)?.key === 'stone', 5);
      assert.deepEqual(C.stackAt(s, destination + 1), { pos: destination + 1, key: 'stone', amount: 2 });
    } else assert.equal(carrier.carry, undefined);
  }
});

test('joinery advances a nearby blueprint without paying for it or completing it', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta), [builder, ...others] = s.colonists;
  others.forEach(person => { person.dead = true; });
  const pos = C.home - C.W, next = pos + 1;
  assert.equal(C.queuePlacement(s, [pos, next], 'wall'), 2);
  s.rng = 0;
  s.animals = [];
  s.pause = false;
  builder.pos = builder.from = C.home;
  builder.perks.push('joinery');
  builder.task = { job: 'build', project: 'wall', pos, path: [], work: 3 };
  assert.ok(C.advance(s, meta));
  assert.equal(s.tiles[pos].type, 'wall');
  assert.equal(s.tiles[next].order, 'wall');
  assert.equal(s.tiles[next].buildWork, 1);
  assert.equal(s.tiles[next].delivered, undefined);
  assert.equal(s.stock.wood, 16);
});

test('scaffolds combine with joinery while the next site still needs its materials', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [builder, ...others] = state.colonists;
  for (const other of others) other.dead = true;
  const pos = C.home - C.W, next = pos + 1;
  assert.equal(C.queuePlacement(state, [pos, next], 'wall'), 2);
  Object.assign(state, { rng: 0, animals: [], pause: false });
  Object.assign(builder, { pos: C.home, from: C.home, perks: ['scaffold', 'joinery'],
    task: { job: 'build', project: 'wall', pos, path: [], work: 3 } });
  assert.ok(C.advance(state, meta));
  assert.equal(state.tiles[pos].type, 'wall');
  assert.equal(state.tiles[next].order, 'wall');
  assert.equal(state.tiles[next].buildWork, C.builds.wall.time / 2 + 1);
  assert.equal(state.tiles[next].delivered, undefined);
  assert.equal(state.stock.wood, 16);
});

test('a felled tree drops logs with or without a stockpile and the same logs are hauled after reload', () => {
  for (const marked of [false, true]) {
    const meta = Sim.emptyMeta(), state = Sim.create(42, meta, { scenario: 'pioneers' });
    const map = Sim.forMap(state.mapVersion), camp = state.camp, pos = camp - map.W, yard = camp + map.W - 1;
    const [worker, ...other] = state.colonists;
    for (const person of other) person.dead = true;
    state.tiles[pos].type = 'tree';
    worker.pos = worker.from = camp;
    if (marked) assert.equal(map.queuePlacement(state, [yard], 'stockpile'), 1);
    map.setOrder(state, pos, 'wood');
    worker.task = { job: 'wood', pos, path: [], work: 20 };
    state.pause = false;
    const wood = state.stock.wood;
    assert.ok(map.advance(state, meta));
    assert.equal(state.tiles[pos].type, 'stump');
    assert.equal(state.stock.wood, wood);
    assert.deepEqual(state.piles, [{ pos, key: 'wood', amount: 5 }]);
    const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
    map.expandSave(restored);
    until(restored, meta, live => live.stock.wood === wood + 5, 16);
    if (marked) assert.deepEqual(map.stackAt(restored, yard), { pos: yard, key: 'wood', amount: 5 });
    else {
      const woodStacks = restored.stacks.filter(stack => stack.key === 'wood');
      assert.equal(woodStacks.reduce((total, stack) => total + stack.amount, 0), wood + 5);
      assert.ok(woodStacks.every(stack => map.distance(stack.pos, camp) <= 3));
    }
    assert.deepEqual(restored.piles, []);
  }
});

test('a wall drag schedules uprooting and replaces harvesting without skipping bushes', () => {
  const map = Sim.forMap(3), meta = Sim.emptyMeta();
  const state = Sim.create(711, meta, { scenario: 'pioneers', colonyCount: 1 });
  const start = state.camp - 2 * map.W - 1;
  const cells = Array.from({ length: 5 }, (_, i) => start + i);
  const [tree, bush, ripe, logged, herbs] = cells;
  for (const pos of cells) {
    state.tiles[pos] = { type: 'grass', variant: 5 };
    state.tiles[pos + map.W] = { type: 'grass', variant: 0 };
  }
  state.tiles[tree].type = state.tiles[logged].type = 'tree';
  state.tiles[bush].bareUntil = 500;
  state.tiles[herbs].type = 'wildHerbs';
  assert.ok(map.setOrder(state, logged, 'wood'));
  assert.ok(map.setOrder(state, ripe, 'forage'));
  assert.ok(map.setOrder(state, herbs, 'gather'));
  state.colonists[0].task = { job: 'forage', pos: ripe, path: [], work: 3 };
  assert.deepEqual(map.placementCells(state, cells, 'wall'), cells);
  assert.equal(Sim.colonyCommand(state, -1, { kind: 'place', cells, type: 'wall' }), 5);
  assert.equal(state.colonists[0].task, null);
  assert.deepEqual(cells.map(p => state.tiles[p].order), ['wood', 'clearPlants', 'clearPlants', 'wood', 'clearPlants']);
  assert.ok(cells.every(p => map.blueprint(state.tiles[p]) === 'wall'));
  assert.equal(map.constructionQueue(state).filter(plan => plan.clearing && plan.type === 'wall').length, 5);
  assert.ok(map.setOrder(state, bush, 'door'));
  const saved = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  assert.equal(map.blueprint(saved.tiles[bush]), 'door');
  for (const c of saved.colonists) map.setWorkPriority(saved, c.id, 'haul', 0);
  saved.pause = false;
  until(saved, meta, live => cells.every(pos => !live.tiles[pos].order), 75);
  assert.deepEqual(cells.map(pos => saved.tiles[pos].type), ['wall', 'door', 'wall', 'wall', 'wall']);
  assert.ok(cells.every(pos => saved.tiles[pos].regrow === undefined && saved.tiles[pos].afterCut === undefined));
  assert.deepEqual(saved.piles.filter(item => item.key === 'berries').map(item => [item.pos, item.amount]), [[ripe, 3]]);
});

test('a blueprint inside dense woods clears only its footprint and leaves no stump', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const center = C.home - 3 * C.W, ring = [];
  state.stock.wood = 60;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const pos = center + dy * C.W + dx;
    state.tiles[pos] = { type: 'tree', variant: 5 };
    if (pos !== center) ring.push(pos);
  }
  assert.ok(C.setOrder(state, center, 'wall'));
  state.pause = false;
  until(state, meta, live => live.tiles[center].type === 'wall', 40);
  assert.ok(ring.every(pos => state.tiles[pos].type === 'tree'));
  assert.ok(C.setOrder(state, center, 'dismantle'));
  until(state, meta, live => !live.tiles[center].order, 25);
  assert.equal(state.tiles[center].type, 'grass');
  assert.equal(state.tiles[center].regrow, undefined);
  assert.equal(C.berryBush(state.tiles[center]), false);
});

test('cancelling a rotated blueprint releases every plant and preserves uncut bushes', () => {
  const state = C.create(711), anchor = C.home - 3 * C.W;
  const cells = C.buildingFootprint(anchor, 'kitchen', 1);
  const [tree, bush, stump] = cells;
  state.tiles[tree] = { type: 'tree', variant: 0 };
  state.tiles[bush] = { type: 'grass', variant: 5 };
  state.tiles[stump] = { type: 'stump', variant: 1, regrow: 90 };
  const initial = cells.map(pos => ({ ...state.tiles[pos] }));
  assert.ok(C.setOrder(state, bush, 'forage'));
  assert.ok(C.setOrder(state, tree, 'kitchen', 1));
  assert.deepEqual(cells.map(pos => state.tiles[pos].order), ['wood', 'clearPlants', 'clearPlants']);
  assert.equal(C.buildingAnchor(state, bush), tree);
  assert.ok(C.setOrder(state, bush, null));
  assert.deepEqual(cells.map(pos => state.tiles[pos]), initial);
});

test('clearing an area removes wild plants and leaves the ground available for building', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const [worker, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  worker.pos = worker.from = C.home;
  assert.ok(C.setWorkPriority(state, worker.id, 'haul', 0));
  state.stock.wood = 50;
  const tree = C.home - 2 * C.W, bush = tree + 1, herbs = tree + 2, reeds = tree + 3, water = tree + 4, crops = tree + 5;
  const stump = tree - 1;
  state.tiles[stump] = { type: 'stump', variant: 0, regrow: 10 };
  for (const [pos, type] of [[tree, 'tree'], [bush, 'grass'], [herbs, 'wildHerbs'], [reeds, 'reeds'], [water, 'water'], [crops, 'field']]) {
    state.tiles[pos] = { type, variant: 5 };
    state.tiles[pos + C.W].type = 'grass';
  }
  assert.equal(C.queuePlacement(state, [tree, bush, herbs, reeds, water, crops, bush, stump], 'clearArea'), 5);
  assert.deepEqual([tree, bush, herbs, reeds].map(pos => state.tiles[pos].order), ['wood', 'clearPlants', 'clearPlants', 'clearPlants']);
  state.pause = false;
  until(state, meta, live => [tree, bush, herbs, reeds, stump].every(pos => !live.tiles[pos].order), 40);
  assert.equal(state.tiles[tree].type, 'grass');
  assert.equal(state.tiles[tree].regrow, undefined);
  assert.equal(state.tiles[stump].type, 'grass');
  assert.equal(state.tiles[stump].regrow, undefined);
  assert.ok([bush, herbs, reeds].every(pos => state.tiles[pos].type === 'grass' && !C.berryBush(state.tiles[pos])));
  assert.equal(state.tiles[water].type, 'water');
  assert.equal(state.tiles[crops].type, 'field');
  assert.deepEqual(state.piles.map(({ pos, key, amount }) => [pos, key, amount]).sort((a, b) => a[0] - b[0]),
    [[tree, 'wood', 5], [bush, 'berries', 3], [herbs, 'meds', 2]]);
  assert.equal(C.queuePlacement(state, [tree, bush, herbs, reeds], 'wall'), 4);
});

test('floor and field plans keep track of clearance and respect manual chopping', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { scenario: 'pioneers' });
  const bush = C.home - C.W, tree = bush + 1;
  s.tiles[bush] = { type: 'grass', variant: 5 };
  s.tiles[tree] = { type: 'tree', variant: 0 };
  assert.ok(C.setOrder(s, tree, 'wood'));
  assert.equal(C.queuePlacement(s, [bush, tree], 'floor'), 2);
  assert.equal(s.tiles[bush].order, 'clearPlants');
  assert.ok(C.cancelLayerOrder(s, bush, 'floor'));
  assert.ok(C.cancelLayerOrder(s, tree, 'floor'));
  assert.ok(C.berryBush(s.tiles[bush]));
  assert.equal(s.tiles[bush].order, undefined);
  assert.equal(s.tiles[tree].order, 'wood');
  assert.ok(C.setOrder(s, bush, 'field'));
  assert.equal(C.settlementReport(s).fields, 1);
  assert.ok(C.setOrder(s, tree, 'floor'));
  s.pause = false;
  until(s, meta, live => live.tiles[bush].type === 'field' && live.tiles[tree].floor, 50);
  assert.equal(s.tiles[tree].type, 'grass');
  assert.equal(s.tiles[tree].regrow, undefined);
  assert.equal(C.settlementReport(s).fields, 1);
});

test('construction clears the stone and ore under a multi-cell foundation', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const pos = C.home - 2 * C.W;
  for (const [offset, type] of ['rock', 'boulder', 'ironVein'].entries()) {
    state.tiles[pos + offset] = { type, variant: 5 };
    state.tiles[pos + offset + C.W] = { type: 'grass', variant: 0 };
  }
  assert.ok(C.setOrder(state, pos, 'kitchen', 0));
  assert.deepEqual([0, 1, 2].map(n => state.tiles[pos + n].order), ['mineRock', 'mine', 'mineIron']);
  assert.equal(C.blueprint(state.tiles[pos]), 'kitchen');
  state.pause = false;
  until(state, meta, s => s.tiles[pos].type === 'kitchen', 70);
  for (const key of ['stone', 'ironOre']) {
    assert.ok(state.stock[key] + state.piles.filter(item => item.key === key).reduce((sum, item) => sum + item.amount, 0) > 0);
  }
});

test('platforms extend from the bank, support buildings and restore water when removed', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const bank = C.home - C.W, near = bank - C.W, middle = near - C.W, far = middle - C.W;
  for (let dy = -3; dy <= 0; dy++) for (let dx = -1; dx <= 1; dx++) {
    state.tiles[bank + dy * C.W + dx] = { type: dy ? 'water' : 'grass', variant: 0 };
  }
  assert.equal(C.queuePlacement(state, [middle], 'platform'), 0);
  assert.equal(C.queuePlacement(state, [far, middle, near], 'platform'), 3);
  assert.ok(!C.canPlace(state, middle, 'bench'));
  state.pause = false;
  until(state, meta, s => s.tiles[far].type === 'platform', 60);
  assert.ok([near, middle, far].every(pos => C.standable(state.tiles[pos], state.tiles)));
  assert.ok(C.setOrder(state, middle, 'bed', 0));
  until(state, meta, s => s.tiles[middle].type === 'bed', 45);
  const loaded = C.unpackState(JSON.parse(JSON.stringify(C.packState(state))));
  assert.ok(C.setOrder(loaded, near, 'dismantle'));
  until(loaded, meta, s => s.tiles[middle].type === 'platform', 35);
  assert.ok(C.setOrder(loaded, far, 'dismantle'));
  until(loaded, meta, s => s.tiles[far].type === 'water', 35);
  assert.equal(loaded.tiles[far].platformWater, undefined);
  assert.ok(!C.passable(loaded.tiles[far]));
});

test('berry orders gather ripe bushes into food storage and leave the plants to regrow', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const [worker, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  worker.pos = worker.from = C.home;
  for (const job of Object.keys(C.workTypes)) if (job !== 'forage') C.setWorkPriority(state, worker.id, job, 0);
  const bush = C.home - C.W, bare = bush + 1, storage = C.home - 1;
  state.tiles[bush] = { type: 'grass', variant: 5 };
  state.tiles[bare] = { type: 'grass', variant: 5, bareUntil: 120 };
  state.stock.food = 45;
  assert.equal(C.queuePlacement(state, [bush, bare, C.home], 'berryArea'), 1);
  assert.equal(state.tiles[bush].order, 'forage');
  assert.equal(state.tiles[bare].order, undefined);
  assert.ok(C.setOrder(state, bush, null));
  assert.ok(C.setOrder(state, bush, 'forage'));
  state.pause = false;
  until(state, meta, s => s.piles.some(pile => pile.key === 'berries'), 9);
  assert.ok(C.berryBush(state.tiles[bush]));
  assert.equal(C.berriesReady(state, state.tiles[bush]), false);
  assert.equal(state.tiles[bush].order, undefined);
  assert.equal(state.stock.food, 45);
  assert.deepEqual(state.piles.find(pile => pile.key === 'berries'), { pos: bush, key: 'berries', amount: 3 });
  assert.equal(C.queuePlacement(state, [storage], 'stockpile'), 1);
  assert.ok(C.setStockpileRules(state, storage, 'food', false));
  assert.ok(C.setWorkPriority(state, worker.id, 'haul', 1));
  until(state, meta, s => C.berryStock(s) === 3, 9);
  assert.equal(state.stock.food, 48);
  const restored = JSON.parse(JSON.stringify(state));
  restored.tick = restored.tiles[bush].bareUntil;
  assert.ok(C.berriesReady(restored, restored.tiles[bush]));
  restored.weather = 'cold';
  assert.equal(C.berriesReady(restored, restored.tiles[bush]), false);
});

test('crops mature at weather-dependent rates and are resown after harvest', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const [, farmer] = state.colonists, field = C.home - C.W;
  for (const person of state.colonists) if (person !== farmer) person.dead = true;
  farmer.pos = farmer.from = C.home;
  for (const job of Object.keys(C.workTypes)) if (job !== 'farm') C.setWorkPriority(state, farmer.id, job, 0);
  state.tiles[field].biome = 'meadow';
  assert.ok(C.setOrder(state, field, 'field'));
  state.pause = false;
  until(state, meta, s => s.tiles[field].type === 'field', 10);
  assert.deepEqual(C.cropStatus(state, state.tiles[field]), { stage: 'seeded', progress: 0, remaining: 21, soil: 'rich', watered: false });
  const rate = {};
  for (const weather of ['clear', 'rain', 'cold']) {
    const branch = JSON.parse(JSON.stringify(state));
    branch.weather = weather;
    for (let i = 0; i < 12; i++) assert.ok(C.advance(branch, meta));
    rate[weather] = C.cropStatus(branch, branch.tiles[field]);
  }
  assert.equal(rate.rain.stage, 'green');
  assert.equal(rate.clear.stage, 'sprout');
  assert.ok(rate.cold.progress < rate.clear.progress);
  until(state, meta, s => C.cropStage(s, s.tiles[field]) === 'ripe', 25);
  until(state, meta, s => C.cropStage(s, s.tiles[field]) === 'fallow', 10);
  until(state, meta, s => C.cropStage(s, s.tiles[field]) === 'seeded', 10);
  assert.equal(C.cropStatus(state, state.tiles[field]).remaining, 27);
});

test('chop orders mark reachable trees and work inward from the edge of a grove', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const edge = C.home - C.W, interior = edge - C.W, bush = edge + 1, herbs = bush + 1;
  for (const pos of [edge, interior, interior - C.W, interior - 1, interior + 1]) {
    state.tiles[pos] = { type: 'tree', variant: 0 };
  }
  state.tiles[bush] = { type: 'grass', variant: 5 };
  state.tiles[herbs] = { type: 'wildHerbs', variant: 0 };
  for (const person of state.colonists.slice(1)) person.dead = true;
  const worker = state.colonists[0];
  worker.pos = worker.from = C.home;
  assert.ok(C.setWorkPriority(state, worker.id, 'haul', 0));
  state.stock.wood = 50;

  assert.deepEqual(C.placementCells(state, [interior], 'chopArea'), []);
  assert.equal(C.queuePlacement(state, [interior, edge, edge, bush, herbs], 'chopArea'), 2);
  assert.equal(C.queuePlacement(state, [interior, edge], 'chopArea'), 0);
  assert.equal(state.tiles[bush].order, undefined);
  assert.equal(state.tiles[herbs].order, undefined);
  state.pause = false;
  until(state, meta, s => s.tiles[interior].type === 'stump', 32);
  assert.equal(state.tiles[edge].type, 'stump');
  assert.deepEqual(state.piles.filter(pile => pile.key === 'wood').map(pile => pile.pos), [edge, interior]);
});

test('a tree can be marked and felled by a worker standing in an isolated adjacent clearing', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), worker = state.colonists[0];
  const tree = C.home + 10 + 3 * C.W;
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
    state.tiles[tree + x + y * C.W] = { type: Math.max(Math.abs(x), Math.abs(y)) === 2 ||
      Math.abs(x) + Math.abs(y) === 1 ? 'wall' : 'grass', variant: 0 };
  }
  state.tiles[tree].type = 'tree';
  worker.pos = worker.from = tree + C.W + 1;
  for (const other of state.colonists.slice(1)) other.dead = true;
  assert.equal(C.queuePlacement(state, [tree], 'chopArea'), 1);
  state.pause = false;
  until(state, meta, s => s.tiles[tree].type === 'stump', 24);
  assert.equal(worker.pos, tree + C.W + 1);
});

test('a fourth bed fits a plank floor across a stockpile and preserves its supplies', () => {
  const map = Sim.forMap(3), meta = Sim.emptyMeta();
  const s = Sim.create(711, meta, { scenario: 'pioneers', colonyCount: 1 }), camp = s.camp, W = map.W;
  const bed = camp + 2, foot = bed + W, adjacent = bed + 1;
  for (let y = -4; y <= 2; y++) for (let x = -4; x <= 4; x++) {
    const wall = Math.abs(x) === 4 || y === -4 || y === 2;
    s.tiles[camp + y * W + x] = wall ? { type: x === -4 && y === -2 ? 'door' : 'wall' } :
      { type: 'grass', variant: 0, floor: true, floorKind: 'floor' };
  }
  for (let i = 1; i <= 3; i++) {
    s.tiles[bed - i].type = 'bed';
    Object.assign(s.tiles[foot - i], { type: 'furniturePart', partOf: bed - i });
  }
  s.tiles[foot + 1].type = 'stove';
  s.animals = []; s.stacks = []; s.stock.wood = 55;
  for (const c of s.colonists) map.setWorkPriority(s, c.id, 'haul', 0);
  assert.ok(map.canPlace(s, bed, 'bed'));
  s.tiles[foot].colony = 0;
  assert.equal(map.canPlace(s, bed, 'bed'), false);
  delete s.tiles[foot].colony;
  assert.equal(map.queuePlacement(s, [bed, foot, adjacent], 'stockpile'), 3);
  s.stacks.push({ pos: foot, key: 'meds', amount: 2 });
  s.stock.meds = 2;
  assert.equal(map.setOrder(s, bed - 1, 'bed'), false);
  assert.deepEqual(map.placementCells(s, [bed], 'bed'), [bed]);
  assert.ok(map.setOrder(s, bed, 'bed'));
  assert.deepEqual(map.stockpileCells(s, adjacent), [adjacent]);
  assert.ok([bed, foot].every(p => map.zoneAt(s, p) === null));
  assert.equal(s.piles.find(item => item.key === 'meds').amount, 2);
  assert.ok(map.setOrder(s, foot, null));
  assert.ok([bed, foot, adjacent].every(p => s.tiles[p].stockpile));
  assert.equal(s.stacks[0].amount, 2);
  assert.ok(map.setOrder(s, bed, 'bed'));
  s.pause = false;
  until(s, meta, live => live.tiles[bed].type === 'bed', 55);
  assert.deepEqual(map.buildingCells(s, bed), [bed, foot]);
  assert.ok([bed, foot].every(p => s.tiles[p].floor && !s.tiles[p].stockpile));
  assert.equal(s.tiles[adjacent].stockpile, true);
  assert.equal(s.stock.meds + s.piles.filter(item => item.key === 'meds').reduce((n, item) => n + item.amount, 0), 2);
});

test('visible visitors use their live map actors and respect current sight', () => {
  const s = C.create(711, C.emptyMeta(), { colonyCount: 2 });
  const neighbor = s.valley.groups[0], [resident, traveler, fighter] = neighbor.members;
  const here = C.home + 2, far = C.home + 24;
  resident.pos = here; traveler.pos = far; fighter.pos = far;
  const raider = { kind: 'raider', id: 501, pos: here + 1, from: here, threat: true, settler: fighter.id };
  s.animals = [raider];
  s.visionEnabled = true;
  const seen = C.visibleVisitors(s);
  assert.deepEqual(seen.map(entry => entry.person.id), [resident.id, fighter.id]);
  assert.equal(seen[1].raider, raider);
  assert.equal(seen[1].pos, here + 1);
  assert.equal(seen[0].group, neighbor);
  resident.pos = far;
  assert.ok(!C.visibleVisitors(s).some(entry => entry.person === resident));
  s.visionEnabled = false;
  assert.ok(C.visibleVisitors(s).some(entry => entry.person === traveler));
});

test('reinstalling a rotated bed survives reload and keeps its assigned owner and both floors', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), worker = state.colonists[0];
  const from = C.home + 2, to = C.home + 5 + C.W;
  for (let x = 0; x <= 6; x++) for (let y = -1; y <= 3; y++) {
    state.tiles[C.home + x + y * C.W] = { type: 'grass', variant: 0 };
  }
  for (const other of state.colonists.slice(1)) other.dead = true;
  worker.job = 'build';
  C.setWorkPriority(state, worker.id, 'build', 1);
  Object.assign(state.tiles[from], { type: 'bed', floor: true, bedOwner: worker.id, builtCost: 4 });
  Object.assign(state.tiles[from + C.W], { type: 'furniturePart', partOf: from });
  state.tiles[to].floor = true;
  assert.equal(C.queuePlacement(state, [to, to - 1], 'stockpile'), 2);
  assert.ok(C.queueReinstall(state, from, to, 1));
  assert.equal(C.stockpileDirectory(state).length, 0);
  assert.ok(!C.setOrder(state, to, 'wall'));
  const loaded = JSON.parse(JSON.stringify(state));
  C.expandSave(loaded);
  loaded.pause = false;
  until(loaded, meta, s => s.tiles[to].type === 'bed', 40);
  assert.equal(loaded.tiles[to].bedOwner, worker.id);
  assert.equal(loaded.tiles[to - 1].partOf, to);
  assert.ok(!loaded.tiles[to].stockpile && !loaded.tiles[to - 1].stockpile);
  assert.ok(loaded.tiles[to].floor && loaded.tiles[from].floor);
  assert.equal(loaded.tiles[from].type, 'grass');
});

test('a rotated workstation removes only its footprint from two stockpiles and can be cancelled after reload', () => {
  const state = C.create(711), anchor = C.home - 2 * C.W, end = anchor + 2 * C.W;
  const cells = [anchor, anchor + C.W, end], neighbor = anchor - 1;
  for (const pos of [...cells, neighbor]) state.tiles[pos] = { type: 'grass', variant: 0, floor: true };
  assert.equal(C.queuePlacement(state, [neighbor, ...cells.slice(0, 2)], 'stockpile'), 3);
  assert.ok(C.setOrder(state, end, 'stockpile'));
  assert.ok(C.renameStockpile(state, end, 'Лекарства'));
  assert.ok(C.setStockpileRules(state, end, 'meds', 'reserve'));
  const [left, right] = [C.zoneAt(state, neighbor), C.zoneAt(state, end)];
  const worker = state.colonists[0];
  worker.carry = { key: 'meds', amount: 1 };
  worker.task = { job: 'deliver', pos: end, amount: 1, path: [end] };
  state.tiles[end].colony = 4;
  assert.equal(C.setOrder(state, anchor, 'butcherTable', 1), false);
  delete state.tiles[end].colony;
  assert.deepEqual(C.zoneAt(state, end), right);
  assert.deepEqual(C.zoneAt(state, anchor), left);
  assert.ok(C.setOrder(state, anchor, 'butcherTable', 1));
  assert.ok(cells.every(pos => !state.tiles[pos].stockpile && C.zoneAt(state, pos) === null));
  assert.deepEqual(C.stockpileCells(state, neighbor), [neighbor]);
  assert.equal(C.stockpileDirectory(state).length, 1);
  assert.equal(worker.task, null);
  assert.equal(worker.carry.amount, 1);
  assert.ok(C.setStockpileRules(state, neighbor, 'food', true));
  const saved = JSON.parse(JSON.stringify(state));
  C.expandSave(saved);
  assert.ok(C.setOrder(saved, end, null));
  assert.deepEqual(C.zoneAt(saved, end), right);
  assert.equal(saved.stockpileNames[right.id], 'Лекарства');
  assert.equal(saved.tiles[end].stockpilePriority, 'reserve');
  assert.equal(saved.tiles[end].stockpileFilter, 'meds');
  for (const pos of cells.slice(0, 2)) {
    assert.deepEqual(C.zoneAt(saved, pos), left);
    assert.equal(saved.tiles[pos].stockpileFilter, 'food');
    assert.equal(saved.tiles[pos].stockpilePriority, true);
  }
});

test('old saved blueprints release their stockpile cells once without duplicating carried goods on cancellation', () => {
  const state = C.create(711), anchor = C.home - C.W, part = anchor + C.W, other = anchor + 1;
  for (const pos of [anchor, part, other]) state.tiles[pos] = { type: 'grass', variant: 0 };
  assert.equal(C.queuePlacement(state, [anchor, part, other], 'stockpile'), 3);
  const zone = C.zoneAt(state, anchor);
  state.tiles[anchor].order = 'bed';
  state.tiles[part].partOf = anchor;
  state.tiles[other].order = 'roof';
  state.stacks = [{ pos: part, key: 'wood', amount: 8 }];
  state.stock.wood = 8;
  const saved = JSON.parse(JSON.stringify(state));
  C.expandSave(saved);
  C.expandSave(saved);
  assert.deepEqual(C.zoneCells(saved, zone), [other]);
  assert.equal(saved.stock.wood, 0);
  assert.equal(saved.piles.filter(item => item.key === 'wood').length, 1);
  const goods = saved.piles.find(item => item.key === 'wood');
  assert.equal(goods.amount, 8);
  goods.amount -= 3;
  saved.colonists[0].carry = { key: 'wood', amount: 3 };
  assert.ok(C.setOrder(saved, part, null));
  assert.equal(saved.stock.wood, 5);
  assert.equal(C.stackAt(saved, part).amount, 5);
  assert.equal(saved.colonists[0].carry.amount, 3);
  assert.equal(C.zoneCells(saved, zone).length, 3);
});

test('walls and relocating furniture displace storage, but floor and roof plans leave it in place', () => {
  const state = C.create(711), root = C.home - C.W, source = root - 3;
  const cells = [root, root + 1, root + 2, root + 3];
  for (const pos of cells) state.tiles[pos] = { type: 'grass', variant: 0 };
  state.tiles[source] = { type: 'table' };
  state.tiles[source + C.W] = { type: 'furniturePart', partOf: source };
  assert.equal(C.queuePlacement(state, cells, 'stockpile'), 4);
  assert.ok(C.setOrder(state, root, 'floor'));
  assert.ok(C.setOrder(state, root + 1, 'roof'));
  assert.equal(C.stockpileCells(state, root).length, 4);
  assert.equal(C.queuePlacement(state, cells.slice(0, 2), 'wall'), 2);
  assert.deepEqual(C.stockpileCells(state, root + 2), cells.slice(2));
  assert.deepEqual(C.layerOrders(state, root), ['floor']);
  assert.deepEqual(C.layerOrders(state, root + 1), ['roof']);
  assert.ok(C.queueReinstall(state, source, root + 3, 1));
  assert.equal(C.stockpileDirectory(state).length, 0);
  assert.ok(C.setOrder(state, root + 2, null));
  assert.deepEqual(C.stockpileCells(state, root + 2).sort((a, b) => a - b), cells.slice(2));
  assert.equal(C.queuePlacement(state, cells.slice(0, 2), 'cancel'), 2);
  assert.equal(C.stockpileCells(state, root).length, 4);
});

test('a kitchen blueprint clears the full footprint and cancellation releases all orders', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const anchor = C.home - C.W, wing = anchor + 1, far = anchor + 2, bed = anchor - 1;
  state.tiles[anchor].type = 'tree';
  state.tiles[wing].type = 'wildHerbs';
  state.tiles[far].type = 'reeds';
  state.tiles[bed].type = 'reeds';
  assert.ok(C.setOrder(state, anchor, 'wood'));
  assert.ok(C.setOrder(state, wing, 'clearPlants'));
  assert.ok(C.setOrder(state, anchor, 'kitchen'));
  assert.deepEqual(C.kitchenCells(state, anchor), [anchor, wing, far]);
  assert.equal(C.blueprint(state.tiles[anchor]), 'kitchen');
  assert.equal(state.tiles[wing].order, 'clearPlants');
  assert.equal(state.tiles[far].order, 'clearPlants');
  assert.ok(C.setOrder(state, far, null));
  assert.deepEqual(C.kitchenCells(state, anchor), [anchor]);
  assert.ok([anchor, wing, far].every(pos => !state.tiles[pos].order));
  assert.ok(C.setOrder(state, anchor, 'kitchen'));
  assert.ok(C.setOrder(state, bed, 'sleepSpot'));
  state.pause = false;
  until(state, meta, live => live.tiles[anchor].type === 'kitchen' && live.tiles[bed].type === 'sleepSpot', 38);
  assert.equal(state.tiles[wing].type, 'kitchenPart');
  assert.equal(state.tiles[far].type, 'kitchenPart');
  assert.equal(state.tiles[wing].order, undefined);
});

test('a trained cook leaves two physical meals and a diner can carry one to the kitchen across a reload', () => {
  const state = C.create(711), cook = state.colonists[0];
  const pos = C.home - C.W;
  state.tiles[pos].type = 'kitchen';
  state.colonists[1].dead = state.colonists[2].dead = true;
  cook.pos = C.home;
  cook.perks.push('doubleDish');
  cook.task = { job: 'cook', pos, path: [], work: 2 };
  state.pause = false;
  state.rng = 2000;
  assert.ok(C.advance(state, C.emptyMeta()));
  assert.equal(C.mealCount(state), 2);
  assert.deepEqual(state.piles.find(item => item.key === 'meal'), { pos: C.home, key: 'meal', amount: 2 });
  assert.equal(state.stock.food, 15);
  assert.equal(cook.skills.cook.xp, 2);
  assert.ok(C.takeEffects(state).some(event => event.kind === 'twoBowls'));

  state.tick = 15;
  cook.hunger = 42;
  cook.pos = cook.from = C.home - 3;
  assert.ok(C.advance(state, C.emptyMeta()));
  assert.equal(cook.task.job, 'eat');
  assert.equal(cook.task.source, C.home);
  assert.equal(cook.hunger, 42);
  until(state, C.emptyMeta(), () => cook.carry?.key === 'meal', 10);
  assert.equal(C.mealCount(state), 2);
  const saved = structuredClone(state);
  C.expandSave(saved);
  until(saved, C.emptyMeta(), s => s.colonists[0].task?.eating, 10);
  assert.equal(saved.colonists[0].hunger, 42);
  assert.equal(C.distance(saved.colonists[0].pos, pos), 1);
  assert.ok(C.advance(saved, C.emptyMeta()));
  assert.equal(C.mealCount(saved), 1);
  assert.equal(saved.stock.food, 15);
  assert.equal(saved.colonists[0].hunger, 14);
});

test('a kitchen can pause cooking and resume to fill a saved two-meal reserve', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const [cook, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  for (const job of Object.keys(C.workTypes)) if (job !== 'cook') C.setWorkPriority(state, cook.id, job, 0);
  const pos = C.home - C.W;
  state.tiles[pos].type = 'kitchen';
  state.stock.food = 4;
  state.pause = false;
  cook.pos = C.home;
  cook.task = { job: 'cook', pos, path: [], work: 2 };
  assert.equal(C.kitchenMealTarget(state, pos), 1);
  assert.ok(C.setMealPolicy(state, pos, 'paused'));
  assert.ok(C.advance(state, meta));
  assert.equal(cook.task, null);
  assert.equal(state.stock.food, 4);
  assert.equal(C.mealCount(state), 0);
  assert.ok(C.setMealPolicy(state, pos, 'reserve'));
  const restored = JSON.parse(JSON.stringify(state));
  C.expandSave(restored);
  assert.equal(C.kitchenMealTarget(restored, pos), 2);
  until(restored, meta, live => C.mealCount(live) === 2, 15);
  assert.ok(C.advance(restored, meta));
  assert.equal(restored.colonists[0].task?.job, undefined);
  assert.equal(restored.stock.food, 2);
});

test('saved meals become capped item stacks, get hauled without mixing and are collected one at a time', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const [person, helper, last] = state.colonists;
  const kitchen = C.home - C.W, shelf = C.home + C.W + 1, reserve = shelf + 1;
  for (const pos of [kitchen, shelf, reserve]) state.tiles[pos].type = 'grass';
  state.tiles[kitchen].type = 'kitchen';
  assert.equal(C.queuePlacement(state, [shelf, reserve], 'stockpile'), 2);
  state.stacks.push({ pos: shelf, key: 'wood', amount: 1 });
  state.meals = 12;
  C.expandSave(state);
  C.expandSave(state);
  assert.equal(C.mealCount(state), 12);
  assert.deepEqual(state.piles.filter(pile => pile.key === 'meal').map(pile => pile.amount), [10, 2]);
  assert.equal(state.meals, undefined);
  for (const job of Object.keys(C.workTypes)) if (job !== 'haul') C.setWorkPriority(state, person.id, job, 0);
  helper.dead = last.dead = true;
  state.pause = false;
  const rawStock = state.stock.food;
  until(state, meta, s => C.stackAt(s, reserve)?.amount === 10, 28);
  assert.deepEqual(C.stackAt(state, shelf), { pos: shelf, key: 'wood', amount: 1 });
  assert.equal(C.stackAt(state, reserve).key, 'meal');
  assert.equal(C.stackAt(state, reserve).amount, 10);
  assert.equal(C.mealCount(state), 12);

  state.tick = 31;
  state.piles = state.piles.filter(pile => pile.key !== 'meal');
  person.task = null;
  delete person.carry;
  person.hunger = 42;
  until(state, meta, () => person.task?.eating, 10);
  assert.equal(C.stackAt(state, reserve).amount, 9);
  assert.equal(person.carry?.key, 'meal');
  assert.equal(state.stock.food, rawStock);
  assert.ok(C.advance(state, meta));
  assert.equal(person.hunger, 14);
});

test('incident intervals, types and offers vary by seed and a reload keeps the next roll', () => {
  const dates = new Set(), kinds = new Set(), trades = new Set();
  for (const seed of [0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 42]) {
    const meta = C.emptyMeta(), s = C.create(seed, meta);
    const due = s.incidents.next;
    dates.add(due);
    s.tick = due - 2;
    s.pause = false;
    s.stock.food = 20;
    assert.ok(C.advance(s, meta));
    assert.equal(s.event, null);
    const restored = JSON.parse(JSON.stringify(s));
    C.expandSave(restored);
    assert.ok(C.advance(s, meta));
    assert.ok(C.advance(restored, C.emptyMeta()));
    assert.equal(s.tick, due);
    assert.equal(restored.event, s.event);
    assert.deepEqual(restored.incidents, s.incidents);
    assert.deepEqual(restored.story, s.story);
    assert.ok(s.incidents.next - due >= C.DAY && s.incidents.next - due <= C.DAY * 3);
    kinds.add(s.incidents.last);
    if (s.event === 'merchant') trades.add(JSON.stringify(s.incidents.active.stock));
    if (s.event === 'traveler') {
      const id = s.incidents.active.visitor;
      assert.ok(C.chooseEvent(s, 0));
      assert.equal(s.incidents.visitorSeen, true);
      assert.equal(s.colonists.filter(c => c.id === id).length, 1);
      assert.equal(C.chooseEvent(s, 0), false);
    }
  }
  assert.ok(dates.size >= 10);
  assert.ok(kinds.size >= 5);
  assert.ok(trades.size >= 3);
});

test('ordinary incidents wait through a threat and the saved recovery window', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const pos = C.campPosition(s) + C.W * 8;
  s.incidents.next = 1;
  const incidentRng = s.incidents.rng;
  s.animals = [{ id: 1001, kind: 'raider', pos, from: pos, origin: pos + 2, threat: true, behavior: 'waiting' }];
  s.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 3, count: 1, pos, stolen: 0 };
  s.pause = false;
  for (const phase of ['warning', 'warning', 'attack']) {
    assert.ok(C.advance(s, meta));
    assert.equal(s.threats.active.phase, phase);
    assert.equal(s.incidents.next, 1);
    assert.equal(s.incidents.lastAt, undefined);
    assert.equal(s.incidents.rng, incidentRng);
  }
  s.threats.active.until = s.tick + 1;
  assert.ok(C.advance(s, meta));
  assert.equal(s.threats.active.phase, 'retreat');
  assert.equal(s.incidents.next, 1);
  s.animals[0].pos = s.animals[0].from = 0;
  s.tiles[0].type = 'grass';
  assert.ok(C.advance(s, meta));
  assert.equal(s.threats.active, null);
  const start = s.tick, resume = start + C.DAY / 4;
  assert.equal(s.threats.incidentsResumeAt, resume);
  assert.equal(s.incidents.next, resume);
  assert.equal(C.campReadiness(s).respite, C.DAY / 4);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(restored);
  for (const branch of [s, restored]) {
    while (branch.tick < resume - 1) {
      assert.ok(C.advance(branch, meta));
      assert.equal(branch.incidents.lastAt, undefined);
    }
    assert.ok(C.advance(branch, meta));
    assert.equal(branch.incidents.lastAt, resume);
  }
  assert.deepEqual(restored.incidents, s.incidents);
  assert.equal(C.campReadiness(restored).respite, 0);
});

test('a harmful incident gives the camp time before a threat warning', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  s.pause = false;
  s.threats.next = 2;
  s.incidents.next = 10000;
  s.incidents.lastAt = 1;
  s.incidents.last = 'illness';
  const merchant = structuredClone(s);
  merchant.incidents.last = 'merchant';
  for (const branch of [s, merchant]) for (let tick = 0; tick < 2; tick++) assert.ok(C.advance(branch, meta));
  assert.equal(merchant.threats.active?.phase, 'warning');
  assert.equal(s.threats.active, null);
  assert.equal(s.threats.next, 1 + C.DAY / 4);
  while (s.tick < s.threats.next) assert.ok(C.advance(s, meta));
  assert.equal(s.threats.active?.phase, 'warning');
});

test('the first frontier threat opens a saved ferry agreement with physical deliveries', () => {
  const E = Sim.forMap(3), meta = E.emptyMeta(), s = E.create(71, meta, { scenario: 'pioneers' });
  s.tick = E.DAY * 4;
  s.threats.report = { tick: s.tick - 1, name: 'Налётчики', people: [], stolen: 0 };
  s.incidents.next = s.tick + 1;
  s.threats.next = 10000;
  s.pause = false;
  assert.ok(E.advance(s, meta));
  assert.equal(s.event, 'ferry');
  assert.ok(E.describeIncident(s).options.every(option => !option.disabled));
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  E.expandSave(restored);
  assert.deepEqual(E.describeIncident(restored), E.describeIncident(s));
  assert.ok(E.chooseEvent(s, 1));
  assert.equal(E.ferryStatus(s).next, E.DAY * 2);
  assert.equal(E.sendFerryParcel(s, 'join'), false);
  s.tick += E.DAY * 2;
  assert.ok(E.sendFerryParcel(s, 'join'));
  assert.equal(s.ferry.joinedAt, s.tick);
  const wood = restored.stock.wood;
  assert.ok(E.chooseEvent(restored, 0));
  assert.equal(restored.stock.wood, wood - 8);
  assert.equal(restored.ferry.shipment.due, restored.tick + E.DAY);
  assert.equal(E.ferryStatus(restored).joined, true);
  assert.equal(E.sendFerryParcel(restored, 'food'), false);
  restored.incidents.next = 10000;
  restored.tick = restored.ferry.shipment.due - 1;
  const pos = restored.camp + E.W * 8;
  restored.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: restored.tick + 10, count: 1, pos, stolen: 0 };
  assert.ok(E.advance(restored, meta));
  assert.ok(restored.ferry.shipment, 'a due parcel waits while a raid approaches');
  restored.threats.active.phase = 'attack';
  assert.ok(E.advance(restored, meta));
  assert.equal(restored.ferry.shipment, undefined);
  assert.equal(E.ferryStatus(restored).next, E.DAY * 3);
  assert.equal(restored.piles.filter(p => p.urgent && p.key === 'jerky').reduce((n, p) => n + p.amount, 0), 8);
  assert.equal(restored.piles.filter(p => p.urgent && p.key === 'meds').reduce((n, p) => n + p.amount, 0), 1);
  assert.ok(E.advance(restored, meta));
  assert.equal(restored.log.filter(entry => entry.text.startsWith('Посылка с переправы')).length, 1);
  restored.tick = E.DAY * E.WINTER_DAYS;
  assert.ok(E.sendFerryParcel(restored, 'food'), 'the agreement is still active after the thaw');
});

test('the same incident roll reacts to rain and cold exposure', () => {
  const meta = C.emptyMeta(), s = C.create(19, meta);
  s.tick = s.incidents.next - 1;
  s.pause = false;
  s.stock.food = 20;
  const rainy = JSON.parse(JSON.stringify(s)), cold = JSON.parse(JSON.stringify(s));
  rainy.weather = 'rain'; cold.weather = 'cold';
  assert.ok(C.advance(s, meta));
  assert.ok(C.advance(rainy, meta));
  assert.ok(C.advance(cold, meta));
  assert.equal(s.event, 'story');
  assert.equal(rainy.event, 'flood');
  const { target, wood } = rainy.incidents.active;
  assert.equal(rainy.tiles[target].type, 'bridge');
  assert.equal(C.describeIncident(rainy).options[0].detail, wood + ' древесины');
  assert.ok(C.chooseEvent(rainy, 1));
  assert.equal(rainy.tiles[target].type, 'wreck');
  assert.equal(cold.event, null);
  assert.equal(cold.colonists.filter(c => c.ailment === 'frost' && c.sick > 0).length, 1);
});

test('an old save gains an incident schedule while keeping its pending trade terms', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  s.tick = 331;
  s.event = 'merchant';
  delete s.incidents;
  const rng = s.rng, wood = s.stock.wood, meds = s.stock.meds;
  C.expandSave(s);
  assert.equal(s.rng, rng);
  assert.ok(s.incidents.next > s.tick);
  assert.equal(C.describeIncident(s).options[0].name, 'Отдать 10 древесины');
  assert.ok(C.chooseEvent(s, 0));
  assert.equal(s.stock.wood, wood - 10);
  assert.equal(s.stock.meds, meds + 2);
});

test('starvation causes a loss and legacy unlocks change later runs', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  s.pause = false;
  s.stock.food = 0;
  s.colonists.forEach(c => { c.hunger = 100; c.hp = 1; });
  assert.equal(C.advance(s, meta), true);
  assert.equal(s.result.won, false);
  assert.equal(meta.embers, 1);
  assert.equal(C.finish(s, meta), false);
  assert.equal(C.unlock(meta, 'wagon'), false);
  const abandoned = C.create(9, meta);
  C.finish(abandoned, meta, false, true);
  assert.equal(abandoned.result.embers, 0);
  for (let i = 0; i < 26; i++) C.finish(C.create(i, meta), meta);
  C.unlocks.forEach(u => assert.equal(C.unlock(meta, u.id), true));
  const wagon = C.create(9, meta, { scenario: 'wagon', profession: 'medic' });
  assert.deepEqual(wagon.stock, { wood: 28, food: 10, meds: 4, stone: 0, copperOre: 0, ironOre: 0, copper: 0, iron: 0, blocks: 0 });
  assert.ok(wagon.colonists.some(c => c.job === 'heal'));
  assert.ok(wagon.unlocked.includes('stash'));
  const orchard = C.create(9, meta, { scenario: 'orchard', profession: 'scout' });
  assert.equal(orchard.tiles.filter(t => t.type === 'plot').length, 2);
  assert.ok(orchard.colonists.some(c => c.job === 'forage'));
  assert.ok(orchard.unlocked.includes('linings'));
  assert.equal(C.unlock(meta, 'medic'), false);
});

test('preparing shelter and food works across varied terrain', () => {
  for (const seed of [711, ...Array.from({ length: 24 }, (_, i) => i + 1)]) {
    const meta = C.emptyMeta(), s = C.create(seed, meta, { scenario: 'pioneers' });
    const plan = roomLayout(Array(4).fill('sleepSpot'), 6);
    for (const { pos } of plan) if (pos % C.W === C.home % C.W + 4) s.tiles[pos].type = 'grass';
    queueRoomParts(s, plan);
    assert.ok(C.setOrder(s, C.home + C.W - 1, 'plot'));
    assert.ok(C.setOrder(s, C.home + C.W * 2, 'plot'));
    assert.ok(C.setOrder(s, C.home + 2 * C.W - 1, 'field'));
    play(s, meta, colony => {
      assert.ok(Object.values(colony.stock).every(amount => amount >= 0));
      assert.ok(C.living(colony).every(c => !['water', 'rock'].includes(colony.tiles[c.pos].type)));
      for (const { pos, type } of plan) {
        const tile = colony.tiles[pos];
        if (['wall', 'door'].includes(type) && tile.scorchedUntil && !tile.order && tile.type !== type) {
          C.setOrder(colony, pos, type);
        }
      }
    });
    assert.equal(s.result, null, 'seed ' + seed);
    assert.equal(C.living(s).length, s.colonists.length,
      'seed ' + seed + ' · ' + JSON.stringify(s.colonists.filter(c => c.dead).map(c => [c.name, c.death])));
    assert.equal(C.day(s), 15);
    assert.equal(s.weather, 'clear');
    assert.equal(meta.runs, 0);
  }
});

test('a live, unprepared expedition can lose during the first winter', () => {
  const meta = C.emptyMeta(), s = C.create(1, meta, { scenario: 'pioneers' });
  play(s, meta, current => {
    if (current.event && current.event !== 'traveler') C.chooseEvent(current, 1);
  });
  assert.equal(s.result.won, false);
  assert.ok(s.result.survived >= 10 && s.result.survived < C.WINTER_DAYS);
  assert.equal(C.living(s).length, 0);
  assert.ok(meta.embers > 0);
});

test('weather and survival continue through multiple winters without a day limit', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const weather = new Map();
  s.tick = 14 * C.DAY - 1;
  s.weather = 'cold';
  play(s, meta, current => {
    current.stock.food = 64;
    current.stock.wood = 32;
    if (current.tick % C.DAY === 0) weather.set(C.day(current), current.weather);
  }, 43);
  assert.equal(s.result, null);
  assert.equal(meta.runs, 0);
  assert.equal(C.day(s), 44);
  assert.equal(weather.get(15), 'clear');
  assert.equal(weather.get(32), 'cold');
  assert.equal(weather.get(42), 'cold');
  assert.equal(weather.get(43), 'clear');
  assert.deepEqual(C.settlementReport(s).outlook.map(entry => entry.day), [44, 45, 46, 47]);
  assert.equal(C.settlementReport(s).nextCold, 60);
  assert.ok(C.finish(s, meta, false, true));
  assert.equal(s.result.survived, 43);
  assert.equal(meta.best, 43);
});

test('an old thaw victory resumes the saved colony and keeps its reward credit on reload', () => {
  const meta = C.emptyMeta(), old = C.create(711, meta);
  old.tick = 14 * C.DAY;
  old.weather = 'cold';
  old.result = { ending: 'thaw', won: true, survived: 14, embers: 8 };
  delete old.incidents;
  meta.embers = 8;
  const saved = Sim.unpackState(Sim.packState(old));
  C.expandSave(saved);
  assert.equal(saved.result, null);
  assert.equal(C.day(saved), 15);
  assert.equal(saved.weather, 'clear');
  assert.equal(C.seasonTransition(saved).snow, 1);
  assert.deepEqual(saved.colonists, old.colonists);
  assert.deepEqual(saved.stock, old.stock);
  const resumed = Sim.unpackState(Sim.packState(saved));
  C.expandSave(resumed);
  resumed.pause = false;
  assert.ok(C.advance(resumed, meta));
  assert.ok(C.seasonTransition(resumed).snow < 1 && C.seasonTransition(resumed).snow > .99);
  assert.ok(C.finish(resumed, meta, false, true));
  assert.equal(resumed.result.embers, 0);
  assert.equal(meta.embers, 8);
  C.expandSave(resumed);
  assert.equal(resumed.result.ending, 'retreat');
});

test('a personal story survives reload and changes trust, mood and supplies once', () => {
  const meta = C.emptyMeta(), old = C.create(711, meta);
  old.tick = old.incidents.next - 1;
  old.pause = false;
  delete old.bonds;
  assert.ok(C.advance(old, meta));
  assert.equal(old.event, 'story');
  assert.equal(old.story.kind, 'hearth');

  const restored = JSON.parse(JSON.stringify(old));
  const { first, second } = C.describeStory(restored);
  const mood = first.mood;
  restored.stock.wood = 3;
  assert.equal(C.chooseEvent(restored, 0), false);
  assert.equal(C.bond(restored, first, second), 0);
  assert.equal(restored.event, 'story');
  restored.stock.wood = 12;
  assert.ok(C.chooseEvent(restored, 0));
  assert.equal(restored.stock.wood, 8);
  assert.equal(C.bond(restored, first, second), 3);
  assert.equal(C.bond(restored, second, first), 3);
  assert.equal(first.mood, mood + 12);
  assert.ok(restored.log.some(entry => entry.text.includes('сдружились')));
  assert.equal(C.chooseEvent(restored, 0), false);
  assert.equal(restored.stock.wood, 8);
});

test('a quarrel lets a hungry colony keep its food at the cost of trust', () => {
  const meta = C.emptyMeta(), s = C.create(19, meta);
  s.tick = s.incidents.next - 1;
  s.pause = false;
  s.stock.food = 9;
  assert.ok(C.advance(s, meta));
  assert.ok(s.colonists.every(c => c.mood >= 60));
  assert.equal(s.story.kind, 'quarrel');
  const { first, second } = C.describeStory(s);
  const stock = s.stock.food;
  assert.ok(C.chooseEvent(s, 1));
  assert.equal(s.stock.food, stock);
  assert.equal(C.bond(s, first, second), -2);
  assert.ok(s.log.some(entry => entry.text.includes('разошлись в молчании')));
});

test('friendship boosts a job only while a friend is nearby', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  s.pause = false;
  const [iva, farmer] = s.colonists;
  const pos = s.tiles.findIndex(tile => tile.type === 'plot');
  Object.assign(s.tiles[pos], { cropNeed: 10, cropStart: -10 });
  farmer.pos = pos;
  farmer.task = { job: 'farm', pos, path: [], work: 0 };
  iva.pos = pos + 1;
  iva.task = { job: 'rest', pos: iva.pos, path: [] };
  s.bonds['0:1'] = 3;
  const separated = JSON.parse(JSON.stringify(s));
  separated.colonists[0].pos = C.home;
  assert.ok(C.advance(s, meta));
  assert.ok(C.advance(separated, meta));
  assert.equal(farmer.task.work, separated.colonists[1].task.work * 1.1);
});

function until(s, meta, check, limit = 120) {
  for (let i = 0; i < limit && !check(s); i++) {
    if (s.offers.length) C.pick(s, s.offers[0].cards[0]);
    else if (!s.event) assert.ok(C.advance(s, meta));
    else if (s.event === 'journey') throw new Error('Unexpected journey decision');
    else assert.ok(C.chooseEvent(s, 1));
  }
  assert.ok(check(s));
}

test('floor and roof plans survive a furniture reservation, reload and separate removal', () => {
  const meta = C.emptyMeta();
  const engine = Sim.forMap(3);
  let state = engine.create(711, meta, { scenario: 'pioneers' });
  const anchor = C.campPosition(state) - 2 * engine.W + 2, wing = anchor + engine.W;
  for (const pos of [anchor, wing]) state.tiles[pos] = { type: 'grass', variant: 0 };
  assert.ok(C.setOrder(state, wing, 'floor'));
  assert.ok(C.setOrder(state, anchor, 'bed', 0));
  assert.ok(C.setOrder(state, wing, 'roof'));
  assert.ok(C.setOrder(state, anchor, 'floor'));

  state = C.unpackState(JSON.parse(JSON.stringify(C.packState(state))));
  state.pause = false;
  assert.deepEqual(C.buildingCells(state, anchor), [anchor, wing]);
  assert.deepEqual(C.layerOrders(state, wing), ['floor', 'roof']);
  assert.deepEqual(C.constructionQueue(state).filter(entry => entry.pos === wing).map(entry => [entry.type, entry.waiting]),
    [['floor', true], ['roof', true]]);
  until(state, meta, s => s.tiles[anchor].floor && s.tiles[wing].floor && s.roofs?.[wing] === true);
  assert.equal(state.tiles[anchor].type, 'bed');
  assert.equal(state.tiles[wing].type, 'furniturePart');
  assert.ok(C.indoorTiles(state)[wing]);
  assert.ok(C.setOrder(state, anchor, 'roof'));
  assert.ok(C.setBedOwner(state, anchor, state.colonists[0].id));
  assert.ok(C.cancelLayerOrder(state, anchor, 'roof'));

  assert.ok(C.setOrder(state, wing, 'removeFloor'));
  assert.ok(C.setOrder(state, wing, 'removeRoof'));
  until(state, meta, s => !s.tiles[wing].floor && s.roofs?.[wing] === false);
  assert.equal(C.indoorTiles(state)[wing], false);
  assert.deepEqual(C.buildingCells(state, anchor), [anchor, wing]);
  assert.equal(state.tiles[anchor].floor, true);
});

test('workstation footprints reserve, save and dismantle all three cells as one building', () => {
  const engine = Sim.forMap(3), meta = engine.emptyMeta();
  let state = engine.create(711, meta, { scenario: 'pioneers' });
  const anchor = state.camp - 3 * engine.W, middle = anchor + engine.W, end = middle + engine.W;
  const cells = [anchor, middle, end];
  state.tiles[middle].type = 'wildHerbs';
  assert.deepEqual(engine.buildingFootprint(anchor, 'butcherTable', 1), cells);
  assert.equal(engine.canPlace(state, engine.W - 2, 'butcherTable', 0), false);
  assert.ok(engine.setOrder(state, anchor, 'butcherTable', 1));
  assert.equal(state.tiles[middle].order, 'clearPlants');
  assert.equal(engine.queuePlacement(state, [end], 'stockpile'), 0);
  assert.equal(engine.setOrder(state, end, 'wall'), false);

  state = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  assert.equal(engine.buildingAnchor(state, end), anchor);
  assert.deepEqual(engine.buildingCells(state, end), cells);
  assert.equal(engine.queuePlacement(state, [middle, end], 'cancel'), 1);
  assert.ok(cells.every(pos => !state.tiles[pos].order && state.tiles[pos].partOf === undefined));

  const wood = state.stock.wood;
  state.colonists[0].pos = end;
  assert.ok(engine.setOrder(state, anchor, 'butcherTable', 1));
  state.pause = false;
  until(state, meta, s => s.tiles[anchor].type === 'butcherTable');
  assert.deepEqual(cells.map(pos => state.tiles[pos].type), ['butcherTable', 'buildingPart', 'buildingPart']);
  assert.ok(state.colonists.every(person => !cells.includes(person.pos)));
  assert.equal(state.stock.wood, wood - 5);
  assert.equal(engine.queuePlacement(state, [end, middle, anchor], 'dismantle'), 1);
  until(state, meta, s => !s.tiles[anchor].order);
  assert.ok(cells.every(pos => state.tiles[pos].type === 'grass' && state.tiles[pos].partOf === undefined));
  assert.equal(state.stock.wood, wood - 3);
});

test('four independent equipment orders use physical items and keep their slots on reload', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta), worker = s.colonists[0];
  const kit = { head:'strawHat', torso:'barkVest', legs:'bastBoots', weapon:'staff' };
  const origin = C.home;
  for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) s.tiles[origin + y*C.W + x] = { type:'grass' };
  Object.assign(worker, { from:origin, pos:origin });
  for (const other of s.colonists.slice(1)) other.dead = true;
  s.animals = [];
  s.stacks = [];
  s.piles = Object.values(kit).map((kind, i) => ({ key:'gear-'+kind, pos:origin-1+i, amount:1 }));
  s.threats.next = s.incidents.next = 10000;
  for (const kind of Object.values(kit)) assert.ok(C.setEquipmentOrder(s, worker.id, kind));
  assert.equal(C.setEquipmentOrder(s, worker.id, 'greaves', 'head'), false);
  assert.ok(C.setEquipmentOrder(s, worker.id, null, 'head'));
  assert.equal(worker.gearOrder, 'staff');
  assert.ok(C.setEquipmentOrder(s, worker.id, kit.head));
  s.pause = false;
  until(s, meta, () => Object.entries(kit).every(([slot, kind]) => C.equipped(worker, slot) === kind), 45);
  const loaded = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(loaded);
  const c = loaded.colonists[0];
  for (const [slot, kind] of Object.entries(kit)) {
    assert.equal(C.equipped(c, slot), kind);
    assert.equal(C.gearStatus(loaded, c, slot), null);
    assert.equal(loaded.piles.find(item => item.key === 'gear-'+kind), undefined);
  }
  assert.ok(C.unequip(loaded, c.id, 'torso'));
  assert.equal(c.gear, kit.weapon);
  assert.equal(C.equipped(c, 'head'), kit.head);
  assert.equal(C.equipped(c, 'torso'), undefined);
  assert.ok(loaded.piles.some(item => item.key === 'gear-barkVest' && item.amount === 1));
  assert.equal(C.unequip(loaded, c.id, 'torso'), false);
});

test('fighters take different sides of an enemy or queue in single file at a bottleneck', () => {
  for (const narrow of [false, true]) {
    const meta = C.emptyMeta(), s = C.create(711, meta), target = C.home + 4;
    for (let y = -3; y <= 3; y++) for (let x = -5; x <= 6; x++) {
      s.tiles[C.home + y*C.W + x] = { type:narrow && (y || x === -5 || x === 6) ? 'wall' : 'grass' };
    }
    const enemy = { id:501, kind:'wolf', pos:target, from:target, origin:target, hp:500, staggerUntil:100, readyAt:100 };
    s.animals = [enemy];
    s.threats.next = s.incidents.next = 10000;
    s.colonists.forEach((c,i) => Object.assign(c, { pos:C.home-i, from:C.home-i, drafted:true }));
    const ids = s.colonists.map(c => c.id);
    assert.equal(C.orderAttack(s, ids, enemy.id), ids.length);
    s.pause = false;
    for (let i=0; i<15; i++) {
      assert.ok(C.advance(s, meta));
      const cells = [...s.colonists, enemy].map(actor => actor.pos);
      assert.equal(new Set(cells).size, cells.length, JSON.stringify(cells));
    }
    const frontline = s.colonists.filter(c => C.distance(c.pos, target) === 1);
    assert.equal(frontline.length, narrow ? 1 : ids.length);
    assert.ok(enemy.hp < 500);
  }
});

test('a group preview matches movement orders without modifying tasks, including appended waypoints', () => {
  const state = C.create(711), ids = state.colonists.map(c => c.id);
  for (let y=-3; y<=3; y++) for (let x=-4; x<=7; x++) state.tiles[C.home+y*C.W+x]={type:'grass'};
  for (const append of [false,true]) {
    const to = C.home + (append ? 6 : 3);
    const before = structuredClone(state.colonists);
    const preview = C.planMoveGroup(state, ids, to, append);
    assert.deepEqual(state.colonists, before);
    assert.equal(new Set(preview.map(item => item.end)).size, ids.length);
    assert.equal(C.orderMoveGroup(state, ids, to, append), ids.length);
    for (const { person, end } of preview) assert.equal(person.task.pos, end);
  }
});

test('gear orders craft physical items, survive a reload and reuse gear after a swap', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const [recipient, builder, helper] = state.colonists;
  const bench = C.home - 3 * C.W - 1;
  for (let row = -4; row <= 1; row++) for (let col = -4; col <= 4; col++) {
    state.tiles[C.home + row * C.W + col] = { type: 'grass', variant: 0 };
  }
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  const count = (s, key) => [...s.piles, ...s.stacks, ...s.colonists.map(person => person.carry)]
    .filter(item => item?.key === key).reduce((total, item) => total + item.amount, 0);
  const { wood, stone } = Object.assign(state.stock, { wood: 80, stone: 12, ironOre: 2, food: 85 });
  assert.equal(C.gearBenchPlanned(state), false);
  assert.ok(C.setEquipmentOrder(state, recipient.id, 'buckler'));
  assert.equal(C.gearStatus(state, recipient), 'bench');
  assert.ok(C.setOrder(state, bench, 'gearBench'));
  assert.ok(C.gearBenchPlanned(state));
  assert.ok(C.setDraft(state, recipient.id, true));
  assert.ok(C.setWorkPriority(state, builder.id, 'craft', 1));
  assert.ok(C.setWorkPriority(state, helper.id, 'craft', 1));
  state.pause = false;
  until(state, meta, s => count(s, 'gear-buckler') === 1);
  assert.deepEqual(C.buildingCells(state, bench), [bench, bench + 1, bench + 2]);
  assert.equal(C.stackLimit('gear-buckler'), 1);
  assert.equal(state.stock.wood, wood - C.builds.gearBench.cost - C.equipment.buckler.cost.wood);
  assert.equal(state.stock.stone, stone - C.equipment.buckler.cost.stone);
  assert.equal(recipient.gear, undefined);
  assert.equal(C.gearStatus(state, recipient), 'ready');

  const saved = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  Sim.expandSave(saved);
  const [fighter, worker] = saved.colonists;
  assert.equal(fighter.gearOrder, 'buckler');
  assert.ok(C.setDraft(saved, fighter.id, false));
  until(saved, meta, () => fighter.gear === 'buckler');
  assert.equal(count(saved, 'gear-buckler'), 0);

  const furnace = C.home - C.W - 3;
  assert.ok(C.setOrder(saved, furnace, 'smelter'));
  assert.ok(C.setEquipmentOrder(saved, fighter.id, 'pike'));
  until(saved, meta, () => fighter.gear === 'pike');
  assert.equal(saved.stock.ironOre, 0);
  assert.equal(saved.stock.iron, 0);
  assert.equal(count(saved, 'gear-buckler'), 1);
  assert.equal(count(saved, 'gear-pike'), 0);
  assert.ok(C.setEquipmentOrder(saved, worker.id, 'buckler'));
  const materials = [saved.stock.wood, saved.stock.stone];
  until(saved, meta, () => worker.gear === 'buckler');
  assert.deepEqual([saved.stock.wood, saved.stock.stone], materials);
  assert.ok(C.unequip(saved, fighter.id));
  assert.equal(count(saved, 'gear-pike'), 1);
  assert.equal(fighter.gear, undefined);
});

test('a settler leaves an identifiable body, equipment can be recovered, and burial survives a compact save', () => {
  const engine = Sim.forMap(3), meta = engine.emptyMeta();
  let state = engine.create(711, meta, { scenario: 'pioneers' });
  const camp = state.camp, death = camp - engine.W, materials = death + 2, storage = death + 3, grave = death - 2;
  for (let y = -3; y <= 2; y++) for (let x = -4; x <= 4; x++) {
    state.tiles[camp + y * engine.W + x] = { type: 'grass', variant: 0 };
  }
  const [victim, worker, builder] = state.colonists, key = engine.bodyKey(victim);
  Object.assign(victim, { pos: death, from: death, hp: .3, hunger: 80, gear: 'buckler', carry: { key: 'wood', amount: 3 } });
  worker.pos = worker.from = death + 1;
  assert.ok(engine.setWorkPriority(state, worker.id, 'haul', 1));
  engine.setWorkPriority(state, builder.id, 'haul', 0);
  state.threats.next = state.incidents.next = 10000;
  state.stock.food = 80;
  state.pause = false;
  assert.ok(engine.advance(state, meta));
  assert.ok(victim.dead);
  assert.equal(engine.bodyLocation(state, key).pos, death);
  assert.deepEqual(victim.body, { clothed: true, gear: 'buckler' });
  assert.ok(state.piles.some(item => item.pos === death && item.key === 'wood' && item.amount === 3));
  assert.ok(!state.piles.some(item => item.key === 'gear-buckler'));
  assert.equal(engine.carcassCount(state), 0);

  assert.equal(engine.queuePlacement(state, [materials], 'stockpile'), 1);
  for (let tick = 0; tick < 4; tick++) assert.ok(engine.advance(state, meta));
  assert.equal(engine.bodyLocation(state, key).pos, death);
  assert.equal(engine.queuePlacement(state, [storage], 'stockpile'), 1);
  assert.ok(engine.setStockpileRules(state, storage, 'bodies', false));
  until(state, meta, s => engine.bodyLocation(s, key)?.carrier?.id === worker.id);
  const reload = s => Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  state = reload(state);
  Sim.expandSave(state);
  until(state, meta, s => engine.bodyLocation(s, key)?.stored);
  assert.equal(engine.bodyLocation(state, key).pos, storage);
  assert.ok(engine.setBodyOrder(state, key, 'strip'));
  until(state, meta, s => !engine.bodyOwner(s, key).body.clothed);
  assert.equal(engine.bodyOwner(state, key).body.gear, undefined);
  assert.ok(state.piles.some(item => item.key === 'clothing' && item.amount === 1));
  assert.equal(engine.setBodyOrder(state, key, 'strip'), false);
  assert.ok(engine.setEquipmentOrder(state, worker.id, 'buckler'));
  until(state, meta, s => s.colonists.find(c => c.id === worker.id).gear === 'buckler');

  assert.ok(engine.setOrder(state, grave, 'grave'));
  assert.ok(engine.setBodyOrder(state, key, 'bury'));
  until(state, meta, s => engine.bodyLocation(s, key)?.carrier?.id === worker.id);
  assert.ok(engine.setBodyOrder(state, key, null));
  assert.equal(engine.bodyLocation(state, key).carrier, undefined);
  assert.ok(engine.setBodyOrder(state, key, 'bury'));
  until(state, meta, s => s.tiles[grave].buried === victim.id);
  assert.equal(engine.bodyLocation(state, key), null);
  assert.equal(engine.canPlace(state, grave, 'dismantle'), false);
  state = reload(state);
  Sim.expandSave(state);
  assert.equal(engine.bodyOwner(state, key).body.grave, grave);
  assert.equal(state.tiles[grave].buried, victim.id);
  assert.equal(engine.bodyLocation(state, key), null);
});

test('an old save gains one body for an already deceased settler even on an occupied cell', () => {
  const state = C.create(711), person = state.colonists[0];
  person.dead = true;
  person.hp = 0;
  const key = C.bodyKey(person);
  state.stacks.push({ pos: person.pos, key: 'clothing', amount: 1 });
  C.expandSave(state);
  C.expandSave(state);
  assert.deepEqual(state.piles.filter(item => item.key === key), [{ pos: person.pos, key, amount: 1 }]);
  assert.equal(C.stackAt(state, person.pos).key, 'clothing');
});

test('canceling an in-progress equipment request saves its materials', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const [worker, ...others] = state.colonists;
  for (const c of others) c.dead = true;
  const bench = C.home - C.W;
  state.tiles[bench] = { type: 'gearBench', variant: 0 };
  worker.pos = worker.from = C.home;
  C.setWorkPriority(state, worker.id, 'craft', 1);
  assert.ok(C.setEquipmentOrder(state, worker.id, 'buckler'));
  Object.assign(state.stock, { wood: 25, stone: 4, food: 100 });
  state.piles = [];
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  state.pause = false;
  until(state, meta, () => worker.task?.job === 'makeGear' && worker.task.work > 0);
  assert.ok(C.setEquipmentOrder(state, worker.id, null));
  for (let step = 0; step < 11; step++) assert.ok(C.advance(state, meta));
  assert.equal(state.stock.wood, 25);
  assert.equal(state.stock.stone, 4);
  assert.ok(!state.piles.some(pile => pile.key === 'gear-buckler'));
});

test('pikes reach two straight cells along clear ground and bucklers recharge between hits', () => {
  const meta = C.emptyMeta();
  function duel(gear, distance, middle = 'grass') {
    const state = C.create(711, meta);
    const [fighter, ...others] = state.colonists;
    for (const c of others) c.dead = true;
    fighter.pos = fighter.from = C.home;
    fighter.gear = gear;
    assert.ok(C.setDraft(state, fighter.id, true));
    const pos = C.home + distance;
    const wolf = { id: 42, kind: 'wolf', pos, from: pos, origin: distance === 1 ? pos : pos + 14,
      hp: 60, behavior: 'roaming', victim: fighter.id };
    state.animals = [wolf];
    state.tiles[C.home].type = state.tiles[pos].type = 'grass';
    if (distance !== 1) state.tiles[C.home + 1] = { type: middle, variant: 0 };
    state.threats.next = state.incidents.next = 10000;
    state.pause = false;
    return { state, fighter, wolf };
  }
  for (const [gear, middle, expected] of [['pike', 'grass', 56], ['pike', 'wall', 60], ['pike', 'door', 60], [undefined, 'grass', 60]]) {
    const { state, wolf } = duel(gear, 2, middle);
    for (let step = 0; step < 2; step++) assert.ok(C.advance(state, meta));
    assert.equal(wolf.hp, expected, `${gear} across ${middle}`);
    assert.equal(C.takeEffects(state).some(event => event.label === 'Выпад пикой · −4'), expected < 60);
  }
  const { state, wolf, fighter } = duel('buckler', 1);
  for (const [before, shield] of [[0, true], [3, false], [8, true]]) {
    state.tick = before;
    wolf.biteAt = before + 1;
    assert.ok(C.advance(state, meta));
    const impact = C.takeEffects(state).find(event => event.kind === 'counter');
    assert.equal(impact.shield, shield);
    assert.equal(impact.label, (shield ? 'Щит · ' : '') + '−' + (shield ? Math.ceil(C.species.wolf.damage / 2) : C.species.wolf.damage));
  }
  assert.equal(fighter.shieldReadyAt, 17);
});

test('a slinger needs a clear lane, keeps cooldown after losing sight, and can reposition under orders', () => {
  const meta = C.emptyMeta();
  function duel(terrain = 'grass', allyBetween = false, drafted = true) {
    const state = C.create(711, meta), [shooter, ally, third] = state.colonists;
    const pos = C.home, target = pos + 5;
    for (let y = -3; y <= 3; y++) for (let x = -3; x <= 8; x++) {
      state.tiles[pos + y * C.W + x] = { type: 'grass', variant: 0 };
    }
    state.tiles[pos + 2] = { type: terrain, variant: 0 };
    third.dead = true;
    ally.dead = !allyBetween;
    ally.pos = ally.from = pos + 2;
    if (allyBetween) C.setDraft(state, ally.id, true);
    shooter.pos = shooter.from = pos;
    shooter.gear = 'sling';
    shooter.perks.push('breakStride');
    if (drafted) C.setDraft(state, shooter.id, true);
    const wolf = { id: 42, kind: 'wolf', pos: target, from: target, origin: target + 15, hp: 60 };
    state.animals = [wolf];
    state.threats.next = state.incidents.next = 10000;
    state.pause = false;
    return { state, shooter, wolf, pos };
  }
  for (const [terrain, ally] of [['wall', false], ['door', false], ['grass', true]]) {
    const { state, shooter, wolf } = duel(terrain, ally);
    assert.ok(!C.slingCells(state, shooter).includes(wolf.pos));
    for (let step = 0; step < 4; step++) assert.ok(C.advance(state, meta));
    assert.equal(wolf.hp, 60, terrain + (ally ? ' with ally' : ''));
  }
  const { state, shooter, wolf, pos } = duel('fence');
  assert.ok(C.slingCells(state, shooter).includes(wolf.pos));
  assert.ok(!C.slingCells(state, shooter).includes(pos + 6));
  assert.ok(C.advance(state, meta));
  assert.ok(C.takeEffects(state).some(event => event.kind === 'windup'));
  assert.ok(C.advance(state, meta));
  assert.equal(wolf.hp, 60);
  assert.ok(C.advance(state, meta));
  assert.equal(wolf.hp, 56);
  assert.ok(C.takeEffects(state).some(event => event.sling && event.staggers && event.label === 'Сбит шаг · −4'));
  const readyAt = Math.ceil(shooter.slingReadyAt);
  assert.ok(readyAt > state.tick + 5);
  state.tiles[pos + 2].type = 'wall';
  assert.ok(C.advance(state, meta));
  assert.equal(wolf.behavior, 'staggered');
  assert.equal(shooter.defense, undefined);
  state.tiles[pos + 2].type = 'grass';
  while (state.tick < readyAt - 1) assert.ok(C.advance(state, meta));
  assert.equal(wolf.hp, 56);
  assert.ok(C.advance(state, meta));
  assert.equal(wolf.hp, 52);
  assert.ok(C.takeEffects(state).some(event => event.sling && !event.staggers));
  const flank = duel('fence');
  flank.shooter.perks.push('pikeVolley');
  flank.wolf.staggerUntil = 6;
  for (let tick = 0; tick < 3; tick++) assert.ok(C.advance(flank.state, meta));
  assert.equal(flank.wolf.hp, 54);
  assert.ok(C.takeEffects(flank.state).some(event => event.label === 'Удар в просвет · −6'));
  assert.ok(C.orderMove(state, shooter.id, pos - C.W));
  assert.ok(C.advance(state, meta));
  assert.equal(shooter.pos, pos - C.W);
  const standing = duel('grass', false, false);
  for (let step = 0; step < 4; step++) assert.ok(C.advance(standing.state, meta));
  assert.equal(standing.wolf.hp, 60);

  const crowd = duel(), rival = { id: 43, kind: 'wolf', pos: crowd.pos + C.W + 4, origin: crowd.pos + C.W + 19, hp: 60 };
  rival.from = rival.pos;
  crowd.state.animals.push(rival);
  assert.ok(C.advance(crowd.state, meta));
  assert.equal(crowd.shooter.defense.target, crowd.wolf.id);
  rival.pos--;
  for (let step = 0; step < 2; step++) assert.ok(C.advance(crowd.state, meta));
  assert.equal(crowd.wolf.hp, 56);
  assert.equal(rival.hp, 60);
});

test('an unlocked shield perk spends the protector’s block on a neighboring ally', () => {
  const meta = C.emptyMeta();
  meta.embers = 5;
  assert.ok(C.unlock(meta, 'interpose'));
  assert.equal(meta.embers, 2);
  const state = C.create(711, meta), [victim, protector, third] = state.colonists;
  third.dead = true;
  victim.pos = victim.from = C.home;
  protector.pos = protector.from = C.home - 1;
  protector.gear = 'buckler';
  protector.perks.push('interpose');
  C.setDraft(state, victim.id, true);
  C.setDraft(state, protector.id, true);
  const pos = C.home + 1;
  for (const cell of [pos, victim.pos, protector.pos]) state.tiles[cell].type = 'grass';
  const wolf = { id: 42, kind: 'wolf', pos, from: pos, origin: pos, hp: 60, victim: victim.id, biteAt: 1 };
  state.animals = [wolf];
  state.threats.next = state.incidents.next = 10000;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  const first = C.takeEffects(state).find(event => event.kind === 'counter');
  assert.equal(first.label, 'Прикрытие · −4');
  assert.equal(first.protector, protector.pos);
  assert.equal(protector.shieldReadyAt, 9);
  assert.equal(victim.shieldReadyAt, undefined);
  wolf.biteAt = 2;
  assert.ok(C.advance(state, meta));
  assert.equal(C.takeEffects(state).find(event => event.kind === 'counter').label, '−8');
});

test('a shield challenge redirects both raiders and wolves after their current windup', () => {
  for (const kind of ['raider', 'wolf']) {
    const meta = C.emptyMeta(), state = C.create(711, meta), [ally, tank, third] = state.colonists;
    const center = C.home;
    third.dead = true;
    for (let x = -1; x <= 4; x++) state.tiles[center + x] = { type: 'grass', variant: 0 };
    Object.assign(ally, { pos: center, from: center });
    Object.assign(tank, { pos: center + 2, from: center + 2, gear: 'buckler' });
    for (const person of [ally, tank]) assert.ok(C.setDraft(state, person.id, true));
    const enemy = { id: 501, kind, pos: center + 1, from: center + 1, origin: center + 1, hp: 100,
      victim: ally.id, biteAt: 1, threat: kind === 'raider' };
    state.animals = [enemy];
    state.threats.next = state.incidents.next = 10000;
    if (enemy.threat) state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'attack', until: 30, count: 1, pos: enemy.pos };
    assert.ok(C.orderTactic(state, tank.id, enemy.id));
    assert.equal(C.orderTactic(state, tank.id, enemy.id), false);
    state.pause = false;
    assert.ok(C.advance(state, meta));
    const first = C.takeEffects(state);
    assert.ok(first.some(event => event.kind === 'challenge' && event.actor === tank.id));
    assert.ok(first.some(event => event.kind === 'counter' && event.actor === ally.id));
    assert.ok(C.tacticalStatus(state, tank).remaining > 0);
    for (let n = 0; n < (kind === 'raider' ? 7 : 4); n++) assert.ok(C.advance(state, meta));
    assert.ok(C.takeEffects(state).some(event => event.kind === 'counter' && event.actor === tank.id && event.shield), kind);
    assert.equal(enemy.challengedBy, tank.id);
  }
});

test('a defensive formation keeps the staff behind the shield within healing reach', () => {
  const state = C.create(711, C.emptyMeta()), center = C.home, approach = center + 7;
  const [shield, healer, third] = state.colonists;
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 8; x++) {
    state.tiles[center + y * C.W + x] = { type: 'grass', variant: 0 };
  }
  Object.assign(shield, { gear: 'buckler', pos: center, from: center, hp: 72 });
  Object.assign(healer, { gear: 'staff', pos: center, from: center });
  third.dead = true;
  state.animals = [];
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 18, count: 1, pos: approach };
  assert.equal(C.orderGuard(state, center), 2);
  assert.equal(shield.task.pos, center + 1);
  assert.ok(healer.task.pos % C.W < center % C.W);
  shield.pos = shield.task.pos;
  healer.pos = healer.task.pos;
  assert.ok(C.tacticalTargets(state, healer).includes(shield));
});

test('at a narrow entrance the shield holds the gap and the pike reaches over the front line', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), center = C.home;
  const [shield, pike, slinger] = state.colonists;
  for (let y = -4; y <= 4; y++) for (let x = -4; x <= 8; x++) {
    state.tiles[center + y * C.W + x] = { type: x === 2 && y !== 0 ? 'wall' : 'grass', variant: 0 };
  }
  for (const [i, person] of state.colonists.entries()) {
    person.pos = person.from = center - 1 + (i - 1) * C.W;
  }
  shield.gear = 'buckler'; pike.gear = 'pike'; slinger.gear = 'sling';
  const approach = center + 7, gap = center + 2;
  state.animals = [];
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: 18, count: 1, pos: approach };
  assert.equal(C.orderGuard(state, center), 3);
  assert.equal(shield.task.pos, center + 1);
  assert.equal(pike.task.pos, center);
  assert.ok(slinger.task.pos % C.W <= shield.task.pos % C.W);
  for (const person of state.colonists) {
    person.pos = person.from = person.task.pos;
    person.task.path = [];
  }
  const attacker = { id: 501, kind: 'raider', pos: gap, from: gap, origin: approach, hp: 50, threat: true };
  state.animals = [attacker];
  state.threats.active.phase = 'attack';
  state.incidents.next = 10000;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.ok(C.advance(state, meta));
  const effects = C.takeEffects(state);
  assert.ok(effects.some(event => event.attacker === pike.id && event.damage === 4));
  assert.equal(state.threats.active.combat[shield.id].prevented, 3);
});

test('an ally uses a single opening after the movement delay and only the measured swing takes longer', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), center = C.home;
  const [pike, shooter, shield] = state.colonists;
  const enemyPos = center + 2;
  for (let y = -4; y <= 4; y++) for (let x = -4; x <= 5; x++) state.tiles[center + y * C.W + x] = { type: 'grass', variant: 0 };
  Object.assign(pike, { pos: center, from: center, gear: 'pike', perks: ['measuredThrust', 'pikeVolley'], combatReadyAt: 9 });
  Object.assign(shooter, { pos: enemyPos + 3 * C.W, from: enemyPos + 3 * C.W, gear: 'sling', perks: ['breakStride'] });
  Object.assign(shield, { pos: center + 1, from: center + 1, gear: 'buckler', combatReadyAt: 1000 });
  for (const person of state.colonists) assert.ok(C.setDraft(state, person.id, true));
  const enemy = { id: 1001, kind: 'raider', pos: enemyPos, from: enemyPos, origin: enemyPos, hp: 60, threat: true, readyAt: 1000 };
  state.animals = [enemy];
  state.threats.active = { kind: 'raid', name: 'Налётчики', phase: 'attack', until: 40, count: 1, pos: enemyPos };
  state.incidents.next = 10000;
  state.pause = false;
  while (state.tick < 8) assert.ok(C.advance(state, meta));
  assert.ok(enemy.staggerUntil < state.tick);
  assert.ok(enemy.openUntil > state.tick);
  const restored = C.unpackState(JSON.parse(JSON.stringify(C.packState(state))));
  const restoredPike = restored.colonists[0];
  assert.ok(C.advance(restored, meta));
  const first = C.takeEffects(restored).find(event => event.attacker === pike.id);
  assert.ok(first.combo);
  assert.equal(first.damage, 8);
  assert.equal(restored.animals[0].openUntil, 0);
  assert.equal(restoredPike.combatReadyAt, 14);
  while (restored.tick < 14) assert.ok(C.advance(restored, meta));
  const second = C.takeEffects(restored).find(event => event.attacker === pike.id);
  assert.equal(second.damage, 4);
  assert.equal(second.combo, false);
  assert.equal(restoredPike.combatReadyAt, 18);
  restored.animals[0].defeated = true;
  assert.ok(C.advance(restored, meta));
  const rows = restored.threats.report.combat;
  assert.deepEqual(rows.find(row => row.id === pike.id), { id: pike.id, name: pike.name, damage: 12, combos: 1 });
  assert.equal(rows.find(row => row.id === shooter.id).openings, 1);
});

test('a focused pike attacks the ordered enemy and changing focus does not reset recovery', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [fighter, ...others] = state.colonists, center = C.home;
  for (const person of others) person.dead = true;
  for (let x = -2; x <= 2; x++) state.tiles[center + x] = { type: 'grass', variant: 0 };
  Object.assign(fighter, { pos: center, from: center, gear: 'pike' });
  assert.ok(C.setDraft(state, fighter.id, true));
  const wolf = (id, pos) => ({ id, kind: 'wolf', pos, from: pos, origin: pos, hp: 30, staggerUntil: 100 });
  const first = wolf(502, center + 2), second = wolf(503, center - 2);
  state.animals = [first, second];
  state.threats.next = state.incidents.next = 10000;
  assert.ok(C.orderTactic(state, fighter.id, second.id));
  state.pause = false;
  for (let n = 0; n < 2; n++) assert.ok(C.advance(state, meta));
  assert.equal(first.hp, 30);
  assert.equal(second.hp, 26);
  const readyAt = Math.ceil(fighter.combatReadyAt);
  assert.ok(C.orderTactic(state, fighter.id, first.id));
  while (state.tick < readyAt - 1) assert.ok(C.advance(state, meta));
  assert.equal(first.hp, 30);
  assert.ok(C.advance(state, meta));
  assert.equal(first.hp, 26);
  assert.ok(C.orderTactic(state, fighter.id, first.id));
  assert.equal(fighter.combatFocus, undefined);
});

test('a staff prepares the ordered cast across saves, then heals its chosen ally and enters recovery', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [healer, wounded, chosen] = state.colonists, center = C.home;
  for (let x = -2; x <= 4; x++) state.tiles[center + x] = { type: 'grass', variant: 0 };
  Object.assign(healer, { pos: center, from: center, gear: 'staff' });
  Object.assign(wounded, { pos: center - 2, from: center - 2, hp: 52 });
  Object.assign(chosen, { pos: center + 3, from: center + 3, hp: 74, energy: 55 });
  healer.perks.push('mendingLight');
  for (const person of state.colonists) assert.ok(C.setDraft(state, person.id, true));
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  state.tiles[center + 2].type = 'wall';
  assert.equal(C.orderTactic(state, healer.id, chosen.id), false);
  state.tiles[center + 2].type = 'grass';
  assert.ok(C.orderTactic(state, healer.id, chosen.id));
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.ok(C.takeEffects(state).some(event => event.kind === 'staffReady' && event.actor === healer.id));
  assert.ok(chosen.hp < 75);
  const restored = C.unpackState(JSON.parse(JSON.stringify(C.packState(state))));
  assert.ok(C.advance(restored, meta));
  const [caster, injured, patient] = restored.colonists;
  assert.ok(patient.hp > 85 && patient.energy > chosen.energy + 4);
  assert.ok(injured.hp < 54);
  assert.ok(C.takeEffects(restored).some(event => event.staff && event.pos === patient.pos));
  assert.ok(C.tacticalStatus(restored, caster).remaining > 0);
  assert.equal(C.orderTactic(restored, caster.id, injured.id), false);

  state.tiles[center + 2].type = 'wall';
  assert.ok(C.advance(state, meta));
  assert.equal(healer.staffCast, undefined);
  assert.ok(chosen.hp < 75);
  assert.equal(C.takeEffects(state).some(event => event.staff), false);
});

test('the between-run shield unlock adds its signature to later combat offers', () => {
  function firstOffer(meta) {
    const state = C.create(711, meta), [fighter, ...others] = state.colonists;
    for (const person of others) person.dead = true;
    fighter.pos = fighter.from = C.home;
    fighter.gear = 'buckler';
    fighter.perks.push(...C.perks.filter(perk => perk.job === 'combat' && !perk.repeatable && perk.id !== 'interpose').map(perk => perk.id));
    fighter.skills.combat.xp = C.xpTarget(1) - 1;
    C.setDraft(state, fighter.id, true);
    const pos = C.home + 1;
    state.tiles[C.home].type = state.tiles[pos].type = 'grass';
    state.animals = [{ id: 42, kind: 'wolf', pos, from: pos, origin: pos, hp: 60 }];
    state.pause = false;
    for (let i = 0; i < 2; i++) assert.ok(C.advance(state, meta));
    assert.equal(state.offers[0].job, 'combat');
    return state.offers[0].cards;
  }
  const meta = C.emptyMeta();
  assert.ok(!firstOffer(meta).includes('interpose'));
  meta.embers = 3;
  assert.ok(C.unlock(meta, 'interpose'));
  assert.ok(firstOffer(meta).includes('interpose'));
});

test('landmarks can be restored into an old save without changing terrain or RNG', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const s = C.create(seed);
    const terrain = JSON.stringify(s.tiles);
    const rng = s.rng;
    delete s.trails;
    C.prepareTrails(s);
    assert.equal(JSON.stringify(s.tiles), terrain);
    assert.equal(s.rng, rng);
    assert.equal(new Set(s.trails.locations.map(entry => entry.pos)).size, 3);
    for (const site of s.trails.locations) {
      assert.equal(C.journeyQuote(s, site.id, 0, 'careful').reason, '');
      assert.equal(C.setOrder(s, site.pos, 'wall'), false);
    }
  }
});

test('outing leaves the camp, restores in the encounter and brings loot home once', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  s.pause = false;
  assert.ok(C.sendJourney(s, 'landing', 0, 'quick'));
  assert.equal(s.stock.food, 13);
  assert.equal(C.sendJourney(s, 'grove', 1, 'quick'), false);
  until(s, meta, current => current.event === 'journey');
  assert.equal(C.campCrew(s).length, 2);
  assert.equal(s.trails.active.stage, 'encounter');
  const saved = JSON.parse(JSON.stringify(s));
  assert.ok(C.chooseEvent(s, 0));
  assert.ok(C.chooseEvent(saved, 0));
  assert.equal(s.trails.active.stage, 'returning');
  assert.equal(s.trails.completed.length, 0);
  until(s, meta, current => current.trails.active === null);
  until(saved, C.emptyMeta(), current => current.trails.active === null);
  assert.deepEqual(saved, s);
  assert.deepEqual(s.trails.completed[0].loot, { wood: 9, food: 4 });
  assert.equal(C.campCrew(s).length, 3);
  assert.equal(C.sendJourney(s, 'landing', 0, 'quick'), false);
  assert.equal(s.colonists[0].skills.forage.xp, 5);
});

test('scout preparation lowers risk and recalling before departure refunds provisions', () => {
  const meta = C.emptyMeta();
  meta.unlocked.push('scout');
  const s = C.create(711, meta, { profession: 'scout' });
  const risk = T.routes.landing.choices[1];
  assert.equal(T.odds(risk, 'quick', s.colonists[0]), .45);
  assert.equal(T.odds(risk, 'careful', s.colonists[2]), .05);
  assert.ok(C.sendJourney(s, 'landing', 4, 'careful'));
  assert.equal(s.stock.food, 11);
  assert.ok(C.recallJourney(s));
  assert.equal(s.stock.food, 16);
  assert.equal(s.trails.completed.length, 0);
  assert.equal(C.recallJourney(s), false);
});

test('trail perks change provisions, travel time and the displayed loot', () => {
  const s = C.create(711);
  const guide = s.colonists[0];
  const normal = C.journeyQuote(s, 'landing', guide.id, 'quick');
  guide.perks.push('pack', 'trailmark', 'trailfood');
  const perked = C.journeyQuote(s, 'landing', guide.id, 'quick');
  assert.equal(perked.food, normal.food - 1);
  assert.ok(perked.steps < normal.steps);
  assert.deepEqual(T.spoils(T.routes.landing.choices[0], guide), { wood: 9, food: 8 });
});

test('a completed pantry reduces flood losses and opens more protected food storage', () => {
  const bare = C.create(711);
  const protectedCamp = JSON.parse(JSON.stringify(bare));
  protectedCamp.tiles[C.home - C.W].type = 'pantry';
  for (const s of [bare, protectedCamp]) {
    s.event = 'flood';
    s.stock.wood = 7;
    assert.equal(C.chooseEvent(s, 0), false);
    assert.ok(C.chooseEvent(s, 1));
  }
  assert.equal(bare.stock.food, 8);
  assert.equal(protectedCamp.stock.food, 14);
  assert.equal(C.protectedFood(protectedCamp), C.protectedFood(bare) + 16);
});

test('herb garden refills medicine and awards healer experience', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const pos = C.home - C.W;
  const c = s.colonists[2];
  s.tiles[pos].type = 'herbs';
  s.tiles[pos].ready = 0;
  c.pos = pos;
  c.task = { job: 'herbs', pos, path: [], work: 4 };
  s.pause = false;
  assert.ok(C.advance(s, meta));
  assert.equal(s.stock.meds, 3);
  assert.equal(c.skills.heal.xp, 2);
  assert.ok(s.tiles[pos].ready > s.tick);
});

test('the signal tower requires a lens and rescue is optional after the first winter', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const position = C.home - C.W;
  assert.match(C.buildRestriction(s, 'beacon'), /линза/);
  assert.equal(C.setOrder(s, position, 'beacon'), false);
  s.trails.completed.push({ site: 'ridge', guide: 'Ива', loot: { meds: 3 } });
  const wooded = C.home - 2 * C.W;
  s.tiles[wooded] = { type: 'tree', variant: 0 };
  assert.ok(C.setOrder(s, wooded, 'beacon'));
  assert.equal(C.setOrder(s, position, 'beacon'), false);
  assert.ok(C.setOrder(s, wooded, null));
  assert.ok(C.setOrder(s, position, 'beacon'));
  assert.equal(C.setOrder(s, C.home + C.W - 1, 'beacon'), false);
  s.tiles[position].type = 'beacon';
  delete s.tiles[position].order;
  assert.equal(C.lightSignal(s), false);
  s.tick = 15 * C.DAY;
  s.stock.food = 50;
  assert.ok(C.lightSignal(s));
  assert.equal(s.stock.wood, 10);
  assert.equal(C.sendJourney(s, 'grove', 1, 'quick'), false);
  assert.equal(C.evacuate(s, meta), false);
  s.pause = false;
  until(s, meta, current => C.signalStatus(current).arrived);
  assert.equal(s.result, null);
  assert.equal(s.event, null);
  assert.ok(s.incidents.next > s.signal.due);
  assert.equal(meta.runs, 0);
  assert.ok(C.advance(s, meta));
  assert.ok(C.evacuate(s, meta));
  assert.equal(s.result.ending, 'rescue');
  assert.equal(s.result.survived, 16);
  assert.equal(meta.wins, 1);
  assert.equal(meta.rescues, 1);
  assert.equal(meta.history[0].ending, 'rescue');
});

test('sending a signal does not award a rescue if the camp dies before help arrives', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  s.tiles[C.home - C.W].type = 'beacon';
  s.trails.completed.push({ site: 'ridge', guide: 'Ива', loot: { meds: 3 } });
  s.tick = 8 * C.DAY;
  assert.ok(C.lightSignal(s));
  s.tick = s.signal.due - 1;
  s.stock.food = 0;
  for (const c of s.colonists) { c.hp = 1; c.hunger = 100; }
  s.pause = false;
  assert.ok(C.advance(s, meta));
  assert.equal(s.result.ending, 'lost');
  assert.equal(meta.rescues, 0);
});

test('washed-out bridge blocks the trail until the queued repair reconnects it', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  s.event = 'flood';
  assert.ok(C.chooseEvent(s, 1));
  const crossing = s.tiles.findIndex(tile => tile.type === 'wreck');
  assert.ok(crossing >= 0);
  assert.match(C.journeyQuote(s, 'landing', 0, 'quick').reason, /перекрыт/);
  assert.ok(C.setOrder(s, crossing, 'repair'));
  s.focus = 'build'; s.pause = false;
  until(s, meta, current => current.tiles[crossing].type === 'bridge');
  assert.equal(C.journeyQuote(s, 'landing', 0, 'quick').reason, '');
  assert.ok(s.log.some(entry => entry.text.includes('Мостки восстановлены')));
});

test('a hut from an older save can still be damaged and repaired', () => {
  const meta = C.emptyMeta();
  meta.unlocked.push('severe');
  const s = C.create(711, meta, { mode: 'severe' });
  s.tiles[C.home - C.W - 1].type = 'hut';
  s.tick = 6 * C.DAY;
  s.pause = false;
  s.event = 'gale';
  assert.ok(C.chooseEvent(s, 1));
  assert.equal(C.shelters(s), 1);
  const suggestion = C.campSuggestion(s);
  assert.equal(suggestion.type, 'mend');
  assert.ok(C.setOrder(s, suggestion.pos, suggestion.type));
  assert.equal(C.settlementReport(s).bedsQueued, 1);
  until(s, meta, current => C.shelters(current) === 2);
});

test('map codes round-trip and preserve the terrain and landmarks across scenarios', () => {
  for (const seed of [0, 711, 827594328, 0xffffffff]) {
    const code = C.codeFor(seed);
    assert.equal(C.seedFromCode(code.toLowerCase()), seed);
    const original = C.create(seed);
    const copy = C.create(C.seedFromCode(code), C.emptyMeta(), { mode: 'gentle' });
    assert.deepEqual(copy.tiles, original.tiles);
    assert.deepEqual(copy.trails.locations, original.trails.locations);
    assert.ok(copy.stock.food > original.stock.food);
  }
  assert.equal(C.seedFromCode('ZZZZZZZ'), null);
  assert.equal(C.seedFromCode('XR 19'), null);
});

test('unlocked starts place the crossing in different locations and retain a route to the river landing', () => {
  const meta = C.emptyMeta();
  meta.unlocked.push('wagon', 'orchard');
  for (const [scenario, row] of [['standard', 12], ['wagon', 10], ['orchard', 14]]) {
    for (const seed of [711, 12, 0xffffffff]) {
      const state = C.create(seed, meta, { scenario });
      const crossing = state.tiles.findIndex(tile => tile.type === 'bridge');
      assert.equal(Math.floor(crossing / C.W), row);
      assert.equal(C.journeyQuote(state, 'landing', 0, 'quick').reason, '');
      state.event = 'flood';
      assert.ok(C.chooseEvent(state, 1));
      assert.equal(state.tiles[crossing].type, 'wreck');
      assert.equal(C.journeyQuote(state, 'landing', 0, 'quick').reason, 'Путь к тропе перекрыт.');
      assert.ok(C.setOrder(state, crossing, 'repair'));
    }
  }
});

test('a post-thaw settlement needs accessible dry stores and two continuous days of stability', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  assert.equal(C.startSettlement(s), false);
  const plan = roomLayout(['bed', 'bed', 'bed', 'grass', 'grass', 'grass'], 5);
  for (const { pos, type } of plan) s.tiles[pos] = { type, variant: 0 };
  const door = plan.find(cell => cell.type === 'door').pos;
  const pantry = plan.find(cell => cell.type === 'grass').pos;
  s.tick = C.DAY * C.WINTER_DAYS;
  s.threats.next = s.incidents.next = 10000;
  s.animals = [];
  s.stacks = [{ pos: C.home, key: 'food', amount: 72 }];
  s.stock.food = 72;
  assert.equal(C.settlementStatus(s).pantry, 0, 'food outside the room is exposed');
  assert.equal(C.settlementStatus(s).ready, false);
  s.stacks.push({ pos: pantry, key: 'jerky', amount: 60 });
  s.stock.food += 60;
  assert.equal(C.settlementStatus(s).pantry, 60);
  assert.equal(C.settlementStatus(s).ready, true);
  assert.ok(C.startSettlement(s));
  assert.equal(C.startSettlement(s), false);
  s.pause = false;
  assert.ok(C.advance(s, meta));
  assert.equal(C.settlementStatus(s).stable, 1);
  s.tiles[door].type = 'grass';
  assert.ok(C.advance(s, meta));
  assert.equal(C.settlementStatus(s).stable, 0);
  assert.equal(C.settlementStatus(s).pantry, 0);
  assert.equal(C.settle(s, meta), false);
  s.tiles[door].type = 'door';
  assert.ok(C.advance(s, meta));
  assert.equal(C.settlementStatus(s).stable, 0);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(restored);
  const since = restored.homestead.since;
  for (let i = 1; i < C.DAY * 2; i++) assert.ok(C.advance(restored, meta));
  assert.equal(C.settlementStatus(restored).completedAt, undefined);
  assert.ok(C.advance(restored, meta));
  assert.equal(C.settlementStatus(restored).completedAt, since + C.DAY * 2);
  assert.equal(restored.result, null, 'the player can keep living in the valley');
  assert.ok(C.advance(restored, meta));
  assert.ok(C.settle(restored, meta));
  assert.equal(restored.result.ending, 'settled');
  assert.equal(meta.wins, 1);
  assert.equal(meta.rescues, 0);
  assert.equal(meta.history[0].ending, 'settled');
  C.expandSave(restored);
  assert.equal(restored.result.ending, 'settled');
});

test('a trade envoy transfers physical cargo only after travelling to camp and returns with payment', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const valley = C.prepareFactions(state), group = valley.groups[0];
  valley.groups = [group];
  group.pos = camp + 6;
  group.met = true;
  group.food = 25;
  group.members.forEach((person, i) => { person.pos = person.from = group.pos + i; });
  for (let x = 0; x <= 8; x++) state.tiles[camp + x] = { type: 'grass', variant: 0 };
  state.animals = []; state.piles = [];
  state.threats.next = state.incidents.next = 10000;
  const paid = state.stock.wood, groupWood = group.wood;
  assert.equal(C.factionTrade(state, group).reason, '');
  assert.ok(C.factionAction(state, group.id, 'trade'));
  assert.equal(state.stock.wood, paid - 5);
  assert.equal(group.wood, groupWood);
  assert.equal(group.food, 19);
  assert.equal(state.piles.some(pile => pile.key === 'grain'), false);
  assert.equal(C.factionAction(state, group.id, 'trade'), false);
  const restored = C.unpackState(JSON.parse(JSON.stringify(C.packState(state))));
  const trader = restored.valley.groups[0];
  restored.pause = false;
  for (const person of restored.colonists) for (const job of Object.keys(C.workTypes)) C.setWorkPriority(restored, person.id, job, 0);
  until(restored, meta, () => trader.visit?.delivered, 25);
  assert.ok(restored.piles.some(pile => pile.key === 'grain' && pile.amount === 6 && pile.pos === camp));
  assert.equal(trader.wood, groupWood);
  assert.equal(trader.reputation, 8);
  until(restored, meta, () => !trader.visit, 25);
  assert.equal(trader.wood, groupWood + 5);
});

test('a builder who secured the crossing meets the caravan at a later encounter', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state), bridge = camp + 1;
  state.tiles[bridge] = { type: 'bridge', variant: 0 };
  state.stock.wood = 30;
  state.animals = [];
  state.event = 'flood';
  state.incidents.active = { kind: 'flood', target: bridge, wood: 6 };
  state.threats.next = 10000;
  assert.ok(C.chooseEvent(state, 0));
  const [deed] = state.incidents.followups;
  assert.equal(deed.pos, bridge);
  state.tick = deed.after - 1;
  state.incidents.next = deed.after;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  const incident = C.describeIncident(state);
  assert.equal(incident.title, 'Снова через реку');
  assert.equal(incident.people[0].id, deed.actor);
  assert.ok(C.chooseEvent(state, 0));
  assert.ok(state.piles.some(pile => pile.pos === bridge && pile.key === 'grain' && pile.amount === 4));
});

test('a road station observes a saved courier, two different requests and a second-winter delivery', () => {
  const meta = Sim.emptyMeta(), state = Sim.create(711, meta, { scenario: 'pioneers' });
  const E = Sim.forMap(state.mapVersion), camp = E.campPosition(state), cell = (x, y) => camp + x + y * E.W;
  const warehouseCells = [cell(0, -2), cell(1, -2), cell(2, -2)];
  for (let y = -4; y <= 0; y++) for (let x = -2; x <= 8; x++) {
    let type = 'grass';
    if (x >= -1 && x <= 3 && y < 0 && (x === -1 || x === 3 || y === -4 || y === -1)) type = x === 0 && y === -1 ? 'door' : 'wall';
    state.tiles[cell(x, y)] = { type, variant: 0 };
  }
  for (const group of state.valley.groups) {
    if (group.id === 0 || group.id === 2) group.pos = cell(group.id + 4, 0);
    else group.disbanded = true;
  }
  state.ferry = { joinedAt: 0 };
  state.tick = E.DAY * E.WINTER_DAYS;
  state.threats.next = state.incidents.next = 100000;
  state.animals = [];
  state.piles = [];
  E.queuePlacement(state, warehouseCells, 'stockpile');
  state.stacks = [{ pos: warehouseCells[0], key: 'grain', amount: 24 }, { pos: warehouseCells[1], key: 'wood', amount: 8 },
    { pos: warehouseCells[2], key: 'meds', amount: 5 }];
  Object.assign(state.stock, { food: 110, wood: 8, meds: 5 });
  const [warehouse] = E.stationWarehouses(state);
  assert.ok(E.assignStation(state, warehouse.id));
  assert.ok(E.answerStation(state, true));
  assert.equal(E.stationStatus(state).courier.pos, cell(4, 0));
  assert.equal(E.stationStatus(state).delivered, 0);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  restored.pause = false;
  const waitFor = (condition, limit) => {
    for (let i = 0; i < limit && !condition(); i++) assert.ok(E.advance(restored, meta));
    const { handling, delivered, promise, winterDelivery } = E.stationStatus(restored);
    assert.ok(condition(), JSON.stringify({ handling, delivered, courier: promise?.courier.pos, winterDelivery }));
  };
  waitFor(() => E.stationStatus(restored).receipts.ridge === 1, 21);
  assert.equal(restored.stacks.find(stack => stack.key === 'grain').amount, 16);
  waitFor(() => !restored.roadStation.returning, 15);
  restored.tick = restored.roadStation.readyAt;
  assert.ok(E.answerStation(restored, true));
  waitFor(() => E.stationStatus(restored).receipts.quarry === 1, 21);
  assert.equal(restored.stacks.find(stack => stack.key === 'meds').amount, 3);
  assert.equal(E.finishStation(restored, meta), false);
  waitFor(() => !restored.roadStation.returning, 15);
  restored.tick = E.DAY * 28;
  const grain = restored.stacks.find(stack => stack.pos === warehouseCells[0] && stack.key === 'grain');
  if (grain) grain.amount += 12;
  else restored.stacks.push({ pos: warehouseCells[0], key: 'grain', amount: 12 });
  restored.stock.food += 12;
  assert.ok(E.answerStation(restored, true));
  waitFor(() => restored.roadStation.completedAt !== undefined, 23);
  assert.equal(E.day({ tick: restored.roadStation.winterDelivery }), 29);
  assert.ok(E.finishStation(restored, meta));
  assert.deepEqual(meta.history[0].station, { ridge: 2, quarry: 1, missed: 0, winterDelivery: restored.tick });
});

test('winter gate and archive support old metadata, bounded history and a harder forecast', () => {
  const meta = { embers: 9, runs: 4, wins: 0, best: 0, unlocked: [] };
  assert.equal(C.create(711, meta, { mode: 'severe' }).mode, 'valley');
  assert.ok(C.unlock(meta, 'severe'));
  const s = C.create(711, meta, { mode: 'severe' });
  assert.equal(s.mode, 'severe');
  assert.equal(C.settlementReport(s).outlook[2].weather, 'cold');
  s.tick = C.DAY * 8;
  assert.ok(C.finish(s, meta));
  assert.equal(s.result.embers, 5);
  assert.equal(meta.history[0].number, 5);
  assert.equal(meta.history[0].mode, 'severe');
  assert.equal(C.finish(s, meta), false);
  for (let i = 0; i < 26; i++) C.finish(C.create(i, meta), meta);
  assert.equal(meta.history.length, 24);
  assert.equal(meta.history[0].seed, 25);
  assert.equal(meta.history.at(-1).seed, 2);
});

test('forecast directs new colonies to walls and sleeping spots and keeps food suggestions', () => {
  const s = C.create(711);
  const starting = C.settlementReport(s);
  assert.equal(starting.foodPerDay, 9);
  assert.equal(starting.nextCold, 4);
  assert.equal(C.campSuggestion(s).type, 'wall');
  const plan = roomLayout(Array(3).fill('sleepSpot'), 5);
  for (const {pos, type} of plan) s.tiles[pos].type = type === 'sleepSpot' || !type ? 'grass' : type;
  assert.equal(C.campSuggestion(s).type, 'sleepSpot');
  for (const {pos, type} of plan) if (type === 'sleepSpot') assert.ok(C.setOrder(s, pos, type));
  assert.equal(C.campSuggestion(s).type, 'plot');
  s.scenario = 'pioneers';
  const field = C.campSuggestion(s);
  assert.equal(field.type, 'field');
  assert.equal(C.queuePlacement(s, [field.pos], field.type), 1);
  assert.equal(C.fieldDirectory(s).length, 1);
});

test('the camp forecast compares indoor beds and food reserves with frost and harvest', () => {
  const s = C.create(711, C.emptyMeta(), { scenario: 'pioneers' });
  const camp = C.campPosition(s);
  s.tiles[camp - 2] = { type: 'sleepSpot', variant: 0 };
  const growing = camp + 1;
  s.tiles[growing] = { type: 'field', variant: 0, ready: 50 };
  s.tiles[growing + 1] = { type: 'field', variant: 0, ready: 70 };
  s.tiles[growing + 2] = { type: 'field', variant: 0 };
  s.stock.food = 2;
  for (const person of s.colonists) assert.ok(C.setWorkPriority(s, person.id, 'build', 0));
  const forecast = C.campReadiness(s);
  assert.deepEqual(forecast.harvest, { pos: growing, remaining: 50 });
  assert.equal(forecast.frostDay, 4);
  assert.equal(forecast.frostIn, C.DAY * 3);
  assert.equal(forecast.shelterMissing, 3);
  assert.equal(forecast.outdoorBeds, 1);
  assert.equal(forecast.builders, false);
  assert.equal(forecast.farmers, true);
  assert.equal(forecast.foodGap, true);
  assert.ok(forecast.remainingFood < forecast.harvest.remaining);
  s.stock.food = 30;
  assert.equal(C.campReadiness(s).foodGap, false);
  s.tick = C.DAY * 3 - 12;
  s.stock.food = 6;
  s.tiles[growing] = { type: 'field', variant: 0, cropStart: s.cropClock, cropNeed: 260 };
  const beforeFrost = C.campReadiness(s);
  assert.equal(beforeFrost.remainingFood, 27, 'rations run out faster once the cold starts');
  assert.equal(C.cropStatus(s, s.tiles[growing]).remaining, 32, 'frost slows a crop that is already growing');
});

test('doctor and patient meet at the infirmary before consuming medicine', () => {
  const meta = C.emptyMeta();
  meta.unlocked.push('medic');
  const s = C.create(711, meta, { profession: 'medic' });
  const clinic = C.home - C.W * 2;
  s.tiles[clinic].type = 'infirmary';
  const [patient, , doctor] = s.colonists;
  patient.pos = C.home + C.W * 2 - 1;
  patient.hp = 77; patient.sick = 45;
  s.pause = false;
  assert.ok(C.advance(s, meta));
  assert.equal(patient.task.job, 'recover');
  assert.equal(doctor.task.job, 'heal');
  assert.equal(doctor.task.clinic, true);
  assert.equal(s.stock.meds, 2);
  assert.notEqual(patient.pos, doctor.task.pos);
  const beforeCare = JSON.parse(JSON.stringify(s));
  until(s, meta, current => current.stock.meds === 1, 35);
  assert.equal(patient.sick, 0);
  assert.equal(patient.task, null);
  assert.equal(C.distance(patient.pos, doctor.pos), 1);
  assert.equal(C.bond(s, patient, doctor), 2);
  assert.ok(C.sendJourney(beforeCare, 'ridge', doctor.id, 'quick'));
  assert.ok(C.advance(beforeCare, C.emptyMeta()));
  assert.notEqual(beforeCare.colonists[0].task?.job, 'recover');
});

test('a reduced ration saves one camp meal, lowers morale and updates the forecast', () => {
  const meta = C.emptyMeta(), full = C.create(711, meta);
  full.pause = false; full.tick = 15;
  const light = JSON.parse(JSON.stringify(full));
  assert.ok(C.setRations(light, 'light'));
  assert.ok(C.advance(full, meta));
  assert.ok(C.advance(light, meta));
  assert.equal(light.stock.food, full.stock.food + 3);
  assert.ok(light.colonists[0].mood < full.colonists[0].mood);
  assert.equal(C.settlementReport(light).foodPerDay, 6);
  assert.ok(C.setRations(light, 'full'));
  assert.equal(C.settlementReport(light).foodPerDay, 9);
});

test('independent wall and furniture orders clear trees and finish a bedroom', () => {
  for (const seed of [711, 8, 15, 32, 35, 0xffffffff]) {
    const meta = C.emptyMeta(), s = C.create(seed, meta);
    const plan = roomLayout(['bed', 'bed']);
    s.tiles[plan[0].pos].type = 'tree';
    s.tiles[plan[2].pos].type = 'tree';
    assert.equal(plan.length, 16);
    queueRoomParts(s, plan);
    assert.equal(s.stock.wood, 18);
    assert.equal(C.indoorBeds(s).length, 0);
    s.pause = false;
    const finish = (check, limit) => until(s, meta, live => {
      if (live.event === 'traveler') assert.ok(C.chooseEvent(live, 1));
      return check(live);
    }, limit);
    finish(live => plan.every(({pos}) => !live.tiles[pos].order), 140);
    assert.deepEqual(C.indoorBeds(s), plan.filter(cell => cell.type === 'bed').map(cell => cell.pos));
    for (const {pos, type} of plan) if (type === 'bed') assert.ok(C.setOrder(s, pos, 'floor'));
    finish(live => plan.filter(cell => ['bed', 'floor'].includes(cell.type)).every(({pos}) => live.tiles[pos].floor), 70);
    assert.equal(C.shelters(s), 2);
  }
});

test('the empty landing has shelter, storage and a winter-sized growing area before the first frost', () => {
  for (const seed of [711, 13, 35, 72]) {
    const meta = C.emptyMeta(), s = C.create(seed, meta, { scenario: 'pioneers' });
    assert.equal(C.shelters(s), 0);
    assert.equal(C.landingPlan(s).done, 0);
    const campsites = roomLayout(['sleepSpot', 'sleepSpot', 'sleepSpot'], 5);
    for (const type of C.legacyBuildings) {
      assert.equal(C.buildings(s, type), 0);
      assert.equal(C.setOrder(s, C.home - C.W, type), false);
    }
    queueRoomParts(s, campsites);
    assert.equal(C.shelters(s), 0);
    const fieldsNeeded = C.landingPlan(s).targetFields;
    const cropsByCamp = [C.home + C.W - 1, C.home + 2 * C.W, C.home + 2 * C.W - 1, C.home + 3 * C.W];
    assert.equal(C.queuePlacement(s, cropsByCamp, 'field'), fieldsNeeded);
    const zones = s.tiles.flatMap((tile, pos) => C.distance(C.home, pos) === 4 && tile.type === 'grass' ? [pos] : []);
    assert.equal(C.queuePlacement(s, C.placementCells(s, zones, 'stockpile').slice(0, 3), 'stockpile'), 3);
    assert.equal(s.stock.wood, 32);
    s.pause = false;
    until(s, meta, () => C.landingPlan(s).done === 3, C.DAY * 3 - 1);
    const fields = s.tiles.filter(tile => tile.type === 'field');
    const planted = fields.map(tile => tile.cropStart);
    until(s, meta, () => fields.some((tile, i) => tile.cropStart > planted[i]), C.DAY * 3);
  }
});

test('visible starter supplies move to a designated stockpile and survive a reload in transit', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta, { scenario: 'pioneers' });
  const initial = { ...state.stock };
  assert.equal(state.stacks.length, 3);
  assert.equal(new Set(state.stacks.map(stack => stack.pos)).size, 3);
  for (const { key, amount } of state.stacks) assert.equal(amount, initial[key]);
  for (const person of state.colonists) {
    for (const job of Object.keys(C.workTypes)) if (job !== 'haul') C.setWorkPriority(state, person.id, job, 0);
  }
  const cells = [C.home + C.W - 1, C.home + C.W + 1, C.home + 2 * C.W + 1];
  assert.equal(C.queuePlacement(state, cells, 'stockpile'), 3);
  state.pause = false;
  until(state, meta, s => s.colonists.some(person => person.carry));
  const restored = JSON.parse(JSON.stringify(state));
  C.expandSave(restored);
  until(restored, meta, s => s.stacks.length === 3 && s.stacks.every(stack => cells.includes(stack.pos)) &&
    s.colonists.every(person => !person.carry));
  assert.equal(restored.stock.wood, initial.wood);
  assert.equal(restored.stock.meds, initial.meds);
  for (const { key, amount } of restored.stacks) assert.equal(amount, restored.stock[key]);
});

test('old bonfires become buildable ground and a cold night does not consume lumber', () => {
  const meta = C.emptyMeta(), map = Sim.forMap(3);
  const state = Sim.create(711, meta, { scenario: 'pioneers' });
  const camp = map.campPosition(state);
  Object.assign(state.tiles[camp], { type: 'fire', floor: true, variant: 5 });
  state.fuel = false;
  state.tick = 33;
  state.weather = 'cold';
  const old = Sim.unpackState(Sim.packState(state));
  map.expandSave(old);
  assert.equal(old.tiles[camp].type, 'grass');
  assert.equal(old.tiles[camp].floor, true);
  assert.equal(old.fuel, undefined);
  assert.deepEqual(old.stacks, state.stacks);
  const lumber = old.stock.wood;
  old.pause = false;
  assert.ok(map.advance(old, meta));
  assert.equal(old.stock.wood, lumber);
  assert.ok(map.setOrder(old, camp, 'bed'));
});

test('standalone shelves and hospital beds activate inside a hand-built room', () => {
  for (const type of ['shelf', 'hospitalBed']) {
    const meta = C.emptyMeta(), s = C.create(711, meta);
    s.stock.wood = 85;
    const plan = roomLayout(type === 'shelf' ? [type, undefined, type] : [type, type]);
    assert.equal(plan.length, 16);
    queueRoomParts(s, plan);
    s.pause = false;
    until(s, meta, () => plan.every(({pos}) => !s.tiles[pos].order), 88);
    const furnishing = C.indoorFurniture(s, type);
    assert.equal(furnishing.length, 2);
    assert.ok(furnishing.every(pos => !s.tiles[pos].floor));
    if (type === 'shelf') assert.equal(C.floodLoss(s), 2);
  }
});

test('dismantling an ordinary wall opens the room and removes its beds from shelter capacity', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const plan = roomLayout();
  for (const { pos, type } of plan) {
    s.tiles[pos].type = type === 'floor' ? 'grass' : type;
    s.tiles[pos].floor = type === 'bed' || type === 'floor';
  }
  assert.equal(C.indoorBeds(s).length, 2);
  const entrance = plan.find(cell => cell.type === 'door').pos;
  s.tiles[entrance].type = 'wall';
  assert.equal(C.indoorBeds(s).length, 0);
  assert.ok(C.setOrder(s, entrance, 'door'));
  s.pause = false;
  until(s, meta, live => live.tiles[entrance].type === 'door', 35);
  assert.equal(C.indoorBeds(s).length, 2);
  const wall = plan[1].pos;
  assert.equal(s.tiles[wall].type, 'wall');
  assert.ok(C.setOrder(s, wall, 'dismantle'));
  s.pause = false;
  until(s, meta, live => live.tiles[wall].type === 'grass', 40);
  assert.equal(C.indoorBeds(s).length, 0);
  assert.equal(C.shelters(s), 0);
});

test('doors open before a settler crosses and respect the saved hold-open setting', () => {
  const meta = C.emptyMeta(), engine = Sim.forMap(3);
  let state = engine.create(711, meta, { scenario: 'pioneers' });
  const origin = state.camp, door = origin - engine.W, far = door - engine.W;
  state.tiles[door].type = 'door';
  const prepare = (from, pos) => {
    const person = state.colonists[0];
    person.pos = person.from = from;
    person.drafted = true;
    assert.ok(engine.orderMove(state, person.id, pos));
  };
  for (const person of state.colonists) person.drafted = true;
  state.animals = [];
  state.pause = false;
  const tile = () => state.tiles[door];
  const tick = () => assert.ok(engine.advance(state, meta));
  prepare(origin, far);
  assert.equal(engine.doorAmount(state, door, 0), 0);
  tick();
  assert.equal(state.colonists[0].pos, door);
  assert.equal(engine.settlerStride(state, state.colonists[0], .2), 0);
  assert.ok(engine.doorAmount(state, door, .2) > 0);
  assert.equal(engine.doorAmount(state, door, .3), 1);
  assert.ok(engine.takeEffects(state).some(event => event.kind === 'doorOpen'));
  tick();
  assert.equal(state.colonists[0].pos, far);
  assert.equal(tile().doorOpen, true);
  tick();
  assert.equal(engine.doorAmount(state, door, 0), 1);
  assert.equal(engine.doorAmount(state, door, 1), 0);
  assert.ok(engine.takeEffects(state).some(event => event.kind === 'doorClose'));

  assert.ok(engine.setDoorHold(state, door, true));
  tick();
  assert.equal(engine.doorAmount(state, door, 1), 0);
  prepare(far, origin);
  tick(); tick(); tick();
  state = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  tick();
  assert.equal(tile().doorHold, true);
  assert.equal(tile().doorOpen, true);
  assert.ok(engine.setDoorHold(state, door, false));
  tick();
  assert.equal(engine.doorAmount(state, door, 1), 0);
});

test('closed doors stop wolves and open exterior doors leak heat without removing shelter', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const plan = roomLayout();
  const bed = plan.find(cell => cell.type === 'bed').pos;
  const stove = plan.find(cell => cell.type === 'floor').pos + 1;
  const door = plan.find(cell => cell.type === 'door').pos;
  for (const { pos, type } of plan) s.tiles[pos].type = pos === stove ? 'stove' : type === 'floor' ? 'grass' : type;
  for (const [i, person] of s.colonists.entries()) {
    person.pos = person.from = i ? C.home + 6 + i : bed;
    person.drafted = true;
  }
  Object.assign(s.colonists[0], { hp: 90, task: { job: 'rest', pos: bed, path: [] } });
  s.animals = [];
  s.tick = 37;
  s.weather = 'cold';
  s.pause = false;
  const open = JSON.parse(JSON.stringify(s));
  open.tiles[door].doorOpen = true;
  assert.ok(C.setDoorHold(open, door, true));
  for (const state of [s, open]) assert.ok(C.advance(state, meta));
  assert.equal(C.shelters(s), C.shelters(open));
  assert.ok(s.colonists[0].hp > open.colonists[0].hp);

  for (const state of [s, open]) {
    const person = state.colonists[0];
    person.pos = person.from = door - C.W;
    state.tick = 39;
    const wolf = { id: 20, kind: 'wolf', pos: C.home, from: C.home, origin: C.home };
    state.animals = [wolf];
    assert.ok(C.advance(state, meta));
    assert.equal(wolf.pos === door, state === open);
  }
});

test('the dining comfort bonus requires a bench beside a sheltered table', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const plan = roomLayout(['table', 'bench', 'floor', 'floor']);
  for (const { pos, type } of plan) s.tiles[pos].type = type === 'floor' ? 'grass' : type;
  const outdoors = JSON.parse(JSON.stringify(s));
  outdoors.tiles[plan[1].pos].type = 'grass';
  const standing = JSON.parse(JSON.stringify(s));
  standing.tiles[plan.find(cell => cell.type === 'bench').pos].type = 'grass';
  for (const state of [s, outdoors, standing]) {
    state.tick = 15; state.pause = false;
    assert.ok(C.advance(state, meta));
  }
  assert.ok(s.colonists[0].mood > outdoors.colonists[0].mood + 2.9);
  assert.ok(s.colonists[0].mood > standing.colonists[0].mood + 2.9);
  assert.equal(s.stock.food, outdoors.stock.food);
});

test('the expanded map has accessible meadows, stone, ruins and fishing spots', () => {
  for (const seed of [711, 12, 0xffffffff]) {
    const s = C.create(seed);
    assert.equal(s.tiles.length, 96 * 72);
    assert.ok(s.tiles.some(tile => tile.type === 'pond'));
    assert.ok(s.tiles.some(tile => tile.type === 'reeds'));
    const actions = { meadow: 'gather', rocks: 'mine', ruin: 'salvage', pond: 'fish' };
    for (const site of C.landmarks) assert.ok(C.setOrder(s, C.landmarkPosition(site), actions[site.id]), site.id);
  }
});

test('frontier biomes form large regions with reachable work sites and seeded variation', () => {
  const shape = ['slate', 'willow', 'pinewood', 'upland'];
  for (const seed of [0, 711, 712, 0xffffffff]) {
    const state = C.create(seed);
    assert.deepEqual(C.create(seed).tiles, state.tiles);
    for (const biome of shape) assert.ok(state.tiles.filter(tile => tile.biome === biome).length > 80, biome);
    assert.ok(state.tiles.filter(tile => tile.biome === 'slate' && tile.type === 'rock').length > 30);
    assert.ok(state.tiles.filter(tile => tile.biome === 'willow' && tile.type === 'pond').length > 30);
    for (const [site, order] of [['highpass', 'mineIron'], ['willow', 'fish'], ['pinefen', 'mineCopper']]) {
      const pos = state.frontierSites[site];
      assert.ok(C.mapSites(state).some(entry => entry.id === site && entry.pos === pos));
      assert.ok(C.setOrder(state, pos, order), site);
    }
    assert.ok(state.animals.filter(animal => animal.kind === 'deer').length > 4);
  }
  assert.notDeepEqual(C.create(711).frontierSites, C.create(712).frontierSites);
});

test('settlers can pass through an occupied cell and stop on separate cells', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { scenario: 'pioneers' });
  const stop = C.campPosition(s), walk = stop - 1;
  for (const pos of [stop, stop - 1, walk, stop + 1, stop + C.W, stop - C.W]) s.tiles[pos] = { type: 'grass' };
  const [resident, first, second] = s.colonists;
  Object.assign(resident, { pos: stop, from: stop, drafted: true });
  Object.assign(first, { pos: walk, from: walk, drafted: true });
  Object.assign(second, { pos: stop + C.W, from: stop + C.W, drafted: true });
  assert.ok(C.orderMove(s, first.id, stop + 1));
  assert.ok(C.orderMove(s, second.id, stop));
  s.pause = false;
  assert.ok(C.advance(s, meta));
  assert.equal(resident.pos, stop);
  assert.notEqual(second.pos, stop);
  assert.equal(first.pos, stop);
  assert.ok(first.task.path.length);
  assert.ok(C.advance(s, meta));
  assert.equal(first.pos, stop + 1);
  assert.equal(new Set(s.colonists.map(person => person.pos)).size, s.colonists.length);
});

test('a group move reserves separate destinations and preserves the approach from each starting cell', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), stop = C.home + 4;
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 6; x++) state.tiles[C.home + y * C.W + x] = { type: 'grass' };
  for (const [index, person] of state.colonists.entries()) {
    person.pos = person.from = C.home + (index - 1) * C.W;
    person.drafted = true;
  }
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  const people = state.colonists;
  assert.equal(C.orderMoveGroup(state, people.map(person => person.id), stop), 3);
  const positions = people.map(person => person.task.pos);
  assert.ok(positions.includes(stop));
  assert.equal(new Set(positions).size, people.length);
  state.pause = false;
  while (people.some(person => person.task?.job === 'move')) {
    assert.ok(state.tick < 12);
    const previous = people.map(person => C.settlerPoint(state, person, 1));
    assert.ok(C.advance(state, meta));
    for (const [index, person] of people.entries()) assert.deepEqual(C.settlerPoint(state, person, 0), previous[index]);
  }
  assert.deepEqual(people.map(person => person.pos), positions);
});

test('a move crosses trees and furniture, pays once for adjacent obstacles and resumes a saved step', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [walker, ...others] = state.colonists;
  const start = C.home, end = start + 5;
  for (let x = -1; x <= 6; x++) {
    state.tiles[start + x - C.W] = { type: 'rock' };
    state.tiles[start + x + C.W] = { type: 'rock' };
  }
  for (const [x, type] of ['wall', 'grass', 'tree', 'kitchenPart', 'grass', 'boulder', 'grass', 'ironVein'].entries()) {
    state.tiles[start + x - 1] = { type };
  }
  for (const other of others) other.dead = true;
  Object.assign(walker, { pos: start, from: start, drafted: true });
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  C.setTempo(state, 'move', 1);
  assert.equal(C.orderMove(state, walker.id, start + 1), false);
  assert.equal(C.orderMove(state, walker.id, start + 2), false);
  assert.equal(C.findPath(state, start, end + 1), null);
  assert.ok(C.orderMove(state, walker.id, end));
  assert.deepEqual(walker.task.path, [1, 2, 3, 4, 5].map(x => start + x));
  state.pause = false;
  assert.ok(C.advance(state, meta));
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  C.expandSave(restored);
  const positions = [0];
  for (let tick = 2; tick <= 11; tick++) {
    assert.ok(C.advance(restored, meta));
    positions.push(restored.colonists[0].pos - start);
  }
  assert.deepEqual(positions, [0, 0, 0, 1, 2, 3, 3, 3, 3, 4, 5]);
});

test('a goat crosses two adjoining obstacles after a single locomotion delay', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), start = C.home + 10;
  for (let x = -1; x <= 4; x++) {
    state.tiles[start + x - C.W] = { type: 'rock' };
    state.tiles[start + x + C.W] = { type: 'rock' };
  }
  for (const [x, type] of ['wall', 'grass', 'tree', 'boulder', 'grass', 'wall'].entries()) {
    state.tiles[start + x - 1] = { type };
  }
  const goat = { id: 2, kind: 'goat', domestic: true, pos: start, from: start, origin: start };
  state.animals = [goat];
  for (const person of state.colonists) person.drafted = true;
  state.threats.next = state.incidents.next = 10000;
  state.pause = false;
  const positions = [];
  for (let tick = 1; tick <= 16; tick++) {
    assert.ok(C.advance(state, meta));
    if (tick % 3 === 1) positions.push(goat.pos - start);
  }
  assert.deepEqual(positions, [0, 0, 0, 1, 2, 3]);
});

test('local and hierarchical routes prefer a shorter walk in time around isolated obstacles', () => {
  for (const [mapVersion, length] of [[1, 8], [3, 32]]) {
    const state = Sim.create(711, Sim.emptyMeta(), { mapVersion }), map = Sim.forMap(mapVersion);
    const start = 25 * map.W + 24, end = start + length;
    for (let y = -1; y <= 2; y++) for (let x = -1; x <= length + 1; x++) {
      state.tiles[start + y * map.W + x] = { type: y === 0 || y === 1 ? 'grass' : 'wall' };
    }
    const tree = start + 4;
    state.tiles[tree].type = 'tree';
    const route = Sim.findPath(state, start, end);
    assert.ok(route?.length);
    assert.equal(route.at(-1), end);
    assert.equal(route.includes(tree), false);
  }
});

test('a steady walk keeps fractional speed across simulation ticks without predicting an unwalked cell', () => {
  for (const rate of [1.5, 1.3, .75, .3]) {
    const meta = C.emptyMeta(), state = C.create(711, meta), [walker, ...others] = state.colonists;
    for (let x = 0; x <= 20; x++) state.tiles[C.home + x] = { type: 'grass', variant: 0 };
    for (const other of others) other.dead = true;
    Object.assign(walker, { pos: C.home, from: C.home, drafted: true });
    state.animals = [];
    state.threats.next = state.incidents.next = 10000;
    C.setTempo(state, 'move', rate);
    assert.ok(C.orderMove(state, walker.id, C.home + 20));
    state.pause = false;
    let previous = C.settlerPoint(state, walker, 1)[0];
    for (let step = 1; step <= 10; step++) {
      assert.ok(C.advance(state, meta));
      const start = C.settlerPoint(state, walker, 0)[0], end = C.settlerPoint(state, walker, 1)[0];
      assert.equal(start, previous);
      assert.ok(end <= walker.pos % C.W);
      if (step > Math.ceil(1 / rate)) assert.ok(Math.abs(end - start - rate) < 1e-9, `${rate} at tick ${step}`);
      previous = end;
    }
  }
});

test('a settler keeps facing along the painted segment until reaching a waypoint turn', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [walker, ...others] = state.colonists;
  for (let y = 0; y <= 1; y++) for (let x = -2; x <= 3; x++) state.tiles[C.home + x + y * C.W] = { type: 'grass' };
  for (const other of others) other.dead = true;
  Object.assign(walker, { pos: C.home, from: C.home, drafted: true });
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  assert.ok(C.orderMove(state, walker.id, C.home + 2));
  assert.ok(C.orderMove(state, walker.id, C.home + C.W + 2, true));
  assert.ok(C.orderMove(state, walker.id, C.home + C.W - 2, true));
  state.pause = false;
  for (let step = 0; step < 3; step++) assert.ok(C.advance(state, meta));
  const approaching = C.settlerMotion(state, walker, .1);
  const turning = C.settlerMotion(state, walker, .6);
  assert.equal(approaching.point[0], C.home % C.W + 2);
  assert.ok(approaching.point[1] < Math.floor(C.home / C.W) + 1);
  assert.equal(approaching.facing, 1);
  assert.equal(turning.point[1], Math.floor(C.home / C.W) + 1);
  assert.ok(turning.point[0] < C.home % C.W + 2);
  assert.equal(turning.facing, -1);
});

test('a settler stops short of a newly occupied destination without retracing the cells just walked', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), stop = C.home + 2;
  const [runner, blocker, third] = state.colonists;
  for (let y = -1; y <= 1; y++) for (let x = 0; x <= 3; x++) state.tiles[C.home + y * C.W + x] = { type: 'grass' };
  Object.assign(runner, { pos: C.home, from: C.home, drafted: true, moveCredit: .5 });
  Object.assign(blocker, { pos: stop + C.W, from: stop + C.W, drafted: true });
  third.dead = true;
  state.animals = [];
  state.threats.next = state.incidents.next = 10000;
  assert.ok(C.orderMove(state, runner.id, stop));
  blocker.pos = blocker.from = stop;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  const cells = [runner.from, ...(runner.stepVia ?? []), runner.pos];
  assert.equal(new Set(cells).size, cells.length);
  assert.equal(runner.from, C.home);
  assert.equal(runner.pos, stop - 1);
  assert.deepEqual(C.settlerPoint(state, runner, 0), [C.home % C.W, Math.floor(C.home / C.W)]);
});

test('manual uprooting in a thicket works without cutting unmarked neighbors', () => {
  for (const plant of [{ type: 'grass', variant: 5 }, { type: 'tree', variant: 0 }]) {
    const meta = C.emptyMeta(), s = C.create(711, meta, { scenario: 'pioneers', colonyCount: 1 });
    const target = C.home - 3 * C.W, ring = [];
    s.stock.wood = 60;
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      const pos = target + y * C.W + x;
      if (pos !== target) ring.push(pos);
      s.tiles[pos] = { type: 'tree', variant: 0 };
    }
    s.tiles[target] = plant;
    assert.ok(C.orderFieldWork(s, [s.colonists[0].id], target, 'clearPlants'));
    s.pause = false;
    until(s, meta, live => !live.tiles[target].order, 40);
    assert.equal(C.plantJob(s.tiles[target]), null);
    assert.ok(ring.every(pos => s.tiles[pos].type === 'tree'));
  }
});

test('upgrading harvest orders to uproot leaves the ground clear and pays once', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { scenario: 'pioneers', colonyCount: 1 });
  const worker = s.colonists[0], tree = C.home - 2 * C.W, bush = tree + 1;
  for (const c of s.colonists) {
    C.setWorkPriority(s, c.id, 'haul', 0);
    if (c !== worker) C.setDraft(s, c.id, true);
  }
  s.stock.wood = 60;
  s.tiles[tree] = { type: 'tree', variant: 5 };
  s.tiles[bush] = { type: 'grass', variant: 5 };
  for (const pos of [tree, bush]) s.tiles[pos + C.W] = { type: 'grass', variant: 0 };
  assert.ok(C.orderFieldWork(s, [worker.id], tree, 'wood'));
  assert.ok(C.orderFieldWork(s, [worker.id], tree, 'clearPlants'));
  assert.ok(C.queuePlacement(s, [bush], 'berryArea'));
  assert.equal(C.queuePlacement(s, [tree, bush, bush], 'clearArea'), 1);
  s.pause = false;
  until(s, meta, live => !live.tiles[tree].order && !live.tiles[bush].order, 40);
  for (const pos of [tree, bush]) {
    assert.equal(s.tiles[pos].type, 'grass');
    assert.equal(C.plantJob(s.tiles[pos]), null);
    assert.equal(s.tiles[pos].regrow, undefined);
  }
  assert.deepEqual(s.piles.filter(item => [tree, bush].includes(item.pos)).map(item => [item.key, item.amount]).sort(),
    [['berries', 3], ['wood', 5]]);
});

test('a direct resource order assigns the selected worker and keeps the ordinary tile order', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), tree = C.home + 2, berries = C.home - 1;
  const [worker, other] = state.colonists;
  for (let x = -2; x <= 3; x++) state.tiles[C.home + x] = { type: 'grass', variant: 0 };
  state.tiles[tree].type = 'tree';
  state.tiles[berries].variant = 5;
  Object.assign(worker, { pos: C.home, from: C.home });
  Object.assign(other, { pos: C.home + 1, from: C.home + 1 });
  assert.deepEqual(C.fieldCommands(state, tree, [worker.id]).map(order => order.job), ['wood', 'clearPlants']);
  assert.deepEqual(C.fieldCommands(state, berries, [worker.id]).map(order => order.job), ['forage', 'clearPlants']);
  assert.ok(C.orderFieldWork(state, [worker.id], tree, 'wood'));
  assert.equal(state.tiles[tree].order, 'wood');
  assert.equal(worker.task.job, 'wood');
  assert.equal(worker.task.pos, tree);
  assert.notEqual(other.task?.pos, tree);
  assert.ok(C.orderFieldWork(state, [worker.id], berries, 'forage'));
  assert.equal(worker.task.job, 'forage');
  assert.equal(state.tiles[berries].order, 'forage');
  assert.ok(C.orderFieldWork(state, [worker.id], berries, 'clearPlants'));
  assert.equal(worker.task.job, 'clearPlants');
  assert.equal(state.tiles[berries].order, 'clearPlants');
  assert.ok(C.orderFieldWork(state, [other.id], tree, 'clearPlants'));
  assert.equal(other.task.job, 'wood');
  assert.ok(state.tiles[tree].uproot);
  assert.equal(C.orderFieldWork(state, [], tree, 'clearPlants'), false);
});

test('a direct attack moves a drafted melee fighter into reach and waits for the swing', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), [fighter, ...others] = state.colonists;
  const start = C.home, target = start + 5;
  for (let x = 0; x <= 6; x++) state.tiles[start + x] = { type: 'grass', variant: 0 };
  for (const other of others) other.dead = true;
  Object.assign(fighter, { pos: start, from: start, drafted: true });
  const wolf = { id: 501, kind: 'wolf', pos: target, from: target, origin: target, hp: 30, staggerUntil: 100, readyAt: 100 };
  state.animals = [wolf];
  state.threats.next = state.incidents.next = 10000;
  assert.equal(C.orderAttack(state, [fighter.id], wolf.id), 1);
  state.pause = false;
  for (let n = 0; n < 3; n++) assert.ok(C.advance(state, meta));
  assert.equal(fighter.pos, target - 1);
  assert.equal(wolf.hp, 30);
  assert.ok(C.advance(state, meta));
  assert.ok(C.takeEffects(state).some(event => event.kind === 'windup' && event.actor === fighter.id));
  assert.ok(C.advance(state, meta));
  assert.equal(wolf.hp, 24);
  assert.ok(C.orderMove(state, fighter.id, start));
  assert.equal(fighter.combatFocus, undefined);
});

function retreatFixture(kind = 'wolf') {
  const meta = C.emptyMeta(), state = C.create(711, meta), [fighter, ...others] = state.colonists;
  for (const other of others) other.dead = true;
  for (let x = 0; x <= 20; x++) state.tiles[C.home + x] = { type: 'grass', variant: 0 };
  Object.assign(fighter, { pos: C.home, from: C.home, drafted: true });
  const pos = C.home + 5;
  const enemy = { id: 501, kind, pos, from: pos, origin: C.home + 20, hp: 1, threat: true, behavior: 'withdrawing' };
  state.animals = [enemy];
  state.piles = [];
  state.threats.active = { kind: kind === 'wolf' ? 'pack' : 'raid', name: 'Отступление', phase: 'retreat', until: 36, count: 1, pos };
  state.threats.next = state.incidents.next = 10000;
  state.pause = false;
  return { state, meta, fighter, enemy };
}

test('a drafted fighter can catch a moving retreating wolf on either movement tick', () => {
  for (const id of [501, 502]) {
    const { state, meta, fighter, enemy } = retreatFixture();
    enemy.id = id;
    const start = enemy.pos;
    assert.equal(C.activeHostile(enemy), false);
    assert.equal(C.orderAttack(state, [fighter.id], id), 1);
    until(state, meta, () => fighter.defense?.target === id, 12);
    assert.ok(enemy.pos > start);
    assert.equal(enemy.hp, 1);
    assert.equal(fighter.hp, 100);
    until(state, meta, () => enemy.defeated, 5);
    assert.ok(enemy.pos < enemy.origin);
    assert.equal(state.threats.active, null);
    assert.equal(state.piles.filter(p => p.key === 'carcass-wolf').length, 1);
    assert.equal(fighter.defense, undefined);
    assert.equal(fighter.task, null);
    assert.equal(fighter.combatFocus, undefined);
  }
});

test('intercepting a fleeing faction raider preserves the prisoner and drops the stolen stack once', () => {
  const { state, meta, fighter, enemy } = retreatFixture('raider');
  const [home] = C.prepareFactions(state, 2).groups;
  home.autoColony = false;
  const [person] = home.members;
  Object.assign(enemy, { faction: home.id, settler: person.id, origin: C.home + 10, loot: { key: 'berries', amount: 4 } });
  state.threats.active.stolen = 4;
  const stock = state.stock.food;
  assert.equal(C.orderAttack(state, [fighter.id], enemy.id), 1);
  until(state, meta, () => !state.threats.active, 14);
  assert.ok(enemy.defeated);
  assert.ok(!home.mission);
  assert.ok(!home.members.includes(person));
  assert.equal(state.valley.prisoners[0].person, person);
  assert.equal(state.threats.report.stolen, 0);
  assert.equal(state.threats.report.combat.find(row => row.id === fighter.id).damage, 1);
  assert.equal(state.stock.food, stock);
  assert.equal(state.piles.filter(p => p.key === 'berries').reduce((n, p) => n + p.amount, 0), 4);
});

test('a faction raider who reaches the approach returns home as the same settler', () => {
  const { state, meta, enemy } = retreatFixture('raider');
  const [home] = C.prepareFactions(state, 2).groups;
  home.autoColony = false;
  const [person] = home.members;
  Object.assign(enemy, { faction: home.id, settler: person.id, origin: C.home + 9, hp: 12 });
  assert.ok(C.advance(state, meta));
  assert.ok(C.activeAnimals(state).includes(enemy));
  assert.ok(!C.campCrew(home).includes(person));
  until(state, meta, () => !state.threats.active, 12);
  assert.equal(enemy.pos, enemy.origin);
  assert.equal(home.mission.envoy, person.id);
  assert.equal(home.mission.returning, true);
  assert.ok(!state.animals.includes(enemy));
});

test('a direct attack survives the transition into retreat and ends when the target escapes', () => {
  const { state, meta, fighter, enemy } = retreatFixture();
  enemy.behavior = 'raiding';
  Object.assign(state.threats.active, { phase: 'attack', until: 1 });
  assert.equal(C.orderAttack(state, [fighter.id], enemy.id), 1);
  assert.ok(C.advance(state, meta));
  assert.equal(enemy.behavior, 'withdrawing');
  assert.ok(C.advance(state, meta));
  assert.equal(fighter.task?.job, 'engage');
  state.threats.active.until = state.tick + 1;
  assert.ok(C.advance(state, meta));
  assert.equal(state.threats.active, null);
  assert.equal(fighter.combatFocus, undefined);
  assert.equal(fighter.task, null);
  assert.equal(enemy.hp, 1);
});

test('waiting and passive animals accept an explicit attack but retreat alone never triggers combat', () => {
  const { state, meta, fighter, enemy } = retreatFixture();
  enemy.behavior = 'waiting';
  assert.equal(C.orderAttack(state, [fighter.id], enemy.id), 1);
  assert.ok(C.colonyCommand(state, -1, {kind:'stopAttack', people:[fighter.id]}));
  enemy.behavior = 'withdrawing';
  enemy.pos = enemy.from = C.home + 1;
  enemy.origin = C.home + 2;
  for (const pos of [enemy.origin, enemy.pos - C.W, enemy.pos + C.W]) state.tiles[pos] = { type: 'rock' };
  for (let i = 0; i < 4; i++) assert.ok(C.advance(state, meta));
  assert.equal(enemy.hp, 1);
  assert.equal(fighter.defense, undefined);
  Object.assign(enemy, { threat: false, kind: 'deer' });
  assert.equal(C.orderAttack(state, [fighter.id], enemy.id), 1);
});

function directOrderCamp() {
  const s = C.create(711, undefined, {colonyCount:2, scenario:'pioneers'});
  const [other] = s.valley.groups;
  other.autoColony = false;
  s.animals = []; s.piles = []; s.stacks = [];
  s.pause = false;
  for (const seat of C.colonies(s)) seat.incidents.next = seat.threats.next = 1e5;
  for (let y=-4;y<=4;y++) for (let x=-5;x<=5;x++) s.tiles[C.home+x+y*C.W] = {type:'grass',variant:0};
  const [a,b] = s.colonists;
  a.pos = a.from = C.home;
  b.pos = b.from = C.home + C.W + 1;
  const visitor = other.members[0];
  visitor.pos = visitor.from = C.home + 1;
  const order = {kind:'attack',people:[a.id,b.id],targetType:'person',target:visitor.id};
  return {s,a,b,other,visitor,order};
}

test('a group can attack a visitor without drafting, lowering relations once and resuming after reload', () => {
  const {s,a,b,other,visitor,order} = directOrderCamp(), before = other.reputation;
  const rabbit = {id:visitor.id,kind:'rabbit',pos:C.home-3,from:C.home-3,origin:C.home-3};
  s.animals.push(rabbit);
  assert.ok(C.colonyCommand(s,-1,order));
  assert.equal(other.reputation,before-C.attackReputation);
  assert.equal(C.colonyCommand(s,-1,order),false);
  for (const c of [a,b]) {
    assert.equal(c.drafted,undefined);
    assert.equal(c.task.settler,visitor.id);
    assert.equal(c.task.animal,undefined);
  }
  const saved = C.unpackState(JSON.parse(JSON.stringify(C.packState(s))));
  C.expandSave(saved);
  const group = saved.valley.groups[0], resident = group.members[0];
  for (let i=0;i<5;i++) assert.ok(C.advance(saved,C.emptyMeta()));
  assert.ok(resident.hp < visitor.hp);
  assert.equal(group.reputation,before-C.attackReputation);
  assert.equal(saved.animals[0].hp,undefined);
  assert.ok(C.colonyCommand(saved,-1,{kind:'stopAttack',people:[a.id,b.id]}));
  assert.ok(saved.colonists.every(c => c.task?.job !== 'engage' && !c.defense && c.combatFocus === undefined));
});

test('a meal break does not silently replace a direct attack and moving cancels it', () => {
  const {s,a,visitor,order} = directOrderCamp();
  s.tick = 15;
  s.piles.push({pos:C.home-3, key:'meal', amount:4});
  assert.ok(C.colonyCommand(s,-1,{...order,people:[a.id]}));
  assert.ok(C.advance(s,C.emptyMeta()));
  assert.equal(a.task?.job,'engage');
  assert.equal(a.task.settler,visitor.id);
  assert.ok(C.orderMove(s,a.id,C.home-C.W));
  assert.equal(a.task.job,'move');
  assert.equal(a.combatFocus,undefined);
  assert.equal(a.defense,undefined);
});

test('a direct attack from another settlement applies the same penalty to the correct relationship', () => {
  const {s,a,visitor,other,order} = directOrderCamp(), before = other.reputation;
  assert.ok(C.colonyCommand(s,other.id,{...order,people:[visitor.id],target:a.id}));
  assert.equal(visitor.task.settler,a.id);
  assert.equal(other.reputation,before-C.attackReputation);
  assert.ok(C.colonyCommand(s,other.id,{kind:'stopAttack',people:[visitor.id]}));
  assert.equal(visitor.task,null);
});

test('self, hidden, absent and unreachable targets do not cost reputation or interrupt work', () => {
  const {s,a,visitor,other,order} = directOrderCamp(), before = other.reputation;
  order.people = [a.id];
  assert.equal(C.colonyCommand(s,-1,{...order,target:a.id}),false);
  assert.equal(C.colonyCommand(s,-1,{...order,target:-999}),false);
  visitor.pos = C.home+4;
  for (const delta of [1,-1,C.W,-C.W]) s.tiles[visitor.pos+delta].type = 'wall';
  assert.equal(C.colonyCommand(s,-1,order),false);
  s.visionEnabled = true;
  visitor.pos = visitor.from = C.home+20;
  assert.equal(C.colonyCommand(s,-1,order),false);
  assert.equal(other.reputation,before);
  assert.ok(!a.task);
});

test('a direct order can hit a camp member, stop on incapacitation and never change foreign relations', () => {
  const {s,a,b,visitor,other,order} = directOrderCamp(), before = other.reputation;
  visitor.pos = visitor.from = C.home+5;
  b.pos = b.from = C.home+1;
  b.hp = 25;
  assert.ok(C.colonyCommand(s,-1,{...order,target:b.id}));
  assert.ok(!b.task);
  for (let i=0;i<4 && !b.casualty;i++) assert.ok(C.advance(s,C.emptyMeta()));
  assert.equal(b.casualty?.attacker,'settler');
  assert.ok(!b.dead && b.hp > 0);
  assert.equal(a.combatFocus,undefined);
  assert.notEqual(a.task?.job,'engage');
  assert.equal(other.reputation,before);
});

test('a direct attack on wildlife or livestock produces the right carcass once and does not target other animals', () => {
  for (const [kind,domestic] of [['rabbit',false],['deer',false],['boar',false],['goat',true]]) {
    const {s,a,b,visitor} = directOrderCamp();
    b.pos = b.from = C.home+4;
    visitor.pos = visitor.from = C.home+5;
    const animal = {id:86,kind,domestic,hp:1,pos:C.home+1,from:C.home+1,origin:C.home+1};
    s.animals.push(animal);
    assert.ok(C.orderAttack(s,[a.id],animal.id));
    for (let i=0;i<9 && a.task?.job === 'engage';i++) assert.ok(C.advance(s,C.emptyMeta()));
    assert.equal(s.piles.filter(item=>item.key==='carcass-'+kind).length,1,kind);
    assert.equal(a.combatFocus,undefined);
    assert.ok(!s.animals.includes(animal) || animal.returnAt > s.tick);
  }
});

test('drafted settlers follow saved waypoints and resume work when released', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const person = state.colonists[0], tree = C.home - C.W;
  person.pos = person.from = C.home;
  for (const other of state.colonists.slice(1)) other.dead = true;
  state.tiles[tree].type = 'tree';
  assert.ok(C.setOrder(state, tree, 'wood'));
  assert.ok(C.setDraft(state, person.id, true));
  assert.ok(C.orderMove(state, person.id, C.home + 1));
  const destination = C.home + C.W + 1;
  assert.ok(C.orderMove(state, person.id, destination, true));
  assert.equal(C.orderMove(state, person.id, tree), false);
  const saved = JSON.parse(JSON.stringify(state));
  C.expandSave(saved);
  saved.pause = false;
  until(saved, meta, live => live.colonists[0].pos === destination && !live.colonists[0].task, 8);
  assert.ok(saved.colonists[0].drafted);
  assert.equal(saved.tiles[tree].order, 'wood');
  assert.ok(C.setDraft(saved, person.id, false));
  until(saved, meta, live => live.tiles[tree].type === 'stump', 30);
});

test('an undrafted settler follows manual waypoints and then returns to work', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const [person, ...others] = state.colonists;
  for (const other of others) other.dead = true;
  person.pos = person.from = C.home;
  const tree = C.home - C.W, waypoint = C.home + 1, destination = C.home + C.W + 1;
  state.tiles[tree].type = 'tree';
  assert.ok(C.setOrder(state, tree, 'wood'));
  state.tick = 14; // The first scheduled meal falls during the manual move.
  assert.ok(C.orderMove(state, person.id, waypoint));
  assert.ok(C.orderMove(state, person.id, destination, true));
  assert.deepEqual(person.task.path, [waypoint, destination]);
  state.pause = false;
  until(state, meta, live => live.colonists[0].pos === destination && !live.colonists[0].task, 8);
  assert.ok(!person.drafted);
  until(state, meta, live => live.tiles[tree].type === 'stump', 30);
});

test('a patrol clears a distant wolf den, earns combat perks and creates one cache', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const site = state.outposts.wolfRun;
  assert.ok(C.distance(site.pos, C.home) > 50);
  assert.ok(C.setOrder(state, state.outposts.outlandRuins.pos, 'salvage'));
  assert.ok(C.setOrder(state, state.outposts.outlandRuins.pos, null));
  for (const person of state.colonists) {
    person.skills.combat.xp = C.xpTarget(1) - 1;
    assert.ok(C.assignPatrol(state, person.id, 'wolfRun'));
  }
  state.pause = false;
  for (let i = 0; i < 110 && !site.cleared; i++) assert.ok(C.advance(state, meta));
  assert.equal(site.cleared, true);
  assert.equal(C.activeAnimals(state).filter(animal => animal.den === 'wolfRun').length, 0);
  assert.ok(state.colonists.some(person => person.ailment === 'bruise'));
  assert.ok(state.offers.some(offer => offer.job === 'combat' &&
    offer.cards.every(id => C.perks.find(perk => perk.id === id).job === 'combat')));
  const ironCache = () => state.piles.filter(pile => C.distance(pile.pos, site.pos) <= 1 && pile.key === 'iron');
  assert.deepEqual(ironCache().map(pile => pile.amount), [4]);
  C.expandSave(state);
  assert.equal(ironCache().length, 1);
  assert.equal(C.assignPatrol(state, state.colonists[0].id, 'wolfRun'), false);
});

test('deer flee settlers and spread alarm to nearby herd members', () => {
  const state = C.create(711), meta = C.emptyMeta(), person = state.colonists[0];
  state.colonists[1].dead = state.colonists[2].dead = true;
  person.pos = person.from = C.home;
  person.energy = 36;
  person.task = { job: 'rest', pos: C.home, path: [] };
  for (let x = 1; x <= 8; x++) state.tiles[C.home + x].type = 'grass';
  const animal = (id, pos) => ({ id, kind: 'deer', pos, from: pos, origin: pos });
  const near = animal(2, C.home + 3), far = animal(4, C.home + 5);
  state.animals = [near, far];
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.equal(near.behavior, 'fleeing');
  assert.equal(far.behavior, 'fleeing');
  assert.ok(C.advance(state, meta));
  assert.equal(Math.abs(near.pos % C.W - C.home % C.W) +
    Math.abs(Math.floor(near.pos / C.W) - Math.floor(C.home / C.W)), 4);
  const saved = JSON.parse(JSON.stringify(state));
  assert.ok(C.advance(saved, meta));
  assert.ok(C.advance(state, meta));
  assert.deepEqual(saved.animals, state.animals);
});

test('boars root at night and wildlife near a pond heads to the bank to drink', () => {
  const state = C.create(711), meta = C.emptyMeta();
  const boar = state.animals.find(animal => animal.kind === 'boar');
  state.animals = [boar];
  boar.pos = boar.from = boar.origin = C.home + 2;
  for (let x = 1; x <= 4; x++) state.tiles[C.home + x].type = x === 4 ? 'pond' : 'grass';
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.equal(boar.behavior, 'resting');
  state.tick = 16;
  assert.ok(C.advance(state, meta));
  assert.equal(boar.behavior, 'drinking');
  assert.equal(boar.waterSource, C.home + 4);
  state.tick = 36;
  assert.ok(C.advance(state, meta));
  assert.equal(boar.behavior, 'rooting');
  assert.equal(boar.waterSource, undefined);
});

test('quarrying supplies stone walls without using wood', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const source = C.landmarkPosition(C.landmarks.find(site => site.id === 'rocks'));
  assert.ok(C.setOrder(s, source, 'mine'));
  s.pause = false;
  until(s, meta, current => current.stock.stone === 7, 68);
  assert.equal(s.tiles[source].type, 'grass');
  const pos = C.home - C.W;
  assert.ok(C.setOrder(s, pos, 'stoneWall'));
  const builder = s.colonists[2];
  builder.pos = C.home;
  builder.task = { job: 'build', pos, path: [], work: 5, project: 'stoneWall' };
  const wood = s.stock.wood;
  assert.ok(C.advance(s, meta));
  assert.equal(s.tiles[pos].type, 'stoneWall');
  assert.equal(s.stock.stone, 4);
  assert.ok(s.stock.wood >= wood);
});

test('ordinary rocks and slate cliffs from existing maps can be mined for stone and cleared', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const rock = C.home - C.W, cliff = C.home + 1;
  state.tiles[rock] = { type: 'rock', variant: 0 };
  state.tiles[cliff] = { type: 'rock', biome: 'slate', variant: 0 };
  const saved = JSON.parse(JSON.stringify(state));
  C.expandSave(saved);
  for (const pos of [rock, cliff]) {
    assert.equal(C.findPath(saved, C.home, pos), null);
    assert.ok(C.accessibleDeposits(saved).boulder.includes(pos));
  }
  assert.ok(C.setOrder(saved, rock, 'mineRock'));
  assert.equal(C.queuePlacement(saved, [cliff], 'mineArea'), 1);
  saved.pause = false;
  until(saved, meta, live => live.tiles[rock].type === 'grass' && live.tiles[cliff].type === 'grass');
  until(saved, meta, live => live.stock.stone >= 6, 20);
  assert.equal(saved.stock.stone, 6);
  assert.deepEqual(C.findPath(saved, C.home, rock), [rock]);
  assert.deepEqual(C.findPath(saved, C.home, cliff), [cliff]);
});

test('batch mining supplies automatic smelting for iron and copper blueprints', () => {
  const meta = C.emptyMeta(), state = C.create(711);
  const furnace = C.home - C.W, copper = C.home - C.W + 1, iron = C.home - 2 * C.W;
  const wall = C.home - 1, stove = C.home + 1, floor = C.home + C.W + 1;
  state.tiles[copper].type = 'copperVein';
  state.tiles[iron].type = 'ironVein';
  state.stock.stone = 9;
  state.stock.wood = 50;
  assert.equal(C.queuePlacement(state, [copper, iron, C.home], 'mineArea'), 2);
  assert.ok(C.setOrder(state, furnace, 'smelter', 2));
  assert.ok(C.setOrder(state, wall, 'ironWall'));
  assert.ok(C.setOrder(state, stove, 'stove'));
  assert.ok(C.setOrder(state, floor, 'stoneFloor'));
  state.pause = false;
  until(state, meta, s => s.tiles[wall].type === 'ironWall' && s.tiles[stove].type === 'stove' && s.tiles[floor].floor);
  assert.equal(state.tiles[furnace].type, 'smelter');
  assert.equal(state.tiles[floor].floorKind, 'stoneFloor');
  assert.equal(state.stock.stone, 0);
  assert.equal(state.stock.iron, 0);
  assert.equal(state.stock.copper, 1);
  assert.equal(state.stock.ironOre, 4);
  assert.equal(state.stock.copperOre, 2);
});

test('wildlife can be hunted after a reload and a goat led into an enclosure produces milk', () => {
  const meta = C.emptyMeta(), state = C.create(711);
  const rabbit = C.activeAnimals(state).find(animal => animal.kind === 'rabbit');
  const goat = C.activeAnimals(state).find(animal => animal.kind === 'goat');
  const pen = C.home - 2 * C.W + 1, gate = C.home - C.W;
  for (const { pos, type } of roomLayout([], 5)) state.tiles[pos].type = type === 'wall' ? 'fence' : 'grass';
  state.tiles[pen].type = 'pen';
  assert.equal(C.penInfo(state, pen).capacity, 0);
  state.tiles[gate].type = 'fence';
  assert.equal(C.penInfo(state, pen).access, false);
  state.tiles[gate].type = 'fenceGate';
  assert.equal(C.penInfo(state, pen).capacity, 1);
  goat.pos = goat.from = goat.origin = C.home + C.W;
  rabbit.pos = rabbit.from = rabbit.origin = C.home + 1;
  assert.ok(C.orderAnimal(state, rabbit.id, 'hunt'));
  assert.ok(C.orderAnimal(state, goat.id, 'tame'));
  const resumed = JSON.parse(JSON.stringify(state));
  resumed.pause = false;
  const hunted = resumed.animals[rabbit.id], tamed = resumed.animals[goat.id];
  until(resumed, meta, () => resumed.colonists.some(person => person.task?.job === 'lead' && person.task.leading));
  assert.ok(C.domesticated(tamed));
  assert.equal(tamed.pen, undefined);
  assert.ok(!C.penInfo(resumed, pen).cells.has(tamed.pos));
  until(resumed, meta, () => hunted.returnAt && tamed.pen === pen);
  assert.equal(C.activeAnimals(resumed).includes(hunted), false);
  assert.ok(resumed.log.some(entry => entry.text.includes('заканчивает охоту')));
  const milkAt = tamed.milkAt;
  const husbandryXP = () => resumed.colonists.reduce((total, person) => total + person.skills.tame.xp, 0);
  const beforeMilking = husbandryXP();
  until(resumed, meta, () => tamed.milkAt > milkAt);
  assert.equal(husbandryXP(), beforeMilking + 2);
  assert.ok(resumed.piles.some(item => item.key === 'milk' && item.amount === C.milkAmount));
  assert.ok(C.penInfo(resumed, pen).cells.has(tamed.pos));
  assert.ok(C.setOrder(resumed, gate, 'dismantle'));
  until(resumed, meta, () => tamed.pen === undefined);
  assert.ok(C.domesticated(tamed));
  until(resumed, meta, () => {
    if (resumed.event === 'traveler') assert.ok(C.chooseEvent(resumed, 1));
    return C.activeAnimals(resumed).includes(hunted);
  });
});

test('winter goats wait at the human ration floor, then one physical delivery can feed the pair', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), camp = C.campPosition(state);
  const pen = camp - 2 * C.W + 1, gate = camp - C.W, source = camp - 3;
  for (const { pos, type } of roomLayout([], 6)) state.tiles[pos] = { type: type === 'wall' ? 'fence' : 'grass', variant: 0 };
  state.tiles[gate].type = 'fenceGate'; state.tiles[pen].type = 'pen';
  state.tiles[source] = { type: 'grass', variant: 0 };
  const [handler, ...others] = state.colonists;
  others.forEach(person => C.setDraft(state, person.id, true));
  for (const work of Object.keys(C.workTypes)) C.setWorkPriority(state, handler.id, work, work === 'tame' ? 1 : 0);
  handler.pos = handler.from = camp;
  const goat = { id: 501, kind: 'goat', domestic: true, pen, pos: pen, from: pen, origin: pen, milkAt: 0 };
  state.animals = [goat, { ...goat, id: 502, pos: pen + 1, from: pen + 1, origin: pen + 1 }];
  handler.perks = ['sharedFeed'];
  state.piles = [];
  state.stacks = [{ pos: source, key: 'roots', amount: 6 }];
  state.stock.food = 6;
  state.threats.next = state.incidents.next = 10000;
  state.weather = 'cold'; state.pause = false;
  assert.equal(C.penInfo(state, pen).pasture, 0);
  assert.ok(C.livestockFeeding(state, goat).hungry);
  assert.ok(C.advance(state, meta));
  assert.equal(handler.task, null);
  assert.equal(state.stock.food, 6);
  state.stacks[0].amount = state.stock.food = 11;
  assert.ok(C.advance(state, meta));
  assert.equal(handler.task.job, 'feed');
  until(state, meta, () => handler.carry?.key === 'roots', 12);
  assert.equal(state.stock.food, 10);
  const restored = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(state))));
  C.expandSave(restored);
  restored.rng = 0;
  restored.colonists[0].perks.push('stallRations');
  until(restored, meta, s => s.animals[0].fedUntil > s.tick, 12);
  assert.equal(restored.animals[0].fedUntil, restored.tick + 1.5 * C.DAY);
  until(restored, meta, s => s.piles.some(item => item.key === 'milk'), 30);
  const fed = restored.animals[0];
  assert.ok(fed.fedUntil > restored.tick);
  assert.ok(!C.livestockFeeding(restored, fed).hungry);
  assert.equal(restored.animals[1].fedUntil, fed.fedUntil);
  assert.equal(restored.piles.find(item => item.key === 'milk').amount, C.milkAmount);
  assert.equal(restored.colonists[0].carry, undefined);
});

test('paired milking stocks both animals and advances both cooldowns once', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta), worker = state.colonists[0];
  const pen = C.home - 2 * C.W + 1, gate = C.home - C.W;
  for (const { pos, type } of roomLayout([], 6)) state.tiles[pos] = { type: type === 'wall' ? 'fence' : 'grass', variant: 0 };
  state.tiles[gate].type = 'fenceGate'; state.tiles[pen].type = 'pen';
  for (const other of state.colonists.slice(1)) other.dead = true;
  const goat = { id: 501, kind: 'goat', domestic: true, pen, pos: pen, from: pen, origin: pen, milkAt: 0, fedUntil: 30 };
  const partner = { ...goat, id: 502, pos: pen + 1, from: pen + 1, origin: pen + 1 };
  Object.assign(state, { animals: [goat, partner], piles: [], pause: false });
  state.stock.food = 2;
  Object.assign(worker, { pos: pen - 1, from: pen - 1, perks: ['closeHerd'],
    task: { job: 'milk', pos: goat.pos, animal: goat.id, path: [], work: 3 } });
  assert.ok(C.advance(state, meta));
  assert.equal(goat.milkAt, partner.milkAt);
  assert.ok(goat.milkAt > state.tick);
  assert.equal(state.piles.filter(item => item.key === 'milk').reduce((n, item) => n + item.amount, 0), 2 * C.milkAmount);
});

test('two markers in one enclosure share capacity and a gate held open releases livestock', () => {
  const engine = Sim.forMap(3), meta = engine.emptyMeta();
  const state = engine.create(711, meta, { scenario: 'pioneers' }), W = engine.W;
  const anchor = state.camp - W * 4 - 1;
  const gate = anchor + W * 3 + 1, markers = [anchor + W + 1, anchor + W + 2];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const pos = anchor + W * y + x;
    state.tiles[pos].type = markers.includes(pos) ? 'pen' : pos === gate ? 'fenceGate' :
      x === 0 || x === 3 || y === 0 || y === 3 ? 'fence' : 'grass';
  }
  const live = Sim.unpackState(Sim.packState(state));
  const herd = engine.activeAnimals(live).filter(animal => animal.kind === 'goat').slice(0, 2);
  const [penned, loose] = herd;
  Object.assign(penned, { pen: markers[1], pos: markers[1], from: markers[1], milkAt: 40 });
  Object.assign(loose, { domestic: true, pos: live.camp, from: live.camp });
  live.animals = herd;
  assert.equal(engine.penInfo(live, markers[0]).capacity, 1);
  assert.deepEqual(engine.penInfo(live, markers[0]).animals, [penned]);
  live.pause = false;
  for (let tick = 0; tick < 8; tick++) assert.ok(engine.advance(live, meta));
  assert.equal(loose.pen, undefined);
  assert.ok(!live.colonists.some(person => person.task?.job === 'lead'));
  assert.ok(engine.setDoorHold(live, gate, true));
  for (const person of live.colonists) { person.drafted = true; person.task = null; }
  live.colonists[0].pos = gate;
  assert.ok(engine.advance(live, meta));
  assert.equal(engine.penInfo(live, markers[0]).open, true);
  assert.ok(engine.advance(live, meta));
  assert.equal(penned.pen, undefined);
  assert.ok(engine.domesticated(penned));
  assert.ok(engine.setDoorHold(live, gate, false));
  assert.equal(engine.penInfo(live, markers[1]).capacity, 1);
});

test('small game hunts stage a windup and leave either one carcass or a field-butchered portion stack', () => {
  for (const kind of ['rabbit', 'deer', 'goat']) {
    const meta = C.emptyMeta(), state = C.create(711, meta);
    const hunter = state.colonists[0], animal = state.animals.find(entry => entry.kind === kind);
    state.animals = [animal];
    for (const other of state.colonists.slice(1)) other.dead = true;
    hunter.pos = C.home;
    animal.pos = animal.from = animal.origin = C.home + 1;
    assert.ok(C.orderAnimal(state, animal.id, 'hunt'));
    if (kind === 'rabbit') hunter.perks.push('fieldDress');
    if (kind === 'goat') hunter.perks.push('fieldDress', 'trailButcher');
    hunter.task = { job: 'hunt', animal: animal.id, pos: animal.pos, path: [], work: 0 };
    state.pause = false;
    const events = [], food = state.stock.food;
    while (animal.returnAt === undefined && state.tick < 12) {
      assert.ok(C.advance(state, meta));
      events.push(...C.takeEffects(state).map(event => ({ ...event, tick: state.tick })));
    }
    const windups = events.filter(event => event.kind === 'windup');
    const hits = events.filter(event => event.kind === 'meleeHit');
    assert.equal(windups.length, 1, kind);
    assert.equal(hits.length, 1, kind);
    assert.ok(windups[0].tick < hits[0].tick, kind);
    assert.equal(hits[0].actor, animal.id);
    assert.equal(hits[0].attacker, hunter.id);
    assert.equal(hits[0].fallen.kind, kind);
    assert.equal(state.stock.food, food);
    const key = 'carcass-' + kind + (kind === 'deer' ? '' : '-dressed');
    const yieldAmount = C.species[kind].food + (kind === 'deer' ? 0 : 4);
    assert.deepEqual(state.piles, [kind === 'goat' ? { pos: animal.pos, key: 'meat-goat', amount: yieldAmount } :
      { pos: animal.pos, key, amount: 1 }]);
    assert.equal(C.carcasses[key].food, yieldAmount);
  }
});

test('a boar carcass can be hauled to storage, recovered after reload and butchered into meat once', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const hunter = s.colonists[0], boar = s.animals.find(animal => animal.kind === 'boar');
  s.colonists[1].dead = s.colonists[2].dead = true;
  hunter.pos = C.home;
  boar.pos = boar.from = boar.origin = C.home + 1;
  const yard = C.home - C.W, table = yard + 1;
  s.tiles[table].type = 'grass';
  assert.equal(C.queuePlacement(s, [yard], 'stockpile'), 1);
  assert.ok(C.orderAnimal(s, boar.id, 'hunt'));
  hunter.task = { job: 'hunt', animal: boar.id, pos: boar.pos, path: [], work: 0 };
  s.pause = false;
  assert.ok(C.advance(s, meta));
  assert.ok(C.takeEffects(s).some(event => event.kind === 'windup'));
  until(s, meta, () => boar.returnAt !== undefined);
  assert.equal(s.stock.food, 16);
  assert.deepEqual(s.piles, [{ pos: boar.pos, key: 'carcass-boar', amount: 1 }]);
  assert.ok(C.takeEffects(s).some(event => event.kind === 'counter'));
  assert.equal(hunter.ailment, 'bruise');
  until(s, meta, () => hunter.carry?.key === 'carcass-boar');
  const resumed = JSON.parse(JSON.stringify(s));
  C.expandSave(resumed);
  const resumedHunter = resumed.colonists[0];
  until(resumed, meta, () => !resumedHunter.carry);
  assert.equal(resumedHunter.pos, yard);
  assert.equal(resumed.stock.food, 16);
  const storedCarcass = C.stackAt(resumed, yard);
  assert.equal(storedCarcass.key, 'carcass-boar');
  assert.equal(storedCarcass.amount, 1);
  assert.ok(storedCarcass.wear > 0);
  assert.deepEqual(resumed.piles, []);
  assert.ok(C.setOrder(resumed, table, 'butcherTable'));
  until(resumed, meta, () => resumedHunter.task?.job === 'butcher' && resumedHunter.carry?.key === 'carcass-boar', 40);
  assert.equal(C.stackAt(resumed, yard), undefined);
  assert.equal(C.carcassCount(resumed), 1);
  const atTable = structuredClone(resumed);
  until(atTable, meta, live => live.piles.some(pile => pile.key === 'meat-boar'), 16);
  assert.equal(C.carcassCount(atTable), 0);
  const butchered = atTable.piles.find(pile => pile.key === 'meat-boar');
  assert.equal(butchered.pos, table);
  assert.equal(butchered.amount, 16);
  assert.ok(butchered.wear > storedCarcass.wear);
  assert.equal(atTable.colonists[0].skills.cook.xp, 2);
  until(atTable, meta, live => C.stackAt(live, yard)?.key === 'meat-boar', 14);
  assert.ok(C.stackAt(atTable, yard).amount > 0);
});

test('meats stay in separate food stacks and the kitchen consumes stored meat', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta, { scenario: 'pioneers' });
  const [worker, ...others] = s.colonists;
  worker.pos = worker.from = C.home;
  others.forEach(person => { person.dead = true; });
  s.stacks = [];
  s.stock.food = 4;
  for (const key of Object.keys(C.workTypes)) {
    if (key !== 'cook' && key !== 'haul') assert.ok(C.setWorkPriority(s, worker.id, key, 0));
  }
  const kitchen = C.home - C.W, storage = [C.home + 1, C.home + C.W], material = C.home - 1;
  assert.equal(C.queuePlacement(s, storage, 'stockpile'), 2);
  assert.ok(C.setStockpileRules(s, storage[0], 'food', false));
  assert.equal(C.queuePlacement(s, [material], 'stockpile'), 1);
  assert.ok(C.setStockpileRules(s, material, 'materials', true));
  s.piles = [{ pos: kitchen, key: 'meat-deer', amount: 3 }, { pos: kitchen + 1, key: 'meat-goat', amount: 2 }];
  s.pause = false;
  until(s, meta, live => live.stacks.length === 2, 32);
  assert.equal(C.stackAt(s, material), undefined);
  assert.deepEqual(new Set(storage.map(pos => C.stackAt(s, pos)?.key)), new Set(['meat-goat', 'meat-deer']));
  assert.deepEqual(C.meatStock(s), { 'meat-deer': 3, 'meat-goat': 2 });

  const rations = structuredClone(s);
  rations.tick = 15;
  assert.ok(C.advance(rations, meta));
  assert.equal(rations.stock.food, s.stock.food - 1);
  assert.equal(Object.values(C.meatStock(rations)).reduce((sum, amount) => sum + amount, 0), 4);

  const restored = JSON.parse(JSON.stringify(s));
  C.expandSave(restored);
  assert.deepEqual(C.meatStock(restored), C.meatStock(s));
  restored.tiles[kitchen].type = 'kitchen';
  restored.tick = 1;
  const before = restored.stock.food;
  until(restored, meta, live => C.mealCount(live) === 1, 12);
  assert.equal(restored.stock.food, before - 1);
  const meat = C.meatStock(restored);
  assert.equal(Object.values(meat).reduce((sum, amount) => sum + amount, 0), 4);
  const target = storage[0], { key, amount, wear } = C.stackAt(restored, target);
  assert.equal(C.queuePlacement(restored, [target], 'removeStockpile'), 1);
  assert.deepEqual(restored.piles.find(pile => pile.pos === target), { pos: target, key, amount, wear });
  assert.equal(restored.stock.food, before - 1 - amount);
});

test('removing a storage zone reroutes a loaded worker to camp without losing the load', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const worker = s.colonists[0], yard = C.home - C.W;
  const before = s.stock.stone;
  s.colonists[1].dead = s.colonists[2].dead = true;
  worker.pos = C.home;
  assert.equal(C.queuePlacement(s, [yard], 'stockpile'), 1);
  const quarry = C.home + 1;
  s.tiles[quarry].type = 'boulder';
  assert.ok(C.setOrder(s, quarry, 'mine'));
  s.pause = false;
  until(s, meta, () => worker.task?.job === 'deliver');
  assert.equal(worker.carry.amount, 7);
  assert.equal(s.stock.stone, before);
  assert.equal(C.queuePlacement(s, [yard], 'removeStockpile'), 1);
  until(s, meta, () => !worker.carry);
  assert.equal(s.stock.stone, before + 7);
  assert.equal(worker.pos, C.home);
  assert.deepEqual(s.piles, []);
  assert.deepEqual(C.stackAt(s, C.home), { pos: C.home, key: 'stone', amount: 7 });
});

test('carriers split capped stacks and deliver different materials to separate cells', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const [woodCarrier, stoneCarrier, builder] = s.colonists;
  const yard = C.home - C.W, second = C.home + 1, third = C.home - 1;
  s.piles.push({ pos: yard, key: 'wood', amount: 73 });
  assert.equal(C.queuePlacement(s, [yard, second, third], 'stockpile'), 3);
  woodCarrier.pos = stoneCarrier.pos = C.home;
  woodCarrier.carry = { key: 'wood', amount: 8 };
  stoneCarrier.carry = { key: 'stone', amount: 7 };
  builder.dead = true;
  s.pause = false;
  until(s, meta, () => !woodCarrier.carry && !stoneCarrier.carry, 12);
  assert.equal(C.stackAt(s, yard).amount, 75);
  assert.equal(new Set(s.stacks.map(stack => stack.pos)).size, 3);
  assert.deepEqual(s.stacks.filter(stack => stack.key === 'wood').map(stack => stack.amount).sort((a, b) => a - b), [6, 75]);
  assert.equal(s.stacks.find(stack => stack.key === 'stone').amount, 7);
  assert.equal(s.stock.wood, 18 + 81);
  assert.equal(s.stock.stone, 7);
  assert.deepEqual(s.piles, []);
  const saved = JSON.parse(JSON.stringify(s));
  C.expandSave(saved);
  assert.deepEqual(saved.stacks, s.stacks);
  const wall = C.home + C.W - 1;
  // This test assigns a builder immediately, so give the wall a cleared foundation.
  s.tiles[wall] = { type: 'grass', variant: 0 };
  assert.ok(C.setOrder(s, wall, 'wall'));
  woodCarrier.task = { job: 'build', pos: wall, path: [], work: 0, project: 'wall' };
  assert.ok(C.advance(s, meta));
  assert.equal(C.stackAt(s, yard).amount, 73);
  assert.equal(s.stock.wood, 18 + 79);
});

test('a full or incompatible stockpile leaves loose cargo in place and freeing a cell resumes hauling', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const [worker, second, third] = s.colonists;
  second.dead = third.dead = true;
  worker.pos = C.home;
  const yard = C.home - C.W, source = C.home + 1, newCell = C.home - 1;
  s.piles.push({ pos: yard, key: 'wood', amount: 75 }, { pos: source, key: 'stone', amount: 7 });
  assert.equal(C.queuePlacement(s, [yard], 'stockpile'), 1);
  s.pause = false;
  for (let i = 0; i < 3; i++) assert.ok(C.advance(s, meta));
  assert.equal(worker.carry, undefined);
  assert.equal(s.stock.stone, 0);
  assert.deepEqual(s.piles, [{ pos: source, key: 'stone', amount: 7 }]);
  assert.equal(C.queuePlacement(s, [newCell], 'stockpile'), 1);
  worker.task = null;
  until(s, meta, () => s.stock.stone === 7, 8);
  assert.deepEqual(C.stackAt(s, newCell), { pos: newCell, key: 'stone', amount: 7 });
  assert.equal(C.queuePlacement(s, [newCell], 'removeStockpile'), 1);
  assert.equal(C.stackAt(s, newCell), undefined);
  assert.equal(s.stock.stone, 0);
  assert.deepEqual(s.piles, [{ pos: newCell, key: 'stone', amount: 7 }]);
});

test('edible cargo can use camp overflow when an accepting stockpile is full', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const [worker, second, third] = state.colonists;
  second.dead = third.dead = true;
  worker.pos = worker.from = C.home;
  const yard = C.home - C.W, source = C.home + 1;
  state.stock.food = 0;
  state.piles = [{ pos: yard, key: 'wood', amount: 75 }, { pos: source, key: 'berries', amount: 7 }];
  assert.equal(C.queuePlacement(state, [yard], 'stockpile'), 1);
  const filtered = JSON.parse(JSON.stringify(state));
  C.expandSave(filtered);
  assert.ok(C.setStockpileRules(filtered, yard, 'materials', false));
  state.pause = filtered.pause = false;
  until(state, meta, s => s.stock.food === 7, 12);
  const stored = state.stacks.find(stack => stack.key === 'berries');
  assert.ok(stored && stored.pos !== yard && C.distance(stored.pos, C.home) <= 3);
  for (let i = 0; i < 8; i++) assert.ok(C.advance(filtered, C.emptyMeta()));
  assert.equal(filtered.stock.food, 0);
  assert.equal(filtered.piles.find(pile => pile.key === 'berries').amount, 7);
  for (let i = 0; i < 4; i++) assert.ok(C.advance(state, meta));
  assert.ok(C.stackAt(state, stored.pos)?.key === 'berries');
});

test('older stockpile markings load as contiguous zones and nearby new zones stay separate', () => {
  const state = C.create(711), root = C.home - C.W;
  const old = [root, root + 1, root + 2 * C.W];
  for (const pos of old) state.tiles[pos].stockpile = true;
  delete state.nextStockpileId;
  const restored = JSON.parse(JSON.stringify(state));
  C.expandSave(restored);
  assert.deepEqual(C.stockpileCells(restored, root), old.slice(0, 2));
  assert.deepEqual(C.stockpileCells(restored, old[2]), [old[2]]);
  assert.equal(C.queuePlacement(restored, [root + 2], 'stockpile'), 1);
  assert.ok(C.setStockpileRules(restored, root, 'food', true));
  assert.equal(restored.tiles[root + 1].stockpileFilter, 'food');
  assert.equal(restored.tiles[root + 1].stockpilePriority, true);
  assert.equal(restored.tiles[root + 2].stockpileFilter, undefined);
  assert.equal(restored.tiles[root + 2].stockpilePriority, undefined);
});

test('expansion across a wooden floor keeps floor and roof plans and skips beds and other storage', () => {
  const state = C.create(711), root = C.home - C.W, floor = root + 1, roof = root + 2;
  const bed = floor + C.W, adjacent = roof + 1, reserved = root + C.W;
  for (const pos of [root, floor, roof, bed, adjacent, reserved]) {
    state.tiles[pos] = { type: 'grass', variant: 0, floor: pos !== floor, floorKind: 'floor' };
  }
  state.tiles[bed].type = 'bed';
  state.tiles[bed + C.W] = { type: 'furniturePart', partOf: bed };
  assert.equal(C.queuePlacement(state, [root], 'stockpile'), 1);
  assert.equal(C.queuePlacement(state, [adjacent], 'stockpile'), 1);
  assert.ok(C.setStockpileRules(state, root, 'materials', true));
  assert.ok(C.setOrder(state, floor, 'floor'));
  assert.ok(C.setOrder(state, roof, 'roof'));
  assert.ok(C.setOrder(state, reserved, 'wall'));
  const zone = C.zoneAt(state, root), neighbor = C.zoneAt(state, adjacent);
  state.piles.push({ pos: roof, key: 'wood', amount: 15 });
  const cells = [adjacent, roof, floor, root, bed, bed + C.W, reserved];
  assert.deepEqual(C.zoneEditCells(state, cells, zone, true), [floor, roof]);
  assert.equal(C.editZone(state, cells, zone, true), 2);
  assert.equal(state.tiles[floor].order, 'floor');
  assert.equal(state.tiles[roof].order, 'roof');
  assert.equal(state.tiles[roof].stockpileFilter, 'materials');
  assert.equal(state.tiles[roof].stockpilePriority, true);
  assert.equal(C.stackAt(state, roof).amount, 15);
  assert.deepEqual(C.zoneAt(state, adjacent), neighbor);
  assert.notDeepEqual(zone, neighbor);
  for (const pos of [bed, bed + C.W, reserved]) assert.equal(C.zoneAt(state, pos), null);
});

test('stockpile expansion inherits rules and trimming preserves cargo and the neighboring zone', () => {
  const state = C.create(711), root = C.home - C.W, wing = root + 1, neighbor = root + 2;
  assert.equal(C.queuePlacement(state, [root], 'stockpile'), 1);
  assert.equal(C.queuePlacement(state, [neighbor], 'stockpile'), 1);
  assert.ok(C.setStockpileRules(state, root, 'food', true));
  const zone = C.zoneAt(state, root);
  state.piles.push({ pos: wing, key: 'wood', amount: 4 });
  assert.deepEqual(C.zoneEditCells(state, [root, wing, neighbor, neighbor + 1], zone, true), [wing]);
  assert.equal(C.editZone(state, [root, wing, neighbor, neighbor + 1], zone, true), 1);
  assert.equal(state.tiles[wing].stockpileFilter, 'food');
  assert.equal(state.tiles[wing].stockpilePriority, true);
  assert.equal(C.stackAt(state, wing), undefined);
  assert.deepEqual(state.piles, [{ pos: wing, key: 'wood', amount: 4 }]);
  state.stacks.push({ pos: root, key: 'food', amount: 4 });
  const food = state.stock.food;
  const worker = state.colonists[0];
  worker.carry = { key: 'food', amount: 2 };
  worker.task = { job: 'deliver', pos: root, amount: 2, path: [root] };
  assert.equal(C.editZone(state, [root, neighbor, root], zone, false), 1);
  assert.equal(C.zoneAt(state, root), null);
  assert.deepEqual(C.stockpileCells(state, wing), [wing]);
  assert.deepEqual(C.stockpileCells(state, neighbor), [neighbor]);
  assert.equal(state.stock.food, food - 4);
  assert.deepEqual(state.piles.find(pile => pile.pos === root), { pos: root, key: 'food', amount: 4 });
  assert.equal(worker.task, null);
  assert.deepEqual(worker.carry, { key: 'food', amount: 2 });
  assert.equal(C.editZone(state, C.zoneCells(state, zone), zone, false), 1);
  assert.equal(C.editZone(state, [root], zone, true), 0);
});

test('growing zones migrate, expand across clearable ground and cancel only removed cells', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const first = C.home + C.W - 1, pending = first + C.W, orchard = pending + 1, tree = pending - 1;
  Object.assign(state.tiles[first], { type: 'field', ready: 18 });
  Object.assign(state.tiles[pending], { type: 'grass', order: 'field' });
  Object.assign(state.tiles[orchard], { type: 'plot', ready: 25 });
  Object.assign(state.tiles[tree], { type: 'tree', order: undefined });
  delete state.nextFieldZoneId;
  const restored = JSON.parse(JSON.stringify(state));
  C.expandSave(restored);
  const zone = C.zoneAt(restored, first);
  assert.deepEqual(C.zoneCells(restored, zone), [first, pending]);
  assert.equal(C.editZone(restored, [tree, orchard], zone, true), 1);
  assert.equal(restored.tiles[tree].afterCut, 'field');
  assert.deepEqual(C.zoneAt(restored, tree), zone);
  assert.equal(C.editZone(restored, [first, tree, orchard], zone, false), 2);
  assert.equal(restored.tiles[first].type, 'grass');
  assert.equal(restored.tiles[first].ready, undefined);
  assert.equal(restored.tiles[tree].type, 'tree');
  assert.equal(restored.tiles[tree].order, undefined);
  assert.equal(restored.tiles[tree].afterCut, undefined);
  assert.equal(restored.tiles[orchard].type, 'plot');
  assert.deepEqual(C.zoneCells(restored, zone), [pending]);
  assert.ok(C.setOrder(restored, tree, 'wood'));
  assert.equal(C.editZone(restored, [tree], zone, true), 1);
  assert.equal(C.editZone(restored, [tree], zone, false), 1);
  assert.equal(restored.tiles[tree].order, 'wood');
  assert.equal(restored.tiles[tree].afterCut, undefined);
  restored.pause = false;
  until(restored, meta, s => s.tiles[pending].type === 'field', 25);
  assert.deepEqual(C.zoneAt(restored, pending), zone);
});

test('priority stockpiles fill first and overflow uses a compatible standard zone', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const [worker, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  const normal = C.home - C.W, priority = C.home + 2 * C.W + 1;
  assert.equal(C.queuePlacement(state, [normal], 'stockpile'), 1);
  assert.equal(C.queuePlacement(state, [priority], 'stockpile'), 1);
  assert.ok(C.setStockpileRules(state, priority, 'food', true));
  state.stacks.push({ pos: priority, key: 'food', amount: 74 });
  state.stock.food = 74;
  worker.carry = { key: 'food', amount: 5 };
  worker.pos = worker.from = normal;
  state.pause = false;
  assert.ok(C.advance(state, meta));
  assert.equal(worker.task.pos, priority);
  until(state, meta, () => !worker.carry, 20);
  assert.equal(C.stackAt(state, priority).amount, 75);
  assert.equal(C.stackAt(state, normal).key, 'food');
  assert.equal(C.stackAt(state, normal).amount, 4);
});

test('a later preferred stockpile takes existing cargo from a normal stockpile', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const [worker, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  for (const job of Object.keys(C.workTypes)) C.setWorkPriority(state, worker.id, job, job === 'haul' ? 1 : 0);
  const normal = C.home - C.W, preferred = C.home + 2 * C.W + 1;
  assert.equal(C.queuePlacement(state, [normal], 'stockpile'), 1);
  assert.equal(C.queuePlacement(state, [preferred], 'stockpile'), 1);
  assert.ok(C.setStockpileRules(state, preferred, 'materials', true));
  state.stacks = [{ pos: normal, key: 'wood', amount: 6 }];
  state.stock.wood = 6;
  state.piles = [];
  state.pause = false;
  until(state, meta, () => C.stackAt(state, preferred)?.amount === 6, 25);
  assert.equal(C.stackAt(state, normal), undefined);
  assert.equal(state.stock.wood, 6);
});

test('changing a filter reroutes carried goods and moves incompatible stored stacks after reload', () => {
  const meta = C.emptyMeta(), state = C.create(711, meta);
  const [worker, ...others] = state.colonists;
  others.forEach(person => { person.dead = true; });
  for (const job of Object.keys(C.workTypes)) if (job !== 'haul') C.setWorkPriority(state, worker.id, job, 0);
  const wrong = C.home - C.W, target = C.home + C.W - 1;
  assert.equal(C.queuePlacement(state, [wrong], 'stockpile'), 1);
  assert.equal(C.queuePlacement(state, [target], 'stockpile'), 1);
  assert.ok(C.setStockpileRules(state, target, 'materials', false));
  state.stacks.push({ pos: wrong, key: 'wood', amount: 8 });
  state.stock.wood = 8;
  worker.carry = { key: 'wood', amount: 5 };
  worker.task = { job: 'deliver', pos: wrong, amount: 5, path: [wrong] };
  assert.ok(C.setStockpileRules(state, wrong, 'food', true));
  assert.equal(worker.task, null);
  const restored = JSON.parse(JSON.stringify(state));
  C.expandSave(restored);
  restored.pause = false;
  until(restored, meta, s => C.stackAt(s, target)?.amount === 13, 40);
  assert.deepEqual(C.stackAt(restored, target), { pos: target, key: 'wood', amount: 13 });
  assert.equal(C.stackAt(restored, wrong), undefined);
  assert.equal(restored.stock.wood, 13);
  assert.deepEqual(restored.piles, []);
});

test('legacy piles split by type and stack limit without changing existing usable stock', () => {
  const state = C.create(711);
  const stock = { ...state.stock };
  delete state.storageVersion;
  state.piles = [
    { pos: C.home + 1, key: 'wood', amount: 80 },
    { pos: C.home + 1, key: 'meds', amount: 30 }
  ];
  C.expandSave(state);
  assert.equal(new Set(state.piles.map(pile => pile.pos)).size, state.piles.length);
  assert.ok(state.piles.every(pile => pile.amount <= C.stackLimit(pile.key)));
  for (const [key, total] of [['wood', 80], ['meds', 30]]) {
    assert.equal(state.piles.filter(pile => pile.key === key).reduce((sum, pile) => sum + pile.amount, 0), total);
  }
  assert.deepEqual(state.stock, stock);
  assert.deepEqual(state.stacks, []);
});

test('an injured hunter retreats and leaves the wounded boar without dropping loot', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const hunter = s.colonists[0], boar = s.animals.find(animal => animal.kind === 'boar');
  s.colonists[1].dead = s.colonists[2].dead = true;
  hunter.pos = C.home;
  hunter.hp = 34;
  boar.pos = boar.from = boar.origin = C.home + 1;
  assert.ok(C.orderAnimal(s, boar.id, 'hunt'));
  hunter.task = { job: 'hunt', animal: boar.id, pos: boar.pos, path: [], work: 0 };
  s.pause = false;
  until(s, meta, () => hunter.task?.job === 'retreat');
  assert.ok(hunter.hp > 0 && hunter.hp <= 27);
  assert.ok(boar.hp > 0 && boar.hp < C.species.boar.hp);
  assert.equal(boar.order, undefined);
  assert.deepEqual(s.piles, []);
});

test('the stonecutting bench supplies block walls and tiled floors automatically', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const bench = C.home - C.W, wall = C.home + 1, floor = C.home + C.W;
  s.stock.stone = 2;
  assert.ok(C.setOrder(s, bench, 'stonecutter'));
  assert.ok(C.setOrder(s, wall, 'blockWall'));
  assert.ok(C.setOrder(s, floor, 'tileFloor'));
  s.pause = false;
  until(s, meta, () => s.tiles[wall].type === 'blockWall' && s.tiles[floor].floorKind === 'tileFloor');
  assert.equal(s.tiles[bench].type, 'stonecutter');
  assert.equal(s.stock.stone, 0);
  assert.equal(s.stock.blocks, 0);
});

test('a roofed shelf preserves food and a reachable hospital bed improves care', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const room = roomLayout();
  const beds = room.filter(tile => tile.type === 'bed');
  const hospital = beds[0].pos, shelf = beds[1].pos;
  for (const {pos, type} of room) s.tiles[pos].type = type === 'floor' ? 'grass' : type;
  s.tiles[hospital].type = 'hospitalBed';
  s.tiles[shelf].type = 'shelf';
  assert.equal(C.protectedFood(s), 38);
  const patient = s.colonists[0];
  patient.hp = 55; patient.sick = 75;
  s.pause = false;
  until(s, meta, () => s.stock.meds < 2, 42);
  assert.equal(patient.pos, hospital);
  assert.ok(patient.hp > 70);
  s.tiles[room[1].pos].type = 'grass';
  assert.equal(C.protectedFood(s), 30);
  assert.deepEqual(C.indoorFurniture(s, 'hospitalBed'), []);
});

test('the new valley areas migrate once and have reachable work sites', () => {
  const s = C.create(711);
  const sites = C.mapSites(s).slice(C.landmarks.length, C.landmarks.length + 3);
  assert.deepEqual(sites.map(site => site.id), ['grove', 'mill', 'spring']);
  for (const site of sites) {
    assert.ok(C.setOrder(s, site.pos, { grove: 'wood', mill: 'millSalvage', spring: 'springGather' }[site.id]));
  }
  const restored = JSON.parse(JSON.stringify(s));
  C.expandSave(restored);
  assert.deepEqual(restored, s);
  const mill = sites.find(site => site.id === 'mill').pos;
  const meta = C.emptyMeta();
  restored.pause = false;
  until(restored, meta, () => restored.tiles[mill].type === 'clearedMill', 92);
  assert.equal(restored.stock.blocks, 2);
  assert.equal(C.setOrder(restored, mill, 'millSalvage'), false);
});

test('a copper stove heats only an enclosed room even with mixed wall materials', () => {
  const state = C.create(711);
  const plan = roomLayout();
  const stove = plan.find(cell => cell.type === 'floor').pos;
  const bedPositions = plan.filter(cell => cell.type === 'bed').map(cell => cell.pos);
  const wall = plan[1].pos;
  for (const [index, { pos, type }] of plan.entries()) {
    state.tiles[pos].type = pos === stove ? 'stove' : type === 'floor' ? 'grass' :
      type === 'wall' ? index % 2 ? 'stoneWall' : 'ironWall' : type;
  }
  assert.deepEqual(C.heatedBeds(state), bedPositions);
  state.tiles[wall].type = 'grass';
  assert.deepEqual(C.heatedBeds(state), []);
});

test('upgrading an existing valley preserves building orders and seeds wildlife only once', () => {
  const state = C.create(711);
  const pos = C.accessibleDeposits(state).copperVein[0];
  state.tiles[pos].type = 'grass';
  assert.ok(C.setOrder(state, pos, 'floor'));
  delete state.animals;
  delete state.stock.copperOre;
  C.expandSave(state);
  assert.equal(state.tiles[pos].order, 'floor');
  assert.equal(state.stock.copperOre, 0);
  assert.deepEqual(new Set(state.animals.map(animal => animal.kind)), new Set(['rabbit', 'deer', 'goat', 'boar', 'wolf']));
  state.animals[0].returnAt = 90;
  const saved = JSON.stringify(state);
  C.expandSave(state);
  assert.equal(JSON.stringify(state), saved);
});

test('ordinary water can be fished from a reachable bank with a local recovery time', () => {
  const meta = C.emptyMeta();
  let state = C.create(711, meta, { scenario: 'pioneers' });
  const bank = C.campPosition(state), water = bank + 1, deep = water + C.W;
  state.tiles[bank] = { type: 'grass' };
  state.tiles[water] = { type: 'water' };
  for (const pos of [deep, deep - 1, deep + 1, deep + C.W]) state.tiles[pos] = { type: 'water' };
  assert.equal(C.fishingStatus(state, deep).available, false);
  assert.equal(C.queuePlacement(state, [water, water, deep], 'fish'), 1);
  state = JSON.parse(JSON.stringify(state));
  state.pause = false;
  const castFrom = new Set();
  until(state, meta, s => {
    for (const work of C.workActivity(s)) if (work.job === 'fish') castFrom.add(work.origin);
    return s.tiles[water].ready > s.tick;
  }, 50);
  assert.equal(state.tiles[water].type, 'water');
  assert.ok(castFrom.size && [...castFrom].every(pos => C.distance(pos, water) === 1 && state.tiles[pos].type !== 'water'));
  assert.match(state.log.find(entry => entry.text.includes('улов')).text, /Пища \+4/);
  assert.equal(C.fishingStatus(state, water).readyIn, 64);
  assert.equal(C.setOrder(state, water, 'fish'), false);
});

test('fishing recovers over time while the abandoned camp pays out once', () => {
  const meta = C.emptyMeta(), s = C.create(711, meta);
  const pond = C.landmarkPosition(C.landmarks.find(site => site.id === 'pond'));
  assert.ok(C.setOrder(s, pond, 'fish'));
  s.pause = false;
  until(s, meta, current => current.tiles[pond].ready > current.tick, 65);
  assert.equal(C.setOrder(s, pond, 'fish'), false);
  const ruins = C.landmarkPosition(C.landmarks.find(site => site.id === 'ruin'));
  assert.ok(C.setOrder(s, ruins, 'salvage'));
  until(s, meta, current => current.tiles[ruins].type === 'clearedRuin', 65);
  assert.equal(s.stock.stone, 4);
  assert.equal(C.setOrder(s, ruins, 'salvage'), false);
});

test('the enlarged grid migrates old structures, colonist paths and in-flight journeys once', () => {
  const state = C.create(711);
  const old = pos => (Math.floor(pos / C.W) - 5) * 18 + pos % C.W - 5;
  const target = C.home - C.W;
  state.tiles[target].type = 'wall';
  state.tiles[target].floor = true;
  const middle = Array.from({length: 15}, (_, row) => state.tiles.slice((row + 5) * C.W + 5, (row + 5) * C.W + 23)).flat();
  for (let row = 0; row < 15; row++) middle[row * 18 + 17] = { type: 'tree', variant: 0 };
  for (const c of state.colonists) {
    c.pos = old(c.pos);
    c.from = old(c.from);
  }
  state.colonists[0].task = { job: 'rest', pos: old(C.home), path: [old(C.home)] };
  state.trails = { locations: [{ id: 'landing', pos: 126 }], completed: [],
    active: { site: 'landing', guide: 1, stage: 'walking', path: [old(C.home - 1), old(C.home - 2)] } };
  state.tiles = middle;
  delete state.animals;
  delete state.stock.stone;
  C.expandSave(state);
  assert.equal(state.tiles[target].type, 'wall');
  assert.equal(state.tiles[target].floor, true);
  assert.equal(state.colonists[0].pos, C.home - 1);
  assert.deepEqual(state.colonists[0].task.path, [C.home]);
  assert.deepEqual(state.trails.active.path, [C.home - 1, C.home - 2]);
  assert.equal(state.trails.locations[0].pos, 12 * C.W + 5);
  assert.equal(state.stock.stone, 0);
  const ridge = C.landmarkPosition(C.landmarks.find(site => site.id === 'rocks'));
  assert.ok(C.setOrder(state, ridge, 'mine'));
  const saved = JSON.stringify(state);
  C.expandSave(state);
  assert.equal(JSON.stringify(state), saved);
});

test('existing 34 by 25 saves retain the exact core, animal pens and active orders', () => {
  const state = C.create(711);
  const pos = C.home - C.W;
  Object.assign(state.tiles[pos], { order: 'wall', delivered: 2, buildWork: 1 });
  state.piles.push({ pos: C.home, key: 'stone', amount: 4 });
  const pen = C.home + C.W + 2;
  state.tiles[pen].type = 'pen';
  const goat = state.animals.find(animal => animal.kind === 'goat');
  goat.pos = goat.from = goat.pen = pen;
  const legacyIndex = pos => Math.floor(pos / C.W) * 34 + pos % C.W;
  const core = Array.from({ length: 25 }, (_, row) => state.tiles.slice(row * C.W, row * C.W + 34)).flat();
  const originalCore = JSON.parse(JSON.stringify(core));
  state.tiles = core;
  state.animals = [goat];
  for (const animal of state.animals) {
    for (const key of ['pos', 'from', 'origin', 'pen']) animal[key] = legacyIndex(animal[key]);
  }
  for (const person of state.colonists) {
    person.pos = legacyIndex(person.pos); person.from = legacyIndex(person.from);
  }
  state.piles[0].pos = legacyIndex(C.home);
  for (const site of state.trails.locations) site.pos = legacyIndex(site.pos);
  for (const id of Object.keys(state.valleyAreas)) state.valleyAreas[id] = legacyIndex(state.valleyAreas[id]);
  delete state.frontierSites;
  delete state.frontierWildlife;
  C.expandSave(state);
  assert.deepEqual(Array.from({ length: 25 }, (_, row) => state.tiles.slice(row * C.W, row * C.W + 34)).flat(), originalCore);
  assert.equal(state.tiles[pos].buildWork, 1);
  assert.equal(goat.pen, pen);
  assert.equal(state.piles[0].pos, C.home);
  assert.ok(state.frontierSites.highpass);
  const upgraded = JSON.stringify(state);
  C.expandSave(state);
  assert.equal(JSON.stringify(state), upgraded);
});
