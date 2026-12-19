"use strict";

/* TaskLoot Mobile 前端逻辑
 * 关键规则：
 *  - 完成任务/子任务：基础奖励入账；按概率触发老虎机（50% + 4 次内保底）
 *  - 老虎机三符号：金 / 钻 / 点；只有「点」给 Via 网页锁加滑动额度
 *  - 所有随机结果先结算并写盘，再播放动画，关闭动画不丢奖励
 */

const CFG = window.TASKLOOT_CONFIG;

const SYMBOLS = {
  gold: { ch: "金", cls: "sym-gold" },
  diamond: { ch: "钻", cls: "sym-diamond" },
  point: { ch: "点", cls: "sym-point" },
};
const ALL_SYMBOLS = ["gold", "diamond", "point"];

let state = null;
let activeTab = "home";
let persistChain = Promise.resolve();
let lastPersistAt = 0;
let syncing = false;
let toastTimer = null;
const collapsedGoals = new Set(); // 折叠的根任务（仅内存，默认展开）
const expandedContainers = new Set(); // 展开的分组子任务（仅内存，默认收起，聚焦路径自动展开）
const selectedNodeByRoot = new Map(); // 任务管理页卡片选中的节点（仅内存；无记录=未选中）
let homeSelectedId = null; // 首页统一任务树当前选中的节点（仅内存）
let lastFocusLeafId = null;
let lastTickAt = Date.now();
let lastTimerPersistAt = 0;
let slotState = null;
let rafId = null;

// ---------- 工具函数 ----------

function todayStr() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return d.getFullYear() + "-" + m + "-" + day;
}

function uid(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function round(n, digits) {
  const p = Math.pow(10, digits);
  return Math.round((Number(n) || 0) * p) / p;
}

function fmt(n) {
  n = Number(n) || 0;
  if (Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
  return String(Number(n.toFixed(3)));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function randRange(lo, hi) {
  return lo + Math.random() * (hi - lo);
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2300);
}

// ---------- 状态 ----------

function defaultState() {
  return {
    version: 1,
    goals: [],
    inventory: { gold: 0, diamond: 0 },
    slot: { pity: 0, history: [] },
    settings: {
      triggerChance: CFG.defaultTriggerChance,
      pityLimit: CFG.defaultPityLimit,
      allowViaPoll: false,
      soundEnabled: true,
      soundVolume: 0.8,
      subtaskMinMinutes: 10,
    },
    daily: { date: todayStr(), completed: 0, grantedCredits: 0 },
    pendingCredits: 0,
  };
}

function normalizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== "object") return base;

  const s = base;
  const rawSet0 = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  let minMinutes = parseInt(rawSet0.subtaskMinMinutes, 10);
  if (!Number.isFinite(minMinutes)) minMinutes = 10;
  minMinutes = clamp(minMinutes, 1, 999);
  const defTargetSec = minMinutes * 60;
  s.goals = Array.isArray(raw.goals) ? raw.goals
    .filter((g) => g && typeof g.id === "string")
    .map((g) => {
      const isSub = !!g.parentId;
      const defReward = isSub ? CFG.subtaskReward : CFG.topReward;
      const rw = g.reward && typeof g.reward === "object" ? g.reward : {};
      const hasTarget = g.targetSec != null && Number.isFinite(Number(g.targetSec));
      const sec = Math.max(0, Number(g.activeSec) || 0);
      return {
        id: g.id,
        title: String(g.title || ""),
        note: String(g.note || ""),
        parentId: g.parentId || null,
        done: !!g.done,
        status: isSub ? null : (g.status === "paused" ? "paused" : "active"),
        createdAt: Number(g.createdAt) || Date.now(),
        doneAt: g.doneAt || null,
        activeSec: sec,
        targetSec: isSub ? (hasTarget ? Math.max(0, Number(g.targetSec)) : defTargetSec) : 0,
        isLegacy: !!g.isLegacy,
        focusId: isSub ? null : (typeof g.focusId === "string" ? g.focusId : null),
        reward: {
          gold: typeof rw.gold === "number" ? rw.gold : defReward.gold,
          diamond: typeof rw.diamond === "number" ? rw.diamond : defReward.diamond,
        },
      };
    }) : [];

  // 孤儿节点 / 异常数据里的父链环：提升为根任务，避免整棵子树不可见
  (function fixOrphansAndCycles() {
    const byId = new Map(s.goals.map((g) => [g.id, g]));
    s.goals.forEach((g) => {
      if (!g.parentId) return;
      const seen = new Set([g.id]);
      let cur = g.parentId;
      let bad = false;
      while (cur) {
        if (seen.has(cur)) { bad = true; break; }
        seen.add(cur);
        const p = byId.get(cur);
        if (!p) { bad = true; break; }
        cur = p.parentId;
      }
      if (bad) {
        g.parentId = null;
        g.status = g.done ? null : "active";
        g.targetSec = 0;
        g.focusId = null;
      }
    });
  })();

  // 分组节点自身不计时/不算目标，统一按叶子汇总
  const childIds = new Set(s.goals.map((g) => g.parentId).filter(Boolean));
  s.goals.forEach((g) => {
    if (childIds.has(g.id)) {
      g.activeSec = 0;
      g.targetSec = 0;
      g.isLegacy = false;
    }
    if (g.parentId) {
      g.focusId = null;
      g.note = "";
    }
  });

  // 根任务的 focusId 必须指向其子树中未完成的叶子；无效时清空，界面回退到第一个未完成叶子
  (function validateFocusIds() {
    const byId = new Map(s.goals.map((g) => [g.id, g]));
    s.goals.forEach((root) => {
      if (root.parentId) return;
      if (root.done) { root.focusId = null; return; }
      if (!root.focusId) return;
      const f = byId.get(root.focusId);
      if (!f || f.done || childIds.has(f.id)) { root.focusId = null; return; }
      let cur = f;
      let ok = false;
      const seen = new Set();
      while (cur && !seen.has(cur.id)) {
        if (cur.id === root.id) { ok = true; break; }
        seen.add(cur.id);
        cur = cur.parentId ? byId.get(cur.parentId) : null;
      }
      if (!ok) root.focusId = null;
    });
  })();

  // 同一时间只有一个进行中的根任务；旧数据按「最新的未完成任务」选一个
  (function normalizeGoalStatus() {
    const roots = s.goals.filter((g) => !g.parentId && !g.done);
    roots.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const marked = roots.find((g) => g.status === "active");
    const activeRoot = marked || roots[0] || null;
    roots.forEach((g) => { g.status = g === activeRoot ? "active" : "paused"; });
  })();

  const inv = raw.inventory && typeof raw.inventory === "object" ? raw.inventory : {};
  s.inventory = {
    gold: Number(inv.gold) || 0,
    diamond: Number(inv.diamond) || 0,
  };

  const slot = raw.slot && typeof raw.slot === "object" ? raw.slot : {};
  s.slot = {
    pity: Math.max(0, parseInt(slot.pity, 10) || 0),
    history: Array.isArray(slot.history) ? slot.history.slice(0, 50) : [],
  };

  const set = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  let chance = Number(set.triggerChance);
  if (!Number.isFinite(chance)) chance = CFG.defaultTriggerChance;
  let pityLimit = parseInt(set.pityLimit, 10);
  if (!Number.isFinite(pityLimit)) pityLimit = CFG.defaultPityLimit;
  let soundVolume = Number(set.soundVolume);
  if (!Number.isFinite(soundVolume)) soundVolume = 0.8;
  s.settings = {
    triggerChance: clamp(chance, 0.05, 1),
    pityLimit: clamp(pityLimit, 2, 10),
    allowViaPoll: !!set.allowViaPoll,
    soundEnabled: set.soundEnabled !== false,
    soundVolume: clamp(soundVolume, 0, 1),
    subtaskMinMinutes: minMinutes,
  };

  const daily = raw.daily && typeof raw.daily === "object" ? raw.daily : {};
  s.daily = {
    date: typeof daily.date === "string" ? daily.date : todayStr(),
    completed: Number(daily.completed) || 0,
    grantedCredits: Number(daily.grantedCredits) || 0,
  };

  s.pendingCredits = Math.max(0, parseInt(raw.pendingCredits, 10) || 0);
  return s;
}

function ensureDaily() {
  const today = todayStr();
  if (!state.daily || state.daily.date !== today) {
    state.daily = { date: today, completed: 0, grantedCredits: 0 };
    return true;
  }
  return false;
}

// ---------- 与本地服务通信 ----------

async function apiGetState() {
  const r = await fetch("/api/state", {
    headers: { "X-TaskLoot": "1" },
    cache: "no-store",
  });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

async function apiSave(payload) {
  const r = await fetch("/api/state", {
    method: "POST",
    headers: { "X-TaskLoot": "1", "Content-Type": "application/json" },
    body: payload,
  });
  if (!r.ok) throw new Error("HTTP " + r.status);
}

function persist() {
  const payload = JSON.stringify(state);
  lastPersistAt = Date.now();
  persistChain = persistChain
    .then(() => apiSave(payload))
    .catch((e) => {
      console.error("save failed", e);
      showToast("保存失败：" + e.message);
    });
  return persistChain;
}

// 定期同步 pendingCredits（Via 的 /poll 会把服务端的 pendingCredits 清零）
async function syncPending() {
  if (!state || syncing) return;
  if (Date.now() - lastPersistAt < 1500) return;
  syncing = true;
  try {
    const raw = await apiGetState();
    const serverPending = Math.max(0, parseInt(raw.pendingCredits, 10) || 0);
    if (serverPending !== state.pendingCredits) {
      state.pendingCredits = serverPending;
      renderHeader();
    }
    if (state.daily.date !== todayStr()) {
      ensureDaily();
      await persist();
      renderAll();
    }
  } catch (e) {
    // 静默
  } finally {
    syncing = false;
  }
}

// ---------- 任务完成与老虎机结算 ----------

function effBase(v) {
  return Number(v) > 0 ? Number(v) : CFG.fallbackBase;
}

function drawOutcome() {
  const total = CFG.slotWeights.reduce((s, x) => s + x[1], 0);
  let r = Math.random() * total;
  for (const [name, w] of CFG.slotWeights) {
    if (r < w) return name;
    r -= w;
  }
  return CFG.slotWeights[CFG.slotWeights.length - 1][0];
}

function pickOther(sym) {
  const rest = ALL_SYMBOLS.filter((s) => s !== sym);
  return rest[Math.floor(Math.random() * rest.length)];
}

// 两同微奖：同号出现在哪两轴随机（[0,1] 时才会触发近失演出）
function makePair(sym) {
  const other = pickOther(sym);
  const positions = [[0, 1], [0, 2], [1, 2]][Math.floor(Math.random() * 3)];
  const arr = [other, other, other];
  arr[positions[0]] = sym;
  arr[positions[1]] = sym;
  return arr;
}

function symbolsFor(outcome) {
  switch (outcome) {
    case "coin_triple":
      return ["gold", "gold", "gold"];
    case "diamond_triple":
      return ["diamond", "diamond", "diamond"];
    case "point_triple":
      return ["point", "point", "point"];
    case "coin_pair":
      return makePair("gold");
    case "diamond_pair":
      return makePair("diamond");
    case "point_pair":
      return makePair("point");
    default: {
      const arr = ALL_SYMBOLS.slice();
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      }
      return arr;
    }
  }
}

