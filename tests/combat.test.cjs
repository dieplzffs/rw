const {test}=require('node:test');
const assert=require('node:assert/strict');
const Sim=require('../Colony/Web/sim.js');
const C=Sim.forMap(1);
const B=require('../Colony/Web/combat-motion.js');
const start=357;
const stage=(e,speed=1,batch,still)=>B.stage(e,start,C,{speed},batch,still);
const time=(e,ms)=>e.start+(e.motion.delay+ms)/e.motion.rate;
const hit={kind:'meleeHit',attacker:1,actor:1,also:[C.home],pos:C.home+1,damage:6};
const counter={kind:'counter',attacker:1,actor:1,also:[C.home+1],pos:C.home,damage:7};

test('contact, sound and recoil stay in order at every speed and across a pause',()=>{
  for (const speed of [1,3,6]) {
    const e=stage(hit,speed);
    const impact=time(e,e.motion.contact);
    assert.ok(impact>start && (impact-start)/C.gameTimeScale<180);
    assert.ok(B.sinceHit(e,impact-.01)<0);
    assert.ok(B.sinceHit(e,impact+.01)>0);
    assert.equal(B.tracks([e],impact-.01).get(B.beast(1)).dx,0);
    const at=B.tracks([e],impact+.01);
    assert.ok(at.get(B.person(1)).attack.drive>.99);
    assert.ok(!at.get(B.beast(1)).attack);
    const t=time(e,e.motion.contact+73);
    const before=B.tracks([e],t).get(B.beast(1)).dx;
    assert.ok(before>4);
    e.start+=100;
    assert.ok(Math.abs(B.tracks([e],t+100).get(B.beast(1)).dx-before)<1e-8);
    assert.ok(!B.tracks([e],e.start+e.duration).get(B.person(1))?.attack);
    assert.equal(B.tracks([e],t+100,true).size,0);
  }
  assert.equal(hit.motion,undefined);
});

test('hostile anticipation is separate from people sharing the same numeric ID',()=>{
  const ready=stage({kind:'windup',actor:1,pos:C.home,also:[C.home+1]});
  const hostile=stage({kind:'windup',actor:1,pos:C.home+1,also:[C.home],hostile:true});
  const tracks=B.tracks([ready,hostile],time(ready,620));
  assert.equal(tracks.get(B.person(1)).attack.aim,C.home+1);
  assert.equal(tracks.get(B.beast(1)).attack.aim,C.home);
  const attack=stage({...hit,actor:C.personFocus(2)});
  const hurt=B.tracks([attack],time(attack,205));
  assert.ok(hurt.get(B.person(2)).dx>4);
  assert.ok(!hurt.has(B.beast(2)));
});

test('flight finishes at the target, with no damage reaction before landing',()=>{
  for (const pos of [C.home+2,C.home-C.W*4,C.home+3*C.W-2]) {
    const e=stage({...hit,sling:true,pos});
    const {release,contact}=e.motion;
    const airborne=time(e,(release+contact)/2);
    assert.ok(B.age(e,airborne)>release);
    assert.ok(B.sinceHit(e,airborne)<0);
    assert.equal(B.tracks([e],airborne).get(B.beast(1)).hurt,0);
    const p=B.flightPoint(e,time(e,contact+.01),24);
    assert.ok(Math.abs(p.x-(pos%C.W-C.home%C.W)*24)<1e-6);
    assert.ok(Math.abs(p.y-(Math.floor(pos/C.W)-Math.floor(C.home/C.W))*24)<1e-6);
    const moving=B.flightPoint(e,time(e,contact+.01),24,0,-12,6);
    assert.equal(moving.x,p.x-12);
    assert.equal(moving.y,p.y+6);
  }
  const link=stage({kind:'heal',staff:true,actor:2,pos:C.home,also:[C.home+2]});
  assert.equal(B.tracks([link],time(link,120)).get(B.person(2)).attack.aim,C.home);
  assert.equal(link.motion.target,null);
});

test('a guard braces early, resists recoil and follows up after the block',()=>{
  const blocked={...counter,blocked:true}, response={...hit,perk:'riposte'};
  const batch=[blocked,response];
  const events=batch.map(e=>stage(e,1,batch));
  const contact=events[0].motion.contact;
  const before=B.tracks(events,time(events[0],contact-20)).get(B.person(1));
  assert.ok(before.guard>.8 && !before.attack);
  const peak=time(events[0],contact+74);
  const defended=B.tracks(events,peak).get(B.person(1));
  const normal=B.tracks([stage(counter)],peak).get(B.person(1));
  assert.ok(Math.abs(defended.dx)<Math.abs(normal.dx));
  assert.ok(B.sinceHit(events[1],peak)<0);
  assert.ok(B.tracks(events,time(events[1],100)).get(B.person(1)).attack.drive>0);
});

test('same-tick counters and a second target are staggered without delaying unrelated actors',()=>{
  const batch=[hit,{...hit,actor:2,pos:C.home-C.W},counter,{...hit,attacker:3,actor:4}];
  const [first,second,reply,ally]=batch.map(e=>stage(e,6,batch));
  assert.equal(first.motion.delay,0);
  assert.ok(second.motion.delay>first.motion.contact);
  assert.ok(reply.motion.delay>first.motion.contact);
  assert.equal(ally.motion.delay,0);
  assert.equal(B.tracks(batch.map(e=>stage(e,1,batch,true)),start).size,0);
});

