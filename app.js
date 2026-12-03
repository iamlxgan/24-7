/* 우리 단식 — 로건 & 릴리
   단식 타이머 + 식단 달력 + 공용 JSON 저장소 동기화 */
(function () {
  'use strict';

  var STORE_URL = 'https://textdb.dev/api/data/4ccae21c-6cb1-453f-aa64-637a3b1152e6';
  var CACHE_KEY = 'woori-fasting-v1';
  var LAST_KEY = 'woori-fasting-last-sync';
  var NOTI_KEY = 'woori-fasting-notified';

  var WHOS = ['logan', 'lily'];
  var WHO = {
    logan: { name: '로건', color: '#86A9CE', eatStart: '12:00', eatEnd: '19:00', goal: 2000, waterGoal: 2000 },
    lily: { name: '릴리', color: '#DB9AA6', eatStart: '09:00', eatEnd: '19:00', goal: 1600, waterGoal: 2000 }
  };
  var WATER_STEP = 250;
  var cafeteria = null;
  var WATER_MAX = 20000;
  var MEALS = [
    { id: 'breakfast', label: '아침' },
    { id: 'lunch', label: '점심' },
    { id: 'dinner', label: '저녁' },
    { id: 'snack', label: '간식' }
  ];
  var QUICK = [
    { name: '아이스 아메리카노', kcal: 5 },
    { name: '닭가슴살', kcal: 150 },
    { name: '삶은계란 2개', kcal: 150 },
    { name: '샐러드', kcal: 250 },
    { name: '현미밥', kcal: 300 },
    { name: '그릭요거트', kcal: 120 }
  ];

  var $ = function (s) { return document.querySelector(s); };
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var fmt = function (n) { return Math.round(n).toLocaleString('ko-KR'); };

  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseYmd(s) { var p = String(s).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function longDate(s) {
    var d = parseYmd(s), names = '일월화수목금토';
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + names[d.getDay()] + '요일';
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function validTime(t) { return typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t); }
  function clampNum(v, min, max, fallback) {
    var n = Number(v);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  var today = new Date();
  var TODAY = ymd(today);
  function checkDayRollover() {
    var now = new Date();
    var nowStr = ymd(now);
    if (nowStr === TODAY) return;
    var oldY = ui.viewY, oldM = ui.viewM;
    var wasToday = ui.selected === TODAY;
    today = now;
    TODAY = nowStr;
    if (wasToday) ui.selected = TODAY;
    if (oldY === now.getFullYear() && oldM === now.getMonth()) {
      ui.viewY = now.getFullYear(); ui.viewM = now.getMonth();
    }
    $('#sheetDate').max = TODAY;
    renderCalendar(); renderStats(); renderTodayCard(); renderDayDetail(); renderWater();
  }

  /* ───────── 데이터 ───────── */
  function defSession() { return { startAt: 0, endAt: 0, eatMin: 0, t: 0 }; }
  function defaultDoc() {
    return {
      schema: 2,
      updatedAt: 0,
      settings: {
        logan: { eatStart: WHO.logan.eatStart, eatEnd: WHO.logan.eatEnd, goal: WHO.logan.goal, waterGoal: WHO.logan.waterGoal, t: 0 },
        lily: { eatStart: WHO.lily.eatStart, eatEnd: WHO.lily.eatEnd, goal: WHO.lily.goal, waterGoal: WHO.lily.waterGoal, t: 0 }
      },
      sessions: { logan: defSession(), lily: defSession() },
      fastDays: {},
      entries: {},
      water: {},
      workouts: {}
    };
  }

  function normalize(doc) {
    var d = defaultDoc();
    if (!doc || typeof doc !== 'object') return d;
    d.updatedAt = Number(doc.updatedAt) || 0;
    if (doc.settings && typeof doc.settings === 'object') {
      WHOS.forEach(function (who) {
        var s = doc.settings[who];
        if (!s || typeof s !== 'object') return;
        d.settings[who] = {
          eatStart: validTime(s.eatStart) ? s.eatStart : WHO[who].eatStart,
          eatEnd: validTime(s.eatEnd) ? s.eatEnd : WHO[who].eatEnd,
          goal: clampNum(s.goal, 800, 5000, WHO[who].goal),
          waterGoal: clampNum(s.waterGoal, 500, 5000, WHO[who].waterGoal),
          t: Number(s.t) || 0
        };
      });
    }
    if (doc.sessions && typeof doc.sessions === 'object') {
      WHOS.forEach(function (who) {
        var s = doc.sessions[who];
        if (!s || typeof s !== 'object') return;
        var startAt = Number(s.startAt) || 0;
        var endAt = Number(s.endAt) || 0;
        var tVal = Number(s.t) || 0;
        if (!startAt || !endAt || endAt < startAt) {
          d.sessions[who] = { startAt: 0, endAt: 0, eatMin: 0, t: tVal };
          return;
        }
        d.sessions[who] = {
          startAt: startAt,
          endAt: endAt,
          eatMin: clampNum(s.eatMin, 1, 1440, Math.round((endAt - startAt) / 60000)),
          t: tVal
        };
      });
    }
    if (doc.fastDays && typeof doc.fastDays === 'object') {
      Object.keys(doc.fastDays).forEach(function (key) {
        var v = doc.fastDays[key];
        if (!v || WHOS.indexOf(v.who) < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(v.date || '')) return;
        d.fastDays[v.who + '|' + v.date] = { who: v.who, date: v.date, del: !!v.del, t: Number(v.t) || 0 };
      });
    }
    if (doc.entries && typeof doc.entries === 'object') {
      Object.keys(doc.entries).forEach(function (id) {
        var e = doc.entries[id];
        if (!e || typeof e !== 'object' || WHOS.indexOf(e.who) < 0) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) return;
        d.entries[id] = {
          id: id, who: e.who, date: e.date,
          meal: MEALS.some(function (m) { return m.id === e.meal; }) ? e.meal : 'snack',
          name: String(e.name || '').slice(0, 40),
          kcal: clampNum(e.kcal, 0, 5000, 0),
          at: Number(e.at) || 0,
          del: !!e.del
        };
      });
    }
    if (doc.water && typeof doc.water === 'object') {
      Object.keys(doc.water).forEach(function (key) {
        var w = doc.water[key];
        if (!w || typeof w !== 'object') return;
        var p = String(key).split('|');
        if (p.length !== 2 || WHOS.indexOf(p[0]) < 0) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(p[1])) return;
        d.water[p[0] + '|' + p[1]] = { ml: clampNum(w.ml, 0, WATER_MAX, 0), t: Number(w.t) || 0 };
      });
    }
    if (doc.workouts && typeof doc.workouts === 'object') {
      Object.keys(doc.workouts).forEach(function (key) {
        var w = doc.workouts[key];
        if (!w || typeof w !== 'object') return;
        var p = String(key).split('|');
        if (p.length !== 2 || WHOS.indexOf(p[0]) < 0) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(p[1])) return;
        d.workouts[p[0] + '|' + p[1]] = { done: !!w.done, t: Number(w.t) || 0 };
      });
    }
    return d;
  }

  function loadCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      return raw ? normalize(JSON.parse(raw)) : null;
    } catch (e) { return null; }
  }
  function saveCache() {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch (e) {}
  }
  function loadNotified() {
    try { return JSON.parse(localStorage.getItem(NOTI_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveNotified() {
    try {
      var keys = Object.keys(notified);
      if (keys.length > 80) keys.slice(0, keys.length - 60).forEach(function (k) { delete notified[k]; });
      localStorage.setItem(NOTI_KEY, JSON.stringify(notified));
    } catch (e) {}
  }

  var state = loadCache() || defaultDoc();
  var lastSync = Number(localStorage.getItem(LAST_KEY)) || 0;
  var notified = loadNotified();

  var ui = {
    who: localStorage.getItem('wf-who') === 'lily' ? 'lily' : 'logan',
    tab: 'fasting',
    viewY: today.getFullYear(),
    viewM: today.getMonth(),
    selected: TODAY,
    sheetWho: 'logan',
    sheetMeal: 'lunch',
    sheetDate: TODAY
  };

  /* ───────── 시간 ───────── */
  function hmToSec(hm) {
    if (!validTime(hm)) return 0;
    var p = hm.split(':').map(Number);
    return p[0] * 3600 + p[1] * 60;
  }
  function eatLenSec(s) {
    var len = ((hmToSec(s.eatEnd) - hmToSec(s.eatStart)) + 86400) % 86400;
    return len === 0 ? 86400 : len;
  }
  function fmtHMS(sec) {
    sec = Math.max(0, Math.ceil(sec));
    return pad(Math.floor(sec / 3600)) + ':' + pad(Math.floor((sec % 3600) / 60)) + ':' + pad(sec % 60);
  }
  function hoursText(sec) {
    var m = Math.round(sec / 60), h = Math.floor(m / 60), mm = m % 60;
    return mm ? h + '시간 ' + mm + '분' : h + '시간';
  }
  function fmtClock(ms) {
    var d = new Date(ms);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function fmtClockSmart(ms) {
    var d = new Date(ms);
    if (sameDay(d, new Date())) return fmtClock(ms);
    var t = new Date();
    t.setDate(t.getDate() + 1);
    if (sameDay(d, t)) return '내일 ' + fmtClock(ms);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + fmtClock(ms);
  }

  function schedulePhase(s, now) {
    var start = hmToSec(s.eatStart), end = hmToSec(s.eatEnd);
    var nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds() + now.getMilliseconds() / 1000;
    var eatLen = eatLenSec(s);
    var since = ((nowSec - start) + 86400) % 86400;
    if (since < eatLen) {
      return { eating: true, manual: false, remain: eatLen - since, total: eatLen, elapsed: since };
    }
    var remain = ((start - nowSec) + 86400) % 86400;
    if (remain === 0) remain = 86400;
    var fastLen = 86400 - eatLen;
    return { eating: false, manual: false, remain: remain, total: fastLen, elapsed: fastLen - remain };
  }

  /* 식사 세션(직접 시작한 타이머)을 우선 적용 */
  function phaseFor(who, now) {
    var s = state.settings[who];
    var sess = state.sessions[who];
    var t = now.getTime();

    if (sess && sess.startAt && sess.endAt > t) {
      var total = (sess.endAt - sess.startAt) / 1000;
      return {
        eating: true, manual: true, sess: sess,
        remain: (sess.endAt - t) / 1000,
        total: Math.max(1, total),
        elapsed: Math.max(0, (t - sess.startAt) / 1000)
      };
    }

    if (sess && sess.startAt && sess.endAt && sess.endAt <= t) {
      var fastGoalSec = Math.max(3600, (1440 - (sess.eatMin || Math.round(eatLenSec(s) / 60))) * 60);
      var elapsed = Math.max(0, (t - sess.endAt) / 1000);
      var remain = Math.max(0, fastGoalSec - elapsed);
      return {
        eating: false, manual: true, sess: sess,
        remain: remain,
        total: fastGoalSec,
        elapsed: elapsed,
        completed: elapsed >= fastGoalSec
      };
    }

    return schedulePhase(s, now);
  }

  function bodyState(elapsedSec) {
    var h = elapsedSec / 3600;
    if (h < 3) return { label: '지금은 소화 중', burn: false };
    if (h < 12) return { label: '지금은 혈당 안정 중', burn: false };
    if (h < 16) return { label: '지금은 지방이 타는 중', burn: true };
    return { label: '지금은 집중 지방 연소 중', burn: true };
  }

  /* ───────── 단식 화면 ───────── */
  function renderPersonSwitch() {
    document.querySelectorAll('.person-seg button[data-who]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.who === ui.who);
    });
    document.documentElement.style.setProperty('--person', WHO[ui.who].color);
  }

  var lastPeopleKey = '';
  function renderPeopleStatus() {
    var now = new Date();
    var key = WHOS.map(function (who) {
      return who + ':' + (phaseFor(who, now).eating ? '1' : '0');
    }).join('|');
    if (key !== lastPeopleKey) {
      document.querySelectorAll('.person-seg button[data-who]').forEach(function (b) {
        var eating = phaseFor(b.dataset.who, now).eating;
        b.classList.toggle('is-eating', eating);
      });
      lastPeopleKey = key;
    }
  }

  function renderHero() {
    checkDayRollover();
    var s = state.settings[ui.who];
    var now = new Date();
    var p = phaseFor(ui.who, now);
    var active = p.eating && p.manual;

    var pill = $('#statePill');
    pill.classList.toggle('eating', p.eating || p.completed);
    $('#statePillText').textContent = p.eating ? '식사 가능' : (p.completed ? '단식 성공!' : '단식 중');

    if (p.eating) {
      $('#countdown').textContent = fmtHMS(p.remain);
      $('#countdownLabel').textContent = '식사 마감까지';
      $('#stateTitle').textContent = '지금은 먹어도 되어요!';
    } else {
      $('#countdown').textContent = fmtHMS(p.elapsed);
      $('#countdownLabel').textContent = p.completed ? '목표 달성! · 단식 경과' : ('단식 경과 · 목표 ' + Math.round(p.total / 3600) + '시간');
      $('#stateTitle').textContent = p.completed ? '단식 목표를 달성했어요!' : '지금은 참으세요!';
    }

    if (p.manual && !p.eating && p.completed && p.sess) {
      var goalDoneAt = p.sess.endAt + p.total * 1000;
      var doneDate = ymd(new Date(goalDoneAt));
      var curFd = state.fastDays[ui.who + '|' + doneDate];
      if (!curFd || curFd.del) {
        markFastDayDate(ui.who, doneDate, goalDoneAt);
      }
    }

    var sub;
    if (p.eating && p.manual) sub = fmtClockSmart(p.sess.endAt) + ' 종료 예정';
    else if (p.eating) sub = '다음 단식 ' + s.eatEnd;
    else {
      var nowSec = now.getHours() * 3600 + now.getMinutes() * 60;
      sub = '다음 식사 ' + (nowSec >= hmToSec(s.eatStart) ? '내일 ' : '') + s.eatStart;
    }
    $('#heroSub').textContent = sub;

    var badge = $('#bodyBadge');
    if (p.eating) {
      badge.hidden = true;
    } else {
      badge.hidden = false;
      var bs = bodyState(p.elapsed);
      var hh = Math.floor(p.elapsed / 3600);
      badge.textContent = bs.label + (hh >= 1 ? ' · ' + hh + '시간째' : '');
      badge.classList.toggle('burn', bs.burn);
    }

    var windowText;
    if (p.manual && p.eating && p.sess) {
      windowText = fmtClock(p.sess.startAt) + ' – ' + fmtClock(p.sess.endAt);
    } else {
      windowText = s.eatStart + ' – ' + s.eatEnd;
    }
    $('#windowText').textContent = windowText;
    $('#fastLenText').textContent = hoursText((1440 - (p.eating && p.sess ? p.sess.eatMin : eatLenSec(s) / 60)) * 60);

    var C = 2 * Math.PI * 111;
    var pct = Math.min(1, Math.max(0, p.elapsed / p.total));
    var ring = $('#ringProgress');
    ring.style.strokeDasharray = C.toFixed(1);
    ring.style.strokeDashoffset = (C * (1 - pct)).toFixed(1);

    var btn = $('#timerBtn');
    btn.textContent = active ? '단식 시작' : '식사 시작';
    btn.classList.toggle('secondary', active);

    var eatMs = eatLenSec(s) / 60 * 60000;
    $('#timerCaption').textContent = active
      ? fmtClockSmart(p.sess.endAt) + ' 종료 예정'
      : '지금 시작하면 ' + fmtClockSmart(Date.now() + eatMs) + '에 종료돼요';
    $('#timerLinks').hidden = !p.manual;

    checkSessionEnd();
    renderPeopleStatus();
  }

  function renderSettings() {
    var s = state.settings[ui.who];
    if (document.activeElement !== $('#eatStart')) $('#eatStart').value = s.eatStart;
    if (document.activeElement !== $('#eatEnd')) $('#eatEnd').value = s.eatEnd;
    var eatLen = eatLenSec(s);
    document.querySelectorAll('#presetRow button').forEach(function (b) {
      b.classList.toggle('active', Number(b.dataset.eat) * 60 === eatLen);
    });
  }

  function updateNotifyRow() {
    var btn = $('#notifyBtn'), val = $('#notifyState');
    if (!('Notification' in window)) {
      val.textContent = '지원 안 함';
      btn.disabled = true;
      return;
    }
    var perm = Notification.permission;
    val.textContent = perm === 'granted' ? '켜짐' : (perm === 'denied' ? '꺼짐' : '켜기');
    val.style.color = perm === 'granted' ? 'var(--green)' : (perm === 'denied' ? 'var(--gray)' : '');
  }

  /* ───────── 알림 · 사운드 ───────── */
  var audioCtx = null;
  function primeAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var o = audioCtx.createOscillator(), g = audioCtx.createGain();
      g.gain.value = 0.0001;
      o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + 0.01);
    } catch (e) {}
  }
  function playChime() {
    if (!audioCtx) return;
    try {
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var t0 = audioCtx.currentTime;
      [880, 1108.7, 1318.5].forEach(function (f, i) {
        var t = t0 + i * 0.18;
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(t); o.stop(t + 0.6);
      });
    } catch (e) {}
  }

  function showSystemNotification(who) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    var title = '식사 시간이 끝났어요';
    var opts = {
      body: WHO[who].name + ' · 이제 단식 시간이에요.',
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      tag: 'fast-end-' + who,
      renotify: true
    };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(function (reg) {
          if (reg && reg.showNotification) reg.showNotification(title, opts);
          else if (window.Notification) new Notification(title, opts);
        }).catch(function () {
          try { new Notification(title, opts); } catch (e) {}
        });
      } else {
        new Notification(title, opts);
      }
    } catch (e) {}
  }

  var bannerTimer = null;
  function notifyEnd(who) {
    if (who === ui.who) {
      $('#doneTitle').textContent = '식사 시간이 끝났어요';
      $('#doneBanner').hidden = false;
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(function () { $('#doneBanner').hidden = true; }, 12000);
    }
    playChime();
    showSystemNotification(who);
    if (navigator.vibrate) { try { navigator.vibrate([120, 80, 120]); } catch (e) {} }
  }

  function checkSessionEnd() {
    var s = state.sessions[ui.who];
    if (!s || !s.endAt) return;
    var now = Date.now();
    if (now < s.endAt) return;
    var key = ui.who + '|' + s.endAt;
    if (notified[key]) return;
    notified[key] = 1;
    saveNotified();
    if (now - s.endAt < 8 * 3600 * 1000 && sameDay(new Date(s.endAt), new Date())) notifyEnd(ui.who);
  }

  function requestNotify() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'granted') { showToast('알림이 켜져 있어요'); return; }
    if (Notification.permission === 'denied') { showToast('사파리 설정에서 알림을 허용해 주세요'); return; }
    primeAudio();
    try {
      Notification.requestPermission().then(function (perm) {
        updateNotifyRow();
        showToast(perm === 'granted' ? '식사 종료 알림을 켰어요' : '알림이 꺼져 있어요');
      }).catch(function () { updateNotifyRow(); });
    } catch (e) { updateNotifyRow(); }
  }

  /* ───────── 타이머 시작 / 종료 ───────── */
  function isFastDone(who, date) {
    var v = state.fastDays[who + '|' + date];
    return !!(v && !v.del);
  }

  function markFastDayDate(who, date, tVal) {
    var key = who + '|' + date;
    var cur = state.fastDays[key];
    if (!cur || cur.del) {
      state.fastDays[key] = { who: who, date: date, del: false, t: tVal || Date.now() };
      touch();
    }
  }

  function toggleFastDay(who, date) {
    var key = who + '|' + date;
    var done = isFastDone(who, date);
    state.fastDays[key] = { who: who, date: date, del: done, t: Date.now() };
    touch();
    showToast(WHO[who].name + (done ? ' 단식 체크를 풀었어요' : ' 단식 성공으로 체크했어요'));
  }

  function startEating(eatHours) {
    var who = ui.who;
    primeAudio();
    if ('Notification' in window && Notification.permission === 'default') {
      try { Notification.requestPermission().then(updateNotifyRow).catch(function () {}); } catch (e) {}
    }
    var now = Date.now();
    var eatMin = eatHours ? eatHours * 60 : Math.round(eatLenSec(state.settings[who]) / 60);
    if (eatHours) {
      var s = state.settings[who];
      var endSec = (hmToSec(s.eatStart) + eatHours * 3600) % 86400;
      var hh = pad(Math.floor(endSec / 3600)), mm = pad(Math.floor((endSec % 3600) / 60));
      updateSettings(who, { eatEnd: hh + ':' + mm });
    }
    state.sessions[who] = { startAt: now, endAt: now + eatMin * 60000, eatMin: eatMin, t: now };
    touch();
    showToast('식사 타이머 시작 · ' + fmtClockSmart(now + eatMin * 60000) + ' 종료');
  }

  function startFasting() {
    var who = ui.who;
    var now = Date.now();
    var prev = state.sessions[who] || defSession();
    state.sessions[who] = {
      startAt: prev.startAt || now,
      endAt: now,
      eatMin: prev.eatMin || Math.round(eatLenSec(state.settings[who]) / 60),
      t: now
    };
    notified[who + '|' + now] = 1;
    saveNotified();
    touch();
    showToast('단식을 시작했어요');
  }

  function openAdjustSheet() {
    var p = phaseOf(ui.who);
    var curMs = p.eating ? (p.sess.startAt || Date.now()) : (p.sess.endAt || Date.now());
    var dt = new Date(curMs);
    $('#adjustTime').value = pad(dt.getHours()) + ':' + pad(dt.getMinutes());
    $('#adjustDesc').textContent = p.eating
      ? '식사를 시작한 실제 시각으로 맞추면 종료 예정 시각도 함께 당겨져요.'
      : '단식을 시작한 실제 시각으로 맞추면 경과 시간이 바로 계산돼요.';
    openSheet($('#adjustSheet'), $('#adjustBackdrop'));
  }

  function closeAdjustSheet() {
    closeSheet($('#adjustSheet'), $('#adjustBackdrop'));
  }

  function applyAdjustStart(targetMs) {
    var who = ui.who;
    var p = phaseOf(who);
    var prev = state.sessions[who] || defSession();
    var now = Date.now();
    var eatMin = prev.eatMin || Math.round(eatLenSec(state.settings[who]) / 60);
    if (p.eating) {
      state.sessions[who] = { startAt: targetMs, endAt: targetMs + eatMin * 60000, eatMin: eatMin, t: now };
      showToast('식사 시작 시각을 ' + fmtClockSmart(targetMs) + '로 맞췄어요');
    } else {
      state.sessions[who] = { startAt: prev.startAt || targetMs, endAt: targetMs, eatMin: eatMin, t: now };
      showToast('단식 시작 시각을 ' + fmtClockSmart(targetMs) + '로 맞췄어요');
    }
    touch();
    closeAdjustSheet();
  }

  function resetTimer() {
    var who = ui.who;
    state.sessions[who] = { startAt: 0, endAt: 0, eatMin: 0, t: Date.now() };
    touch();
    showToast('기본 시간으로 초기화했어요');
  }

  /* ───────── 식단 화면 ───────── */
  function totals() {
    var map = {};
    Object.keys(state.entries).forEach(function (id) {
      var e = state.entries[id];
      if (e.del) return;
      var k = e.date + '|' + e.who;
      map[k] = (map[k] || 0) + e.kcal;
    });
    return map;
  }

  function renderStats() {
    var t = totals();
    var days = new Date(ui.viewY, ui.viewM + 1, 0).getDate();
    var goalDays = 0;
    for (var d = 1; d <= days; d++) {
      var date = ymd(new Date(ui.viewY, ui.viewM, d));
      var any = false, over = false;
      WHOS.forEach(function (who) {
        var v = t[date + '|' + who] || 0;
        if (v > 0) any = true;
        if (v > state.settings[who].goal) over = true;
      });
      if (any && !over) goalDays++;
    }
    $('#goalDays').textContent = goalDays + '일';

    var cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    if (!hasFastDay(ymd(cursor))) cursor.setDate(cursor.getDate() - 1);
    var streak = 0;
    while (streak < 366 && hasFastDay(ymd(cursor))) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    }
    $('#fastStreak').textContent = streak + '일 연속';
  }
  function hasFastDay(date) {
    return WHOS.some(function (who) { return isFastDone(who, date); });
  }

  function compactKcal(v) {
    if (!v) return '–';
    if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(v);
  }

  function renderCalendar() {
    var t = totals();
    $('#monthTitle').textContent = ui.viewY + '년 ' + (ui.viewM + 1) + '월';
    var days = new Date(ui.viewY, ui.viewM + 1, 0).getDate();
    var lead = (new Date(ui.viewY, ui.viewM, 1).getDay() + 6) % 7;
    var html = '';
    for (var i = 0; i < lead; i++) html += '<div class="cal-cell blank"></div>';
    for (var d = 1; d <= days; d++) {
      var date = ymd(new Date(ui.viewY, ui.viewM, d));
      var lk = t[date + '|logan'] || 0, lv = t[date + '|lily'] || 0;
      var lFast = isFastDone('logan', date), rFast = isFastDone('lily', date);
      var cls = 'cal-cell';
      if (date === TODAY) cls += ' today';
      if (date === ui.selected) cls += ' selected';
      if (lFast && rFast) cls += ' fast-both';
      var fastBadge = '';
      if (lFast && rFast) fastBadge = '<span class="cal-fast both" aria-label="둘 다 단식 성공">✓✓</span>';
      else if (lFast) fastBadge = '<span class="cal-fast logan" aria-label="로건 단식 성공">✓</span>';
      else if (rFast) fastBadge = '<span class="cal-fast lily" aria-label="릴리 단식 성공">✓</span>';
      var wo = WHOS.filter(function (who) { return workoutDone(who, date); })
        .map(function (who) { return '<i class="wo-dot ' + who + '"></i>'; }).join('');
      html += '<button type="button" class="' + cls + '" data-date="' + date + '">' +
        fastBadge +
        '<span class="cal-num">' + d + '</span>' +
        (wo ? '<span class="cal-wo">' + wo + '</span>' : '') +
        '</button>';
    }
    $('#calGrid').innerHTML = html;
  }

  function renderTodayCard() {
    var t = totals();
    $('#todayDate').textContent = (today.getMonth() + 1) + '월 ' + today.getDate() + '일';
    WHOS.forEach(function (who) {
      var v = t[TODAY + '|' + who] || 0;
      var goal = state.settings[who].goal;
      var cap = who.charAt(0).toUpperCase() + who.slice(1);
      $('#todayKcal' + cap).textContent = fmt(v);
      $('#todayGoal' + cap).textContent = ' / ' + fmt(goal);
      var bar = $('#todayBar' + cap);
      bar.style.width = Math.min(100, v / goal * 100) + '%';
      bar.classList.toggle('over', v > goal);
    });
  }

  function mealIndex(id) {
    for (var i = 0; i < MEALS.length; i++) if (MEALS[i].id === id) return i;
    return 9;
  }

  function personFastStreak(who) {
    var now = new Date();
    var cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (!isFastDone(who, ymd(cursor))) cursor.setDate(cursor.getDate() - 1);
    var n = 0;
    while (n < 366 && isFastDone(who, ymd(cursor))) {
      n++;
      cursor.setDate(cursor.getDate() - 1);
    }
    return n;
  }

  function renderDayDetail() {
    var dt = $('#dayTitle');
    if (dt) dt.textContent = longDate(ui.selected);
    var cafeHtml = '';
    var menu = cafeteria && cafeteria.days && cafeteria.days[ui.selected];
    if (menu) {
      var mainOf = function (s) { return String(s || '').split(' · ')[0]; };
      cafeHtml = '<details class="cafe-card">' +
        '<summary class="cafe-sum">' +
          '<div class="cafe-head"><b>스타필드 직원식당</b><span>반찬 보기 ›</span></div>' +
          '<div class="cafe-grid">' +
            '<div class="cafe-pill"><em>중식 1</em><b>' + esc(mainOf(menu.l1)) + '</b></div>' +
            '<div class="cafe-pill"><em>중식 2</em><b>' + esc(mainOf(menu.l2)) + '</b></div>' +
            '<div class="cafe-pill"><em>석식</em><b>' + esc(mainOf(menu.dn)) + '</b></div>' +
            '<div class="cafe-pill"><em>샐러드·샌드</em><b>' + esc(menu.sd) + '</b></div>' +
          '</div>' +
        '</summary>' +
        '<div class="cafe-full">' +
          '<div class="cafe-row"><em>중식 1</em><span>' + esc(menu.l1) + '</span></div>' +
          '<div class="cafe-row"><em>중식 2</em><span>' + esc(menu.l2) + '</span></div>' +
          '<div class="cafe-row"><em>석식</em><span>' + esc(menu.dn) + '</span></div>' +
        '</div>' +
      '</details>';
    }
    var cafeBox = $('#cafeBox');
    if (cafeBox) cafeBox.innerHTML = cafeHtml;
    var html = '';
    html += '<div class="pday-grid">';
    WHOS.forEach(function (who) {
      var s = state.settings[who];
      var items = Object.keys(state.entries).map(function (id) { return state.entries[id]; })
        .filter(function (e) { return !e.del && e.who === who && e.date === ui.selected; })
        .sort(function (a, b) { return mealIndex(a.meal) - mealIndex(b.meal) || a.at - b.at; });
      var total = items.reduce(function (sum, e) { return sum + e.kcal; }, 0);
      var goal = s.goal;
      var over = total > goal;

      var didWorkout = workoutDone(who, ui.selected);
      var didFast = isFastDone(who, ui.selected);
      var remainKcal = goal - total;
      var myStreak = personFastStreak(who);
      html += '<div class="pday ' + who + '">' +
        '<div class="pday-head">' +
          '<i class="who-dot ' + who + '"></i>' +
          '<span class="pday-name">' + WHO[who].name + '</span>' +
          '<span class="streak-pill">' + myStreak + '일째</span>' +
          '<button class="pday-plus" type="button" data-add="' + who + '" aria-label="' + WHO[who].name + ' 음식 추가">+</button>' +
        '</div>' +
        '<div class="pday-toggles">' +
          '<button class="wo' + (didWorkout ? ' done' : '') + '" type="button" data-wo="' + who + '" aria-pressed="' + (didWorkout ? 'true' : 'false') + '" aria-label="' + WHO[who].name + ' 운동 완료 표시">' +
            '<span class="wo-check"><svg class="ic"><use href="#i-check"></use></svg></span>' +
            '<span class="wo-label">' + (didWorkout ? '운동 완료' : '운동') + '</span>' +
          '</button>' +
          '<button class="wo fast-chk' + (didFast ? ' done' : '') + '" type="button" data-fast="' + who + '" aria-pressed="' + (didFast ? 'true' : 'false') + '" aria-label="' + WHO[who].name + ' 단식 성공 표시">' +
            '<span class="wo-check"><svg class="ic"><use href="#i-check"></use></svg></span>' +
            '<span class="wo-label">단식</span>' +
          '</button>' +
        '</div>' +
        '<div class="pday-remain' + (over ? ' over' : '') + '">' +
          '<span>' + (over ? '<b>' + fmt(total - goal) + '</b><small class="kcal-u"> kcal</small> 초과' : '<b>' + fmt(remainKcal) + '</b><small class="kcal-u"> kcal</small> 남음') + '</span>' +
        '</div>' +
        '<div class="goal-bar' + (over ? ' over' : '') + '"><i style="width:' + Math.min(100, total / goal * 100) + '%"></i></div>';

      var byMeal = {};
      items.forEach(function (e) { (byMeal[e.meal] = byMeal[e.meal] || []).push(e); });
      MEALS.forEach(function (m) {
        var list = byMeal[m.id];
        if (!list || !list.length) return;
        html += '<div class="meal-group"><span class="meal-label">' + m.label + '</span>';
        list.forEach(function (e) {
          html += '<div class="food-row">' +
            '<span class="food-name">' + esc(e.name) + '</span>' +
            '<span class="food-kcal">' + fmt(e.kcal) + '<em>kcal</em></span>' +
            '<button class="del" type="button" data-del="' + e.id + '" aria-label="' + esc(e.name) + ' 삭제">×</button>' +
            '</div>';
        });
        html += '</div>';
      });
      html += '</div>';
    });
    html += '</div>';
    $('#dayDetail').innerHTML = html;
  }

  /* ───────── 데이터 변경 ───────── */
  function updateSettings(who, patch) {
    var s = state.settings[who];
    state.settings[who] = {
      eatStart: patch.eatStart || s.eatStart,
      eatEnd: patch.eatEnd || s.eatEnd,
      goal: patch.goal !== undefined ? patch.goal : s.goal,
      waterGoal: patch.waterGoal !== undefined ? patch.waterGoal : s.waterGoal,
      t: Date.now()
    };
    touch();
  }
  function updateGoals(loganGoal, lilyGoal, loganWater, lilyWater) {
    var now = Date.now();
    state.settings.logan = {
      eatStart: state.settings.logan.eatStart, eatEnd: state.settings.logan.eatEnd,
      goal: loganGoal, waterGoal: loganWater, t: now
    };
    state.settings.lily = {
      eatStart: state.settings.lily.eatStart, eatEnd: state.settings.lily.eatEnd,
      goal: lilyGoal, waterGoal: lilyWater, t: now
    };
    touch();
  }
  function touch() {
    state.updatedAt = Date.now();
    saveCache();
    renderAll();
    scheduleSync();
  }

  function addFood(opts) {
    var id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    state.entries[id] = {
      id: id, who: opts.who, date: opts.date, meal: opts.meal,
      name: String(opts.name).trim().slice(0, 40),
      kcal: Math.round(opts.kcal), at: Date.now(), del: false
    };
    ui.selected = opts.date;
    var d = parseYmd(opts.date);
    ui.viewY = d.getFullYear(); ui.viewM = d.getMonth();
    touch();
    return id;
  }

  /* ───────── 물 마시기 ───────── */
  function waterMl(who, date) {
    var w = state.water[who + '|' + (date || TODAY)];
    return w ? Math.max(0, Math.round(w.ml || 0)) : 0;
  }
  function addWater(delta) {
    var who = ui.who;
    var key = who + '|' + TODAY;
    var cur = waterMl(who);
    var next = Math.max(0, Math.min(WATER_MAX, cur + delta));
    if (next === cur) {
      showToast(delta > 0 ? '한 번에 ' + fmt(WATER_MAX) + 'ml까지 기록할 수 있어요' : '오늘 기록이 0 ml예요');
      return;
    }
    state.water[key] = { ml: next, t: Date.now() };
    touch();
    showToast(WHO[who].name + ' · 물 ' + (delta > 0 ? '+' : '−') + Math.abs(delta) + 'ml · 오늘 ' + fmt(next) + ' ml');
  }
  function renderWater() {
    var who = ui.who;
    var ml = waterMl(who);
    var goal = state.settings[who].waterGoal || WHO[who].waterGoal;
    var pct = goal > 0 ? Math.round(ml / goal * 100) : 0;
    var fill = goal > 0 ? Math.min(1, ml / goal) : 0;
    $('#waterMl').textContent = fmt(ml);
    $('#waterGoalText').textContent = fmt(goal);
    $('#waterPct').textContent = pct + '%';
    $('#waterGoalBar').style.width = (fill * 100).toFixed(1) + '%';
    $('#waterRemain').textContent = ml >= goal ? '오늘 목표를 채웠어요' : fmt(goal - ml) + ' ml 남았어요';
    $('#waterRemain').style.color = ml >= goal ? '#248A3D' : '';
    WHOS.forEach(function (w) {
      var wMl = waterMl(w);
      var wGoal = state.settings[w].waterGoal || WHO[w].waterGoal;
      var wFill = wGoal > 0 ? Math.min(1, wMl / wGoal) : 0;
      var cap = w === 'logan' ? 'Logan' : 'Lily';
      var wrap = $('#brickWrap' + cap);
      if (wrap) {
        wrap.classList.toggle('done', wGoal > 0 && wMl >= wGoal);
      }
      var mlEl = $('#brickMl' + cap);
      if (mlEl) mlEl.textContent = fmt(wMl) + ' ml';
      var fullEl = $('#brickFull' + cap);
      if (fullEl) fullEl.hidden = !(wGoal > 0 && wMl >= wGoal);
      var card = document.querySelector('.brick-char[data-brick="' + w + '"]');
      if (card) card.classList.toggle('active', w === who);
    });
    var cups = Math.round(ml / WATER_STEP);
    var goalCups = Math.max(1, Math.round(goal / WATER_STEP));
    var wStreak = 0;
    var cur = new Date();
    var chkDate = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate());
    if ((state.water[who + '|' + ymd(chkDate)] && state.water[who + '|' + ymd(chkDate)].ml || 0) < goal) {
      chkDate.setDate(chkDate.getDate() - 1);
    }
    while (wStreak < 366) {
      var rec = state.water[who + '|' + ymd(chkDate)];
      if (!rec || rec.ml < goal) break;
      wStreak++;
      chkDate.setDate(chkDate.getDate() - 1);
    }
    var stEl = $('#waterStreak');
    if (stEl) stEl.textContent = '오늘 ' + cups + ' / ' + goalCups + '잔 · 2L 연속 ' + wStreak + '일째';
    $('#waterMinus').disabled = ml <= 0;
    renderWaterBoth();
  }
  function renderWaterBoth() {
    $('#waterBothStatus').innerHTML = WHOS.map(function (who) {
      return '<b class="ps-' + who + '">' + WHO[who].name + '</b> ' + fmt(waterMl(who)) + ' ml';
    }).join(' · ');
  }

  function deleteFood(id) {
    var e = state.entries[id];
    if (!e) return;
    var copy = JSON.parse(JSON.stringify(e));
    e.del = true; e.at = Date.now();
    touch();
    showToast('삭제했어요', '되돌리기', function () {
      var cur = state.entries[id] || copy;
      cur.del = false; cur.at = Date.now();
      state.entries[id] = cur;
      touch();
    });
  }

  /* ───────── 시트 ───────── */
  var sheetTimers = {};
  function openSheet(sheet, backdrop) {
    sheet.hidden = false; backdrop.hidden = false;
    requestAnimationFrame(function () {
      sheet.classList.add('open');
      backdrop.classList.add('show');
    });
    document.body.classList.add('locked');
  }
  function closeSheet(sheet, backdrop) {
    sheet.classList.remove('open');
    backdrop.classList.remove('show');
    document.body.classList.remove('locked');
    clearTimeout(sheetTimers[sheet.id]);
    sheetTimers[sheet.id] = setTimeout(function () {
      sheet.hidden = true; backdrop.hidden = true;
    }, 340);
  }

  function guessMeal() {
    var h = new Date().getHours();
    if (h < 10) return 'breakfast';
    if (h < 15) return 'lunch';
    if (h < 21) return 'dinner';
    return 'snack';
  }
  function mealLabel(id) {
    var m = MEALS.filter(function (x) { return x.id === id; })[0];
    return m ? m.label : '간식';
  }

  function openAdd(who) {
    ui.sheetWho = who || ui.who;
    ui.sheetDate = ui.selected;
    ui.sheetMeal = guessMeal();
    $('#sheetDate').value = ui.sheetDate;
    buildQuickGrid();
    renderAddSheet();
    $('#foodName').value = '';
    $('#foodKcal').value = '';
    openSheet($('#addSheet'), $('#addBackdrop'));
  }

  function renderAddSheet() {
    document.querySelectorAll('#sheetWho button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.who === ui.sheetWho);
    });
    document.querySelectorAll('#sheetMeal button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.meal === ui.sheetMeal);
    });
  }

  function estCafeKcal(name, isSet) {
    if (!isSet) {
      if (/샐러드/.test(name)) return 380;
      return 430;
    }
    if (/돈까스|치킨까스|보쌈|부대찌개|찜닭|스파게티/.test(name)) return 880;
    if (/카레|불고기|두루치기|샤브|비빔밥|오므라이스|덮밥/.test(name)) return 820;
    return 780;
  }

  function buildQuickGrid() {
    var html = '';
    var menu = cafeteria && cafeteria.days && cafeteria.days[ui.sheetDate];
    if (menu) {
      var mainOf = function (s) { return String(s || '').split(' · ')[0].trim(); };
      var sdParts = String(menu.sd || '').split('/').map(function (x) { return x.trim(); }).filter(Boolean);
      var sets = [
        { tag: '중식1', nm: mainOf(menu.l1) },
        { tag: '중식2', nm: mainOf(menu.l2) },
        { tag: '석식', nm: mainOf(menu.dn) }
      ].filter(function (x) { return x.nm; });
      html += sets.map(function (s) {
        var kc = estCafeKcal(s.nm, true);
        var fullName = s.nm + ' 정식';
        return '<button type="button" class="q-cafe" data-cn="' + esc(fullName) + '" data-ck="' + kc + '">' +
          '<span class="q-name"><em>' + s.tag + '</em>' + esc(fullName) + '</span>' +
          '<span class="q-kcal">' + kc + '</span></button>';
      }).join('');
      html += sdParts.map(function (nm) {
        var kc = estCafeKcal(nm, false);
        return '<button type="button" class="q-cafe" data-cn="' + esc(nm) + '" data-ck="' + kc + '">' +
          '<span class="q-name"><em>직식</em>' + esc(nm) + '</span>' +
          '<span class="q-kcal">' + kc + '</span></button>';
      }).join('');
    }
    html += QUICK.map(function (q, i) {
      return '<button type="button" data-q="' + i + '">' +
        '<span class="q-name">' + esc(q.name) + '</span>' +
        '<span class="q-kcal">' + q.kcal + '</span></button>';
    }).join('');
    $('#quickGrid').innerHTML = html;
  }

  function addQuickFood(i) {
    var q = QUICK[i];
    if (!q) return;
    addFood({ who: ui.sheetWho, meal: ui.sheetMeal, name: q.name, kcal: q.kcal, date: ui.sheetDate });
    showToast(WHO[ui.sheetWho].name + ' · ' + mealLabel(ui.sheetMeal) + '에 ' + q.name + ' ' + q.kcal + 'kcal 추가');
  }

  /* ───────── 토스트 ───────── */
  var toastTimer = null;
  function showToast(msg, actionLabel, actionFn) {
    var t = $('#toast');
    t.innerHTML = '<span>' + esc(msg) + '</span>' + (actionLabel ? '<button type="button">' + esc(actionLabel) + '</button>' : '');
    t.classList.add('show');
    clearTimeout(toastTimer);
    if (actionLabel) {
      t.querySelector('button').addEventListener('click', function () {
        if (actionFn) actionFn();
        hideToast();
      });
    }
    toastTimer = setTimeout(hideToast, actionLabel ? 5000 : 2300);
  }
  function hideToast() {
    $('#toast').classList.remove('show');
    clearTimeout(toastTimer);
  }

  /* ───────── 동기화 ───────── */
  var syncing = false, pendingSync = false, syncTimer = null;

  function mergeDocs(a, b) {
    a = normalize(a); b = normalize(b);
    var out = {
      schema: 2,
      updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
      settings: {}, sessions: {}, fastDays: {}, entries: {}, water: {}, workouts: {}
    };
    WHOS.forEach(function (who) {
      out.settings[who] = ((b.settings[who].t || 0) > (a.settings[who].t || 0)) ? b.settings[who] : a.settings[who];
      out.sessions[who] = ((b.sessions[who].t || 0) > (a.sessions[who].t || 0)) ? b.sessions[who] : a.sessions[who];
    });
    var fk = {};
    Object.keys(a.fastDays).forEach(function (k) { fk[k] = 1; });
    Object.keys(b.fastDays).forEach(function (k) { fk[k] = 1; });
    Object.keys(fk).forEach(function (k) {
      var x = a.fastDays[k], y = b.fastDays[k];
      out.fastDays[k] = !x ? y : (!y ? x : ((y.t || 0) > (x.t || 0) ? y : x));
    });
    var ids = {};
    Object.keys(a.entries).forEach(function (id) { ids[id] = 1; });
    Object.keys(b.entries).forEach(function (id) { ids[id] = 1; });
    Object.keys(ids).forEach(function (id) {
      var x = a.entries[id], y = b.entries[id];
      out.entries[id] = !x ? y : (!y ? x : ((y.at || 0) > (x.at || 0) ? y : x));
    });
    var wks = {};
    Object.keys(a.water).forEach(function (k) { wks[k] = 1; });
    Object.keys(b.water).forEach(function (k) { wks[k] = 1; });
    Object.keys(wks).forEach(function (k) {
      var x = a.water[k], y = b.water[k];
      out.water[k] = !x ? y : (!y ? x : ((y.t || 0) > (x.t || 0) ? y : x));
    });
    var wok = {};
    Object.keys(a.workouts).forEach(function (k) { wok[k] = 1; });
    Object.keys(b.workouts).forEach(function (k) { wok[k] = 1; });
    Object.keys(wok).forEach(function (k) {
      var x = a.workouts[k], y = b.workouts[k];
      out.workouts[k] = !x ? y : (!y ? x : ((y.t || 0) > (x.t || 0) ? y : x));
    });
    return out;
  }

  function needsPush(m, r) {
    if (!r) return true;
    for (var i = 0; i < WHOS.length; i++) {
      var who = WHOS[i];
      if ((m.settings[who].t || 0) > (r.settings[who].t || 0)) return true;
      if ((m.sessions[who].t || 0) > (r.sessions[who].t || 0)) return true;
    }
    var fk = Object.keys(m.fastDays);
    for (var j = 0; j < fk.length; j++) {
      var rf = r.fastDays[fk[j]];
      if (!rf || (m.fastDays[fk[j]].t || 0) > (rf.t || 0)) return true;
    }
    var ids = Object.keys(m.entries);
    for (var k = 0; k < ids.length; k++) {
      var a = m.entries[ids[k]], b = r.entries[ids[k]];
      if (!b || (a.at || 0) > (b.at || 0)) return true;
    }
    var wks = Object.keys(m.water);
    for (var w = 0; w < wks.length; w++) {
      var mw = m.water[wks[w]], rw = r.water[wks[w]];
      if (!rw || (mw.ml || 0) !== (rw.ml || 0) || (mw.t || 0) > (rw.t || 0)) return true;
    }
    var wok = Object.keys(m.workouts);
    for (var q = 0; q < wok.length; q++) {
      var mo = m.workouts[wok[q]], ro = r.workouts[wok[q]];
      if (!ro || !!mo.done !== !!ro.done || (mo.t || 0) > (ro.t || 0)) return true;
    }
    return false;
  }

  function prune(doc) {
    var cutoff = Date.now() - 60 * 24 * 3600 * 1000;
    Object.keys(doc.entries).forEach(function (id) {
      var e = doc.entries[id];
      if (e.del && e.at && e.at < cutoff) delete doc.entries[id];
    });
    return doc;
  }

  function setSync(mode) {
    var chip = $('#syncChip');
    chip.classList.toggle('syncing', mode === 'syncing');
    chip.classList.toggle('offline', mode === 'offline');
    $('#syncText').textContent = mode === 'syncing' ? '동기화 중' : (mode === 'offline' ? '오프라인' : '동기화됨');
    $('#syncDetail').textContent = mode === 'offline' ? '오프라인 · 기기에 저장됨' : (mode === 'syncing' ? '확인 중…' : '연결됨');
    renderLastSync();
  }
  function renderLastSync() {
    if (!lastSync) { $('#lastSyncText').textContent = '-'; return; }
    var diff = Date.now() - lastSync, txt;
    if (diff < 60000) txt = '방금';
    else if (diff < 3600000) txt = Math.floor(diff / 60000) + '분 전';
    else if (diff < 86400000) txt = Math.floor(diff / 3600000) + '시간 전';
    else txt = new Date(lastSync).toLocaleDateString('ko-KR');
    $('#lastSyncText').textContent = txt;
  }

  async function syncOnce() {
    if (syncing) { pendingSync = true; return false; }
    syncing = true;
    setSync('syncing');
    var ok = false;
    try {
      var res = await fetch(STORE_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error('GET ' + res.status);
      var text = (await res.text()).trim();
      var remote = text ? normalize(JSON.parse(text)) : null;
      var merged = mergeDocs(state, remote);
      state = merged;
      saveCache();
      renderAll();
      if (needsPush(merged, remote)) {
        var post = await fetch(STORE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(prune(merged))
        });
        if (!post.ok) throw new Error('POST ' + post.status);
      }
      lastSync = Date.now();
      localStorage.setItem(LAST_KEY, String(lastSync));
      setSync('ok');
      ok = true;
    } catch (err) {
      if (window.console) console.warn('sync failed', err);
      setSync('offline');
    } finally {
      syncing = false;
      if (pendingSync) { pendingSync = false; setTimeout(syncOnce, 300); }
    }
    return ok;
  }
  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncOnce, 700);
  }

  /* ───────── 운동 완료 ───────── */
  function workoutDone(who, date) {
    var w = state.workouts[who + '|' + (date || TODAY)];
    return !!(w && w.done);
  }
  function toggleWorkout(who) {
    var key = who + '|' + ui.selected;
    var was = workoutDone(who, ui.selected);
    state.workouts[key] = { done: !was, t: Date.now() };
    touch();
    showToast(WHO[who].name + ' · ' + (was ? '운동 표시를 지웠어요' : '운동 완료로 표시했어요'));
  }

  /* ───────── 렌더 ───────── */
  function renderAll() {
    renderPersonSwitch();
    renderHero();
    renderSettings();
    renderWater();
    updateNotifyRow();
    renderCalendar();
    renderStats();
    renderTodayCard();
    renderDayDetail();
    renderLastSync();
    if (!$('#addSheet').hidden) renderAddSheet();
  }

  function setTab(tab) {
    ui.tab = tab;
    ['fasting', 'food', 'water'].forEach(function (t) {
      var panel = $('#tab-' + t);
      if (panel) panel.hidden = t !== tab;
    });
    $('#pageTitle').textContent = tab === 'fasting' ? '단식' : (tab === 'food' ? '식단' : '물');
    document.querySelectorAll('.tab').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    if (tab === 'water') renderWater();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ───────── 이벤트 ───────── */
  function bind() {
    document.querySelectorAll('.person-seg button[data-who]').forEach(function (b) {
      b.addEventListener('click', function () {
        ui.who = b.dataset.who;
        localStorage.setItem('wf-who', ui.who);
        renderPersonSwitch();
        renderHero();
        renderSettings();
        renderWater();
      });
    });

    document.querySelectorAll('.tab').forEach(function (b) {
      b.addEventListener('click', function () { setTab(b.dataset.tab); });
    });

    $('#timerBtn').addEventListener('click', function () {
      var p = phaseFor(ui.who, new Date());
      if (p.eating && p.manual) startFasting();
      else openSheet($('#startSheet'), $('#startBackdrop'));
    });

    $('#startClose').addEventListener('click', function () { closeSheet($('#startSheet'), $('#startBackdrop')); });
    $('#startBackdrop').addEventListener('click', function () { closeSheet($('#startSheet'), $('#startBackdrop')); });
    $('#ratioList').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-ratio]');
      if (!b) return;
      startEating(Number(b.dataset.ratio));
      closeSheet($('#startSheet'), $('#startBackdrop'));
    });

    $('#timerReset').addEventListener('click', resetTimer);
    var rb = $('#reloadBtn');
    if (rb) rb.addEventListener('click', function () {
      showToast('새 버전 불러오는 중...');
      var jobs = [];
      if ('caches' in window) {
        jobs.push(caches.keys().then(function (ks) {
          return Promise.all(ks.map(function (k) { return caches.delete(k); }));
        }).catch(function () {}));
      }
      if ('serviceWorker' in navigator) {
        jobs.push(navigator.serviceWorker.getRegistrations().then(function (regs) {
          return Promise.all(regs.map(function (r) { return r.update().catch(function () {}); }));
        }).catch(function () {}));
      }
      Promise.all(jobs).finally(function () {
        location.replace(location.pathname + '?v=' + Date.now());
      });
    });
    $('#timerAdjust').addEventListener('click', openAdjustSheet);
    $('#adjustClose').addEventListener('click', closeAdjustSheet);
    $('#adjustBackdrop').addEventListener('click', closeAdjustSheet);
    $('#adjustQuick').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-ago]');
      if (!btn) return;
      var ago = Number(btn.dataset.ago) || 30;
      applyAdjustStart(Date.now() - ago * 60000);
    });
    $('#adjustApply').addEventListener('click', function () {
      var val = $('#adjustTime').value;
      if (!val || val.indexOf(':') < 0) return;
      var parts = val.split(':');
      var d = new Date();
      d.setHours(Number(parts[0]) || 0, Number(parts[1]) || 0, 0, 0);
      if (d.getTime() > Date.now() + 60000) d.setDate(d.getDate() - 1);
      applyAdjustStart(d.getTime());
    });

    $('#waterPlus').addEventListener('click', function () { addWater(WATER_STEP); });
    $('#waterMinus').addEventListener('click', function () { addWater(-WATER_STEP); });
    var bp = $('#brickPair');
    if (bp) bp.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-brick]');
      if (!b) return;
      ui.who = b.dataset.brick;
      renderPersonSwitch(); renderHero(); renderWater();
    });

    $('#presetRow').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-eat]');
      if (!b) return;
      var s = state.settings[ui.who];
      var end = hmToSec(s.eatEnd);
      var start = ((end - Number(b.dataset.eat) * 60) + 86400) % 86400;
      var str = pad(Math.floor(start / 3600)) + ':' + pad(Math.floor((start % 3600) / 60));
      updateSettings(ui.who, { eatStart: str, eatEnd: s.eatEnd });
    });

    ['#eatStart', '#eatEnd'].forEach(function (sel) {
      $(sel).addEventListener('change', function () {
        var a = $('#eatStart').value, b = $('#eatEnd').value;
        if (!a || !b) return;
        if (a === b) {
          showToast('시작과 종료 시간이 같을 수 없어요');
          renderSettings();
          return;
        }
        updateSettings(ui.who, { eatStart: a, eatEnd: b });
      });
    });

    $('#notifyBtn').addEventListener('click', requestNotify);

    $('#prevMonth').addEventListener('click', function () {
      ui.viewM -= 1;
      if (ui.viewM < 0) { ui.viewM = 11; ui.viewY -= 1; }
      renderCalendar(); renderStats();
    });
    $('#nextMonth').addEventListener('click', function () {
      ui.viewM += 1;
      if (ui.viewM > 11) { ui.viewM = 0; ui.viewY += 1; }
      renderCalendar(); renderStats();
    });

    $('#calGrid').addEventListener('click', function (ev) {
      var cell = ev.target.closest('[data-date]');
      if (!cell) return;
      ui.selected = cell.dataset.date;
      renderCalendar();
      renderDayDetail();
    });

    $('#dayDetail').addEventListener('click', function (ev) {
      var wo = ev.target.closest('[data-wo]');
      if (wo) { toggleWorkout(wo.dataset.wo); return; }
      var fs = ev.target.closest('[data-fast]');
      if (fs) { toggleFastDay(fs.dataset.fast, ui.selected); return; }
      var del = ev.target.closest('[data-del]');
      if (del) { deleteFood(del.dataset.del); return; }
      var add = ev.target.closest('[data-add]');
      if (add) openAdd(add.dataset.add);
    });

    var dayAddBtn = $('#dayAddBtn');
    if (dayAddBtn) dayAddBtn.addEventListener('click', function () { openAdd(ui.who); });

    $('#addClose').addEventListener('click', function () { closeSheet($('#addSheet'), $('#addBackdrop')); });
    $('#addBackdrop').addEventListener('click', function () { closeSheet($('#addSheet'), $('#addBackdrop')); });

    $('#sheetWho').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-who]');
      if (!b) return;
      ui.sheetWho = b.dataset.who;
      renderAddSheet();
    });
    $('#sheetMeal').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-meal]');
      if (!b) return;
      ui.sheetMeal = b.dataset.meal;
      renderAddSheet();
    });
    $('#sheetDate').addEventListener('change', function () {
      if ($('#sheetDate').value) { ui.sheetDate = $('#sheetDate').value; buildQuickGrid(); }
    });

    $('#quickGrid').addEventListener('click', function (ev) {
      var c = ev.target.closest('[data-cn]');
      if (c) {
        var cName = c.dataset.cn, cKcal = Number(c.dataset.ck);
        addFood({ who: ui.sheetWho, meal: ui.sheetMeal, name: cName, kcal: cKcal, date: ui.sheetDate });
        showToast(WHO[ui.sheetWho].name + ' · ' + mealLabel(ui.sheetMeal) + '에 ' + cName + ' ' + cKcal + 'kcal 추가');
        closeSheet($('#addSheet'), $('#addBackdrop'));
        return;
      }
      var b = ev.target.closest('[data-q]');
      if (!b) return;
      addQuickFood(Number(b.dataset.q));
      closeSheet($('#addSheet'), $('#addBackdrop'));
    });

    $('#foodForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var name = $('#foodName').value.trim();
      var raw = $('#foodKcal').value;
      var kcal = Number(raw);
      if (!name) { showToast('음식 이름을 적어 주세요'); $('#foodName').focus(); return; }
      if (raw === '' || !isFinite(kcal)) { showToast('칼로리를 적어 주세요'); $('#foodKcal').focus(); return; }
      if (kcal < 0 || kcal > 5000) { showToast('0~5,000 사이로 적어 주세요'); return; }
      addFood({ who: ui.sheetWho, meal: ui.sheetMeal, name: name, kcal: kcal, date: ui.sheetDate });
      showToast(WHO[ui.sheetWho].name + ' · ' + mealLabel(ui.sheetMeal) + '에 ' + name + ' ' + Math.round(kcal) + 'kcal 추가');
      $('#foodName').value = '';
      $('#foodKcal').value = '';
      $('#foodName').focus();
    });

    $('#settingsBtn').addEventListener('click', function () {
      $('#goalLogan').value = state.settings.logan.goal;
      $('#goalLily').value = state.settings.lily.goal;
      $('#waterGoalLogan').value = state.settings.logan.waterGoal;
      $('#waterGoalLily').value = state.settings.lily.waterGoal;
      renderLastSync();
      setSync(lastSync ? 'ok' : 'syncing');
      openSheet($('#settingsSheet'), $('#settingsBackdrop'));
    });
    $('#settingsClose').addEventListener('click', function () { closeSheet($('#settingsSheet'), $('#settingsBackdrop')); });
    $('#settingsBackdrop').addEventListener('click', function () { closeSheet($('#settingsSheet'), $('#settingsBackdrop')); });

    $('#saveGoals').addEventListener('click', function () {
      var lg = clampNum($('#goalLogan').value, 800, 5000, state.settings.logan.goal);
      var ly = clampNum($('#goalLily').value, 800, 5000, state.settings.lily.goal);
      var wl = clampNum($('#waterGoalLogan').value, 500, 5000, state.settings.logan.waterGoal);
      var wy = clampNum($('#waterGoalLily').value, 500, 5000, state.settings.lily.waterGoal);
      updateGoals(lg, ly, wl, wy);
      showToast('하루 목표를 저장했어요');
      closeSheet($('#settingsSheet'), $('#settingsBackdrop'));
    });

    $('#syncNow').addEventListener('click', function () {
      syncOnce().then(function (ok) { showToast(ok ? '동기화했어요' : '오프라인이라 기기에 저장했어요'); });
    });

    $('#copyLink').addEventListener('click', function () {
      var url = location.href;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () { showToast('링크를 복사했어요'); }, function () { showToast(url); });
      } else showToast(url);
    });

    $('#bannerClose').addEventListener('click', function () {
      $('#doneBanner').hidden = true;
      clearTimeout(bannerTimer);
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        renderHero();
        if (Date.now() - lastSync > 12000) syncOnce();
      }
    });
    window.addEventListener('online', function () { syncOnce(); });
    window.addEventListener('offline', function () { setSync('offline'); });
    window.addEventListener('focus', function () {
      renderHero();
      if (Date.now() - lastSync > 20000) syncOnce();
    });

    setInterval(function () {
      if (document.hidden) return;
      renderHero();
      if (Date.now() - lastSync > 18000) syncOnce();
      renderLastSync();
    }, 20000);
    setInterval(renderHero, 1000);
  }

  function init() {
    buildQuickGrid();
    $('#sheetDate').value = ui.selected;
    $('#sheetDate').max = TODAY;
    bind();
    renderAll();
    setSync(navigator.onLine === false ? 'offline' : 'syncing');
    if (navigator.onLine !== false) syncOnce();
    fetch('cafeteria.json?v=1').then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (d && d.days) { cafeteria = d; renderDayDetail(); }
    }).catch(function () {});

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      var swReloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (!swReloaded) { swReloaded = true; location.reload(); }
      });
      navigator.serviceWorker.register('sw.js').then(function (reg) {
        reg.update().catch(function () {});
      }).catch(function () {});
    }
  }

  init();
})();
