/* ===========================================================
   食与远方 · 中国漫游地图
   纯前端：无依赖、无构建、离线可用
   -----------------------------------------------------------
   结构：主图（含台湾、港澳）+ 右下角「南海诸岛」插图 + 九段线
   交互：滚轮/双指缩放、拖拽平移、点击打图钉、图钉详情
   =========================================================== */

const NS = 'http://www.w3.org/2000/svg';

const CFG = {
  geoUrl: 'data/china.json',
  citiesUrl: 'data/cities.js?v=6',
  storeKey: 'china-travel-map.v1',
  ghKey: 'china-travel-map.gh',
  gh: {
    owner: 'jiangzhaoshi-creator',
    repo: 'china-travel-map',
    branch: 'main',
    path: 'data/places.js'
  },
  W: 1000,            // 主图 viewBox 宽度基准
  pad: 26,            // 主图留白
  insetW: 150,        // 南海诸岛插图宽度
  insetGap: 20,
  panelW: 404,        // 右侧面板占的宽度（地图让出来）
  kMin: 1,
  kMax: 30,
  wheelK: 0.0019,     // 滚轮灵敏度
  labelZoom: 3.2,     // 省名开始显示
  cityZoom: 3.0,      // 市界开始显示
  cityLabelZoom: 4.8, // 市名开始显示
  pinLabelZoom: 2.8,  // 图钉名字常显
  MAIN_MIN_LAT: 16,   // 主图裁到这儿，往南交给插图
  INSET: { lon0: 104.5, lon1: 126.5, lat0: 1.5, lat1: 24 }
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const hashHue = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);

const TYPE_TEXT = { food: '美食', view: '美景', both: '两者都有' };
const TYPE_EMOJI = { food: '🍜', view: '🏔', both: '✨' };

const state = {
  places: [],
  filter: 'all',
  query: '',
  addMode: false,
  selectedId: null,
  editingId: null,
  draftPhoto: '',
  view: { k: 1, tx: 0, ty: 0 },   // k 为缩放倍数，tx/ty 为屏幕像素偏移
  fit: { W: 1000, H: 1000 },       // 地图逻辑尺寸（视口单位）
  base: 1,                         // k=1 时每单位对应的像素
  ox: 0, oy: 0,                    // k=1 时的居中偏移
  vp: { w: 0, h: 0 },              // 视口像素尺寸
  rect: { left: 0, top: 0 }
};

/* ===========================================================
   1. 投影：Albers 等积圆锥（中国常用 105°E / 25°N / 47°N）
   =========================================================== */

const RAD = Math.PI / 180;

function makeAlbers(lon0 = 105, phi1 = 25, phi2 = 47) {
  const n = (Math.sin(phi1 * RAD) + Math.sin(phi2 * RAD)) / 2;
  const C = Math.cos(phi1 * RAD) ** 2 + 2 * n * Math.sin(phi1 * RAD);
  const rho0 = Math.sqrt(C) / n;
  return function projectRaw(lon, lat) {
    const rho = Math.sqrt(Math.max(C - 2 * n * Math.sin(lat * RAD), 0)) / n;
    const th = n * (lon - lon0) * RAD;
    return [rho * Math.sin(th), -(rho0 - rho * Math.cos(th))];
  };
}

const albers = makeAlbers();

/* ===========================================================
   2. 地图构建
   =========================================================== */

const svg = $('#map');
const world = $('#world');
const landLayer = $('#landLayer');
const pinLayer = $('#pinLayer');
const labelLayer = document.createElementNS(NS, 'g');
labelLayer.setAttribute('id', 'labelLayer');
world.insertBefore(labelLayer, pinLayer);

let project = null;      // 主图：经纬度 -> viewBox 坐标
let insetProject = null; // 插图

const labelEls = [];
const pinEls = [];

function scanBBox(features, filter, proj) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  const walk = (c) => {
    if (typeof c[0] === 'number') {
      if (filter && !filter(c[0], c[1])) return;
      const [x, y] = proj(c[0], c[1]);
      if (x < minx) minx = x;
      if (x > maxx) maxx = x;
      if (y < miny) miny = y;
      if (y > maxy) maxy = y;
    } else c.forEach(walk);
  };
  features.forEach((f) => walk(f.geometry.coordinates));
  return { minx, miny, maxx, maxy };
}

