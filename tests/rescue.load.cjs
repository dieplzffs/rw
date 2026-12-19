'use strict';
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');
const { district } = require('./population.cjs');

// Exercise the real dispatcher and pathfinder with simultaneous requests.
// The sealed patient is a negative control for "help" through an impassable wall.
function run(sealed) {
  let world = district();
  const C = Sim.forMap(world.mapVersion), meta = C.emptyMeta();
  const patients = world.colonists.slice(0, sealed ? 1 : 12);
  const roster = new Set(patients.map(p => p.id));
  const doses = world.stock.meds = 24;
  if (sealed) {
    // Keep bystanders off the four wall cells at scenario creation.
    patients[0].pos = patients[0].from = C.campPosition(world)-14;
    for (const step of [1,-1,C.W,-C.W]) world.tiles[patients[0].pos+step].type = 'wall';
  } else {
    // Limit the workforce so some patients must wait for another trip.
    for (const [i,c] of world.colonists.entries()) {
      if (i < 20 || i >= 28) C.setWorkPriority(world,c.id,'heal',0);
    }
  }
  for (const [i,p] of patients.entries()) {
    p.hp = 18;
    p.casualty = { deadline:42, urgent:i%3===0 };
  }
  // The fixture edited the terrain directly after the district had cached paths.
  world = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(world))));
  C.expandSave(world);
  world.pause = false;
  const elapsed = [];
  let peak = 0, lastAid = 0;
  const waiting = new Set(roster);
  for (let i=0;i<48;i++) {
    if (i===3) {
      world = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(world))));
      C.expandSave(world);
      world.pause = false;
    }
    const start = performance.now();
    assert.ok(C.advance(world,meta));
    elapsed.push(performance.now()-start);
    C.takeEffects(world);
    const assigned = new Set();
    for (const c of world.colonists) {
      const task = c.task;
      if (waiting.has(c.id) && !c.dead && (!c.casualty || c.casualty.stabilizedAt != null)) {
        waiting.delete(c.id);
        lastAid = world.tick;
      }
      if (task?.job !== 'rescue') continue;
      assert.ok(roster.has(task.patient));
      assert.ok(!assigned.has(task.patient),'Two responders reserved the same patient');
      assigned.add(task.patient);
      if (task.carrying) assert.equal(world.colonists.find(p => p.id===task.patient).pos,c.pos);
    }
    peak = Math.max(peak, assigned.size);
    while (world.offers.length) assert.ok(C.pick(world, world.offers[0].cards[0]));
  }
  const alive = C.living(world).length;
  assert.equal(alive,sealed ? 99 : 100);
  if (sealed) {
    assert.equal(peak,0);
    assert.deepEqual(world.colonists[0].death.causes,['untreated']);
  } else {
    assert.equal(peak,8);
    assert.equal(waiting.size,0);
    assert.ok(lastAid<42);
    assert.ok(world.colonists.every(c=>!c.casualty));
  }
  assert.equal(doses-world.stock.meds,sealed ? 0 : roster.size);
  elapsed.sort((a,b)=>a-b);
  console.log(JSON.stringify({ sealed, patients:roster.size, peak, alive, lastAid,
    p95Ms:+elapsed[Math.ceil(elapsed.length*.95)-1].toFixed(2), maxMs:+elapsed.at(-1).toFixed(2) }));
}
run(false);
run(true);
