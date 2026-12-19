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

test('a saved bruise migrates once and coexists with a separate episode of fever',()=>{
  const {s,worker}=setup();
  Object.assign(worker,{sick:26,ailment:'bruise'});
  const first=reload(s), p=first.colonists[0];
  assert.equal(C.injuryStatus(p).ordinary,26);
  const part=Object.keys(p.injuries)[0];
  p.injuries[part]=8;
  const second=reload(first), q=second.colonists[0];
  assert.deepEqual(q.injuries,{[part]:8});
  q.ailment='fever';
  second.stock.meds=0;
  advance(second,1);
  assert.equal(q.sick,25);
  assert.equal(q.ailment,'fever');
  assert.ok(q.injuries[part] < 8);
});

test('light duty omits heavy jobs until recovery and respects a direct order after reload',()=>{
  const {s,worker,ally,other,guest}=setup(), tree=home-6;
  C.setDraft(s,other.id,true);
  C.setDraft(s,ally.id,true);
  for (const job of Object.keys(C.workTypes)) C.setWorkPriority(s,worker.id,job,job==='wood'?1:0);
  s.tiles[tree]={type:'tree',order:'wood',variant:0};
  worker.injuries={hand:72};
  const set=(person,enabled)=>C.colonyCommand(s,-1,{kind:'lightDuty',person,enabled});
  assert.equal(set(guest.id,true),false);
  assert.equal(set(worker.id,'no'),false);
  assert.equal(set(ally.id,true),false);
  assert.ok(set(worker.id,true));
  advance(s,2);
  assert.notEqual(worker.task?.job,'wood');
  assert.ok(C.orderFieldWork(s,[worker.id],tree,'wood'));
  const copy=reload(s), c=copy.colonists[0];
  assert.ok(c.lightDuty && c.task.manual);
  for(let i=0;i<28 && copy.tiles[tree].type==='tree';i++) advance(copy);
  assert.notEqual(copy.tiles[tree].type,'tree');
  c.injuries.hand=1;
  advance(copy);
  assert.equal(C.injuryStatus(c),null);
  assert.equal(c.lightDuty,undefined);
  assert.equal(C.workPriority(c,'wood'),1);
});

test('a hand injury halves a load and leaves all remaining goods at the pickup',()=>{
  const {s,worker,ally,other}=setup();
  C.setDraft(s,other.id,true);
  C.setDraft(s,ally.id,true);
  worker.injuries={hand:48};
  s.piles.push({key:'stone',amount:8,pos:home+1});
  s.stock.stone=0;
  assert.ok(C.colonyCommand(s,-1,{kind:'carry',job:'haul',key:'stone',pos:home+1,person:worker.id}));
  for(let i=0;i<5 && !worker.carry;i++) advance(s);
  assert.equal(worker.carry.amount,4);
  assert.equal(s.piles.find(p=>p.key==='stone').amount,4);
  const remaining=worker.injuries.hand;
  advance(s);
  assert.equal(worker.injuries.hand,remaining-1);
});

test('a leg injury slows actual movement and a covered bed shortens recovery',()=>{
  for (const hurt of [false,true]) {
    const {s,worker}=setup();
    if (hurt) worker.injuries={leg:48};
    assert.ok(C.orderMove(s,worker.id,home-9));
    advance(s,4);
    assert.equal(home-worker.pos,hurt?4:6);
    if (hurt) assert.equal(worker.injuries.leg,44);
  }
  const {s,worker}=setup();
  for(let y=-1;y<=1;y++) for(let x=-1;x<=1;x++)
    s.tiles[home+y*C.W+x]={type:!x && !y?'bed':!x && y===1?'door':'wall',variant:0};
  s.roofs={[home]:true};
  worker.injuries={leg:48,hand:18};
  const estimate=C.injuryStatus(worker);
  assert.equal(estimate.bed,12);
  assert.ok(C.setRecovery(s,worker.id,true));
  advance(s,estimate.bed-1);
  assert.equal(worker.injuries.leg,4);
  assert.equal(worker.injuries.hand,undefined);
  advance(s);
  assert.equal(C.injuryStatus(worker),null);
});

