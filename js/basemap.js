// Bản đồ nền lưu ngay trên máy: dữ liệu OpenStreetMap cắt riêng TP.HCM (public/map/tphcm.pmtiles),
// vẽ bằng MapLibre (mã nguồn mở). Không gọi tới máy chủ bản đồ nào bên ngoài, mất mạng vẫn xem được.
// Cập nhật dữ liệu: chạy  node tools/tai-ban-do.mjs
// Dùng chung cho bản đồ trên máy tính (qua Leaflet) và trang dẫn đường trên điện thoại.

/** Thư mục gốc của phần mềm (public/), đúng cả khi đặt trong thư mục con. */
const ROOT = new URL('..', import.meta.url).href;

/** Vùng có số nhà đã lọc (map/so-nha.json, tạo bằng tools/tao-so-nha.mjs): trùng vùng dữ liệu dẫn đường.
 *  Trong vùng này bỏ số nhà gốc của bản đồ (nhiều số sai trong hẻm), hiện số nhà đã lọc; ngoài vùng vẫn hiện số gốc. */
const VUNG_SO_NHA = { south: 10.71, west: 106.61, north: 10.85, east: 106.75 };
const VUNG_POLY = (() => { const { south: s, west: w, north: n, east: e } = VUNG_SO_NHA; return { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }; })();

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
let protocol = null;
const MAP_URL = ROOT + 'map/tphcm.pmtiles';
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
      protocol = new window.pmtiles.Protocol();
      ml.addProtocol('pmtiles', protocol.tile);
      return ml;
    })().catch((e) => { glReady = null; throw e; });
  }
  return glReady;
}

/** Dùng tệp bản đồ đã lưu trong máy (Blob) thay vì đọc qua mạng. Gọi sau loadGL, trước khi tạo bản đồ. */
export function useMapBlob(blob) {
  protocol.add(new window.pmtiles.PMTiles({
    getKey: () => MAP_URL,
    getBytes: async (offset, length) => ({ data: await blob.slice(offset, offset + length).arrayBuffer() }),
  }));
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
function flavor(b, dark) {
  if (dark) {
    // Ban đêm: nền xanh đen, đường sáng dần theo cấp, chữ đủ sáng để đọc trong cabin tối
    return {
      ...b.namedFlavor('dark'),
      background: '#1a2230', earth: '#1a2230', buildings: '#232e3f', pedestrian: '#1e2836', industrial: '#1c2532', hospital: '#2a2733', school: '#232a3a',
      water: '#123a5c', park_a: '#18332b', park_b: '#1a3a2e', wood_a: '#18332b', wood_b: '#18332b',
      minor_service_casing: '#141b26', minor_casing: '#141b26', link_casing: '#141b26',
      other: '#33415a', minor_service: '#33415a', minor_a: '#3b4b66', minor_b: '#3b4b66',
      link: '#5a5640', major: '#6b6240', major_casing_early: '#141b26', major_casing_late: '#141b26',
      highway: '#8a6a3a', highway_casing_early: '#141b26', highway_casing_late: '#141b26',
      bridges_minor: '#3b4b66', bridges_major: '#6b6240', bridges_link: '#5a5640', bridges_highway: '#8a6a3a',
      bridges_minor_casing: '#0f1520', bridges_major_casing: '#0f1520', bridges_link_casing: '#0f1520', bridges_highway_casing: '#0f1520',
      roads_label_minor: '#b9c4d6', roads_label_minor_halo: '#141b26', roads_label_major: '#e6ebf3', roads_label_major_halo: '#141b26',
      subplace_label: '#7f8da3', subplace_label_halo: '#1a2230', city_label: '#9aa7bb', city_label_halo: '#1a2230', address_label_halo: '#1a2230',
      railway: '#3a4658',
    };
  }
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
function tune(layers, dark) {
  const drop = new Set([
    'boundaries_country', 'boundaries', // ranh giới quốc gia: không cần trong phạm vi thành phố
    'water_label_ocean', 'earth_label_islands', // tên biển, đảo: không hiện (phạm vi chỉ trong TP.HCM)
  ]);
  return layers.filter((l) => !drop.has(l.id)).flatMap((l) => {
    // Số nhà hiện sớm hơn (bản gốc chỉ hiện khi phóng rất to). Trong vùng đã lọc: dùng số nhà đã lọc thay cho số gốc.
    if (l.id === 'address_label') {
      const paint = { ...l.paint, 'text-color': dark ? '#8b99ad' : '#7a6a58' };
      return [
        { ...l, minzoom: 16.5, filter: ['all', ['==', ['get', 'kind'], 'address'], ['!', ['within', VUNG_POLY]]], paint },
        { id: 'so_nha', type: 'symbol', source: 'sonha', minzoom: 16.5, layout: { ...l.layout, 'text-field': ['get', 's'] }, paint },
      ];
    }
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
export function localStyle({ dark = false } = {}) {
  const b = window.basemaps;
  const layers = tune(b.layers('osm', flavor(b, dark), { lang: 'vi' }), dark);
  return {
    version: 8,
    glyphs: ROOT + 'map/fonts/{fontstack}/{range}.pbf',
    sprite: ROOT + 'map/sprites/light',
    sources: {
      osm: { type: 'vector', url: 'pmtiles://' + MAP_URL, attribution: LOCAL_ATTR },
      sonha: { type: 'geojson', data: ROOT + 'map/so-nha.json' },
    },
    layers,
  };
}

/** Đổi màu bản đồ đang mở sang ngày / đêm, giữ nguyên các lớp trụ nước, tuyến đường đã vẽ. */
export function setMapTheme(map, dark) {
  for (const l of localStyle({ dark }).layers) {
    if (!map.getLayer(l.id)) continue;
    for (const [k, v] of Object.entries(l.paint || {})) map.setPaintProperty(l.id, k, v, { validate: false });
  }
}
