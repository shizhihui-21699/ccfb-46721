/* ============================================================
 * 污水管道纵断面编辑器 —— 原生 JavaScript / Canvas 2D，无依赖
 * 打开 index.html 即可使用。
 *
 * 单位约定（关键）：
 *   - 所有标高内部一律用「整厘米整数」存储（invCm / gCm / stepCm），
 *     拖动天然吸附 1cm，也避免浮点比较误差；显示时 /100 转米。
 *   - 桩号 x、管段长度 L 单位为米；管径 dMm 单位为毫米。
 *   - 流向约定：桩号增大方向（屏幕从左到右）为下游，重力流管底应降低。
 * ============================================================ */
(function () {
'use strict';

/* ---------------- 常量与常用规范值 ---------------- */
var SNAP_CM = 1;
var STD_DIA = [200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1350, 1500];

/* 污水管道最小设计坡度常用值（参考 GB 50014《室外排水设计标准》表，
 * 工程使用时请以现行规范 / 管材 / 地方审查要求为准，面板中可改）。 */
var DEFAULT_MIN_SLOPE = {
  200: 0.0040, 250: 0.0035, 300: 0.0030, 350: 0.0025, 400: 0.0020,
  450: 0.0018, 500: 0.0015, 600: 0.0012, 700: 0.0011, 800: 0.0010,
  900: 0.0009, 1000: 0.0008, 1100: 0.0007, 1200: 0.0006, 1350: 0.0005,
  1500: 0.0004
};
var DEFAULT_MIN_COVER_M = 0.70; // 车行道下管顶最小覆土常用做法
var HIST_MAX = 50;
var ISSUE_LIST_CAP = 120;

/* ---------------- 通用工具 ---------------- */
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function pad2(n) { return String(n).padStart(2, '0'); }
function cloneDoc(d) { return JSON.parse(JSON.stringify(d)); } // 纯数据，JSON 克隆足够快且稳
function fmtCm(cm) { return (cm / 100).toFixed(2); }
function fmtSlope(s) { return (s * 1000).toFixed(2); } //  dimensionless -> ‰
function chainage(x) {
  var r = Math.round(x), sign = r < 0 ? '-' : '';
  var a = Math.abs(r);
  var km = Math.floor(a / 1000);
  var m = String(a % 1000).padStart(3, '0');
  return sign + 'K' + km + '+' + m;
}
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function niceStep(raw) {
  if (!(raw > 0) || !isFinite(raw)) return 1;
  var pow = Math.pow(10, Math.floor(Math.log10(raw)));
  var n = raw / pow;
  var f = n < 1.5 ? 1 : (n < 3 ? 2 : (n < 7 ? 5 : 10));
  return f * pow;
}
function distToSeg(px, py, ax, ay, bx, by) {
  var dx = bx - ax, dy = by - ay;
  var l2 = dx * dx + dy * dy;
  var t = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  var cx = ax + t * dx, cy = ay + t * dy;
  return { d: Math.hypot(px - cx, py - cy), t: t };
}

/* ---------------- 文档工厂 ---------------- */
function newDoc(title) {
  return {
    version: 1,
    title: title,
    settings: { minCoverM: DEFAULT_MIN_COVER_M },
    minSlope: JSON.parse(JSON.stringify(DEFAULT_MIN_SLOPE)),
    labelSeq: 0,
    uidSeq: 0,
    wells: [],
    segs: [] // segs[i] 对应 wells[i] -> wells[i+1]，仅存管径
  };
}
function addWell(doc, w) {
  doc.uidSeq += 1;
  w.id = 'w' + doc.uidSeq;
  if (!w.label) { doc.labelSeq += 1; w.label = 'W' + pad2(doc.labelSeq); }
  doc.wells.push(w);
  return w;
}

/* 精心布置的演示线：包含倒坡、最小坡度不足、覆土不足、管顶不平接（普通井）、
 * 正确管顶平接、跌水井等全部典型情形，打开即能看到红色校验结果。 */
function buildRichDemo() {
  var rnd = mulberry32(20261202);
  var doc = newDoc('某市政路污水管道纵断面（演示）');
  var N = 42, i, x = 0;
  for (i = 0; i < N; i++) {
    if (i > 0) x += 28 + Math.floor(rnd() * 12); // 井距 28~39 m
    var g = 1860
      + Math.round(110 * Math.sin(x / 210))
      + Math.round(60 * Math.sin(x / 71 + 1.7))
      + Math.round(35 * Math.sin(x / 33 + 0.4));
    addWell(doc, { x: x, gCm: g, invCm: 0, stepCm: 0, kind: 'normal' });
  }
  /* 地面线保持自然起伏（中段一道缓丘，丰富形态） */
  doc.wells[23].gCm += 60;
  doc.wells[24].gCm += 90;
  doc.wells[25].gCm += 90;
  doc.wells[26].gCm += 40;

  /* 管径沿下游逐步增大：DN300 -> DN400 -> DN500 */
  for (i = 0; i < N - 1; i++) {
    doc.segs.push({ dMm: i < 13 ? 300 : (i < 27 ? 400 : 500) });
  }
  /* 关键连接点 */
  doc.wells[13].stepCm = 0;                 // DN300→DN400 普通井且未平接：管顶差 +10cm（红）
  doc.wells[20].kind = 'drop';              // 跌水井，落差 60cm（允许）
  doc.wells[20].stepCm = -60;
  doc.wells[27].stepCm = -10;               // DN400→DN500 已按管顶平接（40-50=-10cm），正确

  /* 由上游向下游推求管底标高。
   * 起点刻意浅埋：W01 管顶覆土约 0.50m < 0.70m，构成“覆土不足”演示场景。 */
  doc.wells[0].invCm = doc.wells[0].gCm - 50 - doc.segs[0].dMm / 10;
  var REVERSE_SEG = 7, LOWSLOPE_SEG = 10;
  for (i = 0; i < N - 1; i++) {
    var wA = doc.wells[i], wB = doc.wells[i + 1];
    var zStart = wA.invCm + wA.stepCm;
    var L = wB.x - wA.x;
    var dropCm;
    if (i === REVERSE_SEG) {
      dropCm = -18;                                  // 管底反升 18cm → 倒坡
    } else if (i === LOWSLOPE_SEG) {
      dropCm = 6;                                    // 30m 仅降 6cm ≈ 2‰ < DN300 最小 4‰
    } else if (i === 13) {
      // W14 是 DN300→DN400 的管顶不平接井；一键平接会把本段起点(出水侧)降低
      // D差=10cm，故本段按 6.2‰ 留足坡度余量，平接后仍满足 DN400 最小 2‰
      dropCm = Math.round(0.0062 * L * 100);
    } else {
      var d = doc.segs[i].dMm;
      var minS = doc.minSlope[d];
      var target = d === 300 ? 0.0052 : (d === 400 ? 0.0030 : 0.0021);
      var s = target * (0.85 + rnd() * 0.3);
      dropCm = Math.max(Math.round(minS * L * 100) + 2, Math.round(s * L * 100));
    }
    wB.invCm = zStart - dropCm;
  }
  return doc;
}

/* 性能线：n 个井，几何全部合规（管径变化处自动管顶平接，少量跌水），
 * 地面随管底趋势起伏，避免几千井时高程范围失控。 */
function buildPerfDoc(n, seed) {
  var rnd = mulberry32(seed);
  var doc = newDoc('性能测试线 · ' + n + ' 井');
  var i, x = 0;
  for (i = 0; i < n; i++) {
    if (i > 0) x += 30 + Math.floor(rnd() * 7); // 30~36m
    addWell(doc, { x: x, gCm: 0, invCm: 0, stepCm: 0, kind: 'normal' });
  }
  function diaAt(segIdx) {
    if (segIdx < n * 0.25) return 300;
    if (segIdx < n * 0.5) return 400;
    if (segIdx < n * 0.75) return 500;
    return 600;
  }
  for (i = 0; i < n - 1; i++) doc.segs.push({ dMm: diaAt(i) });
  /* 管径变化井：按管顶平接设置井内偏移 step = 左径cm - 右径cm */
  for (var j = 1; j < n - 1; j++) {
    var dL = doc.segs[j - 1].dMm, dR = doc.segs[j].dMm;
    if (dL !== dR) doc.wells[j].stepCm = dL / 10 - dR / 10;
  }
  /* 两处跌水井 */
  [Math.floor(n * 0.3), Math.floor(n * 0.7)].forEach(function (jj) {
    if (jj > 0 && jj < n - 1) { doc.wells[jj].kind = 'drop'; doc.wells[jj].stepCm = -50; }
  });
  /* 推求合规管底：坡度取最小坡度的 2 倍以上 */
  doc.wells[0].invCm = 1900; // 临时基准，随后地面跟随
  for (i = 0; i < n - 1; i++) {
    var wA = doc.wells[i], wB = doc.wells[i + 1];
    var zStart = wA.invCm + wA.stepCm;
    var L = wB.x - wA.x, d = doc.segs[i].dMm;
    var minS = doc.minSlope[d];
    var s = Math.max(minS * 2.1, d >= 600 ? 0.0018 : 0.0032);
    var dropCm = Math.max(Math.round(minS * L * 100) + 3, Math.round(s * L * 100));
    wB.invCm = zStart - dropCm;
  }
  /* 地面线跟随管底：管顶以上约 2.0~2.8m 覆土 + 缓波 */
  for (i = 0; i < n; i++) {
    var w = doc.wells[i];
    var dAdj = 0;
    if (i > 0) dAdj = Math.max(dAdj, doc.segs[i - 1].dMm);
    if (i < n - 1) dAdj = Math.max(dAdj, doc.segs[i].dMm);
    var wave = Math.round(28 * Math.sin(w.x / 900) + 16 * Math.sin(w.x / 130 + 2));
    w.gCm = w.invCm + 240 + dAdj / 10 + wave;
  }
  return doc;
}

function createDoc(key) {
  if (key === 'demo') return buildRichDemo();
  var n = Number(key);
  if (n === 500 || n === 2000 || n === 5000) return buildPerfDoc(n, n * 7919 + 13);
  return buildRichDemo();
}

/* ---------------- 几何派生（唯一几何真相） ---------------- */
function segGeom(doc, i) {
  var w0 = doc.wells[i], w1 = doc.wells[i + 1], s = doc.segs[i];
  var L = w1.x - w0.x;
  var z0cm = w0.invCm + w0.stepCm; // 本段起点 = 上游井出水侧管底
  var z1cm = w1.invCm;            // 本段终点 = 下游井进水侧管底
  var dCm = s.dMm / 10;           // mm -> cm
  return {
    i: i, L: L, dMm: s.dMm, dCm: dCm,
    z0cm: z0cm, z1cm: z1cm,
    slope: L > 0 ? (z0cm - z1cm) / (100 * L) : 0, // 正=顺流降低
    crown0cm: z0cm + dCm, crown1cm: z1cm + dCm,
    cover0m: (w0.gCm - (z0cm + dCm)) / 100,
    cover1m: (w1.gCm - (z1cm + dCm)) / 100
  };
}
function minSlopeFor(doc, dMm) {
  var t = doc.minSlope || {};
  if (t[dMm] != null) return Number(t[dMm]);
  if (t[String(dMm)] != null) return Number(t[String(dMm)]);
  var best = DEFAULT_MIN_SLOPE[dMm];
  return best != null ? best : 0.0004;
}

/* ---------------- 规范校验 ---------------- */
function analyze(doc) {
  var issues = [];
  var n = doc.wells.length, m = doc.segs.length;
  var segBad = new Array(m).fill(false);
  var wellBad = new Array(n).fill(false);
  var c = { reverse: 0, slope: 0, cover: 0, crown: 0, drop: 0 };
  var totalLen = 0, minCoverSeen = Infinity, minSlopeSeen = Infinity;
  var reqCover = doc.settings.minCoverM;

  function push(o) { issues.push(o); return o; }

  for (var i = 0; i < m; i++) {
    var g = segGeom(doc, i);
    var wA = doc.wells[i], wB = doc.wells[i + 1];
    var la = wA.label, lb = wB.label;
    totalLen += g.L;
    if (g.slope < minSlopeSeen) minSlopeSeen = g.slope;

    /* 1) 倒坡 */
    if (g.slope < -1e-9) {
      segBad[i] = true; c.reverse++;
      push({
        id: 'seg-' + i + '-reverse', kind: 'reverse', seg: i,
        title: '倒坡：管底逆流向抬高',
        loc: la + '→' + lb,
        msg: '管段 ' + la + '→' + lb + ' 实际坡度 ' + fmtSlope(g.slope) + '‰（管底由 ' +
          fmtCm(g.z0cm) + 'm 升至 ' + fmtCm(g.z1cm) + 'm），与“左高右低、重力自流”的流向相反，' +
          '污水无法靠重力排出，会造成淤积甚至返水。请拖动井位使管底沿流向降低。',
        sel: { type: 'seg', index: i }, ax: (wA.x + wB.x) / 2, ay: (g.z0cm + g.z1cm) / 200
      });
    } else {
      /* 2) 坡度低于该管径最小坡度 */
      var minS = minSlopeFor(doc, g.dMm);
      if (g.slope < minS - 1e-12) {
        segBad[i] = true; c.slope++;
        push({
          id: 'seg-' + i + '-minslope', kind: 'slope', seg: i,
          title: '坡度小于 DN' + g.dMm + ' 最小坡度',
          loc: la + '→' + lb,
          msg: '管段 ' + la + '→' + lb + '（DN' + g.dMm + '，长 ' + g.L.toFixed(1) + 'm）实际坡度 ' +
            fmtSlope(g.slope) + '‰，低于常用最小坡度 ' + fmtSlope(minS) + '‰。坡度不足时管内流速低于' +
            '自清流速（常用≥0.6m/s），悬浮物易沉积、堵塞。可拖动上下游井加大落差，或调整管径。',
          sel: { type: 'seg', index: i }, ax: (wA.x + wB.x) / 2, ay: (g.z0cm + g.z1cm) / 200
        });
      }
    }

    /* 3) 覆土不足（地面与管顶均为线性，最小值必在端点） */
    var minCov = Math.min(g.cover0m, g.cover1m);
    var covEnd = g.cover0m <= g.cover1m ? 0 : 1;
    if (minCov < minCoverSeen) minCoverSeen = minCov;
    if (minCov < reqCover - 1e-9) {
      segBad[i] = true; c.cover++;
      var endW = covEnd === 0 ? wA : wB;
      var crownCm = covEnd === 0 ? g.crown0cm : g.crown1cm;
      var extra = minCov < 0 ? '，管顶已高出地面 ' + (-minCov).toFixed(2) + 'm' : '';
      push({
        id: 'seg-' + i + '-cover', kind: 'cover', seg: i,
        title: '覆土不足：最小覆土 ' + minCov.toFixed(2) + 'm',
        loc: la + '→' + lb,
        msg: '管段 ' + la + '→' + lb + ' 在 ' + endW.label + ' 附近管顶覆土仅 ' +
          minCov.toFixed(2) + 'm（管顶标高 ' + fmtCm(crownCm) + 'm，地面标高 ' +
          fmtCm(endW.gCm) + 'm）' + extra + '，小于要求的 ' + reqCover.toFixed(2) +
          'm（车行道下管顶最小覆土常用 0.70m）。覆土过薄易被荷载压坏、受冻或影响路面。' +
          '可降低管底（拖动井位）或抬高/复核地面线。',
        sel: { type: 'seg', index: i }, ax: endW.x, ay: crownCm / 100
      });
    }
  }

  /* 4) 检查井处上下游管顶平接（跌水井豁免） */
  for (var j = 1; j < n - 1; j++) {
    var w = doc.wells[j];
    if (w.kind === 'drop') { c.drop++; continue; }
    var gL = segGeom(doc, j - 1), gR = segGeom(doc, j);
    var crownIn = w.invCm + doc.segs[j - 1].dMm / 10;       // 来水管在该井管顶
    var crownOut = w.invCm + w.stepCm + doc.segs[j].dMm / 10; // 出水管在该井管顶
    var diff = crownOut - crownIn; // cm，正=下游管顶更高
    if (Math.abs(diff) > 1e-9) {
      wellBad[j] = true; segBad[j - 1] = true; segBad[j] = true; c.crown++;
      var dL = doc.segs[j - 1].dMm, dR = doc.segs[j].dMm;
      var targetStep = Math.round(dL / 10 - dR / 10);
      push({
        id: 'well-' + j + '-crown', kind: 'crown', well: j,
        title: '上下游管顶未平接（高差 ' + (diff > 0 ? '+' : '') + diff + ' cm）',
        loc: w.label,
        msg: '检查井 ' + w.label + ' 处，来水 DN' + dL + ' 管顶标高 ' + fmtCm(crownIn) +
          'm，出水 DN' + dR + ' 管顶标高 ' + fmtCm(crownOut) + 'm，管顶高差 ' +
          (diff > 0 ? '+' : '') + diff + 'cm。普通检查井连接宜采用管顶平接（避免上游壅水、' +
          '水流不顺）。可一键把出水侧管底偏移设为 ' + targetStep + 'cm 实现平接，' +
          '或把该井改为跌水井、用井内落差消化高差。',
        sel: { type: 'well', index: j }, ax: w.x, ay: w.invCm / 100
      });
    }
  }

  return {
    issues: issues, segBad: segBad, wellBad: wellBad,
    counts: c, totalLen: totalLen,
    minCoverSeen: minCoverSeen, minSlopeSeen: minSlopeSeen
  };
}

/* 给 Node 自检 / 外部脚本用的核心 API */
var CoreAPI = {
  STD_DIA: STD_DIA, DEFAULT_MIN_SLOPE: DEFAULT_MIN_SLOPE,
  createDoc: createDoc, buildRichDemo: buildRichDemo, buildPerfDoc: buildPerfDoc,
  segGeom: segGeom, analyze: analyze, minSlopeFor: minSlopeFor,
  chainage: chainage, fmtCm: fmtCm
};
if (typeof module !== 'undefined' && module.exports) module.exports = CoreAPI;
if (typeof window !== 'undefined') window.DrainProfileCore = CoreAPI;

if (typeof document === 'undefined') return; // Node / 非浏览器环境：仅导出核心逻辑

/* ============================================================
 * 以下为浏览器 UI 与渲染
 * ============================================================ */
if (typeof window !== 'undefined') {
  window.addEventListener('error', function (ev) {
    (window.__pageErrors = window.__pageErrors || []).push(
      String(ev.message || ev.error || 'error') + ' @' + (ev.lineno || ''));
  });
}

var $ = function (id) { return document.getElementById(id); };
var canvas = $('cv'), ctx = canvas.getContext('2d');
var wrap = $('canvasWrap');
var dragTip = $('dragTip'), toastEl = $('toast'), addHint = $('addHint');
var issueListEl = $('issueList'), issueSummaryEl = $('issueSummary'), issueCountEl = $('issueCount');
var inspectorBody = $('inspectorBody'), slopeTableEl = $('slopeTable');
var minCoverInput = $('minCoverInput');
var stCoord = $('stCoord'), stScale = $('stScale'), stCounts = $('stCounts'), stFps = $('stFps');
var btnUndo = $('btnUndo'), btnRedo = $('btnRedo');
var datasetSelect = $('datasetSelect');

/* ---------------- 运行时状态 ---------------- */
var doc = createDoc('demo');
var analysis = analyze(doc);
var selection = null;            // {type:'well'|'seg', id}
var view = { left: 0, bottom: 0, kx: 2, ky: 30 };
var W = 800, H = 600, dpr = 1;
var undoStack = [], redoStack = [];
var addMode = false;
var drag = null;                 // {mode:'inv'|'step'|'pan', id, lastSx,lastSy,startSx,startSy,moved}
var pointers = new Map();
var pinch = null;
var hover = null;
var tween = null;
var dirty = true;
var toastTimer = null;
var fpsFrames = 0, fpsLast = performance.now(), fpsValue = 0, drawMsAvg = 0;
var PARAM_KEY = 'drain-profile-params-v1';

/* ---------------- 参数持久化 ---------------- */
function loadStoredParams() {
  try { var raw = localStorage.getItem(PARAM_KEY); return raw ? JSON.parse(raw) : null; }
  catch (e) { return null; }
}
function applyStoredParams(d) {
  var p = loadStoredParams();
  if (!p) return;
  if (isFinite(p.minCoverM)) d.settings.minCoverM = clamp(Number(p.minCoverM), 0, 10);
  if (p.minSlope) Object.keys(DEFAULT_MIN_SLOPE).forEach(function (k) {
    if (isFinite(p.minSlope[k])) d.minSlope[k] = Number(p.minSlope[k]);
  });
}
function saveStoredParams() {
  try {
    localStorage.setItem(PARAM_KEY, JSON.stringify({
      minCoverM: doc.settings.minCoverM, minSlope: doc.minSlope
    }));
  } catch (e) { /* file:// 或隐私模式下静默 */ }
}
applyStoredParams(doc);

/* ---------------- 历史（快照 + 手势合并） ---------------- */
function pushUndo() {
  undoStack.push(cloneDoc(doc));
  if (undoStack.length > HIST_MAX) undoStack.shift();
  redoStack.length = 0;
  updateHistButtons();
}
function updateHistButtons() {
  btnUndo.disabled = undoStack.length === 0;
  btnRedo.disabled = redoStack.length === 0;
}
function afterHistoryChange() {
  analysis = analyze(doc);
  selection = resolveSelection(selection);
  syncAll();
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(cloneDoc(doc));
  doc = undoStack.pop();
  hideDragTip();
  afterHistoryChange();
  toast('已撤销');
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(cloneDoc(doc));
  doc = redoStack.pop();
  hideDragTip();
  afterHistoryChange();
  toast('已重做');
}
function resolveSelection(sel) {
  if (!sel) return null;
  if (sel.type === 'well') return wellIndexById(sel.id) >= 0 ? sel : null;
  if (sel.type === 'seg') {
    var i = wellIndexById(sel.id);
    return (i >= 0 && i < doc.segs.length) ? sel : null;
  }
  return null;
}
function editDoc(fn) {
  pushUndo();
  fn(doc);
  analysis = analyze(doc);
  saveStoredParams();
  syncAll();
}

/* ---------------- 查找 ---------------- */
function wellById(id) {
  for (var i = 0; i < doc.wells.length; i++) if (doc.wells[i].id === id) return doc.wells[i];
  return null;
}
function wellIndexById(id) {
  for (var i = 0; i < doc.wells.length; i++) if (doc.wells[i].id === id) return i;
  return -1;
}
function selWell() {
  if (!selection || selection.type !== 'well') return null;
  var j = wellIndexById(selection.id);
  return j < 0 ? null : { j: j, w: doc.wells[j] };
}
function selSeg() {
  if (!selection || selection.type !== 'seg') return null;
  var i = wellIndexById(selection.id);
  if (i < 0 || i >= doc.segs.length) return null;
  return { i: i, a: doc.wells[i], b: doc.wells[i + 1], s: doc.segs[i] };
}

/* ---------------- 视图坐标变换（横纵独立比例尺，工程纵断面惯例） ---------------- */
function sxOf(x) { return (x - view.left) * view.kx; }
function syOf(y) { return H - (y - view.bottom) * view.ky; }
function worldAt(sx, sy) {
  return { x: view.left + sx / view.kx, y: view.bottom + (H - sy) / view.ky };
}
var KX_MIN = 1e-4, KX_MAX = 400, KY_MIN = 0.2, KY_MAX = 6000;
function zoomAt(sx, sy, f) {
  var wx = view.left + sx / view.kx;
  var wy = view.bottom + (H - sy) / view.ky;
  view.kx = clamp(view.kx * f, KX_MIN, KX_MAX);
  view.ky = clamp(view.ky * f, KY_MIN, KY_MAX);
  view.left = wx - sx / view.kx;
  view.bottom = wy - (H - sy) / view.ky;
  dirty = true;
}
function zoomCenter(f) { zoomAt(W / 2, H / 2, f); }
function fitView() {
  if (!doc.wells.length) return;
  var xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity, i;
  for (i = 0; i < doc.wells.length; i++) {
    var w = doc.wells[i];
    xmin = Math.min(xmin, w.x); xmax = Math.max(xmax, w.x);
    ymin = Math.min(ymin, w.gCm / 100, w.invCm / 100, (w.invCm + w.stepCm) / 100);
    ymax = Math.max(ymax, w.gCm / 100, w.invCm / 100, (w.invCm + w.stepCm) / 100);
  }
  for (i = 0; i < doc.segs.length; i++) {
    var g = segGeom(doc, i);
    ymin = Math.min(ymin, g.crown0cm / 100, g.crown1cm / 100);
    ymax = Math.max(ymax, g.crown0cm / 100, g.crown1cm / 100);
  }
  var padX = Math.max((xmax - xmin) * 0.02, 5);
  var padY = Math.max((ymax - ymin) * 0.18, 0.8);
  var visW = (xmax - xmin) + padX * 2;
  var visH = (ymax - ymin) + padY * 2;
  view.kx = clamp(W / visW, KX_MIN, KX_MAX);
  view.ky = clamp(H / visH, KY_MIN, KY_MAX);
  view.left = xmin - padX;
  view.bottom = ymin - padY;
  tween = null;
  dirty = true;
}
function flyTo(wx, wy) {
  var tkx = Math.max(view.kx, 11);
  var tky = Math.max(view.ky, 60);
  tween = {
    from: { left: view.left, bottom: view.bottom, kx: view.kx, ky: view.ky },
    to: { left: wx - W / (2 * tkx), bottom: wy - H / (2 * tky), kx: tkx, ky: tky },
    t0: performance.now(), dur: 280
  };
  dirty = true;
}
function stepTween(now) {
  if (!tween) return;
  var t = clamp((now - tween.t0) / tween.dur, 0, 1);
  var e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  ['left', 'bottom', 'kx', 'ky'].forEach(function (k) {
    view[k] = tween.from[k] + (tween.to[k] - tween.from[k]) * e;
  });
  if (t >= 1) tween = null;
  dirty = true;
}

/* ---------------- 画布尺寸 ---------------- */
function resizeCanvas() {
  var r = wrap.getBoundingClientRect();
  W = Math.max(100, r.width); H = Math.max(100, r.height);
  dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  dirty = true;
}

/* ---------------- 命中测试 ---------------- */
function eventPos(e) {
  var r = canvas.getBoundingClientRect();
  return { sx: e.clientX - r.left, sy: e.clientY - r.top };
}
function pickHandle(sx, sy) {
  var best = null, bestD = 15 * 15;
  for (var j = 0; j < doc.wells.length; j++) {
    var w = doc.wells[j];
    var hx = sxOf(w.x), hy = syOf(w.invCm / 100);
    var d = (sx - hx) * (sx - hx) + (sy - hy) * (sy - hy);
    if (d < bestD) { bestD = d; best = { mode: 'inv', id: w.id, j: j }; }
    if (j > 0 && j < doc.wells.length - 1 && w.stepCm !== 0) {
      var ly = syOf((w.invCm + w.stepCm) / 100);
      var d2 = (sx - hx) * (sx - hx) + (sy - ly) * (sy - ly);
      if (d2 < 13 * 13 && d2 < bestD) { bestD = d2; best = { mode: 'step', id: w.id, j: j }; }
    }
  }
  return best;
}
function pickSegment(sx, sy, thr) {
  var bestI = -1, bestD = (thr || 8) * (thr || 8);
  for (var i = 0; i < doc.segs.length; i++) {
    var g = segGeom(doc, i);
    var ax = sxOf(doc.wells[i].x), ay = syOf(g.z0cm / 100);
    var bx = sxOf(doc.wells[i + 1].x), by = syOf(g.z1cm / 100);
    var r = distToSeg(sx, sy, ax, ay, bx, by);
    if (r.d * r.d < bestD) { bestD = r.d * r.d; bestI = i; }
  }
  return bestI;
}
function pickIssue(sx, sy) {
  for (var i = 0; i < analysis.issues.length; i++) {
    var iss = analysis.issues[i];
    if (iss.ax == null) continue;
    var x = sxOf(iss.ax), y = syOf(iss.ay) - 16;
    if (Math.hypot(sx - x, sy - y) < 15) return iss;
  }
  return null;
}

/* ---------------- 加井 / 删井 / 平接 ---------------- */
function insertWellAtSegment(segI, wx) {
  var w0 = doc.wells[segI], w1 = doc.wells[segI + 1];
  var g = segGeom(doc, segI);
  var t = clamp((wx - w0.x) / (w1.x - w0.x), 0, 1);
  var nx = w0.x + t * (w1.x - w0.x);
  var ngCm = Math.round(w0.gCm + t * (w1.gCm - w0.gCm));
  var nInvCm = Math.round(g.z0cm + t * (g.z1cm - g.z0cm)); // 沿原管底直线插值
  pushUndo();
  // 直接构造并按位置插入（不能用 addWell：它会 push 到末尾造成重复）
  doc.uidSeq += 1;
  doc.labelSeq += 1;
  var w = {
    id: 'w' + doc.uidSeq,
    label: 'W' + pad2(doc.labelSeq),
    x: Math.round(nx * 100) / 100, gCm: ngCm, invCm: nInvCm, stepCm: 0, kind: 'normal'
  };
  doc.wells.splice(segI + 1, 0, w);
  doc.segs.splice(segI + 1, 0, { dMm: doc.segs[segI].dMm });
  selection = { type: 'well', id: w.id };
  analysis = analyze(doc);
  syncAll();
  toast('已在 ' + w0.label + '→' + w1.label + ' 间插入检查井 ' + w.label);
}
function deleteSelectedWell() {
  var sw = selWell();
  if (!sw) return;
  if (doc.wells.length <= 2) { toast('至少保留两个检查井（一条管段）'); return; }
  pushUndo();
  var k = sw.j;
  doc.wells.splice(k, 1);
  if (k < doc.segs.length) doc.segs.splice(k, 1);
  else doc.segs.splice(k - 1, 1);
  selection = null;
  analysis = analyze(doc);
  syncAll();
  toast('已删除检查井（可 Ctrl/⌘+Z 撤销）');
}
function actionAutoFlat(wellJ) {
  var w = doc.wells[wellJ];
  if (wellJ <= 0 || wellJ >= doc.wells.length - 1) return;
  pushUndo();
  var dL = doc.segs[wellJ - 1].dMm, dR = doc.segs[wellJ].dMm;
  w.kind = 'normal';
  w.stepCm = Math.round(dL / 10 - dR / 10); // 管顶平接：inv+step+D_R = inv+D_L
  analysis = analyze(doc);
  saveStoredParams();
  syncAll();
  toast(w.label + ' 已按管顶平接调整，出水侧偏移 ' + w.stepCm + ' cm');
}
function actionMakeDrop(wellJ) {
  var w = doc.wells[wellJ];
  if (wellJ <= 0 || wellJ >= doc.wells.length - 1) return;
  pushUndo();
  var diff = Math.abs((w.invCm + w.stepCm + doc.segs[wellJ].dMm / 10)
    - (w.invCm + doc.segs[wellJ - 1].dMm / 10));
  w.kind = 'drop';
  w.stepCm = -Math.max(40, Math.round(diff) || 50);
  analysis = analyze(doc);
  syncAll();
  toast(w.label + ' 已改为跌水井，落差 ' + (-w.stepCm) + ' cm（可拖动菱形点调整）');
}
function loadDataset(key) {
  var d = createDoc(key);
  applyStoredParams(d);
  pushUndo(); // 允许撤销回原数据
  doc = d;
  selection = null;
  setAddMode(false);
  analysis = analyze(doc);
  syncAll();
  fitView();
  toast('已载入：' + doc.title);
}

/* ---------------- 面板渲染：问题列表 ---------------- */
function renderIssueSummary() {
  var c = analysis.counts;
  issueSummaryEl.innerHTML =
    chip('c-reverse', c.reverse, '倒坡') +
    chip('c-slope', c.slope, '坡度不足') +
    chip('c-cover', c.cover, '覆土不足') +
    chip('c-crown', c.crown, '管顶未平接');
  issueCountEl.textContent = analysis.issues.length;
  issueCountEl.classList.toggle('zero', analysis.issues.length === 0);
  function chip(cls, num, lbl) {
    return '<div class="chip ' + cls + '"><span class="num">' + num + '</span><span class="lbl">' + lbl + '</span></div>';
  }
}
function renderIssues() {
  renderIssueSummary();
  if (!analysis.issues.length) {
    issueListEl.innerHTML = '<div class="issue-ok"><span class="big">✓</span>' +
      '当前方案未发现倒坡、最小坡度、覆土或管顶平接问题。<br>可直接拖动井位尝试修改，问题会实时标红。</div>';
    return;
  }
  var shown = analysis.issues.slice(0, ISSUE_LIST_CAP);
  issueListEl.innerHTML = shown.map(function (iss, idx) {
    var kindLabel = { reverse: '倒坡', slope: '坡度', cover: '覆土', crown: '平接' }[iss.kind] || '问题';
    var actions = '<button class="btn btn-small" data-act="locate" data-iss="' + idx + '">定位</button>';
    if (iss.kind === 'crown') {
      actions += '<button class="btn btn-small primary" data-act="flat" data-iss="' + idx + '">一键管顶平接</button>';
      actions += '<button class="btn btn-small" data-act="drop" data-iss="' + idx + '">设为跌水井</button>';
    }
    return '<div class="issue-card kind-' + iss.kind + '" data-iss="' + idx + '" data-act="card">' +
      '<div class="issue-head"><span class="issue-tag">' + kindLabel + '</span>' +
      '<span class="issue-title">' + escapeHtml(iss.title) + '</span>' +
      '<span class="issue-loc">' + escapeHtml(iss.loc) + '</span></div>' +
      '<div class="issue-msg">' + escapeHtml(iss.msg) + '</div>' +
      '<div class="issue-actions">' + actions + '</div></div>';
  }).join('');
  if (analysis.issues.length > shown.length) {
    issueListEl.innerHTML += '<div class="issue-more">仅列出前 ' + ISSUE_LIST_CAP + ' 条，共 ' +
      analysis.issues.length + ' 条；画布上红色标记与选中检查不受影响。</div>';
  }
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, function (ch) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}
issueListEl.addEventListener('click', function (e) {
  var btn = e.target.closest('[data-act]');
  var card = e.target.closest('.issue-card');
  var idx = card ? Number(card.dataset.iss) : -1;
  var iss = idx >= 0 ? analysis.issues[idx] : null;
  if (!iss && btn) iss = analysis.issues[Number(btn.dataset.iss)];
  if (!iss) return;
  var act = btn ? btn.dataset.act : 'card';
  if (act === 'flat' && iss.well != null) { actionAutoFlat(iss.well); return; }
  if (act === 'drop' && iss.well != null) { actionMakeDrop(iss.well); return; }
  if (act === 'locate' || act === 'card') locateIssue(iss);
});
function locateIssue(iss) {
  if (iss.sel) selection = { type: iss.sel.type, id: iss.sel.type === 'well' ? doc.wells[iss.sel.index].id : doc.wells[iss.sel.index].id };
  renderInspector();
  flyTo(iss.ax, iss.ay);
  if (iss.kind === 'crown' || iss.kind === 'cover') switchTab('issues');
}

/* ---------------- 面板渲染：属性 ---------------- */
function adjReadoutHTML(j) {
  var html = '<div class="insp-readout">';
  function row(prefix, i, sideLabel) {
    var g = segGeom(doc, i);
    var minS = minSlopeFor(doc, g.dMm);
    var minCov = Math.min(g.cover0m, g.cover1m);
    var slopeCls = g.slope < 0 ? 'bad' : (g.slope < minS - 1e-12 ? 'bad' : 'good');
    var covCls = minCov < doc.settings.minCoverM - 1e-9 ? 'bad' : 'good';
    html += '<div class="read-row"><span class="k">' + sideLabel + ' DN' + g.dMm +
      '（' + doc.wells[i].label + '→' + doc.wells[i + 1].label + '）</span>' +
      '<span class="v ' + slopeCls + '">i=' + fmtSlope(g.slope) + '‰ / 最小 ' + fmtSlope(minS) + '‰</span></div>';
    html += '<div class="read-row"><span class="k">最小覆土</span>' +
      '<span class="v ' + covCls + '">' + minCov.toFixed(2) + ' m / 要求 ' +
      doc.settings.minCoverM.toFixed(2) + ' m</span></div>';
  }
  if (j > 0) row('来水', j - 1, '来水管');
  if (j < doc.wells.length - 1) row('出水', j, '出水管');
  return html + '</div>';
}
function renderInspector() {
  var sw = selWell(), ss = selSeg();
  if (!sw && !ss) {
    inspectorBody.innerHTML =
      '<div class="insp-empty">尚未选中对象。<br><br>' +
      '• 点击画布上的<strong>井圆点</strong>：查看/编辑该井地面标高、管底标高、井型与落差；<br>' +
      '• 点击<strong>管段线条</strong>：查看坡度、覆土并修改管径；<br>' +
      '• 直接拖动井圆点即可改管底（吸附 1 cm），相邻管段参数实时联动。</div>';
    return;
  }
  if (sw) {
    var w = sw.w, interior = sw.j > 0 && sw.j < doc.wells.length - 1;
    var stepField;
    if (w.kind === 'drop') {
      stepField =
        '<label class="field"><span class="lbl">跌水落差（cm，向下）</span>' +
        '<span class="num-unit"><input type="number" data-field="dropCm" step="1" min="0" value="' +
        Math.max(0, -w.stepCm) + '"><em>cm</em></span></label>';
    } else {
      stepField =
        '<label class="field"><span class="lbl">井内出水侧偏移（cm，正=抬高/负=降低）</span>' +
        '<span class="num-unit"><input type="number" data-field="stepCm" step="1" value="' +
        w.stepCm + '"><em>cm</em></span></label>';
    }
    inspectorBody.innerHTML =
      '<div class="insp-section"><h3>检查井 <span class="id-pill">' + escapeHtml(w.label) + '</span>' +
        '<span style="margin-left:auto;font-size:11px;color:var(--text-3);font-weight:400">' +
        chainage(w.x) + ' · x=' + w.x.toFixed(1) + 'm</span></h3>' +
        '<div class="field-grid">' +
        '<label class="field"><span class="lbl">地面标高 (m)</span>' +
        '<span class="num-unit"><input type="number" data-field="ground" step="0.01" value="' +
        fmtCm(w.gCm) + '"><em>m</em></span></label>' +
        '<label class="field"><span class="lbl">管底标高 (m) ← 可拖动画布</span>' +
        '<span class="num-unit"><input type="number" id="inspInv" data-field="inv" step="0.01" value="' +
        fmtCm(w.invCm) + '"><em>m</em></span></label>' +
        '<label class="field"><span class="lbl">井型</span>' +
        '<select data-field="kind"><option value="normal"' + (w.kind === 'normal' ? ' selected' : '') +
        '>普通检查井</option><option value="drop"' + (w.kind === 'drop' ? ' selected' : '') +
        '>跌水井（允许落差）</option></select></label>' +
        (interior ? stepField : '<label class="field"><span class="lbl">位置</span><input readonly value="线路端点井，无两侧连接"></label>') +
        '</div></div>' +
      (interior ? '<div class="insp-section"><h3>相邻管段实时参数</h3><div id="inspAdj">' + adjReadoutHTML(sw.j) + '</div></div>' : '') +
      '<div class="insp-actions">' +
        (interior && w.kind === 'normal' ? '<button class="btn primary" data-act="flat-well">按管顶平接自动调整本井</button>' : '') +
        (interior && w.kind === 'normal' ? '<button class="btn" data-act="drop-well">将本井设为跌水井</button>' : '') +
        '<button class="btn danger" data-act="delete-well">删除该检查井</button>' +
        '<p class="insp-note">所有修改均可 Ctrl/⌘+Z 撤销；标高输入按整厘米生效。</p>' +
      '</div>';
    return;
  }
  if (ss) {
    var g = segGeom(doc, ss.i);
    var minS = minSlopeFor(doc, g.dMm);
    var minCov = Math.min(g.cover0m, g.cover1m);
    var slopeCls = g.slope < 0 ? 'bad' : (g.slope < minS - 1e-12 ? 'bad' : 'good');
    var covCls = minCov < doc.settings.minCoverM - 1e-9 ? 'bad' : 'good';
    inspectorBody.innerHTML =
      '<div class="insp-section"><h3>管段 <span class="id-pill">' + escapeHtml(ss.a.label) + '→' + escapeHtml(ss.b.label) + '</span></h3>' +
        '<div class="field-grid">' +
        '<label class="field"><span class="lbl">管段长度 (m)</span><input readonly value="' + g.L.toFixed(2) + '"></label>' +
        '<label class="field"><span class="lbl">管径</span><select data-field="dMm">' +
          STD_DIA.map(function (d) { return '<option value="' + d + '"' + (d === g.dMm ? ' selected' : '') + '>DN' + d + '</option>'; }).join('') +
        '</select></label>' +
        '<label class="field"><span class="lbl">起点管底 (m)</span><input readonly value="' + fmtCm(g.z0cm) + '"></label>' +
        '<label class="field"><span class="lbl">终点管底 (m)</span><input readonly value="' + fmtCm(g.z1cm) + '"></label>' +
        '</div></div>' +
      '<div class="insp-section"><h3>水力 / 埋深校核</h3><div id="segReadout" class="insp-readout">' +
        '<div class="read-row"><span class="k">实际坡度</span><span class="v ' + slopeCls + '">' + fmtSlope(g.slope) + '‰（' +
          (g.slope < 0 ? '倒坡' : g.slope < minS - 1e-12 ? '低于最小坡度' : '满足') + '）</span></div>' +
        '<div class="read-row"><span class="k">DN' + g.dMm + ' 最小坡度</span><span class="v">' + fmtSlope(minS) + '‰</span></div>' +
        '<div class="read-row"><span class="k">起点覆土 / 终点覆土</span><span class="v">' + g.cover0m.toFixed(2) + ' / ' + g.cover1m.toFixed(2) + ' m</span></div>' +
        '<div class="read-row"><span class="k">最小覆土（要求 ' + doc.settings.minCoverM.toFixed(2) + 'm）</span><span class="v ' + covCls + '">' + minCov.toFixed(2) + ' m</span></div>' +
      '</div></div>' +
      '<div class="insp-actions"><button class="btn" data-act="add-mid">在管段中点插入检查井</button>' +
      '<p class="insp-note">改管径后，相邻井处的管顶平接校核会立即重算；若出现红色“管顶未平接”，可在检查结果或井属性中一键平接。</p></div>';
  }
}
inspectorBody.addEventListener('change', function (e) {
  var f = e.target.closest('[data-field]');
  if (!f) return;
  var sw = selWell(), ss = selSeg();
  var field = f.dataset.field;
  if (sw) {
    var w = sw.w;
    if (field === 'ground') {
      var gv = parseFloat(f.value);
      if (isFinite(gv)) editDoc(function () { w.gCm = Math.round(gv * 100); });
    } else if (field === 'inv') {
      var iv = parseFloat(f.value);
      if (isFinite(iv)) editDoc(function () { w.invCm = Math.round(iv * 100); });
    } else if (field === 'stepCm') {
      var sv = parseInt(f.value, 10);
      if (isFinite(sv)) editDoc(function () { w.stepCm = clamp(sv, -2000, 2000); });
    } else if (field === 'dropCm') {
      var dv = parseInt(f.value, 10);
      if (isFinite(dv)) editDoc(function () { w.kind = 'drop'; w.stepCm = -clamp(dv, 0, 2000); });
    } else if (field === 'kind') {
      var kind = f.value;
      editDoc(function () {
        w.kind = kind;
        if (kind === 'drop' && w.stepCm >= 0) {
          w.stepCm = -Math.max(40, Math.abs(Math.round((doc.segs[sw.j].dMm - doc.segs[sw.j - 1].dMm) / 10)) || 50);
        }
      });
    }
  } else if (ss && field === 'dMm') {
    var d = parseInt(f.value, 10);
    editDoc(function () { ss.s.dMm = d; });
  }
});
inspectorBody.addEventListener('click', function (e) {
  var b = e.target.closest('[data-act]');
  if (!b) return;
  var act = b.dataset.act;
  var sw = selWell(), ss = selSeg();
  if (act === 'delete-well' && sw) deleteSelectedWell();
  else if (act === 'flat-well' && sw) actionAutoFlat(sw.j);
  else if (act === 'drop-well' && sw) actionMakeDrop(sw.j);
  else if (act === 'add-mid' && ss) insertWellAtSegment(ss.i, (ss.a.x + ss.b.x) / 2);
});
function updateInspectorLive() {
  var sw = selWell();
  if (sw) {
    var inv = $('inspInv');
    if (inv && document.activeElement !== inv) inv.value = fmtCm(sw.w.invCm);
    var stepInput = inspectorBody.querySelector('[data-field="stepCm"],[data-field="dropCm"]');
    if (stepInput && document.activeElement !== stepInput) {
      stepInput.value = sw.w.kind === 'drop' ? String(Math.max(0, -sw.w.stepCm)) : String(sw.w.stepCm);
    }
    var adj = $('inspAdj');
    if (adj) adj.innerHTML = adjReadoutHTML(sw.j);
  }
  var ss = selSeg();
  if (ss) {
    var g = segGeom(doc, ss.i);
    var box = $('segReadout');
    if (box) {
      var minS = minSlopeFor(doc, g.dMm);
      var minCov = Math.min(g.cover0m, g.cover1m);
      var slopeCls = g.slope < 0 ? 'bad' : (g.slope < minS - 1e-12 ? 'bad' : 'good');
      var covCls = minCov < doc.settings.minCoverM - 1e-9 ? 'bad' : 'good';
      box.innerHTML =
        '<div class="read-row"><span class="k">实际坡度</span><span class="v ' + slopeCls + '">' + fmtSlope(g.slope) + '‰</span></div>' +
        '<div class="read-row"><span class="k">最小覆土</span><span class="v ' + covCls + '">' + minCov.toFixed(2) + ' m</span></div>';
    }
  }
}

/* ---------------- 参数面板 ---------------- */
function buildSlopeTable() {
  slopeTableEl.innerHTML = STD_DIA.map(function (d) {
    return '<div class="slope-row"><label>DN' + d + '</label>' +
      '<span class="slope-input"><input type="number" data-slope="' + d + '" step="0.1" min="0" ' +
      'value="' + (doc.minSlope[d] * 1000).toFixed(1) + '"><span class="u">‰</span></span></div>';
  }).join('');
}
function refreshParamInputs() {
  minCoverInput.value = doc.settings.minCoverM.toFixed(2);
  slopeTableEl.querySelectorAll('input[data-slope]').forEach(function (inp) {
    if (document.activeElement !== inp) inp.value = (doc.minSlope[inp.dataset.slope] * 1000).toFixed(1);
  });
}
minCoverInput.addEventListener('change', function () {
  var v = parseFloat(minCoverInput.value);
  if (!isFinite(v)) { minCoverInput.value = doc.settings.minCoverM.toFixed(2); return; }
  editDoc(function () { doc.settings.minCoverM = clamp(Math.round(v * 100) / 100, 0, 10); });
});
slopeTableEl.addEventListener('change', function (e) {
  var inp = e.target.closest('input[data-slope]');
  if (!inp) return;
  var v = parseFloat(inp.value);
  var d = Number(inp.dataset.slope);
  if (!isFinite(v) || v < 0) { inp.value = (doc.minSlope[d] * 1000).toFixed(1); return; }
  editDoc(function () { doc.minSlope[d] = clamp(v / 1000, 0, 0.05); });
});
$('btnResetParams').addEventListener('click', function () {
  editDoc(function () {
    doc.settings.minCoverM = DEFAULT_MIN_COVER_M;
    doc.minSlope = JSON.parse(JSON.stringify(DEFAULT_MIN_SLOPE));
  });
  refreshParamInputs();
  toast('已恢复常用规范参数默认值');
});

/* ---------------- Tab 切换 ---------------- */
function switchTab(name) {
  document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.tab === name); });
  document.querySelectorAll('.tab-pane').forEach(function (p) { p.classList.toggle('active', p.id === 'tab-' + name); });
}
document.querySelectorAll('.tab').forEach(function (t) {
  t.addEventListener('click', function () { switchTab(t.dataset.tab); });
});
$('btnTogglePanel').addEventListener('click', function () { document.body.classList.toggle('panel-hidden'); });