function buildPathD(feature, proj, tol, minLat) {
  const polys = feature.geometry.type === 'Polygon'
    ? [feature.geometry.coordinates]
    : feature.geometry.coordinates;
  let d = '';
  for (const poly of polys) {
    for (const ring of poly) {
      // 主图不画北纬 minLat 以南的碎岛（交给插图），否则地图下方会漂着一堆小点
      if (minLat != null) {
        let maxLat = -90;
        for (const c of ring) if (c[1] > maxLat) maxLat = c[1];
        if (maxLat < minLat) continue;
      }
      let px = NaN, py = NaN, started = false;
      for (const c of ring) {
        const [x, y] = proj(c[0], c[1]);
        if (Math.abs(x - px) < tol && Math.abs(y - py) < tol) continue;
        d += (started ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
        px = x; py = y; started = true;
      }
      if (started) d += 'Z';
    }
  }
  return d;
}

function paintFeature(feature, d, cls) {
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', d);
  if (cls === 'nine-dash') {
    p.setAttribute('class', 'nine-dash');
  } else {
    p.setAttribute('class', 'province');
    p.style.fillRule = 'evenodd';
    p.dataset.name = feature.properties.name;
  }
  return p;
}

function buildMap(geo) {
  const { W, pad } = CFG;
  const feats = geo.features;

  /* ---------- 主图 ---------- */
  const mainB = scanBBox(feats, (lon, lat) => lat >= CFG.MAIN_MIN_LAT, albers);
  const rawW = mainB.maxx - mainB.minx;
  const rawH = mainB.maxy - mainB.miny;
  const s = (W - pad * 2) / rawW;
  const H = Math.round(rawH * s + pad * 2);
  const tx = pad - mainB.minx * s;
  const ty = pad - mainB.miny * s;

  project = (lon, lat) => {
    const [x, y] = albers(lon, lat);
    return [x * s + tx, y * s + ty];
  };

  const totalW = W + CFG.insetW + CFG.insetGap;
  state.fit = { W: totalW, H };

  const defs = svg.querySelector('defs');

  const gMain = document.createElementNS(NS, 'g');

  const frag = document.createDocumentFragment();
  feats.forEach((f) => {
    if (!f.properties.name) return; // 九段线只画在插图里
    const d = buildPathD(f, project, 0.25, CFG.MAIN_MIN_LAT);
    if (!d) return;
    frag.appendChild(paintFeature(f, d, 'province'));
  });
  gMain.appendChild(frag);
  landLayer.appendChild(gMain);

  /* ---------- 省名 ---------- */
  feats.forEach((f) => {
    const c = f.properties.center;
    if (!c || !f.properties.name) return;
    const [x, y] = project(c[0], c[1]);
    if (y > H - 4) return;
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('class', 'province-label');
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('dominant-baseline', 'middle');
    t.textContent = f.properties.name.replace(/(省|市|自治区|特别行政区|壮族|回族|维吾尔)/g, '');
    t.dataset.x = x; t.dataset.y = y;
    labelLayer.appendChild(t);
    labelEls.push(t);
  });

  /* ---------- 南海诸岛插图 ---------- */
  buildInset(geo, defs);
}

function buildInset(geo, defs) {
  const totalW = state.fit.W;
  const H = state.fit.H;
  const win = CFG.INSET;

  const b = scanBBox(geo.features, (lon, lat) =>
    lon >= win.lon0 && lon <= win.lon1 && lat >= win.lat0 && lat <= win.lat1, albers);

  const bw = Math.max(b.maxx - b.minx, 1e-6);
  const bh = Math.max(b.maxy - b.miny, 1e-6);
  const boxW = CFG.insetW;
  const boxH = Math.round(boxW * (bh / bw));
  const x0 = totalW - CFG.insetGap - boxW;
  const y0 = H - CFG.pad - boxH + 4;
  const padIn = 8;

  const s2 = Math.min((boxW - padIn * 2) / bw, (boxH - padIn * 2) / bh);
  const t2x = x0 + (boxW - bw * s2) / 2 - b.minx * s2;
  const t2y = y0 + (boxH - bh * s2) / 2 - b.miny * s2;

  insetProject = (lon, lat) => {
    const [x, y] = albers(lon, lat);
    return [x * s2 + t2x, y * s2 + t2y];
  };

  const layer = $('#insetLayer');

  const clip = document.createElementNS(NS, 'clipPath');
  clip.setAttribute('id', 'clipInset');
  const cr = document.createElementNS(NS, 'rect');
  cr.setAttribute('x', String(x0 + 1)); cr.setAttribute('y', String(y0 + 1));
  cr.setAttribute('width', String(boxW - 2)); cr.setAttribute('height', String(boxH - 2));
  cr.setAttribute('rx', '5');
  clip.appendChild(cr);
  defs.appendChild(clip);

  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('x', String(x0)); bg.setAttribute('y', String(y0));
  bg.setAttribute('width', String(boxW)); bg.setAttribute('height', String(boxH));
  bg.setAttribute('rx', '6');
  bg.setAttribute('class', 'inset-bg');
  layer.appendChild(bg);

  const gIn = document.createElementNS(NS, 'g');
  gIn.setAttribute('clip-path', 'url(#clipInset)');
  geo.features.forEach((f) => {
    const d = buildPathD(f, insetProject, 0.02);
    if (!d) return;
    const p = paintFeature(f, d, f.properties.name ? 'province' : 'nine-dash');
    if (f.properties.name) {
      p.classList.add('province-inset');
      p.removeAttribute('data-name');
    }
    gIn.appendChild(p);
  });
  layer.appendChild(gIn);

  const label = document.createElementNS(NS, 'text');
  label.setAttribute('class', 'inset-label');
  label.setAttribute('x', String(x0 + 8));
  label.setAttribute('y', String(y0 + boxH - 7));
  label.textContent = '南海诸岛';
  layer.appendChild(label);

  const pinG = document.createElementNS(NS, 'g');
  pinG.setAttribute('id', 'insetPinLayer');
  layer.appendChild(pinG);
}

/* ===========================================================
   2.5 市界（缩放到一定级别才加载并显示）
   =========================================================== */

const cityBuild = { loaded: false, loading: false, failed: false, built: false };
const cityLabelEls = [];

function ensureCities() {
  if (cityBuild.loaded || cityBuild.loading || cityBuild.failed) return;
  cityBuild.loading = true;
  const s = document.createElement('script');
  s.src = CFG.citiesUrl;
  s.async = true;
  s.onload = () => {
    cityBuild.loading = false;
    if (Array.isArray(window.CHINA_CITIES)) {
      cityBuild.loaded = true;
      buildCityLayer();
    } else {
      cityBuild.failed = true;
    }
  };
  s.onerror = () => { cityBuild.loading = false; cityBuild.failed = true; };
  document.head.appendChild(s);
}

/* 市名缩短：阿坝藏族羌族自治州 -> 阿坝；锡林郭勒盟 -> 锡林郭勒 */
const ETHNIC = ['柯尔克孜族', '哈萨克族', '维吾尔族', '蒙古族', '朝鲜族', '土家族', '布依族', '傈僳族',
  '景颇族', '拉祜族', '纳西族', '撒拉族', '哈尼族', '藏族', '羌族', '彝族', '苗族', '侗族', '白族',
  '傣族', '壮族', '瑶族', '黎族', '佤族', '回族', '土族', '水族', '满族', '柯尔克孜', '哈萨克',
  '维吾尔', '蒙古', '朝鲜', '土家'];

function shortCityName(name) {
  let s = String(name).replace(/(特别行政区|自治州|自治县|地区|林区|市|盟|县)$/, '');
  for (let i = 0; i < 4; i++) {
    const hit = ETHNIC.find((e) => s.endsWith(e) && s.length - e.length >= 2);
    if (!hit) break;
    s = s.slice(0, -hit.length);
  }
  return s;
}

function buildCityLayer() {
  if (cityBuild.built) return;

  const layer = document.createElementNS(NS, 'g');
  layer.setAttribute('id', 'cityLayer');

  const labLayer = document.createElementNS(NS, 'g');
  labLayer.setAttribute('id', 'cityLabelLayer');

  const frag = document.createDocumentFragment();
  const labFrag = document.createDocumentFragment();

  for (const c of window.CHINA_CITIES) {
    let d = '';
    for (const poly of c.r) {
      for (const ring of poly) {
        let px = NaN, py = NaN, started = false;
        let maxLat = -90;
        for (const p of ring) if (p[1] > maxLat) maxLat = p[1];
        if (maxLat < CFG.MAIN_MIN_LAT) continue;
        for (const p of ring) {
          const [x, y] = project(p[0], p[1]);
          if (Math.abs(x - px) < 0.1 && Math.abs(y - py) < 0.1) continue;
          d += (started ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
          px = x; py = y; started = true;
        }
        if (started) d += 'Z';
      }
    }
    if (d) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('class', 'city');
      path.setAttribute('d', d);
      path.dataset.name = c.n;
      path.dataset.prov = c.p;
      frag.appendChild(path);
    }
    if (c.c) {
      const src = c.l || c.c;
      const [x, y] = project(src[0], src[1]);
      if (y < state.fit.H - CFG.pad) {
        const t = document.createElementNS(NS, 'text');
        t.setAttribute('class', 'city-label');
        t.setAttribute('text-anchor', 'middle');
        t.setAttribute('dominant-baseline', 'middle');
        t.textContent = shortCityName(c.n);
        t.dataset.x = x; t.dataset.y = y;
        labFrag.appendChild(t);
        cityLabelEls.push(t);
      }
    }
  }

  layer.appendChild(frag);
  labLayer.appendChild(labFrag);
  world.insertBefore(layer, labelLayer);
  world.insertBefore(labLayer, labelLayer);

  cityBuild.built = true;
  applyPinScale();
  applyView();
}

/* ===========================================================
   3. 视图变换
   =========================================================== */

function measure() {
  const stage = document.querySelector('.stage');
  if (!stage) return;
  const box = stage.getBoundingClientRect();
  if (!box.width || !box.height) return;

  const mobile = window.matchMedia('(max-width: 900px)').matches;
  const w = Math.max(240, Math.round(box.width - (mobile ? 0 : CFG.panelW)));
  const h = Math.round(box.height);

  // 尺寸由 JS 直接写死，不依赖 CSS 推算：手机上就是整屏，桌面上让出右侧面板
  if (svg._w !== w || svg._h !== h) {
    svg._w = w; svg._h = h;
    svg.style.width = w + 'px';
    svg.style.height = h + 'px';
    svg.style.left = '0px';
    svg.style.top = '0px';
  }
  // viewBox 就是视口本身（1 单位 = 1 CSS 像素），放大时地图能铺满整屏，而不是在个小框里裁来裁去
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

  const prev = state.vp.w ? { ...state.vp, base: state.base, ox: state.ox, oy: state.oy } : null;

  state.vp = { w, h };
  state.rect = { left: box.left, top: box.top };
  state.base = Math.min(w / state.fit.W, h / state.fit.H);
  state.ox = (w - state.fit.W * state.base) / 2;
  state.oy = (h - state.fit.H * state.base) / 2;

  if (prev) {
    // 尺寸变化（转屏、地址栏收起）时，让视口中心对着的地图点保持不动
    const s0 = prev.base * state.view.k;
    const mx = (prev.w / 2 - prev.ox - state.view.tx) / s0;
    const my = (prev.h / 2 - prev.oy - state.view.ty) / s0;
    const s1 = state.base * state.view.k;
    state.view.tx = w / 2 - state.ox - mx * s1;
    state.view.ty = h / 2 - state.oy - my * s1;
  }

  clampPan();
  applyPinScale();
  applyInsetTransform();
}

/* 插图不跟着缩放，固定在主图右下角，所以只吃 base 这一层变换 */
function applyInsetTransform() {
  const layer = $('#insetLayer');
  if (layer) {
    layer.setAttribute('transform',
      `translate(${state.ox.toFixed(2)} ${state.oy.toFixed(2)}) scale(${state.base.toFixed(5)})`);
  }
}

function vbPoint(cx, cy) {
  return [cx - state.rect.left, cy - state.rect.top];
}

function worldAt(cx, cy) {
  const [px, py] = vbPoint(cx, cy);
  const s = state.base * state.view.k;
  return [(px - state.ox - state.view.tx) / s, (py - state.oy - state.view.ty) / s];
}

function clampPan() {
  const s = state.base * state.view.k;
  const mw = state.fit.W * s;
  const mh = state.fit.H * s;
  const { w, h } = state.vp;
  const atFit = state.view.k <= 1.001;

  // 图比屏幕小时：整图状态锁死在中间；放大后允许在空白范围内微调，捏合时手指下的点才不会跳
  if (mw <= w) {
    state.view.tx = atFit ? 0 : clamp(state.view.tx, -(w - mw) / 2, (w - mw) / 2);
  } else {
    state.view.tx = clamp(state.view.tx, w * 0.12 - state.ox - mw, w * 0.88 - state.ox);
  }

  if (mh <= h) {
    state.view.ty = atFit ? 0 : clamp(state.view.ty, -(h - mh) / 2, (h - mh) / 2);
  } else {
    state.view.ty = clamp(state.view.ty, h * 0.12 - state.oy - mh, h * 0.88 - state.oy);
  }
}

function applyView() {
  if (viewRaf) { cancelAnimationFrame(viewRaf); viewRaf = 0; }
  const { k, tx, ty } = state.view;
  const s = state.base * k;
  world.setAttribute('transform',
    `translate(${(state.ox + tx).toFixed(2)} ${(state.oy + ty).toFixed(2)}) scale(${s.toFixed(5)})`);

  // 只是平移的话，图钉/地名不用重新算缩放，省掉几百次属性写入
  if (state.pinK !== k || state.pinBase !== state.base) applyPinScale();

  svg.classList.toggle('show-labels', k < CFG.labelZoom);
  svg.classList.toggle('show-pin-labels', k >= CFG.pinLabelZoom);

  const wantCities = k >= CFG.cityZoom;
  if (wantCities) ensureCities();
  svg.classList.toggle('show-cities', wantCities && cityBuild.built);
  svg.classList.toggle('show-city-labels', cityBuild.built && k >= CFG.cityLabelZoom);
  svg.classList.toggle('is-zoomed', k > 1.55);
}

/* 一帧只更新一次，滚轮/触控板一秒几十个事件也不会把主线程塞满 */
let viewRaf = 0;
function scheduleView() {
  if (viewRaf) return;
  viewRaf = requestAnimationFrame(() => {
    viewRaf = 0;
    applyView();
  });
}

/* 手势进行中：降级绘制质量、藏起密集的市名，松手后恢复 */
let busyTimer = 0;
function markBusy(ms = 200) {
  if (!svg.classList.contains('is-busy')) svg.classList.add('is-busy');
  clearTimeout(busyTimer);
  busyTimer = setTimeout(() => svg.classList.remove('is-busy'), ms);
}

function applyPinScale() {
  state.pinK = state.view.k;
  state.pinBase = state.base;
  const u = 1 / (state.base * state.view.k);
  const ui = 1 / state.base;
  const showCityLabels = state.view.k >= CFG.cityLabelZoom;
  for (const g of pinEls) {
    g.setAttribute('transform', `translate(${g._x} ${g._y}) scale(${(g._inset ? ui : u).toFixed(4)})`);
  }
  for (const t of labelEls) {
    t.setAttribute('transform', `translate(${t.dataset.x} ${t.dataset.y}) scale(${u.toFixed(4)})`);
  }
  for (const t of cityLabelEls) {
    // 市名只在放大后可见，没显示时不必每帧重算（放大到阈值时这里会跑一次）
    if (showCityLabels) t.setAttribute('transform', `translate(${t.dataset.x} ${t.dataset.y}) scale(${u.toFixed(4)})`);
  }
}

function zoomAt(px, py, k2) {
  const k = clamp(k2, CFG.kMin, CFG.kMax);
  const s0 = state.base * state.view.k;
  const mx = (px - state.ox - state.view.tx) / s0;
  const my = (py - state.oy - state.view.ty) / s0;
  state.view.k = k;
  const s1 = state.base * k;
  state.view.tx = px - state.ox - mx * s1;
  state.view.ty = py - state.oy - my * s1;
  clampPan();
  scheduleView();
}

function zoomCenter(factor) {
  zoomAt(state.vp.w / 2, state.vp.h / 2, state.view.k * factor);
}

let flyToken = 0;
function flyTo(wx, wy, k2, dur = 620) {
  const token = ++flyToken;
  const k1 = state.view.k;
  const k = clamp(k2, CFG.kMin, CFG.kMax);
  const s1 = state.base * k;
  const tx1 = state.vp.w / 2 - state.ox - wx * s1;
  const ty1 = state.vp.h / 2 - state.oy - wy * s1;
  const tx0 = state.view.tx, ty0 = state.view.ty;
  const t0 = performance.now();
  const step = (now) => {
    if (token !== flyToken) return;
    let p = Math.min((now - t0) / dur, 1);
    p = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    state.view.k = k1 + (k - k1) * p;
    state.view.tx = tx0 + (tx1 - tx0) * p;
    state.view.ty = ty0 + (ty1 - ty0) * p;
    clampPan();
    applyView();
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function resetView() {
  flyToken++;
  state.view = { k: 1, tx: 0, ty: 0 };
  applyView();
}

/* ===========================================================
   4. 手势
   =========================================================== */

const pointers = new Map();
let gesture = null;

svg.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  svg.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (pointers.size === 1) {
    gesture = {
      startX: e.clientX, startY: e.clientY,
      tx0: state.view.tx, ty0: state.view.ty,
      moved: false, target: e.target
    };
  } else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    gesture = {
      pinch: true, moved: true,
      dist0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      k0: state.view.k,
      anchor: worldAt(cx, cy)
    };
  }
});

