"use strict";
const cv=document.getElementById('gl');
const gl=cv.getContext('webgl2',{antialias:true,alpha:false,powerPreference:'high-performance'});
if(!gl){const e=document.getElementById('err');e.style.display='grid';e.textContent='Tu navegador no expone WebGL2. Prueba Chrome/Edge/Firefox recientes o un móvil con Android 7+.';throw new Error('no webgl2');}

function sh(type,src){const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s)+'\n'+src);return s;}
function prog(vs,fs){const p=gl.createProgram();gl.attachShader(p,sh(gl.VERTEX_SHADER,vs));gl.attachShader(p,sh(gl.FRAGMENT_SHADER,fs));gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));return p;}

/* ============ PASTO: 1 ramillete = 6 briznas (3x2), cada brizna 1 quad = 2 tris ============ */
const GV=`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
layout(location=2) in vec2 aUV;
uniform mat4 uVP; uniform vec3 uCam;
uniform float uTime,uWind,uBladeH,uRings,uDens,uCount,uCull;
uniform vec2 uHalf;              // medio campo en x,z (37,55)
out vec2 vUV; out vec3 vCol; out vec3 vN; out float vLit;
uint pcg(uint v){v^=v>>16;v*=0x7feb352du;v^=v>>15;v*=0x846ca68bu;v^=v>>16;return v;}
float rnd(uint s){return float(pcg(s)^0x9e3779b9u)/4294967296.0;}
void main(){
  uint id=uint(gl_InstanceID);
  float cols=ceil(sqrt(uCount*(uHalf.x/uHalf.y)));
  float rows=ceil(uCount/cols);
  vec2 cell=vec2(2.0*uHalf.x/cols, 2.0*uHalf.y/rows);
  float ci=mod(float(id),cols), ri=floor(float(id)/cols);
  vec2 base=vec2(-uHalf.x+(ci+0.5)*cell.x, -uHalf.y+(ri+0.5)*cell.y);
  base+=(vec2(rnd(id*7u+1u),rnd(id*13u+2u))-0.5)*cell*0.92;
  float r=length(base/uHalf);
  float dens=uDens*(0.55+0.45*pow(cos(min(r,1.0)*3.14159265*uRings),2.0));
  if(rnd(id*3u+5u)>dens){ gl_Position=vec4(2.0,2.0,2.0,1.0); vUV=vec2(0.0); vCol=vec3(0.0); vN=vec3(0.0,1.0,0.0); vLit=0.0; return; }
  float dB=distance(vec3(base.x,0.0,base.y),uCam);
  if(dB>uCull){ gl_Position=vec4(2.0,2.0,2.0,1.0); vUV=vec2(0.0); vCol=vec3(0.0); vN=vec3(0.0,1.0,0.0); vLit=0.0; return; }
  float far=clamp(1.0-(dB-38.0)/80.0,0.22,1.0);      // aplana lejos = menos aliasing
  float ang=rnd(id*5u+9u)*6.2831853;
  float ca=cos(ang), sa=sin(ang);
  float h=uBladeH*(0.72+0.62*rnd(id*11u+3u))*far;
  vec3 p=aPos; p.y*=h;
  float ph=rnd(id*17u+7u)*6.2831853;
  float w=uWind*sin(uTime*1.9+ph+base.x*0.11+base.y*0.07);
  p.x+=w*p.y*p.y*1.1; p.z+=w*p.y*p.y*0.4;
  vec3 rp=vec3(p.x*ca-p.z*sa, p.y, p.x*sa+p.z*ca);
  rp.y-=0.02;                                         // Y-sink
  vec3 world=vec3(base.x+rp.x, rp.y, base.y+rp.z);
  vec3 rn=vec3(aNrm.x*ca-aNrm.z*sa, aNrm.y, aNrm.x*sa+aNrm.z*ca);
  vN=normalize(rn);
  float t=rnd(id*19u+11u);
  vCol=mix(vec3(0.10,0.30,0.07), vec3(0.24,0.52,0.16), t);
  vUV=aUV; vLit=1.0;
  gl_Position=uVP*vec4(world,1.0);
}`;
const GF=`#version 300 es
precision mediump float;
in vec2 vUV; in vec3 vCol; in vec3 vN; in float vLit;
out vec4 o;
uniform vec3 uSun;
void main(){
  if(vLit<0.5) discard;
  float tip=vUV.y;
  vec3 c=mix(vCol*0.55, vCol*1.55, tip);              // base oscura -> punta clara
  float d=max(dot(normalize(vN),normalize(uSun)),0.0);
  c*=0.55+0.75*d;
  o=vec4(c,1.0);
}`;

