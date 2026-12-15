// Trang dẫn đường cho xe chữa cháy (ưu tiên điện thoại).
// Bản đồ nền, dữ liệu đường và việc tính tuyến đều chạy ngay trên máy: vị trí xe và dữ liệu trụ nước
// không gửi ra ngoài. Chỉ ô tìm địa chỉ mới hỏi thêm dịch vụ bản đồ (Esri/Photon) khi có mạng, giống trang chính.
import { loadGL, localStyle, quietMissingIcons, setMapTheme, useMapBlob } from './basemap.js';
import { loadGraph, haversine, bearing } from './router.js';
import { TT, LOAI, TRAFFIC, esc, fmtDist, fmtDateTime, normalize, addr, nameOf, usable, gmapsDir } from './util.js';
import { geocode } from './geocode.js';
import { icon } from './icons.js';
import * as offline from './offline.js';

/* ---------------- Hằng số ---------------- */
const AREA = [[106.33, 10.35], [107.05, 11.2]]; // TP.HCM (giống bản đồ trang chính)
const inArea = (lat, lng) => lat >= 10.35 && lat <= 11.2 && lng >= 106.33 && lng <= 107.05;
const RAD = Math.PI / 180;
const TEST = new URLSearchParams(location.search).has('test');
// Bản điện thoại (trang tĩnh trên GitHub Pages, do tools/xuat-ban-dien-thoai.mjs tạo): không có máy chủ,
// dữ liệu nguồn nước nằm trong tệp đã khóa bằng mật khẩu của đơn vị, mở khóa ngay trên điện thoại.
const STATIC = document.documentElement.dataset.static === '1';
const DATA_FILE = 'du-lieu.enc.json';
const KEY_STORE = 'nn_khoa_du_lieu';
const RECENT_STORE = 'nn_gan_day'; // các điểm cháy vừa tìm (chỉ lưu trên máy này)
const THEME_STORE = 'nn_sang_toi'; // auto | sang | toi
const OFF_ROUTE_M = 40; // lệch khỏi tuyến quá 40 m …
const OFF_ROUTE_N = 3; // … trong 3 lần định vị liên tiếp → tính lại đường
const ARRIVE_M = 25;
const HYD_PATH = 'M9 4.5a3 3 0 0 1 6 0V6H9z M7 6h10v2.2H7z M8.2 8.2h7.6v10.6H8.2z M4.6 10.6h3.8v3.8H4.6z M15.6 10.6h3.8v3.8h-3.8z M6.2 18.8h11.6v2.4H6.2z';
const DROP_PATH = 'M12 2.5s-6.8 7.4-6.8 12a6.8 6.8 0 0 0 13.6 0c0-4.6-6.8-12-6.8-12z';

const $ = (s, r = document) => r.querySelector(s);
const wideQ = window.matchMedia('(min-width: 900px), (orientation: landscape) and (max-height: 520px)'); // bảng nằm bên trái
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* hết chỗ hoặc bị chặn: bỏ qua */ } },
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lower1 = (s) => s.charAt(0).toLowerCase() + s.slice(1);
/** Chặng kế tiếp nói gọn: cùng tên đường với chặng trước thì bỏ phần “vào …”. */
const thenText = (nx, st) => lower1(nx.type === 'arrive' ? 'đến nơi' : nx.name && st && nx.name === st.name ? nx.text.replace(/ vào .*$/, '') : nx.text);

/* ---------------- Trạng thái ---------------- */
const S = {
  settings: {}, sources: [], traffic: [],
  graph: null, graphErr: null,
  mode: 'idle', // idle | pick | preview | nav | arrived
  picking: null, // 'fire' | 'origin'
  fire: null, // {lat, lng, label}
  dest: null, // điểm đến: điểm cháy hoặc một trụ nước {lat, lng, label, hyd}
  origin: null, // điểm xuất phát {lat, lng, label, kind: gps|station|pick}
  route: null,
  near: [], // nguồn nước quanh điểm cháy
  radius: 500,
  gps: null, // lần định vị gần nhất
  gpsOk: null, // null: chưa thử, true, false
  watchId: null,
  car: null, anim: null,
  prog: null, // {idx, along, dist}
  offCount: 0, lastReroute: 0,
  follow: true,
  sim: null,
  hydOpen: false,
  sel: null, // trụ đang xem chi tiết
  sheet: 'mid', // min | mid | max
  results: [],
  wake: null,
};
let map, ml, carMarker;

/* ---------------- Tiện ích hiển thị ---------------- */
let toastT;
function toast(msg, ms = 3800) {
  const el = $('#nToast');
  el.textContent = msg;
  el.hidden = false;
  placeCtrl();
  clearTimeout(toastT);
  toastT = setTimeout(() => { el.hidden = true; }, ms);
}
const fmtBig = (m) => (m < 1000 ? `${m < 100 ? Math.max(5, Math.round(m / 5) * 5) : Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`);
const fmtMin = (s) => `${Math.max(1, Math.round(s / 60))} phút`;
const clock = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/* ---------------- Mũi tên chỉ hướng ---------------- */
const ARROWS = {
  straight: '<path d="M12 21V5"/><path d="m6 11 6-6 6 6"/>',
  turn: '<path d="M7 21v-7a4 4 0 0 1 4-4h8"/><path d="m15 6 4 4-4 4"/>',
  slight: '<path d="M9 21v-6.5l7.5-7.5"/><path d="M10.5 7h6v6"/>',
  uturn: '<path d="M16 21V9a5 5 0 0 0-10 0v5"/><path d="m3 11 3 3 3-3"/>',
  roundabout: '<circle cx="12" cy="9" r="4.5"/><path d="M12 13.5V21"/><path d="m15.2 2.8 1.3 3.2-3.3 1"/>',
  arrive: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
};
function arrowSvg(step, color = '#fff') {
  let k = 'straight', mirror = false;
  if (!step) k = 'straight';
  else if (step.type === 'arrive') k = 'arrive';
  else if (step.type === 'turn') { k = 'turn'; mirror = step.side === 'trái'; }
  else if (step.type === 'slight') { k = 'slight'; mirror = step.side === 'trái'; }
  else if (step.type === 'uturn') k = 'uturn';
  else if (step.type === 'roundabout' || step.type === 'exit') k = 'roundabout';
  const body = mirror ? `<g transform="matrix(-1 0 0 1 24 0)">${ARROWS[k]}</g>` : ARROWS[k];
  return `<svg viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/* ---------------- Giữ màn hình sáng khi dẫn đường ---------------- */
async function keepAwake(on) {
  try {
    if (on && !S.wake && navigator.wakeLock) { S.wake = await navigator.wakeLock.request('screen'); S.wake.addEventListener('release', () => { S.wake = null; }); }
    if (!on && S.wake) { await S.wake.release(); S.wake = null; }
  } catch { /* trình duyệt không cho phép: bỏ qua */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (S.mode === 'nav')) keepAwake(true); });

/* ---------------- Hình học trên tuyến ---------------- */
/** Chiếu điểm lên tuyến (đoạn i0…i1). */
function proj(r, lat, lng, i0 = 0, i1 = r.coords.length - 1) {
  const c = r.coords, kx = Math.cos(lat * RAD) * 111320, ky = 110540;
  let best = null;
  for (let i = Math.max(0, i0); i < Math.min(i1, c.length - 1); i++) {
    const ax = (c[i][1] - lng) * kx, ay = (c[i][0] - lat) * ky;
    const bx = (c[i + 1][1] - lng) * kx, by = (c[i + 1][0] - lat) * ky;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 ? clamp(-(ax * dx + ay * dy) / L2, 0, 1) : 0;
    const px = ax + t * dx, py = ay + t * dy, d = Math.hypot(px, py);
    if (!best || d < best.dist) best = { i, t, dist: d, along: r.cum[i] + t * (r.cum[i + 1] - r.cum[i]), lat: lat + py / ky, lng: lng + px / kx };
  }
  return best;
}
/** Vị trí và hướng tại quãng đường a (m) tính từ đầu tuyến. */
function pointAlong(r, a) {
  const c = r.coords, cum = r.cum;
  a = clamp(a, 0, r.length);
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= a) lo = m; else hi = m; }
  const t = cum[hi] === cum[lo] ? 0 : (a - cum[lo]) / (cum[hi] - cum[lo]);
  return {
    i: lo,
    lat: c[lo][0] + t * (c[hi][0] - c[lo][0]),
    lng: c[lo][1] + t * (c[hi][1] - c[lo][1]),
    hd: bearing(c[lo][0], c[lo][1], c[hi][0], c[hi][1]),
  };
}
/** Cắt tuyến từ quãng a tới b → mảng [lng, lat]. */
function sliceAlong(r, a, b) {
  const A = pointAlong(r, a), B = pointAlong(r, b);
  const out = [[A.lng, A.lat]];
  for (let i = A.i + 1; i <= B.i; i++) out.push([r.coords[i][1], r.coords[i][0]]);
  out.push([B.lng, B.lat]);
  return out;
}
function circlePoly(lat, lng, m, n = 64) {
  const kx = Math.cos(lat * RAD) * 111320, ky = 110540, ring = [];
  for (let i = 0; i <= n; i++) { const a = (i / n) * 2 * Math.PI; ring.push([lng + (Math.cos(a) * m) / kx, lat + (Math.sin(a) * m) / ky]); }
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
}
const FC = (features) => ({ type: 'FeatureCollection', features });
const ptF = (lat, lng, p = {}) => ({ type: 'Feature', properties: p, geometry: { type: 'Point', coordinates: [lng, lat] } });
const lineF = (coords, p = {}) => ({ type: 'Feature', properties: p, geometry: { type: 'LineString', coordinates: coords } });

/* ---------------- Hình vẽ trên bản đồ ---------------- */
/** Trụ trên bản đồ: vòng tròn màu + hình trụ nước, hoặc số thứ tự (num) khi nằm trong danh sách gần đám cháy. */
function badge(tt, kind, size, num = 0) {
  const color = TT[tt].mk;
  const px = 3, W = size * px;
  const cv = document.createElement('canvas');
  cv.width = cv.height = W;
  const g = cv.getContext('2d');
  g.scale(px, px);
  const r = size / 2;
  g.shadowColor = 'rgba(0,0,0,.4)'; g.shadowBlur = 5; g.shadowOffsetY = 1;
  g.beginPath();
  if (kind === 'tru') g.arc(r, r, r - 1.4, 0, Math.PI * 2); else g.roundRect(1.4, 1.4, size - 2.8, size - 2.8, 6);
  g.fillStyle = '#fff'; g.fill();
  g.shadowColor = 'transparent';
  g.beginPath();
  if (kind === 'tru') g.arc(r, r, r - 3.4, 0, Math.PI * 2); else g.roundRect(3.4, 3.4, size - 6.8, size - 6.8, 4.5);
  g.fillStyle = color; g.fill();
  g.fillStyle = g.strokeStyle = tt === 'yeu' ? '#1b1300' : '#fff';
  if (num) {
    g.font = `800 ${num > 9 ? size * 0.42 : size * 0.5}px "Be Vietnam Pro", system-ui, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(num), r, r + size * 0.03);
  } else if (tt === 'hong') {
    const a = size * 0.32;
    g.lineWidth = size * 0.11; g.lineCap = 'round';
    g.beginPath(); g.moveTo(a, a); g.lineTo(size - a, size - a); g.moveTo(size - a, a); g.lineTo(a, size - a); g.stroke();
  } else {
    const k = (size - 10) / 24;
    g.translate(5, 5); g.scale(k, k);
    g.fill(new Path2D(kind === 'tru' ? HYD_PATH : DROP_PATH));
  }
  return { img: { width: W, height: W, data: g.getImageData(0, 0, W, W).data }, opt: { pixelRatio: px } };
}
/** Tên hình của một trụ; hình có số thứ tự được tạo khi cần. */
function hydImage(s, num = 0) {
  const tt = TT[s.tinh_trang] ? s.tinh_trang : 'chua_kt', kind = s.loai === 'tru' ? 'tru' : 'khac';
  const id = `h-${kind}-${tt}-${num}`;
  if (map && !map.hasImage(id)) { const b = badge(tt, kind, num ? 32 : 28, num); map.addImage(id, b.img, b.opt); }
  return id;
}
function loadSvgImage(src, size) {
  return new Promise((ok) => {
    const im = new Image();
    im.onload = () => {
      const px = 2, W = size * px, cv = document.createElement('canvas');
      cv.width = cv.height = W;
      const g = cv.getContext('2d');
      g.drawImage(im, 0, 0, W, W);
      ok({ img: { width: W, height: W, data: g.getImageData(0, 0, W, W).data }, opt: { pixelRatio: px } });
    };
    im.onerror = () => ok(null);
    im.src = src;
  });
}

