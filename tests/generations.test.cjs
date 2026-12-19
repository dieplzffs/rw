const { test } = require('node:test');
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');
const G = require('../Colony/Web/generations.js');

function reload(s) {
  const copy = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  Sim.expandSave(copy);
  return copy;
}

function family(mapVersion = 1) {
  const s = Sim.create(711, undefined, {mapVersion, scenario:'pioneers', colonyCount:1});
  s.animals = []; s.pause = false;
  s.incidents.next = s.threats.next = 100000;
  const C = Sim.forMap(mapVersion), camp = C.campPosition(s);
  for (let x=-8; x<=8; x++) for (let y=-6; y<=6; y++) s.tiles[camp+x+y*C.W] = {type:'grass',variant:0};
  for (let x=-3; x<=0; x++) s.tiles[camp+x-4*C.W].type='hut';
  s.stock.food=160;
  s.colonists[0].skills.farm.level=3;
  s.colonists[1].skills.farm.level=2;
  return {s,C,camp};
}
function pass(s,n=1) {
  const meta = Sim.emptyMeta();
  for(let i=0; i<n; i++) {
    while(s.offers.length) Sim.pick(s,s.offers[0].cards[0]);
    assert.ok(Sim.advance(s,meta));
  }
}
function invite(s,kind='foster') {
  assert.ok(Sim.colonyCommand(s,-1,{kind,person:s.colonists[0].id}));
  return kind==='foster' ? s.children.at(-1) : s.colonists.at(-1);
}

function morning(s) {
  s.tick = (Math.floor(s.tick / Sim.DAY) + 1) * Sim.DAY - 1;
  pass(s);
}
function partners(s) {
  const [a,b]=s.colonists;
  s.bonds = { [a.id+':'+b.id]:6 };
  for (let n=0;n<G.courtship;n++) morning(s);
  assert.equal(a.spouse,b.id);
  assert.equal(b.spouse,a.id);
  return {kind:'planChild',person:a.id,partner:b.id};
}

test('only mutual choices last, including after a saved courtship and a change of roster order',()=>{
  const {s}=family(), [a,b,c]=s.colonists;
  s.bonds={'0:1':4,'1:2':6};
  morning(s);
  assert.equal(a.court,undefined);
  assert.equal(b.court.id,c.id);
  s.bonds['0:1']=6;
  const copy=reload(s);
  copy.colonists.reverse();
  morning(copy); morning(copy);
  assert.equal(copy.colonists.find(p=>p.id===c.id).spouse,b.id);
  assert.equal(copy.colonists.find(p=>p.id===b.id).spouse,c.id);
  assert.equal(copy.colonists.find(p=>p.id===a.id).spouse,undefined);
});

test('kinship prevents couples across generations, between siblings, and with a former teacher',()=>{
  const [a,b,c]=family().s.colonists;
  const left={id:501,...G.lineage([a,b])}, right={id:502,...G.lineage([b,c])};
  const grandchild={id:503,...G.lineage([left])};
  const cousin={id:504,...G.lineage([right])};
  assert.ok(G.related(a,grandchild));
  assert.ok(G.related(right,left));
  assert.ok(G.related(grandchild,cousin));
  assert.ok(G.related(a,{id:808,mentor:a.id}));
  assert.equal(G.related(a,c),false);
  for(const candidate of [{...b,bondage:true},{...b,startAge:17},{...b,casualty:{}},left]){
    for(let i=0;i<5;i++) assert.deepEqual(G.couples([a,candidate],()=>6),[]);
  }
});

