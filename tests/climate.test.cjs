const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../Colony/Web/sim.js');

function reload(world) {
  const saved = C.unpackState(JSON.parse(JSON.stringify(C.packState(world))));
  C.expandSave(saved);
  return saved;
}
function fixture(type = 'heater', mapVersion = 1, colonyCount = 1) {
  const s = C.create(711, undefined, { mapVersion, colonyCount });
  const { W } = C.forMap(mapVersion), pos = C.campPosition(s) - W;
  s.animals = []; s.piles = []; s.stacks = [];
  s.threats.next = s.incidents.next = 100000;
  s.pause = false;
  s.stock.wood = 5;
  s.stock.food = 200;
  s.weather = type === 'cooler' ? 'heat' : 'cold';
  s.tick = 10;
  s.research = { active:null, completed:['grid'], progress:{} };
  for (let y=-3; y<=4; y++) for (let x=-4; x<=4; x++) {
    const rim = (Math.abs(x) === 2 && Math.abs(y) <= 2) || (Math.abs(y) === 2 && Math.abs(x) <= 2);
    s.tiles[pos+x+W*y] = { type: !x && y === 2 ? 'door' : rim ? 'wall' : 'grass', variant:0 };
  }
  s.tiles[pos].type = type;
  for (const [i,c] of s.colonists.entries()) {
    c.from = c.pos = pos + 3*W + i;
    C.setDraft(s, c.id, true);
  }
  return { s:reload(s), W, pos };
}
const adjust = (s, pos, values, issuer = -1) => C.colonyCommand(s, issuer, { kind:'thermostat', pos, ...values });
const configure = (s,pos,mode,issuer = -1) => C.colonyCommand(s,issuer,{kind:'roomClimate',pos,mode});
function step(s, n = 1) {
  const meta = C.emptyMeta();
  for (let i=0; i<n; i++) assert.ok(C.advance(s, meta));
}

test('outdoor readings follow the clock, the season and the four-day forecast without consuming randomness', () => {
  const { s } = fixture('cooler');
  s.tick = 17*C.DAY + 18;
  const before = JSON.stringify(s);
  assert.equal(C.outsideTemperature(s), 40);
  assert.equal(JSON.stringify(s), before);
  const daily = C.settlementReport(s).outlook;
  assert.deepEqual(daily[1], { day:19, weather:'heat', low:26, high:40 });
  assert.equal(daily[2].weather, 'storm');
  s.tick += 24;
  assert.equal(C.outsideTemperature(s), 26);
  s.tick = 4*C.DAY - 1;
  assert.equal(C.settlementReport(s).outlook[1].weather, 'wind');
  step(s);
  assert.equal(s.weather, 'wind');
  s.tick = 17*C.DAY - 1;
  step(s);
  assert.equal(s.weather, 'heat');
  s.weather = 'clear';
  const warm = C.outsideTemperature(s);
  s.tick = 9*C.DAY;
  assert.ok(C.outsideTemperature(s) < warm);
});

for (const mapVersion of [1,3]) test('snow settles and melts after the sky clears, including across reload on map '+mapVersion,()=>{
  const {s}=fixture('heater',mapVersion);
  s.tick=3*C.DAY-1;
  s.weather='clear';
  const before=C.outsideTemperature(s);
  step(s);
  assert.equal(s.weather,'cold');
  assert.equal(C.seasonTransition(s).snow,0);
  assert.ok(Math.abs(C.outsideTemperature(s)-before)<1);
  step(s,8);
  const middle=C.seasonTransition(s);
  assert.equal(middle.sky,1);
  assert.equal(middle.air,.5);
  assert.ok(middle.snow>0 && middle.snow<.5);
  const stored=reload(s);
  assert.deepEqual(C.seasonTransition(stored),middle);
  assert.equal(C.outsideTemperature(stored),C.outsideTemperature(s));
  step(stored,12);
  assert.equal(C.seasonTransition(stored).snow,1);
  stored.tick=14*C.DAY-1;
  const frozen=C.outsideTemperature(stored);
  step(stored);
  assert.equal(stored.weather,'clear');
  assert.equal(C.seasonTransition(stored).snow,1);
  assert.ok(Math.abs(C.outsideTemperature(stored)-frozen)<1);
  step(stored,18);
  assert.equal(C.seasonTransition(stored).snow,.5);
  const thaw=reload(stored);
  assert.deepEqual(C.seasonTransition(thaw),C.seasonTransition(stored));
  step(thaw,18);
  assert.equal(C.seasonTransition(thaw).snow,0);
});

