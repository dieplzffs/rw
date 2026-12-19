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

test('a distant fertile strip cannot pull the first growing zone away from the camp', () => {
  const {s,step} = householdCamp();
  for (let pos=0;pos<s.tiles.length;pos++) {
    const x = pos%C.W - C.home%C.W;
    if (s.tiles[pos].type !== 'hut') s.tiles[pos] = {type:'grass',variant:0,biome:x>=12?'meadow':'upland'};
  }
  s.tick = 0;
  assert.ok(C.setAutoColony(s,true));
  step();
  const fields = s.tiles.flatMap((t,i) => t.colony === undefined && (t.type === 'field' || t.order === 'field') ? [i] : []);
  assert.ok(fields.length >= 5);
  assert.ok(fields.every(pos => C.findPath(s,C.home,pos)?.length <= 7));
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

test('a planner opens the stone layer in front of a vein even with an unreachable older order', () => {
  const {s,step} = householdCamp();
  s.tick = 0;
  s.stock.wood = 50;
  s.stock.stone = 16;
  s.research = {completed:['preservation','stonecraft','irrigation','trailcraft'],progress:{}};
  for (const tile of s.tiles) if (tile.type !== 'hut') {
    tile.type='grass';
    delete tile.order;
  }
  const bad = C.home-6, seam = C.home+5;
  for (const pos of [bad,seam]) {
    s.tiles[pos].type='copperVein';
    for (const offset of [-1,1,C.W,-C.W]) s.tiles[pos+offset].type='wall';
  }
  s.tiles[bad].order='mineCopper';
  s.tiles[seam-1].type='rock';
  assert.ok(C.setAutoColony(s,true));
  step();
  assert.equal(s.tiles[seam-1].order,'mineRock');
  assert.equal(s.tiles[seam].order,'mineCopper');
  assert.equal(s.tiles[bad].order,'mineCopper');
});

test('a research shortage follows the loose cargo, its actual workshop, and the funded project', () => {
  const {s} = camp();
  s.research = {completed:['preservation','stonecraft','irrigation'],progress:{}};
  const step = () => C.researchSupply(s,C.researchStatus(s,'bronze'));
  const pos = C.home+3;
  assert.equal(step().tool,'smelter');
  s.tiles[pos].type = 'smelter';
  assert.equal(step().tool,'mineArea');
  s.piles.push({pos:C.home+1,key:'copperOre',amount:2});
  assert.equal(step().pos,C.home+1);
  s.stock.copperOre = s.piles.pop().amount;
  assert.equal(step().pos,pos);
  s.stock.copper = 2;
  assert.equal(step(),null);
  assert.ok(C.setResearch(s,'bronze'));
  assert.equal(step(),null);
});

test('ore barter respects the seller reserve and arrives as one physical load across a reload', () => {
  const {s} = camp(), group = C.prepareFactions(s).groups[0];
  s.valley.groups = [group];
  group.met = true;
  group.pos = C.home+4;
  for (const [i,p] of group.colonists.entries()) p.pos = p.from = group.pos+i;
  s.stock.wood = 20;
  group.stock.copperOre = 6;
  assert.equal(C.factionAction(s,group.id,'copperOre'),false);
  s.research = {completed:['preservation','stonecraft'],progress:{}};
  group.stock.copperOre = 5;
  assert.equal(C.factionAction(s,group.id,'copperOre'),false);
  assert.equal(s.stock.wood,20);
  group.stock.copperOre = 6;
  group.stacks = [{pos:group.pos,key:'copperOre',amount:6}];
  assert.ok(C.factionAction(s,group.id,'copperOre'));
  assert.equal(group.stock.copperOre,2);
  assert.equal(group.stacks[0].amount,2);
  assert.equal(s.stock.wood,12);
  assert.equal(C.factionAction(s,group.id,'copperOre'),false);
  const copy = reload(s), seller = copy.valley.groups[0];
  copy.pause = false;
  for (const c of copy.colonists) c.drafted = true;
  for (let i=0;i<20 && !seller.visit?.delivered;i++) assert.ok(C.advance(copy,C.emptyMeta()));
  assert.ok(seller.visit?.delivered);
  assert.equal(copy.stock.copperOre,0);
  assert.deepEqual(copy.piles.filter(p=>p.key==='copperOre').map(p=>p.amount),[4]);
  assert.ok(copy.log.some(entry=>entry.text.includes('4 медной руды')));
});

test('a failed ore delivery refunds both settlements exactly once', () => {
  const {s,step} = camp(), group = C.prepareFactions(s).groups[0];
  s.valley.groups = [group];
  s.research = {completed:['stonecraft'],progress:{}};
  s.stock.wood = 20;
  group.met = true;
  group.stock.ironOre = 7;
  assert.ok(C.factionAction(s,group.id,'ironOre'));
  group.visit.due = s.tick+1;
  step(); step();
  assert.equal(s.stock.wood,20);
  assert.equal(group.stock.ironOre,7);
  assert.equal(group.visit,undefined);
  assert.equal(s.piles.some(p=>p.key==='ironOre'),false);
});

const {joinedWorkshops}=require('./workshop-fixture.cjs');

test('a joined frontier with a working line continues identically after a save mid-delivery',()=>{
  const {s:world,meta}=joinedWorkshops(3);
  const {checkContinuation}=require('./continuation.cjs');
  const result=checkContinuation({world,meta},52,130,8);
  assert.equal(result.end,189);
  assert.ok(world.grid.batches>=1);
});

test('a worker cut off from the workshop is identified until another hauler is assigned',()=>{
  const {C,s,home}=joinedWorkshops();
  const trap=home+8;
  for(const offset of [1,-1,C.W,-C.W]) s.tiles[trap+offset].type='wall';
  for(const worker of s.colonists.slice(1)) C.setWorkPriority(s,worker.id,'haul',0);
  s.colonists[0].pos=s.colonists[0].from=trap;
  const restored=reload(s);
  assert.deepEqual(C.industryStatus(restored).supplyRun,{status:'isolated',worker:s.colonists[0].id});
  C.setWorkPriority(restored,restored.colonists[1].id,'haul',1);
  assert.equal(C.industryStatus(restored).supplyRun.status,'ready');
});

for (const virtual of [false,true]) test('united districts haul '+(virtual?'unplaced reserves':'real ore')+' to the workshop across a save',()=>{
  const {C,s,meta,home,station,dest}=joinedWorkshops(1,{virtual});
  assert.equal(C.ownerOf(s,station),-1);
  assert.equal(C.industryStatus(s).supplyRun.dest,dest);
  assert.ok(C.advance(s,meta));
  const carriers=s.colonists.filter(c=>c.task?.freight);
  assert.equal(carriers.length,1);
  const courier=carriers[0];
  assert.equal(courier.carry.amount,2);
  assert.equal(C.industryStatus(s).supplyRun.worker,courier.id);
  assert.deepEqual([s.grid.batches,s.grid.charge,s.stock.ironOre],[0,4,4]);
  assert.match(C.decisionReason(s,courier),/Подвоз сырья/);
  const saved=reload(s);
  saved.pause=false;
  let received=false;
  for(let i=0;i<80 && !saved.grid.batches;i++) {
    assert.ok(C.advance(saved,meta));
    const delivery=saved.stacks.find(item=>item.pos===dest);
    if (delivery) {
      received=true;
      assert.deepEqual([delivery.key,delivery.amount],['ironOre',2]);
    }
    const cargo=saved.colonists.reduce((n,c)=>n+(c.carry?.key==='ironOre'?c.carry.amount:0),0);
    assert.equal(saved.stock.ironOre+cargo+saved.grid.batches*2,6);
    assert.equal(saved.colonists.filter(c=>c.task?.freight).length<=1,true);
  }
  assert.ok(received);
  assert.equal(saved.grid.batches,1);
  assert.equal(saved.grid.charge,2);
  assert.equal(saved.stock.ironOre,4);
  if(!virtual) assert.equal(saved.stacks.find(item=>item.pos===home).amount,4);
  assert.equal(saved.piles.find(item=>item.pos===C.productionCell(saved,station)).amount,2);
});

test('workshop reach counts twelve walkable steps, including detours around fire or walls',()=>{
  const {C,s,station}=joinedWorkshops();
  const outlet=C.productionCell(s,station), pos=outlet+12;
  s.tiles[pos].stockpile=true;
  s.stacks[0].pos=pos;
  assert.equal(C.industryStatus(s).nearby,2);
  s.fires=[{pos:outlet+4}];
  assert.equal(C.industryStatus(s).nearby,0);
  assert.equal(C.industryStatus(s).supplyRun.status,'ready');
  s.fires=[];
  s.tiles[outlet+4].type='wall';
  const restored=reload(s);
  assert.equal(C.industryStatus(restored).nearby,0);
  assert.equal(C.industryStatus(restored).supplyRun.source,pos);
});

test('a stocked workshop wins over a closer empty one and consumes only its own unreserved lots',()=>{
  const {C,s,home,station,dest,meta}=joinedWorkshops();
  s.tiles[home+3].type='smelter';
  s.stock.ironOre=9;
  s.stacks.push({pos:dest,key:'ironOre',amount:3});
  const worker=s.colonists[0];
  worker.task={job:'haul',pos:dest,key:'ironOre',path:[home+1],
    input:{key:'ironOre',amount:1,stored:true,source:dest}};
  // Both workshops could run, so block the original supply with a real reservation.
  s.colonists[1].task={job:'haul',pos:home,key:'ironOre',path:[home],
    input:{key:'ironOre',amount:6,stored:true,source:home}};
  const plan=C.industryStatus(s);
  assert.equal(plan.station,station);
  assert.equal(plan.nearby,2);
  assert.equal(plan.supplyRun,undefined);
  assert.ok(C.advance(s,meta));
  assert.equal(s.grid.batches,1);
  assert.equal(s.stacks.find(item=>item.pos===dest).amount,1);
  assert.equal(s.stacks.find(item=>item.pos===home).amount,6);
});

test('no local shelf, disabled hauling and a sealed source each explain a different production stop',()=>{
  const {C,s,meta,home}=joinedWorkshops(1,{warehouse:false});
  const before=JSON.stringify(s);
  const offer=C.industryStatus(s).supplyRun;
  assert.equal(offer.status,'warehouse');
  assert.equal(JSON.stringify(s),before);
  assert.ok(C.setOrder(s,offer.spot,'stockpile'));
  for(const c of s.colonists) C.setWorkPriority(s,c.id,'haul',0);
  assert.equal(C.industryStatus(s).supplyRun.status,'disabled');
  assert.ok(C.advance(s,meta));
  assert.deepEqual([s.grid.batches,s.grid.charge,s.stock.ironOre],[0,4,6]);
  for(const offset of [1,-1,C.W,-C.W]) s.tiles[home+offset].type='wall';
  const restored=reload(s);
  // A sealed camp also disconnects the whole workshop.
  assert.match(C.industryStatus(restored).reason,/проход/);
  restored.camp=home+3;
  assert.equal(C.industryStatus(restored).supplyRun.status,'blocked');
});

test('a winter interruption preserves the freight destination across a save without requesting a second load',()=>{
  const {C,s,meta,dest}=joinedWorkshops();
  assert.ok(C.advance(s,meta));
  const carrier=s.colonists.find(c=>c.task?.freight);
  carrier.task={job:'shelter',pos:carrier.pos,path:[]};
  const restored=reload(s);
  restored.pause=false;
  const resting=C.industryStatus(restored).supplyRun;
  assert.equal(resting.status,'paused');
  assert.equal(resting.worker,carrier.id);
  const worker=restored.colonists.find(c=>c.id===carrier.id);
  worker.task=null;
  // Give every other hauler a chance to claim another pickup first.
  restored.colonists.push(restored.colonists.shift());
  assert.ok(C.advance(restored,meta));
  assert.equal(worker.task?.pos,dest);
  assert.equal(worker.task?.job,'deliver');
  assert.equal(restored.colonists.filter(c=>c.task?.freight).length,1);
  assert.equal(restored.stock.ironOre,4);
});

test('a resumed workshop delivery falls back to regular storage when its shelf was removed',()=>{
  const {C,s,meta,home,dest}=joinedWorkshops();
  assert.ok(C.advance(s,meta));
  const worker=s.colonists.find(c=>c.task?.freight);
  worker.task=null;
  assert.ok(C.setOrder(s,dest,'removeStockpile'));
  for(let i=0;i<8 && worker.carry;i++) assert.ok(C.advance(s,meta));
  assert.equal(worker.carry,undefined);
  assert.equal(s.stacks.find(item=>item.pos===home).amount,6);
  assert.equal(s.stock.ironOre,6);
  assert.equal(C.industryStatus(s).supplyRun.status,'warehouse');
});

test('stopping an automatic line releases a pending pickup but does not destroy cargo in hand',()=>{
  for (const loaded of [false,true]) {
    const {C,s,meta,home,dest}=joinedWorkshops();
    if (!loaded) for(const [i,c] of s.colonists.entries()) c.pos=c.from=home+7+i;
    assert.ok(C.advance(s,meta));
    const carrier=s.colonists.find(c=>c.task?.freight);
    assert.equal(carrier.task.job,loaded?'deliver':'haul');
    assert.ok(C.colonyCommand(s,-1,{kind:'industry',line:null}));
    if (!loaded) assert.equal(carrier.task,null);
    else {
      assert.equal(carrier.carry.amount,2);
      for(let i=0;i<60 && carrier.carry;i++) assert.ok(C.advance(s,meta));
      assert.equal(s.stacks.find(item=>item.pos===dest).amount,2);
    }
    assert.deepEqual([s.stock.ironOre,s.grid.batches,s.grid.charge],[6,0,4]);
  }
});

test('workshop freight rechecks the stockpile before lifting cargo and respects an existing reservation',()=>{
  const {C,s,meta,home,dest}=joinedWorkshops();
  for(const [i,c] of s.colonists.entries()) c.pos=c.from=home+6+i;
  s.stock.ironOre=s.stacks[0].amount=2;
  assert.ok(C.advance(s,meta));
  const carrier=s.colonists.find(c=>c.task?.freight);
  assert.equal(carrier.task.input.amount,2);
  assert.equal(C.industryStatus(s).supplyRun.status,'haul');
  assert.ok(C.setOrder(s,dest,'removeStockpile'));
  for(let i=0;i<10;i++) assert.ok(C.advance(s,meta));
  assert.equal(carrier.carry,undefined);
  assert.equal(s.stock.ironOre,2);
  assert.equal(C.industryStatus(s).supplyRun.status,'warehouse');
});

test('a nearby hauler relieves an empty automatic trip to the outlet but leaves a direct order alone',()=>{
  for (const manual of [false,true]) {
    const {C,s,meta,station}=joinedWorkshops();
    const outlet=C.productionCell(s,station),[distant,local]=s.colonists;
    s.piles.push({key:'iron',amount:2,pos:outlet});
    distant.task={job:'haul',key:'iron',pos:outlet,path:C.findPath(s,distant.pos,outlet),manual};
    local.pos=local.from=outlet-2;
    assert.ok(C.advance(s,meta));
    const claim=s.colonists.filter(c=>c.task?.job==='haul' && c.task.pos===outlet);
    assert.deepEqual(claim.map(c=>c.id),[manual?distant.id:local.id]);
  }
});

test('a split batch requests only the missing unit and keeps reserved ore out of manual work',()=>{
  const {C,s,meta,home,dest}=joinedWorkshops();
  s.stacks[0].amount=1;
  s.stacks.push({pos:dest,key:'ironOre',amount:1});
  s.stock.ironOre=2;
  for(const [i,c] of s.colonists.entries()) c.pos=c.from=home+6+i;
  const plan=C.industryStatus(s);
  assert.equal(plan.nearby,1);
  assert.equal(plan.supplyRun.amount,1);
  assert.ok(C.advance(s,meta));
  assert.equal(C.smeltable(s,'iron'),false);
  assert.equal(s.stock.ironOre,2);
  assert.ok(C.colonyCommand(s,-1,{kind:'industry',line:null}));
  assert.equal(C.smeltable(s,'iron'),true);
});

test('an automatic kitchen transports the original food type, keeps its age and avoids an incompatible warehouse',()=>{
  const {C,s,meta,home,station,dest}=joinedWorkshops();
  s.tiles[station].type='kitchen';
  s.research.completed.push('computing');
  s.grid.line='meal';
  s.stacks=[{pos:home,key:'roots',amount:4,wear:11}];
  s.stock.food=4;
  s.tiles[dest].stockpileFilter=['wood'];
  assert.equal(C.industryStatus(s).supplyRun.status,'warehouse');
  delete s.tiles[dest].stockpileFilter;
  assert.ok(C.advance(s,meta));
  const runner=s.colonists.find(c=>c.task?.freight);
  assert.equal(runner.carry.key,'roots');
  assert.ok(runner.carry.wear>=11);
  assert.equal(runner.carry.amount,2);
  assert.equal(s.stock.food,2);
  assert.equal(s.grid.charge,4);
});

test('automated batches pick the nearest accessible workshop and skip a sealed outlet',()=>{
  const {s}=camp();
  const far=C.home-5*C.W, near=C.home+2;
  s.tiles[far].type=s.tiles[near].type='smelter';
  s.research={completed:['grid'],progress:{}};
  s.stock.ironOre=6;
  s.stock.wood=8;
  assert.ok(C.colonyCommand(s,-1,{kind:'industry',line:'iron'}));
  assert.equal(C.industryStatus(s).output,C.productionCell(s,near));
  const outlet=C.productionCell(s,near);
  // A worker can walk slowly across a smelter. Enclose both cells.
  for (const cell of [near,outlet]) for (const k of [1,-1,C.W,-C.W])
    if (![near,outlet].includes(cell+k)) s.tiles[cell+k].type='wall';
  const copy=reload(s);
  assert.equal(C.findPath(copy,C.home,outlet),null);
  assert.equal(C.industryStatus(copy).output,C.productionCell(copy,far));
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