function drawZipf() {
  const max = CFG.pointTripleMax;
  const alpha = CFG.pointTripleAlpha;
  const weights = [];
  let total = 0;
  for (let k = 1; k <= max; k++) {
    const w = Math.pow(k, -alpha);
    weights.push(w);
    total += w;
  }
  let r = Math.random() * total;
  for (let k = 1; k <= max; k++) {
    if (r < weights[k - 1]) return k;
    r -= weights[k - 1];
  }
  return 1;
}

function settleSpin(g, base, forced) {
  const outcome = drawOutcome();
  const symbols = symbolsFor(outcome);
  const prizes = { gold: 0, diamond: 0, credits: 0 };

  switch (outcome) {
    case "coin_triple":
      prizes.gold = round(
        effBase(base.gold) * randRange(CFG.coinTripleRange[0], CFG.coinTripleRange[1]), 4);
      break;
    case "diamond_triple":
      prizes.diamond = round(
        effBase(base.diamond) * randRange(CFG.diamondTripleRange[0], CFG.diamondTripleRange[1]), 4);
      break;
    case "point_triple":
      prizes.credits = drawZipf();
      break;
    case "coin_pair":
      prizes.gold = round(effBase(base.gold) * CFG.coinPairMult, 4);
      break;
    case "diamond_pair":
      prizes.diamond = round(effBase(base.diamond) * CFG.diamondPairMult, 4);
      break;
    case "point_pair":
      prizes.credits = 1;
      break;
    default:
      break;
  }

  // 先结算（写进 state），动画只是演出
  state.inventory.gold = round(state.inventory.gold + prizes.gold, 4);
  state.inventory.diamond = round(state.inventory.diamond + prizes.diamond, 4);
  if (prizes.credits > 0) {
    state.pendingCredits = (state.pendingCredits || 0) + prizes.credits;
    state.daily.grantedCredits = (state.daily.grantedCredits || 0) + prizes.credits;
  }

  const entry = {
    id: uid("s"),
    at: Date.now(),
    goalId: g.id,
    goalTitle: g.title,
    outcome,
    symbols,
    forced: !!forced,
    prizes: {
      gold: round(prizes.gold, 4),
      diamond: round(prizes.diamond, 4),
      credits: prizes.credits,
    },
  };
  state.slot.history.unshift(entry);
  if (state.slot.history.length > 30) state.slot.history.length = 30;
  return entry;
}

function completeGoal(id) {
  const g = findGoal(id);
  if (!g || g.done) return;
  const root = rootOf(g);
  if (root && root.done) return;

  const kids = childrenOf(id);
  const isGroup = kids.length > 0;

  if (isGroup) {
    const leaves = leavesOf(g);
    if (leaves.some((l) => !l.done)) {
      showToast("请先完成所有子任务");
      return;
    }
  } else {
    // 叶子子任务：需达到最短运行时长（根任务不设门槛）
    const target = Number(g.targetSec) || 0;
    const doneSec = Number(g.activeSec) || 0;
    if (target > 0 && doneSec < target) {
      showToast(`「${g.title}」还需运行 ${fmtDur(Math.ceil(target - doneSec))} 才能完成`);
      return;
    }
    const kind = g.parentId ? "子任务" : "任务";
    if (!confirm(`完成${kind}「${g.title}」并领取奖励？`)) return;
  }

  ensureDaily();
  const now = Date.now();
  if (isGroup) {
    // 分组完成：整棵子树的分组节点一并标记完成（与桌面版一致，只发一次奖励/老虎机）
    subtreeNodes(g).forEach((n) => {
      if (n !== g && !n.done) { n.done = true; n.doneAt = now; }
    });
  }
  g.done = true;
  g.doneAt = now;
  if (!g.parentId) collapsedGoals.delete(g.id);

  // 聚焦叶子完成后自动切到下一个未完成叶子（与桌面版一致）
  if (root) {
    const next = syncRootFocus(root);
    if (next) {
      lastFocusLeafId = null;
      expandAncestors(next.id);
    } else {
      lastFocusLeafId = null;
    }
  }

  const reward = g.reward || (g.parentId ? CFG.subtaskReward : CFG.topReward);
  state.inventory.gold = round(state.inventory.gold + reward.gold, 4);
  state.inventory.diamond = round(state.inventory.diamond + reward.diamond, 4);
  state.daily.completed += 1;

  const settings = state.settings;
  const pityBefore = state.slot.pity || 0;
  const limit = settings.pityLimit;
  const forced = pityBefore + 1 >= limit;
  const triggered = forced || Math.random() < settings.triggerChance;

  let entry = null;
  if (triggered) {
    state.slot.pity = 0;
    entry = settleSpin(g, reward, forced);
  } else {
    state.slot.pity = pityBefore + 1;
  }

  persist();
  renderAll();

  if (entry) {
    openSlot(entry);
  } else {
    const left = Math.max(1, limit - state.slot.pity);
    const moved = g.parentId ? "" : " · 已移入「已完成」";
    showToast(`「${g.title}」完成 · 金币+${fmt(reward.gold)} 钻石+${fmt(reward.diamond)}${moved} · 未触发老虎机（再 ${left} 次内必出）`);
  }
}

function describeEntry(entry) {
  const p = entry.prizes || {};
  switch (entry.outcome) {
    case "coin_triple":
      return `三同金！额外 +${fmt(p.gold)} 金币`;
    case "diamond_triple":
      return `三同钻！额外 +${fmt(p.diamond)} 钻石`;
    case "point_triple":
      return `三同点！获得 ${p.credits} 次滑动额度`;
    case "coin_pair":
      return `两同金！+${fmt(p.gold)} 金币`;
    case "diamond_pair":
      return `两同钻！+${fmt(p.diamond)} 钻石`;
    case "point_pair":
      return "两同点！获得 1 次滑动额度";
    case "blank":
      return "三个都不一样，空转…下次再来";
    default:
      return "开奖完成";
  }
}

// ---------- 音效 ----------

const Sound = (() => {
  const loops = {};
  let enabled = true;
  let volume = 0.8;

  function url(name) { return "sounds/" + name; }

  function setEnabled(v) {
    const next = !!v;
    if (next === enabled) return;
    enabled = next;
    if (!enabled) stopAllLoops();
  }

  function setVolume(v) {
    volume = clamp(Number(v) || 0, 0, 1);
    Object.keys(loops).forEach((k) => {
      const a = loops[k];
      if (!a) return;
      a.volume = clamp(volume * (a._volScale || 1), 0, 1);
    });
  }

  function playLoop(key, name, volScale) {
    if (!enabled) return;
    let a = loops[key];
    if (!a) {
      a = new Audio(url(name));
      a.loop = true;
      a.preload = "auto";
      loops[key] = a;
    }
    a._volScale = volScale == null ? 1 : volScale;
    a.volume = clamp(volume * a._volScale, 0, 1);
    try { a.currentTime = 0; } catch (e) {}
    try {
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
    } catch (e) {}
  }

  function stopLoop(key) {
    const a = loops[key];
    if (!a) return;
    try { a.pause(); a.currentTime = 0; } catch (e) {}
  }

  function stopAllLoops() {
    Object.keys(loops).forEach(stopLoop);
  }

  function playOne(name, volScale) {
    if (!enabled) return;
    try {
      const a = new Audio(url(name));
      a.preload = "auto";
      a.volume = clamp(volume * (volScale == null ? 1 : volScale), 0, 1);
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
    } catch (e) {}
  }

  return {
    setEnabled: setEnabled,
    setVolume: setVolume,
    playLoop: playLoop,
    stopLoop: stopLoop,
    stopAllLoops: stopAllLoops,
    playOne: playOne,
  };
})();

// ---------- 转轮绘制（圆鼓透视，对齐桌面版） ----------

const REEL_W = 88;
const REEL_H = 132;
const CELL_H = REEL_H / 3;
const STRIP = CFG.physicalStrip;
const STRIP_LEN = STRIP.length;

const DRUM_SLOTS = 10;                       // 每圈 10 格（36°/格）
const DRUM_STEP = (Math.PI * 2) / DRUM_SLOTS;
const DRUM_RADIUS = CELL_H / 2 / Math.tan(Math.PI / DRUM_SLOTS);
const DRUM_BG = "#f5f2e2";
const DRUM_TEXT = "#09384e";
const DRUM_LINE = "#333333";
const DRUM_HOUSING = "#0d0e14";
const DRUM_SHADOW_DEPTH = 0.45;              // 暗角高度占格高比例
const DRUM_SHADOW_ALPHA = 110 / 255;
const NUDGE_CELLS = CFG.nudgeCells;

const SYM_DRAW = {
  gold: { ch: "金", color: "#a87a00", glow: "#f5c842" },
  diamond: { ch: "钻", color: "#0b6e96", glow: "#5ec8f2" },
  point: { ch: "点", color: "#c25a1a", glow: "#ff9f43" },
};

function setupCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = Math.round(REEL_W * dpr);
  const h = Math.round(REEL_H * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function drawReelCanvas(canvas, offset, flashColor, flashStrength, nudgeVal) {
  const ctx = setupCanvas(canvas);
  ctx.clearRect(0, 0, REEL_W, REEL_H);
  ctx.fillStyle = DRUM_HOUSING;
  ctx.fillRect(0, 0, REEL_W, REEL_H);

  const base = Math.floor(offset);
  const frac = offset - base;
  const phase = frac + (Number(nudgeVal) || 0) * NUDGE_CELLS;
  const hasFlash = !!flashColor && flashStrength > 0;
  const centerY = REEL_H / 2;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, REEL_W, REEL_H);
  ctx.clip();

  const cells = [];
  const span = DRUM_SLOTS / 2;
  for (let row = -span; row <= span; row++) {
    const cosA = Math.cos((row + phase) * DRUM_STEP);
    if (cosA <= 0.02) continue;
    cells.push({ row, cosA });
  }
  cells.sort((x, y) => x.cosA - y.cosA); // 远的先画，正面压在最上层

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const { row, cosA } of cells) {
    const idx = (((base - row) % STRIP_LEN) + STRIP_LEN) % STRIP_LEN;
    const sym = STRIP[idx];
    const info = SYM_DRAW[sym];
    const ang = (row + phase) * DRUM_STEP;
    const h = Math.max(1, CELL_H * cosA);
    const top = centerY + DRUM_RADIUS * Math.sin(ang) - h / 2;
    const isCenter = row === 0;

    ctx.fillStyle = DRUM_BG;
    ctx.fillRect(0, top, REEL_W, h);
    if (isCenter && hasFlash) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, flashStrength) * 0.22;
      ctx.fillStyle = flashColor;
      ctx.fillRect(0, top, REEL_W, h);
      ctx.restore();
    }
    ctx.fillStyle = DRUM_LINE;
    ctx.fillRect(0, top, REEL_W, isCenter && hasFlash ? 2 : 1);

    const size = (isCenter ? 26 : 15) * cosA;
    if (size >= 5) {
      ctx.fillStyle = info ? info.color : DRUM_TEXT;
      ctx.font = '900 ' + Math.max(6, Math.round(size)) +
        'px -apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
      ctx.fillText(info ? info.ch : "?", REEL_W / 2, top + h / 2);
    }
  }
  ctx.restore();

  // 上下暗角（在鼓面之上，鼓面转入上下沿自然沉进阴影）
  const depth = CELL_H * DRUM_SHADOW_DEPTH;
  let g = ctx.createLinearGradient(0, 0, 0, depth);
  g.addColorStop(0, "rgba(0,0,0," + DRUM_SHADOW_ALPHA + ")");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, REEL_W, depth);

  g = ctx.createLinearGradient(0, REEL_H - depth, 0, REEL_H);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, "rgba(0,0,0," + DRUM_SHADOW_ALPHA + ")");
  ctx.fillStyle = g;
  ctx.fillRect(0, REEL_H - depth, REEL_W, depth);
}

// ---------- 老虎机动画（参考 AimLoot 原版） ----------

function reelStopDurationMs(index, suspenseSym) {
  const base = CFG.reelStopMs[Math.min(index, CFG.reelStopMs.length - 1)];
  if (!suspenseSym) return base;
  return base * (CFG.suspenseStopScale[suspenseSym] || 1);
}

// 找停点：物理带上第一个满足条件的格子（近失时要求上一格是"差一点"的符号）
function findStopTarget(curOffset, minDist, finalSym, grazeSym) {
  const start = Math.ceil(curOffset + minDist);
  const scan = (needGraze) => {
    for (let step = 0; step < STRIP_LEN * 12; step++) {
      const idx = start + step;
      const sym = STRIP[(((idx % STRIP_LEN) + STRIP_LEN) % STRIP_LEN)];
      if (sym !== finalSym) continue;
      if (needGraze) {
        const above = STRIP[((((idx + 1) % STRIP_LEN) + STRIP_LEN) % STRIP_LEN)];
        if (above !== grazeSym) continue;
      }
      return idx;
    }
    return null;
  };
  let t = grazeSym ? scan(true) : null;
  if (t == null) t = scan(false);
  if (t == null) t = start + 1;
  return t;
}

// 近失回弹关键帧：停驻 → 快弹 → 到整格 → 越过静止位一点 → 收回（线性插值）
function nudgeValueAt(u) {
  const keys = [
    [0, 0],
    [CFG.nudgeHold, 0],
    [0.40, -0.30],
    [0.56, -1.00],
    [0.70, -1.14],
    [1, -1.00],
  ];
  for (let i = 1; i < keys.length; i++) {
    if (u <= keys[i][0]) {
      const u0 = keys[i - 1][0], v0 = keys[i - 1][1];
      const u1 = keys[i][0], v1 = keys[i][1];
      if (u1 <= u0) return v1;
      return v0 + ((v1 - v0) * (u - u0)) / (u1 - u0);
    }
  }
  return -1;
}

function stopAllReels(s, now) {
  if (!s || s.closed) return;
  if (s.phase !== "ready") return; // 加速未满速不允许停
  s.phase = "stopping";
  if (s.stopBtn) s.stopBtn.disabled = true;
  if (s.autoStopTimer) {
    clearTimeout(s.autoStopTimer);
    s.autoStopTimer = null;
  }

  const syms = s.entry.symbols;
  const suspenseSym = syms[0] === syms[1] ? syms[0] : null;
  const nearMiss = suspenseSym !== null && syms[2] !== syms[0];

  if (suspenseSym && (CFG.suspenseHeartbeatSymbols || []).indexOf(suspenseSym) >= 0) {
    Sound.playOne("suspense.wav");
  }

  for (let i = 0; i < 3; i++) {
    const r = s.reels[i];
    const dur = reelStopDurationMs(i, i === 2 ? suspenseSym : null);
    const minDist = CFG.spinCellsPerSec * (dur / 1000) / 2 + 0.5;
    const graze = (i === 2 && nearMiss) ? suspenseSym : null;
    const t = findStopTarget(r.offset, minDist, syms[i], graze);
    const isNear = i === 2 && nearMiss;
    r.finalTarget = t;
    r.parkTarget = isNear ? t + CFG.nudgeCells : t;
    r.target = r.parkTarget;
    r.isNearMissReel = isNear;
    r.duration = dur;
    r.dist = Math.max(0.001, r.target - r.offset);
    r.p = clamp(1 - r.dist / (CFG.spinCellsPerSec * (dur / 1000)), 0.05, 0.75);
    r.phase = "stopping";
  }
}

function finishReelStop(s, r, now) {
  Sound.playOne("reel_stop.wav");
  const idx = s.reels.indexOf(r);
  Sound.stopLoop("spin" + idx);
  try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) {}

  if (r.isNearMissReel) {
    r.phase = "nudging";
    r.nudgeStart = now;
    r.offset = r.parkTarget;
    r.nudgeVal = 0;
  } else {
    r.phase = "stopped";
  }

  s.stoppedCount += 1;
  if (s.stoppedCount >= 3) slotAllStopped(s, now);
}

function slotAllStopped(s, now) {
  if (!s || s.resultShown) return;
  s.resultShown = true;
  Sound.stopAllLoops();

  const entry = s.entry;
  const syms = entry.symbols;
  const triple = syms[0] === syms[1] && syms[1] === syms[2];
  const nearMiss = syms[0] === syms[1] && syms[2] !== syms[0];

  let matchSym = null;
  if (triple) {
    matchSym = syms[0];
  } else {
    const counts = {};
    syms.forEach((x) => { counts[x] = (counts[x] || 0) + 1; });
    matchSym = Object.keys(counts).filter((k) => counts[k] >= 2)[0] || null;
  }
  if (matchSym && SYM_DRAW[matchSym]) {
    for (let i = 0; i < 3; i++) {
      if (syms[i] === matchSym) {
        s.reels[i].flashColor = SYM_DRAW[matchSym].glow;
        s.reels[i].flashStrength = 0;
      }
    }
    s.flashStart = now;
  }

  const resultEl = document.getElementById("slotResult");
  resultEl.textContent = describeEntry(entry);
  resultEl.style.color = matchSym && SYM_DRAW[matchSym] ? SYM_DRAW[matchSym].glow : "#98a1b5";

  if (entry.outcome !== "blank") {
    Sound.playOne("slot_win.wav");
    try { if (navigator.vibrate) navigator.vibrate([25, 40, 25]); } catch (e) {}
  }

  if (s.stopBtn) s.stopBtn.classList.add("hidden");
  if (s.closeBtn) s.closeBtn.classList.remove("hidden");

  const label = document.getElementById("nearMissLabel");
  label.classList.add("hidden");
  label.textContent = "";
  if (nearMiss) {
    s.nearMissTimer = setTimeout(() => showNearMiss(s), CFG.nearMissDelayMs);
  }
}

function showNearMiss(s) {
  if (!slotState || slotState !== s || s.closed) return;
  const pairSym = s.entry.symbols[0];
  const label = document.getElementById("nearMissLabel");
  const color = (CFG.nearMissColors || {})[pairSym] || "#ff9f43";
  const size = (CFG.nearMissFontSizes || {})[pairSym] || 16;
  label.textContent = (CFG.nearMissTexts || {})[pairSym] || "差一点！";
  label.style.color = color;
  label.style.fontSize = size + "px";
  label.classList.remove("hidden");

  Sound.playOne((CFG.nearMissSounds || {})[pairSym] || "near_miss.wav");
  try { if (navigator.vibrate) navigator.vibrate(30); } catch (e) {}

  let left = (CFG.nearMissBlinkCount || {})[pairSym] || 5;
  s.blinkTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(s.blinkTimer);
      s.blinkTimer = null;
      label.style.color = color;
      return;
    }
    label.style.color = (left % 2) ? color : "#5a5e6e";
  }, CFG.nearMissBlinkMs);
}

