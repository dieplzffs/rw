const {test}=require('node:test');
const assert=require('node:assert/strict');
const C=require('../Colony/Web/sim.js').forMap(1);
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
