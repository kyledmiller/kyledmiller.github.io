// /work/ page: the topic web. Registers itself with work_map.js (see the note at the top there).
//
// What it draws
//   • Each tag is a dot, sized by how many projects use it, clustered with the rest of its group
//     (a rounded box labelled with the group's name). Each category is a column, left to right:
//     Methods → Materials → Applications. Phones get two columns (Methods | Materials over
//     Applications), or one, with tighter spacing, and a single phase folds up its empty groups.
//   • A line joins two tags when a project uses both; thicker when several projects do.
//   • Phases: a single phase shows only its own tags and links; "All" shows everything.
//     During playback each project lights up its tags and draws the links between them,
//     one project at a time.
// Hovering a tag highlights its links and neighbours; hovering a card highlights that project's
// tags. Clicking a tag selects it (filters the cards).
// The layout is computed directly (no simulation), so it's the same on every load.
// Topics no project uses are left out.
(function () {
  "use strict";

  const STEP = 320; // between projects during playback
  const POP = 400; // a tag popping in
  const LINE = 500; // a link drawing
  const OUT = 250; // what was showing fading out before a build-up
  const MOVE = 400; // phones: boxes and topics sliding to a new phase's layout
  const FADE = 400;
  const LABEL_GAP = 12; // node edge → label baseline

  (window.WorkMapViews = window.WorkMapViews || []).push(function webView(el, ctx) {
    const d3 = window.d3;
    if (!d3) return null;

    const { data, phases, esc } = ctx;
    const dur = ctx.reduceMotion ? 0 : FADE;
    const phaseIdx = (id) => phases.findIndex((p) => p.id === id);

    // ------------------------------------------------------------------ data
    const groups = [];
    const nodes = [];
    // Topics no project uses are left out (the build warns about them).
    const topics = data.topics
      .map((cat) => ({
        category: cat.category,
        groups: cat.groups
          .map((g) => ({ name: g.name, tags: g.tags.filter((t) => data.projects.some((p) => p.tags.includes(t))) }))
          .filter((g) => g.tags.length),
      }))
      .filter((cat) => cat.groups.length);
    topics.forEach((cat, ci) =>
      cat.groups.forEach((g) => {
        const group = { name: g.name, category: cat.category, ci, gi: groups.length, nodes: [] };
        groups.push(group);
        g.tags.forEach((tag) => {
          const projects = data.projects.filter((p) => p.tags.includes(tag));
          const n = { tag, group, projects, r: 4 + 2.2 * Math.sqrt(projects.length) };
          group.nodes.push(n);
          nodes.push(n);
        });
      })
    );
    const byTag = Object.fromEntries(nodes.map((n) => [n.tag, n]));

    const linkMap = new Map();
    data.projects.forEach((p) => {
      const tags = [...p.tags].sort();
      tags.forEach((a, i) =>
        tags.slice(i + 1).forEach((b) => {
          const key = `${a}|${b}`;
          if (!linkMap.has(key)) linkMap.set(key, { key, source: byTag[a], target: byTag[b], projects: [] });
          linkMap.get(key).projects.push(p);
        })
      );
    });
    const links = [...linkMap.values()];
    const neighbours = (tag) => {
      const out = new Set([tag]);
      links.forEach((l) => {
        if (l.source.tag === tag) out.add(l.target.tag);
        if (l.target.tag === tag) out.add(l.source.tag);
      });
      return out;
    };

    // -------------------------------------------------------------- skeleton
    const fig = document.createElement("figure");
    fig.className = "wm-web";
    fig.innerHTML = `
      <div class="wm-web-frame">
        <svg role="img" aria-labelledby="wm-web-desc"><desc id="wm-web-desc"></desc></svg>
        <div class="wm-tip" role="tooltip" hidden></div>
      </div>`;
    el.appendChild(fig);
    const frame = fig.querySelector(".wm-web-frame");
    const svg = d3.select(frame).select("svg");
    const tip = fig.querySelector(".wm-tip");

    const gCats = svg.append("g");
    const gHulls = svg.append("g");
    const gLinks = svg.append("g");
    const gNodes = svg.append("g");

    const cats = topics.map((c, ci) => ({ name: c.category, groups: groups.filter((g) => g.ci === ci) }));
    const cat = gCats.selectAll("g").data(cats).join("g").attr("class", "wm-wc");
    cat.append("rect").attr("rx", 12);
    cat.append("text").text((c) => c.name.toUpperCase());

    const hull = gHulls.selectAll("g").data(groups).join("g").attr("class", "wm-wg");
    hull.append("rect").attr("rx", 10);
    hull.append("text").text((g) => g.name);
    hull.append("title").text((g) => `${g.category} › ${g.name}`);

    const link = gLinks
      .selectAll("g")
      .data(links, (l) => l.key)
      .join("g")
      .style("opacity", 0);
    link.append("path").attr("class", "wm-we").style("stroke-width", (l) => `${1.2 + 1.3 * (Math.min(l.projects.length, 4) - 1)}px`);
    link.append("path").attr("class", "wm-we-hit");

    const node = gNodes
      .selectAll("g")
      .data(nodes, (n) => n.tag)
      .join("g")
      .attr("class", "wm-wn")
      .attr("tabindex", 0)
      .attr("role", "button")
      .attr("aria-label", (n) => `${n.tag}: ${n.projects.length === 1 ? "1 project" : `${n.projects.length} projects`}. Select to filter.`)
      .style("opacity", 0);
    node.append("circle").attr("class", "wm-wn-hit");
    node.append("circle").attr("class", "wm-wn-dot").attr("r", (n) => n.r);
    const label = node
      .append("text")
      .attr("class", "wm-wn-label")
      .attr("text-anchor", "middle")
      .attr("y", (n) => n.r + LABEL_GAP)
      .text((n) => n.tag);
    node.select(".wm-wn-hit").attr("r", (n) => Math.max(n.r + 6, 12));

    // ---------------------------------------------------------------- layout
    let ready = false;
    let latest = null;
    let laidOutAt = 0;
    const hover = { project: null, tag: null, link: null };
    let prevPhase = null;
    let ncols = 3; // 3: a column per category; 2: Methods | Materials over Applications; 1: stacked
    let compact = false; // fewer columns than categories (phones): tighter, and a phase's empty groups fold up
    let layoutPhase = null; // the phase a compact layout was made for

    // Categories are columns, read left to right: Methods → Materials → Applications, each as wide
    // as its share of the topics. Narrower screens use two columns (Methods, then Materials over
    // Applications), or one. Inside a column, groups stack top to bottom; inside a group, tags sit
    // in centred rows, ordered so tags linked to columns on the right sit to the right (and vice
    // versa), which keeps lines from crossing. In a compact layout showing one phase, a group with
    // none of that phase's topics shrinks to its name, and a category with none to its title.
    // animate: slide to the new layout (a phone's re-pack for a phase change) rather than jump.
    function layout(force = false, animate = false) {
      const W = frame.clientWidth;
      if (!W) return false; // hidden tab: wait until shown
      if (ready && !force && Math.abs(W - laidOutAt) < 8) return true; // small resize: keep the layout
      laidOutAt = W;
      const CG = 14; // gap between columns
      const MIN_COL = 165;
      ncols = (W - CG * (cats.length - 1)) / cats.length >= MIN_COL ? cats.length : cats.length > 2 && (W - CG) / 2 >= MIN_COL ? 2 : 1;
      compact = ncols < cats.length;
      const narrow = W < 520;
      svg.classed("is-narrow", narrow);
      // (Phones: everything tighter, so the web fits on a screen below the tabs.)
      const CP = compact ? 5 : 8; // panel padding around its groups
      const PAD = compact ? 5 : 8; // group box padding around its tags
      const HEAD = compact ? 17 : 22; // room for the group's name
      const HEAD_C = compact ? 22 : 30; // room for the category's name
      const GG = compact ? 5 : 10; // gap between groups in a column
      const GAP_X = compact ? 6 : 8; // between tags in a row
      const GAP_Y = compact ? 1 : 6; // between rows
      const CAT_GAP = compact ? 8 : 16; // between categories sharing a column
      const GAP_L = compact ? 9 : LABEL_GAP; // dot edge → label baseline
      const LINE = compact ? 11.5 : 13; // a wrapped label's second line

      // Dots: smaller on phones.
      nodes.forEach((n) => (n.r = compact ? 3 + 1.6 * Math.sqrt(n.projects.length) : 4 + 2.2 * Math.sqrt(n.projects.length)));
      node.select(".wm-wn-dot").attr("r", (n) => n.r);
      node.select(".wm-wn-hit").attr("r", (n) => Math.max(n.r + 6, 12));
      label.attr("y", (n) => n.r + GAP_L);

      // Which column each category goes in, and the columns' widths: with a column each, a share of
      // the width by number of tags (none narrower than MIN_COL); otherwise equal.
      cats.forEach((c, i) => (c.col = ncols === cats.length ? i : ncols === 2 ? Math.min(i, 1) : 0));
      if (ncols < cats.length) cats.forEach((c) => (c.w = (W - CG * (ncols - 1)) / ncols));
      else {
        const counts = cats.map((c) => d3.sum(c.groups, (g) => g.nodes.length));
        let fixed = new Set();
        for (let k = 0; k < cats.length; k++) {
          const left = W - CG * (cats.length - 1) - fixed.size * MIN_COL;
          const total = d3.sum(counts.filter((_, i) => !fixed.has(i)));
          cats.forEach((c, i) => (c.w = fixed.has(i) ? MIN_COL : (left * counts[i]) / total));
          const short = cats.findIndex((c, i) => !fixed.has(i) && c.w < MIN_COL);
          if (short < 0) break;
          fixed.add(short);
        }
      }

      // Topics this layout makes room for: all of them, except in a compact layout of one phase.
      const phase = latest?.phase;
      layoutPhase = phase;
      const shows = (n) => !compact || !phase || phase === "all" || n.projects.some((p) => p.phase === phase);

      // Labels: long ones wrap onto two lines (split at the space nearest the middle) when that lets
      // two tags share a row.
      label.each(function (n) {
        const inner = cats[n.group.ci].w - 2 * CP - 2 * PAD;
        const text = d3.select(this);
        text.selectAll("tspan").remove();
        text.text(n.tag);
        let lines = 1;
        if (this.getComputedTextLength() > inner / 2 - 10 && n.tag.includes(" ")) {
          const words = n.tag.split(" ");
          let best = 1;
          let bestDiff = Infinity;
          for (let i = 1; i < words.length; i++) {
            const diff = Math.abs(words.slice(0, i).join(" ").length - words.slice(i).join(" ").length);
            if (diff < bestDiff) [best, bestDiff] = [i, diff];
          }
          text.text(null);
          text.append("tspan").attr("x", 0).text(words.slice(0, best).join(" "));
          text.append("tspan").attr("x", 0).attr("dy", LINE).text(words.slice(best).join(" "));
          lines = 2;
        }
        const w = lines === 1 ? this.getComputedTextLength() : d3.max(text.selectAll("tspan").nodes(), (t) => t.getComputedTextLength());
        n.hw = Math.max(n.r, w / 2) + 2;
        n.up = n.r;
        n.down = n.r + GAP_L + 2 + (lines - 1) * LINE;
      });

      // Place the columns, then each group's tags in rows, then stack the groups.
      const colX = [];
      const colY = [];
      let x = 0;
      cats.forEach((c) => {
        if (colX[c.col] != null) return;
        colX[c.col] = x;
        colY[c.col] = 0;
        x += c.w + CG;
      });
      const colOf = (g) => cats[g.ci].col;
      cats.forEach((c) => {
        c.x0 = colX[c.col];
        c.x1 = c.x0 + c.w;
        c.y0 = colY[c.col];
        c.headY = c.y0 + (compact ? 15 : 19);
        let cy = c.y0 + HEAD_C;
        const mid = (c.x0 + c.x1) / 2;
        const inner = c.w - 2 * CP - 2 * PAD;
        const anyShown = c.groups.some((g) => g.nodes.some(shows));
        c.groups.forEach((g) => {
          const shown = g.nodes.filter(shows);
          g.hidden = !anyShown; // a category with nothing: just its title
          g.textY = cy + (compact ? 12 : 14);
          // Topics left out of this layout wait, unseen, at the middle of their group's name.
          g.nodes.filter((n) => !shows(n)).forEach((n) => Object.assign(n, { x: mid, y: cy + HEAD / 2 }));
          if (!shown.length) {
            Object.assign(g, { x0: c.x0 + CP, x1: c.x1 - CP, y0: cy, y1: anyShown ? cy + HEAD : cy });
            if (anyShown) cy = g.y1 + GG;
            return;
          }
          const lean = (n) => {
            const away = links
              .filter((l) => l.source === n || l.target === n)
              .map((l) => colOf((l.source === n ? l.target : l.source).group) - colOf(g))
              .filter((d) => d !== 0);
            return ncols === 1 || !away.length ? 0 : d3.mean(away);
          };
          const order = shown.map((n, i) => ({ n, i, lean: lean(n) })).sort((a, b) => a.lean - b.lean || a.i - b.i);
          const rows = [[]];
          let used = 0;
          order.forEach(({ n }) => {
            const w = 2 * n.hw;
            if (rows[rows.length - 1].length && used + GAP_X + w > inner) {
              rows.push([]);
              used = 0;
            }
            used += (rows[rows.length - 1].length ? GAP_X : 0) + w;
            rows[rows.length - 1].push(n);
          });
          let ry = cy + HEAD;
          rows.forEach((row) => {
            const up = d3.max(row, (n) => n.up);
            const down = d3.max(row, (n) => n.down);
            const rowW = d3.sum(row, (n) => 2 * n.hw) + GAP_X * (row.length - 1);
            let rx = mid - rowW / 2;
            row.forEach((n) => {
              n.x = rx + n.hw;
              n.y = ry + up;
              rx += 2 * n.hw + GAP_X;
            });
            ry += up + down + GAP_Y;
          });
          Object.assign(g, { x0: c.x0 + CP, x1: c.x1 - CP, y0: cy, y1: ry - GAP_Y + PAD / 2 });
          cy = g.y1 + GG;
        });
        c.y1 = anyShown ? cy - GG + CP : c.y0 + HEAD_C - 4;
        colY[c.col] = c.y1 + CAT_GAP;
      });
      if (ncols > 1) {
        // Equal-height columns: the last category in each column reaches down to the tallest.
        const tallest = d3.max(cats, (c) => c.y1);
        colX.forEach((_, col) => {
          const last = cats.filter((c) => c.col === col).pop();
          if (last) last.y1 = tallest;
        });
      }

      // Boxes, topics and the chart's height slide to the new layout; groups folding away fade
      // first. Lines would have to be re-curved every frame to follow, so instead they fade out,
      // jump while unseen, and fade back once everything has arrived.
      const move = (sel) => (animate ? sel.interrupt("layout").transition("layout").duration(MOVE).ease(d3.easeCubicInOut) : sel.interrupt("layout"));
      move(cat.select("rect")).attr("x", (c) => c.x0).attr("y", (c) => c.y0).attr("width", (c) => c.x1 - c.x0).attr("height", (c) => c.y1 - c.y0);
      move(cat.select("text")).attr("x", (c) => c.x0 + CP + 2).attr("y", (c) => c.headY);
      hull.interrupt("layout");
      if (animate) {
        hull.filter((g) => !g.hidden).style("display", null).transition("layout").duration(MOVE).style("opacity", 1);
        hull
          .filter((g) => g.hidden)
          .transition("layout")
          .duration(MOVE / 2)
          .style("opacity", 0)
          .on("end", function () { this.style.display = "none"; });
      } else hull.style("display", (g) => (g.hidden ? "none" : null)).style("opacity", null);
      move(hull.select("rect")).attr("x", (g) => g.x0).attr("y", (g) => g.y0).attr("width", (g) => g.x1 - g.x0).attr("height", (g) => g.y1 - g.y0);
      move(hull.select("text")).attr("x", (g) => g.x0 + 8).attr("y", (g) => g.textY);

      move(node).attr("transform", (n) => `translate(${n.x},${n.y})`);
      const reshape = () => link.selectAll("path").attr("d", (l) => curve(l.source, l.target));
      gLinks.interrupt("layout");
      if (animate) {
        gLinks
          .transition("layout")
          .duration(120)
          .style("opacity", 0)
          .on("end", reshape)
          .transition()
          .delay(MOVE - 120)
          .duration(150)
          .style("opacity", 1);
      } else {
        reshape();
        gLinks.style("opacity", null);
      }

      const bottom = d3.max(cats, (c) => c.y1) + 2;
      svg.attr("width", W);
      move(svg).attr("viewBox", `0 -2 ${W} ${bottom + 2}`).attr("height", bottom + 2);
      return true;
    }

    // Lines between two groups in the same column bow out towards the column's outer edge
    // (left, or right in the last column), clear of the labels.
    function curve(a, b) {
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const ci = a.group.ci;
      if (ncols > 1 && a.group !== b.group && cats[b.group.ci].col === cats[ci].col) {
        const c = cats[ci];
        const cx = c.col === ncols - 1 ? c.x1 + 4 : c.x0 - 4;
        return `M${a.x},${a.y} Q${cx},${my} ${b.x},${b.y}`;
      }
      return `M${a.x},${a.y} Q${mx - (b.y - a.y) * 0.12},${my + (b.x - a.x) * 0.12} ${b.x},${b.y}`;
    }

    new ResizeObserver(() => {
      const wasReady = ready;
      if (ready && Math.abs(frame.clientWidth - laidOutAt) < 8) return; // same layout: leave any animation running
      if (!layout()) return;
      ready = true;
      if (latest) update(latest, true);
      else if (!wasReady) emphasize();
    }).observe(frame);

    // -------------------------------------------------------------- emphasis

    // Tags and links to highlight: what's hovered, else what's selected.
    function hotSets() {
      const s = latest || {};
      const fromProjects = (ps) => {
        const tags = new Set(ps.flatMap((p) => p.tags));
        const ids = new Set(ps.map((p) => p.id));
        return { tags, links: new Set(links.filter((l) => l.projects.some((p) => ids.has(p.id))).map((l) => l.key)) };
      };
      const fromTag = (tag) => ({ tags: neighbours(tag), links: new Set(links.filter((l) => l.source.tag === tag || l.target.tag === tag).map((l) => l.key)) });
      if (hover.link) {
        const l = linkMap.get(hover.link);
        return { tags: new Set([l.source.tag, l.target.tag]), links: new Set([l.key]) };
      }
      if (hover.tag) return fromTag(hover.tag);
      if (hover.project) return fromProjects([ctx.projById[hover.project]]);
      if (s.project) return fromProjects([ctx.projById[s.project]]);
      if (s.tag) return fromTag(s.tag);
      if (s.institution) {
        const id = s.institution;
        return fromProjects(
          ctx.projectsIn(s.phase).filter((p) => p.institution === id || p.collaborator_institutions.includes(id) || p.people.some((pid) => ctx.people[pid]?.institution === id))
        );
      }
      return null;
    }

    function emphasize() {
      const s = latest || {};
      const hot = hotSets();
      svg.classed("has-focus", !!hot);
      node.classed("is-hot", (n) => !!hot && hot.tags.has(n.tag)).classed("is-selected", (n) => n.tag === s.tag);
      link.select(".wm-we").classed("is-hot", (l) => !!hot && hot.links.has(l.key));
      // Hot links on top.
      link.filter((l) => hot && hot.links.has(l.key)).raise();
    }

    // ------------------------------------------------------------- pointer
    node
      .on("pointerenter focus", (e, n) => {
        hover.tag = n.tag;
        emphasize();
        ctx.highlightProjects?.(n.projects.map((p) => p.id)); // its cards, papers and positions
        showTip(e.currentTarget, nodeTip(n));
      })
      .on("pointerleave blur", () => {
        hover.tag = null;
        hideTip();
        emphasize();
        ctx.highlightProjects?.([]);
      })
      .on("click", (e, n) => {
        e.stopPropagation();
        hideTip();
        ctx.selectTag(n.tag);
      })
      .on("keydown", (e, n) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          ctx.selectTag(n.tag);
        }
      });
    link
      .select(".wm-we-hit")
      .on("pointerenter", (e, l) => {
        hover.link = l.key;
        emphasize();
        ctx.highlightProjects?.(l.projects.map((p) => p.id)); // the projects that pair these two topics
        showTip(e.currentTarget, linkTip(l), e);
      })
      .on("pointerleave", () => {
        hover.link = null;
        hideTip();
        emphasize();
        ctx.highlightProjects?.([]);
      })
      .on("click", (e, l) => {
        e.stopPropagation();
        if (l.projects.length === 1) ctx.selectProject(l.projects[0].id);
      });
    svg.on("click", () => ctx.clearSelection());

    function showTip(target, html, e) {
      tip.innerHTML = html;
      tip.hidden = false;
      const f = frame.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      const cx = e ? e.clientX : r.left + r.width / 2;
      const cy = e ? e.clientY : r.top;
      const top = cy - f.top - tip.offsetHeight - 10;
      tip.style.left = `${Math.max(4, Math.min(cx - f.left - tip.offsetWidth / 2, f.width - tip.offsetWidth - 4))}px`;
      tip.style.top = `${top < 0 ? (e ? cy : r.bottom) - f.top + 12 : top}px`;
    }
    function hideTip() {
      tip.hidden = true;
    }

    function nodeTip(n) {
      const partners = links
        .filter((l) => l.source === n || l.target === n)
        .map((l) => ({ other: l.source === n ? l.target : l.source, w: l.projects.length }))
        .sort((a, b) => b.w - a.w || a.other.tag.localeCompare(b.other.tag))
        .slice(0, 4)
        .map((x) => esc(x.other.tag));
      const k = n.projects.length;
      return `<strong>${esc(n.tag)}</strong><br><span class="wm-muted">${esc(n.group.category)} › ${esc(n.group.name)}</span>
        <br>${k === 1 ? "1 project" : `${k} projects`}${partners.length ? `<br><span class="wm-muted">With: ${partners.join(", ")}</span>` : ""}`;
    }
    function linkTip(l) {
      const titles = l.projects.slice(0, 5).map((p) => esc(p.title));
      if (l.projects.length > 5) titles.push(`${l.projects.length - 5} more`);
      return `<strong>${esc(l.source.tag)} + ${esc(l.target.tag)}</strong><br>${titles.join("<br>")}`;
    }

    // ---------------------------------------------------------------- update

    function update(state, instant = false) {
      const repack = compact && state.phase !== layoutPhase && !instant && !!dur;
      if (compact && state.phase !== layoutPhase) layout(true, repack); // room for this phase's topics only
      const cur = state.phase === "all" ? Infinity : phaseIdx(state.phase);
      const status = (ph) => (state.phase === "all" || ph === state.phase ? "current" : phaseIdx(ph) < cur ? "past" : "future");
      const best = (ps) => {
        const sts = ps.map((p) => status(p.phase));
        return sts.includes("current") ? "current" : sts.includes("past") ? "past" : "future";
      };
      // A single phase shows only its own topics and links; earlier phases are hidden too.
      const NODE = { current: 1, past: 0, future: 0 };
      const LINK = { current: 1, past: 0, future: 0 };

      // Playback: one project at a time, in date order, lights its tags and draws its links.
      // Starting afresh (from All, or Play replaying this phase), what's showing fades out
      // quickly (OUT ms) and the phase builds up from nothing after it.
      node.interrupt("out");
      link.interrupt("out");
      const seq = !!(state.playing && dur && !instant && state.phase !== "all");
      const clear = seq && (prevPhase === "all" || !!state.fresh);
      const T0 = Math.max(clear ? OUT : 0, repack ? MOVE : 0); // after the fade-out and the re-pack
      prevPhase = state.phase;
      const queue = ctx.projectsIn(state.phase).slice().sort((a, b) => a.start - b.start || String(a.end).localeCompare(String(b.end)));
      const nodeAt = {};
      const linkAt = {};
      if (seq) {
        queue.forEach((p, i) => {
          const t = T0 + i * STEP;
          p.tags.forEach((tag) => (nodeAt[tag] ??= t));
          links.forEach((l) => {
            if (l.projects.includes(p)) linkAt[l.key] ??= t + POP / 2;
          });
        });
      }
      const busy = seq ? T0 + (queue.length ? (queue.length - 1) * STEP + POP / 2 + LINE : 0) : 0;
      // A change that waits `delay` ms (the build-up's own timing) before it applies.
      const later = (sel, delay, fn) => sel.transition().delay(delay).duration(0).on("start", function () { fn(d3.select(this)); });

      node.each(function (n) {
        const g = d3.select(this);
        const to = NODE[best(n.projects)];
        const pops = seq && to > 0 && n.tag in nodeAt;
        if (clear && pops) g.transition("out").duration(OUT).style("opacity", 0);
        const from = clear && pops ? 0 : +g.style("opacity");
        g.interrupt().style("pointer-events", to > 0 ? null : "none").attr("tabindex", to > 0 ? 0 : -1);
        const dot = g.select(".wm-wn-dot").interrupt().attr("r", n.r);
        const text = g.select("text").interrupt();
        if (pops && to > from) {
          const delay = nodeAt[n.tag];
          if (from === 0) {
            // Nothing changes until its turn (so a fade-out runs undisturbed), then it pops in.
            later(g, delay, (s) => s.style("opacity", 1));
            later(dot, delay, (s) => s.attr("r", 0)).transition().duration(POP).ease(d3.easeBackOut.overshoot(2)).attr("r", n.r);
            later(text, delay, (s) => s.style("opacity", 0)).transition().duration(POP).style("opacity", 1);
          } else {
            g.transition().delay(delay).duration(250).style("opacity", to);
          }
        } else {
          text.style("opacity", null);
          g.transition().duration(instant ? 0 : dur).style("opacity", to);
        }
      });

      link.each(function (l) {
        const g = d3.select(this);
        const to = LINK[best(l.projects)];
        const draws = seq && to > 0 && l.key in linkAt;
        if (clear && draws) g.transition("out").duration(OUT).style("opacity", 0);
        const from = clear && draws ? 0 : +g.style("opacity");
        g.interrupt().style("pointer-events", to > 0 ? null : "none");
        const line = g.select(".wm-we").interrupt().attr("stroke-dasharray", null).attr("stroke-dashoffset", null);
        if (draws && to > from) {
          const delay = linkAt[l.key];
          later(g, delay, (s) => s.style("opacity", 1));
          // measured at its turn: a phone's re-pack only reshapes the lines once it's under way
          later(line, delay, (s) => {
            const len = s.node().getTotalLength();
            s.attr("stroke-dasharray", `${len} ${len}`).attr("stroke-dashoffset", len);
          })
            .transition()
            .duration(LINE)
            .ease(d3.easeCubicInOut)
            .attr("stroke-dashoffset", 0)
            .on("end", () => line.attr("stroke-dasharray", null).attr("stroke-dashoffset", null));
        } else {
          g.transition().duration(instant ? 0 : dur).style("opacity", to);
        }
      });

      hull.classed("is-empty", (g) => g.nodes.every((n) => best(n.projects) !== "current"));
      cat.classed("is-empty", (c) => c.groups.every((g) => g.nodes.every((n) => best(n.projects) !== "current")));
      emphasize();

      const on = nodes.filter((n) => best(n.projects) === "current").map((n) => n.tag);
      svg
        .select("desc")
        .text(`Topic web${state.phase === "all" ? "" : ` for ${ctx.phaseOf(state.phase).title}`}: ${on.join(", ") || "no topics"}. Lines join topics used together in a project.`);
      // When each project shows (its tags light up), so its card and papers can come in with it.
      return seq ? { busy, reveal: Object.fromEntries(queue.map((p, i) => [p.id, T0 + i * STEP])) } : busy;
    }

    return {
      label: "Topic web",
      short: "Web", // tab name when the row is tight (phones)
      // Returns how long (ms) the animations it just started will take.
      update(state) {
        latest = { phase: state.phase, project: state.project, institution: state.institution, tag: state.tag, playing: state.playing, fresh: state.fresh };
        if (!ready && layout()) ready = true; // just shown: lay out now, so this update can animate
        return ready ? update(latest, !!state.instant) : 0;
      },
      // Called by work_map.js when a project card is hovered or focused (null when it leaves).
      hover(projectId) {
        hover.project = projectId;
        if (ready) emphasize();
      },
    };
  });
})();