function slotLoop(now) {
  const s = slotState;
  if (!s || s.closed) return;
  if (!s.lastFrame) s.lastFrame = now;
  const dt = Math.min(0.05, Math.max(0.001, (now - s.lastFrame) / 1000));
  s.lastFrame = now;
  let active = false;

  if (s.phase === "accel") {
    const u = Math.min(1, (now - s.startAt) / CFG.spinAccelMs);
    const factor = u <= 0 ? 0 : u >= 1 ? 1 : (3 * u * u - 2 * u * u * u);
    const speed = CFG.spinCellsPerSec * factor;
    for (const r of s.reels) {
      const prevCell = Math.floor(r.offset);
      r.offset += speed * dt;
      r.speed = speed;
      // 起步低速时过格“哒…哒”声（与减速段同一阈值）
      if (Math.floor(r.offset) !== prevCell && speed <= CFG.tickSoundCellsPerSec) {
        Sound.playOne("reel_tick.wav", 0.5);
      }
    }
    if (u >= 1) {
      s.phase = "ready";
      if (s.stopBtn) s.stopBtn.disabled = false;
    }
    active = true;
  } else if (s.phase === "ready") {
    for (const r of s.reels) {
      r.offset += CFG.spinCellsPerSec * dt;
      r.speed = CFG.spinCellsPerSec;
    }
    active = true;
  } else if (s.phase === "stopping") {
    let moving = false;
    for (const r of s.reels) {
      if (r.phase === "stopping") {
        const remaining = r.target - r.offset;
        if (remaining <= 1e-6) {
          r.offset = r.target;
          finishReelStop(s, r, now);
        } else {
          const speed = CFG.spinCellsPerSec * Math.pow(Math.max(remaining / r.dist, 1e-9), r.p);
          const step = Math.min(remaining, speed * dt);
          const prevCell = Math.floor(r.offset);
          r.offset += step;
          if (Math.floor(r.offset) !== prevCell && speed <= CFG.tickSoundCellsPerSec) {
            Sound.playOne("reel_tick.wav", 0.55);
          }
          moving = true;
        }
      } else if (r.phase === "nudging") {
        const t = now - r.nudgeStart;
        const u = clamp(t / CFG.nudgeMs, 0, 1);
        const val = nudgeValueAt(u);
        r.offset = r.parkTarget;
        r.nudgeVal = val;
        if (u >= 1) {
          r.offset = r.finalTarget;
          r.nudgeVal = 0;
          r.phase = "stopped";
        }
        if (r.phase === "nudging") moving = true;
      }
    }
    active = moving;
  }

  if (s.flashStart) {
    const ft = now - s.flashStart;
    const fu = clamp(ft / 150, 0, 1);
    const fe = 1 - Math.pow(1 - fu, 3); // OutCubic
    for (const r of s.reels) {
      if (r.flashColor) r.flashStrength = fe;
    }
    if (ft < 150) active = true;
  }

  for (const r of s.reels) {
    drawReelCanvas(r.canvas, r.offset, r.flashColor, r.flashStrength, r.nudgeVal || 0);
  }

  if (active) {
    rafId = requestAnimationFrame(slotLoop);
  } else {
    if (s.phase === "stopping") s.phase = "done";
    rafId = null;
  }
}

function openSlot(entry) {
  stopSlotAnimation();

  const overlay = document.getElementById("slotOverlay");
  const stopBtn = document.getElementById("slotStop");
  const closeBtn = document.getElementById("slotClose");
  const resultEl = document.getElementById("slotResult");
  const nearLabel = document.getElementById("nearMissLabel");

  document.getElementById("slotSub").textContent =
    "完成：" + entry.goalTitle + (entry.forced ? " · 保底触发" : "");
  resultEl.textContent = "转轮转动中…";
  resultEl.style.color = "#e7ebf5";
  nearLabel.classList.add("hidden");
  nearLabel.textContent = "";
  stopBtn.disabled = true;
  stopBtn.classList.remove("hidden");
  closeBtn.classList.add("hidden");
  overlay.classList.remove("hidden");

  const s = {
    entry: entry,
    reels: [0, 1, 2].map((i) => ({
      canvas: document.getElementById("reel" + i),
      offset: Math.floor(Math.random() * STRIP_LEN),
      phase: "spin",
      target: 0,
      parkTarget: 0,
      finalTarget: 0,
      dist: 1,
      p: 0.5,
      speed: 0,
      isNearMissReel: false,
      nudgeStart: 0,
      nudgeVal: 0,
      flashColor: null,
      flashStrength: 0,
    })),
    phase: "accel",
    startAt: performance.now(),
    lastFrame: 0,
    stoppedCount: 0,
    resultShown: false,
    closed: false,
    flashStart: 0,
    stopBtn: stopBtn,
    closeBtn: closeBtn,
    autoStopTimer: null,
    nearMissTimer: null,
    blinkTimer: null,
  };
  slotState = s;

  for (const r of s.reels) drawReelCanvas(r.canvas, r.offset, null, 0, 0);

  Sound.playLoop("spin0", "slot_spin_a.wav", 0.45);
  Sound.playLoop("spin1", "slot_spin_b.wav", 0.45);
  Sound.playLoop("spin2", "slot_spin_c.wav", 0.45);

  s.autoStopTimer = setTimeout(() => {
    if (slotState === s && s.phase === "ready") stopAllReels(s, performance.now());
  }, CFG.autoStopMs);

  stopBtn.onclick = () => {
    if (slotState === s) stopAllReels(s, performance.now());
  };
  closeBtn.onclick = closeSlot;

  if (rafId) cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(slotLoop);
}

function stopSlotAnimation() {
  const s = slotState;
  if (s) {
    s.closed = true;
    if (s.autoStopTimer) clearTimeout(s.autoStopTimer);
    if (s.nearMissTimer) clearTimeout(s.nearMissTimer);
    if (s.blinkTimer) clearInterval(s.blinkTimer);
  }
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  Sound.stopAllLoops();
  slotState = null;
  try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
}

function closeSlot() {
  stopSlotAnimation();
  document.getElementById("slotOverlay").classList.add("hidden");
  renderAll();
  syncPending();
}

// ---------- 渲染 ----------

function renderHeader() {
  const d = state.daily || {};
  document.getElementById("topCredit").textContent = state.pendingCredits || 0;
  document.getElementById("creditBig").textContent = state.pendingCredits || 0;
  document.getElementById("statCompleted").textContent = d.completed || 0;
  document.getElementById("statGold").textContent = fmt(state.inventory.gold);
  document.getElementById("statDiamond").textContent = fmt(state.inventory.diamond);

  const p = state.slot.pity || 0;
  const limit = state.settings.pityLimit;
  const left = Math.max(1, limit - p);
  document.getElementById("pityLine").textContent =
    `老虎机保底：已连续 ${p} 次未触发，再 ${left} 次内必出`;

  const openBtn = document.getElementById("openDouyinBtn");
  if (openBtn) {
    openBtn.textContent = "▶ 打开抖音（内置浏览器）· 剩余 " + (state.pendingCredits || 0) + " 次";
  }
}

function renderHistory() {
  const el = document.getElementById("historyList");
  const list = state.slot.history || [];
  if (!list.length) {
    el.innerHTML = '<div class="empty">还没有开奖记录，去完成一个任务吧</div>';
    return;
  }
  el.innerHTML = list.slice(0, 20).map((entry) => {
    const syms = (entry.symbols || []).map((s) => {
      const info = SYMBOLS[s];
      return `<span class="${info ? info.cls : ""}">${info ? info.ch : "?"}</span>`;
    }).join("");
    const time = new Date(entry.at || Date.now());
    const hh = String(time.getHours()).padStart(2, "0");
    const mm = String(time.getMinutes()).padStart(2, "0");
    return `<div class="history-item">
      <div class="history-sym">${syms}</div>
      <div class="history-main">
        <div class="history-title">${escapeHtml(entry.goalTitle || "任务")}${entry.forced ? " · 保底" : ""}</div>
        <div class="history-desc">${escapeHtml(describeEntry(entry))}</div>
      </div>
      <div class="history-time">${hh}:${mm}</div>
    </div>`;
  }).join("");
}

function goalSortKey(g, doneMode) {
  if (doneMode) {
    const v = g.doneAt || g.createdAt;
    return v ? v : -Infinity;
  }
  return g.createdAt ? g.createdAt : -Infinity;
}

function sortGoals(list, doneMode) {
  return list.slice().sort((a, b) => {
    const ka = goalSortKey(a, doneMode);
    const kb = goalSortKey(b, doneMode);
    if (ka === kb) return 0;
    return kb - ka;
  });
}

// ---------- 任务树辅助 ----------

function findGoal(id) {
  return state.goals.find((x) => x.id === id) || null;
}

function childrenOf(id) {
  return state.goals.filter((x) => x.parentId === id);
}

function isContainer(g) {
  return state.goals.some((x) => x.parentId === g.id);
}

function subtreeNodes(g) {
  const out = [g];
  childrenOf(g.id).forEach((c) => {
    subtreeNodes(c).forEach((n) => out.push(n));
  });
  return out;
}

function leavesOf(g) {
  return subtreeNodes(g).filter((n) => !isContainer(n));
}

function rollupActiveSec(g) {
  return leavesOf(g).reduce((sum, n) => sum + (Number(n.activeSec) || 0), 0);
}

function rollupTargetSec(g) {
  return leavesOf(g).reduce((sum, n) => sum + (Number(n.targetSec) || 0), 0);
}

// 文件夹式排序：同级只按创建时间倒序，完成状态变化不改变条目位置
function sortKids(list) {
  return list.slice().sort((a, b) => {
    const ka = goalSortKey(a, false);
    const kb = goalSortKey(b, false);
    if (ka === kb) return 0;
    return kb - ka;
  });
}

function activeRoot() {
  return state.goals.find((g) => !g.parentId && !g.done && g.status === "active") || null;
}

function firstUnfinishedLeaf(node) {
  const kids = sortKids(childrenOf(node.id));
  if (!kids.length) return node.done ? null : node;
  for (const k of kids) {
    const f = firstUnfinishedLeaf(k);
    if (f) return f;
  }
  return null;
}

function focusLeafOf(root) {
  if (!root) return null;
  const leaves = leavesOf(root).filter((l) => !l.done);
  if (!leaves.length) return null;
  if (root.focusId) {
    const chosen = leaves.find((l) => l.id === root.focusId);
    if (chosen) return chosen;
  }
  return firstUnfinishedLeaf(root);
}

function currentFocusLeaf() {
  return focusLeafOf(activeRoot());
}

function ancestorsOf(id) {
  const out = [];
  let cur = findGoal(id);
  const seen = new Set([id]);
  while (cur && cur.parentId) {
    if (seen.has(cur.parentId)) break;
    seen.add(cur.parentId);
    cur = findGoal(cur.parentId);
    if (!cur) break;
    out.push(cur);
  }
  return out;
}