svg.addEventListener('pointermove', (e) => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (pointers.size === 2 && gesture && gesture.pinch) {
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const k = clamp(gesture.k0 * (dist / gesture.dist0), CFG.kMin, CFG.kMax);
    const [px, py] = vbPoint(cx, cy);
    // 捏合时，手指中点下的地图点必须钉住不动（和 zoomAt 用同一套坐标）
    const s1 = state.base * k;
    state.view.k = k;
    state.view.tx = px - state.ox - gesture.anchor[0] * s1;
    state.view.ty = py - state.oy - gesture.anchor[1] * s1;
    clampPan();
    markBusy();
    scheduleView();
    return;
  }

  if (!gesture || !pointers.has(e.pointerId)) return;

  const dx = e.clientX - gesture.startX;
  const dy = e.clientY - gesture.startY;
  if (!gesture.moved && Math.hypot(dx, dy) > 4) {
    gesture.moved = true;
    svg.classList.add('is-dragging');
    hideTip();
  }
  if (!gesture.moved) return;

  state.view.tx = gesture.tx0 + dx;
  state.view.ty = gesture.ty0 + dy;
  clampPan();
  markBusy();
  scheduleView();
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);

  if (pointers.size === 0) {
    if (gesture && !gesture.moved && !gesture.pinch) handleTap(e, gesture.target);
    gesture = null;
    svg.classList.remove('is-dragging');
  } else if (pointers.size === 1) {
    const [a] = [...pointers.values()];
    gesture = { startX: a.x, startY: a.y, tx0: state.view.tx, ty0: state.view.ty, moved: true, target: null };
  }
}
svg.addEventListener('pointerup', endPointer);
svg.addEventListener('pointercancel', endPointer);

