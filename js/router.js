// Tính tuyến đường cho xe chữa cháy ngay trên máy (không gọi dịch vụ ngoài).
// Dữ liệu: public/map/duong-di.bin do tools/tao-duong-di.mjs tạo từ OpenStreetMap.
//
// Quy tắc (theo yêu cầu của đơn vị):
//  - Chọn tuyến NGẮN NHẤT (tính theo mét) trong các đường xe chữa cháy (xe lớn) đi được.
//  - KHÔNG vào hẻm, đường nội bộ, đường trong chung cư, đường không tên trong khu dân cư, đường cấm ô tô, gầm cầu thấp,
//    cầu yếu, và các hẻm đơn vị đã ghi “xe chữa cháy không vào được”. Đường trong cư xá: chỉ vào khi điểm đến ở đó, không cắt ngang qua.
//  - Điểm đến nằm trong hẻm: dừng xe ở đầu hẻm sao cho quãng kéo vòi ngắn, trả về đoạn đi bộ (walk) từ chỗ dừng.
//  - Vị trí xuất phát nằm trong hẻm, trong nhà, trong sân: tuyến bắt đầu từ đường lớn gần nhất, không vẽ đường trong hẻm.
//  - KHÔNG đi ngược chiều đường một chiều. Chỉ khi không có tuyến đúng chiều nào mới tính lại có ngược chiều (ít nhất có thể), đoạn đó được đánh dấu để cảnh báo.

const CLASS_SPEED = [45, 35, 30, 25, 14, 8]; // km/h theo lớp đường (cao tốc… hẻm): chỉ để ước tính thời gian, không dùng để chọn đường
const WALK_COST = 10; // mỗi mét kéo vòi đáng giá 10 m chạy xe: chịu chạy thêm 1 km để bớt 100 m vòi
const NEAR_ROAD = 30; // điểm đến cách đường xe chạy ≤ 30 m thì coi như ở mặt đường
const AGAINST_FACTOR = 20; // chỉ dùng khi không còn tuyến đúng chiều: quãng ngược chiều tính gấp 20 để đi ngược ít nhất
const SAME_SPOT = 25; // m – đã ở sát điểm đến trên cùng một đoạn đường thì coi như tới nơi, không bắt chạy vòng lại
const LOCAL_FACTOR = 4; // đường trong cư xá, mẩu đường không tên: tính gấp 4 → không dùng để đi tắt
// Đường bên trong chung cư, khu nội bộ: xe lớn không chạy vào
const INNER = /nội bộ|chung cư|khu tập thể|bãi (đậu|đỗ|giữ) xe/i;
const LOCAL = /cư xá/i;
const R = 6371008.8;
const RAD = Math.PI / 180;

export function haversine(a, b, c, d) {
  const x = Math.sin(((c - a) * RAD) / 2) ** 2 + Math.cos(a * RAD) * Math.cos(c * RAD) * Math.sin(((d - b) * RAD) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
export function bearing(a, b, c, d) {
  const y = Math.sin((d - b) * RAD) * Math.cos(c * RAD);
  const x = Math.cos(a * RAD) * Math.sin(c * RAD) - Math.sin(a * RAD) * Math.cos(c * RAD) * Math.cos((d - b) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/* ---------------- Hàng đợi ưu tiên ---------------- */
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const top = v[0], last = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && k[c + 1] < k[c]) c++;
        if (k[c] >= last) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = last; v[i] = lv;
    }
    return top;
  }
}

/* ---------------- Đọc dữ liệu ---------------- */
export async function loadGraph(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Không tải được dữ liệu đường đi (' + r.status + ')');
  const buf = await r.arrayBuffer();
  return new Graph(buf);
}
export const graphFromBuffer = (buf) => new Graph(buf);