test('season clock is continuous through consecutive frosts, thaw, heat and year rollover',()=>{
  const {s}=fixture();
  for (const [days,sky] of [[13,'cold'],[14,'cold'],[17,'clear'],[19,'heat'],[28,'rain']]) {
    s.tick=days*C.DAY-1;
    s.weather=sky;
    let temp=C.outsideTemperature(s), cover=C.seasonTransition(s).snow;
    step(s);
    for (let i=0;i<38;i++) {
      if (i) step(s);
      const current=C.seasonTransition(s);
      assert.ok(Math.abs(C.outsideTemperature(s)-temp)<3.5);
      assert.ok(Math.abs(current.snow-cover)<.08);
      if (days===13) assert.equal(current.snow,1);
      const before=JSON.stringify(s.weatherShift);
      const next=C.seasonTransition(s,.5);
      assert.ok(next.snow>=Math.min(cover,current.snow) && next.snow<=Math.max(cover,current.snow));
      assert.equal(JSON.stringify(s.weatherShift),before);
      cover=current.snow;
      temp=C.outsideTemperature(s);
    }
  }
});

test('legacy weather saves and manual weather previews use the matching settled terrain',()=>{
  const s={tick:12,weather:'cold'};
  assert.equal(C.seasonTransition(s).snow,1);
  s.weatherShift={tick:0,from:'cold',to:'clear'};
  assert.equal(C.seasonTransition(s).snow,1);
  s.weather='clear';
  assert.ok(C.seasonTransition(s).snow<1);
  s.tick=0;
  s.weatherShift.tick=90;
  assert.equal(C.seasonTransition(s).snow,0);
});

for (const mapVersion of [1,3]) test('room heat, power reservations and a thermostat survive reload on map ' + mapVersion, () => {
  const { s, pos, W } = fixture('heater', mapVersion);
  const wood = s.stock.wood;
  assert.equal(C.deviceStatus(s, pos).target, 20);
  assert.equal(adjust(s, pos, {target:27}), false);
  assert.equal(adjust(s, pos, {enabled:1}), false);
  assert.equal(adjust(s, pos + W, {target:18}), false);
  assert.ok(adjust(s, pos, {target:18}));
  const initial = C.temperatureAt(s, pos);
  step(s);
  assert.ok(C.temperatureAt(s, pos) > initial && C.temperatureAt(s, pos) < 18);
  assert.equal(s.stock.wood, wood - 1);
  assert.equal(s.grid.charge, 5);
  const saved = reload(s);
  assert.deepEqual(C.deviceStatus(saved, pos), C.deviceStatus(s, pos));
  step(saved, 7);
  assert.equal(saved.grid.charge, 5);
  assert.equal(C.temperatureAt(saved, pos+1), 18);
  assert.equal(C.shelterAt(saved, pos+1), 'heated');
  assert.equal(C.temperatureAt(saved, pos+3*W), C.outsideTemperature(saved));
  assert.ok(adjust(saved, pos, {enabled:false}));
  step(saved);
  assert.ok(C.temperatureAt(saved, pos+1) < 18 && C.temperatureAt(saved, pos+1) > 10);
  assert.equal(saved.grid.charge, 5);
});

