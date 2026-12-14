'use strict';
const assert = require('node:assert/strict');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { once } = require('node:events');
const { WebSocket, WebSocketServer } = require('ws');
const { district } = require('./population.cjs');
const { project } = require('../server/projection.cjs');
const Sim = require('../Colony/Web/sim.js');
const C = Sim.forMap(3);
const ms = n => Number(n.toFixed(2));
const stats = values => {
  const sorted = values.slice().sort((a,b) => a - b);
  return { mean: ms(values.reduce((a,b) => a + b, 0) / values.length),
    p95: ms(sorted[Math.ceil(sorted.length * .95) - 1]), max: ms(sorted.at(-1)) };
};

function runWorld(ticks) {
  const world = district(true), meta = C.emptyMeta(), seats = C.colonies(world);
  const clients = seats.map(() => ({ terrain: new Map() }));
  function frames() {
    return clients.map((client, i) => {
      const { frame, previous } = project(world, seats[i], client.terrain, client.previous);
      client.previous = previous;
      return JSON.stringify(frame);
    });
  }
  parentPort.postMessage({ frames: frames() });
  const steps = [], sync = [];
  parentPort.on('message', () => {
    const start = performance.now();
    assert.ok(C.advance(world, meta));
    for (const seat of seats) while (seat.offers.length) assert.ok(C.pick(seat, seat.offers[0].cards[0]));
    const stepped = performance.now();
    const packets = frames();
    steps.push(stepped - start);
    sync.push(performance.now() - stepped);
    if (world.tick < ticks) return parentPort.postMessage({ frames: packets });
    const residents = seats.map(s => C.living(s).length);
    assert.equal(residents.reduce((a,b) => a+b, 0), 100);
    parentPort.postMessage({ frames: packets, residents, simulationMs: stats(steps), networkPrepMs: stats(sync) });
    parentPort.close();
  });
}

async function measure(ticks, rooms) {
  const socketServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(socketServer, 'listening');
  const workers = [], clients = [];
  try {
    const games = [];
    for (let i = 0; i < rooms; i++) {
      const connections = [];
      for (let n = 0; n < 2; n++) {
        const ready = once(socketServer, 'connection');
        const client = new WebSocket('ws://127.0.0.1:' + socketServer.address().port);
        clients.push(client);
        const [[peer]] = await Promise.all([ready, once(client, 'open')]);
        connections.push({ peer, client, bytes: 0 });
      }
      const worker = new Worker(__filename, { workerData: { ticks } });
      workers.push(worker);
      games.push({ worker, connections, first: once(worker, 'message'), costs: [] });
    }
    const deliver = async (game, packet, tick) => {
      await Promise.all(game.connections.map(async (connection, i) => {
        const ready = once(connection.client, 'message');
        connection.peer.send(packet.frames[i]);
        const [raw] = await ready;
        const frame = JSON.parse(raw);
        assert.equal(frame.tick, tick);
        assert.equal(frame.first, !tick);
        if (!tick) connection.snapshot = raw.length;
        else connection.bytes += raw.length;
      }));
    };
    await Promise.all(games.map(async game => deliver(game, (await game.first)[0], 0)));
    for (let tick = 1; tick <= ticks; tick++) {
      await Promise.all(games.map(async game => {
        const start = performance.now();
        const ready = once(game.worker, 'message');
        game.worker.postMessage('step');
        const [packet] = await ready;
        await deliver(game, packet, tick);
        game.costs.push(performance.now() - start);
        if (tick === ticks) {
          const { frames, ...result } = packet;
          game.result = result;
        }
      }));
    }
    return games.map(({ connections, costs, result }, index) => ({
      room: index + 1, ticks, ...result, includingLoopbackMs: stats(costs),
      initialBytes: connections.map(c => c.snapshot),
      avgBytesPerTick: connections.map(c => Math.round(c.bytes / ticks))
    }));
  } finally {
    for (const client of clients) client.terminate();
    for (const peer of socketServer.clients) peer.terminate();
    socketServer.close();
    await Promise.all(workers.map(worker => worker.terminate()));
  }
}

if (!isMainThread) runWorld(workerData.ticks);
else if (require.main === module) {
  const ticks = Number(process.argv[2] ?? C.DAY * C.WINTER_DAYS), rooms = Number(process.argv[3] ?? 2);
  assert.ok(Number.isInteger(ticks) && ticks > 0 && Number.isInteger(rooms) && rooms > 0);
  measure(ticks, rooms).then(result => console.log(JSON.stringify(result, null, 2)));
}
