'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');
const Timing = require('../Colony/Web/frame-timing.js');
const {fresh,checkContinuation} = require('./continuation.cjs');
const {summarizeFood} = require('./food-report.cjs');
const C = Sim.forMap(1);

test('food reports count observed days and person time when a camp closes before the end',()=>{
  const first={mode:'valley',seed:42,camp:-1,alive:4,closure:null,deaths:[],housing:{samples:10},
    nutrition:{shortDawns:2,shortWithLoose:2,shortCoveredByLoose:1,emptyDawns:0,
      personTicks:1800,hungryTicks:1,delivery:{queued:1,deliver:1}}};
  const second={...first,camp:1,alive:0,closure:{day:3,reason:'departure'},housing:{samples:2},
    nutrition:{...first.nutrition,personTicks:200,hungryTicks:4,delivery:{queued:2}}};
  const source=()=> '\uFEFF'+[first,second].map(row=>JSON.stringify(row)).join('\r\n')+'\r\n';
  const report=summarizeFood(source());
  assert.equal(report.dawns,12);
  assert.equal(report.inhabited,1);
  assert.equal(report.hungryPer10000,25);
  assert.deepEqual(report.delivery,{queued:3,deliver:1});
  assert.equal(report.closures[0].reason,'departure');
  second.nutrition.delivery.queued=1;
  assert.throws(()=>summarizeFood(source()),/Missing delivery/);
  delete second.nutrition.delivery;
  assert.equal(summarizeFood(source()).delivery,null);
  second.camp=-1;
  assert.throws(()=>summarizeFood(source()),/Duplicate camp/);
});

test('frontier planners keep the same construction priorities and hauling routes after reload',()=>{
  const live=fresh(42);
  const result=checkContinuation(live,110,84,8);
  assert.equal(result.end,194);
  assert.equal(result.camps.length,3);
});

test('the next four meals cross the first frost without counting the previous meal again',()=>{
  const s=valley();
  s.tick=3*C.DAY-4;
  s.stock.food=9;
  const before=JSON.stringify(s);
  const full=C.rationForecast(s);
  assert.deepEqual(full.schedule.map(m=>m.tick),[144,160,176,184]);
  assert.equal(full.schedule[3].cold,true);
  assert.equal(full.firstGap.tick,184);
  assert.equal(full.missing,3);
  const light=C.rationForecast(s,'light');
  assert.deepEqual(light.schedule.map(m=>m.tick),[144,176,184]);
  assert.equal(light.missing,0);
  assert.equal(JSON.stringify(s),before);
  s.tick=184;
  s.weather='cold';
  assert.deepEqual(C.rationForecast(s).schedule.map(m=>m.tick),[192,208,224]);
});

test('the 24-hour budget matches actual withdrawals across a frost boundary on either ration plan',()=>{
  for (const plan of ['full','light']) {
    const s=valley();
    s.tick=3*C.DAY-4;
    s.rations=plan;
    const forecast=C.rationForecast(s);
    const consumed=[];
    for (let i=0;i<C.DAY;i++) {
      const before=s.stock.food;
      step(s);
      if (before!==s.stock.food) consumed.push([s.tick,before-s.stock.food]);
    }
    assert.deepEqual(consumed,forecast.schedule.map(m=>[m.tick,m.portions]));
    assert.equal(s.stock.food,forecast.available-forecast.needed);
  }
});

test('ration budgets respect private stores, children, captive meals, deliveries and cooking reservations',()=>{
  const s=valley(), other=C.colonies(s)[1];
  s.tick=10;
  s.children=[{id:82}];
  s.valley.prisoners=[{status:'captive',since:3},{status:'down',since:4}];
  s.stock.food=2;
  s.colonists[0].task={job:'cook',input:{key:'food',virtual:true,amount:2}};
  s.colonists[1].task={job:'eat',source:C.home};
  s.colonists[2].carry={key:'meal',amount:3};
  s.stacks=[{pos:C.home,key:'meal',amount:11}];
  s.piles=[{pos:C.home+1,key:'berries',amount:15}];
  const budget=C.rationForecast(s);
  assert.equal(budget.available,10);
  assert.equal(budget.needed,13);
  assert.equal(budget.missing,3);
  assert.equal(budget.firstGap.tick,19);
  assert.deepEqual(budget.schedule.filter(row=>row.rawShort).map(m=>m.tick),[19,35,51]);
  assert.equal(budget.schedule.find(m=>m.tick===48).children,1);
  assert.equal(C.rationForecast(other).available,60);
  assert.equal(C.rationForecast(other).missing,0);
});

test('a delivery preview only credits an unclaimed pile in this camp and distinguishes cooked meals',()=>{
  const s=valley();
  s.stock.food=0;
  s.valley.prisoners=[{status:'captive',since:3}];
  const meals={pos:C.home+1,key:'meal',amount:13};
  const roots={pos:C.home+2,key:'roots',amount:12};
  s.piles.push(meals,roots);
  s.colonists[1].task={job:'eat',source:meals.pos};
  s.colonists[2].task={job:'cook',input:{source:roots.pos,key:'roots',amount:2,stored:false}};
  const before=JSON.stringify(s);
  const cooked=C.rationForecast(s,'full',meals);
  assert.equal(cooked.available,12);
  assert.equal(cooked.missing,3);
  assert.equal(cooked.firstGap.rawShort,1);
  assert.equal(C.rationForecast(s,'full',roots).missing,2);
  assert.equal(C.rationForecast(s,'light',roots).missing,0);
  assert.equal(C.rationForecast(s,'full',{...roots}).available,0);
  assert.equal(C.rationForecast(s).available,0);
  assert.equal(JSON.stringify(s),before);
});

