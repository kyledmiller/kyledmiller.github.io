// /work/ page: the topic web. Registers itself with work_map.js (see the note at the top there).
//
// What it draws
//   • Each tag is a dot, sized by how many projects use it, clustered with the rest of its group
//     (a rounded box labelled with the group's name). Groups of the same category sit together,
//     going round clockwise: Methods, Materials, Applications.
//   • A line joins two tags when a project uses both; thicker when several projects do.
//   • Phases: a single phase shows only its own tags and links; "All" shows everything.
//     During playback each project lights up its tags and draws the links between them,
//     one project at a time.
// Hovering a tag highlights its links and neighbours; hovering a card highlights that project's
// tags. Clicking a tag selects it (filters the cards).
// The layout is a force simulation run to rest before drawing, so it's the same on every load.
(function () {
  "use strict";

  const STEP = 320; // between projects during playback
  const POP = 400; // a tag popping in
  const LINE = 500; // a link drawing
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
    data.topics.forEach((cat, ci) =>
      cat.groups.forEach((g) => {
        const group = { name: g.name, category: cat.category, ci, gi: groups.length, nodes: [] };
        groups.push(group);
        g.tags.forEach((tag) => {
          const projects = data.projects.filter((p) => p.tags.includes(tag));
          const n = { tag, group, projects, r: 4 + 2.2 * Math.sqrt(Math.max(1, projects.length)) };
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
      <figcaption class="wm-legend">
        <span><svg width="14" height="14" aria-hidden="true"><circle class="wm-wn-dot" cx="7" cy="7" r="5"/></svg>A topic, sized by projects</span>
        <span><svg width="22" height="10" aria-hidden="true"><line class="wm-we" x1="1" y1="5" x2="21" y2="5"/></svg>Used together in a project</span>
        <span>Boxes: topic groups</span>
      </figcaption>
      <div class="wm-web-frame">
        <svg role="img" aria-labelledby="wm-web-desc"><desc id="wm-web-desc"></desc></svg>
        <div class="wm-tip" role="tooltip" hidden></div>
      </div>`;
    el.appendChild(fig);
    const frame = fig.querySelector(".wm-web-frame");
    const svg = d3.select(frame).select("svg");
    const tip = fig.querySelector(".wm-tip");

    const gHulls = svg.append("g");
    const gLinks = svg.append("g");
    const gNodes = svg.append("g");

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

    // Keeps boxes from overlapping (position-based, so it settles fast). Each item has x, y and a box
    // around it: left/right = x ∓ hw, top = y - up, bottom = y + down.
    function boxCollide(pad) {
      let ns = [];
      function force(alpha) {
        const k = 0.5 + alpha;
        for (let i = 0; i < ns.length; i++) {
          for (let j = i + 1; j < ns.length; j++) {
            const a = ns[i];
            const b = ns[j];
            const ox = Math.min(a.x + a.hw, b.x + b.hw) - Math.max(a.x - a.hw, b.x - b.hw) + pad;
            const oy = Math.min(a.y + a.down, b.y + b.down) - Math.max(a.y - a.up, b.y - b.up) + pad;
            if (ox <= 0 || oy <= 0) continue;
            if (ox < oy) {
              const s = ((a.x < b.x ? -1 : 1) * ox * k) / 2;
              a.x += s;
              b.x -= s;
            } else {
              const s = ((a.y < b.y ? -1 : 1) * oy * k) / 2;
              a.y += s;
              b.y -= s;
            }
          }
        }
      }
      force.initialize = (n) => (ns = n);
      return force;
    }

    // Two steps: (1) lay out each group's tags as a compact cluster; (2) place the groups as solid
    // boxes that can't overlap, pulled towards the groups they share projects with.
    function layout() {
      const W = frame.clientWidth;
      if (!W) return false; // hidden tab: wait until shown
      if (ready && Math.abs(W - laidOutAt) < 8) return true; // small resize: keep the layout
      laidOutAt = W;
      const narrow = W < 520;
      svg.classed("is-narrow", narrow);
      hull.select("text").each(function (g) {
        g.nameW = this.getComputedTextLength() + 16;
      });
      label.each(function (n) {
        n.hw = Math.max(n.r, this.getComputedTextLength() / 2) + 3;
        n.up = n.r + 2;
        n.down = n.r + LABEL_GAP + 4;
      });

      // (1) Each group on its own, around (0, 0). Deterministic start, so every load looks the same.
      const HEAD = 22; // room for the group's name
      const PAD = 8;
      groups.forEach((g) => {
        g.nodes.forEach((n, j) => {
          n.x = 10 * Math.cos(j * 2.4);
          n.y = 10 * Math.sin(j * 2.4);
          n.vx = n.vy = 0;
        });
        const inner = links.filter((l) => l.source.group === g && l.target.group === g);
        d3.forceSimulation(g.nodes)
          .force("x", d3.forceX(0).strength(0.12))
          .force("y", d3.forceY(0).strength(0.2))
          .force("link", d3.forceLink(inner).strength(0.05).distance(30))
          .force("box", boxCollide(4))
          .stop()
          .tick(200);
        g.nodes.forEach((n) => {
          n.lx = n.x; // position inside the group
          n.ly = n.y;
        });
        let x0 = d3.min(g.nodes, (n) => n.x - n.hw) - PAD;
        let x1 = d3.max(g.nodes, (n) => n.x + n.hw) + PAD;
        const widen = Math.max(0, g.nameW - (x1 - x0)) / 2; // room for the group's name
        x0 -= widen;
        x1 += widen;
        const y0 = d3.min(g.nodes, (n) => n.y - n.up) - HEAD;
        const y1 = d3.max(g.nodes, (n) => n.y + n.down) + PAD / 2;
        g.hw = (x1 - x0) / 2;
        g.up = g.down = (y1 - y0) / 2;
        g.ox = (x0 + x1) / 2; // the box's centre relative to the cluster's (0, 0)
        g.oy = (y0 + y1) / 2;
      });

      // (2) Groups as boxes. Start on an ellipse in category order (Methods, Materials, Applications,
      // clockwise from the top); links between groups pull related ones together.
      const H = narrow ? W * 2 : Math.max(420, W * 0.7);
      const slots = groups.length + data.topics.length * 0.6;
      groups.forEach((g) => {
        const a = -Math.PI / 2 + (2 * Math.PI * (g.gi + g.ci * 0.6 + 0.3)) / slots;
        g.x = W / 2 + (W / 2 - g.hw) * 0.8 * Math.cos(a);
        g.y = H / 2 + (H / 2) * 0.75 * Math.sin(a);
        g.vx = g.vy = 0;
      });
      const between = new Map();
      links.forEach((l) => {
        const a = l.source.group;
        const b = l.target.group;
        if (a === b) return;
        const key = a.gi < b.gi ? `${a.gi}|${b.gi}` : `${b.gi}|${a.gi}`;
        if (!between.has(key)) between.set(key, { source: a, target: b, w: 0 });
        between.get(key).w += l.projects.length;
      });
      const keepInside = () => groups.forEach((g) => (g.x = Math.max(g.hw + 1, Math.min(W - g.hw - 1, g.x))));
      d3.forceSimulation(groups)
        .force("link", d3.forceLink([...between.values()]).strength((l) => Math.min(0.25, 0.04 * l.w)).distance((l) => l.source.hw + l.target.hw))
        .force("x", d3.forceX(W / 2).strength(0.03))
        .force("y", d3.forceY(H / 2).strength(0.05))
        .force("box", boxCollide(narrow ? 10 : 16))
        .force("inside", keepInside)
        .stop()
        .tick(400);
      keepInside();

      // Place the tags: group box centre + their offset inside the group.
      groups.forEach((g) => {
        const cx = g.x - g.ox;
        const cy = g.y - g.oy;
        g.nodes.forEach((n) => {
          n.x = cx + n.lx;
          n.y = cy + n.ly;
        });
        Object.assign(g, { x0: g.x - g.hw, x1: g.x + g.hw, y0: g.y - g.up, y1: g.y + g.down });
      });
      hull.select("rect").attr("x", (g) => g.x0).attr("y", (g) => g.y0).attr("width", (g) => g.x1 - g.x0).attr("height", (g) => g.y1 - g.y0);
      hull.select("text").attr("x", (g) => g.x0 + 8).attr("y", (g) => g.y0 + 14);

      node.attr("transform", (n) => `translate(${n.x},${n.y})`);
      link.selectAll("path").attr("d", (l) => curve(l.source, l.target));

      const top = d3.min(groups, (g) => g.y0) - 2;
      const bottom = d3.max(groups, (g) => g.y1) + 2;
      svg.attr("viewBox", `0 ${top} ${W} ${bottom - top}`).attr("width", W).attr("height", bottom - top);
      return true;
    }

    // A gentle curve, so links between neighbours don't run straight through other dots.
    function curve(a, b) {
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      return `M${a.x},${a.y} Q${mx - (b.y - a.y) * 0.12},${my + (b.x - a.x) * 0.12} ${b.x},${b.y}`;
    }

    new ResizeObserver(() => {
      const wasReady = ready;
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
        showTip(e.currentTarget, nodeTip(n));
      })
      .on("pointerleave blur", () => {
        hover.tag = null;
        hideTip();
        emphasize();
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
        showTip(e.currentTarget, linkTip(l), e);
      })
      .on("pointerleave", () => {
        hover.link = null;
        hideTip();
        emphasize();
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
      const seq = !!(state.playing && dur && !instant && state.phase !== "all");
      if (seq && prevPhase === "all") {
        node.interrupt().style("opacity", 0);
        link.interrupt().style("opacity", 0);
      }
      prevPhase = state.phase;
      const queue = ctx.projectsIn(state.phase).slice().sort((a, b) => a.start - b.start || String(a.end).localeCompare(String(b.end)));
      const nodeAt = {};
      const linkAt = {};
      if (seq) {
        queue.forEach((p, i) => {
          const t = i * STEP;
          p.tags.forEach((tag) => (nodeAt[tag] ??= t));
          links.forEach((l) => {
            if (l.projects.includes(p)) linkAt[l.key] ??= t + POP / 2;
          });
        });
      }
      const busy = seq && queue.length ? (queue.length - 1) * STEP + POP / 2 + LINE : 0;

      node.each(function (n) {
        const g = d3.select(this);
        const to = NODE[best(n.projects)];
        const from = +g.style("opacity");
        g.interrupt().style("pointer-events", to > 0 ? null : "none").attr("tabindex", to > 0 ? 0 : -1);
        const dot = g.select(".wm-wn-dot").interrupt().attr("r", n.r);
        if (seq && to > from && n.tag in nodeAt) {
          const delay = nodeAt[n.tag];
          if (from === 0) {
            g.style("opacity", 1);
            dot.attr("r", 0).transition().delay(delay).duration(POP).ease(d3.easeBackOut.overshoot(2)).attr("r", n.r);
            g.select("text").style("opacity", 0).transition().delay(delay).duration(POP).style("opacity", 1);
          } else {
            g.transition().delay(delay).duration(250).style("opacity", to);
          }
        } else {
          g.select("text").interrupt().style("opacity", null);
          g.transition().duration(instant ? 0 : dur).style("opacity", to);
        }
      });

      link.each(function (l) {
        const g = d3.select(this);
        const to = LINK[best(l.projects)];
        const from = +g.style("opacity");
        g.interrupt().style("pointer-events", to > 0 ? null : "none");
        const line = g.select(".wm-we").interrupt().attr("stroke-dasharray", null).attr("stroke-dashoffset", null);
        if (seq && to > from && l.key in linkAt) {
          const len = line.node().getTotalLength();
          g.style("opacity", 1);
          line
            .attr("stroke-dasharray", `${len} ${len}`)
            .attr("stroke-dashoffset", len)
            .transition()
            .delay(linkAt[l.key])
            .duration(LINE)
            .ease(d3.easeCubicInOut)
            .attr("stroke-dashoffset", 0)
            .on("end", () => line.attr("stroke-dasharray", null).attr("stroke-dashoffset", null));
        } else {
          g.transition().duration(instant ? 0 : dur).style("opacity", to);
        }
      });

      hull.classed("is-empty", (g) => g.nodes.every((n) => best(n.projects) !== "current"));
      emphasize();

      const on = nodes.filter((n) => best(n.projects) === "current").map((n) => n.tag);
      svg
        .select("desc")
        .text(`Topic web${state.phase === "all" ? "" : ` for ${ctx.phaseOf(state.phase).title}`}: ${on.join(", ") || "no topics"}. Lines join topics used together in a project.`);
      return busy;
    }

    return {
      label: "Topic web",
      // Returns how long (ms) the animations it just started will take.
      update(state) {
        latest = { phase: state.phase, project: state.project, institution: state.institution, tag: state.tag, playing: state.playing };
        return ready ? update(latest) : 0;
      },
      // Called by work_map.js when a project card is hovered or focused (null when it leaves).
      hover(projectId) {
        hover.project = projectId;
        if (ready) emphasize();
      },
    };
  });
})();
