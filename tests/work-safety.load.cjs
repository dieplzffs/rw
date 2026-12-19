'use strict';
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');
const { district } = require('./population.cjs');

// Place a newly discovered den beside the busy district. Isolate civilian
// pathfinding from combat so a change of jobs cannot hide an unsafe route.
function run() {
  let world = district();
  const C = Sim.forMap(world.mapVersion), meta = C.emptyMeta();
  const den = C.campPosition(world) + 14;
  world.outposts = { watchDen: { pos:den } };
  world.visionEnabled = true;
  const radius = C.mapSites(world).find(site=>site.id==='watchDen').unsafeRadius;
  const inside = pos => C.distance(pos,den)<=radius;
  const exposed = new Set(world.colonists.filter(c=>inside(c.pos)).map(c=>c.id));
  const paused = C.constructionQueue(world,true).filter(site=>site.den==='watchDen');
  assert.ok(exposed.size>=10 && paused.length>=10);
  const leaving = new Set(), safe = new Set(), elapsed = [];
  let lastExit = 0;
  for (let tick=1;tick<=48;tick++) {
    if (tick===3) {
      const returning = world.colonists.filter(c=>c.task?.wildlife===den).map(c=>c.id);
      assert.ok(returning.length>0);
      world = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(world))));
      C.expandSave(world);
      world.pause = false;
      assert.deepEqual(world.colonists.filter(c=>c.task?.wildlife===den).map(c=>c.id),returning);
    }
    if (tick===25) {
      assert.equal(safe.size,exposed.size);
      assert.equal(leaving.size,exposed.size);
      assert.ok(paused.every(site=>world.tiles[site.pos].order===site.type));
      world.outposts.watchDen.cleared = true;
      assert.ok(C.constructionQueue(world,true).every(site=>!site.den));
    }
    const start = performance.now();
    assert.ok(C.advance(world,meta));
    elapsed.push(performance.now()-start);
    while (world.offers.length) assert.ok(C.pick(world, world.offers[0].cards[0]));
    C.takeEffects(world);
    if (tick>24) continue;
    for (const c of C.living(world)) {
      if (c.task?.wildlife===den) leaving.add(c.id);
      if (inside(c.pos)) {
        assert.ok(exposed.has(c.id) && !safe.has(c.id),'Unexpected entry at tick '+tick+' by '+c.id);
      } else if (exposed.has(c.id) && !safe.has(c.id)) {
        safe.add(c.id);
        lastExit = tick;
      }
    }
  }
  const resumed = paused.filter(site=>world.tiles[site.pos].order!==site.type || world.tiles[site.pos].buildWork>0).length;
  assert.ok(resumed>0);
  assert.equal(C.living(world).length,100);
  elapsed.sort((a,b)=>a-b);
  return {population:100,exposed:exposed.size,returned:safe.size,lastExit,paused:paused.length,resumed,
    p95Ms:+elapsed[Math.ceil(elapsed.length*.95)-1].toFixed(2),maxMs:+elapsed.at(-1).toFixed(2)};
}

if (require.main===module) console.log(run());
module.exports = {run};
