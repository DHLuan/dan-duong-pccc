// Bản đồ nền lưu ngay trên máy: dữ liệu OpenStreetMap cắt riêng TP.HCM (public/map/tphcm.pmtiles),
// vẽ bằng MapLibre (mã nguồn mở). Không gọi tới máy chủ bản đồ nào bên ngoài, mất mạng vẫn xem được.
// Cập nhật dữ liệu: chạy  node tools/tai-ban-do.mjs
// Dùng chung cho bản đồ trên máy tính (qua Leaflet) và trang dẫn đường trên điện thoại.

/** Thư mục gốc của phần mềm (public/), đúng cả khi đặt trong thư mục con. */
const ROOT = new URL('..', import.meta.url).href;

/** Giấy phép dữ liệu OpenStreetMap (ODbL) yêu cầu ghi nguồn. */
export const LOCAL_ATTR = 'Dữ liệu &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

function script(src) {
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = ROOT + src;
    s.onload = ok;
    s.onerror = () => fail(new Error('Không tải được ' + src));
    document.head.appendChild(s);
  });
}
function css(href) {
  if (document.querySelector(`link[data-src="${href}"]`)) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = ROOT + href;
  l.dataset.src = href;
  document.head.appendChild(l);
}

let glReady = null;
/** Nạp MapLibre + đọc tệp .pmtiles (chỉ nạp khi cần, ~1,7 MB). */
export function loadGL() {
  if (!glReady) {
    glReady = (async () => {
      css('vendor/maplibre/maplibre-gl.css');
      const [ml] = await Promise.all([
        import('../vendor/maplibre/maplibre-gl.mjs'),
        script('vendor/pmtiles/pmtiles.js'),
        script('vendor/protomaps/basemaps.js'),
      ]);
      window.maplibregl = ml;
      const protocol = new window.pmtiles.Protocol();
      ml.addProtocol('pmtiles', protocol.tile);
      return ml;
    })().catch((e) => { glReady = null; throw e; });
  }
  return glReady;
}

let leafletReady = null;
/** Thêm lớp MapLibre vào Leaflet (bản đồ trên máy tính). */
export function loadLeafletGL() {
  if (!leafletReady) {
    leafletReady = loadGL().then(() => (window.L.maplibreGL ? null : script('vendor/maplibre/leaflet-maplibre-gl.js')))
      .catch((e) => { leafletReady = null; throw e; });
  }
  return leafletReady;
}

/** Màu: tương phản rõ hơn bản gốc để hẻm nhỏ dễ thấy (đường trắng viền xám, đường lớn vàng như bản đồ quen dùng). */
function flavor(b) {
  return {
    ...b.namedFlavor('light'),
    background: '#f1efe9', earth: '#f1efe9', buildings: '#d6cfc2', pedestrian: '#ebe7dd',
    water: '#9fd6f0', park_a: '#d3e9cb', park_b: '#b9e2ad',
    minor_service_casing: '#c6bfb3', minor_casing: '#c6bfb3',
    minor_service: '#ffffff', minor_a: '#ffffff', minor_b: '#ffffff', other: '#ffffff',
    link_casing: '#dcb870', link: '#fde9b0',
    major_casing_early: '#dcb870', major_casing_late: '#dcb870', major: '#fde293',
    highway_casing_early: '#e09a4c', highway_casing_late: '#e09a4c', highway: '#f8c26b',
    bridges_minor: '#ffffff', bridges_major: '#fde293', bridges_minor_casing: '#c6bfb3', bridges_major_casing: '#dcb870',
    roads_label_minor: '#59524b', roads_label_major: '#3d3833',
    subplace_label: '#9a9086', subplace_label_halo: '#f1efe9',
    address_label_halo: '#f1efe9',
  };
}

/** Bớt hoặc chỉnh vài lớp của kiểu bản đồ Protomaps cho hợp công việc chữa cháy. */
function tune(layers) {
  const drop = new Set([
    'boundaries_country', 'boundaries', // ranh giới quốc gia: không cần trong phạm vi thành phố
    'water_label_ocean', 'earth_label_islands', // tên biển, đảo: không hiện (phạm vi chỉ trong TP.HCM)
  ]);
  return layers.filter((l) => !drop.has(l.id)).map((l) => {
    // Số nhà hiện sớm hơn (bản gốc chỉ hiện khi phóng rất to)
    if (l.id === 'address_label') return { ...l, minzoom: 16.5, paint: { ...l.paint, 'text-color': '#7a6a58' } };
    // Tên khu phố: nhỏ, nhạt, không viết hoa để khỏi lấn tên đường
    if (l.id === 'places_subplace') {
      return {
        ...l, maxzoom: 16.5,
        layout: { ...l.layout, 'text-transform': 'none', 'text-letter-spacing': 0, 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10, 15, 12] },
      };
    }
    // Quán xá, cửa hàng: chỉ hiện khi phóng to để bản đồ đỡ rối
    if (l.id === 'pois') return { ...l, minzoom: 15.5 };
    return l;
  });
}

/** Biểu tượng không có trong bộ hình → dùng hình trong suốt (tránh cảnh báo, không ảnh hưởng hiển thị). */
export function quietMissingIcons(m) {
  const blank = (id) => { if (!m.hasImage(id)) m.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) }); };
  // MapLibre 6: hàm xử lý được gọi trước khi báo lỗi; bản cũ hơn chỉ có sự kiện styleimagemissing
  if (typeof m.setMissingStyleImageResolver === 'function') m.setMissingStyleImageResolver(async (id) => blank(id));
  else m.on('styleimagemissing', (e) => blank(e.id));
}

/** Kiểu bản đồ (style) MapLibre dùng dữ liệu trên máy. */
export function localStyle() {
  const b = window.basemaps;
  const layers = tune(b.layers('osm', flavor(b), { lang: 'vi' }));
  return {
    version: 8,
    glyphs: ROOT + 'map/fonts/{fontstack}/{range}.pbf',
    sprite: ROOT + 'map/sprites/light',
    sources: {
      osm: { type: 'vector', url: 'pmtiles://' + ROOT + 'map/tphcm.pmtiles', attribution: LOCAL_ATTR },
    },
    layers,
  };
}
