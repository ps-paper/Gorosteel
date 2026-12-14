import * as T from "three";
import { area, contains, floorY, maintenanceClearances, plant, stationFoundation, trenches, walkways } from "./casting-layout";
import type { FloorArea } from "./casting-layout";
import { industrialBox, industrialBoxes, industrialPlate, industrialRods, industrialSurface } from "./industrial-geometry";
import type { IndustrialBox, IndustrialRod } from "./industrial-geometry";

function splitFloor(bounds: FloorArea, regions: FloorArea[], inside: boolean) {
  const xs = [...new Set([bounds.x1, bounds.x2, ...regions.flatMap(r => [r.x1, r.x2])])].sort((a,b)=>a-b);
  const zs = [...new Set([bounds.z1, bounds.z2, ...regions.flatMap(r => [r.z1, r.z2])])].sort((a,b)=>a-b);
  const cells: FloorArea[] = [];
  for (let i=0; i<xs.length-1; i++) for(let j=0; j<zs.length-1; j++) {
    const x=(xs[i]+xs[i+1])/2, z=(zs[j]+zs[j+1])/2;
    if (contains(bounds, x, z) && regions.some(r=>contains(r,x,z)) === inside)
      cells.push(area(xs[i],xs[i+1],zs[j],zs[j+1]));
  }
  return cells;
}

export function createTrenchedFloor() {
  const bounds = area(-38,38,-83.5,21.5);
  const positions: number[] = [], uv: number[] = [], indices: number[] = [];
  for (const { x1,x2,z1,z2 } of splitFloor(bounds, trenches, false)) {
    const index=positions.length/3;
    for (const [x,z] of [[x1,z1],[x1,z2],[x2,z2],[x2,z1]]) {
      positions.push(x,floorY,z);
      uv.push((x-bounds.x1)/(bounds.x2-bounds.x1),(bounds.z2-z)/(bounds.z2-bounds.z1));
    }
    indices.push(index,index+1,index+2,index,index+2,index+3);
  }
  const slab=new T.BufferGeometry();
  slab.setAttribute("position",new T.Float32BufferAttribute(positions,3));
  slab.setAttribute("uv",new T.Float32BufferAttribute(uv,2));
  slab.setIndex(indices);
  slab.computeVertexNormals();
  return slab;
}

