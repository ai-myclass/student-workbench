/* ===========================================================
 * app.js —— 界面渲染与交互
 * 支持：学情表档案、自动匹配、习题课剔除、按讲次筛选
 * =========================================================== */
(function () {
  'use strict';

  var U = SWB.util;
  var LS_KEY = 'swb_student_workbench_v2';
  // 家长查询页一键同步相关配置（GitHub 仓库与文件）
  var GH_TOKEN_KEY = 'swb_gh_token';                 // 仅存本机浏览器
  var GH_API_BASE = 'https://api.github.com';
  var GH_REPO = 'ai-myclass/student-workbench';       // owner/repo
  var GH_FILE = 'data/students.json';                 // 家长查询数据源
  var GH_DB_FILE = 'data/teacher-db.json';            // 跨设备同步的云端备份（脱敏：仅含 phoneHash，剔除家庭隐私）
  var GH_VAULT_FILE = 'data/token-vault.json';        // 加密云保险箱：令牌经主口令加密后存放（公开但不可读）
  var VAULT_PASS_KEY = 'swb_vault_pass';              // 本机记住的主口令（仅本机，用于自动解锁）
  var GH_PAGES_URL = 'https://ai-myclass.github.io/student-workbench/query.html';
  var GH_TOKEN_URL = 'https://github.com/settings/tokens/new'; // classic PAT，需 repo 权限
  var ghTokenRaw = '';   // 真实令牌的内存镜像，避免界面遮罩后回存到错误值
  var PALETTE = ['#3B82F6', '#14B8A6', '#3B82F6', '#F59E0B', '#475569', '#F472B6', '#2DD4BF', '#3B82F6'];

  /** 分享图可勾选的指标（key 对应lesson对象字段，color 为折线颜色，def 为默认勾选） */
  var SHARE_METRICS = [
    { key: 'listen', label: '有效听课率', color: '#3B82F6', def: true },
    { key: 'accuracy', label: '答题正确率', color: '#14B8A6', def: true },
    { key: 'homework', label: '练习完成率', color: '#3B82F6', def: true },
    { key: 'progress', label: '听课进度', color: '#60A5FA', def: false },
    { key: 'score', label: '综合得分', color: '#FB923C', def: false }
  ];

  var loadRepaired = 0;            // 本次加载触发的自愈次数（>0 表示需落盘）
  var db = load();
  var view = 'dashboard';
  var keyword = '';
  var batchTokens = [];          // 批量查询：粘贴的学员 ID / 手机号（精确匹配）
  var batchPanelOpen = false;    // 批量查询面板是否展开
  var sortKey = 'score';         // 当前排序字段（name/grade/listen/accuracy/homework/score/minutes/attend/effective）
  var sortDir = 'desc';          // 'asc' | 'desc' | null（null 表示不按该列排）
  var filterGrade = '';
  var filterMatch = '';
  var fRanges = {                // 指标范围筛选（百分比 0~100；综合分同口径 0~100），null 表示不限
    listen: { min: null, max: null },
    accuracy: { min: null, max: null },
    homework: { min: null, max: null },
    score: { min: null, max: null }
  };
  var rangePanelOpen = false;    // 指标筛选面板是否展开
  var selectedIds = {};          // 批量选中：学员 id -> true
  var knowledgeStageDraft = [];  // 阶段知识点编辑草稿（stage 模型：{name,lessons[],points[]}）
  var lessonScope = '';          // '' = 全部正课；否则为某一讲的课程名
  var archiveKw = '';
  var archiveFilter = '';
  var archiveSort = 'name';
  var currentDrawer = null;      // 记录当前打开的学员，供改名 / 改学习数据回填
  var currentLesson = null;      // 记录正在编辑的讲次
  var shareState = null;         // 记录分享图上下文（学员 + 讲次列表）

  /** 家长可见范围默认配置：null 表示沿用全部讲次；两个展示开关默认开启，正确率下限默认关闭 */
  function defaultParentScope() {
    return { courses: null, showStageSummary: true, showStageKnowledge: true, floorAccuracy: false };
  }

  /** 评语库默认模板（按综合得分 0~100 区间）；{name} 会被替换为学员姓名 */
  function defaultCommentLib() {
    return [
      { min: 85, max: 100, text: '{name}这一阶段的综合表现非常亮眼，学习主动性强、基础也扎实。继续保持这份专注与热情，你一定会越来越优秀！' },
      { min: 70, max: 84, text: '{name}这一阶段的学习状态很稳，知识点掌握得不错。建议多总结易错点，把基础打得更牢，再往前冲一冲。' },
      { min: 50, max: 69, text: '{name}这一阶段还有不少进步空间，遇到卡壳的地方及时找老师，我们一起把薄弱点逐个补上来。' },
      { min: 0, max: 49, text: '{name}目前处在打基础的关键期，需要更多耐心。老师会重点关注你，陪你一步步建立学习信心，别着急。' }
    ];
  }

  /* ---------------- 存储 ---------------- */
  function load() {
    try {
      var raw = localStorage.getItem(LS_KEY) || localStorage.getItem('swb_student_workbench_v1');
      if (!raw) return SWB.refresh(SWB.emptyDB());
      var d = JSON.parse(raw);
      if (!d || !d.students) return SWB.refresh(SWB.emptyDB());
      d.courses = d.courses || [];
      d.activeCourses = d.activeCourses || [];
      d.sources = d.sources || [];
      d.roster = d.roster || { students: [], sources: [], updatedAt: null, fields: [] };
      // 阶段知识点：course -> points[]，默认空
      if (!d.knowledge) d.knowledge = [];
      // 评语库：按综合分区间的自定义寄语模板；首次使用播种默认模板
      if (!d.commentLib) d.commentLib = defaultCommentLib();
      // 系统自动客观评价库：按维度（总体基调/听课/答题/作业）分组的区间模板
      if (!d.autoLib) d.autoLib = SWBShare.defaultAutoLib();
      // 家长可见范围：老师选择家长查询端可展示的讲次与阶段数据；缺省为全部可见
      if (!d.parentScope) d.parentScope = defaultParentScope();
      else {
        if (d.parentScope.courses === undefined) d.parentScope.courses = null;
        if (d.parentScope.showStageSummary === undefined) d.parentScope.showStageSummary = true;
        if (d.parentScope.showStageKnowledge === undefined) d.parentScope.showStageKnowledge = true;
        if (d.parentScope.floorAccuracy === undefined) d.parentScope.floorAccuracy = false;
      }
      // 先用内置学情表快照补全 db.roster（必须在 refresh 之前，
      // 否则 applyRoster 的档案匹配会用到过期的本机缓存学情表，导致手机号补不上）
      var rosterFixed = syncRosterFromBuiltin(d);
      var nd = SWB.refresh(d);
      if (!nd.schedule) nd.schedule = [];
      if (!nd.dated) nd.dated = [];
      if (!nd.todos) nd.todos = {};
      // 自愈：用内置学情表完整号覆盖旧缓存残留的脱敏/缺失手机号
      var phoneFixed = repairStudentPhones(nd);
      var accFixed = repairLessonAccuracy(nd);
      // 标记：本次加载做了自愈 → 启动段需要落盘，否则下次刷新又回到缺号/旧口径
      loadRepaired = rosterFixed + phoneFixed + accFixed;
      return nd;
    } catch (e) { return SWB.refresh(SWB.emptyDB()); }
  }
  function save() {
    try {
      var a = db.archive; db.archive = [];
      localStorage.setItem(LS_KEY, JSON.stringify(db));
      db.archive = a;
    } catch (e) { toast('本地存储空间不足，数据未能保存'); }
  }
  /** 重新计算（保持当前统计口径） */
  function recompute() {
    SWB.refresh(db, lessonScope ? [lessonScope] : null);
  }

  /* ---------------- 小工具 ---------------- */
  function $(s) { return document.querySelector(s); }
  function $$(s) { return Array.prototype.slice.call(document.querySelectorAll(s)); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function pct(v, digits) {
    if (v === null || v === undefined) return '—';
    return (v * 100).toFixed(digits === undefined ? 0 : digits) + '%';
  }
  function colorOf(name) {
    var h = 0, s = String(name || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return PALETTE[h % PALETTE.length];
  }
  /** 综合分 / 进度条配色：越低越红，越高越绿（青） */
  function scoreColor(v) {
    if (v >= 0.85) return '#14B8A6';   // 优 · 青绿
    if (v >= 0.70) return '#3B82F6';   // 良 · 蓝
    if (v >= 0.50) return '#EFA83D';   // 中 · 黄
    if (v >= 0.30) return '#F2994A';   // 偏弱 · 橙
    return '#E5484D';                  // 差 · 红
  }
  function shortName(name) {
    var s = String(name || '');
    var m = /^(第\d+讲|习题课|第\d+次)/.exec(s);
    return m ? m[1] : s.slice(0, 6);
  }
  function lessonTitle(name) {
    var s = String(name || '');
    return s.replace(/^(第\d+讲|习题课)\s*/, '').slice(0, 22);
  }
  var timer = null;
  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(function () { t.hidden = true; }, 2600);
  }
  function hasRoster() { return !!(db.roster && db.roster.students && db.roster.students.length); }
  function rosterByKey(key) {
    var list = (db.roster && db.roster.students) || [];
    for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
    return null;
  }
  function val(v) { return (v && v !== '-') ? v : ''; }
  /** 学员 ID 过长时中间省略，节省档案展示空间 */
  function shortId(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '—';
    if (s.length <= 12) return s;
    return s.slice(0, 8) + '…' + s.slice(-4);
  }
  /** 手机号脱敏显示（保留前 3 后 4），完整号仍可用于搜索匹配 */
  function maskPhone(v) {
    var d = String(v == null ? '' : v).replace(/\D/g, '');
    if (!d) return '—';
    if (d.length === 11) return d.slice(0, 3) + '****' + d.slice(7);
    if (d.length > 4) return d.slice(0, 3) + '****' + d.slice(-4);
    return d;
  }
  /** 复制按钮：点击复制 data-copy 中的完整值（ID/手机号不截断） */
  function copyBtn(value) {
    if (!value) return '';
    return '<button class="copy-btn" type="button" data-copy="' + esc(value) + '" title="复制" aria-label="复制">' +
      '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg></button>';
  }
  /** 学情表「信息登记」状态 */
  function regTag(s) {
    var t = val(s);
    if (!t) return '<span class="tag tag-warn">未登记</span>';
    return t.indexOf('已') === 0
      ? '<span class="tag tag-yes">' + esc(t) + '</span>'
      : '<span class="tag tag-blue">' + esc(t) + '</span>';
  }

  /* =========================================================
   * 渲染总入口
   * ======================================================= */
  function renderAll() {
    renderHeader();
    renderScopeBar();
    renderDashboard();
    renderStudents();
    renderArchive();
    renderAlerts();
    renderData();
    renderTasks();
    renderScopeStat();
  }

  function renderHeader() {
    var has = db.students.length > 0;
    var bits = [];
    if (has) bits.push(db.students.length + ' 名学员');
    if ((db.statCourses || []).length) bits.push(db.statCourses.length + ' 讲正课');
    if (hasRoster()) bits.push(db.roster.students.length + ' 份档案');
    $('#classChip').hidden = !bits.length;
    $('#classChipText').textContent = bits.join(' · ');
    $('#brandSub').textContent = has
      ? '最近更新：' + new Date(db.updatedAt).toLocaleString('zh-CN')
      : '导入班级表格，自动汇总每一讲的学习表现';
  }

  /* =========================================================
   * 讲次筛选
   * ======================================================= */
  function renderScopeBar() {
    var courses = db.statCourses || [];
    var bar = $('#scopeBar');
    if (!db.students.length) { bar.hidden = true; return; }
    bar.hidden = false;

    var sel = $('#filterLesson');
    if (!courses.length) {
      sel.hidden = true;
      $('#scopeHint').innerHTML = '当前没有可统计的正课（' + (db.excludedCourses || []).length +
        ' 讲被剔除规则挡住）' + drillToggleBtn();
      return;
    }
    sel.hidden = false;

    if (lessonScope && courses.indexOf(lessonScope) === -1) lessonScope = '';

    var sel = $('#filterLesson');
    sel.innerHTML = '<option value="">全部讲次（' + courses.length + ' 讲累计）</option>' +
      courses.map(function (cn) {
        return '<option value="' + esc(cn) + '"' + (cn === lessonScope ? ' selected' : '') + '>' +
          esc(shortName(cn)) + ' · ' + esc(lessonTitle(cn)) + '</option>';
      }).join('');
    sel.value = lessonScope;

    var excluded = db.excludedCourses || [];
    var hint = '已剔除 ' + excluded.length + ' 门习题课/小灶课（不计入统计）';
    if (lessonScope) {
      var i = courses.indexOf(lessonScope) + 1;
      hint = '正在单独查看第 ' + i + ' / ' + courses.length + ' 讲 · ' + hint;
    }
    $('#scopeHint').textContent = hint;
  }

  function drillToggleBtn() {
    return ' <button class="btn btn-ghost btn-sm" data-show-drill="1" style="margin-left:6px">临时显示习题课/小灶课数据</button>';
  }

  function setScope(cn) {
    lessonScope = cn || '';
    recompute();
    renderAll();
  }

  /* =========================================================
   * 数据看板
   * ======================================================= */
  function renderDashboard() {
    if (!db.students.length) {
      $('#statRow').innerHTML = '';
      $('#trendChart').innerHTML = emptyBlock('还没有数据', '导入学习数据表，或先看看示例数据长什么样', true);
      $('#rankTop').innerHTML = '';
      $('#rankLow').innerHTML = '';
      $('#gradeDist').innerHTML = '<div class="empty-tip">暂无数据</div>';
      $('#attendDist').innerHTML = '<div class="empty-tip">暂无数据</div>';
      $('#trendTitle').textContent = '每一讲的学习趋势';
      $('#attendTitle').textContent = '最近一讲到课情况';
      return;
    }
    if (!(db.statCourses || []).length) {
      $('#statRow').innerHTML = '';
      $('#trendTitle').textContent = '每一讲的学习趋势';
      $('#attendTitle').textContent = '到课情况';
      $('#trendChart').innerHTML = noStatBlock();
      $('#rankTop').innerHTML = '';
      $('#rankLow').innerHTML = '';
      renderGradeDist();
      $('#attendDist').innerHTML = '<div class="empty-tip">暂无可统计的正课</div>';
      return;
    }

    if (lessonScope) renderLessonCards(lessonScope);
    else renderAllCards();

    drawTrend(SWB.courseTrend(db));
    renderRank();
    renderGradeDist();
    renderAttendDist(lessonScope || lastStatCourse());
  }

  function lastStatCourse() {
    var c = db.statCourses || [];
    return c.length ? c[c.length - 1] : null;
  }

  function avg(key) {
    var sum = 0, cnt = 0;
    db.students.forEach(function (s) {
      var v = s.stats[key];
      if (v !== null && v !== undefined) { sum += v; cnt++; }
    });
    return cnt ? sum / cnt : null;
  }

  function renderAllCards() {
    var n = db.students.length;
    var aListen = avg('listen'), aAcc = avg('accuracy'), aHw = avg('homework');
    var aScore = db.students.reduce(function (a, s) { return a + s.stats.score; }, 0) / n;
    var cards = [
      { cls: 's-blue', lbl: '在读学员', num: n, unit: '人', bar: 100, icon: 'people' },
      { cls: 's-green', lbl: '平均有效听课率', num: pct(aListen, 1), bar: (aListen || 0) * 100, icon: 'eye' },
      { cls: 's-orange', lbl: '平均答题正确率', num: pct(aAcc, 1), bar: (aAcc || 0) * 100, icon: 'check' },
      { cls: 's-purple', lbl: '练习完成率', num: pct(aHw, 1), bar: (aHw || 0) * 100, icon: 'book' },
      { cls: 's-yellow', lbl: '班级综合得分', num: pct(aScore, 1), bar: aScore * 100, icon: 'star' }
    ];
    $('#statRow').innerHTML = statCards(cards);
    $('#trendTitle').textContent = '每一讲的学习趋势';
    $('#attendTitle').textContent = '最近一讲到课情况';
  }

  function renderLessonCards(cn) {
    var bd = SWB.courseBreakdown(db, cn);
    var n = db.students.length || 1;
    var cards = [
      { cls: 's-blue', lbl: '应到学员', num: n, unit: '人', bar: 100, icon: 'people' },
      { cls: 's-green', lbl: '有效听课', num: bd.effective, unit: '人', bar: bd.effective / n * 100, icon: 'eye' },
      { cls: 's-orange', lbl: '答题正确率', num: bd.quizAnswer ? pct(bd.quizRight / bd.quizAnswer, 1) : '—', bar: bd.quizAnswer ? bd.quizRight / bd.quizAnswer * 100 : 0, icon: 'check' },
      { cls: 's-purple', lbl: '练习完成', num: bd.hwAssigned ? bd.hwDone + '/' + bd.hwAssigned : '—', bar: bd.hwAssigned ? bd.hwDone / bd.hwAssigned * 100 : 0, icon: 'book' },
      { cls: 's-yellow', lbl: '人均听课时长', num: Math.round(bd.avgMinutes), unit: '分钟', bar: Math.min(100, bd.avgMinutes / 90 * 100), icon: 'star' }
    ];
    $('#statRow').innerHTML = statCards(cards);
    $('#trendTitle').textContent = '全部讲次趋势（高亮：' + shortName(cn) + '）';
    $('#attendTitle').textContent = shortName(cn) + ' 到课情况';
  }

  function statCards(cards) {
    return cards.map(function (c) {
      return '<div class="stat ' + c.cls + '">' +
        '<div class="ico">' + icon(c.icon) + '</div>' +
        '<div class="num">' + esc(c.num) + (c.unit ? '<small>' + c.unit + '</small>' : '') + '</div>' +
        '<div class="lbl">' + esc(c.lbl) + '</div>' +
        '<div class="bar"><i style="width:' + Math.max(2, Math.min(100, c.bar)) + '%"></i></div>' +
        '</div>';
    }).join('');
  }

  function icon(name) {
    var s = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
    var p = {
      people: '<circle cx="9" cy="8" r="3"/><path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5"/><path d="M16 6.2a3 3 0 0 1 0 5.6M17.5 14.4c2 .7 3.5 2.5 3.5 4.6"/>',
      eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.6"/>',
      check: '<path d="M4 12.5 9 17.5 20 6.5"/>',
      book: '<path d="M4 5.5A2 2 0 0 1 6 4h13v14H6a2 2 0 0 0-2 2z"/><path d="M4 18.5A2 2 0 0 1 6 17h13"/>',
      star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>'
    };
    return s + (p[name] || p.star) + '</svg>';
  }

  function emptyBlock(title, sub, withDemo) {
    return '<div class="empty-state-block">' +
      '<img class="empty-state-img" src="assets/img/deco-empty.png" alt="" />' +
      '<div class="empty-state-title">' + esc(title) + '</div>' +
      '<div class="empty-state-sub">' + esc(sub) + '</div>' +
      (withDemo ? '<div class="empty-state-actions">' +
        '<button class="btn btn-primary" data-demo="1">载入示例数据</button>' +
        '<button class="btn btn-ghost" data-goto-import="1">去导入表格</button></div>' : '') +
      '</div>';
  }

  function noStatBlock() {
    var ex = db.excludedCourses || [];
    var activeEx = (db.activeCourses || []).filter(function (c) { return ex.indexOf(c) !== -1; });
    var kws = (SWB.settings(db).excludeKeywords || []).join('、') || '（空）';
    return '<div class="empty-state-block">' +
      '<img class="empty-state-img" src="assets/img/deco-empty.png" alt="" />' +
      '<div class="empty-state-title">当前没有可统计的正课</div>' +
      '<div class="empty-state-sub">' +
      (activeEx.length
        ? '已开课的 ' + activeEx.length + ' 讲全部命中了剔除规则（' + esc(kws) + '），所以不计入统计。'
        : '导入的表格里还没有已开课的讲次。') +
      '</div>' +
      (activeEx.length
        ? '<div class="empty-state-actions"><button class="btn btn-primary" data-show-drill="1">临时把习题课/小灶课纳入统计</button></div>'
        : '') +
      '</div>';
  }

  /* ---------- 趋势折线图（工作台数据看板，单讲时高亮，三指标区分色） ---------- */
  function drawTrend(trend) {
    var box = $('#trendChart');
    if (!trend.length) { box.innerHTML = emptyBlock('还没有已开课的正课', '导入表格后会自动统计每一讲'); return; }

    var keys = [
      { key: 'listen', color: '#2563EB', label: '有效听课率' },
      { key: 'accuracy', color: '#14B8A6', label: '答题正确率' },
      { key: 'homework', color: '#FB923C', label: '练习完成率' }
    ];

    var n = trend.length;
    var W = Math.max(760, 90 + n * 64), H = 290;
    var padL = 46, padR = 20, padT = 18, padB = 56;
    var iw = W - padL - padR, ih = H - padT - padB;
    var x = function (i) { return n === 1 ? padL + iw / 2 : padL + iw * i / (n - 1); };
    var y = function (v) { return padT + ih * (1 - v); };

    var hi = lessonScope ? trend.findIndex(function (t) { return t.name === lessonScope; }) : -1;
    var g = '';

    // 高亮列
    if (hi >= 0) {
      g += '<rect x="' + (x(hi) - 26).toFixed(1) + '" y="' + padT + '" width="52" height="' + ih +
        '" rx="14" fill="#FDF3D8"/>';
    }

    [0, 0.25, 0.5, 0.75, 1].forEach(function (t) {
      g += '<line x1="' + padL + '" y1="' + y(t).toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y(t).toFixed(1) +
        '" stroke="#E2E8F0" stroke-width="1.5"/>';
      g += '<text x="' + (padL - 10) + '" y="' + (y(t) + 4).toFixed(1) + '" font-size="11" fill="#94A3B8" text-anchor="end">' + (t * 100) + '%</text>';
    });

    function series(key, color) {
      var dots = '', d = '', started = false;
      trend.forEach(function (t, i) {
        var v = t[key];
        if (v === null || v === undefined) { started = false; return; }
        var px = x(i).toFixed(1), py = y(v).toFixed(1);
        d += (started ? ' L' : (started = true, 'M')) + px + ' ' + py;
        var isHi = (i === hi);
        dots += '<circle cx="' + px + '" cy="' + py + '" r="' + (isHi ? 6.5 : 4.5) + '" fill="' +
          (isHi ? color : '#fff') + '" stroke="' + color + '" stroke-width="' + (isHi ? 3 : 2.6) + '">' +
          '<title>' + esc(t.name) + ' · ' + labelOf(key) + '\n' + pct(v, 1) + '</title></circle>';
      });
      return { path: d, dots: dots, color: color };
    }
    var seriesList = keys.map(function (k) { return series(k.key, k.color); });

    var labels = trend.map(function (t, i) {
      if (n > 16 && i % 2 === 1 && i !== hi) return '';
      var c1 = i === hi ? '#2563EB' : '#475569';
      return '<text x="' + x(i).toFixed(1) + '" y="' + (H - padB + 22) + '" font-size="11" fill="' + c1 +
        '" font-weight="' + (i === hi ? 800 : 400) + '" text-anchor="middle">' + esc(shortName(t.name)) + '</text>' +
        '<text x="' + x(i).toFixed(1) + '" y="' + (H - padB + 38) + '" font-size="10" fill="#94A3B8" text-anchor="middle">' +
        esc(t.name.replace(/^第\d+讲\s*/, '').slice(0, 8)) + '</text>';
    }).join('');

    var legend = keys.map(function (k) {
      return '<span style="display:inline-flex;align-items:center;margin-right:16px;font-size:12px;color:#475569">' +
        '<i style="width:11px;height:11px;border-radius:3px;background:' + k.color + ';display:inline-block;margin-right:6px"></i>' +
        k.label + '</span>';
    }).join('');

    box.innerHTML = '<div style="text-align:right;padding:2px 6px 6px">' + legend + '</div>' +
      '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="max-width:none">' +
      g + seriesList.map(function (s) { return '<path d="' + s.path + '" fill="none" stroke="' + s.color + '" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'; }).join('') +
      seriesList.map(function (s) { return s.dots; }).join('') +
      labels + '</svg>';
  }
  function labelOf(key) {
    return key === 'listen' ? '有效听课率' : key === 'accuracy' ? '答题正确率' : key === 'homework' ? '练习完成率' : key;
  }

  /* ---------- 排行榜 ---------- */
  function renderRank() {
    var pool = rankPool();
    var list = pool.slice().sort(function (a, b) { return b.stats.score - a.stats.score; });
    var top = list.slice(0, 5);
    var low = list.slice(-5).reverse().filter(function (s) { return top.indexOf(s) === -1; });

    var scopeTxt = lessonScope ? shortName(lessonScope) + '单讲' : '综合';
    $('#rankTopTitle').textContent = lessonScope ? '本讲小明星' : '学习小明星';
    $('#rankLowTitle').textContent = lessonScope ? '本讲要多关注' : '需要多关注';

    $('#rankTop').innerHTML = top.length ? top.map(function (s, i) { return rankRow(s, i + 1); }).join('')
      : '<div class="empty-tip">暂无数据</div>';
    $('#rankLow').innerHTML = low.length ? low.map(function (s, i) { return rankRow(s, i + 1); }).join('')
      : '<div class="empty-tip">班级规模较小，暂无榜单</div>';
    void scopeTxt;
  }
  function rankPool() {
    if (!db.settings.onlyRoster || !hasRoster()) return db.students;
    return db.students.filter(function (s) { return s.rosterMatched; });
  }
  function rankRow(s, no) {
    var st = s.stats;
    var meta = lessonScope
      ? esc(val(s.grade) || '未填年级') + ' · 听课 ' + Math.round(st.minutes) + ' 分钟 · 答题 ' + st.quizRight + '/' + st.quizAnswer
      : esc(val(s.grade) || '未填年级') + ' · 听课 ' + pct(st.listen) + ' · 练习 ' + pct(st.homework);
    return '<li class="rank-item" data-id="' + esc(s.id) + '">' +
      '<span class="rank-no">' + no + '</span>' +
      '<span class="avatar" style="background:' + colorOf(s.name) + '">' + esc(s.name.slice(0, 1)) + '</span>' +
      '<span class="rank-main"><span class="rank-name">' + esc(s.name) + '</span>' +
      '<span class="rank-meta">' + meta + '</span></span>' +
      '<span class="rank-score" style="color:' + scoreColor(st.score) + '">' + (st.score * 100).toFixed(0) + '<small> 分</small></span>' +
      '</li>';
  }

  /* ---------- 年级分布 ---------- */
  function renderGradeDist() {
    var map = {}, order = ['一年级', '二年级', '三年级', '四年级', '五年级', '六年级', '初一', '初二', '初三'];
    db.students.forEach(function (s) {
      var g = val(s.grade) || '未填写';
      map[g] = (map[g] || 0) + 1;
    });
    var keys = Object.keys(map).sort(function (a, b) {
      var ia = order.indexOf(a), ib = order.indexOf(b);
      if (ia === -1 && ib === -1) return map[b] - map[a];
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
    var max = Math.max.apply(null, keys.map(function (k) { return map[k]; })) || 1;
    var colors = ['#3B82F6', '#14B8A6', '#FB923C', '#60A5FA', '#3B82F6', '#F472B6', '#14B8A6'];
    $('#gradeDist').innerHTML = keys.map(function (k, i) {
      return '<div class="dist-row"><span class="dist-label">' + esc(k) + '</span>' +
        '<span class="dist-track"><i style="width:' + (map[k] / max * 100) + '%;background:' + colors[i % colors.length] + '"></i></span>' +
        '<span class="dist-val">' + map[k] + ' 人</span></div>';
    }).join('');
  }

  /* ---------- 到课情况分布 ---------- */
  function renderAttendDist(cn) {
    if (!cn) { $('#attendDist').innerHTML = '<div class="empty-tip">暂无已开课正课</div>'; return; }
    var bd = SWB.courseBreakdown(db, cn);
    var n = db.students.length || 1;
    var rows = [
      { k: '有效听课', v: bd.effective, c: '#14B8A6' },
      { k: '到课未达标', v: bd.attendedOnly, c: '#FB923C' },
      { k: '未到课', v: bd.absent, c: '#CBD5E1' },
      { k: '练习已交', v: bd.hwDone, c: '#3B82F6' }
    ];
    var max = Math.max.apply(null, rows.map(function (r) { return r.v; })) || 1;
    $('#attendDist').innerHTML =
      '<div style="font-size:12.5px;color:#475569;font-weight:700;margin-bottom:6px">' + esc(cn) + '</div>' +
      rows.map(function (r) {
        return '<div class="dist-row"><span class="dist-label">' + r.k + '</span>' +
          '<span class="dist-track"><i style="width:' + (r.v / max * 100) + '%;background:' + r.c + '"></i></span>' +
          '<span class="dist-val">' + r.v + '/' + n + '</span></div>';
      }).join('') +
      '<div style="margin-top:6px;font-size:12px;color:#94A3B8">人均听课 ' + Math.round(bd.avgMinutes) +
      ' 分钟 · 平均进度 ' + Math.round(bd.progress) + '% · 答题 ' + bd.quizRight + '/' + bd.quizAnswer + '</div>';
  }

  /* =========================================================
   * 学员名单
   * ======================================================= */
  function nullVal(v) { return v === null || v === undefined ? -1 : v; }

  function matchKeyword(kw, name, id, phone, nick) {
    if (!kw) return true;
    var k = kw.toLowerCase();
    var digits = kw.replace(/\D/g, '');
    if (String(name || '').toLowerCase().indexOf(k) !== -1) return true;
    if (String(nick || '').toLowerCase().indexOf(k) !== -1) return true;
    if (String(id || '').toLowerCase().indexOf(k) !== -1) return true;
    if (digits && String(phone || '').replace(/\D/g, '').indexOf(digits) !== -1) return true;
    if (String(phone || '').toLowerCase().indexOf(k) !== -1) return true;
    return false;
  }

  /* ---------- 批量查询：ID / 手机号精确匹配 ---------- */
  /** 空格 / 换行 / 常见标点均可作为分隔符；留空项自动忽略 */
  function parseBatchTokens(raw) {
    return String(raw == null ? '' : raw)
      .split(/[\s,，;；、]+/)
      .map(function (t) { return t.trim(); })
      .filter(function (t) { return !!t; });
  }
  function batchKey(v) {
    return String(v == null ? '' : v).toLowerCase().replace(/[\s\-()（）]/g, '');
  }
  function batchDigits(v) {
    return String(v == null ? '' : v).replace(/\D/g, '');
  }
  function batchDigitVariants(v) {
    var d = batchDigits(v);
    var out = d ? [d] : [];
    if (d.length === 13 && d.indexOf('86') === 0) out.push(d.slice(2));
    return out;
  }
  function batchTokenMatch(token, s) {
    var k = batchKey(token);
    if (!k) return false;
    if (batchKey(s.id) === k || batchKey(s.phone) === k) return true;
    var variants = batchDigitVariants(k);
    for (var i = 0; i < variants.length; i++) {
      var d = variants[i];
      if (d.length >= 6 && (batchDigits(s.id) === d || batchDigits(s.phone) === d)) return true;
    }
    return false;
  }
  function matchBatch(s) {
    if (!batchTokens.length) return true;
    for (var i = 0; i < batchTokens.length; i++) {
      if (batchTokenMatch(batchTokens[i], s)) return true;
    }
    return false;
  }
  function updateBatchStatus(list) {
    var el = $('#batchQueryStatus');
    if (!el) return;
    if (!batchTokens.length) {
      el.className = 'bq-status';
      el.textContent = 'ID、手机号之间用空格分隔；也支持从表格批量复制后直接粘贴。';
      el.title = '';
      return;
    }
    var hit = {};
    list.forEach(function (s) {
      batchTokens.forEach(function (t, i) { if (batchTokenMatch(t, s)) hit[i] = 1; });
    });
    var hitCount = Object.keys(hit).length;
    var miss = batchTokens.filter(function (_, i) { return !hit[i]; });
    el.className = 'bq-status ' + (hitCount ? 'on' : 'warn');
    el.textContent = '已输入 ' + batchTokens.length + ' 项，命中 ' + list.length + ' 名学员' +
      (miss.length ? '；未找到 ' + miss.length + ' 项' : '');
    el.title = miss.length ? '未找到：' + miss.join(' ') : '全部匹配成功';
  }

  /** 年级排序权重（一年级<二年级<…<初一<…），未知置末 */
  function gradeRank(g) {
    var order = ['未填写', '一年级', '二年级', '三年级', '四年级', '五年级', '六年级', '预初', '初一', '初二', '初三', '高一', '高二', '高三'];
    var i = order.indexOf(g);
    return i < 0 ? 999 : i;
  }
  /** 取某学员在「当前统计范围」下某指标的取值（0..1 或 null）；用于排序与范围筛选 */
  function metricVal(s, key) {
    var st = s.stats || {};
    if (lessonScope) {
      var l = s.lessons[lessonScope] || {};
      if (key === 'listen' || key === 'effective') return l.effective ? 1 : 0;
      if (key === 'attend') return l.attended ? 1 : 0;
      if (key === 'accuracy') return (l.quizAnswer || 0) > 0 ? (l.accuracy || 0) / 100 : null;
      if (key === 'homework') return U.isUnassigned(l.hwStatus) ? null : (U.isHwDone(l.hwStatus) ? 1 : 0);
      if (key === 'minutes') return (l.durationMin || 0);
      if (key === 'score') return st.score;
    }
    if (key === 'listen' || key === 'effective') return st.listen;
    if (key === 'attend') return st.attend;
    if (key === 'accuracy') return st.accuracy;
    if (key === 'homework') return st.homework;
    if (key === 'minutes') return st.minutes;
    if (key === 'score') return st.score;
    return 0;
  }
  /** 排序用取值：字符串列走年级权重/姓名，数值列走 metricVal（null 沉底） */
  function sortVal(s, key) {
    if (key === 'name') return String(s.name || '');
    if (key === 'grade') return gradeRank(String(val(s.grade) || '未填写'));
    return metricVal(s, key);
  }
  /** 比较器：dir=asc 升序 / desc 降序；字符串走中文排序，null 永远沉底 */
  function cmpBy(key, dir) {
    var mul = dir === 'asc' ? 1 : -1;
    return function (a, b) {
      var va = sortVal(a, key), vb = sortVal(b, key);
      var sa = typeof va === 'string', sb = typeof vb === 'string';
      if (sa || sb) return mul * String(va).localeCompare(String(vb), 'zh-CN');
      if (va == null && vb == null) return 0;
      if (va == null) return 1;       // null 沉底（asc/desc 一致）
      if (vb == null) return -1;
      return mul * (va - vb);
    };
  }
  /** 指标范围筛选：把 0..1 转成百分比比较；某指标无数据(null)时，仅当未设上下界才通过 */
  function metricPct(s, key) {
    var v = metricVal(s, key);
    return v == null ? null : v * 100;
  }
  function passRange(s, key) {
    var r = fRanges[key];
    if (!r || (r.min == null && r.max == null)) return true;
    var pct = metricPct(s, key);
    if (pct == null) return false;     // 该指标无学习数据 → 不满足数值范围
    if (r.min != null && pct < r.min) return false;
    if (r.max != null && pct > r.max) return false;
    return true;
  }

  /** 学员表列定义：sort 字段对应 sortKey；null 表示该列不可排序 */
  var STU_COLS = {
    all: [
      { label: '学员', sort: 'name' },
      { label: '学员 ID', sort: null },
      { label: '手机号', sort: null },
      { label: '性别', sort: null },
      { label: '年级', sort: 'grade' },
      { label: '匹配', sort: null },
      { label: '有效听课率', sort: 'listen' },
      { label: '答题正确率', sort: 'accuracy' },
      { label: '练习完成率', sort: 'homework' },
      { label: '综合', sort: 'score' }
    ],
    lesson: [
      { label: '学员', sort: 'name' },
      { label: '学员 ID', sort: null },
      { label: '手机号', sort: null },
      { label: '年级', sort: 'grade' },
      { label: '匹配', sort: null },
      { label: '到课', sort: 'attend' },
      { label: '有效', sort: 'effective' },
      { label: '答题', sort: null },
      { label: '正确率', sort: 'accuracy' },
      { label: '练习', sort: 'homework' },
      { label: '听课时长', sort: 'minutes' },
      { label: '综合', sort: 'score' }
    ]
  };

  function updateRangeTip() {
    var tip = $('#rangeTip'); if (!tip) return;
    var n = 0;
    ['listen', 'accuracy', 'homework', 'score'].forEach(function (k) {
      var r = fRanges[k];
      if (r && (r.min != null || r.max != null)) n++;
    });
    tip.textContent = n ? ('已启用 ' + n + ' 项指标范围筛选') : '';
    tip.classList.toggle('on', n > 0);
  }
  function readRangeInput(idMin, idMax) {
    var mn = document.getElementById(idMin).value;
    var mx = document.getElementById(idMax).value;
    return {
      min: mn === '' ? null : Math.max(0, Math.min(100, +mn || 0)),
      max: mx === '' ? null : Math.max(0, Math.min(100, +mx || 0))
    };
  }
  function readRangesFromUI() {
    fRanges.listen = readRangeInput('rngListenMin', 'rngListenMax');
    fRanges.accuracy = readRangeInput('rngAccuracyMin', 'rngAccuracyMax');
    fRanges.homework = readRangeInput('rngHomeworkMin', 'rngHomeworkMax');
    fRanges.score = readRangeInput('rngScoreMin', 'rngScoreMax');
  }
  function clearRanges() {
    var keys = ['listen', 'accuracy', 'homework', 'score'];
    keys.forEach(function (k) { fRanges[k] = { min: null, max: null }; });
    ['rngListenMin', 'rngListenMax', 'rngAccuracyMin', 'rngAccuracyMax', 'rngHomeworkMin', 'rngHomeworkMax', 'rngScoreMin', 'rngScoreMax'].forEach(function (id) {
      var el = document.getElementById(id); if (el) el.value = '';
    });
  }

  function filtered() {
    var list = db.students.filter(function (s) {
      if (filterGrade && (val(s.grade) || '未填写') !== filterGrade) return false;
      if (filterMatch === 'yes' && !s.rosterMatched) return false;
      if (filterMatch === 'no' && s.rosterMatched) return false;
      // 指标范围筛选仅在「综合（全部正课）」口径下启用；单讲口径列含义不同，故跳过
      if (!lessonScope) {
        if (!passRange(s, 'listen')) return false;
        if (!passRange(s, 'accuracy')) return false;
        if (!passRange(s, 'homework')) return false;
        if (!passRange(s, 'score')) return false;
      }
      if (batchTokens.length) return matchBatch(s);
      return matchKeyword(keyword.trim(), s.name, s.id, s.phone, s.nickname);
    });
    if (sortDir) list.sort(cmpBy(sortKey, sortDir));
    return list;
  }

  function renderStudents() {
    // 年级选项
    var grades = {};
    db.students.forEach(function (s) { grades[val(s.grade) || '未填写'] = 1; });
    var sel = $('#filterGrade');
    sel.innerHTML = '<option value="">全部年级</option>' + Object.keys(grades).map(function (g) {
      return '<option value="' + esc(g) + '"' + (g === filterGrade ? ' selected' : '') + '>' + esc(g) + '</option>';
    }).join('');

    // 匹配筛选（有学情表才显示）
    var fm = $('#filterMatch');
    fm.hidden = !hasRoster();
    fm.value = filterMatch;

    // 指标范围筛选面板：仅「综合（全部正课）」口径可用；单讲口径列含义不同故隐藏
    var showRange = !lessonScope;
    $('#btnRangeToggle').hidden = !showRange;
    $('#rangePanel').hidden = !(showRange && rangePanelOpen);
    updateRangeTip();

    // 表头（可点击小箭头排序）
    var cols = lessonScope ? STU_COLS.lesson : STU_COLS.all;
    $('#stuHead').innerHTML = '<th class="th-check" title="全选当前名单"><input type="checkbox" id="checkAll" class="row-check-all" aria-label="全选"></th>' +
      cols.map(function (c) {
        if (!c.sort) return '<th>' + esc(c.label) + '</th>';
        var active = sortKey === c.sort && sortDir;
        var arrow = !active ? '⇅' : (sortDir === 'asc' ? '▲' : '▼');
        return '<th class="th-sortable' + (active ? ' th-active' : '') + '" data-sort="' + c.sort + '">' +
          esc(c.label) + '<span class="th-sort">' + arrow + '</span></th>';
      }).join('');
    var colCount = cols.length + 1;   // +1 为全选复选框列

    var list = filtered();
    var body = $('#stuBody');
    var colspan = colCount;
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="' + colspan + '"><div class="empty-tip">' +
        (db.students.length
          ? (batchTokens.length ? '没有匹配的学员，请检查粘贴的 ID / 手机号' : '没有匹配的学员，换个关键词试试')
          : '还没有学员数据 ——<br><button class="btn btn-primary" data-demo="1" style="margin-top:12px">载入示例数据</button>') +
        '</div></td></tr>';
    } else {
      body.innerHTML = list.map(function (s) {
        var st = s.stats;
        var gCls = s.gender === '男' ? 'pill-boy' : (s.gender === '女' ? 'pill-girl' : 'pill-none');
        var checkTd = '<td class="td-check"><input type="checkbox" class="row-check" data-id="' + esc(s.id) + '"' + (selectedIds[s.id] ? ' checked' : '') + ' aria-label="选择"></td>';
        var rowCls = selectedIds[s.id] ? ' class="sel"' : '';
        var base = '<tr data-id="' + esc(s.id) + '"' + rowCls + '>' + checkTd +
          '<td><div class="cell-stu"><span class="avatar" style="background:' + colorOf(s.name) + '">' + esc(s.name.slice(0, 1)) + '</span>' +
          '<span><div class="cell-name">' + esc(s.name) + '</div>' +
          '<div class="cell-sub">' + esc(s.nickname ? '昵称 ' + s.nickname : (val(s.region) || '')) + '</div></span></div></td>' +
          '<td class="mono" title="' + esc(s.id || '') + '">' + shortId(s.id) + copyBtn(s.id) + '</td>' +
          '<td class="mono" title="' + esc(s.phone || '') + '">' + maskPhone(s.phone) + copyBtn(s.phone) + '</td>';

        if (lessonScope) {
          var l = s.lessons[lessonScope] || {};
          base += '<td class="grade-tag">' + esc(val(s.grade) || '—') + '</td>' +
            matchBadge(s) +
            '<td>' + (l.attended ? '<span class="tag tag-yes">到课</span>' : '<span class="tag tag-no">未到</span>') + '</td>' +
            '<td>' + (l.effective ? '<span class="tag tag-yes">有效</span>' : '<span class="tag tag-no">—</span>') + '</td>' +
            '<td class="mono">' + (l.quizRight || 0) + '/' + (l.quizAnswer || 0) + '</td>' +
            '<td>' + mini(l.quizAnswer ? (l.accuracy || 0) / 100 : null) + '</td>' +
            '<td>' + hwTag(l.hwStatus) + '</td>' +
            '<td class="mono">' + (l.durationMin || 0) + ' 分</td>' +
            '<td><span class="score-badge" style="background:' + scoreColor(st.score) + '">' + (st.score * 100).toFixed(0) + '</span></td>';
        } else {
          base += '<td><span class="pill ' + gCls + '">' + esc(val(s.gender) || '未填') + '</span></td>' +
            '<td class="grade-tag">' + esc(val(s.grade) || '—') + '</td>' +
            matchBadge(s) +
            '<td>' + mini(st.listen) + '</td>' +
            '<td>' + mini(st.accuracy) + '</td>' +
            '<td>' + mini(st.homework) + '</td>' +
            '<td><span class="score-badge" style="background:' + scoreColor(st.score) + '">' + (st.score * 100).toFixed(0) + '</span></td>';
        }
        return base + '</tr>';
      }).join('');
    }
    $('#tableCount').textContent = db.students.length
      ? '显示 ' + list.length + ' / ' + db.students.length + ' 名学员' +
        (batchTokens.length ? '（批量查询：' + batchTokens.length + ' 项）' : '') +
        (lessonScope ? '（统计范围：' + shortName(lessonScope) + '）' : '')
      : '';
    updateBatchStatus(list);
    syncCheckState();
    updateBatchBar();
  }

  /** 同步表头「全选」勾选框状态：根据当前可见行的选中情况 */
  function syncCheckState() {
    var boxes = $$('#stuBody .row-check');
    var visible = boxes.map(function (cb) { return cb.getAttribute('data-id'); });
    var selVis = visible.filter(function (id) { return selectedIds[id]; });
    var ca = document.getElementById('checkAll');
    if (!ca) return;
    if (visible.length === 0) { ca.checked = false; ca.indeterminate = false; }
    else if (selVis.length === visible.length) { ca.checked = true; ca.indeterminate = false; }
    else if (selVis.length > 0) { ca.checked = false; ca.indeterminate = true; }
    else { ca.checked = false; ca.indeterminate = false; }
  }

  /** 批量操作条：根据选中数量显示 / 隐藏并更新计数 */
  function updateBatchBar() {
    var ids = Object.keys(selectedIds).filter(function (k) { return selectedIds[k]; });
    var bar = document.getElementById('batchBar');
    if (!bar) return;
    bar.hidden = ids.length === 0;
    var c = document.getElementById('batchCount');
    if (c) c.textContent = ids.length;
  }

  /** 批量复制选中学员的手机号或 ID，多个之间用空格间隔 */
  function batchCopy(field, label) {
    var ids = Object.keys(selectedIds).filter(function (k) { return selectedIds[k]; });
    if (!ids.length) { toast('请先勾选学员'); return; }
    var map = {};
    db.students.forEach(function (s) { map[s.id] = s; });
    var vals = ids.map(function (id) {
      var s = map[id];
      return s ? (field === 'phone' ? s.phone : s.id) : '';
    }).filter(function (v) { return v != null && String(v).trim() !== ''; });
    if (!vals.length) { toast('所选学员没有可复制的' + label); return; }
    copyText(vals.join(' ')).then(function () {
      toast('已复制 ' + vals.length + ' 个' + label + '（空格分隔）');
    }).catch(function () { toast('复制失败，请手动选择'); });
  }

  /** 执行批量查询：只认学员 ID / 手机号，精确匹配；会清掉keyword与年级/指标筛选以免干扰结果 */
  function runBatchQuery() {
    var input = $('#batchQueryInput');
    var tokens = parseBatchTokens(input ? input.value : '');
    if (!tokens.length) {
      toast('请先粘贴学员 ID 或手机号');
      if (input) input.focus();
      return;
    }
    batchTokens = tokens;
    keyword = '';
    $('#searchInput').value = '';
    $('#clearSearch').hidden = true;
    filterGrade = '';
    filterMatch = '';
    clearRanges();
    rangePanelOpen = false;
    $('#rangePanel').hidden = true;
    var rt = $('#btnRangeToggle');
    if (rt) {
      rt.classList.remove('open');
      var rc = rt.querySelector('.caret');
      if (rc) rc.textContent = '▾';
    }
    selectedIds = {};
    renderStudents();
    toast('批量查询完成，命中 ' + filtered().length + ' 名学员');
  }

  /** 关闭并清空批量查询条件 */
  function clearBatchQuery(render) {
    batchTokens = [];
    batchPanelOpen = false;
    var panel = $('#batchQueryPanel');
    if (panel) panel.hidden = true;
    var btn = $('#btnBatchQuery');
    if (btn) {
      btn.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
      var caret = btn.querySelector('.caret');
      if (caret) caret.textContent = '▾';
    }
    var input = $('#batchQueryInput');
    if (input) input.value = '';
    updateBatchStatus([]);
    if (render !== false) renderStudents();
  }

  function matchBadge(s) {
    if (!hasRoster()) return '';
    return '<td>' + (s.rosterMatched
      ? '<span class="tag tag-yes">已建档</span>'
      : '<span class="tag tag-warn">未匹配</span>') + '</td>';
  }
  function hwTag(status) {
    if (U.isUnassigned(status)) return '<span class="tag tag-no">未布置</span>';
    return U.isHwDone(status)
      ? '<span class="tag tag-yes">' + esc(status) + '</span>'
      : '<span class="tag tag-warn">' + esc(status || '未提交') + '</span>';
  }
  /** 进度条：未传 color 时按数值自动配色（越低越红） */
  function mini(v, color) {
    if (v === null || v === undefined) return '<span class="mini-num" style="color:#94A3B8">—</span>';
    var c = color || scoreColor(v);
    return '<span class="mini"><span class="mini-track"><i style="width:' + (v * 100).toFixed(0) + '%;background:' + c + '"></i></span>' +
      '<span class="mini-num" style="color:' + c + '">' + (v * 100).toFixed(0) + '%</span></span>';
  }

  /* =========================================================
   * 学习预警：按当前统计范围筛选需关注的学员
   * ======================================================= */
  /** 取当前统计范围下某学员的可评估指标（综合 or 单讲） */
  function alertEval(s) {
    if (lessonScope) {
      var l = s.lessons[lessonScope] || {};
      var attended = !!l.attended, effective = !!l.effective;
      var qa = l.quizAnswer || 0;
      var accuracy = (qa > 0) ? (l.quizRight / qa) : null;
      var homework = null, hwDone = false;
      if (!U.isUnassigned(l.hwStatus)) { hwDone = U.isHwDone(l.hwStatus); homework = hwDone ? 1 : 0; }
      var listen = effective ? 1 : 0;
      var attend = attended ? 1 : 0;
      var hasData = attended || effective || (qa > 0) || ((l.durationMin || 0) > 0) || !U.isUnassigned(l.hwStatus);
      // 有效学习数据：本讲存在真实学习行为（有效听课/答题/练习/听课时长/进度），到课与否不作为唯一依据
      var learning = effective || (qa > 0) || hwDone || ((l.durationMin || 0) > 0) || ((l.progress || 0) > 0);
      // 单讲综合分：权重同 studentStats
      var parts = [{ w: 0.35, v: listen }];
      if (accuracy !== null) parts.push({ w: 0.30, v: accuracy });
      if (homework !== null) parts.push({ w: 0.35, v: homework });
      var ws = 0, vs = 0; parts.forEach(function (p) { ws += p.w; vs += p.w * p.v; });
      var score = ws > 0 ? vs / ws : 0;
      return { single: true, attended: attended, effective: effective, listen: listen, attend: attend, accuracy: accuracy, homework: homework, score: score, hasData: hasData, learning: learning, l: l };
    }
    var st = s.stats;
    // 有效学习数据：有过有效听课/答题/练习/听课时长
    var learningC = st.listen > 0 || st.hasQuiz || (st.hwDone || 0) > 0 || (st.minutes || 0) > 0;
    return { single: false, listen: st.listen, attend: st.attend, accuracy: st.accuracy, homework: st.homework, score: st.score, hasData: st.activeCount > 0, learning: learningC, st: st };
  }
  /** 根据指标推导出预警原因与紧急程度 */
  function alertInfo(m) {
    var reasons = [];
    if (!m.hasData) {
      reasons.push(m.single ? '本讲无学习数据' : '暂无学习数据');
    }
    if (m.single) {
      // 只要本讲存在有效学习数据（有效听课/答题/练习/时长），就不再因「未到课」拉警报
      if (!m.learning) {
        if (!m.attended) reasons.push('本讲未到课');
        else if (!m.effective) reasons.push('本讲无效听课');
      }
      if (m.accuracy !== null && m.accuracy < 0.5) reasons.push('答题正确率偏低(' + Math.round(m.accuracy * 100) + '%)');
      if (m.homework !== null && m.homework < 0.5) reasons.push('练习未完成');
      if (m.hasData && m.score < 0.5) reasons.push('综合表现偏弱(' + Math.round(m.score * 100) + '%)');
    } else {
      if (m.score < 0.5) reasons.push('综合得分偏低(' + Math.round(m.score * 100) + '%)');
      if (m.listen < 0.5) reasons.push('有效听课率不足(' + Math.round(m.listen * 100) + '%)');
      // 有效听课率达标（≥50%）视为有有效学习数据，忽略到课率不足
      if (m.attend < 0.5 && m.listen < 0.5) reasons.push('到课率不足(' + Math.round(m.attend * 100) + '%)');
      if (m.accuracy !== null && m.accuracy < 0.5) reasons.push('答题正确率偏低(' + Math.round(m.accuracy * 100) + '%)');
      if (m.homework !== null && m.homework < 0.5) reasons.push('练习完成率偏低(' + Math.round(m.homework * 100) + '%)');
    }
    var urgent = false;
    if (!m.hasData) urgent = !m.single;                 // 综合全程无数据=紧急；单讲无数据=关注
    else if (m.score < 0.3) urgent = true;               // 综合分极低
    else if (m.single) urgent = (!m.attended && !m.learning); // 单讲缺席且无任何学习数据
    else urgent = (m.listen === 0 && m.attend === 0);    // 综合有效与到课均为 0
    return { reasons: reasons, level: urgent ? 'urgent' : 'watch' };
  }
  function renderAlerts() {
    var sum = $('#alertSummary'), head = $('#alertHead'), body = $('#alertBody'), foot = $('#alertCount');
    if (!db.students.length) {
      sum.textContent = '根据学习数据自动筛选需关注的学员';
      head.innerHTML = '<th>提示</th>';
      body.innerHTML = '<tr><td colspan="1"><div class="empty-tip">还没有学员数据 ——<br><button class="btn btn-primary" data-demo="1" style="margin-top:12px">载入示例数据</button></div></td></tr>';
      foot.textContent = '';
      return;
    }
    var rows = [];
    db.students.forEach(function (s) {
      var m = alertEval(s);
      var info = alertInfo(m);
      if (info.reasons.length) rows.push({ s: s, m: m, reasons: info.reasons, level: info.level });
    });
    rows.sort(function (a, b) {
      if (a.level !== b.level) return a.level === 'urgent' ? -1 : 1;
      return (a.m.score || 0) - (b.m.score || 0);
    });
    var urgent = rows.filter(function (r) { return r.level === 'urgent'; }).length;
    var watch = rows.length - urgent;
    sum.innerHTML = '<b class="as-num">' + rows.length + '</b> 名学员需关注 · ' +
      '<span class="as-urgent">紧急 ' + urgent + '</span> · <span class="as-watch">关注 ' + watch + '</span>' +
      (lessonScope ? '（口径：' + shortName(lessonScope) + '）' : '（口径：全部正课综合）');

    var nameCell = function (s) {
      return '<td><div class="cell-stu"><span class="avatar" style="background:' + colorOf(s.name) + '">' + esc(s.name.slice(0, 1)) + '</span>' +
        '<span><div class="cell-name">' + esc(s.name) + '</div>' +
        '<div class="cell-sub">' + esc(s.nickname ? '昵称 ' + s.nickname : (val(s.region) || '')) + '</div></span></div></td>';
    };
    var gradeCell = function (s) { return '<td class="grade-tag">' + esc(val(s.grade) || '—') + '</td>'; };
    var reasonChips = function (r) {
      return r.reasons.map(function (t) { return '<span class="reason-chip">' + esc(t) + '</span>'; }).join('');
    };
    var lvlBadge = function (lv) {
      return '<span class="lvl-badge ' + (lv === 'urgent' ? 'lvl-urgent' : 'lvl-watch') + '">' + (lv === 'urgent' ? '紧急' : '关注') + '</span>';
    };

    if (!rows.length) {
      head.innerHTML = (lessonScope
        ? ['学员', '学员 ID', '手机号', '年级', '预警原因', '到课', '有效', '正确率', '练习', '综合', '程度']
        : ['学员', '学员 ID', '手机号', '年级', '预警原因', '有效听课率', '答题正确率', '练习完成率', '综合', '程度'])
        .map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('');
      var cs = lessonScope ? 11 : 10;
      body.innerHTML = '<tr><td colspan="' + cs + '"><div class="empty-tip">🎉 当前范围内暂无需要关注的学员，都很棒！</div></td></tr>';
      foot.textContent = '当前范围内暂无需要关注的学员';
      return;
    }

    if (lessonScope) {
      head.innerHTML = ['学员', '学员 ID', '手机号', '年级', '预警原因', '到课', '有效', '正确率', '练习', '综合', '程度']
        .map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('');
      body.innerHTML = rows.map(function (r) {
        var s = r.s, m = r.m, l = m.l || {};
        return '<tr data-id="' + esc(s.id) + '">' +
          nameCell(s) +
          '<td class="mono" title="' + esc(s.id || '') + '">' + shortId(s.id) + copyBtn(s.id) + '</td>' +
          '<td class="mono" title="' + esc(s.phone || '') + '">' + maskPhone(s.phone) + copyBtn(s.phone) + '</td>' +
          gradeCell(s) +
          '<td class="reasons">' + reasonChips(r) + '</td>' +
          '<td>' + (m.attended ? '<span class="tag tag-yes">到课</span>' : '<span class="tag tag-no">未到</span>') + '</td>' +
          '<td>' + (m.effective ? '<span class="tag tag-yes">有效</span>' : '<span class="tag tag-no">—</span>') + '</td>' +
          '<td>' + mini(m.accuracy) + '</td>' +
          '<td>' + hwTag(l.hwStatus) + '</td>' +
          '<td><span class="score-badge" style="background:' + scoreColor(m.score) + '">' + Math.round(m.score * 100) + '</span></td>' +
          '<td>' + lvlBadge(r.level) + '</td>' +
          '</tr>';
      }).join('');
    } else {
      head.innerHTML = ['学员', '学员 ID', '手机号', '年级', '预警原因', '有效听课率', '答题正确率', '练习完成率', '综合', '程度']
        .map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('');
      body.innerHTML = rows.map(function (r) {
        var s = r.s, m = r.m;
        return '<tr data-id="' + esc(s.id) + '">' +
          nameCell(s) +
          '<td class="mono" title="' + esc(s.id || '') + '">' + shortId(s.id) + copyBtn(s.id) + '</td>' +
          '<td class="mono" title="' + esc(s.phone || '') + '">' + maskPhone(s.phone) + copyBtn(s.phone) + '</td>' +
          gradeCell(s) +
          '<td class="reasons">' + reasonChips(r) + '</td>' +
          '<td>' + mini(m.listen) + '</td>' +
          '<td>' + mini(m.accuracy) + '</td>' +
          '<td>' + mini(m.homework) + '</td>' +
          '<td><span class="score-badge" style="background:' + scoreColor(m.score) + '">' + Math.round(m.score * 100) + '</span></td>' +
          '<td>' + lvlBadge(r.level) + '</td>' +
          '</tr>';
      }).join('');
    }
    foot.textContent = '共 ' + rows.length + ' 名需关注学员（紧急 ' + urgent + ' · 关注 ' + watch + '）' +
      (lessonScope ? ' · 范围：' + shortName(lessonScope) : '');
  }

  /* =========================================================
   * 学员档案
   * ======================================================= */
  function archiveFiltered() {
    var list = (db.archive || []).filter(function (a) {
      if (archiveFilter === 'linked' && a.noData) return false;
      if (archiveFilter === 'nodata' && !a.noData) return false;
      var r = a.roster || a.student || {};
      return matchKeyword(archiveKw.trim(), r.name, r.id, r.phone, r.nickname);
    });
    var cmp = {
      name: function (a, b) { return String((a.roster || a.student).name).localeCompare(String((b.roster || b.student).name), 'zh-CN'); },
      score: function (a, b) { return b.stats.score - a.stats.score; },
      score_asc: function (a, b) { return a.stats.score - b.stats.score; },
      listen: function (a, b) { return b.stats.listen - a.stats.listen; },
      grade: function (a, b) {
        return String((a.roster || a.student).grade || '').localeCompare(String((b.roster || b.student).grade || ''), 'zh-CN');
      }
    };
    return list.sort(cmp[archiveSort] || cmp.name);
  }

  function renderArchive() {
    $('#archiveFilter').value = archiveFilter;
    $('#archiveSort').value = archiveSort;

    var sub = hasRoster()
      ? '共 ' + db.roster.students.length + ' 份档案 · 已匹配学习数据 ' + (db.rosterMatched || 0) + ' 人' +
        (db.roster.updatedAt ? ' · 更新于 ' + new Date(db.roster.updatedAt).toLocaleString('zh-CN') : '')
      : '导入学情表后自动生成（未导入时显示学习数据里的学员）';
    $('#archiveSub').textContent = sub;

    var list = archiveFiltered();
    var body = $('#archiveBody');
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="11"><div class="empty-tip">' +
        (hasRoster() ? '没有匹配的档案，换个关键词试试'
          : '还没有学情表 ——<br><button class="btn btn-primary" data-goto-import="1" style="margin-top:12px">去导入学情表</button>') +
        '</div></td></tr>';
    } else {
      body.innerHTML = list.map(function (a) {
        var r = a.roster || a.student || {};
        var st = a.stats;
        var gCls = r.gender === '男' ? 'pill-boy' : (r.gender === '女' ? 'pill-girl' : 'pill-none');
        return '<tr data-key="' + esc(a.key) + '">' +
          '<td><div class="cell-stu"><span class="avatar" style="background:' + colorOf(r.name) + '">' + esc((r.name || '?').slice(0, 1)) + '</span>' +
          '<span><div class="cell-name">' + esc(r.name || '—') + '</div>' +
          '<div class="cell-sub">' + esc([val(r.school), val(r.klass)].filter(Boolean).join(' · ') || val(r.level) || '') + '</div></span></div></td>' +
          '<td class="mono" title="' + esc(r.id || '') + '">' + shortId(r.id) + copyBtn(r.id) + '</td>' +
          '<td class="mono" title="' + esc(r.phone || '') + '">' + maskPhone(r.phone) + copyBtn(r.phone) + '</td>' +
          '<td><span class="pill ' + gCls + '">' + esc(val(r.gender) || '未填') + '</span></td>' +
          '<td class="grade-tag">' + esc(val(r.grade) || '—') + '</td>' +
          '<td>' + regTag(r.regStatus) + '</td>' +
          (function () {
            var wd = SWB.isBlacklisted(db, r);
            if (wd) {
              var rlink = SWB.isBlacklisted(db, r)
                ? ' <a class="restore-link" data-restore="' + esc(r.id || r.phone || '') + '">↩ 移出黑名单</a>' : '';
              return '<td><span class="tag tag-wd">已退课</span>' + rlink + '</td>';
            }
            return '<td>' + (a.noData
              ? '<span class="tag tag-no">暂无学习数据</span>'
              : '<span class="tag tag-yes">已匹配</span>') + '</td>';
          })() +
          (a.noData
            ? '<td colspan="3" class="mono" style="color:#94A3B8">—</td><td><span class="score-badge" style="background:#CBD5E1">—</span></td>'
            :               '<td>' + mini(st.listen) + '</td>' +
              '<td>' + mini(st.accuracy) + '</td>' +
              '<td>' + mini(st.homework) + '</td>' +
              '<td><span class="score-badge" style="background:' + scoreColor(st.score) + '">' + (st.score * 100).toFixed(0) + '</span></td>') +
          '</tr>';
      }).join('');
    }
    $('#archiveCount').textContent = (db.archive || []).length
      ? '显示 ' + list.length + ' / ' + db.archive.length + ' 份档案'
      : '';
  }

  /* =========================================================
   * 学员详情抽屉
   * ======================================================= */
  function openStudent(id) {
    var s = null;
    for (var i = 0; i < db.students.length; i++) if (db.students[i].id === id) s = db.students[i];
    if (!s) return;
    var r = s.rosterKey ? rosterByKey(s.rosterKey) : null;
    currentDrawer = { key: 's:' + id, student: s, roster: r, noData: false };
    renderDrawer({ student: s, roster: r, stats: s.stats });
  }
  function openArchiveItem(key) {
    var a = null;
    for (var i = 0; i < (db.archive || []).length; i++) if (db.archive[i].key === key) a = db.archive[i];
    if (!a) return;
    currentDrawer = { key: key, student: a.student, roster: a.roster, noData: a.noData };
    renderDrawer({ student: a.student, roster: a.roster, stats: a.stats, noData: a.noData });
  }
  function closeDrawer() {
    $('#drawer').hidden = true;
    $('#drawerMask').hidden = true;
    document.body.style.overflow = '';
  }

  /** 用当前上下文重绘抽屉（改名 / 改学习数据后保留打开状态） */
  function redrawDrawer() {
    if (!currentDrawer) return;
    var c = currentDrawer;
    renderDrawer({
      student: c.student,
      roster: c.roster,
      stats: c.student ? c.student.stats : SWB.emptyStats(),
      noData: !c.student
    });
  }

  /* ---------------- 改名 ---------------- */
  function startRename() {
    var box = $('#drawerContent .profile-name');
    if (!box) return;
    var cur = (currentDrawer && currentDrawer.roster && currentDrawer.roster.name) ||
      (currentDrawer && currentDrawer.student && currentDrawer.student.name) || '';
    box.innerHTML = '<input id="renameInput" class="rename-input" value="' + esc(cur) + '" maxlength="20">' +
      '<button class="mini-btn ok" id="renameSave">保存</button><button class="mini-btn" id="renameCancel">取消</button>';
    var inp = $('#renameInput'); inp.focus(); inp.select();
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') doRename();
      if (e.key === 'Escape') redrawDrawer();
    });
    $('#renameSave').addEventListener('click', doRename);
    $('#renameCancel').addEventListener('click', redrawDrawer);
  }
  function doRename() {
    var inp = $('#renameInput'); if (!inp || !currentDrawer) return;
    var v = (inp.value || '').trim();
    if (!v) { toast('姓名不能为空'); return; }
    if (currentDrawer.student) currentDrawer.student.name = v;
    if (currentDrawer.roster) currentDrawer.roster.name = v;
    recompute(); save(); renderAll(); redrawDrawer();
    toast('姓名已更新');
  }

  /* ---------------- 修改某一讲学习数据 ---------------- */
  function opt(items, sel) {
    return items.map(function (it) {
      return '<option value="' + esc(it[0]) + '"' + (it[0] === sel ? ' selected' : '') + '>' + esc(it[1]) + '</option>';
    }).join('');
  }
  function field(label, control) {
    return '<label class="edit-field"><span class="ef-label">' + esc(label) + '</span><span class="ef-ctrl">' + control + '</span></label>';
  }
  function openLessonEditor(cn, s) {
    if (!s) { toast('该学员暂无学习数据，无法编辑'); return; }
    var l = s.lessons[cn] || (s.lessons[cn] = {});
    currentLesson = { cn: cn, student: s };
    $('#editTitle').textContent = '修改学习数据 · ' + shortName(cn);
    $('#editBody').innerHTML =
      field('到课', '<select name="att">' + opt([['1', '是'], ['0', '否']], l.attended ? '1' : '0') + '</select>') +
      field('有效听课', '<select name="eff">' + opt([['1', '是'], ['0', '否']], l.effective ? '1' : '0') + '</select>') +
      field('答题正确数', '<input type="number" name="qr" min="0" value="' + (l.quizRight || 0) + '">') +
      field('答题总数', '<input type="number" name="qa" min="0" value="' + (l.quizAnswer || 0) + '">') +
      field('练习完成', '<select name="hw">' + opt([['已提交', '已完成'], ['未提交', '未完成'], ['未布置', '未布置']], l.hwStatus || '未布置') + '</select>') +
      '<div class="edit-actions"><button class="btn btn-primary btn-sm" id="editSave">保存</button>' +
      '<button class="btn btn-ghost btn-sm" id="editCancel">取消</button></div>';
    $('#editMask').hidden = false; $('#editModal').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function saveLesson() {
    var c = currentLesson; if (!c) return;
    var body = $('#editBody');
    var l = c.student.lessons[c.cn] || (c.student.lessons[c.cn] = {});
    l.attended = body.querySelector('[name=att]').value === '1';
    l.effective = body.querySelector('[name=eff]').value === '1';
    var qa = Math.max(0, parseInt(body.querySelector('[name=qa]').value || '0', 10) || 0);
    var qr = Math.max(0, parseInt(body.querySelector('[name=qr]').value || '0', 10) || 0);
    if (qr > qa) qr = qa;
    l.quizAnswer = qa; l.quizRight = qr;
    l.accuracy = qa > 0 ? qr / qa * 100 : 0;
    l.hwStatus = body.querySelector('[name=hw]').value;
    closeEditModal();
    recompute(); save(); renderAll(); redrawDrawer();
    toast('学习数据已更新');
  }
  function closeEditModal() {
    $('#editMask').hidden = true; $('#editModal').hidden = true;
    document.body.style.overflow = '';
  }

  /** 保存学员专属自定义评语（覆盖评语库） */
  function saveCustomComment() {
    if (!currentDrawer || !currentDrawer.student) return;
    var ta = $('#drawerCustomComment'); if (!ta) return;
    currentDrawer.student.customComment = ta.value.trim();
    save();
    var s = currentDrawer.student;
    var drawerCourses = effectiveShareCourses(s);
    var viewS = Object.assign({}, s, { stats: SWB.studentStats(db, s, drawerCourses) });
    var autoPrev = SWBShare.buildTeacherComment(viewS, drawerCourses, db.autoLib, currentChosenMetrics());
    var customPrev = s.customComment ? s.customComment : SWBShare.resolveCustomComment(viewS, db.commentLib || [], '');
    var pv = $('#cmtFullPreview');
    if (pv) pv.textContent = (autoPrev + (customPrev ? '\n' + customPrev : '')) || '（暂无学习数据，暂不能生成评语）';
    toast('已保存自定义评语');
  }

  /* ---------------- 分享图展示课节（按学员勾选） ---------------- */
  /** 刷新勾选数量提示 */
  function updateShareCourseCount() {
    var box = $('#shareCourseCount'); if (!box) return;
    var all = $$('#drawerContent [data-sc]');
    var on = all.filter(function (cb) { return cb.checked; }).length;
    box.textContent = '已选 ' + on + ' / ' + all.length + ' 讲';
  }
  /** 保存该学员的分享图展示课节；全选或空勾选都视为"默认全部"，存 null */
  function saveShareCourses() {
    if (!currentDrawer || !currentDrawer.student) return;
    var s = currentDrawer.student;
    var all = $$('#drawerContent [data-sc]');
    if (!all.length) return;
    var picked = all.filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.getAttribute('data-sc'); });
    var def = all.length === picked.length ? null : (picked.length ? picked : null);
    s.shareCourses = def;
    save();
    toast('已保存该学员的分享图展示课节' + (def ? '（' + picked.length + ' 讲）' : '（默认全部）'));
    redrawDrawer();
  }

  /* ---------------- 生成学习情况分享图 ---------------- */
  /** 单个讲次的综合得分（与全班综合分同权：有效听课 0.35 / 答题 0.30 / 练习 0.35） */
  function lessonScore(l) { return SWBShare.lessonScore(l); }
  /** 取某个指标在单讲上的取值（0~1，缺失返回 null） */
  function lessonVal(key, l) { return SWBShare.lessonVal(key, l); }

  /** 分享图可选的课节全集（与默认口径一致：正课优先） */
  function shareCoursePool() {
    return (db.statCourses && db.statCourses.length) ? db.statCourses : (db.courses || []);
  }
  /** 学员在分享图中展示的课节：未勾选（null/空）→ 全部；已勾选 → 只取勾选且在可用范围内的课节 */
  function effectiveShareCourses(s) {
    var pool = shareCoursePool();
    var picked = s && s.shareCourses;
    if (!Array.isArray(picked) || !picked.length) return pool;
    var set = {}; picked.forEach(function (c) { set[c] = true; });
    var list = pool.filter(function (c) { return set[c]; });
    return list.length ? list : pool;
  }

  function openShare() {
    if (!currentDrawer) return;
    var s = currentDrawer.student;
    if (!s || !Object.keys(s.lessons || {}).length) { toast('该学员暂无学习数据，无法生成分享图'); return; }
    var courses = effectiveShareCourses(s);
    if (!courses.length) { toast('还没有可统计的讲次'); return; }
    shareState = { student: s, courses: courses };
    $('#shareOpts').innerHTML = SHARE_METRICS.map(function (m) {
      return '<label class="share-opt"><input type="checkbox" data-metric="' + m.key + '"' + (m.def ? ' checked' : '') + '>' +
        '<span class="sw-dot" style="background:' + m.color + '"></span>' + m.label + '</label>';
    }).join('') +
      '<label class="share-opt share-opt-extra"><input type="checkbox" id="shareChart" checked>' +
        '<span class="sw-dot" style="background:#60A5FA"></span>显示学习趋势柱状图</label>' +
      '<label class="share-opt share-opt-extra"><input type="checkbox" id="shareKnowledge" checked>' +
        '<span class="sw-dot" style="background:#3B82F6"></span>显示阶段知识点</label>' +
      '<label class="share-opt share-opt-extra"><input type="checkbox" id="shareComment" checked>' +
        '<span class="sw-dot" style="background:#FB923C"></span>显示教师评语（自动+自定义）</label>';
    $('#shareMask').hidden = false;
    $('#shareModal').hidden = false;
    document.body.style.overflow = 'hidden';
    drawShareImage();
  }
  function closeShare() {
    $('#shareMask').hidden = true;
    $('#shareModal').hidden = true;
    document.body.style.overflow = '';
    shareState = null;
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
  /** 导出展示时答题正确率的最低下限（75%~80% 之间，传讲次时按学员+讲次稳定浮动） */
  function accFloorFor(s, lesson) { return SWBShare.accFloorFor(s, lesson); }

  /** 依据学习数据自动生成教师评语（亲切、鼓励、有温度） */
  function buildTeacherComment(s, courses) { return SWBShare.buildTeacherComment(s, courses, db.autoLib); }
  /** 读取分享图当前勾选的指标（与柱状图、指标卡、自动评语共用） */
  function currentChosenMetrics() {
    var chosen = {};
    SHARE_METRICS.forEach(function (m) {
      var cb = $('#shareOpts') && $('#shareOpts').querySelector('[data-metric="' + m.key + '"]');
      chosen[m.key] = !!(cb && cb.checked);
    });
    return chosen;
  }
  function arrMean(arr) { var t = 0; arr.forEach(function (v) { t += v; }); return t / arr.length; }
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

  function drawShareImage() {
    if (!shareState) return;
    var cv = $('#shareCanvas');
    var s = shareState.student, courses = shareState.courses;
    // 勾选课节后，分享图顶部综合指标与评语按所选课节重算，避免"图里只列3讲、指标却按18讲"的口径错位
    s = Object.assign({}, s, { stats: SWB.studentStats(db, s, courses) });
    var showChips = $('#shareChips').checked;
    var chosen = currentChosenMetrics();
    // 阶段知识点：取与该学员展示讲次相交且有知识点的阶段（按阶段汇总）
    var knowledge = (db.knowledge || []).filter(function (k) {
      if (!k || !k.points || !k.points.length) return false;
      var lessons = k.lessons || [];
      return lessons.some(function (ln) { return courses.indexOf(ln) >= 0; });
    }).map(function (k) {
      return { name: k.name || '阶段知识点', lessons: k.lessons || [], points: k.points };
    });
    // 评语：系统自动客观评价 + 老师自定义（评语库按综合分匹配 / 学员专属覆盖）
    var autoComment = SWBShare.buildTeacherComment(s, courses, db.autoLib, chosen);
    var customComment = SWBShare.resolveCustomComment(s, db.commentLib || [], s.customComment || '');
    SWBShare.draw(cv, s, courses, {
      metrics: chosen,
      showChips: showChips,
      showChart: $('#shareChart') ? $('#shareChart').checked : true,
      showKnowledge: $('#shareKnowledge') ? $('#shareKnowledge').checked : true,
      showComment: $('#shareComment') ? $('#shareComment').checked : true,
      knowledge: knowledge,
      autoComment: autoComment,
      customComment: customComment
    });
  }
  function shareDownload() {
    if (!shareState) return;
    var cv = $('#shareCanvas');
    try {
      var url = cv.toDataURL('image/png');
      var a = document.createElement('a');
      a.href = url;
      a.download = '学习分享_' + (shareState.student.name || '学员') + '_' +
        new Date().toISOString().slice(0, 10) + '.png';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      toast('分享图已导出');
    } catch (e) { toast('导出失败：' + (e.message || e)); }
  }

  /* ---------------- 阶段知识点配置（按阶段汇总，可勾选课节） ---------------- */
  function knCourses() { return (db.statCourses && db.statCourses.length) ? db.statCourses : db.courses; }
  function shortLesson(cn) {
    var s = String(cn || '');
    var m = s.match(/^第\s*\d+\s*讲/);
    return m ? m[0] : s;
  }
  function renderKnStages() {
    var courses = knCourses();
    var stages = knowledgeStageDraft;
    $('#knList').innerHTML = stages.map(function (st, i) {
      var checks = courses.map(function (cn) {
        var on = (st.lessons || []).indexOf(cn) >= 0;
        return '<label class="lesson-chk' + (on ? ' on' : '') + '" title="' + esc(cn) + '">' +
          '<input type="checkbox" class="lesson-box" value="' + esc(cn) + '"' + (on ? ' checked' : '') + '>' +
          '<span>' + esc(shortLesson(cn)) + '</span></label>';
      }).join('');
      var pts = (st.points || []).join('\n');
      return '<div class="kn-stage" data-i="' + i + '">' +
        '<div class="kn-stage-head">' +
          '<input class="kn-stage-name" placeholder="阶段名称，如：第一阶段" value="' + esc(st.name || '') + '">' +
          '<button class="kn-stage-del" data-del="' + i + '" aria-label="删除该阶段">×</button>' +
        '</div>' +
        '<div class="kn-stage-lessons">' + checks + '</div>' +
        '<div class="kn-stage-count">已选 <b>' + (st.lessons ? st.lessons.length : 0) + '</b> 讲</div>' +
        '<textarea class="kn-input" placeholder="每行一个知识点；逗号、顿号保留在同一行，按回车才是新一行。原样展示，不会自动加项目符号；行首空格可用来做缩进。">' + esc(pts) + '</textarea>' +
      '</div>';
    }).join('');
  }
  function openKnowledge() {
    var courses = knCourses();
    if (!courses.length) { toast('还没有可统计的讲次，无法配置知识点'); return; }
    // 归一化为 stage 模型（兼容旧 course 模型）
    knowledgeStageDraft = (db.knowledge || []).map(function (k) {
      if (!k) return { name: '', lessons: [], points: [] };
      if (k.name != null) return { name: k.name, lessons: k.lessons || [], points: k.points || [] };
      if (k.course != null) return { name: '', lessons: [k.course], points: k.points || [] };
      return { name: '', lessons: [], points: k.points || [] };
    });
    if (!knowledgeStageDraft.length) knowledgeStageDraft = [{ name: '第一阶段', lessons: courses.slice(0, 1), points: [] }];
    renderKnStages();
    $('#knMask').hidden = false; $('#knModal').hidden = false;
    document.body.style.overflow = 'hidden';
    renderKnPreview();
  }
  function closeKnowledge() {
    $('#knMask').hidden = true; $('#knModal').hidden = true;
    document.body.style.overflow = '';
  }
  function readKnStagesFromDOM() {
    return Array.prototype.slice.call($('#knList').querySelectorAll('.kn-stage')).map(function (card) {
      var name = card.querySelector('.kn-stage-name').value.trim();
      var lessons = Array.prototype.slice.call(card.querySelectorAll('.lesson-box:checked')).map(function (c) { return c.value; });
      var raw = card.querySelector('.kn-input').value;
      // 所见即所得：仅按「回车」拆行，逗号/顿号/分号保留在同一行；行首缩进原样保留，只去掉行尾空白
      var points = raw.split(/\r?\n/)
        .map(function (x) { return String(x).replace(/[ \t\u3000]+$/, ''); })
        .filter(function (x) { return x.trim(); });
      return { name: name, lessons: lessons, points: points };
    });
  }
  function syncKnDraft() { knowledgeStageDraft = readKnStagesFromDOM(); }
  function renderKnPreview() {
    var el = $('#knPreview'); if (!el) return;
    var stages = readKnStagesFromDOM().filter(function (st) {
      return (st.name) || (st.lessons && st.lessons.length) || (st.points && st.points.length);
    });
    var cards = stages.map(function (st) {
      var pts = (st.points || []).map(function (p) { return '<div class="knp-pt">' + esc(p) + '</div>'; }).join('');
      var cover = (st.lessons && st.lessons.length) ? '覆盖 ' + st.lessons.length + ' 讲' : '未选课节';
      return '<div class="knp-stage">' +
        '<div class="knp-name">' + esc(st.name || '未命名阶段') + '</div>' +
        '<div class="knp-cover">' + esc(cover) + '</div>' +
        (pts ? '<div class="knp-pts">' + pts + '</div>' : '<div class="knp-empty">（未填写知识点）</div>') +
      '</div>';
    }).join('');
    el.innerHTML = '<div class="knp-card">' +
      '<div class="knp-head">📚 阶段知识点</div>' +
      (cards || '<div class="knp-empty">还没有配置任何阶段</div>') +
    '</div>';
  }
  function saveKnowledge() {
    var list = readKnStagesFromDOM().filter(function (st) {
      return (st.name && st.name.trim()) || (st.lessons && st.lessons.length) || (st.points && st.points.length);
    });
    db.knowledge = list;
    knowledgeStageDraft = list.slice();
    save();
    toast('已保存 ' + list.length + ' 个阶段的知识点配置');
    closeKnowledge();
  }

  /* ---------------- 评语库管理 ---------------- */
  function openCommentLib() {
    renderCommentLibList();
    $('#clMask').hidden = false; $('#clModal').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeCommentLib() {
    $('#clMask').hidden = true; $('#clModal').hidden = true;
    document.body.style.overflow = '';
  }
  function renderCommentLibList() {
    var lib = (db.commentLib && db.commentLib.length) ? db.commentLib : defaultCommentLib();
    $('#clList').innerHTML = lib.map(function (t, i) {
      var min = (t.min != null) ? Math.round(t.min) : 0;
      var max = (t.max != null) ? Math.round(t.max) : 100;
      return '<div class="cl-row" data-i="' + i + '">' +
        '<input class="cl-min" type="number" step="1" min="0" max="100" value="' + min + '" placeholder="最低分">' +
        '<span class="cl-dash">–</span>' +
        '<input class="cl-max" type="number" step="1" min="0" max="100" value="' + max + '" placeholder="最高分">' +
        '<input class="cl-text" placeholder="评语模板，可用 {name}" value="' + esc(t.text || '') + '">' +
        '<button class="cl-del" data-del="' + i + '" aria-label="删除">×</button>' +
        '</div>';
    }).join('');
  }
  function addCommentTemplate() {
    var lib = (db.commentLib && db.commentLib.length) ? db.commentLib.slice() : defaultCommentLib().slice();
    lib.push({ min: 0, max: 100, text: '' });
    db.commentLib = lib;
    renderCommentLibList();
  }
  function saveCommentLib() {
    var rows = Array.prototype.slice.call($('#clList').querySelectorAll('.cl-row'));
    var lib = [];
    rows.forEach(function (row) {
      var min = parseFloat(row.querySelector('.cl-min').value);
      var max = parseFloat(row.querySelector('.cl-max').value);
      var text = row.querySelector('.cl-text').value.trim();
      if (isNaN(min)) min = 0;
      if (isNaN(max)) max = 100;
      if (text) lib.push({ min: min, max: max, text: text });
    });
    db.commentLib = lib;
    save();
    toast('已保存评语库（' + lib.length + ' 条模板）');
    closeCommentLib();
  }

  /* ---------------- 客观评价库管理 ---------------- */
  /** 取得当前客观评价库（缺省回落默认模板；四个维度键始终存在） */
  function currentAutoLib() {
    var lib = db.autoLib;
    if (!lib || typeof lib !== 'object') lib = SWBShare.defaultAutoLib();
    // 补齐缺失的维度键（避免渲染时显示默认、但读取时被当成"空数组=不显示"）
    SWBShare.AUTO_LIB_DIMS.forEach(function (dim) {
      if (!Object.prototype.hasOwnProperty.call(lib, dim.key)) {
        lib[dim.key] = (SWBShare.defaultAutoLib()[dim.key] || []).slice();
      }
    });
    return lib;
  }
  function openAutoLib() {
    renderAutoLibList();
    $('#alMask').hidden = false; $('#alModal').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeAutoLib() {
    $('#alMask').hidden = true; $('#alModal').hidden = true;
    document.body.style.overflow = '';
  }
  function renderAutoLibList() {
    var lib = currentAutoLib();
    var dims = SWBShare.AUTO_LIB_DIMS;
    var html = '';
    dims.forEach(function (dim) {
      // 维度键存在 → 用库里的（可能为空数组 = 该段不显示）；不存在 → 显示默认模板供参考
      var has = Object.prototype.hasOwnProperty.call(lib, dim.key);
      var list = has ? (Array.isArray(lib[dim.key]) ? lib[dim.key] : []) : (SWBShare.defaultAutoLib()[dim.key] || []);
      html += '<div class="al-group" data-dim="' + dim.key + '">' +
        '<div class="al-group-head">' +
          '<span class="al-group-title">' + esc(dim.label) + '</span>' +
          '<span class="al-group-hint">区间按百分比匹配，命中即显示</span>' +
          '<span class="al-group-badge">' + list.length + ' 条' + (has && !list.length ? '（该段不显示）' : '') + '</span>' +
        '</div>' +
        '<div class="al-list">' +
          list.map(function (t, i) {
            var min = (t.min != null) ? Math.round(t.min) : 0;
            var max = (t.max != null) ? Math.round(t.max) : 100;
            return '<div class="al-row" data-i="' + i + '">' +
              '<input class="cl-min" type="number" step="1" min="0" max="100" value="' + min + '" placeholder="最低" title="区间下限（%）">' +
              '<span class="cl-dash">–</span>' +
              '<input class="cl-max" type="number" step="1" min="0" max="100" value="' + max + '" placeholder="最高" title="区间上限（%）">' +
              '<input class="cl-text" placeholder="文案，可用 {value}（该维度百分比）与 {name}（学员姓名）" value="' + esc(t.text || '') + '">' +
              '<button class="cl-del" data-del="' + i + '" aria-label="删除">×</button>' +
              '</div>';
          }).join('') +
        '</div>' +
        '<button class="btn btn-ghost btn-add" data-add="' + dim.key + '">＋ 新增' + esc(dim.label) + '模板</button>' +
      '</div>';
    });
    $('#alBody').innerHTML = html;
  }
  /**
   * 从弹层 DOM 读取全部维度，构造 autoLib。
   * @param {boolean} keepEmpty 是否保留空文案行（编辑中用；保存时传 false 丢弃未填写的草稿行）
   */
  function readAutoLibFromDom(keepEmpty) {
    var lib = {};
    Array.prototype.forEach.call($('#alBody').querySelectorAll('.al-group'), function (g) {
      var key = g.getAttribute('data-dim');
      var list = [];
      Array.prototype.forEach.call(g.querySelectorAll('.al-row'), function (row) {
        var min = parseFloat(row.querySelector('.cl-min').value);
        var max = parseFloat(row.querySelector('.cl-max').value);
        var text = row.querySelector('.cl-text').value.trim();
        if (isNaN(min)) min = 0;
        if (isNaN(max)) max = 100;
        if (min > max) { var t = min; min = max; max = t; }
        if (text || keepEmpty) list.push({ min: min, max: max, text: text });
      });
      lib[key] = list;
    });
    return lib;
  }
  function saveAutoLib() {
    var lib = readAutoLibFromDom();
    db.autoLib = lib;
    save();
    toast('已保存客观评价库');
    closeAutoLib();
  }
  function resetAutoLib() {
    if (!confirm('确定恢复默认文案吗？\n当前编辑的所有模板会还原成系统内置的默认评价。')) return;
    db.autoLib = SWBShare.defaultAutoLib();
    save();
    renderAutoLibList();
    toast('已恢复默认文案（尚未保存，点「保存客观评价库」生效）');
  }

  /* ---------------- 家长可见范围配置 ---------------- */
  /** 内容配置卡片上的状态提示：当前家长端可见讲次数 + 阶段数据开关 */
  function renderScopeStat() {
    var el = $('#scopeStat'); if (!el) return;
    var sc = db.parentScope || defaultParentScope();
    var total = (db.statCourses && db.statCourses.length) ? db.statCourses.length : (db.courses ? db.courses.length : 0);
    var visible = (sc.courses && sc.courses.length) ? sc.courses.length : total;
    var parts = ['当前可见讲次：' + visible + ' / ' + total];
    if (sc.showStageSummary === false) parts.push('阶段综合评估已隐藏');
    if (sc.showStageKnowledge === false) parts.push('阶段知识点已隐藏');
    if (sc.floorAccuracy === true) parts.push('正确率最低按 75%~80% 展示');
    el.textContent = parts.join(' · ');
  }

  function allCourseNames() {
    return (db.statCourses && db.statCourses.length) ? db.statCourses : (db.courses || []);
  }

  function openScope() {
    var courses = allCourseNames();
    if (!courses.length) { toast('还没有可统计的讲次，无法设置可见范围'); return; }
    var sc = db.parentScope || defaultParentScope();
    // 当前勾选集合：未配置（courses=null）视为全部勾选
    var checked = {};
    if (sc.courses && sc.courses.length) sc.courses.forEach(function (c) { checked[c] = true; });
    else courses.forEach(function (c) { checked[c] = true; });
    $('#scopeList').innerHTML = courses.map(function (cn) {
      return '<label class="scope-row"><input type="checkbox" class="scope-cb" value="' + esc(cn) + '"' + (checked[cn] ? ' checked' : '') + '>' +
        '<span class="scope-name">' + esc(cn) + '</span></label>';
    }).join('');
    $('#scopeStageSummary').checked = sc.showStageSummary !== false;
    $('#scopeStageKnowledge').checked = sc.showStageKnowledge !== false;
    $('#scopeFloorAccuracy').checked = sc.floorAccuracy === true;
    $('#scopeMask').hidden = false; $('#scopeModal').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeScope() {
    $('#scopeMask').hidden = true; $('#scopeModal').hidden = true;
    document.body.style.overflow = '';
  }
  function saveScope() {
    var courses = allCourseNames();
    var picked = Array.prototype.slice.call($('#scopeList').querySelectorAll('.scope-cb'))
      .filter(function (cb) { return cb.checked; })
      .map(function (cb) { return cb.value; });
    // 全选或全不选：记为 null（沿用全部讲次），避免把"全部"硬编码成列表，也更稳健
    var selected = (picked.length === courses.length || picked.length === 0) ? null : picked;
    db.parentScope = {
      courses: selected,
      showStageSummary: $('#scopeStageSummary').checked,
      showStageKnowledge: $('#scopeStageKnowledge').checked,
      floorAccuracy: $('#scopeFloorAccuracy').checked
    };
    save();
    renderScopeStat();
    toast('已保存家长可见范围' + (selected ? '（' + picked.length + ' 讲）' : '（全部讲次）') +
      (db.parentScope.floorAccuracy ? ' · 正确率下限已开启' : ''));
    closeScope();
  }

  function renderDrawer(ctx) {
    var s = ctx.student;
    var r = ctx.roster;
    var st = ctx.stats || SWB.emptyStats();
    var noData = !!ctx.noData || !s;

    // 档案优先、学习数据兜底
    var info = {
      name: (r && r.name) || (s && s.name) || '未命名',
      id: (s && s.id) || (r && r.id) || '',
      phone: (r && r.phone) || (s && s.phone) || '',
      gender: (r && r.gender) || (s && s.gender) || '',
      grade: (r && r.grade) || (s && s.grade) || '',
      school: (r && r.school) || (s && s.school) || '',
      klass: (r && r.klass) || (s && s.klass) || '',
      region: (r && r.region) || (s && s.region) || '',
      level: (r && r.level) || (s && s.level) || '',
      joinAt: (r && r.joinAt) || (s && s.joinAt) || '',
      guardian: (r && r.guardian) || (s && s.guardian) || '',
      address: (r && r.address) || (s && s.address) || '',
      renewStatus: (s && s.renewStatus) || (r && r.renewStatus) || '',
      lastLesson: (s && s.lastLesson) || ''
    };

    var badge = noData
      ? '<span class="tag tag-warn">暂无学习数据</span>'
      : (r ? '<span class="tag tag-yes">档案已匹配</span>' : '<span class="tag tag-no">未在学情表中</span>');

    var rings = [
      { l: '有效听课率', v: st.listen },
      { l: '答题正确率', v: st.accuracy },
      { l: '练习完成率', v: st.homework },
      { l: '综合得分', v: st.score }
    ];

    var infoRows = [
      ['学员 ID', shortId(info.id), info.id], ['手机号', maskPhone(info.phone), info.phone],
      ['性别', info.gender], ['年级', info.grade],
      ['学校', info.school], ['班级', info.klass], ['地区', info.region], ['分层', info.level],
      ['进班时间', info.joinAt], ['家长', info.guardian], ['收货地址', info.address],
      ['续班状态', info.renewStatus], ['最近课节', info.lastLesson]
    ].filter(function (p) { return val(p[1]); });

    // 学情表里额外的字段
    var extraHtml = '';
    if (r && r.extra) {
      var keys = Object.keys(r.extra);
      if (keys.length) {
        extraHtml = '<div class="info-item" style="grid-column:1/-1"><div class="k">学情表其它字段</div>' +
          '<div class="v" style="font-size:12.5px;line-height:1.8;font-weight:600">' +
          keys.map(function (k) { return esc(k) + '：' + esc(r.extra[k]); }).join('<br>') +
          '</div></div>';
      }
    }

    var html =
      '<div class="profile">' +
        '<span class="avatar" style="background:' + colorOf(info.name) + '">' + esc(info.name.slice(0, 1)) + '</span>' +
        '<span class="profile-main"><div class="profile-name">' + esc(info.name) + ' ' + badge + '</div>' +
        '<div class="profile-sub">' + esc([info.grade, info.gender, info.school, info.klass].filter(function (x) { return val(x); }).join(' · ') || '信息待完善') + '</div></span>' +
        '<button class="mini-btn" id="btnShare">📊 分享图</button>' +
        '<button class="mini-btn rename-btn" id="btnRename">✎ 改名</button>' +
      '</div>';

    if (!noData) {
      html += '<div class="ring-row">' + rings.map(function (x) { return ring(x.v, x.c, x.l); }).join('') + '</div>' +
        '<div class="spark-wrap"><div class="lesson-head"><h3>每一讲的听课进度</h3>' +
        '<span class="sub" style="font-size:11.5px;color:#94A3B8">绿色=有效 · 黄色=到课 · 灰色=未到</span></div>' +
        spark(s) + '</div>';
    }

    html += '<div class="card" style="margin-bottom:18px"><div class="lesson-head"><h3>个人档案</h3>' +
      '<span class="sub" style="font-size:11.5px;color:#94A3B8">' + (r ? '来源：学情表' : '来源：学习数据表') + '</span></div>' +
      '<div class="info-grid">' +
      (infoRows.length
        ? infoRows.map(function (p) {
            var cpy = p[2] ? copyBtn(p[2]) : '';
            return '<div class="info-item"><div class="k">' + esc(p[0]) + '</div><div class="v" title="' + esc(p[2] || '') + '">' + esc(p[1]) + cpy + '</div></div>';
          }).join('')
        : '<div class="info-item" style="grid-column:1/-1"><div class="k">—</div><div class="v">暂无档案信息</div></div>') +
      extraHtml +
      '</div>' +
      (((s && (s.followUp || s.remark)) || (r && r.remark))
        ? '<div class="info-item"><div class="k">跟进 / 备注</div><div class="v" style="font-weight:600;font-size:13px;line-height:1.6">' +
          esc((s && (s.followUp || s.remark)) || (r && r.remark) || '') + '</div></div>' : '') +
      '</div>';

    // 老师自定义评语（覆盖评语库，出现在家长分享图）
    if (s) {
      var cc = (s.customComment || '').trim();
      var drawerCourses = effectiveShareCourses(s);
      var viewS = Object.assign({}, s, { stats: SWB.studentStats(db, s, drawerCourses) });
      var autoPrev = SWBShare.buildTeacherComment(viewS, drawerCourses, db.autoLib, currentChosenMetrics());
      var customPrev = cc ? cc : SWBShare.resolveCustomComment(viewS, db.commentLib || [], '');
      var fullPrev = autoPrev + (customPrev ? '\n\n' + customPrev : '');
      html += '<div class="card"><div class="lesson-head"><h3>老师自定义评语</h3>' +
        '<span class="sub" style="font-size:11.5px;color:#94A3B8">显示在家长分享图，留空则按评语库综合分匹配</span></div>' +
        '<textarea id="drawerCustomComment" class="cmt-box" placeholder="给这位学员写一句专属寄语… 留空则按评语库综合分匹配">' + esc(s.customComment || '') + '</textarea>' +
        '<div class="cmt-preview"><b>家长看到的完整评语</b>' +
        '<div id="cmtFullPreview" style="margin-top:6px;white-space:pre-wrap;line-height:1.75;font-weight:400">' + esc(fullPrev || '（暂无学习数据，暂不能生成评语）') + '</div></div>' +
        '<div class="cmt-actions"><button class="btn btn-primary btn-sm" id="btnSaveCustomComment">保存评语</button>' +
        '</div>';
    }

    // 分享图展示课节：按学员勾选（仅对这位学员的分享图生效）
    if (s && Object.keys(s.lessons || {}).length) {
      var pool = shareCoursePool();
      if (pool.length) {
        var picked = (Array.isArray(s.shareCourses) && s.shareCourses.length) ? s.shareCourses : null;
        var pickedSet = {};
        (picked || []).forEach(function (c) { pickedSet[c] = true; });
        html += '<div class="card share-course-card"><div class="lesson-head"><h3>分享图展示课节</h3>' +
          '<span class="sub" style="font-size:11.5px;color:#94A3B8">仅对该学员生效 · 不勾选则默认全部正课</span></div>' +
          '<div class="share-course-grid">' +
          pool.map(function (cn) {
            var on = picked ? !!pickedSet[cn] : true;
            return '<label class="share-course-item"><input type="checkbox" data-sc="' + esc(cn) + '"' + (on ? ' checked' : '') + '>' +
              '<span>' + esc(shortLesson(cn)) + '</span></label>';
          }).join('') +
          '</div>' +
          '<div class="share-course-bar"><span class="share-course-count" id="shareCourseCount"></span>' +
          '<span class="share-course-btns">' +
          '<button type="button" class="mini-btn" id="btnScAll">全选</button>' +
          '<button type="button" class="mini-btn" id="btnScNone">全不选</button>' +
          '<button type="button" class="mini-btn" id="btnScDefault">恢复默认</button>' +
          '<button type="button" class="btn btn-primary btn-sm" id="btnSaveShareCourses">保存设置</button>' +
          '</span></div></div>';
      }
    }

    // 每讲明细
    if (s && Object.keys(s.lessons || {}).length) {
      html += '<div class="card"><div class="lesson-head"><h3>每讲明细</h3>' +
        '<span class="sub" style="font-size:11.5px;color:#94A3B8">灰色行=不计入统计</span></div>' +
        '<div style="overflow-x:auto"><table class="lesson-table">' +
        '<thead><tr><th>讲次</th><th>到课</th><th>有效</th><th>完课</th><th>时长</th><th>进度</th>' +
        '<th>答对/作答</th><th>正确率</th><th>练习</th><th>得分</th><th style="width:46px"></th></tr></thead><tbody>' +
        lessonRows(s) + '</tbody></table></div></div>';
    } else if (noData) {
      html += '<div class="card"><div class="empty-tip">这位学员还没有匹配到学习数据</div></div>';
    }

    $('#drawerContent').innerHTML = html;
    updateShareCourseCount();
    $('#drawer').hidden = false;
    $('#drawerMask').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function lessonRows(s) {
    var statSet = {}, activeSet = {};
    (db.statCourses || []).forEach(function (c) { statSet[c] = 1; });
    (db.activeCourses || []).forEach(function (c) { activeSet[c] = 1; });
    return db.courses.map(function (cn) {
      var l = s.lessons[cn] || {};
      var inActive = !!activeSet[cn];
      var inStat = !!statSet[cn];
      var isCurrent = cn === lessonScope;
      var tag = !inActive ? ' <span class="tag tag-no">未开课</span>'
        : (inStat ? '' : ' <span class="tag tag-no">不统计</span>');
      var accTxt = (l.quizAnswer > 0)
        ? '<span class="tag ' + ((l.quizRight / l.quizAnswer * 100) >= 80 ? 'tag-yes' : 'tag-warn') + '">' + pct(l.quizRight / l.quizAnswer, 0) + '</span>'
        : '<span class="tag tag-no">无</span>';
      return '<tr style="opacity:' + (inStat ? 1 : .45) + (isCurrent ? ';outline:2.5px solid #3B82F6;border-radius:12px' : '') + '">' +
        '<td><span class="lesson-name" title="' + esc(cn) + '">' + esc(shortName(cn)) + tag + '</span></td>' +
        '<td>' + (l.attended ? '<span class="tag tag-yes">到课</span>' : '<span class="tag tag-no">未到</span>') + '</td>' +
        '<td>' + (l.effective ? '<span class="tag tag-yes">有效</span>' : '<span class="tag tag-no">—</span>') + '</td>' +
        '<td>' + (l.finished ? '<span class="tag tag-blue">完课</span>' : '<span class="tag tag-no">—</span>') + '</td>' +
        '<td class="mono">' + (l.durationMin || 0) + ' 分</td>' +
        '<td>' + miniBar(l.progress / 100) + '</td>' +
        '<td class="mono">' + (l.quizRight || 0) + '/' + (l.quizAnswer || 0) + '</td>' +
        '<td>' + accTxt + '</td>' +
        '<td>' + hwTag(l.hwStatus) + '</td>' +
        '<td class="mono">' + (l.hwScore === null || l.hwScore === undefined ? '—' : l.hwScore + ' 分') + '</td>' +
        '<td style="text-align:center"><button class="row-edit" data-lesson="' + esc(cn) + '" title="修改本讲学习数据">✎</button></td>' +
        '</tr>';
    }).join('');
  }

  function miniBar(v, c) {
    if (!v) return '<span style="color:#94A3B8">—</span>';
    var col = c || scoreColor(v);
    return '<span class="mini"><span class="mini-track"><i style="width:' + (v * 100).toFixed(0) + '%;background:' + col + '"></i></span>' +
      '<span class="mini-num" style="color:' + col + '">' + (v * 100).toFixed(0) + '%</span></span>';
  }
  function ring(v, color, label) {
    var r = 26, c = 2 * Math.PI * r;
    var val2 = v === null || v === undefined ? 0 : Math.max(0, Math.min(1, v));
    var col = color || (v === null || v === undefined ? '#E2E8F0' : scoreColor(v));
    return '<div class="ring-card">' +
      '<svg width="66" height="66" viewBox="0 0 66 66">' +
      '<circle cx="33" cy="33" r="' + r + '" fill="none" stroke="#E2E8F0" stroke-width="8"/>' +
      '<circle cx="33" cy="33" r="' + r + '" fill="none" stroke="' + col + '" stroke-width="8" stroke-linecap="round" ' +
      'stroke-dasharray="' + (c * val2).toFixed(1) + ' ' + c.toFixed(1) + '" transform="rotate(-90 33 33)"/>' +
      '<text x="33" y="37" text-anchor="middle" font-size="14" font-weight="800" fill="#0F172A">' +
      (v === null || v === undefined ? '—' : Math.round(v * 100)) + '</text>' +
      '</svg><div class="rl">' + esc(label) + '</div></div>';
  }
  function spark(s) {
    var courses = db.statCourses && db.statCourses.length ? db.statCourses : db.courses;
    if (!courses.length) return '<div class="empty-tip">暂无课程</div>';
    var n = courses.length;
    var W = Math.max(300, n * 26), H = 110, bw = Math.min(18, (W - 20) / n - 6);
    var anyProgress = false;
    var bars = courses.map(function (cn, i) {
      var l = s.lessons[cn] || {};
      var h = Math.max(3, (l.progress || 0) / 100 * (H - 34));
      if (l.progress > 0) anyProgress = true;
      var x = 10 + i * ((W - 20) / n) + (((W - 20) / n) - bw) / 2;
      var col = l.effective ? '#14B8A6' : (l.attended ? '#FB923C' : '#E2E8F0');
      return '<rect x="' + x.toFixed(1) + '" y="' + (H - 24 - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) +
        '" rx="4" fill="' + col + '"><title>' + esc(cn) + '\n进度 ' + (l.progress || 0) + '% · 听课 ' + (l.durationMin || 0) + ' 分钟</title></rect>' +
        '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 8) + '" font-size="9.5" fill="' + (cn === lessonScope ? '#3B82F6' : '#94A3B8') +
        '" text-anchor="middle">' + esc(shortName(cn).replace('第', '').replace('讲', '')) + '</text>';
    }).join('');
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="' + H + '" preserveAspectRatio="xMinYMid meet">' +
      '<line x1="10" y1="' + (H - 24) + '" x2="' + (W - 10) + '" y2="' + (H - 24) + '" stroke="#E2E8F0" stroke-width="2"/>' + bars + '</svg>' +
      (anyProgress ? '' : '<div style="text-align:center;font-size:11.5px;color:#94A3B8;margin-top:4px">该学员在所选讲次中暂无学习进度</div>');
  }

  /* =========================================================
   * 数据管理
   * ======================================================= */
  function renderData() {
    var sg = SWB.settings(db);

    // 学情表状态
    $('#rosterSub').textContent = hasRoster()
      ? db.roster.students.length + ' 份档案 · ' + new Date(db.roster.updatedAt).toLocaleString('zh-CN')
      : '尚未导入';
    $('#dataSub').textContent = db.students.length
      ? db.students.length + ' 名学员 · ' + (db.statCourses || []).length + ' 讲正课' +
        ((db.blacklist && db.blacklist.length) ? ' · 已退课 ' + db.blacklist.length + ' 人移出' : '')
      : '尚未导入';

    // 开关
    setSwitch('#swExclude', sg.excludeDrill);
    setSwitch('#swAutoProfile', sg.autoProfile);
    setSwitch('#swOnlyRoster', sg.onlyRoster);
    $('#rowOnlyRoster').style.opacity = hasRoster() ? 1 : .45;

    // 关键词 chips
    $('#excludeChips').innerHTML = (sg.excludeKeywords || []).map(function (k) {
      return '<span class="chip">' + esc(k) + '<button class="chip-x" data-kw="' + esc(k) + '" aria-label="移除">&times;</button></span>';
    }).join('') || '<span style="font-size:12.5px;color:#94A3B8">暂无关键词，所有讲次都会计入统计</span>';

    // 课程分类概览
    var stat = db.statCourses || [], ex = db.excludedCourses || [];
    $('#courseSplit').innerHTML =
      '<div class="cs-box cs-ok"><div class="cs-n">' + stat.length + '</div><div class="cs-t">计入统计</div>' +
      '<div class="cs-l">' + (stat.length ? stat.slice(0, 4).map(function (c) { return esc(lessonTitle(c) || c); }).join('、') + (stat.length > 4 ? ' 等' : '') : '—') + '</div></div>' +
      '<div class="cs-box cs-no"><div class="cs-n">' + ex.length + '</div><div class="cs-t">已剔除</div>' +
      '<div class="cs-l">' + (ex.length ? ex.map(function (c) { return esc(lessonTitle(c) || c); }).slice(0, 4).join('、') : '—') + '</div></div>';

    // 数据源
    renderSourceList('#rosterSourceList', (db.roster && db.roster.sources) || [], '还没有导入学情表');
    renderSourceList('#sourceList', db.sources || [], '还没有导入学习数据');

    // 回填已保存的 GitHub 令牌（仅显示是否已设置，不回显明文全部，避免误读）
    var tk = getToken();
    ghTokenRaw = tk;
    if (tk) $('#ghToken').value = tk.length > 11 ? (tk.slice(0, 6) + '••••••••' + tk.slice(-4)) : tk;
    renderCloudStatus();
  }

  function renderSourceList(sel, list, emptyTxt) {
    var ul = $(sel);
    if (!list.length) { ul.innerHTML = '<li><div class="empty-tip">' + esc(emptyTxt) + '</div></li>'; return; }
    ul.innerHTML = list.map(function (src) {
      var extra = (src.matched !== undefined)
        ? ' · 匹配 ' + src.matched + ' / 未匹配 ' + src.unmatched
        : '';
      return '<li class="source-item">' +
        '<span class="source-ico"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg></span>' +
        '<span class="source-main"><div class="source-name">' + esc(src.name) + '</div>' +
        '<div class="source-meta">' + src.rows + ' 条记录' + extra + ' · ' + new Date(src.time).toLocaleString('zh-CN') + '</div></span>' +
        '</li>';
    }).join('');
  }

  function setSwitch(sel, on) {
    var el = $(sel);
    el.classList.toggle('on', !!on);
    el.dataset.on = on ? '1' : '0';
  }

  /* ---------------- 导入：学情表 ---------------- */
  /** 学情表入库 + 结果展示（文件导入与内置学情表共用） */
  function finishRosterImport(parsed) {
    var r = SWB.mergeRosterInto(db, parsed);
    recompute();
    save();
    renderAll();
    var m = db.rosterMatched || 0;
    var box = $('#rosterResult');
    box.hidden = false;
    box.className = 'import-result';
    var bl = db.blacklist ? db.blacklist.length : 0;
    box.innerHTML = '花名册《' + esc(r.source) + '》共 <b>' + r.total + '</b> 人在读' +
      (r.added ? '，新增 <b>' + r.added + '</b> 名在读学员（此前无学习记录）' : '') + '。<br>' +
      '当前班级在读 <b>' + db.students.length + '</b> 人' +
      (db.students.length ? '，其中 <b>' + m + '</b> 人有学习数据' : '') + '。' +
      (bl ? '<br><b style="color:#E5484D">已自动将 ' + bl + ' 名不在花名册内的学员移出班级数据（见「学员档案」可恢复）。</b>' : '') +
      (parsed.meta && parsed.meta.extra && parsed.meta.extra.length
        ? '<br>额外收录字段：' + esc(parsed.meta.extra.slice(0, 8).join('、')) : '');
    return r;
  }

  /** 载入内置的飞书学情表（170 人档案） */
  function loadRosterSample(silent) {
    if (!window.SWB_ROSTER || !window.SWB_ROSTER.students) { toast('飞书学情表数据不可用'); return; }
    if (!silent && hasRoster() &&
      !confirm('载入飞书学情表会覆盖当前 ' + db.roster.students.length + ' 份学员档案，继续吗？')) return;
    var snapshot = JSON.parse(JSON.stringify(window.SWB_ROSTER));
    finishRosterImport(snapshot);
    if (!silent) toast('飞书学情表已载入');
  }

  function handleRosterFiles(files) {
    var arr = Array.prototype.slice.call(files);
    if (!arr.length) return;
    var f = arr[0];
    if (hasRoster() && !confirm('导入《' + f.name + '》会覆盖当前 ' + db.roster.students.length + ' 份学员档案，继续吗？')) return;

    var fr = new FileReader();
    fr.onload = function (e) {
      var box = $('#rosterResult');
      box.hidden = false;
      try {
        var parsed = SWB.parseRosterWorkbook(new Uint8Array(e.target.result), f.name);
        finishRosterImport(parsed);
        toast('学情表导入成功');
      } catch (err) {
        box.className = 'import-result err';
        box.innerHTML = '学情表导入失败：' + esc(err.message || err) + '<br>请确认表里包含「姓名 / 学员ID / 手机号」中的任意一列。';
      }
    };
    fr.onerror = function () { toast('文件读取失败'); };
    fr.readAsArrayBuffer(f);
  }

  /* ---------------- 导入：学习数据 ---------------- */
  function handleFiles(files) {
    var arr = Array.prototype.slice.call(files);
    if (!arr.length) return;
    // 以本次导入批次作为最新「在读名单基准」：重置花名册，使新表中不存在的学员被判退班并移出班级
    db.homeroom = [];
    var beforeKeys = {};
    db.students.forEach(function (s) { var k = (s.id || '') + '|' + (s.phone || ''); if (k !== '|') beforeKeys[k] = 1; });
    var ok = 0, errs = [], total = { added: 0, updated: 0, newCourses: 0, matched: 0, unmatched: 0 };
    var pending = arr.length;

    arr.forEach(function (f) {
      var fr = new FileReader();
      fr.onload = function (e) {
        try {
          var parsed = SWB.parseWorkbook(new Uint8Array(e.target.result), f.name);
          var r = SWB.mergeInto(db, parsed);
          SWB.recordHomeroom(db, parsed.students);   // 把本次导入记为花名册（在读名单基准）
          total.added += r.added; total.updated += r.updated; total.newCourses += r.newCourses;
          total.matched += r.matched; total.unmatched += r.unmatched;
          ok++;
        } catch (err) {
          errs.push(f.name + '：' + (err.message || err));
        }
        if (--pending === 0) finish();
      };
      fr.onerror = function () { errs.push(f.name + '：读取失败'); if (--pending === 0) finish(); };
      fr.readAsArrayBuffer(f);
    });

    function finish() {
      if (ok) {
        recompute();
        save();
        renderAll();
        var afterKeys = {};
        db.students.forEach(function (s) { var k = (s.id || '') + '|' + (s.phone || ''); if (k !== '|') afterKeys[k] = 1; });
        var removed = 0;
        Object.keys(beforeKeys).forEach(function (k) { if (!afterKeys[k]) removed++; });
      }
      var box = $('#importResult');
      box.hidden = false;
      var matchTxt = hasRoster()
        ? '<br>学情表匹配：<b>' + total.matched + '</b> 人已建档' + (total.unmatched ? '，<b>' + total.unmatched + '</b> 人未匹配' : '')
        : '';
      if (ok && !errs.length) {
        box.className = 'import-result';
        box.innerHTML = '导入成功 <b>' + ok + '</b> 个文件：新增学员 <b>' + total.added + '</b> 人，更新 <b>' +
          total.updated + '</b> 人，新增讲次 <b>' + total.newCourses + '</b> 个。' + matchTxt +
          '<br>当前共 <b>' + db.students.length + '</b> 名学员、<b>' + (db.statCourses || []).length +
          '</b> 讲正课' + ((db.excludedCourses || []).length ? '（另有 ' + db.excludedCourses.length + ' 讲已剔除：习题课/小灶课等）' : '') + '。' +
          '花名册（在读基准）共 <b>' + (db.homeroom ? db.homeroom.length : 0) + '</b> 人' +
          (removed ? '，已自动移出 <b>' + removed + '</b> 名不在新表中的学员（可在「档案」页退班名单恢复）' : '，所有学员均在新表中。');
        toast('导入完成');
      } else if (ok) {
        box.className = 'import-result';
        box.innerHTML = '成功 ' + ok + ' 个文件（新增 ' + total.added + ' / 更新 ' + total.updated +
          '），失败 ' + errs.length + ' 个：<br>' + errs.map(esc).join('<br>') + matchTxt;
      } else {
        box.className = 'import-result err';
        box.innerHTML = '导入失败：<br>' + errs.map(esc).join('<br>');
      }
    }
  }

  /** 载入内置示例数据 */
  function loadSample() {
    if (!window.SWB_SAMPLE || !window.SWB_SAMPLE.students) { toast('示例数据不可用'); return; }
    if (db.students.length && !confirm('载入示例数据会与当前数据合并（相同学员 ID 将覆盖更新），继续吗？')) return;
    var sample = JSON.parse(JSON.stringify(window.SWB_SAMPLE));
    var r = SWB.mergeInto(db, sample);
    recompute();
    save(); renderAll();
    var box = $('#importResult');
    box.hidden = false;
    box.className = 'import-result';
    box.innerHTML = '已载入示例数据：新增学员 <b>' + r.added + '</b> 人，更新 <b>' + r.updated +
      '</b> 人，新增讲次 <b>' + r.newCourses + '</b> 个。<br>当前共 <b>' + db.students.length +
      '</b> 名学员、<b>' + (db.statCourses || []).length + '</b> 讲正课' +
      ((db.excludedCourses || []).length ? '，已自动剔除 <b>' + db.excludedCourses.length + '</b> 讲习题课' : '') + '。';
    toast('示例数据已载入');
  }

  function download(name, content) {
    var blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function exportCSV() {
    if (!db.students.length) { toast('还没有数据可以导出'); return; }
    download('学员学习数据_' + new Date().toISOString().slice(0, 10) + '.csv', SWB.toCSV(db));
    toast('已导出学习数据');
  }
  function exportRosterCSV() {
    if (!(db.archive || []).length) { toast('还没有档案可以导出'); return; }
    download('学员档案_' + new Date().toISOString().slice(0, 10) + '.csv', SWB.toRosterCSV(db));
    toast('已导出学员档案');
  }
  // 导出完整数据库（含手机号明文），用于固化到家长查询页。
  // 注意：此文件仅本地使用，发给管理员后会脱敏为哈希再发布，不会泄露明文。
  function exportDBJSON() {
    if (!db.students.length) { toast('还没有数据可以导出'); return; }
    var payload = JSON.parse(JSON.stringify(db));
    download('学员完整数据_' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(payload, null, 1));
    toast('已导出完整数据（含手机号，请发管理员固化到家长查询页）');
  }

  /* ---------------- 一键同步家长查询页 ---------------- */
  function getToken() { return (localStorage.getItem(GH_TOKEN_KEY) || '').trim(); }

  function saveToken() {
    var v = ($('#ghToken').value || '').trim();
    // 若界面显示的是遮罩串且用户未改动，使用内存镜像中的真实令牌
    var real = (ghTokenRaw && /[•]/.test(v)) ? ghTokenRaw : v;
    if (!real) { localStorage.removeItem(GH_TOKEN_KEY); ghTokenRaw = ''; toast('已清除 GitHub 令牌'); return; }
    localStorage.setItem(GH_TOKEN_KEY, real);
    ghTokenRaw = real;
    toast('GitHub 令牌已保存（仅存本机）');
    // 保存令牌后，若本机还没有数据，自动从云端拉取一次，方便在新设备上直接开用
    if (!db.students.length && !hasRoster()) loadFromCloud(true);
  }

  /* 跨设备更新链接：把令牌做轻混淆后编入 URL，其他设备打开即自动绑定，无需手填令牌 */
  function b64urlEncode(s){ return btoa(unescape(encodeURIComponent(s))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
  function b64urlDecode(s){ s=s.replace(/-/g,'+').replace(/_/g,'/'); while(s.length%4) s+='='; return decodeURIComponent(escape(atob(s))); }
  function xorCrypt(s, salt){ var o=''; for(var i=0;i<s.length;i++) o+=String.fromCharCode(s.charCodeAt(i)^salt.charCodeAt(i%s.length)); return o; }
  function copyText(t){
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t);
    return new Promise(function(res, rej){ try{ var ta=document.createElement('textarea'); ta.value=t; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); res(); }catch(e){ rej(e);} });
  }
  /** 常用设备：生成一条「更新链接」，自带访问凭证，发到其他设备打开即自动绑定令牌 */
  function genSyncLink() {
    var token = getToken();
    if (!token) { toast('本设备尚未绑定令牌，无法生成更新链接'); return; }
    var salt = Math.random().toString(36).slice(2, 10);
    var enc = b64urlEncode(xorCrypt(token, salt));
    var link = location.origin + location.pathname + '?sync=' + encodeURIComponent(salt + '.' + enc);
    var out = $('#syncLinkOut');
    if (out) out.value = link;
    copyText(link).then(function () {
      toast('更新链接已复制，发到其他设备打开即可（含访问凭证，请勿转发他人）');
    }).catch(function () { toast('链接已生成，请手动复制下方文本框内容'); });
  }
  /** 其他设备：打开带 ?sync= 的链接时自动恢复令牌并拉取最新数据 */
  function applySyncFromUrl() {
    var m = location.search.match(/[?&]sync=([^&]+)/);
    if (!m) return false;
    try {
      var raw = decodeURIComponent(m[1]);
      var dot = raw.indexOf('.');
      if (dot < 0) return false;
      var salt = raw.slice(0, dot), enc = raw.slice(dot + 1);
      var token = xorCrypt(b64urlDecode(enc), salt);
      if (!/^(ghp_|github_pat_)/i.test(token)) return false;
      localStorage.setItem(GH_TOKEN_KEY, token);
      ghTokenRaw = token;
      var inp = $('#ghToken');
      if (inp) inp.value = token.length > 11 ? (token.slice(0, 6) + '••••••••' + token.slice(-4)) : token;
      toast('已从更新链接自动绑定令牌，正在拉取最新数据…');
      loadFromCloud(true);
      return true;
    } catch (e) { return false; }
  }

  /* 加密云保险箱：令牌经主口令加密后存进公开仓库，其他设备输同一主口令即自动绑定（口令不落云端） */
  function saveTokenVault() {
    var token = getToken();
    if (!token) { toast('请先在本设备绑定令牌，再保存到保险箱'); return; }
    var p1 = ($('#vaultPass').value || '').trim();
    var p2 = ($('#vaultPass2').value || '').trim();
    if (p1.length < 4) { toast('主口令至少 4 位'); return; }
    if (p1 !== p2) { toast('两次输入的口令不一致'); return; }
    var salt = Math.random().toString(36).slice(2, 12);
    var enc = b64urlEncode(xorCrypt(token, p1 + '|' + salt));
    var payload = { v: 1, algo: 'xor+pass', salt: salt, enc: enc, updatedAt: new Date().toISOString() };
    var content = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
    toast('正在保存到云端保险箱…');
    pushFile(GH_VAULT_FILE, content, 'vault: 更新加密令牌保险箱', token).then(function () {
      if ($('#vaultRemember') && $('#vaultRemember').checked) localStorage.setItem(VAULT_PASS_KEY, p1);
      toast('已保存到云端保险箱，其他设备输入该口令即可绑定');
      renderVaultStatus();
    }).catch(function (e) { toast('保存失败：' + errMsg({ reason: e })); });
  }
  function unlockTokenVault(silent) {
    var p = ($('#vaultPass').value || '').trim() || localStorage.getItem(VAULT_PASS_KEY) || '';
    if (!p) { if (!silent) toast('请输入主口令'); return; }
    if (!silent) toast('正在从云端解锁…');
    ghGetFile(GH_VAULT_FILE, '').then(function (meta) {
      if (!meta || !meta.content) { if (!silent) toast('云端还没有保险箱，请先在常用设备保存'); return; }
      var v;
      try { v = JSON.parse(decodeURIComponent(escape(atob(meta.content)))); }
      catch (e) { if (!silent) toast('保险箱解析失败'); return; }
      if (!v.salt || !v.enc) { if (!silent) toast('保险箱格式异常'); return; }
      var token = xorCrypt(b64urlDecode(v.enc), p + '|' + v.salt);
      if (!/^(ghp_|github_pat_)/i.test(token)) { if (!silent) toast('主口令错误，无法解锁'); return; }
      localStorage.setItem(GH_TOKEN_KEY, token);
      ghTokenRaw = token;
      var inp = $('#ghToken');
      if (inp) inp.value = token.length > 11 ? (token.slice(0, 6) + '••••••••' + token.slice(-4)) : token;
      if ($('#vaultRemember') && $('#vaultRemember').checked) localStorage.setItem(VAULT_PASS_KEY, p);
      toast('已从云端保险箱解锁并绑定令牌' + (silent ? '' : '，可直接更新家长查询'));
      loadFromCloud(true);
      renderVaultStatus();
    }).catch(function (e) { if (!silent) toast('解锁失败：' + errMsg({ reason: e })); });
  }
  function renderVaultStatus() {
    var el = $('#vaultStatus');
    if (!el) return;
    ghGetFile(GH_VAULT_FILE, '').then(function (meta) {
      if (!meta || !meta.content) { el.textContent = '云端保险箱：未创建'; el.className = 'sync-status'; return; }
      var v;
      try { v = JSON.parse(decodeURIComponent(escape(atob(meta.content)))); }
      catch (e) { el.textContent = '保险箱（解析失败）'; return; }
      var when = v.updatedAt ? new Date(v.updatedAt).toLocaleString('zh-CN') : '';
      el.textContent = '云端保险箱：' + when; el.className = 'sync-status ok';
    }).catch(function () { el.textContent = '保险箱状态获取失败'; el.className = 'sync-status'; });
  }
  /** 启动时：本机已记住主口令且未绑令牌，自动从云端解锁 */
  function applyVaultFromStart() {
    var p = localStorage.getItem(VAULT_PASS_KEY);
    if (p && !getToken()) { unlockTokenVault(true); return true; }
    return false;
  }

  function ghHeaders(token) {
    var h = { Accept: 'application/vnd.github+json' };
    // 公开仓库文件可免令牌读取；仅写入（PUT）需要令牌
    if (token) h.Authorization = 'token ' + token;
    return h;
  }
  /** 读取仓库文件（GitHub Contents API），不存在返回 null。token 为空时以匿名身份读取公开文件 */
  function ghGetFile(path, token) {
    var url = GH_API_BASE + '/repos/' + GH_REPO + '/contents/' + path;
    return fetch(url, { headers: ghHeaders(token) }).then(function (r) {
      if (r.status === 404) return null;
      if (!r.ok) return r.json().then(function (j) { throw new Error(j.message || ('HTTP ' + r.status)); });
      return r.json();
    }).then(function (meta) {
      // GitHub Contents API 对 >1MB 文件只返回元数据（encoding:'none'、content 为空）。
      // teacher-db.json 已超 1MB，若不处理会让「从云端加载数据」误判为"云端还没有备份"，
      // 导致本机缓存永远刷不到新数据。优先用 download_url（raw 文本，快），失败再回落 Git Blob API。
      if (meta && !meta.content && (meta.download_url || meta.git_url)) {
        var asBase64 = function (text) {
          meta._rawText = text;   // 原始文本，避免大文件再做 base64 往返
          meta.content = btoa(unescape(encodeURIComponent(text)));
          meta.encoding = 'base64';
          return meta;
        };
        var viaBlob = function () {
          if (!meta.git_url) throw new Error('文件过大且无法读取内容');
          return fetch(meta.git_url, { headers: ghHeaders(token) }).then(function (r) {
            if (!r.ok) return r.json().then(function (j) { throw new Error(j.message || ('HTTP ' + r.status)); });
            return r.json();
          }).then(function (blob) {
            meta.content = blob.content;
            meta.encoding = blob.encoding || 'base64';
            return meta;
          });
        };
        if (meta.download_url) {
          return fetch(meta.download_url).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.text();
          }).then(asBase64).catch(viaBlob);
        }
        return viaBlob();
      }
      return meta;
    });
  }
  /** 写入/更新仓库文件，自动带上 sha（更新需要） */
  function ghPutFile(path, contentBase64, message, token, sha) {
    var url = GH_API_BASE + '/repos/' + GH_REPO + '/contents/' + path;
    var body = { message: message, content: contentBase64 };
    if (sha) body.sha = sha;
    return fetch(url, {
      method: 'PUT',
      headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders(token)),
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) return r.json().then(function (j) { throw new Error(j.message || ('HTTP ' + r.status)); });
      return r.json();
    });
  }
  /** 把文件推送到仓库（先取 sha 再 PUT） */
  function pushFile(path, contentBase64, message, token) {
    return ghGetFile(path, token).then(function (meta) {
      return ghPutFile(path, contentBase64, message, token, meta && meta.sha);
    });
  }

  /**
   * 云端备份脱敏：手机号转为 FNV-1a 哈希（不保留明文），剔除家庭隐私字段。
   * 云端备份的敏感等级与已公开的 students.json 一致（姓名 + 成绩 + phoneHash），
   * 任何设备拉取后仍能正确重建家长查询数据，但无法反推家长手机号或家庭住址。
   */
  function sanitizeDBForCloud(src) {
    var d = JSON.parse(JSON.stringify(src));
    function stripPhone(o) {
      if (!o) return;
      if (o.phone) {
        var h = SWBParent.phoneHash(o.phone);
        o.phoneHash = h || o.phoneHash || '';
        o.phone = '';
      }
    }
    function stripSensitive(o) {
      if (!o) return;
      delete o.guardian; delete o.address; delete o.remark; delete o.followUp;
    }
    (d.students || []).forEach(function (s) { stripPhone(s); stripSensitive(s); });
    (d.roster && d.roster.students || []).forEach(function (s) { stripPhone(s); stripSensitive(s); });
    (d.blacklist || []).forEach(function (s) { stripPhone(s); stripSensitive(s); });
    d.updatedAt = new Date().toISOString();
    return d;
  }

  /** 拉取云端最新备份数据库，作为家长数据生成的基准（防止本机 localStorage 为旧数据导致漏同步）。
   *  云端读取失败或为空时返回 null，调用方回退到本机 db。 */
  function loadCloudDB(token) {
    return ghGetFile(GH_DB_FILE, token).then(function (meta) {
      if (!meta || !meta.content) return null;
      var json = meta._rawText || decodeB64(meta.content);
      var d = JSON.parse(json);
      SWB.refresh(d);
      overlayRosterPhones(d);   // 还原学情表完整手机号，与 build 口径一致
      return d;
    }).catch(function () { return null; });
  }
  function decodeB64(b64) {
    try { return decodeURIComponent(escape(window.atob(String(b64).replace(/\s/g, '')))); }
    catch (e) { return window.atob(String(b64).replace(/\s/g, '')); }
  }
  /** 把本机学员的「老师自定义评语」合并进基准库，保留老师本地批改 */
  function overlayLocalCustomComments(base, local) {
    var byId = {};
    (local.students || []).forEach(function (s) { if (s && s.id) byId[String(s.id)] = s; });
    (base.students || []).forEach(function (s) {
      var l = s && s.id && byId[String(s.id)];
      if (l && l.customComment) s.customComment = l.customComment;
      // 分享图展示课节：本机勾选优先（null 表示恢复默认，也要覆盖旧的云端勾选）
      if (l && Object.prototype.hasOwnProperty.call(l, 'shareCourses')) s.shareCourses = l.shareCourses;
    });
    // 内容配置（老师在本机编辑的模板库）以本机为准：
    // 基准库可能来自云端旧备份（数据量更大时被选中），若不覆盖，本机刚改的
    // 客观评价库 / 评语库 / 阶段知识点会在这里被旧配置冲掉。
    if (local.autoLib) base.autoLib = JSON.parse(JSON.stringify(local.autoLib));
    if (local.commentLib) base.commentLib = JSON.parse(JSON.stringify(local.commentLib));
    if (local.knowledge) base.knowledge = JSON.parse(JSON.stringify(local.knowledge));
    if (local.parentScope) base.parentScope = JSON.parse(JSON.stringify(local.parentScope));
  }

  /** 把当前数据推送到 GitHub：家长查询页 + 云端备份，触发 Pages 重建，家长立即可查 */
  function syncParentData() {
    var token = getToken();
    if (!token) {
      toast('请先在「数据管理」填写 GitHub 访问令牌');
      $$('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.view === 'import'); });
      $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-import'); });
      $('#ghToken').focus();
      return;
    }
    if (!db.students.length && !hasRoster()) { toast('当前没有数据，无法同步'); return; }

    var btn = $('#btnSync');
    btn.disabled = true;
    toast('正在同步到家长查询页与云端备份…');

    loadCloudDB(token).then(function (cloudDb) {
      // 以「数据量更大」的一方为基准：本机为空 homeroom 或旧数据时优先用云端最新备份，
      // 本机已导入更新（如新增讲次）时则用本机，确保家长端始终拿到最新在班数据。
      var localCount = (db.homeroom || []).length || (db.students || []).length;
      var cloudCount = cloudDb ? ((cloudDb.homeroom || []).length || (cloudDb.students || []).length) : 0;
      var buildSource = (cloudDb && cloudCount >= localCount) ? cloudDb : db;
      overlayLocalCustomComments(buildSource, db);

      var payload, content, cloudPayload, cloudContent;
      try {
        payload = SWBParent.build(buildSource, SWB);
        content = btoa(unescape(encodeURIComponent(JSON.stringify(payload, null, 1))));
        cloudPayload = sanitizeDBForCloud(buildSource);   // 云端备份以本次发布的基准为准
        cloudContent = btoa(unescape(encodeURIComponent(JSON.stringify(cloudPayload, null, 1))));
      } catch (e) {
        btn.disabled = false;
        toast('生成失败：' + e.message);
        return;
      }

      var ts = new Date().toISOString();
      var pStudents = pushFile(GH_FILE, content, 'sync: 更新家长查询数据 ' + ts, token);
      var pCloud = ghGetFile(GH_DB_FILE, token).then(function (meta) {
        return ghPutFile(GH_DB_FILE, cloudContent, 'sync: 云端备份 ' + ts, token, meta && meta.sha);
      });

      Promise.allSettled([pStudents, pCloud]).then(function (res) {
        btn.disabled = false;
        var okS = res[0].status === 'fulfilled';
        var okC = res[1].status === 'fulfilled';
        var n = payload.students.length, q = payload._meta.phoneFull, rep = payload._meta.withData;
        var src = (buildSource === cloudDb) ? '（已用云端最新在班数据）' : '';
        if (okS && okC) {
          toast('已同步！' + n + ' 名学员（' + q + ' 人可查，' + rep + ' 人有报告）· 云端已备份' + src);
        } else if (okS) {
          toast('家长查询已更新，但云端备份失败：' + errMsg(res[1]));
        } else if (okC) {
          toast('云端已备份，但家长查询更新失败：' + errMsg(res[0]));
        } else {
          toast('同步失败：' + errMsg(res[0]));
        }
      });
    }).catch(function (e) {
      btn.disabled = false;
      toast('同步失败：' + (e && e.message || e));
    });
  }

  function errMsg(r) {
    var m = r && r.reason && r.reason.message ? r.reason.message : String((r && r.reason) || '');
    if (/401|403/.test(m)) return '令牌无权限，请确认具有该仓库 repo 权限';
    if (/network|Failed to fetch|CORS/i.test(m)) return '网络或跨域被拦截，请检查网络后重试';
    return m;
  }

  /**
   * 把内置飞书学情表（含完整手机号）按 id 补回 db.roster：
   * 云端备份的 roster 手机号常为空/脱敏，导致家长端按手机号查不到孩子。
   * 仅在校验到 roster 手机号缺失时回填，不覆盖已有的完整手机号。
   */
  function overlayRosterPhones(d) {
    if (!window.SWB_ROSTER || !window.SWB_ROSTER.students) return;
    if (!d.roster || !d.roster.students || !d.roster.students.length) {
      d.roster = JSON.parse(JSON.stringify(window.SWB_ROSTER));
      return;
    }
    var full = {};
    window.SWB_ROSTER.students.forEach(function (r) {
      if (r && String(r.phone || '').replace(/\D/g, '').length >= 11) full[String(r.id || r.key)] = r;
    });
    d.roster.students.forEach(function (r) {
      if (!r) return;
      var k = String(r.id || r.key || '');
      var f = full[k];
      if (f && String(r.phone || '').replace(/\D/g, '').length < 11) {
        r.phone = f.phone;
        if (f.grade != null) r.grade = f.grade;
        if (f.school != null) r.school = f.school;
        if (f.gender != null) r.gender = f.gender;
      }
    });
  }

  /**
   * 用内置学情表(SWB_ROSTER, 飞书 Base 快照, 含完整手机号) 回填 db.students[].phone 中
   * 缺失 / 脱敏(含 ****) / 位数不足 的号码，保证「批量复制手机号」永远拿到完整号。
   * 仅在「内置有更完整号码」时覆盖：已有 11 位完整号的绝不改成脱敏号。
   * 用于根治旧缓存(补全前批次)残留掩码号的问题——每次加载自动自愈。
   */
  /**
   * 把内置学情表快照（assets/roster-data.js，飞书最新导��）合并进 db.roster。
   *
   * 背景：db.roster 是本机缓存的学情表副本，可能是旧版本甚至为空（用户从没用过
   * 「导入学情表」时）。而 applyRoster() 的档案匹配依赖 db.roster.students，
   * 于是旧缓存里缺失/脱敏的手机号就补不上——「学员档案」匹配与「复制手机号」都受影响。
   * 这里以内置快照为准做增量合并：
   *   ① 内置有、本地缺/不完整的手机号 → 用内置的完整号覆盖
   *   ② 内置新增的学员 → 补进 db.roster
   *   ③ 本地独有的学员 → 保留不动
   */
  function syncRosterFromBuiltin(d) {
    if (!window.SWB_ROSTER || !window.SWB_ROSTER.students || !window.SWB_ROSTER.students.length) return 0;
    d.roster = d.roster || { students: [], sources: [], updatedAt: null, fields: [] };
    d.roster.students = d.roster.students || [];
    var byKey = {};
    d.roster.students.forEach(function (r) { if (r) byKey[String(r.id || r.key || '')] = r; });
    var n = 0;
    window.SWB_ROSTER.students.forEach(function (br) {
      if (!br) return;
      var k = String(br.id || br.key || '');
      if (!k) return;
      var cur = byKey[k];
      if (!cur) {
        // 内置新增：复制整条档案（不含 lessons，避免带入学习数据）
        var copy = JSON.parse(JSON.stringify(br));
        delete copy.lessons;
        d.roster.students.push(copy);
        byKey[k] = copy;
        n++;
        return;
      }
      // 本地已有：手机号/年级/性别等以内置的完整值为准（仅在本地缺失或不完整时覆盖）
      if (br.phone && String(cur.phone || '').replace(/\D/g, '').length !== 11) {
        cur.phone = br.phone; n++;
      }
      ['grade', 'gender', 'regStatus', 'renewStatus', 'nickname', 'remark'].forEach(function (f) {
        if (!cur[f] && br[f]) cur[f] = br[f];
      });
    });
    return n;
  }

  function repairStudentPhones(d) {
    if (!window.SWB_ROSTER || !window.SWB_ROSTER.students) return 0;
    var full = {};
    window.SWB_ROSTER.students.forEach(function (r) {
      if (r && String(r.phone || '').replace(/\D/g, '').length >= 11) full[String(r.id || r.key)] = r.phone;
    });
    var n = 0;
    (d.students || []).forEach(function (s) {
      if (!s) return;
      if (String(s.phone || '').replace(/\D/g, '').length >= 11) return; // 已有完整号，不动
      var f = full[String(s.id || '')];
      if (f) { s.phone = f; n++; }
    });
    return n;
  }

  /**
   * 自愈：单讲正确率口径统一为「答对 / 作答」。
   * 旧数据里 accuracy 存的是源表的「答对 / 推送题数」（分母含未作答题），
   * 导致同一行里「答对/作答 = 1/1」却显示「正确率 13%」这种自相矛盾。
   * 此处按 quizRight / quizAnswer 重算，与汇总层 stats.accuracy 口径一致。
   */
  function repairLessonAccuracy(d) {
    var n = 0;
    (d.students || []).forEach(function (s) {
      var L = s && s.lessons;
      if (!L) return;
      Object.keys(L).forEach(function (cn) {
        var l = L[cn];
        if (!l) return;
        var ans = +l.quizAnswer || 0, right = +l.quizRight || 0;
        if (ans <= 0) return;                       // 无作答记录，accuracy 保持源表值
        var expect = Math.round(right / ans * 1000) / 10;
        if (l.accuracy !== expect) { l.accuracy = expect; n++; }
      });
    });
    return n;
  }

  /** 从云端拉取数据到本机（跨设备更新）。公开文件免令牌即可读取 */
  function loadFromCloud(silent) {
    var token = getToken();
    if (!silent) toast('正在从云端加载数据…');
    ghGetFile(GH_DB_FILE, token).then(function (meta) {
      if (!meta || !meta.content) {
        if (!silent) toast('云端还没有备份，请先在常用设备点「更新家长查询」');
        return;
      }
      var json;
      try {
        json = JSON.parse(meta._rawText || decodeURIComponent(escape(atob(meta.content))));
      } catch (e) { toast('云端数据解析失败'); return; }

      if (!silent && (db.students.length || hasRoster())) {
        if (!confirm('从云端加载会用最新备份覆盖当前本机数据，继续吗？')) return;
      }
      db = SWB.refresh(json);
      overlayRosterPhones(db); // 补回学情表完整手机号，保证家长端可查询
      repairStudentPhones(db); // 同步自愈主表手机号（防止旧缓存掩码号残留）
      repairLessonAccuracy(db); // 自愈：单讲正确率统一为「答对/作答」
      lessonScope = ''; keyword = ''; filterGrade = ''; filterMatch = ''; archiveKw = ''; archiveFilter = '';
      sortKey = 'score'; sortDir = 'desc'; clearRanges(); rangePanelOpen = false; selectedIds = {};
      clearBatchQuery(false);
      $('#searchInput').value = ''; $('#archiveSearch').value = '';
      save(); renderAll();
      var when = json.updatedAt ? new Date(json.updatedAt).toLocaleString('zh-CN') : '未知时间';
      toast('已从云端加载（备份更新于 ' + when + '）');
      renderCloudStatus();
    }).catch(function (e) {
      // 匿名读取被拒（极少见，公开仓库不会）且本机无令牌时，提示绑定
      if (/401|403/.test((e && e.message) || '') && !token) {
        if (!silent) toast('云端读取被拒，请先绑定令牌或打开更新链接');
        return;
      }
      if (!silent) toast('云端加载失败：' + errMsg({ reason: e }));
    });
  }

  function renderCloudStatus() {
    var el = $('#cloudStatus');
    if (!el) return;
    ghGetFile(GH_DB_FILE, getToken()).then(function (meta) {
      if (!meta || !meta.content) { el.textContent = '云端暂无备份'; el.className = 'sync-status'; return; }
      var json;
      try { json = JSON.parse(decodeURIComponent(escape(atob(meta.content)))); }
      catch (e) { el.textContent = '云端备份（解析失败）'; return; }
      var when = json.updatedAt ? new Date(json.updatedAt).toLocaleString('zh-CN') : '';
      var cnt = (json.students ? json.students.length : 0) + (json.roster && json.roster.students ? json.roster.students.length : 0);
      el.textContent = '云端备份：' + when + ' · ' + cnt + ' 条记录' + (getToken() ? '' : '（未绑定令牌，仅读取）');
      el.className = 'sync-status ok';
    }).catch(function () { el.textContent = '云端状态获取失败'; el.className = 'sync-status'; });
  }

  /* =========================================================
   * 事件绑定
   * ======================================================= */
  function bind() {
    $('#tabs').addEventListener('click', function (e) {
      var btn = e.target.closest('.tab');
      if (!btn) return;
      $$('.tab').forEach(function (t) { t.classList.toggle('active', t === btn); });
      view = btn.dataset.view;
      $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + view); });
      if (view === 'tasks') renderTasks();
    });

    // 讲次筛选
    $('#filterLesson').addEventListener('change', function () { window.__chg = (window.__chg || []); window.__chg.push(this.value); setScope(this.value); });

    // 名单搜索
    var si = $('#searchInput');
    si.addEventListener('input', function () {
      keyword = si.value;
      if (keyword && batchTokens.length) clearBatchQuery(false);
      $('#clearSearch').hidden = !keyword;
      renderStudents();
    });
    $('#clearSearch').addEventListener('click', function () {
      si.value = ''; keyword = ''; $('#clearSearch').hidden = true; renderStudents(); si.focus();
    });

    // 批量查询（ID / 手机号，空格分隔；支持换行 / 逗号）
    $('#btnBatchQuery').addEventListener('click', function () {
      batchPanelOpen = !batchPanelOpen;
      $('#batchQueryPanel').hidden = !batchPanelOpen;
      this.classList.toggle('open', batchPanelOpen);
      this.setAttribute('aria-expanded', batchPanelOpen ? 'true' : 'false');
      var caret = this.querySelector('.caret');
      if (caret) caret.textContent = batchPanelOpen ? '▴' : '▾';
      if (batchPanelOpen) $('#batchQueryInput').focus();
    });
    $('#btnBatchQueryRun').addEventListener('click', runBatchQuery);
    $('#btnBatchQueryClear').addEventListener('click', function () { clearBatchQuery(true); });
    $('#batchQueryInput').addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); runBatchQuery(); }
    });
    // 表头排序：点击带 data-sort 的 <th> 切换 正序 / 倒序 / 取消
    $('#stuHead').addEventListener('click', function (e) {
      var th = e.target.closest('th[data-sort]');
      if (!th) return;
      var k = th.dataset.sort;
      if (sortKey !== k) {
        sortKey = k;
        sortDir = (k === 'name' || k === 'grade') ? 'asc' : 'desc';
      } else if (sortDir === 'desc') {
        sortDir = 'asc';
      } else if (sortDir === 'asc') {
        sortDir = null;
      } else {
        sortDir = (k === 'name' || k === 'grade') ? 'asc' : 'desc';
      }
      renderStudents();
    });
    $('#filterGrade').addEventListener('change', function () { filterGrade = this.value; renderStudents(); });
    $('#filterMatch').addEventListener('change', function () { filterMatch = this.value; renderStudents(); });

    // 指标范围筛选面板
    $('#btnRangeToggle').addEventListener('click', function () {
      rangePanelOpen = !rangePanelOpen;
      this.classList.toggle('open', rangePanelOpen);
      $('#rangePanel').hidden = !rangePanelOpen;
      this.querySelector('.caret').textContent = rangePanelOpen ? '▴' : '▾';
    });
    ['rngListenMin', 'rngListenMax', 'rngAccuracyMin', 'rngAccuracyMax', 'rngHomeworkMin', 'rngHomeworkMax', 'rngScoreMin', 'rngScoreMax'].forEach(function (id) {
      var el = document.getElementById(id);
      el.addEventListener('input', function () {
        readRangesFromUI();
        updateRangeTip();
        renderStudents();
      });
    });
    $('#btnRangeReset').addEventListener('click', function () {
      clearRanges();
      updateRangeTip();
      renderStudents();
    });

    // 表头「全选」：仅作用于当前名单可见行
    $('#stuHead').addEventListener('change', function (e) {
      if (!e.target || e.target.id !== 'checkAll') return;
      var on = e.target.checked;
      $$('#stuBody .row-check').forEach(function (cb) {
        var id = cb.getAttribute('data-id');
        if (on) selectedIds[id] = true; else delete selectedIds[id];
        cb.checked = on;
      });
      syncCheckState();
      updateBatchBar();
    });
    // 行复选框：切换单个学员选中
    $('#stuBody').addEventListener('change', function (e) {
      var cb = e.target.closest && e.target.closest('.row-check');
      if (!cb) return;
      var id = cb.getAttribute('data-id');
      if (cb.checked) selectedIds[id] = true; else delete selectedIds[id];
      syncCheckState();
      updateBatchBar();
    });
    // 批量复制 / 取消选择
    $('#btnCopyPhones').addEventListener('click', function () { batchCopy('phone', '手机号'); });
    $('#btnCopyIds').addEventListener('click', function () { batchCopy('id', 'ID'); });
    $('#btnClearSel').addEventListener('click', function () {
      selectedIds = {};
      renderStudents();
    });

    // 档案搜索
    var ai = $('#archiveSearch');
    ai.addEventListener('input', function () {
      archiveKw = ai.value;
      $('#clearArchiveSearch').hidden = !archiveKw;
      renderArchive();
    });
    $('#clearArchiveSearch').addEventListener('click', function () {
      ai.value = ''; archiveKw = ''; $('#clearArchiveSearch').hidden = true; renderArchive(); ai.focus();
    });
    $('#archiveFilter').addEventListener('change', function () { archiveFilter = this.value; renderArchive(); });
    $('#archiveSort').addEventListener('change', function () { archiveSort = this.value; renderArchive(); });

    // 打开详情
    $('#stuBody').addEventListener('click', function (e) {
      var cp = e.target.closest('.copy-btn');
      if (cp) {
        e.stopPropagation();
        e.preventDefault();
        var txt = cp.getAttribute('data-copy');
        copyText(txt).then(function () {
          cp.classList.add('copied');
          toast('已复制：' + txt);
          setTimeout(function () { cp.classList.remove('copied'); }, 1200);
        }).catch(function () { toast('复制失败，请手动选择复制'); });
        return;
      }
      // 点击复选框 / 复选框所在单元格：仅处理选中，不打开抽屉
      if (e.target.closest('.td-check')) return;
      var tr = e.target.closest('tr[data-id]');
      if (tr) openStudent(tr.dataset.id);
    });
    $('#archiveBody').addEventListener('click', function (e) {
      var rb = e.target.closest('.restore-link');
      if (rb) {
        e.stopPropagation(); e.preventDefault();
        var sid = rb.getAttribute('data-restore');
        var ok = SWB.restoreFromBlacklist(db, sid);
        recompute(); save(); renderAll();
        toast(ok ? '已移出黑名单，恢复至班级数据' : '已加入白名单，后续不再自动拉黑');
        return;
      }
      var cp = e.target.closest('.copy-btn');
      if (cp) {
        e.stopPropagation();
        e.preventDefault();
        var txt = cp.getAttribute('data-copy');
        copyText(txt).then(function () {
          cp.classList.add('copied');
          toast('已复制：' + txt);
          setTimeout(function () { cp.classList.remove('copied'); }, 1200);
        }).catch(function () { toast('复制失败，请手动选择复制'); });
        return;
      }
      var tr = e.target.closest('tr[data-key]');
      if (tr) openArchiveItem(tr.dataset.key);
    });
    $('#alertBody').addEventListener('click', function (e) {
      var cp = e.target.closest('.copy-btn');
      if (cp) {
        e.stopPropagation();
        e.preventDefault();
        var txt = cp.getAttribute('data-copy');
        copyText(txt).then(function () {
          cp.classList.add('copied');
          toast('已复制：' + txt);
          setTimeout(function () { cp.classList.remove('copied'); }, 1200);
        }).catch(function () { toast('复制失败，请手动选择复制'); });
        return;
      }
      var tr = e.target.closest('tr[data-id]');
      if (tr) openStudent(tr.dataset.id);
    });
    $('#rankTop').addEventListener('click', function (e) {
      var li = e.target.closest('.rank-item'); if (li) openStudent(li.dataset.id);
    });
    $('#rankLow').addEventListener('click', function (e) {
      var li = e.target.closest('.rank-item'); if (li) openStudent(li.dataset.id);
    });

    // 抽屉
    $('#drawerClose').addEventListener('click', closeDrawer);
    $('#drawerMask').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#drawer').hidden) closeDrawer();
    });

    // 抽屉内：改名 / 修改学习数据
    $('#drawerContent').addEventListener('click', function (e) {
      if (e.target.closest('#btnShare')) { openShare(); return; }
      if (e.target.closest('#btnRename')) { startRename(); return; }
      if (e.target.closest('#btnSaveCustomComment')) { saveCustomComment(); return; }
      if (e.target.closest('#btnScAll')) {
        $$('#drawerContent [data-sc]').forEach(function (cb) { cb.checked = true; }); updateShareCourseCount(); return;
      }
      if (e.target.closest('#btnScNone')) {
        $$('#drawerContent [data-sc]').forEach(function (cb) { cb.checked = false; }); updateShareCourseCount(); return;
      }
      if (e.target.closest('#btnScDefault')) {
        $$('#drawerContent [data-sc]').forEach(function (cb) { cb.checked = true; }); updateShareCourseCount(); return;
      }
      if (e.target.closest('#btnSaveShareCourses')) { saveShareCourses(); return; }
      var ed = e.target.closest('.row-edit');
      if (ed) openLessonEditor(ed.dataset.lesson, currentDrawer && currentDrawer.student);
    });
    $('#drawerContent').addEventListener('change', function (e) {
      if (e.target.closest('[data-sc]')) updateShareCourseCount();
    });

    // 示例数据
    $('#btnDemo').addEventListener('click', loadSample);
    document.querySelector('main').addEventListener('click', function (e) {
      if (e.target.closest('[data-demo]')) loadSample();
      if (e.target.closest('[data-goto-import]')) $('.tab[data-view="import"]').click();
    });
    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-show-drill]')) {
        SWB.settings(db).excludeDrill = false;
        recompute(); save(); renderAll();
        toast('已把习题课/小灶课纳入统计，可在「数据管理」里改回来');
      }
    });

    // 导入：学习数据
    $('#btnPickFile').addEventListener('click', function () { $('#fileInput').click(); });
    $('#btnImport').addEventListener('click', function () { $('#fileInput').click(); });
    $('#fileInput').addEventListener('change', function () { handleFiles(this.files); this.value = ''; });
    bindDropzone('#dropzone', handleFiles);

    // 导入：学情表
    $('#btnPickRoster').addEventListener('click', function () { $('#rosterInput').click(); });
    $('#rosterInput').addEventListener('change', function () { handleRosterFiles(this.files); this.value = ''; });
    bindDropzone('#rosterDrop', handleRosterFiles);
    $('#btnLoadRoster').addEventListener('click', function () { loadRosterSample(false); });

    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    // 统计设置
    $('#swExclude').addEventListener('click', function () {
      SWB.settings(db).excludeDrill = !SWB.settings(db).excludeDrill;
      recompute(); save(); renderAll();
      toast(SWB.settings(db).excludeDrill ? '已剔除习题课/小灶课' : '已恢复统计习题课/小灶课');
    });
    $('#swAutoProfile').addEventListener('click', function () {
      SWB.settings(db).autoProfile = !SWB.settings(db).autoProfile;
      recompute(); save(); renderAll();
    });
    $('#swOnlyRoster').addEventListener('click', function () {
      var sg = SWB.settings(db);
      sg.onlyRoster = !sg.onlyRoster;
      filterMatch = (sg.onlyRoster && hasRoster()) ? 'yes' : '';
      recompute(); save(); renderAll();
    });
    $('#btnAddExclude').addEventListener('click', addExclude);
    $('#excludeInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') addExclude(); });
    $('#excludeChips').addEventListener('click', function (e) {
      var b = e.target.closest('.chip-x');
      if (!b) return;
      var sg = SWB.settings(db);
      sg.excludeKeywords = sg.excludeKeywords.filter(function (k) { return k !== b.dataset.kw; });
      if (!sg.excludeKeywords.length) sg.excludeKeywords = [];
      recompute(); save(); renderAll();
    });

    // 导出 / 同步 / 清空
    $('#btnExport').addEventListener('click', exportCSV);
    $('#btnExportDB').addEventListener('click', exportDBJSON);
    $('#btnSync').addEventListener('click', syncParentData);
    $('#btnLoadCloud').addEventListener('click', function () { loadFromCloud(false); });
    $('#btnGenLink').addEventListener('click', genSyncLink);
    $('#btnSaveVault').addEventListener('click', saveTokenVault);
    $('#btnUnlockVault').addEventListener('click', function () { unlockTokenVault(false); });
    $('#btnSaveToken').addEventListener('click', saveToken);
    $('#ghToken').addEventListener('input', function () { ghTokenRaw = this.value; });
    $('#btnClear').addEventListener('click', function () {
      if (!db.students.length && !hasRoster()) { toast('当前没有数据'); return; }
      if (!confirm('确定清空全部数据吗？包含 ' + db.students.length + ' 名学员与 ' +
        (hasRoster() ? db.roster.students.length + ' 份档案' : '0 份档案') + '，此操作不可撤销。')) return;
      db = SWB.refresh(SWB.emptyDB());
      lessonScope = ''; keyword = ''; filterGrade = ''; filterMatch = ''; archiveKw = ''; archiveFilter = '';
      sortKey = 'score'; sortDir = 'desc'; clearRanges(); rangePanelOpen = false; selectedIds = {};
      clearBatchQuery(false);
      $('#searchInput').value = ''; $('#archiveSearch').value = '';
      save(); renderAll();
      toast('已清空数据');
    });

    // 学习数据编辑浮层
    $('#editClose').addEventListener('click', closeEditModal);
    $('#editMask').addEventListener('click', closeEditModal);
    $('#editBody').addEventListener('click', function (e) {
      if (e.target.closest('#editSave')) saveLesson();
      else if (e.target.closest('#editCancel')) closeEditModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#editModal').hidden) closeEditModal();
    });

    // 学习情况分享图
    $('#shareOpts').addEventListener('change', function () { drawShareImage(); });
    $('#shareChips').addEventListener('change', function () { drawShareImage(); });
    $('#shareDownload').addEventListener('click', shareDownload);
    $('#shareClose').addEventListener('click', closeShare);
    $('#shareMask').addEventListener('click', closeShare);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#shareModal').hidden) closeShare();
    });

    // 阶段知识点配置
    $('#btnOpenKnowledge').addEventListener('click', openKnowledge);
    $('#knSave').addEventListener('click', saveKnowledge);
    $('#knClose').addEventListener('click', closeKnowledge);
    $('#knClose2').addEventListener('click', closeKnowledge);
    $('#knMask').addEventListener('click', closeKnowledge);
    // 阶段知识点：新增阶段
    $('#knAdd').addEventListener('click', function () {
      syncKnDraft();
      knowledgeStageDraft.push({ name: '', lessons: [], points: [] });
      renderKnStages(); renderKnPreview();
      var list = $('#knList'); if (list) list.scrollTop = list.scrollHeight;
    });
    // 阶段名 / 知识点输入 -> 实时预览
    $('#knList').addEventListener('input', function (e) {
      if (e.target.closest('.kn-stage-name') || e.target.classList.contains('kn-input')) renderKnPreview();
    });
    // 勾选课节 -> 更新计数 + 预览（不重建列表，保留滚动位置）
    $('#knList').addEventListener('change', function (e) {
      if (e.target.classList.contains('lesson-box')) {
        var card = e.target.closest('.kn-stage');
        var b = card.querySelector('.kn-stage-count b');
        if (b) b.textContent = card.querySelectorAll('.lesson-box:checked').length;
        var lbl = e.target.closest('.lesson-chk');
        if (lbl) lbl.classList.toggle('on', e.target.checked);
        renderKnPreview();
      }
    });
    // 删除阶段
    $('#knList').addEventListener('click', function (e) {
      var del = e.target.closest('.kn-stage-del');
      if (del) {
        var i = parseInt(del.getAttribute('data-del'), 10);
        syncKnDraft();
        if (!isNaN(i) && knowledgeStageDraft[i]) { knowledgeStageDraft.splice(i, 1); renderKnStages(); renderKnPreview(); }
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#knModal').hidden) closeKnowledge();
    });

    // 评语库管理
    $('#btnOpenCommentLib').addEventListener('click', openCommentLib);
    $('#btnOpenScope').addEventListener('click', openScope);
    $('#scopeSave').addEventListener('click', saveScope);
    $('#scopeClose').addEventListener('click', closeScope);
    $('#scopeClose2').addEventListener('click', closeScope);
    $('#scopeMask').addEventListener('click', closeScope);
    $('#scopeAll').addEventListener('click', function () { $$('#scopeList .scope-cb').forEach(function (cb) { cb.checked = true; }); });
    $('#scopeNone').addEventListener('click', function () { $$('#scopeList .scope-cb').forEach(function (cb) { cb.checked = false; }); });
    $('#clAdd').addEventListener('click', addCommentTemplate);
    $('#clSave').addEventListener('click', saveCommentLib);
    $('#clClose').addEventListener('click', closeCommentLib);
    $('#clClose2').addEventListener('click', closeCommentLib);
    $('#clMask').addEventListener('click', closeCommentLib);
    $('#clList').addEventListener('click', function (e) {
      var del = e.target.closest('.cl-del');
      if (!del) return;
      var i = parseInt(del.getAttribute('data-del'), 10);
      var lib = (db.commentLib && db.commentLib.length) ? db.commentLib.slice() : defaultCommentLib().slice();
      lib.splice(i, 1);
      db.commentLib = lib;
      renderCommentLibList();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#clModal').hidden) closeCommentLib();
    });

    // 客观评价库管理
    $('#btnOpenAutoLib').addEventListener('click', openAutoLib);
    $('#alSave').addEventListener('click', saveAutoLib);
    $('#alReset').addEventListener('click', resetAutoLib);
    $('#alClose').addEventListener('click', closeAutoLib);
    $('#alClose2').addEventListener('click', closeAutoLib);
    $('#alMask').addEventListener('click', closeAutoLib);
    $('#alBody').addEventListener('click', function (e) {
      // 删除某维度下的一行
      var del = e.target.closest('.cl-del');
      if (del) {
        var group = del.closest('.al-group');
        var i = parseInt(del.getAttribute('data-del'), 10);
        var rows = group.querySelectorAll('.al-row');
        if (rows[i]) rows[i].remove();
        db.autoLib = readAutoLibFromDom(true);   // 保留未填写的草稿行，避免行数错乱
        renderAutoLibList();
        return;
      }
      // 在某维度下新增一行
      var add = e.target.closest('[data-add]');
      if (add) {
        var key = add.getAttribute('data-add');
        var lib2 = readAutoLibFromDom(true);
        if (!lib2[key]) lib2[key] = [];
        lib2[key].push({ min: 0, max: 100, text: '' });
        db.autoLib = lib2;
        renderAutoLibList();
        return;
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#alModal').hidden) closeAutoLib();
    });

    /* ---------------- 教学日历 / 每日教学任务 ---------------- */
    $('#btnImportSchedule').addEventListener('click', function () { $('#scheduleInput').click(); });
    $('#scheduleInput').addEventListener('change', function () { importScheduleFile(this.files); this.value = ''; });
    $('#btnSampleSchedule').addEventListener('click', loadSampleSchedule);
    $('#btnAddClass').addEventListener('click', openAddClassModal);
    $('#taskPrev').addEventListener('click', taskPrevMonth);
    $('#taskNext').addEventListener('click', taskNextMonth);
    $('#taskToday').addEventListener('click', taskThisMonth);
    $('#taskCalendar').addEventListener('click', function (e) {
      var cell = e.target.closest('.cal-cell');
      if (!cell || !cell.dataset.date) return;
      openDayModal(cell.dataset.date);
    });
    $('#dayModalClose').addEventListener('click', closeDayModal);
    $('#dayModalMask').addEventListener('click', closeDayModal);
    $('#dayTodoAdd').addEventListener('click', addTodo);
    $('#dayTodoInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') addTodo(); });
    $('#dayModalTodos').addEventListener('click', function (e) {
      var chk = e.target.closest('.day-todo-chk');
      if (chk) { toggleTodo(chk.dataset.tid); return; }
      var del = e.target.closest('.day-todo-del');
      if (del) { delTodo(del.dataset.tid); return; }
    });
    $('#dayModalSched').addEventListener('click', function (e) {
      var ed = e.target.closest('.day-cls-edit');
      if (ed) { openEditClass(ed.dataset.kind, ed.dataset.id); return; }
      var dl = e.target.closest('.day-cls-del');
      if (dl) { ecTarget = { kind: dl.dataset.kind, id: dl.dataset.id }; deleteEditClass(); return; }
    });
    $('#ecClose').addEventListener('click', closeEditClass);
    $('#ecMask').addEventListener('click', closeEditClass);
    $('#ecSave').addEventListener('click', saveEditClass);
    $('#ecDelete').addEventListener('click', deleteEditClass);
    $('#addClassClose').addEventListener('click', closeAddClassModal);
    $('#addClassMask').addEventListener('click', closeAddClassModal);
    $('#addClassSubmit').addEventListener('click', addClassSubmit);
    $('#btnClearSchedule').addEventListener('click', clearScheduleAll);
    $('#lpClose').addEventListener('click', closeLessonPreview);
    $('#lpMask').addEventListener('click', closeLessonPreview);
    $('#lpApplyTime').addEventListener('click', applyPreviewTime);
    $('#lpConfirm').addEventListener('click', confirmLessonImport);
    $('#lpAddRow').addEventListener('click', function () {
      syncPreviewFromDom();
      lpRows.push({ date: todayKey(), time: ($('#lpTime').value || '').trim(), subject: '' });
      renderLessonPreview();
    });
    $('#lpList').addEventListener('click', function (e) {
      var del = e.target.closest('.lp-del');
      if (!del) return;
      syncPreviewFromDom();
      lpRows.splice(+del.dataset.i, 1);
      renderLessonPreview();
    });

    // 点击弹层空白处（容器本身，非卡片内容）即关闭
    bindModalBlankClose([
      ['#addClassModal', closeAddClassModal],
      ['#dayModal', closeDayModal],
      ['#lpModal', closeLessonPreview],
      ['#ecModal', closeEditClass],
      ['#editModal', closeEditModal]
    ]);
  }

  function addExclude() {
    var input = $('#excludeInput');
    var v = (input.value || '').trim();
    if (!v) return;
    var sg = SWB.settings(db);
    if (sg.excludeKeywords.indexOf(v) === -1) sg.excludeKeywords.push(v);
    input.value = '';
    recompute(); save(); renderAll();
    toast('已加入剔除关键词：' + v);
  }

  /* 点击弹层空白处关闭：仅当点击目标是弹层容器本身（而非卡片内容）时关闭 */
  function bindModalBlankClose(pairs) {
    pairs.forEach(function (p) {
      var modal = $(p[0]);
      if (!modal) return;
      modal.addEventListener('mousedown', function (e) {
        if (e.target !== modal) return;          // 点在卡片内部，不关
        modal._blankDown = true;
      });
      modal.addEventListener('mouseup', function (e) {
        if (e.target === modal && modal._blankDown) p[1]();  // 按下与抬起都在空白处才关
        modal._blankDown = false;
      });
      modal.addEventListener('mouseleave', function () { modal._blankDown = false; });
    });
  }

  function bindDropzone(sel, handler) {
    var dz = $(sel);
    ['dragenter', 'dragover'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('over'); });
    });
    dz.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files.length) handler(e.dataTransfer.files);
    });
  }

  /* ---------------- 下拉框宽度贴合选中项（field-sizing 的 JS 兜底，兼容 Safari） ---------------- */
  var _fitCtx = document.createElement('canvas').getContext('2d');
  function fitSelectWidth(sel){
    var opt = sel.options[sel.selectedIndex];
    if (!opt) return;
    var cs = getComputedStyle(sel);
    _fitCtx.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    var padL = parseFloat(cs.paddingLeft) || 0;
    var padR = parseFloat(cs.paddingRight) || 0;
    var bd = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
    var w = Math.ceil(_fitCtx.measureText(opt.text).width + padL + padR + bd + 4);
    var max = parseFloat(cs.maxWidth);
    if (max > 0) w = Math.min(w, max);
    var min = parseFloat(cs.minWidth);
    if (min > 0) w = Math.max(w, min);
    sel.style.width = w + 'px';
  }
  function fitAllSelects(){
    document.querySelectorAll('.filters select, .scope-bar select').forEach(fitSelectWidth);
  }
  document.addEventListener('change', function (e) {
    if (e.target && e.target.tagName === 'SELECT' &&
        (e.target.closest('.filters') || e.target.closest('.scope-bar'))) {
      fitSelectWidth(e.target);
    }
  });
  // 学员表/筛选器由 JS 异步重渲染，监听 DOM 变化后重算
  new MutationObserver(function(){ fitAllSelects(); })
    .observe(document.body, { childList: true, subtree: true });

  /* =========================================================
   * 每日教学任务 / 教学日历
   * ======================================================= */
  /* 语义配色：课程统一橙、待办统一红（待办色由 styles.css 的 --cal-todo-c 承担） */
  var CLS_COLOR = '#F2994A';   // 课程
  var taskYear, taskMonth;     // 当前查看的年月（month 为 0-based）
  var taskPickDate = null;     // 当前打开的日期 YYYY-MM-DD

  function ensureTasksDefaults() {
    if (!db.schedule) db.schedule = [];
    if (!db.dated) db.dated = [];
    if (!db.todos) db.todos = {};
  }
  function datedForDate(key) {
    return (db.dated || []).filter(function (e) { return e.date === key; })
      .sort(function (a, b) { return (a.time || '').localeCompare(b.time || ''); });
  }
  function dayClasses(key, wd) {
    return datedForDate(key).concat(scheduleForWeekday(wd))
      .sort(function (a, b) { return (a.time || '').localeCompare(b.time || ''); });
  }
  function dateKey(y, m, d) {
    return y + '-' + (m < 10 ? '0' + m : m) + '-' + (d < 10 ? '0' + d : d);
  }
  function todayKey() {
    var t = new Date();
    return dateKey(t.getFullYear(), t.getMonth() + 1, t.getDate());
  }
  function fmtCNDate(y, m, d) { return y + '年' + m + '月' + d + '日'; }
  function weekdayLabel(wd) { return ['一', '二', '三', '四', '五', '六', '日'][wd - 1]; }
  function parseWeekday(s) {
    s = String(s == null ? '' : s).trim();
    if (!s) return null;
    var cn = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7, '7': 7 };
    var ch = s.replace(/[周礼拜]/g, '');
    if (cn[ch] !== undefined) return cn[ch];
    var m = s.match(/[1-7]/);
    if (m) return parseInt(m[0], 10);
    return null;
  }
  function scheduleForWeekday(wd) {
    return (db.schedule || []).filter(function (e) { return e.weekday === wd; })
      .sort(function (a, b) { return (a.time || '').localeCompare(b.time || ''); });
  }

  function renderTasks() {
    ensureTasksDefaults();
    var box = $('#taskCalendar');
    if (!box) return;
    if (taskYear === undefined) { var t0 = new Date(); taskYear = t0.getFullYear(); taskMonth = t0.getMonth(); }
    var y = taskYear, m = taskMonth;
    var lbl = $('#taskMonthLabel'); if (lbl) lbl.textContent = y + '年' + (m + 1) + '月';

    var first = new Date(y, m, 1);
    var startWd = (first.getDay() + 6) % 7;                 // 周一为 0
    var start = new Date(y, m, 1 - startWd);                // 首个格子（可能属上月）
    var tk = todayKey();
    var html = '';
    for (var i = 0; i < 42; i++) {
      var dt = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      var d = dt.getDate();
      var wd = (dt.getDay() + 6) % 7 + 1;                    // 1..7（周一..周日）
      var out = dt.getMonth() !== m;
      var key = dateKey(dt.getFullYear(), dt.getMonth() + 1, d);
      var isToday = key === tk;
      var cls = 'cal-cell' + (out ? ' out' : '') + (isToday ? ' today' : '');
      var inner = '<div class="cal-date">' + d + (isToday ? '<span class="cal-today-badge">今天</span>' : '') + '</div>';
      var sched = dayClasses(key, wd);
      if (sched.length) {
        inner += '<div class="cal-sched">';
        for (var si = 0; si < Math.min(sched.length, 3); si++) {
          var e = sched[si];
          inner += '<div class="cal-cls' + (e.date ? ' dated' : '') + '" title="' + esc((e.time ? e.time + ' ' : '') + (e.subject || '')) + '" style="--c:' + CLS_COLOR + '"><span class="cal-cls-time">' + esc(e.time || '') + '</span><span class="cal-cls-sub">' + esc(e.subject || '') + '</span></div>';
        }
        if (sched.length > 3) inner += '<div class="cal-more">+' + (sched.length - 3) + ' 节</div>';
        inner += '</div>';
      }
      var todos = db.todos[key] || [];
      if (todos.length) {
        inner += '<div class="cal-todos">';
        for (var ti = 0; ti < Math.min(todos.length, 3); ti++) {
          inner += '<div class="cal-todo' + (todos[ti].done ? ' done' : '') + '">' + (todos[ti].done ? '✓ ' : '○ ') + esc(todos[ti].text) + '</div>';
        }
        if (todos.length > 3) inner += '<div class="cal-more">+' + (todos.length - 3) + ' 项待办</div>';
        inner += '</div>';
      }
      inner += '<div class="cal-add">＋</div>';
      html += '<div class="' + cls + '" data-date="' + key + '">' + inner + '</div>';
    }
    box.innerHTML = html;

    var sum = $('#taskSummary');
    if (sum) {
      var totalCls = (db.schedule || []).length;
      var totalDated = (db.dated || []).length;
      var pending = 0;
      Object.keys(db.todos).forEach(function (k) {
        (db.todos[k] || []).forEach(function (t) { if (!t.done) pending++; });
      });
      sum.innerHTML = '单次课 <b>' + totalDated + '</b> 节 · 固定排课 <b>' + totalCls +
        '</b> 节（按星期循环） · 待办未完成 <b>' + pending + '</b> 项';
    }
  }

  function openDayModal(key) {
    ensureTasksDefaults();
    taskPickDate = key;
    var p = key.split('-');
    var dtObj = new Date(+p[0], +p[1] - 1, +p[2]);
    var wd = (dtObj.getDay() + 6) % 7 + 1;
    var dh = $('#dayModalDate');
    if (dh) dh.textContent = fmtCNDate(+p[0], +p[1], +p[2]) + ' · 周' + weekdayLabel(wd);
    var sched = dayClasses(key, wd);
    var sh = $('#dayModalSched');
    if (sh) {
      sh.innerHTML = sched.length ? sched.map(function (e) {
        var isDated = !!e.date;
        var kind = isDated ? 'dated' : 'schedule';
        return '<div class="day-cls" style="--c:' + CLS_COLOR + '">' +
          '<span class="day-cls-time">' + esc(e.time || '') + '</span>' +
          '<b>' + esc(e.subject || '') + '</b>' +
          (isDated ? '<span class="day-cls-tag">单次</span>' : '<span class="day-cls-tag">固定</span>') +
          (e.content ? '<span class="day-cls-content">' + esc(e.content) + '</span>' : '') +
          '<span class="day-cls-ops">' +
            '<button class="day-cls-edit" data-kind="' + kind + '" data-id="' + e.id + '" title="编辑">✎</button>' +
            '<button class="day-cls-del" data-kind="' + kind + '" data-id="' + e.id + '" title="删除">×</button>' +
          '</span>' +
        '</div>';
      }).join('') : '<div class="day-empty">当天没有排课，可在下方添加待办</div>';
    }
    renderDayTodos();
    $('#dayModal').hidden = false;
    $('#dayModalMask').hidden = false;
  }
  function renderDayTodos() {
    var list = (db.todos[taskPickDate] || []);
    var box = $('#dayModalTodos');
    if (!box) return;
    if (!list.length) { box.innerHTML = '<div class="day-empty">还没有待办，下面添加一条吧</div>'; return; }
    var h = '';
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      h += '<div class="day-todo' + (t.done ? ' done' : '') + '" data-tid="' + t.id + '">' +
        '<input type="checkbox" class="day-todo-chk" data-tid="' + t.id + '"' + (t.done ? ' checked' : '') + ' />' +
        '<span class="day-todo-text">' + esc(t.text) + '</span>' +
        '<button class="day-todo-del" data-tid="' + t.id + '" title="删除">×</button>' +
        '</div>';
    }
    box.innerHTML = h;
  }
  function addTodo() {
    if (!taskPickDate) return;
    var inp = $('#dayTodoInput');
    var text = (inp.value || '').trim();
    if (!text) { toast('请输入待办内容'); return; }
    db.todos[taskPickDate] = db.todos[taskPickDate] || [];
    db.todos[taskPickDate].push({ id: 't' + Date.now() + Math.floor(Math.random() * 1000), text: text, done: false, createdAt: new Date().toISOString() });
    inp.value = '';
    save(); renderDayTodos(); renderTasks();
  }
  function toggleTodo(tid) {
    if (!taskPickDate) return;
    var list = db.todos[taskPickDate] || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === tid) { list[i].done = !list[i].done; break; }
    }
    save(); renderDayTodos(); renderTasks();
  }
  function delTodo(tid) {
    if (!taskPickDate) return;
    db.todos[taskPickDate] = (db.todos[taskPickDate] || []).filter(function (x) { return x.id !== tid; });
    if (!db.todos[taskPickDate].length) delete db.todos[taskPickDate];
    save(); renderDayTodos(); renderTasks();
  }
  function closeDayModal() { $('#dayModal').hidden = true; $('#dayModalMask').hidden = true; taskPickDate = null; }

  /* ---------------- 课程编辑 / 删除 ---------------- */
  function findClass(kind, id) {
    var arr = kind === 'dated' ? (db.dated || []) : (db.schedule || []);
    return arr.filter(function (e) { return e.id === id; })[0] || null;
  }
  function openEditClass(kind, id) {
    var entry = findClass(kind, id);
    if (!entry) return;
    ecTarget = { kind: kind, id: id };
    $('#ecType').textContent = kind === 'dated' ? '单次课' : '固定排课';
    if (kind === 'dated') {
      $('#ecRowDate').hidden = false; $('#ecRowWeekday').hidden = true;
      $('#ecDate').value = entry.date || '';
    } else {
      $('#ecRowDate').hidden = true; $('#ecRowWeekday').hidden = false;
      $('#ecWeekday').value = String(entry.weekday);
    }
    $('#ecTime').value = entry.time || '';
    $('#ecSubject').value = entry.subject || '';
    $('#ecContent').value = entry.content || '';
    $('#ecModal').hidden = false; $('#ecMask').hidden = false;
  }
  function closeEditClass() {
    $('#ecModal').hidden = true; $('#ecMask').hidden = true;
    ecTarget = { kind: null, id: null };
  }
  function saveEditClass() {
    var kind = ecTarget.kind, id = ecTarget.id;
    if (!kind || !id) return;
    var subject = ($('#ecSubject').value || '').trim();
    if (!subject) { toast('请输入课程名称'); return; }
    var entry = findClass(kind, id);
    if (!entry) { closeEditClass(); return; }
    if (kind === 'dated') {
      var d = ($('#ecDate').value || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { toast('请填写有效日期'); return; }
      entry.date = d;
    } else {
      entry.weekday = parseInt($('#ecWeekday').value, 10);
    }
    entry.time = ($('#ecTime').value || '').trim();
    entry.subject = subject;
    entry.content = ($('#ecContent').value || '').trim();
    ensureTasksDefaults();
    save();
    closeEditClass();
    renderTasks();
    if (taskPickDate) openDayModal(taskPickDate);
    toast('已保存');
  }
  function deleteEditClass() {
    var kind = ecTarget.kind, id = ecTarget.id;
    if (!kind || !id) return;
    var msg = kind === 'dated'
      ? '确定删除这节课吗？'
      : '这是「固定排课」（按星期循环），删除后该星期所有日期的此课程都会一并移除，确定吗？';
    if (!confirm(msg)) return;
    if (kind === 'dated') {
      db.dated = (db.dated || []).filter(function (e) { return e.id !== id; });
    } else {
      db.schedule = (db.schedule || []).filter(function (e) { return e.id !== id; });
    }
    save();
    closeEditClass();
    renderTasks();
    if (taskPickDate) openDayModal(taskPickDate);
    toast('已删除');
  }

  function openAddClassModal() {
    $('#addClassModal').hidden = false; $('#addClassMask').hidden = false;
    var t = new Date(); var wd = (t.getDay() + 6) % 7 + 1;
    $('#acWeekday').value = String(wd);
    $('#acTime').value = ''; $('#acSubject').value = ''; $('#acContent').value = '';
  }
  function closeAddClassModal() { $('#addClassModal').hidden = true; $('#addClassMask').hidden = true; }
  function addClassSubmit() {
    var wd = parseInt($('#acWeekday').value, 10);
    var subject = ($('#acSubject').value || '').trim();
    var time = ($('#acTime').value || '').trim();
    var content = ($('#acContent').value || '').trim();
    if (!subject) { toast('请输入课程名称'); return; }
    ensureTasksDefaults();
    db.schedule.push({ id: 'c' + Date.now(), weekday: wd, time: time, subject: subject, content: content, color: CLS_COLOR });
    save(); renderTasks(); closeAddClassModal(); toast('已添加课程');
  }

  function taskPrevMonth() { taskMonth--; if (taskMonth < 0) { taskMonth = 11; taskYear--; } renderTasks(); }
  function taskNextMonth() { taskMonth++; if (taskMonth > 11) { taskMonth = 0; taskYear++; } renderTasks(); }
  function taskThisMonth() { var t = new Date(); taskYear = t.getFullYear(); taskMonth = t.getMonth(); renderTasks(); }

  function parseScheduleWorkbook(data, fileName) {
    var wb = XLSX.read(data, { type: 'array', cellDates: true });
    var ws = wb.Sheets[wb.SheetNames[0]];
    var rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true, blankrows: false });
    if (!rows.length) throw new Error('表格是空的');
    var headerRow = 0, bestScore = -1;
    for (var r = 0; r < Math.min(rows.length, 12); r++) {
      var sc = 0;
      (rows[r] || []).forEach(function (c) {
        var s = String(c == null ? '' : c);
        if (/周|星期|礼拜|天|日|时间|时|课程|科目|内容|主题|节|weekday|time|subject|course|day/i.test(s)) sc++;
      });
      if (sc > bestScore) { bestScore = sc; headerRow = r; }
    }
    var header = rows[headerRow] || [];
    var colWd, colTime, colSub, colContent;
    for (var c = 0; c < header.length; c++) {
      var s = String(header[c] == null ? '' : header[c]);
      if (colWd === undefined && /周|星期|礼拜|天|日|weekday|周几|星期几|星期/i.test(s)) colWd = c;
      else if (colTime === undefined && /时间|时刻|节次|第.*节|time|点/i.test(s)) colTime = c;
      else if (colSub === undefined && /课程|科目|学科|主题|内容|名称|subject|course|课/i.test(s)) colSub = c;
      else if (colContent === undefined && /内容|主题|备注|说明|content|note|备注说明/i.test(s)) colContent = c;
    }
    if (colWd === undefined || colSub === undefined) {
      throw new Error('未能识别「星期 / 课程」列，请确认表头包含这些字段');
    }
    var sched = [], ci = 0;
    for (var i = headerRow + 1; i < rows.length; i++) {
      var row = rows[i] || [];
      var wd = parseWeekday(colWd !== undefined ? row[colWd] : '');
      if (!wd) continue;
      var sub = (colSub !== undefined ? String(row[colSub] == null ? '' : row[colSub]) : '').trim();
      if (!sub) continue;
      var time = (colTime !== undefined ? String(row[colTime] == null ? '' : row[colTime]) : '').trim();
      var content = (colContent !== undefined ? String(row[colContent] == null ? '' : row[colContent]) : '').trim();
      sched.push({ id: 'c' + (ci++), weekday: wd, time: time, subject: sub, content: content, color: CLS_COLOR });
    }
    if (!sched.length) throw new Error('没有读到任何课程排课');
    return { schedule: sched, fileName: fileName };
  }
  function importScheduleFile(files) {
    var arr = Array.prototype.slice.call(files);
    if (!arr.length) return;
    var f = arr[0];
    if (isImageFile(f)) { importScheduleImage(f); return; }
    var fr = new FileReader();
    fr.onload = function (e) {
      try {
        var parsed = parseScheduleWorkbook(new Uint8Array(e.target.result), f.name);
        ensureTasksDefaults();
        db.schedule = parsed.schedule;
        save(); renderTasks();
        var box = $('#scheduleResult');
        box.hidden = false; box.className = 'import-result';
        box.innerHTML = '课程表导入成功：共 <b>' + parsed.schedule.length + '</b> 节固定排课（按星期循环），已生成教学日历。可在「添加课程」里继续补充。';
        toast('课程表已导入');
      } catch (err) {
        var box = $('#scheduleResult');
        box.hidden = false; box.className = 'import-result err';
        box.innerHTML = '课程表导入失败：' + esc(err.message || err);
      }
    };
    fr.onerror = function () { toast('读取失败'); };
    fr.readAsArrayBuffer(f);
  }
  function loadSampleSchedule() {
    ensureTasksDefaults();
    if (db.schedule.length && !confirm('已存在固定排课，示例课表会覆盖现有排课，继续吗？')) return;
    var sample = [
      { weekday: 1, time: '09:00-10:30', subject: '数学提高', content: '第三章 函数' },
      { weekday: 1, time: '15:00-16:30', subject: '英语读写', content: 'Unit 5' },
      { weekday: 2, time: '10:00-11:30', subject: '编程思维', content: '循环与判断' },
      { weekday: 3, time: '09:00-10:30', subject: '数学提高', content: '习题课' },
      { weekday: 3, time: '14:00-15:30', subject: '科学实验', content: '力学' },
      { weekday: 4, time: '16:00-17:30', subject: '英语读写', content: '口语' },
      { weekday: 5, time: '09:00-10:30', subject: '编程思维', content: '项目实战' },
      { weekday: 6, time: '10:00-12:00', subject: '小灶课', content: '难点答疑' }
    ];
    db.schedule = sample.map(function (e, i) {
      return { id: 'c' + Date.now() + i, weekday: e.weekday, time: e.time, subject: e.subject, content: e.content, color: CLS_COLOR };
    });
    save(); renderTasks();
    var box = $('#scheduleResult');
    box.hidden = false; box.className = 'import-result';
    box.innerHTML = '已载入示例课表（' + db.schedule.length + ' 节），可直接预览效果；用「导入课程表」替换为你的真实课表。';
    toast('已载入示例课表');
  }

  /* ---------------- 图片识别导入 / 清空课表 ---------------- */
  var lpRows = [];            // 预览中的行 [{date,time,subject}]
  var ocrLoading = null;      // Tesseract 加载 Promise
  var ecTarget = { kind: null, id: null };   // 当前编辑/删除的目标课程 {kind:'dated'|'schedule', id}

  function assetUrl(p) { return new URL(p, location.href).href; }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = function () { window.Tesseract ? resolve(window.Tesseract) : reject(new Error('引擎异常')); };
      s.onerror = function () { reject(new Error('加载失败')); };
      document.head.appendChild(s);
    });
  }
  function ensureTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (ocrLoading) return ocrLoading;
    // 优先本地，失败再回退 CDN
    ocrLoading = loadScript(assetUrl('vendor/tesseract/tesseract.min.js'))
      .catch(function () {
        return loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
      })
      .catch(function () {
        ocrLoading = null;
        throw new Error('OCR 引擎加载失败，请检查网络后重试');
      });
    return ocrLoading;
  }
  function isImageFile(f) {
    if (!f) return false;
    if (f.type && /^image\//.test(f.type)) return true;
    return /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name || '');
  }
  function collapseCJKSpaces(s) {
    var prev;
    do { prev = s; s = s.replace(/([\u4e00-\u9fff])[ \t]+([\u4e00-\u9fff])/g, '$1$2'); } while (s !== prev);
    return s;
  }
  function parseScheduleImageText(text) {
    var lines = String(text || '').split(/\r?\n/);
    var rows = [];
    for (var li = 0; li < lines.length; li++) {
      var line = lines[li].replace(/[|｜"`'’‘]/g, '').trim();
      if (!line) continue;
      var re = /(\d{4})[-\/.年](\d{1,2})[-\/.月](\d{1,2})/g;
      var ds = [], m;
      while ((m = re.exec(line))) {
        ds.push({
          date: m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2),
          start: m.index, end: m.index + m[0].length
        });
      }
      for (var i = 0; i < ds.length; i++) {
        var seg = line.slice(ds[i].end, i + 1 < ds.length ? ds[i + 1].start : line.length);
        seg = seg.replace(/\s*\d{1,2}\s*$/, '');
        seg = collapseCJKSpaces(seg).replace(/\s+/g, ' ').replace(/\s*[-—]\s*/g, '-').replace(/^\s+|\s+$/g, '');
        if (!seg) continue;
        rows.push({ date: ds[i].date, time: '', subject: seg });
      }
    }
    var seen = {}, uniq = [];
    rows.forEach(function (r) {
      var k = r.date + '|' + r.subject;
      if (seen[k]) return;
      seen[k] = 1; uniq.push(r);
    });
    uniq.sort(function (a, b) { return a.date.localeCompare(b.date); });
    return uniq;
  }
  function importScheduleImage(file) {
    var box = $('#scheduleResult');
    if (box) {
      box.hidden = false; box.className = 'import-result';
      box.innerHTML = '正在加载识别引擎…';
    }
    ensureTesseract().then(function (T) {
      return T.createWorker('chi_sim', 1, {
        workerPath: assetUrl('vendor/tesseract/worker.min.js'),
        corePath: assetUrl('vendor/tesseract/core'),
        langPath: assetUrl('vendor/tessdata'),
        logger: function (m) {
          if (m.status === 'recognizing text') {
            var pct = Math.round(m.progress * 100);
            if (box) box.innerHTML = '正在识别图片中的课程…<b id="ocrPct">' + pct + '%</b>';
          }
        }
      });
    }).then(function (worker) {
      return worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' })
        .then(function () { return worker.recognize(file); })
        .then(
          function (ret) { return worker.terminate().then(function () { return ret; }); },
          function (err) { return worker.terminate().then(function () { throw err; }); }
        );
    }).then(function (ret) {
      var rows = parseScheduleImageText(ret && ret.data ? ret.data.text : '');
      if (!rows.length) throw new Error('没有识别到「日期 + 课程名」的排课信息，请换一张更清晰的课程表图片');
      openLessonPreview(rows);
      if (box) {
        box.hidden = false; box.className = 'import-result';
        box.innerHTML = '识别完成：共 <b>' + rows.length + '</b> 条排课，请在上方弹窗中核对后导入。';
      }
    }).catch(function (err) {
      if (box) { box.hidden = false; box.className = 'import-result err'; box.innerHTML = '图片识别失败：' + esc(err.message || err); }
      toast('图片识别失败');
    });
  }
  function openLessonPreview(rows) {
    lpRows = rows.map(function (r) { return { date: r.date, time: r.time || '', subject: r.subject }; });
    renderLessonPreview();
    $('#lpModal').hidden = false;
    $('#lpMask').hidden = false;
  }
  function closeLessonPreview() {
    $('#lpModal').hidden = true;
    $('#lpMask').hidden = true;
    lpRows = [];
  }
  function renderLessonPreview() {
    var box = $('#lpList');
    if (!box) return;
    var cnt = $('#lpCount'); if (cnt) cnt.textContent = lpRows.length;
    if (!lpRows.length) {
      box.innerHTML = '<div class="day-empty">没有可导入的行，点「＋ 加一行」手动补充</div>';
      return;
    }
    var h = '';
    lpRows.forEach(function (r, i) {
      h += '<div class="lp-row" data-i="' + i + '">' +
        '<input type="date" class="lp-date" value="' + esc(r.date) + '" />' +
        '<input type="text" class="lp-time" value="' + esc(r.time) + '" placeholder="时间" />' +
        '<input type="text" class="lp-sub" value="' + esc(r.subject) + '" placeholder="课程名称" />' +
        '<button class="lp-del" data-i="' + i + '" title="删除">×</button>' +
        '</div>';
    });
    box.innerHTML = h;
  }
  function syncPreviewFromDom() {
    var rows = $('#lpList') ? $('#lpList').querySelectorAll('.lp-row') : [];
    var out = [];
    Array.prototype.forEach.call(rows, function (row) {
      out.push({
        date: row.querySelector('.lp-date').value.trim(),
        time: row.querySelector('.lp-time').value.trim(),
        subject: row.querySelector('.lp-sub').value.trim()
      });
    });
    lpRows = out;
  }
  function applyPreviewTime() {
    syncPreviewFromDom();
    var t = ($('#lpTime').value || '').trim();
    if (!t) { toast('请先填写统一时间'); return; }
    lpRows.forEach(function (r) { r.time = t; });
    renderLessonPreview();
    toast('已应用到全部课程');
  }
  function confirmLessonImport() {
    syncPreviewFromDom();
    var valid = lpRows.filter(function (r) {
      return /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.subject;
    });
    if (!valid.length) { toast('没有有效的排课行'); return; }
    ensureTasksDefaults();
    var seen = {};
    db.dated.forEach(function (e) { seen[e.date + '|' + e.subject] = 1; });
    var added = 0, ci = 0;
    valid.forEach(function (r) {
      var k = r.date + '|' + r.subject;
      if (seen[k]) return;
      seen[k] = 1;
      db.dated.push({
        id: 'd' + Date.now() + (ci++),
        date: r.date,
        time: r.time || '',
        subject: r.subject,
        color: CLS_COLOR
      });
      added++;
    });
    save(); renderTasks(); closeLessonPreview();
    var box = $('#scheduleResult');
    if (box) {
      box.hidden = false; box.className = 'import-result';
      box.innerHTML = '已导入 <b>' + added + '</b> 节单次课，已显示在教学日历中。' + (added < valid.length ? '（重复的日期+课程已自动跳过）' : '');
    }
    toast('已导入 ' + added + ' 节课程');
  }
  function clearScheduleAll() {
    ensureTasksDefaults();
    var n = db.schedule.length + db.dated.length;
    if (!n) { toast('课表已经是空的'); return; }
    if (!confirm('确定清空全部课程吗？\n将删除 ' + db.dated.length + ' 节单次课 + ' + db.schedule.length + ' 节固定排课。\n（待办不会删除）')) return;
    db.schedule = [];
    db.dated = [];
    save(); renderTasks();
    var box = $('#scheduleResult');
    if (box) {
      box.hidden = false; box.className = 'import-result';
      box.innerHTML = '已清空课表：删除了 <b>' + n + '</b> 节课程，待办保留。';
    }
    toast('课表已清空');
  }

  /* ---------------- 启动 ---------------- */
  bind();
  renderAll();
  fitAllSelects();

  // 存量数据自愈并落盘：
  //   ① 单讲正确率统一为「答对/作答」（旧数据为「答对/推送」口径）
  //   ② 学员手机号用内置学情表回填（旧缓存残留缺失/脱敏号）
  // 自愈只改内存，若不落盘则下次刷新又会回到缺号/旧口径，故此处统一 save()
  if (loadRepaired) {
    recompute();
    save();
    renderAll();
  }

  // 若通过「更新链接」打开，先自动绑定令牌并从云端拉取最新数据（其他设备免手填令牌）
  var fromSyncLink = applySyncFromUrl();
  // 若本机已记住主口令且未绑令牌，自动从云端保险箱解锁（其他设备免手填令牌）
  var vaultAuto = applyVaultFromStart();

  // 首次打开且无任何数据：若已绑定令牌（非链接/保险箱场景），优先从云端拉取（跨设备开用）；否则载入示例与飞书学情表
  if (!fromSyncLink && !vaultAuto && !db.roster.students.length && !db.students.length) {
    if (getToken()) {
      loadFromCloud(true);
    } else {
      if (window.SWB_SAMPLE && window.SWB_SAMPLE.students) {
        var s = JSON.parse(JSON.stringify(window.SWB_SAMPLE));
        SWB.mergeInto(db, s);
        recompute();
      }
      loadRosterSample(true);
      toast('已自动载入飞书学情表（170 人）与示例学习数据');
    }
  }
})();