test('phone performance sample separates tick, frame and draw costs and excludes suspended time',()=>{
  const timing=Timing.start();
  assert.equal(timing.report().fps,null);
  timing.draw(0,7);
  for(let i=1;i<=100;i++) {
    timing.draw(i*20,i===72?200:7);
    timing.tick(i);
  }
  timing.interrupt();
  timing.draw(90000,7);
  assert.deepEqual(timing.report(),{done:false,seconds:2,fps:50,frames:102,ticks:100,frameP95:20,drawP95:7,tickP95:95});
  for(let i=1;i<=1400;i++) timing.draw(90000+i*20,7);
  const final=timing.report();
  assert.equal(final.done,true);
  assert.equal(final.seconds,30);
  timing.tick(1000);
  timing.draw(200000,1000);
  assert.deepEqual(timing.report(),final);
});

function valley() {
  const s = C.create(711, undefined, {mapVersion:1, scenario:'pioneers', colonyCount:2});
  s.tick = 6;
  s.weather = 'clear';
  s.pause = false;
  s.animals = [];
  for (const seat of C.colonies(s)) {
    seat.autoColony = false;
    seat.threats.next = seat.incidents.next = 100000;
    seat.stock.food = 60;
    seat.piles = [];
    seat.stacks = [];
    for (const [i,c] of seat.colonists.entries()) {
      c.pos = c.from = C.campPosition(seat) + i;
      for (const job of Object.keys(C.workTypes)) C.setWorkPriority(seat,c.id,job,0);
    }
  }
  for (const [i,tile] of s.tiles.entries()) if (!tile.site) s.tiles[i] = {type:'grass',variant:0};
  return s;
}
function step(s,n=1) {
  const meta = Sim.emptyMeta();
  for (let i=0;i<n;i++) assert.ok(Sim.advance(s,meta));
}
function reload(s) {
  const result = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  Sim.expandSave(result);
  result.pause = false;
  return result;
}

function nearDen() {
  const s=valley(), worker=s.colonists[0], camp=C.campPosition(s);
  const den=camp+18, site=den-5;
  s.outposts={watchDen:{pos:den}};
  s.stock.wood=30;
  C.setWorkPriority(s,worker.id,'build',1);
  assert.ok(C.setOrder(s,site,'wall'));
  return {s,worker,camp,den,site};
}

test('frontier camps on maps 17 and 93 start outside known roaming ranges, even with six camps',()=>{
  const L=Sim.forMap(3);
  for (const seed of [17,93]) for(const count of [3,6]) {
    const world=L.create(seed,undefined,{scenario:'pioneers',mapVersion:3,colonyCount:count,eraProgression:true});
    assert.equal(L.colonies(world).length,count);
    for (const seat of L.colonies(world)) for (const site of L.mapSites(world).filter(site=>site.unsafeRadius)) {
      assert.ok(L.distance(L.campPosition(seat),site.pos)>site.unsafeRadius+4);
      assert.ok(seat.colonists.every(c=>L.distance(c.pos,site.pos)>site.unsafeRadius));
    }
  }
});

test('a newly discovered den suspends only this camp’s autonomous orders and keeps their progress',()=>{
  const {s,worker,camp,site,den}=nearDen();
  s.visionEnabled=true;
  s.tiles[site].buildWork=1;
  const queue=seat=>C.constructionQueue(seat,true).find(entry=>entry.pos===site);
  assert.equal(queue(s).blocked,undefined);
  step(s);
  assert.equal(worker.task.pos,site);
  for(let i=0;i<14&&!queue(s).den;i++) step(s);
  assert.equal(queue(s).blocked,'wildlife');
  assert.equal(queue(s).den,'watchDen');
  assert.equal(s.tiles[site].buildWork,1);
  assert.equal(worker.task?.wildlife,den);
  assert.match(C.decisionReason(s,worker),/логова/);
  const saved=reload(s), returning=saved.colonists[0];
  assert.equal(returning.task.wildlife,den);
  for(let i=0;i<16 && returning.task?.wildlife!=null;i++) step(saved);
  assert.ok(Math.abs(returning.pos% C.W-camp% C.W)<=2);
  assert.equal(queue(saved).den,'watchDen');
  assert.equal(saved.tiles[site].order,'wall');
  saved.outposts.watchDen.cleared=true;
  assert.equal(queue(saved).blocked,undefined);
  step(saved);
  assert.equal(returning.task?.pos,site);
  for(let i=0;i<28 && saved.tiles[site].order;i++) step(saved);
  assert.equal(saved.tiles[site].type,'wall');
});

test('one camp discovering a den does not reveal the danger to a different camp',()=>{
  const {s,den,worker,site}=nearDen();
  s.visionEnabled=true;
  const neighbor=C.colonies(s)[1],scout=neighbor.colonists[0];
  scout.pos=scout.from=den-2;
  step(s);
  assert.equal(scout.task?.wildlife,den);
  assert.equal(worker.task?.pos,site);
  assert.equal(C.constructionQueue(s,true).find(row=>row.pos===site).den,undefined);
});

test('a work suspension respects explicit orders and the exact boundary of a known den',()=>{
  const {s,worker,site,den}=nearDen();
  const safe=den-10,edge=den-9;
  assert.ok(C.setOrder(s,safe,'wall'));
  assert.ok(C.setOrder(s,edge,'wall'));
  const entries=C.constructionQueue(s,true);
  assert.equal(entries.find(row=>row.pos===safe).blocked,undefined);
  assert.equal(entries.find(row=>row.pos===edge).den,'watchDen');
  step(s);
  assert.equal(worker.task?.pos,safe);
  assert.ok(C.orderConstruction(s,[worker.id],site,'wall'));
  step(s,7);
  assert.equal(worker.task?.manual,true);
  assert.equal(worker.task.pos,site);
  assert.equal(C.constructionQueue(s,true).find(row=>row.pos===site).worker,worker.id);
  step(s,5);
  assert.equal(s.tiles[site].type,'wall');
  assert.equal(worker.task?.wildlife,den);
});