test('a primitive builder can install a hearth and move the remaining fuel without research', () => {
  const {s,pos} = fixture('grass');
  s.eraProgression = true;
  s.research.completed = [];
  s.stock.stone = 2;
  assert.ok(C.buildRestriction(s,'stove'));
  assert.equal(C.buildRestriction(s,'hearth'),'');
  assert.ok(C.setOrder(s,pos,'hearth'));
  const worker = s.colonists[0];
  worker.job = 'build';
  worker.pos = worker.from = pos-1;
  C.setDraft(s,worker.id,false);
  for (let i=0;i<30 && s.tiles[pos].type !== 'hearth';i++) step(s);
  assert.equal(s.tiles[pos].type,'hearth');
  assert.equal(s.stock.stone,0);
  C.setDraft(s,worker.id,true);
  step(s);
  assert.ok(C.isLit(s.tiles[pos]));
  assert.ok(configure(s,pos,'off'));
  const fuel = s.tiles[pos].fuel;
  assert.ok(fuel > 0);
  assert.ok(C.queueReinstall(s,pos,pos+1,0));
  C.setDraft(s,worker.id,false);
  for (let i=0;i<30 && s.tiles[pos+1].type !== 'hearth';i++) step(s);
  assert.equal(s.tiles[pos].fuel,undefined);
  assert.equal(s.tiles[pos+1].fireMode,'off');
  assert.equal(s.tiles[pos+1].fuel,fuel);
});

test('a strong fire warms the same winter room faster and costs more wood', () => {
  const {s,pos} = fixture('hearth');
  s.tick = 30;
  s.research.completed = [];
  const off = reload(s), high = reload(s);
  assert.equal(configure(s,pos,'open'),false);
  assert.ok(configure(off,pos,'off'));
  assert.ok(configure(high,pos,'high'));
  for (const world of [off,s,high]) step(world,16);
  assert.ok(C.temperatureAt(off,pos) < 0);
  assert.ok(C.temperatureAt(s,pos) >= 8 && C.temperatureAt(s,pos) < 13);
  assert.equal(C.temperatureAt(high,pos),18);
  assert.deepEqual([off,s,high].map(w=>w.stock.wood),[5,3,2]);
  assert.equal(C.shelterAt(s,pos),'heated');
  const restored = reload(high);
  assert.deepEqual(C.roomClimateControl(restored,pos),C.roomClimateControl(high,pos));
  assert.ok(configure(restored,pos,'off'));
  step(restored,3);
  assert.equal(restored.tiles[pos].fuel,high.tiles[pos].fuel);
  assert.ok(C.temperatureAt(restored,pos) < 18);
});

test('roof holes, wood reservations and later improvements also apply to solid fuel', () => {
  const {s,pos,W} = fixture('stove');
  s.tiles[pos].fuel = 0;
  s.stock.wood = 1;
  s.colonists[0].task = {job:'deliver',pos:pos+W,path:[pos+2*W,pos+W],input:{key:'wood',amount:1,virtual:true}};
  assert.match(C.roomClimateControl(s,pos).reason,/Нет свободных дров/);
  step(s);
  assert.equal(s.stock.wood,1);
  s.colonists[0].task = null;
  s.roofs = {[pos-W]:false};
  step(s);
  assert.equal(s.stock.wood,1);
  assert.match(C.roomClimateControl(s,pos).reason,/крышу/);
  delete s.roofs;
  const advanced = reload(s);
  advanced.research.completed.push('ironwork','steam');
  // Two connected floor areas put the brazier below its per-tick cap.
  for (const world of [s,advanced]) {
    for (let y=-2;y<=2;y++) for (let x=2;x<=4;x++) {
      world.tiles[pos+x+y*W] = {type: x===4 || Math.abs(y)===2 ? 'wall':'grass',variant:0};
    }
    step(world);
    assert.equal(world.stock.wood,0);
  }
  assert.equal(s.tiles[pos].fuel,10);
  assert.equal(advanced.tiles[pos].fuel,14);
  assert.ok(C.temperatureAt(advanced,pos) > C.temperatureAt(s,pos));
});

