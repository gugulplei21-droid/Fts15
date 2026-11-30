// GLSL verbatim del motor original (pasto_webgl.html).
// web3d/build.py verifica que el bundle conserve estos shaders intactos.

/* GV */
export const GV = `#version 300 es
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

/* GF */
export const GF = `#version 300 es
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

/* PV */
export const PV = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uVP; out vec3 vW;
void main(){ vW=aPos; gl_Position=uVP*vec4(aPos,1.0); }`;

/* PF */
export const PF = `#version 300 es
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

/* RV */
export const RV = `#version 300 es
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

/* RF */
export const RF = `#version 300 es
precision mediump float;
in vec2 vQ; out vec4 o;
void main(){
  float a=smoothstep(0.5,0.0,abs(vQ.x))*smoothstep(0.0,0.18,vQ.y)*smoothstep(1.0,0.72,vQ.y);
  o=vec4(vec3(0.72,0.82,0.98), a*0.55);
}`;

/* SPV */
export const SPV = `#version 300 es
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

/* SPF */
export const SPF = `#version 300 es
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
