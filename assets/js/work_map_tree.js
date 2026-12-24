// About page (/): the research tree. Registers itself with work_map.js (see the note at the top there).
//
// What it draws (from `research_tree` in _data/work_map.yml)
//   • The two themes are the roots. A project draws on a theme when it has a tag in one of the
//     theme's topic groups.
//   • Each branch is a line of work; a side branch is that line of work plus one more topic. Each
//     project is a leaf on one branch: a leaf per theme it draws on (both: a pair).
//   • Roughly chronological: one row per project, oldest at the bottom (no time scale). Dashed
//     bands mark the phases. Names line up in a column on the right; branch names either join
//     them (branch_labels: column) or run up along their branches (along). ?tree_labels=along or
//     =column in the page's URL overrides the setting, to compare the two.
//   • The wood follows the pipe model: a branch is as thick as the projects it still carries above
//     (width ∝ √count), split into a strand per theme.
//   • A phase shows the tree as it stood then: earlier phases' leaves fade back, later ones are
//     hidden and the wood stops at the phase's last project. Playback grows the tree upward one
//     project at a time, thickening the wood as it goes.
// Hovering a row (or a card) highlights the project and its branch down to the roots; hovering a
// branch name highlights that branch. Clicking a project's row selects it.
(function () {
  "use strict";

  const NARROW = 480; // px; below this: smaller text, no years
  // Playback: a phase takes about STAGGER per project, plus one GROW (about 70% slower than the
  // other views: 1.3 × 1.3 their 220 and 600 ms).
  const STAGGER = 372; // between projects during playback
  const GROW = 1014; // one project's growth
  const OUT = 250; // a phase replayed from the start: shrinking back first
  const FADE = 400;

  (window.WorkMapViews = window.WorkMapViews || []).push(function treeView(el, ctx) {
    const d3 = window.d3;
    const tree = ctx.data.research_tree;
    if (!d3 || !tree || !tree.branches?.length || tree.themes?.length !== 2) return null;

    const { data, phases, inst, years } = ctx;
    const dur = ctx.reduceMotion ? 0 : FADE;
    const phaseIdx = (id) => phases.findIndex((p) => p.id === id);
    const endVal = (p) => (p.end === "present" ? Infinity : p.end ?? p.start);
    const along = (new URLSearchParams(location.search).get("tree_labels") || tree.branch_labels) === "along";

    // ------------------------------------------------------------------ model
    const groupOf = {};
    data.topics.forEach((t) => t.groups.forEach((g) => g.tags.forEach((tag) => (groupOf[tag] = g.name))));
    const themeOfGroup = {};
    tree.themes.forEach((th, i) => th.groups.forEach((g) => (themeOfGroup[g] = i)));

    const root = { id: "", name: "", parent: null, kids: [], leaves: [], depth: 0 };
    const nodes = [root];
    const nodeById = { "": root };
    tree.branches.forEach((b, i) => {
      const n = { ...b, side0: b.side, order: i, kids: [], leaves: [] };
      n.up = nodeById[b.parent || ""];
      n.up.kids.push(n);
      n.depth = n.up.depth + 1;
      nodeById[b.id] = n;
      nodes.push(n);
    });
    const leaves = []; // one per project on the tree
    nodes.forEach((n) =>
      (n.projects || []).forEach((id) => {
        const p = ctx.projById[id];
        if (!p) return;
        const uses = [0, 1].map((t) => p.tags.some((tag) => themeOfGroup[groupOf[tag]] === t));
        const leaf = { p, node: n, uses, ph: phaseIdx(p.phase) };
        n.leaves.push(leaf);
        leaves.push(leaf);
      })
    );
    if (!leaves.length) return null;
    leaves.sort((a, b) => a.p.start - b.p.start || endVal(a.p) - endVal(b.p) || a.node.order - b.node.order);
    leaves.forEach((l, i) => (l.i = i));
    nodes.forEach((n) => n.leaves.sort((a, b) => a.i - b.i));
    const subtree = (n) => [n, ...n.kids.flatMap(subtree)];
    const ancestors = (n) => (n ? [n, ...ancestors(n.up)] : []);
    nodes.forEach((n) => (n.all = subtree(n).flatMap((m) => m.leaves)));
    const leafOf = Object.fromEntries(leaves.map((l) => [l.p.id, l]));
    const path = (n) => ancestors(n).reverse().slice(1).map((m) => m.name).join(" → ");

    // Rows, bottom to top: a branch's name, then its projects as they come. Fixed for every phase.
    const items = [];
    leaves.forEach((l, i) => {
      const prev = leaves[i - 1];
      if (prev && prev.p.phase !== l.p.phase) items.push({ kind: "phase", ph: phases[l.ph] });
      else if (prev && prev.p.start !== l.p.start) items.push({ kind: "year" });
      if (l.node.leaves[0] === l) items.push({ kind: "branch", node: l.node, first: l });
      items.push({ kind: "leaf", leaf: l });
    });

    // ------------------------------------------------------------------ skeleton
    const fig = document.createElement("figure");
    fig.className = "wm-rt";
    fig.innerHTML = `
      <div class="wm-rt-frame">
        <div class="wm-rt-window"><svg role="img" aria-labelledby="wm-rt-desc"><desc id="wm-rt-desc"></desc></svg></div>
        <div class="wm-tip" role="tooltip" hidden></div>
      </div>
      <div class="wm-legend wm-rt-legend"></div>`;
    el.appendChild(fig);
    const frame = fig.querySelector(".wm-rt-frame");
    const svg = d3.select(frame).select("svg");
    const tip = fig.querySelector(".wm-tip");
    const win = fig.querySelector(".wm-rt-window");
    const legendEl = fig.querySelector(".wm-rt-legend");
    const leafPath = "M0,0Q6,-5 13,0Q6,5 0,0Z";
    const leafIcon = (ts) =>
      `<svg width="18" height="14" aria-hidden="true">${ts.map(([t, a]) => `<path class="wm-rt-t${t}" d="${leafPath}" transform="translate(3 7) rotate(${a})"/>`).join("")}</svg>`;
    fig.querySelector(".wm-rt-legend").innerHTML = `
      <span>${leafIcon([[0, -6]])}${ctx.esc(tree.themes[0].name)}</span>
      <span>${leafIcon([[1, -6]])}${ctx.esc(tree.themes[1].name)}</span>`;

    const clipId = `wm-rt-clip-${Math.random().toString(36).slice(2, 8)}`;
    const clipRect = svg.append("clipPath").attr("id", clipId).append("rect");
    const gBand = svg.append("g");
    const gRow = svg.append("g"); // a hovered or selected project's row
    const gPhase = svg.append("g");
    const gLead = svg.append("g").attr("class", "wm-rt-leads");
    const gTwig = svg.append("g");
    const gWood = svg.append("g").attr("clip-path", `url(#${clipId})`);
    const gRoots = svg.append("g");
    const gLeaf = svg.append("g");
    const gText = svg.append("g");
    const gHit = svg.append("g");

    // ------------------------------------------------------------------ layout
    let ready = false;
    let latest = null;
    let laidOutAt = 0;
    let compact = false;
    let G = null; // geometry of the last layout
    const hover = { project: null, node: null };

    // Text width, measured in place so the page's font and sizes apply.
    const measure = (cls, text) => {
      const t = svg.append("text").attr("class", cls).text(text);
      const w = t.node().getComputedTextLength();
      t.remove();
      return w;
    };

    function layout() {
      const W = frame.clientWidth;
      if (!W) return false; // hidden tab: wait until shown
      const resized = W !== laidOutAt;
      laidOutAt = W;
      compact = W < NARROW;
      svg.classed("is-compact", compact);
      const ROW = compact ? 30 : 32, LAB = along ? (compact ? 8 : 10) : compact ? 24 : 26, YEAR = 4, PHASE = 30, TRUNK = compact ? 68 : 78; // ground to the first project
      const RISE = compact ? 34 : 42; // a branch leaving its parent

      // Names column on the right, as wide as the longest name (and years on wider screens).
      const yearsW = compact ? 0 : d3.max(leaves, (l) => measure("wm-rt-years", years(l.p))) + 8;
      // Names step right a little by their branch's place from left to right, as the branches do.
      // (Room for the most; each name's step is set once the branches are placed, below.)
      const holders = new Set(leaves.map((l) => l.node));
      const step = holders.size > 1 ? Math.min(compact ? 4 : 6, (compact ? 20 : 30) / (holders.size - 1)) : 0;
      const maxIndent = (holders.size - 1) * step;
      const nameW = d3.max([
        ...leaves.map((l) => maxIndent + measure("wm-rt-name", l.p.short) + yearsW),
        ...(along ? [] : nodes.slice(1)).map((n) => measure(n.up === root ? "wm-rt-branch-name" : "wm-rt-branch-name is-sub", compact ? n.short : n.name)),
      ]);
      const labelX = Math.round(W - Math.min(nameW + 2, W * 0.5));

      // Rows: ground at y = 0, upward is negative.
      const alongLen = (n) => measure(`wm-rt-branch-name is-along${n.up === root ? "" : " is-sub"}`, compact ? n.short : n.name);
      let y = -TRUNK;
      let nameTop = 0; // along: the highest point of this phase's branch names, which stay below its rule
      items.forEach((it, k) => {
        if (it.kind === "phase") {
          y = Math.min(y, nameTop - 6 - ROW / 2 + 2);
          nameTop = 0;
          it.y = y + ROW / 2 - 2; // the rule, in its own gap
          y = it.y - PHASE;
          return;
        }
        if (it.kind === "year") {
          y -= YEAR;
          return;
        }
        it.y = y;
        if (it.kind === "branch") {
          it.node.labelY = y;
          it.node.labTop = along ? y + 2 - alongLen(it.node) : y - 12; // the top of its name
          if (along) nameTop = Math.min(nameTop, it.node.labTop);
        } else it.leaf.y = y;
        y -= it.kind === "branch" ? LAB : ROW;
      });
      let top = y + ROW - 16;
      // Along: room above for names that run past the top of their branch.
      if (along) nodes.slice(1).forEach((n) => (top = Math.min(top, n.labelY + 2 - alongLen(n) - 6)));

      // Branch heights: each leaves its parent a little below its name.
      nodes.forEach((n) => {
        if (n === root) n.forkY = n.doneY = 0;
        else [n.forkY, n.doneY] = [n.labelY + RISE, n.labelY + 2];
      });
      nodes.forEach((n) => (n.topY = Math.min(...n.leaves.map((l) => l.y - 7), ...n.kids.map((k) => k.forkY - 8))));
      // Where each project leaves a branch: at its twig, or where the child branch holding it splits off.
      nodes.forEach((n) => {
        n.exits = n.leaves.map((l) => [l, l.y]);
        n.kids.forEach((k) => k.all.forEach((l) => n.exits.push([l, k.forkY - 6])));
      });

      // Columns, in units. The branch that leaves last carries on its parent's line (the trunk's
      // goes straight up); the others step outward. The trunk's other branches go to the side of
      // the theme they lean to, sharing a lane with branches they don't overlap in time.
      const span = (n) => [n.forkY, d3.min(n.all, (l) => l.y)];
      const lean = (n) => d3.sum(n.all, (l) => +l.uses[0] - +l.uses[1]);
      const KINK = 0.3, STEP = 0.6;
      const place = (n) => {
        const kids = [...n.kids].sort((a, b) => b.forkY - a.forkY); // oldest (lowest) first
        const lead = kids[kids.length - 1];
        // The others step outward, or to the side the data gives (side: left/right).
        const dir = (k) => (k.side0 === "left" ? -1 : k.side0 === "right" ? 1 : n.side);
        kids.forEach((k) => {
          if (n === root) return;
          if (k === lead) {
            k.side = n.side;
            k.col = n.col + (n.leaves.length ? n.side * KINK : 0);
            return;
          }
          k.side = dir(k);
          k.col = n.col + k.side * STEP * (1 + kids.filter((o) => o !== lead && dir(o) === k.side).indexOf(k));
        });
        if (n === root && kids.length) {
          lead.col = 0;
          lead.side = lean(lead) > 0 ? -1 : 1;
          const lanes = { "-1": [], 1: [] };
          kids.slice(0, -1).forEach((k) => {
            const l = lean(k);
            k.side = l > 0 ? -1 : l < 0 ? 1 : lanes[-1].length < lanes[1].length ? -1 : 1;
            const [lo, hi] = span(k);
            const side = lanes[k.side];
            let i = side.findIndex((lane) => lane.every((o) => { const [a, b] = span(o); return lo < b - 20 || hi > a + 20; }));
            if (i < 0) i = side.push([]) - 1;
            side[i].push(k);
            k.lane = i;
          });
          // Lane positions: each clears how far the branches in the lane inside it drift outward.
          [-1, 1].forEach((s) => {
            let at = 0;
            lanes[s].forEach((lane, i) => {
              at += i === 0 ? 1 : 0.7 + (d3.max(lanes[s][i - 1], (o) => o.drift || 0) || 0);
              lane.forEach((k) => (k.col = s * at));
            });
          });
        }
        kids.forEach(place);
      };
      root.col = 0;
      root.side = 1;
      // Two passes: the first finds how far each branch's children drift, the second spaces the lanes by it.
      place(root);
      nodes.forEach((n) => (n.drift = d3.max(subtree(n), (m) => Math.abs(m.col - n.col))));
      place(root);

      const lo = d3.min(nodes, (n) => n.col), hi = d3.max(nodes, (n) => n.col);
      // (Along-branch names sit left of their branch: room for the leftmost one.)
      const regionL = along ? 22 : 10, regionR = labelX - (compact ? 34 : 40);
      const unit = Math.min(compact ? 48 : 80, (regionR - regionL) / Math.max(1, hi - lo));
      const cx = regionL + (regionR - regionL - (hi - lo) * unit) / 2 - lo * unit;
      nodes.forEach((n) => (n.x = cx + n.col * unit));
      const xs = [...new Set([...holders].map((n) => Math.round(n.x)))].sort((a, b) => a - b);
      leaves.forEach((l) => (l.indent = xs.indexOf(Math.round(l.node.x)) * step));
      const u = compact ? 1.9 : 2.8; // wood: px per √project per strand

      const H = 0 - top + 56; // the roots below the ground
      // The first phase's rule: a little above the ground, so the trunk's base and the roots read as
      // coming from before it.
      const BASE = compact ? -22 : -24;
      G = { W, H, top, labelX, cx, u, ROW, compact, BASE };
      // The window: measured again (once the fonts move the page about, fitting it to the screen
      // again if it was being fitted).
      if (winH && !resized) refit = true;
      winH = 0;
      svg.attr("width", W).attr("height", H).attr("viewBox", `0 ${top} ${W} ${H}`);
      drawStatic();
      return true;
    }

    // ------------------------------------------------------------------ geometry
    const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
    const xAt = (n, y) => (n.up ? xAt(n.up, y) + (n.x - xAt(n.up, y)) * smooth((n.forkY - y) / (n.forkY - n.doneY)) : n.x);
    const sig = (t) => 1 / (1 + Math.exp(-t / 4));

    // The two strands' widths at height y, counting only the projects in `vis`.
    function widths(n, y, vis) {
      let a = 0, b = 0;
      n.exits.forEach(([l, ey]) => {
        if (!vis.has(l)) return;
        const s = sig(y - ey);
        if (l.uses[0]) a += s;
        if (l.uses[1]) b += s;
      });
      let w0 = Math.sqrt(a) * G.u, w1 = Math.sqrt(b) * G.u;
      const tot = w0 + w1, min = G.compact ? 1.4 : 1.8;
      if (tot < min) {
        const k = tot > 0.01 ? min / tot : 0;
        [w0, w1] = k ? [w0 * k, w1 * k] : [min / 2, min / 2];
      }
      const flare = n === root ? 1 + 2.2 * Math.exp(y / 12) : 1; // the trunk widens into its roots
      return [w0 * flare, w1 * flare];
    }
    const visTop = (n, vis) => {
      const ys = [...n.leaves.filter((l) => vis.has(l)).map((l) => l.y - 7), ...n.kids.filter((k) => k.all.some((l) => vis.has(l))).map((k) => k.forkY - 8)];
      return ys.length ? Math.min(...ys) : null;
    };
    // A branch's two strands as polygon point lists. Always the same number of points (what isn't
    // grown yet collapses onto the tip), so one shape can morph into the next.
    function strands(n, vis) {
      const t = visTop(n, vis);
      const L = [], M = [], R = [];
      const tipY = t ?? n.forkY, tip = [xAt(n, tipY), tipY - 2];
      for (let y = n.forkY; y >= n.topY - 0.01; y -= 3) {
        if (t == null || y < t) {
          L.push(tip); M.push(tip); R.push(tip);
          continue;
        }
        const x = xAt(n, y), [w0, w1] = widths(n, y, vis), h = (w0 + w1) / 2;
        L.push([x - h, y]); M.push([x - h + w0, y]); R.push([x + h, y]);
      }
      const s = (a) => a.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
      const tipS = `${tip[0].toFixed(1)},${tip[1].toFixed(1)}`;
      return [`${s(L)} ${tipS} ${s([...M].reverse())}`, `${s(M)} ${tipS} ${s([...R].reverse())}`];
    }
    // Roots: a cubic's point at t, and a filled outline along it from width w0 to w1.
    const bez = (p, t) => { const u = 1 - t; return [0, 1].map((i) => u * u * u * p[0][i] + 3 * u * u * t * p[1][i] + 3 * u * t * t * p[2][i] + t * t * t * p[3][i]); };
    const widthAt = (w0, w1, t) => w0 + (w1 - w0) * (1 - Math.pow(1 - t, 2.2)); // thick where it leaves, soon slender
    // A filled shape between two cubics that share their end point.
    function ribbon(a, b) {
      const N = 18, A = [], B = [];
      for (let i = 0; i <= N; i++) { A.push(bez(a, i / N)); B.push(bez(b, i / N)); }
      return `M${[...A, ...B.reverse()].map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join("L")}Z`;
    }
    function taper(p, w0, w1) {
      const N = 18, A = [], B = [];
      for (let i = 0; i <= N; i++) {
        const t = i / N, [x, y] = bez(p, t), [xa, ya] = bez(p, Math.max(0, t - 0.01)), [xb, yb] = bez(p, Math.min(1, t + 0.01));
        const dx = xb - xa, dy = yb - ya, len = Math.hypot(dx, dy) || 1, h = widthAt(w0, w1, t) / 2;
        A.push([x - (dy / len) * h, y + (dx / len) * h]);
        B.push([x + (dy / len) * h, y - (dx / len) * h]);
      }
      return `M${[...A, ...B.reverse()].map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join("L")}Z`;
    }
    // Each theme's roots on its side, for the tree grown as far as `vis`: tapering, dropping from
    // the trunk's flare and reaching out, with rootlets off the longer ones and a tap root down the
    // middle. The outermost starts on the trunk's edge and carries it on, so the two meet without
    // a step; all of them grow with the trunk. A little different on the two sides, so they don't
    // look mirrored. Always the same paths with the same points, so one stage morphs into the next.
    const ROOTS = [
      // [reach, depth, rootlets as [where along, length, drop]]
      [[1.15, 15, [[0.5, 0.22, 10], [0.78, 0.14, 6]]], [0.78, 26, [[0.6, 0.2, 9]]], [0.42, 35, [[0.7, 0.12, 5]]], [0.1, 40, []]],
      [[1.08, 17, [[0.46, 0.2, 9], [0.74, 0.16, 7]]], [0.72, 28, [[0.64, 0.22, 8]]], [0.38, 34, []], [0.12, 41, [[0.6, 0.08, 4]]]],
    ];
    function rootPaths(vis) {
      const { cx, compact: c } = G, Y0 = -1.5;
      // Each theme's roots grow from its own strand of the trunk: from where the strands meet out to
      // the trunk's edge on its side, and as large as that strand is against the full tree.
      const at = (y, v) => { const [a, b] = widths(root, y, v); return { a, b, h: (a + b) / 2 }; };
      const now = at(Y0, vis), full = at(Y0, allVis), split = cx - now.h + now.a;
      const base = at(0, vis), slope0 = base.h - at(-1, vis).h; // the trunk's foot, and its edge's outward lean per px down
      const out = [];
      [-1, 1].forEach((d, t) => {
        const S = t ? now.b : now.a, g = Math.min(1, S / ((t ? full.b : full.a) || 1));
        // Smaller and shallower while the strand is thin; none for a theme with nothing yet.
        const grown = g > 0.01, reach = (c ? 40 : 62) * (grown ? 0.3 + 0.7 * g : 0), deep = grown ? 0.5 + 0.5 * g : 0;
        ROOTS[t].forEach(([f, dep0, lets], k) => {
          const dep = dep0 * deep;
          // Neighbours overlap where they leave the trunk, so no flat trunk bottom shows between them.
          const w0 = S * [1, 0.6, 0.5, 0.38][k], w1 = 0.6 * Math.min(1, g * 2);
          let p;
          const tip = [split + d * (S * 0.5 + reach * f), dep];
          if (k === 0) {
            // Its outer side is the trunk's edge carried on, from the trunk's bottom corner in the
            // same direction, so the two meet without a step or a kink.
            const len = Math.hypot(slope0, 1), T = [(d * slope0) / len, 1 / len];
            const corner = [cx + d * base.h, 0], S0 = t ? base.b : base.a, split0 = cx - base.h + base.a;
            const outer = [corner, [corner[0] + T[0] * dep * 0.5, corner[1] + T[1] * dep * 0.5], [split + d * (S + reach * f * 0.5), dep * 0.8], tip];
            const inner = [[split0 + d * S0 * 0.3, -1], [split0 + d * S0 * 0.42, dep * 0.5], [split + d * (S * 0.4 + reach * f * 0.5), dep * 0.95], tip];
            out.push({ t, d: ribbon(outer, inner) });
            p = outer.map((q, i) => [(q[0] + inner[i][0]) / 2, (q[1] + inner[i][1]) / 2]); // its middle, for the rootlets
          } else {
            const x0 = split + d * S * [0, 0.62, 0.4, 0.2][k];
            p = [[x0, Y0], [x0 + d * S * 0.15, dep * 0.35], [x0 + d * (S * 0.3 + reach * f * 0.45), dep * 0.85], tip];
            out.push({ t, d: taper(p, w0, w1) });
          }
          lets.forEach(([u, len, drop]) => {
            const [x, y] = bez(p, u), L = reach * len, D = drop * deep;
            const q = [[x, y], [x + d * L * 0.3, y + D * 0.1], [x + d * L * 0.7, y + D * 0.6], [x + d * L, y + D]];
            out.push({ t, d: taper(q, widthAt(w0, w1, u) * 0.55, 0.4 * Math.min(1, g * 2)) });
          });
        });
      });
      return out;
    }
    const halfW = (n, y) => { const [a, b] = widths(n, y, allVis); return (a + b) / 2; };
    // A lead as a path, broken (with a little room either side) where wood grown for `vis` crosses it.
    // tipOf: each branch's top while growing (null: none yet), when it isn't vis's.
    function leadPath(l, vis, tipOf = (n) => visTop(n, vis)) {
      const y = l.ty, gaps = [];
      nodes.forEach((n) => {
        const t = tipOf(n);
        if (t == null || y < t || y > n.forkY) return;
        const x = xAt(n, y), [w0, w1] = widths(n, y, vis), h = (w0 + w1) / 2;
        gaps.push([x - h - 3, x + h + 3]);
      });
      gaps.sort((a, b) => a[0] - b[0]);
      let d = "", x = l.lx1;
      gaps.forEach(([a, b]) => {
        if (b <= x || a >= l.lx2) return;
        if (a - x >= 2) d += `M${x.toFixed(1)},${y}H${a.toFixed(1)}`;
        x = Math.max(x, b);
      });
      if (l.lx2 - x >= 2) d += `M${x.toFixed(1)},${y}H${l.lx2.toFixed(1)}`;
      return d || "M0,0";
    }
    const allVis = new Set(leaves);

    // ------------------------------------------------------------------ drawing (per layout)
    let wood, leafG, nameG, branchG, hitG, phaseG, bandG, rowG, rootG;
    // A branch's colour: its theme from the data, else the theme its own projects lean to (then its
    // whole subtree's, then its parent's).
    const leanOf = (ls) => d3.sum(ls, (l) => +l.uses[0] - +l.uses[1]);
    const themeIdx = (id) => tree.themes.findIndex((t) => t.id === id);
    const tone = (n) => (n.theme && themeIdx(n.theme) >= 0 ? themeIdx(n.theme) : leanOf(n.leaves) ? +(leanOf(n.leaves) < 0) : leanOf(n.all) ? +(leanOf(n.all) < 0) : n.up && n.up !== root ? tone(n.up) : 0);
    function drawStatic() {
      const { labelX, cx, compact: c } = G;
      // Phase rules and names, at the right end of each rule; the first phase's just above the ground.
      const marks = [{ y: G.BASE, ph: phases[leaves[0].ph] }, ...items.filter((it) => it.kind === "phase").map((it) => ({ y: it.y, ph: it.ph }))];
      phaseG = gPhase.selectAll("g").data(marks).join((e) => {
        const g = e.append("g");
        g.append("line").attr("class", "wm-rt-rule");
        g.append("text").attr("class", "wm-rt-phase").attr("text-anchor", "end");
        return g;
      });
      // Bands: one per phase, every other one shaded, from its rule up to the next.
      const tops = [...marks.slice(1).map((m) => m.y), G.top];
      bandG = gBand.selectAll("rect").data(marks).join("rect").attr("class", (m, i) => `wm-rt-band${i % 2 ? " is-alt" : ""}`)
        .attr("x", 0).attr("width", G.W).attr("y", (m, i) => tops[i]).attr("height", (m, i) => m.y - tops[i]);
      phaseG.select("line").attr("x1", 0).attr("x2", G.W).attr("y1", (m) => m.y).attr("y2", (m) => m.y);
      phaseG.select("text").attr("x", G.W).attr("y", (m) => m.y - 6).each(function (m) {
        const t = d3.select(this).text(null);
        t.append("tspan").attr("class", "wm-rt-phase-name").text(m.ph.title.toUpperCase());
        t.append("tspan").attr("dx", 5).text(years(m.ph).replace("–present", "–"));
      });

      // Roots (the legend names their two colours).
      gRoots.selectAll("*").remove();
      // Roots: their shapes follow the trunk (see rootPaths), so they're set in update.
      rootG = gRoots.append("g").selectAll("path").data(rootPaths(allVis)).join("path").attr("class", (r) => `wm-rt-root wm-rt-f${r.t}`).attr("d", (r) => r.d);

      // Wood: two strands per branch, parents over their children's joints.
      const post = (n) => [...n.kids.flatMap(post), n];
      wood = gWood.selectAll("g").data(post(root)).join((e) => {
        const g = e.append("g").attr("class", "wm-rt-wood");
        g.append("polygon").attr("class", "wm-rt-t0");
        g.append("polygon").attr("class", "wm-rt-t1");
        return g;
      });

      // Twigs, leaves, dotted leads and names.
      leaves.forEach((l) => {
        const x = l.node.x, h = halfW(l.node, l.y + 3);
        l.tx = x + h + (c ? 9 : 12);
        l.ty = l.y - 3;
        l.twig = `M${x},${l.y + 5} Q${x + h + 4},${l.y + 1} ${l.tx},${l.ty}`;
      });
      // A lead runs from the leaf to its name: in the leaf's colours at first, fading to grey, with
      // a small copy of the leaf before the name. It breaks where it passes behind other wood.
      leaves.forEach((l) => {
        l.lx1 = l.tx + 14;
        l.nx = labelX + l.indent; // where its name starts
        l.lx2 = l.nx - 15;
        l.leadOn = l.lx2 - l.lx1 >= 8;
      });
      const blades = (l) => (l.uses[0] && l.uses[1] ? [[0, -28], [1, 22]] : [[l.uses[0] ? 0 : 1, -6]]);
      leafG = gLeaf.selectAll("g.wm-rt-leaf").data(leaves, (l) => l.p.id).join((e) => {
        const g = e.append("g").attr("class", "wm-rt-leaf");
        const inner = g.append("g").attr("class", "wm-rt-em");
        inner.append("g").attr("class", "wm-rt-twig");
        inner.append("path").attr("class", "wm-rt-lead");
        inner.append("g").attr("class", "wm-rt-tag");
        return g;
      });
      leafG.each(function (l) {
        const inner = d3.select(this).select(".wm-rt-em");
        // Twig: in its project's theme colour, like the wood; a project of both themes has two
        // thin strands side by side, as the branches do.
        const ts = [0, 1].filter((t) => l.uses[t]);
        inner.select(".wm-rt-twig").selectAll("path").data(ts).join("path")
          .attr("class", (t) => `wm-rt-s${t}${ts.length > 1 ? " is-pair" : ""}`)
          .attr("d", l.twig)
          .attr("transform", (t, i) => (ts.length > 1 ? `translate(0 ${i ? 0.6 : -0.6})` : null));
        inner.select(".wm-rt-lead").attr("d", leadPath(l, allVis)).style("display", l.leadOn ? null : "none");
        inner.selectAll("path.wm-rt-blade").remove();
        blades(l).forEach(([t, a]) => inner.append("path").attr("class", `wm-rt-blade wm-rt-t${t}`).attr("d", leafPath).attr("transform", `translate(${l.tx} ${l.ty}) rotate(${a})`));
        // The copy by the name.
        const tag = inner.select(".wm-rt-tag").style("display", l.leadOn ? null : "none");
        tag.selectAll("*").remove();
        blades(l).forEach(([t, a]) => tag.append("path").attr("class", `wm-rt-blade wm-rt-t${t}`).attr("d", leafPath).attr("transform", `translate(${l.nx - 13} ${l.ty}) rotate(${a}) scale(0.62)`));
      });
      // Rows behind the projects, lit for the one hovered or selected.
      rowG = gRow.selectAll("rect").data(leaves, (l) => l.p.id).join("rect").attr("class", "wm-rt-row")
        .attr("x", 0).attr("width", G.W).attr("y", (l) => l.ty - G.ROW / 2 + 1).attr("height", G.ROW - 2).attr("rx", 4);
      nameG = gText.selectAll("text.wm-rt-name").data(leaves, (l) => l.p.id).join("text").attr("class", "wm-rt-name");
      nameG.attr("x", (l) => l.nx).attr("y", (l) => l.ty + 4).each(function (l) {
        const t = d3.select(this).text(null);
        t.append("tspan").text(l.p.short);
        if (!c) t.append("tspan").attr("class", "wm-rt-years").attr("dx", 8).text(years(l.p));
      });
      branchG = gText.selectAll("g.wm-rt-bname").data(nodes.slice(1), (n) => n.id).join((e) => {
        const g = e.append("g").attr("class", "wm-rt-bname");
        const inner = g.append("g").attr("class", "wm-rt-em");
        inner.append("line").attr("class", "wm-rt-lead");
        inner.append("text");
        return g;
      });
      branchG.each(function (n) {
        const inner = d3.select(this).select(".wm-rt-em");
        const cls = `wm-rt-branch-name wm-rt-c${tone(n)}${n.up === root ? "" : " is-sub"}${along ? " is-along" : ""}`;
        const text = inner.select("text").attr("class", cls).text(c ? n.short : n.name);
        if (along) {
          // Up the left of the branch from where it straightens, reading bottom to top.
          const x = n.x - halfW(n, n.labelY) - 4, y = n.labelY + 2;
          text.attr("x", x).attr("y", y).attr("transform", `rotate(-90 ${x} ${y})`);
          n.lab = { x, y, len: text.node().getComputedTextLength() };
          inner.select("line").style("display", "none");
        } else {
          const x = n.x + halfW(n, n.labelY) + 4;
          text.attr("x", labelX).attr("y", n.labelY + 4).attr("transform", null);
          inner.select("line").style("display", null).attr("class", `wm-rt-lead wm-rt-s${tone(n)}`).attr("x1", x).attr("x2", labelX - 6).attr("y1", n.labelY).attr("y2", n.labelY);
        }
      });

      // Hit rows: a project's row selects it; a branch name's row highlights the branch.
      hitG = gHit.selectAll("rect").data(items.filter((it) => it.kind === "leaf" || it.kind === "branch")).join("rect").attr("class", "wm-rt-hit");
      // Along: a branch name's own strip.
      const strip = (it) => it.kind === "branch" && along;
      hitG.attr("x", (it) => (strip(it) ? it.node.lab.x - 15 : 0)).attr("width", (it) => (strip(it) ? 19 : G.W))
        .attr("y", (it) => (strip(it) ? it.node.lab.y - it.node.lab.len - 2 : it.y - (it.kind === "leaf" ? G.ROW / 2 + 3 : 12)))
        .attr("height", (it) => (strip(it) ? it.node.lab.len + 4 : it.kind === "leaf" ? G.ROW : 24))
        .attr("tabindex", (it) => (it.kind === "leaf" ? 0 : null))
        .attr("role", (it) => (it.kind === "leaf" ? "button" : null))
        .attr("aria-label", (it) => (it.kind === "leaf" ? `${it.leaf.p.title} (${years(it.leaf.p)}): ${path(it.leaf.node)}. Select for details.` : null));
      bindPointer();
    }

    // ------------------------------------------------------------------ emphasis
    function hotLeaves() {
      const s = latest || {};
      const ofNode = (n) => new Set(n.all);
      if (hover.project && leafOf[hover.project]) return new Set([leafOf[hover.project]]);
      if (hover.node) return ofNode(hover.node);
      if (s.project && leafOf[s.project]) return new Set([leafOf[s.project]]);
      if (s.tag) return new Set(leaves.filter((l) => l.p.tags.includes(s.tag)));
      if (s.institution) {
        const id = s.institution;
        return new Set(leaves.filter((l) => l.p.institution === id || l.p.collaborator_institutions.includes(id) || l.p.people.some((pid) => ctx.people[pid]?.institution === id)));
      }
      return null;
    }
    function emphasize() {
      if (!G) return;
      const hot = hotLeaves();
      svg.classed("has-focus", !!hot);
      rowG.classed("is-hot", (l) => !!hot && hot.size === 1 && hot.has(l));
      if (!hot) {
        [leafG, nameG, branchG, wood].forEach((sel) => sel.classed("is-hot", false));
        return;
      }
      const onPath = new Set([...hot].flatMap((l) => ancestors(l.node)));
      if (hover.node) subtree(hover.node).forEach((n) => onPath.add(n));
      leafG.classed("is-hot", (l) => hot.has(l));
      nameG.classed("is-hot", (l) => hot.has(l));
      branchG.classed("is-hot", (n) => onPath.has(n));
      wood.classed("is-hot", (n) => onPath.has(n));
    }

    // ------------------------------------------------------------------ pointer
    function bindPointer() {
      const lightCards = () => ctx.highlightProjects?.(hover.project ? [hover.project] : hover.node ? hover.node.all.map((l) => l.p.id) : []);
      const set = (project, node) => {
        if (project === hover.project && node === hover.node) return;
        hover.project = project;
        hover.node = node;
        emphasize();
        lightCards();
      };
      hitG
        .on("pointermove", (e, it) => {
          if (!shown(it)) return hideTip();
          if (it.kind === "leaf") set(it.leaf.p.id, null);
          else set(null, it.node);
          showTip(e.clientX, e.clientY, it.kind === "leaf" ? leafTip(it.leaf) : branchTip(it.node));
        })
        .on("pointerleave", () => {
          hideTip();
          set(null, null);
        })
        .on("click", (e, it) => {
          e.stopPropagation();
          hideTip();
          if (it.kind === "leaf" && shown(it)) ctx.selectProject(it.leaf.p.id);
        })
        .on("keydown", (e, it) => {
          if ((e.key === "Enter" || e.key === " ") && it.kind === "leaf") {
            e.preventDefault();
            ctx.selectProject(it.leaf.p.id);
          }
        })
        .on("focus", (e, it) => it.kind === "leaf" && set(it.leaf.p.id, null))
        .on("blur", () => set(null, null));
      svg.on("click", () => ctx.clearSelection());
    }
    // Only rows on screen in this phase respond.
    const shown = (it) => (it.kind === "leaf" ? status(it.leaf) !== "future" : status(it.node.leaves[0]) !== "future");

    function showTip(x, y, html) {
      tip.innerHTML = html;
      tip.hidden = false;
      const f = frame.getBoundingClientRect();
      const left = x - f.left - tip.offsetWidth / 2;
      const top = y - f.top - tip.offsetHeight - 14;
      tip.style.left = `${Math.max(4, Math.min(left, f.width - tip.offsetWidth - 4))}px`;
      tip.style.top = `${top < 0 ? y - f.top + 18 : top}px`;
    }
    const hideTip = () => (tip.hidden = true);
    // A project: its title, tags and papers (titles are HTML from the build).
    function leafTip(l) {
      const p = l.p, papers = p.publications.map((k) => data.publications[k]).filter(Boolean);
      return `<strong>${ctx.esc(p.title)}</strong>
        ${p.tags.length ? `<div class="wm-tip-tags">${p.tags.map(ctx.esc).join(" · ")}</div>` : ""}
        ${papers.length ? `<ul class="wm-tip-pubs">${papers.map((b) => `<li><span class="wm-tip-pub">${b.title}</span><span class="wm-muted">${ctx.esc(b.venue)}, ${ctx.esc(b.year)}</span></li>`).join("")}</ul>` : ""}`;
    }
    function branchTip(n) {
      const k = n.all.filter((l) => status(l) !== "future").length;
      return `<strong>${ctx.esc(path(n))}</strong><br>${ctx.plural(k, "project")}`;
    }

    // ------------------------------------------------------------------ window
    // The tree is taller than a screen and grows from the bottom, which starts out of sight. So
    // with a phase showing (and while playing), it's seen through a window as tall as the room
    // left on screen, panned to where that phase grows and following the growth as it plays.
    // All shows the whole tree. On a short screen (a phone with its browser bars showing), the page
    // also scrolls up a little, keeping Play in view, so the window and legend end at the screen's
    // bottom.
    let winH = 0; // the window's height (0: the whole tree)
    let refit = false; // measuring again after a redraw that may scroll the page
    let pan = 0; // how far the tree sits scrolled up inside it, px
    let stale = false; // hidden when last updated: measure once it shows
    function roomOnScreen(scroll) {
      const { top, bottom } = win.getBoundingClientRect();
      const below = legendEl.getBoundingClientRect().bottom - bottom; // the legend, under the window
      const room = window.innerHeight - Math.max(0, top) - below - 10;
      const want = Math.min(G.H, G.compact ? 400 : 420);
      const s = scroll && top > 0 && room < want ? Math.max(0, Math.min(playTop() - 8, want - room)) : 0;
      fit = !!scroll && s > 1; // scroll once the window has its height (see fitScreen)
      return Math.round(Math.min(G.H, Math.max(240, room + s)));
    }
    let fit = false;
    const playTop = () => fig.closest(".wm")?.querySelector(".wm-play")?.getBoundingClientRect().top ?? 0;
    // Scroll the page so the legend ends at the screen's bottom, keeping Play in view.
    function fitScreen() {
      if (!fit) return;
      fit = false;
      const s = Math.min(playTop() - 8, legendEl.getBoundingClientRect().bottom - (window.innerHeight - 10));
      if (s > 1) window.scrollBy({ top: s, behavior: "smooth" });
    }
    // The highest point of what's showing (names included), and the pan that puts it near the
    // window's top, with room above for what grows next.
    const reach = (v) => (v.size ? d3.min([...v], (l) => Math.min(l.y - G.ROW / 2, l.node.labTop)) : 0);
    const panFor = (v) => (winH ? Math.max(0, Math.min(G.H - winH, reach(v) - G.top - Math.max(56, winH * 0.18))) : 0);
    function setPan(o) {
      pan = o;
      svg.node().style.transform = o ? `translateY(${-o}px)` : "";
      // soft edges where the tree runs on past the window
      win.classList.toggle("is-cut-top", o > 1);
      win.classList.toggle("is-cut-bottom", !!winH && o < G.H - winH - 1);
    }
    function sizeWindow(ms) {
      const to = winH || G.H;
      const sel = d3.select(win).interrupt("size");
      const done = () => {
        if (winH) return fitScreen();
        win.style.height = "";
        win.classList.remove("is-windowed");
      };
      const from = win.offsetHeight;
      if (winH) win.classList.add("is-windowed");
      const r = frame.getBoundingClientRect();
      if (Math.abs(from - to) < 1 || !ms || r.bottom < 0) {
        // All at once; out of sight above the reader, keeping their place on the page.
        const before = legendEl.getBoundingClientRect().top;
        win.style.height = `${to}px`;
        done();
        if (r.bottom < 0) window.scrollBy(0, legendEl.getBoundingClientRect().top - before);
        return;
      }
      sel.style("height", `${from}px`).transition("size").duration(ms).style("height", `${to}px`).on("end", done);
    }

    // ------------------------------------------------------------------ update
    let cur = Infinity; // the phase shown (index; Infinity: All)
    const status = (l) => (cur === Infinity || l.ph === cur ? "current" : l.ph < cur ? "past" : "future");
    const OPACITY = { current: 1, past: 0.45, future: 0 };
    let prevPhase = null;

    // Piecewise tween through [time, value] frames (values interpolated as strings or numbers).
    const through = (frames, total) => () => {
      const segs = frames.slice(1).map((f, i) => [frames[i], f, d3.interpolate(frames[i][1], f[1])]);
      return (t) => {
        const ms = t * total;
        const seg = segs.find(([, b]) => ms <= b[0]) || segs[segs.length - 1];
        const [a, b, f] = seg;
        return f(b[0] === a[0] ? 1 : smooth((ms - a[0]) / (b[0] - a[0])));
      };
    };

    function update(state, instant = false) {
      cur = state.phase === "all" ? Infinity : phaseIdx(state.phase);
      const seq = !!(state.playing && dur && !instant && state.phase !== "all");
      const clear = seq && (prevPhase === "all" || !!state.fresh);
      prevPhase = state.phase;
      const vis = new Set(leaves.filter((l) => status(l) !== "future"));
      const queue = leaves.filter((l) => status(l) === "current");
      const front = (set) => (set.size ? d3.min([...set], (l) => Math.min(l.y, l.node.labelY)) - G.ROW / 2 - 2 : -40);
      const T0 = clear ? OUT : 0;
      const at = new Map(queue.map((l, i) => [l, T0 + i * STAGGER]));
      const total = seq ? T0 + Math.max(0, queue.length - 1) * STAGGER + GROW : instant ? 0 : dur;

      svg.interrupt();
      svg.interrupt("pan");
      [wood, leafG, nameG, branchG, rootG, clipRect].forEach((s) => s.interrupt());
      clipRect.attr("x", -20).attr("width", G.W + 40).attr("height", G.H + 40);

      if (state.phase === "all") winH = 0;
      else if (!winH || stale) {
        stale = !frame.clientWidth;
        winH = stale ? 0 : roomOnScreen(!instant || (refit && fit));
        refit = false;
      }
      sizeWindow(instant ? 0 : seq ? Math.max(T0, dur) : dur);

      let frames = null;
      if (seq) {
        // Grow: the wood and its clip pass through the tree as it stood after each project of the
        // phase, from the earlier phases' tree (shrinking back to it first, when starting afresh).
        const earlier = new Set(leaves.filter((l) => vis.has(l) && !at.has(l)));
        frames = clear ? [[0, prevVis], [T0, earlier]] : [[0, earlier]];
        queue.forEach((l) => frames.push([at.get(l) + GROW * 0.6, new Set([...frames[frames.length - 1][1], l])]));
        clipRect.transition().duration(total).ease(d3.easeLinear).attrTween("y", through(frames.map(([t, v]) => [t, front(v)]), total));
        const pans = through(frames.map(([t, v], i) => [t, i ? panFor(v) : pan]), total);
        svg.transition("pan").duration(total).ease(d3.easeLinear).tween("pan", () => {
          const f = pans();
          return (t) => setPan(f(t));
        });
        const rootShapes = frames.map(([t, v]) => [t, rootPaths(v)]);
        rootG.each(function (r, i) {
          d3.select(this).transition().duration(total).ease(d3.easeLinear).attrTween("d", through(rootShapes.map(([t, rs]) => [t, rs[i].d]), total));
        });
        wood.each(function (n) {
          const polys = d3.select(this).selectAll("polygon").nodes();
          const shapes = frames.map(([t, v]) => [t, strands(n, v)]);
          [0, 1].forEach((k) => d3.select(polys[k]).transition().duration(total).ease(d3.easeLinear).attrTween("points", through(shapes.map(([t, sh]) => [t, sh[k]]), total)));
        });
      } else {
        clipRect.transition().duration(instant ? 0 : dur).attr("y", front(vis));
        const to = panFor(vis);
        if (instant || !dur) setPan(to);
        else
          svg.transition("pan").duration(dur).tween("pan", () => {
            const f = d3.interpolate(pan, to);
            return (t) => setPan(f(t));
          });
        const rs = rootPaths(vis);
        rootG.transition().duration(instant ? 0 : dur).attr("d", (r, i) => rs[i].d);
        wood.each(function (n) {
          const [a, b] = strands(n, vis);
          const polys = d3.select(this).selectAll("polygon").nodes();
          d3.select(polys[0]).transition().duration(instant ? 0 : dur).attr("points", a);
          d3.select(polys[1]).transition().duration(instant ? 0 : dur).attr("points", b);
        });
      }
      // The lines to the names break where they pass behind a branch. Each break comes in as that
      // branch's tip grows up past the line (and goes as it shrinks back), in step with the wood.
      const leadFrames = seq ? frames : [[0, prevVis], [instant ? 0 : dur, vis]];
      const leadTotal = seq ? total : instant ? 0 : dur;
      const ease = seq ? smooth : d3.easeCubic; // as the wood's
      const leads = leafG.select(".wm-rt-lead").interrupt("lead");
      if (!leadTotal) leads.attr("d", (l) => leadPath(l, vis));
      else {
        // per step: the projects on either side of it, and both together (for the breaks' widths)
        const steps = leadFrames.slice(1).map(([tb, vb], i) => {
          const [ta, va] = leadFrames[i];
          return { ta, tb, va, vb, both: new Set([...va, ...vb]) };
        });
        leads.each(function (l) {
          const ends = leadFrames.map(([, v]) => leadPath(l, v));
          this.setAttribute("d", ends[0]);
          if (ends.every((d) => d === ends[0])) return;
          let last = ends[0];
          d3.select(this).transition("lead").duration(leadTotal).ease(d3.easeLinear).tween("lead", () => (t) => {
            const ms = t * leadTotal;
            const st = steps.find((x) => ms <= x.tb) || steps[steps.length - 1];
            const s = st.tb === st.ta ? 1 : ease(Math.max(0, (ms - st.ta) / (st.tb - st.ta)));
            const d = leadPath(l, st.both, (n) => {
              const a = visTop(n, st.va), b = visTop(n, st.vb);
              if (a == null && b == null) return null;
              const a0 = a ?? n.forkY, b0 = b ?? n.forkY; // a branch not there yet: at its fork
              return a0 + (b0 - a0) * s;
            });
            if (d !== last) this.setAttribute("d", (last = d));
          });
        });
      }
      prevVis = vis;

      // Leaves and names: in this phase full, earlier ones faded, later ones hidden. Playing, each
      // comes in on its turn (after the phase's own fade out, when starting afresh).
      const fadeTo = (sel, of) =>
        sel.each(function (d) {
          const l = of(d), to = OPACITY[status(l)], node = d3.select(this);
          if (seq && at.has(l)) {
            node.transition().duration(clear ? OUT : 0).style("opacity", 0)
              .transition().delay(Math.max(0, at.get(l) - (clear ? OUT : 0))).duration(300).style("opacity", to);
          } else node.transition().duration(instant ? 0 : dur).style("opacity", to);
        });
      fadeTo(leafG, (l) => l);
      fadeTo(nameG, (l) => l);
      fadeTo(branchG, (n) => n.leaves[0]);
      hitG.style("cursor", (it) => (it.kind === "leaf" && shown(it) ? "pointer" : null));
      phaseG.select("text").classed("is-current", (m) => phaseIdx(m.ph.id) === cur);
      bandG.classed("is-current", (m) => phaseIdx(m.ph.id) === cur);
      emphasize();

      const names = nodes.slice(1).filter((n) => n.all.some((l) => vis.has(l))).map((n) => `${path(n)} (${n.all.filter((l) => vis.has(l)).map((l) => l.p.short).join(", ")})`);
      svg.select("desc").text(`Research tree${state.phase === "all" ? "" : ` up to ${ctx.phaseOf(state.phase).title}`}: rooted in ${tree.themes[0].name} and ${tree.themes[1].name}. Lines of work, oldest first: ${names.join("; ")}.`);
      return seq ? { busy: total, reveal: Object.fromEntries(queue.map((l) => [l.p.id, at.get(l)])) } : 0;
    }
    let prevVis = new Set(leaves);

    new ResizeObserver(() => {
      if (ready && frame.clientWidth === laidOutAt) {
        if (stale && frame.clientWidth && latest) update(latest, true); // shown again: size the window
        return;
      }
      if (!layout()) return;
      ready = true;
      if (latest) update(latest, true);
    }).observe(frame);
    document.fonts?.ready.then(() => {
      if (!ready || !layout()) return;
      if (latest) update(latest, true);
    });

    return {
      label: "Research tree",
      short: "Tree", // tab name when the row is tight (phones)
      hold: 750, // a phase stays up 0.75 s after its growth while playing (other views: 1 s)
      update(state) {
        latest = { phase: state.phase, project: state.project, institution: state.institution, tag: state.tag, playing: state.playing, fresh: state.fresh };
        if (!ready && layout()) ready = true;
        return ready ? update(latest, !!state.instant) : 0;
      },
      hover(projectId) {
        hover.project = projectId;
        hover.node = null;
        emphasize();
      },
    };
  });
})();
