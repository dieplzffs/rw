'use strict';
const assert = require('node:assert/strict');
const {writeFileSync} = require('node:fs');
const Sim = require('../Colony/Web/sim.js');
const {district} = require('./population.cjs');

// The mobile browser and the optional device fixture start with the same
// district. Never read a player's browser data or their native save.
function benchmarkSave() {
  const state = district();
  state.pause = true;
  const snapshot = JSON.stringify({state:Sim.packState(state),meta:Sim.emptyMeta()});
  const restored = Sim.unpackState(JSON.parse(snapshot).state);
  assert.equal(restored.colonists.length,100);
  assert.equal(restored.pause,true);
  assert.ok(Buffer.byteLength(snapshot) < 16 * 1024 * 1024);
  return snapshot;
}

// Keep late-game technology, AI, logistics and geometry as played. Generate
// once when packaging the optional test build, never on the phone itself.
function citySave() {
  const C=Sim.forMap(3), meta=Sim.emptyMeta();
  const world=C.create(42,meta,{mapVersion:3,scenario:'pioneers',colonyCount:3,eraProgression:true});
  assert.ok(C.setAutoColony(world,true));
  world.visionEnabled=true;
  world.pause=false;
  // Population growth changes with dispatch and migration. Preserve the minimum
  // load without injecting settlers or assuming it always arrives on day 210.
  for (let i=0;i<300*C.DAY;i++) {
    assert.ok(C.advance(world,meta));
    C.takeEffects(world);
    if (world.tick%(42*C.DAY)===0) console.log('City simulation, days',world.tick/C.DAY);
    if (world.tick>=210*C.DAY && world.tick%C.DAY===0) {
      const seats=C.colonies(world);
      if (seats.every(s=>C.living(s).length && C.eraIndex(s)===9) &&
          seats.reduce((sum,s)=>sum+C.living(s).length,0)>=100 &&
          C.buildings(world,'generator') && C.buildings(world,'battery')) break;
    }
  }
  world.pause=true;
  const snapshot=JSON.stringify({state:Sim.packState(world),meta});
  const restored=Sim.unpackState(JSON.parse(snapshot).state);
  C.expandSave(restored);
  const camps=C.colonies(restored);
  assert.equal(camps.length,3);
  assert.ok(camps.every(c=>C.living(c).length>0 && C.eraIndex(c)===9));
  assert.ok(C.buildings(restored,'generator') && C.buildings(restored,'battery'));
  const residents=camps.map(c=>C.living(c).length);
  assert.ok(residents.reduce((a,b)=>a+b)>=100);
  assert.ok(Buffer.byteLength(snapshot)<16*1024*1024);
  console.log('Verified city save, days',world.tick/C.DAY,residents,Buffer.byteLength(snapshot),'bytes');
  return snapshot;
}

module.exports = {benchmarkSave};
if (require.main === module) {
  assert.ok(process.argv[2], 'Specify a new output file for the mobile benchmark');
  writeFileSync(process.argv[2], process.argv[3]==='--city'?citySave():benchmarkSave(), {flag:'wx'});
}
