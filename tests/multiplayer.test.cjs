'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const WebSocket = require('ws');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const { attach } = require('../server/rooms.cjs');
const preview = require('../preview.cjs');

async function serve(t, database = ':memory:') {
  const server = preview();
  const hub = attach(server, { database });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await hub.close();
    await new Promise(resolve => server.close(resolve));
  };
  t.after(stop);
  const connect = async () => {
    const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws');
    const queue = [];
    ws.on('message', raw => { queue.push(JSON.parse(raw)); ws.emit('inbox'); });
    const read = async (type, check = () => true) => {
      const timeout = AbortSignal.timeout(20000);
      for (;;) {
        const i = queue.findIndex(m => m.type === type && check(m));
        if (i !== -1) return queue.splice(i, 1)[0];
        await once(ws, 'inbox', { signal: timeout });
      }
    };
    const send = (type, data) => ws.send(JSON.stringify({ type, ...data }));
    let seq = 0;
    async function command(method, args, index) {
      send('command', { method, args, index, seq: ++seq });
      return (await read('ack', m => m.seq === seq)).ok;
    }
    await read('list');
    return { send, read, ws, command, queue };
  };
  return { connect, stop };
}

test('Railway запускает игру и WebSocket только с диском для партий', { timeout: 20000 }, async t => {
  const args = [require.resolve('../preview.cjs'), '--cloud'];
  const env = { ...process.env, PORT: '0', RAILWAY_VOLUME_MOUNT_PATH: '' };
  const missing = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 5000 });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /RAILWAY_VOLUME_MOUNT_PATH/);

  const dir = mkdtempSync(join(tmpdir(), 'amber-volume-'));
  const child = spawn(process.execPath, args, {
    env: { ...env, RAILWAY_VOLUME_MOUNT_PATH: dir }, stdio: ['ignore', 'pipe', 'inherit']
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exit;
    rmSync(dir, { recursive: true, force: true });
  });
  const [line] = await Promise.race([once(child.stdout, 'data'), exit]);
  const port = /^http:\/\/0\.0\.0\.0:(\d+)/.exec(String(line))?.[1];
  assert.ok(port, 'server must listen on all interfaces');
  const origin = 'http://127.0.0.1:' + port;
  assert.equal((await fetch(origin + require('../railway.json').deploy.healthcheckPath)).status, 200);
  assert.equal((await fetch(origin + '/multiplayer.js')).status, 200);
  assert.ok(existsSync(join(dir, 'games.sqlite')));
  assert.equal((await fetch(origin + '/games.sqlite')).status, 404);
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/ws', { origin });
  try {
    const [message] = await once(socket, 'message');
    assert.equal(JSON.parse(message).type, 'list');
  } finally { socket.terminate(); }
});

test('лобби изолированы, только хозяин меняет состав и запускает готовую комнату', async t => {
  const { connect } = await serve(t);
  const [host, guest, other] = await Promise.all([connect(), connect(), connect()]);
  host.send('create', { name: 'Лён' });
  other.send('create', { name: 'Глина' });
  const welcome = await host.read('joined');
  const { code } = welcome.room;
  assert.notEqual((await other.read('joined')).room.code, code);
  guest.send('join', { name: 'Мох', code });
  const joined = await guest.read('joined');
  assert.equal(joined.index, 1);
  assert.equal(joined.room.slots.length, 6);
  assert.ok(!JSON.stringify(joined).includes(welcome.token));
  for (const type of ['bot', 'remove', 'start']) {
    guest.send(type, { slot: 2, index: 0, host: true });
    assert.match((await guest.read('error')).reason, /хозяин/);
  }
  host.send('start');
  assert.match((await host.read('error')).reason, /готовность/);
  host.send('bot', { slot: 4 });
  const update = await guest.read('room', m => m.room.slots[4]?.bot);
  assert.equal(update.room.slots[2], null);
  host.send('remove', { slot: 4 });
  host.send('chat', { text: 'У брода' });
  assert.equal((await guest.read('chat')).name, 'Лён');
  other.send('chat', { text: 'Чужой мир' });
  assert.equal((await other.read('chat')).text, 'Чужой мир');
  guest.send('ready', { ready: true });
  const ready = await host.read('room', m => m.room.canStart);
  assert.equal(ready.room.slots[4], null);
  assert.equal(other.queue.some(m => m.room?.code === code), false);
  guest.ws.close();
  await host.read('room', m => m.room.slots[1]?.connected === false);
  const again = await connect();
  again.send('resume', { code, token: joined.token });
  assert.equal((await again.read('joined')).index, 1);
});

