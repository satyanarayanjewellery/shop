(() => {
  const root = document.documentElement;
  const button = document.getElementById('customer-theme-toggle');
  const meta = document.querySelector('meta[name="theme-color"]');
  const dark = () => root.classList.contains('theme-dark');
  const paintToggle = () => {
    if (!button) return;
    const isDark = dark();
    const target = isDark ? 'light' : 'dark';
    button.setAttribute('aria-label', `Switch to ${target} theme`);
    button.setAttribute('title', `Switch to ${target} theme`);
    button.setAttribute('aria-pressed', String(isDark));
    button.querySelector('.theme-toggle-icon').textContent = isDark ? '☀' : '☾';
    button.querySelector('.theme-toggle-label').textContent = isDark ? 'Light' : 'Dark';
    if (meta) meta.setAttribute('content', isDark ? '#070506' : '#F7F6F2');
  };
  paintToggle();
  button?.addEventListener('click', () => {
    root.classList.toggle('theme-dark');
    try { localStorage.setItem('sj-customer-theme', dark() ? 'dark' : 'light'); } catch { /* Theme still works for this visit when storage is unavailable. */ }
    paintToggle();
    document.dispatchEvent(new Event('customer-theme-change'));
  });
})();
