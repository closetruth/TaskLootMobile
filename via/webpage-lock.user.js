// ==UserScript==
// @name         TaskLoot 网页锁（Via 专版）
// @namespace    https://taskloot.local/
// @version      0.1.0
// @description  在 Via 里锁定抖音网页：完成任务转老虎机，转出「点」才获得滑动额度；额度用完锁屏
// @match        *://www.douyin.com/*
// @match        *://m.douyin.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  const STORE_KEY = "dyLockState";
  const OVERLAY_ID = "dy-discipline-lock";
  const LOCK_CLASS = "dy-discipline-locked";
  const LOCK_STYLE_ID = "dy-discipline-lock-style";
  const BADGE_ID = "taskloot-lock-badge";
  const PANEL_ID = "taskloot-lock-panel";
  const POLL_URL = "http://127.0.0.1:8765/poll";
  const POLL_MS = 3000;
  const POLL_MAX_MS = 60000;
  const blockedEvents = ["wheel", "touchmove", "keydown"];

  // ---------- 存储（localStorage，按域名隔离） ----------

  function todayStr() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  function readState() {
    let st = null;
    try { st = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch (e) { st = null; }
    if (!st || st.date !== todayStr() || typeof st.credits !== "number") {
      st = { credits: 0, date: todayStr(), grantedToday: 0 };
      writeState(st);
    }
    return st;
  }

  function writeState(st) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) {}
  }

  // ---------- 锁定 UI ----------

  let overlay = null;
  let locked = false;
  let initialized = false;
  let lastElem = null;
  let lastSrc = "";
  let scrollTimer = null;
  let mutationTimer = null;
  let lastScrollAt = 0;
  let pollDelay = POLL_MS;
  let pollTimer = null;
  let badge = null;
  let panel = null;
  const frozen = new Map();

  function setVideosHidden(hidden) {
    if (hidden && !document.getElementById(LOCK_STYLE_ID)) {
      const style = document.createElement("style");
      style.id = LOCK_STYLE_ID;
      style.textContent =
        "." + LOCK_CLASS + " video{visibility:hidden!important;opacity:0!important;}";
      (document.head || document.documentElement).appendChild(style);
    }
    document.documentElement.classList.toggle(LOCK_CLASS, hidden);
  }

  function ensureOverlay(credits) {
    setVideosHidden(true);
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = OVERLAY_ID;
      overlay.innerHTML =
        '<div style="padding:0 34px;">' +
        '<div style="font-size:52px;margin-bottom:16px;">🔒</div>' +
        '<div style="font-size:22px;font-weight:700;margin-bottom:10px;">今日额度已用完</div>' +
        '<div class="dy-lock-msg" style="font-size:14px;color:rgba(255,255,255,.85);line-height:1.7;"></div>' +
        '<div style="font-size:12px;color:rgba(255,255,255,.5);line-height:1.8;margin-top:14px;">打开 TaskLoot 完成任务 → 转老虎机<br>转出「点」才有滑动额度</div>' +
        '</div>';
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;" +
        "background:#000;color:#fff;text-align:center;pointer-events:auto;" +
        "touch-action:none;overscroll-behavior:contain;" +
        "font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;";
      document.documentElement.appendChild(overlay);
    }
    const msg = overlay.querySelector(".dy-lock-msg");
    if (msg) {
      msg.textContent = credits > 0
        ? "剩余 " + credits + " 次滑动"
        : "额度用完，去 TaskLoot 完成任务转老虎机，转出「点」再来滑";
    }
    locked = true;
    enableBlocking();
    freezeVideos();
    exitImmersive();
  }

  function removeOverlay() {
    if (!overlay && !locked) return;
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
    locked = false;
    setVideosHidden(false);
    disableBlocking();
    thawVideos();
  }

  function blockHandler(e) {
    e.preventDefault();
    e.stopPropagation();
    return false;
  }

  function enableBlocking() {
    blockedEvents.forEach((ev) =>
      document.addEventListener(ev, blockHandler, { capture: true, passive: false }));
  }

  function disableBlocking() {
    blockedEvents.forEach((ev) =>
      document.removeEventListener(ev, blockHandler, { capture: true }));
  }

  function freezeVideos() {
    document.querySelectorAll("video").forEach((v) => {
      if (!frozen.has(v)) {
        frozen.set(v, { muted: v.muted, wasPlaying: !v.paused });
      }
      v.muted = true;
      if (!v.paused) {
        try { v.pause(); } catch (_) {}
      }
    });
  }

  function thawVideos() {
    const cur = getCurrentVideo();
    const curInfo = cur ? frozen.get(cur) : null;
    frozen.forEach((info, v) => {
      if (v.isConnected) {
        try { v.muted = info.muted; } catch (_) {}
      }
    });
    frozen.clear();
    if (!cur || !cur.isConnected) return;
    if (curInfo && curInfo.wasPlaying === false) return;
    try {
      const p = cur.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch (_) {}
  }

  function exitImmersive() {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        const p = document.exitFullscreen();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch (_) {}
    try {
      if (document.pictureInPictureElement && document.exitPictureInPicture) {
        const p = document.exitPictureInPicture();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch (_) {}
  }

  // ---------- 滑动检测 ----------

  function getCurrentVideo() {
    const vids = document.querySelectorAll("video");
    const vh = window.innerHeight || document.documentElement.clientHeight;
    let best = null;
    let bestDist = Infinity;
    vids.forEach((v) => {
      const r = v.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const top = r.top;
      if (top < -vh || top > vh) return;
      const dist = Math.abs(top);
      if (dist < bestDist) {
        bestDist = dist;
        best = v;
      }
    });
    return best;
  }

  function evaluate() {
    const v = getCurrentVideo();
    if (!v) return;
    const src = v.currentSrc || v.src || "";
    if (v === lastElem && src === lastSrc) return;
    lastElem = v;
    lastSrc = src;
    onSwipe();
  }

  function scheduleEvaluate() {
    lastScrollAt = Date.now();
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(evaluate, 300);
  }

  function scheduleMutationEvaluate() {
    if (mutationTimer) clearTimeout(mutationTimer);
    mutationTimer = setTimeout(evaluate, 300);
  }

  function onSwipe() {
    if (!initialized) {
      initialized = true;
      return;
    }
    const st = readState();
    if (st.credits > 0) {
      st.credits -= 1;
      writeState(st);
    }
    renderLock(st.credits);
    renderBadge();
  }

  function renderLock(credits) {
    if (credits <= 0) {
      ensureOverlay(credits);
    } else {
      removeOverlay();
    }
  }

  // ---------- 悬浮徽章 / 小面板 ----------

  function renderBadge() {
    const st = readState();
    if (!badge) {
      badge = document.createElement("button");
      badge.id = BADGE_ID;
      badge.type = "button";
      badge.style.cssText =
        "position:fixed;right:12px;bottom:96px;z-index:2147483645;" +
        "background:rgba(16,18,26,.92);color:#fff;border:1px solid rgba(255,255,255,.18);" +
        "border-radius:999px;padding:9px 13px;font-size:13px;font-weight:700;" +
        "font-family:-apple-system,'PingFang SC',sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.35);" +
        "pointer-events:auto;";
      badge.addEventListener("click", togglePanel);
      document.documentElement.appendChild(badge);
    }
    badge.textContent = "🔒 " + st.credits;
  }

  function togglePanel() {
    if (panel) {
      panel.remove();
      panel = null;
      return;
    }
    const st = readState();
    panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.style.cssText =
      "position:fixed;right:12px;bottom:142px;z-index:2147483646;width:210px;" +
      "background:#161922;color:#f2f4f8;border:1px solid #2b3040;border-radius:14px;" +
      "padding:13px;font-family:-apple-system,'PingFang SC',sans-serif;font-size:12px;" +
      "box-shadow:0 12px 32px rgba(0,0,0,.5);";
    panel.innerHTML =
      '<div style="font-weight:800;font-size:14px;margin-bottom:8px;">TaskLoot 网页锁</div>' +
      '<div style="color:#9aa2b6;line-height:1.8;">剩余滑动：<b style="color:#ff9f43;font-size:15px;">' + st.credits + '</b><br>' +
      '今日已领取：' + (st.grantedToday || 0) + ' 次<br>' +
      '桥接：' + (pollTimer ? '自动轮询中' : '已停止') + '</div>' +
      '<div style="color:#6f778c;font-size:11px;line-height:1.6;margin-top:8px;">打开 TaskLoot 完成任务转老虎机，转出「点」自动加额度。</div>' +
      '<button id="taskloot-reset" type="button" style="width:100%;margin-top:10px;border:1px solid #3a4053;background:#222736;color:#ff8fa1;border-radius:9px;padding:8px;font-size:12px;">清零额度</button>';
    document.documentElement.appendChild(panel);
    const resetBtn = panel.querySelector("#taskloot-reset");
    resetBtn.addEventListener("click", () => {
      const cur = readState();
      cur.credits = 0;
      writeState(cur);
      renderBadge();
      renderLock(0);
      panel.remove();
      panel = null;
    });
  }

  // ---------- 轮询 TaskLoot 本地桥接 ----------

  async function pollGrant() {
    pollTimer = null;
    if (document.visibilityState === "hidden") {
      schedulePoll(POLL_MS);
      return;
    }
    try {
      const r = await fetch(POLL_URL, { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      pollDelay = POLL_MS;
      const n = d && d.pending > 0 ? d.pending : 0;
      if (n > 0) {
        const st = readState();
        st.credits += n;
        st.grantedToday = (st.grantedToday || 0) + n;
        writeState(st);
        renderBadge();
        renderLock(st.credits);
      }
    } catch (e) {
      pollDelay = Math.min(pollDelay * 2, POLL_MAX_MS);
    }
    schedulePoll(pollDelay);
  }

  function schedulePoll(delay) {
    if (pollTimer) return;
    pollTimer = setTimeout(pollGrant, delay);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
      pollDelay = POLL_MS;
      schedulePoll(500);
    }
  });

  // ---------- 事件监听 ----------

  document.addEventListener("scroll", scheduleEvaluate, { capture: true, passive: true });
  window.addEventListener("resize", scheduleEvaluate);

  // 触屏滑动兜底（移动版抖音可能不派发 scroll）
  let touchStartY = 0;
  document.addEventListener("touchstart", (e) => {
    if (e.touches && e.touches.length === 1) touchStartY = e.touches[0].clientY;
  }, { capture: true, passive: true });
  document.addEventListener("touchend", (e) => {
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    if (Math.abs(t.clientY - touchStartY) > 40) scheduleEvaluate();
  }, { capture: true, passive: true });

  const mo = new MutationObserver(scheduleMutationEvaluate);
  mo.observe(document.body || document.documentElement, { childList: true, subtree: true });

  setInterval(() => {
    if (locked) {
      freezeVideos();
      return;
    }
    if (Date.now() - lastScrollAt >= 300) evaluate();
  }, 1000);

  document.addEventListener("play", (e) => {
    const v = e.target;
    if (!locked || !v || v.tagName !== "VIDEO") return;
    if (!frozen.has(v)) frozen.set(v, { muted: v.muted, wasPlaying: true });
    v.muted = true;
    try { v.pause(); } catch (_) {}
  }, true);

  document.addEventListener("enterpictureinpicture", () => {
    if (locked) exitImmersive();
  }, true);

  // ---------- 启动 ----------

  renderBadge();
  schedulePoll(400);

  const st = readState();
  if (st.credits <= 0) {
    setTimeout(() => renderLock(0), 800);
  }
  scheduleEvaluate();
})();
