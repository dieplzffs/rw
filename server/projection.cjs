'use strict';
const C = require('../Colony/Web/sim.js').forMap(3);
const { localId, methods } = require('./commands.cjs');

const shared = ['version', 'mapVersion', 'tick', 'weather', 'weatherShift', 'cropClock', 'speed', 'pause', 'mode',
  'scenario', 'kit', 'visionEnabled', 'unlocked', 'colonyCount', 'eraProgression'];
const hidden = new Set(['id', 'colonyId', 'members', 'colonists', 'pos', 'tiles', 'valley', 'animals', 'rng', 'perkRng',
  'reputation', 'stance', 'treaties', 'links', 'contacts', 'met', 'lastNews', 'colonySlots',
  'landmarkSites', 'valleyAreas', 'frontierSites', 'outposts', 'seed', 'fires', 'grime', 'roofs', 'roomAir']);

// Inspecting a visible visitor needs the same portrait, traits and vitals as
// offline. Omit their route, destination, history and work priorities.
function visitor(person, pos, visible) {
  const { id, name, appearance, hp, job, color, facing, lastMovedAt, gear, apparel, motion,
    trait, bio, mood, energy, hunger, sick, ailment, skills, perks, casualty, task } = person;
  return {
    id, name, appearance, pos, from: visible[person.from] ? person.from : pos, hp, job, color,
    facing, lastMovedAt, gear, apparel, motion, trait, bio, mood, energy, hunger, sick, ailment,
    skills, perks, casualty: casualty && { deadline:casualty.deadline, stabilizedAt:casualty.stabilizedAt,
      urgent:casualty.urgent, attacker:casualty.attacker }, bondage:person.bondage ? true : undefined,
    task: task && { job: task.job, kind: task.kind, project: task.project, carrying: !!task.carrying,
      returning: task.returning, path: task.path?.length ? [pos] : [] }
  };
}
function neighbours(world, seat, visible) {
  const groups = [];
  const raiders = new Map(world.animals.filter(a => a.settler !== undefined && C.onMapAnimal(a))
    .map(a => [a.settler, a.pos]));
  for (const other of C.colonies(world)) {
    if (other === seat) continue;
    const members = [];
    for (const person of C.living(other)) {
      const pos = raiders.get(person.id) ?? person.pos;
      if (visible[pos] && !(C.journeyOf(other, person) && C.away(other, person))) {
        members.push(visitor(person, pos, visible));
      }
    }
    const met = C.acquainted(seat, other);
    if (!met && !members.length) continue;
    const { stance, reputation, nextContact } = C.relation(seat, other);
    const { offer, reason } = C.factionTrade(seat, other);
    const ore = other.autoColony && C.researchStatus(seat,'stonecraft').completed ?
      Object.fromEntries(Object.keys(C.oreTrades).map(key => [key,C.factionTrade(seat,other,key).reason])) : undefined;
    const visit = other.visit && members.some(m => m.id === other.visit.envoy) ? {
      envoy: other.visit.envoy, buyer: localId(seat, other.visit.buyer),
      delivered: other.visit.delivered, blocked: other.visit.blocked
    } : undefined;
    const mission = other.mission && members.some(m => m.id === other.mission.envoy) ?
      { envoy: other.mission.envoy, returning: other.mission.returning } : undefined;
    groups.push({
      id: localId(seat, C.colonyId(other)), name: other.name, color: other.color,
      pos: met ? C.campPosition(other) : -1, met, members, links: {}, stance, reputation, nextContact,
      human: !other.autoColony, population: C.living(other).length,
      lastNews: other.lastNews ?? 'Основали лагерь.', visit, mission,
      networkTrade: { offer, reason, ore, visit, envoy: visit && members.find(m => m.id === visit.envoy) }
    });
  }
  const wanderers = (world.valley.wanderers ?? []).filter(w => visible[w.person.pos])
    .map(({ person, feral }) => ({ person: visitor(person, person.pos, visible), feral }));
  return { groups, wanderers, prisoners: (seat.valley.prisoners ?? []).map(p => ({ ...p, faction: localId(seat, p.faction) })) };
}

function localAnimal(seat, animal) {
  const copy = { ...animal };
  if (C.tameable(animal.kind)) copy.temperament=C.animalMind(seat.world ?? seat,animal).temperament;
  if (animal.trust) {
    const own = new Set(seat.colonists.map(c=>c.id));
    copy.trust = Object.fromEntries(Object.entries(animal.trust).filter(([id])=>own.has(Number(id))));
    if (!own.has(animal.bondedTo)) delete copy.bondedTo;
    if (!own.has(animal.call?.person)) delete copy.call;
  }
  if (animal.handler !== C.colonyId(seat)) delete copy.preferred;
  if (animal.order || C.domesticated(animal)) copy.handler = localId(seat, animal.handler ?? -1);
  if (animal.threat) copy.targetColony = localId(seat, animal.targetColony ?? -1);
  if (animal.faction !== undefined) copy.faction = localId(seat, animal.faction);
  return copy;
}

