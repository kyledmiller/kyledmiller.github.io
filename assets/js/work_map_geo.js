// /work/ page: the map view. Registers itself with work_map.js (see the note at the top there).
//
// What it draws
//   • Your positions: filled dots in the theme color, labelled.
//   • Collaborators' institutions: gray rings.
// Phases: the current phase is drawn fully, earlier phases fade back, later phases are hidden.
// Places outside the US get a small inset to the right of the US map.
(function () {
  "use strict";

  const US_W = 975; // map space for the lower 48
  const H = 610;
  const INSET = 150; // inset box size, for places outside the US
  const PAD = 12;
  const MS = 650; // transition length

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

    Promise.all([root.dataset.geoUs, root.dataset.geoWorld].map((u) => fetch(u).then((r) => r.json())))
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

      // Where each institution sits. Outside the US → inset for its country.
      const countries = topojson.feature(world, world.objects.countries).features;
      const xy = {};
      const insets = [];
      data.institutions.forEach((i) => {
        const ll = [i.lon, i.lat];
        const p = projection(ll);
        if (p) return (xy[i.id] = p);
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
        xy[i.id] = box.projection(ll);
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

      const gPts = svg.append("g").attr("class", "wm-pts");

      const mine = new Set(data.positions.map((p) => p.institution));
      const pts = data.institutions.filter((i) => xy[i.id]).map((i) => ({ ...i, mine: mine.has(i.id), xy: xy[i.id] }));

      // Points: a big invisible hit area, the mark, and (for my places) a label.
      const pt = gPts
        .selectAll("g")
        .data(pts, (d) => d.id)
        .join("g")
        .attr("class", (d) => `wm-pt ${d.mine ? "is-mine" : "is-collab"}`)
        .attr("transform", (d) => `translate(${d.xy[0]},${d.xy[1]})`)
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

      // The SVG scales with the page; keep marks, labels and strokes a fixed size on screen.
      // u = viewBox units per screen pixel. CSS uses it via var(--u) for strokes and text.
      const scale = () => {
        const k = svg.node().clientWidth / width;
        if (!k) return;
        const u = 1 / k;
        svg.style("--u", u);
        pt.select(".wm-hit").attr("r", 14 * u);
        pt.select(".wm-pt-mine").attr("r", 6 * u);
        pt.select(".wm-pt-collab").attr("r", 5 * u);
        pt.select(".wm-pt-label").attr("x", 10 * u).attr("y", 4.5 * u);
      };
      new ResizeObserver(scale).observe(svg.node());
      scale();

      pt.on("click", (e, d) => {
        e.stopPropagation();
        hideTip();
        ctx.selectInstitution(d.id);
      })
        .on("keydown", (e, d) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            ctx.selectInstitution(d.id);
          }
        })
        .on("pointerenter focus", (e, d) => showTip(e.currentTarget, institutionTip(d)))
        .on("pointerleave blur", hideTip);

      svg.on("click", () => ctx.clearSelection());

      return { pt };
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
        ${folks.length ? `<br>${s.phase === "all" ? "" : "This phase: "}${names.join(", ")}` : ""}`;
    }

    // ---------------------------------------------------------------- update

    function update(state, instant = false) {
      const { pt } = drawn;
      const t = (sel) => sel.transition().duration(instant ? 0 : dur);
      const order = (id) => (id === "all" ? Infinity : phases.findIndex((p) => p.id === id));
      const cur = order(state.phase);
      const status = (phase) => (state.phase === "all" || phase === state.phase ? "current" : order(phase) < cur ? "past" : "future");

      // What's in focus (a selected project or institution, plus the places it connects to);
      // everything else dims.
      const placesOf = (p) => [p.institution, ...p.people.map((id) => people[id]?.institution)].filter(Boolean);
      let focusInst = null;
      if (state.project) {
        focusInst = new Set(placesOf(ctx.projById[state.project]));
      } else if (state.institution) {
        focusInst = new Set([state.institution]);
        ctx.projectsIn(state.phase)
          .filter((p) => placesOf(p).includes(state.institution))
          .forEach((p) => placesOf(p).forEach((id) => focusInst.add(id)));
      }
      const dim = (on, base) => (focusInst && !on ? base * 0.25 : base);

      // Points
      const inPhase = new Set(ctx.positionsIn(state.phase).map((p) => p.institution));
      const collabHere = new Set(ctx.peopleIn(state.phase).map((f) => f.institution).filter(Boolean));
      pt.classed("is-selected", (d) => d.id === state.institution);
      t(pt).style("opacity", (d) => {
        let base;
        if (d.mine) {
          const sts = data.positions.filter((p) => p.institution === d.id).map((p) => status(p.phase));
          base = sts.includes("current") ? 1 : collabHere.has(d.id) ? 0.8 : sts.includes("past") ? 0.4 : 0;
        } else {
          base = collabHere.has(d.id) ? 1 : 0;
        }
        return dim(focusInst && focusInst.has(d.id), base);
      });
      pt.style("pointer-events", null).filter(function (d) {
        return !(d.mine ? data.positions.some((p) => p.institution === d.id && status(p.phase) !== "future") || collabHere.has(d.id) : collabHere.has(d.id));
      }).style("pointer-events", "none").attr("tabindex", -1);
      pt.filter(function () {
        return this.style.pointerEvents !== "none";
      }).attr("tabindex", 0);

      // Text alternative
      const here = [...inPhase].map((id) => inst[id]?.short).filter(Boolean);
      const away = [...collabHere].filter((id) => !inPhase.has(id)).map((id) => inst[id]?.short).filter(Boolean);
      svg
        .select("desc")
        .text(`Map${state.phase === "all" ? "" : ` for ${ctx.phaseOf(state.phase).title}`}: my positions at ${here.join(", ") || "none"}; collaborators at ${away.join(", ") || "no other institutions"}.`);
    }

    return {
      update(state) {
        latest = { phase: state.phase, project: state.project, institution: state.institution };
        if (ready) update(latest);
      },
    };
  });
})();
