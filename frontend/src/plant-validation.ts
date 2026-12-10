import * as T from "three";
import { contains, floorY, maintenanceClearances, walkways, waypoints } from "./casting-layout";
import type { GroundPoint } from "./casting-layout";

type Solid = { name: string; bounds: T.Box3; equipment?: string };
type UtilityRun = { name: string; curve: T.Curve<T.Vector3>; radius: number };
const height = 1.78;
const radius = .27;
const stride = .15;
const regions = Object.values(walkways);

function meshBounds(roots: T.Object3D[]) {
  const solids: Solid[] = [];
  const instance = new T.Matrix4();
  const world = new T.Matrix4();
  for (const root of roots) {
    root.updateWorldMatrix(true, true);
    root.traverseVisible(mesh => {
      if (!(mesh instanceof T.Mesh)) return;
      mesh.geometry.computeBoundingBox();
      const bounds = mesh.geometry.boundingBox;
      if (!bounds) return;
      if(mesh instanceof T.InstancedMesh) {
        for(let i=0;i<mesh.count;i++) {
          mesh.getMatrixAt(i,instance);
          solids.push({name:mesh.name,bounds:bounds.clone().applyMatrix4(world.multiplyMatrices(mesh.matrixWorld,instance))});
        }
      } else solids.push({name:mesh.name,bounds:bounds.clone().applyMatrix4(mesh.matrixWorld)});
    });
  }
  return solids;
}

export function createPlantValidation(
  hydraulic: T.Group,
  equipment: Record<string,T.Group>,
  infrastructure: T.Object3D[],
  pipes: UtilityRun[],
) {
  const cooler = hydraulic.getObjectByName("unitCooler");
  const hpuBox = new T.Box3();
  hydraulic.updateWorldMatrix(true,true);
  for(const child of hydraulic.children) {
    if(child.visible && child !== cooler && child.name !== "hydraulic-internal-motion")
      hpuBox.union(new T.Box3().setFromObject(child));
  }
  const footprint:Solid[]=[{name:"HPU",bounds:hpuBox,equipment:"hpu"}];
  for(const [id,object] of Object.entries(equipment)) {
    const bounds=new T.Box3().setFromObject(object);
    if(id==="cooler" && cooler) bounds.union(new T.Box3().setFromObject(cooler));
    footprint.push({name:object.name,bounds,equipment:id});
  }

  const solids = [...footprint, ...meshBounds(infrastructure)].filter(({bounds})=>
    bounds.max.y>floorY+.025 && bounds.min.y<floorY+height &&
    bounds.max.z>-4.12 && bounds.min.z<6.8 &&
    bounds.max.x>-18.2 && bounds.min.x<18.2);
  const exposed = pipes.flatMap(({name,curve,radius:r}) =>
    curve.getSpacedPoints(Math.max(4,Math.ceil(curve.getLength()/.06)))
      .filter(point=>point.y+r>floorY+.025 && point.y-r<floorY+height)
      .map(point=>({name,bounds:new T.Box3(
        point.clone().addScalar(-r),point.clone().addScalar(r),
      )})));
  solids.push(...exposed);
  const covered = (x:number,z:number) => regions.some(region=>contains(region,x,z));
  const isWalkable = (x:number,z:number) => {
    if(!covered(x,z)||!covered(x+radius,z)||!covered(x-radius,z)||!covered(x,z+radius)||!covered(x,z-radius)) return false;
    return solids.every(({bounds:b})=>{
      const dx=x-T.MathUtils.clamp(x,b.min.x,b.max.x);
      const dz=z-T.MathUtils.clamp(z,b.min.z,b.max.z);
      return dx*dx+dz*dz >= radius*radius;
    });
  };

  const start=waypoints.front;
  const key=(x:number,z:number)=>`${x},${z}`;
  const startX=Math.round(start[0]/stride), startZ=Math.round(start[1]/stride);
  const queue:GroundPoint[]=isWalkable(startX*stride,startZ*stride)?[[startX,startZ]]:[];
  const reached=new Set(queue.map(([x,z])=>key(x,z)));
  for(let i=0;i<queue.length;i++) {
    const [x,z]=queue[i];
    for(const [dx,dz] of [[0,1],[1,0],[0,-1],[-1,0]]) {
      const nextX=x+dx,nextZ=z+dz,id=key(nextX,nextZ);
      if(reached.has(id)||!isWalkable(nextX*stride,nextZ*stride))continue;
      reached.add(id);
      queue.push([nextX,nextZ]);
    }
  }
  const accessible=Object.fromEntries(Object.entries(waypoints).map(([id,[x,z]])=>[
    id, isWalkable(x,z) && reached.has(key(Math.round(x/stride),Math.round(z/stride))),
  ]));
  const routeIntrusions = Object.fromEntries(Object.entries(walkways).map(([id,r])=>[
    id, [...new Set(solids.filter(({bounds:b})=>
      Math.min(r.x2,b.max.x)-Math.max(r.x1,b.min.x)>.022 &&
      Math.min(r.z2,b.max.z)-Math.max(r.z1,b.min.z)>.022).map(s=>s.name))],
  ]));
  const clearanceOwners = { cabinetDoor:"cabinet",
    cabinetWork:"cabinet", coolerIntake:"cooler", coolerExhaust:"cooler" };
  const clearanceBoxes = Object.fromEntries(Object.entries(maintenanceClearances).map(([id,r])=>[
    id,new T.Box3(new T.Vector3(r.x1,floorY+.1,r.z1),new T.Vector3(r.x2,1.86,r.z2)),
  ]));
  const maintenanceConflicts=Object.fromEntries(Object.entries(clearanceBoxes).map(([id,bounds])=>[
    id,[...new Set(solids.filter(s=>s.equipment!==clearanceOwners[id as keyof typeof clearanceOwners] &&
      bounds.intersectsBox(s.bounds)).map(s=>s.name))],
  ]));
  const dimensions=Object.fromEntries(footprint.map(({equipment:id,bounds})=>{
    const round=(vector:T.Vector3)=>vector.toArray().map(v=>+v.toFixed(2));
    return [id,{size:round(bounds.getSize(new T.Vector3())),min:round(bounds.min),max:round(bounds.max)}];
  }));
  return { isWalkable, report:{ accessible, routeIntrusions, maintenanceConflicts, dimensions } };
}