test('a delivery detours around a den and a carrier already inside keeps the load on withdrawal',()=>{
  const {s,worker,den,camp}=nearDen();
  const destination=den+11;
  worker.carry={key:'wood',amount:3};
  worker.task={job:'deliver',pos:destination,path:Array.from({length:destination-camp},(_,i)=>camp+i+1)};
  step(s);
  assert.equal(worker.task?.path.at(-1),destination);
  const distance=pos=>Math.abs(pos%C.W-den%C.W)+Math.abs(Math.floor(pos/C.W)-Math.floor(den/C.W));
  assert.ok(worker.task.path.every(pos=>distance(pos)>9));
  worker.pos=worker.from=den-4;
  step(s);
  assert.equal(worker.task?.wildlife,den);
  assert.equal(worker.carry.amount,3);
  assert.equal(worker.task.path.at(-1),camp);
  assert.ok(worker.task.path.every(pos=>distance(pos)>4));
});

test('when camp is sealed a stranded builder first reaches safe ground',()=>{
  const {s,worker,camp,den}=nearDen();
  worker.pos=worker.from=den-6;
  for (const step of [1,-1,C.W,-C.W]) s.tiles[camp+step]={type:'wall',variant:0};
  step(s);
  assert.equal(worker.task?.wildlife,den);
  const exit=worker.task.pos;
  assert.ok(C.distance(den,exit)>9);
  assert.notEqual(exit,camp);
  for(let i=0;i<8 && worker.pos!==exit;i++) step(s);
  assert.equal(worker.pos,exit);
});

test('a camp does not send its emergency hauler to food inside a known den',()=>{
  const {s,worker,camp,den}=nearDen();
  C.setWorkPriority(s,worker.id,'haul',1);
  s.stock.food=0;
  s.piles.push({pos:camp+9,key:'roots',amount:6});
  assert.equal(C.foodRecovery(s).shipment.status,'danger');
  step(s);
  assert.notEqual(worker.task?.pos,den-9);
  s.outposts.watchDen.cleared=true;
  assert.equal(C.foodRecovery(s).loose?.amount,6);
});

test('hunger damage promotes a nearby harvest without overriding a disabled farming job',()=>{
  for (const level of [0,2]) {
    const s=valley(),[worker,patient]=s.colonists,site=worker.pos-1,row=worker.pos+C.W;
    patient.hunger=52;
    s.stock.food=0;
    s.stock.wood=30;
    C.setWorkPriority(s,worker.id,'build',1);
    C.setWorkPriority(s,worker.id,'farm',level);
    assert.ok(C.setOrder(s,site,'wall'));
    s.tiles[row]={type:'field',variant:0,ready:s.tick-1};
    step(s);
    assert.equal(worker.task?.job,level?'farm':'build');
    assert.equal(worker.task?.pos,level?row:site);
  }
});

test('a suspended mining order does not prevent the camp sourcing stone elsewhere for research',()=>{
  const s=C.create(711,undefined,{mapVersion:1,scenario:'pioneers',colonyCount:1,eraProgression:true});
  const home=C.campPosition(s),risky=home+4,safe=home-5;
  for(let y=-13;y<=13;y++) for(let x=-13;x<=13;x++) s.tiles[home+x+y*C.W]={type:'grass',variant:0};
  for(let i=0;i<3;i++) s.tiles[home-C.W-1-i].type='hut';
  s.tick=8;
  s.pause=false;
  s.animals=[];
  s.threats.next=s.incidents.next=100000;
  Object.assign(s.stock,{food:100,wood:140,stone:0});
  s.research={completed:['preservation','irrigation','trailcraft'],progress:{},active:null};
  s.outposts={watchDen:{pos:home+11}};
  s.tiles[risky]={type:'boulder',variant:0,order:'mine'};
  s.tiles[safe]={type:'boulder',variant:0};
  assert.ok(C.setAutoColony(s,true));
  step(s);
  assert.equal(s.tiles[safe].order,'mine');
  for(let i=0;i<100 && s.research.active!=='stonecraft';i++) step(s);
  assert.equal(s.research.active,'stonecraft');
  assert.equal(s.tiles[risky].order,'mine');
});

test('a sheltered settler finishes a carried ration on a bed even after reload',()=>{
  const s=valley(),worker=s.colonists[0],pos=worker.pos;
  s.tiles[pos]={type:'bed',variant:0,rotation:0};
  s.weather='cold';
  s.tick=39;
  s.stock.food=0;
  worker.hunger=24;
  worker.task={job:'shelter',pos,path:[]};
  worker.carry={key:'roots',amount:1};
  step(s);
  assert.equal(worker.task?.job,'eat');
  assert.ok(worker.task.eating);
  const saved=reload(s),diner=saved.colonists[0];
  step(saved);
  assert.equal(diner.carry,undefined);
  assert.equal(diner.hunger,2);
  assert.notEqual(diner.task?.job,'eat');
  assert.equal(saved.stock.food,0);
});

test('a food order stays visible from the queue to the shelf without crediting a promise',()=>{
  const s=valley(), worker=s.colonists[0];
  const pile={pos:C.home+4,key:'roots',amount:13};
  s.piles.push(pile);
  s.stock.food=0;
  assert.equal(C.foodRecovery(s).canHaul,false);
  assert.ok(C.setWorkPriority(s,worker.id,'haul',2));
  const before=JSON.stringify(s), offer=C.foodRecovery(s);
  assert.equal(offer.loose,pile);
  assert.equal(offer.amount,8);
  assert.equal(C.rationForecast(s,'full',offer.loose,offer.amount).missing,1);
  assert.equal(JSON.stringify(s),before);
  assert.ok(C.prioritizePile(s,pile.pos,pile.key));
  assert.equal(C.foodRecovery(s).shipment.status,'queued');
  step(s);
  const assigned=C.foodRecovery(s);
  assert.equal(assigned.loose,undefined);
  assert.equal(assigned.shipment.status,'haul');
  assert.equal(assigned.shipment.worker,worker.id);
  for(let i=0;i<8&&!worker.carry;i++) step(s);
  const trip=C.foodRecovery(s).shipment;
  assert.equal(trip.status,'deliver');
  assert.equal(trip.amount,8);
  assert.equal(C.rationForecast(s).available,0);
  const saved=reload(s);
  assert.deepEqual(C.foodRecovery(saved).shipment,trip);
  for(let i=0;i<8&&!saved.stock.food;i++) step(saved);
  assert.equal(saved.stock.food,8);
  assert.equal(saved.piles[0].amount,5);
  assert.equal(C.foodRecovery(saved).shipment.status,'queued');
});

