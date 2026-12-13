const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');

const C = Sim.forMap(1);
const formations = {
  militia: [null, null, null],
  strikers: ['pike', 'pike', 'sling'],
  shieldLine: ['buckler', 'pike', 'sling'],
  mixed: ['buckler', 'pike', 'staff']
};
const builds = {
  buckler: ['coverLine', 'interpose'],
  pike: ['measuredThrust', 'pikeVolley'],
  sling: ['breakStride', 'pikeVolley'],
  staff: ['mendingLight']
};
const layouts = ['clearing', 'entrance', 'flank'];

function prepareRaid(seed, layout, gear, perks) {
  const meta = C.emptyMeta();
  const state = C.create(seed, meta, { scenario: 'pioneers' });
  const camp = C.campPosition(state), angle = seed % 4;
  const forward = [1, C.W, -1, -C.W][angle];
  const side = [C.W, -1, -C.W, 1][angle];
  const cell = (x, y) => camp + x * forward + y * side;
  state.tiles = state.tiles.map(() => ({ type: 'grass', variant: 0 }));
  if (layout === 'entrance') {
    for (let y = -5; y <= 5; y++) if (y) state.tiles[cell(2, y)].type = 'wall';
    state.tiles[cell(3, 0)].type = 'barricade';
  }
  state.tick = C.DAY * 7 + 4;
  state.weather = 'clear';
  state.threats.next = state.incidents.next = Number.MAX_SAFE_INTEGER;
  state.piles = [];
  state.stacks = [{ pos: cell(-2, 0), key: 'food', amount: 25 }];
  state.stock.food = 25;
  state.stock.meds = 0;
  const posts = [[-1, 0], [-1, -1], [-1, 1]];
  for (const [i, person] of state.colonists.entries()) {
    const pos = cell(...posts[i]);
    Object.assign(person, { pos, from: pos, work: Object.fromEntries(Object.keys(C.workTypes).map(job => [job, Number(job === 'combat')])),
      gear: gear[i] ?? undefined, perks: perks ? [...(builds[gear[i]] ?? [])] : [] });
  }
  const spawns = layout === 'flank' ? [[7, 0], [8, 1], [1, -7], [2, -8]] : [[7, 0], [8, 1], [8, -1], [9, 0]];
  state.animals = spawns.map(([x, y], i) => {
    const pos = cell(x, y);
    return { id: 1000 + i, kind: 'raider', pos, from: pos, origin: pos, threat: true, behavior: 'waiting' };
  });
  const raid = { kind: 'raid', name: 'Налётчики', phase: 'warning', until: state.tick + 9,
    count: state.animals.length, pos: state.animals[0].pos, stolen: 0 };
  state.threats.active = raid;
  assert.equal(C.orderGuard(state, camp), gear.length);
  state.pause = false;
  return { state, meta };
}

function runRaid(seed, layout, formation, trained = false) {
  const { state, meta } = prepareRaid(seed, layout, formations[formation], trained);
  const enemies = [...state.animals];
  const end = state.tick + 240;
  while (state.threats.active && state.tick < end) {
    assert.ok(C.advance(state, meta));
    C.takeEffects(state);
  }
  assert.ok(!state.threats.active, `${seed} ${layout} ${formation}`);
  const report = state.threats.report;
  const combat = report.combat ?? [];
  const sum = field => combat.reduce((total, person) => total + (person[field] ?? 0), 0);
  return {
    wound: Math.round(report.people.reduce((total, person) => total + person.damage, 0)),
    down: report.people.filter(person => person.downed).length,
    lost: state.colonists.filter(person => person.dead).length,
    stolen: report.stolen,
    defeated: enemies.filter(enemy => enemy.defeated).length,
    blocks: sum('blocks'), prevented: sum('prevented'), casts: sum('casts'), healed: Math.round(sum('healed')),
    combos: sum('combos'), openings: sum('openings'),
    dealt: state.colonists.map(person => combat.find(row => row.id === person.id)?.damage ?? 0)
  };
}

function compare(firstSeed, repeats) {
  for (const layout of layouts) for (const formation of Object.keys(formations)) {
    for (const perks of formation === 'militia' ? [false] : [false, true]) {
      const results = Array.from({ length: repeats }, (_, i) => runRaid(firstSeed + i, layout, formation, perks));
      const totals = {};
      for (const result of results) for (const [key, value] of Object.entries(result)) {
        if (key === 'dealt') totals.dealt = value.map((damage, i) => (totals.dealt?.[i] ?? 0) + damage);
        else totals[key] = (totals[key] ?? 0) + value;
      }
      process.stdout.write(JSON.stringify({ layout, formation, perks, raids: repeats, ...totals }) + '\n');
    }
  }
}

if (require.main === module) {
  const [firstSeed = 711, repeats = 4] = process.argv.slice(2).map(Number);
  assert.ok(Number.isInteger(firstSeed) && firstSeed >= 0 && firstSeed <= 0xffffffff, 'Invalid first seed');
  assert.ok(Number.isInteger(repeats) && repeats > 0 && firstSeed + repeats <= 0x100000000, 'Invalid repetition count');
  compare(firstSeed, repeats);
}
