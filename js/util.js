// Tiện ích dùng chung (không phụ thuộc DOM khi nạp module, để có thể kiểm thử bằng Node).

export const LOAI = {
  tru: 'Trụ nước chữa cháy',
  be: 'Bể nước',
  ho: 'Hồ, ao',
  song: 'Sông, kênh, rạch',
  khac: 'Nguồn nước khác',
};
export const KIEU = { '': 'Không rõ', noi: 'Trụ nổi', am: 'Trụ âm' };
/** Tình trạng. color: màu nhãn (chữ + dấu tròn trong danh sách); mk: màu trụ trên bản đồ. */
export const TT = {
  tot: { label: 'Hoạt động tốt', short: 'Tốt', icon: '✓', color: '#0aac23', mk: '#d7261e' },
  yeu: { label: 'Yếu nước', short: 'Yếu', icon: '!', color: '#fbb315', mk: '#fbb315' },
  hong: { label: 'Hư hỏng', short: 'Hỏng', icon: '✕', color: '#374151', mk: '#374151' },
  chua_kt: { label: 'Chưa kiểm tra', short: 'Chưa KT', icon: '?', color: '#8c8c8c', mk: '#8c8c8c' },
};
export const TT_ORDER = ['tot', 'yeu', 'hong', 'chua_kt'];
export const TRAFFIC = {
  hem_nho: { label: 'Hẻm nhỏ – xe chữa cháy không vào được', short: 'Hẻm nhỏ', color: '#6a4ce2', sym: 'H' },
  han_che: { label: 'Hạn chế tải trọng / chiều cao', short: 'Hạn chế', color: '#f47230', sym: 'T' },
  un_tac: { label: 'Điểm thường xuyên ùn tắc', short: 'Ùn tắc', color: '#e24d8b', sym: 'Ù' },
  thi_cong: { label: 'Công trình thi công / rào chắn', short: 'Thi công', color: '#d28e05', sym: 'C' },
  tap_ket: { label: 'Điểm tập kết, đỗ xe chữa cháy', short: 'Tập kết', color: '#257de0', sym: 'P' },
  khac: { label: 'Lưu ý khác', short: 'Khác', color: '#00a888', sym: '!' },
};
export const VU_VIEC = { chay: 'Cháy', no: 'Nổ', cnch: 'Cứu nạn, cứu hộ', dien_tap: 'Diễn tập', khac: 'Khác' };

/** Nguồn nước còn dùng được (không hư hỏng). */
export const usable = (s) => s.tinh_trang !== 'hong';

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function normalize(v) {
  return String(v ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371008.8;
  const r = (d) => (d * Math.PI) / 180;
  const dLat = r(lat2 - lat1);
  const dLng = r(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Hướng từ điểm 1 tới điểm 2 (8 hướng). */
export function bearingText(lat1, lng1, lat2, lng2) {
  const r = (d) => (d * Math.PI) / 180;
  const y = Math.sin(r(lng2 - lng1)) * Math.cos(r(lat2));
  const x = Math.cos(r(lat1)) * Math.sin(r(lat2)) - Math.sin(r(lat1)) * Math.cos(r(lat2)) * Math.cos(r(lng2 - lng1));
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const names = ['Bắc', 'Đông Bắc', 'Đông', 'Đông Nam', 'Nam', 'Tây Nam', 'Tây', 'Tây Bắc'];
  return names[Math.round(deg / 45) % 8];
}

export function fmtDist(m) {
  if (m == null || !isFinite(m)) return '';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 2 : 1).replace('.', ',')} km`;
}

export function fmtDate(iso) {
  if (!iso) return '';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso);
}

export function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())} ${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export function todayStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function localDateTimeValue(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Số tháng kể từ ngày (YYYY-MM-DD) đến nay. */
export function monthsSince(dateStr, now = new Date()) {
  if (!dateStr) return Infinity;
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d)) return Infinity;
  return (now - d) / (30.44 * 24 * 3600 * 1000);
}
export const isOverdue = (s, months) => monthsSince(s.ngay_kiem_tra) > months;

export const addr = (s) => [s.so_nha, s.duong].filter(Boolean).join(' ');
export const fullAddr = (s) => addr(s) + (s.phuong ? `, P. ${s.phuong}` : '');
/** Tên gọi của nguồn nước trên giao diện: địa chỉ; chưa có địa chỉ thì lấy loại. */
export const nameOf = (s) => addr(s) || LOAI[s.loai] || 'Nguồn nước';

const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
export const cmp = (a, b) => collator.compare(String(a ?? ''), String(b ?? ''));

export function gmapsPoint(lat, lng) {
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
}
export function gmapsDir(lat, lng, origin) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving${origin ? `&origin=${origin[0]},${origin[1]}` : ''}`;
}

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function statusPill(tt) {
  const t = TT[tt] || TT.chua_kt;
  return `<span class="pill ${esc(tt)}"><i aria-hidden="true">${t.icon}</i>${t.label}</span>`;
}