class Graph {
  constructor(buf) {
    const h = new Int32Array(buf, 0, 8);
    if (h[0] !== 0x4e4e4447) throw new Error('Tệp dữ liệu đường đi không hợp lệ');
    const dec = new TextDecoder();
    let o = 32;
    const pad = (n) => n + ((4 - (n % 4)) % 4);
    this.meta = JSON.parse(dec.decode(new Uint8Array(buf, o, h[2]))); o += pad(h[2]);
    // Một số tên trên OSM dùng chữ “Ð” (Iceland) thay cho “Đ” tiếng Việt → sửa lại để đọc, so sánh đúng
    this.names = JSON.parse(dec.decode(new Uint8Array(buf, o, h[3]))).map((n) => n.replace(/Ð/g, 'Đ').replace(/ð/g, 'đ')); o += pad(h[3]);
    const vi = new Int32Array(buf, o, h[4]); o += h[4] * 4;
    this.E = new Int32Array(buf, o, h[5]); o += h[5] * 4;
    const gi = new Int32Array(buf, o, h[6]);
    const { south, west } = this.meta.bbox;
    const toF = (a) => { const f = new Float64Array(a.length); for (let i = 0; i < a.length; i += 2) { f[i] = south + a[i] / 1e6; f[i + 1] = west + a[i + 1] / 1e6; } return f; };
    this.V = toF(vi);
    this.G = toF(gi);
    this.nv = h[4] / 2;
    this.ne = h[5] / 7;
    this.buildAdj();
    this.buildGrid();
    this.setBlocked(null);
  }

  /* ---------- Đường xe chữa cháy đi được ---------- */
  /** blocked: tập mã đoạn đường đơn vị đã ghi là xe không vào được. Tính lại mạng đường cho xe. */
  setBlocked(blocked) {
    const { ne, nv, E } = this;
    const ok = new Uint8Array(ne), maybe = [];
    for (let e = 0; e < ne; e++) {
      const f = this.flags(e);
      if (f & (64 | 128)) continue; // hẻm / xe lớn không đi được
      if (blocked && blocked.has(e)) continue;
      if ((f & 7) >= 4 && INNER.test(this.name(e))) continue;
      if ((f & 7) >= 4 && !E[e * 7 + 4]) { if (this.len(e) < 40) maybe.push(e); continue; } // đường dân cư không tên: thường là hẻm
      ok[e] = 1;
    }
    // Mẩu đường không tên rất ngắn nối hai đường xe chạy được (chỗ giao nhau) thì giữ lại
    const touch = new Uint8Array(nv);
    for (let e = 0; e < ne; e++) if (ok[e]) { touch[E[e * 7]] = 1; touch[E[e * 7 + 1]] = 1; }
    for (const e of maybe) if (touch[E[e * 7]] && touch[E[e * 7 + 1]]) ok[e] = 1;
    // Chỉ giữ mạng đường liền nhau lớn nhất: đoạn đường chỉ vào được bằng hẻm thì xe không tới được
    const comp = new Int32Array(nv).fill(-1), size = [];
    for (let v0 = 0; v0 < nv; v0++) {
      if (comp[v0] >= 0) continue;
      const id = size.length; let n = 0;
      const stack = [v0]; comp[v0] = id;
      while (stack.length) {
        const v = stack.pop();
        for (let i = this.adjStart[v]; i < this.adjStart[v + 1]; i++) {
          const e = this.adj[i] >> 1;
          if (!ok[e]) continue;
          n++;
          const w = this.adj[i] & 1 ? E[e * 7] : E[e * 7 + 1];
          if (comp[w] < 0) { comp[w] = id; stack.push(w); }
        }
      }
      size.push(n);
    }
    this.local = new Uint8Array(ne);
    for (let e = 0; e < ne; e++) if (ok[e] && (this.flags(e) & 7) >= 4 && (!E[e * 7 + 4] || LOCAL.test(this.name(e)))) this.local[e] = 1;
    const main = size.indexOf(size.reduce((a, b) => Math.max(a, b), 0));
    this.truck = ok;
    this.truckNode = new Uint8Array(nv);
    for (let e = 0; e < ne; e++) {
      if (!ok[e]) continue;
      if (comp[E[e * 7]] !== main) { ok[e] = 0; continue; }
      this.truckNode[E[e * 7]] = 1; this.truckNode[E[e * 7 + 1]] = 1;
    }
  }

