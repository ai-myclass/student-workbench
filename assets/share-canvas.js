/*!
 * share-canvas.js — 学习情况分享图绘制模块（工作台导出 & 家长查询页共用）
 * 用法：SWBShare.draw(canvas, student, courses, opts)
 *   student: { name, id, phone, grade, gender, school, stats:{score,listen,accuracy,homework}, lessons:{课程名:{...}} }
 *   courses: ['第1讲', ...] 参与统计的讲次名（已剔除习题课）
 *   opts:    { metrics:{listen:true,accuracy:true,...}, showChips:true, showChart:true, showKnowledge:true, showComment:true, footer:'...' }
 * 不依赖 parser.js / app.js，可独立引入。
 */
(function (global) {
  'use strict';

  var PALETTE = ['#2563EB', '#14B8A6', '#3B82F6', '#F59E0B', '#475569', '#F472B6', '#2DD4BF', '#2563EB'];
  var UNASSIGNED = ['未布置', '未安排', '未开放', '未发布'];

  /** 分享图可勾选的指标 */
  var SHARE_METRICS = [
    { key: 'listen', label: '有效听课率', color: '#2563EB', def: true },
    { key: 'accuracy', label: '答题正确率', color: '#14B8A6', def: true },
    { key: 'homework', label: '练习完成率', color: '#FB923C', def: true },
    { key: 'progress', label: '听课进度', color: '#8B5CF6', def: false },
    { key: 'score', label: '综合得分', color: '#EC4899', def: false }
  ];

  /** 主题角色「途小跃点赞」：展示在分享图标题条右侧（模块加载时预取，未就绪时自动跳过） */
  var YUE_LIKE_SRC = 'assets/img/yue-like.png';
  var yueLikeImg = null;
  if (typeof Image !== 'undefined') {
    yueLikeImg = new Image();
    yueLikeImg.src = YUE_LIKE_SRC;
  }

  /* ---------------- 基础工具 ---------------- */
  function str(v) { return String(v === null || v === undefined ? '' : v).trim(); }

  function isUnassigned(v) {
    var s = str(v);
    if (s === '' || s === '-') return true;
    for (var i = 0; i < UNASSIGNED.length; i++) if (s.indexOf(UNASSIGNED[i]) === 0) return true;
    return false;
  }
  function isHwDone(v) {
    if (isUnassigned(v)) return false;
    return str(v).indexOf('未') === -1;
  }

  function colorOf(name) {
    var h = 0, s = String(name || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return PALETTE[h % PALETTE.length];
  }
  /** 学员 ID 过长时中间省略 */
  function shortId(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '—';
    if (s.length <= 12) return s;
    return s.slice(0, 8) + '…' + s.slice(-4);
  }
  /** 手机号脱敏（保留前 3 后 4） */
  function maskPhone(v) {
    var d = String(v == null ? '' : v).replace(/\D/g, '');
    if (!d) return '—';
    if (d.length === 11) return d.slice(0, 3) + '****' + d.slice(7);
    if (d.length > 4) return d.slice(0, 3) + '****' + d.slice(-4);
    return d;
  }
  /** 圆角矩形路径 */
  function rr(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function avg(arr) { var t = 0; arr.forEach(function (v) { t += v; }); return t / arr.length; }
  /** 仅顶部圆角的矩形路径（用于柱状图，底部贴基线不露缝） */
  function rrTop(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h));
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
  }
  function wrapText(ctx, text, maxW) {
    var out = [], line = '';
    for (var i = 0; i < text.length; i++) {
      var t = line + text[i];
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = text[i]; }
      else line = t;
    }
    if (line) out.push(line);
    return out;
  }
  /** 课节名取「第N讲」短名，用于阶段知识点副标题 */
  function lessonShortName(ln) {
    var s = String(ln || '');
    var m = s.match(/^第\s*\d+\s*讲/);
    return m ? m[0] : s;
  }
  /** 取课节名里的真实讲次号（如「第4讲 …」→ "4"）；取不到时回退为序号+1 */
  function lessonNo(cn, i) {
    var m = String(cn || '').match(/第\s*(\d+)\s*讲/);
    if (m) return String(parseInt(m[1], 10));
    return String((i || 0) + 1);
  }

  /* ---------------- 指标计算 ---------------- */
  /** 单讲正确率（0~1）：优先用数据里的 accuracy 字段（0~100 百分比），再由答对/作答兜底。
   *  家长端开启「正确率最低展示」后，导出数据里的 accuracy 已被抬高，柱状图必须跟着用，
   *  否则会出现顶部指标已抬高、单讲柱子仍是原始低分的不一致。 */
  function lessonAccuracy(l) {
    if (!l) return null;
    if (l.accuracy !== null && l.accuracy !== undefined && l.accuracy !== '') {
      var a = +l.accuracy;
      if (!isNaN(a)) return Math.max(0, Math.min(1, a / 100));
    }
    var ans = +l.quizAnswer || 0;
    if (ans <= 0) return null;
    return (+l.quizRight || 0) / ans;
  }
  /** 单个讲次的综合得分（有效听课 0.35 / 答题 0.30 / 练习 0.35） */
  function lessonScore(l) {
    var parts = [{ w: 0.35, v: l.effective ? 1 : 0 }];
    var acc = lessonAccuracy(l);
    if (acc !== null) parts.push({ w: 0.30, v: acc });
    if (!isUnassigned(l.hwStatus)) parts.push({ w: 0.35, v: isHwDone(l.hwStatus) ? 1 : 0 });
    var ws = 0, vs = 0;
    parts.forEach(function (p) { ws += p.w; vs += p.w * p.v; });
    return ws > 0 ? vs / ws : 0;
  }
  /** 取某个指标在单讲上的取值（0~1，缺失返回 null） */
  function lessonVal(key, l) {
    if (key === 'listen') return l.effective ? 1 : 0;
    if (key === 'accuracy') {
      // 无答题记录（0 题）不绘制折线点，避免把「没参与」误画成有得分，与指标卡口径一致
      return lessonAccuracy(l);
    }
    if (key === 'homework') return isUnassigned(l.hwStatus) ? null : (isHwDone(l.hwStatus) ? 1 : 0);
    if (key === 'progress') return (l.progress || 0) / 100;
    if (key === 'score') return lessonScore(l);
    return null;
  }
  /** 导出展示时答题正确率的最低下限（75%~80%）。
   *  传 lesson 时按「学员 + 讲次」稳定浮动，避免同学员所有低分讲次被抬成同一个数。 */
  function accFloorFor(s, lesson) {
    var key = ((s && s.id) || '') + '|' + ((s && s.name) || '') + (lesson ? '|' + lesson : '');
    // FNV-1a + 雪崩混合：避免「第1讲/第2讲…」这种连续键得到连续递增的下限值
    var h = 0x811c9dc5;
    for (var i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0;
    h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0;
    h ^= h >>> 16; h >>>= 0;
    return 75 + (h % 6);
  }

  /* ---------------- 教师评语 ---------------- */
  /**
   * 「系统自动客观评价」模板库：按维度分组，每组按百分比区间匹配。
   * 与「评语库」同构（{min,max,text} + 区间匹配），区别是评语库只有一个维度（综合分），
   * 而客观评价分 4 个维度：score(总体基调) / listen(听课) / accuracy(答题) / homework(作业)。
   * 模板占位符：{name}=学员姓名、{value}=该维度的百分比数值。
   */
  var AUTO_LIB_DIMS = [
    { key: 'score', label: '总体基调（按综合分）' },
    { key: 'listen', label: '有效听课率' },
    { key: 'accuracy', label: '答题正确率' },
    { key: 'homework', label: '练习完成率' }
  ];
  /** 默认客观评价模板（与历史硬编码文案一致，保证升级后展示不变） */
  function defaultAutoLib() {
    return {
      score: [
        { min: 85, max: 100, text: '整体表现非常优秀，继续保持这份热情和专注🌟' },
        { min: 70, max: 84, text: '整体状态不错，再加把劲会更稳，老师看好你💪' },
        { min: 50, max: 69, text: '整体还有提升空间，老师陪你一起把薄弱点逐个补上💪' },
        { min: 0, max: 49, text: '目前基础环节还需要加强，老师已经注意到你，会重点关注并陪你赶上来🤝' }
      ],
      listen: [
        { min: 90, max: 100, text: '课上有效听课率{value}%，专注度很高，这个好习惯继续保持👍' },
        { min: 70, max: 89, text: '课上有效听课率{value}%，大部分内容都跟上了，继续保持👍' },
        { min: 40, max: 69, text: '课上有效听课率{value}%，听课状态有起伏，上课多互动、紧跟老师节奏会更快进步💪' },
        { min: 10, max: 39, text: '课上有效听课率{value}%，听课参与度还偏低，老师会多提醒你，也请你上课更专注一些💪' },
        { min: 0, max: 9, text: '课上有效听课率{value}%，目前还未有效参与课堂，老师会在课前课后重点关注你，我们一起先把出勤和听课抓起来🤝' }
      ],
      accuracy: [
        { min: 85, max: 100, text: '直播答题正确率{value}%，知识点掌握得比较扎实，继续保持👏' },
        { min: 60, max: 84, text: '直播答题正确率{value}%，基础还在，再多注意审题和错题整理会更好👏' },
        { min: 0, max: 59, text: '直播答题正确率{value}%，部分知识点还需要再巩固，课后可以多回顾笔记和回放📚' }
      ],
      homework: [
        { min: 90, max: 100, text: '练习完成率{value}%，作业完成得很认真，把练习落到实处了👍' },
        { min: 60, max: 89, text: '练习完成率{value}%，大部分作业都完成了，记得尽量别拖欠👍' },
        { min: 10, max: 59, text: '练习完成率{value}%，作业完成度偏低，课后及时完成练习才能更好地消化课堂内容💪' },
        { min: 0, max: 9, text: '练习完成率{value}%，目前练习几乎没有提交，作业是巩固知识的重要环节，请尽快补起来💪' }
      ]
    };
  }
  /**
   * 取某一维度的模板列表。
   * 语义：维度键**不存在** → 回落到默认模板（兼容旧数据/库未配置）；
   *       维度键**存在但为空数组** → 返回空数组（用户在界面里删光了该维度，
   *       意图就是「这一段不显示」，不再回落默认文案）。
   */
  function autoLibFor(lib, key) {
    var def = defaultAutoLib();
    if (lib && typeof lib === 'object' && Object.prototype.hasOwnProperty.call(lib, key)) {
      var list = lib[key];
      return Array.isArray(list) ? list : [];
    }
    return def[key] || [];
  }
  /**
   * 按维度 + 百分比区间匹配模板，替换 {value} / {name} 占位符。
   * @param {object} lib 客观评价库 {score:[],listen:[],accuracy:[],homework:[]}
   * @param {string} key 维度 key
   * @param {number|null} value 该维度百分比（0~100），null 表示无数据
   * @param {string} name 学员姓名
   * @returns {string} 命中模板文本（未命中返回空串）
   */
  function matchAutoTemplate(lib, key, value, name) {
    if (value == null) return '';
    var list = autoLibFor(lib, key);
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!t || !t.text) continue;
      var min = t.min == null ? 0 : +t.min;
      var max = t.max == null ? 100 : +t.max;
      if (value >= min && value <= max) {
        return String(t.text).replace(/\{value\}/g, String(value)).replace(/\{name\}/g, name || '宝贝');
      }
    }
    return '';
  }

  /**
   * 解析「老师自定义评语」：优先用学员专属 override；否则按综合得分从评语库 lib 匹配区间模板。
   * @param {object} s    学员对象（需含 stats.score 与 name）
   * @param {Array}  lib 评语库 [{min,max,text}]（分数区间 0~100）
   * @param {string} override 学员专属自定义评语（优先）
   * @returns {string} 自定义评语文本（可能为空）
   */
  function resolveCustomComment(s, lib, override) {
    var name = (s && s.name) || '宝贝';
    var ov = (override == null ? '' : String(override)).trim();
    if (ov) return ov.replace(/\{name\}/g, name);
    if (!lib || !lib.length) return '';
    var score = Math.round(((s && s.stats && s.stats.score) || 0) * 100);
    for (var i = 0; i < lib.length; i++) {
      var t = lib[i];
      if (!t || !t.text) continue;
      var min = t.min == null ? 0 : +t.min;
      var max = t.max == null ? 100 : +t.max;
      if (score >= min && score <= max) return String(t.text).replace(/\{name\}/g, name);
    }
    return '';
  }

  /**
   * 生成「系统自动客观评价」。
   * 文案全部来自客观评价库（db.autoLib），按维度区间匹配：
   *   score(总体基调) / listen(听课率) / accuracy(正确率) / homework(作业完成率)
   * 库未配置或区间未命中时，回落到与历史一致的默认文案。
   * @param {object} s       学员对象
   * @param {string[]} courses 讲次名数组
   * @param {object} autoLib 客观评价库（可空 → 用默认模板）
   * @param {object} chosen 已勾选展示的指标（{listen,accuracy,homework,score,...}；空则视为全部展示）
   */
  function buildTeacherComment(s, courses, autoLib, chosen) {
    var st = s.stats || {};
    var isOn = function (key) { return !chosen || !!chosen[key]; };
    var pct = function (v) { return v == null ? null : Math.round(v * 100); };
    var listen = pct(st.listen);
    var rawAcc = pct(st.accuracy);
    var hw = pct(st.homework);
    var score = pct(st.score) || 0;
    // 真实答题/作业样本数：避免「0题全对显示100%」被尬吹
    var quizAnswer = +(st.quizAnswer || 0);
    var hwAssigned = +(st.hwAssigned || 0);
    var name = s.name || '宝贝';
    var parts = [name + '同学，这一阶段的学习情况老师已经帮你整理好啦。'];

    // 总体基调：按综合分给出真实、可落地的总评（仅勾选综合得分时展示）
    if (isOn('score')) {
      var tScore = matchAutoTemplate(autoLib, 'score', score, name);
      parts.push(tScore || defaultAutoLib().score[score >= 85 ? 0 : score >= 70 ? 1 : score >= 50 ? 2 : 3].text);
    }

    if (isOn('listen') && listen != null) {
      var tListen = matchAutoTemplate(autoLib, 'listen', listen, name);
      if (tListen) parts.push(tListen);
      else {
        if (listen >= 90) parts.push('课上有效听课率' + listen + '%，专注度很高，这个好习惯继续保持👍');
        else if (listen >= 70) parts.push('课上有效听课率' + listen + '%，大部分内容都跟上了，继续保持👍');
        else if (listen >= 40) parts.push('课上有效听课率' + listen + '%，听课状态有起伏，上课多互动、紧跟老师节奏会更快进步💪');
        else if (listen >= 10) parts.push('课上有效听课率' + listen + '%，听课参与度还偏低，老师会多提醒你，也请你上课更专注一些💪');
        else parts.push('课上有效听课率' + listen + '%，目前还未有效参与课堂，老师会在课前课后重点关注你，我们一起先把出勤和听课抓起来🤝');
      }
    }
    if (isOn('accuracy') && rawAcc != null) {
      if (quizAnswer === 0) {
        parts.push('这一阶段的直播答题暂时还没有参与记录，下次课上记得积极答题，老师也想看到你的真实水平📝');
      } else {
        var tAcc = matchAutoTemplate(autoLib, 'accuracy', rawAcc, name);
        if (tAcc) parts.push(tAcc);
        else if (rawAcc >= 85) parts.push('直播答题正确率' + rawAcc + '%，知识点掌握得比较扎实，继续保持👏');
        else if (rawAcc >= 60) parts.push('直播答题正确率' + rawAcc + '%，基础还在，再多注意审题和错题整理会更好👏');
        else parts.push('直播答题正确率' + rawAcc + '%，部分知识点还需要再巩固，课后可以多回顾笔记和回放📚');
      }
    }
    if (isOn('homework') && hw != null) {
      if (hwAssigned === 0) {
        parts.push('这一阶段还没有布置练习，老师会关注后续作业情况📋');
      } else {
        var tHw = matchAutoTemplate(autoLib, 'homework', hw, name);
        if (tHw) parts.push(tHw);
        else if (hw >= 90) parts.push('练习完成率' + hw + '%，作业完成得很认真，把练习落到实处了👍');
        else if (hw >= 60) parts.push('练习完成率' + hw + '%，大部分作业都完成了，记得尽量别拖欠👍');
        else if (hw >= 10) parts.push('练习完成率' + hw + '%，作业完成度偏低，课后及时完成练习才能更好地消化课堂内容💪');
        else parts.push('练习完成率' + hw + '%，目前练习几乎没有提交，作业是巩固知识的重要环节，请尽快补起来💪');
      }
    }
    return parts.join('');
  }

  /* ---------------- 绘制分享图 ---------------- */
  /**
   * @param {HTMLCanvasElement} cv
   * @param {object} s       学员对象
   * @param {string[]} courses 讲次名数组
   * @param {object} opts    { metrics:{key:bool}, showChips:bool, footer:string }
   */
  function drawShare(cv, s, courses, opts) {
    opts = opts || {};
    s = s || {};
    courses = courses || [];
    var lessons = s.lessons || {};
    var stats = s.stats || {};
    var showChips = opts.showChips !== false;
    var showKnowledge = opts.showKnowledge !== false;   // 是否展示「阶段知识点」
    var showComment = opts.showComment !== false;        // 是否展示「教师评语」
    var showChart = opts.showChart !== false;            // 是否展示「学习趋势柱状图」
    var metrics = opts.metrics || null;   // null = 用默认勾选

    var ctx = cv.getContext('2d');

    var chosen = {};
    SHARE_METRICS.forEach(function (m) {
      chosen[m.key] = metrics ? !!metrics[m.key] : !!m.def;
    });
    // 顶部综合指标卡片：只展示已勾选的指标，与柱状图 / 评语口径一致
    var chips = [
      { key: 'score', l: '综合得分', v: stats.score != null ? stats.score * 100 : null, c: '#60A5FA' },
      { key: 'listen', l: '有效听课率', v: stats.listen != null ? stats.listen * 100 : null, c: '#3B82F6' },
      { key: 'accuracy', l: '答题正确率', v: stats.accuracy != null ? Math.round(stats.accuracy * 100) : null, c: '#14B8A6' },
      { key: 'homework', l: '练习完成率', v: stats.homework != null ? stats.homework * 100 : null, c: '#2563EB' },
      { key: 'progress', l: '听课进度', v: stats.progress != null ? stats.progress * 100 : null, c: '#8B5CF6' }
    ].filter(function (c) { return chosen[c.key]; });

    // 阶段知识点：仅保留有内容（已按阶段汇总，course 字段已改为 name）
    var knowledge = (opts.knowledge || []).filter(function (k) {
      return k && k.points && k.points.length;
    });
    // 自动客观评价（系统根据学习数据生成）
    var autoComment = opts.autoComment != null ? opts.autoComment : buildTeacherComment(s, courses, null, chosen);
    // 老师自定义评语（评语库按综合分匹配 / 学员专属覆盖）
    var customComment = opts.customComment != null
      ? opts.customComment
      : resolveCustomComment(s, opts.commentLib || [], opts.override);

    var W = 1080, PAD = 52;
    var CARDX = PAD, CARDW = W - PAD * 2;
    var TX = PAD + 40;               // 卡片内文字起始 X
    var LW = CARDW - 80;             // 卡片内文字可用宽度
    ctx.font = '400 28px "PingFang SC",sans-serif';

    // 预计算自动评语行
    var autoLines = wrapText(ctx, autoComment || '', LW);
    // 预计算自定义评语行
    var customLines = (customComment && customComment.trim())
      ? wrapText(ctx, customComment.trim(), LW) : [];
    // 合并为「2 段式」：自动客观评价 + 老师自定义寄语，自然分段（中间不空行）
    var combinedLines = autoLines.slice();
    if (customLines.length) combinedLines = combinedLines.concat(customLines);
    var hasComment = combinedLines.length > 0;

    // 预计算阶段知识点块（按阶段汇总）：每个要点单独成行，逗号/顿号保留在同一行
    var knowBlocks = [];
    knowledge.forEach(function (k) {
      // 所见即所得：行首缩进原样保留，只去掉行尾空白
      var pts = (k.points || [])
        .map(function (p) { return String(p).replace(/[ \t\u3000]+$/, ''); })
        .filter(function (p) { return p.trim(); });
      if (!pts.length) return;
      var lines = [];
      pts.forEach(function (p) {
        // 完全按配置展示：不加项目符号，逐行原样绘制（超长自动折行，内容不变）
        wrapText(ctx, p, LW - 28).forEach(function (ln) { lines.push({ text: ln }); });
      });
      var subLines = [];
      if (k.lessons && k.lessons.length) {
        var lessonShort = k.lessons.map(function (ln) { return lessonShortName(ln); }).join('、');
        subLines = wrapText(ctx, '覆盖：' + lessonShort, LW - 28);
      }
      knowBlocks.push({ title: String(k.name || '阶段知识点'), subLines: subLines, lines: lines });
    });

    /* ---------- 竖向布局（游标法，避免模块互相遮挡） ---------- */
    var GAP = 28, y = 370;     // 370 = 学员信息卡底部
    var chipsY = null, chartY = null, chartH = 0, knowY = null, knowH = 0, cmtY = null, cmtH = 0;
    var CHART_TOP = 176, CHART_PLOT_H = 390, CHART_BOT = 56;

    if (showChips && chips.length) { y += GAP; chipsY = y; y += 128; }
    if (showChart) {
      y += GAP + 16; chartY = y;   // 指标卡与折线图卡片之间再多 16px 呼吸感
      chartH = CHART_TOP + CHART_PLOT_H + CHART_BOT;
      y += chartH;
    }
    if (showKnowledge && knowBlocks.length) {
      y += GAP; knowY = y;
      knowH = 56 + 16;
      knowBlocks.forEach(function (b) {
        knowH += 42;
        if (b.subLines.length) knowH += b.subLines.length * 30 + 8;
        knowH += b.lines.length * 34 + 14;
      });
      y += knowH;
    }
    if (showComment && hasComment) {
      y += GAP; cmtY = y;
      cmtH = 64 + combinedLines.length * 42 + 24;
      y += cmtH;
    }
    var fY = y + GAP;            // 页脚分隔线位置
    var FOOT_H = 80;
    var H = fY + FOOT_H;

    cv.width = W; cv.height = H;
    ctx.clearRect(0, 0, W, H);

    // 背景
    ctx.fillStyle = '#F1F5F9';
    rr(ctx, 0, 0, W, H, 0); ctx.fill();

    // 顶部渐变标题条
    var grad = ctx.createLinearGradient(52, 0, W - 52, 0);
    grad.addColorStop(0, '#2563EB'); grad.addColorStop(.5, '#60A5FA'); grad.addColorStop(1, '#3B82F6');
    ctx.fillStyle = grad;
    rr(ctx, 52, 52, W - 104, 118, 26); ctx.fill();
    ctx.font = '64px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('🎓', 88, 113);
    ctx.fillStyle = '#fff';
    ctx.font = '800 46px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('学习情况分享', 188, 100);

    // 主题角色「途小跃点赞」：立在标题条右侧，头顶略微探出条外，脚底贴标题条下沿
    if (yueLikeImg && yueLikeImg.complete && yueLikeImg.naturalWidth) {
      var yueH = 148, yueW = yueH * yueLikeImg.naturalWidth / yueLikeImg.naturalHeight;
      ctx.drawImage(yueLikeImg, W - PAD - yueW - 18, 52 + 118 - yueH, yueW, yueH);
    }

    // 学员信息卡
    var cardY = 200;
    ctx.fillStyle = '#fff';
    rr(ctx, 52, cardY, W - 104, 170, 24); ctx.fill();
    var ax = 52 + 92, ay = cardY + 85, ar = 58;
    ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2);
    ctx.fillStyle = colorOf(s.name); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '700 54px "PingFang SC",sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText((s.name || '?').slice(0, 1), ax, ay + 2);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#0F172A'; ctx.font = '800 52px "PingFang SC",sans-serif';
    ctx.fillText(s.name || '未命名', 52 + 188, cardY + 86);
    ctx.fillStyle = '#94A3B8'; ctx.font = '400 24px "PingFang SC",sans-serif';
    ctx.fillText('学员ID ' + shortId(s.id), 52 + 188, cardY + 130);

    // 顶部综合指标卡片
    if (showChips && chipsY != null && chips.length) {
      var n = chips.length, gap = 24, cw = (CARDW - gap * (n - 1)) / n, cy = chipsY, chh = 128;
      chips.forEach(function (c2, i) {
        var x = 52 + i * (cw + gap);
        ctx.fillStyle = '#fff'; rr(ctx, x, cy, cw, chh, 20); ctx.fill();
        ctx.fillStyle = c2.c; ctx.font = '800 44px "PingFang SC",sans-serif';
        ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
        ctx.fillText(c2.v == null ? '—' : Math.round(c2.v) + '%', x + 24, cy + 64);
        ctx.fillStyle = '#475569'; ctx.font = '500 24px "PingFang SC",sans-serif';
        ctx.fillText(c2.l, x + 24, cy + 100);
      });
    }

    // 柱状图卡片（白底卡片，标题+图例内置）
    if (showChart && chartY != null) {
      var plotT = chartY + CHART_TOP;
      var plotB = plotT + CHART_PLOT_H;
      var plotL = 110, plotR = W - 110;
      var xPad = 70;  // X 轴两端留白，避免柱贴边
      ctx.fillStyle = '#fff'; rr(ctx, CARDX, chartY, CARDW, chartH, 24); ctx.fill();
      ctx.fillStyle = '#0F172A'; ctx.font = '800 36px "PingFang SC",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillText('每一讲学习数据对比', TX, chartY + 56);
      var lx = TX, ly = chartY + 112;
      SHARE_METRICS.forEach(function (m) {
        if (!chosen[m.key]) return;
        ctx.fillStyle = m.color; rr(ctx, lx, ly, 18, 18, 5); ctx.fill();
        ctx.fillStyle = '#475569'; ctx.font = '500 24px "PingFang SC",sans-serif';
        ctx.textBaseline = 'middle'; ctx.fillText(m.label, lx + 26, ly + 10);
        lx += 26 + ctx.measureText(m.label).width + 28;
      });
      ctx.textBaseline = 'alphabetic';

      // 网格 + Y 轴刻度
      [0, 0.25, 0.5, 0.75, 1].forEach(function (t) {
        var gy = plotT + (plotB - plotT) * (1 - t);
        ctx.strokeStyle = '#E2E8F0'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(plotL, gy); ctx.lineTo(plotR, gy); ctx.stroke();
        ctx.fillStyle = '#94A3B8'; ctx.font = '500 22px "PingFang SC",sans-serif';
        ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillText(Math.round(t * 100) + '%', plotL - 22, gy);
      });

      var plotW = plotR - plotL;
      var px = function (i) {
        if (courses.length === 1) return plotL + plotW / 2;
        return plotL + xPad + (plotW - xPad * 2) * i / (courses.length - 1);
      };
      var py = function (v) { return plotT + (plotB - plotT) * (1 - v); };

      // X 轴标签（用课程名里的真实讲次号，支持只展示部分课节时仍显示第 N 讲）
      var step = courses.length > 14 ? 2 : 1;
      courses.forEach(function (cn, i) {
        if (i % step !== 0 && i !== courses.length - 1) return;
        ctx.fillStyle = '#94A3B8'; ctx.font = '500 22px "PingFang SC",sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.fillText(lessonNo(cn, i), px(i), plotB + 24);
      });
      ctx.strokeStyle = '#E2E8F0'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(plotL, plotB); ctx.lineTo(plotR, plotB); ctx.stroke();
      ctx.textBaseline = 'alphabetic';

      // 各指标柱状图（按讲次分组，每组每指标一根柱）
      var any = false;
      var mets = SHARE_METRICS.filter(function (m) { return chosen[m.key]; });
      var dx = (courses.length === 1) ? 0 : (plotW - xPad * 2) / (courses.length - 1);
      var slot = (courses.length === 1) ? Math.min(plotW, 220) : dx;
      var groupW = Math.min(slot * 0.74, mets.length > 1 ? 92 : 56);
      var gap = mets.length > 1 ? 6 : 0;
      var bw = (groupW - gap * (mets.length - 1)) / mets.length;
      courses.forEach(function (cn, i) {
        var cx = px(i);
        var gx = cx - groupW / 2;
        mets.forEach(function (m, j) {
          var v = lessonVal(m.key, lessons[cn] || {});
          if (v == null) return;
          any = true;
          var bx = gx + j * (bw + gap);
          var by = py(v);
          var h = plotB - by;
          if (h < 1) h = 1;
          var rad = Math.min(bw / 2, 8);
          ctx.fillStyle = m.color;
          rrTop(ctx, bx, by, bw, h, rad); ctx.fill();
          if (bw >= 24) {
            ctx.fillStyle = '#475569'; ctx.font = '600 20px "PingFang SC",sans-serif';
            ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
            ctx.fillText(Math.round(v * 100) + '%', bx + bw / 2, by - 6);
            ctx.textBaseline = 'alphabetic';
          }
        });
      });
      if (!any) {
        ctx.fillStyle = '#94A3B8'; ctx.font = '500 26px "PingFang SC",sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('暂无可展示的学习数据', (plotL + plotR) / 2, (plotT + plotB) / 2);
        ctx.textBaseline = 'alphabetic';
      }
    }

    // 阶段知识点卡（按阶段汇总）
    if (showKnowledge && knowY != null && knowBlocks.length) {
      var kY = knowY;
      ctx.fillStyle = '#fff'; rr(ctx, CARDX, kY, CARDW, knowH, 24); ctx.fill();
      ctx.fillStyle = '#3B82F6'; rr(ctx, CARDX, kY, 12, knowH, 6); ctx.fill();
      ctx.fillStyle = '#0F172A'; ctx.font = '800 32px "PingFang SC",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillText('📚 阶段知识点', TX, kY + 50);
      // 右上角不再显示「N 阶段 · M 个知识点」统计，完全按老师配置的内容展示
      var ky = kY + 92;
      knowBlocks.forEach(function (b) {
        ctx.fillStyle = '#3B82F6'; ctx.font = '700 26px "PingFang SC",sans-serif';
        ctx.fillText(b.title, TX, ky);
        ky += 38;
        if (b.subLines.length) {
          ctx.fillStyle = '#94A3B8'; ctx.font = '500 22px "PingFang SC",sans-serif';
          b.subLines.forEach(function (ln) { ctx.fillText(ln, TX + 28, ky); ky += 30; });
          ky += 4;
        }
        ctx.fillStyle = '#475569'; ctx.font = '400 26px "PingFang SC",sans-serif';
        b.lines.forEach(function (o) {
          ctx.fillText(o.text, TX + 28, ky);
          ky += 34;
        });
        ky += 14;
      });
    }

    // 教师评语卡（2 段式：系统自动客观评价 + 老师自定义寄语自然衔接，中间不空行）
    if (showComment && cmtY != null && hasComment) {
      var cY = cmtY;
      ctx.fillStyle = '#fff'; rr(ctx, CARDX, cY, CARDW, cmtH, 24); ctx.fill();
      ctx.fillStyle = '#FB923C'; rr(ctx, CARDX, cY, 12, cmtH, 6); ctx.fill();
      ctx.fillStyle = '#0F172A'; ctx.font = '800 32px "PingFang SC",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillText('📝 教师评语', TX, cY + 50);
      ctx.fillStyle = '#475569'; ctx.font = '400 28px "PingFang SC",sans-serif';
      combinedLines.forEach(function (ln, i) { ctx.fillText(ln, TX, cY + 92 + i * 42); });
    }

    // 页脚
    ctx.strokeStyle = '#E2E8F0'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(PAD, fY); ctx.lineTo(W - PAD, fY); ctx.stroke();
    ctx.fillStyle = '#94A3B8'; ctx.font = '500 24px "PingFang SC",sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(opts.footer || ('学员学习数据统计工作台 · 生成于 ' + new Date().toLocaleString('zh-CN')), W / 2, fY + 52);

    return cv;
  }

  global.SWBShare = {
    SHARE_METRICS: SHARE_METRICS,
    draw: drawShare,
  buildTeacherComment: buildTeacherComment,
  resolveCustomComment: resolveCustomComment,
  accFloorFor: accFloorFor,
  defaultAutoLib: defaultAutoLib,
  autoLibFor: autoLibFor,
  matchAutoTemplate: matchAutoTemplate,
  AUTO_LIB_DIMS: AUTO_LIB_DIMS,
    lessonScore: lessonScore,
    lessonVal: lessonVal,
    lessonNo: lessonNo,
    colorOf: colorOf,
    shortId: shortId,
    maskPhone: maskPhone,
    isUnassigned: isUnassigned,
    isHwDone: isHwDone
  };
})(window);