for (const version of [1,3]) test('a family reserves one place and has one child after reload on map '+version,()=>{
  const {s,C}=family(version);
  const order=partners(s), [a,b,c]=s.colonists, before=s.stock.food;
  const places=C.settlementReport(s).bedDemand;
  assert.equal(C.colonyCommand(s,-1,{...order,partner:c.id}),false);
  assert.ok(C.colonyCommand(s,-1,order));
  assert.equal(C.colonyCommand(s,-1,{...order,person:b.id,partner:a.id}),false);
  assert.equal(s.stock.food,before-6);
  assert.equal(C.population(s),3);
  assert.equal(C.settlementReport(s).bedDemand,places+1);
  const copy=reload(s);
  for(let n=1;n<C.pregnancyDays;n++) morning(copy);
  assert.equal(copy.children?.length ?? 0,0);
  const due=copy.expecting[0].due;
  morning(copy);
  const [child]=copy.children;
  assert.equal(C.day(copy),due);
  assert.equal(C.population(copy),4);
  assert.equal(copy.expecting.length,0);
  assert.equal(child.raised,0);
  assert.equal(C.ageStatus(child).age,0);
  assert.equal(C.growingDays(child),63);
  assert.equal(child.outing.kind,'sleep');
  assert.deepEqual(child.parents.map(p=>p.id),[a.id,b.id]);
  assert.equal(child.generation,2);
  assert.equal(C.colonyCommand(copy,-1,order),false);
  assert.ok(C.colonyCommand(copy,-1,{kind:'guardian',person:c.id,child:child.id}));
  const grown=reload(copy);
  grown.children[0].raised=C.growingDays(child)-1;
  morning(grown);
  const heir=grown.colonists.at(-1);
  assert.equal(heir.id,child.id);
  assert.equal(heir.mentor,c.id);
  assert.equal(C.ageStatus(heir).age,18);
  assert.deepEqual(heir.parents,child.parents);
  assert.equal(heir.bornAt,child.bornAt);
  assert.equal(heir.generation,2);
  assert.ok(heir.history.some(e=>e.text.includes('Рождение')));
  assert.equal(grown.children.length,0);
});

test('a family remains intact when camps merge during pregnancy and the game is saved',()=>{
  const C=Sim.forMap(3), meta=C.emptyMeta();
  const s=C.create(711,meta,{colonyCount:2,scenario:'pioneers'});
  const [town]=s.valley.groups;
  const [a,b]=town.colonists;
  town.autoColony=false;
  for(let i=0;i<3;i++) s.tiles[town.pos-3*C.W+i]={type:'hut',variant:0,colony:town.id};
  a.spouse=b.id; b.spouse=a.id;
  a.skills.build.level=3;
  town.stock.food=100;
  town.bonds={[Math.min(a.id,b.id)+':'+Math.max(a.id,b.id)]:6};
  assert.ok(C.colonyCommand(s,town.id,{kind:'planChild',person:a.id,partner:b.id}));
  town.stance='allied'; town.reputation=80;
  assert.ok(C.factionAction(s,town.id,'unite'));
  assert.equal(town.expecting.length,0);
  assert.equal(s.expecting.length,1);
  const saved=reload(s);
  saved.pause=false;
  saved.animals=[];
  saved.threats.next=saved.incidents.next=1e6;
  for(let n=0;n<C.pregnancyDays;n++) morning(saved);
  const [baby]=saved.children;
  assert.equal(saved.children.length,1);
  assert.equal(saved.expecting.length,0);
  assert.deepEqual(C.relatives(saved,baby).map(r=>r.who.id),[a.id,b.id]);
  assert.equal(C.relatives(saved,baby).every(r=>!r.absent),true);
  const parent=saved.colonists.find(p=>p.id===a.id);
  assert.equal(C.relatives(saved,parent).find(r=>r.role==='Дети').who,baby);
  assert.equal(new Set([...saved.colonists,baby].map(p=>p.id)).size,saved.colonists.length+1);
});

test('the same child arrives in both branches of a save boundary with identical routes',()=>{
  const {checkContinuation}=require('./continuation.cjs');
  const {s,C}=family(3);
  assert.ok(C.colonyCommand(s,-1,partners(s)));
  s.tick+=C.pregnancyDays*C.DAY-3;
  const result=checkContinuation({world:s,meta:C.emptyMeta()},0,10,5);
  assert.equal(result.end,result.start+10);
  assert.equal(s.children.length,1);
});