/* ============ CANCHA: plano con rayas, lineas, circulo y areas por shader ============ */
const PV=`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uVP; out vec3 vW;
void main(){ vW=aPos; gl_Position=uVP*vec4(aPos,1.0); }`;
const PF=`#version 300 es
precision highp float;
in vec3 vW; out vec4 o;
uniform vec2 uHalf;
float ln(float d,float w){ return 1.0-smoothstep(w, w+ fwidth(d)*1.5, abs(d)); }
float box(vec2 p, vec2 c, vec2 h, float w){
  vec2 q=abs(p-c)-h;
  float d=max(q.x,q.y);
  return 1.0-smoothstep(w,w+fwidth(d)*1.5,abs(max(q.x,q.y))+0.0)- (1.0-smoothstep(w,w+fwidth(d)*1.5,abs(max(q.x,q.y)-0.0)+0.0));
}
void main(){
  vec2 p=vW.xz;
  float stripe=floor(p.y/8.0);
  vec3 g=mix(vec3(0.115,0.315,0.085), vec3(0.135,0.365,0.10), mod(stripe,2.0));
  float w=0.14;
  float line=0.0;
  line=max(line, ln(abs(p.x)-uHalf.x, w));                 // bandas laterales
  line=max(line, ln(abs(p.y)-uHalf.y, w));                 // lineas de meta
  line=max(line, ln(p.y, w));                              // medio campo
  float dc=length(p)-9.15; line=max(line, ln(dc,w));       // circulo central
  // areas grandes
  vec2 aa=vec2(20.16,16.5);
  float inA=step(abs(p.x),aa.x)*step(abs(abs(p.y)-uHalf.y+8.0),8.0);
  vec2 dA=abs(p-vec2(0.0,sign(p.y)*(uHalf.y-16.5)))-vec2(20.16,0.0);
  line=max(line, (step(abs(p.x),20.16)*ln(abs(p.y)-(uHalf.y-16.5),w))*step(abs(p.y),uHalf.y));
  vec3 c=mix(g, vec3(0.92,0.95,0.92), clamp(line,0.0,1.0));
  // vineta suave hacia el borde
  float vig=1.0-0.25*smoothstep(0.55,1.0,length(p/uHalf));
  o=vec4(c*vig,1.0);
}`;

/* ============ LLUVIA: cuadritos instanciados orientados a camara ============ */
const RV=`#version 300 es
precision highp float;
layout(location=0) in vec2 aQ;                 // -0.5..0.5 en x, 0..1 en y
uniform mat4 uVP; uniform vec3 uCam,uRight,uUp;
uniform float uTime;
out vec2 vQ;
uint pcg(uint v){v^=v>>16;v*=0x7feb352du;v^=v>>15;v*=0x846ca68bu;v^=v>>16;return v;}
float rnd(uint s){return float(pcg(s)^0x85ebca6bu)/4294967296.0;}
void main(){
  uint id=uint(gl_InstanceID);
  float x=uCam.x+(rnd(id*3u+1u)-0.5)*54.0;     // caja de lluvia centrada en la camara
  float z=uCam.z+(rnd(id*5u+2u)-0.5)*54.0;
  float sp=14.0+7.0*rnd(id*7u+3u);
  float y=mod(26.0-uTime*sp+rnd(id*11u+4u)*26.0, 26.0);
  float len=0.60+0.40*rnd(id*13u+5u);
  vec3 wp=vec3(x,y,z) + uRight*(aQ.x*0.045) + uUp*((aQ.y-0.5)*len);   // billboard orientado a camara
  vQ=aQ;
  gl_Position=uVP*vec4(wp,1.0);
}`;
const RF=`#version 300 es
precision mediump float;
in vec2 vQ; out vec4 o;
void main(){
  float a=smoothstep(0.5,0.0,abs(vQ.x))*smoothstep(0.0,0.18,vQ.y)*smoothstep(1.0,0.72,vQ.y);
  o=vec4(vec3(0.72,0.82,0.98), a*0.55);
}`;

