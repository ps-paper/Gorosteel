import * as T from "three";
import { addIndustrialMesh, batchIndustrialDetails, industrialBox, industrialBoxes, industrialPlate, industrialRods, industrialSurface, industrialTube } from "./industrial-geometry";
import type { IndustrialBox, IndustrialRod } from "./industrial-geometry";

export function createServiceGallery(hall: T.Group) {
  const gallery = new T.Group();
  gallery.name = "생산동 서비스 갤러리";
  hall.add(gallery);
  const frame = industrialSurface(0x3b4d50,.62,.13);
  const guard = industrialSurface(0x9e803a,.57,.08);
  const stainless = industrialSurface(0x889591,.42,.73);
  const water = industrialSurface(0x3d6469,.52,.14);
  const dark = industrialSurface(0x2e3130,.70,.37);
  const racks: IndustrialBox[] = [];
  const braces: IndustrialRod[] = [];
  const rails: IndustrialRod[] = [];
  for(const z of [-15,-22.5,-30,-37.5,-45,-52.5,-60]){
    for(const x of [-9.7,-6.5]){
      racks.push({at:[x,2.6,z],size:[.21,5.35,.23]});
      racks.push({at:[x,.09,z],size:[.49,.28,.50]});
    }
    for(const level of [3.58,4.20,5.15]) racks.push({at:[-8.1,level,z],size:[3.48,.18,.21]});
    braces.push({from:[-9.70,2.92,z],to:[-6.50,4.96,z],radius:.054});
    rails.push({from:[-5.87,.18,z],to:[-5.87,1.15,z],radius:.034});
  }
  for (const level of [.47,1.07]) rails.push({from:[-5.87,level,-15],to:[-5.87,level,-60],radius:.034});
  industrialBoxes(gallery,frame,racks,"철골 냉각수 서비스 랙");
  industrialRods(gallery,frame,braces,"배관 랙 횡가새",6);
  industrialRods(gallery,guard,rails,"설비 접근로 방호 난간",8);
  industrialRods(gallery,water,[-9.35,-8.73,-8.10].map((x,i)=>({
    from:[x,4.46+i*.23,-60.4],to:[x,4.46+i*.23,-13.1],radius:.17-i*.021,
  })),"2차 냉각수 공급·회수 주관",18);
  industrialTube(gallery,water,[[-9.35,4.46,-13.12],[-9.35,4.46,-12.23],[-10.27,4.48,-11.5],[-12.24,6.38,-10.33],[-13.35,6.4,-10.34]],.16,"주조기 냉각수 랙 분기");
  industrialRods(gallery,stainless,[-7.27,-6.94].map(x=>({
    from:[x,3.81,-60.4],to:[x,3.81,-13.1],radius:.098,
  })),"보조 공압·윤활 배관",12);
  industrialRods(gallery,stainless,[-15,-22.5,-30,-37.5,-45,-52.5,-60].flatMap(z=>[-9.35,-8.73,-8.10].map((x,i)=>({
    from:[x,4.46+i*.23,z-.055],to:[x,4.46+i*.23,z+.055],radius:.205-i*.021,
  }))),"주관 플랜지 및 연결부",12);

  const pumpStation = new T.Group();
  pumpStation.name="2차 냉각수 순환 장치";
  gallery.add(pumpStation);
  industrialBox(pumpStation,frame,[-8.17,.10,-19.54],[3.5,.35,3.4],.042,"공용 펌프 스키드");
  for(const [i,z] of [-20.36,-18.8].entries()){
    const caseBody=addIndustrialMesh(pumpStation,new T.CylinderGeometry(.43,.52,.43,24),water,[-8.53,.81,z],"냉각수 펌프 볼류트");
    caseBody.rotation.z=Math.PI/2;
    const motor=addIndustrialMesh(pumpStation,new T.CylinderGeometry(.34,.34,.70,22),frame,[-7.50,.81,z],"순환 펌프 전동기");
    motor.rotation.z=Math.PI/2;
    industrialBoxes(pumpStation,frame,Array.from({length:14},(_,j)=>{
      const a=j*Math.PI/7;
      return {at:[-7.5,.81+Math.cos(a)*.343,z+Math.sin(a)*.343],size:[.61,.026,.026]};
    }),"전동기 방열핀");
    industrialBox(pumpStation,guard,[-8.00,.81,z],[.29,.40,.43],.045,"축 커플링 덮개");
    industrialTube(pumpStation,water,[[-8.57,1.12,z],[-8.57,2.55,z],[-8.75,3.26,z-.26],[-9.35,4.44,z-.26]],.123,"순환 펌프 토출 라이저");
    industrialTube(pumpStation,stainless,[[-8.83,.81,z],[-9.24,.81,z],[-9.46,1.04,z+.51],[-9.45,2.22,z+.53],[-8.73,4.67,z+.55]],.118,"냉각수 회수 접속");
    industrialPlate(pumpStation,[-7.58,.4,z+.40],.53,.11,[`CW-P-0${i+1}`]);
  }

  for (const [i, z] of [-21.5,-34.7,-49.2].entries()) {
    const skid=new T.Group();
    skid.name="후방 여과·윤활 서비스 모듈";
    skid.position.set(8.8,0,z);
    gallery.add(skid);
    industrialBox(skid,frame,[0,.14,0],[3.4,.34,2.75],.034,"정비용 지지 프레임");
    for(const x of [-1.09,-.29,.48]){
      addIndustrialMesh(skid,new T.CylinderGeometry(.29,.29,1.66,16),water,[x,1.19,-.21],"서비스 필터 하우징");
      addIndustrialMesh(skid,new T.CylinderGeometry(.318,.318,.105,16),stainless,[x,2.01,-.21],"필터 상부 플랜지");
      industrialTube(skid,stainless,[[x,1.71,-.2],[x,1.58,.16],[x,.48,.39]],.063,"필터 매니폴드 분기");
    }
    industrialRods(skid,water,[{from:[-1.31,.48,.39],to:[1.19,.48,.39],radius:.083}],"필터 공용 헤더",12);
    industrialBox(skid,dark,[1.13,1.03,.07],[.69,1.43,.81],.033,"서비스 제어 패널");
    industrialBoxes(skid,frame,Array.from({length:7},(_,j)=>({
      at:[1.13,.63+j*.058,.487],size:[.48,.018,.028],
    })),"제어 패널 환기 슬롯");
    industrialPlate(skid,[1.13,1.48,.494],.48,.13,[`SERVICE 0${i+1}`]);
    batchIndustrialDetails(skid);
  }
  batchIndustrialDetails(pumpStation);
  return gallery;
}