test('две симуляции, приватный обзор, серверные приказы и восстановление SQLite', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'amber-room-'));
  const db = join(dir, 'test.sqlite');
  const first = await serve(t, db);
  const [host, guest, other] = await Promise.all([first.connect(), first.connect(), first.connect()]);
  host.send('create', { name: 'Свет' });
  const { room: { code } } = await host.read('joined');
  guest.send('join', { name: 'Мята', code });
  const { token } = await guest.read('joined');
  guest.send('ready', { ready: true });
  await host.read('room', m => m.room.canStart);
  host.send('bot', { slot: 4 });
  host.send('start');
  other.send('create', { name: 'Ветер' });
  await other.read('joined');
  other.send('bot', { slot: 2 });
  other.send('start');
  const [home, away, island] = await Promise.all([host.read('frame'), guest.read('frame'), other.read('frame')]);
  assert.equal(home.changed.colonyCount, 3);
  assert.equal(island.changed.colonyCount, 2);
  assert.equal(home.tick, away.tick);
  assert.notEqual(home.changed.camp, away.changed.camp);
  assert.ok(away.tiles.length < 500 && away.tiles.every(([pos]) => pos !== home.changed.camp));
  assert.equal(away.changed.valley.groups.length, 0);
  assert.equal(away.changed.autoColony, false);
  assert.equal(await host.command('clock', [true, 3]), true);
  await guest.read('frame', m => m.changed.pause === true);
  assert.equal(await guest.command('clock', [false, 6], 0), false);
  assert.equal(await guest.command('orderMoveGroup', [[home.changed.colonists[0].id], away.changed.camp], 0), false);
  assert.equal(await guest.command('setOrder', [home.changed.camp, 'wall']), false);
  assert.equal(await guest.command('finish', []), false);
  assert.equal(await guest.command('colonyCommand', [{ kind: 'place', type: 'wall', cells: [null] }]), false);
  assert.equal(await guest.command('colonyCommand', [{ kind: 'place', type: 'wall', cells: [away.changed.camp] }]), true);
  const order = await guest.read('frame', m => m.tiles.some(([pos]) => pos === away.changed.camp));
  assert.equal(order.tiles.find(([p]) => p === away.changed.camp)[1].order, 'wall');
  assert.equal(await guest.command('focus', ['wood']), true);
  assert.equal(await host.command('clock', [false, 6]), true);
  const tick = await guest.read('frame', m => m.tick > order.tick);
  assert.ok(tick.tiles.length < away.tiles.length);
  assert.equal((await host.read('frame', m => m.tick === tick.tick)).tick, tick.tick);
  assert.equal(other.queue.some(m => m.changed?.speed === 6 || m.changed?.focus === 'wood'), false);
  await first.stop();
  const second = await serve(t, db);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const back = await second.connect();
  back.send('resume', { code, token: 'wrong' });
  await back.read('expired');
  back.send('resume', { code, token });
  assert.equal((await back.read('joined')).index, 1);
  const state = await back.read('frame');
  assert.ok(state.first && state.tick >= tick.tick);
  assert.equal(state.changed.camp, away.changed.camp);
  assert.equal(state.changed.focus, 'wood');
  assert.equal(state.changed.speed, 6);
  assert.equal(await back.command('clock', [true, 1]), false);
});

test('гость ходит при активном хосте, но не получает часы после его отключения', async t => {
  const {connect} = await serve(t);
  const [host,guest] = await Promise.all([connect(),connect()]);
  host.send('create',{name:'Свет'});
  const {room:{code},token} = await host.read('joined');
  guest.send('join',{code,name:'Мята'});
  await guest.read('joined');
  guest.send('ready',{ready:true});
  await host.read('room',m=>m.room.canStart);
  host.send('start');
  await host.read('frame');
  const start = await guest.read('frame');
  const [worker] = start.changed.colonists;
  const target = start.changed.camp;
  assert.equal(worker.pos+1,target);
  assert.ok(await host.command('clock',[true,6]));
  await guest.read('frame',m=>m.changed.pause===true);
  assert.ok(await guest.command('orderMoveGroup',[[worker.id],target]));
  await guest.read('frame',m=>m.residents?.some(([i,c])=>i===0 && c.task?.job==='move'));
  assert.ok(await host.command('clock',[false,6]));
  const walk = guest.read('frame',m=>m.residents?.some(([i,c])=>i===0 && c.pos===target));
  // Repeated hotkeys must not postpone an already scheduled world tick.
  let seq=100;
  const timer = setInterval(()=>host.send('command',{method:'clock',args:[false,6],seq:++seq}),120);
  let step;
  try { step = await walk; } finally { clearInterval(timer); }
  await host.read('frame',m=>m.tick===step.tick);
  host.ws.close();
  await guest.read('room',m=>m.room.phase==='playing' && !m.room.slots[0].connected);
  assert.equal(await guest.command('clock',[true,1],0),false);
  await guest.read('frame',m=>m.tick>step.tick);
  const back=await connect();
  back.send('resume',{code,token});
  await back.read('frame');
  assert.ok(await back.command('clock',[true,3]));
  await guest.read('frame',m=>m.changed.pause===true && m.changed.speed===3);
});

test('шесть мест, закрытие лобби и повторный вход без второго владельца', async t => {
  const { connect } = await serve(t);
  const [host, member, next] = await Promise.all([connect(), connect(), connect()]);
  host.send('create', { name: 'Берёза' });
  const { room: { code } } = await host.read('joined');
  member.send('join', { name: 'Ясень', code });
  const { token } = await member.read('joined');
  for (let slot = 2; slot < 6; slot++) host.send('bot', { slot });
  await member.read('room', m => m.room.slots.every(Boolean));
  next.send('join', { name: 'Клён', code });
  assert.match((await next.read('error')).reason, /мест нет/);
  next.send('resume', { code, token });
  assert.equal((await next.read('joined')).index, 1);
  await member.read('left');
  host.send('leave');
  await next.read('left');
  await next.read('list', m => !m.rooms.some(r => r.code === code));
  next.send('create', { name: 'Новый хозяин' });
  assert.equal((await next.read('joined')).index, 0);
});

test('пустой мир не тикает и продолжает партию после возвращения', async t => {
  const { connect } = await serve(t);
  const host = await connect();
  host.send('create', { name: 'Свет' });
  const { room: { code }, token } = await host.read('joined');
  host.send('bot', { slot: 1 });
  host.send('start');
  await host.read('frame');
  assert.ok(await host.command('clock', [false, 6]));
  const frame = await host.read('frame', m => m.tick > 0);
  host.send('leave');
  await host.read('left');
  await new Promise(resolve => setTimeout(resolve, 1200));
  host.send('resume', { code, token });
  const back = await host.read('frame', m => m.first);
  assert.equal(back.tick, frame.tick);
  assert.equal(back.changed.pause, false);
  assert.equal((await host.read('frame', m => m.tick > back.tick)).tick, back.tick + 1);
});

