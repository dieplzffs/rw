'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const G = require('../Colony/Web/generations.js');

// One timeline per simulated world. A child can be born in one camp and
// graduate elsewhere after a union. IDs are local to the world, not a file.
function familyReport(source) {
  const worlds = new Map();
  for (const line of source.trim().split(/\r?\n/).filter(Boolean)) {
    const row = JSON.parse(line);
    const key = row.mode + '/' + row.seed;
    if (!worlds.has(key)) worlds.set(key,new Map());
    const camps = worlds.get(key);
    assert.ok(!camps.has(row.camp),'Duplicate camp '+key+'/'+row.camp);
    assert.ok(Array.isArray(row.family?.graduates),'Run tests/development.cjs with family tracking');
    camps.set(row.camp,row);
  }
  assert.ok(worlds.size,'No camp reports');
  return [...worlds.values()].map(summarize);
}
function summarize(camps) {
  const rows = [...camps.values()];
  const {seed,mode,days} = rows[0];
  const births = new Map(), adults = new Map(), interests = {};
  const total = field => rows.reduce((v,r)=>v+r.family[field],0);
  const log = field => rows.flatMap(r=>r.family[field]).sort((a,b)=>a.day-b.day || (a.id ?? a.to)-(b.id ?? b.to));
  for (const b of log('births')) {
    assert.ok(!births.has(b.id),'Duplicate birth '+b.id);
    assert.equal(new Set(b.parents).size,2,'Birth must have two distinct parent IDs');
    assert.ok(!b.parents.includes(b.id),'Self-parent '+b.id);
    births.set(b.id,b);
  }
  // Calculate the longest adult line supported by actual births, separately
  // from generation numbers, which also include children taken into care.
  let longest = [];
  for (const graduate of log('graduates')) {
    const b = births.get(graduate.id);
    assert.ok(b && !adults.has(b.id),'Missing birth or repeated graduation '+graduate.id);
    assert.equal(graduate.generation,b.generation,'Generation changed after birth');
    assert.ok(graduate.day-b.day >= G.growingDays({bornAt:0}),'Early graduation '+b.id);
    const paths = b.parents.map(id=>{
      if (!births.has(id)) return [id];
      const parent = adults.get(id);
      assert.ok(parent && parent.day < b.day,'Parent had not grown up '+id);
      assert.ok(births.get(id).generation < b.generation,'Child must have a later generation than its parent');
      return parent.path;
    });
    const path = [...(paths[0].length >= paths[1].length ? paths[0] : paths[1]),b.id];
    if (path.length > longest.length) longest = path;
    adults.set(b.id,{day:graduate.day,path});
    const kind = graduate.interest ?? 'none';
    interests[kind] = (interests[kind] ?? 0)+1;
  }
  const trades = log('familyTrades');
  const familyTrades = new Set(trades.map(t=>t.to));
  assert.equal(trades.length,familyTrades.size,'Repeated handover to the same pupil');
  return {seed,mode,days,camps:rows.length,births:births.size,graduates:adults.size,interests,
    longestAdultLine:longest,maxGeneration:Math.max(...rows.map(r=>r.family.maxGeneration)),
    handovers:total('handovers'),familyTrades:trades.length,
    birthParentTrades:trades.filter(t=>births.get(t.to)?.parents.includes(t.from)).length};
}
if (require.main === module) {
  const files=process.argv.slice(2);
  assert.ok(files.length,'Supply JSON Lines files from tests/development.cjs');
  for(const file of files) for(const report of familyReport(fs.readFileSync(file,'utf8')))
    console.log(JSON.stringify({file,...report}));
}
module.exports = {familyReport};
