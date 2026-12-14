const {test}=require('node:test');
const assert=require('node:assert/strict');
const Sim=require('../Colony/Web/sim.js'), T=require('../Colony/Web/tutorial.js');
function opening(mapVersion,seed=711) {
  const C=Sim.forMap(mapVersion);
  const s=C.create(seed,undefined,{scenario:'pioneers',mapVersion,colonyCount:1});
  s.visionEnabled=true;
  C.prepareFactions(s);
  return {C,s};
}

test('the guide restores only known lessons and distinguishes skips from real progress',()=>{
  const progress=T.restore({current:'other',status:'invalid',done:['bad'],skipped:[null]});
  assert.deepEqual(progress,T.restore());
  progress.status='active';
  T.advance(progress,true);
  T.advance(progress);
  const loaded=T.restore(JSON.parse(JSON.stringify(progress)));
  assert.equal(loaded.current,'wall');
  assert.deepEqual(loaded.done,['work']);
  assert.deepEqual(loaded.skipped,['person']);
  loaded.current='person';
  T.advance(loaded);
  assert.deepEqual(loaded.skipped,[]);
  loaded.current='camp';
  T.advance(loaded,true);
  assert.notEqual(loaded.status,'complete');
});

for (const mapVersion of [1,2,3]) test('ordinary commands complete the camp after real work on map '+mapVersion,()=>{
  const {C,s}=opening(mapVersion);
  const progress=T.restore({status:'active'});
  const check=events=>T.inspect(C,s,progress.current,events);
  const next=events=>{assert.ok(check(events).met,progress.current);T.advance(progress);};
  assert.ok(!check().met);
  next({person:true});
  assert.ok(!check().met);
  assert.ok(C.colonyCommand(s,-1,{kind:'work',person:s.colonists[2].id,job:'build',priority:1}));
  next();
  for(const {id,tool} of T.steps.filter(item=>item.tool)) {
    assert.equal(progress.current,id);
    const before=JSON.stringify([s.rng,s.stock,s.tiles]);
    const {cells}=check();
    assert.equal(JSON.stringify([s.rng,s.stock,s.tiles]),before);
    assert.ok(cells.length>0);
    assert.ok(cells.every(pos=>C.vision(s).visible[pos]));
    assert.equal(C.colonyCommand(s,-1,{kind:'place',type:tool,cells}),cells.length);
    next();
  }
  assert.equal(s.stock.wood,32);
  assert.equal(C.landingPlan(s).readyBeds,0);
  assert.equal(check().met,false);
  s.pause=false;
  next();
  next({temperature:true});
  assert.equal(check().met,false);
  const meta=C.emptyMeta();
  for(let i=0;i<140 && C.landingPlan(s).done!==3;i++) assert.ok(C.advance(s,meta));
  next();
  assert.ok(s.stock.wood<32);
  assert.equal(progress.status,'complete');
  assert.equal(progress.done.length,10);
});

test('a removed wall invalidates the entrance lesson and can be repaired after saving',()=>{
  const {C,s}=opening(3);
  const walls=T.inspect(C,s,'wall').cells;
  assert.equal(C.queuePlacement(s,walls,'wall'),14);
  assert.ok(C.setOrder(s,walls[4],null));
  const loaded=Sim.unpackState(JSON.parse(JSON.stringify(Sim.packState(s))));
  C.expandSave(loaded);
  assert.equal(T.inspect(C,loaded,'door').repair,'wall');
  assert.deepEqual(T.inspect(C,loaded,'wall').cells,[walls[4]]);
  C.queuePlacement(loaded,[walls[4]],'wall');
  assert.ok(T.inspect(C,loaded,'wall').met);
  assert.ok(!T.inspect(C,loaded,'door').met);
});

test('suggestions do not claim a foreign plot, stockpile, or unreachable terrain',()=>{
  const {C,s}=opening(1);
  const first=T.inspect(C,s,'wall').cells[0];
  s.tiles[first].colony=2;
  s.tiles[first].stockpile=true;
  assert.ok(!T.inspect(C,s,'wall').cells.includes(first));
  const camp=C.campPosition(s);
  for (let i=0;i<s.tiles.length;i++) if(i!==camp) s.tiles[i]={type:'water'};
  assert.deepEqual(T.inspect(C,s,'stockpile').cells,[]);
  assert.deepEqual(T.inspect(C,s,'wall').cells,[]);
});
