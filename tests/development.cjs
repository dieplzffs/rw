// Run real colonies with the same resources, seasons, work and research rules as a new game.
const C = require('../Colony/Web/sim.js').forMap(3);
const assert = require('node:assert/strict');
const {responseStage, recorder} = require('./rescue-replay.cjs');

// Sample after each tick, including the final tick of field care (which removes
// casualty immediately). Keep diagnostic counters outside the simulated world.
function observeResponse(record, person, tick) {
  const { active, response, seat } = record;
  const status = C.casualtyStatus(seat, person);
  let incident = active.get(person.id);
  if (!incident) {
    if (!status || status.remaining === null) return;
    incident = { start:tick, waits:{}, changes:0 };
    active.set(person.id, incident);
    response.cases++;
  }
  if (!status || status.remaining === null) {
    active.delete(person.id);
    if (person.dead) return incident;
    const elapsed = tick - incident.start;
    response.stabilized++;
    response.totalTicks += elapsed;
    response.longest = Math.max(response.longest, elapsed);
    return;
  }
  if (status.standby && !incident.staged) {
    incident.staged = true;
    response.staged++;
  }
  const worker = seat.colonists.find(c => !c.dead && c.task?.job === 'rescue' && c.task.patient === person.id);
  if (worker && !status.standby) {
    if (incident.worker != null && incident.worker !== worker.id) {
      incident.changes++;
      response.changes++;
    }
    incident.worker = worker.id;
    incident.dispatched ??= tick;
  }
  const reason = responseStage(status);
  for (const waits of [incident.waits, response.waits]) waits[reason] = (waits[reason] ?? 0) + 1;
}