function rootOf(node) {
  if (!node) return null;
  let cur = node;
  const seen = new Set();
  while (cur && cur.parentId && !seen.has(cur.id)) {
    seen.add(cur.id);
    const parent = findGoal(cur.parentId);
    if (!parent) break;
    cur = parent;
  }
  return cur && !cur.parentId ? cur : null;
}

// 把根任务的 focusId 同步到有效的未完成叶子；没有则清空
function syncRootFocus(root) {
  if (!root || root.parentId) return null;
  const leaf = root.done ? null : focusLeafOf(root);
  root.focusId = leaf ? leaf.id : null;
  return leaf;
}

function expandAncestors(id) {
  ancestorsOf(id).forEach((a) => {
    if (!a.parentId) collapsedGoals.delete(a.id);
    else expandedContainers.add(a.id);
  });
}

function fmtDur(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return h + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  return m + ":" + String(s).padStart(2, "0");
}

function isLeafLocked(n) {
  if (isContainer(n) || n.done) return false;
  const target = Number(n.targetSec) || 0;
  return target > 0 && (Number(n.activeSec) || 0) < target;
}

function nodeTimeText(n) {
  if (isContainer(n)) return "合计 " + fmtDur(rollupActiveSec(n));
  const target = Number(n.targetSec) || 0;
  return "运行 " + fmtDur(n.activeSec) + (target > 0 ? "/" + fmtDur(target) : "");
}

function detailTimeText(n) {
  if (!n.parentId) {
    return "累计运行 " + fmtDur(isContainer(n) ? rollupActiveSec(n) : n.activeSec);
  }
  if (isContainer(n)) return "合计运行 " + fmtDur(rollupActiveSec(n));
  const target = Number(n.targetSec) || 0;
  return "运行 " + fmtDur(n.activeSec) + (target > 0 ? " / " + fmtDur(target) : "");
}

// 文件夹式先序可见树：返回带 depth 的扁平行列表；折叠的分组不输出后代
function visibleTreeRows(root, ctx) {
  const rows = [];
  const walk = (parent, depth) => {
    const kids = sortKids(childrenOf(parent.id));
    for (const s of kids) {
      const container = isContainer(s);
      rows.push({ node: s, depth, container });
      if (container && expandedContainers.has(s.id)) walk(s, depth + 1);
    }
  };
  walk(root, 1);
  return rows;
}

function renderTreeRow(s, depth, container, ctx) {
  const isFocus = ctx.focusId === s.id;
  const inFocusPath = ctx.focusPath.has(s.id);
  const selected = ctx.selectedId === s.id;
  let rowCls = "tree-row " + (container ? "group" : "leaf");
  if (s.done) rowCls += " done";
  if (selected) rowCls += " selected";
  if (isFocus) rowCls += " focused";
  if (inFocusPath && !isFocus) rowCls += " focus-path";
  if (isLeafLocked(s)) rowCls += " locked";
  const indentStyle = depth > 0 ? ` style="margin-left:${depth * 18}px"` : "";

  let inner = "";
  if (container) {
    const leaves = leavesOf(s);
    const doneLeaves = leaves.filter((l) => l.done).length;
    const expanded = expandedContainers.has(s.id);
    const isCurrent = isFocus || inFocusPath;
    const marker = s.done ? "✓" : isCurrent ? "●" : "";
    const markerCls = s.done ? "marker-done" : isCurrent ? "marker-current" : "";
    inner += `<button class="fold-btn tree-fold ${expanded ? "" : "collapsed"}" data-sub-fold="${s.id}" aria-label="展开或折叠">▾</button>`;
    inner += `<span class="tree-marker ${markerCls}">${marker || "&nbsp;"}</span>`;
    inner += `<span class="tree-title">${escapeHtml(s.title)}</span>`;
    inner += `<span class="tree-count">(${doneLeaves}/${leaves.length})</span>`;
    if (selected || isCurrent) {
      inner += `<span class="tree-stat" data-time-id="${s.id}">${nodeTimeText(s)}</span>`;
    }
  } else {
    // 叶子保留折叠列占位，保证与同层文件夹的标记/标题对齐
    inner += `<span class="tree-fold-spacer"></span>`;
    const marker = s.done ? "✓" : isFocus ? "●" : "○";
    const markerCls = s.done ? "marker-done" : isFocus ? "marker-current" : "";
    inner += `<span class="tree-marker ${markerCls}">${marker}</span>`;
    inner += `<span class="tree-title">${escapeHtml(s.title)}</span>`;
    if (selected || isFocus) {
      inner += `<span class="tree-stat" data-time-id="${s.id}">${nodeTimeText(s)}</span>`;
    }
  }
  return `<div class="${rowCls}"${indentStyle} data-node="${s.id}" data-select-node="${s.id}">${inner}</div>`;
}

function renderDetailActionsHtml(root, node, includeRootActions) {
  if (root.done) return "";
  if (node === root) {
    const btns = [];
    if (root.status === "active") {
      btns.push(`<button class="detail-btn pause" data-toggle-status="${root.id}">暂停</button>`);
    } else {
      btns.push(`<button class="detail-btn start" data-toggle-status="${root.id}">开始运行</button>`);
    }
    if (includeRootActions) {
      btns.push(`<button class="detail-btn primary" data-complete="${root.id}">完成任务</button>`);
      btns.push(`<button class="detail-btn danger" data-del="${root.id}">删除</button>`);
    }
    return `<div class="detail-actions">${btns.join("")}</div>`;
  }
  if (isContainer(node)) {
    if (node.done) return "";
    return `<div class="detail-actions">
      <button class="detail-btn primary" data-complete="${node.id}">完成</button>
      <button class="detail-btn danger" data-del="${node.id}">删除</button>
    </div>`;
  }
  if (node.done) return "";

  const btns = [];
  const activeRoot = root.status === "active" ? root : null;
  const current = activeRoot ? currentFocusLeaf() : null;
  const currentId = current && rootOf(current) === root ? current.id : null;
  if (currentId === node.id) {
    btns.push(`<button class="detail-btn pause" data-toggle-status="${root.id}">暂停</button>`);
  } else {
    btns.push(`<button class="detail-btn start" data-focus-node="${node.id}">开始运行</button>`);
  }
  if (!isLeafLocked(node)) {
    btns.push(`<button class="detail-btn primary" data-complete="${node.id}">完成</button>`);
  }
  if (!node.isLegacy) {
    btns.push(`<button class="detail-btn ghost" data-decompose="${node.id}">分解</button>`);
  }
  btns.push(`<button class="detail-btn danger" data-del="${node.id}">删除</button>`);
  return `<div class="detail-actions">${btns.join("")}</div>`;
}

function renderDetailPanelHtml(root, node, opts) {
  const isRoot = node === root;
  const container = !isRoot && isContainer(node);
  const tag = isRoot ? "任务" : container ? "分组" : "子任务";
  const lines = [];

  if (isRoot) {
    const status = root.done ? "已完成" : root.status === "active" ? "进行中" : "已暂停";
    const hasSubs = childrenOf(root.id).length > 0;
    const leaves = hasSubs ? leavesOf(root) : [];
    const doneLeaves = leaves.filter((l) => l.done).length;
    lines.push(`<span class="detail-tag">${tag} · ${status}</span>`);
    let line = `<span data-detail-time="${root.id}">${detailTimeText(root)}</span>`;
    if (hasSubs) line += ` · 子任务 ${doneLeaves}/${leaves.length}`;
    lines.push(line);
    const reward = root.reward || CFG.topReward;
    lines.push(`完成奖励 金${fmt(reward.gold)} · 钻${fmt(reward.diamond)}`);
  } else if (container) {
    const leaves = leavesOf(node);
    const doneLeaves = leaves.filter((l) => l.done).length;
    lines.push(`<span class="detail-tag">${tag}</span> · 子任务 ${doneLeaves}/${leaves.length}`);
    lines.push(`<span data-detail-time="${node.id}">${detailTimeText(node)}</span>`);
    const reward = node.reward || CFG.subtaskReward;
    lines.push(`完成奖励 金${fmt(reward.gold)} · 钻${fmt(reward.diamond)}`);
  } else {
    let meta = `<span data-detail-time="${node.id}">${detailTimeText(node)}</span>`;
    if (node.isLegacy) meta += ` · 原进度`;
    lines.push(meta);
    const reward = node.reward || CFG.subtaskReward;
    lines.push(`完成奖励 金${fmt(reward.gold)} · 钻${fmt(reward.diamond)}`);
  }

  const actions = renderDetailActionsHtml(root, node, !!(opts && opts.rootActions));
  return `<div class="goal-detail">
    <div class="detail-title">${escapeHtml(node.title)}</div>
    <div class="detail-stats">${lines.map((l) => `<div class="detail-stat-line">${l}</div>`).join("")}</div>
    ${actions}
  </div>`;
}

function subAddBarHtml(root, targetTitle, parentId) {
  const min = clamp(Number(state.settings.subtaskMinMinutes) || 10, 1, 999);
  return `<div class="sub-add-bar" data-add-parent="${parentId || ""}">
    <div class="sub-add-label">正在向「${escapeHtml(targetTitle)}」添加子任务</div>
    <div class="sub-add-row">
      <input class="sub-add-input" data-add-input="${root.id}" type="text" maxlength="60" placeholder="子任务标题…" autocomplete="off">
      <input class="sub-add-min" data-add-min="${root.id}" type="number" min="1" max="999" step="1" value="${min}" title="新子任务最少运行分钟" aria-label="最少运行分钟">
      <span class="sub-add-unit">分</span>
      <button class="sub-add-btn" data-add-submit="${root.id}">添加</button>
    </div>
  </div>`;
}

function renderSubAddBar(root, selectedNode) {
  if (root.done || root.status !== "active") return "";
  const parentNode = selectedNode !== root && isContainer(selectedNode) ? selectedNode : null;
  const target = parentNode || root;
  return subAddBarHtml(root, target.title, parentNode ? parentNode.id : "");
}

