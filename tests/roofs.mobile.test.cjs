const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {chromium,webkit,devices}=require('playwright');
const {once}=require('node:events');
const {writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const server=require('../preview.cjs')();
let url;
before(async()=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  url='http://127.0.0.1:'+server.address().port;
});
after(()=>server.close());

function village(desktop) {
  const C=Colony.forMap(1), A=ColonyArt;
  const s=C.create(711,undefined,{scenario:'pioneers',mapVersion:1,colonyCount:1});
  s.visionEnabled=false; s.animals=[]; s.stacks=[]; s.piles=[];
  const base=C.home-C.W*6-4;
  const at=(x,y)=>base+x+C.W*y;
  const put=(x,y,type,props)=>s.tiles[at(x,y)]={type,variant:0,biome:'meadow',...props};
  const actor=s.colonists[0];
  s.colonists=[actor];
  actor.pos=actor.from=at(4,4);
  for(let y=-2;y<=18;y++) for(let x=-2;x<=10;x++) put(x,y,'grass');
  function room(x,y,w,h,wall) {
    for(let i=0;i<w;i++) for(let j=0;j<h;j++) {
      if(!i || !j || i===w-1 || j===h-1) put(x+i,y+j,wall);
      else put(x+i,y+j,'grass',{floor:'floor'});
    }
    put(x+Math.floor(w/2),y+h-1,'door');
  }
  room(0,0,5,4,'wall');
  room(6,0,4,4,'stoneWall');
  put(1,1,'hearth',{fuel:4,fireMode:'high',burning:true});
  put(3,2,'bench');
  put(2,4,'path'); put(8,4,'path');
  room(0,6,9,4,'wall');
  room(0,8,5,5,'wall');
  for(let i=1;i<=3;i++) for(let j=8;j<=9;j++) put(i,j,'grass',{floor:'floor'});
  put(4,9,'wall'); put(7,9,'door'); put(7,10,'path');
  put(2,13,'path'); put(2,10,'table');
  s.roofs={[at(8,11)]:true};
  for(let x=0;x<8;x++) for(let y=14;y<=16;y++) if(x!==3) s.roofs[at(x,y)]=true;
  s.roofs[at(1,15)]=false;
  for(const [x,y] of [[-1,4],[5,0],[5,5],[9,9],[6,12],[9,14],[-1,13],[9,16]]) put(x,y,'tree');
  const canvas=document.createElement('canvas');
  canvas.id='world';
  canvas.width=desktop ? 960 : 390; canvas.height=desktop ? 698 : 690;
  const scale=desktop ? 2.45 : 390/258, size=A.T*scale;
  const view={x:canvas.width/2-(base%C.W+5)*size,y:(1-Math.floor(base/C.W))*size,min:.1,scale};
  const render=({tick=12,weather='clear',roofs=true,tool=null,target=null,inside=false,style='story',time=0,capture=true}={})=>{
    s.tick=tick; s.weather=weather;
    actor.pos=actor.from=inside?at(2,2):at(4,4);
    A.render(canvas,s,view,time,1,null,target,tool,[],[],[],true,style,
      {showRoofs:roofs,lighting:true,ambientTime:0,ambientMotion:false});
    if (capture) return canvas.toDataURL();
  };
  window.roofFixture={canvas,view,at,render,s,base};
}

for (const [engine,desktop] of [[chromium,false],[webkit,true]]) test(engine.name()+' paints the roofs of the village',async t=>{
  const browser=await engine.launch();
  const {defaultBrowserType,...phone}=devices['iPhone 13'];
  const page=await browser.newPage(desktop?{viewport:{width:1180,height:790}}:phone);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  t.after(async()=>{ await browser.close(); assert.deepEqual(errors,[]); });
  await page.goto(url);
  await page.evaluate(village,desktop);
  const capture=async(tag,args={})=>{
    const data=await page.evaluate(opts=>window.roofFixture.render(opts),args);
    if(process.env.AMBER_SCREENSHOTS) writeFileSync(join(tmpdir(),'amber_roof_'+(desktop?'desktop_':'')+tag+'.png'),Buffer.from(data.split(',')[1],'base64'));
    return data;
  };
  const day=await capture('day');
  const open=await capture('open',{roofs:false});
  assert.ok(day!==open);
  await capture('inside',{inside:true});
  await capture('plan',{tool:'removeRoof'});
  await capture('snow',{weather:'cold'});
  await capture('night',{tick:36});
  await capture('rain',{weather:'storm'});
  const stats=await page.evaluate(()=>{
    const {s,render,canvas,view,at}=window.roofFixture;
    const B=ColonyArt, C=Colony.forMap(1), unit=view.scale*B.T;
    const g=canvas.getContext('2d');
    const sample=(cell,opts)=>{
      render(opts);
      const x=Math.floor(view.x+(cell%C.W+.5)*unit),y=Math.floor(view.y+(Math.floor(cell/C.W)+.5)*unit);
      return g.getImageData(x-6,y-6,12,12).data;
    };
    const delta=(a,b)=>a.reduce((n,value,i)=>n+Math.abs(value-b[i]),0);
    const cell=at(3,2);
    const indoor=sample(cell,{roofs:false});
    const opaque=delta(indoor,sample(cell,{}));
    const selected=delta(indoor,sample(cell,{target:cell}));
    const build=delta(indoor,sample(cell,{tool:'roof'}));
    const styles=['valley','twilight'].map(style=>delta(sample(cell,{style,roofs:false}),sample(cell,{style})));
    const before=sample(cell,{});
    const old=s.roofs;
    s.roofs={...old,[cell]:false};
    const hole=sample(cell,{});
    s.roofs=old;
    const restored=sample(cell,{});
    const thumb=B.buildThumb('roof').getContext('2d');
    const painted=thumb.getImageData(0,0,64,68).data.filter((b,i)=>i%4===3 && b>0).length;
    return {opaque,selected,build,styles,opened:delta(hole,before),closed:delta(restored,before),painted};
  });
  assert.ok(stats.opaque>3500 && stats.styles.every(n=>n>3500),JSON.stringify(stats));
  assert.ok(stats.selected<stats.opaque*.15 && stats.build<stats.opaque*.6,JSON.stringify(stats));
  assert.ok(stats.opened>1500 && stats.closed<50,JSON.stringify(stats));
  assert.ok(stats.painted>400);
});