test('pickup hints skip reserved food, distinguish closed routes and apply the actual warehouse filter',()=>{
  const s=valley(),[worker,cook]=s.colonists;
  C.setWorkPriority(s,worker.id,'haul',1);
  const pos=C.home+4, store=C.home+C.W;
  const pile={pos,key:'roots',amount:5};
  s.piles.push(pile);
  cook.task={job:'cook',input:{source:pos,key:'roots',stored:false,amount:5}};
  assert.equal(C.foodRecovery(s).shipment.status,'reserved');
  cook.task.input.amount=3;
  assert.equal(C.foodRecovery(s).amount,2);
  assert.ok(C.setOrder(s,store,'stockpile'));
  assert.ok(C.setStockpileRules(s,store,'materials',false));
  assert.equal(C.foodRecovery(s).shipment.status,'storage');
  assert.ok(C.setStockpileRules(s,store,'food',false));
  const ring=[pos-1,pos+1,pos-C.W,pos+C.W];
  for(const p of ring)s.tiles[p].type='wall';
  assert.equal(C.foodRecovery(s).shipment.status,'access');
  s.tiles[pos-1].type='grass';
  s.fires=[{pos:pos-1,until:20}];
  assert.equal(C.foodRecovery(s).shipment.status,'danger');
  const safe={pos:C.home-3,key:'meal',amount:1};
  s.piles.push(safe);
  assert.equal(C.foodRecovery(s).loose,safe);
  s.piles.pop();
  s.fires=[];
  assert.equal(C.foodRecovery(s).loose,pile);
});

test('a cold courier can shelter with food and resume after reload without inflating the reserve',()=>{
  const s=valley(),worker=s.colonists[0];
  worker.carry={key:'jerky',amount:3};
  worker.task={job:'shelter',pos:worker.pos,path:[]};
  s.stock.food=1;
  const saved=reload(s),trip=C.foodRecovery(saved).shipment;
  assert.equal(trip.worker,worker.id);
  assert.equal(trip.status,'paused');
  assert.equal(trip.amount,3);
  assert.equal(C.rationForecast(saved).available,1);
  step(saved,4);
  assert.equal(saved.stock.food,4);
  assert.equal(C.foodRecovery(saved).shipment,undefined);
});

test('a cut off pickup remains queued while a hostile occupies the food and returns when it leaves',()=>{
  const s=valley(),worker=s.colonists[0],pos=C.home+4;
  C.setWorkPriority(s,worker.id,'haul',1);
  s.piles.push({pos,key:'roots',amount:3,urgent:true});
  s.animals.push({kind:'wolf',pos});
  assert.equal(C.foodRecovery(s).shipment.status,'danger');
  s.animals[0].defeated=true;
  assert.equal(C.foodRecovery(s).shipment.status,'queued');
  worker.task={job:'shelter',pos:worker.pos,path:[]};
  assert.equal(C.foodRecovery(s).shipment.status,'shelter');
  C.setWorkPriority(s,worker.id,'haul',0);
  assert.equal(C.foodRecovery(s).shipment.status,'disabled');
});

test('a partially full pantry limits the load and preserves the remaining food at the field',()=>{
  const s=valley(),worker=s.colonists[0];
  const pos=C.home+4, store=C.home+5;
  assert.ok(C.setWorkPriority(s,worker.id,'haul',1));
  assert.ok(C.setOrder(s,store,'stockpile'));
  assert.ok(C.setStockpileRules(s,store,'food',true));
  // Occupy the emergency overflow space outside the marked warehouse.
  for(let y=-3;y<=3;y++)for(let x=-3;x<=3;x++) {
    if(Math.abs(x)+Math.abs(y)<=3) s.stacks.push({pos:C.home+y*C.W+x,key:'wood',amount:1});
  }
  s.stock.wood=s.stacks.length;
  const shelf={pos:store,key:'roots',amount:73};
  s.stacks.push(shelf);
  s.stock.food=73;
  s.piles.push({pos,key:'roots',amount:8});
  assert.equal(C.foodRecovery(s).amount,2);
  step(s);
  assert.equal(worker.task.job,'haul');
  // One portion is put away before the hauler gets to the field.
  shelf.amount++;
  s.stock.food++;
  for(let i=0;i<8&&!worker.carry;i++)step(s);
  assert.equal(worker.carry.amount,1);
  assert.equal(s.piles[0].amount,7);
  for(let i=0;i<3&&worker.carry;i++)step(s);
  assert.equal(shelf.amount,75);
  assert.equal(C.foodRecovery(s).shipment.status,'storage');
});

test('a fire can cut a food route after dispatch and haulers take a detour without losing cargo',()=>{
  const s=valley(),worker=s.colonists[0];
  s.tick=17; // Start after lunch so that nobody eats the delivery on the way.
  C.setWorkPriority(s,worker.id,'haul',1);
  const pos=C.home+5;
  s.stock.food=2;
  s.piles=[{pos,key:'jerky',amount:4,urgent:true}];
  step(s);
  assert.equal(worker.task.job,'haul');
  const fire=worker.task.path[0];
  s.tiles[fire].type='field';
  s.fires=[{pos:fire,until:45,spreadAt:40}];
  step(s);
  assert.notEqual(worker.pos,fire);
  assert.ok(!worker.task?.path.includes(fire));
  for(let i=0;i<12&&!worker.carry;i++) {
    step(s);
    assert.notEqual(worker.pos,fire);
    assert.ok(!worker.task?.path.includes(fire));
  }
  assert.equal(worker.carry?.amount,4);
  for(let i=0;i<12&&worker.carry;i++) {
    step(s);
    assert.notEqual(worker.pos,fire);
  }
  assert.equal(worker.carry,undefined);
  assert.equal(s.stacks.filter(p=>p.key==='jerky').reduce((n,p)=>n+p.amount,0),4);
});