test('события и карты навыков принадлежат конкретному лагерю и не останавливают соседей', () => {
  const C = require('../Colony/Web/sim.js').forMap(3);
  const { execute } = require('../server/commands.cjs');
  const { project } = require('../server/projection.cjs');
  const world = C.create(1537, undefined, { scenario: 'pioneers', colonySlots: ['bot'] });
  const guest = world.valley.groups[0], person = guest.colonists[0];
  world.visionEnabled = world.multiplayer = true;
  world.pause = guest.autoColony = false;
  world.event = 'cache';
  assert.ok(C.advance(world, C.emptyMeta()));
  assert.equal(guest.tick, 1);
  assert.equal(world.event, 'cache');
  assert.equal(execute(world, guest, 'chooseEvent', [1, 'cache']), false);
  assert.ok(execute(world, world, 'chooseEvent', [1, 'cache']));
  const offer = { id: person.id, job: 'build', level: 2, cards: ['breath', 'resolve', 'stash'] };
  guest.offers.push(offer);
  const pick = ['breath', JSON.stringify(offer)];
  assert.equal(execute(world, world, 'pick', pick), false);
  assert.ok(execute(world, guest, 'pick', pick));
  assert.equal(execute(world, guest, 'pick', pick), false);
  assert.ok(person.perks.includes('breath'));
  const memory = new Map(), initial = project(world, guest, memory);
  assert.equal(initial.frame.changed.valley.groups.length, 0);
  const site = world.camp;
  assert.ok(execute(world, world, 'setOrder', [site, 'wall']));
  const unseen = project(world, guest, memory, initial.previous);
  assert.ok(!unseen.frame.tiles.some(([pos]) => pos === site));
  person.pos = site + 1;
  world.tick++;
  world.colonists[0].task = { job: 'move', pos: 1123, path: [1118, 1119, 1120] };
  const nearby = project(world, guest, memory, unseen.previous);
  const wall = nearby.frame.tiles.find(([pos]) => pos === site)[1];
  assert.equal(wall.colony, guest.id);
  assert.equal(execute(world, guest, 'setOrder', [site, null]), false);
  assert.equal(world.tiles[site].order, 'wall');
  const neighbour = nearby.frame.changed.valley.groups[0].members[0];
  assert.equal(neighbour.id, world.colonists[0].id);
  assert.ok(C.traits[neighbour.trait] && neighbour.skills.build && Array.isArray(neighbour.perks));
  assert.equal(neighbour.task.pos, undefined);
  assert.ok(!neighbour.task.path.includes(1118));
});

test('workshop freight follows the guest’s real supply route without disclosing it to another camp',()=>{
  const C=require('../Colony/Web/sim.js').forMap(3);
  const {execute}=require('../server/commands.cjs');
  const {project}=require('../server/projection.cjs');
  const world=C.create(1537,undefined,{scenario:'pioneers',colonySlots:['bot']});
  const guest=world.valley.groups[0], camp=C.campPosition(guest), store=camp+22;
  world.visionEnabled=world.multiplayer=true;
  guest.autoColony=false;
  for(let y=-2;y<=2;y++) for(let x=-2;x<=24;x++) {
    world.tiles[camp+x+y*C.W]={type:'grass',variant:0,colony:guest.id};
  }
  guest.piles=[];
  guest.stacks=[{pos:store,key:'ironOre',amount:6}];
  guest.stock.ironOre=6;
  guest.research={active:null,progress:{},completed:['grid']};
  guest.grid={line:null,charge:4,batches:0};
  world.tiles[camp+2].type='smelter';
  world.tiles[store].stockpile=true;
  for(const [i,c] of guest.colonists.entries()) c.pos=c.from=camp+i*C.W;
  assert.ok(execute(world,guest,'colonyCommand',[{kind:'industry',line:'iron'}]));
  const memory=new Map(),initial=project(world,guest,memory);
  const summary=initial.frame.changed.networkIndustry;
  assert.equal(summary.supplyRun.status,'warehouse');
  assert.ok(execute(world,guest,'setOrder',[summary.supplyRun.spot,'stockpile']));
  const next=project(world,guest,memory,initial.previous);
  const delivery=next.frame.changed.networkIndustry;
  assert.equal(delivery.supplyRun.status,'ready');
  assert.equal(delivery.supplyRun.source,undefined);
  assert.equal(delivery.inputs,undefined);
  assert.equal(C.industryStatus({networkPower:initial.frame.changed.networkPower,networkIndustry:delivery}).reason,delivery.reason);
  assert.equal(project(world,world,new Map()).frame.changed.networkIndustry,undefined);
  assert.ok(execute(world,guest,'colonyCommand',[{kind:'industry',line:null}]));
  assert.ok(project(world,guest,memory,next.previous).frame.removed.includes('networkIndustry'));
});

test('гость управляет своей сетью, а сводка не раскрывает чужие постройки и температуру за туманом', () => {
  const C = require('../Colony/Web/sim.js').forMap(3);
  const { execute } = require('../server/commands.cjs');
  const { project } = require('../server/projection.cjs');
  const world = C.create(1537, undefined, { scenario:'pioneers', colonySlots:['bot'] });
  const guest = world.valley.groups[0], camp = C.campPosition(guest);
  world.visionEnabled = world.multiplayer = true;
  guest.autoColony = false;
  guest.research = { active:null, progress:{}, completed:['grid','computing'] };
  guest.grid = { installed:true, line:null, charge:4, batches:0 };
  world.roomAir = { [world.camp]:19, [camp]:8 };
  const settings = { kind:'power', priority:'industry', fuelMode:'reserve' };
  assert.equal(execute(world, world, 'colonyCommand', [settings]),false);
  assert.ok(execute(world, guest, 'colonyCommand', [settings]));
  assert.equal(world.grid,undefined);
  const memory = new Map(), initial = project(world, guest, memory);
  assert.equal(initial.frame.changed.networkPower.priority,'industry');
  assert.deepEqual(initial.frame.changed.roomAir,{ [camp]:8 });
  assert.equal(project(world, world, new Map()).frame.changed.networkPower,undefined);
  assert.ok(execute(world, guest, 'colonyCommand', [{kind:'power',fuelMode:'off'}]));
  const frame = project(world, guest, memory, initial.previous).frame;
  assert.equal(frame.changed.networkPower.fuelMode,'off');
  assert.equal(frame.changed.networkPower.charge,4);
});

