/* 觀微閣首頁 three.js 場景（需要全域 THREE，r149 UMD；只用核心）
   每一格三個繪製步驟＋一層光塵：
     1. 撥雲密度圖（低解析、會衰減）：手指／滑鼠劃過的軌跡，R＝撥開程度，GB＝劃動方向
     2. 霧（低解析離屏）：遠、中、近三層雜訊霧，前後視差；散霧時由中心向外推開；之後只剩地面薄霧
     3. 合成（全解析）：夜空／小徑／樓閣三張畫（依捲動交叉淡入、推近），星點、月暈、北辰星芒、燈火、
        曝光與色調、金光掃過；最後疊上霧
     4. 金色光塵（真 3D 的點，透視相機隨捲動往前推）
   時間軸：G.reveal() → 0.4 秒「吸氣」→ 霧由中心向外退開、曝光拉高、星辰點亮、北辰星芒閃現 → 金光掃過 → 標題浮現 */
(function (w, d) {
  'use strict';
  var G = w.GWG, T = w.THREE;
  if (!G || !T || G.mode !== 'fx' || G.failed) return;
  var R = G.root, C = R.classList, TEST = w.GWG_TEST || {};
  var stage = R.querySelector('.gw-stage'), canvas = R.querySelector('.gw-canvas');
  var sceneEl = R.querySelector('.gw-scene'), hero = R.querySelector('.gw-hero');
  var stepEls = [].slice.call(R.querySelectorAll('.gw-step')), arriveEl = R.querySelector('.gw-arrive');

  var renderer;
  try {
    renderer = new T.WebGLRenderer({ canvas: canvas, antialias: false, alpha: false, depth: false, stencil: false,
      powerPreference: 'default', preserveDrawingBuffer: !!TEST.preserve });
  } catch (e) { G.fail('webgl'); return; }
  renderer.setClearColor(0x12091a, 1);
  // 沒有 GPU、用軟體繪圖（SwiftShader、llvmpipe 等）→ 一定很慢，直接靜態版
  try {
    var gl0 = renderer.getContext(), dbg = gl0.getExtension('WEBGL_debug_renderer_info');
    var gpu = dbg ? String(gl0.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    if (!TEST.noDegrade && /swiftshader|llvmpipe|software|basic render/i.test(gpu)) {
      renderer.dispose(); renderer.forceContextLoss(); G.fail('software'); return;
    }
  } catch (e) {}
  canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); G.fail('lost'); }, false);

  /* ---------- 畫上的位置（0–1，左上為原點），由原圖量得 ---------- */
  var IMG = {
    tall: { ar: 1024 / 1536,
      sky: { moon: [.683, .155], star: [.439, .217] },
      path: { moon: [.83, .141], star: [.702, .092], pav: [.765, .265],
        lamps: [[.586, .525], [.49, .411], [.703, .358], [.781, .276]] },
      arrive: { moon: [.672, .174], star: [.5, .133], pav: [.5, .34], lamp: [.497, .38], door: [.5, .475] },
      // 分層素材（far／mid／near 同一個畫框；樓閣放在中景山頂：底部中心 x、y 與寬度）
      lay: { pav: [.742, .742, .195], lamps: [[.594, .896], [.461, .804], [.676, .741]], top: [.473, .611, .725],
        anchor: [.63, .62], target: [.5, .6], pavW: .86 } },
    wide: { ar: 1536 / 1024,
      sky: { moon: [.802, .227], star: [.647, .288] },
      path: { moon: [.71, .085], star: [.837, .091], pav: [.845, .25],
        lamps: [[.582, .548], [.693, .424], [.835, .349], [.852, .247]] },
      arrive: { moon: [.685, .13], star: [.5, .102], pav: [.5, .3], lamp: [.5, .368], door: [.5, .465] },
      lay: { pav: [.716, .781, .156], lamps: [[.527, .885], [.622, .818], [.669, .758]], top: [.467, .672, .738],
        anchor: [.7, .62], target: [.5, .6], pavW: .4 } }
  };

  /* ---------- 品質分級（依實際幀率往下調） ---------- */
  var PAV_AR = 1347 / 871, PAV_LAMP = [.493, .442], PAV_DOOR = [.5, .66];   // 樓閣圖（裁掉透明外框後）的長寬比、簷燈與門口位置
  var DEPTH = { far: 2.6, mid: 1, near: .62 };                                   // 推鏡深度：越小越近、動得越快
  var TIERS = [{ pr: 1.5, fog: .6 }, { pr: 1.25, fog: .5 }, { pr: 1, fog: .4 }, { pr: .85, fog: .32 }];
  var tier = 0, W = 1, H = 1, aspect = 1, set = 'tall', PR = 1;

  /* ---------- 小工具 ---------- */
  function cl(x, a, b) { return x < a ? a : x > b ? b : x; }
  function sm(a, b, x) { x = cl((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function bump(x, c, wd) { var k = (x - c) / wd; return Math.exp(-k * k); }
  function easeOut(x, p) { x = cl(x, 0, 1); return 1 - Math.pow(1 - x, p || 3); }
  function eio(x) { x = cl(x, 0, 1); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
  function rt(a, b) {
    return new T.WebGLRenderTarget(a, b, { minFilter: T.LinearFilter, magFilter: T.LinearFilter, format: T.RGBAFormat,
      type: T.UnsignedByteType, depthBuffer: false, stencilBuffer: false });
  }

  /* ---------- 雜訊貼圖（固定種子：每次開場的霧都一樣，和霧海報對得上） ---------- */
  var NS = 128, nd = new Uint8Array(NS * NS * 4), seed = 20261128;
  for (var i = 0; i < nd.length; i++) { seed = (seed * 16807) % 2147483647; nd[i] = (seed / 2147483647 * 256) | 0; }
  var noiseTex = new T.DataTexture(nd, NS, NS, T.RGBAFormat);
  noiseTex.wrapS = noiseTex.wrapT = T.RepeatWrapping;
  noiseTex.magFilter = noiseTex.minFilter = T.LinearFilter; noiseTex.needsUpdate = true;

  /* ---------- 著色器 ---------- */
  var VS = 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}';

  var BRUSH_FS = [
    'uniform sampler2D tPrev;uniform vec4 uSeg[8];uniform float uN,uAspect,uRad,uMul,uSub,uStr;varying vec2 vUv;',
    'float sg(vec2 p,vec2 a,vec2 b){vec2 pa=p-a,ba=b-a;float h=clamp(dot(pa,ba)/max(dot(ba,ba),1e-6),0.,1.);return length(pa-ba*h);}',
    'void main(){vec4 o=texture2D(tPrev,vUv);float b=max(o.r*uMul-uSub,0.);vec2 dir=(o.gb-.5)*uMul;',
    'vec2 p=vUv*vec2(uAspect,1.);',
    'for(int i=0;i<8;i++){if(float(i)>=uN)break;vec4 s=uSeg[i];vec2 a=s.xy*vec2(uAspect,1.),c=s.zw*vec2(uAspect,1.);',
    ' float dd=sg(p,a,c);float k=exp(-dd*dd/(uRad*uRad))*uStr;b=max(b,k);',
    ' vec2 v=c-a;float L=length(v);if(L>1e-4)dir=mix(dir,v/L*.5,k*.8);}',
    'gl_FragColor=vec4(b,dir+.5,1.);}'
  ].join('\n');

  var FOG_FS = [
    'uniform sampler2D tNoise,tBrush,tInk;uniform float uAspect,uTime,uThin,uAnt,uGround,uSheet,uS,uRim,uFull,uRise;',
    'uniform vec3 uOpen;uniform vec2 uCenter,uBT;varying vec2 vUv;',
    'float nz(vec2 x){vec2 i=floor(x);vec2 f=fract(x);f=f*f*(3.-2.*f);return texture2D(tNoise,(i+f+.5)/128.).r;}',
    'const mat2 M=mat2(1.6,1.2,-1.2,1.6);',
    'float fbm3(vec2 p){float s=0.,a=.5;for(int i=0;i<3;i++){s+=a*nz(p);p=M*p+vec2(13.7,7.3);a*=.5;}return s/.875;}',
    'vec2 fbm5(vec2 p){float s=0.,a=.5,s3=0.;for(int i=0;i<5;i++){s+=a*nz(p);if(i==2)s3=s/.875;p=M*p+vec2(13.7,7.3);a*=.5;}return vec2(s/.97,s3);}',
    'const vec3 GOLD=vec3(1.,.78,.42);',
    // 一層霧：z＝深度（0 遠 1 近）；回傳預乘顏色與不透明度
    'vec4 layer(vec2 p,float z,float sc,vec2 drift,float open,vec2 off,vec3 cd,vec3 cl,float am,vec2 warp,float b,vec2 grad,vec2 dir){',
    ' vec2 c=uCenter;',
    ' float zf=1.+open*(.35+1.5*z)-uAnt*.06*(.3+z)+uS*.1*(.3+z);',
    ' vec2 q=(p-c)/zf+c;',
    ' q-=dir*b*b*(.04+.06*z);',
    ' q.y-=uThin*(.08+.3*z);',
    ' q=(q*sc+warp*(.7+.5*z))*vec2(.6,1.)+off+drift*uTime;',
    ' vec2 n2=fbm5(q);float ink=texture2D(tInk,q*.075+vec2(.31*z,.17)).r;float n=n2.x*.7+ink*.3-.04;',
    ' float nl=fbm3(q+vec2(.04,.3));',
    ' float lit=clamp(.5+(n2.y-nl)*6.,0.,1.);lit=lit*lit*(3.-2.*lit);',
    ' float dens=smoothstep(.37-.05*z,.63,n+uAnt*.05);',
    // 散霧：由中心向外的破口，邊緣有金邊
    ' float r=length(p-c);float fr=open*1.3-.32;float e=r+(n-.5)*.7;',
    ' float hole=smoothstep(fr-.26,fr+.03,e);',
    ' float rim=exp(-pow((e-fr)/.045,2.))*smoothstep(.12,.35,open)*(1.-smoothstep(.5,.95,open))*dens;',
    ' float full=dens*hole*uFull;',
    // 地面薄霧（散霧後）與過場的整片霧
    ' float gy=vUv.y+(n-.5)*.25;',
    ' float gm=1.-smoothstep(.0,.08+.5*uGround,gy);',
    ' float gd=smoothstep(.3,.78,n)*gm*min(uGround*1.8,1.)*(1.-uFull*(1.-smoothstep(.35,.9,open)));',
    ' float sh=uSheet*smoothstep(.22,.7,n);',
    ' sh=max(sh,uRise*.75*smoothstep(.25,.72,n)*(1.-smoothstep(.12,.15+.55*uRise,vUv.y+(n-.5)*.3)));',
    ' float dd=max(max(full,gd),sh);',
    // 撥開：邊緣跟著雜訊破碎，像被手撥散
    ' float bn=b*1.15+(n-.5)*(2.2+.6*z)+(n2.y-nl)*1.2;',
    ' float bc=smoothstep(.3,.85,bn);',
    ' float br=smoothstep(.2,.36,bn)*(1.-smoothstep(.36,.6,bn))*step(.05,b);',
    ' dd*=1.-bc;',
    ' vec3 col=mix(cd,cl,lit);',
    ' col+=cl*.3*clamp(dens*(1.-dens)*4.,0.,1.);',
    ' col+=GOLD*rim*uRim*.45*(.4+.6*lit);',
    ' float a=clamp(dd*am+rim*uRim*.15,0.,1.);',
    ' return vec4(col*a,a);}',
    'void main(){',
    ' vec2 p=(vUv-.5)*vec2(uAspect,1.);',
    ' vec4 bb=texture2D(tBrush,vUv);float b=bb.r;vec2 dir=bb.gb-.5;',
    ' vec2 grad=vec2(texture2D(tBrush,vUv+vec2(uBT.x,0.)).r-texture2D(tBrush,vUv-vec2(uBT.x,0.)).r,',
    '                texture2D(tBrush,vUv+vec2(0.,uBT.y)).r-texture2D(tBrush,vUv-vec2(0.,uBT.y)).r);',
    ' vec2 warp=vec2(fbm3(p*1.1+vec2(0.,uTime*.035)),fbm3(p*1.1+vec2(5.2,1.3-uTime*.03)))-.5;',
    ' vec4 L2=layer(p,1.,1.5,vec2(.05,-.01),uOpen.z,vec2(31.,7.),vec3(.06,.04,.085),vec3(.34,.27,.4),.82,warp,b,grad,dir);',
    ' vec4 L1=layer(p,.55,2.4,vec2(-.032,.006),uOpen.y,vec2(-12.,44.),vec3(.11,.075,.15),vec3(.47,.39,.54),.85,warp,b,grad,dir);',
    ' vec4 L0=layer(p,0.,3.8,vec2(.02,.004),uOpen.x,vec2(71.,-23.),vec3(.17,.12,.22),vec3(.56,.49,.63),.92,warp,b,grad,dir);',
    ' vec4 o=L2;o+=(1.-o.a)*L1;o+=(1.-o.a)*L0;',
    ' gl_FragColor=o;}'
  ].join('\n');

  var COMP_FS = [
    'uniform sampler2D tSky,tFar,tMid,tNear,tPav,tFog,tBrush;uniform vec4 uTxS,uTxF,uTxM,uTxN,uTxV;uniform vec3 uTop;',
    'uniform float uAspect,uTime,uGrade,uFlash,uSweep,uSweepAmt,uStars,uWarm,uVig,uPR,uLay,uNearA;',
    'uniform vec3 uPol;uniform vec4 uGP[10];uniform vec4 uGC[10];varying vec2 vUv;',
    'float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}',
    'vec3 stars(vec2 fc,float lit){float cell=24.;vec2 g=fc/cell;vec2 id=floor(g);vec2 f=fract(g)-.5;float h=h21(id);',
    ' if(h<.8)return vec3(0.);vec2 o=vec2(h21(id+11.3),h21(id+27.1))-.5;vec2 dp=(f-o*.7)*cell;float r2=dot(dp,dp);',
    ' float br=(h-.8)/.2;float tw=.55+.45*sin(uTime*(.6+2.4*h21(id+5.))+h*60.);',
    ' float on=smoothstep(0.,.2,lit-h21(id+3.7)*.8);',
    ' return vec3(1.,.93,.8)*exp(-r2/(.7+1.8*br))*(.3+1.1*br*br)*tw*on;}',
    // 沉悶（霧中）→ 清朗：提亮、拉開明暗、天色透出紫藍的光
    'vec3 grd(vec3 c,float gr){float l=dot(c,vec3(.299,.587,.114));vec3 d=mix(vec3(l),c,.5)*.5;float hz=smoothstep(.95,.05,vUv.y);',
    ' vec3 lift=vec3(.07,.045,.11)*(.35+.65*hz)+vec3(.05,.03,.02)*uWarm*hz;return mix(d,pow(c,vec3(.92))*1.16+lift,gr);}',
    // 分層：預乘透明；超出畫面上緣＝透明，左右與下緣夾邊（山體延伸）
    'vec4 lay(sampler2D t,vec4 tx,out float yt){vec2 uv=tx.xy+vUv*tx.zw;yt=1.-uv.y;return texture2D(t,clamp(uv,0.,1.))*(1.-step(1.,uv.y));}',
    'vec3 over(vec3 col,vec4 L,float aer,float gr,float k){vec3 rgb=L.rgb/max(L.a,.004);rgb=mix(rgb,vec3(.2,.145,.27),aer);',
    ' return col*(1.-L.a*k)+grd(rgb,gr)*L.a*k;}',
    'vec3 glows(vec3 col,vec2 p,int a,int b){',
    ' for(int i=0;i<10;i++){if(i<a||i>=b)continue;vec4 g=uGP[i];if(g.w<=.001)continue;vec4 gc=uGC[i];vec2 dp=p-g.xy;float d2=dot(dp,dp);float s=g.z;',
    '  float v;',
    '  if(gc.w<.5){v=exp(-d2/(s*s))*.7+exp(-d2/(s*s*.08))*.8;}',
    '  else if(gc.w<1.5){float ax=abs(dp.x),ay=abs(dp.y);',
    '   float ly=ay/(s*1.25),lx=ax/(s*1.25);',
    '   v=exp(-d2/(s*s))*.3+(exp(-ax/(s*.03))*exp(-ly*ly)+exp(-ay/(s*.03))*exp(-lx*lx))*.75+exp(-d2/(s*s*.012))*1.5;}',
    '  else{v=exp(-d2/(s*s))*.55+exp(-d2/(s*s*6.))*.18;}',
    '  col+=gc.rgb*v*g.w;}',
    ' return col;}',
    'void main(){',
    ' vec2 p=(vUv-.5)*vec2(uAspect,1.);',
    ' vec3 col=texture2D(tSky,uTxS.xy+vUv*uTxS.zw).rgb;',
    ' float lum=dot(col,vec3(.299,.587,.114));',
    ' vec4 fg=texture2D(tFog,vUv);',
    ' float lb=smoothstep(.05,.8,texture2D(tBrush,vUv).r)*(1.-uGrade)*(1.-fg.a);float gr=max(uGrade,lb*.95);',
    ' col=grd(col,gr);',
    ' col+=stars(gl_FragCoord.xy/uPR,max(uStars,lb))*smoothstep(.3,.6,vUv.y)*(1.-smoothstep(.16,.34,lum));',
    ' col=glows(col,p,0,2);',
    // 遠、中、樓閣、近：遠層往夜色霧化（越接近山頂越淡），近層不霧化
    ' if(uLay>.001){float yt;',
    '  vec4 L=lay(tFar,uTxF,yt);col=over(col,L,.25+.3*(1.-smoothstep(uTop.x,uTop.x+.22,yt)),gr*.9,uLay);',
    '  L=lay(tMid,uTxM,yt);col=over(col,L,.06+.2*(1.-smoothstep(uTop.y,uTop.y+.18,yt)),gr*.92,uLay);',
    '  vec2 pv=uTxV.xy+vUv*uTxV.zw;if(pv.x>0.&&pv.x<1.&&pv.y>0.&&pv.y<1.){L=texture2D(tPav,pv);col=over(col,L,.04,gr,uLay);}',
    '  if(uNearA>.001){L=lay(tNear,uTxN,yt);col=over(col,L,0.,gr,uLay*uNearA);}',
    ' }',
    ' col=glows(col,p,2,10);',
    // 霧
    ' col+=uFlash*(vec3(.09,.065,.12)+col*.55)*(1.-.4*length(p));',
    ' col=col*(1.-fg.a)+fg.rgb;',
    ' vec2 pd=p-uPol.xy;col+=vec3(1.,.85,.6)*exp(-dot(pd,pd)/.03)*.2*uPol.z;',
    ' float sp=dot(p,vec2(.857,.514));float bd=exp(-pow((sp-uSweep)/.17,2.))*uSweepAmt;',
    ' col+=bd*vec3(1.,.8,.5)*(.07+.7*max(col-.04,0.)+.12*fg.a);',
    ' col+=uFlash*fg.a*vec3(.07,.055,.04);',
    ' col*=1.-uVig*smoothstep(.3,1.05,length(p*vec2(.9,1.)));',
    ' col+=(h21(gl_FragCoord.xy+fract(uTime*7.)*91.)-.5)/255.;',
    ' gl_FragColor=vec4(col,1.);}'
  ].join('\n');

  var MOTE_VS = [
    'attribute vec4 aR;uniform float uTime,uDolly,uAmt,uPR;varying float vA;',
    'void main(){vec3 p=position;',
    ' p.z=mod(p.z+uDolly*2.6+10.,13.)-10.;',
    ' p.y+=sin(uTime*.21+aR.x*6.28)*.18+uTime*.03*(aR.y-.3);p.y=mod(p.y+4.,8.)-4.;',
    ' p.x+=sin(uTime*.17+aR.y*6.28)*.22;',
    ' vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;',
    ' gl_PointSize=min((aR.z*2.4+1.1)*uPR*(6./-mv.z),26.*uPR);',
    ' vA=uAmt*(.35+.65*(.5+.5*sin(uTime*(.8+aR.w*2.2)+aR.x*30.)))*smoothstep(-10.,-6.5,p.z)*(1.-smoothstep(2.6,4.4,p.z));}'
  ].join('\n');
  var MOTE_FS = 'varying float vA;void main(){vec2 c=gl_PointCoord-.5;float a=smoothstep(.5,.0,length(c));a*=a;gl_FragColor=vec4(vec3(1.,.8,.48)*a*vA,1.);}';

  /* ---------- 材質與場景 ---------- */
  var cam = new T.Camera();
  var quad = new T.Mesh(new T.PlaneGeometry(2, 2));
  var qs = new T.Scene(); qs.add(quad);
  function V4(n) { var a = []; for (var i = 0; i < n; i++) a.push(new T.Vector4()); return a; }

  var brushMat = new T.ShaderMaterial({ vertexShader: VS, fragmentShader: BRUSH_FS, depthTest: false, depthWrite: false,
    uniforms: { tPrev: { value: null }, uSeg: { value: V4(8) }, uN: { value: 0 }, uAspect: { value: 1 },
      uRad: { value: .08 }, uMul: { value: 1 }, uSub: { value: 0 }, uStr: { value: .9 } } });
  var fogMat = new T.ShaderMaterial({ vertexShader: VS, fragmentShader: FOG_FS, depthTest: false, depthWrite: false,
    uniforms: { tNoise: { value: noiseTex }, tBrush: { value: null }, tInk: { value: null }, uAspect: { value: 1 }, uTime: { value: 0 },
      uThin: { value: 0 }, uAnt: { value: 0 }, uGround: { value: 0 }, uSheet: { value: 0 }, uS: { value: 0 },
      uRim: { value: 1 }, uRise: { value: 0 }, uFull: { value: 1 }, uOpen: { value: new T.Vector3() }, uCenter: { value: new T.Vector2(0, .05) },
      uBT: { value: new T.Vector2(.01, .01) } } });
  var compMat = new T.ShaderMaterial({ vertexShader: VS, fragmentShader: COMP_FS, depthTest: false, depthWrite: false,
    uniforms: { tSky: { value: null }, tFar: { value: null }, tMid: { value: null }, tNear: { value: null }, tPav: { value: null }, tFog: { value: null },
      uTxS: { value: new T.Vector4(0, 0, 1, 1) }, uTxF: { value: new T.Vector4(0, 0, 1, 1) }, uTxM: { value: new T.Vector4(0, 0, 1, 1) },
      uTxN: { value: new T.Vector4(0, 0, 1, 1) }, uTxV: { value: new T.Vector4(0, 0, 1, 1) }, uTop: { value: new T.Vector3() },
      uLay: { value: 0 }, uNearA: { value: 1 }, uAspect: { value: 1 }, uTime: { value: 0 }, uGrade: { value: 0 }, uFlash: { value: 0 },
      uSweep: { value: -2 }, uSweepAmt: { value: 0 }, uStars: { value: 0 }, uWarm: { value: 0 }, uVig: { value: .55 }, uPR: { value: 1 }, tBrush: { value: null },
      uPol: { value: new T.Vector3() }, uGP: { value: V4(10) }, uGC: { value: V4(10) } } });

  // 光塵
  var MN = Math.min(innerWidth, innerHeight) < 700 ? 110 : 190;
  var mg = new T.BufferGeometry(), mp = new Float32Array(MN * 3), mr = new Float32Array(MN * 4);
  for (i = 0; i < MN; i++) {
    seed = (seed * 16807) % 2147483647; mp[i * 3] = (seed / 2147483647 - .5) * 10;
    seed = (seed * 16807) % 2147483647; mp[i * 3 + 1] = (seed / 2147483647 - .5) * 8;
    seed = (seed * 16807) % 2147483647; mp[i * 3 + 2] = seed / 2147483647 * 13 - 10;
    for (var j = 0; j < 4; j++) { seed = (seed * 16807) % 2147483647; mr[i * 4 + j] = seed / 2147483647; }
  }
  mg.setAttribute('position', new T.BufferAttribute(mp, 3));
  mg.setAttribute('aR', new T.BufferAttribute(mr, 4));
  var moteMat = new T.ShaderMaterial({ vertexShader: MOTE_VS, fragmentShader: MOTE_FS, transparent: true, depthTest: false,
    depthWrite: false, blending: T.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uDolly: { value: 0 }, uAmt: { value: 0 }, uPR: { value: 1 } } });
  var motes = new T.Points(mg, moteMat); motes.frustumCulled = false;
  var ms = new T.Scene(); ms.add(motes);
  var pcam = new T.PerspectiveCamera(55, 1, .1, 40); pcam.position.set(0, 0, 5);

  var brushA, brushB, fogRT, bw = 0, bh = 0;

  /* ---------- 尺寸與品質 ---------- */
  function resize(force) {
    var nw = stage.clientWidth || innerWidth, nh = stage.clientHeight || innerHeight;
    var q = TIERS[tier], npr = Math.min(w.devicePixelRatio || 1, q.pr);
    if (!force && nw === W && nh === H && npr === PR) return;
    var oldSet = set;
    W = nw; H = nh; PR = npr; aspect = W / H; set = aspect < 1 ? 'tall' : 'wide';
    renderer.setPixelRatio(PR); renderer.setSize(W, H, false);
    var fw = Math.max(64, Math.round(W * q.fog)), fh = Math.max(64, Math.round(H * q.fog));
    if (!fogRT) fogRT = rt(fw, fh); else fogRT.setSize(fw, fh);
    var nbw = aspect < 1 ? Math.round(256 * aspect) : 256, nbh = aspect < 1 ? 256 : Math.round(256 / aspect);
    if (nbw !== bw || nbh !== bh) {
      bw = nbw; bh = nbh;
      if (brushA) { brushA.dispose(); brushB.dispose(); }
      brushA = rt(bw, bh); brushB = rt(bw, bh);
      var cc = new T.Color(); renderer.getClearColor(cc); var ca = renderer.getClearAlpha();
      renderer.setClearColor(new T.Color(0, .5, .5), 1);
      renderer.setRenderTarget(brushA); renderer.clear(); renderer.setRenderTarget(brushB); renderer.clear();
      renderer.setRenderTarget(null); renderer.setClearColor(cc, ca);
    }
    fogMat.uniforms.uBT.value.set(1.5 / bw, 1.5 / bh);
    pcam.aspect = aspect; pcam.updateProjectionMatrix();
    cols = Math.max(6, Math.round(10 * Math.min(aspect, 1.6))); rows = Math.max(6, Math.round(cols / aspect));
    grid = new Uint8Array(cols * rows); gridOn = 0;
    if (oldSet !== set || !tex[set].sky) loadSet(set);
    measure();
  }

  /* ---------- 貼圖 ---------- */
  var tex = { tall: {}, wide: {}, shared: {} }, loader = new T.TextureLoader(), ready = false;
  function setup(t, alpha, repeat) {
    t.generateMipmaps = renderer.capabilities.isWebGL2;
    t.minFilter = t.generateMipmaps ? T.LinearMipmapLinearFilter : T.LinearFilter;
    t.magFilter = T.LinearFilter;
    t.wrapS = t.wrapT = repeat ? T.MirroredRepeatWrapping : T.ClampToEdgeWrapping;
    if (alpha) t.premultiplyAlpha = true;
    return t;
  }
  function get(bucket, key, url, alpha, repeat, delay, must) {
    if (bucket[key] || bucket['_' + key]) return;
    bucket['_' + key] = 1;
    setTimeout(function () {
      loader.load(url, function (t) { bucket[key] = setup(t, alpha, repeat); kick(); },
        undefined, function () { if (must) G.fail('texture'); });
    }, delay);
  }
  // 首屏要的（夜空、水墨霧紋理）先載；分層山景與樓閣隨後
  function loadSet(s) {
    get(tex[s], 'sky', 'img/sky-' + s + '.webp', false, false, 0, true);
    get(tex.shared, 'ink', 'img/ink-fog.webp', false, true, 0, true);
    ['far', 'mid', 'near'].forEach(function (k, n) { get(tex[s], k, 'img/' + k + '-' + s + '.webp', true, false, 300 + n * 150, false); });
    get(tex.shared, 'pav', 'img/pavilion.webp', true, false, 750, false);
  }
  function kick() {
    fogMat.uniforms.tInk.value = tex.shared.ink || null;
    if (tex[set].sky && tex.shared.ink) start();
  }

  /* ---------- 捲動錨點：S＝0 標題區放開、1–3 三句話置中、4 邀請卡就位 ---------- */
  var anchors = [0, 1, 2, 3, 4], VH = innerHeight;
  function measure() {
    var y = w.scrollY; VH = innerHeight;
    function top(el) { return el.getBoundingClientRect().top + y; }
    var a = [top(hero) + hero.offsetHeight - VH];
    stepEls.forEach(function (s) { a.push(top(s) + s.offsetHeight / 2 - VH / 2); });
    a.push(top(arriveEl) + arriveEl.offsetHeight - VH);
    for (var k = 1; k < a.length; k++) if (a[k] <= a[k - 1]) a[k] = a[k - 1] + 1;
    anchors = a;
  }
  function sOf(y) {
    if (y <= anchors[0]) return 0;
    for (var k = 1; k < anchors.length; k++) if (y < anchors[k]) return k - 1 + (y - anchors[k - 1]) / (anchors[k] - anchors[k - 1]);
    return anchors.length - 1;
  }

  /* ---------- 撥雲輸入：滑鼠劃過、手指劃過（含直向捲動的手勢），一律被動監聽 ---------- */
  var segs = [], lastPt = null, touched = false, stageTop = 0, lastIn = 0;
  var cols = 10, rows = 20, grid = new Uint8Array(200), gridOn = 0;
  function push(u0, v0, u1, v1) {
    if (segs.length < 8) segs.push([u0, v0, u1, v1]);
    else { var s = segs[7]; s[2] = u1; s[3] = v1; }
  }
  function cover(u, v) {
    var rx = Math.ceil(.09 / aspect * cols), ry = Math.ceil(.09 * rows);
    var cx = Math.floor(u * cols), cy = Math.floor(v * rows);
    for (var y = cy - ry; y <= cy + ry; y++) for (var x = cx - rx; x <= cx + rx; x++) {
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
      var dx = (x + .5) / cols - u, dy = (y + .5) / rows - v;
      if (dx * dx * aspect * aspect + dy * dy > .095 * .095) continue;
      if (!grid[y * cols + x]) { grid[y * cols + x] = 1; gridOn++; }
    }
  }
  function input(cx, cy, user) {
    var u = cx / W, v = 1 - (cy - stageTop) / H, now = performance.now();
    if (u < 0 || u > 1 || v < 0 || v > 1) { lastPt = null; return; }
    if (lastPt && now - lastPt.t < 140) push(lastPt.u, lastPt.v, u, v); else push(u, v, u, v);
    lastPt = { u: u, v: v, t: now };
    if (user) {
      touched = true; lastIn = now;
      if (!G.revealed) {
        cover(u, v);
        if (gridOn / (cols * rows) > .36) { center = [(u - .5) * aspect, v - .5]; G.reveal('brush'); }
      }
    }
  }
  function onPointer(e) { if (e.pointerType !== 'touch') input(e.clientX, e.clientY, true); }
  function onTouch(e) { var t = e.touches && e.touches[0]; if (t) input(t.clientX, t.clientY, true); }
  function onEnd() { lastPt = null; }
  w.addEventListener('pointermove', onPointer, { passive: true });
  w.addEventListener('touchstart', onTouch, { passive: true });
  w.addEventListener('touchmove', onTouch, { passive: true });
  w.addEventListener('touchend', onEnd, { passive: true });
  w.addEventListener('pointerleave', onEnd, { passive: true });

  /* ---------- 散霧時間軸 ---------- */
  var t = 0, revealAt = -1, speed = 1, center = [0, .05], titled = false, sceneStart = 0;
  function reveal(why) {
    if (revealAt >= 0) return;
    revealAt = t; speed = why === 'scroll' ? 1.25 : 1;
    C.add('is-clearing');
    if (why !== 'brush') center = touched && lastPt && why !== 'idle' ? [(lastPt.u - .5) * aspect, lastPt.v - .5] : [0, .05];
    wake();
  }

  /* ---------- 每格更新 ---------- */
  var gP = compMat.uniforms.uGP.value, gC = compMat.uniforms.uGC.value, gi = 0;
  function glow(pos, size, amt, r, g, b, type) {
    if (gi >= 10 || amt <= .001) return;
    gP[gi].set(pos[0], pos[1], size, amt); gC[gi].set(r, g, b, type); gi++;
  }
  function place(zoom, f, a) {
    var ia = IMG[set].ar, vw, vh;
    if (aspect < ia) { vh = 1; vw = aspect / ia; } else { vw = 1; vh = ia / aspect; }
    vw /= zoom; vh /= zoom;
    var ox = cl(f[0] - a[0] * vw, 0, 1 - vw), oy = cl(f[1] - a[1] * vh, 0, 1 - vh);
    return { ox: ox, oy: oy, vw: vw, vh: vh };
  }
  function txv(v4, pl) { v4.set(pl.ox, 1 - pl.oy - pl.vh, pl.vw, pl.vh); }
  function toP(pl, f) { return [((f[0] - pl.ox) / pl.vw - .5) * aspect, .5 - (f[1] - pl.oy) / pl.vh]; }
  function mix2(a, b, k) { return [lerp(a[0], b[0], k), lerp(a[1], b[1], k)]; }
  var GND = [[0, .35], [.3, .95], [1, .78], [2, .5], [3, .26], [4, .07]];
  function ground(S) {
    for (var k = 1; k < GND.length; k++) if (S <= GND[k][0]) return lerp(GND[k - 1][1], GND[k][1], sm(GND[k - 1][0], GND[k][0], S));
    return GND[GND.length - 1][1];
  }

  var ghost = TEST.noGhost ? 99 : 1.3;
  function update(dt) {
    t += dt;
    stageTop = stage.getBoundingClientRect().top;
    var y = w.scrollY, S = sOf(y), I = IMG[set];
    var portrait = aspect < 1;

    // 開場示範：使用者還沒動手時，霧自己被「撥」開一道（只一次）
    if (!touched && revealAt < 0 && t - sceneStart > ghost && t - sceneStart < ghost + 1.1) {
      var k0 = eio((t - sceneStart - ghost) / 1.1), u = lerp(.24, .76, k0), v = .44 + Math.sin(k0 * Math.PI) * .07;
      input(u * W, (1 - v) * H + stageTop, false);
    }

    // 時間軸
    var Tm = revealAt < 0 ? -1 : (t - revealAt) * speed;
    var ant = Tm >= 0 && Tm < .42 ? Math.sin(Math.PI * Tm / .42) : 0;
    var oN = Tm < 0 ? 0 : easeOut((Tm - .32) / 2.0, 2.2), oM = Tm < 0 ? 0 : easeOut((Tm - .42) / 2.4, 2.2), oF = Tm < 0 ? 0 : easeOut((Tm - .55) / 2.8, 2.2);
    var grade = Tm < 0 ? 0 : sm(.4, 2.3, Tm);
    var flash = Tm < 0 ? 0 : bump(Tm, .95, .42) * .75;
    var starsLit = Tm < 0 ? .12 : lerp(.12, 1, cl((Tm - .6) / 1.7, 0, 1));
    var polBoost = Tm < 0 ? 0 : bump(Tm, 1.0, .35) * 1.8;
    var sw = Tm < 0 ? 0 : cl((Tm - 1.0) / 1.5, 0, 1);
    if (Tm >= 1.45 && !titled) { titled = true; C.add('is-open'); }

    // 捲動：散霧前往下捲＝霧被推薄、往上掀
    var thin = revealAt < 0 ? cl(y / (VH * .22), 0, 1) : 0;

    // 夜空與分層山景：S 0→0.8 山景由下方升起（鏡頭往下看到地面），之後沿小徑往前推，近景快、遠景慢
    var u = compMat.uniforms, ts = tex[set], LY = I.lay;
    var skyZ = 1 + .07 * (1 - easeOut((Tm - .2) / 2.8, 3)) + .03 * sm(0, 4, S);
    var plS = place(skyZ, [.5, .45], [.5, .45]);
    txv(u.uTxS.value, plS); u.tSky.value = ts.sky;
    var layOK = !!(ts.far && ts.mid && ts.near && tex.shared.pav) && S > .02;
    var base = place(1, [LY.pav[0], LY.pav[1]], LY.anchor);
    var P0 = [(LY.pav[0] - base.ox) / base.vw, (LY.pav[1] - base.oy) / base.vh];
    var M = LY.pavW / (LY.pav[2] / base.vw), umax = 1 - 1 / M;
    var cx = cl((S - .35) / 3.65, 0, 1), cam = umax * (.55 * eio(cx) + .45 * Math.pow(cx, 2.2));
    var rise = 1.05 * (1 - eio(sm(.05, .8, S)));
    var pan = eio(cam / umax);
    var P = [lerp(P0[0], LY.target[0], pan), lerp(P0[1], LY.target[1], pan) + rise];
    function camTx(v4, D) {
      var k = 1 / (1 - Math.min(cam / D, .985));
      var Ax = base.ox + base.vw * (P0[0] - P[0] / k), Ay = base.oy + base.vh * (P0[1] - P[1] / k);
      var Bx = base.vw / k, By = base.vh / k;
      if (v4) v4.set(Ax, 1 - Ay - By, Bx, By);
      return { Ax: Ax, Ay: Ay, Bx: Bx, By: By, k: k };
    }
    var tF = camTx(u.uTxF.value, DEPTH.far), tM = camTx(u.uTxM.value, DEPTH.mid), tN = camTx(u.uTxN.value, DEPTH.near);
    // 樓閣：中景畫框裡的一個矩形
    var ar = IMG[set].ar, pw = LY.pav[2], ph = pw * ar / PAV_AR, rx = LY.pav[0] - pw / 2, ry = LY.pav[1] - ph;
    var pAx = (tM.Ax - rx) / pw, pAy = (tM.Ay - ry) / ph, pBx = tM.Bx / pw, pBy = tM.By / ph;
    u.uTxV.value.set(pAx, 1 - pAy - pBy, pBx, pBy);
    function scr(tt, f) { var sx = (f[0] - tt.Ax) / tt.Bx, sy = (f[1] - tt.Ay) / tt.By; return [(sx - .5) * aspect, .5 - sy]; }
    function pavPt(f) { return [((rx + f[0] * pw - tM.Ax) / tM.Bx - .5) * aspect, .5 - (ry + f[1] * ph - tM.Ay) / tM.By]; }
    var nearA = 1 - sm(2.4, 5, tN.k);
    u.uLay.value = layOK ? 1 : 0; u.uNearA.value = nearA; u.uTop.value.set(LY.top[0], LY.top[1], LY.top[2]);
    u.tFar.value = ts.far || ts.sky; u.tMid.value = ts.mid || ts.sky; u.tNear.value = ts.near || ts.sky; u.tPav.value = tex.shared.pav || ts.sky;

    // 光：月暈、北辰星芒（0、1 畫在山景之前）；石燈、簷燈、門口（之後）
    gi = 0;
    var clear = grade, pol = 1 + polBoost, arr = sm(3.4, 3.9, S);
    glow(toP(plS, I.sky.star), .05, (.25 + .75 * clear) * pol * (1 + .5 * arr), 1, .86, .58, 1);
    glow(toP(plS, I.sky.moon), .16, .06 + .3 * clear, .95, .8, .55, 2);
    if (layOK) {
      for (var L = 0; L < 3; L++) {
        var lit = sm(L + .6, L + 1.0, S);
        glow(scr(tN, LY.lamps[L]), Math.min(.022 * tN.k, .09), nearA * (.12 + .85 * lit), 1, .72, .36, 0);
      }
      glow(pavPt(PAV_LAMP), .018 * tM.k, .12 + .5 * arr, 1, .74, .38, 0);
      glow(pavPt(PAV_DOOR), .035 * tM.k, .03 + .14 * sm(3.6, 4, S), 1, .7, .38, 2);
    }
    for (; gi < 10; gi++) gP[gi].w = 0;
    var polP = toP(plS, I.sky.star);
    u.uPol.value.set(polP[0], polP[1], 1 - clear);
    var wP = layOK ? sm(.3, 1, S) : 0;

    u.uAspect.value = aspect; u.uTime.value = t; u.uGrade.value = grade; u.uFlash.value = flash;
    u.uSweep.value = -1.15 + 2.7 * eio(sw); u.uSweepAmt.value = Math.sin(Math.PI * sw) * .9;
    u.uStars.value = starsLit * (1 - .3 * wP); u.uWarm.value = sm(3.4, 4, S); u.uVig.value = lerp(.6, .38, grade); u.uPR.value = PR;

    // 霧
    var f = fogMat.uniforms;
    f.uAspect.value = aspect; f.uTime.value = t; f.uThin.value = thin; f.uAnt.value = ant;
    f.uOpen.value.set(oF, oM, oN); f.uCenter.value.set(center[0], center[1]);
    f.uFull.value = Tm >= 0 && oF >= 1 ? 0 : 1;
    f.uGround.value = Tm < 0 ? 0 : ground(S) * sm(.6, 2.6, Tm);
    f.uSheet.value = 0; f.uRise.value = bump(S, .42, .26);
    f.uS.value = S; f.uRim.value = 1;

    // 撥雲密度圖：散霧前回流慢（約 3 秒），散霧後快
    var b = brushMat.uniforms;
    b.uAspect.value = aspect; b.uN.value = segs.length;
    for (var s = 0; s < segs.length; s++) b.uSeg.value[s].set(segs[s][0], segs[s][1], segs[s][2], segs[s][3]);
    segs.length = 0;
    b.uRad.value = (portrait ? .07 : .056) * (revealAt < 0 ? 1 : .8);
    b.uMul.value = Math.pow(revealAt < 0 ? .72 : .45, dt);
    b.uSub.value = Math.max(dt * (revealAt < 0 ? .05 : .12), .6 / 255);
    b.uStr.value = revealAt < 0 ? 1 : .6;

    // 光塵
    var m = moteMat.uniforms;
    m.uTime.value = t; m.uDolly.value = S; m.uPR.value = PR;
    m.uAmt.value = (Tm < 0 ? 0 : sm(.8, 2.6, Tm)) * (1 - .3 * arr);
  }

  function render() {
    quad.material = brushMat; brushMat.uniforms.tPrev.value = brushA.texture;
    renderer.setRenderTarget(brushB); renderer.render(qs, cam);
    var tmp = brushA; brushA = brushB; brushB = tmp;
    quad.material = fogMat; fogMat.uniforms.tBrush.value = brushA.texture;
    renderer.setRenderTarget(fogRT); renderer.render(qs, cam);
    quad.material = compMat; compMat.uniforms.tFog.value = fogRT.texture; compMat.uniforms.tBrush.value = brushA.texture;
    renderer.setRenderTarget(null); renderer.render(qs, cam);
    if (moteMat.uniforms.uAmt.value > .002) {
      renderer.autoClear = false; renderer.render(ms, pcam); renderer.autoClear = true;
    }
  }

  /* ---------- 迴圈：分頁看不到、場景捲出畫面就停 ---------- */
  var raf = 0, running = false, visible = true, lastNow = 0;
  var perf = { n: 0, acc: 0, bad: 0, since: 0 };
  function frame(now) {
    raf = 0;
    if (!visible || d.hidden || G.failed) { running = false; return; }
    running = true;
    now = now || performance.now();
    var dt = lastNow ? Math.min((now - lastNow) / 1000, .1) : 1 / 60;
    lastNow = now;
    if (!TEST.manual) { update(dt); render(); watch(dt); }
    raf = requestAnimationFrame(frame);
  }
  function wake() { if (!raf && !G.failed && ready) { lastNow = 0; raf = requestAnimationFrame(frame); } }
  function watch(dt) {
    if (TEST.noDegrade || t - sceneStart < 1.5) return;
    perf.n++; perf.acc += dt; perf.since += dt;
    if (perf.since < 1.25) return;
    var avg = perf.acc / perf.n; perf.n = 0; perf.acc = 0; perf.since = 0;
    G.fps = Math.round(1 / avg);
    if (avg > 1 / 16) {    // 極慢：直接跳最低檔，最低檔仍極慢就退回靜態版
      if (tier < TIERS.length - 1) { tier = TIERS.length - 1; resize(true); perf.bad = 0; return; }
      G.fail('slow'); return;
    }
    if (avg > 1 / 40) perf.bad++; else perf.bad = Math.max(0, perf.bad - 1);
    if (perf.bad >= 2) {
      perf.bad = 0;
      if (tier < TIERS.length - 1) { tier++; resize(true); }
      else if (avg > 1 / 22) G.fail('slow');
    }
  }
  if ('IntersectionObserver' in w) {
    new IntersectionObserver(function (es) { visible = es[es.length - 1].isIntersecting; if (visible) wake(); }).observe(sceneEl);
  }
  d.addEventListener('visibilitychange', function () { if (!d.hidden) wake(); });
  var rq = 0;
  function onResize() { clearTimeout(rq); rq = setTimeout(function () { resize(false); measure(); }, 120); }
  w.addEventListener('resize', onResize);
  if (w.ResizeObserver) new ResizeObserver(onResize).observe(R.querySelector('.gw-main'));
  if (d.fonts && d.fonts.ready) d.fonts.ready.then(measure);
  w.addEventListener('load', measure);

  /* ---------- 接手：第一張夜空貼圖到了 → 先畫兩格 → 畫布淡入、海報退到後面 ---------- */
  function start() {
    if (ready) return;
    ready = true;
    if (G.revealed) { revealAt = -999; titled = true; }   // 場景到之前已經用 CSS 版散過霧
    sceneStart = t;
    update(1 / 60); render(); update(1 / 60); render();
    G.scene = api;
    requestAnimationFrame(function () { C.add('is-3d'); });
    wake();
  }
  var api = {
    reveal: reveal,
    destroy: function () {
      if (raf) cancelAnimationFrame(raf); raf = 0;
      ['pointermove', 'touchstart', 'touchmove', 'touchend', 'pointerleave'].forEach(function (ev) {
        w.removeEventListener(ev, ev === 'pointermove' ? onPointer : ev.indexOf('touch') === 0 && ev !== 'touchend' ? onTouch : onEnd);
      });
      setTimeout(function () { try { renderer.dispose(); renderer.forceContextLoss(); } catch (e) {} }, 1200);
    }
  };
  if (w.GWG_TEST) {
    // 截圖與量測用（只有事先設了 window.GWG_TEST 才有）：手動推進時間、讀狀態
    w.GWG_T = {
      step: function (dt, n) { for (var k = 0; k < (n || 1); k++) { update(dt); render(); } return t; },
      info: function () { return { t: t, S: sOf(w.scrollY), tier: tier, PR: PR, W: W, H: H, cover: gridOn / (cols * rows), revealAt: revealAt, fps: G.fps }; },
      stroke: function (pts) { pts.forEach(function (p) { input(p[0], p[1], true); update(1 / 60); render(); }); }
    };
  }
  resize(true);
})(window, document);
