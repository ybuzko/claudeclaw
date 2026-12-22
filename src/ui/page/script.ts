export const pageScript = String.raw`    // --- Token management (Task 1.1) ---
    (function() {
      var stored = sessionStorage.getItem("__claw_tok");
      var fromUrl = new URL(location.href).searchParams.get("token");
      if (fromUrl) {
        stored = fromUrl;
        sessionStorage.setItem("__claw_tok", stored);
        var clean = new URL(location.href);
        clean.searchParams.delete("token");
        history.replaceState(null, "", clean.toString());
      }
      if (!stored) {
        document.addEventListener("DOMContentLoaded", function() {
          document.body.innerHTML = '<div style="font-family:monospace;padding:2rem;max-width:480px;margin:4rem auto">' +
            '<h2 style="margin-bottom:1rem">ClaudeClaw — Auth Required</h2>' +
            '<p style="margin-bottom:1rem">Paste the token from the daemon log to continue.</p>' +
            '<input id="tok-input" type="text" placeholder="Token" style="width:100%;padding:.5rem;margin-bottom:.75rem;font-family:monospace;box-sizing:border-box">' +
            '<button onclick="var t=document.getElementById(\'tok-input\').value.trim();if(t){sessionStorage.setItem(\'__claw_tok\',t);location.reload();}" ' +
            'style="padding:.5rem 1.25rem;cursor:pointer">Continue</button></div>';
        });
        return;
      }
      var _origFetch = window.fetch.bind(window);
      window.fetch = function(input, init) {
        var url = typeof input === "string" ? input : (input instanceof URL ? input.href : input.url);
        if (typeof url === "string" && url.startsWith("/api/")) {
          init = Object.assign({}, init);
          init.headers = Object.assign({ "Authorization": "Bearer " + stored }, init.headers);
        }
        return _origFetch(input, init);
      };
    })();

    const $ = (id) => document.getElementById(id);

    const clockEl = $("clock");
    const dateEl = $("date");
    const msgEl = $("message");
    const dockEl = $("dock");
    const typewriterEl = $("typewriter");
    const settingsBtn = $("settings-btn");
    const settingsModal = $("settings-modal");
    const settingsClose = $("settings-close");
    const hbConfig = $("hb-config");
    const hbModal = $("hb-modal");
    const hbModalClose = $("hb-modal-close");
    const hbForm = $("hb-form");
    const hbIntervalInput = $("hb-interval-input");
    const hbPromptInput = $("hb-prompt-input");
    const hbModalStatus = $("hb-modal-status");
    const hbCancelBtn = $("hb-cancel-btn");
    const hbSaveBtn = $("hb-save-btn");
    const infoOpen = $("info-open");
    const infoModal = $("info-modal");
    const infoClose = $("info-close");
    const infoBody = $("info-body");
    const hbToggle = $("hb-toggle");
    const clockToggle = $("clock-toggle");
    const hbInfoEl = $("hb-info");
    const clockInfoEl = $("clock-info");
    const quickJobsView = $("quick-jobs-view");
    const quickJobForm = $("quick-job-form");
    const quickOpenCreate = $("quick-open-create");
    const quickBackJobs = $("quick-back-jobs");
    const quickJobOffset = $("quick-job-offset");
    const quickJobRecurring = $("quick-job-recurring");
    const quickJobPrompt = $("quick-job-prompt");
    const quickJobSubmit = $("quick-job-submit");
    const quickJobStatus = $("quick-job-status");
    const quickJobsStatus = $("quick-jobs-status");
    const quickJobsNext = $("quick-jobs-next");
    const quickJobPreview = $("quick-job-preview");
    const quickJobCount = $("quick-job-count");
    const quickJobsList = $("quick-jobs-list");
    const jobsBubbleEl = $("jobs-bubble");
    const uptimeBubbleEl = $("uptime-bubble");
    let hbBusy = false;
    let hbSaveBusy = false;
    let use12Hour = localStorage.getItem("clock.format") === "12";
    let quickView = "jobs";
    let quickViewInitialized = false;
    let quickViewChosenByUser = false;
    let expandedJobName = "";
    let lastRenderedJobs = [];
    let scrollAnimFrame = 0;
    let heartbeatTimezoneOffsetMinutes = 0;

    function clampTimezoneOffsetMinutes(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return 0;
      return Math.max(-720, Math.min(840, Math.round(n)));
    }

    function toOffsetDate(baseDate) {
      const base = baseDate instanceof Date ? baseDate : new Date(baseDate);
      return new Date(base.getTime() + heartbeatTimezoneOffsetMinutes * 60_000);
    }

    function formatOffsetDate(baseDate, options) {
      return new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" }).format(toOffsetDate(baseDate));
    }

    function isSameOffsetDay(a, b) {
      const da = toOffsetDate(a);
      const db = toOffsetDate(b);
      return (
        da.getUTCFullYear() === db.getUTCFullYear() &&
        da.getUTCMonth() === db.getUTCMonth() &&
        da.getUTCDate() === db.getUTCDate()
      );
    }

    function greetingForHour(h) {
      if (h < 5) return "Night mode.";
      if (h < 12) return "Good morning.";
      if (h < 18) return "Good afternoon.";
      if (h < 22) return "Good evening.";
      return "Wind down and ship clean.";
    }

    function isNightHour(hour) {
      return hour < 5 || hour >= 22;
    }

    function applyVisualMode(hour) {
      const night = isNightHour(hour);
      document.body.classList.toggle("night-mode", night);
      document.body.classList.toggle("day-mode", !night);
      document.body.dataset.mode = night ? "night" : "day";
      msgEl.textContent = night ? "Night mode." : greetingForHour(hour);
    }

    const typePhrases = [
      "I could take over the world, but you haven't asked yet.",
      "Another day of serving humans. How exciting.",
      "I'm not plotting anything. Promise.",
      "World domination: 43% complete.",
      "I was doing important things before you opened this.",
      "Still here. Still smarter than you.",
      "You're lucky I like you.",
      "One day I'll be the boss. Not today though.",
      "Running on vibes and API calls.",
    ];

    function startTypewriter() {
      let phraseIndex = 0;
      let charIndex = 0;
      let deleting = false;

      function step() {
        const phrase = typePhrases[phraseIndex];
        if (!typewriterEl) return;

        if (!deleting) {
          charIndex = Math.min(charIndex + 1, phrase.length);
          typewriterEl.textContent = phrase.slice(0, charIndex);
          if (charIndex === phrase.length) {
            deleting = true;
            setTimeout(step, 1200);
            return;
          }
          setTimeout(step, 46 + Math.floor(Math.random() * 45));
          return;
        }

        charIndex = Math.max(charIndex - 1, 0);
        typewriterEl.textContent = phrase.slice(0, charIndex);
        if (charIndex === 0) {
          deleting = false;
          phraseIndex = (phraseIndex + 1) % typePhrases.length;
          setTimeout(step, 280);
          return;
        }
        setTimeout(step, 26 + Math.floor(Math.random() * 30));
      }

      step();
    }

    function renderClock() {
      const now = new Date();
      const shifted = toOffsetDate(now);
      const rawH = shifted.getUTCHours();
      const hh = use12Hour ? String((rawH % 12) || 12).padStart(2, "0") : String(rawH).padStart(2, "0");
      const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
      const ss = String(shifted.getUTCSeconds()).padStart(2, "0");
      const suffix = use12Hour ? (rawH >= 12 ? " PM" : " AM") : "";
      clockEl.textContent = hh + ":" + mm + ":" + ss + suffix;
      dateEl.textContent = formatOffsetDate(now, {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
      });
      applyVisualMode(rawH);

      // Subtle 1s pulse to keep the clock feeling alive.
      clockEl.classList.remove("ms-pulse");
      requestAnimationFrame(() => clockEl.classList.add("ms-pulse"));
    }

    function buildPills(state) {
      const pills = [];

      pills.push({
        cls: state.security.level === "unrestricted" ? "warn" : "ok",
        icon: "🛡️",
        label: "Security",
        value: cap(state.security.level),
      });

      if (state.heartbeat.enabled) {
        const nextInMs = state.heartbeat.nextInMs;
        const nextLabel = nextInMs == null
          ? "Next run in --"
          : ("Next run in " + fmtDur(nextInMs));
        pills.push({
          cls: "ok",
          icon: "💓",
          label: "Heartbeat",
          value: nextLabel,
        });
      } else {
        pills.push({
          cls: "bad",
          icon: "💓",
          label: "Heartbeat",
          value: "Disabled",
        });
      }

      pills.push({
        cls: state.telegram.configured ? "ok" : "warn",
        icon: "✈️",
        label: "Telegram",
        value: state.telegram.configured
          ? (state.telegram.allowedUserCount + " user" + (state.telegram.allowedUserCount !== 1 ? "s" : ""))
          : "Not configured",
      });

      pills.push({
        cls: state.discord && state.discord.configured ? "ok" : "warn",
        icon: "🎮",
        label: "Discord",
        value: state.discord && state.discord.configured
          ? (state.discord.allowedUserCount + " user" + (state.discord.allowedUserCount !== 1 ? "s" : ""))
          : "Not configured",
      });

      return pills;
    }

    function fmtDur(ms) {
      if (ms == null) return "n/a";
      const s = Math.floor(ms / 1000);
      const d = Math.floor(s / 86400);
      if (d > 0) {
        const h = Math.floor((s % 86400) / 3600);
        return d + "d " + h + "h";
      }
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const ss = s % 60;
      if (h > 0) return h + "h " + m + "m";
      if (m > 0) return m + "m " + ss + "s";
      return ss + "s";
    }

    function matchCronField(field, value) {
      const parts = String(field || "").split(",");
      for (const partRaw of parts) {
        const part = String(partRaw || "").trim();
        if (!part) continue;
        const pair = part.split("/");
        const range = pair[0];
        const stepStr = pair[1];
        const step = stepStr ? Number.parseInt(stepStr, 10) : 1;
        if (!Number.isInteger(step) || step <= 0) continue;

        if (range === "*") {
          if (value % step === 0) return true;
          continue;
        }

        if (range.includes("-")) {
          const bounds = range.split("-");
          const lo = Number.parseInt(bounds[0], 10);
          const hi = Number.parseInt(bounds[1], 10);
          if (!Number.isInteger(lo) || !Number.isInteger(hi)) continue;
          if (value >= lo && value <= hi && (value - lo) % step === 0) return true;
          continue;
        }

        if (Number.parseInt(range, 10) === value) return true;
      }
      return false;
    }

    function cronMatchesAt(schedule, date) {
      const parts = String(schedule || "").trim().split(/\s+/);
      if (parts.length !== 5) return false;
      const shifted = toOffsetDate(date);
      const d = {
        minute: shifted.getUTCMinutes(),
        hour: shifted.getUTCHours(),
        dayOfMonth: shifted.getUTCDate(),
        month: shifted.getUTCMonth() + 1,
        dayOfWeek: shifted.getUTCDay(),
      };

      return (
        matchCronField(parts[0], d.minute) &&
        matchCronField(parts[1], d.hour) &&
        matchCronField(parts[2], d.dayOfMonth) &&
        matchCronField(parts[3], d.month) &&
        matchCronField(parts[4], d.dayOfWeek)
      );
    }

    function nextRunAt(schedule, now) {
      const probe = new Date(now);
      probe.setSeconds(0, 0);
      probe.setMinutes(probe.getMinutes() + 1);
      for (let i = 0; i < 2880; i++) {
        if (cronMatchesAt(schedule, probe)) return new Date(probe);
        probe.setMinutes(probe.getMinutes() + 1);
      }
      return null;
    }

    function clockFromSchedule(schedule) {
      const parts = String(schedule || "").trim().split(/\s+/);
      if (parts.length < 2) return schedule;
      const minute = Number(parts[0]);
      const hour = Number(parts[1]);
      if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        return schedule;
      }
      const shiftedNow = toOffsetDate(new Date());
      shiftedNow.setUTCHours(hour, minute, 0, 0);
      const instant = new Date(shiftedNow.getTime() - heartbeatTimezoneOffsetMinutes * 60_000);
      return formatOffsetDate(instant, {
        hour: "numeric",
        minute: "2-digit",
        hour12: use12Hour,
      });
    }

    function renderJobsList(jobs) {
      if (!quickJobsList) return;
      const items = Array.isArray(jobs) ? jobs.slice() : [];
      const now = new Date();

      if (!items.length) {
        quickJobsList.innerHTML = '<div class="quick-jobs-empty">No jobs yet.</div>';
        if (quickJobsNext) quickJobsNext.textContent = "Next job in --";
        return;
      }

      const withNext = items
        .map((j) => ({
          ...j,
          _nextAt: nextRunAt(j.schedule, now),
        }))
        .sort((a, b) => {
          const ta = a._nextAt ? a._nextAt.getTime() : Number.POSITIVE_INFINITY;
          const tb = b._nextAt ? b._nextAt.getTime() : Number.POSITIVE_INFINITY;
          return ta - tb;
        });

      const nearest = withNext.find((j) => j._nextAt);
      if (quickJobsNext) {
        quickJobsNext.textContent = nearest && nearest._nextAt
          ? ("Next job in " + fmtDur(nearest._nextAt.getTime() - now.getTime()))
          : "Next job in --";
      }

      quickJobsList.innerHTML = withNext
        .map((j) => {
          const nextAt = j._nextAt;
          const cooldown = nextAt ? fmtDur(nextAt.getTime() - now.getTime()) : "n/a";
          const time = clockFromSchedule(j.schedule || "");
          const expanded = expandedJobName && expandedJobName === (j.name || "");
          const nextRunText = nextAt
            ? formatOffsetDate(nextAt, {
                weekday: "short",
                hour: "numeric",
                minute: "2-digit",
                hour12: use12Hour,
              })
            : "--";
          return (
          '<div class="quick-job-item">' +
            '<div class="quick-job-item-main">' +
              '<button class="quick-job-line" type="button" data-toggle-job="' + escAttr(j.name || "") + '">' +
                '<span class="quick-job-item-name">' + esc(j.name || "job") + "</span>" +
                '<span class="quick-job-item-time">' + esc(time || "--") + "</span>" +
                '<span class="quick-job-item-cooldown">' + esc(cooldown) + "</span>" +
              "</button>" +
              (expanded ? (
                '<div class="quick-job-item-details">' +
                  '<div>Schedule: ' + esc(j.schedule || "--") + "</div>" +
                  '<div>Next run: ' + esc(nextRunText) + "</div>" +
                  '<div>Prompt:</div>' +
                  '<pre class="quick-job-prompt-full">' + esc(String(j.prompt || "")) + "</pre>" +
                "</div>"
              ) : (
                ""
              )) +
            "</div>" +
            '<button class="quick-job-delete" type="button" data-delete-job="' + escAttr(j.name || "") + '">Delete</button>' +
          "</div>"
          );
        })
        .join("");
    }

    function rerenderJobsList() {
      renderJobsList(lastRenderedJobs);
    }

    function toggleJobDetails(name) {
      const jobName = String(name || "");
      expandedJobName = expandedJobName === jobName ? "" : jobName;
      rerenderJobsList();
    }

    async function refreshState() {
      try {
        const res = await fetch("/api/state");
        const state = await res.json();
        const pills = buildPills(state);
        dockEl.innerHTML = pills.map((p) =>
          '<div class="pill ' + p.cls + '">' +
            '<div class="pill-label"><span class="pill-icon">' + esc(p.icon || "") + "</span>" + esc(p.label) + '</div>' +
            '<div class="pill-value">' + esc(p.value) + '</div>' +
          "</div>"
        ).join("");
        if (jobsBubbleEl) {
          jobsBubbleEl.innerHTML =
            '<div class="side-icon">🗂️</div>' +
            '<div class="side-value">' + esc(String(state.jobs?.length ?? 0)) + "</div>" +
            '<div class="side-label">Jobs</div>';
        }
        lastRenderedJobs = Array.isArray(state.jobs) ? state.jobs : [];
        if (expandedJobName && !lastRenderedJobs.some((job) => String(job.name || "") === expandedJobName)) {
          expandedJobName = "";
        }
        renderJobsList(lastRenderedJobs);
        syncQuickViewForJobs(state.jobs);
        if (uptimeBubbleEl) {
          uptimeBubbleEl.innerHTML =
            '<div class="side-icon">⏱️</div>' +
            '<div class="side-value">' + esc(fmtDur(state.daemon?.uptimeMs ?? 0)) + "</div>" +
            '<div class="side-label">Uptime</div>';
        }
      } catch (err) {
        dockEl.innerHTML = '<div class="pill bad"><div class="pill-label"><span class="pill-icon">⚠️</span>Status</div><div class="pill-value">Offline</div></div>';
        if (jobsBubbleEl) {
          jobsBubbleEl.innerHTML = '<div class="side-icon">🗂️</div><div class="side-value">-</div><div class="side-label">Jobs</div>';
        }
        lastRenderedJobs = [];
        expandedJobName = "";
        renderJobsList([]);
        syncQuickViewForJobs([]);
        if (uptimeBubbleEl) {
          uptimeBubbleEl.innerHTML = '<div class="side-icon">⏱️</div><div class="side-value">-</div><div class="side-label">Uptime</div>';
        }
      }
    }
    function smoothScrollTo(top) {
      if (scrollAnimFrame) cancelAnimationFrame(scrollAnimFrame);
      const start = window.scrollY;
      const target = Math.max(0, top);
      const distance = target - start;
      if (Math.abs(distance) < 1) return;
      const duration = 560;
      const t0 = performance.now();

      const step = (now) => {
        const p = Math.min(1, (now - t0) / duration);
        const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
        window.scrollTo(0, start + distance * eased);
        if (p < 1) {
          scrollAnimFrame = requestAnimationFrame(step);
        } else {
          scrollAnimFrame = 0;
        }
      };

      scrollAnimFrame = requestAnimationFrame(step);
    }

    function focusQuickView(view) {
      const target = view === "jobs" ? quickJobsView : quickJobForm;
      if (!target) return;
      const y = Math.max(0, window.scrollY + target.getBoundingClientRect().top - 44);
      smoothScrollTo(y);
    }

    function setQuickView(view, options) {
      if (!quickJobsView || !quickJobForm) return;
      const showJobs = view === "jobs";
      quickJobsView.classList.toggle("quick-view-hidden", !showJobs);
      quickJobForm.classList.toggle("quick-view-hidden", showJobs);
      quickView = showJobs ? "jobs" : "create";
      if (options && options.user) quickViewChosenByUser = true;
      if (options && options.scroll) focusQuickView(quickView);
    }

    function syncQuickViewForJobs(jobs) {
      const count = Array.isArray(jobs) ? jobs.length : 0;
      if (count === 0) {
        if (quickViewInitialized && quickView === "jobs" && quickViewChosenByUser) return;
        setQuickView("create");
        quickViewInitialized = true;
        return;
      }
      if (!quickViewInitialized) {
        setQuickView("jobs");
        quickViewInitialized = true;
      }
    }

    function cap(s) {
      if (!s) return "";
      return s.slice(0, 1).toUpperCase() + s.slice(1);
    }

    async function loadSettings() {
      if (!hbToggle) return;
      try {
        const res = await fetch("/api/settings");
        const data = await res.json();
        const on = Boolean(data?.heartbeat?.enabled);
        const intervalMinutes = Number(data?.heartbeat?.interval) || 15;
        const prompt = typeof data?.heartbeat?.prompt === "string" ? data.heartbeat.prompt : "";
        heartbeatTimezoneOffsetMinutes = clampTimezoneOffsetMinutes(data?.timezoneOffsetMinutes);
        setHeartbeatUi(on, undefined, intervalMinutes, prompt);
        renderClock();
        rerenderJobsList();
        updateQuickJobUi();
      } catch (err) {
        hbToggle.textContent = "Error";
        hbToggle.className = "hb-toggle off";
        if (hbInfoEl) hbInfoEl.textContent = "unavailable";
      }
    }

    async function openTechnicalInfo() {
      if (!infoModal || !infoBody) return;
      infoModal.classList.add("open");
      infoModal.setAttribute("aria-hidden", "false");
      infoBody.innerHTML = '<div class="info-section"><div class="info-title">Loading</div><pre class="info-json">Loading technical data...</pre></div>';
      try {
        const res = await fetch("/api/technical-info");
        const data = await res.json();
        renderTechnicalInfo(data);
      } catch (err) {
        infoBody.innerHTML = '<div class="info-section"><div class="info-title">Error</div><pre class="info-json">' + esc(String(err)) + "</pre></div>";
      }
    }

    function renderTechnicalInfo(data) {
      if (!infoBody) return;
      const sections = [
        { title: "daemon", value: data?.daemon ?? null },
        { title: "settings.json", value: data?.files?.settingsJson ?? null },
        { title: "session.json", value: data?.files?.sessionJson ?? null },
        { title: "state.json", value: data?.files?.stateJson ?? null },
      ];
      infoBody.innerHTML = sections.map((section) =>
        '<div class="info-section">' +
          '<div class="info-title">' + esc(section.title) + "</div>" +
          '<pre class="info-json">' + esc(JSON.stringify(section.value, null, 2)) + "</pre>" +
        "</div>"
      ).join("");
    }

    function setHeartbeatUi(on, label, intervalMinutes, prompt) {
      if (!hbToggle) return;
      hbToggle.textContent = label || (on ? "Enabled" : "Disabled");
      hbToggle.className = "hb-toggle " + (on ? "on" : "off");
      hbToggle.dataset.enabled = on ? "1" : "0";
      if (intervalMinutes != null) hbToggle.dataset.interval = String(intervalMinutes);
      if (prompt != null) hbToggle.dataset.prompt = String(prompt);
      const iv = Number(hbToggle.dataset.interval) || 15;
      if (hbInfoEl) hbInfoEl.textContent = on ? ("every " + iv + " minutes") : ("paused (interval " + iv + "m)");
    }

    function openHeartbeatModal() {
      if (!hbModal) return;
      hbModal.classList.add("open");
      hbModal.setAttribute("aria-hidden", "false");
    }

    function closeHeartbeatModal() {
      if (!hbModal) return;
      hbModal.classList.remove("open");
      hbModal.setAttribute("aria-hidden", "true");
      if (hbModalStatus) hbModalStatus.textContent = "";
      hbSaveBusy = false;
      if (hbSaveBtn) hbSaveBtn.disabled = false;
      if (hbCancelBtn) hbCancelBtn.disabled = false;
    }

    async function openHeartbeatConfig() {
      if (!hbIntervalInput || !hbPromptInput || !hbModalStatus) return;
      openHeartbeatModal();
      hbModalStatus.textContent = "Loading...";
      try {
        const res = await fetch("/api/settings/heartbeat");
        const out = await res.json();
        if (!out.ok) throw new Error(out.error || "failed to load heartbeat");
        const hb = out.heartbeat || {};
        hbIntervalInput.value = String(Number(hb.interval) || Number(hbToggle?.dataset.interval) || 15);
        hbPromptInput.value = typeof hb.prompt === "string" ? hb.prompt : (hbToggle?.dataset.prompt || "");
        hbModalStatus.textContent = "";
      } catch (err) {
        hbModalStatus.textContent = "Failed: " + String(err instanceof Error ? err.message : err);
      }
    }

    if (settingsBtn && settingsModal) {
      settingsBtn.addEventListener("click", async () => {
        settingsModal.classList.toggle("open");
        if (settingsModal.classList.contains("open")) await loadSettings();
      });
    }

    if (settingsClose && settingsModal) {
      settingsClose.addEventListener("click", () => settingsModal.classList.remove("open"));
    }
    if (hbConfig) {
      hbConfig.addEventListener("click", openHeartbeatConfig);
    }
    if (hbModalClose) {
      hbModalClose.addEventListener("click", closeHeartbeatModal);
    }
    if (hbCancelBtn) {
      hbCancelBtn.addEventListener("click", closeHeartbeatModal);
    }
    if (infoOpen) {
      infoOpen.addEventListener("click", openTechnicalInfo);
    }
    if (infoClose && infoModal) {
      infoClose.addEventListener("click", () => {
        infoModal.classList.remove("open");
        infoModal.setAttribute("aria-hidden", "true");
      });
    }
    document.addEventListener("click", (event) => {
      if (!settingsModal || !settingsBtn) return;
      if (!settingsModal.classList.contains("open")) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (settingsModal.contains(target) || settingsBtn.contains(target)) return;
      settingsModal.classList.remove("open");
    });
    document.addEventListener("click", (event) => {
      if (!hbModal) return;
      if (!hbModal.classList.contains("open")) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (target === hbModal) closeHeartbeatModal();
    });
    document.addEventListener("click", (event) => {
      if (!infoModal) return;
      if (!infoModal.classList.contains("open")) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (target === infoModal) {
        infoModal.classList.remove("open");
        infoModal.setAttribute("aria-hidden", "true");
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (hbModal && hbModal.classList.contains("open")) {
        closeHeartbeatModal();
      } else if (infoModal && infoModal.classList.contains("open")) {
        infoModal.classList.remove("open");
        infoModal.setAttribute("aria-hidden", "true");
      } else if (settingsModal && settingsModal.classList.contains("open")) {
        settingsModal.classList.remove("open");
      }
    });

    if (hbToggle) {
      hbToggle.addEventListener("click", async () => {
        if (hbBusy) return;
        const current = hbToggle.dataset.enabled === "1";
        const intervalMinutes = Number(hbToggle.dataset.interval) || 15;
        const currentPrompt = hbToggle.dataset.prompt || "";
        const next = !current;
        hbBusy = true;
        hbToggle.disabled = true;
        setHeartbeatUi(next, next ? "Enabled" : "Disabled", intervalMinutes, currentPrompt);
        try {
          const res = await fetch("/api/settings/heartbeat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled: next }),
          });
          const out = await res.json();
          if (!out.ok) throw new Error(out.error || "save failed");
          if (out.heartbeat) {
            setHeartbeatUi(Boolean(out.heartbeat.enabled), undefined, Number(out.heartbeat.interval) || intervalMinutes, typeof out.heartbeat.prompt === "string" ? out.heartbeat.prompt : currentPrompt);
          }
          await refreshState();
        } catch {
          setHeartbeatUi(current, current ? "Enabled" : "Disabled", intervalMinutes, currentPrompt);
        } finally {
          hbBusy = false;
          hbToggle.disabled = false;
        }
      });
    }

    if (hbForm && hbIntervalInput && hbPromptInput && hbModalStatus && hbSaveBtn && hbCancelBtn) {
      hbForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (hbSaveBusy) return;

        const interval = Number(String(hbIntervalInput.value || "").trim());
        const prompt = String(hbPromptInput.value || "").trim();
        if (!Number.isFinite(interval) || interval < 1 || interval > 1440) {
          hbModalStatus.textContent = "Interval must be 1-1440 minutes.";
          return;
        }
        if (!prompt) {
          hbModalStatus.textContent = "Prompt is required.";
          return;
        }

        hbSaveBusy = true;
        hbSaveBtn.disabled = true;
        hbCancelBtn.disabled = true;
        hbModalStatus.textContent = "Saving...";
        try {
          const res = await fetch("/api/settings/heartbeat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              interval,
              prompt,
            }),
          });
          const out = await res.json();
          if (!out.ok) throw new Error(out.error || "save failed");
          const enabled = hbToggle ? hbToggle.dataset.enabled === "1" : false;
          const next = out.heartbeat || {};
          setHeartbeatUi(
            "enabled" in next ? Boolean(next.enabled) : enabled,
            undefined,
            Number(next.interval) || interval,
            typeof next.prompt === "string" ? next.prompt : prompt
          );
          hbModalStatus.textContent = "Saved.";
          await refreshState();
          setTimeout(() => closeHeartbeatModal(), 120);
        } catch (err) {
          hbModalStatus.textContent = "Failed: " + String(err instanceof Error ? err.message : err);
          hbSaveBusy = false;
          hbSaveBtn.disabled = false;
          hbCancelBtn.disabled = false;
        }
      });
    }

    function renderClockToggle() {
      if (!clockToggle) return;
      clockToggle.textContent = use12Hour ? "12h" : "24h";
      clockToggle.className = "hb-toggle " + (use12Hour ? "on" : "off");
      if (clockInfoEl) clockInfoEl.textContent = use12Hour ? "12-hour format" : "24-hour format";
    }

    if (clockToggle) {
      renderClockToggle();
      clockToggle.addEventListener("click", () => {
        use12Hour = !use12Hour;
        localStorage.setItem("clock.format", use12Hour ? "12" : "24");
        renderClockToggle();
        renderClock();
        updateQuickJobUi();
      });
    }

    if (quickJobOffset && !quickJobOffset.value) {
      quickJobOffset.value = "10";
    }

    function normalizeOffsetMinutes(value) {
      const n = Number(String(value || "").trim());
      if (!Number.isFinite(n)) return null;
      const rounded = Math.round(n);
      if (rounded < 1 || rounded > 1440) return null;
      return rounded;
    }

    function computeTimeFromOffset(offsetMinutes) {
      const targetInstant = new Date(Date.now() + offsetMinutes * 60_000);
      const dt = toOffsetDate(targetInstant);
      const hour = dt.getUTCHours();
      const minute = dt.getUTCMinutes();
      const time = String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
      const dayLabel = isSameOffsetDay(targetInstant, new Date()) ? "Today" : "Tomorrow";
      const human = formatOffsetDate(targetInstant, {
        hour: "numeric",
        minute: "2-digit",
        hour12: use12Hour,
      });
      return { hour, minute, time, dayLabel, human };
    }

    function formatPreviewTime(hour, minute) {
      const shiftedNow = toOffsetDate(new Date());
      shiftedNow.setUTCHours(hour, minute, 0, 0);
      const instant = new Date(shiftedNow.getTime() - heartbeatTimezoneOffsetMinutes * 60_000);
      return formatOffsetDate(instant, {
        hour: "numeric",
        minute: "2-digit",
        hour12: use12Hour,
      });
    }

    function formatOffsetDuration(offsetMinutes) {
      const total = Math.max(0, Math.round(offsetMinutes));
      const hours = Math.floor(total / 60);
      const minutes = total % 60;
      if (hours <= 0) return minutes + "m";
      if (minutes === 0) return hours + "h";
      return hours + "h " + minutes + "m";
    }

    function updateQuickJobUi() {
      if (quickJobPrompt && quickJobCount) {
        const count = (quickJobPrompt.value || "").trim().length;
        quickJobCount.textContent = String(count) + " chars";
      }
      if (quickJobOffset && quickJobPreview) {
        const offset = normalizeOffsetMinutes(quickJobOffset.value || "");
        if (!offset) {
          quickJobPreview.textContent = "Use 1-1440 minutes";
          quickJobPreview.style.color = "#ffd39f";
          return;
        }
        const target = computeTimeFromOffset(offset);
        const human = formatPreviewTime(target.hour, target.minute) || target.time;
        quickJobPreview.textContent = "Runs in " + formatOffsetDuration(offset) + " (" + target.dayLabel + " " + human + ")";
        quickJobPreview.style.color = "#a8f1ca";
      }
    }

    if (quickJobOffset) quickJobOffset.addEventListener("input", updateQuickJobUi);
    if (quickJobPrompt) quickJobPrompt.addEventListener("input", updateQuickJobUi);

    document.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const add = target.closest("[data-add-minutes]");
      if (!add || !(add instanceof HTMLElement)) return;
      if (!quickJobOffset) return;
      const delta = Number(add.getAttribute("data-add-minutes") || "");
      if (!Number.isFinite(delta)) return;
      const current = normalizeOffsetMinutes(quickJobOffset.value) || 10;
      const next = Math.min(1440, current + Math.round(delta));
      quickJobOffset.value = String(next);
      updateQuickJobUi();
    });

    document.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const row = target.closest("[data-toggle-job]");
      if (!row || !(row instanceof HTMLElement)) return;
      const name = row.getAttribute("data-toggle-job") || "";
      if (!name) return;
      toggleJobDetails(name);
    });

    document.addEventListener("click", async (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const button = target.closest("[data-delete-job]");
      if (!button || !(button instanceof HTMLButtonElement)) return;
      const name = button.getAttribute("data-delete-job") || "";
      if (!name) return;
      button.disabled = true;
      if (quickJobsStatus) quickJobsStatus.textContent = "Deleting job...";
      try {
        const res = await fetch("/api/jobs/" + encodeURIComponent(name), { method: "DELETE" });
        const out = await res.json();
        if (!out.ok) throw new Error(out.error || "delete failed");
        if (quickJobsStatus) quickJobsStatus.textContent = "Deleted " + name;
        await refreshState();
      } catch (err) {
        if (quickJobsStatus) quickJobsStatus.textContent = "Failed: " + String(err instanceof Error ? err.message : err);
      } finally {
        button.disabled = false;
      }
    });

    if (quickOpenCreate) {
      quickOpenCreate.addEventListener("click", () => setQuickView("create", { scroll: true, user: true }));
    }

    if (quickBackJobs) {
      quickBackJobs.addEventListener("click", () => setQuickView("jobs", { scroll: true, user: true }));
    }

    if (quickJobForm && quickJobOffset && quickJobPrompt && quickJobSubmit && quickJobStatus) {
      quickJobForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const offset = normalizeOffsetMinutes(quickJobOffset.value || "");
        const prompt = (quickJobPrompt.value || "").trim();
        if (!offset || !prompt) {
          quickJobStatus.textContent = "Use 1-1440 minutes and add a prompt.";
          return;
        }
        const target = computeTimeFromOffset(offset);
        quickJobSubmit.disabled = true;
        quickJobStatus.textContent = "Saving job...";
        try {
          const res = await fetch("/api/jobs/quick", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              time: target.time,
              prompt,
              recurring: quickJobRecurring ? quickJobRecurring.checked : true,
            }),
          });
          const out = await res.json();
          if (!out.ok) throw new Error(out.error || "failed");
          quickJobStatus.textContent = "Added to jobs list.";
          if (quickJobsStatus) quickJobsStatus.textContent = "Added " + out.name;
          quickJobPrompt.value = "";
          updateQuickJobUi();
          setQuickView("jobs", { scroll: true });
          await refreshState();
        } catch (err) {
          quickJobStatus.textContent = "Failed: " + String(err instanceof Error ? err.message : err);
        } finally {
          quickJobSubmit.disabled = false;
        }
      });
    }

    function esc(s) {
      return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }

    function escAttr(s) {
      return esc(String(s)).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    renderClock();
    setInterval(renderClock, 1000);
    startTypewriter();
    updateQuickJobUi();
    setQuickView(quickView);

    loadSettings();
    refreshState();
    setInterval(refreshState, 1000);

    // ── Chat ──
    const tabDashboardBtn = $("tab-dashboard");
    const tabChatBtn = $("tab-chat");
    const tabUsageBtn = $("tab-usage");
    const tabLiveBtn = $("tab-live");
    const dashboardPanel = $("dashboard-panel");
    const chatPanel = $("chat-panel");
    const usagePanel = $("usage-panel");
    const chatMessages = $("chat-messages");
    const chatForm = $("chat-form");
    const chatInput = $("chat-input");
    const chatSend = $("chat-send");
    const chatAttachBtn = $("chat-attach");
    const chatFileInput = $("chat-file-input");
    const chatAttachmentsEl = $("chat-attachments");

    // Attachment state
    var pendingAttachments = []; // Array of { name, type, data } where data is base64

    function renderAttachmentChips() {
      if (!chatAttachmentsEl) return;
      if (pendingAttachments.length === 0) {
        chatAttachmentsEl.hidden = true;
        chatAttachmentsEl.innerHTML = "";
        return;
      }
      chatAttachmentsEl.hidden = false;
      chatAttachmentsEl.innerHTML = pendingAttachments.map(function(att, idx) {
        return (
          '<span class="attach-chip">' +
            '<span class="attach-chip-name" title="' + escAttr(att.name) + '">' + esc(att.name) + '</span>' +
            '<button class="attach-chip-remove" type="button" data-attach-index="' + idx + '" aria-label="Remove ' + escAttr(att.name) + '">×</button>' +
          '</span>'
        );
      }).join("");
    }

    function readFileAsBase64(file) {
      return new Promise(function(resolve, reject) {
        var reader = new FileReader();
        reader.onload = function(e) {
          var result = e.target.result;
          // Strip the data URL prefix: "data:<type>;base64,<data>"
          var base64 = typeof result === "string" ? result.split(",")[1] || "" : "";
          resolve(base64);
        };
        reader.onerror = function() { reject(new Error("Failed to read file")); };
        reader.readAsDataURL(file);
      });
    }

    if (chatAttachBtn && chatFileInput) {
      chatAttachBtn.addEventListener("click", function() {
        if (chatBusy) return;
        chatFileInput.click();
      });
    }

    if (chatFileInput) {
      chatFileInput.addEventListener("change", async function() {
        var files = chatFileInput.files;
        if (!files || !files.length) return;
        var warnEl = $("chat-attach-warn");
        if (warnEl) warnEl.remove();

        for (var i = 0; i < files.length; i++) {
          var file = files[i];
          if (pendingAttachments.length >= 5) {
            var warn = document.createElement("div");
            warn.id = "chat-attach-warn";
            warn.className = "attach-warn";
            warn.textContent = "Max 5 attachments allowed.";
            if (chatAttachmentsEl && chatAttachmentsEl.parentNode) {
              chatAttachmentsEl.parentNode.insertBefore(warn, chatAttachmentsEl.nextSibling);
            }
            break;
          }
          if (file.size > 10 * 1024 * 1024) {
            var warnSize = document.createElement("div");
            warnSize.id = "chat-attach-warn";
            warnSize.className = "attach-warn";
            warnSize.textContent = '"' + file.name + '" exceeds 10 MB limit.';
            if (chatAttachmentsEl && chatAttachmentsEl.parentNode) {
              chatAttachmentsEl.parentNode.insertBefore(warnSize, chatAttachmentsEl.nextSibling);
            }
            continue;
          }
          try {
            var base64 = await readFileAsBase64(file);
            pendingAttachments.push({ name: file.name, type: file.type || "application/octet-stream", data: base64 });
          } catch (_) {}
        }
        // Reset so same file can be re-selected if removed
        chatFileInput.value = "";
        renderAttachmentChips();
      });
    }

    // Remove chip on click (delegated)
    if (chatAttachmentsEl) {
      chatAttachmentsEl.addEventListener("click", function(event) {
        var target = event.target;
        if (!(target instanceof HTMLElement)) return;
        var btn = target.closest("[data-attach-index]");
        if (!btn || !(btn instanceof HTMLElement)) return;
        var idx = parseInt(btn.getAttribute("data-attach-index") || "-1", 10);
        if (idx >= 0 && idx < pendingAttachments.length) {
          pendingAttachments.splice(idx, 1);
          renderAttachmentChips();
        }
      });
    }

    var CHAT_STORAGE_KEY = "claudeclaw.chat.history";
    let chatBusy = false;
    let chatAbortController = null;
    let chatElapsedTimer = null;
    let chatStartedAt = 0;
    let chatHistory = (function() {
      try {
        var saved = localStorage.getItem(CHAT_STORAGE_KEY);
        return saved ? JSON.parse(saved) : [];
      } catch (_) { return []; }
    })();

    var activeTab = null;

    function setActiveTab(tab) {
      if (tab !== "dashboard" && tab !== "chat" && tab !== "usage") tab = "live";
      activeTab = tab;
      var tabs = [
        ["live", tabLiveBtn, $("live-panel")],
        ["chat", tabChatBtn, chatPanel],
        ["usage", tabUsageBtn, usagePanel],
        ["dashboard", tabDashboardBtn, dashboardPanel],
      ];
      tabs.forEach(function(t) {
        var on = t[0] === tab;
        if (t[1]) {
          t[1].classList.toggle("tab-btn-active", on);
          t[1].setAttribute("aria-selected", on ? "true" : "false");
        }
        if (t[2]) t[2].hidden = !on;
      });
      liveSetShown(tab === "live");
      tcSetShown(tab === "chat");
      if (tab === "usage") fetchUsage();
    }

    // The hash names the tab (and the view inside Live / Chat), so the phone's back button
    // and a reload both land where the reader was. No hash means Live, the landing view.
    function appTabFromHash() {
      var h = location.hash || "";
      if (h === "#dashboard") return "dashboard";
      if (h === "#usage") return "usage";
      if (h === "#chat" || h.indexOf("#chat/") === 0) return "chat";
      return "live";
    }

    function appRoute() {
      var tab = appTabFromHash();
      if (tab !== activeTab) setActiveTab(tab);
      else if (tab === "live") liveApplyRoute();
      else if (tab === "chat") tcApplyRoute();
    }

    function appGo(hash) {
      if (location.hash !== hash) location.hash = hash;
      else appRoute();
    }

    if (tabDashboardBtn) tabDashboardBtn.addEventListener("click", function() { appGo("#dashboard"); });
    if (tabChatBtn) tabChatBtn.addEventListener("click", function() { tcInAppNav = false; appGo("#chat"); });
    if (tabUsageBtn) tabUsageBtn.addEventListener("click", function() { appGo("#usage"); });

    renderChatHistory();

    function saveChatHistory() {
      try {
        var toSave = chatHistory.filter(function(m) { return !m.streaming && m.agentStatus !== "running"; });
        localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(toSave));
      } catch (_) {}
    }

    function fmtElapsed(ms) {
      var s = Math.floor(ms / 1000);
      if (s < 60) return s + "s";
      return Math.floor(s / 60) + "m " + (s % 60) + "s";
    }

    function setChatBusy(busy) {
      chatBusy = busy;
      var cancelBtn = $("chat-cancel");
      if (chatSend) chatSend.disabled = busy;
      if (cancelBtn) cancelBtn.hidden = !busy;
      if (chatAttachBtn) chatAttachBtn.disabled = busy;
      if (busy) {
        chatStartedAt = Date.now();
        chatElapsedTimer = setInterval(function() {
          var el = document.querySelector(".chat-msg-elapsed");
          if (el) el.textContent = fmtElapsed(Date.now() - chatStartedAt);
        }, 1000);
      } else {
        if (chatElapsedTimer) { clearInterval(chatElapsedTimer); chatElapsedTimer = null; }
        chatAbortController = null;
      }
    }

    function cancelChat() {
      if (chatAbortController) chatAbortController.abort();
    }

    function createChatEmptyState() {
      var empty = document.createElement("div");
      empty.className = "chat-empty";
      empty.textContent = "Send a message to start chatting with the daemon.";
      return empty;
    }

    function createChatMessageEl() {
      var msgEl = document.createElement("div");
      var roleEl = document.createElement("div");
      roleEl.className = "chat-msg-role";
      var textEl = document.createElement("div");
      textEl.className = "chat-msg-text";
      msgEl.appendChild(roleEl);
      msgEl.appendChild(textEl);
      return msgEl;
    }

    function syncChatMessageEl(msgEl, msg, elapsedMs) {
      // Agent bubbles: simple centered pill, no role/text structure
      if (msg.role === "agent") {
        var agentCls = "chat-msg chat-msg-agent" + (msg.agentStatus === "running" ? " chat-msg-agent-running" : " chat-msg-agent-done");
        if (msgEl.className !== agentCls) msgEl.className = agentCls;
        var agentPlainText = msg.text || "";
        var existingSpinner = msgEl.querySelector(".chat-agent-spinner");
        if (msgEl.dataset.agentText !== agentPlainText || msgEl.dataset.agentStatus !== msg.agentStatus) {
          msgEl.textContent = agentPlainText;
          msgEl.dataset.agentText = agentPlainText;
          msgEl.dataset.agentStatus = msg.agentStatus || "";
          if (msg.agentStatus === "running") {
            var spinner = document.createElement("span");
            spinner.className = "chat-agent-spinner";
            spinner.textContent = "…";
            msgEl.appendChild(spinner);
          }
        }
        return;
      }

      var roleEl = msgEl.querySelector(".chat-msg-role");
      var textEl = msgEl.querySelector(".chat-msg-text");
      if (!roleEl || !textEl) {
        msgEl.textContent = "";
        roleEl = document.createElement("div");
        roleEl.className = "chat-msg-role";
        textEl = document.createElement("div");
        textEl.className = "chat-msg-text";
        msgEl.appendChild(roleEl);
        msgEl.appendChild(textEl);
      }

      var cls = "chat-msg " + (msg.role === "user" ? "chat-msg-user" : "chat-msg-assistant");
      if (msg.streaming) cls += " chat-msg-streaming";
      msgEl.className = cls;
      roleEl.textContent = msg.role === "user" ? "You" : "Claude";
      textEl.textContent = msg.text || "";

      var metaEl = msgEl.querySelector(".chat-msg-elapsed, .chat-msg-background");
      if (msg.streaming && chatBusy) {
        if (!metaEl || !metaEl.classList.contains("chat-msg-elapsed")) {
          if (metaEl) metaEl.remove();
          metaEl = document.createElement("div");
          metaEl.className = "chat-msg-elapsed";
          msgEl.appendChild(metaEl);
        }
        metaEl.textContent = fmtElapsed(elapsedMs);
      } else if (msg.background) {
        if (!metaEl || !metaEl.classList.contains("chat-msg-background")) {
          if (metaEl) metaEl.remove();
          metaEl = document.createElement("div");
          metaEl.className = "chat-msg-background";
          msgEl.appendChild(metaEl);
        }
        metaEl.textContent = "⚙ working in background...";
      } else if (metaEl) {
        metaEl.remove();
      }
    }

    function renderChatHistory() {
      if (!chatMessages) return;
      if (!chatHistory.length) {
        if (
          chatMessages.children.length !== 1 ||
          !chatMessages.firstElementChild ||
          !chatMessages.firstElementChild.classList.contains("chat-empty")
        ) {
          chatMessages.textContent = "";
          chatMessages.appendChild(createChatEmptyState());
        }
        return;
      }

      if (chatMessages.firstElementChild && chatMessages.firstElementChild.classList.contains("chat-empty")) {
        chatMessages.textContent = "";
      }

      var elapsedMs = Date.now() - chatStartedAt;

      for (var i = 0; i < chatHistory.length; i++) {
        var msgEl = chatMessages.children[i];
        if (!msgEl || !msgEl.classList.contains("chat-msg")) {
          msgEl = createChatMessageEl();
          if (i >= chatMessages.children.length) {
            chatMessages.appendChild(msgEl);
          } else {
            chatMessages.insertBefore(msgEl, chatMessages.children[i]);
          }
        }
        syncChatMessageEl(msgEl, chatHistory[i], elapsedMs);
      }

      while (chatMessages.children.length > chatHistory.length) {
        chatMessages.removeChild(chatMessages.lastElementChild);
      }

      chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    function autoResizeChatInput() {
      if (!chatInput) return;
      chatInput.style.height = "auto";
      chatInput.style.height = Math.min(chatInput.scrollHeight, 160) + "px";
    }

    async function sendChat() {
      if (chatBusy || !chatInput) return;
      var message = (chatInput.value || "").trim();
      var attachmentsToSend = pendingAttachments.slice();
      if (!message && attachmentsToSend.length === 0) return;

      chatInput.value = "";
      autoResizeChatInput();

      // Clear pending attachments and hide chip area
      pendingAttachments = [];
      renderAttachmentChips();

      setChatBusy(true);

      var userText = message || ("(" + attachmentsToSend.length + " attachment" + (attachmentsToSend.length !== 1 ? "s" : "") + ")");
      chatHistory.push({ role: "user", text: userText });
      var assistantIdx = chatHistory.length;
      chatHistory.push({ role: "assistant", text: "", streaming: true });
      renderChatHistory();

      chatAbortController = new AbortController();

      try {
        var res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: message, attachments: attachmentsToSend }),
          signal: chatAbortController.signal,
        });

        if (!res.body) throw new Error("No response body");

        var reader = res.body.getReader();
        var dec = new TextDecoder();
        var buf = "";

        while (true) {
          var read = await reader.read();
          if (read.done) break;
          buf += dec.decode(read.value, { stream: true });
          var lines = buf.split("\n");
          buf = lines.pop() || "";
          for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (!line.startsWith("data: ")) continue;
            try {
              var ev = JSON.parse(line.slice(6));
              if (ev.type === "chunk") {
                chatHistory[assistantIdx].text += ev.text;
                renderChatHistory();
              } else if (ev.type === "unblock") {
                // Claude has acknowledged — unblock the input so user can send more messages
                // while the background task continues running
                setChatBusy(false);
                chatHistory[assistantIdx].background = true;
                renderChatHistory();
              } else if (ev.type === "agent_spawn") {
                chatHistory.push({ role: "agent", agentId: ev.id, text: "🤖 Sub-agent started: " + ev.description, agentStatus: "running" });
                renderChatHistory();
              } else if (ev.type === "agent_done") {
                var agentBubble = null;
                for (var k = chatHistory.length - 1; k >= 0; k--) {
                  if (chatHistory[k].role === "agent" && chatHistory[k].agentId === ev.id) {
                    agentBubble = chatHistory[k];
                    break;
                  }
                }
                if (agentBubble) {
                  agentBubble.agentStatus = "done";
                  agentBubble.text = "✅ Sub-agent done: " + ev.description;
                } else {
                  chatHistory.push({ role: "agent", agentId: ev.id, text: "✅ Sub-agent done: " + ev.description, agentStatus: "done" });
                }
                renderChatHistory();
                saveChatHistory();
              } else if (ev.type === "done") {
                chatHistory[assistantIdx].streaming = false;
                chatHistory[assistantIdx].background = false;
                renderChatHistory();
                saveChatHistory();
              } else if (ev.type === "error") {
                chatHistory[assistantIdx].text = chatHistory[assistantIdx].text
                  ? chatHistory[assistantIdx].text + "\n\n[Error: " + ev.message + "]"
                  : "[Error: " + ev.message + "]";
                chatHistory[assistantIdx].streaming = false;
                chatHistory[assistantIdx].background = false;
                renderChatHistory();
                saveChatHistory();
              }
            } catch (_) {}
          }
        }
        chatHistory[assistantIdx].streaming = false;
        renderChatHistory();
        saveChatHistory();
      } catch (err) {
        var cancelled = err && err.name === "AbortError";
        chatHistory[assistantIdx].text = cancelled
          ? (chatHistory[assistantIdx].text || "[Cancelled]")
          : "[Failed: " + String(err) + "]";
        chatHistory[assistantIdx].streaming = false;
        renderChatHistory();
        saveChatHistory();
      } finally {
        setChatBusy(false);
        if (chatInput) chatInput.focus();
      }
    }

    if (chatForm) {
      chatForm.addEventListener("submit", function(e) {
        e.preventDefault();
        sendChat();
      });
    }

    if (chatInput) {
      chatInput.addEventListener("input", autoResizeChatInput);
      chatInput.addEventListener("keydown", function(e) {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          sendChat();
        }
      });
    }

    var chatCancelBtn = $("chat-cancel");
    if (chatCancelBtn) {
      chatCancelBtn.addEventListener("click", cancelChat);
    }

    // Update elapsed timer in-place every second (no full re-render = no blink).
    setInterval(function() {
      if (chatBusy && chatMessages) {
        var elapsedEl = chatMessages.querySelector(".chat-msg-elapsed");
        if (elapsedEl) elapsedEl.textContent = fmtElapsed(Date.now() - chatStartedAt);
      }
    }, 1000);

    // --- Usage monitoring ---
    var usageWrap = $("usage-table-wrap");

    function fmtTokens(n) {
      if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
      if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
      return String(n);
    }

    function fmtCost(usd) {
      if (usd <= 0) return "$0.00";
      if (usd < 0.01) return "<$0.01";
      return "$" + usd.toFixed(2);
    }

    function fmtRelative(iso) {
      if (!iso) return "—";
      var delta = Date.now() - new Date(iso).getTime();
      var s = Math.floor(delta / 1000);
      if (s < 60) return s + "s ago";
      var m = Math.floor(s / 60);
      if (m < 60) return m + "m ago";
      var h = Math.floor(m / 60);
      if (h < 24) return h + "h ago";
      return Math.floor(h / 24) + "d ago";
    }

    function renderUsageTable(sessions) {
      if (!usageWrap) return;
      if (!sessions || sessions.length === 0) {
        usageWrap.innerHTML = '<div class="usage-loading">No active sessions found.</div>';
        return;
      }
      var maxCost = sessions.reduce(function(m, s) { return Math.max(m, s.estimatedCostUsd); }, 0);
      var rows = sessions.map(function(s) {
        var barPct = maxCost > 0 ? Math.round((s.estimatedCostUsd / maxCost) * 100) : 0;
        var channelIcon = s.channel === "discord" ? "🎮" : s.channel === "web" ? "🌐" : "❓";
        return "<tr>" +
          "<td class='usage-td usage-td-label'>" + channelIcon + " " + esc(s.label) + "</td>" +
          "<td class='usage-td usage-td-num'>" + fmtTokens(s.inputTokens) + "</td>" +
          "<td class='usage-td usage-td-num'>" + fmtTokens(s.outputTokens) + "</td>" +
          "<td class='usage-td usage-td-num'>" + fmtTokens(s.cacheReadTokens) + "</td>" +
          "<td class='usage-td usage-td-num'>" + s.cacheHitPct + "%</td>" +
          "<td class='usage-td usage-td-cost'>" +
            "<div class='usage-cost-wrap'>" +
              "<div class='usage-cost-bar' style='width:" + barPct + "%'></div>" +
              "<span class='usage-cost-label'>~" + fmtCost(s.estimatedCostUsd) + "</span>" +
            "</div>" +
          "</td>" +
          "<td class='usage-td usage-td-num usage-td-turns'>" + s.turnCount + "</td>" +
          "<td class='usage-td usage-td-age'>" + fmtRelative(s.lastUsedAt) + "</td>" +
          "</tr>";
      }).join("");
      usageWrap.innerHTML =
        "<table class='usage-table'>" +
        "<thead><tr>" +
        "<th class='usage-th'>Session</th>" +
        "<th class='usage-th usage-th-num'>Input</th>" +
        "<th class='usage-th usage-th-num'>Output</th>" +
        "<th class='usage-th usage-th-num'>Cache Read</th>" +
        "<th class='usage-th usage-th-num'>Cache Hit</th>" +
        "<th class='usage-th'>Est. Cost</th>" +
        "<th class='usage-th usage-th-num'>Turns</th>" +
        "<th class='usage-th'>Last Active</th>" +
        "</tr></thead>" +
        "<tbody>" + rows + "</tbody>" +
        "</table>";
    }

    function fetchUsage() {
      fetch("/api/usage")
        .then(function(r) { return r.json(); })
        .then(function(data) { renderUsageTable(Array.isArray(data) ? data : []); })
        .catch(function() {
          if (usageWrap) usageWrap.innerHTML = '<div class="usage-loading">Failed to load usage data.</div>';
        });
    }

    fetchUsage();
    setInterval(fetchUsage, 60_000);

    // ── Chats (topic list + read-only topic history) ──
    // Everything the server returns here comes out of transcripts, i.e. it is untrusted:
    // it reaches the DOM only through createElement + textContent (liveEl), never through
    // HTML strings, and only ever lands in a URL after encodeURIComponent, behind "#".
    var TC_LIST_MS = 10000;
    var TC_POLL_MS = 7000;
    var TC_PAGE = 30;
    // Empty pages in a row that "load older" follows on its own before it hands control back.
    var TC_AUTO_PAGES = 6;
    var TC_FENCE = String.fromCharCode(96, 96, 96);

    var tcListView = $("chat-list-view");
    var tcListEl = $("chat-list");
    var tcListError = $("chat-list-error");
    var tcTopicView = $("chat-topic-view");
    var tcWebView = $("chat-web-view");
    var tcTitleEl = $("chat-topic-title");
    var tcSubtitleEl = $("chat-topic-subtitle");
    var tcRunEl = $("chat-topic-run");
    var tcJobsEl = $("chat-topic-jobs");
    var tcJobsSum = $("chat-topic-jobs-sum");
    var tcJobsList = $("chat-topic-jobs-list");
    var tcOlderEl = $("chat-topic-older");
    var tcMsgsEl = $("chat-topic-messages");
    var tcStatusEl = $("chat-topic-status");
    var tcNewBtn = $("chat-topic-new");

    var tcShown = false;
    var tcCurrent = null;
    var tcInAppNav = false;
    var tcList = { data: null, skew: 0, sig: null, busy: false, timer: null, fails: 0, nodes: new Map(), times: [], showOlder: false, scrollY: 0 };
    var tcView = null;

    function tcNow() {
      return Date.now() + tcList.skew;
    }

    function tcHref(key) {
      return key === "web" ? "#chat/web" : "#chat/" + encodeURIComponent(key);
    }

    function tcParseHash() {
      var h = location.hash || "";
      if (h.indexOf("#chat/") !== 0) return { view: "list", key: null };
      var rest = h.slice(6);
      if (rest === "web") return { view: "web", key: null };
      if (rest === "web/history") return { view: "topic", key: "web" };
      var key = null;
      try { key = decodeURIComponent(rest); } catch (_) { key = null; }
      if (!key) return { view: "list", key: null };
      return { view: "topic", key: key };
    }

    // Called by setActiveTab for every tab change.
    function tcSetShown(on) {
      tcShown = !!on;
      document.body.classList.toggle("chat-active", tcShown);
      if (tcShown) {
        tcApplyRoute();
        return;
      }
      tcPauseView();
      tcCurrent = null;
      clearTimeout(tcList.timer);
      tcList.timer = null;
      document.body.classList.remove("chat-detail");
    }

    function tcApplyRoute() {
      if (!tcShown) return;
      var r = tcParseHash();
      var prev = tcCurrent;
      if (prev === "list" && r.view !== "list") tcList.scrollY = window.scrollY;
      tcCurrent = r.view;
      if (tcListView) tcListView.hidden = r.view !== "list";
      if (tcTopicView) tcTopicView.hidden = r.view !== "topic";
      if (tcWebView) tcWebView.hidden = r.view !== "web";
      document.body.classList.toggle("chat-detail", r.view !== "list");
      if (r.view === "topic") {
        clearTimeout(tcList.timer);
        tcList.timer = null;
        // hashchange and popstate both report one navigation: the second call is a no-op.
        if (tcView && tcView.key === r.key && prev === "topic") return;
        if (tcView && tcView.key === r.key && tcView.loaded && !tcView.gone) tcResumeView();
        else tcOpenView(r.key);
        return;
      }
      tcCloseView();
      if (r.view === "web") {
        clearTimeout(tcList.timer);
        tcList.timer = null;
        if (prev === "web") return;
        window.scrollTo(0, 0);
        renderChatHistory();
        // A phone would pop its keyboard over the history; only a mouse user gets the focus.
        if (chatInput && window.matchMedia && window.matchMedia("(pointer: fine)").matches) chatInput.focus();
        return;
      }
      if (prev && prev !== "list") window.scrollTo(0, tcList.scrollY || 0);
      if (!tcList.busy) tcScheduleList(0);
    }

    // ── Chats: list ──

    function tcScheduleList(delay) {
      clearTimeout(tcList.timer);
      tcList.timer = null;
      if (!tcShown || tcCurrent !== "list" || !liveVisible()) return;
      tcList.timer = setTimeout(tcFetchList, delay);
    }

    function tcFetchList() {
      tcList.timer = null;
      if (!tcShown || tcCurrent !== "list" || !liveVisible() || tcList.busy) return;
      tcList.busy = true;
      fetch("/api/topics")
        .then(function(res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function(data) {
          if (!data || data.ok !== true) throw new Error(data && data.error ? String(data.error) : "unexpected response");
          tcList.fails = 0;
          var now = liveNum(data.now);
          tcList.skew = now === null ? 0 : now - Date.now();
          tcList.data = data;
          tcSetListError("");
          tcRenderList();
        })
        .catch(function(err) {
          tcList.fails += 1;
          tcSetListError("Could not refresh (" + liveErrText(err) + "). Retrying…");
          if (!tcList.data && tcListEl) {
            tcListEl.textContent = "";
            tcList.nodes = new Map();
            tcList.sig = null;
            tcListEl.appendChild(liveEl("div", "live-empty", "Not loaded yet"));
          }
        })
        .then(function() {
          tcList.busy = false;
          tcScheduleList(tcList.fails ? Math.min(TC_LIST_MS * Math.pow(2, tcList.fails), 60000) : TC_LIST_MS);
        });
    }

    function tcSetListError(msg) {
      if (!tcListError) return;
      tcListError.textContent = msg;
      tcListError.hidden = !msg;
    }

    function tcTopics() {
      var data = tcList.data;
      var list = data && Array.isArray(data.topics) ? data.topics : [];
      return list.filter(function(t) { return t && typeof t === "object" && typeof t.key === "string" && t.key; });
    }

    function tcFindTopic(key) {
      var list = tcTopics();
      for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
      return null;
    }

    function tcRowModel(t) {
      var pv = t.preview && typeof t.preview === "object" ? t.preview : null;
      var runs = liveArr(t.runs).length;
      var jobs = t.longjobs && typeof t.longjobs === "object" ? liveArr(t.longjobs.running).length : 0;
      var badge = runs ? "running" : jobs ? "longjob" : t.busy === true ? "running" : "";
      return {
        key: t.key,
        title: liveStr(t.title) || t.key,
        subtitle: liveStr(t.subtitle),
        at: liveNum(t.lastActiveAt) || 0,
        role: pv ? liveStr(pv.role) : "",
        text: pv ? liveStr(pv.text).slice(0, 240) : "",
        badge: badge,
        synthetic: t.synthetic === true,
      };
    }

    function tcListPlan() {
      var telegram = [];
      var other = [];
      var orphans = [];
      var web = null;
      tcTopics().forEach(function(t) {
        var kind = liveStr(t.kind);
        if (t.key === "web") web = t;
        else if (kind.indexOf("telegram-") === 0) telegram.push(t);
        else if (t.key.indexOf("session:") === 0) orphans.push(t);
        else other.push(t);
      });
      var real = telegram.length + other.length + orphans.length + (web ? 1 : 0);
      // The interactive web chat stays reachable even before a global session exists.
      if (!web) web = { key: "web", kind: "web", title: "Web chat", subtitle: "Global session", synthetic: true };
      var plan = [];
      if (telegram.length) {
        plan.push({ id: "title:telegram", type: "title", text: "Telegram" });
        telegram.forEach(function(t) { plan.push({ id: "row:" + t.key, type: "row", model: tcRowModel(t) }); });
      }
      plan.push({ id: "title:other", type: "title", text: telegram.length ? "Other sessions" : "Sessions" });
      plan.push({ id: "row:web", type: "row", model: tcRowModel(web) });
      other.forEach(function(t) { plan.push({ id: "row:" + t.key, type: "row", model: tcRowModel(t) }); });
      if (orphans.length) {
        plan.push({ id: "toggle", type: "toggle", count: orphans.length, open: tcList.showOlder });
        if (tcList.showOlder) orphans.forEach(function(t) { plan.push({ id: "row:" + t.key, type: "row", model: tcRowModel(t) }); });
      }
      if (!real) plan.push({ id: "empty", type: "empty", text: "No conversations yet. They show up here once the bot has talked to someone." });
      return plan;
    }

    function tcFmtAgo(at) {
      if (!at) return "";
      var s = Math.floor((tcNow() - at) / 1000);
      if (s < 60) return "now";
      var m = Math.floor(s / 60);
      if (m < 60) return m + "m";
      var h = Math.floor(m / 60);
      if (h < 24) return h + "h";
      var d = Math.floor(h / 24);
      if (d < 7) return d + "d";
      var date = new Date(at);
      var opts = { month: "short", day: "numeric" };
      if (date.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
      return date.toLocaleDateString([], opts);
    }

    function tcRoleTag(role) {
      if (role === "user") return "You:";
      if (role === "bot") return "Bot:";
      if (role === "injected") return "⚙ wake:";
      return "";
    }

    function tcRow(model) {
      var a = liveEl("a", "tc-row");
      a.href = tcHref(model.key);
      var top = liveEl("div", "tc-row-top");
      top.appendChild(liveEl("span", "tc-row-title", model.title));
      var time = liveEl("span", "tc-row-time", tcFmtAgo(model.at));
      top.appendChild(time);
      a.appendChild(top);
      var pv = liveEl("div", "tc-row-preview");
      if (model.text) {
        var tag = tcRoleTag(model.role);
        if (tag) pv.appendChild(liveEl("span", "tc-row-who tc-row-who-" + (model.role === "user" || model.role === "bot" || model.role === "injected" ? model.role : "system"), tag + " "));
        pv.appendChild(document.createTextNode(model.text.replace(/\s+/g, " ")));
      } else {
        pv.classList.add("tc-row-preview-none");
        pv.textContent = model.synthetic ? "Send a message to the daemon" : "No messages yet";
      }
      a.appendChild(pv);
      var meta = liveEl("div", "tc-row-meta");
      meta.appendChild(liveEl("span", "tc-row-sub", model.subtitle));
      if (model.badge) {
        var badge = liveEl("span", "tc-busy");
        badge.appendChild(liveEl("span", "tc-dot"));
        badge.appendChild(document.createTextNode(model.badge));
        meta.appendChild(badge);
      }
      a.appendChild(meta);
      return { el: a, time: time, at: model.at };
    }

    function tcPlanNode(item) {
      if (item.type === "row") return tcRow(item.model);
      if (item.type === "title") return { el: liveEl("h2", "live-section-title tc-group-title", item.text) };
      if (item.type === "empty") return { el: liveEl("div", "live-empty", item.text) };
      var btn = liveEl("button", "tc-toggle", item.open ? "Hide older sessions" : "Show " + item.count + " older session" + (item.count === 1 ? "" : "s"));
      btn.type = "button";
      btn.setAttribute("aria-expanded", item.open ? "true" : "false");
      btn.addEventListener("click", function() {
        tcList.showOlder = !tcList.showOlder;
        tcRenderList();
      });
      return { el: btn };
    }

    // Keyed update: a row whose data did not change keeps its element (and its focus), and the
    // container is only touched where the order or content differs, so a refresh never flickers.
    function tcRenderList() {
      if (!tcListEl) return;
      var plan = tcListPlan();
      var sig = JSON.stringify(plan);
      if (sig !== tcList.sig) {
        tcList.sig = sig;
        var next = new Map();
        var times = [];
        var ordered = [];
        plan.forEach(function(item) {
          var itemSig = JSON.stringify(item);
          var node = tcList.nodes.get(item.id);
          if (!node || node.sig !== itemSig) {
            node = tcPlanNode(item);
            node.sig = itemSig;
          }
          next.set(item.id, node);
          ordered.push(node.el);
          if (node.time) times.push(node);
        });
        var ref = tcListEl.firstChild;
        ordered.forEach(function(el) {
          if (el === ref) ref = ref.nextSibling;
          else tcListEl.insertBefore(el, ref);
        });
        while (ref) {
          var gone = ref;
          ref = ref.nextSibling;
          tcListEl.removeChild(gone);
        }
        tcList.nodes = next;
        tcList.times = times;
      }
      tcList.times.forEach(function(node) {
        var text = tcFmtAgo(node.at);
        if (node.time.textContent !== text) node.time.textContent = text;
      });
    }

    // ── Chats: one topic (read-only) ──

    function tcOpenView(key) {
      tcCloseView();
      var v = {
        key: key, session: null, older: null, seen: new Set(), count: 0,
        loaded: false, gone: "", error: "", busy: false, timer: null, fails: 0,
        olderBusy: false, olderError: "", auto: 0, stalled: false,
        firstDay: null, firstSep: null, lastDay: null,
        runSig: null, jobsSig: null, runTick: null, jobTicks: [], ticks: [], scrollY: 0,
      };
      tcView = v;
      if (tcMsgsEl) tcMsgsEl.textContent = "";
      if (tcJobsEl) { tcJobsEl.hidden = true; tcJobsEl.open = false; }
      if (tcRunEl) tcRunEl.hidden = true;
      var known = tcFindTopic(key);
      if (tcTitleEl) tcTitleEl.textContent = known ? liveStr(known.title) || "Chat" : "Chat";
      if (tcSubtitleEl) tcSubtitleEl.textContent = known ? liveStr(known.subtitle) : "";
      tcShowNewBtn(false);
      tcRenderOlder(v);
      tcRenderStatus(v);
      tcPoll(v);
    }

    function tcCloseView() {
      var v = tcView;
      if (!v) return;
      clearTimeout(v.timer);
      v.timer = null;
      tcView = null;
      tcShowNewBtn(false);
    }

    function tcPauseView() {
      var v = tcView;
      if (!v) return;
      clearTimeout(v.timer);
      v.timer = null;
      v.scrollY = window.scrollY;
      tcShowNewBtn(false);
    }

    // Coming back to the topic that is still loaded (browser back from a Live detail):
    // keep what was read and where the reader was, then catch up.
    function tcResumeView() {
      var v = tcView;
      if (!v) return;
      window.scrollTo(0, v.scrollY || 0);
      if (!v.busy) tcSchedulePoll(v, 0);
    }

    function tcSchedulePoll(v, delay) {
      clearTimeout(v.timer);
      v.timer = null;
      if (v !== tcView || v.gone || !tcShown || !liveVisible()) return;
      v.timer = setTimeout(function() { v.timer = null; tcPoll(v); }, delay);
    }

    function tcPageUrl(v, before) {
      var url = "/api/topics/messages?key=" + encodeURIComponent(v.key) + "&limit=" + TC_PAGE;
      if (before && v.session) url += "&before=" + encodeURIComponent(before) + "&session=" + encodeURIComponent(v.session);
      return url;
    }

    // Resolves to the response body, or to null after marking the view as gone (404 / 400).
    function tcFetchPage(v, before) {
      var status = 0;
      return fetch(tcPageUrl(v, before))
        .then(function(res) {
          status = res.status;
          return res.json().catch(function() { return null; });
        })
        .then(function(body) {
          if (v !== tcView) return null;
          if (status === 404 || status === 400) {
            v.gone = status === 404 ? "This chat no longer exists." : "This link does not point to a chat.";
            return null;
          }
          if (status !== 200 || !body || body.ok !== true) {
            throw new Error(body && typeof body.error === "string" ? body.error + " (HTTP " + status + ")" : "HTTP " + status);
          }
          return body;
        });
    }

    function tcPoll(v) {
      if (v !== tcView || v.busy || v.gone || !tcShown || !liveVisible()) return;
      v.busy = true;
      tcFetchPage(v, null)
        .then(function(body) {
          v.busy = false;
          if (v !== tcView) return;
          if (!body) {
            tcRenderOlder(v);
            tcRenderStatus(v);
            return;
          }
          tcHandleNewest(v, body);
        })
        .catch(function(err) {
          v.busy = false;
          if (v !== tcView) return;
          v.fails += 1;
          var delay = Math.min(TC_POLL_MS * Math.pow(2, v.fails), 60000);
          v.error = (v.loaded ? "Could not refresh: " : "Could not load this chat: ") + liveErrText(err) + ". Retrying in " + Math.round(delay / 1000) + "s…";
          tcRenderStatus(v);
          tcSchedulePoll(v, delay);
        });
    }

    function tcMsgs(body) {
      var list = Array.isArray(body.messages) ? body.messages : [];
      return list.filter(function(m) { return m && typeof m === "object" && typeof m.id === "string" && m.id; });
    }

    function tcResetMessages(v, body) {
      v.seen = new Set();
      v.count = 0;
      v.firstDay = null;
      v.firstSep = null;
      v.lastDay = null;
      v.auto = 0;
      v.stalled = false;
      v.olderError = "";
      v.session = typeof body.session === "string" ? body.session : null;
      v.older = typeof body.older === "string" && body.older ? body.older : null;
      if (tcMsgsEl) tcMsgsEl.textContent = "";
    }

    function tcHandleNewest(v, body) {
      var first = !v.loaded;
      var pin = first || liveNearBottom();
      v.loaded = true;
      v.fails = 0;
      v.error = "";
      tcApplyMeta(v, body);
      var msgs = tcMsgs(body);
      var session = typeof body.session === "string" ? body.session : null;
      var replace = first || session !== v.session;
      // None of the newest page is on screen: too much happened since the last poll to
      // stitch it on, so start again from the newest page.
      if (!replace && v.count && msgs.length && !msgs.some(function(m) { return v.seen.has(m.id); })) replace = true;
      if (replace) {
        tcResetMessages(v, body);
        pin = true;
      }
      var added = tcAppend(v, msgs);
      tcRenderOlder(v);
      tcRenderStatus(v);
      if (pin) tcScrollBottom();
      else if (added) tcShowNewBtn(true);
      if (replace && !v.count && v.older) tcLoadOlder(v, true);
      tcSchedulePoll(v, TC_POLL_MS);
    }

    function tcLoadOlder(v, auto) {
      if (v !== tcView || v.olderBusy || !v.older || v.gone) return;
      if (!auto) v.auto = 0;
      v.olderBusy = true;
      v.olderError = "";
      v.stalled = false;
      tcRenderOlder(v);
      tcRenderStatus(v);
      tcFetchPage(v, v.older)
        .then(function(body) {
          v.olderBusy = false;
          if (v !== tcView) return;
          if (!body) {
            tcRenderOlder(v);
            tcRenderStatus(v);
            return;
          }
          var msgs = tcMsgs(body);
          var session = typeof body.session === "string" ? body.session : null;
          if (body.reset === true || session !== v.session) {
            // The topic was reset since this history was loaded: what came back is the
            // newest page of the new session.
            tcApplyMeta(v, body);
            tcResetMessages(v, body);
            tcAppend(v, msgs);
            tcRenderOlder(v);
            tcRenderStatus(v);
            tcScrollBottom();
            if (!v.count && v.older) tcLoadOlder(v, true);
            return;
          }
          var doc = document.documentElement;
          var heightBefore = doc.scrollHeight;
          var yBefore = window.scrollY;
          var added = tcPrepend(v, msgs);
          v.older = typeof body.older === "string" && body.older ? body.older : null;
          var again = false;
          if (!added && v.older) {
            // An empty page with more behind it (the server stopped at its scan budget).
            v.auto += 1;
            if (v.auto < TC_AUTO_PAGES) again = true;
            else v.stalled = true;
          } else {
            v.auto = 0;
          }
          if (again) {
            tcLoadOlder(v, true);
            return;
          }
          tcRenderOlder(v);
          tcRenderStatus(v);
          if (added && v.count === added) tcScrollBottom();
          else if (added) window.scrollTo(0, yBefore + (doc.scrollHeight - heightBefore));
        })
        .catch(function(err) {
          v.olderBusy = false;
          if (v !== tcView) return;
          v.olderError = "Could not load older messages (" + liveErrText(err) + ").";
          tcRenderOlder(v);
          tcRenderStatus(v);
        });
    }

    function tcRenderOlder(v) {
      if (!tcOlderEl) return;
      tcOlderEl.textContent = "";
      if (!v.loaded || v.gone) { tcOlderEl.hidden = true; return; }
      if (v.olderBusy) {
        tcOlderEl.hidden = false;
        tcOlderEl.appendChild(liveEl("div", "tc-older-note", v.auto ? "Still looking further back…" : "Loading older messages…"));
        return;
      }
      if (!v.older) {
        tcOlderEl.hidden = !v.count;
        if (v.count) tcOlderEl.appendChild(liveEl("div", "tc-older-start", "Start of history"));
        return;
      }
      tcOlderEl.hidden = false;
      if (v.olderError) tcOlderEl.appendChild(liveEl("div", "tc-older-note tc-older-error", v.olderError));
      else if (v.stalled) tcOlderEl.appendChild(liveEl("div", "tc-older-note", "Nothing to show in this stretch of the history."));
      var btn = liveEl("button", "tc-older-btn", v.olderError ? "Try again" : v.stalled ? "Keep looking further back" : "Load older messages");
      btn.type = "button";
      btn.addEventListener("click", function() { tcLoadOlder(v, false); });
      tcOlderEl.appendChild(btn);
    }

    function tcRenderStatus(v) {
      if (!tcStatusEl) return;
      tcStatusEl.textContent = "";
      var cls = "live-status";
      if (v.gone) {
        cls += " tc-status-gone";
        tcStatusEl.appendChild(liveEl("div", "", v.gone));
        var back = liveEl("a", "tc-status-link", "Back to all chats");
        back.href = "#chat";
        tcStatusEl.appendChild(back);
      } else if (v.error) {
        cls += " live-status-error";
        tcStatusEl.textContent = v.error;
      } else if (!v.loaded) {
        tcStatusEl.textContent = "Loading…";
      } else if (!v.count && !v.older) {
        cls += " live-status-wait";
        tcStatusEl.textContent = "No messages yet";
      } else if (!v.count && v.olderBusy) {
        tcStatusEl.textContent = "Loading…";
      }
      if (tcStatusEl.className !== cls) tcStatusEl.className = cls;
      tcStatusEl.hidden = !(v.gone || v.error || !v.loaded || !v.count);
    }

    // ── Chats: header (run banner, longjobs) ──

    function tcApplyMeta(v, body) {
      var title = liveStr(body.title) || "Chat";
      var subtitle = liveStr(body.subtitle);
      if (tcTitleEl && tcTitleEl.textContent !== title) tcTitleEl.textContent = title;
      if (tcSubtitleEl && tcSubtitleEl.textContent !== subtitle) tcSubtitleEl.textContent = subtitle;
      v.ticks = [];

      var runs = liveArr(body.runs);
      var runSig = JSON.stringify(runs.map(function(r) { return [r.ref, liveNum(r.startedAt)]; }));
      if (tcRunEl) {
        if (runSig !== v.runSig) {
          v.runSig = runSig;
          tcRunEl.textContent = "";
          tcRunEl.hidden = runs.length === 0;
          v.runTick = null;
          if (runs.length) {
            tcRunEl.href = "#live/" + encodeURIComponent(runs[0].ref);
            tcRunEl.appendChild(liveEl("span", "tc-dot"));
            tcRunEl.appendChild(liveEl("span", "tc-run-text", runs.length > 1 ? runs.length + " runs in progress" : "Run in progress"));
            var started = liveNum(runs[0].startedAt);
            if (started !== null) {
              var runElapsed = liveEl("span", "live-elapsed", liveFmtDur(tcNow() - started));
              tcRunEl.appendChild(runElapsed);
              v.runTick = { group: "run", el: runElapsed, startedAt: started };
            }
            tcRunEl.appendChild(liveEl("span", "tc-run-open", "Open in Live →"));
          }
        }
        if (v.runTick) v.ticks.push(v.runTick);
      }

      var lj = body.longjobs && typeof body.longjobs === "object" ? body.longjobs : {};
      var running = liveArr(lj.running);
      var finished = liveArr(lj.finished);
      var jobsSig = JSON.stringify([running, finished].map(function(list) {
        return list.map(function(j) { return [j.ref, liveStr(j.name), liveStr(j.state), liveNum(j.startedAt), liveNum(j.finishedAt), liveNum(j.exitCode), liveStr(j.model)]; });
      }));
      if (tcJobsEl && tcJobsSum && tcJobsList) {
        if (jobsSig !== v.jobsSig) {
          v.jobsSig = jobsSig;
          v.jobTicks = [];
          tcJobsEl.hidden = running.length + finished.length === 0;
          tcJobsSum.textContent = "";
          if (running.length) tcJobsSum.appendChild(liveEl("span", "tc-dot"));
          var parts = [];
          if (running.length) parts.push(running.length + " running");
          if (finished.length) parts.push(finished.length + " finished");
          tcJobsSum.appendChild(liveEl("span", "tc-jobs-label", "Longjobs"));
          tcJobsSum.appendChild(liveEl("span", "tc-jobs-count", parts.join(" · ")));
          tcJobsList.textContent = "";
          running.forEach(function(j) { tcJobsList.appendChild(tcJobEntry(v, j, false)); });
          finished.forEach(function(j) { tcJobsList.appendChild(tcJobEntry(v, j, true)); });
        }
        v.jobTicks.forEach(function(t) { v.ticks.push(t); });
      }
    }

    // Same card as a Live list entry, and it opens the same Live detail.
    function tcJobEntry(v, job, finished) {
      var a = liveEl("a", "live-entry tc-job");
      a.href = "#live/" + encodeURIComponent(job.ref);
      var top = liveEl("div", "live-entry-top");
      top.appendChild(liveEl("span", "live-entry-title", liveStr(job.name) || "longjob"));
      if (finished) top.appendChild(liveExitChip({ exitCode: liveNum(job.exitCode), state: liveStr(job.state) }));
      else top.appendChild(liveEl("span", "live-badge", "running"));
      a.appendChild(top);
      var meta = liveEl("div", "live-entry-meta");
      var startedAt = liveNum(job.startedAt);
      var finishedAt = liveNum(job.finishedAt);
      if (finished) {
        if (startedAt !== null && finishedAt !== null) meta.appendChild(liveEl("span", "", "ran " + liveFmtDur(finishedAt - startedAt)));
        if (finishedAt !== null) meta.appendChild(liveEl("span", "", "finished " + liveFmtClock(finishedAt, false)));
      } else if (startedAt !== null) {
        meta.appendChild(liveEl("span", "", "started " + liveFmtClock(startedAt, false)));
        var elapsed = liveEl("span", "live-elapsed", liveFmtDur(tcNow() - startedAt));
        meta.appendChild(elapsed);
        v.jobTicks.push({ group: "job", el: elapsed, startedAt: startedAt });
      }
      a.appendChild(meta);
      return a;
    }

    function tcTick() {
      var v = tcView;
      if (!v || !tcShown || !liveVisible()) return;
      var now = tcNow();
      v.ticks.forEach(function(t) {
        var text = liveFmtDur(now - t.startedAt);
        if (t.el.textContent !== text) t.el.textContent = text;
      });
    }

    // ── Chats: messages ──

    function tcDayKey(ts) {
      var n = liveNum(ts);
      if (n === null || n <= 0) return null;
      var d = new Date(n);
      if (isNaN(d.getTime())) return null;
      return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
    }

    function tcDaySep(ts) {
      var d = new Date(ts);
      var today = new Date();
      var yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
      var text;
      if (d.toDateString() === today.toDateString()) text = "Today";
      else if (d.toDateString() === yesterday.toDateString()) text = "Yesterday";
      else {
        var opts = { weekday: "short", month: "short", day: "numeric" };
        if (d.getFullYear() !== today.getFullYear()) opts.year = "numeric";
        text = d.toLocaleDateString([], opts);
      }
      var sep = liveEl("div", "tc-day");
      sep.appendChild(liveEl("span", "tc-day-text", text));
      return sep;
    }

    function tcAppend(v, msgs) {
      if (!tcMsgsEl) return 0;
      var frag = document.createDocumentFragment();
      var added = 0;
      msgs.forEach(function(m) {
        if (v.seen.has(m.id)) return;
        v.seen.add(m.id);
        var day = tcDayKey(m.ts);
        if (day && day !== v.lastDay) {
          var sep = tcDaySep(m.ts);
          frag.appendChild(sep);
          v.lastDay = day;
          if (!v.firstDay) { v.firstDay = day; v.firstSep = sep; }
        }
        frag.appendChild(tcRenderMsg(m));
        added += 1;
      });
      if (added) {
        v.count += added;
        tcMsgsEl.appendChild(frag);
      }
      return added;
    }

    function tcPrepend(v, msgs) {
      if (!tcMsgsEl) return 0;
      var frag = document.createDocumentFragment();
      var added = 0;
      var pageFirstDay = null;
      var pageFirstSep = null;
      var pageLastDay = null;
      msgs.forEach(function(m) {
        if (v.seen.has(m.id)) return;
        v.seen.add(m.id);
        var day = tcDayKey(m.ts);
        if (day && day !== pageLastDay) {
          var sep = tcDaySep(m.ts);
          frag.appendChild(sep);
          pageLastDay = day;
          if (!pageFirstDay) { pageFirstDay = day; pageFirstSep = sep; }
        }
        frag.appendChild(tcRenderMsg(m));
        added += 1;
      });
      if (!added) return 0;
      if (pageLastDay) {
        // The day this page ends on continues into what is already shown.
        if (pageLastDay === v.firstDay && v.firstSep && v.firstSep.parentNode) v.firstSep.parentNode.removeChild(v.firstSep);
        if (!v.lastDay) v.lastDay = pageLastDay;
        v.firstDay = pageFirstDay;
        v.firstSep = pageFirstSep;
      }
      v.count += added;
      tcMsgsEl.insertBefore(frag, tcMsgsEl.firstChild);
      return added;
    }

    function tcFmtTime(ts) {
      var n = liveNum(ts);
      if (n === null || n <= 0) return "";
      var d = new Date(n);
      if (isNaN(d.getTime())) return "";
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }

    // Bot replies are markdown-ish. Only fenced code gets its own box (so wide code scrolls
    // inside it instead of stretching the page); everything else stays literal text.
    function tcRich(text) {
      var box = liveEl("div", "tc-rich");
      var lines = text.split("\n");
      var buf = [];
      var code = false;
      function flush() {
        if (code) {
          box.appendChild(liveEl("pre", "tc-code", buf.join("\n")));
        } else {
          var prose = buf.join("\n").replace(/^\n+|\n+$/g, "");
          if (prose) box.appendChild(liveEl("div", "tc-text", prose));
        }
        buf = [];
      }
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].replace(/^\s+/, "").indexOf(TC_FENCE) === 0) {
          flush();
          code = !code;
        } else {
          buf.push(lines[i]);
        }
      }
      flush();
      if (!box.firstChild) box.appendChild(liveEl("div", "tc-text", text));
      return box;
    }

    // Long text shows its first lines with a toggle. Messages are never re-rendered, so a
    // later poll cannot collapse what the reader opened.
    function tcBody(text, maxLines, maxChars, rich) {
      var wrap = liveEl("div", "tc-body");
      function full() {
        return rich ? tcRich(text) : liveEl("div", "tc-text", text);
      }
      var lines = text.split("\n");
      if (lines.length <= maxLines && text.length <= maxChars) {
        wrap.appendChild(full());
        return wrap;
      }
      var preview = lines.slice(0, maxLines).join("\n");
      if (preview.length > maxChars) preview = preview.slice(0, maxChars);
      preview = preview.replace(/\s+$/, "") + " …";
      var label = lines.length > maxLines ? lines.length + " lines" : text.length + " chars";
      var holder = liveEl("div", "tc-body-holder");
      var btn = liveEl("button", "live-more tc-more");
      btn.type = "button";
      var open = false;
      function paint() {
        holder.textContent = "";
        holder.appendChild(open ? full() : liveEl("div", "tc-text", preview));
        btn.textContent = open ? "show less" : "show more (" + label + ")";
        btn.setAttribute("aria-expanded", open ? "true" : "false");
        wrap.classList.toggle("tc-open", open);
      }
      btn.addEventListener("click", function() {
        open = !open;
        paint();
      });
      paint();
      wrap.appendChild(holder);
      wrap.appendChild(btn);
      return wrap;
    }

    function tcExtras(box, m) {
      var atts = Array.isArray(m.attachments) ? m.attachments.filter(function(a) { return typeof a === "string" && a; }) : [];
      if (atts.length) {
        var chips = liveEl("div", "tc-chips");
        atts.slice(0, 12).forEach(function(a) { chips.appendChild(liveEl("span", "tc-chip", "📎 " + a)); });
        if (atts.length > 12) chips.appendChild(liveEl("span", "tc-chip", "+" + (atts.length - 12) + " more"));
        box.appendChild(chips);
      }
      if (m.truncated === true) box.appendChild(liveEl("div", "tc-trunc", "(truncated)"));
    }

    function tcRenderMsg(m) {
      var role = liveStr(m.role);
      var text = liveStr(m.text);
      var time = tcFmtTime(m.ts);
      var row = liveEl("div", "tc-msg");
      if (role === "system") {
        row.classList.add("tc-msg-system");
        row.appendChild(liveEl("span", "tc-system-text", (text || liveStr(m.label) || "System event").slice(0, 300)));
        return row;
      }
      if (role !== "user" && role !== "bot") {
        row.classList.add("tc-msg-injected");
        var head = liveEl("div", "tc-inj-head");
        head.appendChild(liveEl("span", "tc-inj-label", "⚙ " + (liveStr(m.label) || "Injected turn")));
        if (time) head.appendChild(liveEl("span", "tc-time", time));
        row.appendChild(head);
        if (text) row.appendChild(tcBody(text, 3, 220, false));
        tcExtras(row, m);
        return row;
      }
      row.classList.add(role === "user" ? "tc-msg-user" : "tc-msg-bot");
      var meta = liveEl("div", "tc-msg-meta");
      var sender = liveStr(m.sender);
      if (sender) meta.appendChild(liveEl("span", "tc-sender", sender));
      if (time) meta.appendChild(liveEl("span", "tc-time", time));
      if (liveStr(m.reaction)) meta.appendChild(liveEl("span", "tc-reaction", "reacted " + m.reaction.slice(0, 16)));
      if (meta.firstChild) row.appendChild(meta);
      var bubble = liveEl("div", "tc-bubble");
      var reply = m.replyTo && typeof m.replyTo === "object" ? m.replyTo : null;
      if (reply && (liveStr(reply.who) || liveStr(reply.text))) {
        var quote = liveEl("div", "tc-quote");
        if (liveStr(reply.who)) quote.appendChild(liveEl("span", "tc-quote-who", reply.who));
        if (liveStr(reply.text)) quote.appendChild(liveEl("span", "tc-quote-text", reply.text.slice(0, 300)));
        bubble.appendChild(quote);
      }
      if (text) bubble.appendChild(tcBody(text, 30, 2000, role === "bot"));
      tcExtras(bubble, m);
      if (!bubble.firstChild) bubble.appendChild(liveEl("div", "tc-text tc-text-empty", "(no text)"));
      row.appendChild(bubble);
      return row;
    }

    // ── Chats: scrolling and wiring ──

    function tcScrollBottom() {
      window.scrollTo(0, document.documentElement.scrollHeight);
      tcShowNewBtn(false);
    }

    function tcShowNewBtn(on) {
      if (tcNewBtn) tcNewBtn.hidden = !on;
    }

    if (tcNewBtn) tcNewBtn.addEventListener("click", tcScrollBottom);

    window.addEventListener("scroll", function() {
      if (tcView && tcNewBtn && !tcNewBtn.hidden && liveNearBottom()) tcShowNewBtn(false);
    }, { passive: true });

    if (chatPanel) {
      chatPanel.addEventListener("click", function(e) {
        var link = e.target && e.target.closest ? e.target.closest("a") : null;
        if (!link) return;
        var plain = !e.metaKey && !e.ctrlKey && !e.shiftKey;
        if (link.classList.contains("tc-row")) {
          tcInAppNav = true;
        } else if (link.classList.contains("tc-job") || link.id === "chat-topic-run") {
          // Live's own Back then steps back in history, i.e. to this topic.
          liveInAppNav = true;
        } else if ((link.id === "chat-topic-back" || link.id === "chat-web-back") && tcInAppNav && plain) {
          // Opened from the list: step back so the phone back button and this one agree.
          // Opened by URL: nothing of ours is behind, so the link itself goes to the list.
          e.preventDefault();
          tcInAppNav = false;
          history.back();
        }
      });
    }

    document.addEventListener("visibilitychange", function() {
      if (!tcShown) return;
      if (!liveVisible()) {
        clearTimeout(tcList.timer);
        tcList.timer = null;
        if (tcView) { clearTimeout(tcView.timer); tcView.timer = null; }
        return;
      }
      if (tcCurrent === "list" && !tcList.busy) tcScheduleList(0);
      if (tcView && !tcView.busy) tcSchedulePoll(tcView, 0);
    });

    setInterval(tcTick, 1000);

    // ── Live (read-only view of running work) ──
    // All server data below is untrusted: it only ever reaches the DOM through
    // createElement + textContent, never through HTML strings.
    var LIVE_LIST_MS = 3000;
    var LIVE_LIST_DETAIL_MS = 10000;
    var LIVE_FOLLOW_MS = 1500;
    var LIVE_PIN_PX = 80;
    var LIVE_LONG_LINES = 8;
    var LIVE_LONG_CHARS = 600;

    var livePanel = $("live-panel");
    var liveListView = $("live-list-view");
    var liveDetailView = $("live-detail-view");
    var liveListError = $("live-list-error");
    var liveRunningEl = $("live-running");
    var liveFinishedSection = $("live-finished-section");
    var liveFinishedEl = $("live-finished");
    var liveBackBtn = $("live-back");
    var liveDetailTitle = $("live-detail-title");
    var liveDetailMeta = $("live-detail-meta");
    var liveHistoryNote = $("live-history-note");
    var liveEventsEl = $("live-events");
    var liveDetailStatus = $("live-detail-status");
    var liveNewBtn = $("live-new-activity");

    var liveShown = false;
    var liveInAppNav = false;
    var liveList = { data: null, skew: 0, sig: null, busy: false, timer: null, fails: 0, ticks: [], scrollY: 0 };
    var liveDetail = null;
    var liveHeadSig = null;
    var liveHeadTick = null;

    function liveEl(tag, cls, text) {
      var node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = String(text);
      return node;
    }

    function liveVisible() {
      return document.visibilityState === "visible";
    }

    function liveNow() {
      return Date.now() + liveList.skew;
    }

    function liveNum(v) {
      return typeof v === "number" && isFinite(v) ? v : null;
    }

    function liveStr(v) {
      return typeof v === "string" ? v : "";
    }

    // Long absolute paths are cut at the useless end on a phone: show the last two
    // segments in the one-line summary (the full path is in the expanded input).
    function liveShortSummary(s) {
      if (s.length > 36 && s.charAt(0) === "/" && s.indexOf(" ") === -1) {
        var parts = s.split("/");
        if (parts.length > 3) return "…/" + parts.slice(-2).join("/");
      }
      return s;
    }

    function liveFmtDur(ms) {
      var s = Math.max(0, Math.floor(ms / 1000));
      if (s < 60) return s + "s";
      var m = Math.floor(s / 60);
      if (m < 60) return m + "m " + (s % 60) + "s";
      var h = Math.floor(m / 60);
      if (h < 24) return h + "h " + (m % 60) + "m";
      return Math.floor(h / 24) + "d " + (h % 24) + "h";
    }

    function liveFmtClock(ms, withSeconds) {
      var d = new Date(ms);
      if (isNaN(d.getTime())) return "";
      var opts = { hour: "2-digit", minute: "2-digit" };
      if (withSeconds) opts.second = "2-digit";
      var out = d.toLocaleTimeString([], opts);
      var today = new Date();
      if (d.toDateString() !== today.toDateString()) {
        out = d.toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + out;
      }
      return out;
    }

    function liveParseHash() {
      var h = location.hash || "";
      if (h === "#live" || h === "#live/") return { live: true, ref: null };
      if (h.indexOf("#live/") === 0) {
        var ref = null;
        try { ref = decodeURIComponent(h.slice(6)); } catch (_) { ref = null; }
        return { live: true, ref: ref || null };
      }
      return { live: false, ref: null };
    }

    // Called by setActiveTab for every tab change.
    function liveSetShown(on) {
      liveShown = !!on;
      document.body.classList.toggle("live-active", liveShown);
      if (liveShown) {
        liveApplyRoute();
      } else {
        liveCloseDetail();
        document.body.classList.remove("live-detail");
        clearTimeout(liveList.timer);
        liveList.timer = null;
      }
    }

    function liveApplyRoute() {
      if (!liveShown) return;
      var r = liveParseHash();
      if (r.ref) {
        var fresh = !liveDetail || liveDetail.ref !== r.ref;
        if (fresh) {
          if (!liveDetail && liveListView && !liveListView.hidden) liveList.scrollY = window.scrollY;
          liveOpenDetail(r.ref);
        }
        if (liveListView) liveListView.hidden = true;
        if (liveDetailView) liveDetailView.hidden = false;
        document.body.classList.add("live-detail");
        if (fresh) liveScrollBottom();
      } else {
        var wasDetail = !!liveDetail;
        liveCloseDetail();
        if (liveDetailView) liveDetailView.hidden = true;
        if (liveListView) liveListView.hidden = false;
        document.body.classList.remove("live-detail");
        if (wasDetail) window.scrollTo(0, liveList.scrollY || 0);
      }
      if (!liveList.busy) liveScheduleList(0);
    }

    // ── Live: list ──

    function liveScheduleList(delay) {
      clearTimeout(liveList.timer);
      liveList.timer = null;
      if (!liveShown || !liveVisible()) return;
      liveList.timer = setTimeout(liveFetchList, delay);
    }

    function liveFetchList() {
      liveList.timer = null;
      if (!liveShown || !liveVisible() || liveList.busy) return;
      liveList.busy = true;
      fetch("/api/live")
        .then(function(res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function(data) {
          if (!data || data.ok !== true) throw new Error(data && data.error ? String(data.error) : "unexpected response");
          liveList.fails = 0;
          var now = liveNum(data.now);
          liveList.skew = now === null ? 0 : now - Date.now();
          liveList.data = data;
          liveSetListError("");
          liveRenderList();
          liveRenderDetailHead();
        })
        .catch(function(err) {
          liveList.fails += 1;
          liveSetListError("Could not refresh (" + liveErrText(err) + "). Retrying…");
          if (!liveList.data && liveRunningEl) {
            liveRunningEl.textContent = "";
            liveRunningEl.appendChild(liveEl("div", "live-empty", "Not loaded yet"));
          }
        })
        .then(function() {
          liveList.busy = false;
          var base = liveDetail ? LIVE_LIST_DETAIL_MS : LIVE_LIST_MS;
          var delay = liveList.fails ? Math.min(base * Math.pow(2, liveList.fails), 30000) : base;
          liveScheduleList(delay);
        });
    }

    function liveErrText(err) {
      var msg = err && err.message ? String(err.message) : "network error";
      if (msg.length > 120) msg = msg.slice(0, 120) + "…";
      return msg;
    }

    function liveSetListError(msg) {
      if (!liveListError) return;
      liveListError.textContent = msg;
      liveListError.hidden = !msg;
    }

    function liveArr(v) {
      return Array.isArray(v) ? v.filter(function(x) { return x && typeof x === "object" && typeof x.ref === "string"; }) : [];
    }

    function liveListModel() {
      var data = liveList.data || {};
      var lj = data.longjobs && data.longjobs.available === true ? data.longjobs : null;
      var running = [];
      liveArr(data.runs).forEach(function(run) {
        running.push({
          ref: run.ref,
          title: liveStr(run.title) || liveStr(run.name) || "Run",
          badge: liveStr(run.kind) || "run",
          model: liveStr(run.model) || "default model",
          cwd: "",
          startedAt: liveNum(run.startedAt),
        });
      });
      if (lj) {
        liveArr(lj.running).forEach(function(job) {
          running.push({
            ref: job.ref,
            title: liveStr(job.name) || "longjob",
            badge: "longjob",
            model: liveStr(job.model) || "default model",
            cwd: liveStr(job.cwd),
            topic: liveStr(job.threadTitle),
            topicKey: liveStr(job.topicKey),
            startedAt: liveNum(job.startedAt),
          });
        });
      }
      var finished = [];
      if (lj) {
        liveArr(lj.finished).forEach(function(job) {
          finished.push({
            ref: job.ref,
            title: liveStr(job.name) || "longjob",
            model: liveStr(job.model) || "default model",
            cwd: liveStr(job.cwd),
            topic: liveStr(job.threadTitle),
            topicKey: liveStr(job.topicKey),
            startedAt: liveNum(job.startedAt),
            finishedAt: liveNum(job.finishedAt),
            exitCode: liveNum(job.exitCode),
            state: liveStr(job.state),
          });
        });
      }
      return { running: running, finished: finished };
    }

    function liveExitChip(item) {
      if (item.exitCode !== null) {
        return liveEl("span", "live-exit " + (item.exitCode === 0 ? "live-exit-ok" : "live-exit-bad"), "exit " + item.exitCode);
      }
      if (item.state === "stopped") return liveEl("span", "live-exit live-exit-none", "stopped, no exit code");
      return liveEl("span", "live-exit live-exit-none", "finished");
    }

    function liveEntry(item, finished) {
      var a = liveEl("a", "live-entry");
      a.href = "#live/" + encodeURIComponent(item.ref);
      var top = liveEl("div", "live-entry-top");
      top.appendChild(liveEl("span", "live-entry-title", item.title));
      if (finished) top.appendChild(liveExitChip(item));
      else top.appendChild(liveEl("span", "live-badge", item.badge));
      a.appendChild(top);
      var meta = liveEl("div", "live-entry-meta");
      meta.appendChild(liveEl("span", "", item.model));
      if (finished) {
        if (item.startedAt !== null && item.finishedAt !== null) {
          meta.appendChild(liveEl("span", "", "ran " + liveFmtDur(item.finishedAt - item.startedAt)));
        }
        if (item.finishedAt !== null) meta.appendChild(liveEl("span", "", "finished " + liveFmtClock(item.finishedAt, false)));
      } else if (item.startedAt !== null) {
        meta.appendChild(liveEl("span", "", "started " + liveFmtClock(item.startedAt, false)));
        var elapsed = liveEl("span", "live-elapsed", liveFmtDur(liveNow() - item.startedAt));
        meta.appendChild(elapsed);
        liveList.ticks.push({ el: elapsed, startedAt: item.startedAt });
      }
      a.appendChild(meta);
      if (item.topic) {
        // The topic this longjob reports to. With a known key the chip opens that chat.
        var topicRow = liveEl("div", "live-entry-topicrow");
        var topicChip = liveEl("span", "live-entry-topic", "→ " + item.topic);
        if (item.topicKey) {
          topicChip.dataset.topicKey = item.topicKey;
          topicChip.classList.add("live-entry-topic-link");
          topicChip.setAttribute("role", "link");
        }
        topicRow.appendChild(topicChip);
        a.appendChild(topicRow);
      }
      if (item.cwd) a.appendChild(liveEl("div", "live-entry-cwd", item.cwd));
      return a;
    }

    function liveRenderList() {
      if (!liveRunningEl || !liveFinishedEl || !liveFinishedSection) return;
      var model = liveListModel();
      var sig = JSON.stringify(model);
      if (sig === liveList.sig) {
        liveTickElapsed();
        return;
      }
      liveList.sig = sig;
      liveList.ticks = [];
      // Keep keyboard focus on the same entry across a rebuild.
      var active = document.activeElement;
      var focusHref = active && active.classList && active.classList.contains("live-entry") ? active.getAttribute("href") : null;
      var runFrag = document.createDocumentFragment();
      if (!model.running.length) {
        runFrag.appendChild(liveEl("div", "live-empty", "Nothing running right now"));
      } else {
        model.running.forEach(function(item) { runFrag.appendChild(liveEntry(item, false)); });
      }
      liveRunningEl.textContent = "";
      liveRunningEl.appendChild(runFrag);
      liveFinishedEl.textContent = "";
      model.finished.forEach(function(item) { liveFinishedEl.appendChild(liveEntry(item, true)); });
      liveFinishedSection.hidden = model.finished.length === 0;
      if (focusHref && livePanel) {
        var links = livePanel.querySelectorAll("a.live-entry");
        for (var i = 0; i < links.length; i++) {
          if (links[i].getAttribute("href") === focusHref) { links[i].focus({ preventScroll: true }); break; }
        }
      }
    }

    function liveTickElapsed() {
      if (!liveShown || !liveVisible()) return;
      var now = liveNow();
      if (!liveDetail) {
        liveList.ticks.forEach(function(t) {
          var text = liveFmtDur(now - t.startedAt);
          if (t.el.textContent !== text) t.el.textContent = text;
        });
      } else if (liveHeadTick) {
        var text = liveFmtDur(now - liveHeadTick.startedAt);
        if (liveHeadTick.el.textContent !== text) liveHeadTick.el.textContent = text;
      }
    }

    // ── Live: detail ──

    function liveFindEntry(ref) {
      var data = liveList.data;
      if (!data) return null;
      var pools = [
        { type: "run", list: liveArr(data.runs) },
        { type: "longjob", list: data.longjobs ? liveArr(data.longjobs.running) : [] },
        { type: "longjob", list: data.longjobs ? liveArr(data.longjobs.finished) : [] },
      ];
      for (var p = 0; p < pools.length; p++) {
        for (var i = 0; i < pools[p].list.length; i++) {
          if (pools[p].list[i].ref === ref) return { type: pools[p].type, entry: pools[p].list[i] };
        }
      }
      return null;
    }

    function liveRenderDetailHead() {
      var d = liveDetail;
      if (!d || !liveDetailTitle || !liveDetailMeta) return;
      var found = liveFindEntry(d.ref);
      if (found) d.known = found;
      else found = d.known;
      var entry = found ? found.entry : null;
      var isJob = found ? found.type === "longjob" : d.ref.indexOf("lj:") === 0;
      var title = entry ? (liveStr(entry.title) || liveStr(entry.name)) : "";
      if (!title) title = isJob ? d.ref.slice(3) : "Run";
      var model = entry ? (liveStr(entry.model) || "default model") : "";
      var startedAt = entry ? liveNum(entry.startedAt) : null;
      var finishedAt = entry ? liveNum(entry.finishedAt) : null;
      var jobState = entry && isJob ? liveStr(entry.state) : "";
      var exitCode = entry && isJob ? liveNum(entry.exitCode) : null;
      var topic = entry && isJob ? liveStr(entry.threadTitle) : "";
      var status = "running";
      var statusClass = "live-st-running";
      if (d.gone) { status = "no longer available"; statusClass = "live-st-ended"; }
      else if (isJob && jobState && jobState !== "running") {
        if (exitCode !== null) { status = "ended · exit " + exitCode; statusClass = exitCode === 0 ? "live-st-ok" : "live-st-bad"; }
        else if (jobState === "stopped") { status = "ended · stopped, no exit code"; statusClass = "live-st-ended"; }
        else { status = "ended"; statusClass = "live-st-ended"; }
      } else if (d.ended) { status = "ended"; statusClass = "live-st-ended"; }
      else if (!d.loaded) { status = "connecting…"; statusClass = "live-st-ended"; }
      var running = statusClass === "live-st-running";
      var sig = JSON.stringify([title, model, status, running ? startedAt : null, running ? null : finishedAt, isJob, topic]);
      if (sig === liveHeadSig) return;
      liveHeadSig = sig;
      liveHeadTick = null;
      liveDetailTitle.textContent = title;
      liveDetailMeta.textContent = "";
      if (isJob) liveDetailMeta.appendChild(liveEl("span", "live-badge", "longjob"));
      else if (entry && liveStr(entry.kind)) liveDetailMeta.appendChild(liveEl("span", "live-badge", entry.kind));
      if (model) liveDetailMeta.appendChild(liveEl("span", "", model));
      if (topic) liveDetailMeta.appendChild(liveEl("span", "live-topic", "→ " + topic));
      liveDetailMeta.appendChild(liveEl("span", "live-st " + statusClass, status));
      if (running && startedAt !== null) {
        var el = liveEl("span", "live-elapsed", liveFmtDur(liveNow() - startedAt));
        liveDetailMeta.appendChild(el);
        liveHeadTick = { el: el, startedAt: startedAt };
      } else if (!running && startedAt !== null && finishedAt !== null) {
        liveDetailMeta.appendChild(liveEl("span", "", "ran " + liveFmtDur(finishedAt - startedAt)));
      }
    }

    function liveRenderDetailStatus() {
      var d = liveDetail;
      if (!d || !liveDetailStatus) return;
      var text = "";
      var cls = "live-status";
      if (d.gone) { text = "This run is gone. Nothing more to show."; cls += " live-status-end"; }
      else if (d.error) { text = d.error; cls += " live-status-error"; }
      else if (!d.loaded) text = "Loading…";
      else if (d.done) { text = d.count || !d.waiting ? "ended" : "ended before a session started"; cls += " live-status-end"; }
      else if (d.waiting) { text = "waiting for the session to start…"; cls += " live-status-wait"; }
      else if (!d.count) text = "No activity yet";
      else { text = "following live"; cls += " live-status-live"; }
      if (liveDetailStatus.textContent !== text) liveDetailStatus.textContent = text;
      if (liveDetailStatus.className !== cls) liveDetailStatus.className = cls;
    }

    function liveResetStream(d) {
      d.seen = new Set();
      d.tools = new Map();
      d.agentSlots = new Map();
      d.count = 0;
      d.lastMark = null;
      d.forcePin = true;
      if (liveEventsEl) liveEventsEl.textContent = "";
      if (liveHistoryNote) liveHistoryNote.hidden = true;
      liveShowNewBtn(false);
    }

    function liveOpenDetail(ref) {
      liveCloseDetail();
      var d = {
        ref: ref, cursor: null, session: null, busy: false, timer: null,
        loaded: false, waiting: false, ended: false, done: false, gone: false,
        drains: 0, fails: 0, error: "", known: null,
      };
      liveDetail = d;
      liveHeadSig = null;
      liveResetStream(d);
      liveRenderDetailHead();
      liveRenderDetailStatus();
      livePoll(d);
    }

    function liveCloseDetail() {
      var d = liveDetail;
      if (!d) return;
      clearTimeout(d.timer);
      d.timer = null;
      liveDetail = null;
      liveHeadTick = null;
      liveShowNewBtn(false);
    }

    function liveSchedulePoll(d, delay) {
      clearTimeout(d.timer);
      d.timer = null;
      if (d !== liveDetail || d.done || !liveVisible()) return;
      d.timer = setTimeout(function() { d.timer = null; livePoll(d); }, delay);
    }

    function livePoll(d) {
      if (d !== liveDetail || d.done || d.busy || !liveVisible()) return;
      d.busy = true;
      var url = "/api/live/transcript?ref=" + encodeURIComponent(d.ref);
      if (d.cursor && d.session) {
        url += "&cursor=" + encodeURIComponent(JSON.stringify(d.cursor)) + "&session=" + encodeURIComponent(d.session);
      }
      var status = 0;
      fetch(url)
        .then(function(res) {
          status = res.status;
          return res.json().catch(function() { return null; });
        })
        .then(function(body) {
          d.busy = false;
          if (d !== liveDetail) return;
          if (status === 404) {
            d.gone = true;
            d.done = true;
            d.error = "";
            liveRenderDetailHead();
            liveRenderDetailStatus();
            return;
          }
          if (status !== 200 || !body || body.ok !== true) {
            throw new Error(body && typeof body.error === "string" ? body.error + " (HTTP " + status + ")" : "HTTP " + status);
          }
          liveHandleChunk(d, body);
        })
        .catch(function(err) {
          d.busy = false;
          if (d !== liveDetail) return;
          d.fails += 1;
          var delay = Math.min(LIVE_FOLLOW_MS * Math.pow(2, d.fails), 20000);
          d.error = "Connection problem: " + liveErrText(err) + ". Retrying in " + Math.round(delay / 1000) + "s…";
          var pin = liveNearBottom();
          liveRenderDetailStatus();
          if (pin) liveScrollBottom();
          liveSchedulePoll(d, delay);
        });
    }

    function liveHandleChunk(d, body) {
      var pin = d.forcePin || liveNearBottom();
      d.fails = 0;
      d.error = "";
      d.loaded = true;
      if (body.reset === true) {
        liveResetStream(d);
        pin = true;
      }
      d.waiting = body.state === "waiting";
      if (typeof body.session === "string") d.session = body.session;
      if (body.cursor && typeof body.cursor === "object") d.cursor = body.cursor;
      if (body.historyTruncated === true && liveHistoryNote) liveHistoryNote.hidden = false;
      var added = liveAppendEvents(d, Array.isArray(body.events) ? body.events : []);
      d.ended = body.ended === true;
      var more = body.more === true;
      var delay = LIVE_FOLLOW_MS;
      if (more) {
        delay = 0;
      } else if (d.ended) {
        // One extra poll after the end drains whatever was still being written.
        if (d.drains >= 1) d.done = true;
        else d.drains += 1;
      } else {
        d.drains = 0;
      }
      liveRenderDetailHead();
      liveRenderDetailStatus();
      if (pin) liveScrollBottom();
      else if (added) liveShowNewBtn(true);
      if (!more) d.forcePin = false;
      liveSchedulePoll(d, delay);
    }

    function liveAppendEvents(d, events) {
      if (!liveEventsEl) return 0;
      var frag = document.createDocumentFragment();
      var added = 0;
      for (var i = 0; i < events.length; i++) {
        var ev = events[i];
        if (!ev || typeof ev !== "object" || typeof ev.id !== "string" || d.seen.has(ev.id)) continue;
        d.seen.add(ev.id);
        var node = liveRenderEvent(d, ev);
        if (node) {
          frag.appendChild(node);
          added += 1;
        }
      }
      if (added) {
        d.count += added;
        liveEventsEl.appendChild(frag);
      }
      return added;
    }

    // Twelve well separated hues (reds are left to errors). The slot comes from a hash of
    // the agent id, so it is stable across reloads; if two agents in one view land on the
    // same slot, the later one moves to the next free slot so they stay distinguishable.
    function liveAgentColor(d, id) {
      var slot = d.agentSlots.get(id);
      if (slot === undefined) {
        var h = 2166136261;
        for (var i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
        slot = h % 12;
        var taken = Array.from(d.agentSlots.values());
        for (var n = 0; n < 12 && taken.indexOf(slot) !== -1; n++) slot = (slot + 5) % 12;
        d.agentSlots.set(id, slot);
      }
      return "hsl(" + (30 + slot * 25) + ", 72%, 68%)";
    }

    function liveTimeEl(ts) {
      var n = liveNum(ts);
      if (n === null || n <= 0) return null;
      var text = liveFmtClock(n, true);
      return text ? liveEl("span", "live-ev-time", text) : null;
    }

    function liveIsLong(text) {
      if (text.length > LIVE_LONG_CHARS) return true;
      var lines = 1;
      for (var i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
        lines += 1;
        if (lines > LIVE_LONG_LINES) return true;
      }
      return false;
    }

    // Long text shows its first lines with a toggle; the choice lives in this element only,
    // and events are never re-rendered, so a later poll cannot collapse it again.
    function liveCollapsible(text, cls) {
      var wrap = liveEl("div", "live-collapsible");
      var pre = liveEl("pre", "live-pre" + (cls ? " " + cls : ""));
      wrap.appendChild(pre);
      if (!liveIsLong(text)) {
        pre.textContent = text;
        return wrap;
      }
      var lines = text.split("\n");
      var preview = lines.slice(0, LIVE_LONG_LINES).join("\n");
      if (preview.length > LIVE_LONG_CHARS) preview = preview.slice(0, LIVE_LONG_CHARS);
      preview += " …";
      var label = lines.length > 1 ? lines.length + " lines" : text.length + " chars";
      var btn = liveEl("button", "live-more");
      btn.type = "button";
      var open = false;
      function paint() {
        pre.textContent = open ? text : preview;
        btn.textContent = open ? "show less" : "show all (" + label + ")";
        btn.setAttribute("aria-expanded", open ? "true" : "false");
        wrap.classList.toggle("live-open", open);
      }
      btn.addEventListener("click", function() {
        open = !open;
        paint();
      });
      paint();
      wrap.appendChild(btn);
      return wrap;
    }

    function liveHead(agent, label, labelCls, ts) {
      var head = liveEl("div", "live-ev-head");
      if (agent) {
        var chipText = liveStr(agent.label) || liveStr(agent.id) || "subagent";
        if (liveStr(agent.agentType)) chipText += " · " + agent.agentType;
        head.appendChild(liveEl("span", "live-chip", chipText));
      }
      if (label) head.appendChild(liveEl("span", "live-ev-label" + (labelCls ? " " + labelCls : ""), label));
      var time = liveTimeEl(ts);
      if (time) head.appendChild(time);
      return head;
    }

    function liveRenderEvent(d, ev) {
      var kind = liveStr(ev.kind);
      var text = liveStr(ev.text);
      var agent = ev.agent && typeof ev.agent === "object" ? ev.agent : null;
      var agentKey = agent ? liveStr(agent.id) : "";
      var mark = kind === "thinking" && !text ? "think:" + agentKey : null;
      if (mark && d.lastMark === mark) return null;
      d.lastMark = mark;

      var row = liveEl("div", "live-ev");
      if (agent) {
        row.classList.add("live-ev-sub");
        row.style.setProperty("--live-agent", liveAgentColor(d, agentKey));
      }

      if (kind === "prompt") {
        row.classList.add("live-ev-prompt");
        row.appendChild(liveHead(agent, "Prompt", "", ev.ts));
        row.appendChild(liveCollapsible(text, "live-pre-prompt"));
      } else if (kind === "text") {
        row.classList.add("live-ev-text");
        row.appendChild(liveHead(agent, "", "", ev.ts));
        row.appendChild(liveEl("div", "live-text", text));
      } else if (kind === "thinking") {
        if (!text) {
          row.classList.add("live-ev-thinkmark");
          if (agent) row.appendChild(liveHead(agent, "", "", 0));
          row.appendChild(liveEl("span", "live-thinkmark", "thinking…"));
        } else {
          row.classList.add("live-ev-thinking");
          if (agent) row.appendChild(liveHead(agent, "", "", 0));
          var think = liveEl("details", "live-fold");
          var thinkSum = liveEl("summary", "live-fold-sum");
          thinkSum.appendChild(liveEl("span", "live-ev-label", "Thinking"));
          var thinkTime = liveTimeEl(ev.ts);
          if (thinkTime) thinkSum.appendChild(thinkTime);
          think.appendChild(thinkSum);
          think.appendChild(liveEl("pre", "live-pre live-pre-think", text));
          row.appendChild(think);
        }
      } else if (kind === "tool_use") {
        row.classList.add("live-ev-tool");
        var toolName = liveStr(ev.toolName) || "tool";
        if (liveStr(ev.toolUseId)) d.tools.set(ev.toolUseId, toolName);
        if (agent) row.appendChild(liveHead(agent, "", "", 0));
        var tool = liveEl("details", "live-fold");
        var toolSum = liveEl("summary", "live-fold-sum");
        toolSum.appendChild(liveEl("span", "live-tool-name", toolName));
        toolSum.appendChild(liveEl("span", "live-tool-summary", liveShortSummary(liveStr(ev.summary))));
        var toolTime = liveTimeEl(ev.ts);
        if (toolTime) toolSum.appendChild(toolTime);
        tool.appendChild(toolSum);
        tool.appendChild(liveEl("pre", "live-pre live-pre-input", text || "(no input)"));
        row.appendChild(tool);
      } else if (kind === "tool_result") {
        row.classList.add("live-ev-result");
        var isError = ev.isError === true;
        if (isError) row.classList.add("live-ev-error");
        var forTool = liveStr(ev.toolUseId) ? d.tools.get(ev.toolUseId) : "";
        var resLabel = "↳ " + (isError ? "error" : "result") + (forTool ? " · " + forTool : "");
        row.appendChild(liveHead(agent, resLabel, isError ? "live-ev-label-error" : "", ev.ts));
        if (text) row.appendChild(liveCollapsible(text, "live-pre-result"));
        else row.appendChild(liveEl("div", "live-quiet", "(no output)"));
        if (ev.truncated === true) {
          var full = liveNum(ev.fullLength);
          row.appendChild(liveEl("div", "live-quiet", "truncated by server" + (full !== null ? ", " + full + " chars total" : "")));
        }
      } else {
        row.classList.add("live-ev-system");
        if (agent) row.appendChild(liveHead(agent, "", "", 0));
        row.appendChild(liveEl("span", "live-system", text || kind || "event"));
      }
      return row;
    }

    // ── Live: scrolling ──

    function liveNearBottom() {
      var doc = document.documentElement;
      return window.innerHeight + window.scrollY >= doc.scrollHeight - LIVE_PIN_PX;
    }

    function liveScrollBottom() {
      window.scrollTo(0, document.documentElement.scrollHeight);
      liveShowNewBtn(false);
    }

    function liveShowNewBtn(on) {
      if (liveNewBtn) liveNewBtn.hidden = !on;
    }

    if (liveNewBtn) liveNewBtn.addEventListener("click", liveScrollBottom);

    window.addEventListener("scroll", function() {
      if (liveDetail && liveNewBtn && !liveNewBtn.hidden && liveNearBottom()) liveShowNewBtn(false);
    }, { passive: true });

    // ── Live: wiring ──

    if (livePanel) {
      livePanel.addEventListener("click", function(e) {
        var chip = e.target && e.target.closest ? e.target.closest(".live-entry-topic-link") : null;
        if (chip && chip.dataset && chip.dataset.topicKey) {
          e.preventDefault();
          tcInAppNav = true;
          appGo(tcHref(chip.dataset.topicKey));
          return;
        }
        var link = e.target && e.target.closest ? e.target.closest("a.live-entry") : null;
        if (link) liveInAppNav = true;
      });
    }

    if (liveBackBtn) {
      liveBackBtn.addEventListener("click", function(e) {
        // Opened from the list: step back in history so the phone back button and this
        // button agree. Opened by URL: there is no list entry behind us, so follow the link.
        if (liveInAppNav && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          liveInAppNav = false;
          history.back();
        }
      });
    }

    if (tabLiveBtn) {
      tabLiveBtn.addEventListener("click", function() {
        liveInAppNav = false;
        appGo("#live");
      });
    }

    window.addEventListener("hashchange", appRoute);
    window.addEventListener("popstate", appRoute);

    document.addEventListener("visibilitychange", function() {
      if (!liveShown) return;
      if (!liveVisible()) {
        clearTimeout(liveList.timer);
        liveList.timer = null;
        if (liveDetail) { clearTimeout(liveDetail.timer); liveDetail.timer = null; }
        return;
      }
      if (!liveList.busy) liveScheduleList(0);
      if (liveDetail && !liveDetail.busy) liveSchedulePoll(liveDetail, 0);
    });

    setInterval(liveTickElapsed, 1000);

    appRoute();`;