test('night ventilation and masonry buffer heat without power or opening the door to traffic', () => {
  const {s,pos,W} = fixture('grass');
  s.tick = 17*C.DAY + 23;
  s.weather = 'heat';
  s.research.completed = [];
  const door = pos+2*W;
  const open = reload(s), night = reload(s);
  assert.equal(configure(s,door,'high'),false);
  assert.ok(configure(open,door,'open'));
  assert.ok(configure(night,door,'night'));
  const stone = reload(night), shutters = reload(night);
  shutters.research.completed.push('guilds');
  for (const cell of C.temperatureSurvey(stone).roomAt(pos).cells) stone.tiles[cell].type = 'stoneFloor';
  for (const world of [s,open,night,stone,shutters]) {
    for (let i=0;i<43;i++) {
      step(world);
      assert.ok(C.temperatureAt(world,pos) >= 26);
    }
    assert.equal(C.outsideTemperature(world),40);
    assert.ok(!world.tiles[door].doorOpen);
    assert.equal(world.stock.wood,5);
  }
  assert.ok(C.temperatureAt(open,pos) > C.temperatureAt(s,pos));
  assert.ok(C.temperatureAt(s,pos) > C.temperatureAt(night,pos) + 1);
  // An unlit fireplace must not be required for a closed room to retain cool night air.
  assert.ok(C.temperatureAt(s,pos) < 33);
  assert.ok(C.temperatureAt(stone,pos) < C.temperatureAt(night,pos));
  assert.ok(C.temperatureAt(shutters,pos) < C.temperatureAt(night,pos));
  const restored = reload(night);
  assert.equal(C.roomClimateControl(restored,door).mode,'night');
  assert.equal(C.temperatureAt(restored,pos),C.temperatureAt(night,pos));
  assert.ok(configure(restored,door,'closed'));
  assert.equal(restored.tiles[door].ventMode,undefined);
});

test('a cooler protects its room, tired people prefer shade and a hole stops cooling', () => {
  const { s, pos, W } = fixture('cooler');
  const [outside, inside, tired] = s.colonists;
  inside.pos = inside.from = pos+1;
  step(s, 4);
  assert.equal(C.temperatureAt(s, pos-W), 24);
  assert.ok(C.outsideTemperature(s) > 35);
  inside.energy = outside.energy = tired.energy = 50;
  inside.mood = outside.mood = 50;
  C.setDraft(s, tired.id, false);
  step(s);
  assert.ok(inside.energy > outside.energy);
  assert.ok(inside.mood > outside.mood);
  assert.equal(tired.task?.job, 'shelter');
  assert.equal(C.temperatureAt(s, tired.task.pos), 24);
  assert.match(C.decisionReason(s, tired), /прохладу/);
  s.roofs = { [pos-W]: false };
  const charge = s.grid.charge;
  step(s, 5);
  assert.equal(s.grid.charge, charge);
  assert.match(C.deviceStatus(s, pos).reason, /крышу/);
  assert.equal(C.temperatureAt(s, pos-W), C.outsideTemperature(s));
  assert.ok(C.temperatureAt(s, pos+1) > 32);
  s.tiles[pos-2].type = 'grass';
  assert.match(C.deviceStatus(s, pos).reason, /стены/);
  assert.equal(C.temperatureAt(s, pos), C.outsideTemperature(s));
});

test('wind and a held exterior door raise heat loss, and two thermostats never fight', () => {
  const { s, pos, W } = fixture();
  s.tiles[pos+1].type = 'cooler';
  assert.ok(adjust(s,pos,{target:26}));
  assert.ok(adjust(s,pos+1,{target:19}));
  step(s, 8);
  assert.equal(C.temperatureAt(s,pos), 19);
  assert.equal(s.tiles[pos+1].paidUntil, undefined);
  assert.match(C.deviceStatus(s,pos).reason,/ограничивает/);
  assert.ok(adjust(s,pos,{enabled:false}));
  s.weather = 'wind';
  const open = reload(s);
  Object.assign(open.tiles[pos+2*W], {doorOpen:true, doorHold:true});
  step(open); step(s);
  assert.ok(C.deviceStatus(open, pos).draft);
  assert.ok(C.temperatureAt(open,pos) < C.temperatureAt(s,pos));
});