/* ============ PARTICULAS DE AGUA: splash de impacto, pisadas, anillos de lluvia ============ */
const SPV=`#version 300 es
precision highp float;
layout(location=0) in vec2 aQ;                 // quad -0.5..0.5 en x, 0..1 en y
layout(location=1) in vec3 aP;                 // posicion de la particula
layout(location=2) in vec3 aV;                 // velocidad (estira la gota en su direccion)
layout(location=3) in vec4 aT;                 // edad, vida, tamano, tipo (0 gota, 1 anillo)
uniform mat4 uVP; uniform vec3 uRight,uUp;
out vec2 vQ; out float vAge; out float vTipo;
void main(){
  float k=aT.x/max(aT.y,0.0001);               // 0 nace -> 1 muere
  float fade=1.0-k;
  vec2 off;
  if(aT.w>0.5){                                 // ANILLO: crece pegado al suelo
    float rr=aT.z*(0.30+2.90*k);
    off=aQ*vec2(rr,rr*0.40);
  }else{                                        // GOTA: se estira segun su velocidad
    float sp=length(aV.xz);
    off=vec2(aQ.x*aT.z*0.55, aQ.y*aT.z*(0.75+min(sp*0.055,1.9))*(0.45+0.55*fade));
  }
  vec3 wp=aP + uRight*off.x + uUp*off.y;
  vQ=aQ; vAge=k; vTipo=aT.w;
  gl_Position=uVP*vec4(wp,1.0);
}`;
const SPF=`#version 300 es
precision mediump float;
in vec2 vQ; in float vAge; in float vTipo;
out vec4 o;
void main(){
  if(vTipo>0.5){                                // anillo: filete fino que se desvanece
    float d=abs(vQ.y);
    float a=smoothstep(0.42,0.14,d)*(1.0-vAge)*(1.0-vAge)*0.55;
    o=vec4(vec3(0.70,0.84,0.99), a);
  }else{                                        // gota: nucleo brillante + halo
    float d=length(vec2(vQ.x*1.7,vQ.y-0.5));
    float a=smoothstep(0.55,0.05,d)*(1.0-vAge*0.85)*0.85;
    o=vec4(vec3(0.80,0.90,1.00), a);
  }
  if(o.a<0.004) discard;
}`;

/* ---------------- geometria del ramillete (6 briznas 3x2) ---------------- */
function buildClump(){
  const P=[],N=[],U=[],I=[];
  const gx=3,gy=2;
  for(let r=0;r<gy;r++)for(let c=0;c<gx;c++){
    const cx=(c-(gx-1)/2)*0.115, cz=(r-(gy-1)/2)*0.095;
    const wb=0.052, wt=0.016, lean=(Math.random()-0.5)*0.22, b=P.length/3;
    const nx=0, nz=0.94, ny=0.34, nl=Math.hypot(nx,ny,nz);
    P.push(cx-wb/2,0,cz,  cx+wb/2,0,cz,  cx+wt/2+lean,1,cz,  cx-wt/2+lean,1,cz);
    for(let k=0;k<4;k++)N.push(nx/nl,ny/nl,nz/nl);
    U.push(0,0, 1,0, 1,1, 0,1);
    I.push(b,b+1,b+2, b,b+2,b+3);
  }
  return {P:new Float32Array(P),N:new Float32Array(N),U:new Float32Array(U),I:new Uint16Array(I)};
}
const clump=buildClump();
const TRIS_PER_CLUMP=clump.I.length/3;

function buf(data){const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);return b;}
function ebuf(data){const b=gl.createBuffer();gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,b);gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,data,gl.STATIC_DRAW);return b;}

const gProg=prog(GV,GF), pProg=prog(PV,PF), rProg=prog(RV,RF), wProg=prog(SPV,SPF);
const gVAO=gl.createVertexArray(); gl.bindVertexArray(gVAO);
gl.bindBuffer(gl.ARRAY_BUFFER,buf(clump.P)); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
gl.bindBuffer(gl.ARRAY_BUFFER,buf(clump.N)); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1,3,gl.FLOAT,false,0,0);
gl.bindBuffer(gl.ARRAY_BUFFER,buf(clump.U)); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2,2,gl.FLOAT,false,0,0);
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ebuf(clump.I));
gl.bindVertexArray(null);

const quad=new Float32Array([-38,0,-56, 38,0,-56, 38,0,56, -38,0,56]);   // 76x112 m: cubre todo el pasto
const pVAO=gl.createVertexArray(); gl.bindVertexArray(pVAO);
gl.bindBuffer(gl.ARRAY_BUFFER,buf(quad)); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ebuf(new Uint16Array([0,1,2,0,2,3])));
gl.bindVertexArray(null);

const rq=new Float32Array([-0.5,0, 0.5,0, 0.5,1, -0.5,1]);
const rVAO=gl.createVertexArray(); gl.bindVertexArray(rVAO);
gl.bindBuffer(gl.ARRAY_BUFFER,buf(rq)); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ebuf(new Uint16Array([0,1,2,0,2,3])));
gl.bindVertexArray(null);

