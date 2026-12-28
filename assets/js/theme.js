// 外观背景：纯白 / 纯黑 / 跟随系统
// 偏好存在 localStorage；实际生效主题写到 <html data-theme="light|dark">，CSS 按此变量切换。
const TKEY = 'tilian-theme';

export const THEME_OPTIONS = [
  { value: 'system', label: '跟随系统', icon: 'device' },
  { value: 'light', label: '纯白', icon: 'sun' },
  { value: 'dark', label: '纯黑', icon: 'moon' },
];

export function getThemePref() {
  try {
    const v = localStorage.getItem(TKEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch (err) { /* 隐私模式等场景读不到，按跟随系统处理 */ }
  return 'system';
}

function systemDark() {
  // Android 壳里用原生配置判断系统深浅色（WebView 的 prefers-color-scheme 不一定跟随系统）
  const bridge = window.TilianNative;
  if (bridge && typeof bridge.isSystemDark === 'function') {
    try { return !!bridge.isSystemDark(); } catch (err) { /* 走兜底 */ }
  }
  return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

export function resolveTheme(pref = getThemePref()) {
  if (pref === 'system') return systemDark() ? 'dark' : 'light';
  return pref === 'dark' ? 'dark' : 'light';
}

export function applyTheme(pref = getThemePref()) {
  const resolved = resolveTheme(pref);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePref = pref;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#000000' : '#FFFFFF');
  try {
    const bridge = window.TilianNative;
    if (bridge && typeof bridge.setTheme === 'function') bridge.setTheme(resolved);
  } catch (err) { /* 网页版没有原生壳 */ }
  return resolved;
}

export function setThemePref(pref) {
  try { localStorage.setItem(TKEY, pref); } catch (err) { /* ignore */ }
  return applyTheme(pref);
}

export function initTheme() {
  applyTheme();
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { if (getThemePref() === 'system') applyTheme(); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }
  // 原生壳里系统深浅色变化时（onConfigurationChanged）回调
  window.__tilianSyncSystemTheme = () => { if (getThemePref() === 'system') applyTheme(); };
}