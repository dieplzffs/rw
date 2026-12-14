const {test}=require('node:test');
const assert=require('node:assert/strict');
const Sim=require('../Colony/Web/sim.js'), C=Sim.forMap(1), {home,W}=C;
const Life=require('../Colony/Web/life.js');
const meta=C.emptyMeta();
function fixture() {
  const s=C.create(711,meta,{scenario:'pioneers',mapVersion:1,colonyCount:2});
  for (let x=-9;x<=9;x++) for(let y=-6;y<=6;y++) s.tiles[home+x+W*y]={type:'grass',variant:0};
  for (const seat of C.colonies(s)) {
    seat.autoColony=false;
    seat.stacks=[];seat.piles=[];
    seat.incidents.next=seat.threats.next=100000;
    seat.stock.food=100;
  }
  s.animals=[];s.tick=5;s.pause=false;s.weather='clear';
  for(const [i,c] of s.colonists.entries()){
    c.from=c.pos=home-i;
    c.task=null;
    for(const job of Object.keys(C.workTypes)) C.setWorkPriority(s,c.id,job,job==='tame'?1:0);
  }
  return s;
}
function step(s,n=1){for(let i=0;i<n;i++) assert.ok(C.advance(s,meta));}
function reload(s){const result=Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s)))); C.expandSave(result); return result;}
function room(s) {
  for(let x=-3;x<=3;x++)for(let y=-3;y<=3;y++)if(Math.abs(x)===3||Math.abs(y)===3)
    s.tiles[home+x+y*W].type=!x&&y===3?'door':'wall';
}
function animal(kind,temperament=0){
  return {id:100,kind,temperament,pos:home+1,from:home+1,origin:home+1};
}
test('fear spreads briefly but trust belongs to a specific handler and persists across saves',()=>{
  const s=fixture(),[keeper,other]=s.colonists, a=animal('goat',2);
  s.animals=[a,{...a,id:101,pos:home+2}];
  assert.ok(C.orderAnimal(s,100,'tame',keeper.id));
  for(let i=0;i<10&&!a.nextVisit;i++)step(s);
  assert.ok(C.animalMind(s,a).fear>0 && s.animals[1].fearUntil>s.tick);
  assert.equal(Life.trust(a,other),0);
  assert.equal(C.domesticated(a),false);
  assert.equal(s.stock.food,100);
  const resumed=reload(s),goat=resumed.animals[0];
  assert.ok(C.animalMind(resumed,goat).trust>0);
  for(let i=0;i<60&&!C.domesticated(goat);i++) step(resumed);
  assert.equal(goat.bondedTo,keeper.id);
  assert.equal(C.animalMind(resumed,goat).trust,100);
  assert.equal(C.animalMind(resumed,goat).fear,0);
  assert.equal(C.orderAnimal(resumed,100,'call',other.id),false);
  assert.ok(C.orderAnimal(resumed,100,'call',keeper.id));
});
test('watching, feeding, taming and calling a companion are distinct actions',()=>{
  const s=fixture(),[keeper]=s.colonists, a=animal('rabbit');
  s.animals=[a];
  const order=mode=>{
    assert.ok(C.orderAnimal(s,a.id,mode,keeper.id));
    for(let i=0;i<30&&a.order;i++)step(s);
    assert.ok(!a.order);
  };
  order('watch');
  assert.equal(s.stock.food,100);
  assert.equal(Life.trust(a,keeper),18);
  order('offer');
  assert.equal(s.stock.food,99);
  assert.equal(C.domesticated(a),false);
  order('tame');
  assert.ok(C.domesticated(a));
  assert.equal(C.orderAnimal(s.valley.groups[0],100,'call',keeper.id),false);
  a.pos=keeper.pos+5;
  assert.ok(C.orderAnimal(s,100,'call',keeper.id));
  step(s);
  assert.equal(a.pos,a.from-1);
  assert.equal(a.behavior,'following');
});

test('privacy, washing, habit, reservations and interrupted visits survive a save',()=>{
  const s=fixture(),[a,b,c]=s.colonists;
  const close=home+W,far=home+2;
  s.tiles[close].type='latrine';s.tiles[far].type='latrine';
  s.tiles[far+1].type='privacyScreen';s.tiles[far-W].type='washstand';
  assert.equal(C.toiletStatus(s,close).privacy,false);
  assert.ok(C.toiletStatus(s,far).privacy && C.toiletStatus(s,far).sink);
  Object.assign(a,{habit:'picky',urgency:84,hygiene:15});
  Object.assign(b,{habit:'messy',urgency:86});
  Object.assign(c,{habit:'shy',urgency:83});
  step(s);
  assert.equal(a.task.pos,far);
  assert.equal(b.task.pos,close);
  assert.notEqual(c.task?.job,'toilet');
  assert.equal(C.sanitationReport(s).busy,2);
  const saved=reload(s);
  step(saved,8);
  assert.ok(saved.colonists[0].hygiene>50);
  assert.equal(saved.colonists[0].lastRelief.washed,true);
  assert.ok(Object.values(saved.grime??{}).some(g=>g.kind==='waste'));
  s.tiles[far].type='grass';step(s);
  assert.notEqual(a.task?.job,'toilet');
});