test('a legacy wildlife migration runs once even if the last boar later disappears',()=>{
  const {s}=family(3);
  delete s.wildlifeVersion;
  const copy=reload(s);
  assert.equal(copy.animals.filter(a=>a.kind==='boar').length,1);
  copy.animals=[];
  assert.deepEqual(reload(copy).animals,[]);
});

test('an old ward keeps age, foster ties and past caregivers through a guardian change',()=>{
  const {s,C}=family(), child=invite(s), [first,second,third]=s.colonists;
  delete child.parents; delete child.ancestry; delete first.familyChildren;
  child.raised=19;
  const copy=reload(reload(s)), [ward]=copy.children;
  assert.equal(ward.raised,19);
  assert.equal(ward.parents[0].id,first.id);
  assert.equal(copy.colonists[0].familyChildren.length,1);
  for(const person of [second.id,third.id])
    assert.ok(C.colonyCommand(copy,-1,{kind:'guardian',person,child:ward.id}));
  ward.raised=C.growingDays(ward)-1;
  morning(copy);
  const adult=copy.colonists.at(-1);
  assert.ok(G.related(first,adult));
  assert.ok(G.related(second,adult));
  assert.ok(G.related(third,adult));
  copy.colonists.splice(0,1);
  const [relative]=C.relatives(copy,adult);
  assert.equal(relative.who.name,first.name);
  assert.ok(relative.absent);
  assert.equal(relative.who.pos,undefined);
});

test('babies wait for food and begin learning only when they reach school age',()=>{
  const {s,C}=family();
  assert.ok(C.colonyCommand(s,-1,partners(s)));
  for(let n=0;n<C.pregnancyDays;n++) morning(s);
  const [child]=s.children;
  s.stock.food=0; s.stacks=[]; s.piles=[];
  morning(s);
  assert.equal(child.raised,0);
  assert.ok(child.hungry);
  s.stock.food=5;
  morning(s);
  assert.equal(child.raised,1);
  const mentor=s.colonists[0];
  child.raised=20;
  assert.equal(G.routine(child,mentor,.25,false,false),'play');
  child.raised=21;
  assert.equal(G.routine(child,mentor,.25,false,false),'study');
  assert.equal(G.routine(child,mentor,.25,true,false),'shelter');
});

test('switching a trade keeps lessons separate and grants no extra lesson that day',()=>{
  const {s,C}=family(), [guardian,other]=s.colonists;
  const ward=invite(s);
  guardian.skills.research.level=2;
  ward.learnedToday=true;
  ward.lessons=7;
  const order={kind:'studyTrade',child:ward.id,person:guardian.id,job:'research'};
  for (const bad of [{person:other.id},{job:'constructor'},{job:'wood'},{child:other.id},{job:'farm'}])
    assert.equal(C.colonyCommand(s,-1,{...order,...bad}),false);
  assert.ok(C.colonyCommand(s,-1,order));
  assert.equal(ward.lessons,0);
  assert.equal(C.startingExperience(ward),14);
  assert.ok(ward.learnedToday);
  const saved=reload(s), child=saved.children[0];
  assert.ok(child.learnedToday);
  child.lessons=4;
  assert.ok(C.colonyCommand(saved,-1,{...order,job:'farm'}));
  assert.equal(child.lessons,7);
  assert.ok(C.colonyCommand(saved,-1,order));
  assert.equal(child.lessons,4);
  child.raised=C.growingDays(child)-1;
  morning(saved);
  const grown=saved.colonists.at(-1);
  assert.equal(grown.job,'research');
  assert.equal(grown.skills.research.xp,18);
  assert.equal(grown.skills.farm.xp,0);
  assert.deepEqual(grown.childhood.lessonBook,{farm:7,research:4});
});