async function addLayers() {
  const fireImg = await loadSvgImage('img/fire.svg', 46);
  if (fireImg) map.addImage('fire', fireImg.img, fireImg.opt);

  const empty = FC([]);
  for (const id of ['fireArea', 'route', 'routeDone', 'against', 'walk', 'stop', 'traffic', 'hyd', 'fire', 'origin', 'dest', 'sel']) map.addSource(id, { type: 'geojson', data: empty });

  map.addLayer({ id: 'fire-area', type: 'fill', source: 'fireArea', paint: { 'fill-color': '#d93025', 'fill-opacity': 0.07 } });
  map.addLayer({ id: 'fire-area-line', type: 'line', source: 'fireArea', paint: { 'line-color': '#d93025', 'line-width': 1.5, 'line-dasharray': [3, 2], 'line-opacity': 0.6 } });
  const W = (a, b) => ['interpolate', ['exponential', 1.5], ['zoom'], 12, a, 18, b];
  map.addLayer({ id: 'route-done', type: 'line', source: 'routeDone', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#9aa5b1', 'line-width': W(4, 12) } });
  map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0d4ea6', 'line-width': W(6, 17) } });
  map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#1a73e8', 'line-width': W(4, 12) } });
  map.addLayer({ id: 'route-against', type: 'line', source: 'against', layout: { 'line-cap': 'butt' }, paint: { 'line-color': '#d93025', 'line-width': W(3, 9), 'line-dasharray': [1.2, 0.8] } });
  // Từ chỗ dừng xe tới đám cháy (hẻm xe không vào được): chấm tròn = đi bộ, kéo vòi
  map.addLayer({ id: 'walk-casing', type: 'line', source: 'walk', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 11, 'line-dasharray': [0.01, 1.4] } });
  map.addLayer({ id: 'walk', type: 'line', source: 'walk', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#111827', 'line-width': 7, 'line-dasharray': [0.01, 2.2] } });
  map.addLayer({ id: 'stop', type: 'circle', source: 'stop', paint: { 'circle-radius': 8, 'circle-color': '#fff', 'circle-stroke-color': '#1a73e8', 'circle-stroke-width': 5 } });
  map.addLayer({ id: 'traffic-line', type: 'line', source: 'traffic', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': ['get', 'color'], 'line-width': W(2, 6), 'line-dasharray': [2, 1.2] } });
  map.addLayer({ id: 'traffic-pt', type: 'circle', source: 'traffic', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': ['get', 'color'], 'circle-radius': W(4, 9), 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'dest-ring', type: 'circle', source: 'dest', paint: { 'circle-radius': 20, 'circle-color': 'rgba(26,115,232,.15)', 'circle-stroke-color': '#1a73e8', 'circle-stroke-width': 3 } });
  map.addLayer({ id: 'sel-ring', type: 'circle', source: 'sel', paint: { 'circle-radius': 23, 'circle-color': 'rgba(17,24,39,.12)', 'circle-stroke-color': '#111827', 'circle-stroke-width': 3 } });
  map.addLayer({
    id: 'hyd', type: 'symbol', source: 'hyd',
    layout: {
      'icon-image': ['get', 'img'],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['get', 'near'], 0.7, 0.42], 14.5, ['case', ['get', 'near'], 1, 0.68], 18, ['case', ['get', 'near'], 1.2, 1.05]],
      'icon-allow-overlap': true, 'icon-ignore-placement': true,
      'symbol-sort-key': ['get', 'sort'],
    },
    paint: { 'icon-opacity': ['case', ['get', 'dim'], 0.6, 1] },
  });
  // Địa chỉ trụ: trụ quanh đám cháy luôn ưu tiên hiện, các trụ khác hiện khi phóng to
  const lab = (id, near, size, minzoom) => ({
    id, type: 'symbol', source: 'hyd', minzoom, filter: ['all', ['==', ['get', 'near'], near], ['!=', ['get', 'lab'], '']],
    layout: {
      'text-field': ['get', 'lab'], 'text-font': ['Noto Sans Medium'], 'text-size': size, 'text-max-width': 9, 'text-line-height': 1.15,
      'text-variable-anchor': ['top', 'bottom', 'left', 'right'], 'text-radial-offset': near ? 1.35 : 1.2, 'text-justify': 'auto',
      'symbol-sort-key': ['-', 1000, ['get', 'sort']],
    },
    paint: { 'text-halo-width': 2 },
  });
  map.addLayer(lab('hyd-lab', false, 12, 15.6));
  map.addLayer(lab('hyd-near', true, 13.5, 13));
  map.addLayer({ id: 'origin', type: 'circle', source: 'origin', paint: { 'circle-radius': 7, 'circle-color': '#fff', 'circle-stroke-color': '#16202e', 'circle-stroke-width': 4 } });
  map.addLayer({
    id: 'fire', type: 'symbol', source: 'fire',
    layout: { 'icon-image': 'fire', 'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 16, 1], 'icon-allow-overlap': true, 'icon-ignore-placement': true },
  });

  // Chạm gần trụ (trong khoảng 14 px) cũng tính: ngón tay to hơn con trỏ chuột
  map.on('click', (e) => {
    if (S.mode === 'pick') return;
    const { x, y } = e.point;
    const hit = map.queryRenderedFeatures([[x - 14, y - 14], [x + 14, y + 14]], { layers: ['hyd', 'hyd-lab', 'hyd-near'] });
    if (hit.length) {
      const d = (f) => { const p = map.project(f.geometry.coordinates); return Math.hypot(p.x - x, p.y - y); };
      hit.sort((a, b) => d(a) - d(b));
      selectHyd(hit[0].properties.id);
      return;
    }
    const tr = map.queryRenderedFeatures([[x - 8, y - 8], [x + 8, y + 8]], { layers: ['traffic-pt', 'traffic-line'] });
    if (tr.length) { openTrafficPopup(tr[0].properties.id, e.lngLat); return; }
    if (S.sel) closeSel();
    else if (S.showRecent) { S.showRecent = false; renderResults(); const q = $('#q'); if (q) q.blur(); }
  });
  for (const l of ['hyd', 'traffic-pt', 'traffic-line']) {
    map.on('mouseenter', l, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', l, () => { map.getCanvas().style.cursor = ''; });
  }
}
const setData = (id, data) => { const s = map && map.getSource(id); if (s) s.setData(data); };

/* ---------------- Dữ liệu trên bản đồ ---------------- */
function drawHydrants() {
  const nearIds = new Map(S.near.map((x, i) => [x.s.id, { x, i }]));
  const feats = S.sources.map((s) => {
    const n = nearIds.get(s.id);
    const ok = usable(s);
    const num = n && ok && n.i < 12 ? n.i + 1 : 0;
    const name = addr(s);
    return ptF(s.lat, s.lng, {
      id: s.id,
      img: hydImage(s, num),
      near: !!n && (num > 0 || !ok),
      dim: !!S.fire && !n,
      sort: n ? (ok ? 500 - n.i : 300) : ok ? 100 : 50,
      lab: !name ? '' : n ? `${name}\n${ok ? fmtDist(n.x.d) : 'HỎNG'}` : S.mode === 'nav' ? '' : name,
    });
  });
  setData('hyd', FC(feats));
  setData('sel', FC(S.sel ? [ptF(S.sel.lat, S.sel.lng)] : []));
}
function drawTraffic() {
  const feats = [];
  for (const t of S.traffic) {
    const ty = TRAFFIC[t.loai] || TRAFFIC.khac;
    const p = { id: t.id, color: ty.color };
    if (t.kind === 'line' && t.coords.length > 1) feats.push(lineF(t.coords.map((c) => [c[1], c[0]]), p));
    else if (t.coords[0]) feats.push(ptF(t.coords[0][0], t.coords[0][1], p));
  }
  setData('traffic', FC(feats));
}
function drawFire() {
  const f = S.fire;
  setData('fire', FC(f ? [ptF(f.lat, f.lng)] : []));
  setData('fireArea', FC(f ? [circlePoly(f.lat, f.lng, S.radius)] : []));
  setData('dest', FC(S.dest && S.dest.hyd ? [ptF(S.dest.lat, S.dest.lng)] : []));
}
function drawOrigin() {
  const o = S.origin;
  setData('origin', FC(o && S.mode === 'preview' && o.kind !== 'gps' ? [ptF(o.lat, o.lng)] : []));
}
function drawRoute() {
  const r = S.route;
  if (!r) { for (const id of ['route', 'routeDone', 'against', 'walk', 'stop']) setData(id, FC([])); return; }
  const a = S.prog && S.mode !== 'preview' ? S.prog.along : 0;
  setData('route', FC([lineF(sliceAlong(r, a, r.length))]));
  setData('routeDone', FC(a > 1 ? [lineF(sliceAlong(r, 0, a))] : []));
  setData('against', FC(r.against.filter((x) => x.end > a).map((x) => lineF(sliceAlong(r, Math.max(a, x.start), x.end)))));
  setData('walk', FC(r.walk ? [lineF(r.walk.coords.map((c) => [c[1], c[0]]))] : []));
  setData('stop', FC(r.walk ? [ptF(r.end[0], r.end[1])] : []));
}

/* ---------------- Nguồn nước quanh điểm cháy ---------------- */
function computeNear() {
  const f = S.fire;
  if (!f) { S.near = []; return; }
  let list = S.sources.map((s) => ({ s, d: haversine(f.lat, f.lng, s.lat, s.lng), ok: usable(s) }));
  const inR = list.filter((x) => x.d <= S.radius);
  // Không có trụ nào trong bán kính → vẫn đưa 3 nguồn dùng được gần nhất
  S.nearOutside = !inR.some((x) => x.ok);
  list = S.nearOutside ? [...inR, ...list.filter((x) => x.ok && x.d > S.radius).sort((a, b) => a.d - b.d).slice(0, 3)] : inR;
  list.sort((a, b) => (b.ok - a.ok) || a.d - b.d);
  S.near = list;
  markOnRoute();
}
/** Nguồn nước nằm sát tuyến đường (≤ 35 m) → xe đi ngang qua, ghi vị trí trên tuyến. */
function markOnRoute() {
  const r = S.route;
  for (const x of S.near) {
    x.at = null;
    if (!r) continue;
    const p = proj(r, x.s.lat, x.s.lng);
    if (p && p.dist <= 35) x.at = p.along;
  }
}

/* ---------------- Lưu ý giao thông trên tuyến ---------------- */
const expired = (t) => t.hieu_luc_den && t.hieu_luc_den < new Date().toISOString().slice(0, 10);
function trafficOnRoute() {
  const r = S.route;
  S.routeTraffic = [];
  if (!r) return;
  for (const t of S.traffic) {
    if (expired(t)) continue;
    let best = null;
    for (const c of t.coords) { const p = proj(r, c[0], c[1]); if (p && (!best || p.dist < best.dist)) best = p; }
    if (best && best.dist <= 30) S.routeTraffic.push({ t, at: best.along });
  }
  S.routeTraffic.sort((a, b) => a.at - b.at);
}
/** Hẻm đơn vị đã vẽ là “xe chữa cháy không vào được” → cấm hẳn khi tính đường.
 *  Chỉ cấm đoạn bị nét vẽ phủ quá nửa và không bao giờ cấm đường lớn (nét vẽ thường lấn ra mặt đường ở đầu hẻm). */
function applyBlocked() {
  const G = S.graph;
  if (!G) return;
  const STEP = 5, hits = new Map();
  for (const t of S.traffic) {
    if (t.loai !== 'hem_nho' || t.kind !== 'line' || expired(t)) continue;
    const cum = [0];
    for (let i = 1; i < t.coords.length; i++) cum.push(cum[i - 1] + haversine(...t.coords[i - 1], ...t.coords[i]));
    const total = cum[cum.length - 1], skip = total > 25 ? 8 : 0;
    for (let i = 1; i < t.coords.length; i++) {
      const [a, b] = [t.coords[i - 1], t.coords[i]], L = cum[i] - cum[i - 1];
      for (let d = 0; d < L; d += STEP) {
        const at = cum[i - 1] + d;
        if (at < skip || at > total - skip) continue;
        const sn = G.snap(a[0] + ((b[0] - a[0]) * d) / L, a[1] + ((b[1] - a[1]) * d) / L, 12);
        if (sn) hits.set(sn.edge, (hits.get(sn.edge) || 0) + 1);
      }
    }
  }
  const blocked = new Set();
  for (const [e, n] of hits) if ((G.flags(e) & 7) > 3 && n * STEP >= G.len(e) * 0.5) blocked.add(e);
  G.setBlocked(blocked.size ? blocked : null);
}

/* ---------------- Tính đường ---------------- */
const inGraph = (lat, lng) => { const b = S.graph.meta.bbox; return lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east; };
function calcRoute(from, to) {
  if (!S.graph) return { err: S.graphErr ? 'Không tải được dữ liệu đường đi: ' + S.graphErr : 'Đang tải dữ liệu đường đi, thử lại sau giây lát…' };
  if (!inGraph(from.lat, from.lng)) return { err: 'Điểm xuất phát nằm ngoài vùng có dữ liệu dẫn đường (trung tâm quanh Khu vực 3).' };
  if (!inGraph(to.lat, to.lng)) return { err: 'Điểm đến nằm ngoài vùng có dữ liệu dẫn đường (trung tâm quanh Khu vực 3).' };
  const r = S.graph.route(from, to);
  if (!r) return { err: 'Không tìm được đường đi giữa hai điểm này.' };
  return { r };
}
function setRoute(r) {
  S.route = r;
  S.prog = { idx: 0, along: 0, dist: 0 };
  S.offCount = 0;
  markOnRoute();
  trafficOnRoute();
  drawRoute();
  drawHydrants();
}

/* ---------------- Chọn điểm cháy / điểm đến ---------------- */
function setFire(f, { fit = true } = {}) {
  if (!inArea(f.lat, f.lng)) { toast('Vị trí này nằm ngoài phạm vi bản đồ (TP.HCM). Kiểm tra lại tọa độ.'); return; }
  S.fire = { lat: f.lat, lng: f.lng, label: f.label || `${f.lat.toFixed(5)}, ${f.lng.toFixed(5)}` };
  S.dest = { ...S.fire, hyd: null };
  S.results = []; S.showRecent = false; S.sel = null; S.sheet = 'mid';
  addRecent(S.fire);
  history.replaceState(null, '', `#fire=${f.lat.toFixed(6)},${f.lng.toFixed(6)}&label=${encodeURIComponent(S.fire.label)}`);
  computeNear();
  drawFire();
  drawHydrants();
  preview({ fit });
}
function setDestHydrant(id) {
  const s = S.sources.find((x) => x.id === Number(id));
  if (!s) return;
  S.dest = { lat: s.lat, lng: s.lng, label: `Trụ ${nameOf(s)}`, hyd: s };
  S.sel = null; S.sheet = 'mid';
  if (popup) popup.remove();
  if (S.mode === 'nav' || S.mode === 'arrived') { drawFire(); rerouteFromCar(`Dẫn tới trụ ${nameOf(s)}`); return; }
  drawFire();
  preview({ fit: true });
}

/* ---------------- Điểm cháy vừa tìm (lưu trên máy này) ---------------- */
const recents = () => store.get(RECENT_STORE, []).filter((x) => x && Number.isFinite(x.lat) && Number.isFinite(x.lng));
function addRecent(f) {
  const list = recents().filter((x) => haversine(x.lat, x.lng, f.lat, f.lng) > 30);
  list.unshift({ lat: f.lat, lng: f.lng, label: f.label, t: Date.now() });
  store.set(RECENT_STORE, list.slice(0, 6));
}
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'vừa xong' : m < 60 ? `${m} phút trước` : m < 1440 ? `${Math.round(m / 60)} giờ trước` : `${Math.round(m / 1440)} ngày trước`; };

function chooseOrigin() {
  const g = S.gps;
  if (g && Date.now() - g.t < 60000 && inArea(g.lat, g.lng)) return { lat: g.lat, lng: g.lng, label: 'Vị trí của bạn', kind: 'gps' };
  const st = S.settings.vi_tri_don_vi;
  if (Array.isArray(st)) return { lat: st[0], lng: st[1], label: S.settings.ten_don_vi_tren_ban_do || 'Đơn vị', kind: 'station' };
  return null;
}

/* ---------------- Các chế độ ---------------- */
function setMode(m) {
  S.mode = m;
  document.body.dataset.mode = m;
  if (popup && m !== 'idle' && m !== 'preview') popup.remove();
  renderTop();
  renderSheet();
  renderCtrl();
  placeCtrl();
  drawOrigin();
  // Đang chạy xe: ẩn quán xá, cửa hàng cho bản đồ gọn
  if (map && map.getLayer('pois')) map.setLayoutProperty('pois', 'visibility', m === 'nav' ? 'none' : 'visible');
  if (S.labMode !== (m === 'nav')) { S.labMode = m === 'nav'; drawHydrants(); } // đang chạy xe chỉ ghi địa chỉ trụ quanh đám cháy
}

function preview({ fit = true, keepOrigin = false } = {}) {
  stopSim();
  if (!keepOrigin || !S.origin) S.origin = chooseOrigin();
  S.route = null;
  S.routeErr = null;
  if (S.origin) {
    const res = calcRoute(S.origin, S.dest);
    if (res.err) S.routeErr = res.err; else setRoute(res.r);
  }
  if (!S.route) drawRoute();
  setMode('preview');
  if (fit) fitView();
}

function fitView() {
  const pts = [];
  if (S.route) for (const c of S.route.coords) pts.push(c);
  if (S.route && S.route.walk) for (const c of S.route.walk.coords) pts.push(c);
  if (S.dest) pts.push([S.dest.lat, S.dest.lng]);
  if (S.fire) pts.push([S.fire.lat, S.fire.lng]);
  if (S.origin && !S.route) pts.push([S.origin.lat, S.origin.lng]);
  for (const x of S.near.slice(0, 5)) pts.push([x.s.lat, x.s.lng]);
  if (!pts.length) return;
  map.setPadding({ top: 0, right: 0, bottom: 0, left: 0 }); // bỏ khoảng đệm của chế độ bám theo xe
  let s = 90, n = -90, w = 180, e = -180;
  for (const [la, ln] of pts) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, ln); e = Math.max(e, ln); }
  const pad = viewPadding(true);
  if (n - s < 0.001 && e - w < 0.001) { map.easeTo({ center: [(w + e) / 2, (s + n) / 2], zoom: 16.5, bearing: 0, pitch: 0, padding: pad, duration: 600 }); return; }
  map.fitBounds([[w, s], [e, n]], { padding: pad, maxZoom: 17, bearing: 0, pitch: 0, duration: 600 });
}
function fitArrival() {
  const d = S.dest;
  const pts = [[d.lat, d.lng], ...(S.car ? [[S.car.lat, S.car.lng]] : []), ...(S.route && S.route.walk ? S.route.walk.coords : []), ...S.near.filter((x) => x.ok).slice(0, 4).map((x) => [x.s.lat, x.s.lng])];
  let s = 90, n = -90, w = 180, e = -180;
  for (const [la, ln] of pts) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, ln); e = Math.max(e, ln); }
  map.setPadding({ top: 0, right: 0, bottom: 0, left: 0 });
  map.fitBounds([[w, s], [e, n]], { padding: viewPadding(true), maxZoom: 18, bearing: 0, pitch: 0, duration: 800 });
}
function viewPadding(extra) {
  const H = window.innerHeight, Wd = window.innerWidth;
  const top = $('#nTop').getBoundingClientRect();
  const sh = $('#nSheet').getBoundingClientRect();
  const wide = wideQ.matches;
  const pad = {
    top: Math.min(H * 0.4, top.bottom + (extra ? 30 : 10)),
    bottom: wide ? 40 : Math.min(H * 0.5, (sh.height || 0) + (extra ? 30 : 10)),
    left: wide ? Math.min(Wd * 0.5, sh.right + 40) : 40,
    right: 70,
  };
  return pad;
}

/* ---------------- Khối trên cùng ---------------- */
function renderTop() {
  const el = $('#nTop');
  if (S.mode === 'idle') {
    el.innerHTML = `
      <form class="n-card n-search" id="searchForm" autocomplete="off">
        <span class="ic">${icon('flame', 22)}</span>
        <input id="q" type="search" placeholder="Cháy ở đâu? Số nhà, tên đường…" aria-label="Địa chỉ đám cháy" enterkeyhint="search">
        <button class="n-btn fire" type="submit" aria-label="Tìm">${icon('search', 20)}</button>
      </form>
      <div id="nRes"></div>
      <div class="n-chips">
        <button class="n-chip" data-act="pick-fire">${icon('pointer', 18)} Chọn điểm cháy trên bản đồ</button>
        ${S.locked ? `<button class="n-chip on" data-act="unlock">${icon('key', 18)} Mở khóa trụ</button>` : ''}
      </div>`;
    const q = $('#q');
    if (S.lastQ) q.value = S.lastQ;
    q.addEventListener('focus', () => { S.showRecent = true; renderResults(); });
    q.addEventListener('input', () => { S.showRecent = true; S.lastQ = q.value; S.results = []; S.searchMsg = ''; S.suggest = suggestHyd(q.value); renderResults(); });
    $('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); q.blur(); doSearch(q.value); });
    renderResults();
    return;
  }
  if (S.mode === 'pick') {
    el.innerHTML = `<div class="n-card n-pick"><span class="ic">${icon('pointer', 22)}</span>
      <div class="grow">${S.picking === 'origin' ? 'Chạm vào bản đồ để chọn chỗ xe xuất phát' : 'Chạm vào bản đồ để chọn điểm cháy'}</div>
      <button class="n-btn" data-act="cancel-pick">Hủy</button></div>`;
    return;
  }
  if (S.mode === 'preview') {
    const o = S.origin, toHyd = S.dest && S.dest.hyd;
    el.innerHTML = `<div class="n-card n-trip">
        <span class="ic ${toHyd ? 'hyd' : ''}">${icon(toHyd ? 'droplet' : 'flame', 22)}</span>
        <div class="grow"><div class="n-title">${esc(S.dest ? S.dest.label : '')}</div>
          <button class="n-from" data-act="pick-origin">Từ: <b>${o ? esc(o.label) : 'chưa có điểm xuất phát'}</b> · Đổi</button></div>
        <button class="n-x" data-act="clear" aria-label="Đóng">${icon('x', 20)}</button>
      </div>
      <div class="n-chips">
        ${toHyd && S.fire ? `<button class="n-chip" data-act="fire-go">${icon('flame', 18)} Dẫn tới điểm cháy</button>` : ''}
        ${!toHyd ? `<button class="n-chip" data-act="pick-fire">${icon('pointer', 18)} Chỉnh lại điểm cháy</button>` : ''}
      </div>`;
    return;
  }
  if (S.mode === 'nav' || S.mode === 'arrived') {
    el.innerHTML = `<div id="man"></div><div id="manNext"></div><div id="warns" style="display:flex;flex-direction:column;gap:6px"></div><div id="simPill" style="display:flex;justify-content:center"></div>`;
    updateBanner();
    renderSimPill();
  }
}

/** Bảng xổ xuống dưới ô tìm: đang tìm, kết quả, gợi ý trụ theo chữ đang gõ, các điểm vừa tìm. */
function renderResults() {
  const el = $('#nRes');
  if (!el) return;
  const row = (attr, ic, title, note) => `<button type="button" class="n-res" ${attr}><span class="ic">${icon(ic, 20)}</span><span><b>${esc(title)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span></button>`;
  let html = '';
  if (S.searching) html += '<div class="n-note"><span class="n-spin sm"></span> Đang tìm…</div>';
  if (S.searchMsg) html += `<div class="n-note">${esc(S.searchMsg)}</div>`;
  html += S.results.map((r, i) => row(`data-act="res" data-i="${i}"`, r.hyd ? 'droplet' : 'flame', r.label, r.note)).join('');
  if (!html && S.showRecent) {
    const sug = S.lastQ ? S.suggest || [] : [];
    html = sug.map((s) => row(`data-act="sel-fly" data-id="${s.id}"`, 'droplet', nameOf(s), `Trụ nước · ${TT[s.tinh_trang].label}`)).join('');
    if (!S.lastQ) {
      const list = recents();
      if (list.length) html = `<div class="n-res-h"><span>Điểm cháy vừa tìm</span><button type="button" data-act="recent-clear">Xóa</button></div>${list.map((x, i) => row(`data-act="recent" data-i="${i}"`, 'clock', x.label, ago(x.t))).join('')}`;
    }
  }
  el.innerHTML = html ? `<div class="n-card n-results">${html}</div>` : '';
}
/** Trụ có địa chỉ khớp chữ đang gõ (tìm ngay trên máy). */
function suggestHyd(q) {
  const k = normalize(q).split(' ').filter(Boolean);
  if (!k.length || k.join('').length < 2) return [];
  return S.sources.filter((s) => { const a = ` ${normalize(addr(s))}`; return k.every((w) => a.includes(/^\d/.test(w) ? ' ' + w : w)); }).slice(0, 4);
}

function updateBanner() {
  const man = $('#man');
  if (!man) return;
  const r = S.route, p = S.prog;
  if (S.mode === 'arrived') {
    const w = r && r.walk;
    man.innerHTML = `<div class="n-man n-arrived"><div class="arrow">${w ? icon('walk', 44) : arrowSvg({ type: 'arrive' })}</div><div class="grow"><div class="dist">${w ? 'Dừng xe ở đây' : 'Đã đến nơi'}</div><div class="txt">${w ? esc(walkText(w)) : esc(S.dest.label)}</div></div></div>`;
    $('#manNext').innerHTML = '';
    $('#warns').innerHTML = '';
    return;
  }
  if (!r) { man.innerHTML = `<div class="n-man"><div class="arrow">${arrowSvg(null)}</div><div class="txt">${esc(S.navMsg || 'Đang tính đường…')}</div></div>`; return; }
  if (!S.sim && !S.gps) {
    man.innerHTML = `<div class="n-man"><div class="arrow"><div class="n-spin" style="border-color:rgba(255,255,255,.35);border-top-color:#fff"></div></div><div class="txt">Đang chờ tín hiệu GPS…</div></div>`;
    return;
  }
  const a = p ? p.along : 0;
  const steps = r.steps;
  let k = steps.findIndex((s) => s.at > a + 3);
  if (k < 0) k = steps.length - 1;
  const st = steps[k];
  const d = st.at - a;
  const txt = st.type === 'arrive' ? (r.walk ? `Dừng xe, ${lower1(walkText(r.walk))}` : S.dest.hyd ? S.dest.label : 'Đến điểm cháy') : st.text;
  man.innerHTML = `<div class="n-man"><div class="arrow">${arrowSvg(st)}</div><div class="grow"><div class="dist">${fmtBig(d)}</div><div class="txt">${esc(txt)}</div></div></div>`;
  const nx = steps[k + 1];
  $('#manNext').innerHTML = nx && nx.at - st.at < 150 && st.type !== 'arrive'
    ? `<div class="n-next">Sau đó ${arrowSvg(nx)} ${esc(thenText(nx, st))}</div>` : '';
  // Cảnh báo phía trước
  const warns = [];
  if (r.startGap > 30 && a < 5 && !S.sim) warns.push(`<div class="n-warn">${icon('nav', 18)} Cho xe ra ${esc(startRoad(r))} (cách ${fmtBig(r.startGap)})</div>`);
  const ag = r.against.find((x) => x.end > a && x.start - a < 200);
  if (ag) warns.push(`<div class="n-warn red">${icon('alert', 18)} ${a >= ag.start ? 'Đang đi ngược chiều' : `Còn ${fmtBig(ag.start - a)}: đoạn đi ngược chiều`}${ag.name ? ` – ${esc(ag.name)}` : ''}. Quan sát kỹ.</div>`);
  for (const x of S.routeTraffic || []) {
    if (x.at < a - 15 || x.at - a > 250) continue;
    const ty = TRAFFIC[x.t.loai] || TRAFFIC.khac;
    warns.push(`<div class="n-warn">${icon('alert', 18)} ${x.at > a ? `Còn ${fmtBig(x.at - a)}: ` : ''}${esc(ty.short)}${x.t.ten ? ` – ${esc(x.t.ten)}` : ''}${x.t.rong_m ? ` (rộng ${esc(x.t.rong_m)} m)` : ''}</div>`);
    if (warns.length >= 3) break;
  }
  $('#warns').innerHTML = warns.join('');
}

function renderSimPill() {
  const el = $('#simPill');
  if (!el) return;
  el.innerHTML = S.sim ? `<div class="n-sim">Chạy thử
    <button data-act="sim-speed" data-v="1" class="${S.sim.mult === 1 ? 'on' : ''}">×1</button>
    <button data-act="sim-speed" data-v="3" class="${S.sim.mult === 3 ? 'on' : ''}">×3</button>
    <button data-act="sim-pause">${S.sim.paused ? 'Chạy' : 'Dừng'}</button></div>` : '';
}

/** Tên đường lớn nơi tuyến bắt đầu. */
const startRoad = (r) => (r.segs.find((s) => s.name) || { name: 'đường lớn gần nhất' }).name;
/** Câu nói về đoạn xe không vào được: đi bộ, kéo vòi từ chỗ dừng xe. */
const walkText = (w) => `Kéo vòi khoảng ${fmtBig(w.dist)}${w.name ? ` qua ${w.name}` : ''}${S.dest && S.dest.hyd ? ' tới trụ' : ' tới điểm cháy'}`;

/* ---------------- Bảng dưới ---------------- */
const pill = (s) => { const t = TT[s.tinh_trang] || TT.chua_kt; return `<span class="n-pill ${esc(s.tinh_trang)}">${t.icon} ${esc(t.label)}</span>`; };
const dot = (s, txt) => `<span class="dot ${esc(s.tinh_trang)}">${txt}</span>`;
/** Danh sách trụ: chạm vào dòng để xem ảnh, chi tiết; nút mũi tên để dẫn tới trụ. */
function hydRows(list, { nav = false, unit = 'tới đám cháy' } = {}) {
  const a = S.prog && nav ? S.prog.along : 0;
  return list.map((x, i) => {
    const s = x.s;
    const onRoute = x.at != null && x.at > a - 10;
    const dTxt = nav && onRoute ? `${fmtDist(Math.max(0, x.at - a))}<small>trên đường đi</small>` : `${fmtDist(x.d)}<small>${unit}</small>`;
    return `<div class="n-hyd${x.ok ? '' : ' bad'}" role="button" tabindex="0" data-act="sel" data-id="${s.id}">
      ${dot(s, x.ok ? (S.fire ? i + 1 : icon('droplet', 16)) : '✕')}
      <div class="info"><b>${esc(nameOf(s))}</b>
        <div>${s.tinh_trang === 'tot' ? '' : pill(s)}${onRoute && !nav ? '<span class="on-route">trên đường đi</span>' : ''}${s.phuong ? `<span>P. ${esc(s.phuong)}</span>` : ''}${(s.anh || []).length ? icon('camera', 14) : ''}</div></div>
      <div class="d">${dTxt}</div>
      ${x.ok ? `<button class="n-go" data-act="hyd-go" data-id="${s.id}" aria-label="Dẫn tới trụ ${esc(nameOf(s))}">${icon('nav', 18)}</button>` : ''}
    </div>`;
  }).join('');
}
/** Các trụ gần vị trí điện thoại nhất (màn hình chờ). */
function nearMe() {
  const g = S.gps;
  if (!g || !inArea(g.lat, g.lng)) return [];
  return S.sources.map((s) => ({ s, d: haversine(g.lat, g.lng, s.lat, s.lng), ok: usable(s) })).sort((a, b) => a.d - b.d).slice(0, 10);
}
function nearHeader() {
  const ok = S.near.filter((x) => x.ok).length;
  return S.nearOutside
    ? `Không có nguồn nước dùng được trong ${S.radius} m – nguồn gần nhất`
    : `Nguồn nước trong ${S.radius} m: ${ok} dùng được${S.near.length - ok ? `, ${S.near.length - ok} hỏng` : ''}`;
}

const GRAB = '<div class="n-grab" data-grab role="button" aria-label="Kéo lên xuống để mở rộng, thu gọn"><i></i></div>';
function setSheet(v) {
  S.sheet = v;
  document.body.dataset.sheet = v;
}
function renderSheet() {
  const el = $('#nSheet');
  setSheet(S.sheet);
  el.classList.toggle('detail', !!S.sel);
  if (S.sel && S.mode !== 'pick') { renderDetail(el, S.sel); return; }
  if (S.mode === 'idle') {
    const list = nearMe();
    const when = S.dataDate ? ` · cập nhật ${esc(S.dataDate)}` : '';
    const gpsAsk = S.gpsAsked && !S.gps;
    el.innerHTML = `${GRAB}<div class="n-head" data-grab>
        <div class="n-title">${list.length ? 'Trụ nước gần bạn' : 'Dẫn đường xe chữa cháy'}</div>
        <div class="n-sub">${S.locked ? 'Nhập mật khẩu của đơn vị để hiện trụ nước.' : S.sources.length ? `${S.sources.length} nguồn nước${when}` : 'Chưa có dữ liệu nguồn nước.'}</div></div>
      ${S.loadMsg ? `<div class="n-err">${icon('alert', 18)} ${esc(S.loadMsg)}</div>` : ''}
      <div class="n-more">
      ${S.locked ? `<div class="n-row"><button class="n-btn primary lg" data-act="unlock">${icon('key', 20)} Mở khóa trụ nước</button></div>` : ''}
      ${!S.locked && !list.length ? `<div class="n-row"><button class="n-btn primary lg" data-act="my-loc" ${gpsAsk ? 'disabled' : ''}>${gpsAsk ? '<span class="n-spin sm"></span> Đang lấy vị trí…' : `${icon('locate', 20)} Xem trụ gần tôi`}</button></div>` : ''}
      ${list.length ? hydRows(list, { unit: 'cách bạn' }) : ''}
      ${STATIC && S.offState === 'chua' && !S.locked ? `<button class="n-tip" data-act="menu">${icon('download', 20)}<span><b>Dùng được cả khi mất sóng</b><small>Lưu bản đồ vào điện thoại, chỉ tải một lần</small></span>${icon('right', 18)}</button>` : ''}
      </div>`;
    S.nearMeAt = S.gps ? { lat: S.gps.lat, lng: S.gps.lng } : null;
    return;
  }
  if (S.mode === 'pick') { el.innerHTML = ''; return; }
  if (S.mode === 'preview') {
    const r = S.route;
    const gm = gmapsDir(S.dest.lat.toFixed(6), S.dest.lng.toFixed(6));
    let head;
    if (r) {
      const notes = [];
      if (r.startGap > 30) notes.push(`<div class="n-warn walk">${icon('nav', 20)}<span>Chỗ xuất phát cách đường lớn ${fmtBig(r.startGap)}. Tuyến tính từ <b>${esc(startRoad(r))}</b>.</span></div>`);
      if (r.walk) notes.push(`<div class="n-warn walk">${icon('walk', 22)}<span>Xe không vào được tới nơi. Dừng ở chấm xanh, <b>${esc(lower1(walkText(r.walk)))}</b>.</span></div>`);
      if (r.against.length) notes.push(`<div class="n-warn red">${icon('alert', 20)}<span>Có ${fmtDist(r.against.reduce((s, x) => s + x.end - x.start, 0))} đi ngược chiều${r.against[0].name ? ` (${esc(r.against[0].name)})` : ''} vì gần hơn nhiều.</span></div>`);
      head = `<div class="n-head" data-grab><div class="n-eta"><div class="grow"><div class="t">${fmtMin(r.time)} <span>(${fmtDist(r.length)})</span></div>
          <div class="s">Đường ngắn nhất cho xe chữa cháy, không vào hẻm</div></div></div></div>
        <div class="n-row"><button class="n-btn go lg" data-act="start">${icon('nav', 22)} Bắt đầu dẫn đường</button></div>
        <div class="n-more">${notes.join('')}
        <div class="n-row three">
          ${S.fire ? `<button class="n-btn" data-act="share">${icon('share', 18)} Gửi vị trí</button>` : ''}
          <button class="n-btn" data-act="sim">${icon('route', 18)} Chạy thử</button>
        </div>`;
    } else {
      const noGps = !S.origin;
      const msg = S.routeErr || (noGps ? 'Bật định vị để biết xe đang ở đâu, hoặc chọn chỗ xuất phát trên bản đồ.' : '');
      head = `<div class="n-head" data-grab><div class="n-title">${noGps ? 'Xe đang ở đâu?' : 'Chưa tính được đường đi'}</div><div class="n-sub">${esc(msg)}</div></div>
        <div class="n-row">${noGps ? `<button class="n-btn primary lg" data-act="my-loc">${icon('locate', 20)} Dùng vị trí của tôi</button>` : ''}</div>
        <div class="n-more"><div class="n-row three">
          <button class="n-btn" data-act="pick-origin">${icon('pointer', 18)} Chọn chỗ xuất phát</button>
          ${S.fire ? `<button class="n-btn" data-act="share">${icon('share', 18)} Gửi vị trí</button>` : ''}
          <a class="n-btn" href="${gm}" target="_blank" rel="noopener">${icon('external', 18)} Google Maps</a></div>`;
    }
    el.innerHTML = `${GRAB}${head}
      ${S.locked ? `<div class="n-sec"><button class="n-btn primary" data-act="unlock" style="width:100%">${icon('key', 18)} Mở khóa để xem trụ quanh đám cháy</button></div>`
        : S.fire ? `<div class="n-sec"><div class="n-sec-h">${esc(nearHeader())}</div>${hydRows(S.near.slice(0, 12))}</div>` : ''}</div>`;
    return;
  }
  if (S.mode === 'nav' || S.mode === 'arrived') {
    el.innerHTML = `${GRAB}<div class="n-eta" data-grab><div class="grow" id="eta"></div>
        <button class="n-btn exit" data-act="exit">${S.mode === 'arrived' ? 'Xong' : 'Thoát'}</button></div>
      ${S.fire ? '<div class="n-sec" id="hydSec"></div>' : ''}`;
    updateEta();
    updateHydSec(true);
  }
}

/* ---------------- Chi tiết một trụ: ảnh, địa chỉ, tình trạng ---------------- */
function renderDetail(el, s) {
  const ok = usable(s), anh = (s.anh || []).slice(0, 4);
  const facts = [];
  if (S.fire) facts.push(`Cách đám cháy <b>${fmtDist(haversine(S.fire.lat, S.fire.lng, s.lat, s.lng))}</b>`);
  if (S.gps && S.mode !== 'nav') facts.push(`Cách bạn <b>${fmtDist(haversine(S.gps.lat, S.gps.lng, s.lat, s.lng))}</b>`);
  const sn = S.graph && S.graph.snap(s.lat, s.lng, 200, true);
  const gap = sn ? sn.dist : S.graph ? 999 : 0;
  el.innerHTML = `${GRAB}
    <div class="n-dh" data-grab><div class="grow"><div class="n-title">${esc(nameOf(s))}</div>
      <div class="n-meta">${pill(s)}${s.phuong ? `<span>P. ${esc(s.phuong)}</span>` : ''}${s.loai !== 'tru' ? `<span>${esc(LOAI[s.loai] || '')}</span>` : ''}</div></div>
      <button class="n-x" data-act="sel-close" aria-label="Đóng">${icon('x', 20)}</button></div>
    <div class="n-scroll">
      ${anh.length ? `<div class="n-photos n${Math.min(2, anh.length)}">${anh.map((_, i) => `<button class="n-photo" data-act="photo" data-i="${i}" aria-label="Xem ảnh ${i + 1}"><span class="n-spin sm"></span></button>`).join('')}</div>`
        : `<div class="n-nophoto">${icon('camera', 20)} Trụ này chưa có ảnh</div>`}
      ${facts.length ? `<div class="n-facts">${facts.join(' · ')}</div>` : ''}
      ${ok && gap > 30 ? `<div class="n-warn walk">${icon('alert', 20)}<span>${gap < 999 ? `Trụ cách đường xe lớn đi được khoảng ${fmtBig(gap)}.` : 'Trụ nằm xa đường xe lớn đi được.'}</span></div>` : ''}
      ${ok ? '' : `<div class="n-warn bad">✕ <span>Trụ hư hỏng, không sử dụng được.</span></div>`}
    </div>
    ${ok ? `<div class="n-row"><button class="n-btn primary lg" data-act="hyd-go" data-id="${s.id}">${icon('nav', 20)} Dẫn tới trụ này</button></div>` : ''}`;
  el.querySelectorAll('.n-photo').forEach(async (b, i) => {
    try {
      const url = await photoUrl(s, i);
      const im = new Image();
      im.alt = `Ảnh trụ ${nameOf(s)}`;
      im.src = url;
      b.replaceChildren(im);
    } catch { b.textContent = navigator.onLine === false ? 'Mất mạng, chưa tải được ảnh' : 'Không tải được ảnh'; }
  });
}
function selectHyd(id, { fly = false } = {}) {
  const s = S.sources.find((x) => x.id === Number(id));
  if (!s) return;
  S.sel = s;
  S.showRecent = false;
  if (popup) popup.remove();
  drawHydrants();
  renderResults();
  renderSheet();
  if (S.mode === 'nav') return; // đang chạy: không dời bản đồ khỏi xe
  // Đưa trụ vào phần bản đồ còn trống phía trên bảng
  requestAnimationFrame(() => map.easeTo({ center: [s.lng, s.lat], zoom: Math.max(map.getZoom(), fly ? 17 : 15.5), padding: viewPadding(false), duration: 450 }));
}
function closeSel() {
  if (!S.sel) return;
  S.sel = null;
  drawHydrants();
  renderSheet();
}
const photoCache = new Map();
/** Địa chỉ ảnh thứ i. Bản điện thoại: tải tệp đã khóa rồi mở khóa ngay trên máy. */
async function photoUrl(s, i) {
  const a = s.anh[i];
  if (!STATIC) return 'uploads/' + encodeURIComponent(a.file);
  if (!photoCache.has(a)) {
    const p = (async () => {
      const r = await fetch(`anh/${a}.bin`);
      if (!r.ok) throw new Error('không có ảnh');
      const buf = new Uint8Array(await r.arrayBuffer());
      const key = await crypto.subtle.importKey('raw', S.rawKey, 'AES-GCM', false, ['decrypt']);
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.subarray(0, 12) }, key, buf.subarray(12));
      return URL.createObjectURL(new Blob([pt], { type: 'image/jpeg' }));
    })();
    p.catch(() => photoCache.delete(a));
    photoCache.set(a, p);
  }
  return photoCache.get(a);
}
async function viewPhoto(i) {
  const s = S.sel;
  if (!s) return;
  try {
    const url = await photoUrl(s, i);
    const el = document.createElement('div');
    el.className = 'n-view';
    el.dataset.act = 'view-close';
    el.innerHTML = `<img src="${url}" alt="Ảnh trụ ${esc(nameOf(s))}"><div>${esc(nameOf(s))} · chạm để đóng</div>`;
    document.body.appendChild(el);
  } catch { toast('Không tải được ảnh'); }
}

/* ---------------- Kéo bảng dưới lên xuống ---------------- */
function moveSheet(up) {
  const nav = S.mode === 'nav' || S.mode === 'arrived';
  if (S.sel) { if (!up) closeSel(); return; }
  if (nav) {
    if (up && !S.hydShown) { S.hydOpen = true; S.hydClosedByUser = false; updateHydSec(true); } else if (up) { S.hydAll = true; setSheet('max'); updateHydSec(true); } else if (S.sheet === 'max') setSheet('mid');
    else { S.hydOpen = false; S.hydAll = false; S.hydClosedByUser = true; updateHydSec(true); }
    return;
  }
  const order = ['min', 'mid', 'max'];
  setSheet(order[clamp(order.indexOf(S.sheet) + (up ? 1 : -1), 0, 2)]);
}
function initSheet() {
  const el = $('#nSheet');
  let y0 = null, moved = 0;
  el.addEventListener('pointerdown', (e) => { if (e.target.closest('[data-grab]') && !e.target.closest('[data-act]')) { y0 = e.clientY; moved = 0; } });
  window.addEventListener('pointermove', (e) => { if (y0 != null) { moved = e.clientY - y0; el.style.transform = moved > 0 ? `translateY(${Math.min(moved, 60)}px)` : ''; } });
  const end = () => {
    if (y0 == null) return;
    y0 = null;
    el.style.transform = '';
    if (Math.abs(moved) > 24) moveSheet(moved < 0);
    else if (Math.abs(moved) < 6) moveSheet(S.sel ? false : S.mode === 'nav' || S.mode === 'arrived' ? !S.hydShown : S.sheet === 'min'); // chạm: mở / thu gọn
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', () => { y0 = null; el.style.transform = ''; });
  new ResizeObserver(placeCtrl).observe(el);
}
function updateEta() {
  const el = $('#eta');
  if (!el) return;
  const r = S.route;
  if (S.mode === 'arrived') { el.innerHTML = `<div class="t">Đã đến</div><div class="s">${esc(S.dest.label)}</div>`; return; }
  if (!r) { el.innerHTML = `<div class="s">${esc(S.navMsg || '')}</div>`; return; }
  const a = S.prog ? S.prog.along : 0;
  const remain = Math.max(0, r.length - a);
  const t = r.time * (remain / (r.length || 1));
  el.innerHTML = `<div class="t">${fmtMin(t)} <span>(${fmtDist(remain)})</span></div><div class="s">Đến lúc ${clock(new Date(Date.now() + t * 1000))}</div>`;
}
let hydSig = '';
function updateHydSec(force) {
  const el = $('#hydSec');
  if (!el || S.sel) return;
  if (S.locked) {
    if (force || hydSig !== 'locked') { hydSig = 'locked'; el.innerHTML = `<button class="n-btn primary" data-act="unlock" style="width:100%">${icon('key', 16)} Mở khóa để xem nguồn nước</button>`; placeCtrl(); }
    return;
  }
  const a = S.prog ? S.prog.along : 0;
  const remain = S.route ? S.route.length - a : 0;
  // Gần tới nơi (≤ 600 m) hoặc đã đến → tự mở danh sách
  const open = !!(S.hydOpen || (S.mode === 'arrived' && !S.hydClosedByUser) || (S.route && remain < 600 && !S.hydClosedByUser));
  S.hydShown = open;
  // Đang chạy: chỉ 3 nguồn gần nhất để bản đồ còn chỗ; bấm “Xem thêm” mới hiện đủ
  const nShow = S.hydAll || S.mode === 'arrived' ? 12 : 3;
  const list = S.near.slice(0, open ? nShow : 0);
  const sig = `${open}|${S.mode}|${list.map((x) => x.s.id + ':' + (x.at != null ? Math.round((x.at - a) / 10) : '')).join(',')}`;
  if (!force && sig === hydSig) return;
  hydSig = sig;
  const ok = S.near.filter((x) => x.ok);
  const short = ok.length ? `${esc(nameOf(ok[0].s))} (${fmtDist(ok[0].d)})` : '';
  el.innerHTML = `<button class="n-sec-h" data-act="hyd-toggle"><span>${icon('droplet', 16)} ${open ? esc(nearHeader()) : `Trụ gần nhất: ${short || 'không có trụ dùng được'}`}</span>${icon(open ? 'down' : 'right', 18)}</button>
    ${open ? hydRows(list, { nav: true }) : ''}
    ${open && S.near.length > list.length ? `<button class="n-btn ghost" data-act="hyd-more" style="width:100%">Xem thêm ${S.near.length - list.length} nguồn nước</button>` : ''}`;
  placeCtrl();
}
/** Nút nổi và thông báo luôn nằm ngay trên bảng dưới. */
function placeCtrl() {
  const wide = wideQ.matches;
  const h = $('#nSheet').getBoundingClientRect().height || 0;
  const b = wide ? 30 : Math.round(h) + 14;
  $('#nCtrl').style.bottom = `calc(${b}px + ${wide ? '0px' : 'env(safe-area-inset-bottom, 0px)'})`;
  // Đang dẫn đường: thông báo nằm dưới khung chỉ hướng để không che xe
  const t = $('#nToast');
  if (S.mode === 'nav' || S.mode === 'arrived') { t.style.top = `${Math.round($('#nTop').getBoundingClientRect().bottom) + 8}px`; t.style.bottom = 'auto'; }
  else { t.style.top = 'auto'; t.style.bottom = `${wide ? 40 : Math.round(h) + 20}px`; }
  if (S.mode === 'nav' || S.mode === 'arrived') updateNavPad();
}

/* ---------------- Nút nổi ---------------- */
function renderCtrl() {
  const el = $('#nCtrl');
  const nav = S.mode === 'nav' || S.mode === 'arrived';
  el.innerHTML = `
    ${nav && !S.follow ? `<button class="n-fab wide" data-act="recenter">${icon('nav', 20)} Về giữa</button>` : ''}
    ${nav ? `<button class="n-fab" data-act="overview" aria-label="Xem toàn tuyến" title="Xem toàn tuyến">${icon('fit', 22)}</button>` : ''}
    ${!nav ? `<button class="n-fab" data-act="menu" aria-label="Tùy chọn" title="Tùy chọn">${icon('menu', 22)}</button>
      <button class="n-fab${S.gps ? ' on' : ''}" data-act="my-loc" aria-label="Vị trí của tôi" title="Vị trí của tôi">${icon('locate', 24)}</button>` : ''}`;
}

/* ---------------- Sáng / tối ---------------- */
function isDark() {
  const t = store.get(THEME_STORE, 'auto');
  if (t !== 'auto') return t === 'toi';
  const h = new Date().getHours();
  return h >= 18 || h < 6;
}
function applyTheme() {
  const dark = isDark();
  document.body.classList.toggle('dark', dark);
  if (map && S.mapDark !== dark) {
    S.mapDark = dark;
    setMapTheme(map, dark);
    for (const id of ['hyd-lab', 'hyd-near']) {
      map.setPaintProperty(id, 'text-color', dark ? '#ffffff' : '#7f1d1d');
      map.setPaintProperty(id, 'text-halo-color', dark ? '#0f1520' : '#ffffff');
    }
    map.setPaintProperty('walk', 'line-color', dark ? '#ffffff' : '#111827');
    map.setPaintProperty('walk-casing', 'line-color', dark ? '#0f1520' : '#ffffff');
    map.setPaintProperty('sel-ring', 'circle-stroke-color', dark ? '#ffffff' : '#111827');
  }
}
setInterval(applyTheme, 300000);

/* ---------------- Tùy chọn ---------------- */
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function openMenu() {
  closeMenu();
  const el = document.createElement('div');
  el.className = 'n-over';
  el.id = 'nMenu';
  el.innerHTML = '<div class="n-menu" role="dialog" aria-label="Tùy chọn"></div>';
  el.addEventListener('click', (e) => { if (e.target === el) closeMenu(); });
  document.body.appendChild(el);
  renderMenu();
  if (STATIC && offline.supported()) offline.state().then((s) => { S.offState = s; renderMenu(); });
}
function closeMenu() { const m = $('#nMenu'); if (m) m.remove(); }
function renderMenu() {
  const box = $('#nMenu .n-menu');
  if (!box) return;
  const th = store.get(THEME_STORE, 'auto');
  const seg = (v, ic, t) => `<button data-act="theme" data-v="${v}" class="${th === v ? 'on' : ''}">${icon(ic, 18)} ${t}</button>`;
  const off = S.saving != null ? `Đang tải… ${Math.round(S.saving * 100)}% (giữ trang mở)` : S.offState === 'moi' ? 'Đã lưu bản mới nhất' : S.offState === 'cu' ? 'Có bản đồ mới hơn, bấm để tải lại' : 'Tải khoảng 45 MB một lần, nên dùng Wi-Fi';
  box.innerHTML = `
    <div class="n-menu-h"><div class="n-title">Tùy chọn</div><button class="n-x" data-act="menu-close" aria-label="Đóng">${icon('x', 20)}</button></div>
    <div class="n-menu-l">Màu bản đồ</div>
    <div class="n-seg">${seg('auto', 'clock', 'Theo giờ')}${seg('sang', 'sun', 'Sáng')}${seg('toi', 'moon', 'Tối')}</div>
    ${STATIC && offline.supported() ? `<button class="n-item" data-act="save-map" ${S.saving != null || S.offState === 'moi' ? 'disabled' : ''}>${icon(S.offState === 'moi' ? 'check' : 'download', 22)}<span><b>Lưu bản đồ để dùng khi mất sóng</b><small>${off}</small>${S.saving != null ? `<i class="n-bar"><i style="width:${Math.round(S.saving * 100)}%"></i></i>` : ''}</span></button>` : ''}
    ${STATIC && !installed() ? `<button class="n-item" data-act="install">${icon('phone', 22)}<span><b>Đưa lên màn hình chính</b><small>Mở nhanh như một ứng dụng</small></span></button>` : ''}
    ${STATIC && S.locked ? `<button class="n-item" data-act="unlock">${icon('key', 22)}<span><b>Mở khóa trụ nước</b></span></button>` : ''}
    ${STATIC && !S.locked ? `<button class="n-item" data-act="lock">${icon('lock', 22)}<span><b>Khóa lại trụ nước</b><small>Xóa mật khẩu đã nhớ trên điện thoại này</small></span></button>` : ''}
    ${STATIC ? '' : `<a class="n-item" href="./">${icon('map', 22)}<span><b>Về trang chính</b><small>Thêm, sửa, cập nhật trụ nước</small></span></a>`}
    <div class="n-menu-l">Màu trụ nước</div>
    <div class="n-legend">${['tot', 'yeu', 'hong', 'chua_kt'].map((k) => `<span>${dot({ tinh_trang: k }, k === 'tot' ? icon('droplet', 13) : TT[k].icon)} ${TT[k].label}</span>`).join('')}</div>
    ${S.dataDate ? `<div class="n-sub">${S.sources.length} nguồn nước, cập nhật ${esc(S.dataDate)}</div>` : ''}`;
}
async function saveMap() {
  if (S.saving != null) return;
  S.saving = 0;
  renderMenu();
  let last = 0;
  try {
    await offline.save((p) => { S.saving = p; if (performance.now() - last > 300) { last = performance.now(); renderMenu(); } });
    S.offState = 'moi';
    toast('Đã lưu. Từ giờ mở được cả khi mất sóng.');
  } catch (e) { toast('Chưa lưu được: ' + e.message, 6000); }
  S.saving = null;
  renderMenu();
  if (S.mode === 'idle') renderSheet();
}
async function install() {
  if (installEvt) { installEvt.prompt(); installEvt = null; closeMenu(); return; }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  toast(ios ? 'Trên Safari: bấm nút Chia sẻ (ô vuông có mũi tên lên) rồi chọn “Thêm vào MH chính”.' : 'Bấm nút ⋮ của trình duyệt rồi chọn “Thêm vào màn hình chính”.', 9000);
  closeMenu();
}
/** Gửi vị trí cháy cho đồng đội: mở link là thấy điểm cháy, điện thoại tự tính đường từ chỗ người nhận. */
async function shareFire() {
  const f = S.fire;
  if (!f) return;
  const url = `${location.origin}${location.pathname}#fire=${f.lat.toFixed(6)},${f.lng.toFixed(6)}&label=${encodeURIComponent(f.label)}`;
  const text = `🔥 Điểm cháy: ${f.label}`;
  if (navigator.share) {
    try { await navigator.share({ text, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(`${text}\n${url}`); toast('Đã sao chép. Dán vào nhóm Zalo để gửi.'); } catch { toast(url, 9000); }
}

/* ---------------- Popup ---------------- */
let popup = null;
function openTrafficPopup(id, lngLat) {
  const t = S.traffic.find((x) => x.id === Number(id));
  if (!t) return;
  const ty = TRAFFIC[t.loai] || TRAFFIC.khac;
  if (popup) popup.remove();
  popup = new ml.Popup({ closeButton: true, maxWidth: '260px' }).setLngLat(lngLat)
    .setHTML(`<div class="n-pop"><b>${esc(ty.label)}</b>${t.ten ? `<div>${esc(t.ten)}</div>` : ''}${t.rong_m ? `<div>Rộng ${esc(t.rong_m)} m</div>` : ''}${t.mo_ta ? `<div>${esc(t.mo_ta)}</div>` : ''}</div>`)
    .addTo(map);
}

/* ---------------- Tìm địa chỉ ---------------- */
let searchCtl = null;
async function doSearch(q) {
  q = String(q || '').trim();
  S.lastQ = q;
  if (!q) return;
  if (searchCtl) searchCtl.abort();
  searchCtl = new AbortController();
  S.results = []; S.searchMsg = ''; S.searching = true;
  renderResults();
  let res = [];
  try {
    res = await geocode(q, { sources: S.sources, goongKey: S.settings.goong_key, signal: searchCtl.signal });
  } catch (e) {
    if (e.name === 'AbortError') return;
  }
  S.searching = false;
  S.results = res.filter((r) => inArea(r.lat, r.lng));
  if (!S.results.length) S.searchMsg = navigator.onLine === false ? 'Không có mạng nên chỉ tìm được theo địa chỉ các trụ đã biết. Hãy bấm “Chọn trên bản đồ”.' : 'Không tìm thấy. Thử ghi rõ số nhà và tên đường, hoặc bấm “Chọn trên bản đồ”.';
  if (S.results.length === 1) { pickResult(0); return; }
  renderResults();
}
function pickResult(i) {
  const r = S.results[i];
  if (!r) return;
  setFire({ lat: r.lat, lng: r.lng, label: r.label });
}

/* ---------------- Định vị GPS ---------------- */
function gpsBlockedMsg() {
  if (!navigator.geolocation) return 'Thiết bị này không hỗ trợ định vị.';
  if (!window.isSecureContext) return 'Trình duyệt chỉ cho lấy vị trí GPS khi trang mở bằng địa chỉ https:// (hoặc ngay trên máy chủ). Hiện chỉ dùng được “Chạy thử”.';
  return '';
}
function startGps() {
  const why = gpsBlockedMsg();
  if (why) { S.gpsOk = false; toast(why, 6000); return false; }
  if (S.watchId != null) return true;
  S.watchId = navigator.geolocation.watchPosition(onGpsPos, onGpsErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
  return true;
}
function onGpsErr(e) {
  S.gpsOk = false;
  if (S.gpsAsked) { S.gpsAsked = false; if (S.mode === 'idle' && !S.sel) renderSheet(); }
  if (e.code === 1) {
    toast('Chưa được phép lấy vị trí. Hãy cho phép trình duyệt dùng vị trí trong phần cài đặt.', 6000);
    if (S.watchId != null) { navigator.geolocation.clearWatch(S.watchId); S.watchId = null; }
  } else if (S.mode === 'nav' && !S.sim) toast('Chưa bắt được tín hiệu GPS…');
}
function onGpsPos(p) {
  S.gpsOk = true;
  const c = p.coords;
  const fix = { lat: c.latitude, lng: c.longitude, acc: c.accuracy, speed: c.speed, heading: c.heading, t: Date.now() };
  if (S.simSession) { S.realGps = fix; return; } // đang chạy thử: không dùng GPS thật
  onFix(fix);
}

/** Một lần định vị (thật hoặc chạy thử). */
function onFix(fix) {
  const prev = S.gps;
  // Hướng đi: lấy từ GPS khi đang chạy, nếu không thì tính từ hai lần định vị
  let hd = Number.isFinite(fix.heading) && fix.speed > 1 ? fix.heading : null;
  if (hd == null && prev && haversine(prev.lat, prev.lng, fix.lat, fix.lng) > 4) hd = bearing(prev.lat, prev.lng, fix.lat, fix.lng);
  if (hd == null) hd = prev && Number.isFinite(prev.hd) ? prev.hd : (S.car ? S.car.hd : 0);
  fix.hd = hd;
  S.gps = fix;

  // GPS thường bắt được sau vài giây: đang xem tuyến từ đơn vị (hoặc chưa có điểm xuất phát) → đổi sang vị trí hiện tại
  // (xe đã chạy hơn 60 m khi đang xem tuyến → tính lại từ chỗ mới)
  const o = S.origin;
  if (S.mode === 'preview' && !S.simSession && inArea(fix.lat, fix.lng)
    && (!o || o.kind === 'station' || (o.kind === 'gps' && haversine(o.lat, o.lng, fix.lat, fix.lng) > 60))) {
    moveCar({ lat: fix.lat, lng: fix.lng, hd });
    preview({ fit: !o || o.kind === 'station' });
    return;
  }

  // Màn hình chờ: có vị trí lần đầu hoặc đã đi được một quãng → làm mới danh sách trụ gần bạn
  if (S.mode === 'idle' && !S.sel && (!S.nearMeAt || haversine(S.nearMeAt.lat, S.nearMeAt.lng, fix.lat, fix.lng) > 25)) {
    const first = !S.nearMeAt;
    renderSheet();
    if (first) renderCtrl();
    if (first && inArea(fix.lat, fix.lng)) map.easeTo({ center: [fix.lng, fix.lat], zoom: Math.max(map.getZoom(), 16), padding: viewPadding(false), duration: 600 });
  }

  let show = { lat: fix.lat, lng: fix.lng, hd };
  if ((S.mode === 'nav') && S.route) {
    // Lần đầu có GPS mà tuyến đang tính từ đơn vị → tính lại từ vị trí xe
    if (S.origin && S.origin.kind !== 'gps' && !S.simSession) { rerouteFromCar(''); return; }
    const m = matchRoute(fix);
    if (m && m.dist <= Math.max(OFF_ROUTE_M, (fix.acc || 0) * 1.2)) {
      S.offCount = 0;
      S.prog = { idx: m.i, along: Math.max(S.prog ? S.prog.along - 5 : 0, m.along), dist: m.dist };
      // Hiện xe bám theo tuyến (giống các ứng dụng dẫn đường)
      if (m.dist < 25) { const pa = pointAlong(S.route, S.prog.along); show = { lat: pa.lat, lng: pa.lng, hd: fix.speed > 1 || S.sim ? pa.hd : hd }; }
    } else if (!S.sim && S.prog.along < 5 && S.route.startGap > 15) {
      // Xe còn trong sân, trong hẻm, chưa ra tới đường lớn: không báo đi sai; đi được một quãng thì tính lại từ chỗ mới
      S.offCount = 0;
      if (S.origin && haversine(S.origin.lat, S.origin.lng, fix.lat, fix.lng) > 30 && Date.now() - S.lastReroute > 3000) { rerouteFromCar(''); return; }
    } else if (!S.sim) {
      S.offCount++;
      if (S.offCount >= OFF_ROUTE_N && Date.now() - S.lastReroute > 5000) { rerouteFromCar('Đang tính lại đường'); return; }
    }
    afterProgress();
  }
  moveCar(show);
}
function matchRoute(fix) {
  const r = S.route;
  const a0 = S.prog ? S.prog.along : 0;
  let i1 = S.prog ? S.prog.idx : 0;
  while (i1 < r.coords.length - 1 && r.cum[i1] < a0 + 400) i1++;
  let m = proj(r, fix.lat, fix.lng, Math.max(0, (S.prog ? S.prog.idx : 0) - 3), i1 + 1);
  if (!m || m.dist > 30) { const g = proj(r, fix.lat, fix.lng); if (g && (!m || g.dist < m.dist - 10)) m = g; }
  return m;
}
/** Tính lại đường từ vị trí xe. msg: thông báo hiện lên ('' = lần đầu có GPS, không cần báo). */
function rerouteFromCar(msg) {
  const g = S.gps;
  if (!g) return;
  S.lastReroute = Date.now();
  S.origin = { lat: g.lat, lng: g.lng, label: S.simSession ? 'Vị trí xe (chạy thử)' : 'Vị trí của bạn', kind: 'gps' };
  const res = calcRoute(S.origin, S.dest);
  if (res.err) { S.navMsg = res.err; S.route = null; drawRoute(); if (S.mode !== 'nav') setMode('nav'); updateBanner(); updateEta(); return; }
  const wasSim = !!S.sim || (S.simSession && S.mode === 'arrived');
  setRoute(res.r);
  if (S.mode !== 'nav') setMode('nav'); else updateBanner();
  if (msg) toast(msg);
  if (wasSim) startSim();
  else afterProgress();
}

/* ---------------- Tiến trình dẫn đường ---------------- */
let lastDraw = 0;
function afterProgress() {
  const r = S.route;
  if (!r) return;
  const a = S.prog.along;
  const remain = r.length - a;
  const now = performance.now();
  if (now - lastDraw > 400) { lastDraw = now; drawRoute(); }
  // Đến nơi
  if (remain <= ARRIVE_M || (S.gps && haversine(S.gps.lat, S.gps.lng, S.dest.lat, S.dest.lng) < ARRIVE_M)) { arrive(); return; }
  updateBanner();
  updateEta();
  updateHydSec(false);
}
function arrive() {
  if (S.mode === 'arrived') return;
  stopSim(false);
  S.prog.along = S.route.length;
  drawRoute();
  setMode('arrived');
  S.sel = null;
  // Nhìn từ trên xuống: điểm cháy và các nguồn nước quanh đó
  S.follow = false;
  renderCtrl();
  fitArrival();
}

/* ---------------- Xe trên bản đồ ---------------- */
function carEl() {
  const el = document.createElement('div');
  el.className = 'n-car';
  el.innerHTML = '<svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="20" fill="rgba(26,115,232,.18)"/><path d="M22 6 34.5 35 22 28.5 9.5 35Z" fill="#1a73e8" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg>';
  return el;
}
function moveCar(p) {
  if (!carMarker) {
    carMarker = new ml.Marker({ element: carEl(), rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([p.lng, p.lat]).addTo(map);
    S.car = { ...p };
  }
  const from = S.car || p;
  S.anim = { from: { ...from }, to: p, t0: performance.now(), dur: S.sim ? 1000 : 900 };
}
function lerpAngle(a, b, t) { const d = ((b - a + 540) % 360) - 180; return (a + d * t + 360) % 360; }
let camZoom = 16.8;
function frame(ts) {
  const A = S.anim;
  if (A && carMarker) {
    const t = clamp((ts - A.t0) / A.dur, 0, 1);
    S.car = { lat: A.from.lat + (A.to.lat - A.from.lat) * t, lng: A.from.lng + (A.to.lng - A.from.lng) * t, hd: lerpAngle(A.from.hd, A.to.hd, t) };
    carMarker.setLngLat([S.car.lng, S.car.lat]).setRotation(S.car.hd);
    carMarker.getElement().classList.toggle('stale', !!S.gps && !S.sim && Date.now() - S.gps.t > 15000);
    if ((S.mode === 'nav' || S.mode === 'arrived') && S.follow) {
      const sp = S.gps && S.gps.speed > 0 ? S.gps.speed : 6;
      let zt = 17.2 - clamp((sp - 5) / 12, 0, 1) * 0.9;
      if (S.route && S.prog) { const nx = S.route.steps.find((s) => s.at > S.prog.along + 3); if (nx && nx.at - S.prog.along < 120) zt = Math.max(zt, 17.4); }
      if (S.mode === 'arrived') zt = 17.3;
      camZoom += (zt - camZoom) * 0.03;
      map.jumpTo({ center: [S.car.lng, S.car.lat], bearing: S.mode === 'arrived' ? map.getBearing() : S.car.hd, pitch: 50, zoom: camZoom, padding: navPad });
    }
  }
  requestAnimationFrame(frame);
}
let navPad = { top: 0, bottom: 0, left: 0, right: 0 };
function updateNavPad() {
  const H = window.innerHeight;
  const wide = wideQ.matches;
  if (wide) { navPad = { top: Math.round(H * 0.4), bottom: 0, left: Math.round($('#nSheet').getBoundingClientRect().right), right: 0 }; return; }
  // Xe nằm ngay trên bảng dưới (cách ~100 px), phía trước để trống như Google Maps.
  // Tâm khung nhìn = top + (H - top - bottom) / 2 → chọn top, bottom để tâm rơi đúng chỗ đó.
  const sheetTop = $('#nSheet').getBoundingClientRect().top || H;
  const bannerBottom = $('#nTop').getBoundingClientRect().bottom || 0;
  const yc = Math.max(bannerBottom + 90, sheetTop - 100);
  const bottom = Math.max(0, H - sheetTop);
  navPad = { top: Math.max(0, Math.round(2 * yc - H + bottom)), bottom: Math.round(bottom), left: 0, right: 0 };
}
window.addEventListener('resize', updateNavPad);

/* ---------------- Chạy thử ---------------- */
function startSim() {
  if (!S.route) return;
  stopSim(false);
  S.sim = { along: S.prog && S.mode === 'nav' ? S.prog.along : 0, mult: S.simMult || 1, paused: false };
  S.timer = setInterval(simTick, 1000);
  renderSimPill();
  simTick(true);
}
function simTick(first) {
  const sim = S.sim, r = S.route;
  if (!sim || !r) return;
  if (!first && !sim.paused) {
    const seg = r.segs.find((s) => sim.along >= s.start && sim.along < s.end);
    const kmh = seg && seg.against ? 15 : 30;
    sim.along = Math.min(r.length, sim.along + (kmh / 3.6) * sim.mult);
  }
  const p = pointAlong(r, sim.along);
  const speed = sim.paused ? 0 : 30 / 3.6;
  onFix({ lat: p.lat, lng: p.lng, acc: 5, speed, heading: p.hd, t: Date.now() });
}
function stopSim(render = true) {
  if (S.timer) clearInterval(S.timer);
  S.timer = null;
  const had = !!S.sim;
  S.sim = null;
  if (had && render) renderSimPill();
}

/* ---------------- Bắt đầu / thoát dẫn đường ---------------- */
function startNav(sim) {
  if (!S.route) return;
  if (!sim) {
    if (!startGps()) return;
  }
  S.follow = true;
  S.hydOpen = false; S.hydClosedByUser = false; S.hydAll = false;
  S.sel = null; S.sheet = 'mid';
  S.prog = { idx: 0, along: 0, dist: 0 };
  S.navMsg = '';
  if (popup) popup.remove();
  S.simSession = !!sim;
  if (sim) { S.realGps = S.gps; S.gps = null; }
  setMode('nav');
  updateNavPad();
  camZoom = map.getZoom();
  keepAwake(true);
  if (sim) startSim();
  else if (S.gps && Date.now() - S.gps.t < 10000) onFix({ ...S.gps });
  drawRoute();
}
function exitNav() {
  stopSim(false);
  if (S.simSession) { S.simSession = false; S.gps = S.realGps || null; }
  keepAwake(false);
  S.follow = true; S.sel = null; S.sheet = 'mid';
  if (!S.dest) { clearAll(); return; }
  if (S.fire && S.dest.hyd && S.mode === 'arrived') S.dest = { ...S.fire, hyd: null };
  drawFire();
  preview({ fit: true });
}
function clearAll() {
  stopSim(false);
  S.fire = S.dest = S.route = S.sel = null;
  S.sheet = 'mid'; S.lastQ = ''; S.results = []; S.nearMeAt = null;
  S.near = [];
  history.replaceState(null, '', location.pathname + location.search);
  drawFire(); drawRoute(); drawHydrants();
  if (popup) popup.remove();
  setMode('idle');
}

/* ---------------- Bấm nút ---------------- */
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  switch (act) {
    case 'res': pickResult(Number(b.dataset.i)); break;
    case 'recent': { const r = recents()[Number(b.dataset.i)]; if (r) setFire(r); break; }
    case 'recent-clear': store.set(RECENT_STORE, []); renderResults(); break;
    case 'sel': selectHyd(b.dataset.id); break;
    case 'sel-fly': selectHyd(b.dataset.id, { fly: true }); break;
    case 'sel-close': closeSel(); break;
    case 'photo': viewPhoto(Number(b.dataset.i)); break;
    case 'view-close': b.remove(); break;
    case 'share': shareFire(); break;
    case 'menu': openMenu(); break;
    case 'menu-close': closeMenu(); break;
    case 'theme': store.set(THEME_STORE, b.dataset.v); applyTheme(); renderMenu(); break;
    case 'save-map': saveMap(); break;
    case 'install': install(); break;
    case 'lock': localStorage.removeItem(KEY_STORE); location.reload(); break;
    case 'pick-fire': S.picking = 'fire'; S.prevMode = S.mode; S.sel = null; setMode('pick'); break;
    case 'pick-origin': S.picking = 'origin'; S.prevMode = S.mode; S.sel = null; setMode('pick'); break;
    case 'cancel-pick': setMode(S.prevMode && S.prevMode !== 'pick' ? S.prevMode : 'idle'); break;
    case 'my-loc': myLocation(); break;
    case 'clear': clearAll(); break;
    case 'start': startNav(false); break;
    case 'sim': startNav(true); break;
    case 'sim-speed': S.simMult = Number(b.dataset.v); if (S.sim) S.sim.mult = S.simMult; renderSimPill(); break;
    case 'sim-pause': if (S.sim) { S.sim.paused = !S.sim.paused; renderSimPill(); } break;
    case 'exit': exitNav(); break;
    case 'recenter': S.follow = true; renderCtrl(); break;
    case 'overview': S.follow = false; renderCtrl(); fitView(); break;
    case 'hyd-go': setDestHydrant(b.dataset.id); break;
    case 'fire-go': if (S.fire) { S.dest = { ...S.fire, hyd: null }; drawFire(); preview({ fit: true }); } break;
    case 'hyd-toggle': S.hydOpen = !S.hydShown; S.hydClosedByUser = S.hydShown; if (!S.hydOpen) S.hydAll = false; updateHydSec(true); break;
    case 'hyd-more': S.hydAll = true; updateHydSec(true); break;
    case 'unlock': closeMenu(); openLock(); break;
    case 'lock-skip': { const l = $('#nLock'); if (l) l.remove(); renderSheet(); placeCtrl(); break; }
    default: return;
  }
});
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role="button"][data-act]')) { e.preventDefault(); e.target.click(); }
  if (e.key === 'Escape') { const v = $('.n-view'); if (v) v.remove(); else if ($('#nMenu')) closeMenu(); else closeSel(); }
});

function myLocation() {
  const why = gpsBlockedMsg();
  if (why) { toast(why, 6000); return; }
  startGps();
  if (!S.gps) { S.gpsAsked = true; if (S.mode === 'idle' && !S.sel) renderSheet(); }
  const go = () => {
    const g = S.gps;
    if (!g) return false;
    if (!inArea(g.lat, g.lng)) { toast('Vị trí hiện tại của bạn nằm ngoài phạm vi bản đồ (TP.HCM).'); return true; }
    moveCar({ lat: g.lat, lng: g.lng, hd: g.hd || 0 });
    map.easeTo({ center: [g.lng, g.lat], zoom: Math.max(map.getZoom(), 16), padding: viewPadding(false), duration: 600 });
    if (S.mode === 'preview' && (!S.origin || S.origin.kind !== 'gps')) preview({ fit: true });
    return true;
  };
  if (go()) return;
  if (S.mode !== 'idle') toast('Đang lấy vị trí…', 2000);
  let n = 0;
  const iv = setInterval(() => { if (go() || ++n > 30) clearInterval(iv); }, 500);
}

/* ---------------- Khởi động ---------------- */
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const f = h.get('fire');
  if (h.get('tru')) return { tru: Number(h.get('tru')) };
  if (!f) return null;
  const [lat, lng] = f.split(',').map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng, label: h.get('label') || '' };
}

/* ---------------- Dữ liệu khóa bằng mật khẩu (bản điện thoại) ---------------- */
// Khóa: PBKDF2-SHA256 (số vòng ghi trong tệp) từ mật khẩu → AES-256-GCM. Giải mã bằng WebCrypto của trình duyệt.
const b64dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64enc = (u) => btoa(String.fromCharCode(...u));
async function deriveKey(pw, box) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64dec(box.salt), iterations: box.iter }, base, 256));
}
async function decryptBox(raw, box) {
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64dec(box.iv) }, key, b64dec(box.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
function applyData(d) {
  S.settings = { ...S.settings, ...(d.settings || {}) };
  S.sources = (d.sources || []).filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng));
  S.traffic = d.traffic || [];
  S.radius = Number(S.settings.ban_kinh_tim) || 500;
  S.dataDate = d.cap_nhat ? fmtDateTime(d.cap_nhat) : d.ngay_xuat || '';
  S.locked = false;
}
/** Đã mở khóa khi bản đồ đang hiện → vẽ lại trụ, tính lại tuyến. */
function afterUnlock() {
  if (!map) return;
  drawTraffic();
  applyBlocked();
  if (S.sel) S.sel = S.sources.find((x) => x.id === S.sel.id) || null;
  if (S.fire) { computeNear(); drawFire(); }
  drawHydrants();
  if (S.mode === 'preview') preview({ fit: false, keepOrigin: true });
  else if (S.mode === 'nav' || S.mode === 'arrived') { markOnRoute(); trafficOnRoute(); updateHydSec(true); }
  else if (S.mode === 'idle') { renderTop(); renderSheet(); placeCtrl(); }
}
function openLock() {
  if (!S.box || $('#nLock')) return;
  const el = document.createElement('div');
  el.className = 'n-lock';
  el.id = 'nLock';
  el.innerHTML = `<form class="n-card n-lock-card" autocomplete="off">
    <div class="n-title">${icon('lock', 20)} Trụ nước đang khóa</div>
    <div class="n-sub">Nhập mật khẩu của đơn vị để hiện trụ nước. Bỏ qua vẫn xem bản đồ và dẫn đường được.</div>
    <input type="password" id="lockPw" placeholder="Mật khẩu" autocomplete="current-password" aria-label="Mật khẩu">
    <label class="n-check"><input type="checkbox" id="lockRemember" checked> Ghi nhớ trên điện thoại này</label>
    <div class="n-lock-err" id="lockErr" role="alert"></div>
    <div class="n-row nowrap"><button type="button" class="n-btn" data-act="lock-skip">Bỏ qua</button><button type="submit" class="n-btn primary" style="flex:1.5 1 0">Mở khóa</button></div>
  </form>`;
  document.body.appendChild(el);
  const form = el.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = $('#lockPw').value;
    if (!pw) return;
    const err = $('#lockErr');
    err.textContent = 'Đang mở khóa…';
    form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const raw = await deriveKey(pw.trim(), S.box);
      const d = await decryptBox(raw, S.box);
      if ($('#lockRemember').checked) localStorage.setItem(KEY_STORE, JSON.stringify({ salt: S.box.salt, key: b64enc(raw) }));
      S.rawKey = raw;
      applyData(d);
      el.remove();
      afterUnlock();
      toast(`Đã mở khóa: ${S.sources.length} nguồn nước`);
    } catch {
      err.textContent = 'Sai mật khẩu. Kiểm tra lại chữ hoa, chữ thường và dấu gạch.';
      form.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  });
  setTimeout(() => $('#lockPw') && $('#lockPw').focus(), 50);
}

