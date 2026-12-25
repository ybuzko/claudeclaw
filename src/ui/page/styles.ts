export const pageStyles = String.raw`    :root {
      --bg-top: #2a4262;
      --bg-bottom: #0d1828;
      --bg-spot-a: #7fb8ff3d;
      --bg-spot-b: #95d1ff38;
      --text: #f0f4fb;
      --muted: #a8b4c5;
      --panel: #0b1220aa;
      --border: #d8e4ff1f;
      --accent: #9be7ff;
      --good: #67f0b5;
      --bad: #ff7f7f;
      --warn: #ffc276;
    }

    * { box-sizing: border-box; }
    [hidden] { display: none !important; }

    html, body {
      width: 100%;
      min-height: 100%;
      margin: 0;
    }

    body {
      font-family: "Space Grotesk", system-ui, sans-serif;
      color: var(--text);
      background:
        radial-gradient(1400px 700px at 15% -10%, var(--bg-spot-a), transparent 60%),
        radial-gradient(900px 500px at 85% 10%, var(--bg-spot-b), transparent 65%),
        linear-gradient(180deg, var(--bg-top) 0%, var(--bg-bottom) 100%);
      overflow-x: hidden;
      overflow-y: auto;
      position: relative;
      transition: background 320ms ease;
    }

    body.day-mode {
      --bg-top: #2a4262;
      --bg-bottom: #0d1828;
      --bg-spot-a: #7fb8ff3d;
      --bg-spot-b: #95d1ff38;
    }

    body.night-mode {
      --bg-top: #101b2a;
      --bg-bottom: #02040a;
      --bg-spot-a: #3557822b;
      --bg-spot-b: #4a7ab42a;
    }

    body.night-mode .message {
      color: #d2ddef;
      font-family: "JetBrains Mono", monospace;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }

    .grain {
      position: fixed;
      inset: 0;
      pointer-events: none;
      opacity: 0.08;
      background-image: radial-gradient(#fff 0.5px, transparent 0.5px);
      background-size: 3px 3px;
      animation: drift 16s linear infinite;
    }

    @keyframes drift {
      from { transform: translateY(0); }
      to { transform: translateY(-12px); }
    }

    .stage {
      min-height: 100vh;
      display: grid;
      justify-items: center;
      align-items: start;
      padding: 64px 16px 120px;
      position: relative;
      z-index: 1;
    }

    .hero {
      text-align: center;
      width: min(820px, 100%);
      animation: rise 700ms ease-out both;
    }

    .logo-art {
      width: 12ch;
      margin: 0 auto 18px;
      transform: translateX(-0.75ch);
      color: #dbe7ff;
      filter: drop-shadow(0 8px 20px #00000040);
    }
    .logo-top {
      display: flex;
      justify-content: center;
      align-items: center;
      gap: 8ch;
      font-size: 18px;
      line-height: 1.1;
      margin-bottom: 2px;
      transform: translateX(1.35ch);
    }
    .logo-body {
      margin: 0;
      white-space: pre;
      font-family: "JetBrains Mono", monospace;
      font-size: 20px;
      letter-spacing: 0;
      line-height: 1.08;
      text-align: left;
    }
    .typewriter {
      margin: 6px 0 14px;
      min-height: 1.4em;
      font-family: "JetBrains Mono", monospace;
      font-size: clamp(0.9rem, 1.8vw, 1.05rem);
      color: #c8d6ec;
      letter-spacing: 0.02em;
    }
    .typewriter::after {
      content: "";
      display: inline-block;
      width: 0.62ch;
      height: 1.05em;
      margin-left: 0.18ch;
      vertical-align: -0.12em;
      background: #c8d6ec;
      animation: caret 1s step-end infinite;
    }

    @keyframes caret {
      0%, 49% { opacity: 1; }
      50%, 100% { opacity: 0; }
    }

    @keyframes rise {
      from { opacity: 0; transform: translateY(18px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .time {
      display: block;
      width: 100%;
      font-family: "Fraunces", serif;
      font-size: clamp(4.2rem, 15vw, 10rem);
      line-height: 0.95;
      letter-spacing: -0.04em;
      font-variant-numeric: tabular-nums;
      text-align: center;
      text-shadow: 0 10px 35px #00000055;
      transition: text-shadow 280ms ease;
    }

    .time.ms-pulse {
      text-shadow: 0 10px 40px #7dc5ff4d;
    }

    .date {
      margin-top: 14px;
      font-size: clamp(1rem, 2.4vw, 1.3rem);
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--muted);
      font-weight: 500;
    }

    .message {
      margin-top: 28px;
      font-size: clamp(1rem, 2.1vw, 1.35rem);
      color: #e4ecf8;
      font-weight: 500;
    }
    .quick-job {
      margin: 20px auto 0;
      width: min(720px, 100%);
      padding: 14px;
      border: 1px solid #ffffff22;
      border-radius: 16px;
      background:
        radial-gradient(120% 100% at 100% 0%, #7dc5ff1a, transparent 55%),
        linear-gradient(180deg, #0e1a2a88 0%, #0a1220a8 100%);
      backdrop-filter: blur(6px);
      box-shadow: 0 14px 34px #00000045;
      display: grid;
      gap: 12px;
      text-align: left;
    }
    .quick-job-head {
      display: grid;
      gap: 3px;
    }
    .quick-job-head-row {
      display: flex;
      justify-content: space-between;
      align-items: start;
      gap: 10px;
    }
    .quick-job-title {
      font-family: "Fraunces", serif;
      font-size: clamp(1.1rem, 2.2vw, 1.4rem);
      letter-spacing: 0.01em;
      color: #f4f8ff;
      line-height: 1.1;
    }
    .quick-job-sub {
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #c9daef;
      letter-spacing: 0.03em;
      text-transform: uppercase;
    }
    .quick-jobs-next {
      margin-top: 6px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #9fd6ff;
      letter-spacing: 0.03em;
    }
    .quick-job-grid {
      display: grid;
      grid-template-columns: minmax(220px, 260px) minmax(0, 1fr);
      gap: 10px;
      align-items: stretch;
    }
    .quick-field {
      border: 1px solid #ffffff1c;
      border-radius: 12px;
      background: #0c1624a6;
      padding: 10px;
      display: grid;
      gap: 8px;
    }
    .quick-label {
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #bfd4ef;
    }
    .quick-input,
    .quick-prompt,
    .quick-submit {
      border: 0;
      font-family: "JetBrains Mono", monospace;
      font-size: 13px;
      color: #eef4ff;
      background: transparent;
    }
    .quick-input {
      height: 42px;
      width: 100%;
      padding: 0 11px;
      border-radius: 10px;
      border: 1px solid #ffffff2e;
      background: #ffffff09;
      appearance: textfield;
      -moz-appearance: textfield;
    }
    .quick-input::-webkit-outer-spin-button,
    .quick-input::-webkit-inner-spin-button {
      -webkit-appearance: none;
      margin: 0;
    }
    .quick-input-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 42px;
      padding: 0 6px 0 11px;
      border-radius: 10px;
      border: 1px solid #ffffff2e;
      background: #ffffff09;
    }
    .quick-input-wrap .quick-input {
      height: 100%;
      flex: 1 1 auto;
      min-width: 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      padding: 0;
    }
    .quick-input:focus-visible,
    .quick-prompt:focus-visible {
      outline: 1px solid #7dc5ff88;
      outline-offset: 1px;
    }
    .quick-input-wrap:focus-within {
      outline: 1px solid #7dc5ff88;
      outline-offset: 1px;
    }
    .quick-input-wrap .quick-input:focus-visible {
      outline: none;
    }
    .quick-time-buttons {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .quick-add {
      height: 27px;
      padding: 0 10px;
      border: 1px solid #ffffff2c;
      border-radius: 999px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.03em;
      color: #daebff;
      background: #ffffff12;
      cursor: pointer;
      transition: background 0.16s ease, transform 0.16s ease, border-color 0.16s ease;
    }
    .quick-add:hover {
      background: #ffffff22;
      border-color: #ffffff44;
      transform: translateY(-1px);
    }
    .quick-preview {
      min-height: 1.2em;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #a8f1ca;
    }
    .quick-check {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: fit-content;
      min-height: 29px;
      padding: 0 12px;
      border: 1px solid #ff7f7f55;
      border-radius: 999px;
      background: #34181855;
      color: #ff9b9b;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      cursor: pointer;
      transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease, transform 0.16s ease;
      user-select: none;
    }
    .quick-check-inline {
      position: static;
      min-height: 28px;
      padding: 0 10px;
      flex: 0 0 auto;
    }
    .quick-check:hover {
      transform: translateY(-1px);
    }
    .quick-check-inline:hover {
      transform: none;
    }
    .quick-check:has(input:checked) {
      background: #11342455;
      border-color: #67f0b560;
      color: #67f0b5;
    }
    .quick-check input {
      position: absolute;
      opacity: 0;
      pointer-events: none;
    }
    .quick-check:focus-within {
      outline: 1px solid #7dc5ff88;
      outline-offset: 2px;
    }
    .quick-prompt {
      width: 100%;
      min-height: 106px;
      padding: 10px 11px;
      resize: vertical;
      border: 1px solid #ffffff2e;
      border-radius: 10px;
      background: #ffffff09;
      line-height: 1.4;
    }
    .quick-prompt-meta {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      align-items: center;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #c3d6ef;
    }
    .quick-job-actions {
      display: grid;
      grid-template-columns: 170px minmax(0, 1fr);
      gap: 10px;
      align-items: center;
    }
    .quick-submit {
      height: 42px;
      width: 100%;
      cursor: pointer;
      border-radius: 999px;
      border: 1px solid #3cb87980;
      background: linear-gradient(180deg, #1f6f47d4 0%, #18563ace 100%);
      color: #c8f8de;
      font-weight: 600;
      transition: transform 0.16s ease, filter 0.16s ease, opacity 0.16s ease;
    }
    .quick-submit:hover {
      transform: translateY(-1px);
      filter: brightness(1.06);
    }
    .quick-submit:disabled {
      opacity: 0.72;
      cursor: wait;
      transform: none;
      filter: none;
    }
    .quick-status {
      min-height: 1.2em;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #cde0f7;
      opacity: 0.95;
    }
    .quick-open-create,
    .quick-back-jobs {
      height: 33px;
      padding: 0 12px;
      border: 1px solid #ffffff2c;
      border-radius: 999px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.03em;
      color: #daebff;
      background: #ffffff12;
      cursor: pointer;
      transition: background 0.16s ease, transform 0.16s ease, border-color 0.16s ease;
    }
    .quick-open-create:hover,
    .quick-back-jobs:hover {
      background: #ffffff22;
      border-color: #ffffff44;
      transform: translateY(-1px);
    }
    .quick-form-foot {
      border-top: 1px solid #ffffff1a;
      padding-top: 10px;
      display: flex;
      justify-content: flex-end;
    }
    .quick-jobs-list {
      display: grid;
      gap: 6px;
      max-height: 170px;
      overflow: auto;
      padding-right: 4px;
    }
    .quick-jobs-list-main {
      max-height: 280px;
    }
    .quick-job-item {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 10px;
      padding: 8px 10px;
      border: 1px solid #ffffff1d;
      border-radius: 10px;
      background: #0b1422a8;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
    }
    .quick-job-item-main {
      min-width: 0;
      display: grid;
      gap: 4px;
    }
    .quick-job-line {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-width: 0;
      border: 0;
      padding: 0;
      margin: 0;
      background: transparent;
      width: 100%;
      text-align: left;
      color: inherit;
      cursor: pointer;
    }
    .quick-job-item-time {
      color: #bde8ff;
      white-space: nowrap;
    }
    .quick-job-item-name {
      color: #d8e4f7;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      text-align: left;
    }
    .quick-job-item-cooldown {
      color: #a8f1ca;
      white-space: nowrap;
    }
    .quick-job-item-details {
      border-top: 1px solid #ffffff17;
      margin-top: 2px;
      padding-top: 8px;
      display: grid;
      gap: 6px;
      color: #c7d8ee;
    }
    .quick-job-prompt-full {
      margin: 0;
      padding: 8px;
      border-radius: 8px;
      background: #070f1a;
      border: 1px solid #ffffff14;
      color: #e4eefb;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 180px;
      overflow: auto;
    }
    .quick-job-delete {
      align-self: center;
      height: 28px;
      padding: 0 10px;
      border: 1px solid #ff7f7f40;
      border-radius: 999px;
      font-family: "JetBrains Mono", monospace;
      font-size: 10px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #ffadad;
      background: #3a141455;
      cursor: pointer;
      transition: background 0.16s ease, transform 0.16s ease, border-color 0.16s ease;
    }
    .quick-job-delete:hover {
      background: #4d191970;
      border-color: #ff8f8f6b;
      transform: translateY(-1px);
    }
    .quick-job-delete:disabled {
      opacity: 0.65;
      cursor: wait;
      transform: none;
    }
    .quick-jobs-empty {
      padding: 8px 10px;
      border: 1px dashed #ffffff22;
      border-radius: 10px;
      color: #b8cae3;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
    }
    .quick-view-hidden {
      display: none;
    }
    .settings-btn {
      position: fixed;
      top: 52px;
      right: 18px;
      z-index: 5;
      border: 1px solid #ffffff2a;
      background: #0b1220c7;
      color: #dce7f8;
      backdrop-filter: blur(8px);
      border-radius: 999px;
      font-family: "JetBrains Mono", monospace;
      font-size: 12px;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      padding: 10px 14px;
      cursor: pointer;
      transition: transform 0.16s ease, background 0.16s ease, border-color 0.16s ease;
    }
    .settings-btn:hover {
      transform: translateY(-1px);
      background: #122038d0;
      border-color: #ffffff45;
    }
    .repo-cta {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: 5;
      height: 34px;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 0 12px;
      border-radius: 0;
      text-decoration: none;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #f1f6ff;
      background: linear-gradient(180deg, #ffffff18, #ffffff0d);
      backdrop-filter: blur(6px);
      border-bottom: 1px solid #ffffff22;
      animation: ctaEnter 420ms ease-out both;
      transition: background 0.18s ease;
    }
    .repo-cta:hover {
      background: linear-gradient(180deg, #ffffff22, #ffffff12);
    }
    .repo-text {
      opacity: 0.92;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .repo-star {
      color: #ffe08f;
      animation: starPulse 1.8s ease-in-out infinite;
    }
    @keyframes ctaEnter {
      from { opacity: 0; transform: translateY(-6px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes starPulse {
      0%, 100% { opacity: 0.78; }
      50% { opacity: 1; }
    }
    .settings-modal {
      position: fixed;
      top: 94px;
      right: 18px;
      width: min(320px, calc(100vw - 36px));
      z-index: 6;
      border: 1px solid #d8e4ff20;
      border-radius: 14px;
      background: #0b1220b8;
      backdrop-filter: blur(10px);
      box-shadow: 0 18px 36px #0000005a;
      padding: 12px;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translateY(-8px) scale(0.98);
      transition: opacity 0.2s ease, transform 0.2s ease, visibility 0s linear 0.2s;
    }
    .settings-modal.open {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translateY(0) scale(1);
      transition: opacity 0.2s ease, transform 0.2s ease, visibility 0s linear 0s;
    }
    .settings-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-family: "JetBrains Mono", monospace;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #9eb5d6;
      margin-bottom: 6px;
    }
    .settings-close {
      border: none;
      background: transparent;
      color: #9eb5d6;
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      padding: 0 2px;
    }
    .setting-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 2px;
      border-top: 1px solid #ffffff12;
    }
    .settings-stack {
      display: flex;
      flex-direction: column;
      gap: 0;
    }
    .setting-main {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      min-width: 0;
    }
    .setting-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .settings-label {
      display: flex;
      align-items: center;
      gap: 8px;
      color: #c8d4e8;
      font-family: "JetBrains Mono", monospace;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    .settings-meta {
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #9eb5d6;
      opacity: 0.9;
      letter-spacing: 0.03em;
    }
    .hb-toggle {
      border: 1px solid #ffffff2a;
      background: transparent;
      color: #dce7f8;
      border-radius: 999px;
      min-width: 92px;
      padding: 7px 10px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      cursor: pointer;
      transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease, transform 0.16s ease, opacity 0.16s ease;
    }
    .hb-toggle:hover {
      transform: translateY(-1px);
    }
    .hb-toggle:disabled {
      cursor: wait;
      opacity: 0.72;
      transform: none;
    }
    .hb-toggle.on {
      background: #11342455;
      border-color: #67f0b560;
      color: #67f0b5;
    }
    .hb-toggle.off {
      background: #34181855;
      border-color: #ff7f7f55;
      color: #ff9b9b;
    }
    .hb-config {
      border: 1px solid #ffffff2a;
      background: #ffffff0f;
      color: #dce7f8;
      border-radius: 999px;
      min-width: 92px;
      padding: 7px 10px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      cursor: pointer;
      transition: background 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
    }
    .hb-config:hover {
      transform: translateY(-1px);
      background: #ffffff1d;
      border-color: #ffffff42;
    }
    .hb-card {
      width: min(700px, 100%);
      border: 1px solid #d8e4ff20;
      border-radius: 16px;
      background: #0b1220f2;
      box-shadow: 0 20px 44px #00000066;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .hb-form {
      padding: 14px;
      display: grid;
      gap: 12px;
    }
    .hb-field {
      display: grid;
      gap: 6px;
    }
    .hb-label {
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #bfd4ef;
    }
    .hb-input,
    .hb-textarea {
      width: 100%;
      border-radius: 10px;
      border: 1px solid #ffffff2e;
      background: #ffffff09;
      color: #eef4ff;
      font-family: "JetBrains Mono", monospace;
      font-size: 13px;
      padding: 10px 11px;
    }
    .hb-textarea {
      min-height: 190px;
      resize: vertical;
      line-height: 1.4;
    }
    .hb-input:focus-visible,
    .hb-textarea:focus-visible {
      outline: 1px solid #7dc5ff88;
      outline-offset: 1px;
    }
    .hb-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      border-top: 1px solid #ffffff12;
      padding-top: 12px;
      flex-wrap: wrap;
    }
    .hb-status {
      min-height: 1.2em;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #cde0f7;
      opacity: 0.95;
    }
    .hb-buttons {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .hb-btn {
      height: 34px;
      padding: 0 14px;
      border-radius: 999px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.03em;
      cursor: pointer;
      transition: transform 0.16s ease, filter 0.16s ease, opacity 0.16s ease, background 0.16s ease, border-color 0.16s ease;
    }
    .hb-btn:hover {
      transform: translateY(-1px);
    }
    .hb-btn:disabled {
      opacity: 0.7;
      cursor: wait;
      transform: none;
      filter: none;
    }
    .hb-btn.ghost {
      border: 1px solid #ffffff2c;
      background: #ffffff10;
      color: #daebff;
    }
    .hb-btn.solid {
      border: 1px solid #3cb87980;
      background: linear-gradient(180deg, #1f6f47d4 0%, #18563ace 100%);
      color: #c8f8de;
      font-weight: 600;
    }
    .hb-btn.solid:hover {
      filter: brightness(1.06);
    }
    .info-modal {
      position: fixed;
      inset: 0;
      z-index: 7;
      display: grid;
      place-items: center;
      background: #02050db0;
      padding: 18px;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transition: opacity 0.18s ease, visibility 0s linear 0.18s;
    }
    .info-modal.open {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transition: opacity 0.18s ease, visibility 0s linear 0s;
    }
    .info-card {
      width: min(980px, 100%);
      max-height: min(82vh, 900px);
      border: 1px solid #d8e4ff20;
      border-radius: 16px;
      background: #0b1220f2;
      box-shadow: 0 20px 44px #00000066;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .info-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 14px;
      border-bottom: 1px solid #ffffff12;
      font-family: "JetBrains Mono", monospace;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: #b8c9e5;
      font-size: 12px;
    }
    .info-body {
      padding: 10px 14px 14px;
      overflow: auto;
      display: grid;
      gap: 10px;
      scrollbar-width: thin;
      scrollbar-color: #7fa6d5 #091222;
    }
    .info-section {
      border: 1px solid #ffffff14;
      border-radius: 10px;
      overflow: visible;
      background: #0a1321;
    }
    .info-title {
      padding: 8px 10px;
      border-bottom: 1px solid #ffffff12;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #9db4d6;
    }
    .info-json {
      margin: 0;
      padding: 10px;
      max-height: none;
      min-height: 0;
      overflow: visible;
      display: block;
      white-space: pre;
      font-family: "JetBrains Mono", monospace;
      font-size: 12px;
      color: #d7e3f5;
      background: #060d18;
      line-height: 1.5;
      overscroll-behavior: auto;
    }
    .info-body::-webkit-scrollbar {
      width: 10px;
      height: 10px;
    }
    .info-body::-webkit-scrollbar-track {
      background: #091222;
      border-radius: 999px;
    }
    .info-body::-webkit-scrollbar-thumb {
      background: linear-gradient(180deg, #93c6ff, #668ebf);
      border-radius: 999px;
      border: 2px solid #091222;
    }
    .info-body::-webkit-scrollbar-thumb:hover {
      background: linear-gradient(180deg, #a9d4ff, #789fce);
    }

    .dock-shell {
      position: fixed;
      left: 50%;
      bottom: 24px;
      transform: translateX(-50%);
      width: min(1140px, calc(100% - 24px));
      display: grid;
      grid-template-columns: 84px minmax(0, 1fr) 84px;
      gap: 12px;
      align-items: center;
      z-index: 2;
    }

    .dock {
      width: 100%;
      padding: 6px 8px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: nowrap;
      gap: 0;
      border-radius: 26px;
      border: 0;
      background: #ffffff08;
      backdrop-filter: blur(10px);
      box-shadow: none;
    }

    .pill {
      min-height: 54px;
      flex: 1 1 0;
      padding: 8px 10px;
      border-radius: 0;
      border: 0;
      border-right: 0;
      background: transparent;
      color: #e7f0ff;
      font-size: 12px;
      letter-spacing: 0.01em;
      font-family: "JetBrains Mono", monospace;
      display: grid;
      align-content: center;
      justify-items: center;
      gap: 3px;
    }
    .pill:last-child {
      border-right: 0;
    }
    .side-bubble {
      width: 74px;
      height: 74px;
      border-radius: 999px;
      background: #ffffff08;
      backdrop-filter: blur(10px);
      display: grid;
      place-items: center;
      text-align: center;
      font-family: "JetBrains Mono", monospace;
      color: #eef4ff;
      line-height: 1.1;
      padding: 8px;
    }
    .side-icon {
      font-size: 13px;
      opacity: 0.85;
    }
    .side-value {
      font-size: 13px;
      font-weight: 600;
      margin-top: 2px;
    }
    .side-label {
      font-size: 10px;
      opacity: 0.75;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      margin-top: 2px;
    }
    .pill-label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #d6e2f5;
      opacity: 0.75;
    }
    .pill-icon {
      width: 14px;
      min-width: 14px;
      text-align: center;
      font-size: 11px;
      line-height: 1;
      opacity: 0.9;
    }
    .pill-value {
      font-size: 12px;
      color: #f3f7ff;
      font-weight: 500;
      text-shadow: none;
    }

    .pill.ok { border-color: #67f0b542; }
    .pill.ok .pill-value { color: #8bf7c6; }
    .pill.warn { border-color: #ffc27652; }
    .pill.warn .pill-value { color: #ffd298; }
    .pill.bad { border-color: #ff7f7f47; }
    .pill.bad .pill-value { color: #ffacac; }

    /* ── Tab navigation ── */
    .tab-nav {
      display: flex;
      gap: 6px;
      justify-content: center;
      margin-bottom: 28px;
      background: #ffffff08;
      backdrop-filter: blur(8px);
      border: 1px solid #ffffff14;
      border-radius: 999px;
      padding: 4px;
      width: fit-content;
      margin-left: auto;
      margin-right: auto;
    }
    .tab-btn {
      height: 32px;
      padding: 0 18px;
      border: 1px solid transparent;
      border-radius: 999px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #a8b8d0;
      background: transparent;
      cursor: pointer;
      transition: background 0.18s ease, color 0.18s ease, border-color 0.18s ease;
    }
    .tab-btn:hover {
      color: #d6e6f8;
      background: #ffffff10;
    }
    .tab-btn-active {
      background: #0e2040cc;
      border-color: #ffffff22;
      color: #eef4ff;
    }

    /* ── Chat panel ── */
    .chat-panel {
      width: min(100%, 860px);
      min-width: 0;
      text-align: left;
      font-size: 15px;
      line-height: 1.45;
    }
    .chat-web {
      display: flex;
      flex-direction: column;
      height: calc(100svh - 190px);
      min-height: 360px;
      border: 1px solid #ffffff22;
      border-radius: 16px;
      background:
        radial-gradient(120% 100% at 100% 0%, #7dc5ff12, transparent 55%),
        linear-gradient(180deg, #0e1a2a88 0%, #0a1220a8 100%);
      backdrop-filter: blur(6px);
      box-shadow: 0 14px 34px #00000045;
      overflow: hidden;
    }
    .chat-messages {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 16px;
      scrollbar-width: thin;
      scrollbar-color: #7fa6d5 #091222;
    }
    .chat-messages::-webkit-scrollbar {
      width: 6px;
    }
    .chat-messages::-webkit-scrollbar-track {
      background: transparent;
    }
    .chat-messages::-webkit-scrollbar-thumb {
      background: #3a5a80;
      border-radius: 999px;
    }
    .chat-empty {
      margin: auto;
      text-align: center;
      font-family: "JetBrains Mono", monospace;
      font-size: 12px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #5a7a9a;
      padding: 40px 20px;
    }
    .chat-msg {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-width: 88%;
      animation: rise 200ms ease-out both;
    }
    .chat-msg-user {
      align-self: flex-end;
      align-items: flex-end;
    }
    .chat-msg-assistant {
      align-self: flex-start;
      align-items: flex-start;
    }
    .chat-msg-role {
      font-family: "JetBrains Mono", monospace;
      font-size: 10px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      opacity: 0.55;
      padding: 0 4px;
    }
    .chat-msg-text {
      padding: 10px 14px;
      border-radius: 14px;
      font-family: "JetBrains Mono", monospace;
      font-size: 13px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .chat-msg-user .chat-msg-text {
      background: linear-gradient(135deg, #1a4a7a, #0f3060);
      border: 1px solid #2a6aaa44;
      color: #d8eeff;
      border-bottom-right-radius: 4px;
    }
    .chat-msg-assistant .chat-msg-text {
      background: #0b1828cc;
      border: 1px solid #ffffff18;
      color: #e4eefb;
      border-bottom-left-radius: 4px;
    }
    .chat-msg-streaming .chat-msg-text::after {
      content: "▋";
      display: inline-block;
      color: var(--accent);
      animation: caret 0.8s step-end infinite;
      margin-left: 2px;
    }
    .chat-input-area {
      flex-shrink: 0;
      padding: 10px 12px 12px;
      border-top: 1px solid #ffffff12;
      background: #080f1c66;
    }
    .chat-form {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 8px;
      border: 1px solid #ffffff2e;
      border-radius: 14px;
      background: #ffffff09;
      padding: 8px 8px 8px 12px;
      transition: border-color 0.18s ease;
    }
    .chat-form:focus-within {
      border-color: #7dc5ff55;
    }
    .chat-input {
      flex: 1;
      border: 0;
      background: transparent;
      color: #eef4ff;
      font-family: "JetBrains Mono", monospace;
      font-size: 13px;
      line-height: 1.5;
      resize: none;
      max-height: 160px;
      overflow-y: auto;
      padding: 2px 0;
      scrollbar-width: thin;
      scrollbar-color: #3a5a80 transparent;
    }
    .chat-input::placeholder {
      color: #4a6a8a;
    }
    .chat-input:focus {
      outline: none;
    }
    .chat-send,
    .chat-cancel {
      flex-shrink: 0;
      height: 34px;
      padding: 0 14px;
      border-radius: 999px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      letter-spacing: 0.03em;
      line-height: 1;
      white-space: nowrap;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.16s ease, filter 0.16s ease, opacity 0.16s ease, background 0.16s ease, border-color 0.16s ease;
    }
    .chat-send {
      border: 1px solid #3cb87980;
      background: linear-gradient(180deg, #1f6f47d4 0%, #18563ace 100%);
      color: #c8f8de;
      font-weight: 600;
    }
    .chat-send:hover {
      transform: translateY(-1px);
      filter: brightness(1.06);
    }
    .chat-send:disabled {
      opacity: 0.45;
      cursor: not-allowed;
      transform: none;
      filter: none;
    }
    .chat-cancel {
      border: 1px solid #ff7f7f55;
      background: #34181855;
      color: #ff9b9b;
    }
    .chat-cancel:hover {
      transform: translateY(-1px);
      background: #4d191970;
      border-color: #ff9b9b66;
    }
    .chat-msg-elapsed {
      font-family: "JetBrains Mono", monospace;
      font-size: 10px;
      letter-spacing: 0.04em;
      color: #5a8aaa;
      padding: 2px 4px;
      margin-top: 2px;
    }
    .chat-msg-background {
      font-family: "JetBrains Mono", monospace;
      font-size: 10px;
      letter-spacing: 0.04em;
      color: #7a9aba;
      padding: 2px 4px;
      margin-top: 4px;
      animation: caret 2s step-end infinite;
    }
    .chat-msg-agent {
      align-self: center;
      max-width: 90%;
      background: rgba(90, 130, 170, 0.08);
      border: 1px solid rgba(90, 130, 170, 0.25);
      border-radius: 8px;
      padding: 6px 12px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #7aaac8;
      letter-spacing: 0.02em;
    }
    .chat-msg-agent-running {
      color: #8ac0e8;
      border-color: rgba(100, 160, 200, 0.4);
    }
    .chat-msg-agent-done {
      color: #5a9a7a;
      border-color: rgba(90, 154, 122, 0.35);
      background: rgba(90, 154, 122, 0.06);
    }
    .chat-agent-spinner {
      opacity: 0.6;
      animation: caret 1.2s step-end infinite;
    }

    @media (max-width: 640px) {
      .stage {
        padding-top: 50px;
        padding-bottom: 160px;
      }
      .repo-cta {
        font-size: 10px;
        height: 30px;
        gap: 7px;
      }
      .settings-btn {
        top: 42px;
      }
      .quick-job {
        margin-top: 14px;
        padding: 11px;
      }
      .quick-job-head-row {
        flex-direction: column;
      }
      .quick-job-grid,
      .quick-job-actions {
        grid-template-columns: 1fr;
      }
      .dock-shell {
        bottom: 14px;
        width: min(980px, calc(100% - 12px));
        grid-template-columns: 62px minmax(0, 1fr) 62px;
        gap: 8px;
      }
      .dock {
        border-radius: 18px;
        flex-wrap: wrap;
        gap: 4px 0;
      }
      .pill {
        font-size: 11px;
        min-height: 50px;
        flex: 1 1 50%;
        border-right: 0;
        border-bottom: 0;
      }
      .side-bubble {
        width: 62px;
        height: 62px;
        padding: 6px;
      }
      .side-value {
        font-size: 12px;
      }
      .side-label {
        font-size: 9px;
      }
      .pill:last-child,
      .pill:nth-last-child(2) {
        border-bottom: 0;
      }
    }


    /* ── File attachment UI ── */
    .chat-attach {
      flex-shrink: 0;
      height: 34px;
      width: 34px;
      padding: 0;
      border-radius: 999px;
      border: 1px solid #ffffff2a;
      background: #ffffff09;
      color: #c8d8f0;
      font-size: 15px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.16s ease, background 0.16s ease, border-color 0.16s ease, opacity 0.16s ease;
    }
    .chat-attach:hover {
      transform: translateY(-1px);
      background: #ffffff18;
      border-color: #ffffff44;
    }
    .chat-attach:disabled {
      opacity: 0.45;
      cursor: not-allowed;
      transform: none;
    }
    .chat-attachments {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 0 0 4px;
      width: 100%;
      flex-basis: 100%;
      border-bottom: 1px solid #ffffff14;
      margin-bottom: 2px;
    }
    .attach-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 8px 3px 10px;
      border-radius: 999px;
      background: #0e1e34cc;
      border: 1px solid #ffffff22;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #c8d8f0;
      max-width: 220px;
    }
    .attach-chip-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 150px;
    }
    .attach-chip-remove {
      flex-shrink: 0;
      border: none;
      background: transparent;
      color: #8aaccc;
      font-size: 14px;
      line-height: 1;
      padding: 0 2px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: color 0.14s ease;
    }
    .attach-chip-remove:hover {
      color: #ff9b9b;
    }
    .attach-warn {
      width: 100%;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: #ffc276;
      padding: 2px 4px;
    }

/* --- Usage section --- */
.usage-section {
  margin-top: 24px;
  border: 1px solid #ffffff22;
  border-radius: 16px;
  background:
    radial-gradient(120% 100% at 100% 0%, #7dc5ff1a, transparent 55%),
    linear-gradient(180deg, #0e1a2a88 0%, #0a1220a8 100%);
  backdrop-filter: blur(6px);
  box-shadow: 0 14px 34px #00000045;
  padding: 18px 20px;
}
.usage-head { margin-bottom: 14px; }
.usage-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--fg);
  letter-spacing: 0.03em;
  text-transform: uppercase;
}
.usage-sub { font-size: 11px; color: var(--fg-dim); margin-top: 2px; }
.usage-loading { font-size: 12px; color: var(--fg-dim); padding: 8px 0; }
.usage-table-wrap { overflow-x: auto; }
.usage-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.usage-th {
  text-align: left;
  color: var(--fg-dim);
  font-weight: 500;
  padding: 4px 10px 8px 0;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.usage-th-num { text-align: right; }
.usage-td {
  padding: 7px 10px 7px 0;
  border-bottom: 1px solid rgba(255,255,255,0.04);
  vertical-align: middle;
  white-space: nowrap;
}
.usage-td-num, .usage-td-turns { text-align: right; color: var(--fg-dim); font-variant-numeric: tabular-nums; }
.usage-td-label { color: var(--fg); font-weight: 500; max-width: 160px; overflow: hidden; text-overflow: ellipsis; }
.usage-td-age { color: var(--fg-dim); font-size: 11px; }
.usage-td-cost { min-width: 120px; }
.usage-cost-wrap { position: relative; height: 18px; display: flex; align-items: center; }
.usage-cost-bar {
  position: absolute; left: 0; top: 0; height: 100%;
  background: rgba(99, 179, 237, 0.18);
  border-radius: 3px;
  transition: width 0.3s ease;
}
.usage-cost-label { position: relative; padding-left: 6px; font-variant-numeric: tabular-nums; color: var(--fg); }

@media (max-width: 640px) {
  .tab-btn { padding: 0 12px; font-size: 10px; }
  .usage-table th:nth-child(2), .usage-table td:nth-child(2),
  .usage-table th:nth-child(3), .usage-table td:nth-child(3),
  .usage-table th:nth-child(4), .usage-table td:nth-child(4),
  .usage-table th:nth-child(5), .usage-table td:nth-child(5) { display: none; }
  .usage-td-label { max-width: 110px; }
  .usage-td-cost { min-width: 80px; }
}

/* --- Live (read-only running view) --- */
.live-panel {
  width: min(100%, 860px);
  min-width: 0;
  text-align: left;
  font-size: 15px;
  line-height: 1.45;
}
body.live-active .dock-shell { display: none; }
body.live-active .stage { padding-bottom: calc(96px + env(safe-area-inset-bottom, 0px)); }
body.live-detail .settings-btn { display: none; }

.live-section { margin-bottom: 22px; }
.live-section-title {
  margin: 0 0 10px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
}
.live-entries { display: grid; gap: 10px; }
.live-entry {
  display: block;
  min-height: 56px;
  padding: 12px 14px;
  border: 1px solid #ffffff22;
  border-radius: 14px;
  background: linear-gradient(180deg, #0e1a2a99 0%, #0a1220b8 100%);
  color: var(--text);
  text-decoration: none;
  transition: border-color 0.16s ease, background 0.16s ease;
  -webkit-tap-highlight-color: #9be7ff22;
}
.live-entry:hover { border-color: #ffffff45; }
.live-entry:focus-visible,
.live-back:focus-visible,
.live-more:focus-visible,
.live-new-activity:focus-visible,
.live-fold-sum:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.live-entry-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.live-entry-title {
  font-size: 16px;
  font-weight: 500;
  min-width: 0;
  overflow-wrap: anywhere;
}
.live-badge,
.live-exit {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid #ffffff2a;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  line-height: 1.4;
  color: #cfe0f5;
  background: #ffffff0d;
  white-space: nowrap;
}
.live-exit-ok { color: var(--good); border-color: #67f0b555; }
.live-exit-bad { color: var(--bad); border-color: #ff7f7f66; background: #ff7f7f14; }
.live-exit-none { color: var(--muted); }
.live-entry-meta,
.live-detail-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 12px;
  margin-top: 6px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12.5px;
  color: var(--muted);
}
.live-elapsed { color: var(--accent); font-variant-numeric: tabular-nums; }
.live-entry-cwd {
  margin-top: 6px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: #8d9bb0;
  overflow-wrap: anywhere;
}
.live-empty {
  padding: 22px 14px;
  border: 1px dashed #ffffff22;
  border-radius: 14px;
  text-align: center;
  font-size: 15px;
  color: var(--muted);
}
.live-inline-error {
  margin-bottom: 12px;
  padding: 8px 12px;
  border: 1px solid #ffc27652;
  border-radius: 10px;
  font-size: 14px;
  color: var(--warn);
  background: #ffc2760f;
  overflow-wrap: anywhere;
}

.live-detail-head {
  position: sticky;
  top: 34px;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 -8px 12px;
  padding: 8px;
  border: 1px solid #ffffff1c;
  border-radius: 14px;
  background: #0c1626f2;
  backdrop-filter: blur(8px);
}
/* Opaque strip above the sticky header so scrolled transcript text does not show through the top banner. */
.live-detail-head::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 100%;
  height: 48px;
  background: #060b14;
  pointer-events: none;
}
.live-back {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  min-width: 44px;
  padding: 0 14px;
  border: 1px solid #ffffff2a;
  border-radius: 999px;
  font-family: "JetBrains Mono", monospace;
  font-size: 14px;
  color: #dce7f8;
  background: #ffffff0d;
  text-decoration: none;
  white-space: nowrap;
}
.live-back:hover { background: #ffffff1a; }
.live-detail-info { min-width: 0; flex: 1 1 auto; }
.live-detail-title {
  font-size: 16px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.live-detail-meta { margin-top: 2px; font-size: 12px; }
.live-detail-meta .live-badge { padding: 0 7px; }
.live-st-running { color: var(--good); }
.live-st-ok { color: var(--good); }
.live-st-bad { color: var(--bad); }
.live-st-ended { color: var(--muted); }

.live-note,
.live-status {
  margin: 12px 0;
  text-align: center;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.live-status-wait { font-size: 14px; padding: 28px 0; }
.live-status-error { color: var(--warn); }
.live-status-end::before,
.live-status-end::after { content: " — "; opacity: 0.6; }
.live-status-live::before {
  content: "";
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-right: 7px;
  border-radius: 50%;
  background: var(--good);
  animation: livePulse 1.6s ease-in-out infinite;
}
@keyframes livePulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}

.live-events { display: block; min-width: 0; }
.live-ev {
  min-width: 0;
  margin: 0 0 10px;
}
.live-ev-sub {
  padding-left: 10px;
  border-left: 3px solid var(--live-agent, var(--accent));
}
.live-ev-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  min-height: 18px;
  margin-bottom: 3px;
}
.live-ev-time {
  margin-left: auto;
  flex-shrink: 0;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: #7f8da3;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.live-chip {
  max-width: 100%;
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--live-agent, var(--accent));
  font-size: 12px;
  line-height: 1.45;
  color: var(--live-agent, var(--accent));
  background: #ffffff0a;
  overflow-wrap: anywhere;
}
.live-ev-label {
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  letter-spacing: 0.04em;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.live-ev-label-error { color: var(--bad); font-weight: 500; }
.live-text {
  font-size: 15px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.live-pre {
  margin: 0;
  padding: 8px 10px;
  max-width: 100%;
  border: 1px solid #ffffff14;
  border-radius: 10px;
  background: #060c16b0;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 14px;
  line-height: 1.45;
  color: #d5dfee;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow-x: auto;
}
.live-ev-prompt .live-pre {
  border-color: #9be7ff40;
  background: #9be7ff12;
  font-family: "Space Grotesk", system-ui, sans-serif;
  font-size: 15px;
  color: var(--text);
}
.live-ev-prompt .live-ev-label { color: var(--accent); text-transform: uppercase; }
.live-ev-result { margin-left: 14px; margin-top: -4px; }
.live-ev-result .live-pre { color: #b9c6d8; }
.live-ev-error .live-pre { border-color: #ff7f7f66; background: #ff7f7f12; color: #ffd0d0; }
.live-more {
  display: inline-flex;
  align-items: center;
  min-height: 40px;
  margin-top: 2px;
  padding: 0 12px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  font-family: "JetBrains Mono", monospace;
  font-size: 14px;
  color: var(--accent);
  cursor: pointer;
}
.live-more:hover { background: #ffffff10; }
.live-quiet {
  margin-top: 3px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: #8d9bb0;
}
.live-fold { min-width: 0; }
.live-fold-sum {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 4px 10px;
  border: 1px solid #ffffff1c;
  border-radius: 10px;
  background: #ffffff09;
  cursor: pointer;
  list-style: none;
}
.live-fold-sum::-webkit-details-marker { display: none; }
.live-fold-sum::before {
  content: "▸";
  flex-shrink: 0;
  font-size: 12px;
  color: var(--muted);
}
.live-fold[open] > .live-fold-sum::before { content: "▾"; }
.live-fold[open] > .live-fold-sum { border-radius: 10px 10px 0 0; }
.live-fold[open] > .live-pre { border-top: 0; border-radius: 0 0 10px 10px; }
.live-tool-name {
  flex-shrink: 0;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: "JetBrains Mono", monospace;
  font-size: 14px;
  font-weight: 500;
  color: var(--accent);
}
.live-tool-summary {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: "JetBrains Mono", monospace;
  font-size: 14px;
  color: #c3cfdf;
}
.live-ev-thinking .live-fold-sum { border-style: dashed; }
.live-pre-think { font-style: italic; color: #aebbd0; }
.live-ev-thinkmark { margin-bottom: 6px; }
.live-thinkmark {
  font-size: 14px;
  font-style: italic;
  color: #8d9bb0;
}
.live-ev-system { text-align: center; }
.live-ev-system .live-ev-head { justify-content: center; }
.live-system {
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.live-new-activity {
  position: fixed;
  left: 50%;
  bottom: calc(18px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  z-index: 4;
  min-height: 44px;
  padding: 0 18px;
  border: 1px solid #9be7ff66;
  border-radius: 999px;
  background: #0e2040f2;
  color: var(--accent);
  font-family: "JetBrains Mono", monospace;
  font-size: 14px;
  box-shadow: 0 8px 24px #00000066;
  cursor: pointer;
}

/* Four tabs no longer fit beside the fixed Settings button on a phone: put the tab row below it. */
@media (max-width: 520px) {
  .stage { padding-top: 90px; }
}
@media (max-width: 640px) {
  .live-detail-head { top: 30px; margin-left: -6px; margin-right: -6px; }
  .live-ev-result { margin-left: 10px; }
}

/* --- Chats (topic list + open topic) --- */
/* The tab fills the window; the list and the chat scroll on their own. */
body.chat-active { overflow: hidden; }
body.chat-active .dock-shell,
body.chat-active .repo-cta { display: none; }
body.chat-active .settings-btn { top: 9px; right: 14px; padding: 9px 13px; }
body.chat-active .stage {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  height: 100vh;
  height: 100dvh;
  height: var(--tc-vh, 100dvh);
  min-height: 0;
  padding: 8px 14px calc(12px + env(safe-area-inset-bottom, 0px));
}
body.chat-active .tab-nav { flex-shrink: 0; margin-bottom: 0; }
body.chat-active .chat-panel {
  flex: 1 1 auto;
  display: flex;
  gap: 14px;
  width: 100%;
  min-height: 0;
}
.tc-list-pane { flex: 1 1 100%; min-width: 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 2px; }
.tc-topic-pane,
.tc-none,
body.chat-active .chat-web { flex: 1 1 0; min-width: 0; height: auto; min-height: 0; }
.tc-topic-pane {
  display: flex;
  flex-direction: column;
  border: 1px solid #ffffff22;
  border-radius: 16px;
  background: linear-gradient(180deg, #0e1a2a88 0%, #0a1220a8 100%);
  overflow: hidden;
}
.tc-none {
  display: grid;
  place-items: center;
  border: 1px dashed #ffffff22;
  border-radius: 16px;
  color: var(--muted);
  font-size: 15px;
}
.tc-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: 12px 16px; overflow-anchor: none; }
.tc-scroll:focus { outline: none; }
.tc-list-pane,
.tc-scroll { scrollbar-width: thin; scrollbar-color: #3a5a80 transparent; }
@media (min-width: 900px) {
  .tc-list-pane { flex: 0 0 clamp(290px, 27vw, 400px); }
  #chat-topic-back,
  #chat-web-back { display: none; }
}

.tc-list { display: grid; gap: 10px; min-width: 0; }
.tc-group-title { margin: 12px 0 0; }
.tc-group-title:first-child { margin-top: 0; }
.tc-row {
  display: block;
  min-width: 0;
  min-height: 64px;
  padding: 11px 14px;
  border: 1px solid #ffffff22;
  border-radius: 14px;
  background: linear-gradient(180deg, #0e1a2a99 0%, #0a1220b8 100%);
  color: var(--text);
  text-decoration: none;
  transition: border-color 0.16s ease;
  -webkit-tap-highlight-color: #9be7ff22;
}
.tc-row:hover { border-color: #ffffff45; }
.tc-row-open { border-color: #9be7ff99; background: linear-gradient(180deg, #16324fcc 0%, #10263fcc 100%); }
.tc-row-open:hover { border-color: #9be7ff; }
.tc-row-unread .tc-row-title { font-weight: 700; }
.tc-row-unread .tc-row-preview { color: #eef4ff; }
.tc-unread {
  flex-shrink: 0;
  align-self: center;
  min-width: 20px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent);
  color: #06121f;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  text-align: center;
}
.tc-back-unread { margin-left: 8px; }
.tc-row:focus-visible,
.tc-toggle:focus-visible,
.tc-older-btn:focus-visible,
.tc-run-banner:focus-visible,
.tc-jobs-sum:focus-visible,
.tc-web-history:focus-visible,
.tc-status-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.tc-row-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.tc-row-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 16px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tc-row-time {
  flex-shrink: 0;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.tc-row-preview {
  margin-top: 3px;
  font-size: 14px;
  color: #c3cfe0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tc-row-preview-none { color: #7f8da3; font-style: italic; }
.tc-row-who { font-family: "JetBrains Mono", monospace; font-size: 12px; color: var(--muted); }
.tc-row-who-user { color: var(--accent); }
.tc-row-who-injected { color: var(--warn); }
.tc-row-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 5px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: #8d9bb0;
}
.tc-row-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tc-busy {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border: 1px solid #67f0b566;
  border-radius: 999px;
  color: var(--good);
  background: #67f0b514;
  font-size: 12px;
  line-height: 1.4;
}
.tc-dot {
  flex-shrink: 0;
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--good);
  animation: livePulse 1.6s ease-in-out infinite;
}
.tc-toggle,
.tc-older-btn {
  min-height: 44px;
  padding: 0 16px;
  border: 1px dashed #ffffff33;
  border-radius: 14px;
  background: transparent;
  color: #cfe0f5;
  font-family: "JetBrains Mono", monospace;
  font-size: 13px;
  cursor: pointer;
}
.tc-toggle:hover,
.tc-older-btn:hover { background: #ffffff10; }

.tc-head {
  flex-shrink: 0;
  max-height: 45%;
  overflow-y: auto;
  padding: 10px 14px;
  border-bottom: 1px solid #ffffff1c;
  background: #0c1626;
}
.tc-head-row,
.tc-web-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.tc-web-head { padding: 8px; border-bottom: 1px solid #ffffff14; flex-shrink: 0; }
.tc-head-sub {
  margin-top: 2px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tc-web-history {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 12px;
  font-family: "JetBrains Mono", monospace;
  font-size: 13px;
  color: var(--accent);
  text-decoration: none;
}
.tc-run-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  margin-top: 8px;
  padding: 6px 12px;
  border: 1px solid #67f0b566;
  border-radius: 10px;
  background: #67f0b51a;
  color: var(--text);
  font-size: 14px;
  text-decoration: none;
}
.tc-run-text { font-weight: 500; }
.tc-run-banner .live-elapsed { font-family: "JetBrains Mono", monospace; font-size: 12.5px; }
.tc-run-open { margin-left: auto; color: var(--accent); white-space: nowrap; font-size: 13px; }
.tc-jobs { margin-top: 8px; }
.tc-jobs-sum {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 10px;
  border: 1px solid #ffffff1f;
  border-radius: 10px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12.5px;
  color: #cfe0f5;
  cursor: pointer;
  list-style: none;
}
.tc-jobs-sum::-webkit-details-marker { display: none; }
.tc-jobs-sum::after { content: "▸"; margin-left: auto; color: var(--muted); }
.tc-jobs[open] > .tc-jobs-sum::after { content: "▾"; }
.tc-jobs-label { text-transform: uppercase; letter-spacing: 0.06em; }
.tc-jobs-count { color: var(--muted); }
.tc-jobs-list {
  display: grid;
  gap: 8px;
  max-height: 46vh;
  margin-top: 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.tc-job { min-height: 48px; padding: 9px 12px; border-radius: 12px; }
.tc-job .live-entry-title { font-size: 14.5px; }
.tc-job .live-entry-meta { margin-top: 4px; font-size: 12px; }

/* Every state is at least as tall as the button, so the messages below do not shift while a page loads. */
.tc-older { display: grid; justify-items: center; align-content: center; gap: 6px; min-height: 44px; margin: 4px 0 14px; }
.tc-older-note,
.tc-older-start {
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: var(--muted);
  text-align: center;
  overflow-wrap: anywhere;
}
.tc-older-error { color: var(--warn); }
.tc-older-start::before,
.tc-older-start::after { content: " — "; opacity: 0.6; }

.tc-messages { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.tc-outbox { margin-top: 12px; }
.tc-msg { display: flex; flex-direction: column; gap: 3px; min-width: 0; max-width: min(92%, 820px); }
.tc-msg-user { align-self: flex-end; align-items: flex-end; }
.tc-msg-bot { align-self: flex-start; align-items: flex-start; }
.tc-msg-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  max-width: 100%;
  padding: 0 4px;
  font-family: "JetBrains Mono", monospace;
  font-size: 11.5px;
  color: var(--muted);
}
.tc-sender { color: #cfe0f5; overflow-wrap: anywhere; }
.tc-time { font-variant-numeric: tabular-nums; white-space: nowrap; }
.tc-reaction { overflow-wrap: anywhere; }
.tc-bubble {
  min-width: 0;
  max-width: 100%;
  padding: 9px 13px;
  border-radius: 14px;
  font-size: 15px;
  line-height: 1.5;
}
.tc-msg-user .tc-bubble {
  background: linear-gradient(135deg, #1a4a7a, #0f3060);
  border: 1px solid #2a6aaa66;
  border-bottom-right-radius: 5px;
  color: #e2f1ff;
}
.tc-msg-bot .tc-bubble {
  background: #0e1a2acc;
  border: 1px solid #ffffff1f;
  border-bottom-left-radius: 5px;
  color: #e3eaf5;
}
.tc-body, .tc-rich, .tc-body-holder { min-width: 0; max-width: 100%; }
.tc-text { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
.tc-text-empty { color: var(--muted); font-style: italic; }
.tc-rich > * + * { margin-top: 8px; }
.tc-code {
  margin: 0;
  max-width: 100%;
  padding: 8px 10px;
  border: 1px solid #ffffff1a;
  border-radius: 8px;
  background: #050b14cc;
  font-family: "JetBrains Mono", monospace;
  font-size: 12.5px;
  line-height: 1.45;
  white-space: pre;
  overflow-x: auto;
}
.tc-more { margin-top: 6px; min-height: 40px; }
.tc-quote {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-bottom: 6px;
  padding: 2px 0 2px 8px;
  border-left: 3px solid #9be7ff88;
  font-size: 13px;
  color: #b9c9dd;
}
.tc-quote-who { font-family: "JetBrains Mono", monospace; font-size: 11.5px; color: var(--accent); overflow-wrap: anywhere; }
.tc-quote-text {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.tc-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; max-width: 100%; }
.tc-chip {
  max-width: 100%;
  padding: 2px 9px;
  border: 1px solid #ffffff2a;
  border-radius: 999px;
  background: #ffffff0d;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: #cfe0f5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tc-trunc { margin-top: 4px; font-family: "JetBrains Mono", monospace; font-size: 12px; color: var(--muted); }
/* Injected turns (longjob wakes, background notifications): not something a person typed. */
.tc-msg-injected {
  align-self: stretch;
  max-width: 100%;
  padding: 8px 12px;
  border: 1px dashed #ffc27655;
  border-radius: 12px;
  background: #ffc27608;
  color: #aebbd0;
  font-size: 13.5px;
}
.tc-inj-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 2px 10px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: var(--muted);
}
.tc-inj-label { color: var(--warn); overflow-wrap: anywhere; }
.tc-msg-injected .tc-text { font-family: "JetBrains Mono", monospace; font-size: 12.5px; line-height: 1.45; }
.tc-msg-system,
.tc-day {
  align-self: stretch;
  max-width: 100%;
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 10px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: var(--muted);
}
.tc-msg-system::before,
.tc-msg-system::after,
.tc-day::before,
.tc-day::after { content: ""; flex: 1 1 0; height: 1px; background: #ffffff1f; }
.tc-system-text, .tc-day-text { min-width: 0; text-align: center; overflow-wrap: anywhere; }
.tc-day-text { color: #cfe0f5; }
.tc-msg-out .tc-bubble { opacity: 0.8; }
.tc-msg-unsent .tc-bubble { border-color: #ff7f7f88; }
.tc-msg-notice .tc-bubble { border-style: dashed; }
.tc-msg-error .tc-bubble { border-color: #ff7f7f66; background: #ff7f7f12; }
.tc-out-state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  font-family: "JetBrains Mono", monospace;
  font-size: 12px;
  color: var(--muted);
}
.tc-msg-unsent .tc-out-text { color: var(--bad); overflow-wrap: anywhere; }
.tc-out-btn {
  min-height: 32px;
  padding: 0 11px;
  border: 1px solid #ffffff33;
  border-radius: 999px;
  background: transparent;
  color: #cfe0f5;
  font: inherit;
  cursor: pointer;
}
.tc-out-btn:hover { background: #ffffff10; }

/* What the agent did during a turn: one line, or everything in order. */
.tc-act { min-width: 0; }
.tc-act-sum {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  max-width: 100%;
  padding: 2px 12px;
  border: 1px solid #ffffff1c;
  border-radius: 999px;
  background: #ffffff09;
  color: var(--muted);
  font-family: "JetBrains Mono", monospace;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.tc-act-sum::before { content: "▸"; flex-shrink: 0; }
.tc-act-open > .tc-act-sum::before { content: "▾"; }
.tc-act-sum:hover { background: #ffffff14; color: #cfe0f5; }
.tc-act-live > .tc-act-sum { border-color: #67f0b566; color: var(--good); }
.tc-act-label { font-variant-numeric: tabular-nums; }
.tc-act-body { margin: 8px 0 0 8px; padding-left: 12px; border-left: 2px solid #ffffff1c; }
.tc-act-live > .tc-act-body { border-left-color: #67f0b566; }
.tc-act-note { margin-bottom: 8px; font-size: 13px; color: var(--muted); }
.tc-act .live-fold-sum { min-height: 32px; padding: 2px 10px; }
.tc-act .live-tool-name,
.tc-act .live-tool-summary { font-size: 13px; }
.tc-act .live-fold-result > .live-fold-sum { border-color: transparent; background: transparent; }

.tc-new-anchor { position: relative; flex-shrink: 0; height: 0; }
.tc-new { position: absolute; bottom: 10px; white-space: nowrap; }
/* The running turn and what became of the last Stop or cancel, always in view above the message box. */
.tc-turnbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 56px;
  padding: 6px 12px;
  border-top: 1px solid #ffffff12;
  background: #080f1c66;
}
.tc-turnbar[hidden] { display: none; }
.tc-turn-text { flex: 1; min-width: 0; color: var(--muted); font-size: 14px; overflow-wrap: anywhere; }
.tc-turn-bad { color: var(--bad); }
.tc-stop {
  flex-shrink: 0;
  min-width: 96px;
  min-height: 44px;
  padding: 0 20px;
  border: 1px solid #ff7f7f88;
  border-radius: 999px;
  background: #ff7f7f1f;
  color: #ffd6d6;
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
}
.tc-stop:hover:not(:disabled) { background: #ff7f7f33; }
.tc-stop:disabled { opacity: 0.6; cursor: default; }
.tc-msg-injected > .tc-out-state { justify-content: flex-start; }
.tc-out-cancel {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 1px solid #ffffff33;
  border-radius: 999px;
  background: transparent;
  color: #cfe0f5;
  font: inherit;
  font-size: 16px;
  cursor: pointer;
}
.tc-out-cancel:hover:not(:disabled) { background: #ff7f7f26; border-color: #ff7f7f88; }
.tc-out-cancel:disabled { opacity: 0.5; cursor: default; }
.tc-stop:focus-visible,
.tc-out-cancel:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.tc-composer { flex-shrink: 0; padding: 10px 12px; border-top: 1px solid #ffffff12; background: #080f1c66; }
.tc-composer .chat-form { flex-wrap: nowrap; }
.tc-composer-error { margin: 0 4px 8px; color: var(--bad); font-size: 13px; }
.tc-input { min-width: 0; max-height: 200px; padding: 6px 0; font-family: inherit; font-size: 15px; }
.tc-input::placeholder { color: #7f98b5; }
@media (pointer: coarse) {
  /* Below 16px iOS zooms into the field. */
  .tc-input { font-size: 16px; }
  .tc-composer .chat-send { height: 40px; }
  .tc-act-sum,
  .tc-out-btn { min-height: 40px; }
}
.tc-out-btn:focus-visible,
.tc-act-sum:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.tc-status-gone { display: grid; justify-items: center; gap: 12px; padding: 28px 0; font-size: 14px; }
.tc-status-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid #ffffff2a;
  border-radius: 999px;
  color: var(--accent);
  text-decoration: none;
}

.live-entry-topicrow { margin-top: 6px; min-width: 0; }
.live-entry-topic,
.live-topic {
  font-family: "JetBrains Mono", monospace;
  font-size: 12.5px;
  color: var(--accent);
  overflow-wrap: anywhere;
}
.live-entry-topic-link {
  display: inline-block;
  padding: 3px 9px;
  border: 1px solid #9be7ff44;
  border-radius: 999px;
  background: #9be7ff0f;
  cursor: pointer;
}

@media (max-width: 640px) {
  body.chat-active .stage { padding: 8px 8px calc(8px + env(safe-area-inset-bottom, 0px)); }
  .tc-scroll { padding: 10px; }
  .tc-head { padding: 8px; }
}
/* Settings and the four tabs do not fit in one row on a phone. */
@media (max-width: 620px) {
  body.chat-active:not(.chat-detail) .stage { padding-top: 54px; }
  body.chat-active.chat-detail .settings-btn { display: none; }
}
`;