test('гость управляет очагом и проветриванием своего лагеря, дрова берутся у владельца', () => {
  const C = require('../Colony/Web/sim.js').forMap(3);
  const { execute } = require('../server/commands.cjs');
  const world = C.create(1537, undefined, { scenario:'pioneers', colonySlots:['bot'] });
  const guest = world.valley.groups[0], pos = C.campPosition(guest), door = pos + 2*C.W;
  world.multiplayer = true;
  world.visionEnabled = true;
  guest.colonists[0].pos = guest.colonists[0].from = pos+C.W;
  world.colonists[0].pos = world.colonists[0].from = pos+1;
  world.pause = guest.autoColony = false;
  world.weather = 'cold';
  world.tick = 10;
  guest.stock.wood = 3;
  const hostWood = world.stock.wood;
  for (let y=-3; y<=3; y++) for (let x=-3; x<=3; x++) {
    const rim = Math.max(Math.abs(x),Math.abs(y)) === 2;
    const cell = pos+x+y*C.W;
    const type = cell===pos ? 'hearth' : cell===door ? 'door' : rim ? 'wall' : 'grass';
    world.tiles[cell] = {type,variant:0,colony:C.colonyId(guest)};
  }
  for (const [cell,mode] of [[pos,'high'],[door,'night']]) {
    const command = [{kind:'roomClimate',pos:cell,mode}];
    assert.equal(execute(world,world,'colonyCommand',command),false);
    assert.ok(execute(world,guest,'colonyCommand',command));
  }
  assert.ok(C.advance(world,C.emptyMeta()));
  assert.equal(world.tiles[pos].burning,true);
  assert.equal(guest.stock.wood,2);
  assert.equal(world.stock.wood,hostWood);
});

test('только свой лагерь меняет койки и судьбу пленных, доверие к пастуху видно его игроку', () => {
  const C = require('../Colony/Web/sim.js').forMap(3);
  const { execute } = require('../server/commands.cjs');
  const { project } = require('../server/projection.cjs');
  const w = C.create(1537, undefined, {scenario:'pioneers',colonySlots:['bot']});
  const guest = w.valley.groups[0], camp = C.campPosition(guest);
  w.visionEnabled = w.multiplayer = true;
  guest.autoColony = false;
  const keeper = guest.colonists[0], other = w.colonists[0];
  keeper.pos = keeper.from = camp;
  other.pos = other.from = camp-1;
  C.setWorkPriority(guest,keeper.id,'tame',1);
  w.tiles[camp+1]={type:'bed',colony:C.colonyId(guest),variant:0};
  const change = [{kind:'bedUse',field:'forPrisoners',pos:camp+1,value:true}];
  assert.equal(execute(w,w,'colonyCommand',change),false);
  assert.ok(execute(w,guest,'colonyCommand',change));
  assert.ok(C.bedUse(guest,camp+1).forPrisoners);
  w.animals=[{id:100,kind:'goat',pos:camp+2,origin:camp+2,from:camp+2,trust:{[other.id]:20,[keeper.id]:78}}];
  assert.equal(execute(w,guest,'orderAnimal',[100,'watch',other.id]),false);
  assert.ok(execute(w,guest,'orderAnimal',[100,'watch',keeper.id]));
  const seen = seat => project(w,seat,new Map()).frame.changed.animals[0];
  assert.deepEqual(seen(guest).trust,{[keeper.id]:78});
  assert.equal(seen(guest).preferred,keeper.id);
  assert.deepEqual(seen(w).trust,{[other.id]:20});
  assert.equal(seen(w).preferred,undefined);
  const person=w.colonists.pop();
  person.hp=24;
  guest.valley.prisoners.push({person,faction:-1,pos:camp,since:w.tick,status:'captive'});
  assert.equal(execute(w,w,'prisonerAction',[person.id,'forced']),false);
  assert.ok(execute(w,guest,'prisonerAction',[person.id,'forced']));
  assert.ok(execute(w,guest,'prisonerAction',[person.id,'cancelForced']));
});

test('торговля не списывает руду игрока без согласия и не раскрывает чужой склад',()=>{
  const C=require('../Colony/Web/sim.js').forMap(3);
  const {execute}=require('../server/commands.cjs'), {project}=require('../server/projection.cjs');
  const world=C.create(1537,undefined,{scenario:'pioneers',colonySlots:['bot']});
  const guest=world.valley.groups[0];
  world.visionEnabled=world.multiplayer=guest.met=true;
  world.research={completed:['stonecraft'],progress:{}};
  world.stock.wood=30;
  guest.autoColony=false;
  guest.stock.ironOre=42;
  const trade=()=>execute(world,world,'factionAction',[0,'ironOre']);
  assert.equal(trade(),false);
  assert.equal(guest.stock.ironOre,42);
  assert.equal(world.stock.wood,30);
  guest.autoColony=true;
  const visible=project(world,world,new Map()).frame.changed.valley.groups[0];
  assert.equal(visible.stock,undefined);
  assert.equal(visible.networkTrade.ore.ironOre,'');
  assert.ok(trade());
  assert.equal(guest.stock.ironOre,38);
  assert.equal(world.stock.wood,22);
});

test('лёгкая смена назначается только своему раненому и остаётся в его лагере',()=>{
  const C=require('../Colony/Web/sim.js').forMap(3);
  const {execute}=require('../server/commands.cjs'),{project}=require('../server/projection.cjs');
  const world=C.create(1537,undefined,{scenario:'pioneers',colonySlots:['bot']});
  const guest=world.valley.groups[0],person=guest.colonists[0];
  world.visionEnabled=world.multiplayer=guest.met=true;
  guest.autoColony=false;
  person.injuries={leg:22};
  const order={kind:'lightDuty',person:person.id,enabled:true};
  assert.equal(execute(world,world,'colonyCommand',[order]),false);
  assert.ok(execute(world,guest,'colonyCommand',[order]));
  const own=project(world,guest,new Map()).frame.changed.colonists;
  assert.equal(own.find(p=>p.id===person.id).lightDuty,true);
  const visitor=project(world,world,new Map()).frame.changed.valley.groups[0];
  assert.ok(!JSON.stringify(visitor).includes('injuries'));
  assert.ok(!JSON.stringify(visitor).includes('lightDuty'));
});

