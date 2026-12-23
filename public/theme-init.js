(() => {
  try {
    const theme = localStorage.getItem('booknest.theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    if (localStorage.getItem('booknest.sidebarCollapsed') === '1') document.documentElement.dataset.sidebar = 'collapsed';
  } catch {
    /* 本地存储不可用时使用默认主题与展开侧栏 */
  }
  try {
    const params = new URLSearchParams(location.search);
    if (params.get('float') === '1') {
      // 浮窗阅读页：首帧即按浮窗模式渲染，并还原上次保存的浮窗底色与不透明度
      document.documentElement.dataset.floatWindow = '1';
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem('booknest.float') || 'null'); } catch { saved = null; }
      const bg = /^#[0-9a-f]{6}$/i.test(saved?.bg || '') ? saved.bg.toLowerCase() : '#fbf7ef';
      const opacity = Math.min(1, Math.max(0.35, Number(saved?.opacity) || 0.88));
      const r = parseInt(bg.slice(1, 3), 16), g = parseInt(bg.slice(3, 5), 16), b = parseInt(bg.slice(5, 7), 16);
      document.documentElement.style.setProperty('--float-bg-rgb', `${r} ${g} ${b}`);
      document.documentElement.style.setProperty('--float-opacity', String(Math.round(opacity * 100) / 100));
      document.documentElement.dataset.floatTone = (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.52 ? 'dark' : 'light';
    } else if (window.desktopLibrary?.windowControls) {
      // 桌面端自绘窗口控制键融入顶栏，首帧标记避免拖拽区与按钮闪动
      document.documentElement.dataset.desktopWindow = '1';
    }
  } catch {
    /* 忽略无效的查询参数 */
  }
})();