export function createAccessInfrastructure(root: T.Group, meshMarkings = false) {
  const highlight=industrialSurface(0x327151,.79);
  const amber=industrialSurface(0xa77730,.65,.08);
  const zinc=industrialSurface(0x7e9093,.51,.67);
  const dark=industrialSurface(0x333c3c,.76,.24);
  const paint=industrialSurface(0xb49c43,.56,.1);
  const concrete=industrialSurface(0x666862,.84,.04);
  const group = new T.Group();
  group.name = "작업자 통로 및 생산 정비 접근";
  root.add(group);
  const safety = new T.Group();
  safety.name = "안전 동선 검토 오버레이";
  safety.visible = false;
  group.add(safety);
  const ground = area(-18,18,-4.05,6.66);
  const paintRegions = (parent:T.Group, material:T.Material, zones:FloorArea[], holes:FloorArea[], y:number, name:string) => {
    const cells=splitFloor(ground,[...zones,...holes],true).filter(cell=>{
      const x=(cell.x1+cell.x2)/2,z=(cell.z1+cell.z2)/2;
      return zones.some(zone=>contains(zone,x,z)) && !holes.some(hole=>contains(hole,x,z));
    });
    industrialBoxes(parent,material,cells.map(({x1,x2,z1,z2})=>({
      at:[(x1+x2)/2,y,(z1+z2)/2],size:[x2-x1,.002,z2-z1],
    })),name);
  };
  // The SVG renderer needs mesh colors for markings because it does not run the floor shader.
  if (meshMarkings) {
    const green = industrialSurface(0x405f55, .86);
    paintRegions(group, green, [walkways.main], trenches, floorY + .002, "? ??? ??? ??");
    const { x1, x2, z1, z2 } = stationFoundation;
    const boundary = [
      ...[x1, x2].map(x => area(x - .075, x + .075, z1 - .075, z2 + .075)),
      ...[z1, z2].map(z => area(x1 - .075, x2 + .075, z - .075, z + .075)),
    ];
    paintRegions(group, paint, boundary, trenches, floorY + .005, "?? ?? ?? ??");
  }
  paintRegions(safety,highlight,Object.values(walkways),trenches,floorY+.005,"검토용 보행 영역");
  paintRegions(safety,amber,Object.values(maintenanceClearances),trenches,floorY+.008,"검토용 정비 영역");
  const overlayRisk = industrialSurface(0x793a25,.78);
  industrialBox(safety,overlayRisk,[0,floorY+.006,-8.25],[28,.002,4.9],0,"고온 생산 제한 구역");
  industrialBoxes(safety,paint,[4.65,6.65].map(z=>({ at:[0,floorY+.008,z],size:[36,.002,.052]})),"검토용 대피 통로 경계");

  const arrows: IndustrialBox[]=[];
  for (const side of [-1,1]) for(const distance of [2.5,6.7,11,14.0,16.7]) {
    const x=side*distance,z=plant.exitZ;
    arrows.push({at:[x,floorY+.014,z],size:[.72,.003,.058]});
    // The two arrow wings lie on the floor, using rotated planes instead of raised paint.
    for(const wing of [-1,1]) {
      const base = industrialBox(safety,paint,[x+side*.32,floorY+.014,z+wing*.095],[.30,.003,.055],0,"대피 방향 화살촉");
      base.rotation.y=wing*side*Math.PI/4;
    }
  }
  industrialBoxes(safety,paint,arrows,"대피 방향 표시");

  const coverGroup=new T.Group();
  coverGroup.name="탈착식 평탄 트렌치 덮개";
  group.add(coverGroup);
  const pit=new T.Group();
  pit.name="콘크리트 배관 트렌치 및 지지 브래킷";
  group.add(pit);
  const cells=splitFloor(area(-7,6,-6.69,.34),trenches,true);
  const plates:IndustrialBox[]=[];
  const ledges:IndustrialBox[]=[];
  const supports:IndustrialBox[]=[];
  for(const {x1,x2,z1,z2} of cells) {
    const dx=x2-x1,dz=z2-z1,x=(x1+x2)/2,z=(z1+z2)/2;
    const alongX=dx>dz;
    const count=Math.max(1,Math.ceil(Math.max(dx,dz)/.36));
    for(let i=0;i<count;i++) plates.push({
      at:[alongX ? x1+dx*(i+.5)/count:x,floorY-.025,alongX?z:z1+dz*(i+.5)/count],
      size:[alongX?dx/count-.006:dx-.004,.05,alongX?dz-.004:dz/count-.006],
    });
    ledges.push({at:[x,-.918,z],size:[dx,.10,dz]});
    if (dx>.2&&dz>.17) supports.push({at:[x,-.72,z],size:[Math.min(dx*.48,.27),.14,Math.min(dz*.7,.42)]});
    for(const side of [-1,1]) {
      const edgeX=side<0?x1:x2, edgeZ=side<0?z1:z2;
      if(!trenches.some(r=>contains(r,edgeX+side*.003,z))) ledges.push({at:[edgeX,-.478,z],size:[.035,.79,dz]});
      if(!trenches.some(r=>contains(r,x,edgeZ+side*.003))) ledges.push({at:[x,-.478,edgeZ],size:[dx,.79,.035]});
    }
  }
  industrialBoxes(pit,concrete,ledges,"트렌치 콘크리트 벽과 바닥");
  industrialBoxes(pit,dark,supports,"배관 트렌치 지지대");
  industrialBoxes(coverGroup,zinc,plates,"통행면과 높이를 맞춘 점검 덮개");

  const boundary = new T.Group();
  boundary.name="열 차폐 및 통제 게이트";
  group.add(boundary);
  const z=plant.barrierZ;
  const ranges=[[-15.45,-10.03],[-8.17,8.17],[10.03,15.45]];
  const rail:IndustrialRod[]=[];
  const posts:IndustrialBox[]=[];
  for(const [lo,hi] of ranges) {
    const steps=Math.ceil((hi-lo)/1.28);
    for(let i=0;i<=steps;i++) {const x=lo+(hi-lo)*i/steps;posts.push({at:[x,.51,z],size:[.074,1.18,.081]});}
    for(const y of [.45,1.04]) rail.push({from:[lo,y,z],to:[hi,y,z],radius:.032});
  }
  industrialBoxes(boundary,paint,posts,"방호 난간 지주");
  industrialRods(boundary,paint,rail,"생산 구역 난간");
  const shieldPanels: IndustrialBox[]=[];
  for(let i=0;i<10;i++) shieldPanels.push({at:[-7.55+i*1.67,.64,z-.24],size:[1.55,1.44,.087]});
  for(const side of [-1,1]) for(const x of [10.85,12.55,14.25])
    shieldPanels.push({at:[side*x,.64,z-.24],size:[1.58,1.44,.087]});
  industrialBoxes(boundary,zinc,shieldPanels,"독립 열 차폐 패널");
  industrialBoxes(boundary,dark,ranges.flatMap(([lo,hi])=>Array.from(
    {length:Math.ceil((hi-lo)/.255)},(_,i)=>({
      at:[lo+.10+i*.255,1.42,z+.037],size:[.018,1.05,.021],
    }))),"열 차폐 위 보호 펜스");
  industrialRods(boundary,dark,ranges.map(([lo,hi])=>({
    from:[lo,1.94,z+.037],to:[hi,1.94,z+.037],radius:.026,
  })),"보호 펜스 상부 프레임");
  for(const side of [-1,1]){
    const x=plant.gateX*side;
    for(const dx of [-.92,.92]) industrialBox(boundary,dark,[x+dx,.78,z],[.13,1.72,.16],.013,"통제 게이트 프레임");
    industrialBox(boundary,paint,[x,1.58,z],[1.84,.13,.17],.011,"통제 게이트 상부 틀");
    industrialBox(boundary,paint,[x,.78,z],[1.7,.065,.071],.009,"닫힌 통제 게이트 빗장");
    industrialBoxes(boundary,dark,Array.from({length:12},(_,i)=>({at:[x-.77+i*.14,.73,z-.018],size:[.014,1.29,.018]})),"통제 게이트 보호망");
    industrialPlate(boundary,[x,1.47,z+.102],.82,.15,[side<0?"GATE A":"GATE B","ISOLATE BEFORE ENTRY"],"#6d542c","#f9ebc2");
  }
  industrialPlate(boundary,[.3,1.33,z+.146],1.0,.19,["HOT PROCESS","AUTHORIZED ACCESS"],"#765532","#f8e9c7");
  const swingMaterial=new T.LineBasicMaterial({color:0xffd181});
  for(const side of [-1,1]){
    const hingeX=plant.cabinet[0]+side*.715;
    const points=Array.from({length:19},(_,i)=>{
      const angle=Math.PI*i/36;
      return new T.Vector3(hingeX-side*.70*Math.cos(angle),floorY+.025,plant.cabinet[2]+.383+.70*Math.sin(angle));
    });
    const arc=new T.Line(new T.BufferGeometry().setFromPoints(points),swingMaterial);
    arc.name="제어반 도어 개방 궤적";
    safety.add(arc);
  }
  const deck = new T.Group();
  deck.name="생산설비 전용 그레이팅 정비 발판";
  boundary.add(deck);
  industrialBox(deck,dark,[0,.77,-5.86],[20.28,.19,1.11],.025,"정비 발판 거더");
  industrialBoxes(deck,zinc,Array.from({length:106},(_,i)=>({
    at:[-10.01+i*.191,.886,-5.86],size:[.076,.045,1.09],
  })),"정비 작업용 그레이팅");
  industrialRods(deck,paint,[.65,1.04].map(height=>({
    from:[-10.15,.89+height,-5.85-.53],to:[10.15,.89+height,-5.85-.53],radius:.032,
  })),"고온측 데크 난간");
  industrialBoxes(deck,paint,Array.from({length:12},(_,i)=>({
    at:[-10.1+i*1.83,1.42,-6.38],size:[.047,1.07,.055],
  })),"작업 발판 난간 지주");
  industrialBoxes(deck,dark,Array.from({length:11},(_,i)=>({
    at:[-9.93+i*1.984,.33,-6.04],size:[.203,.83,.235],
  })),"바닥에 고정된 발판 지주");
  for(const side of [-1,1]){
    const x=plant.gateX*side;
    const steps:IndustrialBox[]=Array.from({length:5},(_,i)=>({
      at:[x,floorY+.11+i*.183,-4.30-i*.23],size:[1.31,.137,.237],
    }));
    industrialBoxes(deck,zinc,steps,"통제 게이트 연결 계단");
    industrialRods(deck,paint,[-.72,.72].map(dx=>({
      from:[x+dx,.78,-4.23],to:[x+dx,1.78,-5.36],radius:.036,
    })),"계단 손잡이");
  }

  const exits=new T.Group();
  exits.name="좌우 인접 구역 출입구";
  root.add(exits);
  for(const side of [-1,1]){
    const x=side*plant.wallX;
    const frameParts:IndustrialBox[]=[{at:[x,2.78,plant.exitZ],size:[.38,.23,2.77]}];
    for(const delta of [-1.30,1.30]) frameParts.push({at:[x,1.28,plant.exitZ+delta],size:[.36,2.72,.15]});
    industrialBoxes(exits,dark,frameParts,"열린 출입구 지지 프레임");
    industrialBoxes(exits,concrete,[-1.32,1.32].map(delta=>({
      at:[side*17.06,.88,plant.exitZ+delta],size:[2.85,1.95,.17],
    })),"인접 통로 측면");
    industrialBox(exits,concrete,[side*17.00,2.71,plant.exitZ],[2.89,.15,2.79],.018,"인접 통로 캐노피");
    const sign=industrialPlate(exits,[x-side*.216,2.41,plant.exitZ],.85,.22,[side<0?"EXIT A":"EXIT B"],"#245849","#d9efcc");
    if(sign) sign.rotation.y=-side*Math.PI/2;
  }
  return { safety, coverGroup, blockers:[boundary,exits], exits };
}