function renderGoalCard(g) {
  let selId = selectedNodeByRoot.get(g.id) || "";
  let selNode = null;
  if (selId) {
    const n = findGoal(selId);
    if (!n || rootOf(n) !== g) {
      selId = "";
      selectedNodeByRoot.delete(g.id);
      selNode = null;
    } else {
      selNode = n;
    }
  }

  const hasSubs = childrenOf(g.id).length > 0;
  const leaves = hasSubs ? leavesOf(g) : [];
  const doneLeaves = leaves.filter((l) => l.done).length;
  const isActive = !g.done && g.status === "active";
  const isPaused = !g.done && !isActive;
  const collapsed = collapsedGoals.has(g.id);
  const fl = isActive ? focusLeafOf(g) : null;
  const ctx = {
    focusId: fl ? fl.id : null,
    focusPath: new Set(fl ? ancestorsOf(fl.id).map((a) => a.id) : []),
    selectedId: selId,
  };

  const noteHtml = g.note ? `<div class="goal-note-text">${escapeHtml(g.note)}</div>` : "";
  const rootSelected = selId === g.id;
  let rootCls = "tree-row root" + (rootSelected ? " selected" : "") + (g.done ? " done" : "");
  if (isActive) rootCls += " running";
  if (isPaused) rootCls += " paused";
  let rootInner = "";
  const showRootFold = hasSubs || isActive;
  if (showRootFold) {
    rootInner += `<button class="fold-btn tree-fold ${collapsed ? "collapsed" : ""}" data-fold="${g.id}" aria-label="展开或折叠">▾</button>`;
  } else {
    rootInner += `<span class="tree-fold-spacer"></span>`;
  }
  const rootMarker = g.done ? "✓" : isActive ? "●" : "";
  const rootMarkerCls = g.done ? "marker-done" : isActive ? "marker-current" : "";
  rootInner += `<span class="tree-marker ${rootMarkerCls}">${rootMarker || "&nbsp;"}</span>`;
  rootInner += `<span class="tree-title">${escapeHtml(g.title)}</span>`;
  if (hasSubs) rootInner += `<span class="tree-count">(${doneLeaves}/${leaves.length})</span>`;

  const treeRows = !collapsed ? visibleTreeRows(g, ctx) : [];
  const childrenHtml = treeRows.length
    ? treeRows.map((r) => renderTreeRow(r.node, r.depth, r.container, ctx)).join("")
    : "";
  const emptyFolderHtml = !collapsed && !hasSubs && isActive
    ? '<div class="tree-empty">添加任务后开始累计奖励</div>'
    : "";
  const addBar = renderSubAddBar(g, selNode || g);
  const detail = selNode ? renderDetailPanelHtml(g, selNode) : "";
  const footer = g.done ? "" : `<div class="goal-footer">
    <button class="btn ${isActive ? "primary" : "ghost"}" data-complete="${g.id}">完成任务</button>
    <button class="btn danger" data-del="${g.id}">删除</button>
  </div>`;

  return `<div class="goal-card ${g.done ? "done" : ""} ${isPaused ? "paused" : ""}">
    ${noteHtml}
    <div class="goal-tree">
      <div class="${rootCls}" data-node="${g.id}" data-select-root="${g.id}">${rootInner}</div>
      ${childrenHtml}
      ${emptyFolderHtml}
    </div>
    ${addBar}
    ${detail}
    ${footer}
  </div>`;
}

function renderHomeTaskTree(unfinished, activeRootTask, focusLeaf) {
  const listEl = document.getElementById("homeGoalList");
  const addEl = document.getElementById("homeSubAddBar");
  const detailEl = document.getElementById("homeDetailPanel");

  let sel = null;
  let selRoot = null;
  if (homeSelectedId) {
    const n = findGoal(homeSelectedId);
    const r = n ? rootOf(n) : null;
    if (!n || !r || r.done) {
      homeSelectedId = null;
    } else {
      sel = n;
      selRoot = r;
    }
  }

  const ctx = {
    focusId: focusLeaf ? focusLeaf.id : null,
    focusPath: new Set(focusLeaf ? ancestorsOf(focusLeaf.id).map((a) => a.id) : []),
    selectedId: homeSelectedId || "",
  };

  if (listEl) {
    listEl.innerHTML = unfinished.length
      ? unfinished.map((g) => {
        const isActive = g.status === "active";
        const hasSubs = childrenOf(g.id).length > 0;
        const leaves = hasSubs ? leavesOf(g) : [];
        const doneLeaves = leaves.filter((l) => l.done).length;
        const collapsed = collapsedGoals.has(g.id);
        const selected = homeSelectedId === g.id;
        let rootCls = "tree-row root" + (selected ? " selected" : "") + (isActive ? " running" : " paused");
        let rootInner = "";
        const showRootFold = hasSubs || isActive;
        if (showRootFold) {
          rootInner += `<button class="fold-btn tree-fold ${collapsed ? "collapsed" : ""}" data-fold="${g.id}" aria-label="展开或折叠">▾</button>`;
        } else {
          rootInner += `<span class="tree-fold-spacer"></span>`;
        }
        const marker = isActive ? "●" : "";
        rootInner += `<span class="tree-marker ${isActive ? "marker-current" : ""}">${marker || "&nbsp;"}</span>`;
        rootInner += `<span class="tree-title">${escapeHtml(g.title)}</span>`;
        if (hasSubs) rootInner += `<span class="tree-count">(${doneLeaves}/${leaves.length})</span>`;

        const rows = !collapsed ? visibleTreeRows(g, ctx) : [];
        const rowsHtml = rows.map((r) => renderTreeRow(r.node, r.depth, r.container, ctx)).join("");
        const emptyFolder = !collapsed && !hasSubs && isActive
          ? '<div class="tree-empty">添加任务后开始累计奖励</div>'
          : "";
        return `<div class="home-root-block">
          <div class="${rootCls}" data-node="${g.id}" data-select-root="${g.id}">${rootInner}</div>
          ${rowsHtml}
          ${emptyFolder}
        </div>`;
      }).join("")
      : '<div class="empty">暂无未完成任务，点下方「新建顶层任务」添加</div>';
  }

  if (addEl) {
    let targetRoot = null;
    let parentNode = null;
    if (sel) {
      targetRoot = selRoot;
      if (sel !== targetRoot && isContainer(sel)) parentNode = sel;
    } else {
      targetRoot = activeRootTask;
    }
    if (targetRoot && !targetRoot.done && targetRoot.status === "active") {
      addEl.innerHTML = subAddBarHtml(
        targetRoot,
        parentNode ? parentNode.title : targetRoot.title,
        parentNode ? parentNode.id : ""
      );
    } else if (sel && targetRoot && targetRoot.status !== "active") {
      addEl.innerHTML = '<div class="home-paused-hint">先开始运行任务后可添加子任务</div>';
    } else {
      addEl.innerHTML = "";
    }
  }

  if (detailEl) {
    detailEl.innerHTML = sel && selRoot
      ? renderDetailPanelHtml(selRoot, sel, { rootActions: true })
      : "";
  }
}

function renderGoals() {
  const activeList = document.getElementById("activeList");
  const pausedList = document.getElementById("pausedList");
  const doneList = document.getElementById("doneList");
  const tops = state.goals.filter((g) => !g.parentId);
  const unfinished = sortGoals(tops.filter((g) => !g.done), false);
  const active = unfinished.filter((g) => g.status === "active");
  const paused = unfinished.filter((g) => g.status !== "active");
  const done = sortGoals(tops.filter((g) => g.done), true);

  // 聚焦路径自动展开（仅在焦点叶子变化时触发，之后允许手动折叠）
  const ar = activeRoot();
  const fl = ar ? focusLeafOf(ar) : null;
  if (fl && fl.id !== lastFocusLeafId) {
    lastFocusLeafId = fl.id;
    expandAncestors(fl.id);
  }

  renderHomeTaskTree(unfinished, ar, fl);
  if (activeList) {
    activeList.innerHTML = active.length
      ? active.map((g) => renderGoalCard(g)).join("")
      : '<div class="empty">暂无进行中的任务</div>';
  }
  if (pausedList) {
    pausedList.innerHTML = paused.length
      ? paused.map((g) => renderGoalCard(g)).join("")
      : '<div class="empty">暂无已暂停的任务</div>';
  }
  if (doneList) {
    doneList.innerHTML = done.length
      ? done.map((g) => renderGoalCard(g)).join("")
      : '<div class="empty">暂无已完成的任务</div>';
  }
  const ac = document.getElementById("activeCount");
  const dc = document.getElementById("doneCount");
  const pc = document.getElementById("pausedCount");
  if (ac) ac.textContent = active.length;
  if (dc) dc.textContent = done.length;
  if (pc) pc.textContent = paused.length;
}

function toggleGoalStatus(id) {
  const g = state.goals.find((x) => x.id === id);
  if (!g || g.done || g.parentId) return;
  if (g.status === "active") {
    g.status = "paused";
    showToast(`「${g.title}」已暂停`);
  } else {
    state.goals.forEach((x) => {
      if (!x.parentId && !x.done && x.id !== id && x.status === "active") x.status = "paused";
    });
    g.status = "active";
    lastFocusLeafId = null;
    showToast(`「${g.title}」开始进行`);
  }
  lastTickAt = Date.now();
  persist();
  renderAll();
}

// 计时时只更新时间和锁定样式，不重建整个列表
function updateTimerDom() {
  if (!state) return;
  document.querySelectorAll("[data-time-id]").forEach((el) => {
    const n = findGoal(el.dataset.timeId);
    if (n) el.textContent = nodeTimeText(n);
  });
  document.querySelectorAll("[data-detail-time]").forEach((el) => {
    const n = findGoal(el.dataset.detailTime);
    if (n) el.textContent = detailTimeText(n);
  });
  document.querySelectorAll(".tree-row[data-node]").forEach((row) => {
    const n = findGoal(row.dataset.node);
    if (n) row.classList.toggle("locked", isLeafLocked(n));
  });
}

// 前台计时：只给「当前进行中任务」的聚焦叶子累计运行时间
function tickActiveTimer() {
  const now = Date.now();
  const dt = Math.min(3, Math.max(0, (now - lastTickAt) / 1000));
  lastTickAt = now;
  if (!state || document.visibilityState !== "visible") return;
  const leaf = currentFocusLeaf();
  if (!leaf) return;
  const before = Number(leaf.activeSec) || 0;
  const target = Number(leaf.targetSec) || 0;
  leaf.activeSec = round(before + dt, 1);
  updateTimerDom();
  if (target > 0 && before < target && leaf.activeSec >= target) {
    showToast(`「${leaf.title}」已运行达标，可以完成了`);
  }
  if (now - lastTimerPersistAt >= 10000) {
    lastTimerPersistAt = now;
    persist();
  }
}

