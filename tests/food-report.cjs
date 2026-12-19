'use strict';
// Consume one JSON Lines file from tests/development.cjs per run. Keep
// denominators when a camp closes or a world ends before the target day.
const fs = require('node:fs');
const assert = require('node:assert/strict');

function summarizeFood(source) {
  const rows = source.trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
  assert.ok(rows.length,'No camp reports');
  const mode = rows[0].mode;
  const seen = new Set(), delivery = {}, closures = [];
  let observed = 0;
  for (const row of rows) {
    const key = row.seed+'/'+row.camp;
    assert.equal(row.mode,mode,'Keep difficulty modes in separate reports');
    assert.ok(!seen.has(key),'Duplicate camp '+key);
    seen.add(key);
    if (row.closure) closures.push({seed:row.seed,camp:row.camp,...row.closure});
    const {nutrition:n} = row;
    if (!n.delivery) continue;
    const cases = Object.entries(n.delivery);
    assert.equal(cases.reduce((v,[,count])=>v+count,0),n.shortWithLoose,'Missing delivery status for '+key);
    for (const [status,count] of cases) delivery[status]=(delivery[status]??0)+count;
    observed++;
  }
  const sum = fn => rows.reduce((total,row)=>total+fn(row),0);
  const hungryTicks=sum(row=>row.nutrition.hungryTicks);
  const personTicks=sum(row=>row.nutrition.personTicks);
  return {
    mode, seeds:[...new Set(rows.map(row=>row.seed))], camps:rows.length,
    inhabited:sum(row=>Number(row.alive>0)), adults:sum(row=>row.alive),
    dawns:sum(row=>row.housing.samples), short:sum(row=>row.nutrition.shortDawns),
    empty:sum(row=>row.nutrition.emptyDawns), loose:sum(row=>row.nutrition.shortWithLoose),
    covered:sum(row=>row.nutrition.shortCoveredByLoose), hungryTicks, personTicks,
    hungryPer10000:personTicks?Number((hungryTicks*10000/personTicks).toFixed(2)):null,
    deaths:sum(row=>row.deaths.length),
    hungerDeaths:sum(row=>row.deaths.filter(d=>d.causes.includes('hunger')).length),
    delivery:observed===rows.length ? delivery : null, closures
  };
}

if (require.main===module) {
  const files=process.argv.slice(2);
  assert.ok(files.length,'Supply at least one JSON Lines file from tests/development.cjs');
  for(const file of files) console.log(JSON.stringify({file,...summarizeFood(fs.readFileSync(file,'utf8'))}));
}
module.exports={summarizeFood};