/* ---------------- particulas de agua: pool compacto + 1 draw call ---------------- */
const WA_Q=new Float32Array([-0.5,0, 0.5,0, 0.5,1, -0.5,1]);
const PMAX=40000;
const WA_P=new Float32Array(PMAX*3);   // posicion
const WA_V=new Float32Array(PMAX*3);   // velocidad
const WA_T=new Float32Array(PMAX*4);   // edad, vida, tamano, tipo
let PN=0;                            // particulas vivas (siempre al frente del array)
const PINST=new Float32Array(PMAX*10);
const pBuf=gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER,pBuf);
gl.bufferData(gl.ARRAY_BUFFER,PINST.byteLength,gl.DYNAMIC_DRAW);
const wVAO=gl.createVertexArray(); gl.bindVertexArray(wVAO);
gl.bindBuffer(gl.ARRAY_BUFFER,buf(WA_Q)); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
gl.bindBuffer(gl.ARRAY_BUFFER,pBuf);
gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1,3,gl.FLOAT,false,40,0);  gl.vertexAttribDivisor(1,1);
gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2,3,gl.FLOAT,false,40,12); gl.vertexAttribDivisor(2,1);
gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3,4,gl.FLOAT,false,40,24); gl.vertexAttribDivisor(3,1);
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ebuf(new Uint16Array([0,1,2,0,2,3])));
gl.bindVertexArray(null);

function pNace(x,y,z,vx,vy,vz,vida,tam,tipo){
  const lim=PN<Q.pN?Q.pN:Q.pN;             // tope por preset (calidad)
  if(PN>=lim)return;
  const i=PN++, i3=i*3, i4=i*4;
  WA_P[i3]=x;WA_P[i3+1]=y;WA_P[i3+2]=z;
  WA_V[i3]=vx;WA_V[i3+1]=vy;WA_V[i3+2]=vz;
  WA_T[i4]=0;WA_T[i4+1]=vida;WA_T[i4+2]=tam;WA_T[i4+3]=tipo;
}
function pMata(i){
  const u=--PN; if(i===u)return;
  const a=i*3,b=u*3; WA_P[a]=WA_P[b];WA_P[a+1]=WA_P[b+1];WA_P[a+2]=WA_P[b+2];
  WA_V[a]=WA_V[b];WA_V[a+1]=WA_V[b+1];WA_V[a+2]=WA_V[b+2];
  const c=i*4,d=u*4; WA_T[c]=WA_T[d];WA_T[c+1]=WA_T[d+1];WA_T[c+2]=WA_T[d+2];WA_T[c+3]=WA_T[d+3];
}
function splashImpacto(x,y,z,fuerza){
  const n=Math.round((34+30*fuerza)*S.I);
  for(let k=0;k<n;k++){
    const a=Math.random()*6.2831853, r=Math.random();
    const sp=(1.7+4.3*Math.random())*(0.55+0.75*fuerza);
    pNace(x+(Math.random()-0.5)*0.14, y+0.02+Math.random()*0.08, z+(Math.random()-0.5)*0.14,
          Math.cos(a)*sp*r, 2.1+5.6*Math.random()*fuerza, Math.sin(a)*sp*r,
          0.34+0.52*Math.random(), 0.05+0.09*Math.random(), 0);
  }
  const an=Math.round((3+2*fuerza)*S.I);
  for(let k=0;k<an;k++)
    pNace(x,y+0.012,z, 0,0,0, 0.50+0.45*Math.random(), 0.32+0.46*fuerza, 1);
}
function splashPisada(x,z,rapidez){
  const n=Math.round((5+7*rapidez)*S.I);
  for(let k=0;k<n;k++){
    const a=Math.random()*6.2831853, sp=(0.5+1.7*rapidez)*Math.random();
    pNace(x,0.02,z, Math.cos(a)*sp, 0.85+2.3*Math.random()*rapidez, Math.sin(a)*sp,
          0.22+0.30*Math.random(), 0.030+0.055*Math.random(), 0);
  }
  if(Math.random()<0.62*S.I) pNace(x,0.010,z, 0,0,0, 0.40+0.28*Math.random(), 0.14+0.16*rapidez, 1);
}
function splashLluvia(x,z){
  if(Math.random()<0.16) pNace(x,0.008,z, 0,0,0, 0.30+0.24*Math.random(), 0.09+0.16*Math.random(), 1);
  if(Math.random()<0.30) pNace(x,0.02,z, (Math.random()-0.5)*0.5, 0.55+0.9*Math.random(), (Math.random()-0.5)*0.5,
                               0.17+0.17*Math.random(), 0.020+0.032*Math.random(), 0);
}
function splashLava(dt){
  const g=9.81;
  for(let i=0;i<PN;){
    const i4=i*4;
    WA_T[i4]+=dt;
    if(WA_T[i4]>=WA_T[i4+1]){pMata(i);continue;}
    if(WA_T[i4+3]<0.5){                       // gota: gravedad + arrastre
      const i3=i*3;
      WA_V[i3+1]-=g*dt;
      const dr=Math.max(0,1-1.15*dt);
      WA_V[i3]*=dr; WA_V[i3+2]*=dr;
      WA_P[i3]+=WA_V[i3]*dt; WA_P[i3+1]+=WA_V[i3+1]*dt; WA_P[i3+2]+=WA_V[i3+2]*dt;
      if(WA_P[i3+1]<=0.0){
        if(WA_V[i3+1]<-1.7 && Math.random()<0.24){   // rebote: coronita secundaria
          WA_P[i3+1]=0.012; WA_V[i3+1]*=-0.26; WA_V[i3]*=0.42; WA_V[i3+2]*=0.42;
        }else{
          if(Math.random()<0.10) pNace(WA_P[i3],0.008,WA_P[i3+2],0,0,0,0.26,0.07,1);
          pMata(i); continue;
        }
      }
    }
    i++;
  }
}
function splashEmpaqueta(){
  for(let i=0;i<PN;i++){
    const i3=i*3,i4=i*4,o=i*10;
    PINST[o]=WA_P[i3];PINST[o+1]=WA_P[i3+1];PINST[o+2]=WA_P[i3+2];
    PINST[o+3]=WA_V[i3];PINST[o+4]=WA_V[i3+1];PINST[o+5]=WA_V[i3+2];
    PINST[o+6]=WA_T[i4];PINST[o+7]=WA_T[i4+1];PINST[o+8]=WA_T[i4+2];PINST[o+9]=WA_T[i4+3];
  }
  return PN;
}

