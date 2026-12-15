// Tìm tọa độ từ địa chỉ nhập vào.
// Thứ tự ưu tiên: tọa độ/link Google Maps → địa chỉ trùng trụ đã biết → kết quả chính xác tới số nhà
// hoặc địa điểm (Esri, Photon/OpenStreetMap, Goong nếu có khóa) → nội suy theo số nhà của các trụ đã biết
// trên cùng tuyến đường → chỉ xác định được tuyến đường.
// Lưu ý: không dùng nominatim.openstreetmap.org vì nhiều mạng cơ quan chặn tên miền openstreetmap.org.
import { normalize, haversine } from './util.js';

const clean = (s) => ' ' + normalize(s)
  .replace(/\bthang tam\b/g, 'thang 8')
  .replace(/\bcmt\s+8\b/g, 'cmt8')
  .replace(/[^a-z0-9/]+/g, ' ')
  .trim() + ' ';

/** Nhận tọa độ "10.78, 106.68" hoặc link Google Maps. */
export function parseCoordinates(q) {
  const s = String(q || '').trim();
  const pats = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /@(-?\d+\.\d+),\s*(-?\d+\.\d+)/,
    /[?&](?:q|query|ll|destination|center)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i,
    /^\s*\(?\s*(-?\d{1,3}\.\d+)\s*[,;\s]\s*(-?\d{1,3}\.\d+)\s*\)?\s*$/,
  ];
  for (const re of pats) {
    const m = s.match(re);
    if (!m) continue;
    let lat = parseFloat(m[1]), lng = parseFloat(m[2]);
    if (Math.abs(lat) > 90 && Math.abs(lng) <= 90) [lat, lng] = [lng, lat];
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
  }
  return null;
}

function streetIndex(sources) {
  const map = new Map();
  for (const s of sources) {
    if (!s.duong) continue;
    const key = clean(s.duong).trim();
    if (!map.has(key)) map.set(key, { name: s.duong, key, items: [] });
    map.get(key).items.push(s);
  }
  const acr = new Map();
  for (const st of map.values()) {
    const a = st.key.split(' ').filter(Boolean).map((w) => (/^\d+$/.test(w) ? w : w[0])).join('');
    if (a.length >= 3) acr.set(a, acr.has(a) ? null : st); // null = trùng viết tắt, bỏ qua
  }
  return { streets: [...map.values()], acr };
}

export function matchStreet(q, sources) {
  const idx = streetIndex(sources);
  const nq = clean(q);
  let best = null;
  for (const st of idx.streets) {
    const i = nq.indexOf(' ' + st.key + ' ');
    if (i >= 0 && (!best || st.key.length > best.st.key.length)) best = { st, start: i + 1, end: i + 1 + st.key.length };
  }
  if (!best) {
    let pos = 1;
    for (const t of nq.trim().split(' ')) {
      const st = idx.acr.get(t);
      if (st) { best = { st, start: pos, end: pos + t.length }; break; }
      pos += t.length + 1;
    }
  }
  return best ? { ...best, nq } : null;
}

function houseFrom(m) {
  const before = m.nq.slice(0, m.start).trim();
  const after = m.nq.slice(m.end).trim();
  let h = before.match(/(\d+[a-z]?(?:\/\d+[a-z]?)*)(?:\s+bis)?\s*(?:duong|d)?\s*$/);
  if (!h) h = after.match(/^(?:so\s*)?(\d+[a-z]?(?:\/\d+[a-z]?)*)/);
  return h ? h[1] : null;
}

/** Số nhà "thuần" (40, 78A, 222Bis, 392-394) → số chính; địa chỉ hẻm/khu → null. */
function plainNo(so) {
  const m = normalize(so).match(/^(\d+)\s*[a-z]?(?:\s*bis)?(?:\s*-\s*\d+[a-z]?)?$/);
  return m ? Number(m[1]) : null;
}