let lastAdd = 0;
function handleTap(e, target) {
  const pin = target && target.closest ? target.closest('.pin') : null;
  if (pin) { selectPlace(pin.dataset.id); return; }
  if (state.addMode) {
    if (Date.now() - lastAdd < 350) return;
    lastAdd = Date.now();
    const [wx, wy] = worldAt(e.clientX, e.clientY);
    openEditor(null, [wx, wy]);
    return;
  }
  clearSelection();
}

svg.addEventListener('wheel', (e) => {
  e.preventDefault();
  const [px, py] = vbPoint(e.clientX, e.clientY);
  zoomAt(px, py, state.view.k * Math.exp(-e.deltaY * CFG.wheelK));
  markBusy(240);
  hideTip();
}, { passive: false });

svg.addEventListener('dblclick', (e) => {
  if (state.addMode) return;
  const [px, py] = vbPoint(e.clientX, e.clientY);
  zoomAt(px, py, state.view.k * 1.8);
});

/* 省名提示 */
const tip = $('#mapTip');
function showTip(text, cx, cy) {
  tip.textContent = text;
  tip.style.left = cx + 'px';
  tip.style.top = cy + 'px';
  tip.classList.add('is-on');
}
function hideTip() { tip.classList.remove('is-on'); }

svg.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || (gesture && gesture.moved)) { hideTip(); return; }
  const t = e.target;
  if (t && t.classList && t.classList.contains('city') && t.dataset.name) {
    showTip(`${t.dataset.prov} · ${t.dataset.name}`, e.clientX, e.clientY);
  } else if (t && t.classList && t.classList.contains('province') && t.dataset.name) {
    showTip(t.dataset.name, e.clientX, e.clientY);
  } else hideTip();
});
svg.addEventListener('pointerleave', hideTip);

