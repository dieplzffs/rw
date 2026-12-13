const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');

const [mode = 'valley', start = '1', count = '12', plan = 'prepared', kit = 'balanced', support = 'solo',
  horizon = 'thaw'] = process.argv.slice(2);
const firstSeed = Number(start), sampleSize = Number(count);
assert.ok(Object.hasOwn(Sim.modes, mode), 'Unknown winter profile');
assert.ok(['prepared', 'late', 'unprepared'].includes(plan), 'Choose prepared, late or unprepared');
assert.ok(Object.hasOwn(Sim.pioneerKits, kit), 'Unknown pioneer kit');
assert.ok(['solo', 'ferry', 'recovery', 'both'].includes(support), 'Choose solo, ferry, recovery or both');
assert.ok(['thaw', 'settlement', 'station'].includes(horizon), 'Choose thaw, settlement or station');
assert.ok(horizon === 'thaw' || plan !== 'unprepared', 'The second winter needs a building plan');
assert.ok(Number.isInteger(firstSeed) && firstSeed >= 0 && firstSeed <= 0xffffffff, 'Invalid first seed');
assert.ok(Number.isInteger(sampleSize) && sampleSize > 0 && firstSeed + sampleSize <= 0x100000000, 'Invalid seed count');
const trade = ['ferry', 'both'].includes(support), recover = ['recovery', 'both'].includes(support);

function prepareCamp(engine, state) {
  const camp = engine.campPosition(state), cell = (x, y) => camp + x + y * engine.W;
  const walls = [];
  for (let y = -4; y <= -1; y++) for (let x = -1; x <= 3; x++) {
    if ((y === -4 || y === -1 || x === -1 || x === 3) && !(x === 0 && y === -1)) walls.push(cell(x, y));
  }
  assert.equal(engine.queuePlacement(state, walls, 'wall'), walls.length);
  assert.ok(engine.setOrder(state, cell(0, -1), 'door'));
  for (const x of [0, 1, 2]) assert.ok(engine.setOrder(state, cell(x, -3), 'sleepSpot'));
  const fields = [cell(-1, 1), cell(0, 1), cell(-1, 2), cell(0, 2)];
  if (state.mode === 'severe') fields.push(cell(-2, 1), cell(-2, 2));
  assert.equal(engine.queuePlacement(state, fields, 'field'), fields.length);
  assert.equal(engine.queuePlacement(state, [1, 2, 3].map(x => cell(x, 1)), 'stockpile'), 3);
}

function chooseIncident(engine, state) {
  const accept = state.event === 'cache' && engine.foodOutlook(state).foodDays < 2 ||
    state.event === 'merchant' && state.stock.meds < 2 && state.stock.wood >= 16 ||
    state.event === 'ferry' && trade && state.stock.wood >= engine.ferryStatus(state).wood + 4;
  assert.ok((accept && engine.chooseEvent(state, 0)) || engine.chooseEvent(state, 1), state.event);
}

function offerTrade(engine, state) {
  const terms = engine.ferryStatus(state);
  if (!terms || terms.reason) return;
  if (!terms.joined) {
    if (state.stock.wood >= terms.wood + 4) engine.sendFerryParcel(state, 'join');
    return;
  }
  const foodDays = engine.foodOutlook(state).foodDays;
  if ((terms.credit && state.stock.meds < 2 || horizon === 'station' && state.stock.meds < 4) && (terms.credit || state.stock.wood >= terms.wood + 6)) {
    engine.sendFerryParcel(state, 'medicine');
  }
  else if (foodDays < 1 && (terms.credit || state.stock.wood >= terms.wood + 4)) engine.sendFerryParcel(state, 'food');
}

function recoverFood(engine, state) {
  const outlook = engine.foodOutlook(state);
  if (outlook.foodDays < 1) {
    const sources = engine.foodRecovery(state);
    if (sources.canHaul && sources.loose) engine.prioritizePile(state, sources.loose.pos, sources.loose.key);
    if (sources.canForage && sources.berry !== undefined) engine.setOrder(state, sources.berry, 'forage');
    if (outlook.foodDays < .75 && !sources.loose && sources.berry === undefined && engine.campReadiness(state).harvest?.remaining < engine.DAY) {
      engine.setRations(state, 'light');
    }
  } else if (outlook.foodDays >= 1.5 && state.rations === 'light') engine.setRations(state, 'full');
}

function preparePantry(engine, state) {
  const camp = engine.campPosition(state), cell = (x, y) => camp + x + y * engine.W;
  for (const [left, top] of [[-4, -4], [-4, -3], [3, -4], [3, -3]]) {
    const walls = [], pantry = [], door = cell(left + 1, top + 3);
    for (let y = top; y < top + 4; y++) for (let x = left; x < left + 4; x++) {
      const pos = cell(x, y), tile = state.tiles[pos];
      if (x > left && x < left + 3 && y > top && y < top + 3) pantry.push(pos);
      else if (pos !== door && tile.type !== 'wall' && engine.blueprint(tile) !== 'wall') walls.push(pos);
    }
    if (engine.placementCells(state, walls, 'wall').length !== walls.length ||
        !engine.placementCells(state, [door], 'door').length ||
        engine.placementCells(state, pantry, 'stockpile').length !== pantry.length) continue;
    assert.equal(engine.queuePlacement(state, walls, 'wall'), walls.length);
    assert.ok(engine.setOrder(state, door, 'door'));
    assert.equal(engine.queuePlacement(state, pantry, 'stockpile'), pantry.length);
    assert.ok(engine.setStockpileRules(state, pantry[0], [horizon === 'station' ? 'all' : 'food'], true));
    engine.queuePlacement(state, [1, 2, 3].map(x => cell(x, 2)), 'field');
    return true;
  }
  return false;
}