/** Ước tính vị trí theo số nhà, dựa trên các trụ nước đã biết trên cùng tuyến đường. */
export function localEstimate(q, sources) {
  const m = matchStreet(q, sources);
  if (!m) return null;
  const st = m.st;
  const house = houseFrom(m);
  if (!house) return { street: st.name, house: null };
  const hn = house.replace(/\s+/g, '');
  const exact = st.items.find((s) => normalize(s.so_nha).replace(/\s+/g, '') === hn);
  if (exact) {
    return { lat: exact.lat, lng: exact.lng, street: st.name, house, label: `${exact.so_nha} ${st.name}`, note: 'Trùng địa chỉ một trụ nước đã biết', precision: 'exact', source: 'local' };
  }
  const N = parseInt(house, 10);
  const pts = st.items.map((s) => ({ s, n: plainNo(s.so_nha) })).filter((p) => p.n != null);
  if (!pts.length || !isFinite(N)) return { street: st.name, house };
  const same = pts.filter((p) => p.n % 2 === N % 2);
  const use = (same.length >= 2 ? same : pts).sort((a, b) => a.n - b.n);
  let lo = null, hi = null;
  for (const p of use) {
    if (p.n <= N) lo = p;
    if (p.n >= N && !hi) hi = p;
  }
  let lat, lng, note, precision;
  if (lo && hi) {
    const t = hi.n === lo.n ? 0 : (N - lo.n) / (hi.n - lo.n);
    lat = lo.s.lat + t * (hi.s.lat - lo.s.lat);
    lng = lo.s.lng + t * (hi.s.lng - lo.s.lng);
    note = hi.n === lo.n ? `Cạnh trụ nước số ${lo.s.so_nha} ${st.name}` : `Ước tính giữa số ${lo.s.so_nha} và số ${hi.s.so_nha} theo dữ liệu trụ nước`;
    precision = haversine(lo.s.lat, lo.s.lng, hi.s.lat, hi.s.lng) < 800 ? 'approx' : 'rough';
  } else {
    const p = lo || hi;
    lat = p.s.lat; lng = p.s.lng;
    note = `Ước tính thô: gần số ${p.s.so_nha} (ngoài dải số nhà đã biết) – nên kéo chỉnh lại trên bản đồ`;
    precision = 'rough';
  }
  if (house.includes('/')) note += ' · địa chỉ trong hẻm, vị trí thực có thể lệch';
  return { lat, lng, street: st.name, house, label: `${house.toUpperCase()} ${st.name}`, note, precision, source: 'local' };
}

export function bboxOf(sources, pad = 0.012) {
  if (!sources.length) return null;
  let a = 90, b = -90, c = 180, d = -180;
  for (const s of sources) { a = Math.min(a, s.lat); b = Math.max(b, s.lat); c = Math.min(c, s.lng); d = Math.max(d, s.lng); }
  return { south: a - pad, north: b + pad, west: c - pad, east: d + pad };
}
const inBox = (box) => (r) => !box || (r.lat >= box.south && r.lat <= box.north && r.lng >= box.west && r.lng <= box.east);

// Bỏ phần "phường…, quận…, TP…" ở cuối để dịch vụ bản đồ không bị nhiễu.
const stripArea = (q) => q.replace(/,?\s*(phường|p\.|quận|q\.|khu vực|tp\.?|thành phố|hồ chí minh|hcm|việt nam)\b.*$/i, '').trim() || q;
const dropDuong = (s) => String(s || '').trim().replace(/^(đường|đ\.)\s+/i, '');