  /** Danh sách kề dạng nén: mỗi giao lộ → các đoạn đi ra (mã đoạn * 2 + hướng; hướng 1 = đi ngược hình vẽ). */
  buildAdj() {
    const deg = new Int32Array(this.nv + 1);
    for (let e = 0; e < this.ne; e++) { deg[this.E[e * 7]]++; deg[this.E[e * 7 + 1]]++; }
    const start = new Int32Array(this.nv + 1);
    for (let i = 0; i < this.nv; i++) start[i + 1] = start[i] + deg[i];
    const fill = start.slice(0, this.nv);
    const adj = new Int32Array(start[this.nv]);
    for (let e = 0; e < this.ne; e++) {
      adj[fill[this.E[e * 7]]++] = e * 2; // từ đầu → cuối
      adj[fill[this.E[e * 7 + 1]]++] = e * 2 + 1; // từ cuối → đầu
    }
    this.adjStart = start;
    this.adj = adj;
  }

  /** Lưới ô ~110 m để tìm đoạn đường gần một điểm. */
  buildGrid() {
    const C = 0.001;
    const { south, west } = this.meta.bbox;
    this.cell = (lat, lng) => `${Math.floor((lat - south) / C)},${Math.floor((lng - west) / C)}`;
    const grid = new Map();
    for (let e = 0; e < this.ne; e++) {
      const g0 = this.E[e * 7 + 5], gn = this.E[e * 7 + 6];
      const seen = new Set();
      for (let k = 0; k < gn; k++) {
        const lat = this.G[(g0 + k) * 2], lng = this.G[(g0 + k) * 2 + 1];
        // gồm cả điểm giữa các đoạn dài để không sót
        const add = (la, ln) => { const c = this.cell(la, ln); if (!seen.has(c)) { seen.add(c); if (!grid.has(c)) grid.set(c, []); grid.get(c).push(e); } };
        add(lat, lng);
        if (k > 0) {
          const pl = this.G[(g0 + k - 1) * 2], pg = this.G[(g0 + k - 1) * 2 + 1];
          const steps = Math.ceil(Math.max(Math.abs(lat - pl), Math.abs(lng - pg)) / C);
          for (let s = 1; s < steps; s++) add(pl + ((lat - pl) * s) / steps, pg + ((lng - pg) * s) / steps);
        }
      }
    }
    this.grid = grid;
    this.C = C;
  }

  flags(e) { return this.E[e * 7 + 3]; }
  name(e) { return this.names[this.E[e * 7 + 4]] || ''; }
  len(e) { return this.E[e * 7 + 2] / 10; }
  geom(e) {
    const g0 = this.E[e * 7 + 5], gn = this.E[e * 7 + 6];
    const out = [];
    for (let k = 0; k < gn; k++) out.push([this.G[(g0 + k) * 2], this.G[(g0 + k) * 2 + 1]]);
    return out;
  }

  /** Đi đoạn e theo hướng dir (0 xuôi hình vẽ, 1 ngược): w = quãng đường dùng để so sánh tuyến (m), t = thời gian ước tính (giây). */
  cost(e, dir, meters = this.len(e)) {
    const f = this.flags(e);
    let t = meters / (CLASS_SPEED[Math.min(5, f & 7)] / 3.6);
    let w = meters * (this.local[e] ? LOCAL_FACTOR : 1);
    const against = (dir === 0 && (f & 16)) || (dir === 1 && (f & 8));
    if (against) { w *= AGAINST_FACTOR; t *= 2; }
    return { t, w, against: !!against };
  }

