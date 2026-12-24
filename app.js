'use strict';

/* =========================================================
   Ritmo — Tarefas diárias
   Front-end em JavaScript puro, integrado à API local.
   ========================================================= */

(() => {
  const API = window.RITMO_API_BASE || '/api/tasks';
  const API_ROOT = API.replace(/\/tasks\/?$/, '');
  const LOGIN_API = `${API_ROOT}/login`;
  const LOGOUT_API = `${API_ROOT}/logout`;
  const SESSION_KEY = 'ritmo-session-token';
  const TITLE_MAX = 90;
  const NOTES_MAX = 240;
  const LINK_MAX = 500;
  const RING_CIRCUMFERENCE = 2 * Math.PI * 37;
  const THEME_KEY = 'ritmo-theme';
  const THEME_COLORS = { light: '#F4F1E9', dark: '#101713' };

  const FILTERS = {
    all: {
      label: 'Todas as tarefas',
      hint: 'Use as setas para definir o que vem primeiro.',
    },
    pending: {
      label: 'Para fazer',
      hint: 'O que ainda está esperando por você.',
    },
    urgent: {
      label: 'Urgentes',
      hint: 'Tarefas que pedem atenção primeiro.',
    },
    done: {
      label: 'Concluídas',
      hint: 'O que você já tirou do caminho.',
    },
  };

  const state = {
    tasks: [],
    activeView: 'deliveries',
    filter: 'all',
    scope: 'day', // 'day' = um dia escolhido no calendário; 'month' = mês inteiro
    selectedDate: todayISO(),
    calMonth: todayISO().slice(0, 7),
    calendarOpen: false,
    loading: true,
    loadError: null,
    editingId: null,
    deletingId: null,
    lastDeleted: null,
    busyIds: new Set(),
  };

  const els = {};

  let taskPeriodSnapshot = null;
  let toastTimer = null;
  let toastCallback = null;
  let announceTimer = null;
  let isSubmittingTask = false;
  let isDeletingTask = false;
  let orderSyncInFlight = false;
  let orderSyncQueued = false;
  let activeRequests = 0;

  window.RitmoLoading = {
    start() {
      activeRequests += 1;
      const indicator = document.getElementById('requestLoading');
      if (indicator && !indicator.open) indicator.showModal();
      let finished = false;
      return () => {
        if (finished) return;
        finished = true;
        activeRequests = Math.max(0, activeRequests - 1);
        if (activeRequests === 0 && indicator && indicator.open) indicator.close();
      };
    },
  };

  function getSessionToken() {
    const persistentToken = window.localStorage.getItem(SESSION_KEY);
    if (persistentToken) return persistentToken;

    const previousToken = window.sessionStorage.getItem(SESSION_KEY);
    if (!previousToken) return '';
    window.localStorage.setItem(SESSION_KEY, previousToken);
    window.sessionStorage.removeItem(SESSION_KEY);
    return previousToken;
  }

  function clearSessionToken() {
    window.localStorage.removeItem(SESSION_KEY);
    window.sessionStorage.removeItem(SESSION_KEY);
  }

  /* ---------------------------------------------------------
     Utilitários
     --------------------------------------------------------- */

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => {
      switch (character) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        case "'":
          return '&#39;';
        default:
          return character;
      }
    });
  }

  function capitalizeFirst(text) {
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  }

  /* ---------------------------------------------------------
     Links: campo "Link" e URLs dentro dos detalhes
     --------------------------------------------------------- */

  /** Devolve o href normalizado, "" para vazio ou null quando o endereço é inválido. */
  function normalizeLinkValue(value) {
    if (typeof value !== 'string') return '';
    let raw = value.trim();
    if (!raw) return '';
    // Rejeita esquemas perigosos (javascript:, data:, etc.) antes de completar o protocolo.
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:\/\//i.test(raw)) return null;
    if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;

    try {
      const url = new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      if (!url.hostname || (!url.hostname.includes('.') && url.hostname !== 'localhost')) return null;
      if (url.href.length > LINK_MAX) return null;
      return url.href;
    } catch {
      return null;
    }
  }

  function linkDisplayText(href) {
    try {
      const url = new URL(href);
      const host = url.hostname.replace(/^www\./i, '');
      const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
      const text = `${host}${path}`;
      return text.length > 48 ? `${text.slice(0, 45)}…` : text;
    } catch {
      return href;
    }
  }

  /** Separa pontuação final (".", ")", etc.) que não faz parte do endereço. */
  function trimLinkTail(candidate) {
    const closers = { ')': '(', ']': '[', '}': '{' };
    let url = candidate;
    let tail = '';
    while (url.length > 0) {
      const last = url.slice(-1);
      const isPunct = '.,;:!?'.includes(last);
      const isCloser = Object.prototype.hasOwnProperty.call(closers, last);
      if (!isPunct && !isCloser) break;
      if (isCloser) {
        const open = closers[last];
        const opens = url.split(open).length - 1;
        const closes = url.split(last).length - 1;
        if (closes <= opens) break;
      }
      tail = last + tail;
      url = url.slice(0, -1);
    }
    return { url, tail };
  }

  /** Escapa o texto dos detalhes e transforma URLs http(s)/www em links clicáveis. */
  function linkifyNotes(text) {
    if (!text) return '';
    const pattern = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
    let html = '';
    let lastIndex = 0;
    let match;

    while ((match = pattern.exec(text)) !== null) {
      const raw = match[0];
      const { url, tail } = trimLinkTail(raw);
      html += escapeHtml(text.slice(lastIndex, match.index));

      let href = url;
      if (/^www\./i.test(href)) href = `https://${href}`;

      let valid = false;
      if (/^https?:\/\//i.test(href)) {
        try {
          const parsed = new URL(href);
          valid = (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.includes('.');
        } catch {
          valid = false;
        }
      }

      if (valid) {
        html += `<a class="task-notes-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
      } else {
        html += escapeHtml(url);
      }
      html += escapeHtml(tail);
      lastIndex = match.index + raw.length;
    }

    html += escapeHtml(text.slice(lastIndex));
    return html;
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /* ---------------------------------------------------------
     Datas no calendário (sempre em horário local, AAAA-MM-DD)
     --------------------------------------------------------- */

  const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function toISODate(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function todayISO() {
    return toISODate(new Date());
  }

  function isValidISODate(value) {
    if (typeof value !== 'string') return false;
    const match = ISO_DATE_PATTERN.exec(value);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 1900 || year > 2999) return false;
    const probe = new Date(year, month - 1, day);
    return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day;
  }

  function dateFromTimestamp(value) {
    if (typeof value === 'string') {
      const ms = Date.parse(value);
      if (!Number.isNaN(ms)) return toISODate(new Date(ms));
    }
    return todayISO();
  }

  function normalizeTaskDate(value, createdAt) {
    return isValidISODate(value) ? value : dateFromTimestamp(createdAt);
  }

  function parseISODate(iso) {
    const [year, month, day] = iso.split('-').map(Number);
    return new Date(year, month - 1, day);
  }

  function addDaysISO(iso, amount) {
    const date = parseISODate(iso);
    date.setDate(date.getDate() + amount);
    return toISODate(date);
  }

  function easterSundayISO(year) {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return toISODate(new Date(year, month - 1, day));
  }

  function isNationalHoliday(iso) {
    const year = Number(iso.slice(0, 4));
    const fixedHolidays = new Set([
      `${year}-01-01`,
      `${year}-04-21`,
      `${year}-05-01`,
      `${year}-09-07`,
      `${year}-10-12`,
      `${year}-11-02`,
      `${year}-11-15`,
      `${year}-11-20`,
      `${year}-12-25`,
    ]);
    return fixedHolidays.has(iso) || addDaysISO(easterSundayISO(year), -2) === iso;
  }

  function nextBusinessDayISO(iso) {
    let next = addDaysISO(iso, 1);
    while (
      parseISODate(next).getDay() === 0 ||
      parseISODate(next).getDay() === 6 ||
      isNationalHoliday(next)
    ) {
      next = addDaysISO(next, 1);
    }
    return next;
  }

  function shiftMonthKey(monthKeyValue, amount) {
    const [year, month] = monthKeyValue.split('-').map(Number);
    const date = new Date(year, month - 1 + amount, 1);
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
  }

  function daysInMonth(monthKeyValue) {
    const [year, month] = monthKeyValue.split('-').map(Number);
    return new Date(year, month, 0).getDate();
  }

  function clampDateToMonth(iso, monthKeyValue) {
    const day = Number(iso.slice(8, 10));
    return `${monthKeyValue}-${pad2(Math.min(day, daysInMonth(monthKeyValue)))}`;
  }

  function monthName(monthKeyValue) {
    const [year, month] = monthKeyValue.split('-').map(Number);
    return new Intl.DateTimeFormat('pt-BR', { month: 'long' }).format(new Date(year, month - 1, 1));
  }

  function formatMonthLong(monthKeyValue) {
    return `${capitalizeFirst(monthName(monthKeyValue))} de ${monthKeyValue.slice(0, 4)}`;
  }

  function formatDayLong(iso, includeYear = false) {
    const date = parseISODate(iso);
    const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' }).format(date);
    const month = new Intl.DateTimeFormat('pt-BR', { month: 'long' }).format(date);
    const year = includeYear || date.getFullYear() !== new Date().getFullYear() ? ` de ${date.getFullYear()}` : '';
    return `${weekday}, ${date.getDate()} de ${month}${year}`;
  }

  function formatDayShort(iso) {
    const date = parseISODate(iso);
    const month = new Intl.DateTimeFormat('pt-BR', { month: 'short' }).format(date).replace('.', '');
    const year = date.getFullYear() !== new Date().getFullYear() ? ` de ${date.getFullYear()}` : '';
    return `${date.getDate()} de ${month}${year}`;
  }

  function formatWeekdayShort(iso) {
    return new Intl.DateTimeFormat('pt-BR', { weekday: 'short' }).format(parseISODate(iso));
  }

  function getDayTitle(iso) {
    const today = todayISO();
    if (iso === today) return `Hoje, ${formatDayShort(iso)}`;
    if (iso === addDaysISO(today, 1)) return `Amanhã, ${formatDayShort(iso)}`;
    if (iso === addDaysISO(today, -1)) return `Ontem, ${formatDayShort(iso)}`;
    return `${formatWeekdayShort(iso)}, ${formatDayShort(iso)}`;
  }

  /** Texto curto do período ativo (usado no selo ao lado do título da lista). */
  function getPeriodText() {
    if (state.scope === 'month') return formatMonthLong(state.calMonth);
    return getDayTitle(state.selectedDate);
  }

  function getHeadlineWord() {
    if (state.scope === 'month') return `em ${monthName(state.calMonth)}?`;
    const today = todayISO();
    if (state.selectedDate === today) return 'hoje?';
    if (state.selectedDate === addDaysISO(today, 1)) return 'amanhã?';
    return `no dia ${Number(state.selectedDate.slice(8, 10))}?`;
  }

  function getProgressTitle() {
    if (state.scope === 'month') return `Ritmo de ${monthName(state.calMonth)}`;
    const today = todayISO();
    if (state.selectedDate === today) return 'Ritmo de hoje';
    if (state.selectedDate === addDaysISO(today, 1)) return 'Ritmo de amanhã';
    if (state.selectedDate === addDaysISO(today, -1)) return 'Ritmo de ontem';
    return `Ritmo do dia ${Number(state.selectedDate.slice(8, 10))}`;
  }

  function formatTaskDateShort(iso) {
    const today = todayISO();
    if (iso === today) return 'Hoje';
    if (iso === addDaysISO(today, 1)) return 'Amanhã';
    if (iso === addDaysISO(today, -1)) return 'Ontem';
    return formatDayShort(iso);
  }

  function isNarrowLayout() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 940px)').matches;
  }

  /* ---------------------------------------------------------
     Tema claro / escuro
     --------------------------------------------------------- */

  function getTheme() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  }

  function applyTheme(theme, options = {}) {
    const { persist = false, announceChange = false } = options;
    const dark = theme === 'dark';

    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    if (els.themeColor) els.themeColor.setAttribute('content', dark ? THEME_COLORS.dark : THEME_COLORS.light);

    if (persist) {
      try {
        window.localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
      } catch {
        /* armazenamento indisponível: o tema continua valendo nesta sessão */
      }
    }

    if (announceChange) announce(`Modo ${dark ? 'escuro' : 'claro'} ativado.`);
  }

  function initTheme() {
    applyTheme(getTheme());

    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const syncWithSystem = (event) => {
      let stored = null;
      try {
        stored = window.localStorage.getItem(THEME_KEY);
      } catch {
        stored = null;
      }
      if (stored === 'dark' || stored === 'light') return;
      applyTheme(event.matches ? 'dark' : 'light');
    };

    if (typeof query.addEventListener === 'function') query.addEventListener('change', syncWithSystem);
    else if (typeof query.addListener === 'function') query.addListener(syncWithSystem);
  }

  function findTask(id) {
    return state.tasks.find((task) => task.id === id) || null;
  }

  function matchesStatus(task, filter = state.filter) {
    if (!task) return false;
    if (filter === 'pending') return !task.done;
    if (filter === 'urgent') return task.urgent && !task.done;
    if (filter === 'done') return task.done;
    return true;
  }

  function matchesPeriod(task) {
    if (!task || !isValidISODate(task.date)) return false;
    if (state.scope === 'month') return task.date.slice(0, 7) === state.calMonth;
    return task.date === state.selectedDate;
  }

  function matchesFilter(task, filter = state.filter) {
    return matchesPeriod(task) && matchesStatus(task, filter);
  }

  function getPeriodTasks() {
    return state.tasks.filter(matchesPeriod);
  }

  function getVisibleTasks() {
    return state.tasks.filter((task) => matchesFilter(task));
  }

  function getCounts() {
    let pending = 0;
    let urgent = 0;
    let done = 0;
    for (const task of getPeriodTasks()) {
      if (task.done) done += 1;
      else {
        pending += 1;
        if (task.urgent) urgent += 1;
      }
    }
    return { all: pending + done, pending, urgent, done };
  }

  /** Resumo por dia (para os pontinhos do calendário). */
  function getTaskDateSummary() {
    const map = new Map();
    for (const task of state.tasks) {
      if (!isValidISODate(task.date)) continue;
      let entry = map.get(task.date);
      if (!entry) {
        entry = { total: 0, pending: 0, urgent: 0, done: 0 };
        map.set(task.date, entry);
      }
      entry.total += 1;
      if (task.done) entry.done += 1;
      else {
        entry.pending += 1;
        if (task.urgent) entry.urgent += 1;
      }
    }
    return map;
  }

  function normalizeTasks(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((task) => task && typeof task === 'object' && typeof task.id === 'string')
      .map((task) => {
        const createdAt = typeof task.createdAt === 'string' ? task.createdAt : '';
        return {
          id: task.id,
          title: typeof task.title === 'string' ? task.title : '',
          notes: typeof task.notes === 'string' ? task.notes : '',
          link: normalizeLinkValue(typeof task.link === 'string' ? task.link : '') || '',
          urgent: Boolean(task.urgent),
          done: Boolean(task.done),
          date: normalizeTaskDate(task.date, createdAt),
          createdAt,
          updatedAt: typeof task.updatedAt === 'string' ? task.updatedAt : '',
        };
      });
  }

  /** Data padrão de uma nova tarefa: o dia (ou um dia do mês) que está em exibição. */
  function defaultTaskDate() {
    if (state.scope === 'day') return state.selectedDate;
    if (state.selectedDate.slice(0, 7) === state.calMonth) return state.selectedDate;
    const today = todayISO();
    if (today.slice(0, 7) === state.calMonth) return today;
    return `${state.calMonth}-01`;
  }

  /** Leva o calendário até a data informada, mantendo o modo atual (dia ou mês). */
  function focusPeriodOnDate(iso) {
    if (!isValidISODate(iso)) return;
    const previousMonth = state.calMonth;
    if (state.scope === 'month') {
      state.calMonth = iso.slice(0, 7);
      if (state.selectedDate.slice(0, 7) !== state.calMonth) state.selectedDate = iso;
    } else {
      state.selectedDate = iso;
      state.calMonth = iso.slice(0, 7);
    }
    if (state.calMonth !== previousMonth) syncDeliveryMonth();
  }

  function syncDeliveryMonth() {
    if (state.activeView === 'deliveries' && window.RitmoDeliveries) {
      window.RitmoDeliveries.setCalendarMonth(state.calMonth);
    }
  }

  window.RitmoCalendar = {
    setMonth(monthKey) {
      if (typeof monthKey !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) return;
      if (state.calMonth === monthKey) return;
      state.calMonth = monthKey;
      state.selectedDate = clampDateToMonth(state.selectedDate, monthKey);
      renderCalendar();
    },
  };

  async function request(path, options = {}) {
    const finishLoading = window.RitmoLoading.start();
    try {
    const config = {
      method: options.method || 'GET',
      headers: { Accept: 'application/json' },
    };
    const token = getSessionToken();
    if (token) config.headers.Authorization = `Bearer ${token}`;

    if (options.body !== undefined) {
      config.headers['Content-Type'] = 'application/json';
      config.body = JSON.stringify(options.body);
    }

    let response;
    try {
      response = await fetch(path, config);
    } catch {
      throw new ApiError(
        'Não foi possível conectar ao servidor. Verifique se ele está em execução (npm start).',
        0,
      );
    }

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const message = data && typeof data.error === 'string' ? data.error : 'Não foi possível concluir a operação.';
      if (response.status === 401) {
        clearSessionToken();
        showAuthScreen();
      }
      throw new ApiError(message, response.status);
    }

    return data;
    } finally {
      finishLoading();
    }
  }

  function showAuthScreen() {
    els.appShell.hidden = true;
    els.authScreen.hidden = false;
    els.logoutBtn.hidden = true;
    els.loginPassword.focus();
  }

  function hideAuthScreen() {
    els.authScreen.hidden = true;
    els.appShell.hidden = false;
    els.logoutBtn.hidden = false;
  }

  function setActiveView(view) {
    const showDeliveries = view === 'deliveries';
    const previousView = state.activeView;
    if (showDeliveries && (previousView === 'tasks' || !taskPeriodSnapshot)) {
      taskPeriodSnapshot = {
        scope: state.scope,
        selectedDate: state.selectedDate,
        calMonth: state.calMonth,
      };
    } else if (!showDeliveries && previousView === 'deliveries' && taskPeriodSnapshot) {
      Object.assign(state, taskPeriodSnapshot);
      taskPeriodSnapshot = null;
    }
    state.activeView = showDeliveries ? 'deliveries' : 'tasks';
    els.main.classList.toggle('is-deliveries', showDeliveries);
    for (const [page, active] of [
      [els.tasksPage, !showDeliveries],
      [els.deliveriesPage, showDeliveries],
    ]) {
      page.classList.toggle('main-view--inactive', !active);
      page.inert = !active;
      page.setAttribute('aria-hidden', String(!active));
    }
    els.openAddBtn.hidden = showDeliveries;
    els.deliveryAddBtn.hidden = !showDeliveries;
    for (const element of [
      els.progressTitle.closest('.side-progress'),
      els.deliveryProgress,
    ]) {
      const inactive = element === els.deliveryProgress ? !showDeliveries : showDeliveries;
      element.classList.toggle('sidebar-view--inactive', inactive);
      element.inert = inactive;
      element.setAttribute('aria-hidden', String(inactive));
    }
    for (const button of els.areaNavItems) {
      const active = button.dataset.view === state.activeView;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-current', active ? 'page' : 'false');
    }

    els.headingStart.textContent = showDeliveries ? 'Entregas' : 'O que vamos fazer';
    els.headlineEm.textContent = showDeliveries ? 'em foco' : 'hoje?';
    els.headerSub.textContent = showDeliveries
      ? 'Acompanhe o que chegou e valide cada entrega no seu ritmo.'
      : 'Organize o seu dia no seu ritmo — uma tarefa de cada vez.';
    renderDate();
    document.title = showDeliveries ? 'Ritmo — Entregas' : 'Ritmo — Tarefas diárias';

    if (showDeliveries && window.RitmoDeliveries) {
      syncDeliveryMonth();
      window.RitmoDeliveries.activate();
    } else if (!showDeliveries && previousView === 'deliveries') {
      renderAll();
    }
  }

  async function submitLogin(event) {
    event.preventDefault();
    els.loginError.hidden = true;
    els.loginSubmitBtn.disabled = true;
    const finishLoading = window.RitmoLoading.start();

    try {
      const response = await fetch(LOGIN_API, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: els.loginPassword.value }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || typeof data.token !== 'string') {
        throw new Error(data && typeof data.error === 'string' ? data.error : 'Não foi possível entrar.');
      }

      window.localStorage.setItem(SESSION_KEY, data.token);
      els.loginForm.reset();
      hideAuthScreen();
      setActiveView('deliveries');
      await loadTasks({ initial: true });
    } catch (error) {
      els.loginError.textContent = error.message || 'Não foi possível conectar ao servidor.';
      els.loginError.hidden = false;
      els.loginPassword.focus();
    } finally {
      finishLoading();
      els.loginSubmitBtn.disabled = false;
    }
  }

  async function logout() {
    try {
      await request(LOGOUT_API, { method: 'POST' });
    } catch (error) {
      console.warn('Não foi possível encerrar a sessão no servidor:', error.message);
    }
    clearSessionToken();
    state.tasks = [];
    if (window.RitmoDeliveries) window.RitmoDeliveries.reset();
    showAuthScreen();
  }

  /* ---------------------------------------------------------
     Data e saudação
     --------------------------------------------------------- */

  function renderDate() {
    const now = new Date();
    const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' }).format(now);
    const dayNumber = new Intl.DateTimeFormat('pt-BR', { day: '2-digit' }).format(now);
    const month = new Intl.DateTimeFormat('pt-BR', { month: 'long' }).format(now);
    const year = new Intl.DateTimeFormat('pt-BR', { year: 'numeric' }).format(now);
    const hour = now.getHours();

    const greeting = hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';
    const longDate = `${weekday}, ${Number(dayNumber)} de ${month}`;

    els.greeting.textContent = greeting;
    els.headerDate.textContent = capitalizeFirst(longDate);
    els.dateDay.textContent = dayNumber;
    els.dateWeekday.textContent = capitalizeFirst(weekday);
    els.dateFull.textContent = `${capitalizeFirst(month)} de ${year}`;
    els.dateCard.setAttribute('aria-label', `Hoje é ${longDate}.`);
    document.title = 'Ritmo — Tarefas diárias';
  }

  /* ---------------------------------------------------------
     Renderização: estrutura geral
     --------------------------------------------------------- */

  function renderChrome() {
    const counts = getCounts();
    const total = counts.all;
    const percent = total > 0 ? Math.round((counts.done / total) * 100) : 0;

    for (const button of els.navItems) {
      const filter = button.dataset.filter;
      const active = filter === state.filter;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-current', active ? 'true' : 'false');
      const count = button.querySelector('.nav-count');
      if (count) count.textContent = String(counts[filter]);
    }

    const statMeta = {
      all: {
        value: total,
        note: 'no período',
      },
      pending: {
        value: counts.pending,
        note:
          counts.pending === 0
            ? total === 0
              ? 'comece por aqui'
              : 'tudo em dia'
            : 'em aberto',
      },
      done: {
        value: counts.done,
        note: total === 0 ? 'do total' : `${percent}% do total`,
      },
      urgent: {
        value: counts.urgent,
        note:
          counts.urgent === 0
            ? 'nenhuma urgência'
            : counts.urgent === 1
              ? 'pede atenção'
              : 'pedem atenção',
      },
    };

    for (const button of els.statButtons) {
      const filter = button.dataset.filter;
      const meta = statMeta[filter];
      const active = filter === state.filter;

      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');

      const valueEl = button.querySelector('[data-stat]');
      if (valueEl) valueEl.textContent = String(meta.value);

      const unitEl = button.querySelector('[data-stat-unit]');
      if (unitEl) unitEl.textContent = meta.value === 1 ? 'tarefa' : 'tarefas';

      const noteEl = button.querySelector('[data-stat-note]');
      if (noteEl) noteEl.textContent = meta.note;
    }

    // Cartão de progresso (reflete o período escolhido no calendário)
    const monthView = state.scope === 'month';
    els.progressTitle.textContent = getProgressTitle();
    const offset = RING_CIRCUMFERENCE * (1 - percent / 100);
    els.ringFill.style.strokeDashoffset = String(offset);
    els.progressRing.classList.toggle('is-empty', percent === 0);
    els.progressPercent.textContent = `${percent}%`;
    els.progressRing.setAttribute('aria-label', `${percent}% das tarefas concluídas`);

    if (total === 0) {
      els.progressCount.textContent = 'Nenhuma tarefa ainda';
      els.progressMsg.textContent = monthView
        ? 'Um bom mês começa com o primeiro passo.'
        : 'Um bom dia começa com o primeiro passo.';
    } else {
      els.progressCount.textContent = `${counts.done} de ${total} ${total === 1 ? 'concluída' : 'concluídas'}`;
      if (percent === 100) {
        els.progressMsg.textContent = monthView
          ? 'Tudo pronto. Mês concluído — aproveite!'
          : 'Tudo pronto. Dia concluído — aproveite!';
      } else if (percent >= 50) {
        els.progressMsg.textContent = 'Mais da metade do caminho. Siga no seu ritmo.';
      } else if (counts.done > 0) {
        els.progressMsg.textContent = 'Você já começou. Um passo de cada vez.';
      } else {
        els.progressMsg.textContent = 'Escolha uma tarefa e comece pelo que importa.';
      }
    }

    // Título e selo do período
    if (state.activeView === 'tasks') {
      els.headlineEm.textContent = getHeadlineWord();
    }
    els.periodPillText.textContent = getPeriodText();
    els.periodPill.title = monthView
      ? 'Mostrando todas as tarefas do mês'
      : 'Mostrando as tarefas deste dia';

    // Cabeçalho da lista
    const visibleCount = state.loading || state.loadError ? 0 : getVisibleTasks().length;
    els.listTitle.textContent = FILTERS[state.filter].label;
    els.listHint.textContent = FILTERS[state.filter].hint;
    els.listCount.textContent = state.loading ? '…' : String(visibleCount);

    renderCalendar();
  }

  /* ---------------------------------------------------------
     Calendário: renderização e navegação
     --------------------------------------------------------- */

  function renderCalendar() {
    if (!els.calendarGrid) return;

    const active = document.activeElement;
    const activeDate =
      active && active.classList && active.classList.contains('cal-day') && els.calendarGrid.contains(active)
        ? active.dataset.date
        : null;

    const [year, month] = state.calMonth.split('-').map(Number);
    const firstWeekday = new Date(year, month - 1, 1).getDay();
    const totalDays = daysInMonth(state.calMonth);
    const today = todayISO();
    const summary = getTaskDateSummary();
    const cells = [];

    for (let blank = 0; blank < firstWeekday; blank += 1) {
      cells.push('<span class="cal-day cal-day--blank" aria-hidden="true"></span>');
    }

    for (let day = 1; day <= totalDays; day += 1) {
      const iso = `${state.calMonth}-${pad2(day)}`;
      const info = summary.get(iso);
      const selected = state.scope === 'day' && state.selectedDate === iso;
      const classes = ['cal-day'];
      if (iso === today) classes.push('is-today');
      if (selected) classes.push('is-selected');
      if (info) classes.push('has-tasks');

      const dots = [];
      if (info) {
        if (info.urgent > 0) dots.push('<span class="cal-dot cal-dot--urgent"></span>');
        if (info.pending - info.urgent > 0) dots.push('<span class="cal-dot cal-dot--pending"></span>');
        if (info.done > 0) dots.push('<span class="cal-dot cal-dot--done"></span>');
      }

      const tasksLabel = info
        ? `${info.total} ${info.total === 1 ? 'tarefa' : 'tarefas'}`
        : 'nenhuma tarefa';
      const label = `${formatDayLong(iso, true)}, ${tasksLabel}`;

      cells.push(
        `<button type="button" class="${classes.join(' ')}" data-date="${iso}" aria-pressed="${selected}" aria-label="${escapeHtml(label)}"${
          iso === today ? ' aria-current="date"' : ''
        }><span class="cal-day-num">${day}</span><span class="cal-dots" aria-hidden="true">${dots.join('')}</span></button>`,
      );
    }

    const remainder = (firstWeekday + totalDays) % 7;
    if (remainder !== 0) {
      for (let blank = remainder; blank < 7; blank += 1) {
        cells.push('<span class="cal-day cal-day--blank" aria-hidden="true"></span>');
      }
    }

    els.calendarTitle.textContent = formatMonthLong(state.calMonth);
    els.calendarGrid.setAttribute('aria-label', `Dias de ${formatMonthLong(state.calMonth)}`);
    els.calendarGrid.classList.toggle('is-month-view', state.scope === 'month');
    els.calendarGrid.innerHTML = cells.join('');

    for (const button of els.calScopeButtons) {
      const activeScope = button.dataset.scope === state.scope;
      button.classList.toggle('is-active', activeScope);
      button.setAttribute('aria-pressed', activeScope ? 'true' : 'false');
    }

    const todayActive = state.scope === 'day' && state.selectedDate === today;
    els.calToday.classList.toggle('is-current', todayActive);
    if (todayActive) els.calToday.setAttribute('aria-current', 'date');
    else els.calToday.removeAttribute('aria-current');

    const periodCount = getPeriodTasks().length;
    const periodTasksLabel = `${periodCount} ${periodCount === 1 ? 'tarefa' : 'tarefas'}`;
    if (state.scope === 'month') {
      els.calendarSummary.textContent =
        periodCount === 0
          ? `Nenhuma tarefa em ${monthName(state.calMonth)}`
          : `${periodTasksLabel} em ${monthName(state.calMonth)}`;
      els.calendarToggleTitle.textContent = formatMonthLong(state.calMonth);
      els.calendarToggleMeta.textContent =
        periodCount === 0 ? 'Nenhuma tarefa no mês' : `${periodTasksLabel} no mês`;
    } else {
      els.calendarSummary.textContent =
        periodCount === 0
          ? 'Nenhuma tarefa neste dia'
          : `${periodTasksLabel} em ${formatDayShort(state.selectedDate)}`;
      els.calendarToggleTitle.textContent = getDayTitle(state.selectedDate);
      els.calendarToggleMeta.textContent =
        periodCount === 0 ? 'Nenhuma tarefa no dia' : `${periodTasksLabel} no dia`;
    }

    if (activeDate) {
      const target = els.calendarGrid.querySelector(`.cal-day[data-date="${activeDate}"]`);
      if (target) target.focus({ preventScroll: true });
    }
  }

  function announcePeriod() {
    if (state.loading || state.loadError) return;
    const count = getPeriodTasks().length;
    if (state.scope === 'month') {
      announce(`${formatMonthLong(state.calMonth)}: ${count} ${count === 1 ? 'tarefa' : 'tarefas'} no mês.`);
      return;
    }
    announce(`${capitalizeFirst(formatDayLong(state.selectedDate, true))}: ${count} ${count === 1 ? 'tarefa' : 'tarefas'} neste dia.`);
  }

  function setCalendarOpen(open) {
    state.calendarOpen = Boolean(open);
    els.sideCalendar.classList.toggle('is-open', state.calendarOpen);
    els.calendarToggle.setAttribute('aria-expanded', state.calendarOpen ? 'true' : 'false');
  }

  function selectCalendarDate(iso) {
    if (!isValidISODate(iso)) return;
    if (state.scope === 'day' && state.selectedDate === iso) return;

    const narrow = isNarrowLayout();
    const wasOpen = state.calendarOpen;
    const previousMonth = state.calMonth;

    state.scope = 'day';
    state.selectedDate = iso;
    state.calMonth = iso.slice(0, 7);
    if (state.calMonth !== previousMonth) syncDeliveryMonth();
    if (narrow) setCalendarOpen(false);

    renderAll({ enter: true });
    announcePeriod();

    if (narrow && wasOpen) {
      els.calendarToggle.focus({ preventScroll: true });
    } else {
      const target = els.calendarGrid.querySelector(`.cal-day[data-date="${iso}"]`);
      if (target) target.focus({ preventScroll: true });
    }
  }

  function setScope(scope) {
    if (scope !== 'day' && scope !== 'month') return;
    if (state.scope === scope) return;

    state.scope = scope;
    if (scope === 'day' && state.selectedDate.slice(0, 7) !== state.calMonth) {
      const today = todayISO();
      state.selectedDate = today.slice(0, 7) === state.calMonth ? today : `${state.calMonth}-01`;
    }

    renderAll({ enter: true });
    announcePeriod();
  }

  function shiftCalendarMonth(delta) {
    const nextMonth = shiftMonthKey(state.calMonth, delta);
    state.calMonth = nextMonth;
    if (state.selectedDate.slice(0, 7) !== nextMonth) {
      state.selectedDate = clampDateToMonth(state.selectedDate, nextMonth);
    }
    syncDeliveryMonth();
    renderAll({ enter: true });
    announcePeriod();
  }

  function goToToday() {
    const today = todayISO();
    const alreadyToday = state.scope === 'day' && state.selectedDate === today && state.calMonth === today.slice(0, 7);
    if (alreadyToday) {
      announce('Você já está vendo as tarefas de hoje.');
      return;
    }

    state.scope = 'day';
    state.selectedDate = today;
    state.calMonth = today.slice(0, 7);
    syncDeliveryMonth();
    if (isNarrowLayout()) setCalendarOpen(false);
    renderAll({ enter: true });
    announcePeriod();
  }

  function skeletonMarkup(count = 3) {
    return Array.from(
      { length: count },
      () => '<div class="task-skeleton" aria-hidden="true"></div>',
    ).join('');
  }

  function emptyArtMarkup() {
    return `
      <svg class="empty-art" viewBox="0 0 240 172" role="presentation" aria-hidden="true" focusable="false">
        <ellipse cx="120" cy="155" rx="76" ry="8" fill="#E9E2D7" opacity="0.75"/>
        <path d="M36 105c-8-36 15-77 56-85 42-8 92 12 108 47 16 35 0 69-37 80-38 11-117 3-127-42Z" fill="#F3EEE4"/>
        <circle cx="45" cy="47" r="24" fill="#F6DDD8"/>
        <path d="M45 36.5l2.5 6.6 6.6 2.5-6.6 2.5-2.5 6.6-2.5-6.6-6.6-2.5 6.6-2.5Z" fill="#FDF8F1"/>
        <circle cx="199" cy="48" r="17" fill="#F8E9C8"/>
        <circle cx="35" cy="133" r="17" fill="#DCE9DD"/>
        <circle cx="213" cy="115" r="10" fill="#E8E0F0"/>
        <rect x="82" y="34" width="88" height="112" rx="16" fill="#DBD2C5" opacity="0.45"/>
        <rect x="78" y="29" width="88" height="112" rx="16" fill="#FFFFFF" stroke="#E5DDD1" stroke-width="2"/>
        <rect x="101" y="20" width="42" height="19" rx="9.5" fill="#2F4A3D"/>
        <circle cx="122" cy="29.5" r="3.2" fill="#FCF8EF"/>
        <circle cx="96" cy="66" r="6.6" fill="#DDEBDD" stroke="#A9C4AF" stroke-width="1.6"/>
        <path d="m93.2 66.1 2 2 3.6-3.9" fill="none" stroke="#3F6351" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        <rect x="108" y="60.5" width="39" height="4.6" rx="2.3" fill="#D6D0C6"/>
        <rect x="108" y="68.5" width="25" height="3.6" rx="1.8" fill="#EAE5DD"/>
        <rect x="85" y="82" width="74" height="24" rx="8" fill="#FBEAE6"/>
        <circle cx="96" cy="94" r="6.2" fill="#F5D5D0"/>
        <path d="M96 90.3v4.1" fill="none" stroke="#B55C56" stroke-width="1.5" stroke-linecap="round"/>
        <circle cx="96" cy="97.2" r="0.9" fill="#B55C56"/>
        <rect x="108" y="89.5" width="37" height="4.6" rx="2.3" fill="#D6A19B"/>
        <rect x="108" y="96.5" width="23" height="3.6" rx="1.8" fill="#E7BFBA"/>
        <circle cx="96" cy="123" r="6.6" fill="#FBF0D8" stroke="#E7CE9D" stroke-width="1.6"/>
        <rect x="108" y="117.5" width="33" height="4.6" rx="2.3" fill="#D6D0C6"/>
        <rect x="108" y="125.5" width="22" height="3.6" rx="1.8" fill="#EAE5DD"/>
        <circle cx="166" cy="132" r="17" fill="#FFFFFF"/>
        <circle cx="166" cy="132" r="14" fill="#2F4A3D"/>
        <path d="m159.8 132.2 4.1 4.1 8.1-8.6" fill="none" stroke="#FCF8EF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M58 101c5-5 11-5 15-2-4 4-10 5-15 2Z" fill="#BFD3C3"/>
        <path d="M56 106c3-5 7-8 11-8" fill="none" stroke="#8DAA95" stroke-width="1.6" stroke-linecap="round"/>
      </svg>
    `;
  }

  function emptyContent() {
    const today = todayISO();
    const todayHere =
      state.scope === 'day' ? state.selectedDate === today : state.calMonth === today.slice(0, 7);
    const periodEmpty = getPeriodTasks().length === 0;

    // Nenhuma tarefa no período escolhido (dia ou mês)
    if (periodEmpty) {
      if (state.tasks.length === 0) {
        if (state.filter === 'urgent') {
          return {
            title: 'Nenhuma urgência por aqui',
            text: 'Adicione uma tarefa e marque-a como urgente para vê-la nesta lista.',
            action: 'new',
            label: 'Nova tarefa',
          };
        }
        if (state.filter === 'done') {
          return {
            title: 'Nada concluído ainda',
            text: 'Adicione uma tarefa e marque-a como concluída para vê-la aqui.',
            action: 'new',
            label: 'Nova tarefa',
          };
        }
        if (state.scope === 'month' && !todayHere) {
          return {
            title: 'Mês sem tarefas',
            text: `Nenhuma tarefa em ${formatMonthLong(state.calMonth)}. Adicione a primeira e comece pelo que importa.`,
            action: 'new',
            label: 'Nova tarefa',
            secondary: 'today',
            secondaryLabel: 'Ir para hoje',
          };
        }
        return {
          title: 'Seu dia está em branco',
          text: 'Adicione sua primeira tarefa e comece pelo que importa. Pequenos passos já contam.',
          action: 'new',
          label: 'Nova tarefa',
        };
      }

      // Existem tarefas em outros dias/meses, mas não neste período
      if (state.scope === 'month') {
        return {
          title: todayHere ? 'Seu mês está em branco' : 'Nada marcado neste mês',
          text: `Nenhuma tarefa em ${formatMonthLong(state.calMonth)}. Escolha outro mês no calendário ou adicione uma nova tarefa.`,
          action: 'new',
          label: 'Nova tarefa',
          secondary: todayHere ? null : 'today',
          secondaryLabel: 'Ir para hoje',
        };
      }
      return {
        title: todayHere ? 'Seu dia está em branco' : 'Nada marcado para este dia',
        text: todayHere
          ? 'Nenhuma tarefa para hoje. Escolha outro dia no calendário ou adicione uma nova tarefa.'
          : `Nenhuma tarefa em ${formatDayLong(state.selectedDate)}. Escolha outro dia no calendário ou adicione uma nova tarefa.`,
        action: 'new',
        label: 'Nova tarefa',
        secondary: todayHere ? null : 'today',
        secondaryLabel: 'Ir para hoje',
      };
    }

    if (state.filter === 'pending') {
      return {
        title: 'Tudo em ordem por aqui',
        text: 'Você concluiu todas as tarefas do período. Aproveite a pausa — você mereceu.',
        action: 'filter',
        filter: 'all',
        label: 'Ver todas as tarefas',
      };
    }
    if (state.filter === 'urgent') {
      return {
        title: 'Nenhuma urgência no momento',
        text: 'Nada está marcado como urgente agora. Se algo mudar, use a bandeirinha em qualquer tarefa.',
        action: 'filter',
        filter: 'pending',
        label: 'Ver para fazer',
      };
    }
    if (state.filter === 'done') {
      return {
        title: 'Nada concluído ainda',
        text: 'Quando você marcar uma tarefa como concluída, ela vai aparecer aqui.',
        action: 'filter',
        filter: 'pending',
        label: 'Ver para fazer',
      };
    }
    return {
      title: 'Nenhuma tarefa por aqui',
      text: 'Adicione uma nova tarefa para começar.',
      action: 'new',
      label: 'Nova tarefa',
    };
  }

  function emptyMarkup() {
    const content = emptyContent();
    const icon = content.action === 'new' ? 'plus' : 'list';
    const secondary =
      content.secondary === 'today'
        ? `<button type="button" class="btn btn-ghost" data-empty-action="today">${escapeHtml(content.secondaryLabel)}</button>`
        : '';
    return `
      <div class="empty-state">
        ${emptyArtMarkup()}
        <h3 class="empty-title">${escapeHtml(content.title)}</h3>
        <p class="empty-text">${escapeHtml(content.text)}</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary" data-empty-action="${content.action}"${
            content.filter ? ` data-empty-filter="${content.filter}"` : ''
          }>
            <svg aria-hidden="true"><use href="#icon-${icon}"/></svg>
            <span>${escapeHtml(content.label)}</span>
          </button>
          ${secondary}
        </div>
      </div>
    `;
  }

  function errorMarkup(message) {
    return `
      <div class="error-state" role="alert">
        <div class="error-icon" aria-hidden="true"><svg><use href="#icon-alert"/></svg></div>
        <h3 class="empty-title">Não conseguimos carregar suas tarefas</h3>
        <p class="empty-text">${escapeHtml(message)}</p>
        <button type="button" class="btn btn-primary" data-empty-action="retry">
          <svg aria-hidden="true"><use href="#icon-refresh"/></svg>
          <span>Tentar novamente</span>
        </button>
      </div>
    `;
  }

  function taskMarkup(task, index, total, { enter = false } = {}) {
    const id = escapeHtml(task.id);
    const label = escapeHtml(task.title);
    const classes = ['task'];
    if (task.urgent) classes.push('is-urgent');
    if (task.done) classes.push('is-done');
    if (enter) classes.push('task-enter');

    const notes = task.notes ? `<p class="task-notes">${linkifyNotes(task.notes)}</p>` : '';
    const safeLink = normalizeLinkValue(task.link) || '';
    const linkChip = safeLink
      ? `<a class="task-link" href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(safeLink)}" aria-label="Abrir link: ${escapeHtml(safeLink)} (abre em nova aba)"><svg aria-hidden="true"><use href="#icon-link"/></svg><span>${escapeHtml(linkDisplayText(safeLink))}</span><svg class="task-link-ext" aria-hidden="true"><use href="#icon-external"/></svg></a>`
      : '';
    const urgentBadge = task.urgent
      ? '<span class="task-badge-urgent"><svg aria-hidden="true"><use href="#icon-flag"/></svg>Urgente</span>'
      : '';
    // No modo Mês cada cartão mostra o dia ao qual pertence.
    const dateChip =
      state.scope === 'month'
        ? `<span class="task-date"><svg aria-hidden="true"><use href="#icon-calendar"/></svg>${escapeHtml(formatTaskDateShort(task.date))}</span>`
        : '';

    const checkLabel = `${task.done ? 'Reabrir' : 'Concluir'} tarefa: ${label}`;
    const flagLabel = `${task.urgent ? 'Remover urgência de' : 'Marcar como urgente'}: ${label}`;
    const isToday = task.date === todayISO();

    return `
      <article class="${classes.join(' ')}" data-id="${id}" role="listitem">
        <button type="button" class="task-check" data-action="toggle" role="checkbox" aria-checked="${task.done}" aria-label="${checkLabel}" title="${task.done ? 'Reabrir tarefa' : 'Marcar como concluída'}">
          <svg aria-hidden="true"><use href="#icon-check"/></svg>
        </button>

        <div class="task-body">
          <div class="task-title-row">
            <h3 class="task-title">${escapeHtml(task.title)}</h3>
            ${dateChip}
            ${urgentBadge}
          </div>
          ${notes}
          ${linkChip}
        </div>

        <div class="task-actions" role="group" aria-label="Ações da tarefa">
          <button type="button" class="icon-btn flag-btn" data-action="urgent" aria-pressed="${task.urgent}" aria-label="${flagLabel}" title="${task.urgent ? 'Remover urgência' : 'Marcar como urgente'}">
            <svg aria-hidden="true"><use href="#icon-flag"/></svg>
          </button>
          <span class="action-divider" aria-hidden="true"></span>
          <button type="button" class="icon-btn move-btn" data-action="up" aria-label="Mover para cima: ${label}" title="${index === 0 ? 'Já está no topo' : 'Mover para cima'}" ${index === 0 ? 'disabled' : ''}>
            <svg aria-hidden="true"><use href="#icon-arrow-up"/></svg>
          </button>
          <button type="button" class="icon-btn move-btn" data-action="down" aria-label="Mover para baixo: ${label}" title="${index === total - 1 ? 'Já está no final' : 'Mover para baixo'}" ${index === total - 1 ? 'disabled' : ''}>
            <svg aria-hidden="true"><use href="#icon-arrow-down"/></svg>
          </button>
          <span class="action-divider" aria-hidden="true"></span>
          <button type="button" class="icon-btn next-business-day-btn" data-action="next-business-day" aria-label="Mover para o próximo dia útil: ${label}" title="Mover para o próximo dia útil">
            <svg aria-hidden="true"><use href="#icon-calendar-next"/></svg>
          </button>
          <button type="button" class="icon-btn move-to-today-btn" data-action="move-to-today" aria-label="Mover para hoje: ${label}" title="${isToday ? 'A tarefa já está marcada para hoje' : 'Mover para hoje'}" ${isToday ? 'disabled' : ''}>
            <svg aria-hidden="true"><use href="#icon-calendar-today"/></svg>
          </button>
          <button type="button" class="icon-btn edit-btn" data-action="edit" aria-label="Editar tarefa: ${label}" title="Editar tarefa">
            <svg aria-hidden="true"><use href="#icon-pencil"/></svg>
          </button>
          <button type="button" class="icon-btn delete-btn" data-action="delete" aria-label="Excluir tarefa: ${label}" title="Excluir tarefa">
            <svg aria-hidden="true"><use href="#icon-trash"/></svg>
          </button>
        </div>
      </article>
    `;
  }

  function determineFocusElement(target, visibleTasks) {
    if (!target) return null;
    let selector = target.selector || '.task-check';

    if (target.action === 'up' || target.action === 'down') {
      selector = `.move-btn[data-action="${target.action}"]`;
    }

    const safeId = window.CSS && typeof window.CSS.escape === 'function' ? window.CSS.escape(target.id) : target.id;
    const row = els.taskList.querySelector(`.task[data-id="${safeId}"]`);

    if (row) {
      const candidate = row.querySelector(selector);
      if (candidate && !candidate.disabled) return candidate;

      if (target.action === 'up' || target.action === 'down') {
        const otherAction = target.action === 'up' ? 'down' : 'up';
        const other = row.querySelector(`.move-btn[data-action="${otherAction}"]`);
        if (other && !other.disabled) return other;
      }

      const fallback = row.querySelector('.edit-btn') || row.querySelector('.delete-btn');
      if (fallback && !fallback.disabled) return fallback;
    }

    // Se a tarefa saiu do filtro atual, foca a primeira tarefa visível.
    const firstCheck = els.taskList.querySelector('.task .task-check');
    if (firstCheck) return firstCheck;

    // Se a lista ficou vazia, foca o botão do estado vazio (ou o título da lista).
    return els.taskList.querySelector('.empty-state .btn, .error-state .btn');
  }

  function renderList({ enter = false, newId = null, flipFrom = null, focusTarget = null } = {}) {
    els.taskList.setAttribute('aria-busy', state.loading ? 'true' : 'false');

    if (state.loading) {
      els.taskList.innerHTML = skeletonMarkup();
      return;
    }

    if (state.loadError) {
      els.taskList.innerHTML = errorMarkup(state.loadError);
      return;
    }

    const visible = getVisibleTasks();
    if (visible.length === 0) {
      els.taskList.innerHTML = emptyMarkup();
      if (focusTarget) {
        const emptyButton = els.taskList.querySelector('.empty-state .btn');
        if (emptyButton) emptyButton.focus({ preventScroll: true });
      }
      return;
    }

    els.taskList.innerHTML = visible
      .map((task, index) => taskMarkup(task, index, visible.length, { enter: enter || task.id === newId }))
      .join('');

    // Define o atraso em cascata via CSSOM (compatível com a CSP sem estilos inline).
    if (enter || newId) {
      const animatedRows = els.taskList.querySelectorAll('.task.task-enter');
      animatedRows.forEach((row, index) => {
        row.style.setProperty('--i', String(Math.min(enter ? index : 0, 12)));
      });
    }

    if (flipFrom) animateFlip(flipFrom);

    if (focusTarget) {
      const element = determineFocusElement(focusTarget, visible);
      if (element) element.focus({ preventScroll: true });
    }
  }

  function renderAll(options = {}) {
    renderChrome();
    renderList(options);
  }

  function captureRects() {
    const rects = new Map();
    els.taskList.querySelectorAll('.task').forEach((row) => {
      rects.set(row.dataset.id, row.getBoundingClientRect());
    });
    return rects;
  }

  function animateFlip(previousRects) {
    if (!previousRects || previousRects.size === 0 || prefersReducedMotion()) return;
    if (typeof Element.prototype.animate !== 'function') return;

    els.taskList.querySelectorAll('.task').forEach((row) => {
      const previous = previousRects.get(row.dataset.id);
      if (!previous) return;
      const next = row.getBoundingClientRect();
      const deltaY = previous.top - next.top;
      if (Math.abs(deltaY) < 1) return;

      row.animate(
        [{ transform: `translateY(${deltaY}px)` }, { transform: 'translateY(0)' }],
        { duration: 280, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' },
      );
    });
  }

  /* ---------------------------------------------------------
     Anúncios e avisos
     --------------------------------------------------------- */

  function announce(message) {
    if (!els.srAnnouncer) return;
    window.clearTimeout(announceTimer);
    els.srAnnouncer.textContent = '';
    announceTimer = window.setTimeout(() => {
      els.srAnnouncer.textContent = message;
    }, 40);
  }

  function showToast(message, options = {}) {
    const {
      icon = 'check',
      type = 'success',
      actionLabel = null,
      action = null,
      duration = 3600,
    } = options;

    window.clearTimeout(toastTimer);
    toastCallback = typeof action === 'function' ? action : null;

    els.toast.className = `toast toast--${type}`;
    els.toastMsg.textContent = message;
    els.toastIcon.innerHTML = `<svg aria-hidden="true"><use href="#icon-${icon}"/></svg>`;
    els.toastAction.hidden = !actionLabel;
    if (actionLabel) els.toastAction.textContent = actionLabel;

    // Garante que a transição de entrada aconteça mesmo após um toast anterior.
    els.toast.classList.remove('is-visible');
    void els.toast.offsetWidth;
    els.toast.classList.add('is-visible');

    toastTimer = window.setTimeout(hideToast, duration);
  }

  function hideToast() {
    window.clearTimeout(toastTimer);
    toastTimer = null;
    toastCallback = null;
    els.toast.classList.remove('is-visible');
  }

  /* ---------------------------------------------------------
     Carregamento inicial e filtros
     --------------------------------------------------------- */

  async function loadTasks({ initial = false } = {}) {
    if (initial) {
      state.loading = true;
      state.loadError = null;
      renderAll();
    }

    try {
      const data = await request(API);
      state.tasks = normalizeTasks(data.tasks);
      state.loading = false;
      state.loadError = null;
      renderAll({ enter: initial });
    } catch (error) {
      state.loading = false;
      state.loadError = error.message || 'Não foi possível carregar as tarefas.';
      state.tasks = [];
      renderAll();
    }
  }

  async function refreshFromServer({ focusFirst = false } = {}) {
    try {
      const data = await request(API);
      state.tasks = normalizeTasks(data.tasks);
      state.loading = false;
      state.loadError = null;
      renderAll({
        focusTarget: focusFirst ? { id: '__first__', selector: '.task-check' } : null,
      });
    } catch (error) {
      showToast(error.message, { type: 'error', icon: 'alert', duration: 5000 });
    }
  }

  function setFilter(filter) {
    if (!Object.prototype.hasOwnProperty.call(FILTERS, filter) || filter === state.filter) return;
    state.filter = filter;
    renderAll({ enter: true });

    const visibleCount = getVisibleTasks().length;
    if (!state.loading && !state.loadError) {
      announce(`${FILTERS[filter].label}: ${visibleCount} ${visibleCount === 1 ? 'tarefa' : 'tarefas'}.`);
    }
  }

  function handleEmptyAction(button) {
    const action = button.dataset.emptyAction;
    if (action === 'new') {
      openTaskDialog('create');
    } else if (action === 'filter') {
      setFilter(button.dataset.emptyFilter || 'all');
    } else if (action === 'today') {
      goToToday();
    } else if (action === 'retry') {
      loadTasks({ initial: true });
    }
  }

  /* ---------------------------------------------------------
     Ações sobre tarefas
     --------------------------------------------------------- */

  async function handleActionError(error) {
    const message = error && error.message ? error.message : 'Não foi possível concluir a ação.';
    if (error && error.status === 404) {
      showToast(message, { type: 'error', icon: 'alert', duration: 5000 });
      await refreshFromServer({ focusFirst: true });
      return;
    }
    if (error && error.status === 409) {
      showToast(message, { type: 'error', icon: 'alert', duration: 5000 });
      await refreshFromServer({ focusFirst: true });
      return;
    }
    showToast(message, {
      type: 'error',
      icon: 'alert',
      duration: error && error.status === 0 ? 5200 : 4200,
    });
  }

  async function toggleDone(id) {
    const task = findTask(id);
    if (!task || state.busyIds.has(id)) return;

    state.busyIds.add(id);
    const nextDone = !task.done;

    try {
      const data = await request(`${API}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { done: nextDone },
      });
      state.tasks = normalizeTasks(data.tasks);
      renderAll({ focusTarget: { id, selector: '.task-check' } });
      announce(`${nextDone ? 'Tarefa concluída' : 'Tarefa reaberta'}: ${task.title}.`);

      const updated = findTask(id);
      if (!updated || !matchesFilter(updated)) {
        showToast(nextDone ? 'Tarefa concluída.' : 'Tarefa reaberta.', {
          icon: nextDone ? 'check-circle' : 'circle',
          type: 'success',
        });
      }
    } catch (error) {
      await handleActionError(error);
    } finally {
      state.busyIds.delete(id);
    }
  }

  async function toggleUrgent(id) {
    const task = findTask(id);
    if (!task || state.busyIds.has(id)) return;

    state.busyIds.add(id);
    const nextUrgent = !task.urgent;

    try {
      const data = await request(`${API}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { urgent: nextUrgent },
      });
      state.tasks = normalizeTasks(data.tasks);
      renderAll({ focusTarget: { id, selector: '.flag-btn' } });
      announce(`${nextUrgent ? 'Tarefa marcada como urgente' : 'Urgência removida'}: ${task.title}.`);

      if (nextUrgent) {
        showToast('Tarefa marcada como urgente.', { icon: 'flag', type: 'urgent' });
      } else {
        showToast('Urgência removida.', { icon: 'circle', type: 'success' });
      }
    } catch (error) {
      await handleActionError(error);
    } finally {
      state.busyIds.delete(id);
    }
  }

  async function moveTaskToNextBusinessDay(id) {
    const task = findTask(id);
    if (!task || state.busyIds.has(id)) return;

    const nextDate = nextBusinessDayISO(task.date);
    await updateTaskDate(id, nextDate, 'next-business-day');
  }

  async function moveTaskToToday(id) {
    await updateTaskDate(id, todayISO(), 'today');
  }

  async function updateTaskDate(id, date, action) {
    const task = findTask(id);
    if (!task || task.date === date || state.busyIds.has(id)) return;

    state.busyIds.add(id);
    try {
      const data = await request(`${API}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { date },
      });
      state.tasks = normalizeTasks(data.tasks);
      const updated = findTask(id);
      if (updated) focusPeriodOnDate(updated.date);
      renderAll({
        focusTarget: {
          id,
          selector: action === 'today' ? '.move-to-today-btn' : '.next-business-day-btn',
        },
      });

      const dateLabel = action === 'today' ? 'hoje' : formatDayLong(date, true);
      showToast(
        action === 'today' ? 'Tarefa movida para hoje.' : `Tarefa movida para ${dateLabel}.`,
        { icon: action === 'today' ? 'calendar-today' : 'calendar-next', type: 'success' },
      );
      announce(`Tarefa movida para ${dateLabel}: ${task.title}.`);
    } catch (error) {
      await handleActionError(error);
    } finally {
      state.busyIds.delete(id);
    }
  }

  function moveTask(id, direction) {
    const visible = getVisibleTasks();
    const visibleIndex = visible.findIndex((task) => task.id === id);
    const neighbor = visible[visibleIndex + direction];
    if (visibleIndex === -1 || !neighbor) return;

    const fromIndex = state.tasks.findIndex((task) => task.id === id);
    const toIndex = state.tasks.findIndex((task) => task.id === neighbor.id);
    if (fromIndex === -1 || toIndex === -1) return;

    const flipFrom = captureRects();

    // Troca as posições na ordem completa; tarefas ocultas pelo filtro ficam onde estão.
    [state.tasks[fromIndex], state.tasks[toIndex]] = [state.tasks[toIndex], state.tasks[fromIndex]];

    const action = direction < 0 ? 'up' : 'down';
    renderAll({ flipFrom, focusTarget: { id, action } });

    const newPosition = visibleIndex + direction + 1;
    announce(`Tarefa movida para a posição ${newPosition} de ${visible.length}.`);
    queueOrderSync();
  }

  async function queueOrderSync() {
    if (orderSyncInFlight) {
      orderSyncQueued = true;
      return;
    }

    orderSyncInFlight = true;
    try {
      do {
        orderSyncQueued = false;
        const ids = state.tasks.map((task) => task.id);
        await request(`${API}/reorder`, { method: 'PUT', body: { ids } });
      } while (orderSyncQueued);
    } catch (error) {
      orderSyncQueued = false;
      showToast(
        error && error.status === 409
          ? 'A lista mudou em outro lugar. Atualizamos a ordem para você.'
          : 'Não foi possível salvar a nova ordem.',
        { type: 'error', icon: 'alert', duration: 4500 },
      );
      await refreshFromServer({ focusFirst: true });
    } finally {
      orderSyncInFlight = false;
      if (orderSyncQueued) queueOrderSync();
    }
  }

  async function handleTaskAction(action, id) {
    switch (action) {
      case 'toggle':
        await toggleDone(id);
        break;
      case 'urgent':
        await toggleUrgent(id);
        break;
      case 'up':
        moveTask(id, -1);
        break;
      case 'down':
        moveTask(id, 1);
        break;
      case 'next-business-day':
        await moveTaskToNextBusinessDay(id);
        break;
      case 'move-to-today':
        await moveTaskToToday(id);
        break;
      case 'edit':
        openTaskDialog('edit', id);
        break;
      case 'delete':
        openDeleteDialog(id);
        break;
      default:
        break;
    }
  }

  /* ---------------------------------------------------------
     Modal de criar / editar
     --------------------------------------------------------- */

  function syncBodyModalState() {
    const anyOpen = Boolean(document.querySelector('dialog[open]'));
    document.body.classList.toggle('has-modal', anyOpen);
  }

  function closeDialog(dialog) {
    if (dialog && dialog.open) dialog.close();
    syncBodyModalState();
  }

  function updateCounters() {
    const titleLength = els.taskTitle.value.length;
    const notesLength = els.taskNotes.value.length;
    const linkLength = els.taskLink.value.length;

    els.titleCount.textContent = `${titleLength}/${TITLE_MAX}`;
    els.notesCount.textContent = `${notesLength}/${NOTES_MAX}`;
    els.linkCount.textContent = `${linkLength}/${LINK_MAX}`;
    els.titleCount.classList.toggle('is-near', titleLength >= TITLE_MAX - 8);
    els.notesCount.classList.toggle('is-near', notesLength >= NOTES_MAX - 20);
    els.linkCount.classList.toggle('is-near', linkLength >= LINK_MAX - 30);
  }

  function setUrgentUI(checked) {
    els.taskUrgent.checked = checked;
    els.urgentToggle.classList.toggle('is-checked', checked);
    els.taskDialogEyebrow.classList.toggle('is-urgent', checked);
  }

  function clearFormErrors() {
    els.titleError.hidden = true;
    els.titleError.textContent = '';
    els.notesError.hidden = true;
    els.notesError.textContent = '';
    els.linkError.hidden = true;
    els.linkError.textContent = '';
    els.dateError.hidden = true;
    els.dateError.textContent = '';
    els.formError.hidden = true;
    els.formError.textContent = '';
    els.taskTitle.removeAttribute('aria-invalid');
    els.taskNotes.removeAttribute('aria-invalid');
    els.taskLink.removeAttribute('aria-invalid');
    els.taskDate.removeAttribute('aria-invalid');
  }

  function showFieldError(input, errorEl, message) {
    input.setAttribute('aria-invalid', 'true');
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  function showFormError(message) {
    els.formError.textContent = message;
    els.formError.hidden = false;
  }

  function validateTaskForm() {
    clearFormErrors();

    const title = els.taskTitle.value.replace(/\s+/g, ' ').trim();
    const notes = els.taskNotes.value.trim();
    const rawLink = els.taskLink.value.trim();
    const link = normalizeLinkValue(rawLink);
    const date = els.taskDate.value;
    let firstInvalid = null;

    if (!title) {
      showFieldError(els.taskTitle, els.titleError, 'Escreva um nome para a tarefa.');
      firstInvalid = firstInvalid || els.taskTitle;
    } else if (Array.from(title).length > TITLE_MAX) {
      showFieldError(els.taskTitle, els.titleError, `O nome deve ter no máximo ${TITLE_MAX} caracteres.`);
      firstInvalid = firstInvalid || els.taskTitle;
    }

    if (Array.from(notes).length > NOTES_MAX) {
      showFieldError(els.taskNotes, els.notesError, `Os detalhes devem ter no máximo ${NOTES_MAX} caracteres.`);
      firstInvalid = firstInvalid || els.taskNotes;
    }

    if (link === null) {
      showFieldError(
        els.taskLink,
        els.linkError,
        rawLink.length > LINK_MAX
          ? `O link deve ter no máximo ${LINK_MAX} caracteres.`
          : 'Informe um link válido começando com http:// ou https://.',
      );
      firstInvalid = firstInvalid || els.taskLink;
    }

    if (!isValidISODate(date)) {
      showFieldError(els.taskDate, els.dateError, 'Escolha um dia válido para a tarefa.');
      firstInvalid = firstInvalid || els.taskDate;
    }

    if (firstInvalid) {
      firstInvalid.focus();
      return null;
    }

    return { title, notes, link: link || '', urgent: els.taskUrgent.checked, date };
  }

  function setTaskBusy(busy) {
    isSubmittingTask = busy;
    els.taskSubmitBtn.disabled = busy;
    els.taskSubmitBtn.classList.toggle('is-loading', busy);
    els.taskSubmitBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    els.taskCancelBtn.disabled = busy;
    els.taskDialogClose.disabled = busy;

    if (busy) {
      els.taskSubmitLabel.textContent = state.editingId ? 'Salvando...' : 'Adicionando...';
    } else {
      els.taskSubmitLabel.textContent = state.editingId ? 'Salvar alterações' : 'Adicionar tarefa';
    }
  }

  function openTaskDialog(mode, id = null) {
    if (els.taskDialog.open) return;

    const editing = mode === 'edit';
    const task = editing ? findTask(id) : null;
    if (editing && !task) {
      showToast('Tarefa não encontrada. A lista pode ter sido atualizada.', {
        type: 'error',
        icon: 'alert',
      });
      return;
    }

    state.editingId = editing ? id : null;
    els.taskForm.reset();
    clearFormErrors();

    if (editing) {
      els.taskDialogEyebrow.textContent = 'Editar tarefa';
      els.taskDialogTitle.textContent = 'Ajustar detalhes da tarefa';
      els.taskDialogDesc.textContent = 'Atualize o nome, os detalhes, o link, o dia ou a urgência quando precisar.';
      els.taskTitle.value = task.title;
      els.taskNotes.value = task.notes;
      els.taskLink.value = task.link || '';
      els.taskDate.value = task.date;
      setUrgentUI(task.urgent);
    } else {
      els.taskDialogEyebrow.textContent = 'Nova tarefa';
      els.taskDialogTitle.textContent = 'O que você precisa fazer?';
      els.taskDialogDesc.textContent = 'Dê um nome claro e simples para a sua próxima tarefa.';
      els.taskTitle.value = '';
      els.taskNotes.value = '';
      els.taskLink.value = '';
      els.taskDate.value = defaultTaskDate();
      setUrgentUI(false);
    }

    updateCounters();
    setTaskBusy(false);

    els.taskDialog.showModal();
    syncBodyModalState();
    window.requestAnimationFrame(() => {
      els.taskTitle.focus();
      if (editing) els.taskTitle.select();
    });
  }

  async function submitTaskForm(event) {
    event.preventDefault();
    if (isSubmittingTask) return;

    const payload = validateTaskForm();
    if (!payload) return;

    const editingId = state.editingId;
    const wasEditing = Boolean(editingId);
    setTaskBusy(true);

    try {
      let data;
      if (wasEditing) {
        data = await request(`${API}/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body: payload,
        });
      } else {
        data = await request(API, { method: 'POST', body: payload });
      }

      const savedId = data.task && data.task.id ? data.task.id : editingId;
      state.tasks = normalizeTasks(data.tasks);

      // O calendário acompanha o dia da tarefa salva, para ela continuar visível.
      const savedTask = findTask(savedId);
      if (savedTask) focusPeriodOnDate(savedTask.date);

      // Ao criar, volta para "Todas" para que a nova tarefa (no topo) esteja sempre visível.
      if (!wasEditing) state.filter = 'all';

      closeDialog(els.taskDialog);
      renderAll({
        newId: wasEditing ? null : savedId,
        focusTarget: { id: savedId, selector: wasEditing ? '.edit-btn' : '.task-check' },
      });

      if (wasEditing) {
        const updated = findTask(savedId);
        if (!updated || !matchesFilter(updated)) {
          showToast('Tarefa atualizada. Ela não aparece neste filtro.', { icon: 'check', type: 'success' });
        } else {
          showToast('Tarefa atualizada.', { icon: 'check', type: 'success' });
        }
        announce('Tarefa atualizada.');
      } else {
        showToast(
          payload.urgent ? 'Tarefa adicionada como urgente.' : 'Tarefa adicionada.',
          { icon: payload.urgent ? 'flag' : 'check', type: payload.urgent ? 'urgent' : 'success' },
        );
        announce(
          savedTask && savedTask.date !== todayISO()
            ? `Nova tarefa adicionada em ${formatDayLong(savedTask.date, true)}.`
            : 'Nova tarefa adicionada no topo da lista.',
        );
      }
    } catch (error) {
      showFormError(error && error.message ? error.message : 'Não foi possível salvar a tarefa.');
    } finally {
      setTaskBusy(false);
    }
  }

  /* ---------------------------------------------------------
     Exclusão e desfazer
     --------------------------------------------------------- */

  function setDeleteBusy(busy) {
    isDeletingTask = busy;
    els.deleteConfirmBtn.disabled = busy;
    els.deleteConfirmBtn.classList.toggle('is-loading', busy);
    els.deleteConfirmBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    els.deleteConfirmLabel.textContent = busy ? 'Excluindo...' : 'Excluir tarefa';
    els.deleteCancelBtn.disabled = busy;
    els.deleteDialogClose.disabled = busy;
  }

  function openDeleteDialog(id) {
    if (els.deleteDialog.open) return;
    const task = findTask(id);
    if (!task) {
      showToast('Tarefa não encontrada. A lista pode ter sido atualizada.', {
        type: 'error',
        icon: 'alert',
      });
      return;
    }

    state.deletingId = id;
    els.deleteTaskName.textContent = `“${task.title}”`;
    els.deleteError.hidden = true;
    els.deleteError.textContent = '';
    setDeleteBusy(false);

    els.deleteDialog.showModal();
    syncBodyModalState();
    window.requestAnimationFrame(() => els.deleteCancelBtn.focus());
  }

  async function confirmDelete() {
    if (!state.deletingId || isDeletingTask) return;

    const id = state.deletingId;
    setDeleteBusy(true);
    els.deleteError.hidden = true;

    try {
      const data = await request(`${API}/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state.tasks = normalizeTasks(data.tasks);
      state.lastDeleted = { task: data.task, index: data.index, title: data.task.title };

      closeDialog(els.deleteDialog);
      state.deletingId = null;
      renderAll({ focusTarget: { id, selector: '.task-check' } });

      showToast('Tarefa excluída.', {
        icon: 'trash',
        type: 'default',
        actionLabel: 'Desfazer',
        action: undoDelete,
        duration: 7000,
      });
      announce('Tarefa excluída. Use o botão Desfazer no aviso para restaurar.');
    } catch (error) {
      if (error && error.status === 404) {
        closeDialog(els.deleteDialog);
        state.deletingId = null;
        showToast(error.message, { type: 'error', icon: 'alert', duration: 5000 });
        await refreshFromServer({ focusFirst: true });
      } else {
        els.deleteError.textContent =
          error && error.message ? error.message : 'Não foi possível excluir a tarefa.';
        els.deleteError.hidden = false;
      }
    } finally {
      setDeleteBusy(false);
    }
  }

  async function undoDelete() {
    const snapshot = state.lastDeleted;
    if (!snapshot) return;

    hideToast();
    try {
      const data = await request(`${API}/restore`, {
        method: 'POST',
        body: { task: snapshot.task, index: snapshot.index },
      });
      state.tasks = normalizeTasks(data.tasks);
      const restoredId = data.task.id;
      state.lastDeleted = null;
      const restored = findTask(restoredId);

      // Se a tarefa restaurada está em outro dia/mês, o calendário vai até ela.
      if (restored && !matchesPeriod(restored)) focusPeriodOnDate(restored.date);
      if (!restored || !matchesStatus(restored)) state.filter = 'all';

      renderAll({
        newId: restoredId,
        focusTarget: { id: restoredId, selector: '.task-check' },
      });
      showToast('Tarefa restaurada.', { icon: 'undo', type: 'success' });
      announce('Tarefa restaurada.');
    } catch (error) {
      showToast(error && error.message ? error.message : 'Não foi possível restaurar a tarefa.', {
        type: 'error',
        icon: 'alert',
        duration: 4500,
      });
      if (error && (error.status === 409 || error.status === 404)) {
        state.lastDeleted = null;
        await refreshFromServer({ focusFirst: true });
      }
    }
  }

  /* ---------------------------------------------------------
     Eventos
     --------------------------------------------------------- */

  function bindEvents() {
    els.loginForm.addEventListener('submit', submitLogin);
    els.logoutBtn.addEventListener('click', logout);

    for (const button of els.areaNavItems) {
      button.addEventListener('click', () => setActiveView(button.dataset.view));
    }

    for (const button of els.navItems) {
      button.addEventListener('click', () => setFilter(button.dataset.filter));
    }

    for (const button of els.statButtons) {
      button.addEventListener('click', () => setFilter(button.dataset.filter));
    }

    els.openAddBtn.addEventListener('click', () => openTaskDialog('create'));

    els.themeToggle.addEventListener('click', () => {
      applyTheme(getTheme() === 'dark' ? 'light' : 'dark', { persist: true, announceChange: true });
    });

    // Calendário: filtra a lista por dia ou por mês
    els.calendarGrid.addEventListener('click', (event) => {
      const button = event.target.closest('.cal-day[data-date]');
      if (button) selectCalendarDate(button.dataset.date);
    });

    els.calendarGrid.addEventListener('keydown', (event) => {
      const current = event.target.closest ? event.target.closest('.cal-day[data-date]') : null;
      if (!current) return;
      const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
      if (!keys.includes(event.key) || event.metaKey || event.ctrlKey || event.altKey) return;

      const total = daysInMonth(state.calMonth);
      const day = Number(current.dataset.date.slice(8, 10));
      const year = Number(state.calMonth.slice(0, 4));
      const monthIndex = Number(state.calMonth.slice(5, 7)) - 1;
      const column = (new Date(year, monthIndex, 1).getDay() + day - 1) % 7;
      let nextDay = day;
      if (event.key === 'ArrowLeft') nextDay = day - 1;
      else if (event.key === 'ArrowRight') nextDay = day + 1;
      else if (event.key === 'ArrowUp') nextDay = day - 7;
      else if (event.key === 'ArrowDown') nextDay = day + 7;
      else if (event.key === 'Home') nextDay = Math.max(1, day - column);
      else if (event.key === 'End') nextDay = Math.min(total, day + (6 - column));

      event.preventDefault();
      if (nextDay < 1 || nextDay > total || nextDay === day) return;
      const nextButton = els.calendarGrid.querySelector(
        `.cal-day[data-date="${state.calMonth}-${pad2(nextDay)}"]`,
      );
      if (nextButton) nextButton.focus();
    });

    for (const button of els.calScopeButtons) {
      button.addEventListener('click', () => setScope(button.dataset.scope));
    }
    els.calPrev.addEventListener('click', () => shiftCalendarMonth(-1));
    els.calNext.addEventListener('click', () => shiftCalendarMonth(1));
    els.calToday.addEventListener('click', goToToday);
    els.calendarToggle.addEventListener('click', () => {
      const open = !state.calendarOpen;
      setCalendarOpen(open);
      if (open) {
        const count = getPeriodTasks().length;
        const periodText = state.scope === 'month' ? formatMonthLong(state.calMonth) : getDayTitle(state.selectedDate);
        announce(`${periodText}. ${count} ${count === 1 ? 'tarefa' : 'tarefas'} no período.`);
      }
    });

    els.taskList.addEventListener('click', (event) => {
      const emptyButton = event.target.closest('[data-empty-action]');
      if (emptyButton) {
        handleEmptyAction(emptyButton);
        return;
      }

      const actionButton = event.target.closest('[data-action]');
      if (!actionButton) return;
      const row = actionButton.closest('.task');
      if (!row) return;

      handleTaskAction(actionButton.dataset.action, row.dataset.id);
    });

    // Modal de tarefa
    els.taskDialogClose.addEventListener('click', () => closeDialog(els.taskDialog));
    els.taskCancelBtn.addEventListener('click', () => closeDialog(els.taskDialog));
    els.taskDialog.addEventListener('close', syncBodyModalState);
    els.taskDialog.addEventListener('cancel', (event) => {
      if (isSubmittingTask) event.preventDefault();
    });
    els.taskDialog.addEventListener('click', (event) => {
      if (event.target === els.taskDialog && !isSubmittingTask) closeDialog(els.taskDialog);
    });

    els.taskForm.addEventListener('submit', submitTaskForm);

    els.taskTitle.addEventListener('input', () => {
      updateCounters();
      if (els.taskTitle.getAttribute('aria-invalid') === 'true') {
        els.taskTitle.removeAttribute('aria-invalid');
        els.titleError.hidden = true;
      }
    });

    els.taskNotes.addEventListener('input', () => {
      updateCounters();
      if (els.taskNotes.getAttribute('aria-invalid') === 'true') {
        els.taskNotes.removeAttribute('aria-invalid');
        els.notesError.hidden = true;
      }
    });

    els.taskLink.addEventListener('input', () => {
      updateCounters();
      if (els.taskLink.getAttribute('aria-invalid') === 'true') {
        els.taskLink.removeAttribute('aria-invalid');
        els.linkError.hidden = true;
        els.linkError.textContent = '';
      }
    });

    els.taskUrgent.addEventListener('change', () => setUrgentUI(els.taskUrgent.checked));

    // Dia da tarefa: atalhos e limpeza do erro
    for (const button of els.dateQuickButtons) {
      button.addEventListener('click', () => {
        els.taskDate.value = button.dataset.dateShortcut === 'tomorrow' ? addDaysISO(todayISO(), 1) : todayISO();
        els.taskDate.removeAttribute('aria-invalid');
        els.dateError.hidden = true;
        els.dateError.textContent = '';
      });
    }

    els.taskDate.addEventListener('input', () => {
      if (els.taskDate.getAttribute('aria-invalid') === 'true') {
        els.taskDate.removeAttribute('aria-invalid');
        els.dateError.hidden = true;
        els.dateError.textContent = '';
      }
    });

    // Modal de exclusão
    els.deleteDialogClose.addEventListener('click', () => closeDialog(els.deleteDialog));
    els.deleteCancelBtn.addEventListener('click', () => closeDialog(els.deleteDialog));
    els.deleteConfirmBtn.addEventListener('click', confirmDelete);
    els.deleteDialog.addEventListener('close', () => {
      syncBodyModalState();
      if (!isDeletingTask) state.deletingId = null;
    });
    els.deleteDialog.addEventListener('cancel', (event) => {
      if (isDeletingTask) event.preventDefault();
    });
    els.deleteDialog.addEventListener('click', (event) => {
      if (event.target === els.deleteDialog && !isDeletingTask) closeDialog(els.deleteDialog);
    });

    // Toast
    els.toastAction.addEventListener('click', () => {
      const callback = toastCallback;
      hideToast();
      if (callback) callback();
    });
    els.toastClose.addEventListener('click', hideToast);

    // Atalhos de teclado para criar tarefas e entregas
    document.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 't' && key !== 'e') return;
      if (els.appShell.hidden) return;

      const target = event.target;
      if (target instanceof Element) {
        if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
        if (target.closest('dialog[open]')) return;
      }
      if (document.querySelector('dialog[open]')) return;

      event.preventDefault();
      if (key === 't') openTaskDialog('create');
      else els.deliveryAddBtn.click();
    });
  }

  /* ---------------------------------------------------------
     Inicialização
     --------------------------------------------------------- */

  function cacheElements() {
    els.appShell = document.querySelector('.app-shell');
    els.main = document.getElementById('main');
    els.sidebar = document.querySelector('.sidebar');
    els.areaNavItems = Array.from(document.querySelectorAll('.area-nav-item'));
    els.sidebarNote = document.querySelector('.sidebar-note');
    els.deliveryProgress = document.getElementById('deliveryProgress');
    els.tasksPage = document.getElementById('tasksPage');
    els.deliveriesPage = document.getElementById('deliveriesPage');
    els.authScreen = document.getElementById('authScreen');
    els.loginForm = document.getElementById('loginForm');
    els.loginPassword = document.getElementById('loginPassword');
    els.loginSubmitBtn = document.getElementById('loginSubmitBtn');
    els.loginError = document.getElementById('loginError');
    els.logoutBtn = document.getElementById('logoutBtn');

    els.taskList = document.getElementById('taskList');
    els.navItems = Array.from(document.querySelectorAll('.nav-item[data-filter]'));
    els.statButtons = Array.from(document.querySelectorAll('.stat[data-filter]'));
    els.openAddBtn = document.getElementById('openAddBtn');
    els.deliveryAddBtn = document.getElementById('deliveryAddBtn');
    els.themeToggle = document.getElementById('themeToggle');
    els.themeColor = document.getElementById('themeColor');

    els.sideCalendar = document.getElementById('sideCalendar');
    els.calendarToggle = document.getElementById('calendarToggle');
    els.calendarToggleTitle = document.getElementById('calendarToggleTitle');
    els.calendarToggleMeta = document.getElementById('calendarToggleMeta');
    els.calendarPanel = document.getElementById('calendarPanel');
    els.calendarTitle = document.getElementById('calendarTitle');
    els.calendarGrid = document.getElementById('calendarGrid');
    els.calendarSummary = document.getElementById('calendarSummary');
    els.calPrev = document.getElementById('calPrev');
    els.calNext = document.getElementById('calNext');
    els.calToday = document.getElementById('calToday');
    els.calScopeButtons = Array.from(document.querySelectorAll('.calendar-scope-btn'));

    els.greeting = document.getElementById('greeting');
    els.headerDate = document.getElementById('headerDate');
    els.dateCard = document.getElementById('dateCard');
    els.dateDay = document.getElementById('dateDay');
    els.dateWeekday = document.getElementById('dateWeekday');
    els.dateFull = document.getElementById('dateFull');

    els.headlineEm = document.getElementById('headlineEm');
    els.headingStart = document.getElementById('headingStart');
    els.headerSub = document.getElementById('headerSub');
    els.ringFill = document.getElementById('ringFill');
    els.progressRing = document.getElementById('progressRing');
    els.progressPercent = document.getElementById('progressPercent');
    els.progressTitle = document.getElementById('progressTitle');
    els.progressCount = document.getElementById('progressCount');
    els.progressMsg = document.getElementById('progressMsg');

    els.listTitle = document.getElementById('listTitle');
    els.listHint = document.getElementById('listHint');
    els.listCount = document.getElementById('listCount');
    els.periodPill = document.getElementById('periodPill');
    els.periodPillText = document.getElementById('periodPillText');

    els.taskDialog = document.getElementById('taskDialog');
    els.taskForm = document.getElementById('taskForm');
    els.taskDialogEyebrow = document.getElementById('taskDialogEyebrow');
    els.taskDialogTitle = document.getElementById('taskDialogTitle');
    els.taskDialogDesc = document.getElementById('taskDialogDesc');
    els.taskDialogClose = document.getElementById('taskDialogClose');
    els.taskTitle = document.getElementById('taskTitle');
    els.taskNotes = document.getElementById('taskNotes');
    els.taskLink = document.getElementById('taskLink');
    els.taskDate = document.getElementById('taskDate');
    els.dateError = document.getElementById('dateError');
    els.dateQuickButtons = Array.from(document.querySelectorAll('.date-quick-btn'));
    els.titleCount = document.getElementById('titleCount');
    els.notesCount = document.getElementById('notesCount');
    els.linkCount = document.getElementById('linkCount');
    els.titleError = document.getElementById('titleError');
    els.notesError = document.getElementById('notesError');
    els.linkError = document.getElementById('linkError');
    els.formError = document.getElementById('formError');
    els.urgentToggle = document.getElementById('urgentToggle');
    els.taskUrgent = document.getElementById('taskUrgent');
    els.taskCancelBtn = document.getElementById('taskCancelBtn');
    els.taskSubmitBtn = document.getElementById('taskSubmitBtn');
    els.taskSubmitLabel = document.getElementById('taskSubmitLabel');

    els.deleteDialog = document.getElementById('deleteDialog');
    els.deleteDialogClose = document.getElementById('deleteDialogClose');
    els.deleteCancelBtn = document.getElementById('deleteCancelBtn');
    els.deleteConfirmBtn = document.getElementById('deleteConfirmBtn');
    els.deleteConfirmLabel = document.getElementById('deleteConfirmLabel');
    els.deleteTaskName = document.getElementById('deleteTaskName');
    els.deleteError = document.getElementById('deleteError');

    els.toast = document.getElementById('toast');
    els.toastIcon = document.getElementById('toastIcon');
    els.toastMsg = document.getElementById('toastMsg');
    els.toastAction = document.getElementById('toastAction');
    els.toastClose = document.getElementById('toastClose');
    els.srAnnouncer = document.getElementById('srAnnouncer');
  }

  function init() {
    cacheElements();
    initTheme();
    if (getSessionToken()) hideAuthScreen();
    setCalendarOpen(false);
    renderDate();
    bindEvents();
    setActiveView('deliveries');
    loadTasks({ initial: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