function updatePityHint() {
  const pct = Math.round(state.settings.triggerChance * 100);
  document.getElementById("setChanceVal").textContent = pct + "%";
  document.getElementById("pityHint").textContent =
    `当前：每次完成有 ${pct}% 概率弹老虎机；连续 ${state.settings.pityLimit} 次内必出一次。`;
}

function renderSettings() {
  document.getElementById("setChance").value = Math.round(state.settings.triggerChance * 100);
  document.getElementById("setPity").value = state.settings.pityLimit;
  const minMin = document.getElementById("setMinMin");
  if (minMin) minMin.value = state.settings.subtaskMinMinutes == null ? 10 : state.settings.subtaskMinMinutes;
  document.getElementById("setVia").checked = !!state.settings.allowViaPoll;
  document.getElementById("setSound").checked = state.settings.soundEnabled !== false;
  document.getElementById("setVolume").value = Math.round((state.settings.soundVolume == null ? 0.8 : state.settings.soundVolume) * 100);
  document.getElementById("setVolumeVal").textContent =
    Math.round((state.settings.soundVolume == null ? 0.8 : state.settings.soundVolume) * 100) + "%";
  updatePityHint();
}

function renderAll() {
  ensureDaily();
  if (state.settings) {
    Sound.setEnabled(state.settings.soundEnabled !== false);
    Sound.setVolume(state.settings.soundVolume == null ? 0.8 : state.settings.soundVolume);
  }
  renderHeader();
  renderHistory();
  renderGoals();
  if (activeTab === "settings") renderSettings();
  updatePityHint();
}

// ---------- 任务操作 ----------

function createGoal(title, note) {
  title = String(title || "").trim();
  note = String(note || "").trim();
  if (!title) {
    showToast("请输入任务标题");
    return null;
  }
  const hasActive = state.goals.some(
    (g) => !g.parentId && !g.done && g.status === "active");
  const root = {
    id: uid("g"),
    title,
    note,
    parentId: null,
    done: false,
    status: hasActive ? "paused" : "active",
    createdAt: Date.now(),
    doneAt: null,
    reward: Object.assign({}, CFG.topReward),
  };
  state.goals.push(root);
  persist();
  renderAll();
  showToast(hasActive ? "已创建任务（已暂停，点「开始运行」）" : "已创建任务");
  return root;
}

function addGoal() {
  const input = document.getElementById("newGoalInput");
  const noteInput = document.getElementById("newGoalNote");
  const root = createGoal(input.value, noteInput ? noteInput.value : "");
  if (!root) return;
  input.value = "";
  if (noteInput) noteInput.value = "";
  input.blur();
}

function addQuickGoal() {
  const title = prompt("任务标题：", "");
  if (title === null) return;
  createGoal(title, "");
}

function focusLeaf(id) {
  const leaf = findGoal(id);
  if (!leaf || leaf.done || isContainer(leaf)) return;
  const root = rootOf(leaf);
  if (!root || root.done) return;
  root.focusId = leaf.id;
  lastFocusLeafId = null;
  lastTickAt = Date.now();
  expandAncestors(leaf.id);
  if (root.status !== "active") root.status = "active";
  state.goals.forEach((x) => {
    if (!x.parentId && !x.done && x.id !== root.id && x.status === "active") x.status = "paused";
  });
  persist();
  renderAll();
  showToast(`已聚焦「${leaf.title}」`);
}

function addSubtask(rootId, sourceEl) {
  const root = findGoal(rootId);
  if (!root || root.parentId || root.done) return;
  if (root.status !== "active") {
    showToast("请先开始运行任务，再添加子任务");
    return;
  }
  const bar = (sourceEl && sourceEl.closest(".sub-add-bar")) ||
    (sourceEl && sourceEl.closest(".goal-card") && sourceEl.closest(".goal-card").querySelector(".sub-add-bar"));
  if (!bar) return;
  const input = bar.querySelector(".sub-add-input");
  const minInput = bar.querySelector(".sub-add-min");
  const title = input ? input.value.trim() : "";
  if (!title) {
    showToast("请输入子任务标题");
    return;
  }
  let minutes = parseInt(minInput ? minInput.value : state.settings.subtaskMinMinutes, 10);
  if (!Number.isFinite(minutes)) minutes = Number(state.settings.subtaskMinMinutes) || 10;
  minutes = clamp(minutes, 1, 999);
  state.settings.subtaskMinMinutes = minutes;

  let parentId = null;
  const hasParentAttr = !!(bar && bar.dataset &&
    Object.prototype.hasOwnProperty.call(bar.dataset, "addParent"));
  if (hasParentAttr) {
    parentId = bar.dataset.addParent || null;
    if (parentId) {
      const parent = findGoal(parentId);
      if (!parent || parent === root || rootOf(parent) !== root || !isContainer(parent)) {
        parentId = null;
      }
    }
  } else {
    const selId = selectedNodeByRoot.get(root.id) || "";
    let parent = selId ? findGoal(selId) : null;
    if (parent && (parent === root || rootOf(parent) !== root || !isContainer(parent))) parent = null;
    parentId = parent ? parent.id : null;
  }
  const siblingParentId = parentId || root.id;
  const existing = new Set(childrenOf(siblingParentId).map((s) => s.title.trim()));
  if (existing.has(title)) {
    showToast("已有同名子任务");
    return;
  }

  const now = Date.now();
  const hasSubsBefore = childrenOf(root.id).length > 0;
  if (!parentId && !hasSubsBefore && Number(root.activeSec) > 0 && !root.isLegacy) {
    // 扁平根任务新增子任务：原有进度迁入 legacy 叶子（与桌面版一致）
    state.goals.push({
      id: uid("s"),
      title: root.title + "（原进度）",
      note: "",
      parentId: root.id,
      done: false,
      status: null,
      isLegacy: true,
      activeSec: Number(root.activeSec) || 0,
      targetSec: 600,
      createdAt: now - 1000,
      doneAt: null,
      reward: Object.assign({}, CFG.subtaskReward),
    });
    root.activeSec = 0;
    root.targetSec = 0;
    root.isLegacy = false;
  } else if (!hasSubsBefore) {
    root.activeSec = 0;
    root.targetSec = 0;
    root.isLegacy = false;
  }

  const sub = {
    id: uid("s"),
    title,
    note: "",
    parentId: siblingParentId,
    done: false,
    status: null,
    isLegacy: false,
    activeSec: 0,
    targetSec: minutes * 60,
    createdAt: now,
    doneAt: null,
    reward: Object.assign({}, CFG.subtaskReward),
  };
  state.goals.push(sub);

  if (parentId) expandedContainers.add(parentId);
  else collapsedGoals.delete(root.id);
  expandAncestors(sub.id);
  syncRootFocus(root);
  lastFocusLeafId = null;
  persist();
  renderAll();
  showToast(`已添加子任务「${title}」`);
}

function decomposeGoal(id) {
  const node = findGoal(id);
  if (!node || node.done) return;
  const root = rootOf(node);
  if (root && root.done) return;
  if (node.isLegacy) {
    showToast("「原进度」不能再次分解");
    return;
  }
  if (isContainer(node)) {
    showToast("选中分组后，在下方「添加子任务」继续添加");
    return;
  }
  const raw = prompt("分解「" + node.title + "」：子项名称（多个用逗号分隔）") || "";
  const parsed = raw.replace(/，/g, ",").split(",").map((t) => t.trim()).filter(Boolean);
  if (!parsed.length) return;
  // 已有的同名子项不重复添加
  const existing = new Set(childrenOf(id).map((s) => s.title.trim()));
  const titles = parsed.filter((t) => !existing.has(t));
  if (!titles.length) {
    showToast("这些子任务已经存在");
    return;
  }
  const now = Date.now();
  const targetSec = clamp(Number(state.settings.subtaskMinMinutes) || 10, 1, 999) * 60;

  // 叶子 -> 分组：已有计时进度迁入「原标题（原进度）」legacy 叶子，新子项从 0 开始
  const oldActive = Number(node.activeSec) || 0;
  const oldTarget = Number(node.targetSec) || 0;
  if (oldActive > 0) {
    state.goals.push({
      id: uid("s"),
      title: node.title + "（原进度）",
      note: "",
      parentId: node.id,
      done: false,
      status: null,
      isLegacy: true,
      activeSec: oldActive,
      targetSec: oldTarget > 0 ? oldTarget : 600,
      createdAt: now - 1000 - titles.length,
      doneAt: null,
      reward: Object.assign({}, CFG.subtaskReward),
    });
  }
  node.activeSec = 0;
  node.targetSec = 0; // 分组自身不计时，按叶子汇总
  node.isLegacy = false;

  // 第一批标题在前（createdAt 最大），所以输入的「子项1, 子项2」显示顺序不变
  titles.forEach((title, i) => {
    state.goals.push({
      id: uid("s"),
      title,
      note: "",
      parentId: id,
      done: false,
      status: null,
      isLegacy: false,
      activeSec: 0,
      targetSec,
      createdAt: now + (titles.length - i),
      doneAt: null,
      reward: Object.assign({}, CFG.subtaskReward),
    });
  });

  if (node.parentId) expandedContainers.add(node.id);
  else collapsedGoals.delete(node.id);
  expandAncestors(node.id);
  if (root && !root.done) syncRootFocus(root);
  lastFocusLeafId = null;
  persist();
  renderAll();
  showToast(container ? `已添加 ${titles.length} 个子任务` : `已分解为 ${titles.length} 个子任务`);
}

function deleteGoal(id) {
  const g = findGoal(id);
  if (!g) return;
  const root = rootOf(g);
  if (root && root.done) {
    showToast("已完成的任务不能删除");
    return;
  }
  const nodes = subtreeNodes(g);
  const ids = new Set(nodes.map((n) => n.id));
  const leaves = nodes.filter((n) => !isContainer(n));
  const parentRoot = root && !ids.has(root.id) ? root : null;

  let msg = `确定删除「${g.title}」吗？`;
  if (nodes.length > 1) msg += `\n将同时删除 ${nodes.length - 1} 个子任务节点。`;
  const undone = leaves.filter((l) => !l.done).length;
  if (undone > 0) msg += `\n其中还有 ${undone} 个子任务未完成，进度会一并丢失。`;
  const totalSec = leaves.reduce((sum, l) => sum + (Number(l.activeSec) || 0), 0);
  if (totalSec > 0) msg += `\n已累计的运行时长 ${fmtDur(Math.floor(totalSec))} 会一并丢失。`;
  msg += "\n删除后无法恢复。";
  if (!confirm(msg)) return;

  state.goals = state.goals.filter((x) => !ids.has(x.id));
  ids.forEach((i) => {
    collapsedGoals.delete(i);
    expandedContainers.delete(i);
    selectedNodeByRoot.delete(i);
  });
  selectedNodeByRoot.forEach((sel, rid) => {
    if (ids.has(sel)) selectedNodeByRoot.delete(rid);
  });
  if (homeSelectedId && ids.has(homeSelectedId)) homeSelectedId = null;
  if (parentRoot) syncRootFocus(parentRoot);
  lastFocusLeafId = null;
  persist();
  renderAll();
}