test('only the owner can tune an appliance and pay for its power', () => {
  const { s, pos } = fixture('cooler', 1, 2);
  const bot = C.colonies(s)[1];
  bot.autoColony = false;
  bot.research = {completed:['grid'], progress:{}, active:null};
  bot.grid = {line:null, charge:4, batches:0};
  s.tiles[pos].colony = C.colonyId(bot);
  assert.equal(adjust(s,pos,{target:20}), false);
  assert.ok(adjust(s,pos,{target:20},C.colonyId(bot)));
  step(s);
  assert.equal(bot.grid.charge, 3);
  assert.equal(s.grid, undefined);
});

test('a powerless heater cannot spend reserved wood and can run from the station without a workshop', () => {
  const { s, pos } = fixture();
  s.stock.wood = 1;
  s.colonists[0].task = {job:'deliver', input:{key:'wood',amount:1,virtual:true}};
  assert.match(C.deviceStatus(s,pos).reason, /Нет энергии/);
  s.colonists[0].task = null;
  s.stock.wood = 0;
  step(s);
  assert.equal(s.tiles[pos].running, undefined);
  assert.equal(s.grid.charge, 0);
  s.research.completed.push('atomic');
  step(s);
  assert.equal(s.grid.charge, 2);
  assert.equal(s.tiles[pos].running, true);
});

const policy = (s, values, issuer = -1) => C.colonyCommand(s, issuer, { kind:'power', ...values });
test('a heater and a workshop compete for the same last two units on a production tick', () => {
  const { s, pos } = fixture();
  s.grid = { installed:true, line:'blocks', charge:2, batches:0 };
  s.stock.stone = 8;
  s.tiles[pos+4].type = 'stonecutter';
  s.tick = 15;
  const other = reload(s);
  assert.equal(policy(s,{priority:'flight'}), false);
  assert.equal(policy(s,{fuelMode:'free'}), false);
  assert.ok(policy(other,{priority:'industry'}));
  assert.equal(C.industryStatus(other).reason, '');
  step(s); step(other);
  assert.equal(s.grid.charge,1);
  assert.equal(s.grid.meter.climate,1);
  assert.equal(s.grid.batches,0);
  assert.equal(s.stock.stone,8);
  assert.equal(other.grid.batches,1);
  assert.equal(other.grid.meter.industry,2);
  assert.equal(other.grid.charge,0);
  assert.equal(other.tiles[pos].running,undefined);
  assert.match(C.deviceStatus(other,pos).reason,/Постройте/);
  assert.equal(other.stock.wood,5);
  assert.deepEqual(C.gridStatus(reload(other)),C.gridStatus(other));
});

test('the first generator replaces legacy supply, needs fuel, and stays gone after dismantling', () => {
  const { s, pos } = fixture('grass');
  s.stock.copper = 3;
  assert.ok(C.gridStatus(s).legacy);
  assert.equal(C.canPlace(s,pos,'battery'),false);
  assert.equal(C.canPlace(s,pos,'powerStation'),false);
  assert.ok(C.setOrder(s,pos,'generator'));
  const c = s.colonists[0];
  c.job = 'build'; c.pos = c.from = pos-1;
  C.setDraft(s,c.id,false);
  for (let i=0;i<35 && s.tiles[pos].type !== 'generator';i++) step(s);
  assert.equal(s.tiles[pos].type,'generator');
  assert.equal(s.stock.copper,0);
  assert.equal(C.gridStatus(s).legacy,false);
  assert.equal(s.grid.charge,0);
  assert.ok(policy(s,{fuelMode:'reserve'}));
  step(s);
  assert.equal(s.stock.wood,4);
  assert.equal(s.grid.charge,6);
  const saved = reload(s);
  step(saved,7);
  assert.equal(saved.grid.charge,6);
  step(saved);
  assert.equal(saved.grid.charge,12);
  assert.equal(saved.stock.wood,3);
  assert.ok(policy(saved,{fuelMode:'off'}));
  saved.grid.charge = 0;
  step(saved,8);
  assert.equal(saved.stock.wood,3);
  assert.ok(C.setOrder(saved,pos,'dismantle'));
  for (let i=0;i<35 && saved.tiles[pos].type === 'generator';i++) step(saved);
  assert.equal(C.gridStatus(saved).generators,0);
  assert.equal(C.gridStatus(reload(saved)).legacy,false);
  assert.equal(saved.tiles[pos].fueledAt,undefined);
});

