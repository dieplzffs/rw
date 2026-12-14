// Run real colonies with the same resources, seasons, work and research rules as a new game.
const C = require('../Colony/Web/sim.js').forMap(3);
const assert = require('node:assert/strict');

const [duration = '28', count = '3', ...maps] = process.argv.slice(2);
const days = Number(duration), camps = Number(count);
const seeds = maps.length ? maps.map(Number) : [711, 42, 2026];
assert.ok(Number.isInteger(days) && days > 0 && Number.isInteger(camps) && camps > 0);
assert.ok(seeds.every(seed => Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff));
for (const seed of seeds) {
  const meta = C.emptyMeta();
  const world = C.create(seed, meta, { mapVersion:3, colonyCount:camps, eraProgression:true, scenario:'pioneers' });
  C.setAutoColony(world, true);
  world.visionEnabled = true;
  world.pause = false;
  const records = C.colonies(world).map(seat => ({ seat, stages:[], learners:new Set(), winter:new Set(),
    housing:{ samples:0, shortageDays:0, worstShortage:0, freeSiteDays:0, accessDays:0, supplyDays:0 } }));
  assert.equal(records.length, camps);
  for (let i=0; i<days*C.DAY && !world.result; i++) {
    assert.ok(C.advance(world,meta), 'Simulation stopped at ' + world.tick);
    C.takeEffects(world);
    for (const { seat, stages, learners, winter, housing } of records) {
      const crew = C.living(seat);
      if (seat.disbanded || !crew.length) continue;
      if (world.tick % C.DAY === 0) {
        const status = C.housingStatus(seat);
        const builds = C.constructionQueue(seat,true).filter(site =>
          C.walls.includes(site.type) || ['door','bed','sleepSpot','roof','mend','hut'].includes(site.type));
        housing.samples++;
        if (status.missing) housing.shortageDays++;
        housing.worstShortage = Math.max(housing.worstShortage, status.missing);
        if (status.space) housing.freeSiteDays++;
        if (status.inaccessible.length || builds.some(site => site.blocked === 'access')) housing.accessDays++;
        if (builds.some(site => ['haul','shortage','supply'].includes(site.blocked))) housing.supplyDays++;
      }
      if (process.env.AMBER_TRACE && world.tick % (C.DAY/2) === 1 && C.colonyId(seat) === Number(process.env.AMBER_CAMP ?? -1)) {
        const report = C.settlementReport(seat);
        console.error(JSON.stringify({ tick:world.tick, day:C.day(world), weather:world.weather, goal:seat.plan?.goal,
          food:seat.stock.food, loose:report.foodLoose, fields:report.fields, wood:seat.stock.wood,
          beds:report.beds, demand:report.bedDemand, queued:report.bedsQueued, coveredQueued:report.coveredQueued,
          housing:C.housingStatus(seat,report), blocked:C.constructionQueue(seat,true).filter(site=>site.blocked),
          active:seat.research?.active, threat:seat.threats.active?.kind,
          residents:crew.map(c => ({ id:c.id, job:c.job, task:c.task?.job, hp:Math.round(c.hp),
            hunger:Math.round(c.hunger), mood:Math.round(c.mood) })) }));
      }
      const era = C.eraIndex(seat);
      if (stages.at(-1)?.era !== era) stages.push({ era, day:C.day(world) });
      for (const c of crew) if (c.mentor !== undefined) learners.add(c.id);
      if (world.tick % (28*C.DAY) === C.WINTER_DAYS*C.DAY) {
        for (const c of crew) if (learners.has(c.id)) winter.add(c.id);
      }
    }
  }
  for (const { seat, stages, learners, winter, housing } of records) {
    const report = C.settlementReport(seat);
    const missing = Object.keys(C.technologies).map(topic => C.researchStatus(seat,topic))
      .filter(project => !project.completed && !project.missing.length).map(project => project.shortage[0]).filter(Boolean);
    console.log(JSON.stringify({ seed, camp:C.colonyId(seat), days:+(world.tick/C.DAY).toFixed(1), alive:C.living(seat).length,
      losses:seat.colonists.filter(c=>c.dead).map(c=>C.settlerDeath(seat,c)?.causes),
      learners:learners.size, survivedWinter:winter.size, children:seat.children?.length ?? 0,
      beds:report.beds, bedsQueued:report.bedsQueued, housing, foodDays:report.foodDays == null ? null : +report.foodDays.toFixed(1), wood:seat.stock.wood,
      projects:seat.research?.completed ?? [], active:seat.research?.active, missing:[...new Set(missing)], stages,
      facilities:['researchBench','smelter','stonecutter','generator','battery','powerStation'].filter(type=>C.buildings(seat,type))
    }));
  }
}