test('опека и передача дела принадлежат своему лагерю, детские маршруты остаются у владельца',()=>{
  const C=require('../Colony/Web/sim.js').forMap(3);
  const {execute}=require('../server/commands.cjs'), {project}=require('../server/projection.cjs');
  const world=C.create(1537,undefined,{scenario:'pioneers',colonySlots:['bot']});
  const guest=world.valley.groups[0], camp=C.campPosition(guest);
  world.visionEnabled=world.multiplayer=true;
  guest.autoColony=false;
  for(let i=0;i<3;i++) world.tiles[camp-C.W*3+i]={type:'hut',variant:0,colony:C.colonyId(guest)};
  guest.stock.food=100;
  const [teacher,other]=guest.colonists;
  teacher.skills.farm.level=3;
  const send=(seat,order)=>execute(world,seat,'colonyCommand',[order]);
  assert.ok(send(guest,{kind:'foster',person:teacher.id}));
  const child=guest.children[0];
  teacher.skills.research.level=2;
  const study={kind:'studyTrade',person:teacher.id,child:child.id,job:'research'};
  assert.equal(send(world,study),false);
  assert.equal(send(guest,{...study,person:other.id}),false);
  assert.ok(send(guest,study));
  assert.equal(child.job,'research');
  assert.equal(send(world,{kind:'guardian',person:world.colonists[0].id,child:child.id}),false);
  assert.equal(send(guest,{kind:'guardian',person:world.colonists[0].id,child:child.id}),false);
  assert.ok(send(guest,{kind:'guardian',person:other.id,child:child.id}));
  delete teacher.nextWelcome;
  assert.ok(send(guest,{kind:'apprentice',person:teacher.id}));
  const student=guest.colonists.at(-1), order={kind:'handover',person:teacher.id,student:student.id};
  assert.equal(send(world,order),false);
  assert.ok(send(guest,order));
  assert.equal(send(guest,order),false);
  const frame=project(world,guest,new Map()).frame;
  assert.equal(frame.changed.children[0].mentor,other.id);
  assert.ok(!JSON.stringify(project(world,world,new Map()).frame).includes(child.name));
});

test('ожидание ребёнка доступно только своей паре и не публикуется для соседей',()=>{
  const C=require('../Colony/Web/sim.js').forMap(3);
  const {execute}=require('../server/commands.cjs'), {project}=require('../server/projection.cjs');
  const world=C.create(1537,undefined,{scenario:'pioneers',colonySlots:['bot']});
  const guest=world.valley.groups[0], camp=C.campPosition(guest);
  world.visionEnabled=world.multiplayer=true;
  guest.autoColony=false;
  for(let i=0;i<3;i++) world.tiles[camp-C.W*3+i]={type:'hut',variant:0,colony:C.colonyId(guest)};
  guest.stock.food=100;
  const [a,b]=guest.colonists;
  a.skills.farm.level=3;
  a.spouse=b.id; b.spouse=a.id;
  guest.bonds={[Math.min(a.id,b.id)+':'+Math.max(a.id,b.id)]:6};
  const send=(seat,order)=>execute(world,seat,'colonyCommand',[order]);
  const order={kind:'planChild',person:a.id,partner:b.id};
  assert.equal(send(world,order),false);
  assert.equal(send(guest,{...order,partner:world.colonists[0].id}),false);
  assert.equal(send(guest,order),true);
  assert.equal(send(guest,order),false);
  assert.equal(guest.stock.food,94);
  const own=project(world,guest,new Map()).frame;
  assert.equal(own.changed.expecting[0].due,7);
  assert.equal(own.changed.colonists.find(p=>p.id===a.id).spouse,b.id);
  const outside=JSON.stringify(project(world,world,new Map()).frame);
  assert.ok(!outside.includes('"expecting"'));
  assert.ok(!outside.includes('"spouse"'));
});

test('гость видит свободное место и свои материалы в очереди и отмечает лежанку только у себя', () => {
  const C = require('../Colony/Web/sim.js').forMap(3);
  const { execute } = require('../server/commands.cjs');
  const { project } = require('../server/projection.cjs');
  const world = C.create(1537, undefined, { scenario:'pioneers', colonySlots:['bot'] });
  const guest = world.valley.groups[0], camp = C.campPosition(guest), right = camp+4;
  const owner = C.colonyId(guest);
  world.visionEnabled = world.multiplayer = true;
  guest.autoColony = false;
  guest.colonists[0].pos = guest.colonists[0].from = camp;
  guest.stacks = []; guest.piles = []; guest.stock.wood = 0;
  world.roofs = { [right]:true, [right-1]:true };
  for (const pos of [right,right-1]) world.tiles[pos] = { type:'grass', variant:0, colony:owner };
  world.tiles[camp-3] = { type:'grass', variant:0, colony:owner, order:'door' };
  const frame = project(world,guest,new Map()).frame;
  const local = { ...frame.changed, tiles:Array.from({length:C.W*C.H},()=>({type:'grass',variant:0})) };
  for (const [pos,tile] of frame.tiles) local.tiles[pos] = tile;
  C.prepareFactions(local);
  const spot = C.housingStatus(local).space;
  assert.deepEqual(spot,{pos:right,rotation:1});
  assert.equal(C.constructionQueue(local,true).find(row=>row.pos===camp-3).blocked,'shortage');
  assert.equal(C.constructionQueue(world,true).some(row=>row.pos===camp-3),false);
  const order = [spot.pos, 'sleepSpot', spot.rotation];
  assert.equal(execute(world,world,'setOrder',order),false);
  assert.ok(execute(world,guest,'setOrder',order));
  assert.equal(C.shelters(guest),1);
  assert.equal(C.shelters(world),0);
});

