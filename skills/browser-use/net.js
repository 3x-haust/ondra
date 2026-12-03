(() => {
  if (window.__browseNet) return;
  const s = (window.__browseNet = { open: 0 });
  const done = () => { s.open = Math.max(0, s.open - 1); };
  const f = window.fetch;
  if (f) {
    const wrapped = function (...a) {
      s.open++;
      return f.apply(this, a).finally(done);
    };
    wrapped.toString = () => f.toString();
    window.fetch = wrapped;
  }
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...a) {
    s.open++;
    this.addEventListener("loadend", done, { once: true });
    return send.apply(this, a);
  };
  XMLHttpRequest.prototype.send.toString = () => send.toString();
})();
