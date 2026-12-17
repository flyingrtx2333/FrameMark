// Pigments are linear. The renderer converts to the display space once.
uniform mat4 headSpace;
uniform int celRole;
uniform bool painted;

float patchWeight(float x, float center, float width) {
  return 1.0 - smoothstep(0.0, width, abs(x-center));
}

vec3 complexion(vec3 pigment, vec3 p, vec3 key) {
  float cheek = patchWeight(p.y,-.28,.32) * patchWeight(abs(p.x),.41,.38);
  float eye = patchWeight(p.y,.04,.205) * patchWeight(abs(p.x),.49,.40);
  float nose = patchWeight(p.y,-.365,.16) * patchWeight(p.x,0.,.124);
  float boundary = dot(key,vec3(p.x,.21*p.y,.84)) + .074*nose + .069*cheek
    - .095*eye - .116*smoothstep(-.47,.37,-p.z);
  float lit = smoothstep(-.212,-.077,boundary);
  float bangs = smoothstep(.025,.19,p.y)*smoothstep(.1,.58,key.y);
  vec3 hue = painted ? mix(pigment,vec3(1.,.851,.805),.115) : pigment;
  return hue * mix(vec3(.947,.743,.805),vec3(1.093,1.103,1.133),lit)
    * mix(vec3(1.),vec3(.95,.817,.855),bangs);
}

vec3 hairBands(vec3 base, vec3 p, vec3 key, float nl, float nh, float nv, float rim, float luma) {
  float dome = dot(normalize(p + vec3(0.,-.27,.22)),key);
  float fill = smoothstep(.32,1.56,-p.z)*smoothstep(.17,.77,rim);
  float light = .65*nl + .35*smoothstep(-.95,-.2,p.y)*dome + .61*fill;
  float mid = smoothstep(.06,.27,light);
  float high = smoothstep(.54,.66,light);
  vec3 hue = mix(mix(vec3(.383,.315,.542),vec3(.701,.63,.874),mid),vec3(.949,.854,1.073),high);
  // The original pigment supplies the hue for coloured and dark hair.
  float silver = painted ? smoothstep(.28,.61,luma) * (1.-smoothstep(.2,.55,length(base-vec3(luma)))) : 0.;
  vec3 col = mix(base * mix(vec3(.52,.43,.68),vec3(1.09),.65*mid+.35*high),
    hue * (.725+.327*smoothstep(.065,.57,luma)),silver);
  col = mix(col,vec3(.88,.815,1.18),.35*fill);
  if (celRole == 6) return col*.72;
  if (celRole == 7) return col*(.66+.405*smoothstep(.13,.6,luma));
  float band = .626 + .28*key.y + .12*key.x*p.x - .065*p.x*p.x + .039*sin(p.x*19.-p.z*9.);
  float ribbon = 1.-smoothstep(.02,.027+.069*smoothstep(.14,.47,luma),abs(p.y-band));
  float shine = .57*ribbon*smoothstep(.72,.942,nh)*smoothstep(.18,.45,luma)
    + .19*smoothstep(.945,.994,nh)*smoothstep(.43,.61,luma)
    + .26*(1.-smoothstep(.025,.24,nv))*smoothstep(.18,.67,nl);
  return mix(col,mix(base+.34,vec3(1.43,1.315,1.535),silver),shine);
}

vec3 celColor(vec3 base, vec3 normalView, vec3 viewPosition) {
  vec3 world = cameraPosition - viewPosition * mat3(viewMatrix);
  vec3 n = normalize(normalView * mat3(viewMatrix));
  vec3 view = normalize((isOrthographic ? vec3(0.,0.,1.) : viewPosition) * mat3(viewMatrix));
  vec3 key = normalize(vec3(-.64,.61,.58));
  vec3 localKey = normalize(mat3(headSpace) * key);
  vec3 p = (headSpace * vec4(world,1.)).xyz;
  float nl = dot(n,key);
  float nv = max(dot(n,view),0.);
  float nh = dot(n,normalize(key+view));
  float rim = dot(n,vec3(.415,.68,-.605));
  float edge = 1.-smoothstep(.04,.30,nv);
  float luma = dot(base,vec3(.2126,.7152,.0722));
  if (celRole == 1) return complexion(base,p,localKey);
  if (celRole == 2) {
    vec3 iris = mix(vec3(.092,.066,.175),vec3(.41,.585,.91),smoothstep(.15,.46,luma));
    vec3 eye = base*(.78+.22*smoothstep(-.35,.39,localKey.z));
    if (painted) eye = mix(eye,iris,.31*smoothstep(.04,.18,base.b-base.r));
    return mix(eye,vec3(1.13,1.11,1.19),.22*smoothstep(.75,.96,luma));
  }
  if (celRole == 3) return base*.86;
  if (celRole == 4) return base*mix(vec3(.832,.618,.68),vec3(1.01,1.05,1.09),smoothstep(.03,.18,nl));
  if (celRole >= 5 && celRole <= 7) return hairBands(base,p,localKey,nl,nh,nv,rim,luma);
  if (celRole == 8 || celRole == 9) {
    float reflection = dot(reflect(-view,n),vec3(.15,.86,.48));
    vec3 metal = base*mix(vec3(.45,.374,.59),vec3(.94,.95,1.08),smoothstep(-.04,.105,nl));
    float band = smoothstep(.07,.2,reflection)*(1.-smoothstep(.37,.45,reflection));
    metal = mix(metal,vec3(1.16,1.09,1.31),.36*band);
    metal = mix(metal,vec3(.56,.53,.86),.45*edge);
    if (celRole == 9) metal = mix(metal,vec3(.167,.54,.96),.68*smoothstep(-.68,.15,reflection));
    return mix(metal,vec3(1.54,1.49,1.72),smoothstep(.89,.959,nh));
  }
  float bright = smoothstep(.51,.84,rim);
  float gloss = smoothstep(.823,.913,nh)*smoothstep(.12,.47,nl);
  vec3 shadow = celRole == 10 ? vec3(.656,.601,.803) : celRole == 11 ? vec3(.52,.436,.7) : vec3(.558,.513,.773);
  vec3 cloth = base*mix(shadow,vec3(1.03,1.023,1.084),smoothstep(-.125,.18,nl+.215*bright));
  cloth = mix(cloth,vec3(.86,.75,1.22),.09*bright);
  cloth = mix(cloth,vec3(1.28,1.21,1.45),gloss*(celRole == 12 ? .15 : .052));
  return mix(cloth,vec3(.78,.723,.98),.16*edge);
}
