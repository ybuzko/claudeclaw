import { pageStyles } from "./styles";
import { pageScript } from "./script";

function decodeUnicodeEscapes(text: string): string {
  const decodedCodePoints = text.replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex: string) => {
    const codePoint = Number.parseInt(hex, 16);
    return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : _;
  });
  return decodedCodePoints.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCharCode(code) : _;
  });
}

export function htmlPage(): string {
  const html = String.raw`
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content" />
  <title>ClaudeClaw</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,300;9..144,500&family=Space+Grotesk:wght@400;500;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <style>
${pageStyles}
  </style>
</head>
<body class="live-active">
  <div class="grain" aria-hidden="true"></div>
  <a
    class="repo-cta"
    href="https://github.com/moazbuilds/claudeclaw"
    target="_blank"
    rel="noopener noreferrer"
    aria-label="Star claudeclaw on GitHub"
  >
    <span class="repo-text">Like ClaudeClaw? Star it on GitHub</span>
    <span class="repo-star">★</span>
  </a>
  <button class="settings-btn" id="settings-btn" type="button">Settings</button>
  <aside class="settings-modal" id="settings-modal" aria-live="polite">
    <div class="settings-head">
      <span>Settings</span>
      <button class="settings-close" id="settings-close" type="button" aria-label="Close settings">×</button>
    </div>
    <div class="settings-stack">
      <div class="setting-item">
        <div class="setting-main">
          <div class="settings-label">💓 Heartbeat</div>
          <div class="settings-meta" id="hb-info">syncing...</div>
        </div>
        <div class="setting-actions">
          <button class="hb-config" id="hb-config" type="button">Configure</button>
          <button class="hb-toggle" id="hb-toggle" type="button">Loading...</button>
        </div>
      </div>
      <div class="setting-item">
        <div class="setting-main">
          <div class="settings-label">🕒 Clock</div>
          <div class="settings-meta" id="clock-info">24-hour format</div>
        </div>
        <button class="hb-toggle" id="clock-toggle" type="button">24h</button>
      </div>
      <div class="setting-item">
        <div class="setting-main">
          <div class="settings-label">🧾 Advanced</div>
          <div class="settings-meta">Technical runtime and JSON files</div>
        </div>
        <button class="hb-toggle on" id="info-open" type="button">Info</button>
      </div>
    </div>
  </aside>
  <section class="info-modal" id="hb-modal" aria-live="polite" aria-hidden="true">
    <article class="hb-card">
      <div class="info-head">
        <span>Heartbeat Configuration</span>
        <button class="settings-close" id="hb-modal-close" type="button" aria-label="Close heartbeat configuration">×</button>
      </div>
      <form class="hb-form" id="hb-form">
        <label class="hb-field" for="hb-interval-input">
          <span class="hb-label">Interval (minutes)</span>
          <input class="hb-input" id="hb-interval-input" type="number" min="1" max="1440" step="1" required />
        </label>
        <label class="hb-field" for="hb-prompt-input">
          <span class="hb-label">Custom prompt</span>
          <textarea class="hb-textarea" id="hb-prompt-input" placeholder="What should heartbeat run?" required></textarea>
        </label>
        <div class="hb-actions">
          <div class="hb-status" id="hb-modal-status"></div>
          <div class="hb-buttons">
            <button class="hb-btn ghost" id="hb-cancel-btn" type="button">Cancel</button>
            <button class="hb-btn solid" id="hb-save-btn" type="submit">Save</button>
          </div>
        </div>
      </form>
    </article>
  </section>
  <section class="info-modal" id="info-modal" aria-live="polite" aria-hidden="true">
    <article class="info-card">
      <div class="info-head">
        <span>Advanced Technical Info</span>
        <button class="settings-close" id="info-close" type="button" aria-label="Close technical info">×</button>
      </div>
      <div class="info-body" id="info-body">
        <div class="info-section">
          <div class="info-title">Loading</div>
          <pre class="info-json">Loading technical data...</pre>
        </div>
      </div>
    </article>
  </section>
  <main class="stage">
    <nav class="tab-nav" role="tablist" aria-label="Main navigation">
      <button class="tab-btn tab-btn-active" id="tab-live" type="button" role="tab" aria-selected="true" aria-controls="live-panel">Live</button>
      <button class="tab-btn" id="tab-chat" type="button" role="tab" aria-selected="false" aria-controls="chat-panel">Chat</button>
      <button class="tab-btn" id="tab-usage" type="button" role="tab" aria-selected="false" aria-controls="usage-panel">Usage</button>
      <button class="tab-btn" id="tab-dashboard" type="button" role="tab" aria-selected="false" aria-controls="dashboard-panel">Dashboard</button>
    </nav>
    <div id="dashboard-panel" hidden>
    <section class="hero">
      <div class="logo-art" role="img" aria-label="Lobster ASCII art logo">
        <div class="logo-top"><span>🦞</span><span>🦞</span></div>
        <pre class="logo-body">   ▐▛███▜▌
  ▝▜█████▛▘
    ▘▘ ▝▝</pre>
      </div>
      <div class="typewriter" id="typewriter" aria-live="polite"></div>
      <div class="time" id="clock">--:--:--</div>
      <div class="date" id="date">Loading date...</div>
      <div class="message" id="message">Welcome back.</div>
      <section class="quick-job" id="quick-jobs-view">
        <div class="quick-job-head quick-job-head-row">
          <div>
            <div class="quick-job-title">Jobs List</div>
            <div class="quick-job-sub">Scheduled runs loaded from runtime jobs</div>
            <div class="quick-jobs-next" id="quick-jobs-next">Next job in --</div>
          </div>
          <button class="quick-open-create" id="quick-open-create" type="button">Create Job</button>
        </div>
        <div class="quick-jobs-list quick-jobs-list-main" id="quick-jobs-list">
          <div class="quick-jobs-empty">Loading jobs...</div>
        </div>
        <div class="quick-status" id="quick-jobs-status"></div>
      </section>
      <form class="quick-job quick-view-hidden" id="quick-job-form">
        <div class="quick-job-head">
          <div class="quick-job-title">Add Scheduled Job</div>
          <div class="quick-job-sub">Recurring cron with prompt payload</div>
        </div>
        <div class="quick-job-grid">
          <div class="quick-field quick-time-wrap">
            <div class="quick-label">Delay From Now (Minutes)</div>
            <div class="quick-input-wrap">
            <input class="quick-input" id="quick-job-offset" type="number" min="1" max="1440" step="1" placeholder="10" required />
              <label class="quick-check quick-check-inline" for="quick-job-recurring">
                <input id="quick-job-recurring" type="checkbox" checked />
                <span>Recurring</span>
              </label>
            </div>
            <div class="quick-time-buttons">
              <button class="quick-add" type="button" data-add-minutes="15">+15m</button>
              <button class="quick-add" type="button" data-add-minutes="30">+30m</button>
              <button class="quick-add" type="button" data-add-minutes="60">+1h</button>
              <button class="quick-add" type="button" data-add-minutes="180">+3h</button>
            </div>
            <div class="quick-preview" id="quick-job-preview">Runs in -- min</div>
          </div>
          <div class="quick-field">
            <div class="quick-label">Prompt</div>
            <textarea class="quick-prompt" id="quick-job-prompt" placeholder="Remind me to drink water." required></textarea>
            <div class="quick-prompt-meta">
              <span id="quick-job-count">0 chars</span>
              <span>Saved at computed clock time</span>
            </div>
          </div>
        </div>
        <div class="quick-job-actions">
          <button class="quick-submit" id="quick-job-submit" type="submit">Add to Jobs List</button>
          <div class="quick-status" id="quick-job-status"></div>
        </div>
        <div class="quick-form-foot">
          <button class="quick-back-jobs" id="quick-back-jobs" type="button">Back to Jobs List</button>
        </div>
      </form>
    </section>
    </div>
    <div id="usage-panel" hidden>
      <section class="usage-section" id="usage-section">
        <div class="usage-head">
          <div class="usage-title">Session Usage</div>
          <div class="usage-sub">Token consumption and estimated cost per session · refreshes every 60s</div>
        </div>
        <div class="usage-table-wrap" id="usage-table-wrap">
          <div class="usage-loading">Loading usage data...</div>
        </div>
      </section>
    </div>
    <div id="live-panel" class="live-panel">
      <div id="live-list-view">
        <div class="live-inline-error" id="live-list-error" role="status" hidden></div>
        <section class="live-section" aria-labelledby="live-running-title">
          <h2 class="live-section-title" id="live-running-title">Running now</h2>
          <div class="live-entries" id="live-running">
            <div class="live-empty">Loading…</div>
          </div>
        </section>
        <section class="live-section" id="live-finished-section" aria-labelledby="live-finished-title" hidden>
          <h2 class="live-section-title" id="live-finished-title">Recently finished longjobs</h2>
          <div class="live-entries" id="live-finished"></div>
        </section>
      </div>
      <div id="live-detail-view" hidden>
        <div class="live-detail-head">
          <a class="live-back" id="live-back" href="#live" aria-label="Back to the list of runs">← Back</a>
          <div class="live-detail-info">
            <div class="live-detail-title" id="live-detail-title"></div>
            <div class="live-detail-meta" id="live-detail-meta"></div>
          </div>
        </div>
        <div class="live-note" id="live-history-note" hidden>Showing recent history only</div>
        <div class="live-events" id="live-events" role="log" aria-label="Run activity"></div>
        <div class="live-status" id="live-detail-status" role="status"></div>
        <button class="live-new-activity" id="live-new-activity" type="button" hidden>↓ New activity</button>
      </div>
    </div>
    <div id="chat-panel" class="chat-panel" hidden>
      <div id="chat-list-view" class="tc-list-pane">
        <div class="live-inline-error" id="chat-list-error" role="status" hidden></div>
        <nav id="chat-list" class="tc-list" aria-label="Chats">
          <div class="live-empty">Loading…</div>
        </nav>
      </div>
      <div id="chat-none-view" class="tc-none" hidden>Pick a chat on the left</div>
      <div id="chat-topic-view" class="tc-topic-pane" hidden>
        <div class="tc-head" id="chat-topic-head">
          <div class="tc-head-row">
            <a class="live-back" id="chat-topic-back" href="#chat" aria-label="Back to the list of chats">← Back<span class="tc-unread tc-back-unread" id="chat-topic-back-unread" hidden></span></a>
            <div class="live-detail-info">
              <div class="live-detail-title" id="chat-topic-title"></div>
              <div class="tc-head-sub" id="chat-topic-subtitle"></div>
            </div>
          </div>
          <a class="tc-run-banner" id="chat-topic-run" href="#live" hidden></a>
          <details class="tc-jobs" id="chat-topic-jobs" hidden>
            <summary class="tc-jobs-sum" id="chat-topic-jobs-sum"></summary>
            <div class="tc-jobs-list" id="chat-topic-jobs-list"></div>
          </details>
        </div>
        <div class="tc-scroll" id="chat-topic-scroll" tabindex="-1">
          <div class="tc-older" id="chat-topic-older" hidden></div>
          <div class="tc-messages" id="chat-topic-messages" role="log" aria-label="Chat history"></div>
          <div class="tc-messages tc-outbox" id="chat-topic-outbox" role="status" aria-label="Messages being sent" hidden></div>
          <div class="live-status" id="chat-topic-status" role="status"></div>
        </div>
        <div class="tc-new-anchor"><button class="live-new-activity tc-new" id="chat-topic-new" type="button" hidden>↓ New messages</button></div>
        <div class="tc-turnbar" id="chat-topic-turnbar" hidden>
          <div class="tc-turn-text" id="chat-topic-turn-text" role="status"></div>
          <button class="tc-stop" id="chat-topic-stop" type="button" hidden>Stop</button>
        </div>
        <form class="tc-composer" id="chat-topic-form" hidden>
          <div class="tc-composer-error" id="chat-topic-form-error" role="alert" hidden></div>
          <div class="chat-form">
            <textarea id="chat-topic-input" class="chat-input tc-input" placeholder="Message" aria-label="Message to this topic" rows="1" autocomplete="off"></textarea>
            <button id="chat-topic-send" class="chat-send" type="submit">Send</button>
          </div>
        </form>
      </div>
      <div id="chat-web-view" class="chat-web" hidden>
        <div class="tc-web-head">
          <a class="live-back" id="chat-web-back" href="#chat" aria-label="Back to the list of chats">← Back</a>
          <div class="live-detail-info">
            <div class="live-detail-title">Web chat</div>
            <div class="tc-head-sub">Global session</div>
          </div>
          <a class="tc-web-history" id="chat-web-history" href="#chat/web/history">History</a>
        </div>
        <div id="chat-messages" class="chat-messages"></div>
        <div class="chat-input-area">
          <form id="chat-form" class="chat-form">
            <input
              type="file"
              id="chat-file-input"
              multiple
              style="display:none"
              accept="text/plain,text/html,text/css,text/javascript,text/typescript,text/x-python,text/csv,text/xml,text/markdown,application/json,application/yaml,application/toml,image/jpeg,image/png,image/gif,image/webp,.js,.ts,.py,.json,.yaml,.yml,.md,.txt,.csv,.xml,.sh,.sql,.toml,.ini,.env,.log"
            />
            <textarea
              id="chat-input"
              class="chat-input"
              placeholder="Message Claude..."
              rows="1"
              autocomplete="off"
            ></textarea>
            <div id="chat-attachments" class="chat-attachments" hidden></div>
            <button id="chat-attach" class="chat-attach" type="button" title="Attach files">📎</button>
            <button id="chat-cancel" class="chat-cancel" type="button" hidden>Cancel</button>
            <button id="chat-send" class="chat-send" type="submit">Send</button>
          </form>
        </div>
      </div>
    </div>
  </main>

  <div class="dock-shell">
    <aside class="side-bubble" id="jobs-bubble" aria-live="polite">
      <div class="side-icon">🗂️</div>
      <div class="side-value">-</div>
      <div class="side-label">Jobs</div>
    </aside>
    <footer class="dock" id="dock" aria-live="polite">
      <div class="pill">Connecting...</div>
    </footer>
    <aside class="side-bubble" id="uptime-bubble" aria-live="polite">
      <div class="side-icon">⏱️</div>
      <div class="side-value">-</div>
      <div class="side-label">Uptime</div>
    </aside>
  </div>

  <script>
${pageScript}
  </script>
</body>
</html>`;
  return decodeUnicodeEscapes(html);
}