test('one nearby winter delivery gets a head start without overriding work settings or manual orders',()=>{
  for(const [priority,stock,expected] of [[2,6,true],[2,15,false],[0,6,false],[3,6,false]]) {
    const s=valley(), [worker,other,ordered]=s.colonists;
    s.weather='cold';
    s.tick=20;
    s.stock.food=stock;
    for (const c of s.colonists) {
      C.setWorkPriority(s,c.id,'haul',priority);
      C.setWorkPriority(s,c.id,'farm',1);
      s.tiles[c.pos]={type:'field',fieldCrop:'roots',fieldZoneId:1,ready:1,plantedCrop:'roots'};
    }
    ordered.task={job:'move',manual:true,pos:ordered.pos+2,path:[ordered.pos+1,ordered.pos+2]};
    s.piles=[{pos:C.home+4,key:'roots',amount:6},{pos:C.home-4,key:'berries',amount:3}];
    step(s);
    assert.equal(ordered.task.job,'move');
    assert.equal(!!worker.task?.winterRun,expected);
    assert.ok(!other.task?.winterRun);
    if(expected) {
      assert.equal(worker.task.job,'haul');
      assert.match(C.decisionReason(s,worker),/утренней трапезы/);
    }
  }
});

function emergencyField() {
  const s=valley(),worker=s.colonists[0],pos=C.home+3;
  s.tick=7;
  s.stock.food=0;
  s.weather='cold';
  worker.hunger=80;
  worker.energy=56;
  C.setWorkPriority(s,worker.id,'farm',2);
  worker.task={job:'rest',pos:worker.pos,path:[]};
  Object.assign(s.tiles[pos],{type:'field',fieldCrop:'roots',plantedCrop:'roots',
    fieldZoneId:1,cropStart:0,cropNeed:1000});
  s.cropClock=660;
  return {s,worker,pos};
}

test('emergency gathering takes only half a green root crop, once, and survives a save',()=>{
  const {s,worker,pos}=emergencyField();
  for(const other of s.colonists.slice(1)) C.setWorkPriority(s,other.id,'farm',2);
  step(s);
  const helpers=s.colonists.filter(c=>c.task?.emergencyGather);
  assert.equal(helpers.length,1);
  assert.equal(helpers[0].task.pos,pos);
  assert.match(C.decisionReason(s,helpers[0]),/половину урожая/);
  const loaded=reload(s);
  for(let i=0;i<10&&!loaded.piles.length;i++)step(loaded);
  assert.equal(loaded.piles[0]?.key,'roots');
  assert.equal(loaded.piles[0].amount,3);
  assert.equal(C.cropStage(loaded,loaded.tiles[pos]),'fallow');
  assert.equal(loaded.stock.food,0);
  assert.equal(worker.hunger,80);
});

test('emergency gathering with hauling takes the harvest along without a second trip or a duplicate stock entry',()=>{
  const {s,worker,pos}=emergencyField();
  C.setWorkPriority(s,worker.id,'haul',1);
  for(let i=0;i<8&&!worker.carry;i++)step(s);
  assert.equal(worker.pos,pos);
  assert.equal(worker.carry?.key,'roots');
  assert.equal(worker.carry.amount,3);
  assert.equal(worker.task?.job,'deliver');
  assert.equal(C.foodRecovery(s).shipment.amount,3);
  assert.equal(s.piles.length,0);
  assert.equal(s.stock.food,0);
  const saved=reload(s);
  assert.equal(saved.colonists[0].carry.amount,3);
  assert.equal(C.rationForecast(saved).available,0);
});

test('emergency gathering prefers ripe food, cancels after resupply and respects orders',()=>{
  const {s,worker,pos}=emergencyField();
  Object.assign(s.tiles[pos+2],{type:'field',fieldCrop:'grain',plantedCrop:'grain',ready:1,fieldZoneId:2});
  step(s);
  assert.equal(worker.task?.pos,pos+2);
  assert.ok(worker.task.emergencyGather);
  s.stock.food=10;
  step(s);
  assert.ok(!worker.task?.emergencyGather);
  assert.equal(C.cropStage(s,s.tiles[pos]),'green');
  for(const reason of ['work','manual','sleep','seedling','grain','danger','mild','stock']) {
    const {s,worker,pos}=emergencyField();
    if(reason==='work') C.setWorkPriority(s,worker.id,'farm',0);
    if(reason==='manual') worker.task.manual=true;
    if(reason==='sleep') worker.energy=10;
    if(reason==='seedling') s.cropClock=200;
    if(reason==='grain') s.tiles[pos].plantedCrop='grain';
    if(reason==='danger') s.fires=[{pos,until:20,spreadAt:19}];
    if(reason==='mild') worker.hunger=54;
    if(reason==='stock') s.stock.food=4;
    step(s);
    assert.ok(!worker.task?.emergencyGather,reason);
    assert.equal(s.piles.length,0);
  }
});

