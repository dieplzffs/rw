'use strict';
// Reproduce a save boundary without changing the running world. Both branches
// run the real planners, including the other camps, and drain the same effects.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Sim = require('../Colony/Web/sim.js');
const copy = value => JSON.parse(JSON.stringify(value));

function load({state,meta}) {
  const world = Sim.unpackState(state);
  Sim.expandSave(world);
  world.pause = false;
  return {world,meta};
}
function fresh(seed, mapVersion=3, mode='valley') {
  const meta = Sim.emptyMeta(), C = Sim.forMap(mapVersion);
  if (C.modes[mode].unlock) meta.unlocked.push(C.modes[mode].unlock);
  const world = C.create(seed,meta,{mode,mapVersion,colonyCount:3,eraProgression:true,scenario:'pioneers'});
  C.setAutoColony(world,true);
  world.visionEnabled = true;
  world.pause = false;
  return {world,meta};
}
function advance({world,meta}) {
  assert.ok(Sim.advance(world,meta),'Stopped at tick '+world.tick);
  Sim.takeEffects(world);
}
function difference(a,b,path='') {
  if (a===b) return;
  if (a===null || b===null || typeof a!=='object' || typeof b!=='object' || Array.isArray(a)!==Array.isArray(b)) {
    const short = value => JSON.stringify(value)?.slice(0,120) ?? '(absent)';
    return path+' '+short(a)+' vs '+short(b);
  }
  for (const key of new Set([...Object.keys(a),...Object.keys(b)])) {
    const diff = difference(a[key],b[key],path+'/'+key);
    if (diff) return diff;
  }
}
function compare(left,right,tick,area) {
  // JSON saves omit undefined properties and put terrain attributes in a
  // different key order. Compare values, not insertion order.
  const a=JSON.stringify(left), b=JSON.stringify(right);
  if (a===b) return;
  const diff=difference(JSON.parse(a),JSON.parse(b),area);
  if (diff) throw new Error('Diverged at tick '+tick+' '+diff);
}
function checkContinuation(live, warmup, duration, terrainInterval=Sim.DAY) {
  assert.ok(Number.isInteger(terrainInterval) && terrainInterval>0);
  const a=live.world;
  for(let i=0;i<warmup;i++) advance(live);
  const start=a.tick;
  const saved=load(copy({state:Sim.packState(a),meta:live.meta})), b=saved.world;
  const actors=({world,meta})=>({meta,...world,tiles:undefined});
  for(let i=0;i<=duration;i++) {
    compare(actors(live),actors(saved),a.tick,'world');
    if (i===0 || i===duration || a.tick%terrainInterval===0) compare(a.tiles,b.tiles,a.tick,'terrain');
    if (i<duration) { advance(live); advance(saved); }
  }
  return {seed:a.seed,start,end:a.tick,mode:a.mode,camps:Sim.colonies(a).map(s=>({adults:Sim.living(s).length,rng:s.rng}))};
}
if (require.main===module) {
  const [source='42',before='96',after='144',terrain=Sim.DAY]=process.argv.slice(2);
  assert.ok([before,after].every(v=>Number.isSafeInteger(+v) && +v>=0));
  const live=/^\d+$/.test(source) ? fresh(+source) : load(JSON.parse(fs.readFileSync(source,'utf8')));
  console.log(JSON.stringify(checkContinuation(live,+before,+after,+terrain)));
}
module.exports={fresh,checkContinuation};
