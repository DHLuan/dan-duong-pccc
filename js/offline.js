// Lưu bản đồ và phần mềm vào điện thoại để dùng khi mất sóng (chỉ bản điện thoại trên GitHub Pages).
// - Tệp bản đồ (~38 MB) tải một lần, giữ trong bộ nhớ của trình duyệt; mở lại đọc ngay trên máy, không tốn dung lượng mạng.
// - Các tệp khác (mã, phông chữ, biểu tượng) bỏ vào cùng kho với sw.js.
const KHO_BAN_DO = 'dan-duong-ban-do';
const KHO = 'dan-duong-v1'; // trùng tên kho trong sw-dien-thoai.js

export const supported = () => 'caches' in window && window.isSecureContext;

async function savedEntry() {
  if (!supported()) return null;
  const kho = await caches.open(KHO_BAN_DO);
  const keys = await kho.keys();
  return keys.length ? { kho, req: keys[0], res: await kho.match(keys[0]) } : null;
}
/** Bản đồ đã lưu trên máy: {blob, ver} hoặc null. */
export async function savedMap() {
  try {
    const x = await savedEntry();
    return x && x.res ? { blob: await x.res.blob(), ver: x.res.headers.get('x-phien-ban') || '' } : null;
  } catch { return null; }
}

async function fileList() {
  const r = await fetch('tep.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error('Không tải được danh sách tệp');
  return r.json();
}
/** 'chua' chưa lưu · 'cu' đã lưu nhưng có bản đồ mới hơn · 'moi' đã lưu bản mới nhất. */
export async function state() {
  const x = await savedEntry().catch(() => null);
  if (!x || !x.res) return 'chua';
  try { return (await fileList()).ban_do.phien_ban === x.res.headers.get('x-phien-ban') ? 'moi' : 'cu'; } catch { return 'moi'; }
}

/** Tải và lưu tất cả. onProgress(0..1). */
export async function save(onProgress = () => {}) {
  const t = await fileList();
  const total = t.ban_do.dung_luong + t.tep.reduce((s, x) => s + x[1], 0);
  let done = 0;
  const add = (n) => { done += n; onProgress(Math.min(1, done / total)); };
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // Phần mềm, phông chữ, biểu tượng
  const kho = await caches.open(KHO);
  const queue = [['./', 0], ['manifest.webmanifest', 0], ['du-lieu.enc.json', 0], ['tep.json', 0], ...t.tep];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let x = queue.shift(); x; x = queue.shift()) {
      const url = new URL(x[0], document.baseURI).href;
      const r = await fetch(url);
      if (!r.ok) throw new Error('Không tải được ' + x[0]);
      await kho.put(url, r);
      add(x[1]);
    }
  }));

  // Bản đồ
  const url = new URL(t.ban_do.tep, document.baseURI).href;
  const old = await savedEntry();
  if (!old || !old.res || old.res.headers.get('x-phien-ban') !== t.ban_do.phien_ban) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok || !r.body) throw new Error('Không tải được bản đồ');
    const rd = r.body.getReader(), parts = [];
    for (;;) {
      const { done: end, value } = await rd.read();
      if (end) break;
      parts.push(value);
      add(value.length);
    }
    const blob = new Blob(parts, { type: 'application/octet-stream' });
    if (blob.size !== t.ban_do.dung_luong) throw new Error('Tải bản đồ chưa đủ, hãy thử lại');
    const store = await caches.open(KHO_BAN_DO);
    await store.put(url, new Response(blob, { headers: { 'content-type': 'application/octet-stream', 'x-phien-ban': t.ban_do.phien_ban } }));
  }
  onProgress(1);
}

export async function remove() { await caches.delete(KHO_BAN_DO); }