const [duration = '28', count = '3', ...maps] = process.argv.slice(2);
const days = Number(duration), camps = Number(count);
const seeds = maps.length ? maps.map(Number) : [711, 42, 2026];
const mode = process.env.AMBER_MODE ?? 'valley';
assert.ok(Object.hasOwn(C.modes,mode),'Unknown simulation mode: '+mode);
assert.ok(Number.isInteger(days) && days > 0 && Number.isInteger(camps) && camps > 0 && camps <= 6);
assert.ok(seeds.every(seed => Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff));
const recordRescue = process.env.AMBER_RESCUE_SNAPSHOTS === '1' ? recorder() : null;
for (const seed of seeds) {
  const meta = C.emptyMeta();
  if (C.modes[mode].unlock) meta.unlocked.push(C.modes[mode].unlock);
  const world = C.create(seed, meta, { mode, mapVersion:3, colonyCount:camps, eraProgression:true, scenario:'pioneers' });
  assert.equal(world.mode, mode);
  C.setAutoColony(world, true);
  world.visionEnabled = true;
  world.pause = false;
  const records = C.colonies(world).map(seat => ({ seat, stages:[], learners:new Set(), winter:new Set(),
    previous:C.living(seat), departures:new Set(), deaths:[], closure:null, arrivals:0,
    active:new Map(), response:{cases:0, stabilized:0, staged:0, changes:0, totalTicks:0, longest:0, waits:{}},
    wellbeing:{ lowMoodTicks:0, noLeisureTicks:0, breaks:0, privateDays:0, washDays:0, welcomed:0 },
    departed:0, nutrition:{ hungryDays:0, hungryTicks:0, personTicks:0, worst:0, emptyDawns:0,
      shortDawns:0, shortWithLoose:0, shortCoveredByLoose:0, delivery:{}, longestShortRun:0, longestShortage:null, lowest:null },
    shortage:null,
    grown:new Set(), inherited:new Set(), maxGeneration:1, hungrySinceDawn:false,
    births:[], couples:new Set(), thirdGeneration:null, firstHandover:null, graduates:[], familyTrades:[],
    housing:{ samples:0, shortageDays:0, worstShortage:0, freeSiteDays:0, accessDays:0, supplyDays:0 } }));
  assert.equal(records.length, camps);
  for (let i=0; i<days*C.DAY && !world.result; i++) {
    assert.ok(C.advance(world,meta), 'Simulation stopped at ' + world.tick);
    C.takeEffects(world);
    if (process.env.AMBER_PROGRESS && world.tick % (C.DAY*14) === 0) {
      const progress = records.map(({seat}) => C.living(seat).length + '/' + C.eraIndex(seat));
      console.error('seed',seed,'days',world.tick/C.DAY,'adults/era',...progress);
    }
    for (const record of records) {
      const { seat, stages, learners, winter, housing, nutrition, wellbeing, previous } = record;
      const crew = C.living(seat);
      record.previous = crew;
      const leaving = [];
      for (const trip of world.valley?.wanderers ?? []) {
        if (trip.leftAt !== world.tick || trip.origin !== C.colonyId(seat)) continue;
        record.departed++;
        record.departures.add(trip.person.id);
        leaving.push(trip.person.id);
      }
      for (const person of previous) if (person.dead) {
        const response = observeResponse(record, person, world.tick);
        record.deaths.push({ id:person.id, ...C.settlerDeath(seat,person), response });
      }
      if (previous.length && !crew.length) {
        // A union moves the same residents, including their histories, within one tick.
        const joined = C.colonies(world).find(other => other !== seat &&
          previous.some(p => !p.dead && other.colonists.includes(p)));
        record.closure = { tick:world.tick, day:C.day(world), reason:joined ? 'merged' :
          leaving.length ? 'departure' : previous.some(p=>p.dead) ? 'death' : 'removed',
          ...(joined && { into:C.colonyId(joined) }), children:seat.children?.length ?? 0 };
      }
      if (seat.disbanded || !crew.length) continue;
      assert.ok(C.population(seat) + (seat.expecting?.length ?? 0) <= 100, 'Population cap exceeded at tick ' + world.tick);
      if (world.tick % C.DAY === 0) {
        for (const child of seat.children ?? []) if (child.bornAt === world.tick) {
          record.births.push({day:C.day(world), id:child.id, generation:child.generation, parents:child.parents.map(p=>p.id)});
        }
        for (const p of crew) if (p.spouse != null && p.id < p.spouse) record.couples.add(p.id + ':' + p.spouse);
      }
      nutrition.personTicks += crew.length;
      for (const person of crew) {
        if (recordRescue && person.casualty && person.casualty.stabilizedAt === undefined && !record.active.has(person.id)) {
          recordRescue(world,meta,person.id);
        }
        if (person.casualty || record.active.has(person.id)) observeResponse(record, person, world.tick);
        if (person.arrivedAt === world.tick) record.arrivals++;
        if (person.welcomedAt === world.tick) wellbeing.welcomed++;
        if (person.mood <= 12) wellbeing.lowMoodTicks++;
        if (C.relaxation(person) < 15) wellbeing.noLeisureTicks++;
        if (person.composedUntil === world.tick + C.DAY) wellbeing.breaks++;
        if (person.hunger >= 48) {
          record.hungrySinceDawn = true;
          nutrition.hungryTicks++;
        }
        nutrition.worst = Math.max(nutrition.worst, person.hunger);
        // A later camp transfer must not count the same life event again.
        if (person.childhood?.graduated === world.tick) {
          record.grown.add(person.id);
          if (person.bornAt != null) record.graduates.push({
            day:C.day(world), id:person.id, generation:person.generation, interest:person.childhood.preference?.kind
          });
        }
        if (person.inherited?.tick === world.tick) {
          record.inherited.add(person.id);
          record.firstHandover ??= {day:C.day(world), from:person.inherited.from, to:person.id, job:person.inherited.job};
          if (person.parents?.some(p=>p.id===person.inherited.from))
            record.familyTrades.push({day:C.day(world), from:person.inherited.from, to:person.id, job:person.inherited.job});
        }
        if (person.generation >= 3 && person.childhood) record.thirdGeneration ??= {day:C.day(world), id:person.id,
          parents:person.parents?.map(p=>p.id), ancestors:person.ancestry?.map(p=>p.id)};
        record.maxGeneration = Math.max(record.maxGeneration, person.generation ?? 1);
      }
      if (world.tick % C.DAY === 0) {
        if (record.hungrySinceDawn) nutrition.hungryDays++;
        record.hungrySinceDawn = false;
        const {foodReserve,foodPerDay,foodDays,foodLoose}=C.foodOutlook(seat);
        if (!foodReserve) nutrition.emptyDawns++;
        if (foodDays!==null && foodDays<1) {
          // Loose ingredients are outside foodReserve. Prepared dishes are
          // already included, even on the ground. Do not count those twice.
          const covered=foodReserve+foodLoose>=foodPerDay;
          nutrition.shortDawns++;
          if (foodLoose) {
            nutrition.shortWithLoose++;
            const {shipment,loose,canHaul}=C.foodRecovery(seat);
            const status=shipment?.status ?? (!loose ? 'distant' : canHaul ? 'ready' : 'disabled');
            nutrition.delivery[status]=(nutrition.delivery[status] ?? 0)+1;
          }
          if (covered) nutrition.shortCoveredByLoose++;
          const run=record.shortage ??= {from:C.day(world),dawns:0,withLoose:0,covered:0};
          run.dawns++;
          run.to=C.day(world);
          if (foodLoose) run.withLoose++;
          if (covered) run.covered++;
          if (run.dawns>nutrition.longestShortRun) {
            nutrition.longestShortRun=run.dawns;
            nutrition.longestShortage=run;
          }
        } else record.shortage=null;
        if (foodDays!==null && (!nutrition.lowest || foodDays<nutrition.lowest.days)) {
          nutrition.lowest={day:C.day(world),days:foodDays,foodReserve,foodPerDay,foodLoose,weather:world.weather};
        }
        const facilities = C.sanitationReport(seat);
        if (facilities.private) wellbeing.privateDays++;
        if (facilities.washed) wellbeing.washDays++;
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
        const industry = seat.grid?.line ? C.industryStatus(seat) : null;
        const workshop = seat.grid && {line:seat.grid.line, batches:seat.grid.batches, charge:seat.grid.charge,
          station:industry?.station, nearby:industry?.nearby, reason:industry?.reason, supplyRun:industry?.supplyRun,
          iron:seat.stock.iron, ironOre:seat.stock.ironOre, copper:seat.stock.copper, copperOre:seat.stock.copperOre};
        console.error(JSON.stringify({ tick:world.tick, day:C.day(world), weather:world.weather, goal:seat.plan?.goal,
          workshop,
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
    if (days > 180 && world.tick === 180*C.DAY && process.env.AMBER_PROGRESS) {
      for (const record of records) console.error('checkpoint',JSON.stringify(summary(record)));
    }
  }
  function summary({ seat, stages, learners, winter, housing, nutrition, departed, grown, inherited, maxGeneration,
    departures, deaths, closure, arrivals, wellbeing, response, births, couples, thirdGeneration, firstHandover, graduates, familyTrades }) {
    const report = C.settlementReport(seat);
    const missing = Object.keys(C.technologies).map(topic => C.researchStatus(seat,topic))
      .filter(project => !project.completed && !project.missing.length).map(project => project.shortage[0]).filter(Boolean);
    return { seed, mode, camp:C.colonyId(seat), days:+(world.tick/C.DAY).toFixed(1), alive:C.living(seat).length,
      losses:deaths.map(death=>death.causes), deaths, response, closure, arrivals, distinctDepartures:departures.size, wellbeing,
      departed, nutrition, family:{ grown:grown.size, handovers:inherited.size, maxGeneration,
        couples:couples.size, births, graduates, familyTrades, thirdGeneration, firstHandover },
      learners:learners.size, survivedWinter:winter.size, children:seat.children?.length ?? 0,
      beds:report.beds, bedsQueued:report.bedsQueued, housing, foodDays:report.foodDays == null ? null : +report.foodDays.toFixed(1), wood:seat.stock.wood,
      projects:seat.research?.completed ?? [], active:seat.research?.active, missing:[...new Set(missing)], stages,
      facilities:['researchBench','smelter','stonecutter','generator','battery','powerStation'].filter(type=>C.buildings(seat,type))
    };
  }
  for (const record of records) {
    const {seat,closure}=record;
    console.log(JSON.stringify(summary(record)));
    if (process.env.AMBER_CHECK === '1' && (world.tick < days*C.DAY ||
        (!C.living(seat).length && closure?.reason !== 'merged') ||
        (C.colonyId(seat) === -1 && days >= 180 && C.eraIndex(seat) < 9))) process.exitCode = 1;
  }
}
