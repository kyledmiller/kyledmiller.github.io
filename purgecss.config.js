module.exports = {
  content: ["_site/**/*.html", "_site/**/*.js"],
  css: ["_site/assets/css/*.css"],
  output: "_site/assets/css/",
  skippedContentGlobs: ["_site/assets/**/*.html"],
  // The work map's scripts build some class names from parts (wm-rt-f0, wm-rt-s1, ...), which
  // PurgeCSS can't see, so keep every rule that mentions a work-map class.
  safelist: { greedy: [/^wm-/] },
};