/* ---------------- Toast / 拖拽提示 ---------------- */
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2200);
}
function showDragTip(html, sx, sy) {
  dragTip.innerHTML = html;
  dragTip.hidden = false;
  var wr = wrap.getBoundingClientRect();
  var tw = dragTip.offsetWidth, th = dragTip.offsetHeight;
  var x = sx + 16, y = sy - th - 10;
  if (x + tw > wr.width - 8) x = sx - tw - 12;
  if (y < 8) y = sy + 18;
  dragTip.style.left = Math.max(8, x) + 'px';
  dragTip.style.top = Math.max(8, y) + 'px';
}
function hideDragTip() { dragTip.hidden = true; }
function setAddMode(on) {
  addMode = on;
  addHint.hidden = !on;
  $('btnAddWell').classList.toggle('active', on);
  canvas.style.cursor = on ? 'crosshair' : '';
}

/* ---------------- 总刷新 ---------------- */
function syncAll() {
  renderIssues();
  renderInspector();
  refreshParamInputs();
  updateHistButtons();
  stCounts.textContent = '井 ' + doc.wells.length + ' · 管段 ' + doc.segs.length +
    ' · 全长 ' + analysis.totalLen.toFixed(0) + ' m · 问题 ' + analysis.issues.length + ' 条';
  dirty = true;
}

