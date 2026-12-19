'use strict';
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');
const {district} = require('./population.cjs');

// Late childhood is staggered so the population crosses the adult boundary
// in batches on both sides of the save/load. No extra residents may appear.
let world = district(false,20);
const C = Sim.forMap(world.mapVersion), meta = C.emptyMeta();
const wards = new Map(world.children.map(c => [c.id,c.name]));
assert.equal(new Set(world.children.map(c => c.pos)).size,wards.size);
for (const [i,p] of world.colonists.slice(0,20).entries()) {
  p.injuries = i%2 ? {leg:40} : {hand:48};
  assert.ok(C.colonyCommand(world,-1,{kind:'lightDuty',person:p.id,enabled:true}));
}
const timings=[];
for (let i=0;i<7*C.DAY;i++) {
  if (i===3*C.DAY+9) {
    world=Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(world))));
    C.expandSave(world);
    assert.ok(world.children.length>0 && world.children.length<wards.size);
  }
  const start=performance.now();
  assert.ok(C.advance(world,meta));
  timings.push(performance.now()-start);
  while (world.offers.length) assert.ok(C.pick(world,world.offers[0].cards[0]));
  C.takeEffects(world);
  const everyone=[...C.living(world),...world.children];
  assert.equal(C.population(world),100);
  assert.equal(new Set(everyone.map(c=>c.id)).size,100);
  for (const c of everyone) {
    assert.ok(world.tiles[c.pos]);
    if (wards.has(c.id)) assert.equal(c.name,wards.get(c.id));
  }
}
const crew=C.living(world), graduates=crew.filter(c=>c.childhood);
assert.equal(crew.length,100);
assert.equal(graduates.length,20);
assert.ok(crew.every(c=>!c.lightDuty && !c.injuries));
timings.sort((a,b)=>a-b);
console.log({ticks:world.tick,adults:crew.length,graduates:graduates.length,
  attended:graduates.filter(c=>c.childhood.lessons>0).length,
  p95Ms:+timings[Math.ceil(.95*timings.length)-1].toFixed(2),maxMs:+timings.at(-1).toFixed(2)});