test('an injured walker chooses a nearby delivery over a long haul at the same work priority',()=>{
  for (const hurt of [false,true]) {
    const {s,worker,ally,other}=setup();
    C.setDraft(s,other.id,true);
    C.setDraft(s,ally.id,true);
    for (const job of Object.keys(C.workTypes)) C.setWorkPriority(s,worker.id,job,job==='haul'?1:0);
    if (hurt) worker.injuries={leg:48};
    s.piles.push({key:'stone',amount:3,pos:home-1},{key:'stone',amount:3,pos:home-9,urgent:true});
    advance(s);
    assert.equal(worker.task?.job,'haul');
    assert.equal(worker.task.pos,hurt ? home-1 : home-9);
  }
});

test('completed treatment reduces both injury timers without requiring a second dose',()=>{
  const {s,worker,ally}=setup();
  worker.job='heal';
  Object.assign(ally,{hp:62,ailment:'fever',sick:61,injuries:{hand:90,leg:90}});
  s.stock.meds=1;
  assert.ok(C.colonyCommand(s,-1,{kind:'treat',person:worker.id,target:ally.id}));
  const before=s.tick;
  for(let i=0;i<16 && s.stock.meds;i++) advance(s);
  assert.equal(s.stock.meds,0);
  assert.equal(ally.sick,0);
  const elapsed=s.tick-before;
  assert.equal(ally.injuries.hand,90-2*elapsed-12);
  assert.ok(ally.injuries.leg<=90-elapsed-12);
});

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

test('a late responder hands off to a passer-by, aid precedes pickup and is paid for once',()=>{
  const {s,worker,ally,other}=setup();
  down(ally);
  s.stock.meds=2;
  ally.casualty.deadline=s.tick+2;
  worker.task={job:'rescue',patient:ally.id,pos:ally.pos,path:[home-C.W,home-C.W+1,home-C.W+2,ally.pos]};
  other.perks.push('firstAid');
  ally.sick=30;
  const before=C.casualtyStatus(s,ally);
  assert.equal(before.late,true);
  const xp=other.skills.heal.xp;
  advance(s);
  assert.equal(ally.casualty.stabilizedAt,s.tick);
  assert.equal(ally.sick,15);
  assert.equal(C.distance(ally.pos,other.pos),1);
  assert.equal(other.task.patient,ally.id);
  assert.notEqual(worker.task?.job,'rescue');
  assert.equal(s.stock.meds,2);
  const copy=reload(s), [,patient,helper]=copy.colonists;
  advance(copy);
  assert.equal(helper.pos,patient.pos);
  assert.equal(patient.sick,15);
  assert.equal(helper.task.patient,patient.id);
  advance(copy);
  assert.equal(patient.casualty,undefined);
  assert.equal(patient.dead,false);
  assert.equal(copy.stock.meds,1);
  assert.equal(helper.skills.heal.xp,xp+3);
  assert.equal(copy.incidents.followups.filter(entry=>entry.deed==='rescue').length,1);
});

test('a slow responder cannot displace a timely one and an automatic relay never cancels manual orders',()=>{
  for (const manual of [true,false]) {
    const {s,worker,ally,other}=setup();
    down(ally);
    assert.ok(carry(s,worker,'rescue',ally));
    if (manual) {
      worker.task.path=[home-C.W,home-C.W+1,home-C.W+2,ally.pos];
      ally.casualty.deadline=s.tick+3;
    } else {
      delete worker.task.manual;
      other.injuries={leg:48};
    }
    advance(s);
    assert.equal(worker.task?.patient,ally.id);
    assert.notEqual(other.task?.job,'rescue');
    assert.equal(C.casualtyStatus(s,ally).late,manual);
  }
});

test('relay honours disabled medicine, manual movement and recovery even at the last tick',()=>{
  for (const reason of ['off','order','rest']) {
    const {s,worker,ally,other}=setup();
    down(ally);
    ally.casualty.deadline=s.tick+2;
    worker.task={job:'rescue',patient:ally.id,pos:ally.pos,path:[home-C.W,home-C.W+1,home-C.W+2,ally.pos]};
    if (reason==='off') C.setWorkPriority(s,other.id,'heal',0);
    if (reason==='order') other.task={job:'move',manual:true,pos:home+4,path:[home+4],waypoints:[home+4]};
    if (reason==='rest') {other.hp=30;other.recovery='requested';}
    advance(s);
    assert.equal(ally.casualty.stabilizedAt,undefined,reason);
    assert.equal(worker.task.patient,ally.id);
    assert.notEqual(other.task?.job,'rescue');
  }
});

