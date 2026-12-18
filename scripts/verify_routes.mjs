import {readFileSync as read} from 'node:fs';
import {strict as assert} from 'node:assert';
const raw=read(process.argv[2],'utf8');const data=JSON.parse(raw.slice(raw.indexOf('=')+1).trim().replace(/;$/,''));
const app=read(process.argv[3] || 'docs/assets/app.js','utf8');
const support=new Function('clamp','navigationBounds',app.slice(app.indexOf('  function polygonDistance('),app.indexOf('  const dot ='))+';return findSupport')((x,lo,hi)=>Math.max(lo,Math.min(hi,x)),new WeakMap());
function path(spec,n,points) {
 let z=points[0][2];
 for(let j=1;j<points.length;j++){
  const a=points[j-1],b=points[j],count=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/.055);
  for(let i=0;i<=count;i++){
   const p=[a[0]+(b[0]-a[0])*i/count,a[1]+(b[1]-a[1])*i/count,z];
   const floor=support(spec,p,z);
   assert.notEqual(floor,null,n+' blocked '+p+' from '+a+' to '+b);
   z=floor;
  }
  assert(Math.abs(z-b[2])<.20,n+' height mismatch '+z+' at '+b);
 }
 console.log(n,'pass');
}
const h=data.hall,u=data.underwater;
const north=[2.2,29.5,1.17];
path(h,'岛桥西线',[[-36.95,-16.50,2.42],[-31.,-5.8,1.74],[-29.7,1.,2.03],[-29.7,8.4,2.03],[-18.4,14.1,1.48],[-13.9,21.8,1.28],[-8.8,22.1,1.28],north]);
path(h,'岛桥东线',[[34.7,-19.25,2.45],[34.4,-12.5,1.79],[37.,-8.15,1.55],[35.8,-2.9,1.55],[26.9,6.7,1.84],[26.9,13.8,1.84],[19.,21.,1.53],north].reverse());
const levels=[29.22,34.50,39.63,45.33,51.68].map(x=>x+13.35);
const stairs=[[6.35,-1.55,37.385],[6.35,5.43,42.57],[6.35,6.26,42.57],[3.96,6.26,42.57]];
for(let i=0;i<4;i++){
 const x=i%2?6.28:3.96,from=i%2?-4.85:6.05,to=i%2?6.05:-4.85,side=i%2?1:-1;
 stairs.push([x,from,levels[i]],[x,to,levels[i+1]],[x,to+side*.6,levels[i+1]],[i%2?3.96:6.28,to+side*.6,levels[i+1]]);
}
path(h,'悬楼底厅逐层上到藏卷阁',stairs);
path(h,'悬楼原路下行',[...stairs].reverse());
path(h,'宽阶下横穿',[[-8,-24.7,2.4],[8,-24.7,2.4]]);
path(h,'接待厅入口',[[0,-24.6,2.4],[0,-13.,2.4]]);
function both(spec,label,points) {
  path(spec,label,points);
  path(spec,label+' · 逆向',[...points].reverse());
}
const [entry,low,ret,turn,west,east]=h.landmarks.steps;
both(h,'登岸至主台',[h.spawn,[0,-40.6,1.31],[0,-35.80,2.4],[0,-35.4,2.4],[0,-20.95,8.8],[5.82,-20.68,8.8],[5.82,-18.27,8.8],entry[0],entry[1],[-10.93,-18.27,15.75],[-10.93,-9.68,15.75],low[0],low[1],[13.23,-9.68,20.45],[13.23,-14.52,20.45],ret[0],ret[1],turn[0],turn[1],[-14.74,-7.87,37.35],[-.21,-7.87,37.35],[-.21,-6.14,37.91]]);
both(h,'主台向西抵单亭',[[-14.74,-7.87,37.35],[-15.5,-7.87,37.35],[-15.5,0,37.35],west[0],west[1],h.landmarks.west]);
both(h,'主台至东亭',[[.2,-7.87,37.35],[15.5,-7.87,37.35],[15.5,0,37.35],east[0],east[1],h.landmarks.east]);
const p=data.park;
for(const [name,point] of p.district.stops)assert(support(p,point,point[2])!==null,'bad stop '+name);
both(p,'街口至百货',[[92.3,-130.7,.122],[92.3,-181.1,.122],[103.5,-184.93,.25]]);
both(p,'穿街天桥',[[88.44,-184.68,.25],[88.44,-183.52,.25],[88.44,-172.15,6.24],[88.44,-170.5,6.24],[116.96,-170.5,6.24],[116.96,-172.15,6.24],[116.96,-183.52,.25],[116.96,-184.68,.25]]);
both(p,'地面至屋顶',[[83,-184.4,.25],[83,-177,.25],[83,-165.7,6.25],[83,-164.3,6.25],[83,-153,12.25],[83,-150.2,12.25],[80.65,-150.2,12.25]]);
both(p,'横道至工地廊',[[90,-159.52,.25],[92,-159.52,.122],[114,-159.52,.122],[116.5,-159.52,.25],[132,-159.52,.25],[175.15,-159.52,.25],[212,-159.52,.25]]);
for(const [x,y,z] of [[77.6,-139.5,12.25],[70.3,-140.6,12.25],[77,-146.72,12.25],[102.7,-134.4,.122],[162,-174,.25],[130,-141,.25],[88.44,-170.5,.25],[83,-165,.25]])assert.equal(support(p,[x,y,z],z),null,'solid '+[x,y,z]);
path(u,'潮闸到接引厅',[[0,-12.23,-28],[0,-5.3,-28]]);
path(u,'书阁至赛场',[[24.,1.55,-22.4],[48.4,1.55,-22.4]]);

const motion=app.slice(app.indexOf('  const airCells='),app.indexOf('  function stepMotion('));
const fly=new Function('add',motion+';return airStep')((a,b)=>a.map((v,i)=>v+b[i]));
for(const [spec,from,delta,axis,low,high] of [
 [p,[78,-150,20],[0,0,-12],2,12.28,12.62],
 [p,[77.6,-139.5,22],[0,0,-10],2,15.78,16.1],
 [p,[178,-141,27],[-10,0,0],0,174.3,174.6],
 [p,[100,-166,4.7],[0,-9,0],1,-175.1,-174.9],
 [h,[0,0,40],[0,0,-7],2,37.37,37.68],
 [h,[0,-11,39],[0,6,0],1,-5.1,-4.9],
 [h,[-.55,0,90],[0,0,-38],2,83.9,86.6]
]){
 const v=fly(spec,from,delta);
 assert(v[axis]>=low&&v[axis]<=high,'flight '+from+' -> '+v);
}
console.log('飞行 · 主台、入口、屋面、机箱、塔机和桥下净空通过');