test('a meal that ends severe hunger can interrupt a departure once per day, including after reload',()=>{
  const s=valley(),person=s.colonists[0];
  s.tick=7;
  s.stock.food=1;
  Object.assign(person,{hunger:66,mood:4,distress:18});
  step(s);
  assert.equal(s.stock.food,0);
  assert.equal(person.hunger,44);
  assert.equal(person.fedAt,8);
  assert.ok(person.mood>12);
  assert.equal(person.distress,undefined);
  const copy=reload(s),saved=copy.colonists[0];
  for(const [tick,hunger,expected] of [[11,66,false],[55,90,false],[59,66,true]]) {
    copy.tick=tick;
    copy.stock.food=1;
    Object.assign(saved,{hunger,mood:2});
    step(copy);
    assert.equal(saved.mood>12,expected);
    assert.equal(saved.fedAt,expected?tick+1:8);
  }
});

test('risk of departure has a visible deadline, pauses during care and clears after recovery',()=>{
  const s = valley(), c = s.colonists[0];
  Object.assign(c,{mood:5,distress:11,recreation:10, nextLeisure:100,energy:70});
  step(s);
  const stateBefore = JSON.stringify(s);
  const risk = C.departureStatus(s,c);
  assert.equal(risk.remaining,12);
  assert.ok(risk.warning);
  assert.match(risk.help,/отдых/);
  assert.equal(JSON.stringify(s),stateBefore);
  assert.ok(s.log.some(e=>e.text.includes('покинуть лагерь через 6 ч')));
  Object.assign(c,{hp:32,task:{job:'convalesce',pos:c.pos,path:[]},recovery:'requested'});
  assert.equal(C.departureStatus(s,c).paused,true);
  step(s);
  assert.equal(c.distress,12);
  c.mood=60;
  step(s);
  assert.equal(C.departureStatus(s,c),null);
  assert.equal(c.distress,undefined);
});

test('a patient above 55 hp can finish treatment and receive support only once a day',()=>{
  const s=valley(), [patient,host]=s.colonists;
  s.tick=15;
  Object.assign(patient,{hp:62,mood:2,distress:23,recovery:'auto',task:{job:'convalesce',pos:patient.pos,path:[]}});
  const stock=s.stock.food;
  assert.equal(C.departureStatus(s,patient).paused,true);
  step(s);
  assert.ok(s.colonists.includes(patient));
  assert.equal(patient.comfortedAt,16);
  assert.ok(patient.mood>12);
  assert.equal(C.bond(s,patient,host),1);
  assert.equal(s.stock.food,stock-3);
  const copy=reload(s), c=copy.colonists[0];
  copy.tick=31;
  c.mood=3;
  step(copy);
  assert.equal(c.comfortedAt,16);
  assert.ok(c.mood<12);
  assert.equal(c.history.filter(e=>e.text.includes('Поддержка во время лечения')).length,1);
});

test('the risk clock continues after discharge even if the patient is still in bed',()=>{
  const s=valley(), c=s.colonists[0];
  Object.assign(c,{hp:88,mood:1,distress:23,recovery:'auto',task:{job:'convalesce',pos:c.pos,path:[]}});
  assert.equal(C.departureStatus(s,c).paused,false);
  step(s);
  assert.equal(s.colonists.includes(c),false);
  assert.equal(s.valley.wanderers[0].person.id,c.id);
});

function infirmary() {
  const s=valley();
  s.tick=7;
  s.stock.food=0;
  for(let y=-2;y<=2;y++) for(let x=-1;x<=3;x++) {
    if(y===-2 || y===2 || x===-1 || x===3) s.tiles[C.home+x+y*C.W].type=x===1&&y===2?'door':'wall';
  }
  for (const [i,c] of s.colonists.entries()) {
    Object.assign(s.tiles[c.pos],{type:'bed',bedOwner:c.id});
    Object.assign(c,{hp:42+i*5,energy:90,hunger:27,recovery:'auto',task:{job:'convalesce',path:[],pos:c.pos}});
    C.setWorkPriority(s,c.id,'farm',2);
  }
  const field=C.home+1+3*C.W;
  s.tiles[field]={type:'field',ready:1,fieldZoneId:1,fieldCrop:'roots',plantedCrop:'roots'};
  return {s,field};
}

test('one mobile patient harvests actual food, earns experience and returns to care after a reload',()=>{
  const {s,field}=infirmary();
  step(s);
  const worker=s.colonists[2], xp=worker.skills.farm.xp;
  assert.equal(s.colonists.filter(c=>c.task?.relief).length,1);
  assert.equal(worker.task.pos,field);
  assert.match(C.decisionReason(s,worker),/лечении/);
  const copy=reload(s), volunteer=copy.colonists[2];
  for (let t=0;t<20 && !copy.piles.some(p=>p.key==='roots');t++) step(copy);
  const pile=copy.piles.find(p=>p.key==='roots');
  assert.equal(pile?.amount,6);
  assert.equal(copy.tiles[field].ready,undefined);
  assert.ok(volunteer.skills.farm.xp>xp);
  for (let t=0;t<20 && volunteer.task?.job!=='convalesce';t++) step(copy);
  assert.equal(volunteer.task?.job,'convalesce');
  assert.equal(volunteer.task.pos,C.home+2);
});

test('a recovering carrier shares a spare portion with a hungry neighbour and keeps the last one',()=>{
  const {s,field}=infirmary();
  s.tiles[field]={type:'grass',variant:0};
  const [patient,carrier,other]=s.colonists;
  patient.hunger=other.hunger=53;
  carrier.carry={key:'roots',amount:2};
  step(s);
  assert.equal(patient.hunger,31);
  assert.equal(other.hunger,53);
  assert.equal(carrier.carry.amount,1);
  assert.equal(s.stock.food,0);
});