test('a rescue can stabilize on the last step without moving a patient or reaching diagonally through walls',()=>{
  const {s,worker,ally,other}=setup();
  down(ally);
  ally.casualty.deadline=s.tick+2;
  C.setWorkPriority(s,other.id,'heal',0);
  const blocked=reload(s), [far,patient]=blocked.colonists;
  far.pos=far.from=patient.pos-C.W-1;
  for (const cell of [patient.pos-C.W,patient.pos-1]) blocked.tiles[cell].type='wall';
  assert.equal(C.carryPlan(blocked,{job:'rescue',target:patient.id},[far.id]).worker,undefined);
  advance(blocked,2);
  assert.equal(patient.dead,true);
  assert.deepEqual(patient.death.causes,['untreated']);
  const plan=C.carryPlan(s,{job:'rescue',target:ally.id},[worker.id]);
  assert.deepEqual(plan.timing,{eta:1,emergency:true,late:false});
  assert.ok(carry(s,worker,'rescue',ally));
  advance(s);
  assert.equal(ally.casualty.stabilizedAt,s.tick);
  assert.equal(ally.pos,home+2);
  assert.equal(worker.pos,home+1);
  assert.equal(worker.task.carrying,undefined);
});

test('arrival forecast accounts for rough ground, saved movement credit and leg injuries',()=>{
  const {s,worker,ally}=setup();
  down(ally);
  s.tiles[home+1].type='tree';
  const forecast=()=>C.carryPlan(s,{job:'rescue',target:ally.id},[worker.id]);
  // Force the direct route across the tree.
  for (let x=-4;x<=4;x++) for(const y of [-1,1]) s.tiles[home+x+y*C.W].type='wall';
  const path=forecast().task.path;
  assert.deepEqual(path,[home+1,home+2]);
  assert.equal(forecast().timing.eta,6);
  worker.injuries={leg:30};
  assert.equal(forecast().timing.eta,8);
  Object.assign(worker,{slowStep:home+1,moveCredit:2});
  assert.equal(forecast().timing.eta,5);
  ally.casualty.deadline=s.tick+4;
  assert.equal(forecast().timing.eta,3);
  worker.slowStep=home-1;
  assert.match(forecast().reason,/Не успевает/);
  ally.casualty.deadline=s.tick+1;
  worker.pos=worker.from=home+1;
  assert.equal(carry(s,worker,'rescue',ally),false);
});

test('the aid deadline holds regardless of whether the patient or responder acts first',()=>{
  for (const inverse of [false,true]) {
    const {s,worker,ally}=setup();
    down(ally);
    assert.ok(carry(s,worker,'rescue',ally));
    worker.pos=worker.from=ally.pos;
    worker.task.path=[];
    ally.casualty.deadline=s.tick+1;
    if (inverse) s.colonists.reverse();
    advance(s);
    assert.equal(ally.dead,true);
    assert.notEqual(worker.task?.job,'rescue');
  }
});

test('priority stages a spare medic on safe ground, survives reload and waits for the hazard to clear',()=>{
  const {s,worker,ally,other}=setup();
  down(ally);
  worker.pos=worker.from=home-6;
  C.setWorkPriority(s,other.id,'heal',0);
  other.pos=other.from=home-8;
  s.animals=[{id:1301,kind:'wolf',pos:home+3,from:home+3,origin:home+3,staggerUntil:100}];
  ally.casualty.deadline=s.tick+28;
  advance(s);
  assert.notEqual(worker.task?.job,'rescue');
  assert.ok(C.prioritizeRescue(s,ally.id));
  advance(s);
  assert.equal(worker.task?.standby,true);
  assert.equal(C.casualtyStatus(s,ally).standby,true);
  assert.ok([worker.pos,...worker.task.path].every(pos=>C.distance(pos,home+3)>2));
  assert.equal(carry(s,worker,'rescue',ally),false);
  const copy=reload(s), [medic,patient]=copy.colonists;
  advance(copy,6);
  assert.ok(C.distance(medic.pos,patient.pos)>=4);
  assert.equal(medic.task?.path.length,0);
  assert.equal(patient.casualty.stabilizedAt,undefined);
  copy.animals=[];
  advance(copy);
  assert.equal(medic.task?.patient,patient.id);
  assert.equal(medic.task.standby,undefined);
  assert.ok(C.casualtyStatus(copy,patient).eta>0);
  advance(copy,6);
  assert.equal(patient.casualty,undefined);
});

