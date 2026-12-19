'use strict';
// A single shift between breakfast and lunch. With no meals due, every
// portion must remain in exactly one place across handoffs and a reload.
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');
const {district} = require('./population.cjs');

function measureFoodShift() {
  let world = district();
  const C = Sim.forMap(world.mapVersion), meta = C.emptyMeta();
  const center = C.campPosition(world);
  const at = (x,y) => center + x + C.W*y;
  world.tick = 5;
  world.stock.food = 0;
  world.piles = [];
  world.stacks = [];
  for (const person of world.colonists) {
    for (const work of Object.keys(C.workTypes)) C.setWorkPriority(world,person.id,work,work === 'haul' ? 1 : 0);
    person.hunger = 0;
    person.energy = 100;
  }
  for (let x=-5;x<=5;x++) {
    assert.ok(C.setOrder(world,at(x,0),'stockpile'));
    for (const y of [-3,-2,2,3]) world.piles.push({pos:at(x,y),key:'roots',amount:12,urgent:true});
  }
  world.tiles[at(0,1)].type = 'field';
  world.fires = [{pos:at(0,1),until:40,spreadAt:32}];
  const initial = 44*12, reports = [], workers = new Set();
  const count = items => items.reduce((total,item) => total + (item?.key === 'roots' ? item.amount : 0),0);
  let peakLoads = 0;
  function verify() {
    const stored = count(world.stacks);
    const carriers = C.living(world).filter(c => c.carry?.key === 'roots');
    peakLoads = Math.max(peakLoads,carriers.length);
    for (const person of carriers) workers.add(person.id);
    assert.equal(C.living(world).length,100);
    assert.equal(stored + count(world.piles) + count(carriers.map(c => c.carry)),initial);
    assert.equal(world.stock.food,stored);
    assert.equal(C.rationForecast(world).available,stored);
    for (const person of C.living(world)) {
      if (['haul','deliver'].includes(person.task?.job)) assert.ok(!person.task.path.includes(at(0,1)));
    }
  }
  verify();
  for (let i=0;i<10;i++) {
    assert.ok(Sim.advance(world,meta));
    Sim.takeEffects(world);
    verify();
    const start = performance.now();
    const report = C.foodRecovery(world);
    reports.push(performance.now()-start);
    if (i===4) {
      world = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(world))));
      C.expandSave(world);
      world.pause = false;
      assert.deepEqual(C.foodRecovery(world),report);
      verify();
    }
  }
  assert.ok(workers.size >= 20);
  assert.ok(world.stock.food > 0);
  return {population:100,initial,stored:world.stock.food,peakLoads,carriers:workers.size,
    meanReportMs:+(reports.reduce((a,b)=>a+b)/reports.length).toFixed(2)};
}

if (require.main===module) console.log(measureFoodShift());
module.exports = {measureFoodShift};