test('sanitation respects a sleeping patient, a drafted worker and the steam requirement',()=>{
  const s=fixture(),[a,b,c]=s.colonists;
  room(s);
  const pos=home+W;
  assert.ok(C.buildRestriction(s,'bathroom'));
  s.research={active:null,progress:{},completed:['steam']};
  assert.equal(C.buildRestriction(s,'bathroom'),'');
  s.tiles[pos].type='bathroom';
  assert.ok(C.toiletStatus(s,pos).privacy);
  C.setDraft(s,b.id,true);
  b.urgency=100;
  Object.assign(a,{urgency:100,hp:54,recovery:'requested',task:{pos:a.pos,job:'convalesce',path:[],covered:true}});
  C.setWorkPriority(s,c.id,'heal',1);
  step(s);
  assert.equal(a.task.job,'convalesce');
  assert.match(a.lastRelief.kind,/Помогает/);
  assert.ok(b.drafted && !b.task);
});

test('a reader spends longer than a tidy resident and gets recreation, a wall does not transmit water',()=>{
  for(const habit of ['reader','tidy']){
    const s=fixture(),[person]=s.colonists;
    s.tiles[home].type='latrine';
    s.tiles[home+1].type='wall';s.tiles[home+2].type='washstand';
    assert.equal(C.toiletStatus(s,home).sink,false);
    Object.assign(person,{habit,urgency:90,recreation:45,task:{job:'toilet',path:[],pos:home,work:0}});
    step(s,2);
    if(habit==='reader'){
      assert.equal(person.task.job,'toilet');
      step(s,2);
      assert.ok(person.recreation>45);
    }
    assert.equal(person.urgency,0);
  }
});