  /** Tìm điểm gần nhất trên mạng đường (trong bán kính maxDist mét). truckOnly: chỉ xét đường xe chữa cháy đi được. */
  snap(lat, lng, maxDist = 400, truckOnly = false) {
    const { south, west } = this.meta.bbox;
    const ci = Math.floor((lat - south) / this.C), cj = Math.floor((lng - west) / this.C);
    const kx = Math.cos(lat * RAD) * 111320, ky = 110540;
    let best = null;
    const ring = Math.ceil(maxDist / 100);
    for (let r = 0; r <= ring; r++) {
      const cand = new Set();
      for (let i = ci - r; i <= ci + r; i++) for (let j = cj - r; j <= cj + r; j++) {
        if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== r) continue;
        for (const e of this.grid.get(`${i},${j}`) || []) cand.add(e);
      }
      for (const e of cand) {
        if (truckOnly && !this.truck[e]) continue;
        const g = this.geom(e);
        let along = 0;
        for (let k = 1; k < g.length; k++) {
          const ax = (g[k - 1][1] - lng) * kx, ay = (g[k - 1][0] - lat) * ky;
          const bx = (g[k][1] - lng) * kx, by = (g[k][0] - lat) * ky;
          const dx = bx - ax, dy = by - ay;
          const L2 = dx * dx + dy * dy;
          let t = L2 ? -(ax * dx + ay * dy) / L2 : 0;
          t = Math.max(0, Math.min(1, t));
          const px = ax + t * dx, py = ay + t * dy;
          const d = Math.hypot(px, py);
          const segLen = Math.sqrt(L2);
          if (!best || d < best.dist) {
            best = { edge: e, seg: k - 1, t, dist: d, lat: lat + py / ky, lng: lng + px / kx, along: along + t * segLen };
          }
          along += segLen;
        }
      }
      // đã có điểm đủ gần thì không cần nới rộng thêm
      if (best && best.dist < r * 100) break;
    }
    if (!best || best.dist > maxDist) return null;
    // quy "along" (m theo hình chiếu phẳng) về tỉ lệ độ dài thật của đoạn
    const geoLen = this.geom(best.edge).reduce((s, p, i, a) => (i ? s + Math.hypot((p[1] - a[i - 1][1]) * kx, (p[0] - a[i - 1][0]) * ky) : 0), 0);
    best.frac = geoLen ? best.along / geoLen : 0;
    return best;
  }

  /**
   * Lối từ một điểm ra mạng đường xe chạy được.
   * @returns {{edge}} điểm nằm ngay mặt đường xe chạy (snap), hoặc
   *          {{nodes: [{v, d, parts}]}} các đầu hẻm gần nhất: v giao lộ, d số mét đi trong hẻm, parts các đoạn hẻm (từ điểm ra đường), hoặc null.
   */
  access(lat, lng) {
    const any = this.snap(lat, lng, 600);
    if (!any) return null;
    const tr = this.snap(lat, lng, 600, true);
    if (this.truck[any.edge]) return { edge: any };
    if (tr && (tr.dist <= NEAR_ROAD || tr.dist <= any.dist + 5)) return { edge: tr };
    // Đi trong hẻm (không phân biệt chiều) tới các giao lộ của mạng đường xe chạy
    const E = this.E, e0 = any.edge, L0 = this.len(e0);
    const D = new Map(), P = new Map(), done = new Set();
    const heap = new Heap();
    const put = (v, d, code) => { if (!(D.get(v) <= d)) { D.set(v, d); P.set(v, code); heap.push(d, v); } };
    put(E[e0 * 7], L0 * any.frac, -3);
    put(E[e0 * 7 + 1], L0 * (1 - any.frac), -2);
    const nodes = [];
    while (heap.size && nodes.length < 8) {
      const v = heap.pop();
      if (done.has(v)) continue;
      done.add(v);
      const d = D.get(v);
      if (d > 2500 || (nodes.length && d > nodes[0].d + 250)) break;
      if (this.truckNode[v]) {
        const parts = [];
        for (let x = v; ;) {
          const code = P.get(x);
          if (code === -2) { parts.push({ edge: e0, dir: 0, f0: any.frac, f1: 1 }); break; }
          if (code === -3) { parts.push({ edge: e0, dir: 1, f0: any.frac, f1: 0 }); break; }
          const e = code >> 1, dir = code & 1;
          parts.push({ edge: e, dir, f0: dir, f1: 1 - dir });
          x = dir === 0 ? E[e * 7] : E[e * 7 + 1];
        }
        nodes.push({ v, d, parts: parts.reverse() });
        continue;
      }
      for (let i = this.adjStart[v]; i < this.adjStart[v + 1]; i++) {
        const code = this.adj[i], e = code >> 1;
        const w = code & 1 ? E[e * 7] : E[e * 7 + 1];
        if (!done.has(w)) put(w, d + this.len(e), code);
      }
    }
    if (nodes.length) return { nodes, snap: any };
    return tr ? { edge: tr } : null;
  }

  /**
   * Tính tuyến cho xe chữa cháy từ điểm A tới điểm B.
   * @returns {{coords, length, time, steps, against, walk}} hoặc null nếu không tìm được.
   *   against: các quãng ngược chiều (chỉ có khi không còn tuyến đúng chiều nào).
   *   walk: đoạn đi bộ, kéo vòi từ chỗ dừng xe tới điểm đến {coords, dist, name} (null nếu điểm đến ngay mặt đường).
   */
  route(from, to) {
    const a = this.snap(from.lat, from.lng, 600, true); // đường lớn gần xe nhất
    const B = this.access(to.lat, to.lng);
    if (!a || !B) return null;
    return this.search(a, B, from, to, false) || this.search(a, B, from, to, true);
  }

  /** Tìm tuyến ngắn nhất từ a tới B. wrongWay: có cho đi ngược chiều không. */
  search(a, B, from, to, wrongWay) {
    const b = B.edge;
    // m: chỉ đi một phần đoạn (đầu và cuối tuyến); dưới 5 m là sai số vị trí, không tính là ngược chiều
    const cost = (e, dir, m) => { const c = this.cost(e, dir, m); return c.against && !wrongWay && !(m < 5) ? Infinity : c.w; };
    const E = this.E;
    const nv = this.nv;
    const dist = new Float64Array(nv).fill(Infinity);
    const prev = new Int32Array(nv).fill(-1); // mã đoạn*2+hướng dùng để tới giao lộ
    const heap = new Heap();
    const tLat = b ? b.lat : to.lat, tLng = b ? b.lng : to.lng;
    const h = (v) => haversine(this.V[v * 2], this.V[v * 2 + 1], tLat, tLng) * 0.999;

    // Xuất phát: từ điểm A trên đoạn a.edge đi về 2 đầu của đoạn
    const seed = (v, c, code) => { if (c < dist[v]) { dist[v] = c; prev[v] = code; heap.push(c + h(v), v); } };
    const la = this.len(a.edge);
    seed(E[a.edge * 7 + 1], cost(a.edge, 0, la * (1 - a.frac)), -2); // -2: xuất phát, đi xuôi
    seed(E[a.edge * 7], cost(a.edge, 1, la * a.frac), -3); // -3: xuất phát, đi ngược

    // Đích: từ 2 đầu của đoạn b.edge đi vào điểm B, hoặc dừng ở một đầu hẻm rồi kéo vòi
    const endCost = new Map();
    const setEnd = (v, w, x) => { if (!endCost.has(v) || endCost.get(v).w > w) endCost.set(v, { w, ...x }); };
    if (b) {
      const lb = this.len(b.edge);
      setEnd(E[b.edge * 7], cost(b.edge, 0, lb * b.frac), { dir: 0 });
      setEnd(E[b.edge * 7 + 1], cost(b.edge, 1, lb * (1 - b.frac)), { dir: 1 });
    } else for (const n of B.nodes) setEnd(n.v, n.d * WALK_COST, { node: n });
    let best = Infinity, bestEnd = -1;
    // Cùng một đoạn: đi thẳng từ A tới B trên đoạn đó
    let direct = null;
    if (b && a.edge === b.edge) {
      const dir = b.frac >= a.frac ? 0 : 1;
      const m = this.len(a.edge) * Math.abs(b.frac - a.frac);
      direct = best = m < SAME_SPOT ? m : cost(a.edge, dir, m);
    }
    const done = new Uint8Array(nv);
    while (heap.size) {
      const v = heap.pop();
      if (done[v]) continue;
      done[v] = 1;
      if (dist[v] + h(v) >= best) break;
      const en = endCost.get(v);
      if (en && dist[v] + en.w < best) { best = dist[v] + en.w; bestEnd = v; direct = null; }
      for (let i = this.adjStart[v]; i < this.adjStart[v + 1]; i++) {
        const code = this.adj[i];
        const e = code >> 1, dir = code & 1;
        if (!this.truck[e]) continue;
        const w = dir === 0 ? E[e * 7 + 1] : E[e * 7];
        if (done[w]) continue;
        const c = dist[v] + cost(e, dir);
        if (c < dist[w]) { dist[w] = c; prev[w] = code; heap.push(c + h(w), w); }
      }
    }
    if (best === Infinity) return null;

    // Dựng lại tuyến: danh sách các phần {edge, dir, from(0..1), to(0..1)}
    const parts = [];
    let endNode = null;
    if (direct != null) {
      parts.push({ edge: a.edge, dir: b.frac >= a.frac ? 0 : 1, f0: a.frac, f1: b.frac });
    } else {
      const en = endCost.get(bestEnd);
      if (en.node) endNode = en.node;
      else parts.push({ edge: b.edge, dir: en.dir, f0: en.dir, f1: b.frac });
      let v = bestEnd;
      for (;;) {
        const code = prev[v];
        if (code === -2) { parts.push({ edge: a.edge, dir: 0, f0: a.frac, f1: 1 }); break; }
        if (code === -3) { parts.push({ edge: a.edge, dir: 1, f0: a.frac, f1: 0 }); break; }
        const e = code >> 1, dir = code & 1;
        parts.push({ edge: e, dir, f0: dir === 0 ? 0 : 1, f1: dir === 0 ? 1 : 0 });
        v = dir === 0 ? E[e * 7] : E[e * 7 + 1];
      }
      parts.reverse();
    }
    const r = this.build(parts, from, to);
    const stop = r.coords[r.coords.length - 1];
    r.end = stop;
    r.startGap = a.dist; // vị trí xuất phát cách đường lớn bao nhiêu mét
    r.walk = endNode ? this.walkFrom(endNode, to, B.snap) : (b.dist > NEAR_ROAD ? { coords: [stop, [to.lat, to.lng]], dist: b.dist, name: '' } : null);
    r.endGap = r.walk ? r.walk.dist : b.dist;
    return r;
  }

  /** Đoạn đi bộ, kéo vòi: từ đầu hẻm vào tới điểm đến. */
  walkFrom(node, to, snap) {
    const coords = [];
    for (const p of node.parts) for (const q of this.slice(p.edge, p.f0, p.f1)) coords.push(q); // từ điểm đến → đầu hẻm
    coords.reverse();
    if (snap.dist > 3) coords.push([to.lat, to.lng]);
    let name = '';
    for (let i = node.parts.length - 1; i >= 0 && !name; i--) name = this.name(node.parts[i].edge); // tên hẻm ngay chỗ dừng xe
    return { coords, dist: node.d + snap.dist, name };
  }

  /** Cắt hình dạng đoạn e từ tỉ lệ f0 tới f1 (theo chiều đi). */
  slice(e, f0, f1) {
    const g = this.geom(e);
    const cum = [0];
    for (let k = 1; k < g.length; k++) cum.push(cum[k - 1] + haversine(g[k - 1][0], g[k - 1][1], g[k][0], g[k][1]));
    const total = cum[cum.length - 1] || 1;
    const at = (f) => {
      const d = f * total;
      let k = 1;
      while (k < g.length - 1 && cum[k] < d) k++;
      const t = cum[k] === cum[k - 1] ? 0 : (d - cum[k - 1]) / (cum[k] - cum[k - 1]);
      return { k, p: [g[k - 1][0] + t * (g[k][0] - g[k - 1][0]), g[k - 1][1] + t * (g[k][1] - g[k - 1][1])] };
    };
    const A = at(Math.min(f0, f1)), B = at(Math.max(f0, f1));
    const pts = [A.p];
    for (let k = A.k; k < B.k; k++) pts.push(g[k]);
    pts.push(B.p);
    return f1 < f0 ? pts.reverse() : pts;
  }

  build(parts, from, to) {
    const coords = [];
    const segs = []; // mỗi phần: {name, start(m), end(m), against, round}
    let total = 0, time = 0;
    for (const p of parts) {
      const pts = this.slice(p.edge, p.f0, p.f1);
      let L = 0;
      for (let k = 1; k < pts.length; k++) L += haversine(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1]);
      if (L < 0.5 && parts.length > 1) continue;
      const c = this.cost(p.edge, p.dir, L);
      const f = this.flags(p.edge);
      segs.push({ name: this.name(p.edge), start: total, end: total + L, against: c.against, round: !!(f & 32), from: coords.length ? coords.length - 1 : 0 });
      for (const q of pts) if (!coords.length || q[0] !== coords[coords.length - 1][0] || q[1] !== coords[coords.length - 1][1]) coords.push(q);
      total += L; time += c.t;
    }
    if (coords.length === 1) coords.push([...coords[0]]); // đã ở ngay chỗ dừng xe
    const cum = [0];
    for (let k = 1; k < coords.length; k++) cum.push(cum[k - 1] + haversine(coords[k - 1][0], coords[k - 1][1], coords[k][0], coords[k][1]));
    return {
      coords, cum, length: total, time, segs,
      steps: makeSteps(coords, cum, segs),
      // Đoạn ngược chiều rất ngắn (< 25 m) thường chỉ là cắt ngang dải phân cách ở giao lộ → không cảnh báo
      against: mergeRuns(segs.filter((s) => s.against)).filter((x) => x.end - x.start >= 25),
      from, to,
    };
  }
}

