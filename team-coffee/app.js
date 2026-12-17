/* 팀 커피 주문 — app.js
 * - 모든 사용자 입력은 textContent 로만 그린다(innerHTML 금지, XSS 방지)
 * - 5초 폴링 + 주문/수정/삭제 직후 즉시 반영
 * - 카톡 인앱 브라우저에서도 동작하도록 클립보드 폴백을 둔다
 */
(function () {
  'use strict';

  var API = 'https://ai-office-relay-izil.onrender.com/api/coffee';
  var POLL_MS = 5000;
  var LS_NAME = 'coffee_my_name';
  var LS_LAST = 'coffee_my_last_order';
  var LS_COUNTS = 'coffee_menu_counts';

  function $(id) { return document.getElementById(id); }

  var el = {
    roundLabel: $('roundLabel'),
    conn: $('conn'),
    connText: $('connText'),
    tabOrder: $('tabOrder'),
    tabBoard: $('tabBoard'),
    orderCount: $('orderCount'),
    viewOrder: $('viewOrder'),
    viewBoard: $('viewBoard'),

    nameInput: $('nameInput'),
    saveNameBtn: $('saveNameBtn'),
    nameChips: $('nameChips'),

    mineCard: $('mineCard'),
    mineText: $('mineText'),
    mineDeleteBtn: $('mineDeleteBtn'),

    quickCard: $('quickCard'),
    lastOrderBtn: $('lastOrderBtn'),
    lastOrderText: $('lastOrderText'),
    lastOrderEditBtn: $('lastOrderEditBtn'),
    frequentChips: $('frequentChips'),
    frequentEmpty: $('frequentEmpty'),

    menuGrid: $('menuGrid'),
    customMenuInput: $('customMenuInput'),
    addMenuBtn: $('addMenuBtn'),

    tempSeg: $('tempSeg'),
    shotSeg: $('shotSeg'),
    caffeineSeg: $('caffeineSeg'),
    syrupInput: $('syrupInput'),
    extraInput: $('extraInput'),
    memoInput: $('memoInput'),
    menuOnlyHint: $('menuOnlyHint'),

    submitName: $('submitName'),
    submitOrder: $('submitOrder'),
    submitBtn: $('submitBtn'),

    boardUpdated: $('boardUpdated'),
    boardMode: $('boardMode'),
    boardMenu: $('boardMenu'),
    boardPerson: $('boardPerson'),
    boardEmpty: $('boardEmpty'),
    boardTotal: $('boardTotal'),

    copyBtn: $('copyBtn'),
    copyArea: $('copyArea'),
    copyFallback: $('copyFallback'),
    selectAllBtn: $('selectAllBtn'),

    resetBtn: $('resetBtn'),
    resetConfirm: $('resetConfirm'),
    resetCancelBtn: $('resetCancelBtn'),
    resetConfirmBtn: $('resetConfirmBtn'),

    toast: $('toast')
  };

  var board = { round_id: 1, orders: [], menus: [], updated_at: '' };
  var draft = { menu: '', temp: 'ICE', shot: 0, caffeine: true, syrup: '', extra: '', memo: '' };
  var myName = '';
  var boardMode = 'menu';
  var loading = false;
  var loadedOnce = false;
  var pollTimer = null;
  var toastTimer = null;
  var busy = false;

  /* ------------------------------------------------------------ 저장소 */

  function storeGet(key) {
    try { return window.localStorage.getItem(key); } catch ( e ) { return null; }
  }

  function storeSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch ( e ) { /* 사파리 프라이빗 등 */ }
  }

  function storeRemove(key) {
    try { window.localStorage.removeItem(key); } catch ( e ) {}
  }

  function readJSON(key) {
    var raw = storeGet(key);
    if (!raw) { return null; }
    try { return JSON.parse(raw); } catch ( e ) { return null; }
  }

  function saveMyName(name) {
    if (name) { storeSet(LS_NAME, name); } else { storeRemove(LS_NAME); }
  }

  function saveLastOrder(order) {
    storeSet(LS_LAST, JSON.stringify({
      menu: order.menu, temp: order.temp, shot: order.shot,
      caffeine: order.caffeine, syrup: order.syrup, extra: order.extra, memo: order.memo
    }));
  }

  function bumpMenuCount(menu) {
    var counts = readJSON(LS_COUNTS);
    if (!counts || typeof counts !== 'object') { counts = {}; }
    counts[menu] = (Number(counts[menu]) || 0) + 1;
    storeSet(LS_COUNTS, JSON.stringify(counts));
  }

  function frequentMenus() {
    var counts = readJSON(LS_COUNTS) || {};
    var list = [];
    for ( var name in counts ) {
      if ( Object.prototype.hasOwnProperty.call(counts, name) ) {
        list.push({ name: name, count: Number(counts[name]) || 0 });
      }
    }
    list.sort(function (a, b) {
      if (b.count !== a.count) { return b.count - a.count; }
      return a.name.localeCompare(b.name, 'ko');
    });
    return list.slice(0, 4);
  }

  /* ------------------------------------------------------------ 서버 통신 */

  function api(path, options) {
    options = options || {};
    var headers = { 'Accept': 'application/json' };
    if ( options.body ) { headers['Content-Type'] = 'application/json'; }

    var controller = null;
    var timer = null;
    var init = {
      method: options.method || 'GET',
      headers: headers,
      cache: 'no-store'
    };
    if ( options.body ) { init.body = JSON.stringify(options.body); }
    if ( typeof window.AbortController === 'function' ) {
      controller = new window.AbortController();
      init.signal = controller.signal;
      timer = window.setTimeout(function () { controller.abort(); }, options.timeout || 15000);
    }

    return window.fetch(API + path, init).then(function (res) {
      if ( timer ) { window.clearTimeout(timer); }
      return res.text().then(function (text) {
        var data = {};
        if ( text ) { try { data = JSON.parse(text); } catch ( e ) { data = {}; } }
        if ( !res.ok ) {
          var err = new Error((data && data.error) || ('HTTP ' + res.status));
          err.status = res.status;
          err.data = data || {};
          throw err;
        }
        return data || {};
      });
    }).catch(function (err) {
      if ( timer ) { window.clearTimeout(timer); }
      throw err;
    });
  }

  function errorMessage(err) {
    if ( !err ) { return '알 수 없는 오류가 났어요'; }
    if ( err.status === 429 ) { return '요청이 몰렸어요. 잠시 뒤 다시 시도해 주세요'; }
    if ( err.status === 409 ) {
      if ( err.data && err.data.error === 'orders_full' ) { return '주문이 50건 꽉 찼어요. 취합본을 비워 주세요'; }
      if ( err.data && err.data.error === 'menus_full' ) { return '메뉴가 50개 꽉 찼어요'; }
      return '지금은 더 담을 수 없어요';
    }
    if ( err.status === 422 ) { return '이름·메뉴를 다시 확인해 주세요'; }
    if ( err.status === 400 ) { return '이름에 / 는 쓸 수 없어요'; }
    if ( err.name === 'AbortError' || err.status === undefined ) { return '연결이 느려요. 잠시 뒤 다시 시도해 주세요'; }
    return '저장하지 못했어요. 다시 시도해 주세요';
  }

  /* ------------------------------------------------------------ 표시 도우미 */

  function optionsText(order) {
    var parts = [];
    if ( Number(order.shot) > 0 ) { parts.push('샷 +' + order.shot); }
    if ( order.caffeine === false ) { parts.push('디카페인'); }
    if ( order.syrup ) { parts.push(order.syrup); }
    if ( order.extra ) { parts.push(order.extra); }
    if ( order.memo ) { parts.push(order.memo); }
    return parts.join(' · ');
  }

  function hasTempMarker(menu) {
    return /\(ice\)|\(hot\)|아이스|핫/i.test(menu || '');
  }

  function headline(menu, temp) {
    /* 메뉴 이름에 이미 (ICE)/(HOT) 가 있으면 온도를 또 붙이지 않는다 */
    return hasTempMarker(menu) ? menu : menu + ' ' + temp;
  }

  function orderLine(order) {
    var head = headline(order.menu, order.temp);
    var extra = optionsText(order);
    return extra ? head + ' · ' + extra : head;
  }

  function timeLabel(iso) {
    var date = iso ? new Date(iso) : new Date();
    if ( isNaN(date.getTime()) ) { date = new Date(); }
    var hh = ('0' + date.getHours()).slice(-2);
    var mm = ('0' + date.getMinutes()).slice(-2);
    return hh + ':' + mm;
  }

  function dateTimeLabel() {
    var date = new Date();
    var hh = ('0' + date.getHours()).slice(-2);
    var mm = ('0' + date.getMinutes()).slice(-2);
    return (date.getMonth() + 1) + '/' + date.getDate() + ' ' + hh + ':' + mm;
  }

  function menuInfo(menu) {
    if ( typeof menu === 'string' ) {
      return { name: menu, onlyTemp: /\(ice\)|아이스/i.test(menu) };
    }
    if ( !menu || !menu.name ) { return null; }
    return { name: menu.name, onlyTemp: !!menu.only_temp };
  }

  function findOrder(name) {
    var target = (name || '').trim();
    if ( !target ) { return null; }
    for ( var i = 0; i < board.orders.length; i += 1 ) {
      if ( board.orders[i].name === target ) { return board.orders[i]; }
    }
    return null;
  }

  function selectedMenuInfo() {
    if ( !draft.menu ) { return null; }
    for ( var i = 0; i < board.menus.length; i += 1 ) {
      var info = menuInfo(board.menus[i]);
      if ( info && info.name === draft.menu ) { return info; }
    }
    return { name: draft.menu, onlyTemp: /\(ice\)|아이스/i.test(draft.menu) };
  }

  function toast(message, isError) {
    el.toast.textContent = message;
    el.toast.className = isError ? 'toast is-error' : 'toast';
    el.toast.hidden = false;
    if ( toastTimer ) { window.clearTimeout(toastTimer); }
    toastTimer = window.setTimeout(function () { el.toast.hidden = true; }, 2600);
  }

  function setConn(kind, text) {
    el.conn.className = 'conn is-' + kind;
    el.connText.textContent = text;
  }

  /* ------------------------------------------------------------ 그리기: 머리 */

  function renderHeader() {
    var count = board.orders.length;
    var label = board.round_id + '차';
    if ( count ) { label += ' · ' + count + '잔 담김'; } else { label += ' · 아직 비어 있어요'; }
    el.roundLabel.textContent = label;
    el.orderCount.textContent = String(count);
  }

  /* ------------------------------------------------------------ 그리기: 이름 */

  function renderNameChips() {
    el.nameChips.textContent = '';
    var names = [];
    for ( var i = 0; i < board.orders.length; i += 1 ) {
      var name = board.orders[i].name;
      if ( name !== myName && names.indexOf(name) === -1 ) { names.push(name); }
    }
    for ( var j = 0; j < names.length; j += 1 ) {
      (function (name) {
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip';
        chip.textContent = name;
        chip.addEventListener('click', function () {
          myName = name;
          el.nameInput.value = name;
          saveMyName(name);
          renderNameState();
          toast(name + '님으로 설정했어요');
        });
        el.nameChips.appendChild(chip);
      }(names[j]));
    }
  }

  function renderNameState() {
    el.submitName.textContent = myName ? myName + '님' : '이름을 넣어 주세요';
    renderMine();
    renderSummary();
  }

  function renderMine() {
    var mine = findOrder(myName);
    if ( !mine ) { el.mineCard.hidden = true; el.mineText.textContent = ''; return; }
    el.mineCard.hidden = false;
    el.mineText.textContent = orderLine(mine);
  }

  /* ------------------------------------------------------------ 그리기: 빠른 담기 */

  function renderQuick() {
    var last = readJSON(LS_LAST);
    var hasLast = !!(last && last.menu);
    el.lastOrderBtn.hidden = !hasLast;
    el.lastOrderEditBtn.hidden = !hasLast;
    if ( hasLast ) { el.lastOrderText.textContent = orderLine(last); }

    el.frequentChips.textContent = '';
    var frequent = frequentMenus();
    el.frequentEmpty.hidden = frequent.length > 0;
    for ( var i = 0; i < frequent.length; i += 1 ) {
      (function (item) {
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip';
        chip.textContent = item.name;
        var count = document.createElement('span');
        count.className = 'chip-count';
        count.textContent = '×' + item.count;
        chip.appendChild(count);
        chip.addEventListener('click', function () {
          var info = menuInfo(item.name) || { name: item.name, onlyTemp: false };
          var order = {
            name: myName,
            menu: info.name,
            temp: info.onlyTemp ? 'ICE' : draft.temp,
            shot: 0,
            caffeine: true,
            syrup: '',
            extra: '',
            memo: ''
          };
          submit(order, '자주 시키는 메뉴');
        });
        el.frequentChips.appendChild(chip);
      }(frequent[i]));
    }
  }

  /* ------------------------------------------------------------ 그리기: 메뉴 */

  function renderMenus() {
    el.menuGrid.textContent = '';
    if ( !board.menus.length ) {
      var loading = document.createElement('p');
      loading.className = 'menu-loading';
      loading.textContent = '메뉴를 불러오는 중이에요. 서버가 잠들어 있으면 30초쯤 걸릴 수 있어요.';
      el.menuGrid.appendChild(loading);
      return;
    }
    for ( var i = 0; i < board.menus.length; i += 1 ) {
      var info = menuInfo(board.menus[i]);
      if ( !info ) { continue; }
      (function (info) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu-item' + (draft.menu === info.name ? ' is-selected' : '');
        var label = document.createElement('span');
        label.textContent = info.name;
        button.appendChild(label);
        if ( info.onlyTemp && !hasTempMarker(info.name) ) {
          var tag = document.createElement('span');
          tag.className = 'menu-tag';
          tag.textContent = 'ICE';
          button.appendChild(tag);
        }
        button.addEventListener('click', function () { chooseMenu(info.name); });
        el.menuGrid.appendChild(button);
      }(info));
    }
  }

  function chooseMenu(name) {
    draft.menu = name;
    var info = selectedMenuInfo();
    if ( info && info.onlyTemp ) { draft.temp = 'ICE'; }
    renderMenus();
    renderOptions();
    renderSummary();
  }

  function renderOptions() {
    var info = selectedMenuInfo();
    var onlyIce = !!(info && info.onlyTemp);

    var tempButtons = el.tempSeg.querySelectorAll('button');
    for ( var i = 0; i < tempButtons.length; i += 1 ) {
      var value = tempButtons[i].getAttribute('data-temp');
      tempButtons[i].className = value === draft.temp ? 'is-active' : '';
      tempButtons[i].disabled = onlyIce && value === 'HOT';
    }

    var shotButtons = el.shotSeg.querySelectorAll('button');
    for ( var j = 0; j < shotButtons.length; j += 1 ) {
      var shotValue = Number(shotButtons[j].getAttribute('data-shot'));
      shotButtons[j].className = shotValue === draft.shot ? 'is-active' : '';
    }

    var caffeineButtons = el.caffeineSeg.querySelectorAll('button');
    for ( var k = 0; k < caffeineButtons.length; k += 1 ) {
      var caffeineValue = caffeineButtons[k].getAttribute('data-caffeine') === '1';
      caffeineButtons[k].className = caffeineValue === draft.caffeine ? 'is-active' : '';
    }

    el.menuOnlyHint.hidden = !onlyIce;
    el.menuOnlyHint.textContent = onlyIce ? 'ICE 전용 메뉴' : '';
  }

  function draftOrder() {
    return {
      menu: draft.menu,
      temp: draft.temp,
      shot: draft.shot,
      caffeine: draft.caffeine,
      syrup: (el.syrupInput.value || '').trim(),
      extra: (el.extraInput.value || '').trim(),
      memo: (el.memoInput.value || '').trim()
    };
  }

  function renderSummary() {
    el.submitOrder.textContent = draft.menu ? orderLine(draftOrder()) : '메뉴를 고르세요';
    el.submitName.textContent = myName ? myName + '님' : '이름을 넣어 주세요';
    el.submitBtn.disabled = busy || !myName || !draft.menu;
  }

  /* ------------------------------------------------------------ 그리기: 취합본 */

  function groupOrders() {
    var list = [];
    var index = {};
    for ( var i = 0; i < board.orders.length; i += 1 ) {
      var order = board.orders[i];
      var key = [order.menu, order.temp, order.shot, order.caffeine ? 1 : 0,
        order.syrup || '', order.extra || '', order.memo || ''].join('\u0001');
      if ( !index[key] ) {
        index[key] = { sample: order, people: [] };
        list.push(index[key]);
      }
      index[key].people.push(order.name);
    }
    list.sort(function (a, b) {
      if ( b.people.length !== a.people.length ) { return b.people.length - a.people.length; }
      return a.sample.menu.localeCompare(b.sample.menu, 'ko');
    });
    return list;
  }

  function renderBoard() {
    var hasOrders = board.orders.length > 0;
    el.boardEmpty.hidden = hasOrders;
    el.boardMenu.hidden = !hasOrders || boardMode !== 'menu';
    el.boardPerson.hidden = !hasOrders || boardMode !== 'person';
    el.boardTotal.hidden = !hasOrders;

    el.boardUpdated.textContent = hasOrders ? timeLabel(board.updated_at) + ' 갱신' : '—';

    if ( !hasOrders ) {
      el.boardMenu.textContent = '';
      el.boardPerson.textContent = '';
      el.boardTotal.textContent = '';
      return;
    }

    /* 메뉴별 합산 */
    el.boardMenu.textContent = '';
    var groups = groupOrders();
    for ( var i = 0; i < groups.length; i += 1 ) {
      var group = groups[i];
      var box = document.createElement('div');
      box.className = 'group';

      var head = document.createElement('div');
      head.className = 'group-head';

      var title = document.createElement('span');
      title.className = 'group-title';
      title.textContent = headline(group.sample.menu, group.sample.temp);
      head.appendChild(title);

      var count = document.createElement('span');
      count.className = 'group-count';
      count.textContent = group.people.length + '잔';
      head.appendChild(count);
      box.appendChild(head);

      var optText = optionsText(group.sample);
      if ( optText ) {
        var opt = document.createElement('div');
        opt.className = 'group-opt';
        opt.textContent = optText;
        box.appendChild(opt);
      }

      var people = document.createElement('div');
      people.className = 'group-people';
      people.textContent = group.people.join(', ');
      box.appendChild(people);

      el.boardMenu.appendChild(box);
    }

    /* 사람별 보기 */
    el.boardPerson.textContent = '';
    for ( var j = 0; j < board.orders.length; j += 1 ) {
      (function (order) {
        var row = document.createElement('div');
        row.className = 'person';

        var body = document.createElement('div');
        body.className = 'person-body';

        var name = document.createElement('div');
        name.className = 'person-name';
        name.textContent = order.name + (order.name === myName ? ' (나)' : '');
        body.appendChild(name);

        var orderText = document.createElement('div');
        orderText.className = 'person-order';
        orderText.textContent = headline(order.menu, order.temp);
        body.appendChild(orderText);

        var optText = optionsText(order);
        if ( optText ) {
          var opt = document.createElement('div');
          opt.className = 'person-opt';
          opt.textContent = optText;
          body.appendChild(opt);
        }

        row.appendChild(body);

        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'del-btn';
        del.textContent = '×';
        del.setAttribute('aria-label', order.name + ' 주문 삭제');
        del.addEventListener('click', function () { removeOrder(order.name); });
        row.appendChild(del);

        el.boardPerson.appendChild(row);
      }(board.orders[j]));
    }

    var people = [];
    for ( var k = 0; k < board.orders.length; k += 1 ) {
      if ( people.indexOf(board.orders[k].name) === -1 ) { people.push(board.orders[k].name); }
    }
    el.boardTotal.textContent = '총 ' + board.orders.length + '잔 · ' + people.length + '명';
  }

  function renderAll() {
    renderHeader();
    renderMenus();
    renderOptions();
    renderQuick();
    renderNameChips();
    renderNameState();
    renderBoard();
  }

  /* ------------------------------------------------------------ 적용 */

  var lastSignature = '';

  function applyState(data) {
    if ( !data || data.ok !== true ) { return; }
    board.round_id = Number(data.round_id) || 1;
    board.orders = Array.isArray(data.orders) ? data.orders : [];
    board.menus = Array.isArray(data.menus) ? data.menus : [];
    board.updated_at = data.updated_at || '';
    loadedOnce = true;
    var signature = JSON.stringify([board.round_id, board.orders, board.menus]);
    if ( signature === lastSignature ) { return; }  /* 바뀐 게 없으면 다시 그리지 않는다 */
    lastSignature = signature;
    renderAll();
  }

  /* ------------------------------------------------------------ 폴링 */

  function scheduleNext(ms) {
    if ( pollTimer ) { window.clearTimeout(pollTimer); }
    pollTimer = window.setTimeout(tick, ms);
  }

  function tick() {
    if ( document.hidden ) { scheduleNext(POLL_MS); return; }
    loadState();
  }

  function loadState() {
    if ( loading ) { return; }
    loading = true;
    api('/state', { timeout: 15000 }).then(function (data) {
      loading = false;
      applyState(data);
      setConn('live', '실시간');
      scheduleNext(POLL_MS);
    }).catch(function (err) {
      loading = false;
      if ( err && err.status === 429 ) {
        var wait = Number((err.data && err.data.retry_after) || 20);
        setConn('warn', '잠시 대기 ' + wait + '초');
        scheduleNext(Math.max(5, wait) * 1000);
        return;
      }
      if ( !loadedOnce ) {
        setConn('warn', '서버 깨우는 중');
        scheduleNext(3000);   /* Render 무료 플랜 첫 요청은 30초쯤 걸린다 */
        return;
      }
      setConn('down', '다시 연결 중');
      scheduleNext(8000);
    });
  }

  /* ------------------------------------------------------------ 동작 */

  function submit(order, label) {
    if ( busy ) { return; }
    var payload = {
      name: (order.name || '').trim(),
      menu: (order.menu || '').trim(),
      temp: order.temp,
      shot: Number(order.shot) || 0,
      caffeine: order.caffeine !== false,
      syrup: order.syrup || '',
      extra: order.extra || '',
      memo: order.memo || ''
    };

    if ( !payload.name ) {
      toast('이름을 먼저 넣어 주세요', true);
      el.nameInput.focus();
      return;
    }
    if ( !payload.menu ) {
      toast('메뉴를 먼저 골라 주세요', true);
      return;
    }
    if ( payload.name.indexOf('/') !== -1 ) {
      toast('이름에 / 는 쓸 수 없어요', true);
      return;
    }

    busy = true;
    renderSummary();
    api('/order', { method: 'POST', body: payload }).then(function (data) {
      busy = false;
      applyState(data);
      saveMyName(payload.name);
      saveLastOrder(payload);
      bumpMenuCount(payload.menu);
      renderQuick();
      toast((label ? label + ' 담았어요 · ' : '담았어요 · ') + orderLine(payload));
    }).catch(function (err) {
      busy = false;
      toast(errorMessage(err), true);
    }).then(function () {
      renderSummary();
    });
  }

  function submitFromDraft() {
    var order = draftOrder();
    order.name = myName;
    submit(order);
  }

  function removeOrder(name) {
    if ( !window.confirm(name + ' 님 주문을 삭제할까요?') ) { return; }
    api('/order/' + encodeURIComponent(name), { method: 'DELETE' }).then(function (data) {
      applyState(data);
      toast(name + ' 님 주문을 삭제했어요');
    }).catch(function (err) {
      toast(errorMessage(err), true);
    });
  }

  function addCustomMenu() {
    var name = (el.customMenuInput.value || '').trim();
    if ( !name ) {
      toast('메뉴 이름을 넣어 주세요', true);
      el.customMenuInput.focus();
      return;
    }
    chooseMenu(name);
    el.customMenuInput.value = '';
    api('/menus', { method: 'POST', body: { name: name } }).then(function (data) {
      applyState(data);
      toast('메뉴에 추가했어요 · ' + name);
    }).catch(function (err) {
      toast(errorMessage(err), true);
    });
  }

  function resetRound() {
    api('/reset', { method: 'POST' }).then(function (data) {
      applyState(data);
      el.resetConfirm.hidden = true;
      el.resetBtn.hidden = false;
      toast(board.round_id + '차를 시작했어요');
      showView('order');
    }).catch(function (err) {
      toast(errorMessage(err), true);
    });
  }

  /* ------------------------------------------------------------ 복사 */

  function buildShareText() {
    var groups = groupOrders();
    var lines = [];
    lines.push('☕ 팀 커피 주문 취합 (' + dateTimeLabel() + ' · ' + board.orders.length + '잔)');
    lines.push('');
    for ( var i = 0; i < groups.length; i += 1 ) {
      var sample = groups[i].sample;
      var count = groups[i].people.length;
      lines.push((i + 1) + '. ' + headline(sample.menu, sample.temp) + ' ×' + count);
      var optText = optionsText(sample);
      if ( optText ) { lines.push('   · ' + optText); }
      lines.push('   ' + groups[i].people.join(', '));
    }
    lines.push('');
    var people = [];
    for ( var j = 0; j < board.orders.length; j += 1 ) {
      if ( people.indexOf(board.orders[j].name) === -1 ) { people.push(board.orders[j].name); }
    }
    lines.push('합계 ' + board.orders.length + '잔 · ' + people.length + '명');
    return lines.join('\n');
  }

  function selectCopyArea() {
    el.copyArea.value = buildShareText();
    el.copyArea.hidden = false;
    try {
      el.copyArea.focus();
      el.copyArea.setSelectionRange(0, el.copyArea.value.length);
    } catch ( e ) {}
  }

  function legacyCopy() {
    el.copyArea.value = buildShareText();
    var wasHidden = el.copyArea.hidden;
    el.copyArea.hidden = false;
    try {
      el.copyArea.focus();
      el.copyArea.select();
      el.copyArea.setSelectionRange(0, el.copyArea.value.length);
      var ok = !!(document.execCommand && document.execCommand('copy'));
      if ( ok && wasHidden ) { el.copyArea.hidden = true; }
      return ok;
    } catch ( e ) {
      return false;
    }
  }

  function copyShare() {
    if ( !board.orders.length ) {
      toast('아직 담긴 주문이 없어요', true);
      return;
    }
    el.copyArea.value = buildShareText();
    el.copyFallback.hidden = true;
    var done = function () {
      el.copyArea.hidden = true;
      el.copyFallback.hidden = true;
      toast('취합본을 복사했어요. 카톡에 붙여넣으세요');
    };
    var manual = function () {
      selectCopyArea();
      el.copyFallback.hidden = false;
      toast('아래 글을 길게 눌러 복사해 주세요', true);
    };

    if ( navigator.clipboard && navigator.clipboard.writeText ) {
      navigator.clipboard.writeText(el.copyArea.value).then(done, function () {
        if ( legacyCopy() ) { done(); } else { manual(); }
      });
      return;
    }
    if ( legacyCopy() ) { done(); } else { manual(); }
  }

  /* ------------------------------------------------------------ 화면 전환 */

  function showView(which) {
    var isOrder = which === 'order';
    el.viewOrder.hidden = !isOrder;
    el.viewBoard.hidden = isOrder;
    el.tabOrder.className = isOrder ? 'tab is-active' : 'tab';
    el.tabBoard.className = isOrder ? 'tab' : 'tab is-active';
    el.tabOrder.setAttribute('aria-selected', isOrder ? 'true' : 'false');
    el.tabBoard.setAttribute('aria-selected', isOrder ? 'false' : 'true');
    if ( !isOrder ) { renderBoard(); }
    window.scrollTo(0, 0);
  }

  function setBoardMode(mode) {
    boardMode = mode;
    var buttons = el.boardMode.querySelectorAll('button');
    for ( var i = 0; i < buttons.length; i += 1 ) {
      buttons[i].className = buttons[i].getAttribute('data-mode') === mode ? 'is-active' : '';
    }
    renderBoard();
  }

  /* ------------------------------------------------------------ 이벤트 */

  function bind() {
    el.tabOrder.addEventListener('click', function () { showView('order'); });
    el.tabBoard.addEventListener('click', function () { showView('board'); });

    el.nameInput.addEventListener('input', function () {
      myName = (el.nameInput.value || '').trim();
      renderNameState();
      renderNameChips();
    });

    el.nameInput.addEventListener('change', function () { saveMyName(myName); });

    el.nameInput.addEventListener('keydown', function (event) {
      if ( event.key === 'Enter' ) {
        event.preventDefault();
        myName = (el.nameInput.value || '').trim();
        saveMyName(myName);
        el.nameInput.blur();
        toast(myName ? myName + '님, 반가워요' : '이름을 넣어 주세요');
      }
    });

    el.saveNameBtn.addEventListener('click', function () {
      myName = (el.nameInput.value || '').trim();
      if ( !myName ) { toast('이름을 넣어 주세요', true); el.nameInput.focus(); return; }
      saveMyName(myName);
      renderNameState();
      renderNameChips();
      toast('이 기기에 이름을 저장했어요');
    });

    el.tempSeg.addEventListener('click', function (event) {
      var button = event.target.closest('button');
      if ( !button || button.disabled ) { return; }
      draft.temp = button.getAttribute('data-temp');
      renderOptions();
      renderSummary();
    });

    el.shotSeg.addEventListener('click', function (event) {
      var button = event.target.closest('button');
      if ( !button ) { return; }
      draft.shot = Number(button.getAttribute('data-shot')) || 0;
      renderOptions();
      renderSummary();
    });

    el.caffeineSeg.addEventListener('click', function (event) {
      var button = event.target.closest('button');
      if ( !button ) { return; }
      draft.caffeine = button.getAttribute('data-caffeine') === '1';
      renderOptions();
      renderSummary();
    });

    el.syrupInput.addEventListener('input', renderSummary);
    el.extraInput.addEventListener('input', renderSummary);
    el.memoInput.addEventListener('input', renderSummary);

    el.submitBtn.addEventListener('click', submitFromDraft);

    el.addMenuBtn.addEventListener('click', addCustomMenu);
    el.customMenuInput.addEventListener('keydown', function (event) {
      if ( event.key === 'Enter' ) { event.preventDefault(); addCustomMenu(); }
    });

    el.mineDeleteBtn.addEventListener('click', function () {
      if ( myName ) { removeOrder(myName); }
    });

    el.lastOrderBtn.addEventListener('click', function () {
      var last = readJSON(LS_LAST);
      if ( !last || !last.menu ) { return; }
      var order = {
        name: myName, menu: last.menu, temp: last.temp || 'ICE',
        shot: Number(last.shot) || 0, caffeine: last.caffeine !== false,
        syrup: last.syrup || '', extra: last.extra || '', memo: last.memo || ''
      };
      submit(order, '지난번 메뉴로');
    });

    el.lastOrderEditBtn.addEventListener('click', function () {
      var last = readJSON(LS_LAST);
      if ( !last || !last.menu ) { return; }
      draft.menu = last.menu;
      draft.temp = last.temp === 'HOT' ? 'HOT' : 'ICE';
      draft.shot = Number(last.shot) || 0;
      draft.caffeine = last.caffeine !== false;
      el.syrupInput.value = last.syrup || '';
      el.extraInput.value = last.extra || '';
      el.memoInput.value = last.memo || '';
      renderMenus();
      renderOptions();
      renderSummary();
      toast('지난번 메뉴를 불러왔어요');
      window.scrollTo(0, 0);
    });

    el.boardMode.addEventListener('click', function (event) {
      var button = event.target.closest('button');
      if ( !button ) { return; }
      setBoardMode(button.getAttribute('data-mode'));
    });

    el.copyBtn.addEventListener('click', copyShare);
    el.selectAllBtn.addEventListener('click', function () {
      selectCopyArea();
      toast('전체 선택했어요. 복사 버튼을 눌러 주세요');
    });

    el.resetBtn.addEventListener('click', function () {
      el.resetConfirm.hidden = false;
      el.resetBtn.hidden = true;
    });
    el.resetCancelBtn.addEventListener('click', function () {
      el.resetConfirm.hidden = true;
      el.resetBtn.hidden = false;
    });
    el.resetConfirmBtn.addEventListener('click', resetRound);

    el.conn.addEventListener('click', function () {
      setConn('warn', '확인 중');
      loadState();
    });

    document.addEventListener('visibilitychange', function () {
      if ( !document.hidden ) { loadState(); }
    });

    window.addEventListener('online', function () { loadState(); });
  }

  /* ------------------------------------------------------------ 시작 */

  function start() {
    myName = (storeGet(LS_NAME) || '').trim();
    el.nameInput.value = myName;
    bind();
    renderOptions();
    renderSummary();
    renderQuick();
    renderNameChips();
    setConn('warn', '연결 중');
    loadState();
    scheduleNext(POLL_MS);
  }

  if ( document.readyState === 'loading' ) {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
}());
