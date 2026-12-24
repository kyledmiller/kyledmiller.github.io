// /work/ page: the topic timeline. Registers itself with work_map.js (see the note at the top there).
//
// What it draws
//   • One row per tag, under its category and group (from `topics` in _data/work_map.yml).
//   • Each project is a bar in every row it's tagged with, from its start year to its end year.
//     Projects that overlap in time stack as thin lanes, so a busy topic gets visibly thicker.
//   • Phases are shaded columns. The current phase is drawn fully, earlier phases fade back,
//     later phases are hidden. During playback each project's bars draw in, one project at a time.
// Hovering a bar or a card highlights that project's bars across every row; hovering a topic
// highlights all its projects. Hovering a bar or topic also lights up the matching project cards
// and papers beside the chart. Clicking a topic selects it (filters the cards); clicking a bar
// selects the project.
(function () {
  "use strict";

  const LANE_H = 3; // bar thickness
  const LANE_GAP = 1;
  const LANE_PAD = 6; // above and below a row's bars, together
  const ROW_MIN = 14; // a one-lane row
  const NARROW = 480; // px; below this (phones) the layout is compact: see layout()
  const LINE_H = 12; // a line of a compact (11-px) topic label
  const HEAD = 28; // phase names + years
  const CAT_H = 18; // a category header ("METHODS")
  const CAT_GAP = 10; // above each category after the first
  const GROUP_H = 14; // a group header ("Machine learning")
  const GROW = 600; // one project's bars drawing in
  const STAGGER = 220; // between projects during playback
  const OUT = 250; // what was showing fading out before a build-up
  const MOVE = 400; // phones: rows sliding to a new phase's layout
  const FADE = 400;

  (window.WorkMapViews = window.WorkMapViews || []).push(function topicsView(el, ctx) {
    const d3 = window.d3;
    if (!d3) return null;

    const { data, phases, inst, esc, years } = ctx;
    const dur = ctx.reduceMotion ? 0 : FADE;
    const thisYear = new Date().getFullYear();
    const endYear = (v) => (v === "present" ? thisYear : v);
    // Only years some project touches get a column; the axis skips the rest (e.g. a year between
    // undergrad and grad school with no project). Each column is one year wide.
    const YEARS = [...new Set(data.projects.filter((p) => p.start != null).flatMap((p) => d3.range(p.start, endYear(p.end ?? p.start) + 1)))].sort((a, b) => a - b);
    // Columns before year y (fractions within a shown year count too): a skipped year has no width.
    const colOf = (y) => {
      const f = Math.floor(y);
      return YEARS.filter((v) => v < f).length + (YEARS.includes(f) ? y - f : 0);
    };
    const phaseIdx = (id) => phases.findIndex((p) => p.id === id);

    // Rows: category header, group header, tag rows. Bars: one per (tag, project), packed into lanes.
    const rows = [];
    const bars = [];
    const sections = []; // one per category: a faint rule above it, every other one tinted
    // Topics no project uses are left out (the build warns about them).
    const used = (t) => data.projects.some((p) => p.tags.includes(t));
    const topics = data.topics
      .map((cat) => ({ ...cat, groups: cat.groups.map((g) => ({ ...g, tags: g.tags.filter(used) })).filter((g) => g.tags.length) }))
      .filter((cat) => cat.groups.length);
    topics.forEach((cat, ci) => {
      const head = { kind: "cat", text: cat.category.toUpperCase() };
      sections.push({ ci, head, rows: [] });
      rows.push(head);
      cat.groups.forEach((g) => {
        rows.push({ kind: "group", text: g.name });
        g.tags.forEach((tag) => {
          const projs = data.projects
            .filter((p) => p.tags.includes(tag) && p.start != null)
            .sort((a, b) => a.start - b.start || endYear(a.end) - endYear(b.end));
          const row = { kind: "tag", text: tag, tag, projects: projs };
          const laneEnd = [];
          projs.forEach((p) => {
            const s = p.start;
            const e = endYear(p.end ?? p.start) + 1; // a 2024–2024 project covers all of 2024
            let lane = laneEnd.findIndex((end) => end <= s);
            if (lane < 0) lane = laneEnd.push(e) - 1;
            else laneEnd[lane] = e;
            bars.push({ key: `${tag}|${p.id}`, row, project: p, s, e, lane });
          });
          row.lanes = Math.max(1, laneEnd.length);
          rows.push(row);
          sections[ci].rows.push(row);
        });
      });
    });
    const tagRows = rows.filter((r) => r.kind === "tag");

    // Phase columns: each runs to the next phase's start (phases share their boundary year).
    const bands = phases.map((ph, i) => ({ ph, s: ph.start, e: i < phases.length - 1 ? phases[i + 1].start : endYear(ph.end) + 1 }));

    // ---------------------------------------------------------------- skeleton
    const fig = document.createElement("figure");
    fig.className = "wm-tl";
    fig.innerHTML = `
      <div class="wm-tl-frame">
        <svg role="img" aria-labelledby="wm-tl-desc"><desc id="wm-tl-desc"></desc></svg>
        <div class="wm-tip" role="tooltip" hidden></div>
      </div>`;
    el.appendChild(fig);
    const frame = fig.querySelector(".wm-tl-frame");
    const svg = d3.select(frame).select("svg");
    const tip = fig.querySelector(".wm-tip");

    const gSections = svg.append("g");
    const gBands = svg.append("g");
    const gHead = svg.append("g");
    // Row highlights, then the bars, then the labels: a bar that runs under a topic's name stays
    // behind it.
    const gRowBg = svg.append("g");
    const gBars = svg.append("g");
    const gRows = svg.append("g");
    const gHit = svg.append("g");

    const stripe = gSections.selectAll("rect").data(sections.filter((c) => c.ci % 2 === 1)).join("rect").attr("class", "wm-tl-stripe");
    const rule = gSections.selectAll("line").data(sections.slice(1)).join("line").attr("class", "wm-tl-rule");
    const band = gBands.selectAll("rect").data(bands).join("rect").attr("class", "wm-tl-band");
    const divider = gBands.selectAll("line").data(bands.slice(1)).join("line").attr("class", "wm-tl-divider");
    const phaseLabel = gHead.selectAll("text.wm-tl-phase").data(bands).join("text").attr("class", "wm-tl-phase").attr("text-anchor", "middle").text((b) => b.ph.title);

    const rowBg = gRowBg.selectAll("rect").data(tagRows).join("rect").attr("class", "wm-tl-rowbg");
    const rowG = gRows.selectAll("g").data(rows).join("g");
    const rowText = rowG
      .append("text")
      .attr("class", (r) => (r.kind === "cat" ? "wm-tl-cat" : r.kind === "group" ? "wm-tl-group" : "wm-tl-tag"))
      .text((r) => r.text);
    const tagText = rowText.filter((r) => r.kind === "tag");

    const bar = gBars
      .selectAll("rect")
      .data(bars, (b) => b.key)
      .join("rect")
      .attr("class", "wm-tbar")
      .attr("rx", 2)
      .attr("height", LANE_H)
      .style("opacity", 0);

    const hit = gHit
      .selectAll("g")
      .data(tagRows)
      .join("g")
      .attr("class", "wm-tl-row")
      .attr("tabindex", 0)
      .attr("role", "button")
      .attr("aria-label", (r) => `${r.tag}: ${r.projects.length === 1 ? "1 project" : `${r.projects.length} projects`}. Select to filter.`);
    hit.append("rect").attr("class", "wm-tl-hit");

    // ----------------------------------------------------------------- layout
    let ready = false;
    let latest = null;
    let x = null; // year → px
    let x0 = 0; // where the time axis starts
    const hover = { project: null, tag: null };
    let prevPhase = null;
    let laidOutAt = 0; // width of the last layout
    let compact = false; // phones: see layout()
    let layoutPhase = null; // the phase a compact layout was made for

    // Topic names sit in a column on the left, bars to their right. On phones (compact) the column
    // is at most 40% of the width, in smaller text, and a long name wraps onto two lines; and a
    // single phase keeps only its own topics (and the groups and categories they're in).
    // animate: slide to the new layout (a phone's re-pack for a phase change) rather than jump;
    // rows and sections leaving fade out, arriving ones fade in.
    function layout(animate = false) {
      const W = frame.clientWidth;
      if (!W) return false; // hidden tab: wait until shown
      laidOutAt = W;
      compact = W < NARROW;
      svg.classed("is-compact", compact);
      const phase = latest?.phase;
      layoutPhase = phase;
      const fold = compact && phase && phase !== "all";
      const inPhase = (r) => r.projects.some((p) => p.phase === phase);
      rows.forEach((r) => (r.hidden = fold && r.kind === "tag" && !inPhase(r)));
      rows.forEach((r, i) => {
        if (r.kind === "tag") return;
        // A header hides when every topic under it (up to the next header of its rank or higher) does.
        let j = i + 1;
        let any = false;
        while (j < rows.length && (rows[j].kind === "tag" || (r.kind === "cat" && rows[j].kind === "group"))) {
          if (rows[j].kind === "tag" && !rows[j].hidden) any = true;
          j++;
        }
        r.hidden = fold && !any;
      });

      // Topic names: one line, or (compact, too long for the column) two, split at the space
      // nearest the middle.
      const maxCol = compact ? W * 0.4 : W * 0.42;
      tagText.each(function (r) {
        const text = d3.select(this);
        text.selectAll("tspan").remove();
        text.text(r.text);
        r.lines = 1;
        r.textW = this.getComputedTextLength();
        if (compact && r.textW + 14 > maxCol && r.text.includes(" ")) {
          const words = r.text.split(" ");
          let best = 1;
          let bestDiff = Infinity;
          for (let i = 1; i < words.length; i++) {
            const diff = Math.abs(words.slice(0, i).join(" ").length - words.slice(i).join(" ").length);
            if (diff < bestDiff) [best, bestDiff] = [i, diff];
          }
          text.text(null);
          text.append("tspan").text(words.slice(0, best).join(" "));
          text.append("tspan").attr("dy", LINE_H).text(words.slice(best).join(" "));
          r.lines = 2;
          r.textW = d3.max(text.selectAll("tspan").nodes(), (t) => t.getComputedTextLength());
        }
      });
      const labelW = Math.min(maxCol, d3.max(tagRows.filter((r) => !r.hidden), (r) => r.textW) + (compact ? 16 : 22));
      x0 = labelW;
      const left = x0 + 2;
      const colW = (W - 2 - left) / Math.max(1, YEARS.length);
      x = (y) => left + colW * colOf(y); // year → px
      x.invert = (px) => {
        const c = (px - left) / colW;
        const i = Math.max(0, Math.min(YEARS.length - 1, Math.floor(c)));
        return YEARS[i] + Math.max(0, Math.min(1, c - i)); // px → year (within its column)
      };

      // Rows, top to bottom.
      let y = HEAD;
      let firstCat = true;
      rows.forEach((r) => {
        if (r.hidden) {
          r.top = y;
          r.h = 0;
          r.barTop = y;
          return;
        }
        if (r.kind === "cat") {
          y += firstCat ? 2 : CAT_GAP; // room for the rule between categories
          firstCat = false;
          r.top = y;
          r.h = CAT_H;
        } else if (r.kind === "group") {
          r.top = y;
          r.h = GROUP_H;
        } else {
          const lanesH = r.lanes * LANE_H + (r.lanes - 1) * LANE_GAP;
          r.top = y;
          r.h = Math.max(ROW_MIN, lanesH + LANE_PAD, r.lines * LINE_H + 2);
          r.barTop = y + (r.h - lanesH) / 2;
        }
        y += r.h;
      });
      const H = y + 4;
      const move = (sel) => (animate ? sel.interrupt("layout").transition("layout").duration(MOVE).ease(d3.easeCubicInOut) : sel.interrupt("layout"));
      // Show or hide; animated, what's leaving fades out (then hides) and what's arriving fades in.
      const showIf = (sel, hidden) => {
        sel.interrupt("fold");
        if (!animate) {
          sel.style("display", (d) => (hidden(d) ? "none" : null)).style("opacity", null);
          return;
        }
        sel.each(function (d) {
          const el = d3.select(this);
          const shown = this.style.display !== "none";
          if (!hidden(d)) {
            if (!shown) el.style("opacity", 0).style("display", null);
            el.transition("fold").duration(MOVE).style("opacity", 1).on("end", () => el.style("opacity", null));
          } else if (shown) {
            el.transition("fold").duration(MOVE / 2).style("opacity", 0).on("end", () => el.style("display", "none").style("opacity", null));
          }
        });
      };
      svg.attr("width", W);
      move(svg).attr("height", H).attr("viewBox", `0 0 ${W} ${H}`);

      showIf(rowG, (r) => r.hidden);
      move(rowText)
        .attr("x", (r) => (r.kind === "tag" ? 10 : 0))
        .attr("y", (r) =>
          r.kind === "cat" ? r.top + 14 : r.kind === "group" ? r.top + 11 : r.lines === 2 ? r.top + r.h / 2 - 2 : r.top + (r.h + (compact ? 7 : 8)) / 2
        );
      tagText.selectAll("tspan").attr("x", 10);
      // Category sections: from the header to the last tag row, with a margin on either side.
      sections.forEach((c) => {
        const last = c.rows[c.rows.length - 1];
        c.hidden = c.head.hidden;
        c.y0 = c.head.top - CAT_GAP / 2;
        c.y1 = last.top + last.h + CAT_GAP / 2;
      });
      showIf(stripe, (c) => c.hidden);
      showIf(rule, (c) => c.hidden || c === sections.find((o) => !o.hidden)); // none above the first shown
      move(stripe).attr("x", 0).attr("width", W).attr("y", (c) => c.y0).attr("height", (c) => c.y1 - c.y0);
      move(rule).attr("x1", 0).attr("x2", W).attr("y1", (c) => c.y0).attr("y2", (c) => c.y0);
      showIf(rowBg, (r) => r.hidden);
      move(rowBg).attr("x", 0).attr("y", (r) => r.top).attr("width", W).attr("height", (r) => r.h);

      move(band).attr("x", (b) => x(b.s)).attr("width", (b) => x(b.e) - x(b.s)).attr("y", 0).attr("height", H);
      move(divider).attr("x1", (b) => x(b.s)).attr("x2", (b) => x(b.s)).attr("y1", 0).attr("y2", H);
      move(phaseLabel).attr("x", (b) => (x(b.s) + x(b.e)) / 2).attr("y", 11);
      phaseLabel.style("display", null);
      phaseLabel.style("display", function (b) {
        return this.getComputedTextLength() + 6 > x(b.e) - x(b.s) ? "none" : null; // doesn't fit: the phase bar names it
      });

      // Year labels, as dense as fits, centred on their year.
      const step = [1, 2, 4, 5, 10].find((k) => k * colW >= 34) || 10;
      const ticks = YEARS.filter((yr, i) => i % step === 0);
      gHead
        .selectAll("text.wm-tl-year")
        .data(ticks)
        .join("text")
        .attr("class", "wm-tl-year")
        .attr("text-anchor", "middle")
        .text((yr) => yr)
        .call((t) => move(t).attr("x", (yr) => x(yr + 0.5)).attr("y", 23));

      bars.forEach((b) => {
        b.x = x(b.s) + 1;
        b.w = Math.max(3, x(b.e) - x(b.s) - 2); // a 1-px gap between back-to-back projects
        b.y = b.row.barTop + b.lane * (LANE_H + LANE_GAP);
      });
      // Bars in rows that are leaving fade with the row's update (to nothing) and hide once moved.
      if (animate) {
        bar.filter((b) => !b.row.hidden).style("display", null);
        move(bar)
          .attr("x", (b) => b.x)
          .attr("y", (b) => b.y)
          .attr("width", (b) => b.w)
          .on("end", function (b) { if (b.row.hidden) this.style.display = "none"; });
      } else move(bar).attr("x", (b) => b.x).attr("y", (b) => b.y).style("display", (b) => (b.row.hidden ? "none" : null));
      hit.style("display", (r) => (r.hidden ? "none" : null));
      move(hit.select("rect")).attr("x", 0).attr("y", (r) => r.top).attr("width", W).attr("height", (r) => r.h);
      return true;
    }

    new ResizeObserver(() => {
      if (ready && frame.clientWidth === laidOutAt) return; // already laid out at this width
      if (!layout()) return;
      const first = !ready;
      ready = true;
      if (latest) update(latest, true); // after a resize, show the current state without animating
      if (first) emphasize();
    }).observe(frame);
    // Topic names are measured to size the label column; if that happened before the web font
    // arrived, the wider real text would run into the bars. Measure again once fonts are in.
    document.fonts?.ready.then(() => {
      if (!ready || !layout()) return;
      if (latest) update(latest, true);
      emphasize();
    });

    // -------------------------------------------------------------- emphasis

    // Projects to highlight: what's hovered, else what's selected.
    function hotProjects() {
      const s = latest || {};
      const withTag = (tag) => new Set(data.projects.filter((p) => p.tags.includes(tag)).map((p) => p.id));
      if (hover.project) return new Set([hover.project]);
      if (hover.tag) return withTag(hover.tag);
      if (s.project) return new Set([s.project]);
      if (s.tag) return withTag(s.tag);
      if (s.institution) {
        const id = s.institution;
        return new Set(
          ctx
            .projectsIn(s.phase)
            .filter((p) => p.institution === id || p.collaborator_institutions.includes(id) || p.people.some((pid) => ctx.people[pid]?.institution === id))
            .map((p) => p.id)
        );
      }
      return null;
    }

    function emphasize() {
      const s = latest || {};
      const hot = hotProjects();
      svg.classed("has-focus", !!hot);
      bar.classed("is-hot", (b) => !!hot && hot.has(b.project.id));
      tagText.classed("is-hot", (r) => !!hot && r.projects.some((p) => hot.has(p.id)));
      rowBg
        .classed("is-hover", (r) => r.tag === hover.tag)
        .classed("is-selected", (r) => r.tag === s.tag);
    }

    // ------------------------------------------------------------- pointer

    // The bar under the pointer in a row, if any (only bars on screen count).
    function barAt(r, px, py) {
      if (px < x0) return null;
      const yr = x.invert(px);
      const inRow = bars.filter((b) => b.row === r && b.on && yr >= b.s && yr < b.e);
      if (!inRow.length) return null;
      const lane = Math.floor((py - r.barTop) / (LANE_H + LANE_GAP));
      return inRow.find((b) => b.lane === lane) || d3.least(inRow, (b) => Math.abs(b.lane - lane));
    }

    let under = null; // the bar the pointer last touched
    // The project cards and papers for what the pointer is on: a bar's project, or every project
    // with a hovered tag.
    const lightCards = () =>
      ctx.highlightProjects?.(hover.project ? [hover.project] : hover.tag ? data.projects.filter((p) => p.tags.includes(hover.tag)).map((p) => p.id) : []);
    hit
      .on("pointermove", function (e, r) {
        const [px, py] = d3.pointer(e, svg.node());
        under = barAt(r, px, py);
        const project = under ? under.project.id : null;
        const tag = under ? null : r.tag;
        if (project !== hover.project || tag !== hover.tag) {
          hover.project = project;
          hover.tag = tag;
          emphasize();
          lightCards();
        }
        showTip(e.clientX, e.clientY, under ? barTip(under) : tagTip(r));
      })
      .on("pointerleave", () => {
        under = null;
        hover.project = hover.tag = null;
        hideTip();
        emphasize();
        lightCards();
      })
      .on("click", (e, r) => {
        e.stopPropagation();
        hideTip();
        if (under) ctx.selectProject(under.project.id);
        else ctx.selectTag(r.tag);
      })
      .on("keydown", (e, r) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          ctx.selectTag(r.tag);
        }
      })
      .on("focus", (e, r) => {
        hover.tag = r.tag;
        emphasize();
        lightCards();
      })
      .on("blur", () => {
        hover.tag = null;
        emphasize();
        lightCards();
      });
    svg.on("click", () => ctx.clearSelection());

    function showTip(cx, cy, html) {
      tip.innerHTML = html;
      tip.hidden = false;
      const f = frame.getBoundingClientRect();
      const left = cx - f.left - tip.offsetWidth / 2;
      const top = cy - f.top - tip.offsetHeight - 14;
      tip.style.left = `${Math.max(4, Math.min(left, f.width - tip.offsetWidth - 4))}px`;
      tip.style.top = `${top < 0 ? cy - f.top + 18 : top}px`;
    }
    function hideTip() {
      tip.hidden = true;
    }

    function barTip(b) {
      const p = b.project;
      const where = p.institution ? inst[p.institution]?.short : "Independent";
      return `<strong>${esc(p.title)}</strong><br><span class="wm-muted">${esc(where)} · ${esc(years(p))}</span>`;
    }
    function tagTip(r) {
      const n = r.projects.length;
      return `<strong>${esc(r.tag)}</strong><br><span class="wm-muted">${esc(ctx.tagCategory[r.tag])}</span><br>${n === 1 ? "1 project" : `${n} projects`}`;
    }

    // ---------------------------------------------------------------- update

    // moved: a phone's re-pack is sliding into place (layout(true)); the build-up starts after it.
    function update(state, instant = false, moved = false) {
      const cur = state.phase === "all" ? Infinity : phaseIdx(state.phase);
      const status = (ph) => (state.phase === "all" || ph === state.phase ? "current" : phaseIdx(ph) < cur ? "past" : "future");
      const OPACITY = { current: 1, past: 0.3, future: 0 };

      // Playback builds the phase up one project at a time, in date order. Starting afresh (from
      // All, or Play replaying this phase), its bars fade out quickly (OUT ms) and draw again.
      bar.interrupt("out");
      const seq = !!(state.playing && dur && !instant && state.phase !== "all");
      const clear = seq && (prevPhase === "all" || !!state.fresh);
      const T0 = Math.max(clear ? OUT : 0, moved ? MOVE : 0);
      prevPhase = state.phase;
      const queue = ctx.projectsIn(state.phase).slice().sort((a, b) => a.start - b.start || endYear(a.end) - endYear(b.end));
      const at = new Map(queue.map((p, i) => [p.id, T0 + i * STAGGER]));
      const busy = seq ? T0 + (queue.length ? (queue.length - 1) * STAGGER + GROW : 0) : 0;

      bar.each(function (b) {
        const node = d3.select(this);
        const to = b.row.hidden ? 0 : OPACITY[status(b.project.phase)]; // a folded-away row's bars go
        const grows = seq && to > 0 && at.has(b.project.id);
        if (clear && grows) node.transition("out").duration(OUT).style("opacity", 0);
        const from = clear && grows ? 0 : +node.style("opacity");
        b.on = to > 0;
        node.interrupt();
        if (grows && from === 0) {
          // Nothing changes until its turn (so a fade-out runs undisturbed), then it draws in.
          node
            .transition()
            .delay(at.get(b.project.id))
            .duration(0)
            .on("start", function () { d3.select(this).interrupt("layout").attr("x", b.x).attr("y", b.y).style("opacity", 1).attr("width", 0); })
            .transition()
            .duration(GROW)
            .ease(d3.easeCubicOut)
            .attr("width", b.w);
        } else {
          if (!moved) node.attr("width", b.w); // (sliding: the re-pack sets it)
          node.transition().duration(instant ? 0 : dur).style("opacity", to);
        }
      });

      // Topic labels: full strength when the phase has them, faded otherwise. During playback a
      // label lights up when its first bar starts drawing.
      tagText.each(function (r) {
        const sts = r.projects.map((p) => status(p.phase));
        const to = sts.includes("current") ? 1 : sts.includes("past") ? 0.55 : 0.35;
        const firstAt = seq ? d3.min(r.projects.filter((p) => at.has(p.id)), (p) => at.get(p.id)) : null;
        const node = d3.select(this).interrupt();
        if (firstAt != null)
          node
            .transition()
            .duration(Math.min(200, firstAt))
            .style("opacity", 0.35)
            .transition()
            .delay(Math.max(0, firstAt - 200))
            .duration(200)
            .style("opacity", to);
        else node.transition().duration(instant ? 0 : dur).style("opacity", to);
      });
      hit.style("cursor", null);

      band.classed("is-current", (b) => b.ph.id === state.phase);
      phaseLabel.classed("is-current", (b) => b.ph.id === state.phase);
      emphasize();

      // Text alternative
      const on = tagRows.filter((r) => r.projects.some((p) => status(p.phase) === "current")).map((r) => r.tag);
      svg
        .select("desc")
        .text(`Topics${state.phase === "all" ? "" : ` in ${ctx.phaseOf(state.phase).title}`}, by year: ${on.join(", ") || "none"}.`);
      // When each project shows (its bars start), so its card and papers can come in with it.
      return seq ? { busy, reveal: Object.fromEntries(queue.map((p) => [p.id, at.get(p.id)])) } : busy;
    }

    return {
      label: "Topic timeline",
      short: "Timeline", // tab name when the row is tight (phones)
      // Returns how long (ms) the animations it just started will take.
      update(state) {
        latest = { phase: state.phase, project: state.project, institution: state.institution, tag: state.tag, playing: state.playing, fresh: state.fresh };
        const moved = ready && compact && latest.phase !== layoutPhase && !state.instant && !!dur;
        if (!ready && layout()) ready = true; // just shown: lay out now, so this update can animate
        else if (ready && compact && latest.phase !== layoutPhase) layout(moved); // phones: this phase's topics only
        return ready ? update(latest, !!state.instant, moved) : 0;
      },
      // Called by work_map.js when a project card is hovered or focused (null when it leaves).
      hover(projectId) {
        hover.project = projectId;
        if (ready) emphasize();
      },
    };
  });
})();