/* ===========================================================
   5. 数据
   =========================================================== */

function seedPlaces() {
  return Array.isArray(window.TRAVEL_PLACES) ? JSON.parse(JSON.stringify(window.TRAVEL_PLACES)) : [];
}

function loadPlaces() {
  try {
    const raw = localStorage.getItem(CFG.storeKey);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
  } catch (err) { /* 本地数据损坏就忽略 */ }
  return seedPlaces();
}

function persist() {
  try {
    localStorage.setItem(CFG.storeKey, JSON.stringify(state.places));
  } catch (err) {
    toast('浏览器本地空间满了：照片太大，建议改用 photos/ 里的文件路径');
  }
}

function normalize(p) {
  return {
    id: p.id || uid(),
    name: String(p.name || '未命名').slice(0, 40),
    region: String(p.region || '').slice(0, 30),
    lon: Number(p.lon),
    lat: Number(p.lat),
    type: ['food', 'view', 'both'].includes(p.type) ? p.type : 'food',
    desc: String(p.desc || '').slice(0, 300),
    tags: Array.isArray(p.tags) ? p.tags.slice(0, 8).map((t) => String(t).slice(0, 12)) : [],
    photo: String(p.photo || ''),
    created: Number(p.created) || Date.now()
  };
}

/* ===========================================================
   6. 图钉
   =========================================================== */

function pinPathD() {
  return 'M0 0 C-1.8 -4.4 -8.6 -11.2 -8.6 -17 A8.6 8.6 0 1 1 8.6 -17 C8.6 -11.2 1.8 -4.4 0 0 Z';
}

function makePinEl(p) {
  const inInset = p.lat < CFG.MAIN_MIN_LAT + 0.5;
  const [x, y] = inInset ? insetProject(p.lon, p.lat) : project(p.lon, p.lat);

  const g = document.createElementNS(NS, 'g');
  g.setAttribute('class', 'pin');
  g.dataset.id = p.id;
  g._x = x; g._y = y; g._inset = inInset;

  const shadow = document.createElementNS(NS, 'ellipse');
  shadow.setAttribute('class', 'pin-shadow');
  shadow.setAttribute('cx', '0');
  shadow.setAttribute('cy', '-1.5');
  shadow.setAttribute('rx', '5.5');
  shadow.setAttribute('ry', '2');

  const path = document.createElementNS(NS, 'path');
  path.setAttribute('class', 'pin-body');
  path.setAttribute('d', pinPathD());
  path.style.fill = p.type === 'both' ? 'url(#pinBoth)' : p.type === 'view' ? 'var(--view)' : 'var(--food)';

  const dot = document.createElementNS(NS, 'circle');
  dot.setAttribute('class', 'pin-dot');
  dot.setAttribute('cx', '0');
  dot.setAttribute('cy', '-17');
  dot.setAttribute('r', '3');

  const label = document.createElementNS(NS, 'text');
  label.setAttribute('class', 'pin-label');
  label.setAttribute('x', '12');
  label.setAttribute('y', '-17');
  label.setAttribute('dominant-baseline', 'middle');
  label.textContent = p.name;

  g.append(shadow, path, dot, label);
  return g;
}

function renderPins() {
  pinLayer.replaceChildren();
  const insetPin = $('#insetPinLayer');
  if (insetPin) insetPin.replaceChildren();
  pinEls.length = 0;

  state.places.forEach((p) => {
    if (!Number.isFinite(p.lon) || !Number.isFinite(p.lat)) return;
    const g = makePinEl(p);
    if (g._inset && insetPin) insetPin.appendChild(g);
    else pinLayer.appendChild(g);
    pinEls.push(g);
  });

  applyPinScale();
  syncActivePin();
}

function syncActivePin() {
  for (const g of pinEls) g.classList.toggle('is-active', g.dataset.id === state.selectedId);
}

function selectPlace(id, fly = true) {
  const p = state.places.find((x) => x.id === id);
  if (!p) return;
  state.selectedId = id;
  syncActivePin();
  renderList();
  if (fly) {
    if (p.lat >= CFG.MAIN_MIN_LAT + 0.5) {
      const [x, y] = project(p.lon, p.lat);
      flyTo(x, y, Math.max(state.view.k, 3.2));
    } else {
      toast('这个地点在南海诸岛插图里');
    }
  }
  openDetail(p);
}

function clearSelection() {
  state.selectedId = null;
  syncActivePin();
  renderList();
  if (detail.open) detail.close();
}

/* ===========================================================
   7. 列表
   =========================================================== */

const listEl = $('#list');
const statsEl = $('#stats');
const panelSub = $('#panelSub');

function visiblePlaces() {
  const q = state.query.trim().toLowerCase();
  return state.places.filter((p) => {
    if (state.filter === 'food' && p.type === 'view') return false;
    if (state.filter === 'view' && p.type === 'food') return false;
    if (!q) return true;
    const hay = [p.name, p.region, p.desc, (p.tags || []).join(' ')].join(' ').toLowerCase();
    return hay.includes(q);
  });
}

function thumbHtml(p) {
  const hue = hashHue(p.name);
  if (p.photo) {
    return `<span class="thumb" style="--h:${hue}"><img src="${esc(p.photo)}" alt="" loading="lazy" onerror="this.style.display='none'"></span>`;
  }
  return `<span class="thumb" style="--h:${hue}">${TYPE_EMOJI[p.type] || '📍'}</span>`;
}

function renderList() {
  const items = visiblePlaces();
  const total = state.places.length;

  statsEl.innerHTML = total
    ? `<b>${total}</b> 个地点 · ${new Set(state.places.map((p) => (p.region || '').split(/[·/]/)[0].trim() || '—')).size} 个地区`
    : '还没有记录，从放下第一颗图钉开始。';
  panelSub.textContent = total ? `${items.length} / ${total} 个地点` : '0 个地点';

  if (!total) {
    listEl.innerHTML = `<div class="empty"><span class="big">📍</span>还没有任何记录。<br>点下面的 <b>「打图钉」</b>，<br>再在地图上点一下你想记住的地方。</div>`;
    return;
  }
  if (!items.length) {
    listEl.innerHTML = `<div class="empty"><span class="big">🔍</span>没有找到匹配的地点。<br>换个关键词试试。</div>`;
    return;
  }

  listEl.innerHTML = items.map((p) => {
    const color = p.type === 'both' ? 'linear-gradient(180deg,var(--view),var(--food))'
      : p.type === 'view' ? 'var(--view)' : 'var(--food)';
    return `<button class="item${p.id === state.selectedId ? ' is-active' : ''}" data-id="${p.id}">
      ${thumbHtml(p)}
      <span class="meta">
        <span class="name">${esc(p.name)}</span>
        <span class="sub">${esc(p.region || TYPE_TEXT[p.type])}</span>
      </span>
      <span class="dot" style="--c:${color}"></span>
    </button>`;
  }).join('');
}

listEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.item');
  if (btn) selectPlace(btn.dataset.id);
});

/* ===========================================================
   8. 详情
   =========================================================== */

const detail = $('#detail');

function openDetail(p) {
  const photo = $('#dPhoto');
  const has = !!p.photo;
  photo.className = 'photo' + (has ? ' has-img' : '');
  photo.style.backgroundImage = has ? `url("${p.photo.replace(/"/g, '%22')}")` : '';
  if (!has) {
    const hue = hashHue(p.name);
    photo.style.backgroundImage = `linear-gradient(150deg, hsl(${hue} 42% 90%), hsl(${(hue + 38) % 360} 44% 80%))`;
  }
  photo.textContent = has ? '' : (TYPE_EMOJI[p.type] || '📍');

  const badge = $('#dBadge');
  badge.textContent = TYPE_TEXT[p.type];
  badge.dataset.type = p.type;

  $('#dName').textContent = p.name;
  $('#dMeta').textContent = `${p.region || '未填地区'} · ${p.lon.toFixed(2)}°E, ${p.lat.toFixed(2)}°N`;
  $('#dDesc').textContent = p.desc || '';
  $('#dTags').innerHTML = (p.tags || []).map((t) => `<span>${esc(t)}</span>`).join('');

  $('#dEdit').onclick = () => { detail.close(); openEditor(p); };
  $('#dDelete').onclick = () => {
    if (!confirm(`确定删掉「${p.name}」吗？`)) return;
    state.places = state.places.filter((x) => x.id !== p.id);
    persist(); renderPins(); clearSelection(); toast('已删除');
  };

  if (!detail.open) detail.showModal();
}

$$('[data-close]').forEach((b) => b.addEventListener('click', (e) => e.target.closest('dialog').close()));
$$('dialog').forEach((d) => d.addEventListener('click', (e) => {
  if (e.target === d) d.close();
}));

/* ===========================================================
   9. 编辑
   =========================================================== */

const editor = $('#editor');
const form = $('#editForm');
let editType = 'food';

function pickType(t) {
  editType = t;
  $$('#fType button').forEach((b) => b.classList.toggle('is-on', b.dataset.type === t));
}
$$('#fType button').forEach((b) => b.addEventListener('click', () => pickType(b.dataset.type)));

function setPhotoHint(msg) {
  const el = $('#photoHint');
  if (el) el.textContent = msg;
}

function projectInvert(x, y) {
  let lon = 105, lat = 30;
  for (let pass = 0; pass < 4; pass++) {
    let lo = 55, hi = 155;
    for (let i = 0; i < 36; i++) {
      const mid = (lo + hi) / 2;
      if (project(mid, lat)[0] < x) lo = mid; else hi = mid;
    }
    lon = (lo + hi) / 2;

    let a = -5, b = 65;
    for (let i = 0; i < 36; i++) {
      const mid = (a + b) / 2;
      if (project(lon, mid)[1] > y) a = mid; else b = mid; // y 越大纬度越低
    }
    lat = (a + b) / 2;
  }
  return [lon, lat];
}

function openEditor(p, point) {
  state.editingId = p ? p.id : null;
  state.draftPhoto = p?.photo || '';

  $('#editTitle').textContent = p ? '编辑这个图钉' : '打一个图钉';
  $('#fName').value = p?.name || '';
  $('#fRegion').value = p?.region || '';
  $('#fDesc').value = p?.desc || '';
  $('#fTags').value = (p?.tags || []).join(', ');
  $('#fPhoto').value = p?.photo || '';
  $('#fPhoto').placeholder = 'photos/xxx.jpg 或图片网址';
  pickType(p?.type || 'food');

  let lon, lat;
  if (p) { lon = p.lon; lat = p.lat; }
  else { [lon, lat] = projectInvert(point[0], point[1]); }

  $('#editCoords').textContent = `经度 ${lon.toFixed(3)}°E · 纬度 ${lat.toFixed(3)}°N`;
  $('#editCoords').dataset.lon = lon;
  $('#editCoords').dataset.lat = lat;

  setPhotoHint(state.draftPhoto
    ? '已有照片。上传只会存在本机，想让别人看到请用 photos/ 里的文件路径。'
    : '上传只会存在你这台电脑的浏览器里；想让别人也看到，请把图片放进 photos/ 文件夹再填路径。');

  if (!editor.open) editor.showModal();
  setTimeout(() => $('#fName').focus(), 60);
}

$('#uploadBtn').addEventListener('click', () => $('#uploadFile').click());
$('#uploadFile').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => {
    const max = 1400;
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    state.draftPhoto = c.toDataURL('image/jpeg', 0.82);
    $('#fPhoto').value = '';
    $('#fPhoto').placeholder = '已上传本地图片（仅本机可见）';
    setPhotoHint('图片已压缩并存入浏览器本地。想公开发布，请把图片放进 photos/ 再填相对路径。');
    URL.revokeObjectURL(url);
    e.target.value = '';
  };
  img.onerror = () => toast('这张图片读不出来，换一张试试');
  img.src = url;
});

$('#fPhoto').addEventListener('input', (e) => { state.draftPhoto = e.target.value.trim(); });

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#fName').value.trim();
  if (!name) { $('#fName').focus(); toast('先给它起个名字'); return; }

  const lon = Number($('#editCoords').dataset.lon);
  const lat = Number($('#editCoords').dataset.lat);
  const tags = $('#fTags').value.split(/[,，、\s]+/).map((t) => t.trim()).filter(Boolean).slice(0, 8);
  const editing = !!state.editingId;

  const data = normalize({
    id: state.editingId || uid(),
    name,
    region: $('#fRegion').value.trim(),
    lon, lat,
    type: editType,
    desc: $('#fDesc').value.trim(),
    tags,
    photo: state.draftPhoto || $('#fPhoto').value.trim(),
    created: editing ? state.places.find((p) => p.id === state.editingId)?.created : Date.now()
  });

  if (editing) {
    const i = state.places.findIndex((p) => p.id === state.editingId);
    if (i > -1) state.places[i] = data; else state.places.unshift(data);
  } else {
    state.places.unshift(data);
  }

  persist();
  editor.close();
  setAddMode(false);
  state.editingId = null;
  state.selectedId = data.id;
  renderPins();
  renderList();

  if (data.lat >= CFG.MAIN_MIN_LAT + 0.5) {
    const [x, y] = project(data.lon, data.lat);
    flyTo(x, y, Math.max(state.view.k, 2.6), 520);
  }
  toast(editing ? '已更新' : '图钉已放下');
});