test('an autonomous guardian can redirect an unstarted course through the ordinary command',()=>{
  const {s,C}=family(), child=invite(s), other=s.colonists[2];
  other.skills.research.level=3;
  s.autoColony=true;
  assert.ok(C.colonyCommand(s,-1,{kind:'guardian',person:other.id,child:child.id}));
  assert.equal(child.job,'research');
  assert.equal(child.lessons,0);
  assert.ok(child.history[0].text.includes('Наука'));
});

test('playmates become friends on three distinct afternoons, keep the same names, and reunite as adults',()=>{
  const {s,C,camp}=family(), first=invite(s);
  assert.ok(C.colonyCommand(s,-1,{kind:'foster',person:s.colonists[1].id}));
  const second=s.children[1];
  for(let n=0;n<3;n++) {
    s.tick=n*C.DAY+18;
    for (const [i,child] of s.children.entries()) {
      child.pos=child.from=camp+3+i;
      child.learnedToday=true;
      child.outing={kind:'play',path:[],pos:child.pos,planned:s.tick};
    }
    pass(s,2);
    assert.equal(first.playDays,n+1);
    if(n<2) assert.equal(first.playmate,undefined);
  }
  assert.equal(first.playmate.id,second.id);
  assert.equal(second.playmate.id,first.id);
  const copy=reload(s);
  for(const child of copy.children) child.raised=C.growingDays(child)-1;
  morning(copy);
  const [a,b]=copy.colonists.slice(-2);
  assert.equal(a.childhood.preference.name,b.name);
  assert.ok(C.bond(copy,a,b)>=3);
  assert.ok(G.enjoys(a,'talk',b));
  assert.ok(!G.enjoys(a,'talk',copy.colonists[0]));
  assert.ok(!G.enjoys(a,'walk'));
});

test('memories require arrival and completed activities, with one play credit per day',()=>{
  const a={id:1,pos:1,outing:{kind:'play',pos:1,path:[]}};
  const b={id:2,pos:2,outing:{kind:'play',pos:3,path:[3]}};
  for(let day=1;day<=7;day++) for(let i=0;i<3;i++) G.playTogether([a,b],day,Sim.distance);
  assert.equal(a.playDays,7);
  assert.equal(a.playmate,undefined);
  assert.equal(b.playDays,undefined);
  const walker={childhood:{preference:G.preference(a)}};
  assert.ok(G.enjoys(walker,'walk'));
  assert.equal(G.enjoys(walker,'explore'),false);
  const pupil={childhood:{preference:G.preference({...a,job:'farm',lessons:6})},skills:{farm:{level:2}}};
  assert.equal(pupil.childhood.preference.kind,'curious');
  assert.equal(G.enjoys(pupil,'talk',{skills:{farm:{level:2}}}),false);
  assert.equal(G.enjoys(pupil,'talk',{skills:{farm:{level:3}}}),true);
});

test('the recreation bonus from a shared childhood only applies after a completed talk',()=>{
  const {s,C,camp}=family(), [a,b]=s.colonists;
  s.tick=10;
  a.childhood={preference:{kind:'friend',name:b.name,id:b.id}};
  for(const [i,p] of [a,b].entries()) {
    p.pos=p.from=camp+i;
    p.recreation=20;
    p.task={job:'leisure',kind:'talk',partner:i?a.id:b.id,path:[],pos:p.pos,work:0,duration:2,until:s.tick+6};
  }
  pass(s);
  assert.equal(a.memory,undefined);
  const saved=reload(s);
  pass(saved);
  assert.equal(saved.colonists[0].memory.childhoodBonus,8);
  assert.equal(saved.colonists[1].memory.childhoodBonus,undefined);
});

