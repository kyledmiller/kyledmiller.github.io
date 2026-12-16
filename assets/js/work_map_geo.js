// /work/ page: the map view. Registers itself with work_map.js (see the note at the top there).
//
// What it draws
//   • Your positions: filled dots in the theme color, labelled.
//   • Collaborators' institutions (each project's collaborator_institutions): gray rings.
//   • Collaboration lines, for the current phase only: from each project's home institution to its
//     collaborator institutions. Faint at rest; darker when you hover a line, either end, or a
//     project card, or select a project/place. Each time a phase is shown (clicked or played)
//     the map clears and the phase builds up again, its lines drawing outward from home.
//   • Conferences (data.conferences): ochre diamonds in their phase; during a phase's build-up each
//     arrives last, with a dashed line from the place I worked from. The legend entry toggles them.
// Phases: a single phase shows only its own places, with its collaborators labelled;
// "All" shows every place.
// Places outside the US get a small inset to the right of the US map, at the bottom.
(function () {
  "use strict";

  const US_W = 975; // map space for the lower 48
  const H = 610;
  const INSET = 150; // inset box size, for places outside the US
  const PAD = 12;
  const MS = 650; // transition length
  const OUT = 250; // the last phase fading out before a build-up
  const PATH_BEND = -0.15;
  const TRIP_BEND = 0.12; // dashed lines to conferences: a gentler bow // dotted lines between my places bow the other way from collaboration lines
  const STEP_FAINT = 0.35; // their opacity once drawn
  const TRIP_FAINT = 0.55; // dashed lines to conferences, once drawn
  const CONF_REST = 0.7; // conference diamonds, once landed (full strength while popping in or hot)

  (window.WorkMapViews = window.WorkMapViews || []).push(function mapView(el, ctx) {
    const d3 = window.d3;
    const topojson = window.topojson;
    if (!d3 || !topojson) return null; // libraries failed to load: the rest of the page still works

    const { data, inst, pos, people, phases, esc, years } = ctx;
    const root = el.closest("#work-map");
    const dur = ctx.reduceMotion ? 0 : MS;

    const fig = document.createElement("figure");
    fig.className = "wm-map";
    fig.innerHTML = `
      <figcaption class="wm-legend">
        <span><svg width="14" height="14" aria-hidden="true"><circle class="wm-pt-mine" cx="7" cy="7" r="5"/></svg>My positions</span>
        <span><svg width="14" height="14" aria-hidden="true"><circle class="wm-pt-collab" cx="7" cy="7" r="2.7"/></svg>Collaborators' institutions</span>
        <span><svg width="22" height="10" aria-hidden="true"><line class="wm-link" x1="1" y1="5" x2="21" y2="5"/></svg>Collaboration</span>
        ${(data.conferences || []).length ? `<button type="button" class="wm-legend-toggle" aria-pressed="true" title="Show or hide conferences"><svg width="14" height="14" aria-hidden="true"><path class="wm-conf-mark" d="M7 3.5L10.5 7L7 10.5L3.5 7Z"/></svg>Conferences <span class="wm-legend-count"></span></button>` : ""}
      </figcaption>
      <div class="wm-map-frame">
        <svg role="img" aria-labelledby="wm-map-desc" viewBox="0 0 ${US_W + 10 + INSET + PAD} ${H}"><desc id="wm-map-desc"></desc></svg>
        <div class="wm-tip" role="tooltip" hidden></div>
      </div>`;
    el.appendChild(fig);
    const svg = d3.select(fig).select(".wm-map-frame > svg");
    const tip = fig.querySelector(".wm-tip");
    const frame = fig.querySelector(".wm-map-frame");

    let ready = false;
    let latest = null;
    let drawn = null; // things computed once the geometry is in
    const hover = { projects: [], places: [], institution: null, link: null, venue: null }; // what the pointer is over (places: a hovered position's)
    const flashing = new Set(); // projects just revealed during a build-up (briefly emphasized)
    // Leaving a dot or line waits a moment before clearing, so gliding between neighbours
    // swaps the tooltip instead of hiding and re-showing it (and re-placing every label).
    let leaveTimer = 0;
    function hoverOn(target, html, key, id) {
      clearTimeout(leaveTimer);
      hover.institution = key === "institution" ? id : null;
      hover.link = key === "link" ? id : null;
      hover.venue = key === "venue" ? id : null;
      showTip(target, html);
      emphasize();
      ctx.highlightProjects?.(projectsUnder(key, id));
    }
    // The projects behind a hovered place, line or conference (this phase's), for the cards and papers.
    function projectsUnder(key, id) {
      const s = latest || { phase: "all" };
      if (key === "link") return [...(drawn.gLinks.selectAll("g").data().find((l) => l.key === id)?.projects || [])];
      if (key === "venue") {
        const v = drawn.venues.find((v) => v.id === id);
        return v ? [...new Set(ctx.conferencesIn(s.phase).filter((c) => v.confs.includes(c)).flatMap((c) => c.projects))] : [];
      }
      return ctx
        .projectsIn(s.phase)
        .filter((p) => p.institution === id || p.collaborator_institutions.includes(id) || p.people.some((pid) => people[pid]?.institution === id))
        .map((p) => p.id);
    }
    function hoverOff() {
      clearTimeout(leaveTimer);
      leaveTimer = setTimeout(() => {
        hideTip();
        hover.institution = hover.link = hover.venue = null;
        emphasize();
        ctx.highlightProjects?.([]);
      }, 120);
    }
    // u = SVG units per screen pixel, kept up to date on resize. mu / tu: the same, scaled to my labels'
    // and collaborators' text (designed at 12 and 11 px; now larger, see textSizes).
    const current = { u: 1, mu: 1, tu: 1, sized: false };
    // Label sizes in px, matching work_map.css: rem-based, so they follow the reader's text size, and
    // collaborators one step larger on a narrow map (phones), where 1 CSS px is physically small.
    const NARROW_MAP = 500; // px
    function textSizes(narrow, f) {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      return { mine: (f * rem * 13) / 16, collab: (f * rem * (narrow ? 13 : 12.5)) / 16 };
    }
    // How much the browser enlarges page text beyond its CSS size. Phone browsers apply the phone's
    // text-size setting (Chrome's text scaling, Firefox's font inflation) to HTML text but not to SVG
    // text, so the map labels would stay small while everything around them grows. Two measures,
    // the larger wins: the same word at the same CSS size as HTML and as (unscaled) SVG text, for
    // enlargement the browser folds into the computed font size; and nearby visible HTML text's
    // laid-out width against what its computed font size gives, for enlargement applied at layout.
    const canvas2d = document.createElement("canvas").getContext("2d");
    const probe = document.createElement("div");
    probe.className = "wm-probe";
    probe.setAttribute("aria-hidden", "true");
    probe.innerHTML = `<span>Hamburgefonstiv</span><svg width="1" height="1"><text>Hamburgefonstiv</text></svg>`;
    fig.appendChild(probe);
    function textInflation() {
      const html = probe.querySelector("span").getBoundingClientRect().width;
      const svgW = probe.querySelector("text").getComputedTextLength();
      let f = svgW > 20 ? html / svgW : 1;
      const probes = [document.querySelector(".wm-caption p"), ...fig.querySelectorAll(".wm-legend span")];
      probes.forEach((el) => {
        const node = el && [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim().length > 3);
        if (!node) return;
        const range = document.createRange();
        range.selectNodeContents(node);
        const shown = [...range.getClientRects()].reduce((w, r) => w + r.width, 0);
        const cs = getComputedStyle(el);
        canvas2d.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const expected = canvas2d.measureText(node.textContent).width;
        if (expected > 20 && shown) f = Math.max(f, shown / expected);
      });
      return f < 1.1 ? 1 : Math.min(f, 2.5); // ignore rounding and font-loading noise
    }
    // Open the page with #debug to see the numbers behind the map's text size under the map
    // (for checking a device the emulators don't match).
    function debugReadout(u, f) {
      const svgEl = fig.querySelector("svg[viewBox]");
      const lab = fig.querySelector(".wm-pt-label");
      const cap = document.querySelector(".wm-caption p");
      const r1 = (v) => Math.round(v * 100) / 100;
      const box = (el) => (el ? r1(el.getBoundingClientRect().height) : null);
      const lines = {
        ua: navigator.userAgent,
        innerWidth,
        dpr: devicePixelRatio,
        vvScale: window.visualViewport ? r1(visualViewport.scale) : null,
        rem: getComputedStyle(document.documentElement).fontSize,
        svgClientWidth: svgEl.clientWidth,
        svgRectWidth: r1(svgEl.getBoundingClientRect().width),
        viewBox: svgEl.getAttribute("viewBox"),
        u: r1(u),
        f: r1(f),
        cssU: svgEl.style.getPropertyValue("--u"),
        cssUt: svgEl.style.getPropertyValue("--ut"),
        probeHtml: r1(probe.querySelector("span").getBoundingClientRect().width),
        probeSvg: r1(probe.querySelector("text").getComputedTextLength()),
        labelText: lab?.textContent,
        labelFontSize: lab && getComputedStyle(lab).fontSize,
        labelScreenH: box(lab),
        labelBBoxH: lab && r1(lab.getBBox().height),
        captionFontSize: cap && getComputedStyle(cap).fontSize,
        captionScreenH: box(cap),
        isNarrow: fig.classList.contains("is-narrow"),
      };
      let pre = fig.querySelector(".wm-debug");
      if (!pre) {
        pre = document.createElement("pre");
        pre.className = "wm-debug";
        pre.style.cssText = "white-space: pre-wrap; font-size: 12px; margin: 0.5rem 0; padding: 0.5rem; border: 1px solid; user-select: all;";
        fig.appendChild(pre);
      }
      pre.textContent = Object.entries(lines)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n");
    }
    let prevPhase = null;
    let shownVenues = new Set(); // conference venues currently on the map
    // Conferences shown or not (legend toggle, remembered).
    let confsOn = localStorage.getItem("wm-conferences") !== "off";
    const toggle = fig.querySelector(".wm-legend-toggle");
    if (toggle) {
      toggle.setAttribute("aria-pressed", String(confsOn));
      toggle.addEventListener("click", () => {
        confsOn = !confsOn;
        localStorage.setItem("wm-conferences", confsOn ? "on" : "off");
        toggle.setAttribute("aria-pressed", String(confsOn));
        if (ready && latest) update(latest);
      });
    }

    const loaded = Promise.all([root.dataset.geoUs, root.dataset.geoWorld].map((u) => fetch(u).then((r) => r.json())))
      .then(([us, world]) => {
        drawn = draw(us, world);
        ready = true;
        if (latest) update(latest, true);
      })
      .catch((err) => {
        console.warn("work map: could not load map outlines", err);
        fig.remove();
      });

    // ---------------------------------------------------------------- layout

    function draw(us, world) {
      const states = topojson.feature(us, us.objects.states).features.filter((f) => !["02", "15", "60", "66", "69", "72", "78"].includes(f.id));
      const projection = d3.geoAlbersUsa().fitExtent([[PAD, PAD], [US_W - PAD, H - PAD]], { type: "FeatureCollection", features: states });
      const path = d3.geoPath(projection);

      // Where each institution sits (geo = true position). Outside the US → inset for its country.
      // xy = where it's drawn: the same, except places that would overlap on screen get fanned out.
      const countries = topojson.feature(world, world.objects.countries).features;
      const geo = {};
      const xy = {};
      const insets = [];
      // Alaska and Hawaii get an inset of their own state (the main map is the lower 48 only).
      const farStates = topojson.feature(us, us.objects.states).features.filter((f) => ["02", "15"].includes(f.id));
      const lower48 = ([lon, lat]) => lon > -128 && lat > 23 && lat < 50;
      function place(id, ll) {
        const p = projection(ll);
        if (p && lower48(ll)) return (geo[id] = p);
        const near = (list) => list.find((c) => d3.geoContains(c, ll)) || d3.least(list, (c) => d3.geoDistance(d3.geoCentroid(c), ll));
        const country = p ? near(farStates) : near(countries);
        let box = insets.find((b) => b.country === country);
        if (!box) {
          // Other countries stack up from the bottom of a column right of the US (clear of the
          // crowded Northeast); Alaska/Hawaii sit in the empty Pacific corner at the bottom left,
          // as on most US maps.
          const k = insets.filter((b) => !!b.far === !!p).length;
          box = p ? { country, far: true, x: PAD + k * (INSET + 12), y: H - INSET - PAD } : { country, x: US_W + 10, y: H - INSET - PAD - k * (INSET + 12) };
          box.projection = d3.geoMercator().fitExtent([[box.x + 12, box.y + 26], [box.x + INSET - 12, box.y + INSET - 10]], country);
          insets.push(box);
        }
        geo[id] = box.projection(ll);
      }
      data.institutions.forEach((i) => place(i.id, [i.lon, i.lat]));
      // Conference venues: conferences in the same city share one diamond (virtual ones go by where
      // their lat/lon puts them).
      const cityOf = (c) => (/virtual/i.test(c.location) ? `${c.lat.toFixed(2)},${c.lon.toFixed(2)}` : c.location);
      const venues = [...d3.group(data.conferences || [], cityOf).values()].map((list) => ({
        id: `venue-${list[0].id}`,
        location: list[0].location,
        confs: list,
        venue: true,
        mine: false,
      }));
      venues.forEach((v) => place(v.id, [v.confs[0].lon, v.confs[0].lat]));
      const venueOf = Object.fromEntries(venues.flatMap((v) => v.confs.map((c) => [c.id, v.id])));

      const width = insets.some((b) => !b.far) ? US_W + 10 + INSET + PAD : US_W;
      svg.attr("viewBox", `0 0 ${width} ${H}`);

      const base = svg.append("g").attr("class", "wm-base");
      base.selectAll("path").data(states).join("path").attr("class", "wm-land").attr("d", path);
      insets.forEach((b) => {
        const g = base.append("g");
        g.append("rect").attr("class", "wm-inset").attr("x", b.x).attr("y", b.y).attr("width", INSET).attr("height", INSET).attr("rx", 6);
        g.append("path").attr("class", "wm-land").attr("d", d3.geoPath(b.projection)(b.country));
        g.append("text").attr("class", "wm-inset-label").attr("x", b.x + 8).attr("y", b.y + 16).text(b.country.properties.name);
      });

      const gLinks = svg.append("g").attr("class", "wm-links");
      const gPath = svg.append("g").attr("class", "wm-path"); // dotted line from one of my places to the next
      const gTrip = svg.append("g").attr("class", "wm-trips"); // dashed lines out to conferences
      const gConf = svg.append("g").attr("class", "wm-confs");
      const gPts = svg.append("g").attr("class", "wm-pts");
      const gRing = svg.append("g").attr("class", "wm-rings"); // circles over hovered projects' home places

      const mine = new Set(data.positions.map((p) => p.institution));
      // Collaborators first so my places (and their labels) draw on top.
      const pts = data.institutions
        .filter((i) => geo[i.id])
        .map((i) => ({ ...i, mine: mine.has(i.id) }))
        .sort((a, b) => a.mine - b.mine);

      // Points: a big invisible hit area, the mark, and (for my places) a label.
      const pt = gPts
        .selectAll("g")
        .data(pts, (d) => d.id)
        .join("g")
        .attr("class", (d) => `wm-pt ${d.mine ? "is-mine" : "is-collab"}`)
        .attr("tabindex", 0)
        .attr("role", "button")
        .attr("aria-label", (d) => `${d.name}, ${d.location}`)
        .style("opacity", 0);
      pt.append("circle").attr("class", "wm-hit");
      pt.append("circle").attr("class", (d) => (d.mine ? "wm-pt-mine" : "wm-pt-collab"));
      pt.filter((d) => d.mine)
        .append("text")
        .attr("class", "wm-pt-label")
        .text((d) => d.short);
      // Collaborator labels: hidden until hovered or during playback. A label set further out gets a
      // thin leader line back to its dot.
      pt.filter((d) => !d.mine).append("line").attr("class", "wm-leader");
      pt.filter((d) => !d.mine)
        .append("text")
        .attr("class", "wm-pt-label wm-pt-label-collab")
        .text((d) => d.short);

      // Conference diamonds: hit area, the mark, and a count where several share a venue.
      const cf = gConf
        .selectAll("g")
        .data(venues, (d) => d.id)
        .join("g")
        .attr("class", "wm-conf")
        .attr("tabindex", 0)
        .attr("role", "button")
        .attr("aria-label", (d) => `${d.confs.map((c) => c.name).join("; ")}, ${d.location}`)
        .style("opacity", 0);
      cf.append("circle").attr("class", "wm-hit");
      cf.append("path").attr("class", "wm-conf-mark");
      cf.append("text").attr("class", "wm-conf-count");

      // Fan out places closer than MIN_PX on screen (e.g. Yale and Oxylus in New Haven). My own
      // places stay put (two of mine in one town stack, north on top, labels clear of each other) and
      // collaborators circle around them; otherwise the group circles its centre, keeping each place's
      // rough direction.
      const MIN_PX = 13;
      function fanOut(u) {
        const min = MIN_PX * u;
        const all = [...pts, ...venues]; // venues move aside like collaborators
        const parent = Object.fromEntries(all.map((d) => [d.id, d.id]));
        const find = (id) => (parent[id] === id ? id : (parent[id] = find(parent[id])));
        all.forEach((a, i) =>
          all.slice(i + 1).forEach((b) => {
            if (Math.hypot(geo[a.id][0] - geo[b.id][0], geo[a.id][1] - geo[b.id][1]) < min) parent[find(a.id)] = find(b.id);
          })
        );
        const groups = d3.group(all, (d) => find(d.id));
        groups.forEach((members) => {
          members.forEach((d) => (xy[d.id] = geo[d.id]));
          if (members.length < 2) return;
          const fixed = members.filter((d) => d.mine);
          if (fixed.length > 1) {
            const fx = d3.mean(fixed, (d) => geo[d.id][0]);
            const fy = d3.mean(fixed, (d) => geo[d.id][1]);
            const gap = Math.max(1.15 * min, 13.5 * current.mu); // room for their labels, one above the other
            [...fixed]
              .sort((a, b) => geo[a.id][1] - geo[b.id][1])
              .forEach((d, k) => (xy[d.id] = [fx, fy + (k - (fixed.length - 1) / 2) * gap]));
          }
          const movers = fixed.length ? members.filter((d) => !d.mine) : members;
          if (!movers.length) return;
          const anchor = fixed.length ? fixed : members;
          const cx = d3.mean(anchor, (d) => xy[d.id][0]);
          const cy = d3.mean(anchor, (d) => (fixed.length ? Math.min(...fixed.map((f) => xy[f.id][1])) : xy[d.id][1]));
          const n = movers.length;
          const angle = (d) => Math.atan2(geo[d.id][1] - cy, geo[d.id][0] - cx);
          const sorted = [...movers].sort((a, b) => angle(a) - angle(b));
          let angles;
          let r;
          if (fixed.length) {
            // Around one of my places: spread over an arc above it, clear of its label on the right.
            const step = n > 1 ? (0.5 * Math.PI) / (n - 1) : 0;
            angles = sorted.map((_, k) => (n > 1 ? -0.75 * Math.PI + k * step : -Math.PI / 2));
            r = n > 1 ? Math.max(min * 1.5, min / (2 * Math.sin(step / 2))) : min * 1.5;
          } else {
            const start = angle(sorted[0]);
            angles = sorted.map((_, k) => start + (2 * Math.PI * k) / n);
            r = min / (2 * Math.sin(Math.PI / n));
          }
          sorted.forEach((d, k) => (xy[d.id] = [cx + r * Math.cos(angles[k]), cy + r * Math.sin(angles[k])]));
        });
      }

      // The SVG scales with the page; keep marks, labels and strokes a fixed size on screen.
      // u = viewBox units per screen pixel. CSS uses it via var(--u) for strokes and text.
      const scale = () => {
        const k = svg.node().clientWidth / width;
        if (!k) return; // hidden (another tab is showing): lay out when shown
        current.sized = true;
        const u = 1 / k;
        svg.style("--u", u);
        const f = textInflation();
        svg.style("--ut", u * f); // text: also scaled by the browser's text enlargement
        if (location.hash === "#debug") setTimeout(() => debugReadout(u, f), 1500);
        const narrow = svg.node().clientWidth < NARROW_MAP;
        fig.classList.toggle("is-narrow", narrow);
        const ts = textSizes(narrow, f);
        current.mu = (u * ts.mine) / 12;
        current.tu = (u * ts.collab) / 11;
        pt.select(".wm-hit").attr("r", 8 * u); // just past my dots (6px; collaborators 3px) so neighbours don't overlap
        pt.select(".wm-pt-mine").attr("r", 6 * u);
        pt.select(".wm-pt-collab").attr("r", 3 * u); // smaller than my places (6) so they recede
        fanOut(u);
        pt.attr("transform", (d) => `translate(${xy[d.id][0]},${xy[d.id][1]})`);
        const r = 3 * u; // half the size of the first version: quieter than my places
        cf.attr("transform", (d) => `translate(${xy[d.id][0]},${xy[d.id][1]})`);
        cf.select(".wm-hit").attr("r", 8 * u);
        cf.select(".wm-conf-mark").attr("d", `M0,${-r}L${r},0L0,${r}L${-r},0Z`);
        cf.select(".wm-conf-count").attr("x", 5 * u).attr("y", -3 * u);
        // Label on the left if another place sits just to the right, or near the right edge.
        pts.forEach((d) => {
          const [x, y] = xy[d.id];
          const crowded = !d.mine && pts.some((o) => o !== d && xy[o.id][0] > x && Math.hypot(xy[o.id][0] - x, xy[o.id][1] - y) < 26 * u);
          d.labelLeft = x > width - 50 * u || (crowded && x > 60 * u); // my labels stay right unless at the edge
        });
        pt.filter((d) => d.mine)
          .select(".wm-pt-label")
          .attr("text-anchor", (d) => (d.labelLeft ? "end" : "start"))
          .attr("x", (d) => (d.labelLeft ? -9 : 10) * u)
          .attr("y", 4.5 * current.mu);
        current.u = u;
        emphasize(); // re-place collaborator labels for the new size
        gLinks.selectAll("g").select(".wm-link").attr("d", (d) => curve(xy[d.from], xy[d.to]));
        gPath.selectAll("path").attr("d", (d) => curve(xy[d.from], xy[d.to], PATH_BEND));
        gLinks.selectAll("g").select(".wm-link-hit").attr("d", (d) => curve(xy[d.from], xy[d.to]));
        gTrip.selectAll("path.is-drawn").attr("d", (d) => curve(xy[d.from], xy[d.to], TRIP_BEND)); // (a drawing one follows xy itself)
      };
      new ResizeObserver(scale).observe(svg.node());
      scale();
      document.fonts?.ready.then(scale); // text measured again with the web font in place

      pt.on("click", (e, d) => {
        e.stopPropagation();
        clearTimeout(leaveTimer);
        hideTip();
        ctx.selectInstitution(d.id);
      })
        .on("keydown", (e, d) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            ctx.selectInstitution(d.id);
          }
        })
        .on("pointerenter focus", (e, d) => hoverOn(e.currentTarget, institutionTip(d), "institution", d.id))
        .on("pointerleave blur", hoverOff);

      // A diamond selects its conference (the latest one there in this phase).
      const pick = (d) => {
        const here = d.confs.filter((c) => !latest || latest.phase === "all" || c.phase === latest.phase);
        return (here.length ? here : d.confs).at(-1).id;
      };
      cf.on("click", (e, d) => {
        e.stopPropagation();
        clearTimeout(leaveTimer);
        hideTip();
        ctx.selectConference(pick(d));
      })
        .on("keydown", (e, d) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            ctx.selectConference(pick(d));
          }
        })
        .on("pointerenter focus", (e, d) => hoverOn(e.currentTarget, conferenceTip(d), "venue", d.id))
        .on("pointerleave blur", hoverOff);

      svg.on("click", () => ctx.clearSelection());

      return { pt, cf, gLinks, gPath, gTrip, gRing, xy, pts, venues, venueOf, scale };
    }

    // Quadratic curve between two points, bowed upward so lines read the same way.
    // `part` < 1 gives just the first part of the curve (for drawing it in without moving its dots).
    function curve([x1, y1], [x2, y2], bend = 0.2, part = 1) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const s = dx >= 0 ? 1 : -1;
      const cx = (x1 + x2) / 2 + s * dy * bend;
      const cy = (y1 + y2) / 2 - s * dx * bend;
      if (part >= 1) return `M${x1},${y1} Q${cx},${cy} ${x2},${y2}`;
      // de Casteljau: the curve up to `part` is itself a quadratic.
      const lerp = (a, b) => a + (b - a) * part;
      const [qx, qy] = [lerp(x1, cx), lerp(y1, cy)];
      return `M${x1},${y1} Q${qx},${qy} ${lerp(qx, lerp(cx, x2))},${lerp(qy, lerp(cy, y2))}`;
    }

    // Darken the lines tied to whatever is hovered, or else to the selection.
    function emphasize() {
      if (!drawn || !current.sized) return;
      const s = latest || {};
      const lit = [...hover.projects, ...flashing];
      const hit = (l, projects, institution, link) =>
        projects.some((id) => l.projects.has(id)) || (institution && (l.from === institution || l.to === institution)) || (link && l.key === link);
      const tagHit = (l) => s.tag && [...l.projects].some((id) => ctx.projById[id].tags.includes(s.tag));
      const dense = drawn.gLinks
        .selectAll(".wm-link")
        .classed("is-dense", (l) => hit(l, lit, hover.institution, hover.link) || hit(l, [s.project].filter(Boolean), s.institution, null) || tagHit(l))
        .filter(".is-dense");

      // A circle over the home place of each hovered project (or paper's projects), and of a
      // just-revealed project that has no line to light up.
      const lined = new Set(drawn.gLinks.selectAll(".wm-link").data().flatMap((l) => [...l.projects]));
      const ringed = [...hover.projects, ...[...flashing].filter((id) => !lined.has(id))];
      const homes = [...new Set([...ringed.map((id) => ctx.projById[id]?.institution), ...hover.places])].filter((id) => id && drawn.xy[id]);
      const u = current.u;
      const ring = drawn.gRing.selectAll("circle").data(homes, (d) => d);
      ring.exit().interrupt().transition().duration(dur ? 150 : 0).attr("opacity", 0).remove();
      ring
        .enter()
        .append("circle")
        .attr("class", "wm-home-ring")
        .attr("r", 6 * u)
        .attr("opacity", 0)
        .merge(ring)
        .attr("cx", (d) => drawn.xy[d][0])
        .attr("cy", (d) => drawn.xy[d][1])
        .interrupt()
        .transition()
        .duration(dur ? 200 : 0)
        .attr("r", 12 * u)
        .attr("opacity", 1);

      // Collaborator labels: all of this phase's while a single phase is shown; under "All" only
      // what's hovered/selected.
      const show = new Set();
      if (s.phase && s.phase !== "all") ctx.projectsIn(s.phase).forEach((p) => p.collaborator_institutions.forEach((id) => show.add(id)));
      dense.each((l) => show.add(l.from).add(l.to));
      [hover.institution, s.institution].forEach((id) => id && show.add(id));
      [...lit, s.project].forEach((id) => id && ctx.projById[id].collaborator_institutions.forEach((c) => show.add(c)));
      placeLabels(show, new Set([hover.institution, s.institution].filter(Boolean)));

      // Conferences tied to what's hovered (a project or paper, or the diamond itself) light up,
      // with their dashed lines.
      // (Only real hovering: a reveal flash mid build-up would light a line that hasn't drawn yet.)
      const hotVenue = (v) => v.id === hover.venue || v.confs.some((c) => c.projects.some((id) => hover.projects.includes(id)));
      drawn.cf.classed("is-hot", (v) => hotVenue(v) && shownVenues.has(v.id)); // (CSS brings a hot one to full strength)
      const hotVenues = new Set(drawn.venues.filter(hotVenue).map((v) => v.id));
      drawn.gTrip.selectAll("path").classed("is-hot", (d) => hotVenues.has(d.to) || d.conf === s.conference);
    }

    // Put each collaborator label in the first free spot that doesn't hit another label or a visible
    // dot: right next to it (right, left, above, below, then the diagonals), else further out with a
    // leader line (whose path must be clear too). Hovered/selected places go first and always get a
    // label; anything else with no free spot is skipped.
    function placeLabels(show, must) {
      const { pt, xy } = drawn;
      const u = current.u;
      const mu = current.mu; // my labels' text, per px of their 12-px design
      const tu = current.tu; // collaborators' text, per px of its 11-px design
      const s = latest || {};
      const visibleCollab = new Set(s.phase && s.phase !== "all" ? ctx.projectsIn(s.phase).flatMap((p) => p.collaborator_institutions) : []);
      const [, , vbW, vbH] = svg.attr("viewBox").split(" ").map(Number);
      // my labels, and the inset boxes' names ("Spain"), which collaborators' labels must not cover
      const fixedBoxes = svg
        .selectAll(".wm-inset-label")
        .nodes()
        .map((t) => {
          const b = t.getBBox();
          return [b.x - 2 * u, b.y, b.x + b.width + 2 * u, b.y + b.height];
        });
      const fixedDots = []; // [x, y, r] of visible marks
      pt.each(function (d) {
        if (d.mine && d.shownAt !== 0) {
          // (one of my places hidden in this phase takes no room: shownAt is its target opacity)
          const [x, y] = xy[d.id];
          fixedDots.push([x, y, 6 * u]);
          const w = this.querySelector(".wm-pt-label").getComputedTextLength();
          const x0 = d.labelLeft ? x - 9 * u - w : x + 10 * u;
          fixedBoxes.push([x0, y - 7 * mu, x0 + w, y + 6 * mu]);
        } else if (visibleCollab.has(d.id)) {
          fixedDots.push([...xy[d.id], 3 * u]);
        }
      });
      // A spot `dist` away in direction `deg` (0 = right, -90 = up): which side the text hangs from,
      // its box, where the text goes, and (for far spots) the leader line, all relative to the dot.
      const spotAt = (x, y, w, h, deg, dist, leader) => {
        const ux = Math.cos((deg * Math.PI) / 180);
        const uy = Math.sin((deg * Math.PI) / 180);
        const lx = ux * dist;
        const ly = uy * dist;
        let anchor, box, ty;
        let tx = lx;
        if (Math.abs(ux) > 0.35) {
          anchor = ux > 0 ? "start" : "end";
          box = ux > 0 ? [lx, ly - 6 * tu, lx + w, ly + 5 * tu] : [lx - w, ly - 6 * tu, lx, ly + 5 * tu];
          ty = ly + 4 * tu;
        } else {
          anchor = "middle";
          box = uy < 0 ? [lx - w / 2, ly - h, lx + w / 2, ly] : [lx - w / 2, ly, lx + w / 2, ly + h];
          ty = uy < 0 ? ly - 2 * tu : ly + h - 2 * tu;
          // Slide a label above/below a place near the map's edge back inside it.
          const shift = Math.max(0, 2 * u - (x + box[0])) - Math.max(0, x + box[2] - (vbW - 2 * u));
          box = [box[0] + shift, box[1], box[2] + shift, box[3]];
          tx += shift;
        }
        return {
          anchor,
          dx: tx,
          dy: ty,
          box: [x + box[0], y + box[1], x + box[2], y + box[3]],
          leader: leader ? [ux * 7 * u, uy * 7 * u, lx - ux * 2 * u, ly - uy * 2 * u] : null, // starts just clear of its own dot
        };
      };
      const NEAR = [-45, -135, 45, 135]; // diagonals, after right/left/above/below
      const FAR = [0, 180, -45, -135, 45, 135, -90, 90, -25, -155, 25, 155, -65, -115, 65, 115];
      const todo = pt.filter((d) => !d.mine && show.has(d.id)).nodes();
      const width = new Map(todo.map((n) => [n, n.querySelector(".wm-pt-label-collab").getComputedTextLength()]));
      const order = (d) => (must.has(d.id) ? 0 : 1);
      const byY = (a, b) => order(a.__data__) - order(b.__data__) || xy[a.__data__.id][1] - xy[b.__data__.id][1];

      // Greedy placement in the given order; returns node -> spot for the ones that found room.
      const attempt = (nodes) => {
        const boxes = [...fixedBoxes];
        const dots = [...fixedDots];
        const segs = []; // leader lines already drawn: [x1, y1, x2, y2]
        const along = ([x1, y1, x2, y2], from = 0) => d3.range(from, 1.01, 0.1).map((k) => [x1 + (x2 - x1) * k, y1 + (y2 - y1) * k]);
        const inBox = (px, py) => boxes.some((o) => px > o[0] && px < o[2] && py > o[1] && py < o[3]);
        const onDot = (px, py) => dots.some(([x, y, r]) => Math.hypot(px - x, py - y) < r);
        const overlaps = (b) =>
          b[0] < 2 * u || b[2] > vbW - 2 * u || b[1] < 0 || b[3] > vbH || // stay inside the map
          boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) ||
          dots.some(([x, y, r]) => x + r > b[0] && x - r < b[2] && y + r > b[1] && y - r < b[3]) ||
          segs.some((sg) => along(sg).some(([px, py]) => px > b[0] && px < b[2] && py > b[1] && py < b[3]));
        const lineClear = (sg) => along(sg, 0.1).every(([px, py]) => !inBox(px, py) && !onDot(px, py));
        const got = new Map();
        nodes.forEach((node) => {
          const d = node.__data__;
          const w = width.get(node);
          const h = 11 * tu;
          const [x, y] = xy[d.id];
          const ownDot = dots.findIndex(([dx, dy]) => dx === x && dy === y);
          const saved = ownDot >= 0 ? dots.splice(ownDot, 1)[0] : null; // a label may touch its own dot
          const spots = [
            { anchor: "start", dx: 8 * u, dy: 4 * tu, box: [x + 8 * u, y - 6 * tu, x + 8 * u + w, y + 5 * tu] },
            { anchor: "end", dx: -8 * u, dy: 4 * tu, box: [x - 8 * u - w, y - 6 * tu, x - 8 * u, y + 5 * tu] },
            { anchor: "middle", dx: 0, dy: -9 * u, box: [x - w / 2, y - 9 * u - h, x + w / 2, y - 8 * u] },
            { anchor: "middle", dx: 0, dy: 7 * u + h - 2 * tu, box: [x - w / 2, y + 7 * u, x + w / 2, y + 7 * u + h] },
            ...NEAR.map((deg) => spotAt(x, y, w, h, deg, 8 * u, false)),
            ...[24, 38, 54, 72, 92].flatMap((r) => FAR.map((deg) => spotAt(x, y, w, h, deg, r * u, true))),
          ];
          const abs = (l) => [x + l[0], y + l[1], x + l[2], y + l[3]];
          let spot = spots.find((sp) => !overlaps(sp.box) && (!sp.leader || lineClear(abs(sp.leader))));
          if (!spot && must.has(d.id)) spot = spots[0];
          if (saved) dots.push(saved);
          if (!spot) return;
          boxes.push(spot.box);
          if (spot.leader) segs.push(abs(spot.leader)); // later labels keep off it
          got.set(node, spot);
        });
        return got;
      };

      // Top to bottom first; if some are left out, try again with those placed first (a label boxed
      // in by the map edge or a crowd has fewer options than its neighbours), and keep the better run.
      let nodes = todo.sort(byY);
      let best = attempt(nodes);
      for (let i = 0; i < 3 && best.size < nodes.length; i++) {
        const missed = nodes.filter((n) => !best.has(n));
        nodes = [...missed.sort(byY), ...nodes.filter((n) => best.has(n))].sort((a, b) => order(a.__data__) - order(b.__data__));
        const next = attempt(nodes);
        if (next.size > best.size) best = next;
      }
      const placed = new Set();
      best.forEach((spot, node) => {
        const d = node.__data__;
        placed.add(d.id);
        d.leader = spot.leader;
        d3.select(node).select(".wm-pt-label-collab").attr("text-anchor", spot.anchor).attr("x", spot.dx).attr("y", spot.dy);
        if (spot.leader) d3.select(node).select(".wm-leader").attr("x1", spot.leader[0]).attr("y1", spot.leader[1]).attr("x2", spot.leader[2]).attr("y2", spot.leader[3]);
      });
      pt.classed("show-label", (d) => placed.has(d.id)).classed("has-leader", (d) => placed.has(d.id) && !!d.leader);
    }

    // --------------------------------------------------------------- tooltip

    function showTip(target, html) {
      tip.innerHTML = html;
      tip.hidden = false;
      const f = frame.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      const x = r.left + r.width / 2 - f.left;
      const y = r.top - f.top;
      tip.style.left = `${Math.max(4, Math.min(x - tip.offsetWidth / 2, f.width - tip.offsetWidth - 4))}px`;
      tip.style.top = `${y - tip.offsetHeight - 6 < 0 ? r.bottom - f.top + 6 : y - tip.offsetHeight - 6}px`;
    }
    function hideTip() {
      tip.hidden = true;
    }

    function conferenceTip(v) {
      const s = latest || { phase: "all" };
      const list = v.confs.filter((c) => s.phase === "all" || c.phase === s.phase);
      return (list.length ? list : v.confs)
        .map(
          (c) => `<strong>${esc(c.name)}</strong><br><span class="wm-muted">${esc(ctx.confDates(c))} · ${esc(c.location)}</span>
          <br>${esc(ctx.kindLabel(c.kind))}${c.title ? `: ${c.title}` : ""}`
        )
        .join("<br><br>");
    }

    function institutionTip(i) {
      const s = latest || { phase: "all" };
      const mine = data.positions.filter((p) => p.institution === i.id);
      const folks = ctx.peopleIn(s.phase).filter((f) => f.institution === i.id);
      const names = folks.slice(0, 5).map((f) => esc(f.name));
      if (folks.length > 5) names.push(`${folks.length - 5} more`);
      return `<strong>${esc(i.name)}</strong><br><span class="wm-muted">${esc(i.location)}</span>
        ${mine.map((p) => `<br>${esc(p.title)} <span class="wm-muted">${esc(years(p))}</span>`).join("")}
        ${folks.length ? `<br>${names.join(", ")}` : ""}`;
    }

    // ---------------------------------------------------------------- update

    function update(state, instant = false) {
      if (!current.sized) drawn.scale();
      if (!current.sized) return 0; // hidden: work_map.js calls again when this tab is shown
      const { pt, cf, gLinks, gPath, gTrip, xy, venueOf } = drawn;
      const t = (sel) => sel.transition().duration(instant ? 0 : dur);
      pt.interrupt("out");
      cf.interrupt("out");
      if (instant) {
        // Cut any build-up short and finish what it left half-drawn: lines, popping dots, diamonds.
        svg.selectAll(".wm-leaving").remove();
        svg.selectAll("*").interrupt();
        gLinks.selectAll(".wm-link").attr("stroke-dasharray", null).attr("stroke-dashoffset", null);
        gTrip.selectAll("path").attr("d", (d) => curve(xy[d.from], xy[d.to], TRIP_BEND)).classed("is-drawn", true);
        gPath.selectAll("path").attr("d", (d) => curve(xy[d.from], xy[d.to], PATH_BEND));
        cf.select(".wm-conf-mark").attr("transform", "scale(1)");
        pt.select(".wm-pt-mine").attr("r", 6 * current.u);
      }
      const order = (id) => (id === "all" ? Infinity : phases.findIndex((p) => p.id === id));
      const cur = order(state.phase);
      const status = (phase) => (state.phase === "all" || phase === state.phase ? "current" : order(phase) < cur ? "past" : "future");

      // What's in focus (a selected project or institution, plus the places it connects to);
      // everything else dims.
      const placesOf = (p) => [p.institution, ...p.collaborator_institutions].filter(Boolean);
      let focusInst = null;
      const conf = state.conference && (data.conferences || []).find((c) => c.id === state.conference);
      if (state.project) {
        focusInst = new Set(placesOf(ctx.projById[state.project]));
      } else if (conf) {
        focusInst = new Set(conf.projects.flatMap((id) => placesOf(ctx.projById[id])));
      } else if (state.institution) {
        focusInst = new Set([state.institution]);
        ctx.projectsIn(state.phase)
          .filter((p) => placesOf(p).includes(state.institution))
          .forEach((p) => placesOf(p).forEach((id) => focusInst.add(id)));
      } else if (state.tag) {
        focusInst = new Set();
        ctx.projectsIn(state.phase)
          .filter((p) => p.tags.includes(state.tag))
          .forEach((p) => placesOf(p).forEach((id) => focusInst.add(id)));
      }
      const dim = (on, base) => (focusInst && !on ? base * 0.25 : base);

      // Points
      const inPhase = new Set(ctx.positionsIn(state.phase).map((p) => p.institution));
      const collabHere = new Set(ctx.projectsIn(state.phase).flatMap((p) => p.collaborator_institutions));
      pt.classed("is-selected", (d) => d.id === state.institution);
      const target = (d) => {
        let base;
        if (d.mine) {
          const sts = data.positions.filter((p) => p.institution === d.id).map((p) => status(p.phase));
          base = sts.includes("current") ? 1 : collabHere.has(d.id) ? 0.8 : 0;
        } else {
          base = collabHere.has(d.id) ? 1 : 0;
        }
        return dim(focusInst && focusInst.has(d.id), base);
      };

      // Collaboration lines for this phase: home institution → each collaborator institution.
      const pairs = new Map();
      if (state.phase !== "all") {
        ctx.projectsIn(state.phase).forEach((p) => {
          const from = p.institution;
          if (!from || !xy[from]) return;
          p.collaborator_institutions.forEach((to) => {
            if (to === from || !xy[to]) return;
            const key = `${from}|${to}`;
            if (!pairs.has(key)) pairs.set(key, { key, from, to, projects: new Set() });
            pairs.get(key).projects.add(p.id);
          });
        });
      }

      // When a single phase is shown (clicked or played), the map clears and the phase builds up
      // one place at a time, in date order: education/work first, then internships popping in.
      // Each place's collaboration lines draw (and their rings appear as the lines arrive) before
      // the next place shows up. Other changes (selection, "All") just fade.
      // `busy` = how long the build-up takes, so the player can wait for it.
      const seq = !!(dur && !instant && !state.still && state.phase !== "all" && (state.phase !== prevPhase || !!state.fresh));
      prevPhase = state.phase;
      if (seq) {
        // The last phase fades out quickly (OUT ms), then this one builds up.
        pt.interrupt().transition("out").duration(OUT).style("opacity", 0);
        cf.interrupt().transition("out").duration(OUT).style("opacity", 0); // conferences arrive last
        pt.select(".wm-pt-mine").interrupt().attr("r", 6 * current.u);
        // Every line draws again: the old ones move to a layer of their own (out of the way of this
        // update's data joins) that fades and is then removed.
        const old = [...gLinks.selectAll("g").nodes(), ...gPath.selectAll("path").nodes(), ...gTrip.selectAll("path").nodes()];
        if (old.length) {
          const leaving = svg.insert("g", () => gLinks.node()).attr("class", "wm-leaving").style("pointer-events", "none");
          old.forEach((n) => {
            d3.select(n).interrupt();
            leaving.node().appendChild(n);
          });
          leaving.transition().duration(OUT).style("opacity", 0).remove();
        }
      }
      // My places in this phase, in the order they build up: education/work first, then internships.
      const here = [...ctx.positionsIn(state.phase)].sort(
        (a, b) => (a.kind === "internship") - (b.kind === "internship") || a.start - b.start
      );
      const route = state.phase === "all" ? [] : [...new Set(here.map((p) => p.institution))].filter((id) => xy[id]);
      const steps = route.slice(1).map((to, i) => ({ key: `${state.phase}:${route[i]}>${to}`, from: route[i], to }));

      // Conferences in this phase, and where each one's dashed line starts: the talk's project's home,
      // else my main position at the time (not an internship), else my first place in the phase.
      const confHere = confsOn ? ctx.conferencesIn(state.phase) : [];
      const venueOn = new Set(confHere.map((c) => venueOf[c.id]));
      const heldIn = (c) => {
        const y = +c.date.slice(0, 4);
        const p = here.find((p) => p.kind !== "internship" && p.start <= y && (p.end === "present" || y <= p.end));
        return p && p.institution;
      };
      const tripFrom = (c) => c.projects.map((id) => ctx.projById[id]?.institution).find((id) => id && xy[id]) || [heldIn(c)].find((id) => id && xy[id]) || route[0];

      const POP = 450; // an internship popping in
      const LINE = 800; // one line drawing
      const RING = 300; // a collaborator ring fading in
      const nodeAt = {}; // my place id → { delay, pop }
      const ringAt = {}; // collaborator id → delay
      const STEP = 700; // the dotted line to my next place drawing
      const lineAt = {}; // line key → delay
      const stepAt = {}; // dotted line key → { draw, fade } delays
      const TRIP = 700; // a dashed line to a conference drawing
      const tripAt = {}; // conference id → when its line starts drawing
      const venueAt = {}; // venue id → when its diamond pops
      // Tempo: a place with few lines (collaborations + conferences) to draw plays faster, up to 2×;
      // 8 or more play at full length. Each piece keeps the duration its place gave it.
      const outOf = (id) => [...pairs.values()].filter((l) => l.from === id);
      const tripsOf = (id) => confHere.filter((c) => tripFrom(c) === id);
      const tempo = (id) => Math.min(1, Math.max(0.5, (outOf(id).length + tripsOf(id).length) / 8));
      const lineDur = {}; // line key → ms
      const tripDur = {}; // conference id → ms
      const venuePop = {}; // venue id → ms its diamond takes to pop
      let busy = 0;
      if (seq) {
        const mainHere = new Set(here.filter((p) => p.kind !== "internship").map((p) => p.institution));
        let T = OUT; // after the last phase has faded out
        let fading = null; // the dotted line that fades once the next thing starts moving
        const next = (at) => {
          if (fading) fading.fade = at;
          fading = null;
        };
        route.forEach((id, k) => {
          const sp = tempo(id); // scales every duration and gap at this place
          if (k) {
            // A dotted line runs from my previous place to this one, then this one appears.
            const step = (stepAt[steps[k - 1].key] = { draw: T, dur: STEP * sp });
            next(T);
            T += STEP * sp;
            fading = step;
          }
          const pop = !mainHere.has(id);
          nodeAt[id] = { delay: T, pop, popDur: POP * sp };
          const shown = T + (pop ? POP : dur) * sp;
          const lead = 100 * sp; // the beat between the place appearing and its lines starting
          const out = outOf(id);
          const gap = (out.length > 1 ? Math.min(150, 1200 / (out.length - 1)) : 0) * sp; // many lines: start closer together
          out.forEach((l, i) => {
            lineAt[l.key] = shown + lead + i * gap;
            lineDur[l.key] = LINE * sp;
            const arrive = lineAt[l.key] + LINE * sp * 0.7;
            if (!(l.to in ringAt) || arrive < ringAt[l.to]) ringAt[l.to] = arrive;
          });
          // This place's conferences start with its collaboration lines (in date order; with many,
          // closer together), each diamond popping as its line arrives.
          const trips = tripsOf(id);
          const tgap = (trips.length > 1 ? Math.min(250, 1500 / (trips.length - 1)) : 0) * sp;
          trips.forEach((c, i) => {
            tripAt[c.id] = shown + lead + i * tgap;
            tripDur[c.id] = TRIP * sp;
            const v = venueOf[c.id];
            if (tripAt[c.id] + TRIP * sp < (venueAt[v] ?? Infinity)) {
              venueAt[v] = tripAt[c.id] + TRIP * sp;
              venuePop[v] = POP * sp;
            }
          });
          if (out.length || trips.length) next(shown + lead);
          const linesEnd = out.length ? shown + lead + (out.length - 1) * gap + LINE * sp : shown;
          const tripsEnd = trips.length ? shown + lead + (trips.length - 1) * tgap + (TRIP + POP) * sp : shown;
          T = Math.max(linesEnd, tripsEnd) + 150 * sp;
        });
        collabHere.forEach((id) => (ringAt[id] ??= T)); // collaborators with no line come in last
        // Any conference whose line starts somewhere off this phase's route comes in at the end.
        confHere.filter((c) => !(c.id in tripAt)).forEach((c, i) => {
          tripAt[c.id] = T + i * 150;
          const v = venueOf[c.id];
          venueAt[v] = Math.min(venueAt[v] ?? Infinity, tripAt[c.id] + TRIP);
        });
        busy = Math.max(T, ...Object.values(ringAt).map((t) => t + RING), ...Object.entries(tripAt).map(([c, t]) => t + (tripDur[c] ?? TRIP) + POP));
        next(T); // the last one fades as the remaining rings come in (or as the build-up ends)
      }
      pt.each(function (d) {
        const node = d3.select(this);
        const to = target(d);
        d.shownAt = to; // label placement leaves room only for places that show
        const from = seq ? 0 : +node.style("opacity"); // a build-up fades everything out first
        const appearing = seq && to > from;
        const slot = d.mine ? nodeAt[d.id] : null;
        const delay = appearing ? (d.mine ? slot?.delay ?? OUT : ringAt[d.id] ?? OUT) : 0;
        const pop = appearing && slot?.pop && from === 0;
        node
          .transition()
          .delay(delay)
          .duration(instant ? 0 : pop ? 150 : appearing && !d.mine ? RING : dur)
          .style("opacity", to);
        if (pop)
          node
            .select(".wm-pt-mine")
            .transition()
            .delay(delay)
            .duration(0)
            .attr("r", 0) // (not before: it may still be fading out from the last phase)
            .transition()
            .duration(slot.popDur ?? POP)
            .ease(d3.easeBackOut.overshoot(2.5))
            .attr("r", 6 * current.u);
      });
      pt.style("pointer-events", null).filter((d) => target(d) === 0).style("pointer-events", "none").attr("tabindex", -1);
      pt.filter(function () {
        return this.style.pointerEvents !== "none";
      }).attr("tabindex", 0);

      const links = gLinks.selectAll("g").data([...pairs.values()], (d) => d.key);
      links.exit().interrupt().call((sel) => t(sel).style("opacity", 0).remove());
      const entering = links.enter().append("g").style("opacity", 0);
      entering.append("path").attr("class", "wm-link");
      entering
        .append("path")
        .attr("class", "wm-link-hit")
        .on("pointerenter", (e, d) => hoverOn(e.currentTarget, linkTip(d), "link", d.key))
        .on("pointerleave", hoverOff)
        .on("click", (e, d) => {
          // Select the line's project; a line shared by several projects steps through them.
          e.stopPropagation();
          const ids = [...d.projects];
          ctx.selectProject(ids[(ids.indexOf(latest?.project) + 1) % ids.length]);
        });
      const all = entering.merge(links);
      // select() (unlike selectAll) passes each group's fresh datum down to its paths.
      all.select(".wm-link").attr("d", (d) => curve(xy[d.from], xy[d.to]));
      all.select(".wm-link-hit").attr("d", (d) => curve(xy[d.from], xy[d.to]));
      if (seq) {
        // Draw each new line outward from home, at the time the timeline above gave it.
        entering.style("opacity", 1).each(function (d) {
          const line = d3.select(this).select(".wm-link");
          const len = line.node().getTotalLength();
          line
            .attr("stroke-dasharray", `${len} ${len}`)
            .attr("stroke-dashoffset", len)
            .transition()
            .delay(lineAt[d.key] ?? OUT)
            .duration(lineDur[d.key] ?? LINE)
            .ease(d3.easeCubicInOut)
            .attr("stroke-dashoffset", 0)
            .on("end", () => line.attr("stroke-dasharray", null).attr("stroke-dashoffset", null));
        });
      } else {
        t(entering).style("opacity", 1);
      }
      // Conferences: diamonds in their phase (all of them under "All"). In a build-up each is reached
      // by a dashed line from the place I worked from, drawn alongside that place's collaboration lines.
      const focusProj = state.project ? [state.project] : null;
      const confFocused = (c) =>
        c.id === state.conference || (focusProj ? c.projects.some((id) => focusProj.includes(id)) : focusInst ? c.projects.some((id) => placesOf(ctx.projById[id]).some((i) => focusInst.has(i))) : false);
      const venueTarget = (v) => (venueOn.has(v.id) ? dim(v.confs.some((c) => confHere.includes(c) && confFocused(c)), CONF_REST) : 0);
      shownVenues = venueOn;
      cf.each(function (d) {
        const node = d3.select(this);
        const to = venueTarget(d);
        const from = seq ? 0 : +node.style("opacity"); // a build-up fades everything out first
        const pop = seq && to > from;
        if (pop) {
          // Lands at full strength, then settles back to its resting opacity.
          node.transition().delay(venueAt[d.id] ?? OUT).duration(150).style("opacity", 1).transition().delay(venuePop[d.id] ?? POP).duration(dur).style("opacity", to);
        } else {
          node
            .transition()
            .duration(instant ? 0 : dur)
            .style("opacity", to);
        }
        if (pop) {
          node
            .select(".wm-conf-mark")
            .transition()
            .delay(venueAt[d.id] ?? OUT)
            .duration(0)
            .attr("transform", "scale(0)")
            .transition()
            .duration(venuePop[d.id] ?? POP)
            .ease(d3.easeBackOut.overshoot(2.5))
            .attr("transform", "scale(1)");
        }
        const n = confHere.filter((c) => venueOf[c.id] === d.id).length;
        node.select(".wm-conf-count").text(n > 1 ? n : "");
      });
      cf.style("pointer-events", (d) => (venueTarget(d) === 0 ? "none" : null)).attr("tabindex", (d) => (venueTarget(d) === 0 ? -1 : 0));
      cf.classed("is-selected", (d) => !!conf && venueOf[conf.id] === d.id);

      const trips =
        state.phase === "all"
          ? []
          : confHere.map((c) => ({ key: `${state.phase}:${c.id}`, conf: c.id, from: tripFrom(c), to: venueOf[c.id] })).filter((l) => l.from && xy[l.from] && xy[l.to]);
      if (seq) gTrip.selectAll("path").interrupt().remove();
      const tripSel = gTrip.selectAll("path").data(trips, (d) => d.key);
      tripSel.exit().interrupt().call((sel) => t(sel).style("opacity", 0).remove());
      const tripping = tripSel
        .enter()
        .append("path")
        .attr("class", "wm-trip")
        .attr("d", (d) => curve(xy[d.from], xy[d.to], TRIP_BEND, seq ? 0 : 1)); // a build-up draws it in later
      if (seq) {
        tripping.style("opacity", 0).each(function (d) {
          const at = tripAt[d.conf] ?? OUT;
          d3.select(this)
            .transition()
            .delay(at)
            .duration(tripDur[d.conf] ?? TRIP)
            .ease(d3.easeCubicInOut)
            .on("start", function () {
              this.style.opacity = 1;
            })
            .attrTween("d", () => (k) => curve(xy[d.from], xy[d.to], TRIP_BEND, k))
            .on("end", function () {
              this.classList.add("is-drawn"); // only now can hovering brighten it
            })
            .transition()
            .delay(venuePop[d.to] ?? POP) // fades as the diamond lands
            .duration(dur)
            .style("opacity", TRIP_FAINT);
        });
      } else {
        tripping.style("opacity", 0).classed("is-drawn", true);
        t(tripping.merge(tripSel)).style("opacity", TRIP_FAINT);
      }

      // Dotted lines between my places, in the order they came. Faint at rest; during the build-up
      // each one draws in at full strength and fades once the next thing starts.
      const trail = gPath.selectAll("path").data(steps, (d) => d.key);
      trail.exit().interrupt().call((sel) => t(sel).style("opacity", 0).remove());
      const stepping = trail.enter().append("path").attr("class", "wm-step").attr("d", (d) => curve(xy[d.from], xy[d.to], PATH_BEND));
      if (seq) {
        stepping.style("opacity", 0).each(function (d) {
          const at = stepAt[d.key];
          d3.select(this)
            .transition()
            .delay(at.draw)
            .duration(at.dur ?? STEP)
            .ease(d3.easeCubicInOut)
            .on("start", function () {
              this.style.opacity = 1;
            })
            .attrTween("d", () => (k) => curve(xy[d.from], xy[d.to], PATH_BEND, k))
            .transition()
            .delay(Math.max(0, (at.fade ?? 0) - at.draw - (at.dur ?? STEP))) // counted from the end of the draw
            .duration(dur)
            .style("opacity", STEP_FAINT);
        });
      } else {
        stepping.style("opacity", 0);
        t(stepping.merge(trail)).style("opacity", STEP_FAINT); // also takes back any still fading out
      }

      emphasize();

      // When each project's card (and its papers) should show: as its first line starts drawing, or,
      // with no lines, as its home place appears. work_map.js does the revealing.
      const reveal = {};
      if (seq) {
        ctx.projectsIn(state.phase).forEach((p) => {
          const starts = [...pairs.values()].filter((l) => l.projects.has(p.id) && l.key in lineAt).map((l) => lineAt[l.key]);
          const home = nodeAt[p.institution];
          if (starts.length) reveal[p.id] = Math.min(...starts);
          else if (home) reveal[p.id] = home.delay;
        });
      }

      // Text alternative
      const mineHere = [...inPhase].map((id) => inst[id]?.short).filter(Boolean);
      const away = [...collabHere].filter((id) => !inPhase.has(id)).map((id) => inst[id]?.short).filter(Boolean);
      svg
        .select("desc")
        .text(`Map${state.phase === "all" ? "" : ` for ${ctx.phaseOf(state.phase).title}`}: my positions at ${mineHere.join(", ") || "none"}; collaborators at ${away.join(", ") || "no other institutions"}.${pairs.size ? ` Lines: ${[...pairs.values()].map((l) => `${inst[l.from].short} to ${inst[l.to].short}`).join(", ")}.` : ""}`);
      return seq ? { busy, reveal } : busy;
    }

    function linkTip(l) {
      const projs = [...l.projects].map((id) => esc(ctx.projById[id].title));
      return `<strong>${esc(inst[l.from].short)} → ${esc(inst[l.to].short)}</strong><br>${projs.join("<br>")}`;
    }

    return {
      label: "Map",
      ready: loaded, // settles once the map is drawn (or failed to load)
      // Returns how long (ms) the animations it just started will take.
      update(state) {
        latest = { phase: state.phase, project: state.project, institution: state.institution, conference: state.conference, tag: state.tag, playing: state.playing, still: state.still, fresh: state.fresh };
        const confCount = fig.querySelector(".wm-legend-count");
        if (confCount) confCount.textContent = `(${ctx.conferencesIn(state.phase).length})`; // this phase's
        return ready ? update(latest, !!state.instant) : 0;
      },
      // Called by work_map.js when a project card, a paper or a position is hovered or focused
      // (nothing when it leaves). `places`: a hovered position's institution, ringed too.
      hover(projectId, projectIds, places) {
        hover.projects = projectIds || (projectId ? [projectId] : []);
        hover.places = places || [];
        emphasize();
      },
      // Called as cards are revealed during a build-up: briefly light up what brought them in.
      flash(projectIds) {
        projectIds.forEach((id) => {
          flashing.add(id);
          setTimeout(() => {
            flashing.delete(id);
            emphasize();
          }, 1100);
        });
        emphasize();
      },
    };
  });
})();