test('ручная стройка в комнате проверяет владельца, видимость и срыв, будит выбранного работника', () => {
  const C = require('../Colony/Web/sim.js').forMap(3);
  const { execute } = require('../server/commands.cjs');
  const world = C.create(1537, undefined, { scenario:'pioneers', colonySlots:['bot'] });
  const seat = world.valley.groups[0], [worker] = seat.colonists;
  const pos = C.campPosition(seat)+1;
  world.visionEnabled = world.multiplayer = true;
  seat.autoColony=false;
  seat.stock.wood=10;
  world.tiles[pos]={type:'grass',variant:0,order:'roof',colony:C.colonyId(seat)};
  worker.pos=worker.from=pos-1;
  worker.work={build:0};
  worker.energy=0;
  const issue=(id,cell=pos)=>execute(world,seat,'orderConstruction',[[id],cell,'roof']);
  worker.task={job:'leisure',kind:'restless',path:[],pos:worker.pos};
  assert.equal(issue(worker.id),false);
  worker.task={job:'rest',path:[],pos:worker.pos};
  assert.equal(issue(world.colonists[0].id),false);
  assert.equal(issue(worker.id,0),false);
  assert.ok(issue(worker.id));
  assert.equal(worker.task.project,'roof');
  assert.equal(worker.task.manual,true);
});

test('перенос, лечение и захват на сервере проверяют исполнителя, состояние цели и видимость', () => {
  const C = require('../Colony/Web/sim.js').forMap(3);
  const { execute } = require('../server/commands.cjs');
  const world = C.create(1537, undefined, { scenario:'pioneers', colonySlots:['bot'] });
  const seat = world.valley.groups[0], [worker,ally,sick] = seat.colonists;
  const [foreign,missing] = world.colonists;
  world.visionEnabled = world.multiplayer = true;
  world.pause = seat.autoColony = false;
  const pos = C.campPosition(seat);
  worker.pos = worker.from = pos;
  for (const [c,cell] of [[ally,pos+1],[foreign,pos-1],[missing,world.camp]]) {
    Object.assign(c,{pos:cell,from:cell,hp:13,casualty:{deadline:42}});
  }
  Object.assign(sick,{ailment:'fever',sick:61,hp:55});
  const issue = (person,job,target) => execute(world,seat,'colonyCommand',[
    {kind:job==='heal'?'treat':'carry',person:person.id,job,target:target.id}
  ]);
  assert.equal(issue(foreign,'rescue',ally),false);
  assert.equal(issue(worker,'capture',ally),false);
  assert.equal(issue(worker,'rescue',foreign),false);
  assert.equal(issue(worker,'capture',missing),false);
  assert.equal(issue(worker,'heal',foreign),false);
  assert.ok(issue(worker,'capture',foreign));
  assert.equal(worker.task.prisoner,foreign.id);
  assert.ok(world.colonists.includes(foreign));
  assert.equal(seat.valley.prisoners.length,0);
  assert.ok(issue(sick,'rescue',ally));
  assert.equal(sick.task.patient,ally.id);
});

test('причину задержки видит только свой лагерь, запрос чужому спасателю отклоняется',()=>{
  const C=require('../Colony/Web/sim.js').forMap(3);
  const {execute}=require('../server/commands.cjs'),{project}=require('../server/projection.cjs');
  const world=C.create(1537,undefined,{scenario:'pioneers',colonySlots:['bot']});
  const guest=world.valley.groups[0], [worker,patient]=guest.colonists;
  const host=world.colonists[0], pos=C.campPosition(guest);
  world.visionEnabled=world.multiplayer=guest.met=true;
  guest.autoColony=false;
  world.animals=[];
  for (const [c,cell] of [[host,pos-1],[worker,pos],[patient,pos+1]]) {
    c.from=c.pos=cell;
    world.tiles[cell]={type:'grass',variant:0};
  }
  Object.assign(patient,{hp:18,casualty:{deadline:24,delay:'disabled'}});
  const read=seat=>project(world,seat,new Map()).frame.changed;
  assert.equal(read(guest).colonists.find(c=>c.id===patient.id).casualty.delay,'disabled');
  const visitor=read(world).valley.groups[0].members.find(c=>c.id===patient.id);
  assert.ok(visitor.casualty);
  assert.equal(visitor.casualty.delay,undefined);
  const order={kind:'carry',job:'rescue',person:worker.id,target:patient.id};
  assert.equal(execute(world,world,'colonyCommand',[order]),false);
  assert.ok(execute(world,guest,'colonyCommand',[order]));
  const own=read(guest).colonists;
  assert.equal(own.find(c=>c.id===patient.id).casualty.delay,undefined);
  assert.equal(own.find(c=>c.id===worker.id).task.manual,true);
  assert.ok(!read(world).valley.groups[0].members.some(c=>c.task?.patient===patient.id));
});

test('оба лагеря и подключившийся гость видят одну стадию оттепели и температуру',()=>{
  const C=require('../Colony/Web/sim.js').forMap(3);
  const {project}=require('../server/projection.cjs');
  const world=C.create(1537,undefined,{scenario:'pioneers',colonySlots:['bot']});
  const guest=world.valley.groups[0], memory=new Map();
  world.visionEnabled=world.multiplayer=true;
  world.tick=14*C.DAY-1;
  world.weather='cold';
  world.pause=guest.autoColony=false;
  const initial=project(world,guest,memory);
  for(let i=0;i<10;i++) assert.ok(C.advance(world,C.emptyMeta()));
  const change=project(world,guest,memory,initial.previous).frame.changed;
  const joined=project(world,guest,new Map()).frame.changed;
  assert.equal(change.weatherShift.from,'cold');
  assert.equal(change.weatherShift.to,'clear');
  assert.deepEqual(joined.weatherShift,change.weatherShift);
  for(const seat of [guest,joined]) {
    assert.deepEqual(C.seasonTransition(seat),C.seasonTransition(world));
    assert.equal(C.outsideTemperature(seat),C.outsideTemperature(world));
  }
});