test('a mobile patient sets out in daylight for ripening roots and brings the real harvest to a nearby store',()=>{
  const {s,field}=infirmary(),pos=field+11*C.W,worker=s.colonists[2];
  s.tiles[pos]={...s.tiles[field],ready:s.tick+11};
  s.tiles[field]={type:'grass',variant:0};
  assert.ok(C.setWorkPriority(s,worker.id,'haul',1));
  assert.ok(C.setOrder(s,pos-1,'stockpile'));
  step(s);
  assert.equal(worker.task?.ripening,true);
  assert.equal(worker.task.pos,pos);
  assert.ok(worker.task.path.length>12);
  const saved=reload(s), returning=saved.colonists[2];
  let delivery=false;
  for(let i=0;i<32 && !saved.stock.food;i++) {
    step(saved);
    if(saved.tick<18) assert.equal(saved.stock.food+saved.piles.length,0);
    if(returning.task?.job==='deliver' && returning.task.relief) delivery=true;
  }
  assert.ok(delivery);
  assert.ok(saved.stock.food>0);
  assert.equal(saved.tiles[pos].ready,undefined);
  step(saved);
  assert.equal(returning.task?.job,'convalesce');
});

test('the longer trip from the infirmary is unavailable at dusk or when too weak',()=>{
  for(const reason of ['dusk','weak','unripe']){
    const {s,field}=infirmary(),pos=field+11*C.W;
    s.tiles[pos]={...s.tiles[field],ready:reason==='unripe'?35:1};
    s.tiles[field]={type:'grass',variant:0};
    if(reason==='dusk') s.tick=31;
    if(reason==='weak') for(const c of s.colonists) c.hp=40;
    step(s);
    assert.ok(!s.colonists.some(c=>c.task?.relief),reason);
  }
});

test('no emergency harvest overrides requested care, work restrictions or an existing food supply',()=>{
  for(const reason of ['requested','disabled','food','unripe','weak','healthy worker']) {
    const {s,field}=infirmary();
    if (reason==='food') s.stock.food=8;
    if (reason==='unripe') s.tiles[field].ready=100;
    if (reason==='healthy worker') Object.assign(s.colonists[0],{recovery:undefined,hp:100,task:null});
    for (const c of s.colonists) {
      if (reason==='requested') c.recovery='requested';
      if (reason==='disabled') C.setWorkPriority(s,c.id,'farm',0);
      if (reason==='weak') c.hp=18;
    }
    step(s);
    assert.ok(!s.colonists.some(c=>c.task?.relief),reason);
  }
});

test('a short break between shifts finishes after reload and respects a direct order',()=>{
  const s=valley(), [a,b]=s.colonists;
  a.recreation=b.recreation=0;
  step(s);
  assert.equal(a.task.kind,'breather');
  assert.equal(a.task.work,1);
  assert.equal(a.task.pos,a.pos);
  assert.notEqual(b.task?.kind,'breather');
  const copy=reload(s), worker=copy.colonists[0];
  step(copy);
  assert.equal(worker.memory.kind,'breather');
  assert.ok(C.relaxation(worker)>30);
  assert.ok(C.orderMove(s,a.id,a.pos+C.W*3));
  step(s);
  assert.equal(a.task.job,'move');
  assert.equal(a.memory,undefined);
});

test('an acute food shortage and an explicit leisure choice take precedence over a work break',()=>{
  const s=valley(), [a,b]=s.colonists;
  a.recreation=b.recreation=0;
  s.stock.food=0;
  assert.ok(C.planLeisure(s,a.id,'walk'));
  step(s);
  assert.equal(a.task.kind,'walk');
  assert.notEqual(b.task?.kind,'breather');
});

test('a migrant retains history, receives a welcome only at a real meal and cannot repeat it',()=>{
  const s=valley(), g=s.valley.groups[0], guest=g.colonists[0];
  const id=guest.id;
  Object.assign(guest,{mood:0,distress:23,nextLeisure:500});
  step(s);
  const trip=s.valley.wanderers.find(entry=>entry.person.id===id);
  assert.ok(trip);
  trip.target=C.colonyId(s);
  guest.pos=C.campPosition(s);
  step(s);
  assert.ok(s.colonists.includes(guest));
  assert.equal(guest.arrivedAt,s.tick);
  assert.equal(guest.welcomedAt,undefined);
  assert.ok(guest.history.some(e=>e.text.includes('Новый дом')));
  const copy=reload(s), c=copy.colonists.find(p=>p.id===id);
  copy.tick=15;
  const before=copy.stock.food;
  step(copy);
  assert.equal(copy.stock.food,before-copy.colonists.length);
  assert.equal(c.welcomedAt,16);
  assert.ok(c.mood>=12);
  assert.equal(c.arrivedAt,undefined);
  assert.equal(c.history.filter(e=>e.text.includes('совместная трапеза')).length,1);
  copy.tick=31;
  c.arrivedAt=30;
  step(copy);
  assert.equal(c.welcomedAt,16);
  assert.equal(c.history.filter(e=>e.text.includes('совместная трапеза')).length,1);
});

test('a newcomer cannot earn a welcome from an empty pantry or without a host nearby',()=>{
  for (const empty of [true,false]) {
    const s=valley(), c=s.colonists[0];
    s.tick=15;
    c.arrivedAt=14;
    if (empty) s.stock.food=0;
    else c.pos=c.from=C.home-4*C.W;
    step(s);
    assert.equal(c.welcomedAt,undefined);
  }
});

test('bot provides real privacy and a washstand without duplicating unfinished orders',()=>{
  const s=valley(), pos=C.home-5*C.W;
  s.tiles[pos].type='latrine';
  for(let i=0;i<3;i++) s.tiles[C.home+3*C.W+i].type='hut';
  s.stock.wood=30;
  s.stock.stone=10;
  s.tick=8;
  assert.ok(C.setAutoColony(s,true));
  step(s);
  const orders = type => s.tiles.flatMap((tile,i)=>C.blueprint(tile)===type?[i]:[]);
  assert.equal(orders('privacyScreen').length,1);
  assert.equal(C.distance(pos,orders('privacyScreen')[0]),1);
  assert.equal(C.toiletStatus(s,pos).privacy,false);
  step(s,8);
  assert.equal(orders('privacyScreen').length+C.buildings(s,'privacyScreen'),1);
  for (let tick=0;tick<5*C.DAY;tick++) {
    assert.ok(orders('washstand').length+C.buildings(s,'washstand') <= 1);
    if (C.sanitationReport(s).washed && C.sanitationReport(s).private) break;
    step(s);
  }
  assert.equal(C.sanitationReport(s).private,1);
  assert.equal(C.sanitationReport(s).washed,1,JSON.stringify({stock:s.stock,orders:orders('washstand'),
    facilities:s.tiles.flatMap((tile,i)=>['washstand','privacyScreen','latrine'].includes(tile.type)?[i,tile.type]:[]),
    tasks:C.living(s).map(c=>c.task?.job)}));
});

