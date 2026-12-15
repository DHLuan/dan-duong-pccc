// Chạy nền cho bản điện thoại (công cụ xuất chép thành sw.js): giữ bản đã tải để mở được khi sóng yếu, mất sóng.
// - Trang, mã, dữ liệu trụ: luôn hỏi bản mới trước, quá 4 giây không có thì dùng bản đã lưu.
// - Thư viện, phông chữ, ảnh trụ (đã khóa): ít đổi nên dùng bản đã lưu trước.
// - Tệp bản đồ .pmtiles: trang tự lo (đọc từng đoạn, hoặc đọc bản đã “Lưu bản đồ”), không đi qua đây.
const KHO = 'dan-duong-v1';
const CHO_MS = 4000;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

async function mangTruoc(req) {
  const kho = await caches.open(KHO);
  const khoa = req.mode === 'navigate' ? new URL('./', self.registration.scope).href : req;
  const mang = fetch(req).then((r) => { if (r.ok) kho.put(khoa, r.clone()); return r; });
  mang.catch(() => {}); // lỗi mạng xử lý bên dưới
  const cu = await kho.match(khoa, { ignoreSearch: req.mode === 'navigate' });
  if (!cu) return mang;
  const het = new Promise((ok) => setTimeout(() => ok(null), CHO_MS));
  const r = await Promise.race([mang.catch(() => null), het]);
  return r && r.ok ? r : cu;
}
async function khoTruoc(req) {
  const kho = await caches.open(KHO);
  const cu = await kho.match(req);
  if (cu) return cu;
  const r = await fetch(req);
  if (r.ok) kho.put(req, r.clone());
  return r;
}

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || req.headers.has('range') || url.pathname.endsWith('.pmtiles')) return;
  const lau = /\/(vendor|anh|map\/fonts|map\/sprites)\//.test(url.pathname);
  e.respondWith(lau ? khoTruoc(req) : mangTruoc(req));
});
