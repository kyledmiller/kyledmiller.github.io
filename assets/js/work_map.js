// About page (/): plays through the phases in _data/work_map.yml (undergrad → grad school → Citrine).
// Data comes from /assets/json/work_map.json, built by _plugins/work_map.rb.
// Without JS, the plain list on the page is shown instead.
//
// Views (the map, the topic web, the topic timeline, the research tree) live in their own files and register
// themselves on window.WorkMapViews as
//   (element, ctx) => ({ label, update(state) -> busy ms, hover(projectId), ready?, hold? })
//   update(state) with state.instant: jump straight to the finished picture (Pause), no animation.
// where the optional `ready` is a promise that settles once the view can draw, and the optional
// `hold` is how long (ms) a phase stays up in that view after its animation, in place of HOLD_MS.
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
    // still: the visitor pressed Pause or picked a phase or project themselves, so phase and tab
    // changes just show the result (no build-up, no autoplay) until they press Play again.
    const state = { phase: "all", project: null, institution: null, conference: null, tag: null, playing: false, still: false, fresh: false, elapsed: 0, dwell: HOLD_MS };
    let timer = null;
    let lastTick = 0;
    // Progress fill on the phase buttons, only while playing: phases already played stay full and
    // the current one fills toward the move to the next.
    const played = new Set();
    let tour = null; // tabs still to play in the opening tour (see the end of this file)

    // ------------------------------------------------------------ skeleton
    // The phases are one timeline bar, each as wide as the years it covers, with the years under the
    // joins (written once: a phase's start is the one before it's end). "All" sits by Play.
    const now = new Date();
    const yearNow = now.getFullYear() + now.getMonth() / 12;
    const endOf = (p) => (p.end === "present" ? yearNow : p.end + 1);
    const yearLabel = (y) => (y === "present" ? "Pres." : `${y}`);
    const phaseSegs = phases.map((p, i) => {
      const next = phases[i + 1];
      const span = Math.max(1, (next ? next.start : endOf(p)) - p.start); // runs to the next phase's start
      const last = !next ? `<span>${esc(yearLabel(p.end))}</span>` : "";
      return `
            <div class="wm-phase" style="flex-grow: ${span.toFixed(2)}">
              <button type="button" class="wm-seg" data-phase="${esc(p.id)}" aria-pressed="false" aria-label="${esc(`${p.title}, ${years(p)}`)}">
                <span class="wm-fill" aria-hidden="true"></span>
                <span class="wm-seg-title">${esc(p.title)}</span>
              </button>
              <div class="wm-phase-years" aria-hidden="true"><span>${esc(yearLabel(p.start))}</span>${last}</div>
            </div>`;
    });
    root.classList.add("wm");
    root.innerHTML = `
      <div class="wm-bar" role="group" aria-label="Career phases">
        <div class="wm-ctrl">
          <button type="button" class="wm-play" aria-label="Play through phases">▶ Play</button>
          <button type="button" class="wm-seg wm-all" data-phase="all" aria-pressed="false" aria-label="${esc(`All phases, ${years(all)}`)}"><span class="wm-fill" aria-hidden="true"></span><span class="wm-seg-title">All</span></button>
        </div>
        <div class="wm-segs">${phaseSegs.join("")}
        </div>
      </div>
      <div class="wm-caption" aria-live="polite"></div>
      <div class="wm-body">
        <div class="wm-main">
          <div class="wm-views"></div>
          <h5 class="wm-proj-head" id="wm-projects">Projects <span class="wm-count"></span></h5>
          <ul class="wm-cards" aria-labelledby="wm-projects"></ul>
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
    const projHead = root.querySelector(".wm-proj-head"); // "Projects 10", above the cards
    const detail = root.querySelector(".wm-detail");
    const pubsCard = root.querySelector(".wm-pubs");

    // ---------------------------------------------------------- scope helpers
    const phaseOf = (id) => (id === "all" ? all : phases.find((p) => p.id === id));
    const projectsIn = (id) => (id === "all" ? projects : projects.filter((p) => p.phase === id));
    const positionsIn = (id) => data.positions.filter((p) => id === "all" || p.phase === id);
    const peopleIn = (id) => [...new Set(projectsIn(id).flatMap((p) => p.people))].map((pid) => people[pid]).filter(Boolean);
    const conferences = data.conferences || [];
    const confById = byId(conferences);
    const conferencesIn = (id) => conferences.filter((c) => id === "all" || c.phase === id);
    // "Apr 26 – May 1, 2026", "Apr 26–30, 2026", "Apr 2026" or "2026".
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    function confDates(c) {
      const [y, m, d] = (c.date || "").split("-").map(Number);
      if (!m) return String(y || "");
      if (!d) return `${MONTHS[m - 1]} ${y}`;
      const [y2, m2, d2] = (c.end || "").split("-").map(Number);
      if (!d2 || (y2 === y && m2 === m && d2 === d)) return `${MONTHS[m - 1]} ${d}, ${y}`;
      if (y2 === y && m2 === m) return `${MONTHS[m - 1]} ${d}–${d2}, ${y}`;
      return `${MONTHS[m - 1]} ${d} – ${MONTHS[m2 - 1]} ${d2}, ${y2}`;
    }
    const KIND_LABEL = { attendance: "Attended" }; // others: the kind, capitalised ("Talk", "Booth", "Pitch", …)
    const kindLabel = (kind) => KIND_LABEL[kind] || kind.charAt(0).toUpperCase() + kind.slice(1);

    // ---------------------------------------------------------------- views
    const ctx = {
      data, inst, pos, people, projById, phases, reduceMotion,
      phaseOf, projectsIn, positionsIn, peopleIn, esc, years, plural, conferencesIn, confDates, kindLabel,
      selectProject: (id) => setProject(id),
      selectInstitution: (id) => setInstitution(id),
      selectConference: (id) => setConference(id),
      // A view's own hover (a map place, line or conference, a topic or topic link): light up those
      // projects' cards, papers and positions.
      highlightProjects: (ids) => highlight(ids, ids, ids),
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
    let projCount = null; // "10 projects", at the end of the tabs row (see renderCaption)
    let helpBtn = null; // "How to explore", at the start of the row: opens a few lines of tips under the tabs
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
        .map((v, i) => {
          const name = esc(v.label || `View ${i + 1}`);
          // A view's `short` name stands in when the row is tight (see fitProjCount).
          const text = v.short && v.short !== v.label ? `<span class="wm-tab-long">${name}</span><span class="wm-tab-short" aria-hidden="true">${esc(v.short)}</span>` : name;
          return `<button type="button" role="tab" id="wm-tab-${i}" aria-controls="wm-view-${i}" aria-label="${name}">${text}</button>`;
        })
        .join("");
      projCount = document.createElement("a"); // jumps down to the project cards
      projCount.className = "wm-tab-count";
      projCount.href = "#wm-projects";
      projCount.title = "Go to the projects";
      projCount.addEventListener("click", (e) => {
        e.preventDefault();
        const nav = document.querySelector(".navbar.fixed-top, header .fixed-top");
        const top = projHead.getBoundingClientRect().top + window.scrollY - (nav ? nav.offsetHeight : 0) - 12;
        window.scrollTo({ top, behavior: reduceMotion ? "auto" : "smooth" });
      });
      // Tips: closed at first; once opened, they stay open on later visits until closed again.
      // "Click"/"Hover" read "Tap" on touch screens (CSS, by whether the device can hover).
      const touch = (mouse, finger) => `<span class="wm-mouse">${mouse}</span><span class="wm-touch">${finger}</span>`;
      const help = document.createElement("div");
      help.className = "wm-help";
      help.id = "wm-help";
      help.innerHTML = `<ul>
          <li>${touch("Click on", "Tap")} a timeline segment above (All, B.S., PhD, Citrine) to view content from that phase.</li>
          <li>${touch("Click on", "Tap")} a view mode tab (${views.map((v) => esc(v.label)).join(", ")}) to switch visualization.</li>
          <li>${touch("Hover over", "Tap")} any place, line, topic, position, project or paper to show details and connections.</li>
          <li>${touch("Click", "Tap")} one to see more details and related items. ${touch("Click", "Tap")} empty space to clear.</li>
        </ul>`;
      helpBtn = document.createElement("button");
      helpBtn.type = "button";
      helpBtn.className = "wm-help-btn";
      helpBtn.setAttribute("aria-controls", help.id);
      helpBtn.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="4.8" r="1" fill="currentColor"/><path d="M8 7.2v4.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span class="wm-help-label">How to explore</span>`;
      helpBtn.setAttribute("aria-label", "How to explore");
      const showHelp = (open, remember) => {
        help.hidden = !open;
        helpBtn.setAttribute("aria-expanded", String(open));
        if (remember) {
          try {
            localStorage.setItem("wm-help", open ? "open" : "closed");
          } catch (err) {
            /* storage blocked: it just won't be remembered */
          }
        }
      };
      let helpOpen = false;
      try {
        helpOpen = localStorage.getItem("wm-help") === "open";
      } catch (err) {
        /* storage blocked: start closed */
      }
      showHelp(helpOpen, false);
      helpBtn.addEventListener("click", () => showHelp(help.hidden, true));
      tabs.prepend(helpBtn); // at the far left, apart from the project count
      tabs.appendChild(projCount);
      new ResizeObserver(fitProjCount).observe(tabs);
      viewsEl.prepend(tabs);
      tabs.after(help);
      views.forEach((v, i) => {
        v.panel.setAttribute("role", "tabpanel");
        v.panel.setAttribute("aria-labelledby", `wm-tab-${i}`);
      });
      const tabButtons = [...tabs.querySelectorAll("[role=tab]")];
      tabs.addEventListener("click", (e) => {
        const b = e.target.closest("[role=tab]");
        if (b) switchTo(views[tabButtons.indexOf(b)]);
      });
      tabs.addEventListener("keydown", (e) => {
        if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || !e.target.closest("[role=tab]")) return;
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
      if (!started || reduceMotion || state.still) return;
      pause();
      if (state.phase !== "all") setPhase("all"); // views clear when playback starts from "All"
      play();
    }

    function showView(view) {
      active = view;
      views.forEach((v, i) => {
        v.panel.hidden = v !== view;
        const tab = tabs.querySelectorAll("[role=tab]")[i];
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
        conferences: conferences.length,
      };
    }

    function renderCaption() {
      const ph = phaseOf(state.phase);
      const c = counts(state.phase);
      const heading = state.phase === "all" ? "Everything so far" : ph.title;
      const tally = `${plural(c.projects, "project")}, ${plural(c.publications, "paper")}${c.conferences ? `, ${plural(c.conferences, "conference")}` : ""}`;
      // Nothing visible here (the phase buttons name the phase; each count sits by what it counts:
      // projects at the end of the tabs row, papers on the Publications card, conferences in the
      // map's legend); screen readers still hear it all.
      caption.innerHTML = `
        <span class="sr-only">${esc(heading)}, ${esc(years(ph))}: ${esc(tally)}.</span>
        ${projCount ? "" : `<p>${plural(c.projects, "project")}</p>`}
        ${ph.summary ? `<p>${esc(ph.summary)}</p>` : ""}`;
      caption.classList.toggle("is-empty", !caption.querySelector("p"));
      if (projCount) {
        projCount.innerHTML = `${esc(plural(c.projects, "project"))}<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M6 1.5v8M2.5 6.5 6 10l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        fitProjCount();
      }
    }
    // Around the tabs, things give way when the row is too narrow: first "How to explore" shrinks
    // to its icon, then the tabs take their short names, then the project count's arrow goes, then
    // the count itself (narrowest phones).
    function fitProjCount() {
      const over = () => tabs.scrollWidth > tabs.clientWidth + 1;
      projCount.hidden = false;
      tabs.classList.remove("is-tight", "is-short", "no-arrow");
      if (over()) tabs.classList.add("is-tight");
      if (over()) tabs.classList.add("is-short");
      if (over()) tabs.classList.add("no-arrow");
      projCount.hidden = over();
    }

    // How full a phase button is, as a CSS width. `elapsed` defaults to the last tick's; the frame
    // loop passes a live value so the fill moves smoothly between ticks.
    function fillOf(id, elapsed = state.elapsed) {
      if (!state.playing) return "0";
      if (played.has(id)) return "100%";
      return id === state.phase && id !== "all" ? `${Math.min(100, (100 * elapsed) / state.dwell)}%` : "0";
    }
    function fillFrame() {
      if (!state.playing) return;
      const seg = segs.find((s) => s.dataset.phase === state.phase);
      if (seg) seg.querySelector(".wm-fill").style.width = fillOf(state.phase, state.elapsed + performance.now() - lastTick);
      requestAnimationFrame(fillFrame);
    }

    function renderSegs() {
      segs.forEach((s) => {
        const on = s.dataset.phase === state.phase;
        s.setAttribute("aria-pressed", String(on));
        s.querySelector(".wm-fill").style.width = fillOf(s.dataset.phase);
      });
      playBtn.textContent = state.playing ? "❚❚ Pause" : "▶ Play";
      playBtn.setAttribute("aria-label", state.playing ? "Pause" : "Play through phases");
    }

    function renderCards() {
      const list = projectsIn(state.phase).filter((p) => !state.tag || p.tags.includes(state.tag));
      cards.innerHTML = list
        .map((p) => {
          // Short institution names keep the card compact (the detail panel has the full one).
          const home = inst[p.position ? pos[p.position].institution : p.institution];
          const where = home ? home.short || home.name : "Independent";
          return `
          <li>
            <button type="button" class="wm-card" data-project="${esc(p.id)}" aria-current="${p.id === state.project}">
              <span class="wm-card-title" title="${esc(p.title)}">${esc(p.title)}</span>
              <span class="wm-card-meta">${esc(where)} · ${esc(years(p))}</span>
              <span class="wm-tags wm-card-tags">${p.tags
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
      applyStage();
    }

    // ------------------------------------------------------ staged reveal
    // While the map builds a phase up, each project card waits for its moment: when its first
    // collaboration line starts drawing, or (with no collaborators) when its home place appears.
    // A paper comes in with the first of its projects. Cards keep their slots (hidden, not removed),
    // so nothing reflows. Pausing or any selection shows everything at once.
    let staged = null; // { at: { projectId: performance.now() time }, timers }
    function stage(reveal, busy) {
      unstage(false);
      if (reveal && !reduceMotion) {
        const now = performance.now();
        const at = {};
        projectsIn(state.phase).forEach((p) => (at[p.id] = now + (reveal[p.id] ?? busy)));
        const times = [...new Set(Object.values(at))];
        staged = {
          at,
          timers: times.map((t) =>
            setTimeout(() => {
              applyStage();
              const ids = Object.keys(at).filter((id) => at[id] === t);
              if (active?.flash) active.flash(ids); // e.g. the map darkens the line that brought it in
            }, t - now)
          ),
        };
      }
      applyStage();
    }
    function unstage(apply = true) {
      if (staged) staged.timers.forEach(clearTimeout);
      staged = null;
      if (apply) applyStage();
    }
    const waiting = (id) => !!staged && staged.at[id] > performance.now() + 20;
    function applyStage() {
      let cardsShown = 0;
      cards.querySelectorAll(".wm-card").forEach((c) => {
        const wait = waiting(c.dataset.project);
        c.parentElement.classList.toggle("wm-wait", wait);
        if (!wait) cardsShown++;
      });
      projHead.querySelector(".wm-count").textContent = cardsShown; // counts up as projects arrive
      // A position comes in with the first of its projects.
      detail.querySelectorAll("li.wm-pos[data-position]").forEach((li) => {
        const its = projectsIn(state.phase).filter((p) => p.position === li.dataset.position);
        li.classList.toggle("wm-wait", its.length > 0 && its.every((p) => waiting(p.id)));
      });
      let shown = 0;
      pubsCard.querySelectorAll("li[data-projects]").forEach((li) => {
        const wait = li.dataset.projects.split(" ").every(waiting);
        li.classList.toggle("wm-wait", wait);
        if (!wait) shown++;
      });
      const count = pubsCard.querySelector(".wm-count");
      if (count) count.textContent = shown; // counts up as papers arrive
    }

    let lastDetail = null;
    function renderDetail() {
      const p = state.project && projById[state.project];
      const i = state.institution && inst[state.institution];
      const c = state.conference && confById[state.conference];
      const html = p ? projectDetail(p) : i ? institutionDetail(i) : c ? conferenceDetail(c) : state.tag ? tagDetail(state.tag) : phaseDetail(state.phase);
      if (html !== lastDetail) detail.innerHTML = lastDetail = html; // unchanged: leave it (no fade)
      renderPubs(!p && !i && !c && !state.tag);
    }

    // Compact list of the phase's papers, under the Positions card. Hidden while a project, place or
    // topic is selected (a project's own papers are in its detail).
    function renderPubs(show) {
      const here = projectsIn(state.phase);
      const keys = [...new Set(here.flatMap((p) => p.publications))];
      const ofPub = (k) => here.filter((p) => p.publications.includes(k)).map((p) => p.id).join(" ");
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
          <li data-projects="${esc(ofPub(b.key))}">
            <span class="wm-pub-title">${b.url ? `<a href="${esc(b.url)}">${b.title}</a>` : b.title}</span>
            <span class="wm-muted">${esc(firstAuthor(b))} · ${esc(b.venue)} ${esc(b.year)}</span>
          </li>`
          )
          .join("")}</ol>`;
      // Titles are inserted as HTML on purpose: the build turns LaTeX subscripts into <sub>.
      applyStage();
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

    // A conference (talk/poster): when and where, what it was about, and its projects.
    function conferenceDetail(c) {
      const projs = c.projects.map((id) => projById[id]).filter(Boolean);
      return `
        <button type="button" class="wm-back">← ${esc(backLabel())}</button>
        <p class="wm-conf-kicker">${diamond} ${esc(kindLabel(c.kind))}</p>
        <h4>${c.url ? `<a href="${esc(c.url)}">${esc(c.name)}</a>` : esc(c.name)}</h4>
        <p class="wm-muted">${esc(confDates(c))} · ${esc(c.location)}</p>
        ${c.title ? `<p class="wm-conf-title">${c.title}</p>` : ""}
        ${c.abstract ? `<details class="wm-abstract"><summary>Abstract</summary><p>${esc(c.abstract)}</p></details>` : ""}
        ${projs.length ? `<h5>${projs.length > 1 ? "Projects" : "Project"}</h5><ul>${projs.map((p) => projectLink(p)).join("")}</ul>` : ""}`;
      // The talk title is inserted as HTML on purpose: the build turns LaTeX subscripts into <sub>.
    }
    const diamond = `<svg class="wm-diamond" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1L9 5L5 9L1 5Z"/></svg>`;
    const conferenceLink = (c) =>
      `<li><button type="button" class="wm-link" data-conference="${esc(c.id)}">${diamond} ${esc(c.short)}</button> <span class="wm-muted">${esc(kindLabel(c.kind))}${c.title ? `: ${c.title}` : ""}</span></li>`;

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
            <li class="wm-pos" data-position="${esc(p.id)}">
              ${i.logo ? `<img src="${esc(i.logo)}" alt="">` : ""}
              <div>
                <button type="button" class="wm-pos-link" data-phase="${esc(p.phase)}" title="Show ${esc(phaseOf(p.phase)?.title || "")}">${esc(p.title)}</button><br>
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
        ${(() => {
          const talks = conferences.filter((c) => c.projects.includes(p.id));
          return talks.length ? `<h5>Conferences</h5><ul>${talks.map(conferenceLink).join("")}</ul>` : "";
        })()}
        ${p.links.length ? `<h5>Links</h5><p>${p.links.map((l) => `<a href="${esc(l.url)}">${esc(l.label)}</a>`).join(" · ")}</p>` : ""}`;
      // Publication titles are inserted as HTML on purpose: the build turns LaTeX subscripts into <sub>.
    }

    // smooth (a phase change): the cards, Positions and Publications fade out, change unseen, and
    // fade back in while their boxes ease to their new heights (see smoothSwap).
    function render({ cardsToo = true, smooth = false } = {}) {
      const swap = smooth && started && !reduceMotion;
      if (!swap) flushSwap();
      renderSegs();
      renderCaption();
      // Views report how long their animations take; the player waits for the one on screen.
      // Hidden views are kept in sync without playing their animations.
      started = true;
      let busy = 0;
      let reveal = null;
      views.forEach((v) => {
        const r = updateView(v, v === active ? state : { ...state, playing: false });
        if (v === active) [busy, reveal] = [r.busy, r.reveal || null];
      });
      const side = (late = 0) => {
        if (cardsToo) renderCards();
        else cards.querySelectorAll(".wm-card").forEach((c) => c.setAttribute("aria-current", String(c.dataset.project === state.project)));
        renderDetail();
        // no schedule: everything shows (with the usual fade). Swapped late, the schedule is that much nearer.
        const sooner = reveal && Object.fromEntries(Object.entries(reveal).map(([id, ms]) => [id, Math.max(0, ms - late)]));
        if (cardsToo) stage(sooner, Math.max(0, busy - late));
      };
      if (swap) smoothSwap([cards, detail, pubsCard], () => side(SWAP_OUT));
      else side();
      return busy;
    }

    // Fade out, change, fade in at the new height. A change asked for while one is waiting replaces
    // it (so a phase that's skipped through never shows); anything else finishes it at once.
    const SWAP_OUT = 180;
    let pendingSwap = null;
    function smoothSwap(els, update) {
      if (pendingSwap) {
        pendingSwap.update = update;
        return;
      }
      const from = new Map();
      els.forEach((el) => {
        if (el.hidden || !el.offsetParent) return;
        from.set(el, el.getBoundingClientRect().height);
        el.wmSwap = null;
        el.style.height = el.style.overflow = el.style.transition = ""; // a height still easing: from where it is
        el.classList.add("wm-out");
      });
      pendingSwap = { update, timer: setTimeout(flushSwap, SWAP_OUT) };
      pendingSwap.from = from;
      pendingSwap.els = els;
    }
    function flushSwap() {
      if (!pendingSwap) return;
      const { update, timer, from, els } = pendingSwap;
      pendingSwap = null;
      clearTimeout(timer);
      update();
      els.forEach((el) => {
        el.classList.remove("wm-out");
        const h0 = from.get(el);
        if (h0 == null || el.hidden) return;
        const h1 = el.getBoundingClientRect().height;
        if (Math.abs(h1 - h0) < 1) return;
        el.style.height = `${h0}px`;
        el.style.overflow = "hidden";
        void el.offsetHeight; // start from the old height
        el.style.transition = "height 0.3s ease, opacity 0.2s";
        el.style.height = `${h1}px`;
        const token = (el.wmSwap = {}); // a later swap takes the element over
        const done = () => {
          clearTimeout(t);
          el.removeEventListener("transitionend", end);
          if (el.wmSwap === token) el.style.height = el.style.overflow = el.style.transition = "";
        };
        const end = (e) => e.target === el && e.propertyName === "height" && done();
        const t = setTimeout(done, 450);
        el.addEventListener("transitionend", end);
      });
    }

    // Page length. Phases differ in length (PhD has the most projects), and a page that shrinks
    // under a reader scrolled down pulls them back up. So while playing, the page only grows: each
    // phase change holds at least the height it had (hold). Afterwards the held space goes only
    // where it's out of sight: the end of the page stays at least at the bottom of the window,
    // and the rest goes as the reader scrolls back up (letGo), so the page never shrinks under them.
    // The height is held on the page's content box (the work map itself is display: contents),
    // so any extra space sits above the footer.
    let page = root;
    while (page.parentElement && page.parentElement !== document.body) page = page.parentElement;
    let held = 0;
    let trimming = false;
    function hold() {
      trimming = false;
      held = Math.max(held, page.scrollHeight); // scrollHeight: with anything hanging below (cards' hidden tags)
      page.style.minHeight = `${held}px`;
    }
    function letGo() {
      if (!held && !trimming) return;
      held = 0;
      trimming = true;
      trim();
    }
    function trim() {
      if (!trimming) return;
      const box = page.getBoundingClientRect();
      // what the content needs: its lowest child, plus the box's own bottom padding
      let natural = 0;
      for (const c of page.children) {
        const r = c.getBoundingClientRect();
        if (r.height) natural = Math.max(natural, r.bottom - box.top);
      }
      natural += parseFloat(getComputedStyle(page).paddingBottom) || 0;
      // keep the end of the page (the footer below this box) from rising above the window's bottom
      const below = document.documentElement.scrollHeight - (box.bottom + window.scrollY);
      const keep = window.innerHeight - box.top - below;
      if (natural >= keep - 1) {
        trimming = false;
        page.style.minHeight = "";
      } else {
        page.style.minHeight = `${Math.ceil(keep)}px`;
      }
    }
    let trimQueued = false;
    window.addEventListener(
      "scroll",
      () => {
        if (!trimming || trimQueued) return;
        trimQueued = true;
        requestAnimationFrame(() => {
          trimQueued = false;
          trim();
        });
      },
      { passive: true }
    );

    // One view failing shouldn't stop the others (or the cards and detail panel).
    // A view returns how long its animation runs, or { busy, reveal: { projectId: ms } }.
    function updateView(v, st) {
      try {
        const r = v.update(st) || 0;
        return typeof r === "number" ? { busy: r } : { busy: r.busy || 0, reveal: r.reveal };
      } catch (err) {
        console.warn("work map: a view failed to update", err);
        return { busy: 0 };
      }
    }

    // ------------------------------------------------------------- actions
    function setPhase(id, { fromPlayback = false } = {}) {
      if (!fromPlayback) {
        pause();
        state.still = true; // picked by hand: show the phase finished, don't build it up
      }
      state.phase = id;
      state.project = null;
      state.institution = null;
      state.conference = null;
      state.tag = null;
      state.elapsed = 0;
      if (fromPlayback) hold(); // keep the page from shrinking under the reader (see hold)
      const busy = render({ smooth: true });
      state.dwell = Math.max(busy, 500) + (active?.hold ?? HOLD_MS); // 500 ms covers the cards fading in
      syncHash();
    }

    function setProject(id) {
      pause();
      state.still = true;
      const p = projById[id];
      if (!p) return;
      const phaseChanged = state.phase !== "all" && state.phase !== p.phase;
      if (phaseChanged) state.phase = p.phase;
      const tagDropped = state.tag && !p.tags.includes(state.tag); // keep the topic filter if it still applies
      if (tagDropped) state.tag = null;
      state.project = id;
      state.institution = null;
      state.conference = null;
      render({ cardsToo: phaseChanged || tagDropped });
      syncHash();
    }

    function setInstitution(id) {
      pause();
      if (!inst[id]) return;
      const hadTag = !!state.tag;
      state.institution = id;
      state.project = null;
      state.conference = null;
      state.tag = null;
      render({ cardsToo: hadTag });
      syncHash();
    }

    function setConference(id) {
      pause();
      const c = confById[id];
      if (!c) return;
      const phaseChanged = state.phase !== "all" && state.phase !== c.phase;
      if (phaseChanged) state.phase = c.phase;
      const hadTag = !!state.tag;
      state.conference = id;
      state.project = null;
      state.institution = null;
      state.tag = null;
      render({ cardsToo: phaseChanged || hadTag });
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
      state.conference = null;
      render();
      syncHash();
    }

    function clearSelection() {
      if (!state.project && !state.institution && !state.conference && !state.tag) return;
      const hadTag = !!state.tag;
      state.project = null;
      state.institution = null;
      state.conference = null;
      state.tag = null;
      render({ cardsToo: hadTag });
      syncHash();
    }

    // Play moves on to the next phase (the one on screen is already complete: see pause), or starts
    // over from the first after the last one or "All".
    // From a phase, Play replays that phase from its beginning; from All, it starts at the first.
    function play() {
      if (state.playing) return;
      const i = phases.findIndex((p) => p.id === state.phase);
      const next = Math.max(0, i);
      state.playing = true; // set first so views know this phase change is part of playback
      played.clear();
      phases.slice(0, next).forEach((p) => played.add(p.id));
      lastTick = performance.now();
      timer = setInterval(tick, 100);
      // fresh: build the phase up from the start even when it's the one showing (views fade out
      // what's on screen first).
      state.fresh = true;
      setPhase(phases[next].id, { fromPlayback: true });
      state.fresh = false;
      if (!reduceMotion) requestAnimationFrame(fillFrame); // smooth; with reduced motion it steps with each tick
    }

    // Pause skips to the end of the current phase: every view jumps to its finished state and all
    // the cards and papers show, so there's nothing half-done to remember.
    function pause() {
      tour = null; // anything that pauses also ends the opening tour
      letGo(); // the page may get shorter again, out of sight
      flushSwap(); // a phase change's cards still fading: show them now
      unstage(); // ...and shows any cards and papers still waiting for the build-up
      if (!state.playing) return;
      state.playing = false;
      clearInterval(timer);
      renderSegs();
      views.forEach((v) => updateView(v, { ...state, instant: true }));
    }

    function tick() {
      if (!state.playing) return;
      const now = performance.now();
      state.elapsed += now - lastTick;
      lastTick = now;
      if (state.elapsed >= state.dwell) {
        const i = phases.findIndex((p) => p.id === state.phase);
        if (i < phases.length - 1) {
          played.add(state.phase);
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
          letGo();
          return;
        }
      }
      if (reduceMotion) renderSegs(); // otherwise the frame loop moves the fill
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
    playBtn.addEventListener("click", () => {
      state.still = state.playing; // Pause sticks until Play
      state.playing ? pause() : play();
    });

    root.querySelector(".wm-bar").addEventListener("click", (e) => {
      const seg = e.target.closest(".wm-seg");
      if (seg) setPhase(seg.dataset.phase);
    });

    // Arrow keys step through All and the phases.
    root.querySelector(".wm-bar").addEventListener("keydown", (e) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || !e.target.closest(".wm-seg")) return;
      const i = segs.findIndex((s) => s.dataset.phase === state.phase);
      const j = Math.max(0, Math.min(segs.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)));
      setPhase(segs[j].dataset.phase);
      segs[j].focus();
      e.preventDefault();
    });

    // Hovering or focusing a project card, or a paper (its projects), lets the views highlight them.
    // Views get hover(firstId, allIds).
    let hovered = "";
    function highlight(ids, cardIds, pubIds) {
      cards.querySelectorAll(".wm-card").forEach((c) => c.classList.toggle("is-hot", cardIds.includes(c.dataset.project)));
      // The positions those projects came from, in the side panel.
      const held = new Set(ids.map((id) => projById[id]?.position).filter(Boolean));
      detail.querySelectorAll("li.wm-pos[data-position]").forEach((li) => li.classList.toggle("is-hot", held.has(li.dataset.position)));
      pubsCard.querySelectorAll("li[data-projects]").forEach((li) =>
        li.classList.toggle("is-hot", li.dataset.projects.split(" ").some((id) => pubIds.includes(id)))
      );
    }
    // `places`: institutions to mark too (a hovered position's, even when it has no projects).
    const hoverProjects = (ids, from = null, places = []) => {
      const key = `${ids.join(" ")}|${places.join(" ")}`;
      if (key === hovered) return;
      hovered = key;
      views.forEach((v) => v.hover && v.hover(ids[0] || null, ids, places));
      // A hovered card lights up its papers in the Publications list, a hovered paper its cards,
      // and a hovered position both.
      highlight(ids, from === "card" ? [] : ids, from === "pub" ? [] : ids);
    };
    const cardIds = (e) => [e.target.closest(".wm-card")?.dataset.project].filter(Boolean);
    const pubIds = (e) => (e.target.closest("li[data-projects]")?.dataset.projects || "").split(" ").filter(Boolean);
    cards.addEventListener("pointerover", (e) => hoverProjects(cardIds(e), "card"));
    cards.addEventListener("pointerleave", () => hoverProjects([]));
    cards.addEventListener("focusin", (e) => hoverProjects(cardIds(e), "card"));
    cards.addEventListener("focusout", () => hoverProjects([]));
    pubsCard.addEventListener("pointerover", (e) => hoverProjects(pubIds(e), "pub"));
    pubsCard.addEventListener("pointerleave", () => hoverProjects([]));
    pubsCard.addEventListener("focusin", (e) => hoverProjects(pubIds(e), "pub"));
    pubsCard.addEventListener("focusout", () => hoverProjects([]));
    // A position in the side panel: its projects (cards, papers, map lines) and its place on the map.
    const hoverPosition = (e) => {
      const id = e.target.closest("li.wm-pos[data-position]")?.dataset.position;
      if (!id || !pos[id]) return hoverProjects([]);
      hoverProjects(projects.filter((x) => x.position === id).map((x) => x.id), "pos", [pos[id].institution]);
    };
    detail.addEventListener("pointerover", hoverPosition);
    detail.addEventListener("pointerleave", () => hoverProjects([]));
    detail.addEventListener("focusin", hoverPosition);
    detail.addEventListener("focusout", () => hoverProjects([]));

    cards.addEventListener("click", (e) => {
      const card = e.target.closest(".wm-card");
      if (card) setProject(card.dataset.project);
    });

    detail.addEventListener("click", (e) => {
      const link = e.target.closest(".wm-link[data-project]");
      if (link) return setProject(link.dataset.project);
      const talk = e.target.closest(".wm-link[data-conference]");
      if (talk) return setConference(talk.dataset.conference);
      const position = e.target.closest(".wm-pos-link"); // a position title: show its phase
      if (position) return setPhase(position.dataset.phase);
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
    // through the phases, holding the last phase (HOLD_MS, or the view's hold) before the next tab starts; it ends
    // on "All". Waits for the first tab to be ready (the map loads its outlines), at most 3 s.
    // Any click or key press in the work map first cancels it.
    if (!location.hash && !reduceMotion && views.length) {
      let touched = false;
      // (Opening the tips doesn't count: they can be read while the tour plays.)
      const cancel = (e) => {
        if (!e.target.closest(".wm-help-btn, .wm-help")) touched = true;
      };
      root.addEventListener("pointerdown", cancel, { capture: true });
      root.addEventListener("keydown", cancel, { capture: true });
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