test('a patient drops the emergency assignment if a fire starts at the crop',()=>{
  const {s,field}=infirmary();
  step(s);
  const volunteer=s.colonists.find(c=>c.task?.relief);
  assert.ok(volunteer);
  s.fires=[{pos:field,until:s.tick+6}];
  step(s);
  assert.ok(!s.colonists.some(c=>c.task?.relief));
  assert.equal(volunteer.recovery,'auto');
  assert.ok(!s.piles.some(item=>item.key==='roots'));
});

test('winter shortfalls trigger a bounded reserve sowing before hunger, with credit for loose food',()=>{
  for (const [stock,loose,hungry,expected] of [[0,0,false,11],[0,0,true,11],[12,0,false,8],[6,6,false,8]]) {
    const s=valley();
    s.weather='cold';
    s.tick=8;
    s.stock.food=stock;
    if (loose) s.piles.push({pos:C.home+3,key:'roots',amount:loose});
    for (let i=0;i<8;i++) Object.assign(s.tiles[C.home-4*C.W-4+i],{
      type:'field',fieldZoneId:1,fieldCrop:'roots',plantedCrop:'roots',ready:100
    });
    for (const c of s.colonists) c.hunger=hungry?52:0;
    assert.ok(C.setAutoColony(s,true));
    step(s);
    assert.equal(C.settlementReport(s).fields,expected);
    assert.equal(s.stock.food,stock);
    if (!stock) {
      step(s,8);
      assert.equal(C.settlementReport(s).fields,expected);
    }
  }
});

test('before frost the last harvest starts a regular sowing job unless the player issued a direct order',()=>{
  for(const manual of [false,true]) {
    const s=valley(),worker=s.colonists[0],pos=worker.pos;
    s.tick=120;
    s.stock.food=6;
    C.setWorkPriority(s,worker.id,'farm',1);
    Object.assign(s.tiles[pos],{type:'field',fieldCrop:'roots',plantedCrop:'roots',fieldZoneId:1,ready:1});
    worker.task={job:'farm',pos,path:[],work:20,manual};
    step(s);
    assert.equal(s.tiles[pos].cropNeed,undefined);
    assert.ok(s.piles.some(item=>item.key==='roots'));
    assert.equal(!!worker.task?.winterSowing,!manual);
    if (!manual) {
      assert.match(C.decisionReason(s,worker),/Сеет на месте/);
      step(s,4);
      assert.equal(s.tiles[pos].plantedCrop,'roots');
      assert.ok(s.tiles[pos].cropNeed>0);
    }
  }
});

test('a winter farmer starts a second crop on site but harvests first when the next meal is at risk',()=>{
  for (const food of [0,8]) {
    const s=valley(), farmer=s.colonists[0];
    s.tick=10;
    s.weather='cold';
    s.stock.food=food;
    assert.ok(C.setWorkPriority(s,farmer.id,'farm',1));
    const row=farmer.pos;
    for (const pos of [row,row+C.W]) Object.assign(s.tiles[pos],{type:'field',fieldCrop:'roots',fieldZoneId:1});
    s.tiles[row+C.W].ready=s.tick-1;
    step(s);
    if (food) {
      assert.ok(farmer.task?.job==='sow' || s.tiles[row].cropNeed>0);
      step(s,2);
      assert.equal(s.tiles[row].plantedCrop,'roots');
      assert.equal(s.stock.food,food);
    } else {
      assert.equal(farmer.task?.job,'farm');
      assert.equal(farmer.task.pos,row+C.W);
    }
  }
});

function scoutingParty(food) {
  const L=Sim.forMap(3);
  const s=L.create(42,undefined,{scenario:'pioneers',mapVersion:3,colonyCount:3,eraProgression:true});
  s.visionEnabled=true;
  s.pause=false;
  s.animals=[];
  s.colonists.push({...structuredClone(s.colonists[0]),id:8,pos:L.campPosition(s)+2});
  for (const c of s.colonists) Object.assign(c,{mood:100,energy:100,recreation:100});
  s.stock.food=food;
  s.tick=19*L.DAY+4;
  s.incidents.next=s.threats.next=100000;
  assert.ok(L.setAutoColony(s,true));
  step(s);
  return {s,L};
}

test('four settlers do not send a worker across the whole valley without sufficient reserves',()=>{
  const {s,L}=scoutingParty(24);
  assert.ok(L.colonies(s).slice(1).every(other=>!L.acquainted(s,other)));
  assert.equal(s.colonists.some(c=>c.task?.job==='move'),false);
});

test('a funded survey has a return leg and recalls only the scout when supplies run low',()=>{
  const {s,L}=scoutingParty(500);
  const scout=s.colonists.find(c=>c.task?.survey!==undefined);
  assert.ok(scout);
  assert.equal(scout.task.waypoints.length,2);
  const other=s.colonists.find(c=>c!==scout);
  assert.ok(L.orderMove(s,other.id,scout.task.waypoints[0]));
  const destination=other.task.pos;
  s.stock.food=0;
  step(s,4);
  assert.equal(scout.task?.survey,undefined);
  assert.ok(L.distance(scout.task?.pos??scout.pos,L.campPosition(s))<=3);
  assert.equal(other.task.pos,destination);
});
