const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');

// Make a settled frontier with housing, a food reserve and a new district to
// build. Use normal admissions so residents have independent skills and IDs.
function district(neighbour = false, wards = 0) {
  const world = Sim.create(711, undefined, { colonyCount: neighbour ? 2 : 1 });
  const C = Sim.forMap(world.mapVersion), camp = C.campPosition(world);
  const at = (x, y) => camp + C.W * y + x;
  for (let y = -14; y <= 14; y++) for (let x = -16; x <= 16; x++) {
    world.tiles[at(x, y)] = { type: 'grass', variant: 0 };
  }
  for (let i = 0; i < 50; i++) world.tiles[at(i % 25 - 12, 9 + Math.floor(i / 25) * 2)].type = 'hut';
  world.animals = [];
  world.stock.food = 2400;
  world.stock.wood = 1000;
  world.incidents.next = world.threats.next = 100000;
  const s = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(world))));
  const teacher = s.colonists[0];
  teacher.skills.build.level = 2;
  const guest = s.valley.groups[0];
  if (neighbour) {
    s.multiplayer = s.visionEnabled = true;
    guest.autoColony = guest.endlessBot = false;
    guest.stock.food = 2400;
    guest.incidents.next = guest.threats.next = 100000;
  }
  while (s.colonists.length < 100 - wards - (guest?.members.length ?? 0)) {
    delete teacher.nextWelcome;
    assert.ok(C.colonyCommand(s, -1, { kind:'apprentice', person:teacher.id }));
  }
  for (const [i, person] of s.colonists.entries()) {
    person.pos = person.from = at(i % 20 - 10, Math.floor(i / 20) - 2);
    if (i % 3 === 0) C.setWorkPriority(s, person.id, 'farm', 1);
  }
  for (let i=0;i<wards;i++) {
    const mentor=s.colonists[i];
    mentor.skills.build.level=3;
    delete mentor.nextWelcome;
    assert.ok(C.colonyCommand(s,-1,{kind:'foster',person:mentor.id}));
    s.children.at(-1).raised=C.childhoodDays-1-i%6;
  }
  const sites = [];
  for (let y = -11; y <= 7; y++) for (let x = -12; x < 12; x++) {
    if (y >= -3 && y <= 3) continue;
    sites.push(at(x, y));
  }
  assert.ok(C.queuePlacement(s, sites.slice(0, 120), 'field'));
  assert.ok(C.queuePlacement(s, sites.slice(120), 'floor'));
  s.pause = false;
  return s;
}

const firstWinter = Sim.WINTER_DAYS * Sim.DAY;
function measure(ticks = firstWinter) {
  let s = district();
  const C = Sim.forMap(s.mapVersion), meta = C.emptyMeta();
  const elapsed = [], workers = new Set(), moved = new Set();
  let bytes, reloadMs;
  for (let i = 0; i < ticks; i++) {
    if (i === Math.floor(ticks / 2)) {
      const start = performance.now();
      const json = JSON.stringify(Sim.packState(s));
      bytes = Buffer.byteLength(json);
      s = Sim.unpackState(JSON.parse(json));
      C.expandSave(s);
      reloadMs = performance.now() - start;
    }
    const start = performance.now();
    assert.ok(C.advance(s, meta));
    elapsed.push(performance.now() - start);
    for (const activity of C.workActivity(s)) workers.add(activity.actor);
    for (const person of C.living(s)) {
      if (person.from !== person.pos) moved.add(person.id);
      assert.ok(s.tiles[person.pos] && Number.isFinite(person.energy) && Number.isFinite(person.hp));
    }
    while (s.offers.length) assert.ok(C.pick(s, s.offers[0].cards[0]));
    C.takeEffects(s);
  }
  const residents = C.living(s);
  assert.equal(new Set(residents.map(person => person.id)).size, 100, 'residents still in camp at tick ' + s.tick);
  assert.equal(s.tick, ticks);
  elapsed.sort((a,b) => a - b);
  const ms = n => Number(n.toFixed(2));
  return { ticks, population: residents.length, workers: workers.size, moved: moved.size,
    food: s.stock.food, veryHungry: residents.filter(person => person.hunger >= 48).length,
    fields: C.buildings(s, 'field'), floors: s.tiles.filter(tile => tile.floor).length,
    meanMs: ms(elapsed.reduce((a,b) => a + b) / ticks), p95Ms: ms(elapsed[Math.ceil(ticks * .95)-1]),
    maxMs: ms(elapsed.at(-1)), reloadMs: ms(reloadMs), bytes };
}
module.exports = { district, measure };
if (require.main === module) console.log(measure(Number(process.argv[2] ?? firstWinter)));
