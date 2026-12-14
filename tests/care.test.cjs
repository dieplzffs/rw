const { test } = require('node:test');
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');
const C = Sim.forMap(1), home = C.home;

function setup() {
  const s = C.create(711, undefined, {mapVersion:1,scenario:'pioneers',colonyCount:2});
  const group = s.valley.groups[0];
  for (let y=-4;y<=4;y++) for (let x=-10;x<=10;x++) s.tiles[home+x+y*C.W] = {type:'grass',variant:0};
  for (const seat of [s,group]) {
    seat.autoColony=false;
    seat.stacks=[]; seat.piles=[];
    seat.incidents.next=seat.threats.next=100000;
    seat.stock.food=100;
  }
  s.pause=false;
  s.tick=6;
  s.animals=[];
  const [worker,ally,other] = s.colonists;
  worker.pos=worker.from=home;
  ally.pos=ally.from=home+2;
  other.pos=other.from=home+3;
  const guest=group.colonists[0];
  guest.pos=guest.from=home-3;
  return {s,group,worker,ally,other,guest};
}
function down(person) {
  person.casualty={deadline:48,attacker:'settler'};
  person.hp=15;
}
function advance(s,count=1) {
  for (let i=0;i<count;i++) assert.ok(C.advance(s, C.emptyMeta()));
}
function reload(s) {
  const world = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(world);
  return world;
}
const carry=(s,c,job,subject,issuer=-1)=>C.colonyCommand(s,issuer,{kind:'carry',person:c.id,job,target:subject.id});

test('a direct order wakes a sick exhausted sleeper, survives saving and leaves work settings alone',()=>{
  const {s,worker}=setup(), tree=home-6;
  s.tick=39;
  s.stock.meds=5;
  Object.assign(worker,{energy:0,hp:30,sick:20,ailment:'fever',work:{wood:0},
    recovery:'requested',task:{job:'convalesce',pos:home,path:[]}});
  s.tiles[tree]={type:'tree',order:'wood',variant:0};
  assert.ok(C.orderFieldWork(s,[worker.id],tree,'wood'));
  advance(s,2);
  const saved=reload(s), actor=saved.colonists[0];
  assert.equal(actor.task.manual,true);
  assert.equal(actor.task.job,'wood');
  for(let i=0;i<30 && saved.tiles[tree].type==='tree';i++) advance(saved);
  assert.notEqual(saved.tiles[tree].type,'tree');
  assert.equal(C.workPriority(actor,'wood'),0);
  assert.ok(!actor.task?.manual);
});

test('direct building assigns the selected sleeper and preserves blueprint progress and supplies',()=>{
  const {s,worker,ally}=setup(), roof=home-4;
  s.stock.wood=12;
  worker.task={job:'rest',pos:home,path:[]};
  worker.energy=0;
  worker.work={build:0};
  assert.ok(C.setOrder(s,roof,'roof'));
  s.tiles[roof].buildWork=1;
  ally.task={job:'build',pos:roof,project:'roof',work:1,path:[]};
  assert.ok(C.orderConstruction(s,[worker.id],roof,'roof'));
  assert.equal(ally.task,null);
  assert.equal(worker.task.work,1);
  assert.equal(worker.task.pos,roof);
  assert.equal(worker.task.manual,true);
  assert.ok(!s.tiles[roof].urgent);
  for(let i=0;i<15 && !s.roofs?.[roof];i++) advance(s);
  assert.ok(s.roofs[roof]);
  assert.equal(worker.work.build,0);
});

test('a new roof requires supplies and a rejected order leaves the previous task intact',()=>{
  const {s,worker}=setup(), pos=home-3;
  const rest=worker.task={job:'rest',pos:home,path:[]};
  s.stock.wood=0;
  assert.equal(C.orderConstruction(s,[worker.id],pos,'roof'),false);
  assert.equal(s.tiles[pos].order,undefined);
  assert.equal(worker.task,rest);
  s.stock.wood=5;
  assert.ok(C.orderConstruction(s,[worker.id],pos,'roof'));
  assert.equal(s.tiles[pos].order,'roof');
  assert.equal(worker.task.project,'roof');
});