// Use actual orders, hostile updates, injury handling and saves. No private
// combat entry point is called by these scenarios.
function skirmish() {
  const s=C.create(711,undefined,{mapVersion:1,colonyCount:2,scenario:'pioneers'});
  const [other]=s.valley.groups;
  s.animals=[];
  s.pause=false;
  s.piles=[];
  s.stacks=[];
  for (let y=-5;y<=5;y++) for(let x=-6;x<=6;x++) s.tiles[C.home+x+y*C.W]={type:'grass',variant:0};
  for (const seat of [s,other]) {
    seat.autoColony=false;
    seat.threats.next=seat.incidents.next=1e5;
    for (const [i,c] of seat.colonists.entries()) {
      c.pos=c.from=C.home+(seat===s ? -1 : 1)*(1+i)+3*C.W;
      c.drafted=true;
    }
  }
  const [hero,ally,far]=s.colonists,[rival,second,bystander]=other.colonists;
  hero.pos=hero.from=C.home;
  rival.pos=rival.from=C.home+1;
  return {s,other,hero,ally,far,rival,second,bystander};
}
function enemyAt(s,kind,offset=1,den=false) {
  const pos=C.home+offset;
  const mob={kind,id:50+s.animals.length,pos,from:pos,origin:pos,hp:30,readyAt:100};
  if (den) mob.den='wolfRun';
  else {
    mob.threat=true;
    mob.behavior='stalking';
    s.threats.active={kind:kind==='raider'?'raid':'pack',phase:'attack',name:'Тревога',until:99,count:1,pos};
  }
  s.animals.push(mob);
  return mob;
}
function ticks(s,n=1) {
  const events=[];
  for(let i=0;i<n;i++) {
    assert.ok(C.advance(s,C.emptyMeta()));
    events.push(...C.takeEffects(s));
  }
  return events;
}
const restoredWorld=s=>{
  const copy=Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(copy);
  copy.pause=false;
  return copy;
};

test('combat card text covers enemies generally, while gear requirements match every redraw',()=>{
  const data=C.perks.filter(card=>card.job==='combat');
  for(const card of data) assert.doesNotMatch(card.text,/вол[кч]|укус/i);
  const {s,hero}=skirmish();
  const seen=new Set();
  for(const gear of [undefined,'buckler','pike','sling','staff']) {
    hero.gear=gear;
    for(let i=0;i<32;i++) {
      s.offers=[{id:hero.id,level:2,job:'combat',cards:[]}];
      assert.ok(C.redraw(s));
      const ids=s.offers[0].cards;
      assert.equal(new Set(ids).size,3);
      for(const id of ids) {
        const card=data.find(p=>p.id===id);
        assert.ok(card && (!card.gear || card.gear.includes(gear)),id);
        seen.add(id);
      }
    }
  }
  for(const id of ['riposte','braceShield','rally','sweep','breakStride','mendingLight']) assert.ok(seen.has(id),id);
});

test('rally heals once per victory in a den, pack or raid and respects the radius and health cap',()=>{
  for (const [kind,den] of [['wolf',true],['wolf',false],['boar',false],['raider',false]]) {
    const {s,hero,ally,far,rival}=skirmish();
    const enemy=enemyAt(s,kind,1,den);
    enemy.hp=1;
    hero.hp=55; hero.perks=['rally'];
    ally.pos=ally.from=C.home-3; ally.hp=97;
    far.pos=far.from=C.home-4; far.hp=50;
    rival.pos=rival.from=C.home-C.W; rival.hp=50;
    assert.equal(C.orderAttack(s,[hero.id],enemy.id),1);
    const events=ticks(s,3);
    assert.ok(enemy.defeated,kind);
    assert.equal(events.filter(e=>e.perk==='rally').length,1,kind);
    assert.ok(hero.hp>=65 && hero.hp<67,kind);
    assert.equal(ally.hp,100);
    assert.ok(far.hp<52 && rival.hp<52);
    assert.equal(hero.skills.combat.xp,7);
    if (!den) assert.ok(s.threats.report.combat.find(p=>p.id===hero.id).rallied>10);
  }
});

test('an opposing resident going down counts once, friendly injuries and passive game are not victories',()=>{
  for (const type of ['rival','friend','rabbit']) {
    const {s,hero,ally,rival}=skirmish();
    hero.hp=50; hero.perks=['rally'];
    const target=type==='rival'?rival:ally;
    rival.pos=rival.from=C.home+4;
    if (type==='rabbit') {
      s.animals.push({kind:'rabbit',id:71,pos:C.home+1,from:C.home+1,origin:C.home+1,hp:1});
      assert.equal(C.orderAttack(s,[hero.id],71),1);
    } else {
      target.hp=25;target.pos=target.from=C.home+1;
      assert.equal(C.orderAttack(s,[hero.id],target.id,'person'),1);
    }
    const events=ticks(s,3);
    assert.equal(events.filter(e=>e.perk==='rally').length,Number(type==='rival'));
    assert.equal(hero.hp>60,type==='rival');
    if(type==='rival') {
      assert.ok(rival.casualty);
      assert.equal(C.orderAttack(s,[hero.id],rival.id,'person'),1);
      assert.equal(ticks(s,4).some(e=>e.perk==='rally'),false);
    }
  }
});

