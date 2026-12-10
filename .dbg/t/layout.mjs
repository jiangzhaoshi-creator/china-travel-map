import fs from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const APP = fs.readFileSync('../../assets/app.js', 'utf8');
const check = (name, cond, extra = '') => console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : ''));

async function boot({ w, h, mobile }) {
  const vc = new VirtualConsole();
  const logs = [];
  vc.on('jsdomError', (e) => logs.push('ERR: ' + (e.detail?.message || e.message)));
  vc.on('error', (...a) => logs.push('console.error: ' + a.join(' ')));

  const dom = await JSDOM.fromURL('http://127.0.0.1:8123/', {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(window) {
      window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      window.matchMedia = () => ({ matches: mobile, addEventListener() {}, removeEventListener() {} });
      const orig = window.Element.prototype.getBoundingClientRect;
      window.Element.prototype.getBoundingClientRect = function () {
        if (this.id === 'map') return { x: 0, y: 0, width: w, height: h, left: 0, top: 0, right: w, bottom: h, toJSON() {} };
        return orig.call(this);
      };
    }
  });
  await new Promise((r) => setTimeout(r, 700));
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  dom.window.eval(APP);
  await new Promise((r) => setTimeout(r, 300));
  return { dom, logs };
}

const parseT = (s) => {
  const m = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([\d.]+)\)/.exec(s || '');
  return m ? { tx: +m[1], ty: +m[2], s: +m[3] } : null;
};

async function run(label, cfg) {
  const { dom, logs } = await boot(cfg);
  const w = dom.window, d = w.document;
  const raf = () => new Promise((r) => w.requestAnimationFrame(() => w.requestAnimationFrame(r)));
  const svg = d.querySelector('#map');
  const world = () => parseT(d.querySelector('#world').getAttribute('transform'));
  const mapPoint = (t, px, py) => [(px - t.tx) / t.s, (py - t.ty) / t.s];

  console.log(`\n=== ${label} (${cfg.w}x${cfg.h}) ===`);
  check('viewBox = 视口', svg.getAttribute('viewBox') === `0 0 ${cfg.w} ${cfg.h}`, svg.getAttribute('viewBox'));

  const t0 = world();
  const base = Math.min(cfg.w / 1170, cfg.h / 891);
  check('base 正确', Math.abs(t0.s - base) < 1e-3, `${t0.s.toFixed(5)} vs ${base.toFixed(5)}`);

  const ins = parseT(d.querySelector('#insetLayer').getAttribute('transform'));
  check('插图跟随 base 变换', ins && Math.abs(ins.s - base) < 1e-3, JSON.stringify(ins));

  const pin = d.querySelector('#pinLayer .pin');
  const ps = parseT(pin.getAttribute('transform'));
  check('图钉反缩放 = 1/base', Math.abs(ps.s - 1 / base) < 1e-3, ps.s.toFixed(4));

  // 以 (40% 宽, 40% 高) 为锚点放大 3 倍，锚点下的地图点不能移动
  const px = cfg.w * 0.4, py = cfg.h * 0.4;
  const before = mapPoint(world(), px, py);
  const ev = new w.WheelEvent('wheel', { deltaY: -600, clientX: px, clientY: py, bubbles: true });
  svg.dispatchEvent(ev);
  await raf();
  await new Promise((r) => setTimeout(r, 60));
  const after = mapPoint(world(), px, py);
  const drift = Math.hypot(after[0] - before[0], after[1] - before[1]);
  check('缩放锚点不漂移', drift < 0.5, `漂移 ${drift.toFixed(3)} 单位, k=${(world().s / base).toFixed(2)}`);

  // 放大到 3 倍后，地图应铺满视口（关键修复点）
  const t3 = world();
  const mapW = 1170 * t3.s, mapH = 891 * t3.s;
  console.log(`   放大后地图像素尺寸 ${mapW.toFixed(0)}x${mapH.toFixed(0)}（视口 ${cfg.w}x${cfg.h}）`);
  check('放大后地图大于视口', mapW > cfg.w && mapH > cfg.h * 0.95);

  // 越界保护
  svg.dispatchEvent(new w.WheelEvent('wheel', { deltaY: 4000, clientX: px, clientY: py, bubbles: true }));
  await raf();
  await new Promise((r) => setTimeout(r, 60));
  const tOut = world();
  check('缩小到底仍是整图', Math.abs(tOut.s / base - 1) < 1e-3, (tOut.s / base).toFixed(3));
  check('整图时居中', Math.abs(tOut.tx - t0.tx) < 1 && Math.abs(tOut.ty - t0.ty) < 1, `${tOut.tx.toFixed(1)},${tOut.ty.toFixed(1)}`);

  // 市界
  d.querySelector('#zoomReset').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await raf();
  for (let i = 0; i < 6; i++) {
    d.querySelector('#zoomIn').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await raf();
  }
  await new Promise((r) => setTimeout(r, 1200));
  check('市界已加载', d.querySelectorAll('#cityLayer .city').length === 363);
  check('主图无南纬碎岛', d.querySelectorAll('#landLayer .province').length === 34);

  console.log('   错误:', logs.length ? logs.slice(0, 4).join(' | ') : '无');
  dom.window.close();
}

await run('桌面', { w: 1036, h: 900, mobile: false });
await run('手机', { w: 408, h: 970, mobile: true });