async function loadStaticData() {
  const r = await fetch(DATA_FILE, { cache: 'no-cache' });
  if (!r.ok) throw new Error('chưa có tệp dữ liệu (' + r.status + ')');
  S.box = await r.json();
  S.locked = true;
  // Đã ghi nhớ trên máy này (cùng mật khẩu) → mở luôn
  try {
    const k = JSON.parse(localStorage.getItem(KEY_STORE) || 'null');
    if (k && k.salt === S.box.salt) {
      const raw = b64dec(k.key);
      applyData(await decryptBox(raw, S.box));
      S.rawKey = raw;
      return;
    }
  } catch { localStorage.removeItem(KEY_STORE); }
}
/** Trang mở lâu (hoặc để nền rồi mở lại): hỏi dữ liệu mới, có thay đổi thì vẽ lại ngay, không cần tải lại trang. */
async function refreshData() {
  if (!STATIC || !S.rawKey || !map || Date.now() - (S.loadedAt || 0) < 120000) return;
  S.loadedAt = Date.now();
  try {
    const r = await fetch(DATA_FILE, { cache: 'no-cache' });
    if (!r.ok) return;
    const box = await r.json();
    if (box.ct === S.box.ct) return;
    const same = box.salt === S.box.salt;
    S.box = box;
    if (!same) { S.locked = true; S.rawKey = null; S.sources = []; S.near = []; drawHydrants(); if (S.mode === 'idle') openLock(); return; } // đơn vị đã đổi mật khẩu
    applyData(await decryptBox(S.rawKey, box));
    afterUnlock();
    toast('Đã cập nhật dữ liệu trụ nước mới');
  } catch { /* mất mạng: dùng dữ liệu đang có */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshData(); });