/* ============================================================
 * Canvas 绘制
 * ============================================================ */
function draw() {
  var t0 = performance.now();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#fcfdff';
  ctx.fillRect(0, 0, W, H);

  drawGrid();
  drawGround();
  drawPipes();
  drawWells();
  drawIssueBadges();
  drawSelectionOverlay();

  /* 边框 */
  ctx.strokeStyle = '#c9d3e2';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, W - 1, H - 1);

  var ms = performance.now() - t0;
  drawMsAvg = drawMsAvg ? drawMsAvg * 0.9 + ms * 0.1 : ms;
  stScale.textContent = '横 1:' + Math.round(3779.5 / view.kx) + ' ｜ 竖 1:' + Math.round(3779.5 / view.ky) +
    '（竖向放大 ' + (view.ky / view.kx).toFixed(1) + '×）';
}

function drawGrid() {
  var xStep = niceStep(76 / view.kx);
  var yStep = niceStep(76 / view.ky);
  var xL = view.left, xR = view.left + W / view.kx;
  var yB = view.bottom, yT = view.bottom + H / view.ky;
  var x0 = Math.floor(xL / xStep) * xStep;
  var y0 = Math.floor(yB / yStep) * yStep;
  var k, x, y, px, py;

  ctx.lineWidth = 1;
  ctx.font = '10.5px ' + getFont();
  ctx.textBaseline = 'middle';

  /* 竖网格 + 桩号标注（底部） */
  ctx.strokeStyle = 'rgba(100,116,139,0.13)';
  ctx.fillStyle = '#7c8aa0';
  ctx.textAlign = 'center';
  ctx.beginPath();
  for (x = x0; x <= xR + 1e-9; x += xStep) {
    px = Math.round(sxOf(x)) + 0.5;
    ctx.moveTo(px, 0); ctx.lineTo(px, H);
  }
  ctx.stroke();
  for (x = x0; x <= xR + 1e-9; x += xStep) {
    px = sxOf(x);
    if (px > 26 && px < W - 26) ctx.fillText(chainage(x), px, H - 12);
  }

  /* 横网格 + 标高标注（左侧） */
  ctx.strokeStyle = 'rgba(100,116,139,0.13)';
  ctx.beginPath();
  for (y = y0; y <= yT + 1e-9; y += yStep) {
    py = Math.round(syOf(y)) + 0.5;
    ctx.moveTo(0, py); ctx.lineTo(W, py);
  }
  ctx.stroke();
  var dec = yStep >= 1 ? 0 : (yStep >= 0.1 ? 1 : 2);
  ctx.textAlign = 'left';
  for (y = y0; y <= yT + 1e-9; y += yStep) {
    py = syOf(y);
    if (py > 12 && py < H - 20) ctx.fillText(y.toFixed(dec), 7, py);
  }
}
function getFont() {
  return '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
}

