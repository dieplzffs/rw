'use strict';
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');
const { joinedWorkshops } = require('./workshop-fixture.cjs');

function restore(s) {
  const saved=Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  Sim.expandSave(saved);
  saved.pause=false;
  return saved;
}

function run() {
  const fixture=joinedWorkshops(3);
  const {C,meta,home,station,dest}=fixture;
  let s=fixture.s;
  // A second shelf allows outbound products to wait beside inbound ore.
  s.tiles[dest+1].stockpile=true;
  for(let i=0;i<50;i++) s.tiles[home+i%25-12+C.W*(i>=25?10:8)].type='hut';
  s=restore(s);
  s.stock.food=3500;
  s.stock.wood=700;
  const teacher=s.colonists[0];
  teacher.skills.build.level=2;
  while(s.colonists.length<100) {
    delete teacher.nextWelcome;
    assert.ok(C.colonyCommand(s,-1,{kind:'apprentice',person:teacher.id}));
  }
  for(const [i,p] of s.colonists.entries()) {
    p.pos=p.from=home+i%10-Math.floor(i/10)*C.W;
    for(const job of Object.keys(C.workTypes)) C.setWorkPriority(s,p.id,job,job==='haul'?1:0);
  }
  const elapsed=[],batches=[];
  let reloaded=false, firstPickup;
  while(s.tick<440 && s.grid.batches<2) {
    if(s.tick===80) {
      const current=C.industryStatus(s).supplyRun;
      assert.equal(current?.status,'deliver');
      s=restore(s);
      assert.deepEqual(C.industryStatus(s).supplyRun,current);
      reloaded=true;
    }
    const start=performance.now();
    assert.ok(C.advance(s,meta));
    elapsed.push(performance.now()-start);
    C.takeEffects(s);
    while(s.offers.length) assert.ok(C.pick(s,s.offers[0].cards[0]));
    const active=C.living(s);
    assert.equal(active.length,100);
    assert.ok(active.filter(c=>c.task?.freight).length<=1);
    const total=key=>s.stock[key]+s.piles.filter(item=>item.key===key).reduce((sum,item)=>sum+item.amount,0)+
      active.reduce((sum,c)=>sum+(c.carry?.key===key?c.carry.amount:0),0);
    assert.equal(total('ironOre')+2*s.grid.batches,6);
    assert.equal(total('iron'),2*s.grid.batches);
    if (s.grid.batches!==batches.length) batches.push(s.tick);
    if(batches.length===1 && firstPickup===undefined && !s.piles.some(item=>item.key==='iron')) firstPickup=s.tick;
  }
  assert.ok(reloaded);
  assert.equal(batches.length,2);
  assert.ok(firstPickup-batches[0]<=C.DAY,'Local pickup took longer than a day');
  assert.equal(s.grid.charge,0);
  assert.equal(s.stock.iron,2);
  assert.equal(s.stock.ironOre,2);
  elapsed.sort((a,b)=>a-b);
  return {population:100,distance:C.distance(home,station),batches,firstPickup,
    p95Ms:+elapsed[Math.ceil(elapsed.length*.95)-1].toFixed(2),maxMs:+elapsed.at(-1).toFixed(2)};
}

if (require.main===module) console.log(run());
module.exports={run};
