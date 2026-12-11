"use strict";

window.LongyouRenderer = (() => {
  // Regenerate the embedded sky with 制作源文件/hall_sky.py --embed.
  const HALL_SKY_IMAGE = "assets/hall-sky.webp";
  const add = (a, b) => a.map((v, i) => v + b[i]);
  const diff = (a, b) => a.map((v, i) => v - b[i]);
  const scale = (a, f) => a.map(v => v * f);
  const dot = (a, b) => a.reduce((n, v, i) => n + v * b[i], 0);
  const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const norm = a => scale(a, 1 / (Math.hypot(...a) || 1));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const radians = d => d * Math.PI / 180;
  const rgb = color => color.match(/[\da-f]{2}/gi).map(c => parseInt(c, 16) / 255);
  const SEASON_ROLE = Object.freeze({none:0,leaf:1,canopy:2,twig:3,bark:4,ground:5,roof:6,grass:7,snow:8,rime:9});
  const seasonProfile = (id, colors, glow, light, sky, fog, sun, ambient, fill, transmission) => ({
    id, colors:colors.map(rgb), glow:rgb(glow), light, sky:sky.map(rgb), fog:rgb(fog), sun:norm(sun),
    ambient, fill, transmission,
  });
  const SEASONS = Object.freeze({
    spring:seasonProfile(0,["#477129","#669231","#8bb73a","#a9cb53","#c1db64"],"#edf39c",[1.13,1.06,.85],
      ["#c8e0d5","#6db4df","#f1f7e5"],"#bfdbc5",[-.50,-.37,.78],.55,.56,1.08),
    summer:seasonProfile(1,["#205339","#34734a","#549443","#69ad46","#91cd55"],"#d7f58c",[1.06,1.10,.89],
      ["#a9cddd","#5ba4db","#e7f3ea"],"#a8cbd3",[-.46,-.43,.77],.52,.59,1.20),
    autumn:seasonProfile(2,["#557e32","#9a9a31","#ddae37","#e87835","#d63f2c"],"#ffc874",[1.16,1.05,.91],
      ["#b3d4dc","#54a0df","#f4efe0"],"#c1d4c6",[-.59,-.40,.68],.53,.56,1.12),
    winter:seasonProfile(3,["#43564b","#66817b","#77908b","#b2c5c6","#dbe7eb"],"#dae9ef",[.94,1.02,1.12],
      ["#c6dfef","#639cce","#e9f3f9"],"#c0dae9",[-.53,-.41,.73],.49,0,.42),
  });
  const knownSeason = id => Object.hasOwn(SEASONS,id)?id:"summer";
  const hexList = (value,n) => Array.isArray(value) && value.length===n &&
    value.every(item=>typeof item==="string" && /^#[0-9a-f]{6}$/i.test(item)) ? value.map(rgb) : null;
  function seasonLighting(spec,name,look={}) {
    const profile=SEASONS[name];
    const sun=Array.isArray(look?.sun) && look.sun.length===3 && look.sun.every(Number.isFinite) &&
      Math.hypot(...look.sun)>.01 ? norm(look.sun) : profile.sun;
    const sunColor=hexList([look?.sunColor],1)?.[0];
    const tint=sunColor?profile.light.map((value,i)=>value*(.56+.44*sunColor[i])):profile.light;
    return {...profile,sun,light:lightMatrix(spec,sun),tint,
      sky:hexList(look?.sky,3) || profile.sky, colors:hexList(look?.palette,5) || profile.colors};
  }
  function seasonMaterial(mat) {
    let role=SEASON_ROLE[mat.seasonRole];
    const name=mat.name || "";
    if (role===undefined) {
      if (/细叶冠簇|中层叶冠|canopy/i.test(name)) role=SEASON_ROLE.canopy;
      else if (/实体小叶|island[ _]tree.*leaves|苔绿叶|园林浅叶|里光黄绿叶|林下深绿叶|外光叶/i.test(name)) role=SEASON_ROLE.leaf;
      else if (/branches|细枝|枝条/i.test(name)) role=SEASON_ROLE.twig;
      else if (/trunk|树皮/i.test(name)) role=SEASON_ROLE.bark;
      else if (/林地腐殖土|草坡阴面|山坡青草|暖色草带/.test(name)) role=SEASON_ROLE.ground;
      else if (/低饱和苔藓|屋顶草本/.test(name)) role=SEASON_ROLE.grass;
      else role=SEASON_ROLE.none;
    }
    const suffix=name.match(/([1-4])(?:[.][0-9]+)?$/);
    const fallback=role===SEASON_ROLE.canopy?0:suffix?[0,1,3,3][Number(suffix[1])-1]:1;
    const band=Number.isFinite(mat.seasonBand)?clamp(mat.seasonBand,0,3):fallback;
    return {role,band};
  }
  const viewMatrix = (eye, right, up, forward) => [
    right[0], up[0], -forward[0], 0,
    right[1], up[1], -forward[1], 0,
    right[2], up[2], -forward[2], 0,
    -dot(right, eye), -dot(up, eye), dot(forward, eye), 1,
  ];
  function multiply(a, b) {
    const m = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
      m[c*4+r] = a[r]*b[c*4] + a[r+4]*b[c*4+1] + a[r+8]*b[c*4+2] + a[r+12]*b[c*4+3];
    return m;
  }
  function frustumPlanes(matrix) {
    return [0,1,2].flatMap(axis=>[-1,1].map(side=>{
      const plane=[0,4,8,12].map(i=>matrix[i+3]+side*matrix[i+axis]);
      const length=Math.hypot(...plane.slice(0,3));
      return plane.map(value=>value/length);
    }));
  }
  function meshVisible(bounds,planes,lift=0) {
    if (!bounds) return true;
    const [lo,hi]=bounds;
    // Keep room for fish and foliage animation outside the rest-pose box.
    return planes.every(([x,y,z,w])=>x*(x>=0?hi[0]:lo[0])+y*(y>=0?hi[1]:lo[1])+
      z*((z>=0?hi[2]:lo[2])+lift)+w>=-2.4);
  }
  function camera(eye, target, fov, aspect, reflected = false) {
    let forward = norm(diff(target, eye));
    let right = norm(cross(forward, [0,0,1]));
    if (Math.hypot(...right) < .001) right = [1,0,0];
    let up = norm(cross(right, forward));
    if (reflected) {
      const flip = p => [p[0], p[1], -p[2]];
      eye = flip(eye);
      forward = flip(forward);
      up = flip(up);
    }
    const near = .09, far = 1600, height = Math.tan(radians(fov) / 2);
    const q = (far+near)/(near-far);
    const p = [1/(height*aspect),0,0,0,0,1/height,0,0,0,0,q,-1,0,0,2*far*near/(near-far),0];
    return {eye, right, up, forward, height, aspect, vp:multiply(p, viewMatrix(eye,right,up,forward))};
  }
  function lightMatrix(spec,direction=spec.sun) {
    const [x0,y0,x1,y1] = spec.map;
    const target = [(x0+x1)*.5, (y0+y1)*.5, spec.lightZ ?? (spec.mark === "H" ? 19 : 18)];
    const toward = norm(direction);
    const eye = add(target, scale(toward, 185)), forward = scale(toward,-1);
    const right = norm(cross(forward,[0,0,1])), up = cross(right,forward);
    const extent = Math.max(x1-x0,y1-y0) * .57 + 5;
    const near = 1, far = 440;
    const ortho = [1/extent,0,0,0,0,1/extent,0,0,0,0,-2/(far-near),0,0,0,-(far+near)/(far-near),1];
    return multiply(ortho,viewMatrix(eye,right,up,forward));
  }

  const WIND_AMPLITUDE = [.105,.125,.14,.075];
  // A staged scene can open with an older manifest. Keep local defaults identical to park_motion.py.
  const box = (min,max,z,count) => ({kind:"box",min,max,z,count});
  const disk = (center,radius_m,z,count) => ({kind:"disk",center,radius_m,z,count});
  const WEATHER = {
    autumn:{
      speed_mps:[.65,1.28],drift_mps:[.31,.56],sway_m:[.22,.67],lifetime_fade_s:[.42,.75],
      zones:[disk([-15,-6],18,[1.35,18.1],102),disk([-15,-4],16,[7.50,23.9],67),
        disk([35,16],21,[1.85,23.4],133),box([15,-9],[59,41],[44.57,65.2],113)],
    },
    winter:{
      speed_mps:[.50,1.05],drift_mps:[.26,.40],sway_m:[.11,.28],lifetime_fade_s:[.50,.85],
      zones:[box([-42,-58],[77,64],[.78,32.6],980),disk([-14,-9],19.4,[.65,26.8],495),
        box([14,-7],[65,42],[45.15,72.2],424),box([4,-17],[66,45],[60.1,89.5],222)],
    },
  };
  function weatherLayout(season,motion,density) {
    const profile=motion?.[season]?.zones?.length===4 ? motion[season] : WEATHER[season];
    const xy=[], heights=[], end=[];
    let count=0;
    for (const zone of profile.zones) {
      const round=zone.kind==="disk";
      xy.push(...(round?[...zone.center,zone.radius_m,0]:[...zone.min,...zone.max]));
      heights.push(...zone.z,Number(round));
      count+=Math.round(zone.count*density);
      end.push(count);
    }
    return {xy,heights,end,count,speed:profile.speed_mps,drift:profile.drift_mps,
      sway:profile.sway_m,fade:profile.lifetime_fade_s};
  }
  const movingFoliage = role => role===SEASON_ROLE.leaf || role===SEASON_ROLE.canopy || role===SEASON_ROLE.rime;

  const HEADER = "#version 300 es\nprecision highp float;\nprecision highp int;\n";
  const QUAD = HEADER + `
out vec2 vScreen;
void main() {
  vec2 xy = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vScreen = xy;
  gl_Position = vec4(xy * 2.0 - 1.0, .999, 1.0);
}`;

  const SKY_COLOR = `
uniform bool uUseHallSky,uParkSeasonSky,uUnderwater;
uniform sampler2D uHallSky;
float hash31(vec3 p) {
  p=fract(p*.1031);
  p+=dot(p,p.yzx+33.33);
  return fract((p.x+p.y)*p.z);
}
float noise3(vec3 p) {
  vec3 i=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(mix(hash31(i),hash31(i+vec3(1,0,0)),f.x),mix(hash31(i+vec3(0,1,0)),hash31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash31(i+vec3(0,0,1)),hash31(i+vec3(1,0,1)),f.x),mix(hash31(i+vec3(0,1,1)),hash31(i+vec3(1,1,1)),f.x),f.y),f.z);
}
vec3 sky(vec3 ray,vec3 horizon,vec3 zenith,vec3 cloud,vec3 sun) {
  float h=ray.z;
  vec3 col=mix(horizon,zenith,smoothstep(-.02,.68,h));
  vec3 p=vec3(ray.xy*5.4,ray.z*8.4)+vec3(5.7,4.8,2.4);
  float n=.58*noise3(p)+.27*noise3(p*2.07)+.15*noise3(p*4.10);
  float cover=(uParkSeasonSky?smoothstep(.567,.699,n):smoothstep(.514,.65,n))*smoothstep(-.015,.18,h);
  col=mix(col,cloud,cover*.94);
  return col+vec3(.065,.045,.020)*pow(max(0.,dot(ray,sun)),8.);
}
vec3 sceneSky(vec3 ray,vec3 horizon,vec3 zenith,vec3 cloud,vec3 sun) {
  if (uUnderwater) {
    float depth = smoothstep(-.82,.05,ray.z);
    float surface = smoothstep(.04,.90,ray.z);
    vec3 water = mix(horizon*.43,horizon,depth);
    float ripples = noise3(vec3(ray.xy*13.0,ray.z*4.0));
    float shaft = pow(max(0.,dot(ray,sun)),7.0);
    return mix(water,zenith,surface*(.46+.27*ripples))+cloud*(.12*shaft);
  }
  if (!uUseHallSky) return sky(ray,horizon,zenith,cloud,sun);
  float longitude=dot(ray.xy,ray.xy)>.00000001?atan(ray.y,ray.x):0.;
  vec2 uv=vec2(.5-longitude*.1591549431,.5+asin(clamp(ray.z,-1.,1.))*.3183098862);
  vec2 dx=dFdx(uv),dy=dFdy(uv);
  dx.x-=round(dx.x);
  dy.x-=round(dy.x);
  return textureGrad(uHallSky,uv,dx,dy).rgb;
}
vec3 expose(vec3 color,float ev) {
  return clamp(color*pow(2.,ev*.44),vec3(0.),vec3(1.));
}
`;
  const SKY = HEADER + `
in vec2 vScreen;
out vec4 outColor;
uniform vec3 uRight,uUp,uForward,uHorizon,uZenith,uCloud,uSun;
uniform vec2 uExtent;
uniform float uExposure;
` + SKY_COLOR + `
void main() {
  vec2 p=(vScreen*2.-1.)*uExtent;
  vec3 ray=normalize(uForward+p.x*uRight+p.y*uUp);
  outColor=vec4(expose(sceneSky(ray,uHorizon,uZenith,uCloud,uSun),uExposure),1.);
}`;

  const MESH = HEADER + `
layout(location=0) in vec3 aPosition;
layout(location=1) in vec4 aNormal;
layout(location=2) in vec2 aUV;
layout(location=3) in mat4 aModel;
uniform mat4 uVP,uLightVP;
uniform vec3 uPositionOrigin,uPositionExtent;
uniform vec2 uUVOrigin,uUVExtent;
uniform vec4 uBoatPose;
uniform float uLiftZ,uWindTime,uWindAmplitude,uSwimTime;
uniform bool uSwim;
out vec3 vWorld,vNormal,vSurfaceWorld;
out vec4 vLight;
out vec2 vUV;
vec3 windOffset(vec3 p,float weight) {
  float t=uWindTime;
  float phase=1.47*t-.088*p.x-.066*p.y+.043*p.z;
  float gust=.58*sin(phase)
             +.27*sin(1.983*t-.144*p.x-.108*p.y+.014*p.z+1.1)
             +.15*sin(3.41*t-.104*p.x-.078*p.y-.082*p.z+.8);
  float flutter=.014*sin(8.2*t+dot(vec3(1.35,1.9,2.1),p));
  vec2 drift=vec2(.8,.6)*(uWindAmplitude*gust)+vec2(-.6,.8)*flutter;
  return vec3(drift,.28*uWindAmplitude*sin(phase+.82))*weight;
}
void main() {
  vec4 p=aModel*vec4(uPositionOrigin+aPosition*uPositionExtent,1.);
  p.z+=uLiftZ;
  mat2 boatBasis=mat2(uBoatPose.z,uBoatPose.w,-uBoatPose.w,uBoatPose.z);
  bool rowing=dot(uBoatPose.zw,uBoatPose.zw)>.5;
  if (rowing) p.xy=boatBasis*p.xy+uBoatPose.xy;
  vSurfaceWorld=p.xyz;
  if (uWindAmplitude>0.) {
    float exposure=mix(.18,1.,smoothstep(5.,27.,p.z));
    float weight=exposure*(aNormal.w<0. ? 0. : (aNormal.w>0. ? aNormal.w : 1.));
    p.xyz+=windOffset(p.xyz,weight);
  }
  if (uSwim) {
    float phase=.73*uSwimTime+dot(p.xyz,vec3(.030,.027,.042));
    p.xyz+=vec3(1.60*sin(phase),.95*cos(phase),.29*sin(1.47*phase));
  }
  mat3 basis=mat3(aModel);
  vec3 scale2=vec3(dot(basis[0],basis[0]),dot(basis[1],basis[1]),dot(basis[2],basis[2]));
  vNormal=normalize(basis*(aNormal.xyz/max(scale2,vec3(.0001))));
  if (rowing) vNormal.xy=boatBasis*vNormal.xy;
  vWorld=p.xyz;
  vUV=uUVOrigin+aUV*uUVExtent;
  vLight=uLightVP*p;
  gl_Position=uVP*p;
}`;
  const SEASON_COVERAGE = `
uniform int uSeasonId,uSeasonRole;
uniform float uSeasonFill,uLeafCutout;
uniform bool uHasMask;
uniform sampler2D uMask;
float foliageHash(vec3 p) {
  p=fract(p*.1213);
  p+=dot(p,p.yzx+15.19);
  return fract((p.x+p.y)*p.z);
}
float foliagePatch(vec3 p) {
  vec3 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(mix(foliageHash(i),foliageHash(i+vec3(1,0,0)),f.x),
                 mix(foliageHash(i+vec3(0,1,0)),foliageHash(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(foliageHash(i+vec3(0,0,1)),foliageHash(i+vec3(1,0,1)),f.x),
                 mix(foliageHash(i+vec3(0,1,1)),foliageHash(i+vec3(1,1,1)),f.x),f.y),f.z);
}
bool discardSeasonalSurface() {
  if (uHasMask && texture(uMask,vUV).r<uLeafCutout) return true;
  if (uSeasonId<0 || uSeasonRole!=2 || uSeasonFill>=.995) return false;
  // Attach the openings to the same points in the unbent mesh in both passes.
  float grain=foliagePatch(vSurfaceWorld*vec3(.79,.84,.97)+vec3(7.3,16.4,2.7));
  float fine=foliagePatch(vSurfaceWorld*2.33+vec3(9.3,6.2,3.5));
  return .70*grain+.30*fine>uSeasonFill;
}
`;
  const SHADOW = HEADER + `
in vec2 vUV;
in vec3 vSurfaceWorld;
` + SEASON_COVERAGE + `
void main() {
  if (discardSeasonalSurface()) discard;
}`;
  const SURFACE = HEADER + `
in vec3 vWorld,vNormal,vSurfaceWorld;
in vec4 vLight;
in vec2 vUV;
out vec4 outColor;
uniform vec3 uEye,uSun,uFog,uHorizon,uZenith,uCloud,uColor,uLightTint;
uniform vec3 uLeafPalette[5],uLeafGlow;
uniform vec4 uLocalLights[12];
uniform vec2 uFogRange,uResolution;
uniform float uRough,uMetal,uAlpha,uEmission,uTileSize,uAmbient,uExposure,uTime;
uniform float uSeasonBand,uTransmission;
uniform int uPattern,uPass,uLocalLightCount;
uniform bool uHasDiffuse,uTextures,uShadowOn,uReflectOn,uOriginal;
uniform highp sampler2DArray uPatterns;
uniform sampler2D uDiffuse,uShadow,uReflection;
` + SEASON_COVERAGE + SKY_COLOR + `
float pcf(vec3 sunCoord,vec3 n) {
  if (!uShadowOn || min(min(sunCoord.x,sunCoord.y),sunCoord.z)<.001 ||
      max(max(sunCoord.x,sunCoord.y),sunCoord.z)>.999) return 1.;
  vec2 texel=1./vec2(textureSize(uShadow,0));
  float bias=.00022+.00042*(1.-max(0.,dot(n,uSun)));
  float vis=0.;
  for(int x=-1;x<=1;x++) for(int y=-1;y<=1;y++) {
    float depth=texture(uShadow,sunCoord.xy+vec2(x,y)*texel).r;
    vis+=step(sunCoord.z-bias,depth);
  }
  return vis/9.;
}
vec2 surfacePattern(vec3 n) {
  vec3 weights=pow(abs(n),vec3(5.));
  weights/=max(.01,weights.x+weights.y+weights.z);
  vec3 p=vWorld/max(.08,uTileSize);
  if (uPattern==1) p.z*=.23;
  float pattern=float(uPattern-1);
  return weights.x*texture(uPatterns,vec3(p.yz,pattern)).rg+
         weights.y*texture(uPatterns,vec3(p.xz,pattern)).rg+
         weights.z*texture(uPatterns,vec3(p.xy,pattern)).rg;
}
vec3 surfaceRelief(vec3 normal,float height) {
  vec3 dx=dFdx(vWorld),dy=dFdy(vWorld);
  vec3 right=cross(dy,normal),up=cross(normal,dx);
  float area=dot(dx,right);
  vec3 gradient=(right*dFdx(height)+up*dFdy(height))*sign(area)/max(abs(area),.000001);
  return normalize(normal-clamp(.016*gradient,vec3(-.34),vec3(.34)));
}
vec3 leafSurface(vec3 n,vec3 view,float visibility,float lambert,vec3 mapColor) {
  float tuft=foliagePatch(vSurfaceWorld*.275+vec3(22.1,5.7,2.1));
  float pocket=foliagePatch(vSurfaceWorld*.69+vec3(3.1,1.4,5.8));
  float edge=clamp(uSeasonBand/3.,0.,1.);
  float phase=.075+edge*.76+(tuft-.49)*.40+(pocket-.5)*.09;
  if (uSeasonId==2) {
    float sunward=foliagePatch(vSurfaceWorld*.123+vec3(16.6,7.7,3.8));
    phase+=.33*smoothstep(.45,.75,.61*sunward+.29*tuft+.10*max(n.z,0.));
  }
  float colorIndex=3.999*clamp(phase,0.,1.);
  int band=int(colorIndex);
  vec3 pigment=mix(uLeafPalette[band],uLeafPalette[band+1],smoothstep(0.,1.,fract(colorIndex)));
  float luminance=dot(mapColor,vec3(.2126,.7152,.0722));
  float textureDetail=uTextures && uHasDiffuse?mix(.68,1.25,smoothstep(.10,.51,luminance)):1.;
  pigment*=textureDetail;
  float back=max(0.,-dot(n,uSun));
  float glance=max(0.,dot(-view,uSun));
  float sunWindow=smoothstep(.24,.80,.60*tuft+.40*pocket);
  float skyFacing=clamp(n.z*.5+.5,0.,1.);
  float direct=lambert*(.15+.85*visibility);
  float inLight=(.27+.73*visibility)*(.31+.69*sunWindow);
  float lightPass=(.78*back+.40*pow(glance,2.3)+.15*max(0.,-n.z))*inLight;
  // The crown receives a little colored bounce even when adjacent leaves shadow the direct ray.
  lightPass+=.14*pow(sunWindow,2.2)*(.57+.43*back);
  lightPass*=uTransmission*(uSeasonRole==2?.73:1.)*(.62+.38*textureDetail);
  vec3 tint=mix(pigment,uLeafGlow,.54);
  vec3 fill=pigment*(uAmbient*(.88+.23*skyFacing)+.72*direct+.15*sunWindow);
  float scatter=pow(max(0.,dot(n,normalize(view+uSun))),mix(34.,11.,uRough))*visibility;
  return fill+tint*lightPass+vec3(.048,.065,.024)*scatter;
}
vec3 weatheredSurface(vec3 base,vec3 n,float lambert,float visibility) {
  bool wood=uSeasonRole==3 || uSeasonRole==4;
  if (uSeasonId!=3 && wood) {
    vec3 bark=base*vec3(1.04,.85,.69);
    vec3 shade=bark*vec3(.44,.64,.65)+vec3(.008,.016,.015);
    float warmth=.17+.83*lambert*visibility;
    float mineral=foliagePatch(vWorld*1.61+vec3(1.8,6.7,8.5));
    float moss=smoothstep(.51,.92,n.z)*smoothstep(.58,.81,mineral);
    moss*=uSeasonRole==4?.57:.31;
    return mix(mix(shade,bark,warmth),vec3(.18,.27,.085)*(.67+.49*mineral),moss);
  }
  if (uSeasonId!=3 && uSeasonRole!=5 && uSeasonRole!=7) return base;
  float field=foliagePatch(vWorld*.32+vec3(4.2,7.3,1.4));
  if (uSeasonId!=3) {
    if (uSeasonRole==5 || uSeasonRole==7) {
      vec3 ground=uSeasonId==0?vec3(.63,.75,.36):uSeasonId==2?vec3(.55,.43,.26):vec3(.46,.61,.34);
      return mix(base,ground,(.11+.16*field)*(uSeasonRole==7?1.35:1.));
    }
    return base;
  }
  float grain=foliagePatch(vWorld*1.52+vec3(11.1,3.9,6.7));
  float facing=smoothstep(.24,.76,n.z);
  float pocket=field*.74+grain*.26;
  vec3 frost=mix(vec3(.70,.81,.89),vec3(.96,.98,1.),.42+.42*grain);
  if (uSeasonRole==5 || uSeasonRole==6 || uSeasonRole==7) {
    float lay=facing*smoothstep(.25,.56,pocket);
    if (uSeasonRole==6) lay*=.78;
    return mix(base*vec3(.76,.82,.84),frost,lay*.96);
  }
  if (wood) {
    // Ice builds up on the ridge of exposed branches and feathers over fine twigs.
    bool thickWood=uSeasonRole==4;
    float lift=n.z+(field-.5)*.44;
    float crust=smoothstep(thickWood?.15:-.30,thickWood?.67:.47,lift);
    crust*=.61+.35*smoothstep(.27,.77,pocket);
    vec3 woodShade=base*vec3(.64,.63,.64);
    return mix(woodShade,frost,crust*.93);
  }
  if (uSeasonRole==8 || uSeasonRole==9) return mix(base,frost,.76);
  return base;
}
// Integral of the clear-air portion along the park's vertical transition.
float clearAirIntegral(float height) {
  float t=(height-40.)/25.;
  float x=clamp(t,0.,1.);
  return 25.*(x*x*x*(1.-.5*x)+max(0.,t-1.));
}
float distanceHaze(float distanceToEye) {
  if (uUnderwater) {
    float distanceInWater=max(0.,distanceToEye-uFogRange.x*.55);
    return 1.-exp(-2.25*distanceInWater/max(1.,uFogRange.y-uFogRange.x));
  }
  float haze=smoothstep(uFogRange.x,uFogRange.y,distanceToEye)*.82;
  float high=max(uEye.z,vWorld.z);
  if (uSeasonId<0 || haze<=0. || high<=40.) return haze;

  float low=min(uEye.z,vWorld.z);
  float rise=high-low;
  float clearFraction=rise<.25 ? smoothstep(40.,65.,.5*(high+low)) :
    (clearAirIntegral(high)-clearAirIntegral(low))/rise;
  float airDensity=mix(1.,.18,clamp(clearFraction,0.,1.));
  return 1.-pow(1.-haze,airDensity);
}
void main() {
  if (uPass==1 && vWorld.z<.032) discard;
  if (discardSeasonalSurface()) discard;
  vec3 n=normalize(vNormal);
  vec3 view=normalize(uEye-vWorld);
  bool seasonalLeaf=uSeasonId>=0 && (uSeasonRole==1 || uSeasonRole==2);
  if (!gl_FrontFacing && (uHasMask || seasonalLeaf)) n=-n;
  float d=length(uEye-vWorld);
  float haze=distanceHaze(d);
  vec3 result;
  float alpha=uAlpha;
  if (uPattern==9) {
    vec2 p=vWorld.xy;
    vec2 wave=vec2(sin(p.x*.72+p.y*.37+uTime*.85)+.49*sin(p.x*1.47-p.y*.65-uTime*.73),
                   cos(p.y*.82-p.x*.26+uTime*.63)+.38*cos(p.x*1.64+p.y*1.2+uTime*.73));
    wave*=1.-smoothstep(82.,365.,d);
    n=normalize(vec3(wave*.048,1.));
    float fresnel=.28+.72*pow(1.-max(0.,dot(n,view)),3.1);
    vec3 refl=sceneSky(reflect(-view,n),uHorizon,uZenith,uCloud,uSun);
    if (uReflectOn) {
      vec2 screen=clamp(gl_FragCoord.xy/uResolution+wave*.0022,vec2(.002),vec2(.998));
      refl=texture(uReflection,screen).rgb;
    }
    float shine=pow(max(0.,dot(reflect(-uSun,n),view)),155.);
    vec3 deep=mix(uColor,vec3(.38,.68,.73),smoothstep(30.,220.,d)*.66);
    result=mix(deep,refl,fresnel*.79)+vec3(.45,.37,.24)*shine;
    result=mix(result,uHorizon,smoothstep(140.,610.,d));
  } else {
    vec2 pattern=vec2(.72,.5);
    bool textured=!seasonalLeaf && uTextures && uPattern>0 && uPattern<9;
    if (textured) {
      pattern=surfacePattern(n);
      if (uOriginal) n=surfaceRelief(n,pattern.g);
    }
    float lambert=max(0.,dot(n,uSun));
    vec3 sunlight=uLightTint;
    float visibility=pcf(vLight.xyz/vLight.w*.5+.5,n);
    vec3 mapColor=uTextures && uHasDiffuse?texture(uDiffuse,vUV).rgb:vec3(1.);
    vec3 lit;
    vec3 emissiveBase=uColor*mapColor;
    float spec=pow(max(0.,dot(n,normalize(view+uSun))),mix(96.,8.,uRough));
    if (seasonalLeaf) {
      lit=leafSurface(n,view,visibility,lambert,mapColor);
    } else {
      vec3 hemispheric=mix(vec3(.67,.78,.74),vec3(.94,1.02,1.08),n.z*.5+.5)*uAmbient;
      vec3 base=uColor*mapColor;
      if (textured) base*=mix(.695,1.137,pattern.r);
      if (uSeasonId>=0 && uSeasonRole>=3) base=weatheredSurface(base,n,lambert,visibility);
      if (uHasMask) {
        lambert=mix(lambert,.40,.28);
        hemispheric+=vec3(.115,.132,.058);
      }
      emissiveBase=base;
      lit=base*(hemispheric+sunlight*(.58*lambert*visibility+.08));
      lit+=sunlight*spec*(.045+uMetal*.19)*visibility;
      if (uUnderwater) {
        float a=vWorld.x*.68+vWorld.y*.39+.46*sin(vWorld.y*.39);
        float b=vWorld.x*.31-vWorld.y*.71+.57*cos(vWorld.x*.42);
        float caustic=pow(max(0.,sin(a+uTime*.24)*cos(b-uTime*.17)),5.);
        lit+=vec3(.16,.40,.44)*caustic*lambert*visibility*.24;
      }
      if (uLocalLightCount>0) {
        float warmth=0.;
        for (int i=0;i<uLocalLightCount;i++) {
          vec4 lamp=uLocalLights[i];
          vec3 delta=lamp.xyz-vWorld;
          float dist=length(delta*vec3(1.,1.,1.35));
          float strength=1.-smoothstep(1.2,lamp.w,dist);
          float facing=max(0.,dot(n,delta/max(.01,length(delta))));
          warmth+=strength*(.19+.86*facing);
        }
        lit+=base*vec3(1.38,.90,.42)*min(.83,warmth);
      }
      if (uSeasonId==3 && uSeasonRole==9) {
        float icyRim=pow(1.-abs(dot(n,view)),2.);
        lit=mix(lit,vec3(.88,.94,.99),.30+.18*icyRim);
      }
    }
    lit=mix(lit,emissiveBase+vec3(.1,.07,.02),clamp(uEmission*.44,0.,.83));
    if (uAlpha<.999) {
      float fresnel=pow(1.-abs(dot(n,view)),3.);
      lit=mix(lit,vec3(.67,.86,.88),.45*fresnel+spec*.1);
      alpha=clamp(uAlpha+fresnel*.28+spec*.13,0.,.88);
    }
    result=mix(lit,uFog,haze);
  }
  outColor=vec4(expose(result,uExposure),alpha);
}`;


  // Use a stable seed per instance. The volume returns the same positions for every camera and time sample.
  const PARTICLE_VERTEX = HEADER + `
uniform mat4 uVP,uLightVP;
uniform vec3 uEye,uRight,uUp;
uniform float uParticleTime;
uniform vec4 uZoneXY[4];
uniform vec3 uZoneHeights[4];
uniform ivec4 uZoneEnd;
uniform vec2 uFallSpeed,uDriftSpeed,uSwayWidth,uLifetimeFade;
uniform bool uSnow,uShadowOn;
uniform sampler2D uShadow;
out vec2 vCorner;
out float vFade;
flat out vec3 vPigment;
uint mixBits(uint x) {
  x^=x>>16;
  x*=0x7feb352du;
  x^=x>>15;
  x*=0x846ca68bu;
  return x^(x>>16);
}
float sampleSeed(uint seed,uint channel) {
  return float(mixBits(seed*0x9e3779b9u+channel)&0x00ffffffu)/16777216.;
}
vec2 ring(vec2 center,float radius,float yaw,float r) {
  return center+vec2(cos(yaw),sin(yaw))*radius*r;
}
void main() {
  int instance=gl_InstanceID;
  int layer=instance<uZoneEnd.x?0:instance<uZoneEnd.y?1:instance<uZoneEnd.z?2:3;
  int layerStart=layer==0?0:uZoneEnd[layer-1];
  uint seed=uint(instance-layerStart)+1u+uint(layer)*6559u+(uSnow?91333u:0u);
  float x=sampleSeed(seed,1u), y=sampleSeed(seed,2u), phase=sampleSeed(seed,3u);
  float fall=sampleSeed(seed,4u), glide=sampleSeed(seed,5u), size=sampleSeed(seed,6u), color=sampleSeed(seed,7u);
  float angle=x*6.283185;
  vec4 extent=uZoneXY[layer];
  vec3 zone=uZoneHeights[layer];
  vec2 origin=zone.z>.5 ? ring(extent.xy,extent.z,angle,sqrt(y)) : mix(extent.xy,extent.zw,vec2(x,y));
  float floorZ=zone.x+.79*sampleSeed(seed,8u);
  float top=zone.y+mix(-.76,2.44,sampleSeed(seed,9u));
  float speed=mix(uFallSpeed.x,uFallSpeed.y,fall);
  float drift=mix(uDriftSpeed.x,uDriftSpeed.y,glide);
  float swing=mix(uSwayWidth.x,uSwayWidth.y,size);
  float duration=(top-floorZ)/speed;
  float age=fract(uParticleTime/duration+phase)*duration;
  float meander=age*(uSnow?1.97:1.65)+angle;
  float sway=sin(meander);
  vec2 xy=origin+vec2(.8,.6)*drift*age+vec2(-.6,.8)*sway*swing;
  float z=top-speed*age+sin(meander+1.8)*(uSnow?.034:.082);
  vec3 p=vec3(xy,z);
  float d=length(uEye-p);
  float lifeFade=min(smoothstep(0.,uLifetimeFade.x,age),smoothstep(0.,uLifetimeFade.y,duration-age));
  float fill=smoothstep(.58,1.6,d)*(1.-smoothstep(uSnow?62.:66.,uSnow?104.:106.,d));
  float wallGap=max(max(20.6-xy.x,xy.x-51.2),max(-.4-xy.y,xy.y-32.46));
  // Exclude the shell volume so viewing from inside or through a broken window stays plausible.
  if (p.z<44.17) fill*=smoothstep(-.05,.30,wallGap);
  vFade=lifeFade*fill;
  if (vFade<.005) {
    gl_Position=vec4(2.,2.,2.,1.);
    return;
  }

  vec3 nearShadow=(uLightVP*vec4(p,1.)).xyz*.5+.5;
  float inSun=1.;
  if (uShadowOn && all(greaterThan(nearShadow,vec3(.001))) && all(lessThan(nearShadow,vec3(.999)))) {
    float depth=texture(uShadow,nearShadow.xy).r;
    inSun=step(nearShadow.z-.0008,depth);
  }
  vec3 rust=mix(vec3(.68,.225,.069),vec3(.94,.66,.26),color);
  vPigment=uSnow ? mix(vec3(.72,.83,.91),vec3(.96,.98,1.),color)*mix(.82,1.,inSun) :
                   rust*mix(.67,1.,inSun);

  vec2 c=vec2((gl_VertexID&1)==1 ? 1. : -1., gl_VertexID>=2 ? 1. : -1.);
  vCorner=c;
  float growth=mix(.5,1.,lifeFade);
  float lengthSize=(uSnow ? mix(.023,.068,size) : mix(.073,.174,size))*growth;
  vec3 offset;
  if (uSnow) {
    float roll=angle+.81*age+.24*sway;
    mat2 turn=mat2(cos(roll),sin(roll),-sin(roll),cos(roll));
    vec2 flake=turn*(c*lengthSize*vec2(1.,.89));
    offset=uRight*flake.x+uUp*flake.y;
  } else {
    float roll=angle+1.04*age;
    vec3 along=vec3(cos(roll),sin(roll),0.);
    vec3 across=vec3(-along.y,along.x,0.);
    float flip=angle+2.64*age;
    float dip=1.19*sway;
    along=along*cos(dip)+vec3(0.,0.,sin(dip));
    across=across*cos(flip)+cross(along,across)*sin(flip);
    offset=lengthSize*(along*c.x+across*c.y*.51);
  }
  gl_Position=uVP*vec4(p+offset,1.);
}`;
  const PARTICLE_FRAGMENT = HEADER + `
in vec2 vCorner;
in float vFade;
flat in vec3 vPigment;
out vec4 outColor;
uniform bool uSnow;
uniform float uExposure;
void main() {
  vec2 p=vCorner;
  float edge;
  vec3 lit;
  if (uSnow) {
    edge=length(p*vec2(.97,1.05))+.13*abs(p.x+p.y)-.79;
    lit=vPigment*(1.-.12*length(p));
  } else {
    float vein=.15*sin(p.x*2.6);
    float away=abs(p.y-vein);
    float serration=.055*cos(p.x*25.);
    edge=away-(.82+.08*p.x)*(1.-pow(abs(p.x),1.58))+.075+serration;
    edge=max(edge,abs(p.x)-.90);
    lit=vPigment*(.78+.18*smoothstep(-.33,.30,p.y-vein)+.13*(1.-smoothstep(.026,.13,away)));
  }
  float width=clamp(fwidth(edge)*.61,.028,.24);
  float opacity=(1.-smoothstep(-width,width,edge))*vFade*(uSnow?.89:.96);
  if (opacity<.14) discard;
  outColor=vec4(clamp(lit*pow(2.,.44*uExposure),0.,1.),opacity);
}`;

  function program(gl, vertex, fragment) {
    function compile(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader,source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    }
    const p = gl.createProgram();
    const v = compile(gl.VERTEX_SHADER,vertex), f = compile(gl.FRAGMENT_SHADER,fragment);
    gl.attachShader(p,v);
    gl.attachShader(p,f);
    gl.linkProgram(p);
    gl.deleteShader(v);
    gl.deleteShader(f);
    if (!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return {handle:p, u:new Proxy({}, {get:(map,key) => {
      if (!(key in map)) map[key] = gl.getUniformLocation(p,key);
      return map[key];
    }})};
  }
  const pagesBase="https://evelynnn0378.github.io/longyou-world/";
  const rawBase="https://raw.githubusercontent.com/Evelynnn0378/longyou-world/main/docs/";
  let preferRaw=false;
  async function fetchChunk(asset, abort, onBytes) {
    const source=new URL(asset.file,document.baseURI);
    const raw=source.href.startsWith(pagesBase) ? new URL(asset.file,rawBase) : null;
    const first=raw && preferRaw ? raw : source;
    const alternate=first===source ? raw : source;
    const attempts=[[first,16000]];
    if (alternate) attempts.push([alternate,24000]);
    attempts.push([first,40000]);
    let failure;
    for (const [url,timeout] of attempts) {
      abort.throwIfAborted();
      const controller=new AbortController();
      const cancel=()=>controller.abort();
      abort.addEventListener("abort",cancel,{once:true});
      let timer;
      const resetTimer=()=>{
        clearTimeout(timer);
        timer=setTimeout(cancel,timeout);
      };
      resetTimer();
      onBytes?.(0);
      try {
        const response=await fetch(url,{signal:controller.signal});
        if (!response.ok) throw new Error("下载失败（"+response.status+"）");
        const reader=response.body.getReader();
        const bytes=new Uint8Array(asset.bytes);
        let received=0;
        resetTimer();
        for (;;) {
          const {done,value}=await reader.read();
          if (done) break;
          bytes.set(value,received);
          received+=value.length;
          onBytes?.(received);
          resetTimer();
        }
        if (received!==bytes.length) throw new Error("场景数据下载不完整");
        if (url===alternate) preferRaw=url===raw;
        return bytes;
      } catch(error) {
        const timedOut=controller.signal.aborted;
        controller.abort();
        abort.throwIfAborted();
        failure=timedOut ? new Error("网络中断，点击重试") : error;
      } finally {
        clearTimeout(timer);
        abort.removeEventListener("abort",cancel);
      }
    }
    throw failure;
  }

  async function loadPack(asset, progress) {
    const cache=await openModelCache();
    const cached=await cache?.match(asset.key).catch(()=>null);
    if (cached) {
      try {
        const pack=await decodePack(cached.body);
        progress?.(100);
        return pack;
      } catch {
        await cache.delete(asset.key).catch(()=>{});
      }
    }
    const controller=new AbortController();
    let completed=0, next=0;
    const pieces=new Array(asset.files.length);
    const read=async()=>{
      while (next<asset.files.length) {
        const i=next++;
        const piece=await fetchChunk(asset.files[i],controller.signal);
        pieces[i]=piece;
        completed+=piece.length;
        progress?.(Math.round(100*completed/asset.bytes));
      }
    };
    try {
      await Promise.all([read(),read(),read()]);
    } catch(error) {
      controller.abort();
      throw error;
    }
    const compressed=new Blob(pieces,{type:"application/octet-stream"});
    const pack=await decodePack(compressed.stream());
    cache?.put(asset.key,new Response(compressed)).catch(()=>{});
    return pack;
  }
  const openModelCache=async()=>{
    try { return await window.caches?.open("longyou-world-models"); }
    catch { return null; }
  };
  async function decodePack(stream) {
    const buffer=await new Response(stream.pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
    const view=new DataView(buffer);
    if (buffer.byteLength<8 || view.getUint32(0)!==0x4c595032) throw new Error("场景文件格式有误");
    const length=view.getUint32(4,true);
    if (length>buffer.byteLength-8) throw new Error("场景文件下载不完整");
    const packed=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,8,length)));
    packed.content=new Uint8Array(buffer,8+length);
    if (packed.content.length!==packed.bytes) throw new Error("场景文件校验失败");
    return packed;
  }

  function unfold(bytes, offset, rows, stride) {
    if (!Number.isInteger(offset) || !Number.isInteger(rows) || offset<0 || rows<1 ||
        offset+rows*stride>bytes.length) throw new Error("网格数据长度有误");
    const result=new Uint8Array(rows*stride);
    for (let column=0;column<stride;column++) {
      let previous=0, from=offset+column*rows;
      for(let i=column;i<result.length;i+=stride) {
        previous=(previous+bytes[from++])&255;
        result[i]=previous;
      }
    }
    return result;
  }

  class Renderer {
    constructor(canvas, handheld=false) {
      this.canvas = canvas;
      this.handheld = handheld;
      const gl = this.gl = canvas.getContext("webgl2", {alpha:false, antialias:!handheld, powerPreference:"high-performance"});
      if (!gl) throw new Error("此浏览器未提供 WebGL 2");
      const debug=gl.getExtension("WEBGL_debug_renderer_info");
      this.software=Boolean(debug && /swiftshader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)));
      this.anisotropy=gl.getExtension("EXT_texture_filter_anisotropic");
      this.mesh = program(gl,MESH,SURFACE);
      this.shadowProgram = program(gl,MESH,SHADOW);
      this.sky = program(gl,QUAD,SKY);
      this.quad = gl.createVertexArray();
      this.particles = null;
      const limitedMemory=(navigator.deviceMemory??8)<=4;
      this.reducedParticles=this.software || limitedMemory || matchMedia("(pointer: coarse)").matches;
      this.white = this.texture(null,false);
      this.hallSky = null;
      this.hallSkyReady = false;
      this.originalSky = null;
      this.originalPatterns = null;
      this.scenes = new Map();
      this.shadow = null;
      this.reflection = null;
      this.imageCache = new Map();
      this.patterns = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY,this.patterns);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY,8,gl.RGBA8,128,128,9);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      for (let i=0;i<9;i++) {
        const blank=new Uint8Array(128*128*4).fill(207);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY,0,0,0,i,128,128,1,gl.RGBA,gl.UNSIGNED_BYTE,blank);
      }
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      this.resourceVersion=0;
    }
    loadPatterns(urls) {
      const gl=this.gl;
      urls.forEach((url,i) => {
        const img = new Image();
        img.fetchPriority="low";
        img.onload = () => {
          const scratch = document.createElement("canvas");
          scratch.width=scratch.height=128;
          const ctx=scratch.getContext("2d",{willReadFrequently:true});
          ctx.drawImage(img,0,0);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D_ARRAY,this.patterns);
          gl.texSubImage3D(gl.TEXTURE_2D_ARRAY,0,0,0,i,128,128,1,gl.RGBA,gl.UNSIGNED_BYTE,ctx.getImageData(0,0,128,128).data);
          gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
          this.resourceVersion++;
        };
        img.src=url;
      });
    }
    sharpenTexture(target) {
      if (!this.anisotropy) return;
      const gl=this.gl, filter=this.anisotropy;
      gl.texParameterf(target,filter.TEXTURE_MAX_ANISOTROPY_EXT,
        Math.min(8,gl.getParameter(filter.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    }
    async originalSurface(pairs, download) {
      if (this.originalPatterns) return;
      const gl=this.gl, {width,height}=pairs[0][0], target=gl.TEXTURE_2D_ARRAY;
      const texture=gl.createTexture(), scratch=document.createElement("canvas");
      scratch.width=width;
      scratch.height=height;
      const ctx=scratch.getContext("2d",{willReadFrequently:true});
      const layer=new Uint8Array(width*height*2);
      gl.bindTexture(target,texture);
      gl.texStorage3D(target,1+Math.floor(Math.log2(Math.max(width,height))),gl.RG8,width,height,pairs.length);
      try {
        for (const [i,pair] of pairs.entries()) {
          const blobs=await Promise.all(pair.map(asset=>download.get(asset)));
          for (const [channel,blob] of blobs.entries()) {
            const image=await createImageBitmap(blob,{colorSpaceConversion:"none"});
            try {
              if (image.width!==width || image.height!==height) throw new Error("原始材质尺寸不一致");
              ctx.drawImage(image,0,0);
              const pixels=ctx.getImageData(0,0,width,height).data;
              for(let j=0;j<width*height;j++) layer[2*j+channel]=pixels[4*j];
            } finally { image.close(); }
          }
          download.signal.throwIfAborted();
          gl.bindTexture(target,texture);
          gl.texSubImage3D(target,0,0,0,i,width,height,1,gl.RG,gl.UNSIGNED_BYTE,layer);
        }
        gl.generateMipmap(target);
        gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        this.sharpenTexture(target);
        if (gl.getError()!==gl.NO_ERROR) throw new Error("原始表面贴图无法载入");
        if (this.originalPatterns) gl.deleteTexture(texture);
        else this.originalPatterns={texture,width,height};
      } catch(error) {
        gl.deleteTexture(texture);
        throw error;
      }
    }
    async originalImage(asset, download, sky=false) {
      const blob=await download.get(asset);
      const gl=this.gl;
      const image=await createImageBitmap(blob,{imageOrientation:"flipY",premultiplyAlpha:"none",colorSpaceConversion:"none"});
      let texture;
      try {
        download.signal.throwIfAborted();
        if (image.width!==asset.width || image.height!==asset.height) throw new Error("原始贴图尺寸校验失败");
        texture=gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D,texture);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        if (sky) gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        this.sharpenTexture(gl.TEXTURE_2D);
        if (gl.getError()!==gl.NO_ERROR) throw new Error("原始贴图无法载入");
        this.resourceVersion++;
        return {texture,ready:true,width:image.width,height:image.height};
      } catch(error) {
        if (texture) gl.deleteTexture(texture);
        throw error;
      } finally { image.close(); }
    }
    texture(uri,repeat,onReady,lowPriority=false) {
      const gl=this.gl, texture=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,texture);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,255,255,255]));
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,repeat?gl.REPEAT:gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,repeat?gl.REPEAT:gl.CLAMP_TO_EDGE);
      if (uri) {
        const img=new Image();
        img.fetchPriority=lowPriority?"low":"auto";
        img.onload=() => {
          gl.bindTexture(gl.TEXTURE_2D,texture);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
          gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,img);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
          this.resourceVersion++;
          if (onReady) onReady();
        };
        img.onerror=()=>{
          img.onerror=null;
          setTimeout(()=>{img.src=uri;},1200);
        };
        img.src=uri;
      }
      return texture;
    }
    makeShadow(original) {
      const gl=this.gl;
      const size=Math.min(original?(this.handheld || this.software?2048:4096):this.handheld?1024:1536,
        gl.getParameter(gl.MAX_TEXTURE_SIZE));
      if (this.shadow) {
        gl.deleteTexture(this.shadow.depth);
        gl.deleteFramebuffer(this.shadow.fbo);
      }
      const depth=gl.createTexture(), fbo=gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D,depth);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.DEPTH_COMPONENT24,size,size,0,gl.DEPTH_COMPONENT,gl.UNSIGNED_INT,null);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,depth,0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      const complete=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      if (complete) return {depth,fbo,size,original,slug:null,version:-1};
      gl.deleteTexture(depth);
      gl.deleteFramebuffer(fbo);
      return null;
    }
    makeReflection(width,height,original) {
      const gl=this.gl, scale=original ? .60 : .43;
      const w=Math.max(64,Math.round(width*scale)), h=Math.max(64,Math.round(height*scale));
      if (this.reflection?.w===w && this.reflection?.h===h) return;
      if (this.reflection) {
        gl.deleteTexture(this.reflection.color);
        gl.deleteFramebuffer(this.reflection.fbo);
        gl.deleteRenderbuffer(this.reflection.depth);
      }
      const color=this.texture(null,false), depth=gl.createRenderbuffer(), fbo=gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D,color);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      gl.bindRenderbuffer(gl.RENDERBUFFER,depth);
      gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,w,h);
      gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,color,0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
      const complete=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      this.reflection=complete?{color,depth,fbo,w,h}:null;
    }
    resize(original=false) {
      const limit=original?(this.handheld || this.software?1920:3840):this.handheld?760:this.software?1050:1500;
      const scale=original?devicePixelRatio||1:this.handheld?1.0:this.software?.83:1.22;
      const ratio=Math.min(scale,devicePixelRatio||1,
                           limit/Math.max(1,this.canvas.clientWidth,this.canvas.clientHeight));
      const w=Math.max(1,Math.round(this.canvas.clientWidth*ratio)), h=Math.max(1,Math.round(this.canvas.clientHeight*ratio));
      if (this.canvas.width===w && this.canvas.height===h) return false;
      this.canvas.width=w;
      this.canvas.height=h;
      return true;
    }
    load(slug,packed,spec,seasonLooks,motion) {
      if (this.scenes.has(slug)) return this.scenes.get(slug);
      const gl=this.gl;
      if (slug==="hall" && !this.hallSky) {
        this.hallSky=this.texture(HALL_SKY_IMAGE,true,()=>{ this.hallSkyReady=true; },true);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      }
      const scene=this.makeScene(slug,spec,seasonLooks,motion);
      this.addMeshes(scene,packed);
      this.scenes.set(slug,scene);
      return scene;
    }
    makeScene(slug,spec,seasonLooks,motion,original=false) {
      const baseLighting={id:-1,light:lightMatrix(spec),fog:rgb(spec.fog),sky:spec.sky.map(rgb),
                          sun:norm(spec.sun),ambient:spec.ambient,tint:spec.underwater?[.50,.83,1.07]:[1.10,1.045,.92]};
      const seasons=slug==="park"?Object.fromEntries(Object.keys(SEASONS).map(name=>
        [name,seasonLighting(spec,name,seasonLooks?.[name])])):null;
      const weather=seasons?Object.fromEntries(Object.keys(WEATHER).map(key=>
        [key,weatherLayout(key,motion,this.reducedParticles?.51:1)])):null;
      return {slug,spec,original,liftZ:0,solid:[],glass:[],water:[],textures:new Map(),buffers:[],baseLighting,seasons,weather,
        windAmplitude:motion?.wind?.amplitude_m,lights:new Float32Array((spec.lights||[]).slice(0,12).flat())};
    }
    disposeOriginal(scene) {
      scene.disposed=true;
      const gl=this.gl;
      for (const part of [...scene.solid,...scene.glass,...scene.water]) gl.deleteVertexArray(part.vao);
      for (const buffer of scene.buffers) gl.deleteBuffer(buffer);
      for (const image of scene.textures.values()) gl.deleteTexture(image.texture);
    }
    async originalTextures(scene, textures, download, valid) {
      for (const [key,asset] of Object.entries(textures)) {
        if (scene.textures.has(key)) continue;
        if (!valid()) return;
        const image=await this.originalImage(asset,download);
        if (!valid()) {
          this.gl.deleteTexture(image.texture);
          return;
        }
        scene.textures.set(key,image);
      }
    }
    addMeshes(scene, packed) {
      const gl=this.gl, raw=packed.content;
      const original=packed.original===true;
      if (original!==scene.original) throw new Error("资源精度与场景不符");
      const stride=original?24:14, normalOffset=original?12:6, uvOffset=original?16:10;
      const coordinateType=original?gl.FLOAT:gl.UNSIGNED_SHORT;
      const padded=bytes=>Math.ceil(bytes/4)*4;
      const locationBytes=part=>padded(part.vertexCount*stride)+part.repeat*64;
      const indexBytes=part=>padded(part.count*part.indexBytes);
      const indices=gl.createBuffer(), attributes=gl.createBuffer();
      const uploaded=[];
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER,attributes);
      gl.bufferData(gl.ARRAY_BUFFER,packed.parts.reduce((n,part)=>n+locationBytes(part),0),gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,indices);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,packed.parts.reduce((n,part)=>n+indexBytes(part),0),gl.STATIC_DRAW);
      let vertex=0, index=0;
      try {
        for (const part of packed.parts) {
          const vao=gl.createVertexArray(), instance=vertex+padded(part.vertexCount*stride);
          uploaded.push(part);
          part.vao=vao;
          gl.bindVertexArray(vao);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,indices);
          gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER,index,unfold(raw,part.index,part.count,part.indexBytes));
          gl.bufferSubData(gl.ARRAY_BUFFER,vertex,unfold(raw,part.vertex,part.vertexCount,stride));
          gl.bufferSubData(gl.ARRAY_BUFFER,instance,unfold(raw,part.instance,part.repeat,64));
          gl.enableVertexAttribArray(0);
          gl.vertexAttribPointer(0,3,coordinateType,!original,stride,vertex);
          gl.enableVertexAttribArray(1);
          gl.vertexAttribPointer(1,4,gl.BYTE,true,stride,vertex+normalOffset);
          gl.enableVertexAttribArray(2);
          gl.vertexAttribPointer(2,2,coordinateType,!original,stride,vertex+uvOffset);
          for(let i=0;i<4;i++) {
            gl.enableVertexAttribArray(3+i);
            gl.vertexAttribPointer(3+i,4,gl.FLOAT,false,64,instance+16*i);
            gl.vertexAttribDivisor(3+i,1);
          }
          part.offset=index;
          part.indexType=part.indexBytes===2?gl.UNSIGNED_SHORT:gl.UNSIGNED_INT;
          part.seasonMaterial=scene.slug==="park"?seasonMaterial(part.mat):{role:SEASON_ROLE.none,band:0};
          vertex+=locationBytes(part);
          index+=indexBytes(part);
        }
        const error=gl.getError();
        if (error!==gl.NO_ERROR) throw new Error("WebGL 网格载入错误 "+error);
      } catch(error) {
        for (const part of uploaded) gl.deleteVertexArray(part.vao);
        gl.deleteBuffer(indices);
        gl.deleteBuffer(attributes);
        throw error;
      } finally { gl.bindVertexArray(null); }

      scene.buffers.push(indices,attributes);
      for (const part of uploaded) {
        const {mat}=part;
        const group=mat.pattern===9?"water":mat.alpha<.999?"glass":"solid";
        scene[group].push(part);
      }
      for (const [key, asset] of Object.entries(packed.textures)) {
        let image=this.imageCache.get(asset.url);
        if (!image) {
          image={ready:false};
          image.texture=this.texture(asset.url,true,()=>{image.ready=true;},!asset.mask);
          this.imageCache.set(asset.url,image);
        }
        scene.textures.set(key,image);
      }
      this.resourceVersion++;
    }
    bind(unit, texture, type=this.gl.TEXTURE_2D) {
      this.gl.activeTexture(this.gl.TEXTURE0+unit);
      this.gl.bindTexture(type,texture);
    }
    geometry(part, u) {
      const gl=this.gl;
      const {positionOrigin,positionExtent,uvOrigin,uvExtent}=part;
      gl.uniform3f(u.uPositionOrigin,...(positionOrigin||[0,0,0]));
      gl.uniform3f(u.uPositionExtent,...(positionExtent||[1,1,1]));
      gl.uniform2f(u.uUVOrigin,...(uvOrigin||[0,0]));
      gl.uniform2f(u.uUVExtent,...(uvExtent||[1,1]));
      gl.bindVertexArray(part.vao);
      gl.drawElementsInstanced(gl.TRIANGLES,part.count,part.indexType,part.offset,part.repeat);
    }
    showPart(part,lighting) {
      if (lighting.id<0) return true;
      const {role}=part.seasonMaterial;
      return lighting.id===3 ? role!==SEASON_ROLE.leaf && role!==SEASON_ROLE.canopy :
        role!==SEASON_ROLE.snow && role!==SEASON_ROLE.rime;
    }
    readyMask(scene, part) {
      const mask=scene.textures.get(part.mat.mask);
      return mask?.ready ? mask.texture : null;
    }
    bindSeason(u,part,lighting) {
      const gl=this.gl, {mat,seasonMaterial}=part;
      const fill=Number.isFinite(mat.seasonFill)?clamp(mat.seasonFill,0,1):(lighting.fill??1);
      const fallbackCut=seasonMaterial.role===SEASON_ROLE.leaf ? .42 : .44;
      const cut=Number.isFinite(mat.leafCutout)?clamp(mat.leafCutout,0,1):fallbackCut;
      gl.uniform1i(u.uSeasonRole,seasonMaterial.role);
      gl.uniform1f(u.uSeasonBand,seasonMaterial.band);
      gl.uniform1f(u.uSeasonFill,fill);
      gl.uniform1f(u.uLeafCutout,cut);
    }
    bindWind(uniform,part,amplitude) {
      this.gl.uniform1f(uniform.uWindAmplitude,movingFoliage(part.seasonMaterial.role)?amplitude:0);
    }
    drawShadow(scene,lighting,motion) {
      const gl=this.gl, shadow=this.shadow, pr=this.shadowProgram;
      if (shadow.slug===scene.slug && shadow.version===this.resourceVersion && shadow.season===lighting.id
          && shadow.wind===motion.shadowKey && (scene.liftMoving || shadow.liftZ===scene.liftZ)) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER,shadow.fbo);
      gl.viewport(0,0,shadow.size,shadow.size);
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(pr.handle);
      gl.uniformMatrix4fv(pr.u.uVP,false,lighting.light);
      gl.uniform1i(pr.u.uMask,2);
      gl.uniform1i(pr.u.uSeasonId,lighting.id);
      gl.uniform1f(pr.u.uWindTime,motion.time);
      const planes=scene.original?frustumPlanes(lighting.light):null;
      for(const part of scene.solid) {
        if (!this.showPart(part,lighting) || (part.mat.movement==="fish" || part.mat.movement==="rowboat")) continue;
        const lift=part.mat.movement==="lift" ? scene.liftZ : 0;
        if (!meshVisible(part.bounds,planes,lift)) continue;
        const mask=this.readyMask(scene,part);
        if (part.mat.mask && !mask) continue;
        this.bindSeason(pr.u,part,lighting);
        this.bindWind(pr.u,part,motion.amplitude);
        gl.uniform1f(pr.u.uLiftZ,lift);
        gl.uniform1i(pr.u.uHasMask,Boolean(mask));
        this.bind(2,mask||this.white);
        this.geometry(part,pr.u);
      }
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      shadow.liftZ=scene.liftZ;
      shadow.slug=scene.slug;
      shadow.version=this.resourceVersion;
      shadow.season=lighting.id;
      shadow.wind=motion.shadowKey;
    }
    bindSky(uniforms,scene) {
      const gl=this.gl, sky=scene.original?this.originalSky?.texture:this.hallSkyReady?this.hallSky:null;
      const useHall=scene.slug==="hall" && Boolean(sky);
      gl.uniform1i(uniforms.uUseHallSky,useHall);
      gl.uniform1i(uniforms.uParkSeasonSky,scene.slug==="park");
      gl.uniform1i(uniforms.uUnderwater,Boolean(scene.spec.underwater));
      gl.uniform1i(uniforms.uHallSky,5);
      this.bind(5,useHall?sky:this.white);
    }
    drawSky(scene, cam, options, lighting) {
      const gl=this.gl, pr=this.sky;
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(pr.handle);
      this.bindSky(pr.u,scene);
      gl.uniform3fv(pr.u.uRight,cam.right);
      gl.uniform3fv(pr.u.uUp,cam.up);
      gl.uniform3fv(pr.u.uForward,cam.forward);
      gl.uniform2f(pr.u.uExtent,cam.height*cam.aspect,cam.height);
      gl.uniform3fv(pr.u.uHorizon,lighting.sky[0]);
      gl.uniform3fv(pr.u.uZenith,lighting.sky[1]);
      gl.uniform3fv(pr.u.uCloud,lighting.sky[2]);
      gl.uniform3fv(pr.u.uSun,lighting.sun);
      gl.uniform1f(pr.u.uExposure,options.exposure);
      gl.bindVertexArray(this.quad);
      gl.drawArrays(gl.TRIANGLES,0,3);
      gl.enable(gl.DEPTH_TEST);
    }
    drawParticles(cam,lighting,options,time,weather) {
      const gl=this.gl, snow=lighting.id===3;
      this.particles ??= program(gl,PARTICLE_VERTEX,PARTICLE_FRAGMENT);
      const {handle,u}=this.particles;
      gl.useProgram(handle);
      gl.bindVertexArray(this.quad);
      gl.uniformMatrix4fv(u.uVP,false,cam.vp);
      gl.uniformMatrix4fv(u.uLightVP,false,lighting.light);
      gl.uniform3fv(u.uEye,cam.eye);
      gl.uniform3fv(u.uRight,cam.right);
      gl.uniform3fv(u.uUp,cam.up);
      gl.uniform1f(u.uParticleTime,time);
      gl.uniform1f(u.uExposure,options.exposure);
      gl.uniform1i(u.uSnow,snow);
      gl.uniform1i(u.uShadow,3);
      gl.uniform1i(u.uShadowOn,Boolean(options.shadows && this.shadow));
      gl.uniform4fv(u["uZoneXY[0]"],weather.xy);
      gl.uniform3fv(u["uZoneHeights[0]"],weather.heights);
      gl.uniform4iv(u.uZoneEnd,weather.end);
      gl.uniform2fv(u.uFallSpeed,weather.speed);
      gl.uniform2fv(u.uDriftSpeed,weather.drift);
      gl.uniform2fv(u.uSwayWidth,weather.sway);
      gl.uniform2fv(u.uLifetimeFade,weather.fade);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,weather.count);
    }
    drawScene(scene,cam,w,h,options,time,inReflection,waterReflection,lighting,motion) {
      const gl=this.gl, pr=this.mesh, u=pr.u;
      gl.viewport(0,0,w,h);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      this.drawSky(scene,cam,options,lighting);
      gl.useProgram(pr.handle);
      this.bindSky(u,scene);
      gl.uniformMatrix4fv(u.uVP,false,cam.vp);
      gl.uniformMatrix4fv(u.uLightVP,false,lighting.light);
      gl.uniform3fv(u.uEye,cam.eye);
      gl.uniform3fv(u.uSun,lighting.sun);
      gl.uniform3fv(u.uFog,lighting.fog);
      gl.uniform3fv(u.uHorizon,lighting.sky[0]);
      gl.uniform3fv(u.uZenith,lighting.sky[1]);
      gl.uniform3fv(u.uCloud,lighting.sky[2]);
      gl.uniform3fv(u.uLightTint,lighting.tint);
      gl.uniform1i(u.uSeasonId,lighting.id);
      if (lighting.id>=0) {
        gl.uniform3fv(u["uLeafPalette[0]"],lighting.colors.flat());
        gl.uniform3fv(u.uLeafGlow,lighting.glow);
        gl.uniform1f(u.uTransmission,lighting.transmission);
      }
      gl.uniform2f(u.uFogRange, options.fog?scene.spec.fogStart:9999,options.fog?scene.spec.fogEnd:10000);
      gl.uniform2f(u.uResolution,w,h);
      gl.uniform1f(u.uAmbient,lighting.ambient);
      gl.uniform1f(u.uExposure,options.exposure);
      gl.uniform1f(u.uTime,time);
      gl.uniform1f(u.uWindTime,motion.time);
      gl.uniform1f(u.uSwimTime,options.motion?time:0);
      gl.uniform1i(u.uLocalLightCount,scene.lights.length/4);
      if (scene.lights.length) gl.uniform4fv(u["uLocalLights[0]"],scene.lights);
      gl.uniform1i(u.uPass,inReflection?1:0);
      gl.uniform1i(u.uTextures,options.textures);
      gl.uniform1i(u.uOriginal,scene.original);
      gl.uniform1i(u.uShadowOn,Boolean(options.shadows && this.shadow));
      gl.uniform1i(u.uReflectOn,Boolean(waterReflection));
      gl.uniform1i(u.uPatterns,0);
      gl.uniform1i(u.uDiffuse,1);
      gl.uniform1i(u.uMask,2);
      gl.uniform1i(u.uShadow,3);
      gl.uniform1i(u.uReflection,4);
      this.bind(0,scene.original?this.originalPatterns.texture:this.patterns,gl.TEXTURE_2D_ARRAY);
      this.bind(3,this.shadow?.depth||this.white);
      this.bind(4,waterReflection||this.white);
      const planes=scene.original?frustumPlanes(cam.vp):null;
      const draw=part => {
        if (!this.showPart(part,lighting)) return;
        const {mat}=part;
        const lift=mat.movement==="lift" ? scene.liftZ : 0;
        if (mat.movement!=="rowboat" && !meshVisible(part.bounds,planes,lift)) return;
        const mask=this.readyMask(scene,part);
        if (mat.mask && !mask) return;
        this.bindSeason(u,part,lighting);
        this.bindWind(u,part,motion.amplitude);
        if (mat.movement==="rowboat" && scene.boatPose) gl.uniform4fv(u.uBoatPose,scene.boatPose);
        else gl.uniform4f(u.uBoatPose,0,0,0,0);
        gl.uniform1i(u.uSwim,mat.movement==="fish");
        gl.uniform1f(u.uLiftZ,lift);
        const diffuseAsset=scene.textures.get(mat.diff);
        const diffuse=diffuseAsset?.ready?diffuseAsset.texture:null;
        this.bind(1,diffuse||this.white);
        this.bind(2,mask||this.white);
        gl.uniform1i(u.uHasDiffuse,Boolean(diffuse));
        gl.uniform1i(u.uHasMask,Boolean(mask));
        gl.uniform3fv(u.uColor,mat.color);
        gl.uniform1f(u.uAlpha,mat.alpha);
        gl.uniform1f(u.uMetal,mat.metallic);
        gl.uniform1f(u.uRough,mat.roughness);
        gl.uniform1f(u.uEmission,mat.emission);
        gl.uniform1f(u.uTileSize,mat.scale);
        gl.uniform1i(u.uPattern,mat.pattern);
        this.geometry(part,u);
      };
      scene.solid.forEach(draw);
      if (!inReflection) {
        scene.water.forEach(draw);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
        if (motion.amplitude>0 && (lighting.id===2 || lighting.id===3)) {
          // Opaque scene depth blocks weather behind beams and walls. Nearer glass still blends over it.
          this.drawParticles(cam,lighting,options,motion.time,scene.weather[lighting.id===3?"winter":"autumn"]);
          gl.useProgram(pr.handle);
        }
        gl.depthMask(false);
        const depth=p => dot(diff(p.center,cam.eye),cam.forward)+(p.mat.movement==="lift" ? scene.liftZ*cam.forward[2] : 0);
        scene.glass.sort((a,b) => depth(b)-depth(a)).forEach(draw);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      gl.bindVertexArray(null);
    }
    render(scene,eye,target,options,time,animation=null) {
      const gl=this.gl, {width,height}=this.canvas, aspect=width/height;
      const season=knownSeason(options.season);
      const lighting=scene.seasons?.[season] || scene.baseLighting;
      const amplitude=lighting.id>=0 && animation?.enabled ? (scene.windAmplitude?.[season]??WIND_AMPLITUDE[lighting.id]) : 0;
      const motion={amplitude,time:animation?.time??0,shadowKey:"rest"};
      if (amplitude>0) motion.shadowKey=animation.fixed ? "fixed:"+motion.time : Math.floor(motion.time/1.1);
      if (options.shadows && this.shadow?.original!==scene.original) this.shadow=this.makeShadow(scene.original);
      if (options.shadows && this.shadow) this.drawShadow(scene,lighting,motion);
      const cam=camera(eye,target,options.fov,aspect);
      let reflection=null;
      if (options.reflections && scene.water.length && eye[2]>.06) {
        this.makeReflection(width,height,scene.original);
        if (this.reflection) {
          const {fbo,color,w,h}=this.reflection;
          gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
          this.drawScene(scene,camera(eye,target,options.fov,aspect,true),w,h,options,time,true,null,lighting,motion);
          reflection=color;
        }
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      this.drawScene(scene,cam,width,height,options,scene.slug==="park" && animation?.fixed?animation.time:time,false,reflection,lighting,motion);
    }
  }
  return {Renderer,loadPack,fetchChunk,decodePack,add,diff,scale,norm,clamp,radians};
})();
