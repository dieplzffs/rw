const {test}=require('node:test');
const assert=require('node:assert/strict');
const {footprint,mesh}=require('../Colony/Web/roofs.js');
const C=require('../Colony/Web/sim.js').forMap(1);
const wall=t=>t==='door'||C.walls.includes(t);
const areaOf=field=>{
  let area=0, border=0, valleys=0, ridges=0;
  const {w,h}=field;
  mesh(field,{top:0,bottom:h,left:0,right:w},{
    face(side,[x,y],[u,v],[p,q]) {
      const cross=(u-x)*(q-y)-(v-y)*(p-x);
      assert.ok(cross>0,'projected triangles must never fold over');
      area+=cross/2;
    },
    eave(){border++},
    seam(ridge){ if(ridge) ridges++; else valleys++; }
  });
  return {area:Math.round(area),border,valleys,ridges};
};

test('a completed room spans the walls and the front door without adding any simulation tiles',()=>{
  const s=C.create(711,undefined,{scenario:'pioneers',mapVersion:1,colonyCount:1});
  const base=C.home;
  for(let y=0;y<4;y++) for(let x=0;x<5;x++) {
    s.tiles[base+y*C.W+x]={type:x===0 || x===4 || y===0 || y===3?'wall':'grass'};
  }
  s.tiles[base+3*C.W+2].type='door';
  const covered=C.indoorTiles(s);
  const old=covered.slice();
  const field=footprint(covered,s.tiles,s.roofs,C.W,C.H,wall);
  const {area,border,valleys}=areaOf(field);
  assert.equal(area,4*3*24*24);
  assert.equal(border,28);
  assert.equal(valleys,0);
  assert.deepEqual(covered,old);
  assert.equal(covered[base+3*C.W+2],false);
});

test('a dividing wall joins neighbouring rooms, while a deliberate opening cuts the seam',()=>{
  const tiles=[{}, {type:'stoneWall'}, {}];
  const covered=[true,false,true];
  const joined=areaOf(footprint(covered,tiles,{},3,1,wall));
  assert.equal(joined.area,3*24*24);
  assert.equal(joined.border,16);
  const uncovered=areaOf(footprint(covered,tiles,{1:false},3,1,wall));
  assert.equal(uncovered.area,2*24*24);
  assert.equal(uncovered.border,16);
});

test('an L roof joins at a valley, with no eave crossing the room',()=>{
  const field=footprint([true,true,true,false],Array(4).fill({}),{},2,2,wall);
  const {area,border,valleys,ridges}=areaOf(field);
  assert.equal(area,3*24*24);
  assert.equal(border,16);
  assert.ok(valleys>0);
  assert.ok(ridges>valleys);
});

test('all 512 three-by-three footprints preserve projected area and exposed edges, including internal holes',()=>{
  for(let mask=0;mask<512;mask++) {
    const covered=Array.from({length:9},(_,i)=>!!(mask&(1<<i)));
    const shape=areaOf(footprint(covered,Array(9).fill({}),{},3,3,wall));
    let edges=0;
    for(let i=0;i<9;i++) if(covered[i]) {
      if(i%3===0 || !covered[i-1]) edges++;
      if(i%3===2 || !covered[i+1]) edges++;
      if(!covered[i-3]) edges++;
      if(!covered[i+3]) edges++;
    }
    assert.equal(shape.border,edges*2,'mask '+mask);
    assert.equal(shape.area,covered.filter(Boolean).length*24*24,'mask '+mask);
  }
});

test('frontier roofs do not join across map borders and retain their ridges when clipped',()=>{
  const w=250;
  const covered=new Uint8Array(w*w), tiles=new Array(w*w).fill({});
  tiles[w]={type:'wall'};
  covered[w-1]=1;
  for(let y=74;y<125;y++) covered.fill(1,y*w+20,y*w+100);
  const field=footprint(covered,tiles,{},w,w,wall);
  assert.equal(field.maxDepth,51);
  assert.equal(field.depth[field.stride*3+1],0);
  const collect=(left,right)=>{
    const peaks=[];
    mesh(field,{top:95,bottom:105,left,right},{
      face(){},eave(){},seam(raised,a,b){
        if (raised && a[0]>=45*24 && a[0]<65*24) peaks.push([a,b]);
      }
    });
    return peaks;
  };
  const peaks=collect(0,250);
  assert.ok(peaks.length>0);
  assert.deepEqual(collect(44,66),peaks);
});