/* ---------------- escena de demostracion: balon + 22 jugadores ---------------- */
const ACT={n:22, x:new Float32Array(22), z:new Float32Array(22), ax:new Float32Array(22),
           az:new Float32Array(22), paso:new Float32Array(22), v:new Float32Array(22)};
for(let i=0;i<22;i++){
  ACT.x[i]=(Math.random()-0.5)*68; ACT.z[i]=(Math.random()-0.5)*104;
  ACT.ax[i]=ACT.x[i]; ACT.az[i]=ACT.z[i];
  ACT.paso[i]=Math.random()*0.6; ACT.v[i]=0;
}
const BAL={x:0,y:0.11,z:0,vx:7,vy:0,vz:4, prox:1.4};
const NPC_SIM={on:true};   // false = el puente controla actores y balon
function actoresActualiza(dt,t){
  if(!NPC_SIM.on)return;            // modo puente: manda el juego
  for(let i=0;i<ACT.n;i++){
    if(Math.random()<0.006){ACT.ax[i]=(Math.random()-0.5)*70; ACT.az[i]=(Math.random()-0.5)*106;}
    const dx=ACT.ax[i]-ACT.x[i], dz=ACT.az[i]-ACT.z[i];
    const d=Math.hypot(dx,dz);
    if(d>0.55){
      const vel=5.0+2.4*((i%5)/4);
      const px=ACT.x[i], pz=ACT.z[i];
      ACT.x[i]+=dx/d*vel*dt; ACT.z[i]+=dz/d*vel*dt;
      ACT.v[i]=vel;
      ACT.paso[i]+=dt*vel*0.60;
      if(ACT.paso[i]>1){ACT.paso[i]-=1; if(S.splash) splashPisada(ACT.x[i],ACT.z[i],vel/7.5);}
    }else ACT.v[i]=0;
  }
  BAL.vy-=9.81*dt;
  BAL.x+=BAL.vx*dt; BAL.y+=BAL.vy*dt; BAL.z+=BAL.vz*dt;
  if(BAL.x>34||BAL.x<-34){BAL.vx*=-1; BAL.x=Math.max(-34,Math.min(34,BAL.x));}
  if(BAL.z>52||BAL.z<-52){BAL.vz*=-1; BAL.z=Math.max(-52,Math.min(52,BAL.z));}
  if(BAL.y<=0.11){
    if(BAL.vy<-1.2){ if(S.splash) splashImpacto(BAL.x,0.02,BAL.z,Math.min(1.7,-BAL.vy/7.5)); }
    BAL.y=0.11; BAL.vy*=-0.60;
    BAL.prox-=dt;
    if(BAL.prox<=0){                            // patada de demostracion
      BAL.prox=2.3+Math.random()*2.6;
      const a=Math.random()*6.2831853, f=9+11*Math.random();
      BAL.vx=Math.cos(a)*f; BAL.vz=Math.sin(a)*f; BAL.vy=3.2+5.4*Math.random();
      if(S.splash) splashImpacto(BAL.x,0.02,BAL.z,1.25);
    }
  }
}