/** Có thời hạn chờ để một dịch vụ chậm không làm treo việc tìm kiếm. */
async function fetchJson(url, signal, ms = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const onAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

const ESRI = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer';
const ESRI_PREC = {
  PointAddress: 'house', Subaddress: 'house', StreetAddress: 'approx', StreetAddressExt: 'approx',
  POI: 'place', StreetInt: 'place', StreetName: 'street',
};

/** Esri ArcGIS: có dữ liệu số nhà ở TP.HCM (VD: 260A Điện Biên Phủ). */
async function esri(q, box, signal) {
  const p = new URLSearchParams({
    f: 'json', singleLine: `${stripArea(q)}, Hồ Chí Minh`, countryCode: 'VNM', maxLocations: '6',
    outFields: 'Addr_type,PlaceName,StAddr,Nbrhd,City', langCode: 'VI',
  });
  if (box) p.set('searchExtent', `${box.west},${box.south},${box.east},${box.north}`);
  const j = await fetchJson(`${ESRI}/findAddressCandidates?${p}`, signal);
  return (j.candidates || [])
    .filter((c) => c.score >= 75 && ESRI_PREC[c.attributes.Addr_type])
    .map((c) => {
      const a = c.attributes;
      const first = a.Addr_type === 'POI' ? [a.PlaceName, dropDuong(a.StAddr)].filter(Boolean).join(', ') : dropDuong(a.StAddr) || c.address.split(',')[0];
      return {
        lat: c.location.y, lng: c.location.x,
        label: [first, a.City].filter(Boolean).join(', '),
        note: 'Theo bản đồ Esri', precision: ESRI_PREC[a.Addr_type], source: 'esri',
      };
    });
}

/** Photon (dữ liệu OpenStreetMap): mạnh về tên địa điểm, hẻm, chung cư, bệnh viện… */
async function photon(q, local, box, signal) {
  const p = new URLSearchParams({ q: stripArea(q), limit: '6', lang: 'default' }); // tên gốc tiếng Việt
  if (box) p.set('bbox', `${box.west},${box.south},${box.east},${box.north}`);
  const j = await fetchJson(`https://photon.komoot.io/api/?${p}`, signal);
  const house = local && local.house ? normalize(local.house).replace(/\s+/g, '') : '';
  return (j.features || []).map((f) => {
    const x = f.properties;
    const [lng, lat] = f.geometry.coordinates;
    const isRoad = x.osm_key === 'highway' && x.type === 'street';
    let precision = isRoad ? 'street' : x.housenumber ? 'house' : x.type === 'house' ? 'place' : 'street';
    let note = 'Theo bản đồ OpenStreetMap';
    // "Hẻm 225 Nguyễn Đình Chiểu" nằm ngay cạnh nhà số 225 → dùng làm vị trí ước tính khá tốt.
    const hem = isRoad && house && normalize(x.name || '').match(/^hem\s+(\S+)/);
    if (hem && hem[1].replace(/\s+/g, '') === house) { precision = 'approx'; note = 'Theo vị trí hẻm cùng số nhà (OpenStreetMap)'; }
    const first = x.housenumber && x.street ? `${x.name && x.name !== x.street ? x.name + ', ' : ''}${x.housenumber} ${x.street}` : (x.name || x.street || '');
    return { lat, lng, label: [first, x.district].filter(Boolean).join(', '), note, precision, source: 'osm' };
  });
}

async function goong(q, key, signal) {
  const r = await fetch(`https://rsapi.goong.io/geocode?address=${encodeURIComponent(q + ', Hồ Chí Minh')}&api_key=${encodeURIComponent(key)}`, { signal });
  if (!r.ok) throw new Error('Goong ' + r.status);
  const j = await r.json();
  return (j.results || []).slice(0, 5).map((x) => ({
    lat: x.geometry.location.lat, lng: x.geometry.location.lng,
    label: x.formatted_address, note: 'Theo bản đồ Goong', precision: 'house', source: 'goong',
  }));
}

function dedupe(list, meters) {
  const out = [];
  for (const c of list) if (!out.some((o) => haversine(o.lat, o.lng, c.lat, c.lng) < meters)) out.push(c);
  return out;
}

/**
 * @returns {Promise<Array<{lat,lng,label,note,precision,source}>>}
 */
export async function geocode(q, { sources, goongKey, signal } = {}) {
  const coord = parseCoordinates(q);
  if (coord) return [{ ...coord, label: `${coord.lat.toFixed(6)}, ${coord.lng.toFixed(6)}`, note: 'Tọa độ nhập trực tiếp', precision: 'exact', source: 'coord' }];
  const local = localEstimate(q, sources);
  const box = bboxOf(sources);
  // Nếu nhận ra tên đường viết tắt (CMT8, NĐC…) thì gửi tên đầy đủ cho dịch vụ bản đồ.
  const full = local && local.street ? `${local.house ? local.house + ' ' : ''}${local.street}` : q;
  const tasks = [esri(full, box, signal), photon(full, local, box, signal)];
  if (goongKey) tasks.push(goong(full, goongKey, signal));
  const settled = await Promise.allSettled(tasks);
  if (signal && signal.aborted) return [];
  // Lọc kết quả "đoán bừa": phải khớp phần lớn từ khóa; có số nhà mà địa điểm lại mang số nhà khác → bỏ.
  const qt = clean(stripArea(full)).trim().split(' ').filter((t) => t.length >= 2 || /\d/.test(t));
  const hm = local && local.house ? local.house : (clean(stripArea(q)).match(/^\s*(?:so\s+)?(\d+[a-z]?(?:\/\d+[a-z]?)*)\s/) || [])[1];
  const remote = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).filter(inBox(box))
    .filter((r) => { const L = clean(r.label); return !qt.length || qt.filter((t) => L.includes(` ${t} `)).length / qt.length >= 0.6; })
    .filter((r) => !(hm && r.precision !== 'street' && !clean(r.label).includes(` ${hm} `)));
  const rank = { house: 0, place: 1, approx: 2, street: 4 };
  remote.sort((a, b) => rank[a.precision] - rank[b.precision]);
  const out = [];
  if (local && local.precision === 'exact') out.push(local);
  out.push(...remote.filter((r) => r.precision === 'house' || r.precision === 'place' || r.precision === 'approx'));
  if (local && local.lat != null && local.precision !== 'exact') out.push(local);
  out.push(...dedupe(remote.filter((r) => r.precision === 'street'), 250).slice(0, 3));
  return dedupe(out, 15).slice(0, 8);
}