function captive(seat,origin,hp=50) {
  const person=origin.colonists.pop();
  Object.assign(person,{hp,sick:0,task:null,from:C.campPosition(seat),pos:C.campPosition(seat)});
  const p={person,pos:person.pos,status:'captive',since:seat.tick,faction:C.colonyId(origin)};
  seat.valley.prisoners.push(p);
  return p;
}
test('prison beds serve one person each, prefer a clinic for the injured and charge rations after reload',()=>{
  const s=fixture(),origin=s.valley.groups[0];
  room(s);
  const med=home+W, normal=home+1;
  for(const pos of [med,normal]){
    s.tiles[pos].type='bed';
    assert.ok(C.colonyCommand(s,-1,{kind:'bedUse',pos,field:'forPrisoners',value:true}));
  }
  assert.ok(C.colonyCommand(s,-1,{kind:'bedUse',pos:med,field:'medical',value:true}));
  const report=C.roomReport(s,med);
  assert.ok(report.roles.includes('Для пленников') && report.roles.includes('Лазарет'));
  assert.ok(!report.roles.some(role=>/спальня/i.test(role)));
  const before=C.settlementReport(s).foodPerDay;
  const injured=captive(s,origin,24), healthy=captive(s,origin,99);
  assert.equal(C.settlementReport(s).foodPerDay,before+6);
  step(s,3);
  assert.equal(healthy.pos,normal);
  assert.equal(injured.pos,med);
  assert.ok(injured.person.hp>27);
  assert.equal(C.bedUse(s,normal).occupant,healthy.person.name);
  assert.equal(C.prisonerAction(s,healthy.person.id,'transfer'),false);
  const spare=home-W;
  s.tiles[spare].type='bed';
  assert.ok(C.colonyCommand(s,-1,{kind:'bedUse',pos:spare,field:'forPrisoners',value:true}));
  assert.ok(C.prisonerAction(s,healthy.person.id,'transfer'));
  assert.equal(C.bedUse(s,spare).occupant,healthy.person.name);
  const loaded=reload(s);
  step(loaded,3);
  assert.equal(loaded.valley.prisoners[1].pos,spare);
  assert.equal(C.bedUse(loaded,normal).locked,false);
  loaded.tick=injured.since+15;
  const food=loaded.stock.food;
  step(loaded);
  assert.equal(loaded.stock.food,food-2);
  assert.equal(loaded.valley.prisoners.length,2);
});
test('100 residents share twelve facilities without duplicate bookings across reload',()=>{
  let s=require('./population.cjs').district();
  const large=Sim.forMap(s.mapVersion), camp=large.campPosition(s);
  for(let i=0;i<12;i++) s.tiles[camp+large.W*3-12+2*i].type='bathroom';
  // Rebuild the spatial index after placing the test facilities directly.
  s=Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  large.expandSave(s);
  assert.equal(large.sanitationReport(s).total,12);
  for(const person of s.colonists) person.urgency=90;
  let peak=0;
  for(let tick=0;tick<18;tick++) {
    if(tick===2) {
      s=Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
      large.expandSave(s);
    }
    assert.ok(large.advance(s,meta));
    const active=s.colonists.filter(c=>c.task?.job==='toilet' && !c.task.outdoors);
    assert.equal(new Set(active.map(c=>c.task.pos)).size,active.length);
    peak=Math.max(peak,active.length);
    large.takeEffects(s);
  }
  assert.equal(peak,12);
  assert.ok(s.colonists.some(c=>c.lastRelief?.washed));
  assert.equal(large.living(s).length,100);
});
test('treatment alone leaves custody unchanged, work policy waits for recovery and can be reversed',()=>{
  const s=fixture(), origin=s.valley.groups[0], p=captive(s,origin,40),id=p.person.id;
  s.stock.meds=2;
  C.setWorkPriority(s,s.colonists[0].id,'heal',1);
  assert.ok(C.prisonerAction(s,id,'treat'));
  assert.equal(s.stock.meds,1);
  assert.equal(C.prisonerAction(s,id,'treat'),false);
  assert.equal(p.person.bondage,undefined);
  assert.ok(C.prisonerAction(s,id,'forced'));
  assert.ok(C.prisonerAction(s,id,'cancelForced'));
  assert.ok(C.prisonerAction(s,id,'forced'));
  assert.equal(s.valley.prisoners.length,1);
  p.person.hp=77.9;
  const loaded=reload(s), homeCamp=loaded.valley.groups[0], before=homeCamp.reputation;
  step(loaded);
  const worker=loaded.colonists.find(c=>c.id===id);
  assert.ok(worker.bondage);
  assert.equal(homeCamp.reputation,before-24);
  assert.equal(loaded.valley.prisoners.length,0);
  assert.equal(C.colonyCommand(loaded,homeCamp.id,{kind:'emancipate',person:id}),false);
  assert.ok(C.colonyCommand(loaded,-1,{kind:'emancipate',person:id}));
  assert.equal(homeCamp.colonists.filter(c=>c.id===id && !c.bondage).length,1);
  assert.equal(loaded.colonists.some(c=>c.id===id),false);
});
test('a treated person remains a prisoner until a separate decision and can join as a free resident',()=>{
  const s=fixture(),origin=s.valley.groups[0],p=captive(s,origin,69);
  const id=p.person.id, priorName=p.person.name;
  s.stock.meds=1;
  C.setWorkPriority(s,s.colonists[0].id,'heal',1);
  assert.ok(C.prisonerAction(s,id,'treat'));
  assert.ok(!C.recoveryNeeded(p.person));
  assert.equal(C.prisonerAction(s,id,'recruit'),false);
  const loaded=reload(s);
  loaded.tick=p.since+C.DAY;
  const before=loaded.stock.food;
  assert.ok(C.prisonerAction(loaded,id,'recruit'));
  assert.equal(loaded.stock.food,before-8);
  const resident=loaded.colonists.find(c=>c.id===id);
  assert.equal(resident.name,priorName);
  assert.equal(resident.bondage,undefined);
  assert.equal(loaded.valley.prisoners.length,0);
});

test('two human camps agree to an exchange, neither can decide for the other',()=>{
  const s=fixture(), b=s.valley.groups[0], first=captive(s,b),second=captive(b,s);
  s.multiplayer=true;
  assert.equal(C.prisonerAction(s,second.person.id,'exchange'),false);
  assert.ok(C.prisonerAction(s,first.person.id,'exchange'));
  assert.equal(b.valley.prisoners.length,1);
  assert.equal(C.prisonerAction(s,first.person.id,'forced'),false);
  assert.ok(C.prisonerAction(b,second.person.id,'exchange'));
  assert.equal(s.valley.prisoners.length+b.valley.prisoners.length,0);
  assert.ok(b.colonists.includes(first.person) && s.colonists.includes(second.person));
});
test('shackles slow walking and an escape returns a single identity to its original camp',()=>{
  const s=fixture(),b=s.valley.groups[0],p=captive(s,b,98);
  assert.ok(C.prisonerAction(s,p.person.id,'forced'));
  const c=s.colonists.at(-1), free=s.colonists[0];
  for(const [person,start] of [[c,home+W],[free,home-W]]){
    person.pos=person.from=start;
    assert.ok(C.colonyCommand(s,-1,{kind:'move',person:person.id,pos:start+7}));
  }
  step(s,4);
  assert.ok(c.pos-W < free.pos+W);
  c.bondage.unrest=99.99;
  step(s);
  assert.equal(s.colonists.includes(c),false);
  assert.equal(b.colonists.filter(person=>person.id===c.id).length,1);
  assert.equal(c.bondage,undefined);
});
