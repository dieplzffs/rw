'use strict';
const { WebSocketServer, WebSocket } = require('ws');
const { randomBytes, randomInt } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { join } = require('node:path');
const { mkdirSync } = require('node:fs');
const { transfers, newToken } = require('./transfers.cjs');

const capacity = 6;
const colors = ['#eabc61', '#d48568', '#96b8ed', '#77c5ae', '#c699cc', '#aec87e'];
const clean = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
const send = (peer, data) => {
  if (peer?.readyState === WebSocket.OPEN) peer.send(JSON.stringify(data));
};
const fail = (peer, reason) => send(peer, { type: 'error', reason });
const human = name => ({ name, token: newToken(), ready: false });
const connected = room => room.slots.some(slot => slot?.peer);
const complete = room => room.slots.filter(Boolean).length > 1 &&
  room.slots.every(slot => !slot || slot.bot || (slot.peer && slot.ready));
const roster = room => ({
  code: room.code, name: room.name, phase: room.phase,
  canStart: room.phase === 'lobby' && complete(room),
  slots: room.slots.map((slot, i) => slot && ({
    name: slot.name, bot: !!slot.bot, ready: slot.ready, connected: !!slot.peer, color: colors[i]
  }))
});

function attach(server, { database, saveInterval = 30000, grace = 45000, transferLifetime } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  if (!database) {
    const dir = join(__dirname, '..', '.data');
    mkdirSync(dir, { recursive: true });
    database = join(dir, 'games.sqlite');
  }
  const db = new DatabaseSync(database);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS games(code TEXT PRIMARY KEY, name TEXT, slots TEXT, state TEXT)');
  const save = db.prepare('INSERT OR REPLACE INTO games VALUES(?,?,?,?)');
  const read = db.prepare('SELECT * FROM games WHERE code = ?');
  const tickets = transfers(db, transferLifetime);
  const rooms = new Map(), workers = new Set();
  const sockets = new WebSocketServer({
    server, path: '/ws', maxPayload: 65536,
    verifyClient({ origin, req }) {
      if (!origin) return true;
      try { return new URL(origin).host === req.headers.host; } catch { return false; }
    }
  });
  let closing = false;
  function broadcast(room, message) {
    for (const slot of room.slots) send(slot?.peer, message);
  }
  function list(peer) {
    send(peer, { type: 'list', rooms: [...rooms.values()].filter(r => r.phase === 'lobby').map(roster) });
  }
  function refresh(room) {
    broadcast(room, { type: 'room', room: roster(room) });
    for (const peer of sockets.clients) if (!peer.room) list(peer);
  }
  function enter(peer, room, index, transferred = false) {
    const slot = room.slots[index];
    clearTimeout(slot.expiry);
    if (slot.peer) {
      // The old socket can outlive a page reload or Wi-Fi handover.
      forget(slot.peer, transferred);
      slot.peer.close(1000, 'resumed');
    }
    slot.peer = peer;
    peer.room = room;
    peer.index = index;
    peer.lastSeq = 0;
    send(peer, { type: 'joined', index, token: slot.token, room: roster(room) });
    refresh(room);
    room.worker?.postMessage({ type: 'subscribe', index });
  }
  function forget(peer, transferred = false) {
    peer.room = null;
    send(peer, { type: 'left', transferred });
  }
  function remove(room, index) {
    const slot = room.slots[index];
    clearTimeout(slot.expiry);
    if (slot.peer) forget(slot.peer);
    room.slots[index] = null;
    if (index === 0) {
      rooms.delete(room.code);
      for (const other of room.slots) {
        clearTimeout(other?.expiry);
        if (other?.peer) { forget(other.peer); fail(other.peer, 'Хозяин закрыл лобби'); }
      }
      room.slots.fill(null);
    }
    refresh(room);
  }
  function depart(peer, explicit) {
    const { room, index } = peer;
    if (!room) return;
    if (explicit && room.phase === 'lobby') return remove(room, index);
    const slot = room.slots[index];
    slot.peer = null;
    forget(peer);
    if (room.phase === 'lobby') {
      if (index) slot.ready = false;
      slot.expiry = setTimeout(() => remove(room, index), grace).unref();
    } else {
      room.departures = (room.departures ?? 0) + 1;
      room.worker.postMessage({ type: 'unsubscribe', index, revision: room.departures });
    }
    refresh(room);
  }
  function launch(room, state) {
    const seats = room.slots.map((slot, i) => slot && ({ name: slot.name, bot: !!slot.bot, color: colors[i] }));
    room.phase = 'loading';
    const worker = room.worker = new Worker(join(__dirname, 'game.cjs'), {
      workerData: { seats, seed: randomInt(1, 0xffffffff), state, saveInterval }
    });
    workers.add(worker);
    worker.on('message', data => {
      if (data.type === 'save') {
        const slots = room.slots.map(slot => slot && ({ name: slot.name, token: slot.token, bot: slot.bot, ready: true }));
        save.run(room.code, room.name, JSON.stringify(slots), data.state);
        if (data.idle && data.revision === room.departures && !connected(room) && !closing && rooms.get(room.code) === room) {
          rooms.delete(room.code);
          worker.postMessage({ type: 'shutdown', saved: true });
        }
      } else if (data.type === 'started') {
        room.phase = 'playing';
        refresh(room);
      } else {
        const peer = room.slots[data.index]?.peer;
        if (peer && peer.bufferedAmount > 2097152) peer.close(1013, 'reconnect');
        else send(peer, data);
      }
    });
    worker.on('error', error => console.error('Game', room.code, error));
    worker.on('exit', () => {
      workers.delete(worker);
      if (rooms.get(room.code) !== room || closing) return;
      rooms.delete(room.code);
      for (const slot of room.slots) if (slot?.peer) {
        forget(slot.peer);
        fail(slot.peer, 'Мир остановлен. Повторите вход в игру.');
      }
    });
    for (const [index, slot] of room.slots.entries()) if (slot?.peer) worker.postMessage({ type: 'subscribe', index });
    refresh(room);
  }
  function route(peer, msg) {
    const { room, index } = peer;
    const code = clean(msg.code, 6).toUpperCase();
    if (!room) {
      const name = clean(msg.name, 20);
      if (msg.type === 'list') return list(peer);
      if (msg.type === 'resume' || msg.type === 'claim') {
        const transfer = msg.type === 'claim' && tickets.claim(msg.key);
        if (msg.type === 'claim' && !transfer) return fail(peer, 'Код переноса неверен, уже использован или истёк');
        const id = transfer ? transfer.code : code;
        let target = rooms.get(id);
        const row = !target && read.get(id);
        if (row) target = { code: id, name: row.name, slots: JSON.parse(row.slots), phase: 'loading' };
        if (transfer) target.slots[transfer.seat].token = transfer.token;
        const i = transfer ? transfer.seat : target?.slots.findIndex(slot => slot?.token && slot.token === msg.token) ?? -1;
        if (i < 0) return send(peer, { type: 'expired' });
        if (row) { rooms.set(id, target); launch(target, row.state); }
        return enter(peer, target, i, !!transfer);
      }
      if (!name) return fail(peer, 'Введите имя игрока');
      if (msg.type === 'create') {
        if (rooms.size >= 32) return fail(peer, 'Нет свободных комнат');
        let id;
        do { id = randomBytes(3).toString('hex').toUpperCase(); } while (rooms.has(id) || read.get(id));
        const game = { code: id, name: clean(msg.title, 32) || 'Долина · ' + name, phase: 'lobby', slots: Array(capacity).fill(null) };
        game.slots[0] = { ...human(name), ready: true };
        rooms.set(id, game);
        return enter(peer, game, 0);
      }
      if (msg.type !== 'join') return fail(peer, 'Сначала войдите в комнату');
      const target = rooms.get(code);
      if (target?.phase !== 'lobby') return fail(peer, 'Комната закрыта или игра уже началась');
      const i = target.slots.indexOf(null);
      if (i < 0) return fail(peer, 'Свободных мест нет');
      if (target.slots.some(slot => slot?.name === name)) return fail(peer, 'Это имя занято');
      target.slots[i] = human(name);
      return enter(peer, target, i);
    }
    if (msg.type === 'leave') return depart(peer, true);
    if (room.phase === 'playing' && msg.type === 'transfer') {
      if (msg.cancel === true) {
        tickets.cancel(room.code, index);
        return send(peer, { type: 'ticket', key: null });
      }
      return send(peer, tickets.issue(room.code, index));
    }
    if (msg.type === 'chat') {
      const text = clean(msg.text, 180);
      if (text) broadcast(room, { type: 'chat', name: room.slots[index].name, text });
      return;
    }
    if (room.phase === 'playing' && msg.type === 'command') {
      if (!Number.isSafeInteger(msg.seq) || msg.seq <= (peer.lastSeq ?? 0)) return fail(peer, 'Неверный номер приказа');
      peer.lastSeq = msg.seq;
      return room.worker.postMessage({ type: 'command', index, method: msg.method, args: msg.args, seq: msg.seq });
    }
    if (room.phase !== 'lobby') return fail(peer, 'Состав уже закреплён');
    if (msg.type === 'ready' && index !== 0) room.slots[index].ready = msg.ready === true;
    else if (index !== 0) return fail(peer, 'Только хозяин комнаты может менять состав и запускать игру');
    else if (msg.type === 'start') {
      if (!complete(room)) return fail(peer, 'Нужны два участника и готовность всех игроков');
      return launch(room);
    } else {
      const i = msg.slot;
      if (!Number.isInteger(i) || i < 1 || i >= capacity) return fail(peer, 'Некорректное место');
      if (msg.type === 'bot' && !room.slots[i]) {
        room.slots[i] = { name: ['Вереск', 'Иней', 'Переправа', 'Сумерки', 'Клевер'][i - 1], bot: true, ready: true };
      } else if (msg.type === 'remove' && room.slots[i]) return remove(room, i);
      else return fail(peer, 'Место уже изменилось');
    }
    refresh(room);
  }
  sockets.on('connection', peer => {
    peer.alive = true;
    peer.on('pong', () => { peer.alive = true; });
    peer.on('error', () => peer.terminate());
    peer.on('close', () => { if (!closing) depart(peer, false); });
    let count = 0, windowStart = Date.now();
    peer.on('message', raw => {
      if (closing) return;
      if (Date.now() - windowStart >= 1000) { count = 0; windowStart = Date.now(); }
      if (++count > 65) return peer.close(1008, 'rate');
      let msg;
      try { msg = JSON.parse(raw); } catch { return fail(peer, 'Неверное сообщение'); }
      if (typeof msg?.type === 'string') route(peer, msg);
    });
    list(peer);
  });
  const heartbeat = setInterval(() => {
    for (const peer of sockets.clients) {
      if (!peer.alive) peer.terminate();
      else { peer.alive = false; peer.ping(); }
    }
  }, 15000).unref();
  return { async close() {
    closing = true;
    clearInterval(heartbeat);
    for (const room of rooms.values()) for (const slot of room.slots) clearTimeout(slot?.expiry);
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    await Promise.all([...workers].map(worker => new Promise(resolve => {
      worker.once('exit', resolve);
      worker.postMessage({ type: 'shutdown' });
    })));
    db.close();
  } };
}

module.exports = { attach };
