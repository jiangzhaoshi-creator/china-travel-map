function measure() {
  const r = svg.getBoundingClientRect();
  if (!r.width || !r.height) return;

  const prev = state.vp.w ? { ...state.vp, base: state.base, ox: state.ox, oy: state.oy } : null;

  state.vp = { w: r.width, h: r.height };
  state.rect = { left: r.left, top: r.top };
  // viewBox 就是视口本身（1 单位 = 1 CSS 像素），缩放时地图可以铺满整屏
  svg.setAttribute('viewBox', `0 0 ${r.width} ${r.height}`);

  state.base = Math.min(r.width / state.fit.W, r.height / state.fit.H);
  state.ox = (r.width - state.fit.W * state.base) / 2;
  state.oy = (r.height - state.fit.H * state.base) / 2;

  if (prev) {
    // 尺寸变化时，保持视口中心对着的地图点不动
    const s0 = prev.base * state.view.k;
    const mx = (prev.w / 2 - prev.ox - state.view.tx) / s0;
    const my = (prev.h / 2 - prev.oy - state.view.ty) / s0;
    const s1 = state.base * state.view.k;
    state.view.tx = r.width / 2 - state.ox - mx * s1;
    state.view.ty = r.height / 2 - state.oy - my * s1;
  }

  clampPan();
  applyPinScale();
  applyInsetTransform();
}

/* 插图不跟着缩放，固定在主图右下角，所以只吃 base 这一层变换 */
function applyInsetTransform() {
  const layer = $('#insetLayer');
  if (layer) layer.setAttribute('transform', `translate(${state.ox.toFixed(2)} ${state.oy.toFixed(2)}) scale(${state.base.toFixed(5)})`);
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

  if (mw <= w) state.view.tx = 0;
  else {
    const lo = w * 0.12 - state.ox - mw;
    const hi = w * 0.88 - state.ox;
    state.view.tx = clamp(state.view.tx, lo, hi);
  }

  if (mh <= h) state.view.ty = 0;
  else {
    const lo = h * 0.12 - state.oy - mh;
    const hi = h * 0.88 - state.oy;
    state.view.ty = clamp(state.view.ty, lo, hi);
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