test('phone thaw keeps snow at dawn, then gradually uncovers both roofs and meadows', async t=>{
  const browser=await webkit.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(devices['iPhone 13']);
  await page.goto(url);
  await page.evaluate(village,false);
  const {samples,strip}=await page.evaluate(()=>{
    const {canvas,view,at,s,render}=window.roofFixture;
    const strip=document.createElement('canvas');
    strip.width=canvas.width*3; strip.height=canvas.height;
    const unit=ColonyArt.T*view.scale, {W}=Colony.forMap(1);
    const sample=cell=>{
      const x=Math.floor(view.x+(cell%W+.5)*unit);
      const y=Math.floor(view.y+(Math.floor(cell/W)+.5)*unit);
      const pixels=canvas.getContext('2d').getImageData(x-9,y-9,18,18).data;
      return pixels.reduce((sum,c,i)=>sum+(i%4===3 ? 0 : c),0)/(18*18*3);
    };
    // Hold sunlight and camera constant to isolate the change in snow cover.
    const tick=14*48+16;
    const samples=Array.from({length:37},(_,age)=>{
      s.weatherShift={tick:tick-age,from:'cold',to:'clear'};
      render({tick,capture:false});
      if (age%18===0) strip.getContext('2d').drawImage(canvas,canvas.width*age/18,0);
      return {grass:sample(at(3,5)),roof:sample(at(7,1))};
    });
    return {samples,strip:strip.toDataURL()};
  });
  if (process.env.AMBER_SCREENSHOTS) writeFileSync(join(tmpdir(),'amber_thaw.png'),Buffer.from(strip.split(',')[1],'base64'));
  for (const key of ['grass','roof']) {
    const values=samples.map(frame=>frame[key]);
    const range=values[0]-values.at(-1);
    assert.ok(range>20,JSON.stringify(values));
    // Individual drifts can melt early or late. No half-hour should remove a
    // whole drift, and after the haze lifts the snow should not return.
    assert.ok(values.every((v,i)=>!i || Math.abs(v-values[i-1])<range*.2),JSON.stringify(values));
    assert.ok(values.every((v,i)=>i<=8 || v<=values[i-1]+.5),JSON.stringify(values));
    assert.ok(values[18]>values.at(-1)+2 && values[18]<values[0]-2,JSON.stringify(values));
  }
});

test('large map keeps drifts aligned across chunk edges and fades the overview', async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(devices['iPhone 13']);
  await page.goto(url);
  const stats=await page.evaluate(()=>{
    const C=Colony.forMap(3), A=ColonyArt;
    const s=C.create(711,undefined,{scenario:'pioneers',mapVersion:3,colonyCount:1});
    s.visionEnabled=false; s.animals=[]; s.stacks=[]; s.piles=[];
    s.tick=14*48+16; s.weather='clear';
    const x=80,y=80;
    for (let j=y-12;j<y+12;j++) for (let i=x-12;i<x+12;i++) {
      s.tiles[j*C.W+i]={type:'grass',variant:0,biome:'meadow'};
    }
    const canvas=document.createElement('canvas'), g=canvas.getContext('2d',{willReadFrequently:true});
    canvas.width=320; canvas.height=480;
    function frame(age,scale,dx=0) {
      s.weatherShift={tick:s.tick-age,from:'cold',to:'clear'};
      const view={x:160+dx-x*A.T*scale,y:240-y*A.T*scale,scale,min:.05};
      // Allow the renderer to fill both halves of all four visible chunks.
      for (let i=0;i<(scale>1 ? 9 : 1);i++) {
        A.render(canvas,s,view,0,1,null,null,null,[],[],[],true,'story',
          {lighting:false,ambientMotion:false});
      }
      const r=scale>1 ? 80 : 24;
      return g.getImageData(160+dx-r,240-r,2*r,2*r).data;
    }
    const mean=p=>p.reduce((sum,c,i)=>sum+(i%4===2?c:0),0)*4/p.length;
    const snowy=frame(0,1.5), midway=frame(18,1.5), moved=frame(18,1.5,31), bare=frame(36,1.5);
    const avgDiff=midway.reduce((sum,v,i)=>sum+Math.abs(v-moved[i]),0)/midway.length;
    const alpha=midway.every((v,i)=>i%4!==3 || v===255);
    return {avgDiff,alpha,detail:[snowy,midway,bare].map(mean),overview:[0,18,36].map(age=>mean(frame(age,.16)))};
  });
  assert.ok(stats.alpha && stats.avgDiff<1,JSON.stringify(stats));
  for (const [cold,thaw,warm] of [stats.detail,stats.overview]) {
    assert.ok(cold>thaw+12 && thaw>warm+12,JSON.stringify(stats));
  }
});
