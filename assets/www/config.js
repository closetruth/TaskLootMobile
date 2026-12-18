// 可调概率与奖励配置
window.TASKLOOT_CONFIG = {
  // 完成一次目标/子目标后触发老虎机的概率；连续未触发达到 pityLimit 次时必触发
  // 默认 50% 概率，4 次内保底（pityLimit = 4）
  defaultTriggerChance: 0.5,
  defaultPityLimit: 4,

  // 完成目标时的基础奖励（金币/钻石）
  topReward: { gold: 1.0, diamond: 0.2 },
  subtaskReward: { gold: 0.5, diamond: 0.1 },

  // 老虎机结果概率表（合计 = 1.0）
  // 三同合计 10%：金 1.0% / 钻 0.1% / 点 8.9%
  // 两同微奖合计 50%：金 3.0% / 钻 1.0% / 点 46.0%
  // 空转 40%（三轴各不相同）
  slotWeights: [
    ["coin_triple", 0.010],
    ["diamond_triple", 0.001],
    ["point_triple", 0.089],
    ["coin_pair", 0.030],
    ["diamond_pair", 0.010],
    ["point_pair", 0.460],
    ["blank", 0.400],
  ],

  // 三同金：基础金币 × [min, max]
  coinTripleRange: [1.5, 4.0],
  // 三同钻：基础钻石 × [min, max]
  diamondTripleRange: [0.3, 1.0],
  // 两同微奖倍率
  coinPairMult: 0.2,
  diamondPairMult: 0.05,
  // 两同点固定 +1；三同点发放 Zipf(alpha=2, 1..pointTripleMax) 次滑动额度
  pointTripleAlpha: 2.0,
  pointTripleMax: 20,
  // 基础货币为 0 时的兜底基准
  fallbackBase: 1.0,

  // ---------- 转轮动画（参考 AimLoot 原版） ----------
  // 满速 18 格/秒；起步 4s 加速到满速；三轴同帧起刹，落定 4s / 5s / 6s
  spinCellsPerSec: 18.0,
  spinAccelMs: 4000,
  reelStopMs: [4000, 5000, 6000],
  suspenseStopScale: { gold: 1.15, diamond: 1.25, point: 1.25 },
  suspenseHeartbeatSymbols: ["diamond", "point"],
  autoStopMs: 30000,
  // 减速阶段速度低于该值（格/秒）时，过一格播一声轻卡榫
  tickSoundCellsPerSec: 6.6,
  // 近失：第三轴先停在“差 0.72 格”的过冲位，停驻约 125ms 后回弹
  nudgeCells: 0.72,
  nudgeMs: 520,
  nudgeHold: 0.24,
  nearMissDelayMs: 300,
  nearMissBlinkMs: 400,
  nearMissBlinkCount: { gold: 5, diamond: 7, point: 7 },
  nearMissTexts: { gold: "差一点！", diamond: "就差一点！", point: "就差一点！" },
  nearMissColors: { gold: "#ff9f43", diamond: "#ff6b6b", point: "#ff6b6b" },
  nearMissFontSizes: { gold: 15, diamond: 18, point: 18 },
  nearMissSounds: { gold: "near_miss.wav", diamond: "near_miss_high.wav", point: "near_miss_high.wav" },
  // 物理带（22 格，仅用于滚动画面；结果由上面的概率表决定）
  // 金 5 / 钻 7 / 点 10；金和钻两侧尽量是点，近失时“差一格”更醒目
  physicalStrip: [
    "gold", "point", "diamond", "point",
    "gold", "point", "diamond", "point",
    "gold", "point", "diamond", "point",
    "gold", "point", "diamond", "point",
    "gold", "point", "diamond", "point",
    "diamond", "diamond"
  ],
};