function visibleWellRange() {
  var xl = view.left - 5, xr = view.left + W / view.kx + 5;
  var lo = 0, hi = doc.wells.length, mid;
  while (lo < hi) { mid = (lo + hi) >> 1; if (doc.wells[mid].x < xl) lo = mid + 1; else hi = mid; }
  var i0 = lo;
  lo = 0; hi = doc.wells.length;
  while (lo < hi) { mid = (lo + hi) >> 1; if (doc.wells[mid].x <= xr) lo = mid + 1; else hi = mid; }
  var i1 = lo - 1;
  return { i0: clamp(i0, 0, doc.wells.length - 1), i1: clamp(i1, 0, doc.wells.length - 1) };
}

function drawGround() {
  var rng = visibleWellRange();
  if (rng.i1 < rng.i0) return;
  var i, px, py;
  /* 地面以下浅色土体填充 */
  ctx.beginPath();
  for (i = rng.i0; i <= rng.i1; i++) {
    px = sxOf(doc.wells[i].x); py = syOf(doc.wells[i].gCm / 100);
    if (i === rng.i0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  var lastX = sxOf(doc.wells[rng.i1].x), firstX = sxOf(doc.wells[rng.i0].x);
  ctx.lineTo(lastX, H); ctx.lineTo(firstX, H); ctx.closePath();
  ctx.fillStyle = 'rgba(166,124,72,0.14)';
  ctx.fill();
  /* 地面线 */
  ctx.beginPath();
  for (i = rng.i0; i <= rng.i1; i++) {
    px = sxOf(doc.wells[i].x); py = syOf(doc.wells[i].gCm / 100);
    if (i === rng.i0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = '#8b6f47';
  ctx.lineWidth = 2.6;
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.stroke();
}

function drawPipes() {
  var rng = visibleWellRange();
  var i0 = Math.max(0, rng.i0 - 1), i1 = Math.min(doc.segs.length - 1, rng.i1);
  if (i1 < i0) return;
  var i, g, ax, ay, bx, by, cax, cay, cbx, cby, bad;

  /* 管体填充带（正常 / 违规分两批路径，一次 fill） */
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (i = i0; i <= i1; i++) {
    if (analysis.segBad[i]) continue;
    g = segGeom(doc, i);
    ax = sxOf(doc.wells[i].x); ay = syOf(g.z0cm / 100);
    bx = sxOf(doc.wells[i + 1].x); by = syOf(g.z1cm / 100);
    cax = ax; cay = syOf(g.crown0cm / 100); cbx = bx; cby = syOf(g.crown1cm / 100);
    ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(cbx, cby); ctx.lineTo(cax, cay); ctx.closePath();
  }
  ctx.fillStyle = 'rgba(37,99,235,0.10)';
  ctx.fill();
  ctx.beginPath();
  for (i = i0; i <= i1; i++) {
    if (!analysis.segBad[i]) continue;
    g = segGeom(doc, i);
    ax = sxOf(doc.wells[i].x); ay = syOf(g.z0cm / 100);
    bx = sxOf(doc.wells[i + 1].x); by = syOf(g.z1cm / 100);
    cay = syOf(g.crown0cm / 100); cby = syOf(g.crown1cm / 100);
    ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(bx, cby); ctx.lineTo(ax, cay); ctx.closePath();
  }
  ctx.fillStyle = 'rgba(220,38,38,0.13)';
  ctx.fill();

  /* 管顶线（批量） */
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(29,78,216,0.55)';
  ctx.beginPath();
  for (i = i0; i <= i1; i++) {
    if (analysis.segBad[i]) continue;
    g = segGeom(doc, i);
    ctx.moveTo(sxOf(doc.wells[i].x), syOf(g.crown0cm / 100));
    ctx.lineTo(sxOf(doc.wells[i + 1].x), syOf(g.crown1cm / 100));
  }
  ctx.stroke();
  ctx.strokeStyle = '#dc2626';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (i = i0; i <= i1; i++) {
    if (!analysis.segBad[i]) continue;
    g = segGeom(doc, i);
    ctx.moveTo(sxOf(doc.wells[i].x), syOf(g.crown0cm / 100));
    ctx.lineTo(sxOf(doc.wells[i + 1].x), syOf(g.crown1cm / 100));
  }
  ctx.stroke();

  /* 管底线（粗线，批量；违规红色） */
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = '#1d4ed8';
  ctx.beginPath();
  for (i = i0; i <= i1; i++) {
    if (analysis.segBad[i]) continue;
    g = segGeom(doc, i);
    ctx.moveTo(sxOf(doc.wells[i].x), syOf(g.z0cm / 100));
    ctx.lineTo(sxOf(doc.wells[i + 1].x), syOf(g.z1cm / 100));
  }
  ctx.stroke();
  ctx.lineWidth = 3.8;
  ctx.strokeStyle = '#dc2626';
  ctx.beginPath();
  for (i = i0; i <= i1; i++) {
    if (!analysis.segBad[i]) continue;
    g = segGeom(doc, i);
    ctx.moveTo(sxOf(doc.wells[i].x), syOf(g.z0cm / 100));
    ctx.lineTo(sxOf(doc.wells[i + 1].x), syOf(g.z1cm / 100));
  }
  ctx.stroke();

  /* 管段标注（仅在足够稀疏时） */
  ctx.font = '600 11px ' + getFont();
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  for (i = i0; i <= i1; i++) {
    g = segGeom(doc, i);
    var mx = sxOf((doc.wells[i].x + doc.wells[i + 1].x) / 2);
    var my = syOf((g.z0cm + g.z1cm) / 200);
    var screenLen = Math.hypot(sxOf(doc.wells[i + 1].x) - sxOf(doc.wells[i].x),
      syOf(g.z1cm / 100) - syOf(g.z0cm / 100));
    if (screenLen < 58 || (g.L * view.kx) < 30) continue;
    var txt = 'DN' + g.dMm + '  i=' + fmtSlope(g.slope) + '‰  L=' + g.L.toFixed(0) + 'm';
    haloText(txt, mx, my - 9, analysis.segBad[i] ? '#b91c1c' : '#1e3a8a', '600 11px ' + getFont(), 'center');
  }
}
function haloText(text, x, y, color, font, align) {
  ctx.font = font; ctx.textAlign = align || 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineJoin = 'round';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color; ctx.fillText(text, x, y);
}

function drawWells() {
  var rng = visibleWellRange();
  var j, w, sx, syG, syI, syLow, prevSx = null;
  var denseDots = [];

  /* 井室竖线 + 地面井盖横杠（批量），过密时退化为小点 */
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(71,85,105,0.6)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  var ringPath = new Path2D();
  var fillPath = new Path2D();
  for (j = rng.i0; j <= rng.i1; j++) {
    w = doc.wells[j];
    sx = sxOf(w.x); syG = syOf(w.gCm / 100); syI = syOf(w.invCm / 100);
    var lowCm = Math.min(w.invCm, w.invCm + w.stepCm);
    syLow = syOf(lowCm / 100);
    var dxPrev = prevSx == null ? Infinity : Math.abs(sx - prevSx);
    var dense = dxPrev < 3;
    prevSx = sx;
    if (dense) {
      denseDots.push([sx, syI]);
      continue;
    }
    ctx.moveTo(sx, syG); ctx.lineTo(sx, syLow);           // 井室竖线
    ctx.moveTo(sx - 6, syG); ctx.lineTo(sx + 6, syG);    // 地面井盖
    fillPath.arc(sx, syI, 4.4, 0, Math.PI * 2);
    ringPath.arc(sx, syI, 5.2, 0, Math.PI * 2);
  }
  ctx.stroke();
  /* 密集区小点（一批 fillRect） */
  ctx.fillStyle = '#475569';
  for (var d = 0; d < denseDots.length; d++) {
    ctx.fillRect(denseDots[d][0] - 1.2, denseDots[d][1] - 1.2, 2.4, 2.4);
  }
  ctx.fillStyle = '#ffffff';
  ctx.fill(fillPath);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.6;
  ctx.stroke(ringPath);

  /* 井内偏移/跌水连接 + 下方菱形拖动手柄 */
  for (j = Math.max(1, rng.i0 - 1); j <= Math.min(doc.wells.length - 2, rng.i1 + 1); j++) {
    w = doc.wells[j];
    if (!w.stepCm) continue;
    sx = sxOf(w.x); syI = syOf(w.invCm / 100);
    var syL = syOf((w.invCm + w.stepCm) / 100);
    var isCrownBad = analysis.wellBad[j];
    ctx.beginPath();
    ctx.moveTo(sx, syI); ctx.lineTo(sx, syL);
    ctx.strokeStyle = isCrownBad ? '#dc2626' : (w.kind === 'drop' ? '#7c3aed' : '#2563eb');
    ctx.lineWidth = 2.6;
    ctx.stroke();
    /* 跌水箭头 */
    if (w.kind === 'drop' && w.stepCm < -20) {
      var ay = syL - 2;
      ctx.beginPath();
      ctx.moveTo(sx - 5, ay - 7); ctx.lineTo(sx, ay); ctx.lineTo(sx + 5, ay - 7);
      ctx.strokeStyle = '#7c3aed'; ctx.lineWidth = 2.2; ctx.stroke();
    }
    /* 菱形手柄 */
    ctx.beginPath();
    ctx.moveTo(sx, syL - 5.5); ctx.lineTo(sx + 5.5, syL); ctx.lineTo(sx, syL + 5.5); ctx.lineTo(sx - 5.5, syL);
    ctx.closePath();
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.strokeStyle = w.kind === 'drop' ? '#7c3aed' : '#2563eb';
    ctx.lineWidth = 2; ctx.stroke();
    if (w.kind === 'drop' && Math.abs(syL - syI) > 26 && (w.x + 30) * view.kx > 40) {
      haloText('跌水 ' + (-w.stepCm) + 'cm', sx + 12, (syI + syL) / 2, '#6d28d9', '700 11px ' + getFont(), 'left');
    }
  }

  /* 状态井：问题红环 / 选中琥珀环 / 悬停 */
  for (j = rng.i0; j <= rng.i1; j++) {
    w = doc.wells[j];
    sx = sxOf(w.x); syI = syOf(w.invCm / 100);
    var isSel = selection && selection.type === 'well' && selection.id === w.id;
    var isHover = hover && hover.handle && hover.handle.id === w.id;
    if (analysis.wellBad[j]) {
      ctx.beginPath(); ctx.arc(sx, syI, 9.5, 0, Math.PI * 2);
      ctx.strokeStyle = '#dc2626'; ctx.lineWidth = 2.2; ctx.stroke();
    }
    if (isSel) {
      ctx.beginPath(); ctx.arc(sx, syI, 11, 0, Math.PI * 2);
      ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2.6; ctx.stroke();
    } else if (isHover) {
      ctx.beginPath(); ctx.arc(sx, syI, 10, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(29,78,216,0.7)'; ctx.lineWidth = 2; ctx.stroke();
    }
  }

  /* 井号标注（稀疏或重要时） */
  ctx.font = '700 11px ' + getFont();
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  var lastLabelSx = -Infinity;
  for (j = rng.i0; j <= rng.i1; j++) {
    w = doc.wells[j];
    sx = sxOf(w.x); syI = syOf(w.invCm / 100);
    var selHere = selection && selection.type === 'well' && selection.id === w.id;
    var badHere = analysis.wellBad[j];
    if (!selHere && !badHere && Math.abs(sx - lastLabelSx) < 46) continue;
    if (sx < 10 || sx > W - 10) continue;
    haloText(w.label, sx, syI - 11, badHere ? '#b91c1c' : (selHere ? '#b45309' : '#334155'),
      '700 11px ' + getFont(), 'center');
    lastLabelSx = sx;
  }
}

function drawIssueBadges() {
  var n = Math.min(analysis.issues.length, 400);
  for (var i = 0; i < n; i++) {
    var iss = analysis.issues[i];
    if (iss.ax == null) continue;
    var x = sxOf(iss.ax), y = syOf(iss.ay) - 16;
    if (x < -20 || x > W + 20 || y < -20 || y > H + 20) continue;
    ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#dc2626'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 12px ' + getFont();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('!', x, y + 0.5);
  }
}

function drawSelectionOverlay() {
  var ss = selSeg();
  if (!ss) return;
  var g = segGeom(doc, ss.i);
  var ax = sxOf(ss.a.x), ay = syOf(g.z0cm / 100);
  var bx = sxOf(ss.b.x), by = syOf(g.z1cm / 100);
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
  ctx.strokeStyle = 'rgba(245,158,11,0.30)'; ctx.lineWidth = 10; ctx.lineCap = 'round'; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
  ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 1.8; ctx.setLineDash([7, 5]); ctx.stroke();
  ctx.setLineDash([]);
}

/* ---------------- 指针交互 ---------------- */
function updateCoordStatus(p) {
  var w = worldAt(p.sx, p.sy);
  stCoord.textContent = '桩号 ' + chainage(w.x) + '（' + w.x.toFixed(1) + ' m） ｜ 标高 ' + w.y.toFixed(2) + ' m';
}
function updateHover(p) {
  var h = pickHandle(p.sx, p.sy);
  var iss = h ? null : pickIssue(p.sx, p.sy);
  var segI = (h || iss) ? -1 : pickSegment(p.sx, p.sy, 8);
  hover = { handle: h, issue: iss, seg: segI >= 0 ? segI : null };
  if (addMode) canvas.style.cursor = 'crosshair';
  else if (h) canvas.style.cursor = 'ns-resize';
  else if (iss) canvas.style.cursor = 'pointer';
  else if (segI >= 0) canvas.style.cursor = 'pointer';
  else canvas.style.cursor = 'grab';
  dirty = true;
}
canvas.addEventListener('pointerdown', function (e) {
  tween = null;
  var p = eventPos(e);
  try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
  pointers.set(e.pointerId, p);

  if (pointers.size === 2) {
    drag = null; hideDragTip();
    var pts = Array.from(pointers.values());
    pinch = {
      d: Math.hypot(pts[0].sx - pts[1].sx, pts[0].sy - pts[1].sy),
      mx: (pts[0].sx + pts[1].sx) / 2, my: (pts[0].sy + pts[1].sy) / 2,
      v: { left: view.left, bottom: view.bottom, kx: view.kx, ky: view.ky }
    };
    return;
  }
  if (pointers.size > 2) return;

  if (addMode) { tryAddAt(p.sx, p.sy); return; }

  var h = pickHandle(p.sx, p.sy);
  if (h) {
    selection = { type: 'well', id: h.id };
    renderInspector();
    drag = { mode: h.mode, id: h.id, historyPushed: false, lastSx: p.sx, lastSy: p.sy, startSx: p.sx, startSy: p.sy, moved: false };
    canvas.style.cursor = 'ns-resize';
    dirty = true;
    return;
  }
  var iss = pickIssue(p.sx, p.sy);
  if (iss) { locateIssue(iss); return; }
  var segI = pickSegment(p.sx, p.sy, 8);
  if (segI >= 0) {
    selection = { type: 'seg', id: doc.wells[segI].id };
    renderInspector();
    dirty = true;
  } else {
    selection = null;
    renderInspector();
    dirty = true;
  }
  drag = { mode: 'pan', lastSx: p.sx, lastSy: p.sy, startSx: p.sx, startSy: p.sy, moved: false };
  canvas.style.cursor = 'grabbing';
});
canvas.addEventListener('pointermove', function (e) {
  var p = eventPos(e);
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
  updateCoordStatus(p);

  if (pinch) { updatePinch(); return; }
  if (drag) {
    var dx = p.sx - drag.lastSx, dy = p.sy - drag.lastSy;
    if (Math.hypot(p.sx - drag.startSx, p.sy - drag.startSy) > 4) drag.moved = true;
    if (drag.mode === 'pan') {
      view.left -= dx / view.kx;
      view.bottom += dy / view.ky;
    } else {
      applyHandleDrag(drag, p);
    }
    drag.lastSx = p.sx; drag.lastSy = p.sy;
    dirty = true;
    return;
  }
  updateHover(p);
});
function applyHandleDrag(drg, p) {
  var w = wellById(drg.id);
  if (!w) return;
  var wy = view.bottom + (H - p.sy) / view.ky;
  if (drg.mode === 'inv') {
    var cm = Math.round(wy * 100 / SNAP_CM) * SNAP_CM;
    if (w.invCm !== cm) {
      if (!drg.historyPushed) { pushUndo(); drg.historyPushed = true; }
      w.invCm = cm;
      analysis = analyze(doc);
      issueCountEl.textContent = analysis.issues.length;
      issueCountEl.classList.toggle('zero', analysis.issues.length === 0);
      updateInspectorLive();
    }
    showDragTip('检查井 <b>' + escapeHtml(w.label) + '</b><br>管底标高 <b>' + fmtCm(cm) +
      ' m</b>（吸附 1 cm）', p.sx, p.sy);
  } else {
    var stepCm = Math.round((wy - w.invCm / 100) * 100 / SNAP_CM) * SNAP_CM;
    if (w.stepCm !== stepCm) {
      if (!drg.historyPushed) { pushUndo(); drg.historyPushed = true; }
      w.stepCm = stepCm;
      analysis = analyze(doc);
      issueCountEl.textContent = analysis.issues.length;
      issueCountEl.classList.toggle('zero', analysis.issues.length === 0);
      updateInspectorLive();
    }
    var label = w.kind === 'drop' ? '跌水落差' : '井内偏移';
    showDragTip('检查井 <b>' + escapeHtml(w.label) + '</b><br>' + label + ' <b>' + stepCm +
      ' cm</b>（吸附 1 cm）', p.sx, p.sy);
  }
}
canvas.addEventListener('pointerup', function (e) {
  pointers.delete(e.pointerId);
  if (pinch && pointers.size < 2) pinch = null;
  if (drag) {
    var wasHandle = drag.mode !== 'pan';
    drag = null;
    hideDragTip();
    canvas.style.cursor = addMode ? 'crosshair' : '';
    if (wasHandle) syncAll();
    else { renderInspector(); dirty = true; }
  }
  try { canvas.releasePointerCapture(e.pointerId); } catch (err) {}
  updateHover(eventPos(e));
});
canvas.addEventListener('pointercancel', function () {
  pointers.clear(); pinch = null; drag = null; hideDragTip();
  canvas.style.cursor = ''; syncAll();
});
function updatePinch() {
  if (!pinch || pointers.size < 2) return;
  var pts = Array.from(pointers.values());
  var d = Math.hypot(pts[0].sx - pts[1].sx, pts[0].sy - pts[1].sy);
  var mx = (pts[0].sx + pts[1].sx) / 2, my = (pts[0].sy + pts[1].sy) / 2;
  var f = d / pinch.d;
  var kx = clamp(pinch.v.kx * f, KX_MIN, KX_MAX);
  var ky = clamp(pinch.v.ky * f, KY_MIN, KY_MAX);
  var wx = pinch.v.left + pinch.mx / pinch.v.kx;
  var wy = pinch.v.bottom + (H - pinch.my) / pinch.v.ky;
  view.kx = kx; view.ky = ky;
  view.left = wx - mx / kx;
  view.bottom = wy - (H - my) / ky;
  dirty = true;
}
canvas.addEventListener('wheel', function (e) {
  e.preventDefault();
  tween = null;
  var p = eventPos(e);
  var delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  zoomAt(p.sx, p.sy, Math.exp(-delta * 0.0014));
}, { passive: false });
canvas.addEventListener('dblclick', function (e) {
  var p = eventPos(e);
  var i = pickSegment(p.sx, p.sy, 10);
  if (i >= 0) insertWellAtSegment(i, view.left + p.sx / view.kx);
});
function tryAddAt(sx, sy) {
  var i = pickSegment(sx, sy, 16);
  if (i < 0) { toast('请点击靠近管段线条的位置'); return; }
  insertWellAtSegment(i, view.left + sx / view.kx);
  setAddMode(false);
}

/* ---------------- 工具栏 / 键盘 ---------------- */
btnUndo.addEventListener('click', undo);
btnRedo.addEventListener('click', redo);
$('btnZoomIn').addEventListener('click', function () { tween = null; zoomCenter(1.28); });
$('btnZoomOut').addEventListener('click', function () { tween = null; zoomCenter(1 / 1.28); });
$('btnFit').addEventListener('click', fitView);
$('btnAddWell').addEventListener('click', function () { setAddMode(!addMode); if (addMode) toast('点击任意管段插入检查井'); });
$('btnExportPng').addEventListener('click', function () {
  try {
    var url = canvas.toDataURL('image/png');
    var a = document.createElement('a');
    a.href = url; a.download = '污水管道纵断面_' + doc.wells.length + '井.png';
    document.body.appendChild(a); a.click(); a.remove();
    toast('已导出当前纵断面 PNG');
  } catch (err) { toast('导出失败：' + err.message); }
});
datasetSelect.addEventListener('change', function () {
  loadDataset(datasetSelect.value);
  datasetSelect.blur(); // 让键盘焦点回到画布/页面，Ctrl/⌘+Z 立即作用于文档
});

window.addEventListener('keydown', function (e) {
  var tag = (e.target && e.target.tagName || '').toLowerCase();
  var typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
  var mod = e.ctrlKey || e.metaKey;
  var key = e.key.toLowerCase();
  if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && key === 'y') { e.preventDefault(); redo(); return; }
  if (typing) return;
  if (e.key === 'Escape') { if (addMode) setAddMode(false); else { selection = null; renderInspector(); dirty = true; } return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selection && selection.type === 'well') { e.preventDefault(); deleteSelectedWell(); return; }
  if (e.key === '0') { fitView(); return; }
  if (e.key === '=' || e.key === '+') { zoomCenter(1.2); return; }
  if (e.key === '-') { zoomCenter(1 / 1.2); return; }
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && selection && selection.type === 'well') {
    e.preventDefault();
    var sw = selWell();
    if (!sw) return;
    if (!e.repeat) pushUndo();
    sw.w.invCm += (e.key === 'ArrowUp' ? 1 : -1) * SNAP_CM;
    analysis = analyze(doc);
    updateInspectorLive();
    dirty = true;
  }
});

/* ---------------- 主循环 ---------------- */
var rafFrames = 0, rafLast = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  stepTween(now);
  if (dirty) { dirty = false; draw(); }
  rafFrames++;
  if (now - rafLast >= 500) {
    var fps = Math.round(rafFrames * 1000 / (now - rafLast));
    rafFrames = 0; rafLast = now;
    stFps.textContent = fps + ' fps · 绘制 ' + drawMsAvg.toFixed(1) + ' ms/帧';
  }
}

/* ---------------- 启动 ---------------- */
function init() {
  buildSlopeTable();
  resizeCanvas();
  if (window.ResizeObserver) new ResizeObserver(resizeCanvas).observe(wrap);
  window.addEventListener('resize', resizeCanvas);
  syncAll();
  fitView();
  requestAnimationFrame(frame);
  window.DrainProfileApp = {
    get doc() { return doc; },
    get analysis() { return analysis; },
    get view() { return view; },
    get selection() { return selection; },
    undo: undo, redo: redo, loadDataset: loadDataset,
    insertWellAtSegment: insertWellAtSegment, deleteSelectedWell: deleteSelectedWell,
    actionAutoFlat: actionAutoFlat, actionMakeDrop: actionMakeDrop,
    analyze: analyze,
    fitView: fitView, zoomAt: zoomAt, flyTo: flyTo
  };
}
init();

})();