test('a real station fills batteries without fuel and removing storage sheds overflow', () => {
  const { s, pos } = fixture('powerStation',3);
  s.research.completed.push('computing','atomic');
  s.tiles[pos+1].type = 'battery';
  s.grid = { installed:true, charge:11, line:null, batches:0 };
  const saved = reload(s);
  step(saved,2);
  assert.equal(C.gridStatus(saved).capacity,24);
  assert.equal(saved.grid.charge,14);
  step(saved,16);
  assert.equal(saved.grid.charge,24);
  assert.equal(saved.grid.meter.generated,13);
  assert.equal(saved.stock.wood,5);
  assert.ok(C.setOrder(saved,pos+1,'dismantle'));
  const c = saved.colonists[0];
  c.job = 'build'; c.pos = c.from = pos+1+C.forMap(3).W;
  C.setDraft(saved,c.id,false);
  for (let i=0;i<35 && saved.tiles[pos+1].type === 'battery';i++) step(saved);
  assert.equal(C.gridStatus(saved).capacity,12);
  assert.equal(saved.grid.charge,12);
});

test('two camps have independent generation, reserves and dispatch policies', () => {
  const { s, pos } = fixture('heater',1,2);
  const bot = C.colonies(s)[1], id = C.colonyId(bot);
  bot.autoColony = false;
  bot.research = {completed:['grid','computing'], progress:{}, active:null};
  bot.stock.wood = 2;
  s.grid = { installed:true, charge:0, line:null, batches:0 };
  Object.assign(s.tiles[pos+1],{type:'generator',colony:id});
  Object.assign(s.tiles[pos-1],{type:'battery',colony:id});
  assert.ok(policy(s,{fuelMode:'reserve',priority:'industry'},id));
  step(s);
  assert.equal(C.gridStatus(s).capacity,12);
  assert.equal(C.gridStatus(bot).capacity,24);
  assert.equal(C.gridStatus(s).priority,'climate');
  assert.equal(s.grid.charge,0);
  assert.equal(s.stock.wood,5);
  assert.equal(s.tiles[pos].running,undefined);
  assert.equal(bot.grid.charge,6);
  assert.equal(bot.stock.wood,1);
});

test('an internal door transfers heat between sealed volumes and an empty room retains it after closing', () => {
  const { s, W, pos } = fixture('stove');
  const right = pos+4, door = pos+2;
  for (let y=-2;y<=2;y++) for (let x=-1;x<=2;x++) {
    s.tiles[right+x+y*W] = {type: x===2 || Math.abs(y)===2 ? 'wall' : 'grass',variant:0};
  }
  s.tiles[door] = {type:'door',variant:0};
  assert.equal(configure(s,door,'night'),false);
  assert.equal(C.roomClimateControl(s,door),null);
  const shut = reload(s);
  Object.assign(s.tiles[door], {doorOpen:true,doorHold:true});
  const open = reload(s);
  step(shut); step(open);
  assert.equal(C.temperatureSurvey(open).roomAt(right).draft,false);
  assert.ok(C.temperatureAt(open,right) > C.temperatureAt(shut,right));
  assert.ok(C.temperatureAt(open,pos) < C.temperatureAt(shut,pos));
  const saved = reload(open);
  assert.equal(C.temperatureAt(saved,right),C.temperatureAt(open,right));
  Object.assign(saved.tiles[door], {doorOpen:false,doorHold:false});
  step(saved); step(shut);
  assert.ok(C.temperatureAt(saved,right) > C.temperatureAt(shut,right));
  for (const [cell,air] of [[pos,24],[right,8]]) {
    Object.assign(s.tiles[cell],{type:'heater',air,thermostat:{enabled:false,target:22}});
  }
  const two = reload(s);
  step(two);
  assert.ok(two.tiles[pos].air < 21 && two.tiles[right].air > 10);
  assert.equal(two.grid,undefined);
  Object.assign(s.tiles[pos],{type:'heater',air:26,thermostat:{enabled:true,target:26}});
  s.tiles[right] = {type:'bed',variant:0};
  const bedroom = reload(s);
  step(bedroom,8);
  assert.ok(C.temperatureAt(bedroom,right) >= 8);
  assert.equal(C.shelterAt(bedroom,right),'heated');
  assert.deepEqual(C.heatedBeds(bedroom),[right]);
});