/* ===========================================================
   10. 工具栏
   =========================================================== */

const addBtn = $('#addBtn');

function setAddMode(on) {
  state.addMode = on;
  svg.classList.toggle('is-adding', on);
  addBtn.innerHTML = on ? '在地图上点一下位置' : '<span class="plus">＋</span>打图钉';
  addBtn.classList.toggle('is-armed', on);
  if (on) {
    if (window.matchMedia('(max-width: 900px)').matches) closeSheet();
    toast('点击地图上的位置放下图钉');
  }
}

addBtn.addEventListener('click', () => setAddMode(!state.addMode));
$('#zoomIn').addEventListener('click', () => zoomCenter(1.45));
$('#zoomOut').addEventListener('click', () => zoomCenter(1 / 1.45));
$('#zoomReset').addEventListener('click', resetView);

$('#search').addEventListener('input', (e) => {
  state.query = e.target.value;
  renderList();
});

$('#chips').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  state.filter = b.dataset.filter;
  $$('#chips .chip').forEach((c) => {
    const on = c === b;
    c.classList.toggle('is-on', on);
    c.setAttribute('aria-selected', String(on));
  });
  renderList();
});

$('#aboutBtn').addEventListener('click', () => $('#about').showModal());

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.addMode && !document.querySelector('dialog[open]')) setAddMode(false);
  if (document.querySelector('dialog[open]')) return;
  if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomCenter(1.35); }
  if (e.key === '-') { e.preventDefault(); zoomCenter(1 / 1.35); }
  if (e.key === '0') resetView();
});

/* ===========================================================
   11. 导入 / 导出 / 重置
   =========================================================== */

function download(name, text, mime = 'text/plain') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* 生成 data/places.js 的内容（导出和云端发布共用一份） */
function placesFileText(list, note = '发布') {
  const data = list.map(({ id, name, region, lon, lat, type, desc, tags, photo, created }) =>
    ({ id, name, region, lon, lat, type, desc, tags, photo, created }));
  return `/* 由「食与远方」${note} · ${new Date().toLocaleString('zh-CN')}\n   这个文件就是所有人打开网站看到的内容。 */\nwindow.TRAVEL_PLACES = ${JSON.stringify(data, null, 2)};\n`;
}

function parsePlacesFile(text) {
  const m = String(text).match(/window\.TRAVEL_PLACES\s*=\s*(\[[\s\S]*\])\s*;/);
  const arr = JSON.parse(m ? m[1] : text);
  if (!Array.isArray(arr)) throw new Error('format');
  return arr;
}

$('#exportBtn').addEventListener('click', () => {
  if (!state.places.length) { toast('还没有地点可以导出'); return; }
  download('places.js', placesFileText(state.places, '导出'), 'text/javascript');
  toast('已导出 places.js，覆盖 data/places.js 后重新部署');
});

$('#importBtn').addEventListener('click', () => $('#importFile').click());

$('#importFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const arr = parsePlacesFile(text);
    if (!confirm(`导入 ${arr.length} 个地点，会覆盖当前列表，继续？`)) return;
    state.places = arr.map(normalize).filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat));
    persist(); renderPins(); renderList(); toast('导入成功');
  } catch (err) {
    toast('这个文件读不出来，需要之前导出的 json / places.js');
  } finally {
    e.target.value = '';
  }
});

$('#resetBtn').addEventListener('click', () => {
  if (!confirm('清空本地修改，恢复成 data/places.js 里的内容？')) return;
  localStorage.removeItem(CFG.storeKey);
  state.places = seedPlaces().map(normalize);
  state.selectedId = null;
  renderPins(); renderList(); toast('已恢复为已发布的内容');
});

/* ===========================================================
   11.5 发布到 GitHub（跨设备同步）
   —— token 只存在这台设备的 localStorage，不会进仓库、不会进网页源码
   =========================================================== */

const GH = CFG.gh;
const GH_SHA_KEY = CFG.ghKey + '.sha';
let ghBusy = false;

function ghToken() {
  try { return localStorage.getItem(CFG.ghKey) || ''; } catch { return ''; }
}
function setGhToken(t) {
  try { if (t) localStorage.setItem(CFG.ghKey, t); else localStorage.removeItem(CFG.ghKey); } catch { /* 隐私模式 */ }
}

