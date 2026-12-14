// /work/ page: the map view. Registers itself with work_map.js (see the note at the top there).
//
// What it draws
//   • Your positions: filled dots in the theme color, labelled.
//   • Collaborators' institutions (each project's collaborator_institutions): gray rings.
//   • Collaboration lines, for the current phase only: from each project's home institution to its
//     collaborator institutions. Faint at rest; darker when you hover a line, either end, or a
//     project card, or select a project/place. Each time a phase is shown (clicked or played)
//     the map clears and the phase builds up again, its lines drawing outward from home.
// Phases: a single phase shows only its own places, with its collaborators labelled;
// "All" shows every place.
// Places outside the US get a small inset to the right of the US map.
(function () {
  "use strict";

  const US_W = 975; // map space for the lower 48
  const H = 610;
  const INSET = 150; // inset box size, for places outside the US
  const PAD = 12;
  const MS = 650; // transition length
  const PATH_BEND = -0.15; // dotted lines between my places bow the other way from collaboration lines
  const STEP_FAINT = 0.35; // their opacity once drawn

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
        <span><svg width="14" height="14" aria-hidden="true"><circle class="wm-pt-collab" cx="7" cy="7" r="4.5"/></svg>Collaborators' institutions</span>
        <span><svg width="22" height="10" aria-hidden="true"><line class="wm-link" x1="1" y1="5" x2="21" y2="5"/></svg>Collaboration</span>
      </figcaption>
      <div class="wm-map-frame">
        <svg role="img" aria-labelledby="wm-map-desc"><desc id="wm-map-desc"></desc></svg>
        <div class="wm-tip" role="tooltip" hidden></div>
      </div>`;
    el.appendChild(fig);
    const svg = d3.select(fig).select(".wm-map-frame > svg");
    const tip = fig.querySelector(".wm-tip");
    const frame = fig.querySelector(".wm-map-frame");

    let ready = false;
    let latest = null;
    let drawn = null; // things computed once the geometry is in
    const hover = { project: null, institution: null, link: null }; // what the pointer is over
    // Leaving a dot or line waits a moment before clearing, so gliding between neighbours
    // swaps the tooltip instead of hiding and re-showing it (and re-placing every label).
    let leaveTimer = 0;
    function hoverOn(target, html, key, id) {
      clearTimeout(leaveTimer);
      hover.institution = key === "institution" ? id : null;
      hover.link = key === "link" ? id : null;
      showTip(target, html);
      emphasize();
    }
    function hoverOff() {
      clearTimeout(leaveTimer);
      leaveTimer = setTimeout(() => {
        hideTip();
        hover.institution = hover.link = null;
        emphasize();
      }, 120);
    }
    const current = { u: 1, sized: false }; // u = SVG units per screen pixel, kept up to date on resize
    let prevPhase = null;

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
      data.institutions.forEach((i) => {
        const ll = [i.lon, i.lat];
        const p = projection(ll);
        if (p) return (geo[i.id] = p);
        const country =
          countries.find((c) => d3.geoContains(c, ll)) ||
          d3.least(countries, (c) => d3.geoDistance(d3.geoCentroid(c), ll));
        let box = insets.find((b) => b.country === country);
        if (!box) {
          const k = insets.length;
          box = { country, x: US_W + 10, y: PAD + k * (INSET + 12) };
          box.projection = d3.geoMercator().fitExtent([[box.x + 12, box.y + 26], [box.x + INSET - 12, box.y + INSET - 10]], country);
          insets.push(box);
        }
        geo[i.id] = box.projection(ll);
      });

      const width = insets.length ? US_W + 10 + INSET + PAD : US_W;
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
      const gPts = svg.append("g").attr("class", "wm-pts");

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
      // Collaborator labels: hidden until hovered or during playback.
      pt.filter((d) => !d.mine)
        .append("text")
        .attr("class", "wm-pt-label wm-pt-label-collab")
        .text((d) => d.short);

      // Fan out places closer than MIN_PX on screen (e.g. Yale and Oxylus in New Haven). My own
      // places stay put and collaborators circle around them; otherwise the group circles its centre,
      // keeping each place's rough direction.
      const MIN_PX = 13;
      function fanOut(u) {
        const min = MIN_PX * u;
        const parent = Object.fromEntries(pts.map((d) => [d.id, d.id]));
        const find = (id) => (parent[id] === id ? id : (parent[id] = find(parent[id])));
        pts.forEach((a, i) =>
          pts.slice(i + 1).forEach((b) => {
            if (Math.hypot(geo[a.id][0] - geo[b.id][0], geo[a.id][1] - geo[b.id][1]) < min) parent[find(a.id)] = find(b.id);
          })
        );
        const groups = d3.group(pts, (d) => find(d.id));
        groups.forEach((members) => {
          members.forEach((d) => (xy[d.id] = geo[d.id]));
          if (members.length < 2) return;
          const fixed = members.filter((d) => d.mine);
          const movers = fixed.length ? members.filter((d) => !d.mine) : members;
          if (!movers.length) return;
          const anchor = fixed.length ? fixed : members;
          const cx = d3.mean(anchor, (d) => geo[d.id][0]);
          const cy = d3.mean(anchor, (d) => geo[d.id][1]);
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
        pt.select(".wm-hit").attr("r", 8 * u); // just past the dot (5–6px) so neighbours don't overlap
        pt.select(".wm-pt-mine").attr("r", 6 * u);
        pt.select(".wm-pt-collab").attr("r", 5 * u);
        fanOut(u);
        pt.attr("transform", (d) => `translate(${xy[d.id][0]},${xy[d.id][1]})`);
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
          .attr("y", 4.5 * u);
        current.u = u;
        emphasize(); // re-place collaborator labels for the new size
        gLinks.selectAll("g").select(".wm-link").attr("d", (d) => curve(xy[d.from], xy[d.to]));
        gPath.selectAll("path").attr("d", (d) => curve(xy[d.from], xy[d.to], PATH_BEND));
        gLinks.selectAll("g").select(".wm-link-hit").attr("d", (d) => curve(xy[d.from], xy[d.to]));
      };
      new ResizeObserver(scale).observe(svg.node());
      scale();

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

      svg.on("click", () => ctx.clearSelection());

      return { pt, gLinks, gPath, xy, pts, scale };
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
      const hit = (l, project, institution, link) =>
        (project && l.projects.has(project)) || (institution && (l.from === institution || l.to === institution)) || (link && l.key === link);
      const tagHit = (l) => s.tag && [...l.projects].some((id) => ctx.projById[id].tags.includes(s.tag));
      const dense = drawn.gLinks
        .selectAll(".wm-link")
        .classed("is-dense", (l) => hit(l, hover.project, hover.institution, hover.link) || hit(l, s.project, s.institution, null) || tagHit(l))
        .filter(".is-dense");

      // Collaborator labels: all of this phase's while a single phase is shown; under "All" only
      // what's hovered/selected.
      const show = new Set();
      if (s.phase && s.phase !== "all") ctx.projectsIn(s.phase).forEach((p) => p.collaborator_institutions.forEach((id) => show.add(id)));
      dense.each((l) => show.add(l.from).add(l.to));
      [hover.institution, s.institution].forEach((id) => id && show.add(id));
      [hover.project, s.project].forEach((id) => id && ctx.projById[id].collaborator_institutions.forEach((c) => show.add(c)));
      placeLabels(show, new Set([hover.institution, s.institution].filter(Boolean)));
    }

    // Put each collaborator label in the first free spot (right, left, above, below) that doesn't hit
    // another label or a visible dot. Hovered/selected places go first and always get a label;
    // anything else with no free spot is skipped.
    function placeLabels(show, must) {
      const { pt, xy } = drawn;
      const u = current.u;
      const s = latest || {};
      const visibleCollab = new Set(s.phase && s.phase !== "all" ? ctx.projectsIn(s.phase).flatMap((p) => p.collaborator_institutions) : []);
      const boxes = []; // placed label boxes and my labels
      const dots = []; // [x, y, r] of visible marks
      const [, , vbW, vbH] = svg.attr("viewBox").split(" ").map(Number);
      const overlaps = (b) =>
        b[0] < 2 * u || b[2] > vbW - 2 * u || b[1] < 0 || b[3] > vbH || // stay inside the map
        boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) ||
        dots.some(([x, y, r]) => x + r > b[0] && x - r < b[2] && y + r > b[1] && y - r < b[3]);
      pt.each(function (d) {
        if (d.mine) {
          const [x, y] = xy[d.id];
          dots.push([x, y, 6 * u]);
          const w = this.querySelector(".wm-pt-label").getComputedTextLength();
          const x0 = d.labelLeft ? x - 9 * u - w : x + 10 * u;
          boxes.push([x0, y - 7 * u, x0 + w, y + 6 * u]);
        } else if (visibleCollab.has(d.id)) {
          dots.push([...xy[d.id], 5 * u]);
        }
      });
      const order = (d) => (must.has(d.id) ? 0 : 1);
      const placed = new Set();
      pt.filter((d) => !d.mine && show.has(d.id))
        .sort((a, b) => order(a) - order(b) || xy[a.id][1] - xy[b.id][1])
        .each(function (d) {
          const text = this.querySelector(".wm-pt-label-collab");
          const w = text.getComputedTextLength();
          const h = 11 * u;
          const [x, y] = xy[d.id];
          const ownDot = dots.findIndex(([dx, dy]) => dx === x && dy === y);
          const saved = ownDot >= 0 ? dots.splice(ownDot, 1)[0] : null; // a label may touch its own dot
          const spots = [
            { anchor: "start", dx: 8 * u, dy: 4 * u, box: [x + 8 * u, y - 6 * u, x + 8 * u + w, y + 5 * u] },
            { anchor: "end", dx: -8 * u, dy: 4 * u, box: [x - 8 * u - w, y - 6 * u, x - 8 * u, y + 5 * u] },
            { anchor: "middle", dx: 0, dy: -9 * u, box: [x - w / 2, y - 9 * u - h, x + w / 2, y - 8 * u] },
            { anchor: "middle", dx: 0, dy: 16 * u, box: [x - w / 2, y + 7 * u, x + w / 2, y + 7 * u + h] },
          ];
          let spot = spots.find((sp) => !overlaps(sp.box));
          if (!spot && must.has(d.id)) spot = spots[0];
          if (saved) dots.push(saved);
          if (!spot) return;
          boxes.push(spot.box);
          placed.add(d.id);
          d3.select(text).attr("text-anchor", spot.anchor).attr("x", spot.dx).attr("y", spot.dy);
        });
      pt.classed("show-label", (d) => placed.has(d.id));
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
      const { pt, gLinks, gPath, xy } = drawn;
      const t = (sel) => sel.transition().duration(instant ? 0 : dur);
      const order = (id) => (id === "all" ? Infinity : phases.findIndex((p) => p.id === id));
      const cur = order(state.phase);
      const status = (phase) => (state.phase === "all" || phase === state.phase ? "current" : order(phase) < cur ? "past" : "future");

      // What's in focus (a selected project or institution, plus the places it connects to);
      // everything else dims.
      const placesOf = (p) => [p.institution, ...p.collaborator_institutions].filter(Boolean);
      let focusInst = null;
      if (state.project) {
        focusInst = new Set(placesOf(ctx.projById[state.project]));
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
      const seq = !!(dur && !instant && state.phase !== "all" && state.phase !== prevPhase);
      prevPhase = state.phase;
      if (seq) {
        pt.interrupt().style("opacity", 0);
        pt.select(".wm-pt-mine").interrupt().attr("r", 6 * current.u);
        gLinks.selectAll("g").interrupt().remove(); // every line draws again
        gPath.selectAll("path").interrupt().remove();
      }
      // My places in this phase, in the order they build up: education/work first, then internships.
      const here = [...ctx.positionsIn(state.phase)].sort(
        (a, b) => (a.kind === "internship") - (b.kind === "internship") || a.start - b.start
      );
      const route = state.phase === "all" ? [] : [...new Set(here.map((p) => p.institution))].filter((id) => xy[id]);
      const steps = route.slice(1).map((to, i) => ({ key: `${state.phase}:${route[i]}>${to}`, from: route[i], to }));

      const POP = 450; // an internship popping in
      const LINE = 800; // one line drawing
      const RING = 300; // a collaborator ring fading in
      const nodeAt = {}; // my place id → { delay, pop }
      const ringAt = {}; // collaborator id → delay
      const STEP = 700; // the dotted line to my next place drawing
      const lineAt = {}; // line key → delay
      const stepAt = {}; // dotted line key → { draw, fade } delays
      let busy = 0;
      if (seq) {
        const mainHere = new Set(here.filter((p) => p.kind !== "internship").map((p) => p.institution));
        let T = 0;
        let fading = null; // the dotted line that fades once the next thing starts moving
        const next = (at) => {
          if (fading) fading.fade = at;
          fading = null;
        };
        route.forEach((id, k) => {
          if (k) {
            // A dotted line runs from my previous place to this one, then this one appears.
            const step = (stepAt[steps[k - 1].key] = { draw: T });
            next(T);
            T += STEP;
            fading = step;
          }
          const pop = !mainHere.has(id);
          nodeAt[id] = { delay: T, pop };
          const shown = T + (pop ? POP : dur);
          const out = [...pairs.values()].filter((l) => l.from === id);
          const gap = out.length > 1 ? Math.min(150, 1200 / (out.length - 1)) : 0; // many lines: start closer together
          out.forEach((l, i) => {
            lineAt[l.key] = shown + 100 + i * gap;
            const arrive = lineAt[l.key] + LINE * 0.7;
            if (!(l.to in ringAt) || arrive < ringAt[l.to]) ringAt[l.to] = arrive;
          });
          if (out.length) next(shown + 100);
          T = out.length ? shown + 100 + (out.length - 1) * gap + LINE + 150 : shown + 150;
        });
        collabHere.forEach((id) => (ringAt[id] ??= T)); // collaborators with no line come in last
        busy = Math.max(T, ...Object.values(ringAt).map((t) => t + RING));
        next(T); // the last one fades as the remaining rings come in (or as the build-up ends)
      }
      pt.each(function (d) {
        const node = d3.select(this);
        const to = target(d);
        const from = +node.style("opacity");
        const appearing = seq && to > from;
        const slot = d.mine ? nodeAt[d.id] : null;
        const delay = appearing ? (d.mine ? slot?.delay ?? 0 : ringAt[d.id] ?? 0) : 0;
        const pop = appearing && slot?.pop && from === 0;
        node
          .transition()
          .delay(delay)
          .duration(instant ? 0 : pop ? 150 : appearing && !d.mine ? RING : dur)
          .style("opacity", to);
        if (pop) node.select(".wm-pt-mine").attr("r", 0).transition().delay(delay).duration(POP).ease(d3.easeBackOut.overshoot(2.5)).attr("r", 6 * current.u);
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
        .on("pointerleave", hoverOff);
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
            .delay(lineAt[d.key] ?? 0)
            .duration(LINE)
            .ease(d3.easeCubicInOut)
            .attr("stroke-dashoffset", 0)
            .on("end", () => line.attr("stroke-dasharray", null).attr("stroke-dashoffset", null));
        });
      } else {
        t(entering).style("opacity", 1);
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
            .duration(STEP)
            .ease(d3.easeCubicInOut)
            .on("start", function () {
              this.style.opacity = 1;
            })
            .attrTween("d", () => (k) => curve(xy[d.from], xy[d.to], PATH_BEND, k))
            .transition()
            .delay(Math.max(0, (at.fade ?? 0) - at.draw - STEP)) // counted from the end of the draw
            .duration(dur)
            .style("opacity", STEP_FAINT);
        });
      } else {
        stepping.style("opacity", 0);
        t(stepping.merge(trail)).style("opacity", STEP_FAINT); // also takes back any still fading out
      }

      emphasize();

      // Text alternative
      const mineHere = [...inPhase].map((id) => inst[id]?.short).filter(Boolean);
      const away = [...collabHere].filter((id) => !inPhase.has(id)).map((id) => inst[id]?.short).filter(Boolean);
      svg
        .select("desc")
        .text(`Map${state.phase === "all" ? "" : ` for ${ctx.phaseOf(state.phase).title}`}: my positions at ${mineHere.join(", ") || "none"}; collaborators at ${away.join(", ") || "no other institutions"}.${pairs.size ? ` Lines: ${[...pairs.values()].map((l) => `${inst[l.from].short} to ${inst[l.to].short}`).join(", ")}.` : ""}`);
      return busy;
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
        latest = { phase: state.phase, project: state.project, institution: state.institution, tag: state.tag, playing: state.playing };
        return ready ? update(latest) : 0;
      },
      // Called by work_map.js when a project card is hovered or focused (null when it leaves).
      hover(projectId) {
        hover.project = projectId;
        emphasize();
      },
    };
  });
})();
