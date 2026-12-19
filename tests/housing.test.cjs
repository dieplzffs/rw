const { test } = require('node:test');
const assert = require('node:assert/strict');
const Sim = require('../Colony/Web/sim.js');

function camp(mapVersion = 1) {
  const C = Sim.forMap(mapVersion), meta = C.emptyMeta();
  const s = C.create(711, meta, { mapVersion, scenario:'pioneers', colonyCount:1 });
  const start = C.campPosition(s);
  for (let dy = -6; dy <= 6; dy++) for (let dx = -8; dx <= 8; dx++) {
    s.tiles[start + dy*C.W + dx] = { type:'grass', variant:0 };
  }
  s.pause = false;
  return { C, s, start, meta };
}

function room(C, s, corner, door = true) {
  const floor = [];
  for (let y=0; y<4; y++) for (let x=0; x<4; x++) {
    const pos = corner + x + y*C.W;
    if (x && x<3 && y && y<3) floor.push(pos);
    else s.tiles[pos].type = door && y===1 && x===0 ? 'door' : 'wall';
  }
  return floor;
}

for (const version of [1,3]) test('a wall with a trapped berry bush cannot block new housing · map '+version,()=>{
  const {C,s,start,meta}=camp(version);
  const corner=start+4;
  s.tiles[corner]={type:'grass',variant:5,order:'clearPlants',afterCut:'wall'};
  for (const cell of [corner+1,corner-1,corner-C.W,corner+C.W]) s.tiles[cell].type='wall';
  const world=Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(world);
  world.stock.wood=140;
  world.stock.food=100;
  world.tick=8;
  world.pause=false;
  const order=()=>C.constructionQueue(world,true).find(site=>site.pos===corner);
  assert.equal(order().blocked,'access');
  assert.equal(order().clearing,true);
  assert.ok(C.setAutoColony(world,true));
  assert.ok(C.advance(world,meta));
  assert.ok(C.constructionQueue(world).some(site=>site.type==='door'));
  assert.equal(world.tiles[corner].order,'clearPlants');
  assert.equal(order().urgent,false);
});

test('a dormitory on a peninsula opens towards camp when the default entrance faces water',()=>{
  const {C,s,start,meta}=camp();
  const at=(x,y)=>start+x+C.W*y;
  for(let y=-10;y<=10;y++) for(let x=-10;x<=10;x++) s.tiles[at(x,y)]={type:'water',variant:0};
  for(let y=-3;y<=3;y++) for(let x=-3;x<=3;x++) s.tiles[at(x,y)]={type:'grass',variant:0,stockpile:true};
  for(let y=-3;y<=1;y++) for(let x=-3;x<=-1;x++) s.tiles[at(x,y)]={type:'field',variant:0,fieldCrop:'roots'};
  s.tiles[at(0,-2)]={type:'kitchen',variant:0};
  // The only free 4 by 5 plot is on the east bank.
  for(let y=0;y<5;y++) for(let x=4;x<8;x++) s.tiles[at(x,y)]={type:'grass',variant:0};
  s.stock.food=100;
  s.stock.wood=140;
  s.tick=8;
  s.animals=[];
  for (const [i,c] of s.colonists.entries()) c.pos=c.from=start+i;
  assert.ok(C.setAutoColony(s,true));
  assert.ok(C.advance(s,meta));
  const sites=C.constructionQueue(s);
  assert.deepEqual(sites.filter(site=>site.type==='door').map(site=>site.pos),[at(4,2)]);
  assert.equal(sites.filter(site=>site.type==='wall').length,13);
});

test('frontier job access follows a sealed room opening and closing without losing nearby routes',()=>{
  const {C,s,start}=camp(3);
  const corner=start+3;
  const [inside]=room(C,s,corner,false);
  const entrance=corner+C.W;
  const outside=start-4;
  s.tiles[inside].order='floor';
  s.tiles[outside].order='floor';
  // Rebuild the navigation indices just as loading a player's save does.
  const world=Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(world);
  const access=()=>{
    const orders=C.constructionQueue(world,true);
    assert.notEqual(orders.find(site=>site.pos===outside).blocked,'access');
    return orders.find(site=>site.pos===inside).blocked;
  };
  assert.equal(access(),'access');
  for (const type of ['door','wall','door']) {
    world.tiles[entrance].type=type;
    // The public route query refreshes edited terrain on frontier maps.
    C.findPath(world,start,start+30*C.W);
    assert.equal(access()==='access',type==='wall');
  }
});

for (const map of [1,3]) test('an unreachable corner cannot hold an entire roofed dormitory hostage after reload · map ' + map, () => {
  const { C, s, start, meta } = camp(map);
  const corner = start + 3;
  s.bunkRoom = room(C, s, corner);
  const rock = corner + 3 + 3*C.W;
  s.tiles[rock] = { type:'rock', order:'mineRock', afterCut:'wall', urgent:true };
  s.tiles[rock + 1].type = s.tiles[rock + C.W].type = 'rock';
  assert.ok(C.setAutoColony(s, true));
  const loaded = Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(loaded);
  loaded.pause = false;
  const order = () => C.constructionQueue(loaded, true).find(site => site.pos === rock);
  assert.equal(order().blocked, 'access');
  assert.equal(C.shelters(loaded), 0);
  assert.ok(C.housingStatus(loaded).space);
  assert.ok(C.advance(loaded, meta));
  assert.equal(C.shelters(loaded), 1);
  assert.equal(order().blocked, 'access');
  assert.equal(loaded.tiles[rock].afterCut, 'wall');
  assert.equal(loaded.tiles[rock].type, 'rock');
});

