/* ===========================================================
 * cloud.js —— 账号登录、会话保持与按用户隔离的云端数据存取
 * 依赖：vendor/workbuddy-cloud-sdk.global.js（WorkBuddyCloud 全局）
 * 所有用户数据均通过 users/<uid>/... 与 owner_id=auth.uid() 约束，
 * 前端不自行判断归属，隔离由云端权限（Storage / RLS）强制执行。
 * =========================================================== */
(function () {
  'use strict';

  var PUBLIC_CONFIG = {
    endpoint: 'https://student-workbench.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: 'wbpk_IeITQTfZatFCaqh4YTUegl_mZzUcIejh3xmxGRmEPQ3STHgntDPBP7o'
  };

  var cloud = null;
  var currentSession = null;
  var hooks = { onSignedIn: null, onSignedOut: null };
  var pendingOtp = null;          // { channel:'phone'|'email', recipient, verificationId, isExistingUser }
  var resendTimer = null;
  var resendLeft = 0;

  function $(s) { return document.querySelector(s); }
  function $$(s) { return Array.prototype.slice.call(document.querySelectorAll(s)); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function authErr(e) {
    var m = (e && (e.message || e.msg)) || String(e || '');
    if (/unauthenticated|invalid_grant|登录已过期|请先登录/i.test(m)) return '登录状态已失效，请重新登录';
    if (/429|too many|频率/i.test(m)) return '操作过于频繁，请稍后再试';
    if (/network|fetch|timeout|网络/i.test(m)) return '网络连接失败，请检查网络后重试';
    return m || '操作失败，请重试';
  }
  function setFormMsg(msg, isErr) {
    var el = $('#authMsg');
    if (!el) return;
    el.textContent = msg || '';
    el.className = 'auth-msg' + (msg ? (isErr ? ' err' : ' ok') : '');
    el.hidden = !msg;
  }
  function setBusy(busy, text) {
    $$('#authGate button').forEach(function (b) { b.disabled = busy; });
    var btn = $('#authSubmit');
    if (btn) btn.textContent = text || (busy ? '请稍候…' : '登录 / 注册');
  }
  function displayName(user) {
    if (!user) return '学员工作台';
    var n = user.name || user.nickname || '';
    if (!n && user.phone) n = String(user.phone).replace(/\+?86\s*/, '').replace(/(\d{3})\d{4}(\d{4})/, '$1****$2');
    if (!n && user.email) n = String(user.email).split('@')[0];
    return n || '工作台账号';
  }
  function uidOf(session) {
    return session && session.user && session.user.id ? String(session.user.id) : '';
  }

  /* ---------------- 客户端初始化（单一实例） ---------------- */
  /** 把 SDK 生成的云端请求改走同源 /__cloud 代理；请求 URL、头、体均由 SDK 构造 */
  var resolvingToken = false;
  function proxyFetch(input, init) {
    var raw = typeof input === 'string' ? input : (input && input.url) || String(input);
    var prefix = PUBLIC_CONFIG.endpoint + '/.cloud/';
    if (raw.indexOf(prefix) === 0) {
      var headers = new Headers((init && init.headers) || {});
      headers.delete('Authorization');
      var target = '/__cloud/' + raw.slice(prefix.length);
      var opts = Object.assign({}, init, { headers: headers });
      // 发布平台网关可能自动注入预览鉴权头，这里只把官方 SDK 的会话令牌放到专用头里
      if (resolvingToken || !cloud) return window.fetch(target, opts);
      resolvingToken = true;
      return cloud.auth.getAccessToken().catch(function () { return null; }).then(function (tk) {
        resolvingToken = false;
        if (tk) headers.set('x-swb-token', tk);
        else headers.delete('x-swb-token');
        return window.fetch(target, opts);
      });
    }
    return window.fetch(input, init);
  }
  function ensureCloud() {
    if (cloud) return cloud;
    if (!window.WorkBuddyCloud || !window.WorkBuddyCloud.createWorkBuddyCloud) {
      throw new Error('云服务组件未加载，请刷新页面重试');
    }
    cloud = window.WorkBuddyCloud.createWorkBuddyCloud({
      endpoint: PUBLIC_CONFIG.endpoint,
      oauthRelayBaseUrl: PUBLIC_CONFIG.oauthRelayBaseUrl,
      publishableKey: PUBLIC_CONFIG.publishableKey,
      fetch: proxyFetch
    });
    return cloud;
  }

  /* ---------------- 登录界面显隐 ---------------- */
  function showAuthGate(msg, isErr) {
    var gate = $('#authGate');
    if (gate) gate.hidden = false;
    document.body.classList.add('auth-locked');
    setFormMsg(msg || '', isErr);
  }
  function hideAuthGate() {
    var gate = $('#authGate');
    if (gate) gate.hidden = true;
    document.body.classList.remove('auth-locked');
    setFormMsg('');
  }
  function renderAccount(session) {
    var chip = $('#accountChip');
    if (!chip) return;
    if (!session || !session.user) { chip.hidden = true; return; }
    chip.hidden = false;
    var nameEl = $('#accountName');
    if (nameEl) nameEl.textContent = displayName(session.user);
  }
  function updateSendButton() {
    var btn = $('#authSendCode');
    if (!btn) return;
    if (resendLeft > 0) {
      btn.disabled = true;
      btn.textContent = resendLeft + ' 秒后重发';
    } else {
      btn.disabled = false;
      btn.textContent = '获取验证码';
    }
  }
  function startResendCountdown() {
    if (resendTimer) clearInterval(resendTimer);
    resendLeft = 60;
    updateSendButton();
    resendTimer = setInterval(function () {
      resendLeft--;
      updateSendButton();
      if (resendLeft <= 0) { clearInterval(resendTimer); resendTimer = null; }
    }, 1000);
  }
  function clearPending() {
    pendingOtp = null;
    if (resendTimer) { clearInterval(resendTimer); resendTimer = null; }
    resendLeft = 0;
    updateSendButton();
  }
  function activeChannel() {
    var tab = $('#authGate .auth-tab.active');
    return tab ? tab.dataset.channel : 'phone';
  }
  function currentRecipient() {
    return activeChannel() === 'email'
      ? ($('#authEmail').value || '').trim()
      : ($('#authPhone').value || '').trim();
  }

  /* ---------------- 验证码登录 / 注册 ---------------- */
  function sendCode() {
    var ch = activeChannel();
    var recipient = currentRecipient();
    var phoneErr = $('#authPhoneErr');
    setFormMsg('', false);
    if (ch === 'phone') {
      if (!/^1\d{10}$/.test(recipient)) {
        if (phoneErr) { phoneErr.textContent = '请输入正确的 11 位手机号'; phoneErr.hidden = false; }
        return;
      }
      if (phoneErr) { phoneErr.textContent = ''; phoneErr.hidden = true; }
    } else {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
        setFormMsg('请输入正确的邮箱地址', true);
        return;
      }
    }
    var btn = $('#authSendCode');
    btn.disabled = true;
    btn.textContent = '发送中…';
    var payload = ch === 'phone' ? { phone: recipient } : { email: recipient };
    ensureCloud().auth.sendOtp(payload).then(function (res) {
      if (res.error) {
        updateSendButton();
        setFormMsg(authErr(res.error), true);
        return;
      }
      pendingOtp = {
        channel: ch,
        recipient: recipient,
        verificationId: res.data.verificationId,
        isExistingUser: res.data.isExistingUser
      };
      startResendCountdown();
      setFormMsg('验证码已发送，请在下方输入后点「登录 / 注册」', false);
      var codeInput = $('#authCode');
      if (codeInput) codeInput.focus();
    }).catch(function (e) {
      updateSendButton();
      setFormMsg(authErr(e), true);
    });
  }

  function submitOtp() {
    var ch = activeChannel();
    var recipient = currentRecipient();
    var token = ($('#authCode').value || '').trim();
    if (!pendingOtp || pendingOtp.channel !== ch || pendingOtp.recipient !== recipient) {
      setFormMsg('请先获取当前手机号 / 邮箱的验证码', true);
      return;
    }
    if (!token) { setFormMsg('请输入验证码', true); return; }
    setBusy(true, '正在登录…');
    var params = {
      verificationId: pendingOtp.verificationId,
      isExistingUser: pendingOtp.isExistingUser,
      token: token
    };
    if (ch === 'phone') params.phone = pendingOtp.recipient;
    else params.email = pendingOtp.recipient;
    ensureCloud().auth.verifyOtp(params).then(function (res) {
      setBusy(false);
      if (res.error) { setFormMsg(authErr(res.error), true); return; }
      clearPending();
      onSignedIn(res.data);
    }).catch(function (e) {
      setBusy(false);
      setFormMsg(authErr(e), true);
    });
  }

  /* ---------------- 微信网页授权登录 ---------------- */
  function signInWithWechat() {
    setFormMsg('', false);
    setBusy(true, '正在跳转微信授权…');
    var back = new URL(location.href);
    back.pathname = location.pathname;
    ['code', 'state', 'provider'].forEach(function (k) { back.searchParams.delete(k); });
    ensureCloud().auth.signInWithOAuth({
      provider: 'wechat',
      redirectTo: back.toString()
    }).then(function (res) {
      if (res.error) {
        setBusy(false);
        setFormMsg(authErr(res.error), true);
        return;
      }
      location.assign(res.data.url);
    }).catch(function (e) {
      setBusy(false);
      setFormMsg(authErr(e), true);
    });
  }

  /* ---------------- 登录态回调 ---------------- */
  function onSignedIn(session) {
    var prevUid = uidOf(currentSession);
    currentSession = session || null;
    if (!currentSession || !uidOf(currentSession)) {
      showAuthGate('登录未完成，请重试', true);
      return;
    }
    hideAuthGate();
    renderAccount(currentSession);
    if (hooks.onSignedIn) hooks.onSignedIn(currentSession, prevUid !== uidOf(currentSession));
  }
  function onSignedOut() {
    currentSession = null;
    clearPending();
    renderAccount(null);
    if (hooks.onSignedOut) hooks.onSignedOut();
    showAuthGate('');
  }
  function signOut() {
    if (!cloud) { onSignedOut(); return; }
    setBusy(true, '正在退出…');
    cloud.auth.signOut().then(function (res) {
      setBusy(false);
      if (res.error) { setFormMsg(authErr(res.error), true); return; }
      onSignedOut();
    }).catch(function (e) {
      setBusy(false);
      setFormMsg(authErr(e), true);
    });
  }

  /* ---------------- OAuth 回调分发（必须在路由守卫之前） ---------------- */
  function restoreAuth() {
    var url = new URL(location.href);
    var hasCallback = url.searchParams.has('code') || url.searchParams.has('error');
    if (hasCallback) {
      var provider = url.searchParams.get('provider');
      if (provider !== 'wechat') {
        // 非微信回调：不消费一次性 code，给出明确提示
        showAuthGate('授权回调缺少有效的登录方式，请重新登录', true);
        return Promise.resolve();
      }
      return ensureCloud().auth.handleWechatWebCallback().then(function (res) {
        if (res.error) { showAuthGate(authErr(res.error), true); return; }
        ['code', 'state', 'provider'].forEach(function (k) { url.searchParams.delete(k); });
        history.replaceState(null, '', url.pathname + url.search + url.hash);
        if (res.data) onSignedIn(res.data);
        else return ensureCloud().auth.getSession().then(function (s) {
          if (s.error || !s.data) showAuthGate('', false);
          else onSignedIn(s.data);
        });
      }).catch(function (e) { showAuthGate(authErr(e), true); });
    }
    return ensureCloud().auth.getSession().then(function (res) {
      if (res.error || !res.data || !uidOf(res.data)) {
        onSignedOut();
        return;
      }
      onSignedIn(res.data);
    }).catch(function (e) {
      showAuthGate('云服务连接失败：' + authErr(e), true);
    });
  }

  /* ---------------- 用户私有数据（Storage: users/<uid>/...） ---------------- */
  function dbPath(uid) {
    if (!uid) throw new Error('未登录，无法访问个人数据');
    return ensureCloud().storage.userPath(uid, 'workbench-db.json');
  }
  function loadUserDB(uid) {
    var path = dbPath(uid);
    return ensureCloud().storage.exists(path).then(function (res) {
      if (res.error) throw new Error(res.error.message || '读取云端状态失败');
      if (!res.data) return null;
      return ensureCloud().storage.download(path).then(function (d) {
        if (d.error) throw new Error(d.error.message || '读取云端数据失败');
        return d.data.text();
      }).then(function (text) {
        return JSON.parse(text);
      });
    });
  }
  function saveUserDB(uid, dbObj) {
    var path = dbPath(uid);
    var payload = JSON.parse(JSON.stringify(dbObj));
    payload.archive = [];   // archive 由实时派生，不落盘，减小体积
    var text = JSON.stringify(payload);
    return ensureCloud().storage.upload(path, text, {
      contentType: 'application/json;charset=utf-8',
      upsert: true,
      cacheControl: '0'
    }).then(function (res) {
      if (res.error) throw new Error(res.error.message || '保存到云端失败');
      return res.data;
    });
  }

  /* ---------------- 家长查询快照（Database: owner_id = auth.uid()） ---------------- */
  function saveParentSnapshot(uid, payload) {
    if (!uid || uidOf(currentSession) !== uid) throw new Error('未登录或账号不匹配，无法发布家长查询');
    return ensureCloud().database
      .from('parent_snapshots')
      .upsert({ data: payload, updated_at: new Date().toISOString() }, { onConflict: 'owner_id' })
      .then(function (res) {
        if (res.error) throw new Error(res.error.message || '发布家长查询失败');
        return res.data;
      });
  }
  function loadParentSnapshot(uid) {
    if (!uid) return Promise.resolve(null);
    return ensureCloud().database
      .from('parent_snapshots')
      .select('data')
      .eq('owner_id', uid)
      .maybeSingle()
      .then(function (res) {
        if (res.error) throw new Error(res.error.message || '读取家长查询数据失败');
        return res.data ? res.data.data : null;
      });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindAuthUI() {
    $$('#authGate .auth-tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        $$('#authGate .auth-tab').forEach(function (t) { t.classList.toggle('active', t === tab); });
        var isPhone = tab.dataset.channel === 'phone';
        $('#authPhone').hidden = !isPhone;
        $('#authEmail').hidden = isPhone;
        var label = $('#authAccountLabel');
        if (label) { label.textContent = isPhone ? '手机号' : '邮箱'; label.setAttribute('for', isPhone ? 'authPhone' : 'authEmail'); }
        var err = $('#authPhoneErr');
        if (err) { err.textContent = ''; err.hidden = true; }
        clearPending();
        setFormMsg('');
      });
    });
    var phoneInput = $('#authPhone');
    if (phoneInput) phoneInput.addEventListener('input', function () {
      var err = $('#authPhoneErr');
      if (err) { err.textContent = ''; err.hidden = true; }
      if (pendingOtp && pendingOtp.channel === 'phone' && pendingOtp.recipient !== phoneInput.value.trim()) clearPending();
    });
    var emailInput = $('#authEmail');
    if (emailInput) emailInput.addEventListener('input', function () {
      if (pendingOtp && pendingOtp.channel === 'email' && pendingOtp.recipient !== emailInput.value.trim()) clearPending();
    });
    var sendBtn = $('#authSendCode');
    if (sendBtn) sendBtn.addEventListener('click', sendCode);
    var form = $('#authForm');
    if (form) form.addEventListener('submit', function (e) { e.preventDefault(); submitOtp(); });
    var wxBtn = $('#authWechat');
    if (wxBtn) wxBtn.addEventListener('click', signInWithWechat);
    var outBtn = $('#btnSignOut');
    if (outBtn) outBtn.addEventListener('click', signOut);
  }

  function start(h) {
    hooks = h || {};
    bindAuthUI();
    var tip = $('#authOriginTip');
    var isFile = location.protocol === 'file:';
    if (tip) tip.hidden = !isFile;
    if (isFile) {
      showAuthGate('请通过发布后的在线链接打开工作台，才能使用账号登录', true);
      return;
    }
    try { ensureCloud(); }
    catch (e) { showAuthGate(e.message, true); return; }
    cloud.auth.onAuthStateChange(function (event, session) {
      if (event === 'SIGNED_OUT') onSignedOut();
      else if (event === 'SIGNED_IN' && session && uidOf(session) !== uidOf(currentSession)) onSignedIn(session);
    });
    restoreAuth();
  }

  window.SWBCloud = {
    start: start,
    getSession: function () { return currentSession; },
    uid: function () { return uidOf(currentSession); },
    displayName: function () { return displayName(currentSession && currentSession.user); },
    signOut: signOut,
    loadUserDB: loadUserDB,
    saveUserDB: saveUserDB,
    saveParentSnapshot: saveParentSnapshot,
    loadParentSnapshot: loadParentSnapshot,
    parentQueryUrl: function (uid) {
      var u = uid || uidOf(currentSession);
      var base = location.origin + location.pathname.replace(/index\.html$/, '') + 'query.html';
      var sc = new URLSearchParams(location.search).get('sharecode');
      return base + '?' + (sc ? 'sharecode=' + encodeURIComponent(sc) + '&' : '') + 'owner=' + encodeURIComponent(u);
    }
  };
})();