test('a busy center leaves a safe outdoor play area beyond the first four tiles',()=>{
  const {s,C,camp}=family(3), child=invite(s);
  child.learnedToday=true;
  for (let x=-4;x<=4;x++) for(let y=-4;y<=4;y++) {
    const pos=camp+x+y*C.W;
    if(C.distance(pos,camp)<=4) s.tiles[pos].stockpile=true;
  }
  child.pos=child.from=camp;
  s.tick=17;
  pass(s);
  const play=child.outing;
  assert.equal(play.kind,'play');
  assert.ok(C.distance(camp,play.pos)>4 && C.distance(camp,play.pos)<=10);
  assert.ok(!s.tiles[play.pos].stockpile);
});

test('family reports follow birth IDs across camp boundaries and reject duplicate graduations',()=>{
  const {familyReport}=require('./family-report.cjs');
  const row=camp=>({camp,seed:42,mode:'valley',days:200,
    family:{births:[],graduates:[],familyTrades:[],maxGeneration:1,handovers:0}});
  const a=row(1), b=row(-1);
  const json=()=>[a,b].map(r=>JSON.stringify(r)).join('\n');
  a.family.births.push({day:3,id:7,parents:[0,1],generation:2});
  b.family.graduates.push({day:66,id:7,generation:2,interest:'friend'});
  b.family.births.push({day:80,id:8,parents:[2,7],generation:3});
  b.family.graduates.push({day:144,id:8,generation:3});
  assert.deepEqual(familyReport(json())[0].longestAdultLine,[0,7,8]);
  b.family.graduates.push({day:145,id:8,generation:3});
  assert.throws(()=>familyReport(json()),/repeated graduation/);
});

test('a promised place cannot be taken by an apprentice or a passing visitor',()=>{
  const {s,C}=family();
  assert.ok(C.colonyCommand(s,-1,partners(s)));
  for(let i=0;i<96;i++) s.colonists.push({...s.colonists[2],id:10000+i});
  assert.equal(C.population(s),99);
  assert.equal(G.places(s),100);
  assert.equal(C.colonyCommand(s,-1,{kind:'apprentice',person:2}),false);
  s.event='traveler'; s.eventData={visitor:3,meds:2};
  assert.equal(C.chooseEvent(s,0),false);
});

test('a surviving parent takes over after bereavement, with no second food charge',()=>{
  const {s,C}=family(), [a,b]=s.colonists;
  const order=partners(s);
  assert.ok(C.colonyCommand(s,-1,order));
  a.startAge=99; a.lifeDays=6;
  for(let n=0;n<C.pregnancyDays;n++) morning(s);
  assert.ok(a.dead);
  assert.equal(b.spouse,undefined);
  assert.equal(s.children.length,1);
  assert.equal(s.children[0].mentor,b.id);
  assert.equal(s.children[0].parents[0].name,a.name);
  assert.ok(b.history.some(e=>e.text.includes('Утрата')));
});

test('planning respects hunger, resources, threats, and both partners being available',()=>{
  const {s,C}=family(), [,b]=s.colonists, order=partners(s);
  for(const [object,key,value] of [[s.stock,'food',14],[s.threats,'active',true],
    [b,'drafted',true],[b,'hunger',28],[b,'sick',5],[b,'bondage',true]]){
    const old=object[key];
    object[key]=value;
    const before=s.stock.food;
    assert.equal(C.colonyCommand(s,-1,order),false,key);
    assert.equal(s.stock.food,before);
    object[key]=old;
  }
  assert.ok(C.colonyCommand(s,-1,order));
});

for(const ver of [1,3]) test('aging starts at migration and an heir retains the same identity on map '+ver,()=>{
  const {s,C}=family(ver);
  const ward=invite(s);
  ward.raised=27;
  ward.lessons=7;
  s.tick=500*C.DAY-1;
  const restored=reload(s), teacher=restored.colonists[0], age=C.ageStatus(teacher).age;
  pass(restored);
  assert.equal(teacher.dead,false);
  assert.equal(C.ageStatus(teacher).age,age);
  const heir=restored.colonists.at(-1);
  assert.equal(heir.id,ward.id);
  assert.equal(heir.name,ward.name);
  assert.equal(C.ageStatus(heir).age,18);
  assert.equal(heir.skills.farm.xp,21);
  assert.deepEqual(heir.appearance,ward.appearance);
  assert.equal(C.population(restored),4);
  assert.equal(restored.children.length,0);
  assert.ok(heir.history.some(e=>e.text.includes('опеки')));
});