test('a waiting responder yields to a reachable patient and does not ignore a newly dangerous route',()=>{
  for(const moving of [false,true]) {
    const {s,worker,ally,other}=setup();
    down(ally);
    worker.pos=worker.from=home-6;
    worker.task={job:'rescue',patient:ally.id,pos:home-2,path:[home-5,home-4,home-3,home-2],standby:true};
    ally.casualty.deadline=s.tick+19;
    other.pos=other.from=home-7;
    C.setWorkPriority(s,other.id,'heal',0);
    const wolf=pos=>({id:1301+pos,kind:'wolf',pos,from:pos,origin:pos,staggerUntil:100});
    s.animals=[wolf(home+3)];
    if (moving) s.animals.push(wolf(home-3));
    else down(other);
    advance(s);
    if (moving) {
      assert.ok(C.distance(worker.pos,home-3)>2);
      assert.ok(!worker.task?.standby || worker.task.path.every(pos=>C.distance(pos,home-3)>2));
    } else assert.equal(worker.task?.patient,other.id);
  }
});

test('a blocked pickup survives reload and a helper across the obstruction takes over only automatic calls',()=>{
  for (const manual of [false,true]) {
    const {s,worker,ally,other}=setup();
    down(ally);
    for (const step of [C.W,-C.W,-1]) s.tiles[home+step].type='wall';
    const pos=home+1;
    s.animals=[{id:1301,kind:'wolf',pos,from:pos,origin:home+9,threat:true,
      behavior:'withdrawing',staggerUntil:100,readyAt:100,hp:30}];
    worker.task={job:'rescue',patient:ally.id,pos:ally.pos,path:[pos,ally.pos],manual};
    C.setDraft(s,other.id,true);
    advance(s,2);
    const status=C.casualtyStatus(s,ally);
    assert.ok(status.stuck);
    assert.equal(status.eta,undefined);
    const copy=reload(s), [medic,patient,helper]=copy.colonists;
    assert.equal(medic.task.blockedTicks,2);
    C.setDraft(copy,helper.id,false);
    helper.task={job:'clearSite',pos:home+4,path:[home+4]};
    advance(copy);
    if (manual) {
      assert.equal(medic.task?.patient,patient.id);
      assert.notEqual(helper.task?.job,'rescue');
      copy.animals=[];
      advance(copy);
      assert.equal(C.casualtyStatus(copy,patient).stuck,undefined);
    } else {
      assert.equal(helper.task?.patient,patient.id);
      assert.notEqual(medic.task?.job,'rescue');
      advance(copy);
      assert.equal(patient.casualty,undefined);
    }
  }
});

test('a medic who has stopped twice can use a clear side route without crossing the occupied cell',()=>{
  for (const late of [false,true]) {
    const {s,worker,ally,other}=setup();
    down(ally);
    C.setDraft(s,other.id,true);
    const pos=home+1;
    // The usual local sidestep handles a single obstruction immediately.
    // This detour is beyond its search budget, but within rescue range.
    for (let y=-9;y<=9;y++) for (let x=-9;x<=9;x++) {
      s.tiles[home+y*C.W+x]={type:x===1 && y && Math.abs(y)<=7?'wall':'grass',variant:0};
    }
    s.animals=[{id:1301,kind:'wolf',pos,from:pos,origin:home+9,threat:true,
      behavior:'withdrawing',staggerUntil:100,readyAt:100,hp:30}];
    worker.task={job:'rescue',patient:ally.id,pos:ally.pos,path:[pos,ally.pos]};
    advance(s,2);
    assert.equal(worker.task.blockedTicks,2);
    if (late) ally.casualty.deadline=s.tick+3;
    advance(s);
    if (late) {
      assert.equal(worker.pos,home);
      assert.equal(worker.task.path[0],pos);
    } else {
      assert.notEqual(worker.pos,home);
      assert.notEqual(worker.pos,pos);
      assert.ok(!worker.task.path.includes(pos));
      assert.equal(worker.task.blockedTicks,undefined);
      assert.equal(worker.task.path.length,17);
      advance(s,18);
      assert.ok(!ally.casualty || ally.casualty.stabilizedAt!==undefined);
      assert.ok(!ally.dead);
    }
  }
});