/* ---------------- matrices ---------------- */
function persp(f,a,n,fa){const t=1/Math.tan(f/2);return new Float32Array([t/a,0,0,0, 0,t,0,0, 0,0,(fa+n)/(n-fa),-1, 0,0,2*fa*n/(n-fa),0]);}
function look(e,c,u){
  const z=[e[0]-c[0],e[1]-c[1],e[2]-c[2]]; let l=Math.hypot(...z); z.forEach((v,i)=>z[i]=v/l);
  const x=[u[1]*z[2]-u[2]*z[1], u[2]*z[0]-u[0]*z[2], u[0]*z[1]-u[1]*z[0]]; l=Math.hypot(...x); x.forEach((v,i)=>x[i]=v/l);
  const y=[z[1]*x[2]-z[2]*x[1], z[2]*x[0]-z[0]*x[2], z[0]*x[1]-z[1]*x[0]];
  return {m:new Float32Array([x[0],y[0],z[0],0, x[1],y[1],z[1],0, x[2],y[2],z[2],0,
    -(x[0]*e[0]+x[1]*e[1]+x[2]*e[2]), -(y[0]*e[0]+y[1]*e[1]+y[2]*e[2]), -(z[0]*e[0]+z[1]*e[1]+z[2]*e[2]),1]),
    right:x, up:y};
}
function mul(a,b){const o=new Float32Array(16);for(let i=0;i<4;i++)for(let j=0;j<4;j++){let s=0;for(let k=0;k<4;k++)s+=a[k*4+j]*b[i*4+k];o[i*4+j]=s;}return o;}

/* ---------------- estado / UI / GOBERNADOR DE RENDIMIENTO ---------------- */
const S={N:150000,H:0.20,W:0.35,R:3,C:70,rain:true,rot:true,auto:true,splash:true,I:1.0};
const $=id=>document.getElementById(id);
const fmt=n=>Math.round(n).toLocaleString('es-MX');

const ext=gl.getExtension('WEBGL_debug_renderer_info');
const GPU=ext?String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)):'GPU desconocida';

const PRESETS=[
  {k:'suave',   n:'Suave',   res:0.60, N: 60000, C: 50, rain:1500, pN: 8000},
  {k:'equil',   n:'Equilibrado', res:0.85, N:150000, C: 70, rain:3000, pN:24000},
  {k:'tv',      n:'TV densa', res:1.00, N:300000, C: 90, rain:4000, pN:32000},
  {k:'brutal',  n:'Brutal',  res:1.00, N:600000, C:120, rain:6000, pN:40000},
  {k:'millon',  n:'1,000,000',res:0.80, N:1000000,C:150, rain:4000, pN:30000},
];
const Q={key:'equil',res:0.85,resBase:0.85,rainN:3000,pN:24000,warm:1.2};

const pbox=$('presets');
PRESETS.forEach(p=>{
  const b=document.createElement('button');
  b.textContent=p.n; b.dataset.k=p.k;
  b.onclick=()=>{
    Object.assign(S,{N:p.N,C:p.C}); Q.key=p.k; Q.resBase=p.res; Q.res=p.res; Q.rainN=p.rain; Q.pN=p.pN;
    S.auto=false; GOV.low=0; GOV.msg='preset fijo'; sync(); resize(); hud();
  };
  pbox.appendChild(b);
});

function sync(){
  $('sN').value=S.N; $('vN').textContent=fmt(S.N);
  $('sH').value=S.H; $('vH').textContent=S.H.toFixed(2)+' m';
  $('sW').value=S.W; $('vW').textContent=S.W.toFixed(2);
  $('sR').value=S.R; $('vR').textContent=S.R;
  $('sC').value=S.C; $('vC').textContent=S.C+' m';
  $('sI').value=S.I; $('vI').textContent=S.I.toFixed(2); $('cSplash').checked=S.splash;
  $('cRain').checked=S.rain; $('cRot').checked=S.rot; $('cAuto').checked=S.auto;
  [...pbox.children].forEach(b=>b.classList.toggle('on',b.dataset.k===Q.key));
}
$('sN').oninput=e=>{S.N=+e.target.value;Q.key='';$('vN').textContent=fmt(S.N);sync();};
$('sH').oninput=e=>{S.H=+e.target.value;$('vH').textContent=S.H.toFixed(2)+' m';};
$('sW').oninput=e=>{S.W=+e.target.value;$('vW').textContent=S.W.toFixed(2);};
$('sR').oninput=e=>{S.R=+e.target.value;$('vR').textContent=S.R;};
$('sC').oninput=e=>{S.C=+e.target.value;$('vC').textContent=S.C+' m';};
$('sI').oninput=e=>{S.I=+e.target.value;$('vI').textContent=S.I.toFixed(2);};
$('cRain').onchange=e=>S.rain=e.target.checked;
$('cSplash').onchange=e=>S.splash=e.target.checked;
$('cRot').onchange=e=>S.rot=e.target.checked;
$('cAuto').onchange=e=>{S.auto=e.target.checked;Q.warm=1.0;};
$('btnFull').onclick=()=>{
  if(document.fullscreenElement)document.exitFullscreen();
  else(document.documentElement.requestFullscreen||(()=>{})).call(document.documentElement);
};