test('a grown pupil can learn the trade, pick one profession card and mentor a third generation',()=>{
  const {s,C}=family(3);
  const founder=s.colonists[0], ward=invite(s);
  // Start on the last day of a well-taught childhood. The six handover
  // points take the pupil through the ordinary level-up and card system.
  ward.raised=C.childhoodDays-1;
  ward.lessons=12;
  s.tick=C.DAY-1;
  pass(s);
  const pupil=s.colonists.find(p=>p.id===ward.id);
  assert.equal(pupil.generation,2);
  assert.equal(pupil.skills.farm.xp,26);
  assert.ok(C.colonyCommand(s,-1,{kind:'handover',person:founder.id,student:pupil.id}));
  assert.equal(pupil.skills.farm.level,2);
  assert.equal(s.offers[0].id,pupil.id);
  assert.equal(new Set(s.offers[0].cards).size,3);
  const chosen=s.offers[0].cards[0];
  assert.ok(C.pick(s,chosen));
  assert.equal(s.offers.length,0);
  assert.ok(C.colonyCommand(s,-1,{kind:'foster',person:pupil.id}));
  const next=s.children[0];
  assert.equal(next.generation,3);
  assert.equal(next.mentor,pupil.id);
  next.raised=C.childhoodDays-1;
  s.tick=2*C.DAY-1;
  const copy=reload(s);
  pass(copy);
  const graduate=copy.colonists.find(p=>p.id===next.id);
  assert.equal(graduate.generation,3);
  assert.equal(graduate.mentor,pupil.id);
  assert.ok(C.colonyCommand(copy,-1,{kind:'handover',person:pupil.id,student:graduate.id}));
  assert.deepEqual(graduate.inherited.teachers,[founder.name,pupil.name]);
  assert.deepEqual(reload(copy).colonists.at(-1).inherited.teachers,[founder.name,pupil.name]);
  assert.equal(copy.colonists.find(p=>p.id===pupil.id).inherited.from,founder.id);
  assert.equal(C.population(copy),5);
});

test('one transfer updates both priorities, is scoped to the teacher and cannot duplicate XP after reload',()=>{
  const {s,C}=family(), [teacher,other]=s.colonists, student=invite(s,'apprentice');
  C.setWorkPriority(s,teacher.id,'farm',1);
  C.setWorkPriority(s,student.id,'farm',0);
  const order={kind:'handover',person:teacher.id,student:student.id};
  assert.equal(C.colonyCommand(s,-1,{...order,person:other.id}),false);
  assert.ok(C.colonyCommand(s,-1,order));
  assert.equal(student.skills.farm.xp,13);
  assert.equal(C.workPriority(teacher,'farm'),2);
  assert.equal(C.workPriority(student,'farm'),1);
  assert.equal(C.colonyCommand(reload(s),-1,order),false);
  assert.equal(C.familyStatus(s,teacher.id).successors.length,0);
});

test('after old age another guardian takes over without a second admission fee',()=>{
  const {s,C}=family(), [teacher,other]=s.colonists, child=invite(s);
  const order={kind:'guardian',person:other.id,child:child.id};
  assert.ok(C.colonyCommand(s,-1,order));
  assert.equal(C.colonyCommand(s,-1,order),false);
  assert.equal(s.stock.food,154);
  other.startAge=99;
  other.lifeDays=6;
  s.tick=C.DAY-1;
  pass(s);
  assert.equal(other.dead,true);
  assert.deepEqual(other.death.causes,['oldAge']);
  assert.equal(child.mentor,teacher.id);
  assert.equal(child.raised,1);
  assert.equal(s.children.length,1);
  assert.ok(G.effort({startAge:60},'wood')>1);
  assert.equal(G.effort({startAge:60},'research'),1);
});