// Simulation objects mutate in place. Cache primitive values or serialized
// nested fields so mutations and deleted orders are both observable.
function diff(record, cache, changed, removed) {
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (value === undefined) continue;
    const stamp = (typeof value === 'object' || typeof value === 'string') ? JSON.stringify(value) : value;
    if (stamp === cache.get(key)) continue;
    cache.set(key, stamp);
    changed[key] = value;
  }
  for (const key of cache.keys()) if (record[key] === undefined) {
    removed.push(key);
    cache.delete(key);
  }
}

function residents(people, previous, frame) {
  // WebSocket preserves order. Reset the baseline if a settler arrives,
  // changes sides or leaves, so an index can never point at a different ID.
  const reset = !previous || previous.length !== people.length ||
    people.some((person, i) => previous[i].get('id') !== person.id);
  if (reset) {
    previous = people.map(() => new Map());
    frame.changed.colonists = people;
  }
  for (let i = 0; i < people.length; i++) {
    const changed = {}, removed = [];
    diff(people[i], previous[i], changed, removed);
    if (!reset && (removed.length || Object.keys(changed).length)) {
      (frame.residents ??= []).push(removed.length ? [i, changed, removed] : [i, changed]);
    }
  }
  return previous;
}

// A connection starts with a snapshot. Later frames carry changed fields and cells.
// Keep the last observed terrain in fog even after disconnecting and restoring a game.
function project(world, seat, memory, previous) {
  const { visible } = C.vision(seat);
  const fields = {}, changed = {}, removed = [], tiles = [];
  const first = !previous;
  previous ??= { fields: new Map() };
  for (const key of Object.keys(seat)) if (!hidden.has(key)) fields[key] = seat[key];
  for (const key of shared) fields[key] = world[key];
  fields.seed = 1;
  fields.camp = C.campPosition(seat);
  fields.networkActivity = C.workActivity(seat);
  if (seat.grid || seat.research?.completed?.includes('grid')) fields.networkPower = C.gridStatus(seat);
  if (seat.grid?.line) {
    // Unknown ground on a client can cut a valid route in two. Report the
    // owner's actual order, without sending the path search or hidden cells.
    const {line,interval,reach,reason,nearby,station,output,outlet,supplyRun} = C.industryStatus(seat);
    const known = pos => visible[pos] || memory.has(pos) ? pos : undefined;
    const summary = {line,interval,reach,reason,nearby,station:known(station),output:known(output),outlet:known(outlet)};
    if (supplyRun) {
      const {worker,status,key,amount,steps,source,spot}=supplyRun;
      summary.supplyRun={worker,status,key,amount,steps,source:known(source),spot:visible[spot]?spot:undefined};
    }
    fields.networkIndustry=summary;
  }
  fields.valley = neighbours(world, seat, visible);
  fields.animals = world.animals.filter(a => visible[a.pos] && C.onMapAnimal(a)).map(a => localAnimal(seat, a));
  fields.fires = (world.fires ?? []).filter(f => visible[f.pos]);
  fields.grime = {};
  fields.roofs = {};
  if (world.roomAir) fields.roomAir = Object.fromEntries(Object.entries(world.roomAir).filter(([pos]) => visible[pos]));
  for (const [pos, value] of Object.entries(world.grime ?? {})) {
    if (visible[pos]) fields.grime[pos] = { ...value, owner: localId(seat, value.owner) };
  }
  for (const [pos, value] of Object.entries(world.roofs ?? {})) {
    if (visible[pos] || C.ownerOf(seat, +pos) === C.colonyId(seat)) fields.roofs[pos] = value;
  }
  for (const name of ['landmarkSites', 'valleyAreas', 'frontierSites', 'outposts']) {
    const sites = world[name];
    if (sites) fields[name] = Object.fromEntries(Object.entries(sites).filter(([, site]) => C.exploredCell(seat, site.pos ?? site)));
  }
  for (let pos = 0; pos < visible.length; pos++) {
    if (!visible[pos]) continue;
    const cell = { ...world.tiles[pos] };
    const owner = C.ownerOf(seat, pos);
    if (owner !== null) cell.colony = localId(seat, owner);
    if (cell.colony === -1) delete cell.colony;
    const serialized = JSON.stringify(cell);
    if (memory.get(pos) === serialized) continue;
    memory.set(pos, serialized);
    if (!first) tiles.push([pos, cell]);
  }
  if (first) for (const [pos, value] of memory) tiles.push([pos, JSON.parse(value)]);
  diff(fields, previous.fields, changed, removed);
  const frame = { type: 'frame', tick: world.tick, first, changed, removed, tiles, effects: C.takeEffects(seat) };
  previous.people = residents(seat.colonists, previous.people, frame);
  if (first) frame.methods = methods;
  return { previous, frame };
}
module.exports = { project };
