/* Shared resident header. Keep account nodes and page handlers intact. */
(() => {
  const apply = () => {
    // Payment pages render their shell asynchronously in React.
    if (/^\/(myparking|upload-slip)(\/|$)/.test(location.pathname)) {
      const shell = document.querySelector('header');
      if (shell) shell.setAttribute('data-resident-header', '');
    }
    document.querySelectorAll('[data-resident-header]').forEach(header => {
    if (header.dataset.headerReady) return;
    const brand = header.querySelector('a[href="/"], a[href="https://pattra8.com/"]');
    if (!brand) return;
    header.dataset.headerReady = 'true';
    if (header.parentElement.classList.contains('wrap')) {
      header.parentElement.before(header);
    }
    header.classList.add('pattra-resident-header');
    brand.className = 'pattra-resident-brand';
    brand.setAttribute('aria-label', 'Pattra Villa 8 — กลับหน้าแรก');
    brand.innerHTML = '<span class="pattra-resident-wordmark">Pattra Villa 8</span><span class="pattra-resident-subtitle">Resident Services</span>';
  });
  };
  const addStylesheet = href => {
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = href;
    document.head.appendChild(link);
  };
  // A page that links the stylesheet itself has no late restyle, and brings
  // its own fonts. Everyone else gets both from here.
  if (!document.querySelector('link[href*="/assets/resident-header.css"]')) {
    addStylesheet('/assets/resident-header.css?v=20261224');
    addStylesheet('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@700&family=IBM+Plex+Sans+Thai:wght@400;500&display=swap');
  }
  apply();
  new MutationObserver(apply).observe(document.body, {childList:true, subtree:true});
})();