test('a second responder goes around a blocked doorway even if both shortest paths use it',()=>{
  const {s,worker,ally,other}=setup();
  down(ally);
  worker.pos=worker.from=home-C.W;
  other.pos=other.from=home-1;
  ally.pos=ally.from=home+1;
  for (const dir of [-C.W,1,-1]) s.tiles[worker.pos+dir].type='wall';
  s.animals=[{id:1301,kind:'wolf',pos:home,from:home,origin:home+9,threat:true,
    behavior:'withdrawing',staggerUntil:100,readyAt:100,hp:30}];
  worker.task={job:'rescue',patient:ally.id,pos:ally.pos,path:[home,ally.pos]};
  C.setDraft(s,other.id,true);
  advance(s,2);
  assert.ok(C.casualtyStatus(s,ally).stuck);
  const copy=reload(s),[first,patient,helper]=copy.colonists;
  C.setDraft(copy,helper.id,false);
  advance(copy);
  assert.equal(helper.task?.patient,patient.id);
  assert.notEqual(first.task?.job,'rescue');
  assert.equal(helper.pos,home-1+C.W);
  assert.ok(!helper.task.path.includes(home));
  advance(copy,4);
  assert.ok(!patient.casualty || patient.casualty.stabilizedAt!==undefined);
  assert.ok(!patient.dead);
});

test('diagnostic replay records the assigned medic, distinguishes blocked paths and preserves the deadline',()=>{
  const {replay}=require('./rescue-replay.cjs');
  for (const sealed of [false,true]) {
    const {s,worker,ally,other}=setup();
    down(ally);
    C.setWorkPriority(s,other.id,'heal',0);
    if (sealed) {
      other.pos=other.from=home+4;
      for (const step of [1,-1,C.W,-C.W]) s.tiles[ally.pos+step].type='wall';
    }
    const snapshot=JSON.stringify({state:Sim.packState(s),meta:C.emptyMeta(),patient:ally.id});
    const result=replay(JSON.parse(snapshot));
    assert.equal(result.deadline,ally.casualty.deadline);
    assert.equal(result.outcome,sealed?'dead':'stabilized');
    assert.equal(result.tick,sealed?result.deadline:s.tick+3);
    if (sealed) assert.ok(result.history.some(entry=>entry.stage==='blocked'));
    else assert.ok(result.history.some(entry=>entry.stage==='travel' && entry.worker===worker.id));
    assert.deepEqual(replay(JSON.parse(snapshot)),result);
  }
});

test('a medic dispatched to a more urgent call is busy, not out of range',()=>{
  const {s,worker,ally,other}=setup();
  down(ally);
  down(other);
  assert.ok(C.prioritizeRescue(s,other.id));
  advance(s);
  assert.equal(worker.task.patient,other.id);
  assert.equal(C.casualtyStatus(s,ally).delay,'busy');
});

test('triage distinguishes disabled medicine, unavailable hands, unsafe paths and arrivals too late',()=>{
  for (const reason of ['disabled','busy','blocked','late']) {
    const {s,worker,ally,other}=setup();
    down(ally);
    C.setWorkPriority(s,other.id,'heal',0);
    if (reason==='disabled') C.setWorkPriority(s,worker.id,'heal',0);
    if (reason==='busy') C.setDraft(s,worker.id,true);
    if (reason==='blocked') for (const step of [1,-1,C.W,-C.W]) s.tiles[ally.pos+step].type='wall';
    if (reason==='late') {worker.pos=worker.from=home-3; ally.casualty.deadline=s.tick+2;}
    advance(s);
    assert.equal(C.casualtyStatus(s,ally).delay,reason);
  }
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