test('direct cleaning and firefighting work with automatic jobs disabled',()=>{
  const {s,worker,group}=setup(), pos=home-2;
  // The neighbouring camp has a resident next to the fire who could finish it first.
  for (const other of group.colonists) other.work={firefight:0};
  worker.work={firefight:0,haul:0};
  worker.energy=0;
  s.grime={[pos]:{kind:'mud',amount:3,owner:-1}};
  assert.ok(C.orderFieldWork(s,[worker.id],pos,'clean'));
  for(let i=0;i<12 && s.grime[pos];i++) advance(s);
  assert.ok(!s.grime[pos]);
  const site=worker.pos-1;
  s.tiles[site]={type:'tree',variant:0};
  s.fires=[{pos:site,until:s.tick+30}];
  assert.ok(C.orderFieldWork(s,[worker.id],site,'firefight'));
  advance(s,4);
  assert.ok(!C.fireAt(s,site));
  assert.ok(worker.skills.firefight.xp>0);
});

test('a breakdown blocks manual orders until it ends, including in group selection',()=>{
  const {s,worker,ally}=setup(), tree=home-2;
  s.tiles[tree]={type:'tree',variant:0};
  worker.task={job:'leisure',kind:'quiet',pos:home,path:[],until:18};
  assert.equal(C.orderMove(s,worker.id,home-3),false);
  assert.equal(C.orderConstruction(s,[worker.id],home-1,'roof'),false);
  assert.equal(C.orderFieldWork(s,[worker.id],tree,'wood'),false);
  assert.ok(C.orderFieldWork(s,[worker.id,ally.id],tree,'wood'));
  assert.equal(ally.task.job,'wood');
  assert.ok(C.crisis(worker.task));
  worker.task={job:'rest',pos:home,path:[]};
  assert.ok(C.orderMove(s,worker.id,home-3));
});

test('rescuers prefer an assigned bed over a closer common one and respect medical and prisoner designations',()=>{
  for (const mode of ['ordinary','medical','prison']) {
    const {s,worker,ally,group}=setup(), W=C.W, center=home-W*3, own=center-W+1, near=center+W;
    for(let x=-2;x<=2;x++) for(let y=-2;y<=2;y++) s.tiles[center+x+y*W]={
      type:!x && y===2 ? 'door':Math.abs(x)===2 || Math.abs(y)===2 ? 'wall':'grass',variant:0};
    s.tiles[own].type=s.tiles[near].type='bed';
    const mark=(field,issuer=-1)=>C.colonyCommand(s,issuer,{kind:'bedUse',field,value:true,pos:near});
    assert.ok(C.setBedOwner(s,own,ally.id));
    assert.equal(mark('medical',C.colonyId(group)),false);
    if(mode!=='ordinary') assert.ok(mark('medical'));
    if(mode==='prison'){
      assert.ok(mark('forPrisoners'));
      assert.equal(C.setBedOwner(s,near,worker.id),false);
      assert.equal(C.indoorBeds(s).includes(near),false);
    }
    down(ally); s.stock.meds=2; worker.pos=worker.from=home-1;
    assert.ok(carry(s,worker,'rescue',ally));
    for(let i=0;i<8 && !worker.task?.carrying;i++) advance(s);
    const target=mode==='medical'?near:own;
    assert.equal(worker.task.pos,target);
    assert.equal(C.colonyCommand(s,-1,{kind:'bedUse',field:'forPrisoners',value:true,pos:target}),false);
    const saved=reload(s), patient=saved.colonists[1];
    for(let i=0;i<20 && patient.casualty;i++) advance(saved);
    assert.equal(patient.pos,target);
    assert.equal(C.assignedBed(saved,patient.id),own);
    assert.equal(C.bedUse(saved,near).forPrisoners,mode==='prison');
  }
});

test('a patient recovering on the floor moves to their own bed when it is safe again',()=>{
  const {s,ally}=setup(), W=C.W, center=home-2*W;
  for(let x=-2;x<=2;x++) for(let y=-2;y<=2;y++) s.tiles[center+x+y*W]={
    type:!x && y===2 ? 'door':Math.abs(x)===2 || Math.abs(y)===2 ? 'wall':'grass',variant:0};
  const bed=center-W;
  s.tiles[bed].type='bed';
  assert.ok(C.setBedOwner(s,bed,ally.id));
  ally.pos=ally.from=center+1;
  ally.hp=36;
  ally.recovery='requested';
  ally.task={job:'convalesce',pos:ally.pos,path:[],covered:true};
  s.fires=[{pos:bed-W,until:s.tick+20}];
  for (const c of s.colonists) C.setWorkPriority(s,c.id,'firefight',0);
  advance(s,2);
  assert.notEqual(ally.task?.pos,bed);
  s.fires=[];
  advance(s,9);
  assert.equal(ally.task?.job,'convalesce');
  assert.equal(ally.pos,bed);
  assert.equal(C.assignedBed(s,ally.id),bed);
});

