'use strict';
const assert = require('node:assert/strict');
const S = require('../Colony/Web/sim.js');

// Use the real union, stock accounting and navigation rebuild. A flat
// corridor keeps failures attributable to logistics rather than map hazards.
function joinedWorkshops(version=1,{warehouse=true,virtual=false}={}) {
  const C=S.forMap(version), meta=C.emptyMeta();
  const world=C.create(711,meta,{scenario:'pioneers',mapVersion:version,colonyCount:2});
  const other=C.colonies(world)[1], home=C.campPosition(world), station=C.campPosition(other);
  const dest=station+2;
  assert.ok(C.distance(home,station)>16);
  world.animals=[];
  world.outposts={};
  world.tiles=world.tiles.map(()=>({type:'grass',variant:0}));
  for (const seat of [world,other]) {
    seat.piles=[];
    seat.stacks=[];
    Object.assign(seat.stock,{food:100,wood:30,ironOre:0});
  }
  other.stance='allied';
  other.reputation=80;
  world.stock.ironOre=6;
  if (!virtual) {
    world.tiles[home].stockpile=true;
    world.stacks=[{pos:home,key:'ironOre',amount:6}];
  }
  world.tiles[station]={type:'smelter',variant:0,colony:other.id};
  if (warehouse) world.tiles[dest]={type:'grass',variant:0,stockpile:true,colony:other.id};
  assert.ok(C.factionAction(world,other.id,'unite'));
  const s=S.unpackState(JSON.parse(JSON.stringify(S.packState(world))));
  C.expandSave(s);
  s.research={completed:['grid'],progress:{}};
  s.tick=7;
  s.pause=false;
  s.threats.next=s.incidents.next=1e6;
  s.grid={line:null,charge:4,batches:0};
  assert.ok(C.colonyCommand(s,-1,{kind:'industry',line:'iron'}));
  for (const [i,c] of s.colonists.entries()) {
    c.pos=c.from=home+i;
    for (const key of Object.keys(C.workTypes)) C.setWorkPriority(s,c.id,key,key==='haul'?1:0);
  }
  return {C,s,meta,home,station,dest};
}
module.exports={joinedWorkshops};
