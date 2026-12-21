let reviveJS = #"""
(() => {
  const light = !!document.getElementById("__browse_light");
  const jobs = [];
  const visit = (root) => {
    for (const el of root.querySelectorAll("*")) {
      const kind = el.localName;
      if (kind === "img") {
        if (el.complete && !el.naturalWidth) {
          if (el.getAttribute("src")) jobs.push(() => (el.src = el.getAttribute("src")));
          else if (el.srcset) jobs.push(() => (el.srcset = el.getAttribute("srcset")));
        }
      } else if (kind === "video" || kind === "audio") {
        if (el.error || el.networkState === 3) jobs.push(() => el.load());
      } else if (light && el.style && el.offsetWidth >= 40 && el.offsetHeight >= 40) {
        const image = getComputedStyle(el).backgroundImage;
        if (/url\("?https?:/.test(image)) {
          jobs.push(() => {
            el.style.backgroundImage = "none";
            void getComputedStyle(el).backgroundImage;
            el.style.backgroundImage = image;
          });
        }
      }
      if (el.shadowRoot) visit(el.shadowRoot);
      if (kind === "iframe" && el.contentDocument) visit(el.contentDocument);
    }
  };
  visit(document);
  for (const job of jobs) job();
  return jobs.length;
})()
"""#