test('two simultaneous rescues reserve different beds through a reload',()=>{
  const {s,worker,ally,other,group}=setup(), W=C.W, center=home-2*W;
  const patient=group.colonists.pop();
  patient.pos=patient.from=home+4;
  s.colonists.push(patient);
  for(let x=-2;x<=2;x++) for(let y=-2;y<=2;y++) s.tiles[center+x+y*W]={
    type:!x && y===2 ? 'door':Math.abs(x)===2 || Math.abs(y)===2 ? 'wall':'grass',variant:0};
  s.tiles[center].type=s.tiles[center+1].type='bed';
  worker.pos=worker.from=home+1+W;
  ally.pos=ally.from=home+2+W;
  other.pos=other.from=home+3;
  down(ally); down(patient);
  assert.ok(carry(s,worker,'rescue',ally));
  assert.ok(carry(s,other,'rescue',patient));
  for(let i=0;i<5 && (!worker.task?.carrying || !other.task?.carrying);i++) advance(s);
  assert.deepEqual(new Set([worker.task.pos,other.task.pos]),new Set([center,center+1]));
  const saved=reload(s);
  for(let i=0;i<24 && saved.colonists.some(c=>c.casualty);i++) advance(saved);
  assert.equal(saved.colonists.filter(c=>c.task?.job==='convalesce').length,2);
  assert.deepEqual(new Set([saved.colonists[1].pos,saved.colonists[3].pos]),new Set([center,center+1]));
});

test('direct rescue uses the selected person and a real bed with one dose and no duplicate rescue',()=>{
  const {s,worker,ally,other}=setup();
  down(ally);
  const W=C.W, bed=home-W*3;
  for (let x=-2;x<=2;x++) s.tiles[bed+x-2*W]={type:'grass',variant:0};
  for (let x=-2;x<=2;x++) for (let y=-2;y<=2;y++) {
    if (Math.abs(x)===2 || Math.abs(y)===2) s.tiles[bed+x+y*W].type = !x && y===2 ? 'door' : 'wall';
  }
  s.tiles[bed].type='hospitalBed';
  s.stock.meds=2;
  worker.pos=worker.from=home-1;
  assert.equal(carry(s,worker,'capture',ally),false);
  assert.equal(carry(s,worker,'rescue',other),false);
  assert.ok(carry(s,worker,'rescue',ally));
  assert.equal(C.casualtyStatus(s,ally).worker,worker.name);
  assert.equal(carry(s,worker,'rescue',ally),false);
  for (let i=0;i<8 && !worker.task?.carrying;i++) advance(s);
  assert.ok(worker.task?.carrying);
  assert.equal(carry(s,other,'rescue',ally),false);
  assert.equal(worker.task.pos,bed);
  const saved=reload(s), patient=saved.colonists[1];
  for (let i=0;i<15 && patient.casualty;i++) advance(saved);
  assert.equal(patient.casualty,undefined);
  assert.equal(patient.pos,bed);
  assert.equal(saved.stock.meds,1);
});

test('capture reaches a downed neighbour before transferring custody, including across reload',()=>{
  const {s,group,worker,guest,other}=setup();
  const before=group.reputation;
  down(guest);
  assert.equal(carry(s,worker,'rescue',guest),false);
  assert.equal(carry(s,worker,'capture',other),false);
  assert.ok(carry(s,worker,'capture',guest));
  advance(s);
  assert.ok(group.colonists.includes(guest));
  assert.equal(group.reputation,before);
  assert.equal(s.valley.prisoners.length,0);
  const saved=reload(s), origin=saved.valley.groups[0];
  for (let i=0;i<12 && !saved.valley.prisoners.length;i++) advance(saved);
  const [prisoner]=saved.valley.prisoners;
  assert.equal(prisoner.status,'transport');
  assert.equal(prisoner.person.id,guest.id);
  assert.equal(prisoner.person.hp,15);
  assert.equal(origin.reputation,before-C.attackReputation);
  assert.equal(origin.members.some(p=>p.id===guest.id),false);
  assert.equal(carry(saved,other,'capture',guest),false);
  for (let i=0;i<15 && prisoner.status!=='captive';i++) advance(saved);
  assert.equal(prisoner.status,'captive');
  assert.ok(C.prisonerAction(saved,guest.id,'release'));
  assert.equal(origin.members.filter(p=>p.id===guest.id).length,1);
  assert.equal(saved.valley.prisoners.length,0);
});