test('a ward sleeps only in a free civilian bed and replans after a roof breach',()=>{
  const {s,C,camp}=family(), child=invite(s);
  const bed=camp+4;
  for (let i=0;i<4;i++) s.tiles[bed+i]={type:'bed',variant:0};
  s.tiles[bed].medical=true;
  s.tiles[bed+1].forPrisoners=true;
  s.tiles[bed+2].bedOwner=s.colonists[2].id;
  s.roofs=Object.fromEntries([bed,bed+1,bed+2,bed+3].map(p=>[p,true]));
  s.tick=35;
  pass(s);
  assert.equal(child.outing.kind,'sleep');
  assert.equal(child.outing.pos,bed+3);
  assert.equal(C.bedUse(s,bed+3).occupant,child.name);
  assert.equal(C.setBedOwner(s,bed+3,s.colonists[0].id),false);
  s.roofs={...s.roofs,[bed+3]:false,[camp+2]:true};
  pass(s);
  assert.equal(child.outing.pos,camp+2);
  assert.notEqual(C.bedUse(s,bed+3).occupant,child.name);
});

test('children walk to lessons once a day, avoid fire and keep a valid route after saving',()=>{
  const {s,C,camp}=family(), child=invite(s);
  s.tick=6;
  const teacher=s.colonists[0];
  teacher.pos=teacher.from=camp+4;
  for (const job of Object.keys(C.workTypes)) C.setWorkPriority(s,teacher.id,job,0);
  child.pos=child.from=camp-2;
  pass(s,2);
  assert.equal(child.outing.kind,'study');
  const saved=reload(s), ward=saved.children[0];
  assert.equal(ward.pos,child.pos);
  pass(saved,12);
  assert.equal(ward.lessons,1);
  assert.ok(ward.learnedToday);
  assert.equal(ward.outing.kind,'play');
  assert.equal(ward.raised,0);
  saved.roofs={[camp+3]:true,[camp+5]:true};
  saved.fires=[{pos:ward.pos,until:saved.tick+12}];
  saved.tiles[ward.pos].type='tree';
  pass(saved);
  assert.equal(ward.outing.kind,'shelter');
  assert.ok(!ward.outing.path.includes(saved.fires[0].pos));
});

test('a dependent does not eat a reserved stack and can use a spare cooked meal',()=>{
  const {s,C,camp}=family(), child=invite(s);
  s.stacks=[{key:'roots',amount:1,pos:camp+3}]; s.stock.food=1;
  s.tick=C.DAY-1;
  s.colonists[0].task={job:'cook',pos:camp+1,input:{key:'roots',stored:true,source:camp+3,amount:1},path:[]};
  const before=child.raised;
  pass(s);
  assert.equal(child.raised,before);
  assert.ok(child.hungry);
  s.tick=2*C.DAY-1;
  s.stock.food=0; s.stacks=[];
  s.piles=[{key:'meal',amount:1,pos:camp+2}];
  pass(s);
  assert.equal(child.raised,before+1);
  assert.ok(!child.hungry);
  assert.ok(!s.piles.some(item=>item.key==='meal'));
});

test('capacity includes dependents and a visitor cannot overbook the last slot',()=>{
  const {s,C}=family();
  const child=invite(s);
  for(let i=0;i<96;i++) s.colonists.push({...s.colonists[0],id:10000+i});
  assert.equal(C.population(s),100);
  s.event='traveler'; s.eventData={visitor:3,meds:2};
  assert.equal(C.chooseEvent(s,0),false);
  assert.equal(C.population(s),100);
  assert.equal(C.household(s,s.colonists[1].id).reason,'Все 100 мест заняты');
  assert.equal(child.raised,0);
});