// ---------- 设置操作 ----------

function bindEvents() {
  document.getElementById("addGoalBtn").addEventListener("click", addGoal);
  document.getElementById("newGoalInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") addGoal();
  });
  const homeAddTaskBtn = document.getElementById("homeAddTaskBtn");
  if (homeAddTaskBtn) homeAddTaskBtn.addEventListener("click", addQuickGoal);

  document.getElementById("openDouyinBtn").addEventListener("click", () => {
    if (!(window.TaskLootAndroid && typeof window.TaskLootAndroid.openBrowser === "function")) {
      showToast("内置浏览器仅 App 内可用（当前是网页预览）");
      return;
    }
    const credits = state.pendingCredits || 0;
    if (credits <= 0) {
      if (!confirm("当前滑动额度为 0，打开后抖音会被锁定。\n\n仍要打开吗？（完成任务转老虎机可得额度）")) return;
    }
    window.TaskLootAndroid.openBrowser();
  });

  const onGoalListClick = (e) => {
    const isHome = !!(e.currentTarget && e.currentTarget.id === "homeTaskPanel");
    const foldEl = e.target.closest("[data-fold], [data-sub-fold]");
    if (foldEl) {
      if (foldEl.dataset.fold) {
        const fid = foldEl.dataset.fold;
        if (collapsedGoals.has(fid)) collapsedGoals.delete(fid); else collapsedGoals.add(fid);
      } else {
        const sid = foldEl.dataset.subFold;
        if (expandedContainers.has(sid)) expandedContainers.delete(sid); else expandedContainers.add(sid);
      }
      renderGoals();
      return;
    }
    const selectNodeEl = e.target.closest("[data-select-node]");
    if (selectNodeEl) {
      const node = findGoal(selectNodeEl.dataset.selectNode);
      const root = node ? rootOf(node) : null;
      if (root) {
        if (isHome) {
          homeSelectedId = homeSelectedId === node.id ? null : node.id;
        } else if (selectedNodeByRoot.get(root.id) === node.id) {
          selectedNodeByRoot.delete(root.id);
        } else {
          selectedNodeByRoot.set(root.id, node.id);
        }
        renderGoals();
      }
      return;
    }
    const selectRootEl = e.target.closest("[data-select-root]");
    if (selectRootEl) {
      const rootId = selectRootEl.dataset.selectRoot;
      if (isHome) {
        homeSelectedId = homeSelectedId === rootId ? null : rootId;
      } else if (selectedNodeByRoot.get(rootId) === rootId) {
        selectedNodeByRoot.delete(rootId);
      } else {
        selectedNodeByRoot.set(rootId, rootId);
      }
      renderGoals();
      return;
    }
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.dataset.addSubmit) addSubtask(btn.dataset.addSubmit, btn);
    else if (btn.dataset.focusNode) focusLeaf(btn.dataset.focusNode);
    else if (btn.dataset.toggleStatus) toggleGoalStatus(btn.dataset.toggleStatus);
    else if (btn.dataset.complete) completeGoal(btn.dataset.complete);
    else if (btn.dataset.decompose) decomposeGoal(btn.dataset.decompose);
    else if (btn.dataset.del) deleteGoal(btn.dataset.del);
  };
  const onGoalListKeydown = (e) => {
    if (e.key !== "Enter") return;
    const input = e.target.closest(".sub-add-input");
    if (input) {
      e.preventDefault();
      addSubtask(input.dataset.addInput, input);
    }
  };
  const onGoalListChange = (e) => {
    const minEl = e.target.closest(".sub-add-min");
    if (!minEl) return;
    let v = parseInt(minEl.value, 10);
    if (!Number.isFinite(v)) v = Number(state.settings.subtaskMinMinutes) || 10;
    v = clamp(v, 1, 999);
    minEl.value = v;
    state.settings.subtaskMinMinutes = v;
    document.querySelectorAll(".sub-add-min").forEach((el) => { el.value = v; });
    const setMin = document.getElementById("setMinMin");
    if (setMin) setMin.value = v;
    persist();
  };
  ["homeTaskPanel", "activeList", "pausedList", "doneList"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("click", onGoalListClick);
    el.addEventListener("keydown", onGoalListKeydown);
    el.addEventListener("change", onGoalListChange);
  });

  // 任务管理页的子标签：进行中 / 已暂停 / 已完成
  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.goalsSub;
      document.querySelectorAll(".seg-btn").forEach((b) =>
        b.classList.toggle("active", b === btn));
      document.querySelectorAll(".seg-pane").forEach((pane) =>
        pane.classList.toggle("active", pane.id === key + "Pane"));
    });
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) =>
        b.classList.toggle("active", b === btn));
      document.querySelectorAll(".tab").forEach((sec) =>
        sec.classList.toggle("active", sec.id === "tab-" + activeTab));
      if (activeTab === "settings") renderSettings();
    });
  });

  const setChance = document.getElementById("setChance");
  setChance.addEventListener("input", () => {
    document.getElementById("setChanceVal").textContent = setChance.value + "%";
  });
  setChance.addEventListener("change", () => {
    state.settings.triggerChance = Number(setChance.value) / 100;
    updatePityHint();
    renderHeader();
    persist();
  });

  const setPity = document.getElementById("setPity");
  setPity.addEventListener("change", () => {
    let v = parseInt(setPity.value, 10);
    if (!Number.isFinite(v)) v = CFG.defaultPityLimit;
    v = clamp(v, 2, 10);
    setPity.value = v;
    state.settings.pityLimit = v;
    updatePityHint();
    renderHeader();
    persist();
  });

  const setMinMin = document.getElementById("setMinMin");
  if (setMinMin) {
    setMinMin.addEventListener("change", () => {
      let v = parseInt(setMinMin.value, 10);
      if (!Number.isFinite(v)) v = 10;
      v = clamp(v, 1, 999);
      setMinMin.value = v;
      state.settings.subtaskMinMinutes = v;
      document.querySelectorAll(".sub-add-min").forEach((el) => { el.value = v; });
      persist();
      showToast(`新建子任务默认需运行满 ${v} 分钟才能完成`);
    });
  }

  const setSound = document.getElementById("setSound");
  setSound.addEventListener("change", () => {
    state.settings.soundEnabled = setSound.checked;
    Sound.setEnabled(state.settings.soundEnabled);
    persist();
    showToast(state.settings.soundEnabled ? "音效已开启" : "音效已关闭");
  });

  const setVolume = document.getElementById("setVolume");
  setVolume.addEventListener("input", () => {
    document.getElementById("setVolumeVal").textContent = setVolume.value + "%";
    Sound.setVolume(Number(setVolume.value) / 100);
  });
  setVolume.addEventListener("change", () => {
    state.settings.soundVolume = Number(setVolume.value) / 100;
    Sound.setVolume(state.settings.soundVolume);
    persist();
  });

  const setVia = document.getElementById("setVia");
  setVia.addEventListener("change", () => {
    state.settings.allowViaPoll = setVia.checked;
    persist();
    showToast(setVia.checked ? "已开启 Via 模式：外部脚本可领取额度" : "已关闭 Via 模式：只用内置浏览器扣额度");
  });

  document.getElementById("exportBtn").addEventListener("click", () => {
    document.getElementById("ioText").value = JSON.stringify(state, null, 2);
    showToast("已导出到下方文本框，可复制保存");
  });

  document.getElementById("importBtn").addEventListener("click", () => {
    try {
      const raw = JSON.parse(document.getElementById("ioText").value);
      state = normalizeState(raw);
      selectedNodeByRoot.clear();
      homeSelectedId = null;
      ensureDaily();
      persist();
      renderAll();
      showToast("导入成功");
    } catch (e) {
      showToast("导入失败：JSON 格式不对");
    }
  });

  document.getElementById("clearTodayBtn").addEventListener("click", () => {
    if (!confirm("清零今日完成数与今日发放额度统计？金币/钻石/额度不变。")) return;
    state.daily = { date: todayStr(), completed: 0, grantedCredits: 0 };
    persist();
    renderAll();
    showToast("今日统计已清零");
  });

  document.getElementById("resetAllBtn").addEventListener("click", () => {
    if (!confirm("重置全部数据？任务、金币、钻石、额度、历史都会清空，无法恢复。")) return;
    state = defaultState();
    ensureDaily();
    collapsedGoals.clear();
    expandedContainers.clear();
    selectedNodeByRoot.clear();
    homeSelectedId = null;
    lastFocusLeafId = null;
    persist();
    closeSlot();
    renderAll();
    showToast("已重置");
  });

  document.addEventListener("visibilitychange", () => {
    lastTickAt = Date.now();
    if (document.visibilityState === "visible") {
      syncPending();
    } else if (state) {
      persist();
    }
  });
}

// 从内置浏览器返回首页时，由 Android onResume 主动调用：刷新被扣减后的额度
window.__tasklootRefresh = async function () {
  if (!state) return;
  try {
    const raw = await apiGetState();
    state.pendingCredits = Math.max(0, parseInt(raw.pendingCredits, 10) || 0);
    renderHeader();
  } catch (e) {
    // 静默
  }
};

// ---------- 启动 ----------

async function init() {
  bindEvents();
  try {
    const raw = await apiGetState();
    state = normalizeState(raw);
    if (ensureDaily()) await persist();
  } catch (e) {
    console.error("load failed", e);
    state = defaultState();
    ensureDaily();
    showToast("读取存档失败，使用临时状态");
  }
  renderAll();
  setInterval(syncPending, 3000);
  setInterval(tickActiveTimer, 1000);
}

init();