test('прогноз питания гостя учитывает только его запасы и подтверждённый сервером паёк',()=>{
  const C=require('../Colony/Web/sim.js').forMap(3);
  const {execute}=require('../server/commands.cjs');
  const {project}=require('../server/projection.cjs');
  const world=C.create(1537,undefined,{scenario:'pioneers',colonySlots:['bot']});
  const guest=world.valley.groups[0];
  world.visionEnabled=world.multiplayer=true;
  guest.autoColony=false;
  world.tick=3*C.DAY-4;
  guest.stock.food=9;
  world.stock.food=50;
  const read=()=>C.rationForecast(project(world,guest,new Map()).frame.changed);
  assert.deepEqual(read(),C.rationForecast(guest));
  assert.equal(read().firstGap.tick,184);
  const host=C.rationForecast(world);
  assert.equal(execute(world,guest,'colonyCommand',[{kind:'rations',plan:'extra'}]),false);
  assert.ok(execute(world,guest,'colonyCommand',[{kind:'rations',plan:'light'}]));
  assert.equal(read().missing,0);
  assert.deepEqual(C.rationForecast(world),host);
  assert.equal(world.rations,'full');
});

test('приоритет доставки гостя и имя переносчика остаются в его лагере',()=>{
  const C=require('../Colony/Web/sim.js').forMap(3);
  const {execute}=require('../server/commands.cjs');
  const {project}=require('../server/projection.cjs');
  const world=C.create(1537,undefined,{scenario:'pioneers',colonySlots:['bot']});
  const guest=world.valley.groups[0],worker=guest.colonists[0],pos=C.campPosition(guest)+1;
  world.visionEnabled=world.multiplayer=true;
  guest.autoColony=false;
  guest.piles=[{pos,key:'roots',amount:7}];
  world.piles=[{pos:C.campPosition(world)+1,key:'roots',amount:4}];
  world.tiles[pos]={type:'grass',variant:0};
  const read=()=>{
    const {changed,tiles}=project(world,guest,new Map()).frame;
    changed.tiles=Array.from({length:C.W*C.H},()=>({type:'grass',biome:'meadow',variant:0}));
    for (const [pos,tile] of tiles) changed.tiles[pos]=tile;
    return C.foodRecovery(changed);
  };
  assert.equal(read().loose.pos,pos);
  assert.ok(execute(world,guest,'prioritizePile',[pos,'roots']));
  assert.equal(read().shipment.status,'queued');
  assert.equal(world.piles[0].urgent,undefined);
  worker.task={job:'haul',pos,key:'roots',path:[pos]};
  assert.equal(read().shipment.worker,worker.id);
  assert.equal(C.foodRecovery(world).shipment,undefined);
});

test('массовая смена посевов меняет только поля отправителя', () => {
  const Sim = require('../Colony/Web/sim.js');
  const C = Sim.forMap(3);
  const { execute } = require('../server/commands.cjs');
  const world = C.create(1537, undefined, { scenario:'pioneers', colonySlots:['bot'] });
  const guest = world.valley.groups[0];
  const pos = C.campPosition(guest), other = C.campPosition(world);
  Object.assign(world.tiles[pos],{type:'field',fieldZoneId:1,fieldCrop:'greens',colony:guest.id});
  Object.assign(world.tiles[other],{type:'field',fieldZoneId:1,fieldCrop:'greens'});
  const loaded = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(world))));
  C.expandSave(loaded);
  const sender = loaded.valley.groups[0];
  assert.ok(execute(loaded, sender,'colonyCommand',[{kind:'winterSowing'}]));
  assert.equal(C.fieldCrop(loaded.tiles[pos]),'roots');
  assert.equal(C.fieldCrop(loaded.tiles[other]),'greens');
});

test('перенос лагеря меняет пропуск, сохраняет роль и даёт ровно один вход по коду', async t => {
  const { connect } = await serve(t);
  const [host, member, device] = await Promise.all([connect(), connect(), connect()]);
  host.send('create', { name: 'Маяк' });
  const { room: { code }, token } = await host.read('joined');
  member.send('join', { name: 'Волна', code });
  await member.read('joined');
  member.send('ready', { ready: true });
  await host.read('room', m => m.room.canStart);
  host.send('start');
  const first = await host.read('frame');
  await member.read('frame');
  assert.ok(await host.command('clock', [true, 3]));
  assert.ok(await host.command('focus', ['wood']));
  host.send('transfer');
  const old = await host.read('ticket');
  host.send('transfer', { cancel: true });
  assert.equal((await host.read('ticket')).key, null);
  device.send('claim', { key: old.key });
  await device.read('error');
  host.send('transfer', { index: 1 });
  const { key } = await host.read('ticket');
  assert.match(key, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.ok(!JSON.stringify(member.queue).includes(key));
  device.send('claim', { key: key.toLowerCase().replace('-', ' ') });
  const owner = await device.read('joined');
  assert.equal(owner.index, 0);
  assert.notEqual(owner.token, token);
  assert.ok((await host.read('left')).transferred);
  const next = await device.read('frame', f => f.first);
  assert.equal(next.changed.camp, first.changed.camp);
  assert.equal(next.changed.focus, 'wood');
  assert.equal(next.changed.pause, true);
  assert.ok(await device.command('clock', [true, 6]));
  const again = await connect();
  again.send('claim', { key });
  await again.read('error');
  again.send('resume', { code, token });
  await again.read('expired');
  member.send('transfer', { index: 0 });
  const guestTicket = await member.read('ticket');
  again.send('claim', { key: guestTicket.key });
  assert.equal((await again.read('joined')).index, 1);
  await again.read('frame');
  assert.equal(await again.command('clock', [false, 1]), false);
});

test('код работает после перезапуска, старый пропуск отозван и на диске', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'amber-transfer-'));
  const db = join(dir, 'test.sqlite');
  const a = await serve(t, db);
  const host = await a.connect();
  host.send('create', { name: 'Полынь' });
  const { room: { code }, token } = await host.read('joined');
  host.send('bot', { slot: 2 });
  host.send('start');
  await host.read('frame');
  host.send('transfer');
  const { key } = await host.read('ticket');
  await a.stop();
  const b = await serve(t, db), phone = await b.connect();
  phone.send('claim', { key });
  const fresh = await phone.read('joined');
  await phone.read('frame');
  await b.stop();
  const c = await serve(t, db), back = await c.connect();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  back.send('resume', { code, token });
  await back.read('expired');
  back.send('resume', { code, token: fresh.token });
  assert.equal((await back.read('joined')).index, 0);
});