test('a sweep hits a second hostile of another kind without hitting a bystander or an ally',()=>{
  for(const kind of ['boar','raider','person']) {
    const {s,other,hero,ally,rival,second,bystander}=skirmish();
    hero.perks=['sweep'];
    ally.pos=ally.from=C.home-C.W;
    bystander.pos=bystander.from=C.home+C.W;
    if (kind==='person') {
      second.pos=second.from=C.home-1;
      second.combatReadyAt=90;
      assert.equal(C.orderAttack(other,[second.id],hero.id,'person'),1);
    } else enemyAt(s,kind,-1);
    assert.equal(C.orderAttack(s,[hero.id],rival.id,'person'),1);
    const events=ticks(s,2);
    const hits=events.filter(e=>e.perk==='sweep');
    assert.equal(hits.length,1,kind);
    assert.equal(hits[0].damage,3);
    assert.equal(hits[0].actor,kind==='person'?C.personFocus(second.id):s.animals[0].id);
    assert.ok(rival.hp<96);
    assert.equal(ally.hp,100);
    assert.equal(bystander.hp,100);
  }
});

test('the first hit is blocked against every threat and a retaliatory victory triggers rally',()=>{
  for(const kind of ['wolf','raider','boar']) {
    const {s,hero,rival}=skirmish();
    rival.pos=rival.from=C.home+5;
    hero.gear='buckler';hero.perks=['braceShield','riposte','rally'];hero.hp=60;
    const mob=enemyAt(s,kind);
    Object.assign(mob,{hp:2,readyAt:0,biteAt:1,victim:hero.id});
    s.rng=1;
    const events=ticks(s);
    assert.ok(events.some(e=>e.blocked && e.perk==='braceShield' && e.damage===0),kind);
    assert.ok(events.some(e=>e.linked && e.perk==='riposte' && e.damage===2),kind);
    assert.equal(events.filter(e=>e.perk==='rally').length,1,kind);
    assert.ok(hero.hp>=70);
  }
});

test('a shield reacts to another colony once per hit and preserves its spent block across reload',()=>{
  const {s,other,hero,rival}=skirmish();
  for(const c of [hero,rival]) {c.gear='buckler';c.perks=['braceShield','riposte'];}
  other.rng=1; s.rng=1;
  assert.equal(C.orderAttack(s,[hero.id],rival.id,'person'),1);
  const events=ticks(s,2).filter(e=>e.kind==='meleeHit');
  assert.equal(events.length,2);
  assert.ok(events.every(e=>e.blocked && !e.damage));
  assert.deepEqual(events.map(e=>e.attacker),[hero.id,rival.id]);
  assert.equal(C.takeEffects(other).filter(e=>e.kind==='meleeHit').length,2);
  const saved=restoredWorld(s);
  const untilStrike=Math.ceil(saved.colonists[0].defense.swingAt)-saved.tick;
  const next=ticks(saved,untilStrike).find(e=>e.actor===C.personFocus(rival.id) && e.kind==='meleeHit');
  assert.ok(next.shield && !next.blocked);
  assert.equal(next.damage,3);
  assert.ok(C.colonyCommand(saved,-1,{kind:'stopAttack',people:[hero.id]}));
  ticks(saved,8);
  assert.equal(C.orderAttack(saved,[hero.id],rival.id,'person'),1);
  assert.ok(ticks(saved,3).some(e=>e.blocked && e.actor===C.personFocus(rival.id)));
});

test('a distant hit can open a resident for one follow-up through a save, without a distant counter',()=>{
  const {s,hero,rival,other}=skirmish();
  hero.gear='pike'; hero.perks=['breakStride','pikeVolley'];
  rival.pos=rival.from=C.home+2;rival.gear='buckler';rival.perks=['riposte'];
  other.rng=1;
  assert.equal(C.orderAttack(s,[hero.id],rival.id,'person'),1);
  const first=ticks(s,2);
  assert.ok(first.some(e=>e.staggers && e.perk==='breakStride'));
  assert.ok(!first.some(e=>e.perk==='riposte'));
  assert.equal(rival.openUntil,10);
  const saved=restoredWorld(s);
  const hits=ticks(saved,6).filter(e=>e.kind==='meleeHit');
  assert.equal(hits.filter(e=>e.perk==='pikeVolley').length,1);
  assert.equal(hits.find(e=>e.combo).damage,6);
  assert.equal(saved.valley.groups[0].members[0].openUntil,0);
  assert.equal(C.orderMove(other,rival.id,C.home+4),true);
  ticks(s,2);
  assert.equal(rival.pos,C.home+2);
  ticks(s);
  assert.notEqual(rival.pos,C.home+2);
});