/* ------- camara: un dedo orbita, dos dedos pellizca (movil) ------- */
let yaw=0.55, pitchA=0.40, dist=58;
const ptr=new Map(); let pinch=null;
function cam(x,y){yaw-=x*0.005;pitchA=Math.min(1.40,Math.max(0.08,pitchA+y*0.004));}
cv.addEventListener('pointerdown',e=>{ptr.set(e.pointerId,[e.clientX,e.clientY]);cv.setPointerCapture(e.pointerId);
  if(ptr.size===2){const a=[...ptr.values()];pinch=Math.hypot(a[0][0]-a[1][0],a[0][1]-a[1][1]);}});
cv.addEventListener('pointermove',e=>{
  const p=ptr.get(e.pointerId); if(!p)return;
  const dx=e.clientX-p[0], dy=e.clientY-p[1]; p[0]=e.clientX; p[1]=e.clientY;
  if(ptr.size===1)cam(dx,dy);
  else{
    const a=[...ptr.values()]; const d=Math.hypot(a[0][0]-a[1][0],a[0][1]-a[1][1]);
    if(pinch)dist=Math.min(170,Math.max(8,dist*(pinch/Math.max(d,1))));
    pinch=d;
  }});
const up=e=>{ptr.delete(e.pointerId);if(ptr.size<2)pinch=null;};
cv.addEventListener('pointerup',up); cv.addEventListener('pointercancel',up);
cv.addEventListener('wheel',e=>{e.preventDefault();dist=Math.min(170,Math.max(8,dist*(1+e.deltaY*0.0012)));},{passive:false});

function resize(){
  const dpr=Math.min(2,window.devicePixelRatio||1);
  const d=dpr*Q.res;
  const w=Math.max(320,Math.floor(innerWidth*d)), h=Math.max(240,Math.floor(innerHeight*d));
  if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;}
}
addEventListener('resize',resize); addEventListener('orientationchange',resize);
sync(); resize();

const HALF=[37,55];
/* ------- uniformes cacheados: nada de getUniformLocation por cuadro ------- */
const UN={};
const U=(p,n)=>{const k=p===gProg?'g':p===pProg?'p':'r'; return UN[k+n]||(UN[k+n]=gl.getUniformLocation(p,n));};

/* ------- gobernador: mantiene 60 FPS recortando resolucion y luego pasto ------- */
const GOV={t:0,n:0,ms:0,low:0,msg:'midiendo…'};
function gobernar(ms){
  GOV.n++; GOV.t+=ms;
  if(GOV.t<500)return null;
  const fps=1000*GOV.n/GOV.t, msp=GOV.t/GOV.n;
  GOV.n=0; GOV.t=0;
  if(Q.warm>0){Q.warm-=0.5;}
  else if(S.auto){
    if(fps<52){
      GOV.low++;
      if(Q.res>0.55){Q.res=Math.max(0.55,Q.res*0.90);resize();GOV.msg='bajando resolucion';}
      else if(S.C>35){S.C=Math.max(35,S.C-10);sync();GOV.msg='acercando el corte';}
      else if(S.N>40000){S.N=Math.max(40000,Math.round(S.N*0.85));Q.key='';sync();GOV.msg='bajando pasto';}
      else GOV.msg='al limite del equipo';
    }else{
      GOV.low=0;
      if(fps>58&&Q.res<Q.resBase){Q.res=Math.min(Q.resBase,Q.res*1.05);resize();GOV.msg='subiendo resolucion';}
      else GOV.msg='estable';
    }
  }else if(GOV.msg!=='preset fijo')GOV.msg='manual';
  return {fps,ms:msp};
}

