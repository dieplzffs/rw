const { test,before,after }=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {chromium,webkit,devices}=require('playwright');
const {writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const preview=require('../preview.cjs');
const server=preview();
let url;
before(async()=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  url='http://127.0.0.1:'+server.address().port;
});
after(()=>server.close());

async function scene(t,engine,desktop) {
  const browser=await engine.launch();
  const {defaultBrowserType,...phone}=devices['iPhone 13'];
  const page=await browser.newPage(desktop ? {viewport:{width:1180,height:790}} : phone);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  t.after(async()=>{ await browser.close(); assert.deepEqual(errors,[]); });
  await page.goto(url);
  return page;
}

function example(desktop) {
  const C=Colony.forMap(1), A=ColonyArt, B=ColonyCombat;
  const s=C.create(711,undefined,{scenario:'pioneers',mapVersion:1,colonyCount:1});
  const mid=C.home, at=(x,y)=>mid+x+y*C.W;
  s.visionEnabled=false;
  s.tick=12; s.speed=1; s.weather='clear';
  s.piles=[]; s.stacks=[];
  for(let y=-4;y<=5;y++) for(let x=-5;x<=5;x++) {
    if (Math.abs(x)+Math.abs(y)<8) s.tiles[at(x,y)]={type:'grass',biome:'meadow',variant:0};
  }
  const [first,second,third]=s.colonists;
  function place(actor,pos,gear) {
    Object.assign(actor,{pos,from:pos,gear,facing:1});
  }
  place(first,at(-1,-2),'pike');
  place(second,at(0,1),'buckler');
  place(third,at(-2,4),'sling');
  const enemy=(id,kind,pos)=>({kind,id,pos,from:pos,facing:-1,threat:true,hp:C.species[kind].hp});
  const raider=enemy(9,'raider',at(1,-2));
  raider.appearance={...third.appearance};
  const wolf=enemy(8,'wolf',at(1,1));
  const boar=enemy(7,'boar',at(2,4));
  s.animals=[raider,wolf,boar];
  for (const [i,c] of s.colonists.entries()) c.defense={target:s.animals[i].id,ranged:i===2};
  const canvas=document.createElement('canvas');
  canvas.id='world';
  canvas.width=desktop?720:390; canvas.height=desktop?664:428;
  const scale=desktop ? 2.45 : 390/258;
  const view={scale,min:.1,x:canvas.width/2-(mid%C.W+.5)*A.T*scale,
    y:canvas.height/2-(Math.floor(mid/C.W)+1.08)*A.T*scale};
  const shot=(attacker,target,extra={})=>({kind:'meleeHit',actor:target.id,attacker:attacker.id,pos:target.pos,
    also:[attacker.pos],damage:4,label:'−4',...extra});
  const blows=[shot(first,raider,{critical:true,damage:6}),
    {kind:'counter',actor:second.id,attacker:wolf.id,pos:second.pos,also:[wolf.pos],blocked:true,label:'Блок!'},
    shot(third,boar,{sling:true})];
  const prep=blows.map(e=>({kind:'windup',actor:e.attacker,hostile:e.kind==='counter',ranged:e.sling,
    pos:e.also[0],also:[e.pos]}));
  window.combatFrame=(ms,mode='clear',reduce=false,scene='duels')=>{
    s.tick=mode==='night'?34:12;
    s.weather=mode==='storm'?'storm':'clear';
    const group=ms<0?prep:blows;
    let effects=group.map(e=>B.stage(e,ms<0?-650*C.gameTimeScale:0,C,s,group,reduce));
    if (scene==='fall') {
      const fallen={kind:raider.kind,appearance:raider.appearance,facing:-1};
      effects[0].fallen=fallen;
      s.animals=[wolf,boar];
    }
    if (scene==='heal') {
      third.gear='staff';
      const cast={kind:'heal',actor:third.id,also:[third.pos],pos:second.pos,staff:true,restored:7};
      effects=[B.stage(cast,0,C,s,[cast],reduce)];
    }
    const now=ms*C.gameTimeScale;
    A.render(canvas,s,view,now,1,null,null,null,[],[],effects,reduce,'story',{lighting:true,ambientTime:0,ambientMotion:false});
    return canvas.toDataURL();
  };
}