/** Gộp các đoạn liền nhau thành từng quãng {start, end, name} (m tính từ đầu tuyến). */
function mergeRuns(list) {
  const out = [];
  for (const s of list) {
    const last = out[out.length - 1];
    if (last && s.start - last.end < 1) { last.end = s.end; if (!last.name) last.name = s.name; } else out.push({ start: s.start, end: s.end, name: s.name });
  }
  return out;
}

/* ---------------- Hướng dẫn từng chặng ---------------- */
const roadName = (n) => n || 'đường không tên';
function turnWord(a) {
  const x = Math.abs(a);
  const side = a > 0 ? 'phải' : 'trái';
  if (x < 25) return null;
  if (x < 60) return { type: 'slight', side, text: `Chếch ${side}` };
  if (x < 150) return { type: 'turn', side, text: `Rẽ ${side}` };
  return { type: 'uturn', side, text: 'Quay đầu' };
}
/** Hướng đi tại điểm k trên tuyến, lấy trên một quãng ~15 m để tránh nhiễu hình vẽ. */
function headingAt(coords, cum, k, back) {
  const target = back ? cum[k] - 15 : cum[k] + 15;
  let j = k;
  if (back) { while (j > 0 && cum[j] > target) j--; return bearing(coords[j][0], coords[j][1], coords[k][0], coords[k][1]); }
  while (j < coords.length - 1 && cum[j] < target) j++;
  return bearing(coords[k][0], coords[k][1], coords[j][0], coords[j][1]);
}