let t0=performance.now(), fps=0, ms=0;
function hud(){
  const f=$('hFps'); f.textContent=fps||'–'; f.className=fps>=55?'ok':fps>=40?'warn':'bad';
  $('hMs').textContent=ms?ms.toFixed(1)+' ms':'–';
  $('hRes').textContent=cv.width+'×'+cv.height+'  ('+Math.round(Q.res*100)+'%)';
  const g=$('hGov'); g.textContent=GOV.msg; g.className=fps>=55?'ok':fps>=40?'warn':'bad';
  $('hCalls').textContent=S.rain?(S.splash?'4':'3'):(S.splash?'3':'2');
  $('hPart').textContent=fmt(PN);
  $('hClumps').textContent=fmt(S.N);
  $('hBlades').textContent=fmt(S.N*6);
  $('hTris').textContent=fmt(S.N*TRIS_PER_CLUMP+2+(S.rain?Q.rainN*2:0)+PN*2);
}
function frame(now){
  const t=(now-t0)/1000;
  const dt=Math.min(0.05,(now-(frame.prevT||now))/1000); frame.prevT=now;
  if(S.rot&&ptr.size===0)yaw+=0.0009;
  const cy=Math.cos(pitchA), ey=dist*Math.sin(pitchA)+1.2;
  const eye=[Math.sin(yaw)*dist*cy, ey, Math.cos(yaw)*dist*cy];
  actoresActualiza(dt,t);
  if(S.rain&&S.splash){
    const got=Math.round(10*S.I);
    for(let k=0;k<got;k++) splashLluvia(eye[0]+(Math.random()-0.5)*54, eye[2]+(Math.random()-0.5)*54);
  }
  splashLava(dt);
  const L=look(eye,[0,0.6,0],[0,1,0]);
  const VP=mul(persp(50*Math.PI/180, cv.width/cv.height, 0.1, 400), L.m);
  gl.viewport(0,0,cv.width,cv.height);
  gl.clearColor(0.42,0.55,0.68,1); gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);

  // cancha
  gl.useProgram(pProg); gl.bindVertexArray(pVAO);
  gl.uniformMatrix4fv(U(pProg,'uVP'),false,VP);
  gl.uniform2f(U(pProg,'uHalf'),HALF[0],HALF[1]);
  gl.drawElements(gl.TRIANGLES,6,gl.UNSIGNED_SHORT,0);

  // pasto instanciado (3 llamadas en total, sin importar N)
  gl.useProgram(gProg); gl.bindVertexArray(gVAO);
  gl.uniformMatrix4fv(U(gProg,'uVP'),false,VP);
  gl.uniform3fv(U(gProg,'uCam'),eye);
  gl.uniform1f(U(gProg,'uTime'),t);
  gl.uniform1f(U(gProg,'uWind'),S.W);
  gl.uniform1f(U(gProg,'uBladeH'),S.H);
  gl.uniform1f(U(gProg,'uRings'),S.R);
  gl.uniform1f(U(gProg,'uDens'),0.95);
  gl.uniform1f(U(gProg,'uCount'),S.N);
  gl.uniform1f(U(gProg,'uCull'),S.C);
  gl.uniform2f(U(gProg,'uHalf'),HALF[0],HALF[1]);
  gl.uniform3f(U(gProg,'uSun'),0.45,0.85,0.30);
  gl.drawElementsInstanced(gl.TRIANGLES,clump.I.length,gl.UNSIGNED_SHORT,0,S.N);

  // particulas de agua (1 sola llamada, blending aditivo-suave)
  if(S.splash&&PN>0){
    const vivos=splashEmpaqueta();
    gl.bindBuffer(gl.ARRAY_BUFFER,pBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER,0,PINST,0,vivos*10);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    gl.useProgram(wProg); gl.bindVertexArray(wVAO);
    gl.uniformMatrix4fv(U(wProg,'uVP'),false,VP);
    gl.uniform3fv(U(wProg,'uRight'),L.right);
    gl.uniform3fv(U(wProg,'uUp'),L.up);
    gl.drawElementsInstanced(gl.TRIANGLES,6,gl.UNSIGNED_SHORT,0,vivos);
    gl.depthMask(true); gl.disable(gl.BLEND);
  }

  // lluvia
  if(S.rain){
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    gl.useProgram(rProg); gl.bindVertexArray(rVAO);
    gl.uniformMatrix4fv(U(rProg,'uVP'),false,VP);
    gl.uniform3fv(U(rProg,'uCam'),eye);
    gl.uniform3fv(U(rProg,'uRight'),L.right);
    gl.uniform3fv(U(rProg,'uUp'),L.up);
    gl.uniform1f(U(rProg,'uTime'),t);
    gl.drawElementsInstanced(gl.TRIANGLES,6,gl.UNSIGNED_SHORT,0,Q.rainN);
    gl.depthMask(true); gl.disable(gl.BLEND);
  }
  gl.bindVertexArray(null);

  const st=gobernar(now-(frame.prev||now)); frame.prev=now;
  if(st){ fps=Math.round(st.fps); ms=st.ms; }
  hud();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/* ---------------- API publica para src/bridge.js ---------------- */
window.__FTS15__={
  get S(){return S;}, get Q(){return Q;}, get ACT(){return ACT;}, get BAL(){return BAL;},
  get sim(){return NPC_SIM.on;},
  setNpc(on){ NPC_SIM.on=!!on; if(!on){ for(let i=0;i<ACT.n;i++)ACT.v[i]=0; } },
  setCamera(y,p,d){
    if(typeof y==='number')yaw=y;
    if(typeof p==='number')pitchA=Math.min(1.40,Math.max(0.08,p));
    if(typeof d==='number')dist=Math.min(170,Math.max(8,d));
  },
  splashImpacto, splashPisada, splashLluvia,
};
