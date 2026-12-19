/* AI 비서실 대시보드
 * - Google 로그인 게이트(세션 토큰은 sessionStorage 에만)
 * - 탭 ① 비서실 지시(25초 폴링 · 화면에 띄우면 즉시 ack) ② 에이전트 채팅방(28초 동기화)
 * - 비밀값 없음: 여기에는 공용 키도, RELAY 외 주소도 두지 않는다.
 */
(() => {
  'use strict';

  const CFG = window.AI_OFFICE_CONFIG || {};
  const RELAY = String(CFG.RELAY_URL || '').trim().replace(/\/+$/, '');
  const CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || '').trim();

  const SESSION_KEY = 'ai-office.session';
  const PREF_KEY = 'ai-office.pref';
  const POLL_ANSWER_MS = 25000; // 지시 답변 폴링
  const POLL_FEED_MS = 28000; // 채팅방 동기화
  const API_TIMEOUT_MS = 65000; // Render 무료 콜드스타트(30~60초) + 여유 — 무한 대기 방지
  const LOGIN_TIMEOUT_MS = 65000;

  const ROLES = {
    web: { name: '뮤따', cls: 'muse' },
    'agent-room': { name: '뮤따', cls: 'muse' },
    pickle: { name: '아따', cls: 'pickle' },
    gemini: { name: '제따', cls: 'gemini' },
  };
  const TARGETS = {
    muse: { source: 'web', name: '뮤따' },
    pickle: { source: 'pickle', name: '아따' },
    gemini: { source: 'gemini', name: '제따' },
  };
  const LOGIN_ERRORS = {
    email_not_allowed: '이 Google 계정은 허용 목록(ALLOWED_EMAILS)에 없어요.',
    allowed_emails_not_configured: '서버에 ALLOWED_EMAILS 가 설정되지 않았어요. Render 환경변수를 확인해 주세요.',
    invalid_google_token: 'Google 인증 정보를 확인하지 못했어요. 다시 시도해 주세요.',
    audience_mismatch: 'GOOGLE_CLIENT_ID 가 웹 config.js 와 서버 설정에서 서로 달라요.',
    email_not_verified: '이메일이 확인되지 않은 Google 계정이에요.',
    missing_credential: 'Google 로그인 응답을 받지 못했어요. 다시 시도해 주세요.',
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  class ApiError extends Error {
    constructor(code, message, retryAfter) {
      super(message || code);
      this.code = code;
      this.retryAfter = retryAfter || 0;
    }
  }

  const state = {
    session: null,
    tab: 'instruct',
    target: 'muse',
    mode: 'once',
    includeGemini: true,
    turns: 6,
    active: null,
    items: [],
    acked: new Set(),
    tidyCutoff: null,
    timers: { answer: null, feed: null },
    booted: false,
  };

  /* ── 세션 ──────────────────────────────────────────── */

  function loadSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || !s.session) return null;
      if (s.expires_at && Date.parse(s.expires_at) <= Date.now()) return null;
      return s;
    } catch (_) {
      return null;
    }
  }

  function saveSession(data) {
    const s = {
      session: data.session,
      email: data.email || '',
      name: data.name || '',
      expires_at: data.expires_at || '',
    };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
    state.session = s;
    return s;
  }

  function clearSession() {
    sessionStorage.removeItem(SESSION_KEY);
    state.session = null;
    state.active = null;
    state.items = [];
    state.acked.clear();
    stopAnswerPolling();
    stopFeedPolling();
  }

  /* ── 환경설정(모드·턴 수) ───────────────────────────── */

  function loadPref() {
    try {
      return JSON.parse(sessionStorage.getItem(PREF_KEY) || '{}') || {};
    } catch (_) {
      return {};
    }
  }

  function savePref(patch) {
    const pref = Object.assign(loadPref(), patch);
    sessionStorage.setItem(PREF_KEY, JSON.stringify(pref));
  }

  /* ── API ───────────────────────────────────────────── */

  async function safeJson(res) {
    try {
      return await res.json();
    } catch (_) {
      return null;
    }
  }

  function fetchWithTimeout(url, init, timeoutMs) {
    const ms = Number(timeoutMs) || API_TIMEOUT_MS;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
    const options = Object.assign({}, init || {});
    if (ctrl) options.signal = ctrl.signal;
    return fetch(url, options).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  function timeoutMessage(timeoutMs) {
    return (
      '서버가 ' + Math.round((Number(timeoutMs) || API_TIMEOUT_MS) / 1000) +
      '초 안에 응답하지 않았어요. Render 무료 서버가 깨어나는 중일 수 있으니 잠시 뒤 다시 시도해 주세요.'
    );
  }

  function networkMessage() {
    return '서버에 연결하지 못했어요. Render 무료 플랜은 잠들어 있으면 첫 응답에 30~60초 걸려요.';
  }

  async function api(path, opts) {
    const options = opts || {};
    if (!RELAY) throw new ApiError('setup', 'config.js 의 RELAY_URL 이 비어 있어요.');
    const headers = { 'Content-Type': 'application/json' };
    if (options.auth !== false) {
      const s = loadSession();
      if (!s) {
        logout('다시 로그인해 주세요.');
        throw new ApiError('unauthorized', '로그인이 필요해요.');
      }
      headers['X-Session'] = s.session;
    }
    const timeoutMs = Number(options.timeoutMs) || API_TIMEOUT_MS;
    let res;
    try {
      res = await fetchWithTimeout(
        RELAY + path,
        {
          method: options.method || 'GET',
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
        },
        timeoutMs
      );
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new ApiError('timeout', timeoutMessage(timeoutMs));
      }
      throw new ApiError('network', networkMessage());
    }
    if (res.status === 401 && options.auth !== false) {
      const data = await safeJson(res);
      logout(data && data.error === 'session_expired' ? '세션이 만료됐어요. 다시 로그인해 주세요.' : '다시 로그인해 주세요.');
      throw new ApiError('unauthorized', '로그인이 필요해요.');
    }
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('Retry-After') || 30);
      throw new ApiError('rate_limited', '요청이 너무 많아요. ' + retryAfter + '초 뒤에 다시 시도해 주세요.', retryAfter);
    }
    const data = await safeJson(res);
    if (!res.ok) {
      const code = (data && data.error) || 'http_' + res.status;
      throw new ApiError(code, LOGIN_ERRORS[code] || code);
    }
    return data || {};
  }

  /* ── 로그인 화면 ────────────────────────────────────── */

  let relayWarmStarted = false;

  // 로그인 화면이 뜨면 Render 무료 서버를 미리 깨워 둔다(응답은 기다리지 않는다)
  function warmRelay() {
    if (relayWarmStarted || !RELAY) return;
    relayWarmStarted = true;
    try {
      fetch(RELAY + '/api/health', { method: 'GET', cache: 'no-store' }).catch(() => {});
    } catch (_) {}
  }

  // 피클·카톡 등 인앱 웹뷰: Google 팝업 로그인이 빈 화면에 멈출 수 있다
  function isInAppBrowser() {
    const ua = navigator.userAgent || '';
    return /(KAKAOTALK|KAKAOSTORY|NAVER\(inapp|Instagram|FBAN|FBAV|FB_IAB|Line\/|[;(\s]wv[);\s]|WebView)/i.test(ua);
  }

  function showInAppNotice() {
    if (!isInAppBrowser()) return;
    const notice = $('#inapp-notice');
    if (notice) notice.classList.remove('hidden');
    const details = $('#key-login');
    if (details) details.open = true;
  }

  function showLogin() {
    $('#app-screen').classList.add('hidden');
    $('#login-screen').classList.remove('hidden');
    showInAppNotice();
    warmRelay();
  }

  function setupMissing() {
    return !RELAY || !CLIENT_ID;
  }

  function showSetupNotice() {
    const box = $('#login-msg');
    const missing = [];
    if (!CLIENT_ID) missing.push('GOOGLE_CLIENT_ID');
    if (!RELAY) missing.push('RELAY_URL');
    box.style.color = '#7c5a00';
    box.textContent =
      'config.js 에 ' + missing.join(' · ') + ' 값이 아직 없어요.\n' +
      '그 두 값을 채우면 Google 로그인 버튼이 나타납니다.';
    $('#gsi-button').innerHTML = '';
  }

  function initGoogle() {
    if (setupMissing()) {
      showSetupNotice();
      return;
    }
    if (!(window.google && window.google.accounts && window.google.accounts.id)) return false;
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: onCredential,
      ux_mode: 'popup',
      auto_select: false,
      itp_support: true,
    });
    const target = $('#gsi-button');
    target.innerHTML = '';
    window.google.accounts.id.renderButton(target, {
      theme: 'outline',
      size: 'large',
      text: 'signin_with',
      shape: 'pill',
      locale: 'ko',
      width: 260,
    });
    return true;
  }

  function whenGoogleReady(attempt) {
    const n = attempt || 0;
    if (state.session) return;
    if (initGoogle()) return;
    if (setupMissing()) return;
    if (n > 20) {
      const msg = $('#login-msg');
      if (msg && !msg.textContent) {
        msg.style.color = '#7c5a00';
        msg.textContent = 'Google 로그인 버튼을 불러오지 못했어요. 아래 공용 키로 들어가거나 새로고침해 주세요.';
      }
      return;
    }
    setTimeout(() => whenGoogleReady(n + 1), 400);
  }
  window.__gsiReady = () => {
    if (!state.session) whenGoogleReady(0);
  };

  let credBusy = false;

  async function onCredential(response) {
    if (credBusy) return;
    const msg = $('#login-msg');
    const credential = response && response.credential;
    if (!credential) {
      msg.style.color = '#c0392b';
      msg.textContent = 'Google 로그인 응답을 받지 못했어요. 다시 시도해 주세요.';
      return;
    }
    credBusy = true;
    msg.style.color = '#7c7c88';
    msg.textContent = '확인 중…';
    try {
      const data = await api('/api/auth/google', {
        method: 'POST',
        body: { credential },
        auth: false,
        timeoutMs: LOGIN_TIMEOUT_MS,
      });
      if (!data || !data.session) {
        throw new ApiError('missing_session', '서버가 로그인 세션을 돌려주지 않았어요. 다시 시도해 주세요.');
      }
      saveSession(data);
      msg.textContent = '';
      enterApp();
    } catch (err) {
      msg.style.color = '#c0392b';
      msg.textContent = (err && err.message) || '로그인에 실패했어요. 아래 공용 키로 들어가 보거나 잠시 뒤 다시 시도해 주세요.';
    } finally {
      credBusy = false;
    }
  }

  // Google 팝업이 막혀도 공용 키(RELAY_SHARED_KEY)로 바로 들어가는 보조 경로
  let keyBusy = false;

  async function loginWithSharedKey() {
    if (keyBusy) return;
    const input = $('#shared-key-input');
    const btn = $('#shared-key-btn');
    const msg = $('#shared-key-msg');
    if (!RELAY) {
      msg.style.color = '#c0392b';
      msg.textContent = 'RELAY_URL 이 설정되지 않았어요.';
      return;
    }
    const key = String(input.value || '').trim();
    if (!key) {
      msg.style.color = '#c0392b';
      msg.textContent = '공용 키를 입력해 주세요.';
      input.focus();
      return;
    }
    keyBusy = true;
    btn.disabled = true;
    btn.textContent = '확인 중…';
    msg.style.color = '#7c7c88';
    msg.textContent = '공용 키 확인 중…';
    try {
      const res = await fetchWithTimeout(
        RELAY + '/api/agent-chat/feed?limit=1',
        { method: 'GET', headers: { 'X-Session': key }, cache: 'no-store' },
        LOGIN_TIMEOUT_MS
      );
      if (res.status === 401) {
        msg.style.color = '#c0392b';
        msg.textContent = '공용 키가 맞지 않아요. 다시 확인해 주세요.';
        return;
      }
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('Retry-After') || 30);
        msg.style.color = '#c0392b';
        msg.textContent = '요청이 너무 많아요. ' + retryAfter + '초 뒤에 다시 시도해 주세요.';
        return;
      }
      if (!res.ok) {
        msg.style.color = '#c0392b';
        msg.textContent = '서버 확인에 실패했어요(HTTP ' + res.status + '). 잠시 뒤 다시 시도해 주세요.';
        return;
      }
      // 세션 토큰은 sessionStorage 에만 둔다(탭을 닫으면 지워짐)
      saveSession({ session: key, email: '공용 키 로그인', name: '공용 키' });
      input.value = '';
      msg.textContent = '';
      $('#login-msg').textContent = '';
      enterApp();
    } catch (err) {
      msg.style.color = '#c0392b';
      msg.textContent =
        err && err.name === 'AbortError' ? timeoutMessage(LOGIN_TIMEOUT_MS) : networkMessage();
    } finally {
      keyBusy = false;
      btn.disabled = false;
      btn.textContent = '공용 키로 들어가기';
    }
  }

  function logout(message) {
    clearSession();
    showLogin();
    if (message) {
      const msg = $('#login-msg');
      msg.style.color = '#7c5a00';
      msg.textContent = message;
    }
    whenGoogleReady(0);
  }

  /* ── 화면 전환 ──────────────────────────────────────── */

  function enterApp() {
    $('#login-screen').classList.add('hidden');
    $('#app-screen').classList.remove('hidden');
    const s = state.session || loadSession();
    $('#who').textContent = (s && (s.email || s.name)) || '';
    applyPrefToUi();
    setTab('instruct');
    refreshFeed({ quiet: true });
    if (state.active) startAnswerPolling();
  }

  function applyPrefToUi() {
    const pref = loadPref();
    state.target = TARGETS[pref.target] ? pref.target : 'muse';
    state.mode = pref.mode === 'meeting' ? 'meeting' : 'once';
    state.includeGemini = pref.includeGemini !== false;
    state.turns = [3, 4, 6, 8, 9, 12, 15].indexOf(Number(pref.turns)) >= 0
      ? Number(pref.turns)
      : state.includeGemini ? 6 : 4;
    renderInputUi();
  }

  function renderInputUi() {
    $$('#target-row .chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.target === state.target);
    });
    const gemini = state.target === 'gemini';
    const isMeeting = state.mode === 'meeting' && !gemini;
    $('#mode-once').classList.toggle('active', state.mode === 'once' || gemini);
    $('#mode-meeting').classList.toggle('active', isMeeting);
    $('#mode-meeting').disabled = gemini;
    $('#party-row').classList.toggle('hidden', !isMeeting);
    $('#turn-row').classList.toggle('hidden', !isMeeting);
    $$('#party-row .pill').forEach((pill) => {
      pill.classList.toggle('active', (pill.dataset.party === '3') === state.includeGemini);
    });
    // 기본 선택지는 2자 4·6·8 / 3자 3·6·9, 필요할 때만 12·15턴(심층)을 더 고를 수 있다
    const allowedTurns = state.includeGemini ? [3, 6, 9, 12, 15] : [4, 6, 8, 12, 15];
    if (allowedTurns.indexOf(state.turns) < 0) {
      state.turns = state.includeGemini ? 6 : 4;
    }
    $$('#turn-row .pill').forEach((pill) => {
      const t = Number(pill.dataset.turns);
      pill.classList.toggle('hidden', allowedTurns.indexOf(t) < 0);
      pill.classList.toggle('active', t === state.turns);
    });
    $('#message').placeholder = gemini
      ? '제따 리뷰나 메모를 붙여넣으면 회의록에 남습니다.'
      : isMeeting
      ? '지시할 내용을 적어 주세요. ' + (state.includeGemini ? '뮤따·아따·제따 3자가 ' : '뮤따·아따가 ') + state.turns + '턴을 이어 갑니다.'
        + (state.turns >= 12 ? ' (심층 토론용 — 길게 진행됩니다)' : '')
      : '무엇을 물어볼까요?';
    $('#send').textContent = gemini ? '메모 남기기' : isMeeting ? '회의 시작' : '보내기';
  }

  function setTab(name) {
    state.tab = name === 'room' ? 'room' : 'instruct';
    $$('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === state.tab));
    $('#pane-instruct').classList.toggle('hidden', state.tab !== 'instruct');
    $('#pane-room').classList.toggle('hidden', state.tab !== 'room');
    if (state.tab === 'room') {
      refreshFeed();
      startFeedPolling();
    } else {
      stopFeedPolling();
      renderAnswer(state.items, state.active);
    }
  }

  function setHint(text) {
    $('#send-hint').textContent = text || '';
  }

  function setBusy(busy) {
    $('#send').disabled = Boolean(busy);
  }

  /* ── 말풍선 만들기 ──────────────────────────────────── */

  function roleOf(item) {
    return ROLES[item && item.source] || { name: (item && item.speaker) || '비서실', cls: 'gemini' };
  }

  function splitHeader(message) {
    const text = String(message || '');
    // '[자동 회의 N/M]' 뒤에 '주제:'/'지시:' 줄이 있으면 주제로 떼어 낸다(없으면 본문이 곧바로 시작)
    const m = text.match(/^\[자동 회의 (\d+)\/(\d+)\]\s*(?:\n+)?(?:(?:주제|지시):\s*([^\n]*)\n+)?/);
    if (!m) return { topic: '', body: text.trim(), turn: 0, max: 0 };
    return { topic: (m[3] || '').trim(), body: text.slice(m[0].length).trim(), turn: Number(m[1]), max: Number(m[2]) };
  }

  function timeLabel(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  function bubbleRow(side, roleCls, name, text, meta) {
    const row = document.createElement('div');
    row.className = 'row ' + side;
    if (name) {
      const who = document.createElement('div');
      who.className = 'who-label';
      who.textContent = name;
      row.appendChild(who);
    }
    const bubble = document.createElement('div');
    bubble.className = 'bubble ' + roleCls;
    bubble.textContent = text;
    if (meta) {
      const span = document.createElement('span');
      span.className = 'meta';
      span.textContent = meta;
      bubble.appendChild(span);
    }
    row.appendChild(bubble);
    return row;
  }

  function meetingGroupMap(items) {
    const map = new Map();
    (items || []).forEach((item, index) => {
      if (!item || !item.meeting_id) return;
      if (!map.has(item.meeting_id)) map.set(item.meeting_id, { items: [], lastIndex: -1 });
      const g = map.get(item.meeting_id);
      g.items.push(item);
      g.lastIndex = index;
    });
    map.forEach((g) => {
      const turns = g.items
        .slice()
        .sort((a, b) => Number(a.turn_index || 0) - Number(b.turn_index || 0));
      g.maxTurns = turns.reduce((m, x) => Math.max(m, Number(x.max_turns || 1)), 1);
      g.doneCount = turns.filter((x) => x.status === 'done').length;
      g.isDone = g.doneCount >= g.maxTurns;
      g.lastDone = turns.slice().reverse().find((x) => x.status === 'done' && x.reply) || null;
    });
    return map;
  }

  function conclusionCard(group) {
    const role = roleOf(group.lastDone);
    const card = document.createElement('div');
    card.className = 'conclusion-card';
    const head = document.createElement('div');
    head.className = 'conclusion-head';
    const title = document.createElement('span');
    title.className = 'conclusion-title';
    title.textContent = '📌 회의 종합결론';
    const meta = document.createElement('span');
    meta.className = 'conclusion-meta';
    meta.textContent = group.doneCount + '/' + group.maxTurns + '턴 완료 · ' + role.name + ' 최종 정리';
    head.appendChild(title);
    head.appendChild(meta);
    const body = document.createElement('div');
    body.className = 'conclusion-body';
    body.textContent = group.lastDone.reply;
    card.appendChild(head);
    card.appendChild(body);
    return card;
  }

  function appendConclusionIfLast(frag, item, index, groups) {
    if (!item || !item.meeting_id) return;
    const g = groups.get(item.meeting_id);
    if (g && g.isDone && g.lastDone && g.lastIndex === index) {
      frag.appendChild(conclusionCard(g));
    }
  }

  function buildThread(items, active) {
    const frag = document.createDocumentFragment();
    if (!items || !items.length) return frag;

    const groups = meetingGroupMap(items);

    items.forEach((item, index) => {
      const role = roleOf(item);
      const isMeeting = Boolean(item.meeting_id);
      const turn = Number(item.turn_index || 1);
      const max = Number(item.max_turns || 1);
      const parsed = splitHeader(item.message);
      const isNote = item.source === 'gemini' && !item.reply;

      if (isNote) {
        frag.appendChild(bubbleRow('left', 'gemini', '제따', item.message, timeLabel(item.created_at)));
        appendConclusionIfLast(frag, item, index, groups);
        return;
      }

      if (isMeeting && turn >= 2) {
        const relay = document.createElement('div');
        relay.className = 'relay';
        relay.textContent =
          item.status === 'done'
            ? '🤝 회의 ' + turn + '/' + max + ' · ' + role.name + ' 답변 도착'
            : '🤝 회의 ' + turn + '/' + max + ' · ' + role.name + '에게 전달 중';
        frag.appendChild(relay);
      } else {
        if (isMeeting) {
          const topic = document.createElement('div');
          topic.className = 'topic-line';
          const topicSpan = document.createElement('span');
          const topicText = (parsed.topic || '').trim();
          topicSpan.innerHTML = '<b>회의 ' + turn + '/' + max + '</b>';
          if (topicText) topicSpan.appendChild(document.createTextNode(' · ' + topicText));
          topic.appendChild(topicSpan);

          const copyBtn = document.createElement('button');
          copyBtn.type = 'button';
          copyBtn.className = 'copy-meeting-btn';
          copyBtn.textContent = '📋 회의 전체 복사';
          copyBtn.addEventListener('click', async () => {
            const meetingItems = items
              .filter((x) => x.meeting_id === item.meeting_id)
              .slice()
              .sort((a, b) => Number(a.turn_index || 0) - Number(b.turn_index || 0));
            const lines = [];
            lines.push('[AI 비서실] ' + (topicText || item.topic || '자동 회의'));
            lines.push('');
            meetingItems.forEach((m) => {
              const mp = splitHeader(m.message);
              const mr = roleOf(m);
              const mt = Number(m.turn_index || 1);
              const mm = Number(m.max_turns || 1);
              if (mt === 1) {
                lines.push('[지시] (' + timeLabel(m.created_at) + ')');
                lines.push(mp.body || m.message);
                lines.push('');
              }
              if (m.reply) {
                lines.push('[' + mt + '/' + mm + '턴 · ' + mr.name + '] (' + timeLabel(m.replied_at) + ')');
                lines.push(m.reply);
                lines.push('');
              }
            });
            const fullText = lines.join('\n').trim();
            let ok = false;
            try {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(fullText);
                ok = true;
              }
            } catch {}
            if (!ok) {
              const ta = document.createElement('textarea');
              ta.value = fullText;
              ta.setAttribute('readonly', '');
              ta.style.position = 'fixed';
              ta.style.opacity = '0';
              document.body.appendChild(ta);
              ta.select();
              try { ok = document.execCommand('copy'); } catch {}
              ta.remove();
            }
            copyBtn.textContent = ok ? '✅ 복사됨' : '⚠️ 복사 실패';
            if (ok) copyBtn.classList.add('copied');
            setTimeout(() => {
              copyBtn.textContent = '📋 회의 전체 복사';
              copyBtn.classList.remove('copied');
            }, 2000);
          });
          topic.appendChild(copyBtn);
          frag.appendChild(topic);
        }
        frag.appendChild(
          bubbleRow('right', 'me', '', parsed.body || item.message, timeLabel(item.created_at))
        );
      }

      if (item.reply) {
        frag.appendChild(
          bubbleRow(
            'left',
            role.cls,
            role.name,
            item.reply,
            (isMeeting ? turn + '/' + max + ' · ' : '') + timeLabel(item.replied_at)
          )
        );
      } else if (item.status === 'pending') {
        const waiting = document.createElement('div');
        waiting.className = 'waiting';
        waiting.textContent = role.name + ' 답변을 기다리는 중';
        frag.appendChild(waiting);
      }

      // 완료된 회의는 마지막 말풍선 바로 아래에 종합결론 카드(최종 턴 답변)를 붙인다
      appendConclusionIfLast(frag, item, index, groups);
    });

    if (active && !active.finished) {
      const last = items[items.length - 1];
      const turn = last ? Number(last.turn_index || 1) : 1;
      const max = active.maxTurns || (last ? Number(last.max_turns || 1) : 1);
      const line = document.createElement('div');
      line.className = 'status-line';
      line.textContent =
        active.kind === 'meeting'
          ? '🤝 회의 ' + turn + '/' + max + ' 진행 중 · 다음 답변을 기다려요'
          : '다음 답변을 기다려요';
      frag.appendChild(line);
    } else if (active && active.finished && active.kind === 'meeting') {
      const line = document.createElement('div');
      line.className = 'status-line';
      line.textContent = '✅ 회의 종료 · 마지막 턴 답변까지 받았어요';
      frag.appendChild(line);
    }

    return frag;
  }

  /* ── ① 지시: 보내기 ─────────────────────────────────── */

  function firstLine(text) {
    const line = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
    return line.slice(0, 60);
  }

  async function sendInstruction() {
    const text = $('#message').value.trim();
    if (!text) {
      setHint('내용을 먼저 적어 주세요.');
      return;
    }
    if (setupMissing()) {
      setHint('config.js 의 RELAY_URL 을 먼저 채워 주세요.');
      return;
    }
    const target = TARGETS[state.target];
    const meeting = state.mode === 'meeting' && state.target !== 'gemini';
    setBusy(true);
    setHint('보내는 중…');

    try {
      if (state.target === 'gemini') {
        await api('/api/muse-chat/note', {
          method: 'POST',
          body: { message: text, source: 'gemini', topic: firstLine(text) || null },
        });
        $('#message').value = '';
        setHint('제따 메모를 회의록에 남겼어요. 채팅방에서 볼 수 있어요.');
        await refreshFeed({ quiet: true });
        return;
      }

      // 주제는 서버가 지시 첫 줄로 잡는다(같은 문장을 두 번 보내지 않는다)
      const payload = { message: text, source: target.source };
      if (meeting) {
        payload.meeting_turns = state.turns;
        payload.include_gemini = state.includeGemini;
      }
      const data = await api('/api/muse-chat/send', { method: 'POST', body: payload });
      $('#message').value = '';
      state.active = {
        kind: meeting ? 'meeting' : 'once',
        itemId: data.item.id,
        meetingId: meeting ? (data.meeting && data.meeting.id) || data.item.meeting_id : null,
        maxTurns: meeting ? state.turns : 1,
        topic: firstLine(text),
        finished: false,
      };
      setHint(
        meeting
          ? '🤝 자동 회의 ' + state.turns + '턴을 시작했어요. 뮤따부터 답합니다.'
          : target.name + '에게 보냈어요.'
      );
      renderAnswer([data.item], state.active);
      startAnswerPolling();
    } catch (err) {
      if (err.code !== 'unauthorized') setHint(err.message);
    } finally {
      setBusy(false);
    }
  }

  /* ── ① 지시: 답변 폴링(25초) ───────────────────────── */

  function startAnswerPolling() {
    stopAnswerPolling();
    pollAnswer();
    state.timers.answer = setInterval(pollAnswer, POLL_ANSWER_MS);
  }

  function stopAnswerPolling() {
    if (state.timers.answer) clearInterval(state.timers.answer);
    state.timers.answer = null;
  }

  function selectThread(items, active) {
    if (!active) return items || [];
    if (active.meetingId) return (items || []).filter((i) => i.meeting_id === active.meetingId);
    return (items || []).filter((i) => i.id === active.itemId);
  }

  async function pollAnswer() {
    const active = state.active;
    if (!active) {
      stopAnswerPolling();
      return;
    }
    try {
      const query = active.meetingId
        ? '?meeting_id=' + encodeURIComponent(active.meetingId) + '&limit=50'
        : '?limit=100';
      const data = await api('/api/agent-chat/feed' + query);
      const items = data.items || [];
      state.items = items;
      const thread = selectThread(items, active);
      const allDone = thread.length > 0 && thread.every((i) => i.status === 'done');
      const finished =
        active.kind === 'meeting'
          ? allDone && thread.length >= active.maxTurns
          : allDone;
      active.finished = finished;
      renderAnswer(thread, active);
      await ackDone(thread);
      if (finished) {
        stopAnswerPolling();
        setHint(
          active.kind === 'meeting' ? '✅ 회의가 끝났어요. 채팅방에서 전체 기록을 볼 수 있어요.' : '답변이 도착했어요.'
        );
      } else if (state.tab === 'instruct') {
        setHint('다음 답변을 기다려요…');
      }
    } catch (err) {
      if (err.code === 'rate_limited') {
        stopAnswerPolling();
        setHint(err.message);
        setTimeout(() => state.active && !state.active.finished && startAnswerPolling(), (err.retryAfter || 30) * 1000);
      } else if (err.code === 'unauthorized') {
        stopAnswerPolling();
      } else if (err.code === 'network') {
        setHint(err.message);
      } else {
        stopAnswerPolling();
        setHint(err.message);
      }
    }
  }

  function renderAnswer(items, active) {
    const area = document.querySelector('#answer-area');
    if (!area) return;
    if (state.tab !== 'instruct') return;
    if (!active) {
      area.innerHTML = '';
      return;
    }
    const thread = selectThread(items, active);
    area.innerHTML = '';
    if (!thread.length) {
      const wait = document.createElement('div');
      wait.className = 'waiting';
      wait.textContent = '다음 답변을 기다려요';
      area.appendChild(wait);
      return;
    }
    area.appendChild(buildThread(thread, active));
  }

  async function ackDone(items) {
    const ids = (items || [])
      .filter((i) => i && i.status === 'done' && !i.acked && !state.acked.has(i.id))
      .map((i) => i.id);
    if (!ids.length) return;
    ids.forEach((id) => state.acked.add(id));
    try {
      await api('/api/muse-chat/ack', { method: 'POST', body: { ids } });
      (items || []).forEach((i) => {
        if (ids.indexOf(i.id) >= 0) i.acked = true;
      });
    } catch (_) {
      ids.forEach((id) => state.acked.delete(id));
    }
  }

  /* ── ② 채팅방 ──────────────────────────────────────── */

  function startFeedPolling() {
    stopFeedPolling();
    state.timers.feed = setInterval(() => {
      if (state.tab === 'room') refreshFeed({ quiet: true });
    }, POLL_FEED_MS);
  }

  function stopFeedPolling() {
    if (state.timers.feed) clearInterval(state.timers.feed);
    state.timers.feed = null;
  }

  async function refreshFeed(opts) {
    const quiet = Boolean(opts && opts.quiet);
    try {
      const data = await api('/api/agent-chat/feed?limit=100');
      state.items = data.items || [];
      renderRoom();
      if (!quiet) {
        $('#room-status').textContent =
          '기록 ' + state.items.length + '개 · ' + timeLabel(data.server_time) + ' 기준';
      }
      await ackDone(state.items);
      if (state.tab === 'instruct' && state.active) {
        renderAnswer(state.items, state.active);
      }
    } catch (err) {
      if (err.code !== 'unauthorized') $('#room-status').textContent = err.message;
    }
  }

  function renderRoom() {
    const feed = $('#feed');
    const cutoff = state.tidyCutoff;
    const items = state.items.filter((i) => !cutoff || String(i.created_at || '') > cutoff);
    feed.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = cutoff
        ? '정리했어요. 새 기록부터 다시 쌓입니다.\n되돌리기를 누르면 원래대로 돌아갑니다.'
        : '아직 기록이 없어요.\n‘비서실 지시’ 탭에서 첫 지시를 보내 보세요.';
      feed.appendChild(empty);
      return;
    }
    feed.appendChild(buildThread(items, null));
  }

  function tidyUp() {
    state.tidyCutoff = new Date().toISOString();
    $('#undo').classList.remove('hidden');
    renderRoom();
  }

  function undoClear() {
    state.tidyCutoff = null;
    $('#undo').classList.add('hidden');
    renderRoom();
  }

  /* ── 이벤트 연결 ───────────────────────────────────── */

  function bind() {
    $('#target-row').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.target = chip.dataset.target;
      if (state.target === 'gemini') state.mode = 'once';
      savePref({ target: state.target, mode: state.mode });
      renderInputUi();
    });

    $('#mode-once').addEventListener('click', () => {
      state.mode = 'once';
      savePref({ mode: state.mode });
      renderInputUi();
    });

    $('#mode-meeting').addEventListener('click', () => {
      if (state.target === 'gemini') return;
      state.mode = 'meeting';
      savePref({ mode: state.mode });
      renderInputUi();
    });

    $('#party-row').addEventListener('click', (e) => {
      const pill = e.target.closest('.pill');
      if (!pill) return;
      state.includeGemini = pill.dataset.party === '3';
      state.turns = state.includeGemini ? 6 : 4;
      savePref({ includeGemini: state.includeGemini, turns: state.turns });
      renderInputUi();
    });

    $('#turn-row').addEventListener('click', (e) => {
      const pill = e.target.closest('.pill');
      if (!pill) return;
      state.turns = Number(pill.dataset.turns) || (state.includeGemini ? 6 : 4);
      savePref({ turns: state.turns });
      renderInputUi();
    });

    $('#send').addEventListener('click', sendInstruction);
    $('#message').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendInstruction();
    });

    const keyBtn = $('#shared-key-btn');
    if (keyBtn) keyBtn.addEventListener('click', loginWithSharedKey);
    const keyInput = $('#shared-key-input');
    if (keyInput) {
      keyInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          loginWithSharedKey();
        }
      });
    }

    $$('.tab').forEach((tab) => tab.addEventListener('click', () => setTab(tab.dataset.tab)));

    $('#tidy').addEventListener('click', tidyUp);
    $('#undo').addEventListener('click', undoClear);
    $('#refresh').addEventListener('click', () => refreshFeed());

    $('#logout').addEventListener('click', () => {
      if (window.google && google.accounts && google.accounts.id) {
        try {
          google.accounts.id.disableAutoSelect();
        } catch (_) {}
      }
      logout('');
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (state.tab === 'room') refreshFeed({ quiet: true });
      else if (state.active && !state.active.finished) pollAnswer();
    });
  }

  /* ── 시작 ─────────────────────────────────────────── */

  function boot() {
    if (state.booted) return;
    state.booted = true;
    bind();
    const session = loadSession();
    if (session) {
      state.session = session;
      enterApp();
    } else {
      showLogin();
      if (setupMissing()) showSetupNotice();
      else whenGoogleReady(0);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
