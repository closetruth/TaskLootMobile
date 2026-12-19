// 可调概率与奖励配置
window.TASKLOOT_CONFIG = {
  // 完成任务时的基础奖励（金币/钻石）
  topReward: { gold: 1.0, diamond: 0.2 },
  subtaskReward: { gold: 0.5, diamond: 0.1 },

  // 老虎机结果概率表（合计 = 1.0，取自桌面版三条虚拟带的金/钻/点结果；
  // 桌面第 4 个符号 ♪ 的结果在这里归入空转）
  // 三同：金 0.558092% / 钻 0.012684% / 点 7.451801%（合计 8.022577%）
  // 两同：金 9.453746% / 钻 0.805429% / 点 33.929477%（合计 44.188652%）
  // 空转 47.788771%
  slotWeights: [
    ["coin_triple", 0.005580923389142567],
    ["diamond_triple", 0.00012683916793505834],
    ["point_triple", 0.0745180111618468],
    ["coin_pair", 0.09453745983426348],
    ["diamond_pair", 0.008054287163876205],
    ["point_pair", 0.33929477422628107],
    ["blank", 0.4778877050566548],
  ],

  // 三同金：基础金币 × [min, max]
  coinTripleRange: [1.5, 4.0],
  // 三同钻：基础钻石 × [min, max]
  diamondTripleRange: [0.3, 1.0],
  // 两同微奖倍率
  coinPairMult: 0.2,
  diamondPairMult: 0.05,
  // 点：桌面版 Zipf(alpha=0.9)；三同 5..20，两同 1..10
  pointAlpha: 0.9,
  pointTripleMin: 5,
  pointTripleMax: 20,
  pointPairMin: 1,
  pointPairMax: 10,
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
    "gold", "diamond", "point", "point",
    "diamond", "gold", "point", "diamond",
    "point", "gold", "diamond", "point",
    "gold", "diamond", "point", "point",
    "diamond", "gold", "point", "diamond",
    "point", "point"
  ],
};