/** Khóa so sánh tên đường: bỏ chữ “Đường”/“Cầu” ở đầu (cầu trên cùng tuyến đường), không phân biệt hoa thường. */
const nameKey = (n) => String(n || '').toLowerCase().replace(/^(đường|cầu)\s+/, '').trim();

function makeSteps(coords, cum, segs) {
  for (const s of segs) s.key = nameKey(s.name);
  const steps = [];
  const first = segs[0];
  steps.push({ at: 0, type: 'depart', text: `Đi theo ${roadName(first && first.name)}`, name: first ? first.name : '' });
  for (let i = 1; i < segs.length; i++) {
    const p = segs[i - 1], s = segs[i];
    if (s.round && p.round) continue;
    const k = s.from;
    if (k <= 0 || k >= coords.length - 1) continue;
    const ang = ((headingAt(coords, cum, k, false) - headingAt(coords, cum, k, true) + 540) % 360) - 180;
    const t = turnWord(ang);
    if (s.round && !p.round) {
      steps.push({ at: s.start, type: 'roundabout', side: 'phải', text: 'Vào vòng xoay', name: s.name });
      continue;
    }
    if (p.round && !s.round) {
      steps.push({ at: s.start, type: 'exit', side: 'phải', text: `Ra khỏi vòng xoay, vào ${roadName(s.name)}`, name: s.name });
      continue;
    }
    if (s.key === p.key && !t) continue;
    if (s.key === p.key && t && t.type === 'slight') continue;
    if (!t) {
      if (s.key && p.key && s.key !== p.key) steps.push({ at: s.start, type: 'straight', text: `Đi tiếp vào ${s.name}`, name: s.name });
      continue;
    }
    steps.push({ at: s.start, type: t.type, side: t.side, text: `${t.text}${s.name ? ' vào ' + s.name : ''}`, name: s.name });
  }
  steps.push({ at: cum[cum.length - 1], type: 'arrive', text: 'Đến nơi' });
  // Gộp các chặng quá sát nhau (< 12 m) để khung chỉ hướng khỏi nhảy liên tục; chặng không tên ngay trước một chặng khác (< 60 m) cũng bỏ
  return steps.filter((s, i) => {
    if (i === 0 || s.type === 'arrive' || !steps[i + 1]) return true;
    const gap = steps[i + 1].at - s.at;
    if (steps[i + 1].type === 'arrive') return true;
    if (gap <= 12) return false;
    return !(!s.name && gap < 60);
  });
}