setInterval(() => { if (!document.hidden) refreshData(); }, 300000);

async function loadData() {
  if (STATIC) return loadStaticData();
  const get = async (u) => {
    const r = await fetch(u, { credentials: 'same-origin', headers: { 'x-nn': '1' } });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error((j && j.error) || `Lỗi ${r.status}`), { status: r.status });
    return j;
  };
  const b = await get('/api/bootstrap');
  S.settings = b.settings || {};
  if (b.need_login) throw Object.assign(new Error('Cần đăng nhập ở trang chính trước khi xem dữ liệu nguồn nước.'), { login: true });
  const d = await get('/api/data');
  S.sources = (d.sources || []).filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng));
  S.traffic = d.traffic || [];
  S.radius = Number(S.settings.ban_kinh_tim) || 500;
}

async function init() {
  applyTheme();
  initSheet();
  wideQ.addEventListener('change', () => { if (map) { placeCtrl(); updateNavPad(); } });
  if (STATIC && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (STATIC) offline.state().then((s) => { S.offState = offline.supported() ? s : ''; if (map && S.mode === 'idle' && !S.sel) renderSheet(); });
  const dataP = loadData().catch((e) => { S.loadMsg = e.login ? e.message : 'Không tải được dữ liệu nguồn nước: ' + e.message; });
  const graphP = loadGraph('map/duong-di.bin').then((g) => { S.graph = g; }).catch((e) => { S.graphErr = e.message; });
  try {
    ml = await loadGL();
  } catch (e) {
    $('#nLoading').innerHTML = `<div style="padding:24px;text-align:center">Không mở được bản đồ: ${esc(e.message)}<br><a href="./">Về trang chính</a></div>`;
    return;
  }
  if (STATIC) { const m = await offline.savedMap(); if (m) useMapBlob(m.blob); }
  await dataP;
  S.loadedAt = Date.now();
  let h = readHash();
  if (h && h.tru) { const s = S.sources.find((x) => x.id === h.tru); h = s ? { tru: s.id, lat: s.lat, lng: s.lng } : null; }
  const c = S.settings.map_center;
  const center = h ? [h.lng, h.lat] : Array.isArray(c) ? [c[1], c[0]] : [106.6862, 10.7795];
  map = new ml.Map({
    container: 'nmap',
    style: localStyle({ dark: S.mapDark = isDark() }),
    center, zoom: h ? 16 : Math.max(11, (Number(S.settings.map_zoom) || 16) - 1),
    minZoom: 10, maxZoom: 19.5, maxBounds: AREA,
    attributionControl: { compact: true },
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: TEST },
  });
  quietMissingIcons(map);
  map.on('error', (e) => { if (TEST) console.warn('map error', e && e.error && e.error.message); });
  await new Promise((ok) => map.once('load', ok));
  await Promise.all([addLayers(), document.fonts ? document.fonts.load('800 16px "Be Vietnam Pro"').catch(() => {}) : null]);
  S.mapDark = null;
  applyTheme();
  $('#nLoading').hidden = true;

  // Kéo bản đồ khi đang dẫn đường → thôi bám theo xe, hiện nút “Về giữa”
  const userMove = (e) => { if (e.originalEvent && (S.mode === 'nav' || S.mode === 'arrived') && S.follow) { S.follow = false; renderCtrl(); } };
  map.on('dragstart', userMove);
  map.on('zoomstart', userMove);
  map.on('rotatestart', userMove);
  map.on('pitchstart', userMove);
  const pick = (e) => {
    if (S.mode !== 'pick') return false;
    const { lat, lng } = e.lngLat;
    if (S.picking === 'origin') {
      S.origin = { lat, lng, label: 'Điểm đã chọn trên bản đồ', kind: 'pick' };
      preview({ fit: true, keepOrigin: true });
    } else setFire({ lat, lng, label: `Điểm chọn ${lat.toFixed(5)}, ${lng.toFixed(5)}` });
    return true;
  };
  map.on('click', pick);
  map.on('contextmenu', (e) => { if (S.mode === 'idle') { S.picking = 'fire'; S.mode = 'pick'; pick(e); } });

  drawTraffic();
  drawHydrants();
  requestAnimationFrame(frame);
  window.addEventListener('hashchange', () => { const f = readHash(); if (f && f.tru) setDestHydrant(f.tru); else if (f && (!S.fire || Math.abs(f.lat - S.fire.lat) > 1e-6 || Math.abs(f.lng - S.fire.lng) > 1e-6)) setFire(f); });

  // Đã từng cho phép định vị → bật luôn để có điểm xuất phát
  try {
    if (!gpsBlockedMsg() && navigator.permissions) {
      const st = await navigator.permissions.query({ name: 'geolocation' });
      if (st.state === 'granted') startGps();
    }
  } catch { /* không hỗ trợ */ }

  setMode('idle');
  if (STATIC && S.locked) openLock();
  if (h) {
    // Chờ dữ liệu đường đi để tính tuyến ngay
    if (!S.graph && !S.graphErr) { S.navMsg = 'Đang tải dữ liệu đường đi…'; await graphP; }
    applyBlocked();
    if (h.tru) setDestHydrant(h.tru); else setFire(h);
  } else {
    // Người dùng chọn điểm cháy trước khi tải xong dữ liệu đường → tính tuyến ngay khi xong
    graphP.then(() => { applyBlocked(); if (S.mode === 'preview' && !S.route) preview({ fit: true, keepOrigin: true }); });
  }
}

if (TEST) window.__nav = { S, get map() { return map; }, openLock, setFire, startNav, setDestHydrant, onFix, exitNav, preview, pointAlong, applyBlocked, drawTraffic, selectHyd, closeSel, openMenu, refreshData, renderSheet, setTheme: (v) => { store.set(THEME_STORE, v); applyTheme(); } };
init();