function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}
function b64ToUtf8(b64) {
  const bin = atob(String(b64).replace(/[\r\n]/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function ghApi(path, opts = {}) {
  const token = ghToken();
  if (!token) { const e = new Error('没有 token'); e.status = 401; throw e; }
  const res = await fetch('https://api.github.com' + path, {
    method: opts.method || 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {})
    },
    body: opts.body
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  if (!res.ok) {
    const err = new Error(`${res.status} ${(data && data.message) || ''}`.trim());
    err.status = res.status;
    throw err;
  }
  return data;
}

function pubLog(msg) {
  const el = $('#pubLog');
  if (el) el.textContent = msg;
}

function refreshPublishUI() {
  const t = ghToken();
  $('#pubTarget').textContent = `${GH.owner}/${GH.repo} · ${GH.branch} · ${GH.path}`;
  $('#pubStatus').textContent = t
    ? `已连接（token ${t.slice(0, 4)}…${t.slice(-4)}）· 本地 ${state.places.length} 个地点`
    : `未连接 · 本地 ${state.places.length} 个地点`;
  $('#pubToken').value = '';
  $('#pubToken').placeholder = t ? '已保存，留空就继续用' : 'github_pat_… 或 ghp_…';
  $('#pubForget').disabled = !t;
}

async function ghGetFile() {
  return ghApi(`/repos/${GH.owner}/${GH.repo}/contents/${GH.path}?ref=${GH.branch}&t=${Date.now()}`);
}

async function ghPublish() {
  if (ghBusy) return;
  const typed = $('#pubToken').value.trim();
  if (typed) setGhToken(typed);
  if (!ghToken()) { toast('先填一个 GitHub token'); $('#pubToken').focus(); return; }

  ghBusy = true;
  $('#pubPush').disabled = true;
  try {
    pubLog('读取仓库…');
    let remote = null;
    try { remote = await ghGetFile(); } catch (e) { if (e.status !== 404) throw e; }

    const last = (localStorage.getItem(GH_SHA_KEY) || '');
    if (remote && last && remote.sha !== last) {
      if (!confirm('云端有另一台设备发布过的版本，继续发布会覆盖它。确定吗？')) { pubLog('已取消'); return; }
    }

    pubLog('提交中…');
    const body = {
      message: `content: 更新 ${state.places.length} 个地点（网页发布）`,
      content: utf8ToB64(placesFileText(state.places, '发布')),
      branch: GH.branch
    };
    if (remote) body.sha = remote.sha;

    const res = await ghApi(`/repos/${GH.owner}/${GH.repo}/contents/${GH.path}`, {
      method: 'PUT',
      body: JSON.stringify(body)
    });
    localStorage.setItem(GH_SHA_KEY, res.content.sha);
    pubLog(`已提交 ${res.commit.sha.slice(0, 7)}，Cloudflare 约 40 秒后自动部署`);
    toast('已发布，约 40 秒后全网生效');
    refreshPublishUI();
  } catch (e) {
    const map = {
      401: 'token 无效或没有这个仓库的权限',
      403: 'token 权限不足（需要 Contents: Read and write）',
      404: '找不到仓库或没有访问权限',
      409: '仓库版本冲突，先点「从云端拉取」再发布'
    };
    pubLog('发布失败：' + (map[e.status] || e.message));
    toast('发布失败，看弹窗里的提示');
  } finally {
    ghBusy = false;
    $('#pubPush').disabled = false;
  }
}

async function ghPull() {
  if (ghBusy) return;
  const typed = $('#pubToken').value.trim();
  if (typed) setGhToken(typed);
  if (!ghToken()) { toast('先填一个 GitHub token'); return; }
  ghBusy = true;
  try {
    pubLog('读取云端…');
    const file = await ghGetFile();
    const arr = parsePlacesFile(b64ToUtf8(file.content));
    if (!confirm(`云端有 ${arr.length} 个地点，会覆盖本地当前内容，继续？`)) { pubLog('已取消'); return; }
    state.places = arr.map(normalize).filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat));
    persist();
    renderPins(); renderList();
    localStorage.setItem(GH_SHA_KEY, file.sha);
    pubLog(`已拉取 ${arr.length} 个地点`);
    toast('已从云端拉取');
    refreshPublishUI();
  } catch (e) {
    pubLog('拉取失败：' + (e.status === 401 ? 'token 无效' : e.message));
  } finally {
    ghBusy = false;
  }
}

$('#publishBtn').addEventListener('click', () => {
  refreshPublishUI();
  pubLog('');
  $('#publish').showModal();
});
$('#pubPush').addEventListener('click', ghPublish);
$('#pubPull').addEventListener('click', ghPull);
$('#pubForget').addEventListener('click', () => {
  setGhToken('');
  try { localStorage.removeItem(GH_SHA_KEY); } catch { /* ignore */ }
  refreshPublishUI();
  pubLog('已清除本机的 token');
  toast('已清除 token');
});

/* 打开页面时（仅当本机存过 token）悄悄看一眼云端有没有更新的版本 */
async function checkRemoteFreshness() {
  if (!ghToken()) return;
  try {
    const file = await ghGetFile();
    const last = localStorage.getItem(GH_SHA_KEY);
    if (!last) { localStorage.setItem(GH_SHA_KEY, file.sha); return; }
    if (file.sha !== last) toast('云端有更新的版本，可在「发布」里点「从云端拉取」');
  } catch { /* 网络或权限问题就静默跳过 */ }
}

/* ===========================================================
   12. 移动端抽屉
   =========================================================== */

const panel = $('#panel');
const sheetToggle = $('#sheetToggle');
const sheetHandle = $('#sheetHandle');

function openSheet() {
  panel.classList.add('is-open');
  sheetToggle.classList.add('is-hidden');
  sheetHandle.classList.remove('is-hidden');
}
function closeSheet() {
  panel.classList.remove('is-open');
  sheetToggle.classList.remove('is-hidden');
  sheetHandle.classList.add('is-hidden');
}

sheetToggle.addEventListener('click', openSheet);
sheetHandle.addEventListener('click', () => { if (panel.classList.contains('is-open')) closeSheet(); });
document.addEventListener('click', (e) => {
  if (!window.matchMedia('(max-width: 900px)').matches) return;
  if (!panel.classList.contains('is-open')) return;
  if (panel.contains(e.target) || sheetToggle.contains(e.target) || e.target.closest('dialog')) return;
  closeSheet();
});

/* ===========================================================
   13. 提示
   =========================================================== */

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-on'), 2600);
}

/* ===========================================================
   14. 启动
   =========================================================== */

function fatal(msg) {
  const div = document.createElement('div');
  div.style.cssText = 'position:fixed;inset:0;display:grid;place-items:center;padding:40px;text-align:center;background:#f7f2e8;z-index:99;font-size:14px;line-height:2;color:#4c443a';
  div.innerHTML = `<div>${msg}</div>`;
  document.body.appendChild(div);
}

async function boot() {
  let geo = window.CHINA_GEO;
  if (!geo) {
    try {
      const res = await fetch(CFG.geoUrl);
      if (!res.ok) throw new Error(String(res.status));
      geo = await res.json();
    } catch (err) {
      fatal(`底图数据 data/china.js 没有加载成功。<br><br>检查一下这个文件是否还在站点目录里，<br>或者是不是被改名了。`);
      return;
    }
  }

  buildMap(geo);
  state.places = loadPlaces().map(normalize);
  renderPins();
  renderList();

  measure();
  new ResizeObserver(measure).observe(document.querySelector('.stage'));
  applyView();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
  setTimeout(() => $('#hint').classList.add('is-hidden'), 9000);

  // 桌面端空闲时预取市界数据，等用户放大就不用等
  const smallScreen = window.matchMedia('(max-width: 900px)').matches;
  const saveData = navigator.connection && navigator.connection.saveData;
  if (!smallScreen && !saveData) setTimeout(ensureCities, 2600);

  // 本机存过 token 的话，看看云端有没有别人（或别的设备）发的新版本
  setTimeout(checkRemoteFreshness, 3000);
}

boot();



