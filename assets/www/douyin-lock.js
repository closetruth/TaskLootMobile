// 由 DouyinActivity 通过 evaluateJavascript 注入到内置浏览器的抖音页面。
// 额度读写走 JsBridge：TaskLootAndroid.getCredits() / consumeCredit() / exitBrowser()
(function () {
  "use strict";

  if (window.__tasklootLockInstalled) return;
  window.__tasklootLockInstalled = true;
  window.__tasklootProbe = { credits: -1, locked: false, videoCount: 0 };

  const bridge = window.TaskLootAndroid;
  if (!bridge) return;

  const OVERLAY_ID = "dy-discipline-lock";
  const LOCK_CLASS = "dy-discipline-locked";
  const LOCK_STYLE_ID = "dy-discipline-lock-style";
  const BADGE_ID = "taskloot-lock-badge";
  const PANEL_ID = "taskloot-lock-panel";
  const blockedEvents = ["wheel", "touchmove", "keydown"];

  let overlay = null;
  let locked = false;
  let initialized = false;
  let lastElem = null;
  let lastSrc = "";
  let scrollTimer = null;
  let mutationTimer = null;
  let lastScrollAt = 0;
  let badge = null;
  let panel = null;
  let credits = 0;
  const frozen = new Map();

  function safeGetCredits() {
    try {
      const c = Number(bridge.getCredits());
      return Number.isFinite(c) && c > 0 ? Math.floor(c) : 0;
    } catch (e) {
      return 0;
    }
  }

  // 返回扣完之后的剩余额度；-1 表示没有额度/失败
  function safeConsumeCredit() {
    try {
      const after = Number(bridge.consumeCredit());
      return Number.isFinite(after) && after >= 0 ? Math.floor(after) : -1;
    } catch (e) {
      return -1;
    }
  }

  function exitBrowser() {
    try { bridge.exitBrowser(); } catch (e) {}
  }

  // ---------- 锁定 UI ----------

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

  function ensureOverlay() {
    setVideosHidden(true);
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = OVERLAY_ID;
      overlay.innerHTML =
        '<div style="padding:0 34px;">' +
        '<div style="font-size:52px;margin-bottom:16px;">🔒</div>' +
        '<div style="font-size:22px;font-weight:700;margin-bottom:10px;">今日额度已用完</div>' +
        '<div style="font-size:14px;color:rgba(255,255,255,.85);line-height:1.7;">返回 TaskLoot 完成目标，转老虎机</div>' +
        '<div style="font-size:12px;color:rgba(255,255,255,.5);line-height:1.8;margin-top:8px;">转出「点」才有滑动额度</div>' +
        '<button id="taskloot-lock-back" type="button" style="margin-top:20px;border:none;border-radius:22px;padding:12px 22px;font-size:14px;font-weight:700;background:#fe2c55;color:#fff;">返回 TaskLoot 完成目标</button>' +
        '</div>';
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;" +
        "background:#000;color:#fff;text-align:center;pointer-events:auto;" +
        "touch-action:none;overscroll-behavior:contain;" +
        "font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;";
      document.documentElement.appendChild(overlay);
      const back = overlay.querySelector("#taskloot-lock-back");
      if (back) back.addEventListener("click", exitBrowser);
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
    const vh = window.innerHeight || document.documentElement.clientHeight || 1;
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
    reportScroll();
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(evaluate, 300);
  }

  // 上报滚动位置：让原生侧像 Via 一样在下滑时收起底部工具栏
  let lastReportedY = 0;
  let lastReportAt = 0;
  function reportScroll() {
    const now = Date.now();
    if (now - lastReportAt < 250) return;
    let y = window.scrollY || 0;
    if (!y && document.scrollingElement) y = document.scrollingElement.scrollTop || 0;
    if (Math.abs(y - lastReportedY) < 8) return;
    lastReportedY = y;
    lastReportAt = now;
    try { bridge.reportScroll(Math.round(y)); } catch (e) {}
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
    const after = safeConsumeCredit();
    if (after >= 0) {
      credits = after;
      renderBadge();
      renderLock(credits);
    } else {
      credits = 0;
      renderBadge();
      renderLock(0);
    }
  }

  function renderLock(c) {
    try { window.__tasklootProbe.locked = c <= 0; window.__tasklootProbe.credits = c; } catch (e) {}
    if (c <= 0) ensureOverlay();
    else removeOverlay();
  }

  function syncCredits() {
    const c = safeGetCredits();
    if (c === credits) return;
    credits = c;
    renderBadge();
    renderLock(credits);
  }

  // ---------- 悬浮徽章 / 小面板 ----------

  function renderBadge() {
    if (!badge) {
      badge = document.createElement("button");
      badge.id = BADGE_ID;
      badge.type = "button";
      badge.style.cssText =
        "position:fixed;left:10px;bottom:50px;z-index:2147483645;opacity:.86;" +
        "background:rgba(16,18,26,.92);color:#fff;border:1px solid rgba(255,255,255,.18);" +
        "border-radius:999px;padding:7px 11px;font-size:12px;font-weight:700;" +
        "font-family:-apple-system,'PingFang SC',sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.35);" +
        "pointer-events:auto;";
      badge.addEventListener("click", togglePanel);
      document.documentElement.appendChild(badge);
    }
    badge.textContent = "🔒 " + credits;
  }

  function togglePanel() {
    if (panel) {
      panel.remove();
      panel = null;
      return;
    }
    panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.style.cssText =
      "position:fixed;left:10px;bottom:96px;z-index:2147483646;width:206px;" +
      "background:#161922;color:#f2f4f8;border:1px solid #2b3040;border-radius:14px;" +
      "padding:13px;font-family:-apple-system,'PingFang SC',sans-serif;font-size:12px;" +
      "box-shadow:0 12px 32px rgba(0,0,0,.5);";
    panel.innerHTML =
      '<div style="font-weight:800;font-size:14px;margin-bottom:8px;">TaskLoot 网页锁</div>' +
      '<div style="color:#9aa2b6;line-height:1.8;">剩余滑动：<b style="color:#ff9f43;font-size:15px;">' + credits + '</b><br>' +
      '滑动一次自动扣 1 次</div>' +
      '<div style="color:#6f778c;font-size:11px;line-height:1.6;margin-top:8px;">返回 TaskLoot 完成目标，老虎机转出「点」才会加额度。</div>' +
      '<button id="taskloot-back-btn" type="button" style="width:100%;margin-top:10px;border:1px solid #3a4053;background:#fe2c55;color:#fff;border-radius:9px;padding:9px;font-size:12px;font-weight:700;">返回 TaskLoot</button>';
    document.documentElement.appendChild(panel);
    const backBtn = panel.querySelector("#taskloot-back-btn");
    if (backBtn) {
      backBtn.addEventListener("click", () => {
        panel.remove();
        panel = null;
        exitBrowser();
      });
    }
  }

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
  try {
    mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
  } catch (e) {}

  setInterval(() => {
    syncCredits();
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

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncCredits();
  });

  // ---------- 启动 ----------

  credits = safeGetCredits();
  renderBadge();
  if (credits <= 0) {
    setTimeout(() => { renderLock(safeGetCredits()); }, 800);
  }
  scheduleEvaluate();

  // 上报本机 WebView 的媒体解码能力，供「网页诊断」显示
  (function reportMedia() {
    try {
      const v = document.createElement("video");
      const ms = window.MediaSource;
      const s = (t) => {
        try { return ms && ms.isTypeSupported ? ms.isTypeSupported(t) : null; } catch (e) { return false; }
      };
      const r = {
        canAvc: v.canPlayType('video/mp4; codecs="avc1.42E01E"'),
        canHevc: v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"'),
        mseAvc: s('video/mp4; codecs="avc1.42E01E"'),
        mseHevc: s('video/mp4; codecs="hvc1.1.6.L93.B0"'),
        mse: !!ms,
        videos: document.querySelectorAll("video").length,
      };
      if (bridge.reportMedia) bridge.reportMedia(JSON.stringify(r));
    } catch (e) {}
  })();
})();
