'use strict';
const { workerData, parentPort } = require('node:worker_threads');
const Sim = require('../Colony/Web/sim.js');
const { execute } = require('./commands.cjs');
const { project } = require('./projection.cjs');
const { campaign } = require('./campaign.cjs');
const C = Sim.forMap(3);

function newWorld(seed, meta, seats) {
  // Occupied sites share the engine's camp placement and starting supplies.
  const world = C.create(seed, meta, {
    scenario: 'pioneers', eraProgression: true,
    colonySlots: seats.slice(1).map(slot => slot ? 'bot' : 'open')
  });
  world.multiplayer = true;
  world.visionEnabled = true;
  world.pause = false;
  if (C.colonies(world).length !== seats.filter(Boolean).length) throw new Error('Insufficient starting sites');
  for (const seat of C.colonies(world)) {
    const slot = seats[C.colonyId(seat) + 1];
    seat.name = slot.name;
    seat.color = slot.color;
    seat.autoColony = seat.endlessBot = slot.bot;
    seat.eraProgression = true;
    seat.nextStockpileId ??= 1;
    seat.nextFieldZoneId ??= 1;
    if (seat.world) {
      seat.reputation = 0;
      seat.log.push({ tick: 0, text: 'Трое путников основали лагерь.', kind: 'story' });
    }
  }
  return world;
}

const { seats, seed, state, saveInterval } = workerData;
const saved = state && JSON.parse(state);
const meta = saved?.meta ?? C.emptyMeta();
const world = saved ? Sim.unpackState(saved.world) : newWorld(seed, meta, seats);
const match = campaign(world, seats, saved?.campaign);
const camps = [world, ...world.valley.groups];
const camp = index => camps.find(g => C.colonyId(g) === index - 1);
const terrain = seats.map((_, i) => new Map(saved?.terrain[i]));
const viewers = new Map();
const send = data => parentPort.postMessage(data);
let timer, dueAt, remaining;
function snapshot(idle = false, revision) {
  send({ type: 'save', idle, revision, state: JSON.stringify({
    meta, campaign: match.save(), world: Sim.packState(world), terrain: terrain.map(t => [...t])
  }) });
}
function publish(index) {
  const { previous, frame } = project(world, camp(index), terrain[index], viewers.get(index));
  if (previous.campaign !== match.status) frame.campaign = previous.campaign = match.status;
  viewers.set(index, previous);
  if (frame.campaign || frame.first || frame.residents || frame.tiles.length || frame.effects.length || frame.removed.length || Object.keys(frame.changed).length) {
    send({ ...frame, index });
  }
}
function broadcast() {
  for (const index of viewers.keys()) publish(index);
}
function schedule(started = performance.now()) {
  clearTimeout(timer);
  dueAt = undefined;
  if (!viewers.size || world.pause || match.status.result) return;
  dueAt = started + (remaining ?? C.tickDuration(world)) / world.speed;
  remaining = undefined;
  timer = setTimeout(() => {
    const started = performance.now();
    C.advance(world, meta);
    match.update();
    if (match.status.result) snapshot();
    for (const seat of camps) if (!viewers.has(C.colonyId(seat) + 1)) C.takeEffects(seat);
    broadcast();
    schedule(started);
  }, Math.max(10, dueAt - performance.now()));
}
const checkpoint = setInterval(() => { if (viewers.size && !match.status.result) snapshot(); }, saveInterval);
parentPort.on('message', msg => {
  const { index } = msg;
  switch (msg.type) {
    case 'subscribe': {
      const running = !!viewers.size;
      viewers.set(index, null);
      publish(index);
      if (!running) schedule();
      break;
    }
    case 'unsubscribe':
      viewers.delete(index);
      match.disconnect(index);
      if (!viewers.size) { clearTimeout(timer); snapshot(true, msg.revision); }
      else broadcast();
      break;
    case 'command': {
      if (!viewers.has(index)) return;
      let result = false;
      // The room creator owns slot zero even during reconnects and device transfers.
      const controller = index === 0;
      const { pause, speed } = world;
      const before = match.status.result;
      try {
        if (msg.method === 'extend') result = match.extend(controller);
        else if (msg.method === 'finishVote') result = match.vote(index, msg.args?.[0]);
        else if (!before) result = execute(world, camp(index), msg.method, msg.args, controller);
      } catch (error) { console.error('Rejected command', error.message); }
      if (result) {
        match.update();
        const clockChanged = pause !== world.pause || speed !== world.speed;
        if (clockChanged || before !== match.status.result) {
          // A clock command must not restart a partly elapsed tick for every player.
          if (dueAt !== undefined) remaining = Math.max(0, dueAt - performance.now()) * speed;
          schedule();
        }
        if (before !== match.status.result) snapshot();
        broadcast();
      }
      send({ type: 'ack', index, seq: msg.seq, ok: !!result, count: Number.isInteger(result) ? result : undefined });
      break;
    }
    case 'shutdown':
      clearTimeout(timer);
      clearInterval(checkpoint);
      if (!msg.saved) snapshot();
      parentPort.close();
      break;
  }
});
if (!saved) snapshot();
send({ type: 'started' });