for (const physical of [false, true]) test('one hundred residents share 25 powered rooms through a hot day and a reload · ' +
  (physical ? 'stations and batteries' : 'legacy supply'), () => {
  const { district } = require('./population.cjs');
  let s = district();
  const { W, H } = C.forMap(s.mapVersion), camp = C.campPosition(s);
  const side = Math.floor(camp / W) > H/2 ? -1 : 1;
  const devices = [];
  s.research = {completed:['grid'], active:null, progress:{}};
  if (physical) {
    s.grid = {installed:true,line:null,charge:0,batches:0,fuelMode:'off'};
    s.research.completed.push('computing','atomic');
  }
  s.tick = 17*C.DAY;
  s.weather = 'heat';
  for (let i=0; i<25; i++) {
    const pos = camp + (i%5-2)*6 + side*W*(18+Math.floor(i/5)*6);
    for (let y=-2; y<=2; y++) for (let x=-2; x<=2; x++) {
      const rim = Math.abs(x) === 2 || Math.abs(y) === 2;
      s.tiles[pos+x+y*W] = { type: !x && y===-2*side ? 'door' : rim ? 'wall' : 'grass', variant:0 };
    }
    s.tiles[pos].type = 'cooler';
    if (physical && i < 7) s.tiles[pos+3] = {type:i<5 ? 'powerStation' : 'battery',variant:0};
    devices.push(pos);
    for (const [j,offset] of [1,-1,W,-W].entries()) {
      const c = s.colonists[i*4+j];
      c.pos = c.from = pos+offset;
    }
  }
  s = reload(s);
  for (let i=0; i<C.DAY; i++) {
    if (i===16) s = reload(s);
    step(s);
    while (s.offers.length) assert.ok(C.pick(s, s.offers[0].cards[0]));
    C.takeEffects(s);
    if (i===17) {
      const air = C.temperatureSurvey(s);
      assert.equal(air.outdoor, 40);
      assert.equal(new Set(devices.map(air.roomAt)).size, 25);
      assert.ok(devices.every(pos => air.read(pos) < 33 && s.tiles[pos].paidUntil > s.tick));
    }
  }
  assert.equal(C.living(s).length, 100);
  assert.ok(s.grid.charge >= 0);
  if (physical) {
    assert.equal(C.gridStatus(s).capacity,36);
    assert.equal(C.gridStatus(s).stations,5);
    assert.equal(s.grid.meter.wood,0);
  }
});

test('a builder installs and relocates a real heater with its settings but leaves the room air behind', () => {
  const { s, pos } = fixture('grass');
  s.weather = 'clear';
  s.stock.iron = 3;
  s.research.completed = [];
  assert.equal(C.setOrder(s,pos,'heater'), false);
  assert.equal(C.canPlace(s,pos,'cooler'), false);
  s.research.completed.push('grid');
  assert.ok(C.canPlace(s,pos,'cooler'));
  assert.ok(C.setOrder(s,pos,'heater'));
  const c = s.colonists[0];
  c.job = 'build';
  c.pos = c.from = pos-1;
  C.setDraft(s,c.id,false);
  for (let i=0;i<30 && s.tiles[pos].type !== 'heater';i++) step(s);
  assert.equal(s.tiles[pos].type, 'heater');
  assert.equal(s.stock.iron, 0);
  assert.ok(adjust(s,pos,{target:23,enabled:false}));
  assert.ok(C.queueReinstall(s,pos,pos+1,0));
  for (let i=0;i<25 && s.tiles[pos+1].type !== 'heater';i++) step(s);
  assert.deepEqual(s.tiles[pos+1].thermostat, {target:23,enabled:false});
  assert.equal(s.tiles[pos].air, undefined);
  assert.equal(s.tiles[pos].thermostat, undefined);
});