function maintainStation(engine, state) {
  if (state.tick % 8 !== 0 || state.roadStation?.completedAt !== undefined || state.ferry?.joinedAt === undefined) return;
  const status = engine.stationStatus(state);
  if (status.setup) return;
  if (!status.warehouse) {
    const warehouse = engine.stationWarehouses(state)[0];
    if (warehouse) {
      engine.setStockpileRules(state, warehouse.pos, ['all'], true);
      engine.assignStation(state, warehouse.id);
    }
    return;
  }
  if (status.open && !status.handling) engine.answerStation(state, true);
}

function simulate(seed) {
  const meta = Sim.emptyMeta();
  meta.unlocked.push('severe');
  const state = Sim.create(seed, meta, { scenario: 'pioneers', mode, kit });
  const engine = Sim.forMap(state.mapVersion);
  if (plan === 'prepared') prepareCamp(engine, state);
  state.pause = false;
  const incidents = [], warnings = [], reports = [], daily = [];
  let campReady, firstFrost, previousIncident, previousThreat, previousReport, pantryQueued = false, deliveries = 0, riskTicks = 0;
  let day = engine.day(state);
  const lastDay = horizon === 'thaw' ? engine.WINTER_DAYS : engine.WINTER_DAYS * 3;
  while (engine.day(state) <= lastDay && !state.result) {
    if (state.event) chooseIncident(engine, state);
    if (plan === 'late' && state.tick === engine.DAY * 3) prepareCamp(engine, state);
    if (horizon !== 'thaw') {
      if (!pantryQueued && campReady !== undefined && state.tick % engine.DAY === 0 && state.stock.wood >= 18) {
        pantryQueued = preparePantry(engine, state);
      }
      if (!state.homestead && day > engine.WINTER_DAYS && engine.startSettlement(state)) state.focus = 'farm';
    }
    if (recover && state.tick % (engine.DAY / 4) === 0) recoverFood(engine, state);
    if (trade || horizon === 'station') offerTrade(engine, state);
    if (horizon === 'station') maintainStation(engine, state);
    const parcel = state.ferry?.shipment;
    assert.ok(engine.advance(state, meta));
    if (parcel && !state.ferry.shipment) deliveries++;
    if (campReady === undefined && engine.landingPlan(state).done === 3) campReady = state.tick;
    if (firstFrost === undefined && state.weather === 'cold') firstFrost = state.tick;
    const threat = engine.threatStatus(state);
    if (threat?.phase === 'warning' && previousThreat !== threat.kind) {
      warnings.push({ tick: state.tick, kind: threat.kind, count: threat.count, weather: state.weather,
        recentIncident: incidents.at(-1)?.tick });
    }
    previousThreat = threat?.kind;
    const report = state.threats.report;
    if (report && previousReport !== report.tick) {
      previousReport = report.tick;
      reports.push({ tick: report.tick, name: report.name, stolen: report.stolen, wounds: report.people.length });
    }
    if (state.incidents.last && previousIncident !== state.incidents.last) {
      incidents.push({ tick: state.tick, kind: state.incidents.last, threat: threat?.phase });
    }
    previousIncident = state.incidents.last;
    if (engine.healthAlerts(state).length) riskTicks++;
    const today = engine.day(state);
    if (day !== today || state.result) {
      daily.push({ day: today, reserves: engine.foodOutlook(state).foodReserve,
        hunger: Math.max(...state.colonists.map(c => c.hunger)), beds: engine.landingPlan(state).readyBeds });
      day = today;
    }
  }
  return { seed, code: engine.codeFor(seed, state.mapVersion), mode, plan, kit, support, horizon,
    campReady, firstFrost, pantryQueued, settledAt: state.homestead?.completedAt,
    ...(horizon === 'station' ? { station: { receipts: state.roadStation?.receipts, missed: state.roadStation?.missed,
      winterDelivery: state.roadStation?.winterDelivery, completedAt: state.roadStation?.completedAt } } : {}),
    incidents, warnings, reports, daily, riskTicks, deliveries,
    day: engine.day(state), survivors: engine.living(state).length, deaths: state.colonists.filter(c => c.dead).map(c => c.death),
    food: engine.foodOutlook(state).foodReserve, stock: { wood: state.stock.wood, meds: state.stock.meds } };
}

for (let seed = firstSeed; seed < firstSeed + sampleSize; seed++) {
  try { process.stdout.write(JSON.stringify(simulate(seed)) + '\n'); }
  catch (error) { throw new Error(`Seed ${seed}, ${mode}, ${plan}`, { cause: error }); }
}