for(const [engine,desktop] of [[chromium,false],[webkit,true]]) test(engine.name()+' draws stagger, parry, flight, healing and a falling raider',async t=>{
  const page=await scene(t,engine,desktop);
  await page.evaluate(example,desktop);
  const capture=async (tag,...params)=>{
    const data=await page.evaluate(args=>window.combatFrame(...args),params);
    if(process.env.AMBER_SCREENSHOTS) writeFileSync(join(tmpdir(),'amber_fight_'+(desktop?'desktop_':'')+tag+'.png'),Buffer.from(data.split(',')[1],'base64'));
    return data;
  };
  const ready=await capture('ready',-130);
  const thrust=await capture('thrust',105);
  const hit=await capture('hit',194);
  const flight=await capture('flight',294);
  const recover=await capture('settle',490);
  assert.equal(new Set([ready,thrust,hit,flight,recover]).size,5);
  await capture('night',194,'night');
  await capture('storm',200,'storm');
  const still=await capture('still',185,'clear',true);
  assert.ok(still===await capture('still2',239,'clear',true),'reduced motion holds a still pose');
  await capture('fall',338,'clear',false,'fall');
  await capture('heal',265,'clear',false,'heal');
});

test('a live game delivers exactly one release and one impact for a moving target at 6×',async t=>{
  const C=require('../Colony/Web/sim.js').forMap(1);
  const s=C.create(711,undefined,{scenario:'pioneers',mapVersion:1,colonyCount:1});
  // This rabbit moves on even ticks. The first shot resolves on tick 4.
  s.tick=1; s.speed=6;
  for(let i=-1;i<=5;i++) s.tiles[C.home+i]={type:'grass',variant:0};
  const shooter=s.colonists[0];
  Object.assign(shooter,{gear:'sling',pos:C.home,from:C.home});
  const rabbit=s.animals.find(a=>a.kind==='rabbit');
  rabbit.pos=rabbit.from=rabbit.origin=C.home+3;
  s.animals=[rabbit];
  s.colonists[1].pos=s.colonists[1].from=C.home-C.W;
  s.colonists[2].pos=s.colonists[2].from=C.home+C.W;
  s.visionEnabled=true;
  const ordered=C.orderAttack(s,[shooter.id],rabbit.id);
  assert.equal(ordered,1);
  const page=await scene(t,chromium,false);
  await page.addInitScript(saved=>{
    localStorage.setItem('amber-hollow-v1',JSON.stringify(saved));
    window.shotSounds=[];
    let audio;
    Object.defineProperty(window,'ColonySound',{configurable:true,get:()=>audio,set:value=>{
      const create=value.create;
      audio={create(...args){
        const mixer=create(...args), play=mixer.playEffect;
        mixer.playEffect=(key,level)=>{
          if (['sling','meleeHit'].includes(key)) window.shotSounds.push(key);
          play(key,level);
        };
        return mixer;
      }};
    }});
  },{state:s,meta:C.emptyMeta(),settings:{sound:true,music:false}});
  await page.reload();
  await page.evaluate(()=>{
    const render=ColonyArt.render;
    window.shotFrames=[];
    ColonyArt.render=(...args)=>{
      const [,state,,now,,,,,,,effects]=args;
      const shot=effects.find(e=>e.sling);
      if (shot) {
        const animal=state.animals.find(a=>a.id===shot.actor);
        window.shotFrames.push({age:ColonyCombat.sinceHit(shot,now),moved:animal.from!==animal.pos,
          sounds:[...window.shotSounds]});
      }
      render(...args);
    };
  });
  await page.locator('#play').tap();
  await page.waitForFunction(()=>window.shotFrames.some(f=>f.age>150));
  const frames=await page.evaluate(()=>window.shotFrames);
  assert.ok(frames.some(f=>f.moved && f.age<0));
  assert.ok(frames.every(f=>f.age>=0 || !f.sounds.includes('meleeHit')));
  assert.deepEqual(frames.at(-1).sounds,['sling','meleeHit']);
});