test('истёкший и заменённый коды переноса недействительны', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { transfers } = require('../server/transfers.cjs');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE games(code TEXT, slots TEXT)');
    db.prepare('INSERT INTO games VALUES (?, ?)').run('123456', '[{"token":"abc"}]');
    const expired = transfers(db, -1);
    assert.equal(expired.claim(expired.issue('123456', 0).key), undefined);
    const active = transfers(db);
    const first = active.issue('123456', 0), second = active.issue('123456', 0);
    assert.equal(active.claim(first.key), undefined);
    assert.equal(active.claim(second.key).seat, 0);
    assert.equal(active.claim(second.key), undefined);
  } finally { db.close(); }
});

test('изменения жителей восстанавливают вложенные данные, удаление и новый состав', () => {
  const C = require('../Colony/Web/sim.js').forMap(3);
  const { project } = require('../server/projection.cjs');
  const world = C.create(1024, undefined, { colonyCount: 1 });
  world.visionEnabled = true;
  const memory = new Map(), person = world.colonists[1];
  let baseline, roster;
  function verify() {
    const next = project(world, world, memory, baseline);
    baseline = next.previous;
    const frame = JSON.parse(JSON.stringify(next.frame));
    if (frame.changed.colonists) roster = frame.changed.colonists;
    for (const [i, values, missing = []] of frame.residents ?? []) {
      Object.assign(roster[i], values);
      for (const key of missing) delete roster[i][key];
    }
    assert.deepEqual(roster, JSON.parse(JSON.stringify(world.colonists)));
    return frame;
  }
  verify();
  person.skills.build.xp++;
  person.task = { job: 'move', path: [1, 2] };
  assert.deepEqual(verify().residents.map(r => r[0]), [1]);
  person.task.path.pop();
  assert.ok(!verify().changed.colonists);
  delete person.task;
  assert.ok(verify().residents[0][2].includes('task'));
  assert.equal(verify().residents, undefined);
  world.colonists.reverse();
  assert.ok(verify().changed.colonists);
});

test('общий финал требует всех игроков, сохраняется и оставляет мир доступным для просмотра', async t => {
  const { connect } = await serve(t);
  const [host, member] = await Promise.all([connect(), connect()]);
  host.send('create', { name: 'Лён' });
  const { room: { code }, token } = await host.read('joined');
  member.send('join', { name: 'Дуб', code });
  await member.read('joined');
  member.send('ready', { ready: true });
  await host.read('room', m => m.room.canStart);
  host.send('bot', { slot: 4 });
  host.send('start');
  const start = await host.read('frame');
  assert.deepEqual(start.campaign.active, [0, 1]);
  await member.read('frame');
  assert.ok(await member.command('finishVote', [true], 0));
  const pending = await host.read('frame', m => m.campaign?.votes.length === 1);
  assert.deepEqual(pending.campaign.votes, [1]);
  assert.ok(await member.command('finishVote', [false]));
  assert.ok(await host.command('finishVote', [true]));
  assert.ok(await member.command('finishVote', [true]));
  const [a, b] = await Promise.all([host, member].map(p => p.read('frame', m => m.campaign?.result)));
  assert.deepEqual(a.campaign, b.campaign);
  assert.equal(a.campaign.result.reason, 'agreement');
  assert.deepEqual(a.campaign.result.report.map(c => c.index), [0, 1, 4]);
  assert.equal(a.changed.pause, true);
  assert.equal(await host.command('clock', [false, 6]), false);
  assert.equal(await member.command('focus', ['wood']), false);
  assert.equal(await host.command('extend', []), false);
  host.send('leave');
  member.send('leave');
  await host.read('left');
  await member.read('left');
  const returned = await connect();
  returned.send('resume', { code, token });
  const final = await returned.read('frame');
  assert.deepEqual(final.campaign.result, a.campaign.result);
  assert.equal(final.tick, a.tick);
});

test('выбытие хозяина, одновременное открытие у игрока и бота, игра после победы', () => {
  const { campaign } = require('../server/campaign.cjs');
  const C = require('../Colony/Web/sim.js').forMap(3);
  const world = C.create(121, undefined, { colonySlots: ['bot', 'open', 'bot'] });
  const [guest, bot] = world.valley.groups;
  const seats = [{}, {}, null, { bot: true }];
  world.multiplayer = true;
  world.pause = guest.autoColony = false;
  const match = campaign(world, seats);
  assert.ok(match.vote(0, true));
  match.disconnect(0);
  assert.deepEqual(match.status.votes, []);
  for (const person of world.colonists) person.dead = true;
  assert.ok(C.advance(world, C.emptyMeta()));
  match.update();
  assert.equal(world.result, null);
  assert.deepEqual(match.status.active, [1]);
  assert.equal(match.vote(0, true), false);
  assert.equal(match.vote(3, true), false);
  for (const g of [guest, bot]) g.research = { completed: ['robotics'] };
  match.update();
  assert.deepEqual(match.status.result.winners, [1, 3]);
  assert.equal(world.pause, true);
  assert.equal(match.extend(false), false);
  assert.ok(match.extend(true));
  const continued = campaign(world, seats, match.save());
  assert.equal(world.pause, false);
  assert.ok(!continued.status.result);
  assert.equal(continued.status.milestone.reason, 'technology');
  guest.disbanded = true;
  continued.update();
  assert.equal(continued.status.result.reason, 'lost');
  assert.equal(continued.extend(true), false);
});