/** Gợi ý địa chỉ từ tọa độ: Esri (có số nhà), dự phòng Photon. */
export async function reverseGeocode(lat, lng) {
  try {
    const p = new URLSearchParams({ f: 'json', location: `${lng},${lat}`, langCode: 'VI', featureTypes: 'PointAddress,StreetAddress' });
    const j = await fetchJson(`${ESRI}/reverseGeocode?${p}`);
    const a = j.address;
    if (a && (a.Address || a.ShortLabel)) {
      const full = a.Address || a.ShortLabel;
      const so = a.AddNum || '';
      const duong = dropDuong(so && full.startsWith(so) ? full.slice(so.length) : full);
      return { so_nha: so, duong, khu_vuc: a.City || a.Neighborhood || '' };
    }
  } catch { /* thử dịch vụ dự phòng */ }
  try {
    const j = await fetchJson(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&limit=1&lang=default`);
    const x = (j.features && j.features[0] && j.features[0].properties) || {};
    return { so_nha: x.housenumber || '', duong: dropDuong(x.street || (x.osm_key === 'highway' ? x.name : '') || ''), khu_vuc: x.district || '' };
  } catch {
    throw new Error('Không tra được địa chỉ (kiểm tra kết nối Internet)');
  }
}

export const PRECISION_TEXT = {
  exact: 'Vị trí chính xác',
  house: 'Chính xác tới số nhà',
  place: 'Theo tên địa điểm',
  approx: 'Vị trí ước tính',
  rough: 'Ước tính thô – nên kiểm tra lại',
  street: 'Chỉ xác định được tuyến đường',
};
