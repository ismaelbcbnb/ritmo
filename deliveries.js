'use strict';

(() => {
  const API = window.RITMO_API_BASE || '/api/tasks';
  const API_ROOT = API.replace(/\/tasks\/?$/, '');
  const SESSION_KEY = 'ritmo-session-token';
  const MONTHS = [
    'Janeiro',
    'Fevereiro',
    'Março',
    'Abril',
    'Maio',
    'Junho',
    'Julho',
    'Agosto',
    'Setembro',
    'Outubro',
    'Novembro',
    'Dezembro',
  ];
  const LINK_PREFIX =
    'https://s2clmg01/ccm/web/projects/%5BPA%5D%20Gest%C3%A3o%20de%20Contratos#action=com.ibm.team.workitem.viewWorkItem&id=';
  const ALL = '*';
  const state = {
    deliveries: [],
    loaded: false,
    loading: false,
    calendarMonth: null,
    month: ALL,
    system: ALL,
    delivered: 'all',
    validated: 'all',
    search: '',
    sort: 'numCard',
    ascending: true,
    editingId: null,
    selectedId: null,
  };
  const el = {};
  const filterSelects = [];

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[character]);
  }

  function parseMonth(value) {
    if (typeof value !== 'string') return null;
    const [name, yearValue, extra] = value.split('/');
    const month = MONTHS.indexOf(name) + 1;
    const year = Number(yearValue);
    if (extra !== undefined || month < 1 || !Number.isInteger(year) || year < 1) return null;
    return new Date(year, month - 1, 1);
  }

  function monthLabel(date) {
    return `${MONTHS[date.getMonth()]}/${date.getFullYear()}`;
  }

  function parseCalendarMonth(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) return null;
    const [year, month] = value.split('-').map(Number);
    if (month < 1 || month > 12) return null;
    return new Date(year, month - 1, 1);
  }

  function createMonths() {
    const now = new Date();
    const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const calendarMonth = parseCalendarMonth(state.calendarMonth);
    const validDeliveryMonths = state.deliveries
      .map((delivery) => parseMonth(delivery.mes))
      .filter(Boolean);
    const availableMonths = calendarMonth
      ? [...validDeliveryMonths, calendarMonth]
      : validDeliveryMonths;
    const earliest = availableMonths.length
      ? new Date(Math.min(...availableMonths.map((month) => month.getTime())))
      : new Date(now.getFullYear(), 0, 1);
    let month = new Date(earliest.getFullYear(), 0, 1);
    if (month > nextMonth && !calendarMonth) month = new Date(now.getFullYear(), 0, 1);
    const lastMonth = calendarMonth && calendarMonth > nextMonth ? calendarMonth : nextMonth;
    const options = [];
    while (month <= lastMonth) {
      options.push(monthLabel(month));
      month = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    }
    return options;
  }

  function visibleDeliveries() {
    const query = state.search.trim().toLocaleLowerCase('pt-BR');
    return state.deliveries.filter((delivery) => {
      if (state.month !== ALL && delivery.mes !== state.month) return false;
      if (state.system !== ALL && delivery.sistema !== state.system) return false;
      if (state.delivered === 'delivered' && !delivery.entregue) return false;
      if (state.delivered === 'pending' && delivery.entregue) return false;
      if (state.validated === 'validated' && !delivery.validado) return false;
      if (state.validated === 'pending' && delivery.validado) return false;
      return !query || [
        delivery.numCard,
        delivery.numContagem,
        delivery.sistema,
      ].some((value) => String(value).toLocaleLowerCase('pt-BR').includes(query));
    }).sort(compareDeliveries);
  }

  function compareDeliveries(a, b) {
    let result = 0;
    if (state.sort === 'mes') {
      result = (parseMonth(a.mes)?.getTime() ?? 0) - (parseMonth(b.mes)?.getTime() ?? 0);
    } else if (['entregue', 'validado'].includes(state.sort)) {
      result = Number(a[state.sort]) - Number(b[state.sort]);
    } else if (['numCard', 'numContagem', 'pontosDeFuncao'].includes(state.sort)) {
      result = Number(a[state.sort]) - Number(b[state.sort]);
    } else {
      result = String(a[state.sort] || '').localeCompare(String(b[state.sort] || ''), 'pt-BR');
    }
    if (result === 0) result = Number(a.idContagem) - Number(b.idContagem);
    return state.ascending ? result : -result;
  }

  async function request(path, options = {}) {
    const finishLoading = window.RitmoLoading.start();
    try {
    const headers = { Accept: 'application/json' };
    const token = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetch(`${API_ROOT}${path}`, {
        method: options.method || 'GET',
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch {
      throw new Error('Não foi possível conectar à API do Ritmo.');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 401) {
        localStorage.removeItem(SESSION_KEY);
        sessionStorage.removeItem(SESSION_KEY);
        window.location.reload();
      }
      throw new Error(data && typeof data.error === 'string'
        ? data.error
        : `A operação falhou (HTTP ${response.status}).`);
    }
    return data;
    } finally {
      finishLoading();
    }
  }

  function showMessage(message, isError = false) {
    el.message.textContent = message;
    el.message.classList.toggle('is-error', isError);
  }

  function syncModalState() {
    document.body.classList.toggle(
      'has-modal',
      Boolean(document.querySelector('dialog[open]')),
    );
  }

  function closeModal(dialog) {
    if (dialog.open) dialog.close();
    syncModalState();
  }

  async function loadDeliveries() {
    if (state.loading) return;
    state.loading = true;
    el.rows.innerHTML = '';
    el.empty.hidden = false;
    el.empty.textContent = 'Carregando entregas…';
    try {
      const data = await request('/deliveries');
      if (!data || !Array.isArray(data.deliveries)) {
        throw new Error('A API não retornou uma lista de entregas válida.');
      }
      state.deliveries = data.deliveries;
      state.loaded = true;
      const currentMonth = monthLabel(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
      if (state.month === ALL && createMonths().includes(currentMonth)) state.month = currentMonth;
      render();
      showMessage('');
    } catch (error) {
      showMessage(error.message, true);
      el.empty.hidden = false;
      el.empty.textContent = 'Não foi possível carregar as entregas.';
    } finally {
      state.loading = false;
    }
  }

  function updateSummary(rows) {
    const points = rows.reduce((total, delivery) => total + Number(delivery.pontosDeFuncao || 0), 0);
    const deliveredPoints = rows
      .filter((delivery) => delivery.entregue)
      .reduce((total, delivery) => total + Number(delivery.pontosDeFuncao || 0), 0);
    const validatedPoints = rows
      .filter((delivery) => delivery.validado)
      .reduce((total, delivery) => total + Number(delivery.pontosDeFuncao || 0), 0);
    const percent = (part) => points === 0 ? '0' : formatNumber((part / points) * 100);
    const cards = [
      ['Entregas', formatNumber(rows.length), 'itens no período', 'all', 'database'],
      ['Pontos de função', formatNumber(points), 'volume total', 'pending', 'sparkle'],
      ['Entregues', formatNumber(deliveredPoints), `${percent(deliveredPoints)}% dos pontos`, 'done', 'check-circle'],
      ['Validados', formatNumber(validatedPoints), `${percent(validatedPoints)}% dos pontos`, 'urgent', 'shield-check'],
    ];
    el.summary.innerHTML = cards.map(([title, value, detail, tone, icon]) => `
      <article class="stat delivery-summary-card stat--${tone}">
        <span class="stat-top">
          <span class="stat-label">${title}</span>
          <span class="stat-icon" aria-hidden="true"><svg><use href="#icon-${icon}"/></svg></span>
        </span>
        <span class="stat-value"><strong>${value}</strong></span>
        <span class="stat-note">${detail}</span>
      </article>
    `).join('');
    el.count.textContent = formatNumber(rows.length);
    el.period.querySelector('span').textContent = state.month === ALL ? 'Todos os meses' : state.month;
    updateDeliveryProgress(rows);
  }

  function updateDeliveryProgress(rows) {
    const delivered = rows.filter((delivery) => delivery.entregue).length;
    const validated = rows.filter((delivery) => delivery.entregue && delivery.validado).length;
    const percentage = delivered ? Math.round((validated / delivered) * 100) : 0;
    const circumference = 232.478;

    el.deliveryProgressPercent.textContent = `${percentage}%`;
    el.deliveryRingFill.style.strokeDashoffset = String(circumference * (1 - percentage / 100));
    el.deliveryProgressRing.classList.toggle('is-empty', percentage === 0);
    el.deliveryProgressRing.setAttribute(
      'aria-label',
      `${percentage}% das entregas recebidas validadas`,
    );
    el.deliveryProgressCount.textContent = `${validated} de ${delivered} ${delivered === 1 ? 'entrega validada' : 'entregas validadas'}`;
    if (delivered === 0) {
      el.deliveryProgressMsg.textContent = 'Marque entregas como entregues para acompanhar as validações.';
    } else if (percentage === 100) {
      el.deliveryProgressMsg.textContent = 'Todas as entregas recebidas foram validadas.';
    } else {
      el.deliveryProgressMsg.textContent = 'Valide as entregas recebidas para concluir o acompanhamento.';
    }
  }

  function renderFilters() {
    const months = createMonths();
    if (state.month !== ALL && !months.includes(state.month)) state.month = ALL;
    el.monthFilter.innerHTML = `<option value="${ALL}">Todos os meses</option>${months.map((month) =>
      `<option value="${escapeHtml(month)}">${escapeHtml(month)}</option>`).join('')}`;
    el.monthFilter.value = state.month;

    const systems = [...new Set(state.deliveries.map((delivery) => delivery.sistema).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
    el.systemFilter.innerHTML = `<option value="${ALL}">Todos os sistemas</option>${systems.map((system) =>
      `<option value="${escapeHtml(system)}">${escapeHtml(system)}</option>`).join('')}`;
    if (state.system !== ALL && !systems.includes(state.system)) state.system = ALL;
    el.systemFilter.value = state.system;
    el.statusFilter.value = state.delivered;
    el.validationFilter.value = state.validated;
    refreshFilterSelects();
  }

  function refreshFilterSelects() {
    for (const control of filterSelects) {
      const { select, trigger, listbox } = control;
      const selectedOption = select.selectedOptions[0];
      trigger.querySelector('.delivery-select-value').textContent = selectedOption?.textContent || '';
      listbox.replaceChildren();

      for (const [index, option] of Array.from(select.options).entries()) {
        const item = document.createElement('div');
        item.className = 'delivery-select-option';
        item.id = `${select.id}-option-${index}`;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(option.selected));
        item.dataset.value = option.value;
        item.textContent = option.textContent;
        listbox.append(item);
      }

      if (control.activeIndex >= select.options.length) control.activeIndex = select.options.length - 1;
    }
  }

  function closeFilterSelect(control, returnFocus = false) {
    control.wrapper.classList.remove('is-open');
    control.label.classList.remove('has-open-select');
    control.trigger.setAttribute('aria-expanded', 'false');
    control.trigger.removeAttribute('aria-activedescendant');
    control.activeIndex = -1;
    if (returnFocus) control.trigger.focus();
  }

  function closeFilterSelects(except = null) {
    for (const control of filterSelects) {
      if (control !== except) closeFilterSelect(control);
    }
  }

  function openFilterSelect(control, initialIndex = control.select.selectedIndex) {
    closeFilterSelects(control);
    control.wrapper.classList.add('is-open');
    control.label.classList.add('has-open-select');
    control.trigger.setAttribute('aria-expanded', 'true');
    setActiveFilterOption(control, initialIndex);
  }

  function setActiveFilterOption(control, index) {
    const options = Array.from(control.listbox.children);
    if (!options.length) return;
    control.activeIndex = ((index % options.length) + options.length) % options.length;
    for (const [optionIndex, option] of options.entries()) {
      option.classList.toggle('is-active', optionIndex === control.activeIndex);
    }
    const activeOption = options[control.activeIndex];
    control.trigger.setAttribute('aria-activedescendant', activeOption.id);
    if (activeOption.offsetTop < control.listbox.scrollTop) {
      control.listbox.scrollTop = activeOption.offsetTop;
    } else if (
      activeOption.offsetTop + activeOption.offsetHeight >
      control.listbox.scrollTop + control.listbox.clientHeight
    ) {
      control.listbox.scrollTop =
        activeOption.offsetTop + activeOption.offsetHeight - control.listbox.clientHeight;
    }
  }

  function chooseFilterOption(control, index) {
    const option = control.select.options[index];
    if (!option || option.disabled) return;
    control.select.value = option.value;
    closeFilterSelect(control);
    control.select.dispatchEvent(new Event('change', { bubbles: true }));
    control.trigger.focus();
  }

  function enhanceFilterSelects() {
    const selects = [
      el.monthFilter,
      el.systemFilter,
      el.statusFilter,
      el.validationFilter,
      el.system,
      el.month,
      el.monthChange,
    ];

    for (const select of selects) {
      const label = select.closest('.delivery-filter');
      const field = label || select.closest('.delivery-select-field');
      const labelText = field.querySelector(label ? 'legend' : 'span');
      const wrapper = document.createElement('div');
      wrapper.className = `delivery-select-control${label ? '' : ' delivery-select-control--field'}`;
      const trigger = document.createElement('button');
      trigger.className = 'delivery-select-trigger';
      trigger.type = 'button';
      trigger.id = `${select.id}Trigger`;
      trigger.setAttribute('role', 'combobox');
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-labelledby', `${select.id}Label`);
      labelText.id = `${select.id}Label`;
      const value = document.createElement('span');
      value.className = 'delivery-select-value';
      const listbox = document.createElement('div');
      listbox.className = 'delivery-select-options';
      listbox.id = `${select.id}Options`;
      listbox.setAttribute('role', 'listbox');
      listbox.setAttribute('aria-labelledby', labelText.id);
      trigger.setAttribute('aria-controls', listbox.id);
      trigger.append(value);
      wrapper.append(trigger, listbox);
      select.before(wrapper);
      select.classList.add('delivery-native-select');
      select.tabIndex = -1;
      select.setAttribute('aria-hidden', 'true');

      const control = { select, label: field, wrapper, trigger, listbox, activeIndex: -1 };
      filterSelects.push(control);
      trigger.addEventListener('click', () => {
        if (trigger.getAttribute('aria-expanded') === 'true') closeFilterSelect(control);
        else openFilterSelect(control);
      });
      trigger.addEventListener('keydown', (event) => {
        const isOpen = trigger.getAttribute('aria-expanded') === 'true';
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!isOpen) openFilterSelect(
            control,
            event.key === 'ArrowDown' ? select.selectedIndex : select.selectedIndex - 1,
          );
          else setActiveFilterOption(
            control,
            control.activeIndex + (event.key === 'ArrowDown' ? 1 : -1),
          );
        } else if (event.key === 'Home' && isOpen) {
          event.preventDefault();
          setActiveFilterOption(control, 0);
        } else if (event.key === 'End' && isOpen) {
          event.preventDefault();
          setActiveFilterOption(control, select.options.length - 1);
        } else if ((event.key === 'Enter' || event.key === ' ') && isOpen) {
          event.preventDefault();
          chooseFilterOption(control, control.activeIndex);
        } else if (event.key === 'Escape' && isOpen) {
          event.preventDefault();
          closeFilterSelect(control);
        }
      });
      listbox.addEventListener('click', (event) => {
        const option = event.target.closest('[role="option"]');
        if (option) chooseFilterOption(control, Array.from(select.options).findIndex(
          (item) => item.value === option.dataset.value,
        ));
      });
      select.addEventListener('change', refreshFilterSelects);
    }

    document.addEventListener('pointerdown', (event) => {
      if (!event.target.closest('.delivery-select-control')) closeFilterSelects();
    });
    refreshFilterSelects();
  }

  function render() {
    renderFilters();
    const rows = visibleDeliveries();
    updateSummary(rows);
    el.rows.innerHTML = rows.map(renderRow).join('');
    el.empty.hidden = rows.length > 0;
    el.empty.textContent = state.deliveries.length
      ? 'Nenhuma entrega corresponde aos filtros selecionados.'
      : 'Ainda não há entregas cadastradas.';
    el.page.querySelectorAll('[data-sort]').forEach((button) => {
      const active = button.dataset.sort === state.sort;
      button.setAttribute('aria-sort', active ? (state.ascending ? 'ascending' : 'descending') : 'none');
      button.querySelector('span').textContent = active ? (state.ascending ? '↑' : '↓') : '';
    });
  }

  function formatNumber(value) {
    return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(value);
  }

  function renderRow(delivery) {
    const id = Number(delivery.idContagem);
    const link = safeDeliveryLink(delivery);
    return `
      <tr data-id="${id}">
        <td class="delivery-card-number">${Number(delivery.numCard)}</td>
        <td><span class="delivery-system">${escapeHtml(delivery.sistema || '')}</span></td>
        <td>${link
          ? `<a class="delivery-number-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${Number(delivery.numContagem)}</a>`
          : escapeHtml(delivery.numContagem)}</td>
        <td>${formatNumber(Number(delivery.pontosDeFuncao || 0))}</td>
        <td>${escapeHtml(delivery.mes || '')}</td>
        <td><button class="delivery-toggle ${delivery.entregue ? 'is-on' : ''}" type="button" data-action="delivered" aria-label="${delivery.entregue ? 'Marcar como não entregue' : 'Marcar como entregue'}" aria-pressed="${Boolean(delivery.entregue)}"><svg aria-hidden="true"><use href="#icon-${delivery.entregue ? 'check-circle' : 'circle'}"/></svg></button></td>
        <td><button class="delivery-toggle ${delivery.validado ? 'is-on' : ''}" type="button" data-action="validated" aria-label="${delivery.validado ? 'Remover validação' : 'Marcar como validada'}" aria-pressed="${Boolean(delivery.validado)}" ${!delivery.entregue && !delivery.validado ? 'disabled' : ''}><svg aria-hidden="true"><use href="#icon-${delivery.validado ? 'shield-check' : 'shield'}"/></svg></button></td>
        <td>
          <div class="delivery-row-actions">
            <button type="button" data-action="month" aria-label="Trocar mês da entrega" title="Trocar mês"><svg aria-hidden="true"><use href="#icon-calendar"/></svg></button>
            <button type="button" data-action="edit" aria-label="Editar entrega" title="Editar"><svg aria-hidden="true"><use href="#icon-pencil"/></svg></button>
            <button type="button" data-action="delete" aria-label="Excluir entrega" title="Excluir"><svg aria-hidden="true"><use href="#icon-trash"/></svg></button>
          </div>
        </td>
      </tr>
    `;
  }

  function safeDeliveryLink(delivery) {
    const candidate = delivery.link || `${LINK_PREFIX}${Number(delivery.numContagem)}`;
    try {
      const url = new URL(candidate);
      return ['http:', 'https:'].includes(url.protocol) && url.hostname ? url.href : '';
    } catch {
      return '';
    }
  }

  function deliveryById(id) {
    return state.deliveries.find((delivery) => Number(delivery.idContagem) === Number(id));
  }

  async function saveDelivery(id, body, successMessage) {
    try {
      const data = await request(id === null ? '/deliveries' : `/deliveries/${id}`, {
        method: id === null ? 'POST' : 'PATCH',
        body,
      });
      if (!data || !data.delivery) throw new Error('A API não confirmou a entrega salva.');
      if (id === null) state.deliveries.unshift(data.delivery);
      else state.deliveries = state.deliveries.map((item) =>
        Number(item.idContagem) === Number(id) ? data.delivery : item);
      render();
      showMessage(successMessage);
      return true;
    } catch (error) {
      showMessage(error.message, true);
      return false;
    }
  }

  function openForm(delivery = null) {
    closeFilterSelects();
    state.editingId = delivery ? Number(delivery.idContagem) : null;
    el.form.reset();
    el.formError.hidden = true;
    el.dialogTitle.textContent = delivery ? 'Editar entrega' : 'Nova entrega';
    el.saveBtn.textContent = delivery ? 'Salvar alterações' : 'Adicionar entrega';
    el.card.value = delivery?.numCard ?? '';
    el.number.value = delivery?.numContagem ?? '';
    el.points.value = delivery?.pontosDeFuncao ?? '';
    el.system.querySelectorAll('[data-existing-system]').forEach((option) => option.remove());
    const currentSystem = delivery?.sistema;
    if (currentSystem && !Array.from(el.system.options).some((option) => option.value === currentSystem)) {
      const option = new Option(currentSystem, currentSystem);
      option.dataset.existingSystem = 'true';
      el.system.add(option);
    }
    el.system.value = currentSystem || '';
    el.month.innerHTML = createMonths().map((month) =>
      `<option value="${escapeHtml(month)}">${escapeHtml(month)}</option>`).join('');
    const defaultMonth = delivery?.mes || (createMonths().at(-1) || '');
    if (defaultMonth && !Array.from(el.month.options).some((option) => option.value === defaultMonth)) {
      el.month.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(defaultMonth)}">${escapeHtml(defaultMonth)}</option>`);
    }
    el.month.value = defaultMonth;
    el.linkField.hidden = !delivery;
    el.link.value = delivery?.link || '';
    refreshFilterSelects();
    el.dialog.showModal();
    syncModalState();
    el.card.focus();
  }

  async function submitForm(event) {
    event.preventDefault();
    el.formError.hidden = true;
    if (!el.form.reportValidity()) return;
    const countNumber = Number(el.number.value);
    const existingDelivery = state.editingId === null ? null : deliveryById(state.editingId);
    const body = {
      numCard: Number(el.card.value),
      numContagem: countNumber,
      pontosDeFuncao: Number(el.points.value.replace(',', '.')),
      sistema: el.system.value,
      mes: el.month.value,
      entregue: Boolean(existingDelivery?.entregue),
      validado: Boolean(existingDelivery?.validado),
    };
    if (state.editingId !== null) body.link = el.link.value.trim();
    const saved = await saveDelivery(
      state.editingId,
      body,
      state.editingId === null ? 'Entrega adicionada.' : 'Entrega atualizada.',
    );
    if (saved) el.dialog.close();
  }

  async function updateStatus(delivery, field, value) {
    if (field === 'validado' && value && !delivery.entregue) {
      showMessage('Marque a entrega antes de validá-la.', true);
      return;
    }
    const body = {
      numCard: delivery.numCard,
      numContagem: delivery.numContagem,
      pontosDeFuncao: delivery.pontosDeFuncao,
      sistema: delivery.sistema,
      mes: delivery.mes,
      entregue: field === 'entregue' ? value : delivery.entregue,
      validado: field === 'validado' ? value : (field === 'entregue' && !value ? false : delivery.validado),
      link: delivery.link || '',
    };
    await saveDelivery(delivery.idContagem, body, field === 'entregue'
      ? 'Status de entrega atualizado.'
      : 'Validação atualizada.');
  }

  function openMonthDialog(delivery) {
    closeFilterSelects();
    state.selectedId = Number(delivery.idContagem);
    el.monthChange.innerHTML = createMonths().map((month) =>
      `<option value="${escapeHtml(month)}">${escapeHtml(month)}</option>`).join('');
    if (!Array.from(el.monthChange.options).some((option) => option.value === delivery.mes)) {
      el.monthChange.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(delivery.mes)}">${escapeHtml(delivery.mes)}</option>`);
    }
    el.monthChange.value = delivery.mes;
    refreshFilterSelects();
    el.monthError.hidden = true;
    el.monthDialog.showModal();
    syncModalState();
  }

  async function saveMonth() {
    const delivery = deliveryById(state.selectedId);
    if (!delivery) return;
    const body = {
      numCard: delivery.numCard,
      numContagem: delivery.numContagem,
      pontosDeFuncao: delivery.pontosDeFuncao,
      sistema: delivery.sistema,
      link: delivery.link || '',
      mes: el.monthChange.value,
      entregue: delivery.entregue,
      validado: delivery.validado,
    };
    const saved = await saveDelivery(delivery.idContagem, body, 'Mês da entrega atualizado.');
    if (saved) el.monthDialog.close();
    else {
      el.monthError.textContent = el.message.textContent;
      el.monthError.hidden = false;
    }
  }

  function openDeleteDialog(delivery) {
    state.selectedId = Number(delivery.idContagem);
    el.deleteNumber.textContent = delivery.numContagem;
    el.deleteError.hidden = true;
    el.deleteDialog.showModal();
    syncModalState();
  }

  async function deleteDelivery() {
    try {
      const data = await request(`/deliveries/${state.selectedId}`, { method: 'DELETE' });
      state.deliveries = state.deliveries.filter((item) =>
        Number(item.idContagem) !== Number(state.selectedId));
      el.deleteDialog.close();
      render();
      showMessage(`Entrega ${data.delivery.numContagem} excluída.`);
    } catch (error) {
      el.deleteError.textContent = error.message;
      el.deleteError.hidden = false;
    }
  }

  function printPdf() {
    const rows = visibleDeliveries();
    const points = rows.reduce((sum, item) => sum + Number(item.pontosDeFuncao || 0), 0);
    el.printView.innerHTML = `
      <h1>Lista de entregas</h1>
      <p>${rows.length} entregas · ${formatNumber(points)} pontos de função</p>
      <table>
        <thead><tr><th>Card</th><th>Sistema</th><th>Entrega</th><th>Pontos de função</th><th>Mês/ano</th><th>Entregue</th><th>Validada</th></tr></thead>
        <tbody>${rows.map((delivery) => {
          const link = safeDeliveryLink(delivery);
          return `<tr>
            <td>${Number(delivery.numCard)}</td>
            <td>${escapeHtml(delivery.sistema || '')}</td>
            <td>${link ? `<a href="${escapeHtml(link)}">${Number(delivery.numContagem)}</a>` : escapeHtml(delivery.numContagem)}</td>
            <td>${formatNumber(Number(delivery.pontosDeFuncao || 0))}</td>
            <td>${escapeHtml(delivery.mes || '')}</td>
            <td>${delivery.entregue ? 'Sim' : 'Não'}</td>
            <td>${delivery.validado ? 'Sim' : 'Não'}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
      <small>Gerado em ${escapeHtml(new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date()))}</small>
    `;
    document.body.classList.add('printing-deliveries');
    window.addEventListener('afterprint', () => {
      document.body.classList.remove('printing-deliveries');
      el.printView.hidden = true;
    }, { once: true });
    el.printView.hidden = false;
    window.print();
  }

  function bindEvents() {
    el.addButton.addEventListener('click', () => openForm());
    el.exportButton.addEventListener('click', printPdf);
    el.search.addEventListener('input', () => {
      state.search = el.search.value;
      render();
    });
    el.monthFilter.addEventListener('change', () => {
      state.month = el.monthFilter.value;
      if (state.month !== ALL) {
        const month = parseMonth(state.month);
        if (month) {
          window.RitmoCalendar?.setMonth(
            `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`,
          );
        }
      }
      render();
    });
    el.systemFilter.addEventListener('change', () => {
      state.system = el.systemFilter.value;
      render();
    });
    el.statusFilter.addEventListener('change', () => {
      state.delivered = el.statusFilter.value;
      render();
    });
    el.validationFilter.addEventListener('change', () => {
      state.validated = el.validationFilter.value;
      render();
    });
    el.page.querySelector('thead').addEventListener('click', (event) => {
      const button = event.target.closest('[data-sort]');
      if (!button) return;
      if (state.sort === button.dataset.sort) state.ascending = !state.ascending;
      else {
        state.sort = button.dataset.sort;
        state.ascending = true;
      }
      render();
    });
    el.rows.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      const row = button.closest('[data-id]');
      const delivery = row && deliveryById(row.dataset.id);
      if (!delivery) return;
      switch (button.dataset.action) {
        case 'delivered':
          updateStatus(delivery, 'entregue', !delivery.entregue);
          break;
        case 'validated':
          updateStatus(delivery, 'validado', !delivery.validado);
          break;
        case 'month':
          openMonthDialog(delivery);
          break;
        case 'edit':
          openForm(delivery);
          break;
        case 'delete':
          openDeleteDialog(delivery);
          break;
        default:
          break;
      }
    });
    el.form.addEventListener('submit', submitForm);
    for (const input of [el.card, el.number]) {
      input.addEventListener('input', () => {
        input.value = input.value.replace(/[^0-9]/g, '').slice(0, 16);
      });
    }
    el.points.addEventListener('input', () => {
      const value = el.points.value.replace(',', '.').replace(/[^\d.]/g, '');
      const separatorIndex = value.indexOf('.');
      el.points.value = separatorIndex === -1
        ? value
        : `${value.slice(0, separatorIndex)}.${value.slice(separatorIndex + 1).replace(/\./g, '').slice(0, 2)}`;
    });
    document.querySelectorAll('[data-close-delivery-dialog]').forEach((button) =>
      button.addEventListener('click', () => closeModal(el.dialog)));
    document.querySelectorAll('[data-close-month-dialog]').forEach((button) =>
      button.addEventListener('click', () => closeModal(el.monthDialog)));
    document.querySelectorAll('[data-close-delete-delivery]').forEach((button) =>
      button.addEventListener('click', () => closeModal(el.deleteDialog)));
    el.monthSave.addEventListener('click', saveMonth);
    el.deleteConfirm.addEventListener('click', deleteDelivery);
    [el.dialog, el.monthDialog, el.deleteDialog].forEach((dialog) =>
      dialog.addEventListener('close', syncModalState));
    el.dialog.addEventListener('click', (event) => {
      if (event.target === el.dialog) closeModal(el.dialog);
    });
    el.monthDialog.addEventListener('click', (event) => {
      if (event.target === el.monthDialog) closeModal(el.monthDialog);
    });
    el.deleteDialog.addEventListener('click', (event) => {
      if (event.target === el.deleteDialog) closeModal(el.deleteDialog);
    });
  }

  function cacheElements() {
    el.page = document.getElementById('deliveriesPage');
    el.summary = document.getElementById('deliverySummary');
    el.deliveryProgressRing = document.getElementById('deliveryProgressRing');
    el.deliveryRingFill = document.getElementById('deliveryRingFill');
    el.deliveryProgressPercent = document.getElementById('deliveryProgressPercent');
    el.deliveryProgressCount = document.getElementById('deliveryProgressCount');
    el.deliveryProgressMsg = document.getElementById('deliveryProgressMsg');
    el.count = document.getElementById('deliveryCount');
    el.period = document.getElementById('deliveryPeriod');
    el.rows = document.getElementById('deliveryRows');
    el.empty = document.getElementById('deliveryEmpty');
    el.message = document.getElementById('deliveryMessage');
    el.search = document.getElementById('deliverySearch');
    el.monthFilter = document.getElementById('deliveryMonthFilter');
    el.systemFilter = document.getElementById('deliverySystemFilter');
    el.statusFilter = document.getElementById('deliveryStatusFilter');
    el.validationFilter = document.getElementById('deliveryValidationFilter');
    el.addButton = document.getElementById('deliveryAddBtn');
    el.exportButton = document.getElementById('deliveryExportBtn');
    el.dialog = document.getElementById('deliveryDialog');
    el.dialogTitle = document.getElementById('deliveryDialogTitle');
    el.form = document.getElementById('deliveryForm');
    el.card = document.getElementById('deliveryCard');
    el.number = document.getElementById('deliveryNumber');
    el.points = document.getElementById('deliveryPoints');
    el.system = document.getElementById('deliverySystem');
    el.month = document.getElementById('deliveryMonth');
    el.linkField = document.getElementById('deliveryLinkField');
    el.link = document.getElementById('deliveryLink');
    el.formError = document.getElementById('deliveryFormError');
    el.saveBtn = document.getElementById('deliverySaveBtn');
    el.monthDialog = document.getElementById('deliveryMonthDialog');
    el.monthChange = document.getElementById('deliveryMonthChange');
    el.monthError = document.getElementById('deliveryMonthError');
    el.monthSave = document.getElementById('deliveryMonthSaveBtn');
    el.deleteDialog = document.getElementById('deliveryDeleteDialog');
    el.deleteNumber = document.getElementById('deliveryDeleteNumber');
    el.deleteError = document.getElementById('deliveryDeleteError');
    el.deleteConfirm = document.getElementById('deliveryDeleteConfirm');
    el.printView = document.getElementById('deliveryPrintView');
  }

  function init() {
    cacheElements();
    enhanceFilterSelects();
    bindEvents();
  }

  window.RitmoDeliveries = {
    setCalendarMonth(monthKey) {
      const month = parseCalendarMonth(monthKey);
      if (!month) return;
      state.calendarMonth = monthKey;
      state.month = monthLabel(month);
      if (state.loaded) render();
    },
    activate() {
      if (!state.loaded && !state.loading) loadDeliveries();
    },
    reset() {
      state.deliveries = [];
      state.loaded = false;
      state.loading = false;
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
