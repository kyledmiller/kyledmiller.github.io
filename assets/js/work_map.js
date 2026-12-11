// About page (/): plays through the phases in _data/work_map.yml (undergrad → grad school → Citrine).
// Data comes from /assets/json/work_map.json, built by _plugins/work_map.rb.
// Without JS, the plain list on the page is shown instead.
//
// Views (the map, the topic timeline, the topic web) live in their own files and register
// themselves on window.WorkMapViews as
//   (element, ctx) => ({ label, update(state) -> busy ms, hover(projectId), ready? })
// where the optional `ready` is a promise that settles once the view can draw.
// With more than one view, a tab bar switches between them; hidden views stay in sync.
// Picking a tab replays the phases there; a plain visit opens with a tour of every tab.
(function () {
  "use strict";

  const HOLD_MS = 1000; // while playing, time a phase stays up after its animations finish

  const root = document.getElementById("work-map");
  if (!root) return;

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  fetch(root.dataset.src)
    .then((r) => {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    })
    .then(init)
    .catch((err) => console.warn("work map: could not load data, showing the list instead", err));

  // ------------------------------------------------------------------ utils

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const years = (o) => (o.start == null ? "" : o.end === o.start ? `${o.start}` : `${o.start}–${o.end}`);

  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  function init(data) {
    const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));
    const inst = byId(data.institutions);
    const pos = byId(data.positions);
    const people = byId(data.people);
    const pubs = data.publications;
    const phases = data.phases;
    const projects = data.projects;
    const projById = byId(projects);
    const tagCategory = {};
    data.topics.forEach((t) => t.groups.forEach((g) => g.tags.forEach((tag) => (tagCategory[tag] = `${t.category} › ${g.name}`))));

    const all = {
      id: "all",
      title: "All",
      start: Math.min(...phases.map((p) => p.start)),
      end: phases.some((p) => p.end === "present") ? "present" : Math.max(...phases.map((p) => p.end)),
    };

    // --------------------------------------------------------------- state
    const state = { phase: "all", project: null, institution: null, tag: null, playing: false, elapsed: 0, dwell: HOLD_MS };
    let timer = null;
    let lastTick = 0;
    let tour = null; // tabs still to play in the opening tour (see the end of this file)

    // ------------------------------------------------------------ skeleton
    root.classList.add("wm");
    root.innerHTML = `
      <div class="wm-bar" role="group" aria-label="Career phases">
        <button type="button" class="wm-play" aria-label="Play through phases">▶ Play</button>
        <div class="wm-segs">
          ${[all, ...phases]
            .map(
              (p) => `
            <button type="button" class="wm-seg${p.id === "all" ? " wm-all" : ""}" data-phase="${esc(p.id)}" aria-pressed="false">
              <span class="wm-fill" aria-hidden="true"></span>
              <span class="wm-seg-title">${esc(p.title)}</span>
              <span class="wm-seg-years">${esc(years(p))}</span>
            </button>`
            )
            .join("")}
        </div>
      </div>
      <div class="wm-caption" aria-live="polite"></div>
      <div class="wm-body">
        <div class="wm-main">
          <div class="wm-views"></div>
          <ul class="wm-cards" aria-label="Projects"></ul>
        </div>
        <div class="wm-side">
          <aside class="wm-detail" aria-live="polite"></aside>
          <section class="wm-pubs" aria-label="Publications" hidden></section>
        </div>
      </div>`;
    document.body.classList.add("wm-ready");

    const playBtn = root.querySelector(".wm-play");
    const segs = [...root.querySelectorAll(".wm-seg")];
    const caption = root.querySelector(".wm-caption");
    const cards = root.querySelector(".wm-cards");
    const detail = root.querySelector(".wm-detail");
    const pubsCard = root.querySelector(".wm-pubs");

    // ---------------------------------------------------------- scope helpers
    const phaseOf = (id) => (id === "all" ? all : phases.find((p) => p.id === id));
    const projectsIn = (id) => (id === "all" ? projects : projects.filter((p) => p.phase === id));
    const positionsIn = (id) => data.positions.filter((p) => id === "all" || p.phase === id);
    const peopleIn = (id) => [...new Set(projectsIn(id).flatMap((p) => p.people))].map((pid) => people[pid]).filter(Boolean);

    // ---------------------------------------------------------------- views
    const ctx = {
      data, inst, pos, people, projById, phases, reduceMotion,
      phaseOf, projectsIn, positionsIn, peopleIn, esc, years, plural,
      selectProject: (id) => setProject(id),
      selectInstitution: (id) => setInstitution(id),
      selectTag: (tag) => setTag(tag),
      clearSelection: () => clearSelection(),
      tagCategory,
    };
    const viewsEl = root.querySelector(".wm-views");
    const views = (window.WorkMapViews || [])
      .map((makeView, i) => {
        const panel = document.createElement("div");
        panel.className = "wm-view";
        panel.id = `wm-view-${i}`;
        viewsEl.appendChild(panel);
        try {
          const view = makeView(panel, ctx);
          if (view) return Object.assign(view, { panel });
        } catch (err) {
          console.warn("work map: a view failed to start", err);
        }
        panel.remove();
        return null;
      })
      .filter(Boolean);

    // Tabs between views. The choice is remembered for the next visit.
    let active = views[0] || null;
    let started = false;
    const tabs = document.createElement("div");
    if (views.length > 1) {
      try {
        active = views.find((v) => v.label === localStorage.getItem("wm-view")) || active;
      } catch (err) {
        /* storage blocked: use the first view */
      }
      tabs.className = "wm-tabs";
      tabs.setAttribute("role", "tablist");
      tabs.setAttribute("aria-label", "View");
      tabs.innerHTML = views
        .map((v, i) => `<button type="button" role="tab" id="wm-tab-${i}" aria-controls="wm-view-${i}">${esc(v.label || `View ${i + 1}`)}</button>`)
        .join("");
      viewsEl.prepend(tabs);
      views.forEach((v, i) => {
        v.panel.setAttribute("role", "tabpanel");
        v.panel.setAttribute("aria-labelledby", `wm-tab-${i}`);
      });
      const tabButtons = [...tabs.children];
      tabs.addEventListener("click", (e) => {
        const b = e.target.closest("[role=tab]");
        if (b) switchTo(views[tabButtons.indexOf(b)]);
      });
      tabs.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        const i = views.indexOf(active);
        const j = (i + (e.key === "ArrowRight" ? 1 : views.length - 1)) % views.length;
        switchTo(views[j]);
        tabButtons[j].focus();
        e.preventDefault();
      });
    }
    // A tab the visitor picks plays from the beginning, so the new view builds up from nothing
    // (not with reduced motion, where there's no build-up to see).
    function switchTo(view) {
      if (view === active) return;
      showView(view);
      if (!started || reduceMotion) return;
      pause();
      if (state.phase !== "all") setPhase("all"); // views clear when playback starts from "All"
      play();
    }

    function showView(view) {
      active = view;
      views.forEach((v, i) => {
        v.panel.hidden = v !== view;
        const tab = tabs.children[i];
        if (tab) {
          tab.setAttribute("aria-selected", String(v === view));
          tab.tabIndex = v === view ? 0 : -1;
        }
      });
      try {
        if (views.length > 1) localStorage.setItem("wm-view", view.label);
      } catch (err) {
        /* ignore */
      }
      if (started) updateView(view, state); // catch up; the player keeps its timing
    }
    if (active) showView(active);

    // -------------------------------------------------------------- render

    function counts(id) {
      if (id !== "all") return phaseOf(id).counts;
      return {
        positions: data.positions.length,
        projects: projects.length,
        publications: Object.keys(pubs).length,
        people: data.people.length,
      };
    }

    function renderCaption() {
      const ph = phaseOf(state.phase);
      const c = counts(state.phase);
      const heading = state.phase === "all" ? "Everything so far" : ph.title;
      // No visible heading (the phase buttons already name the phase); screen readers still hear it.
      caption.innerHTML = `
        <span class="sr-only">${esc(heading)}, ${esc(years(ph))}.</span>
        <p>${plural(c.projects, "project")} · ${plural(c.publications, "paper")} · ${plural(c.people, "collaborator")}</p>
        ${ph.summary ? `<p>${esc(ph.summary)}</p>` : ""}`;
    }

    function renderSegs() {
      segs.forEach((s) => {
        const on = s.dataset.phase === state.phase;
        s.setAttribute("aria-pressed", String(on));
        s.querySelector(".wm-fill").style.width = on && state.playing ? `${Math.min(100, (100 * state.elapsed) / state.dwell)}%` : "0";
      });
      playBtn.textContent = state.playing ? "❚❚ Pause" : "▶ Play";
      playBtn.setAttribute("aria-label", state.playing ? "Pause" : "Play through phases");
    }

    function renderCards() {
      const list = projectsIn(state.phase).filter((p) => !state.tag || p.tags.includes(state.tag));
      cards.innerHTML = list
        .map((p) => {
          const where = p.position ? inst[pos[p.position].institution]?.name : p.institution ? inst[p.institution]?.name : "Independent";
          return `
          <li>
            <button type="button" class="wm-card" data-project="${esc(p.id)}" aria-current="${p.id === state.project}">
              <span class="wm-card-title">${esc(p.title)}</span>
              <span class="wm-card-meta">${esc(where)} · ${esc(years(p))}</span>
              <span class="wm-tags">${p.tags
                .slice(0, 4)
                .map((t) => `<span class="wm-tag" title="${esc(tagCategory[t])}">${esc(t)}</span>`)
                .join("")}</span>
            </button>
          </li>`;
        })
        .join("");
      if (!reduceMotion) {
        // Start cards hidden, force a style flush, then reveal so the CSS fade runs.
        cards.classList.add("wm-enter");
        void cards.offsetWidth;
        cards.classList.remove("wm-enter");
      }
    }

    function renderDetail() {
      const p = state.project && projById[state.project];
      const i = state.institution && inst[state.institution];
      detail.innerHTML = p ? projectDetail(p) : i ? institutionDetail(i) : state.tag ? tagDetail(state.tag) : phaseDetail(state.phase);
      renderPubs(!p && !i && !state.tag);
    }

    // Compact list of the phase's papers, under the Positions card. Hidden while a project, place or
    // topic is selected (a project's own papers are in its detail).
    function renderPubs(show) {
      const keys = [...new Set(projectsIn(state.phase).flatMap((p) => p.publications))];
      const list = keys
        .map((k) => pubs[k])
        .filter(Boolean)
        .sort((a, b) => b.year - a.year || a.title.localeCompare(b.title));
      pubsCard.hidden = !show || !list.length;
      if (pubsCard.hidden) return;
      const firstAuthor = (b) => {
        const a = b.authors?.[0]?.name || "";
        const last = a.split(" ").pop();
        return b.authors?.length > 1 ? `${last} et al.` : last;
      };
      pubsCard.innerHTML = `
        <h5>Publications <span class="wm-count">${list.length}</span></h5>
        <ol>${list
          .map(
            (b) => `
          <li>
            <span class="wm-pub-title">${b.url ? `<a href="${esc(b.url)}">${b.title}</a>` : b.title}</span>
            <span class="wm-muted">${esc(firstAuthor(b))} · ${esc(b.venue)} ${esc(b.year)}</span>
          </li>`
          )
          .join("")}</ol>`;
      // Titles are inserted as HTML on purpose: the build turns LaTeX subscripts into <sub>.
    }

    // From a project picked within a topic, "back" returns to the topic.
    const backLabel = () => (state.project && state.tag ? state.tag : state.phase === "all" ? "All phases" : phaseOf(state.phase).title);

    const tagButton = (t) => `<button type="button" class="wm-tag" data-tag="${esc(t)}" title="${esc(tagCategory[t])}">${esc(t)}</button>`;
    const projectLink = (p, note = "") =>
      `<li><button type="button" class="wm-link" data-project="${esc(p.id)}">${esc(p.title)}</button> <span class="wm-muted">${esc(years(p))}${note}</span></li>`;

    function tagDetail(tag) {
      const withTag = projects.filter((p) => p.tags.includes(tag));
      const here = withTag.filter((p) => state.phase === "all" || p.phase === state.phase);
      const elsewhere = withTag.filter((p) => !here.includes(p));
      const scope = state.phase === "all" ? "" : ` (${esc(phaseOf(state.phase).title.toLowerCase())})`;
      const together = {};
      withTag.forEach((p) => p.tags.forEach((t) => t !== tag && (together[t] = (together[t] || 0) + 1)));
      const often = Object.entries(together)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([t]) => t);
      return `
        <button type="button" class="wm-back">← ${esc(backLabel())}</button>
        <h4>${esc(tag)}</h4>
        <p class="wm-muted">${esc(tagCategory[tag])}</p>
        ${here.length ? `<h5>Projects${scope}</h5><ul>${here.map((p) => projectLink(p)).join("")}</ul>` : ""}
        ${elsewhere.length ? `<h5>Other phases</h5><ul>${elsewhere.map((p) => projectLink(p, ` · ${esc(phaseOf(p.phase).title)}`)).join("")}</ul>` : ""}
        ${often.length ? `<h5>Often together with</h5><div class="wm-tags">${often.map(tagButton).join("")}</div>` : ""}`;
    }

    function institutionDetail(i) {
      const mine = data.positions.filter((p) => p.institution === i.id);
      const folks = peopleIn(state.phase).filter((f) => f.institution === i.id);
      const projs = projectsIn(state.phase).filter(
        (p) => p.institution === i.id || p.collaborator_institutions.includes(i.id) || p.people.some((pid) => people[pid]?.institution === i.id)
      );
      const scope = state.phase === "all" ? "" : ` (${esc(phaseOf(state.phase).title.toLowerCase())})`;
      return `
        <button type="button" class="wm-back">← ${esc(backLabel())}</button>
        <div class="wm-pos">
          ${i.logo ? `<img src="${esc(i.logo)}" alt="">` : ""}
          <div><h4>${i.url ? `<a href="${esc(i.url)}">${esc(i.name)}</a>` : esc(i.name)}</h4>
          <p class="wm-muted">${esc(i.location)}</p></div>
        </div>
        ${mine.length ? `<h5>My positions here</h5><ul>${mine.map((p) => `<li>${esc(p.title)} <span class="wm-muted">${esc(years(p))}</span></li>`).join("")}</ul>` : ""}
        ${folks.length ? `<h5>Collaborators${scope}</h5><p>${folks.map((f) => `${esc(f.name)}${f.role ? ` <span class="wm-muted">(${esc(f.role)})</span>` : ""}`).join("; ")}</p>` : ""}
        ${projs.length ? `<h5>Projects${scope}</h5><ul>${projs.map((p) => projectLink(p)).join("")}</ul>` : ""}`;
    }

    function phaseDetail(id) {
      const list = positionsIn(id);
      return `
        <h5 style="margin-top:0">Positions</h5>
        <ul>${list
          .map((p) => {
            const i = inst[p.institution] || {};
            const n = projects.filter((x) => x.position === p.id).length;
            return `
            <li class="wm-pos">
              ${i.logo ? `<img src="${esc(i.logo)}" alt="">` : ""}
              <div>
                <strong>${esc(p.title)}</strong><br>
                ${i.url ? `<a href="${esc(i.url)}">${esc(i.name)}</a>` : esc(i.name)}
                ${p.group ? `<br><span class="wm-muted">${p.group_url ? `<a href="${esc(p.group_url)}">${esc(p.group)}</a>` : esc(p.group)}</span>` : ""}
                <br><span class="wm-muted">${esc(i.location)} · ${esc(years(p))}${n ? ` · ${plural(n, "project")}` : ""}</span>
              </div>
            </li>`;
          })
          .join("")}</ul>
        <p class="wm-muted" style="margin-top:0.8rem">Select a project for details.</p>`;
    }

    function projectDetail(p) {
      const position = p.position && pos[p.position];
      const where = position
        ? `${esc(position.short || position.title)} @ ${esc(inst[position.institution]?.name)}`
        : `Independent project${p.institution ? ` · ${esc(inst[p.institution]?.name)}` : ""}`;
      const papers = p.publications.map((k) => pubs[k]).filter(Boolean);
      // People grouped by institution (alphabetical; unaffiliated last), listed order kept within each.
      const instName = (f) => inst[f.institution]?.name || "￿";
      const folks = p.people
        .map((id) => people[id])
        .filter(Boolean)
        .sort((a, b) => instName(a).localeCompare(instName(b)));
      return `
        <button type="button" class="wm-back">← ${esc(backLabel())}</button>
        <h4>${esc(p.title)}</h4>
        <p class="wm-muted">${where} · ${esc(years(p))}${p.funding ? ` · ${esc(p.funding)}` : ""}</p>
        ${p.summary ? `<p>${esc(p.summary)}</p>` : ""}
        ${p.tags.length ? `<div class="wm-tags">${p.tags.map(tagButton).join("")}</div>` : ""}
        ${
          papers.length
            ? `<h5>Papers</h5><ul>${papers
                .map(
                  (b) => `
              <li class="wm-pub">
                ${b.preview ? `<img src="${esc(b.preview)}" alt="" loading="lazy">` : ""}
                <div><span class="wm-pub-title">${b.url ? `<a href="${esc(b.url)}">${b.title}</a>` : b.title}</span><br>
                  <span class="wm-muted">${esc(b.venue)}, ${esc(b.year)}</span></div>
              </li>`
                )
                .join("")}</ul>`
            : ""
        }
        ${
          folks.length
            ? `<h5>People</h5><p>${folks
                .map((f) => {
                  const name = f.url ? `<a href="${esc(f.url)}">${esc(f.name)}</a>` : esc(f.name);
                  const extra = [f.role, inst[f.institution]?.name].filter(Boolean).join(", ");
                  return `${name}${extra ? ` <span class="wm-muted">(${esc(extra)})</span>` : ""}`;
                })
                .join("; ")}</p>`
            : ""
        }
        ${p.links.length ? `<h5>Links</h5><p>${p.links.map((l) => `<a href="${esc(l.url)}">${esc(l.label)}</a>`).join(" · ")}</p>` : ""}`;
      // Publication titles are inserted as HTML on purpose: the build turns LaTeX subscripts into <sub>.
    }

    function render({ cardsToo = true } = {}) {
      renderSegs();
      renderCaption();
      if (cardsToo) renderCards();
      else cards.querySelectorAll(".wm-card").forEach((c) => c.setAttribute("aria-current", String(c.dataset.project === state.project)));
      renderDetail();
      // Views report how long their animations take; the player waits for the one on screen.
      // Hidden views are kept in sync without playing their animations.
      started = true;
      return views.reduce((busy, v) => {
        const b = updateView(v, v === active ? state : { ...state, playing: false });
        return v === active ? Math.max(busy, b) : busy;
      }, 0);
    }

    // One view failing shouldn't stop the others (or the cards and detail panel).
    function updateView(v, st) {
      try {
        return v.update(st) || 0;
      } catch (err) {
        console.warn("work map: a view failed to update", err);
        return 0;
      }
    }

    // ------------------------------------------------------------- actions
    function setPhase(id, { fromPlayback = false } = {}) {
      if (!fromPlayback) pause();
      state.phase = id;
      state.project = null;
      state.institution = null;
      state.tag = null;
      state.elapsed = 0;
      const busy = render();
      state.dwell = Math.max(busy, 500) + HOLD_MS; // 500 ms covers the cards fading in
      syncHash();
    }

    function setProject(id) {
      pause();
      const p = projById[id];
      if (!p) return;
      const phaseChanged = state.phase !== "all" && state.phase !== p.phase;
      if (phaseChanged) state.phase = p.phase;
      const tagDropped = state.tag && !p.tags.includes(state.tag); // keep the topic filter if it still applies
      if (tagDropped) state.tag = null;
      state.project = id;
      state.institution = null;
      render({ cardsToo: phaseChanged || tagDropped });
      syncHash();
    }

    function setInstitution(id) {
      pause();
      if (!inst[id]) return;
      const hadTag = !!state.tag;
      state.institution = id;
      state.project = null;
      state.tag = null;
      render({ cardsToo: hadTag });
      syncHash();
    }

    // A topic: filters the cards and shows the topic in the detail panel. If nothing in this phase
    // has the topic, show all phases.
    function setTag(tag) {
      pause();
      if (!tagCategory[tag]) return;
      if (!projectsIn(state.phase).some((p) => p.tags.includes(tag))) state.phase = "all";
      state.tag = tag;
      state.project = null;
      state.institution = null;
      render();
      syncHash();
    }

    function clearSelection() {
      if (!state.project && !state.institution && !state.tag) return;
      const hadTag = !!state.tag;
      state.project = null;
      state.institution = null;
      state.tag = null;
      render({ cardsToo: hadTag });
      syncHash();
    }

    function play() {
      if (state.playing) return;
      // Start from the first phase unless resuming mid-phase.
      const restart = state.phase === "all" || (state.phase === phases[phases.length - 1].id && state.elapsed === 0);
      state.playing = true; // set first so views know this phase change is part of playback
      state.project = null;
      state.institution = null;
      if (state.tag) {
        state.tag = null;
        renderCards();
      }
      lastTick = performance.now();
      timer = setInterval(tick, 100); // CSS transition smooths the fill between ticks
      if (restart) setPhase(phases[0].id, { fromPlayback: true });
      else render({ cardsToo: false });
    }

    function pause() {
      tour = null; // anything that pauses also ends the opening tour
      if (!state.playing) return;
      state.playing = false;
      clearInterval(timer);
      renderSegs();
      views.forEach((v) => updateView(v, state)); // e.g. the map hides its playback-only labels
    }

    function tick() {
      if (!state.playing) return;
      const now = performance.now();
      state.elapsed += now - lastTick;
      lastTick = now;
      if (state.elapsed >= state.dwell) {
        const i = phases.findIndex((p) => p.id === state.phase);
        if (i < phases.length - 1) {
          setPhase(phases[i + 1].id, { fromPlayback: true });
        } else if (tour && tour.length) {
          // Opening tour: after the last phase's hold, the next tab plays from the beginning.
          state.playing = false;
          clearInterval(timer);
          showView(tour.shift());
          setPhase("all", { fromPlayback: true }); // views clear when playback starts from "All"
          play();
          return;
        } else {
          tour = null;
          // Finished: land on the full picture.
          state.playing = false;
          clearInterval(timer);
          setPhase("all", { fromPlayback: true });
          return;
        }
      }
      if (!reduceMotion) renderSegs();
    }

    // ---------------------------------------------------------- URL hash
    function syncHash() {
      const h = state.project || (state.phase !== "all" ? state.phase : "");
      history.replaceState(null, "", h ? `#${h}` : location.pathname + location.search);
    }

    function readHash() {
      const h = decodeURIComponent(location.hash.slice(1));
      if (projById[h]) {
        state.phase = projById[h].phase;
        state.project = h;
      } else if (phases.some((p) => p.id === h)) {
        state.phase = h;
      }
    }

    // ------------------------------------------------------------- events
    playBtn.addEventListener("click", () => (state.playing ? pause() : play()));

    root.querySelector(".wm-segs").addEventListener("click", (e) => {
      const seg = e.target.closest(".wm-seg");
      if (seg) setPhase(seg.dataset.phase);
    });

    root.querySelector(".wm-segs").addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const i = segs.findIndex((s) => s.dataset.phase === state.phase);
      const j = Math.max(0, Math.min(segs.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)));
      setPhase(segs[j].dataset.phase);
      segs[j].focus();
      e.preventDefault();
    });

    // Hovering or focusing a project card lets the views highlight that project.
    let hovered = null;
    const hoverProject = (id) => {
      if (id === hovered) return;
      hovered = id;
      views.forEach((v) => v.hover && v.hover(id));
    };
    cards.addEventListener("pointerover", (e) => hoverProject(e.target.closest(".wm-card")?.dataset.project || null));
    cards.addEventListener("pointerleave", () => hoverProject(null));
    cards.addEventListener("focusin", (e) => hoverProject(e.target.closest(".wm-card")?.dataset.project || null));
    cards.addEventListener("focusout", () => hoverProject(null));

    cards.addEventListener("click", (e) => {
      const card = e.target.closest(".wm-card");
      if (card) setProject(card.dataset.project);
    });

    detail.addEventListener("click", (e) => {
      const link = e.target.closest(".wm-link[data-project]");
      if (link) return setProject(link.dataset.project);
      const tag = e.target.closest(".wm-tag[data-tag]");
      if (tag) return setTag(tag.dataset.tag);
      if (e.target.closest(".wm-back")) {
        if (state.project && state.tag) {
          state.project = null; // back to the topic
          render({ cardsToo: false });
          syncHash();
        } else clearSelection();
      }
    });

    window.addEventListener("hashchange", () => {
      readHash();
      render();
    });

    readHash();
    render();

    // Opening tour: on a plain visit (no link to a phase or project), each tab in turn plays
    // through the phases, holding the last phase for HOLD_MS before the next tab starts; it ends
    // on "All". Waits for the first tab to be ready (the map loads its outlines), at most 3 s.
    // Any click or key press in the work map first cancels it.
    if (!location.hash && !reduceMotion && views.length) {
      let touched = false;
      root.addEventListener("pointerdown", () => (touched = true), { capture: true });
      root.addEventListener("keydown", () => (touched = true), { capture: true });
      const first = views[0];
      Promise.race([Promise.resolve(first.ready).catch(() => {}), new Promise((r) => setTimeout(r, 3000))]).then(() => {
        if (touched || state.playing || state.phase !== "all") return;
        if (active !== first) showView(first);
        play();
        tour = views.slice(1); // after play(): play() itself doesn't touch the tour
      });
    }
  }
})();