test('an order cannot take someone who recovers before pickup or is hidden by fog',()=>{
  const {s,group,worker,guest}=setup();
  s.visionEnabled=true;
  guest.pos=guest.from=home-10;
  down(guest);
  const reputation=group.reputation;
  assert.equal(carry(s,worker,'capture',guest),false);
  guest.pos=guest.from=home-3;
  assert.ok(carry(s,worker,'capture',guest));
  delete guest.casualty;
  guest.hp=78;
  advance(s);
  assert.equal(s.valley.prisoners.length,0);
  assert.equal(group.reputation,reputation);
  assert.ok(group.colonists.includes(guest));
  assert.notEqual(worker.task?.job,'capture');
});

test('a visible fallen raider seven cells away can be escorted by the chosen settler',()=>{
  const {s,group,worker}=setup();
  const person=group.members.pop();
  s.visionEnabled=true;
  s.valley.prisoners.push({person,pos:home-7,status:'down',until:s.tick+28,faction:group.id});
  C.setWorkPriority(s,worker.id,'combat',0);
  assert.equal(C.carryPlan(s,{job:'capture',target:person.id},[worker.id]).worker,worker);
  assert.ok(carry(s,worker,'capture',person));
  assert.equal(worker.task.manual,true);
  assert.equal(C.workPriority(worker,'combat'),0);
  assert.equal(worker.task.prisoner,person.id);
  assert.equal(s.valley.prisoners[0].status,'ordered');
  for(let i=0;i<24 && s.valley.prisoners[0]?.status!=='captive';i++) advance(s);
  assert.equal(s.valley.prisoners[0].status,'captive');
});

test('a selected hauler picks up the requested stack without copying it',()=>{
  const {s,worker,other,ally}=setup();
  C.setDraft(s,other.id,true);
  C.setDraft(s,ally.id,true);
  s.piles.push({key:'stone',amount:3,pos:home+1});
  s.stock.stone=0;
  const order={kind:'carry',job:'haul',key:'stone',pos:home+1,person:worker.id};
  assert.ok(C.colonyCommand(s,-1,order));
  assert.equal(worker.task.job,'haul');
  for(let i=0;i<12 && s.stock.stone!==3;i++) advance(s);
  assert.equal(s.stock.stone,3);
  assert.equal(s.piles.some(p=>p.key==='stone'),false);
  assert.equal(C.colonyCommand(s,-1,order),false);
});

test('a medical order schedules both people and spends a single dose only on completion',()=>{
  const {s,worker,ally,other,guest}=setup();
  Object.assign(ally,{hp:58,ailment:'fever',sick:61});
  Object.assign(other,{hp:72,ailment:'bruise',sick:22});
  worker.job='heal';
  const request = target=>C.colonyCommand(s,-1,{kind:'treat',person:worker.id,target:target.id});
  s.stock.meds=0;
  assert.match(C.medicalPlan(s,ally.id).reason,/Нет лекарств/);
  assert.equal(request(ally),false);
  s.stock.meds=1;
  assert.equal(request(guest),false);
  assert.equal(C.illnessWorkRate(s,ally),.68);
  assert.ok(request(ally));
  assert.equal(worker.task.patient,ally.id);
  assert.equal(ally.task.healer,worker.id);
  assert.equal(s.stock.meds,1);
  assert.equal(request(ally),false);
  assert.match(C.medicalPlan(s,other.id).reason,/другим больным/);
  const saved=reload(s), patient=saved.colonists[1];
  for(let i=0;i<20 && patient.sick;i++) advance(saved);
  assert.equal(patient.sick,0);
  assert.ok(patient.hp>58);
  assert.equal(saved.stock.meds,0);
  assert.equal(C.illnessWorkRate(saved,patient),1);
  assert.ok(patient.history.some(entry=>entry.text.includes(worker.name)));
});

test('moving an accumulator preserves its charge and moving a generator preserves the fuel cooldown',()=>{
  for (const type of ['battery','generator']) {
    const {s,worker,ally,other}=setup();
    C.setDraft(s,other.id,true);
    C.setDraft(s,ally.id,true);
    worker.job='build';
    const pos=home-1,destination=home-C.W;
    s.grid={installed:true,charge:type==='battery'?21:6,line:null,batches:0};
    s.research={completed:['grid','computing'],active:null,progress:{}};
    s.tiles[pos].type=type;
    if(type==='generator') s.tiles[pos].fueledAt=s.tick;
    assert.ok(C.queueReinstall(s,pos,destination,0));
    for(let i=0;i<24 && s.tiles[destination].type!==type;i++) advance(s);
    assert.equal(s.tiles[destination].type,type);
    if(type==='battery') assert.equal(s.grid.charge,21);
    else assert.equal(s.tiles[destination].fueledAt,6);
  }
});