test('the forecast separates children, special beds, missing roofs, blocked doors and bed upgrades', () => {
  const { C, s, start } = camp();
  const [closed] = room(C,s,start + 4,false);
  s.tiles[closed].type = 'bed';
  s.tiles[start - 5].type = 'bed';
  s.tiles[start - 4] = {type:'bed', medical:true};
  s.tiles[start - 3] = {type:'bed', forPrisoners:true};
  s.children = [{name:'Лада', mentor:s.colonists[0].id}];
  const [mat, spare] = room(C,s,start - 7 - C.W*5);
  assert.ok(C.setOrder(s, mat, 'sleepSpot', 0));
  assert.ok(C.setOrder(s, mat, 'bed', 0));
  assert.ok(C.setOrder(s, spare, 'bed', 0));
  assert.ok(C.setOrder(s, start + 2, 'bed', 0));
  const r = C.settlementReport(s), status = C.housingStatus(s,r);
  assert.equal(r.bedDemand, r.occupied + 1);
  assert.equal(r.beds, 1);
  assert.equal(r.bedsQueued, 2);
  assert.equal(r.coveredQueued, 1);
  assert.equal(status.missing, r.occupied);
  assert.deepEqual(status.inaccessible, [closed]);
  assert.deepEqual(status.outdoor, [start - 5]);
  assert.equal(status.space, undefined);
  assert.equal(C.campReadiness(s,r).outdoorBeds, 1);
});

test('a free pair needs two roofed cells, the right rotation, a path and no storage', () => {
  const { C, s, start } = camp();
  const right = start + 4;
  s.roofs = { [right]:true, [right - 1]:true };
  const expected = { pos:right, rotation:1 };
  assert.deepEqual(C.housingStatus(s).space, expected);
  s.tiles[right - 1].stockpile = true;
  assert.equal(C.housingStatus(s).space, undefined);
  delete s.tiles[right - 1].stockpile;
  s.roofs = { [right]:true };
  assert.equal(C.housingStatus(s).space, undefined);
  s.roofs = { [right]:true, [right - 1]:true };
  assert.ok(C.colonyCommand(s,-1,{kind:'place',cells:[right],type:'sleepSpot',rotation:1}));
  assert.equal(C.shelters(s),1);
  assert.equal(C.housingStatus(s).space,undefined);
});

test('the queue distinguishes no material, distant cargo, reservations, a delivery and a missing builder', () => {
  const { C, s, start } = camp();
  const pos = start + 3, worker = s.colonists[0];
  s.stacks = []; s.piles = []; s.stock.wood = 0;
  assert.ok(C.setOrder(s,pos,'bed'));
  const check = () => C.constructionQueue(s,true).find(site=>site.pos===pos);
  assert.equal(check().blocked,'shortage');
  s.piles.push({pos:start-7,key:'wood',amount:4});
  assert.equal(check().blocked,'haul');
  s.piles[0].pos = start-1;
  assert.equal(check().blocked,undefined);
  s.stacks = s.piles; s.piles = []; s.stock.wood = 4;
  worker.task = {job:'build', pos:start+6, path:[], input:{key:'wood',source:start-1,stored:true,amount:4}};
  for (const other of s.colonists.slice(1)) C.setWorkPriority(s,other.id,'build',1);
  assert.equal(check().blocked,'supply');
  worker.task.pos = pos;
  assert.equal(check().worker,worker.id);
  assert.equal(check().blocked,undefined);
  worker.task = null;
  for (const person of s.colonists) C.setWorkPriority(s,person.id,'build',0);
  assert.equal(check().blocked,'builder');
});

test('a new amenity leaves the only working side of a research desk open', () => {
  const { C, s, start, meta } = camp();
  const desk = start + 3, side = desk + 1 + C.W;
  s.tiles[desk] = {type:'researchBench',rotation:0};
  s.tiles[desk+1] = {type:'buildingPart',partOf:desk};
  s.tiles[desk+1-C.W].type = 'wall';
  s.tiles[side+1].type = 'latrine';
  for (const pos of [start-3,start-4,start-5]) s.tiles[pos].type = 'hut';
  for (const [i,type] of ['hospitalBed','table','bench','shelf','kitchen','herbs'].entries()) s.tiles[start-3*C.W+i].type = type;
  s.stock.wood = 60; s.stock.food = 32;
  s.tick = 8;
  assert.equal(C.productionCell(s,desk),side);
  assert.ok(C.setAutoColony(s,true));
  assert.ok(C.advance(s,meta));
  const wash = C.constructionQueue(s).find(site => site.type==='washstand');
  assert.ok(wash);
  assert.notEqual(wash.pos,side);
  assert.equal(C.productionCell(s,desk),side);
});
