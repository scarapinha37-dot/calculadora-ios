(() => {
  'use strict';

  const STORAGE_HISTORY_KEY = 'calc_ios_history_v1';
  const STORAGE_HAPTIC_KEY = 'calc_ios_haptic_v1';
  const MAX_HISTORY = 200;
  const MAX_DIGITS = 15;

  const OPERATORS = new Set(['+', '−', '×', '÷']);
  const OP_PRECEDENCE = { '+': 1, '−': 1, '×': 2, '÷': 2 };

  // DOM references
  const mainDisplay = document.getElementById('main-display');
  const expressionDisplay = document.getElementById('expression-display');
  const resultScroll = document.getElementById('result-scroll');
  const displayZone = document.getElementById('display-zone');
  const btnClear = document.getElementById('btn-clear');
  const btnBackspace = document.getElementById('btn-backspace');
  const btnHaptic = document.getElementById('btn-haptic');
  const btnHistory = document.getElementById('btn-history');
  const btnInstall = document.getElementById('btn-install');
  const historyBadge = document.getElementById('history-badge');
  const historyBackdrop = document.getElementById('history-backdrop');
  const historySheet = document.getElementById('history-sheet');
  const sheetHandle = document.getElementById('sheet-handle');
  const btnCloseHistory = document.getElementById('btn-close-history');
  const btnClearHistory = document.getElementById('btn-clear-history');
  const clearConfirmBar = document.getElementById('clear-confirm-bar');
  const btnConfirmCancel = document.getElementById('btn-confirm-cancel');
  const btnConfirmClear = document.getElementById('btn-confirm-clear');
  const historySearchWrap = document.getElementById('history-search-wrap');
  const historySearch = document.getElementById('history-search');
  const historyList = document.getElementById('history-list');
  const historyEmpty = document.getElementById('history-empty');
  const toastEl = document.getElementById('toast');
  const opButtons = Array.from(document.querySelectorAll('.key--op[data-op]'));

  // State
  let tokens = []; // Array of number strings (canonical '.' decimal) and operator strings ('+', '−', '×', '÷')
  let justEvaluated = false;
  let lastExpressionText = '';
  let lastRepeat = null; // { op: string, rhs: string }
  let isError = false;
  let hapticEnabled = loadHapticPreference();
  let history = loadHistory();
  let toastTimer = null;
  let deferredInstallPrompt = null;
  let clearHoldTimer = null;
  let clearLongPressed = false;

  // --- Persistence ---
  function loadHapticPreference() {
    try {
      const saved = localStorage.getItem(STORAGE_HAPTIC_KEY);
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  }

  function saveHapticPreference(val) {
    try {
      localStorage.setItem(STORAGE_HAPTIC_KEY, val ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }

  function loadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveHistory() {
    try {
      localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(history));
    } catch {
      // ignore storage errors
    }
  }

  // --- Haptics & Toast ---
  function haptic(kind = 'digit') {
    if (!hapticEnabled || typeof navigator.vibrate !== 'function') return;
    setTimeout(() => {
      try {
        if (kind === 'digit') navigator.vibrate(8);
        else if (kind === 'op' || kind === 'equals') navigator.vibrate(14);
        else if (kind === 'clear') navigator.vibrate(18);
        else if (kind === 'error') navigator.vibrate([16, 36, 16]);
        else navigator.vibrate(10);
      } catch {
        // ignore blocked vibration API
      }
    }, 0);
  }

  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 1500);
  }

  // --- Math & Formatting ---
  function sanitizeFloat(num) {
    if (!Number.isFinite(num)) return NaN;
    if (Object.is(num, -0) || Math.abs(num) < 1e-14) return 0;
    const rounded = Number(num.toPrecision(12));
    return Object.is(rounded, -0) ? 0 : rounded;
  }

  function toCanonicalNumber(num) {
    const clean = sanitizeFloat(num);
    if (!Number.isFinite(clean)) return 'ERROR';
    if (Math.abs(clean) >= 1e12 || (clean !== 0 && Math.abs(clean) < 1e-7)) {
      return clean.toExponential(6).replace(/\.?0+e/, 'e');
    }
    return String(clean);
  }

  function formatNumberForDisplay(raw) {
    if (raw === 'ERROR') return 'Erro';
    if (!raw && raw !== '0') return '0';
    if (raw.includes('e') || raw.includes('E')) {
      return raw.replace('.', ',').replace('e+', 'e');
    }

    const neg = raw.startsWith('-');
    const unsigned = neg ? raw.slice(1) : raw;
    const hasDot = unsigned.includes('.');
    const [intPart, fracPart] = hasDot ? unsigned.split('.') : [unsigned, ''];

    const groupedInt = (intPart || '0').replace(/\B(?=(\d{3})+(?!\d))/g, '\u202F');
    const sign = neg ? '−' : '';
    return hasDot ? `${sign}${groupedInt},${fracPart}` : `${sign}${groupedInt}`;
  }

  function formatExpressionTokens(tokList) {
    return tokList
      .map((t, idx) => {
        if (OPERATORS.has(t)) return t;
        const formatted = formatNumberForDisplay(t);
        if (idx > 0 && t.startsWith('-')) return `(${formatted})`;
        return formatted;
      })
      .join(' ');
  }

  function evaluateTokens(tokList) {
    const expr = tokList.slice();
    while (expr.length && OPERATORS.has(expr[expr.length - 1])) {
      expr.pop();
    }
    if (!expr.length) return 0;

    // Shunting-yard to RPN (safe, no eval)
    const output = [];
    const opStack = [];

    for (const token of expr) {
      if (OPERATORS.has(token)) {
        while (
          opStack.length &&
          OP_PRECEDENCE[opStack[opStack.length - 1]] >= OP_PRECEDENCE[token]
        ) {
          output.push(opStack.pop());
        }
        opStack.push(token);
      } else {
        const val = parseFloat(token);
        if (Number.isNaN(val)) return NaN;
        output.push(val);
      }
    }
    while (opStack.length) output.push(opStack.pop());

    const stack = [];
    for (const item of output) {
      if (typeof item === 'number') {
        stack.push(item);
      } else {
        const b = stack.pop();
        const a = stack.pop();
        if (a === undefined || b === undefined) return NaN;
        let res;
        if (item === '+') res = a + b;
        else if (item === '−') res = a - b;
        else if (item === '×') res = a * b;
        else if (item === '÷') {
          if (b === 0) return NaN;
          res = a / b;
        }
        stack.push(res);
      }
    }
    return sanitizeFloat(stack[0]);
  }

  function currentDigitCount(raw) {
    return raw.replace(/[^0-9]/g, '').length;
  }

  function getActiveOperator() {
    if (!tokens.length) return null;
    const last = tokens[tokens.length - 1];
    return OPERATORS.has(last) ? last : null;
  }

  // --- Actions ---
  function resetAll() {
    tokens = [];
    justEvaluated = false;
    lastExpressionText = '';
    lastRepeat = null;
    isError = false;
  }

  function inputDigit(d) {
    haptic('digit');
    if (isError || justEvaluated) {
      resetAll();
      tokens = [d];
      render();
      return;
    }

    if (!tokens.length) {
      tokens = [d];
    } else if (OPERATORS.has(tokens[tokens.length - 1])) {
      tokens.push(d);
    } else {
      let cur = tokens[tokens.length - 1];
      if (currentDigitCount(cur) >= MAX_DIGITS) return;
      if (cur === '0') cur = d;
      else if (cur === '-0') cur = `-${d}`;
      else cur += d;
      tokens[tokens.length - 1] = cur;
    }
    render();
  }

  function inputDecimal() {
    haptic('digit');
    if (isError || justEvaluated) {
      resetAll();
      tokens = ['0.'];
      render();
      return;
    }

    if (!tokens.length || OPERATORS.has(tokens[tokens.length - 1])) {
      tokens.push('0.');
    } else {
      const cur = tokens[tokens.length - 1];
      if (!cur.includes('.')) {
        tokens[tokens.length - 1] = `${cur}.`;
      }
    }
    render();
  }

  function inputOperator(op) {
    haptic('op');
    if (isError) {
      resetAll();
      tokens = ['0', op];
      render();
      return;
    }

    if (justEvaluated) {
      justEvaluated = false;
      lastExpressionText = '';
      lastRepeat = null;
      if (!tokens.length) tokens = ['0'];
      tokens.push(op);
      render();
      return;
    }

    if (!tokens.length) {
      tokens = ['0', op];
    } else if (OPERATORS.has(tokens[tokens.length - 1])) {
      tokens[tokens.length - 1] = op;
    } else {
      // Strip trailing decimal point before pushing operator
      if (tokens[tokens.length - 1].endsWith('.')) {
        tokens[tokens.length - 1] = tokens[tokens.length - 1].slice(0, -1) || '0';
      }
      tokens.push(op);
    }
    lastRepeat = null;
    render();
  }

  function toggleSign() {
    haptic('op');
    if (isError) {
      resetAll();
      render();
      return;
    }

    if (!tokens.length) {
      tokens = ['-0'];
      render();
      return;
    }

    if (justEvaluated) {
      justEvaluated = false;
      lastExpressionText = '';
    }

    const last = tokens[tokens.length - 1];
    if (OPERATORS.has(last)) {
      tokens.push('-0');
    } else if (last.startsWith('-')) {
      tokens[tokens.length - 1] = last.slice(1) || '0';
    } else {
      tokens[tokens.length - 1] = `-${last}`;
    }
    render();
  }

  function applyPercent() {
    haptic('op');
    if (isError || !tokens.length) return;

    const last = tokens[tokens.length - 1];
    if (OPERATORS.has(last)) {
      // Evaluate left side and take 1% if user hits % right after operator
      const base = evaluateTokens(tokens.slice(0, -1));
      if (!Number.isFinite(base)) return;
      tokens[tokens.length - 1] = toCanonicalNumber(base / 100);
      render();
      return;
    }

    const num = parseFloat(last);
    if (Number.isNaN(num)) return;

    let result;
    if (tokens.length >= 3) {
      const prevOp = tokens[tokens.length - 2];
      if (prevOp === '+' || prevOp === '−') {
        const base = evaluateTokens(tokens.slice(0, -2));
        result = Number.isFinite(base) ? base * (num / 100) : num / 100;
      } else {
        result = num / 100;
      }
    } else {
      result = num / 100;
    }

    if (justEvaluated) {
      justEvaluated = false;
      lastExpressionText = '';
    }

    tokens[tokens.length - 1] = toCanonicalNumber(result);
    render();
  }

  function handleClear() {
    if (clearLongPressed) {
      clearLongPressed = false;
      return;
    }
    haptic('clear');
    if (isError || justEvaluated || tokens.length <= 1) {
      resetAll();
      render();
      return;
    }
    // Clear current entry (C behavior): remove trailing number or trailing operator
    tokens.pop();
    render();
  }

  function handleAllClear() {
    haptic('clear');
    resetAll();
    render();
  }

  function handleBackspace() {
    if (isError || justEvaluated || !tokens.length) return;
    haptic('digit');
    const last = tokens[tokens.length - 1];
    if (OPERATORS.has(last)) {
      tokens.pop();
    } else {
      const next = last.slice(0, -1);
      if (!next || next === '-') {
        tokens.pop();
      } else {
        tokens[tokens.length - 1] = next;
      }
    }
    render();
  }

  function handleEquals() {
    if (isError) {
      haptic('error');
      resetAll();
      render();
      return;
    }
    if (!tokens.length) {
      haptic('equals');
      return;
    }

    let exprTokens;
    if (justEvaluated && lastRepeat) {
      exprTokens = [tokens[0], lastRepeat.op, lastRepeat.rhs];
    } else {
      exprTokens = tokens.slice();
      // Remove trailing decimal point
      const tail = exprTokens[exprTokens.length - 1];
      if (!OPERATORS.has(tail) && tail.endsWith('.')) {
        exprTokens[exprTokens.length - 1] = tail.slice(0, -1) || '0';
      }
      // If user ends with an operator, drop it cleanly (or repeat single operand? iOS evaluates cleanly)
      while (exprTokens.length && OPERATORS.has(exprTokens[exprTokens.length - 1])) {
        exprTokens.pop();
      }
      if (exprTokens.length >= 3) {
        const rhs = exprTokens[exprTokens.length - 1];
        const op = exprTokens[exprTokens.length - 2];
        if (OPERATORS.has(op) && !OPERATORS.has(rhs)) {
          lastRepeat = { op, rhs };
        }
      } else {
        lastRepeat = null;
      }
    }

    const resultNum = evaluateTokens(exprTokens);
    const exprText = formatExpressionTokens(exprTokens);

    if (!Number.isFinite(resultNum)) {
      haptic('error');
      isError = true;
      lastExpressionText = `${exprText} =`;
      tokens = ['ERROR'];
      justEvaluated = true;
      render();
      return;
    }

    haptic('equals');
    const canonical = toCanonicalNumber(resultNum);
    lastExpressionText = `${exprText} =`;
    tokens = [canonical];
    justEvaluated = true;

    // Save to history if meaningful expression
    if (exprTokens.length >= 3) {
      addHistoryEntry(exprText, canonical, exprTokens);
    }

    render();
  }

  // --- History ---
  function addHistoryEntry(expressionText, resultCanonical, rawTokens) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      expression: expressionText,
      result: resultCanonical,
      tokens: rawTokens.slice(),
      ts: Date.now()
    };
    history.unshift(entry);
    if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
    saveHistory();
    updateHistoryIndicators();
  }

  function formatGroupLabel(timestamp) {
    const now = new Date();
    const d = new Date(timestamp);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const target = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((today - target) / 86400000);
    if (diffDays === 0) return 'Hoje';
    if (diffDays === 1) return 'Ontem';
    return d.toLocaleDateString('pt-PT', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function updateHistoryIndicators() {
    const hasItems = history.length > 0;
    historyBadge.hidden = !hasItems;
    btnClearHistory.hidden = !hasItems;
    historySearchWrap.hidden = !hasItems;
  }

  function renderHistory() {
    updateHistoryIndicators();
    const query = (historySearch.value || '').trim().toLowerCase();
    const filtered = query
      ? history.filter((item) => {
          const resText = formatNumberForDisplay(item.result).toLowerCase();
          return (
            item.expression.toLowerCase().includes(query) ||
            resText.includes(query) ||
            item.result.toLowerCase().includes(query)
          );
        })
      : history;

    historyList.innerHTML = '';
    if (!filtered.length) {
      historyList.hidden = true;
      historyEmpty.hidden = false;
      const titleEl = historyEmpty.querySelector('.empty-title');
      const subEl = historyEmpty.querySelector('.empty-sub');
      if (query && history.length) {
        titleEl.textContent = 'Sem resultados';
        subEl.textContent = `Nada encontrado para "${historySearch.value.trim()}".`;
      } else {
        titleEl.textContent = 'Sem histórico';
        subEl.textContent = 'Os teus cálculos concluídos aparecerão aqui.';
      }
      return;
    }

    historyList.hidden = false;
    historyEmpty.hidden = true;

    let lastGroup = '';
    const fragment = document.createDocumentFragment();

    for (const item of filtered) {
      const group = formatGroupLabel(item.ts);
      if (group !== lastGroup) {
        lastGroup = group;
        const gEl = document.createElement('div');
        gEl.className = 'history-group-label';
        gEl.textContent = group;
        fragment.appendChild(gEl);
      }

      const row = document.createElement('div');
      row.className = 'history-item';
      row.setAttribute('role', 'listitem');

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'history-item-main';
      mainBtn.setAttribute('aria-label', `Usar resultado ${formatNumberForDisplay(item.result)} de ${item.expression}`);

      const exprEl = document.createElement('span');
      exprEl.className = 'history-expr';
      exprEl.textContent = item.expression;

      const resEl = document.createElement('span');
      resEl.className = 'history-res';
      resEl.textContent = formatNumberForDisplay(item.result);

      mainBtn.appendChild(exprEl);
      mainBtn.appendChild(resEl);
      mainBtn.addEventListener('click', () => {
        haptic('op');
        isError = false;
        tokens = [item.result];
        lastExpressionText = `${item.expression} =`;
        justEvaluated = true;
        lastRepeat = null;
        render();
        closeHistory();
        showToast('Resultado carregado');
      });

      const actions = document.createElement('div');
      actions.className = 'history-item-actions';

      if (Array.isArray(item.tokens) && item.tokens.length >= 3) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'history-mini-btn';
        editBtn.textContent = 'Editar';
        editBtn.setAttribute('aria-label', `Editar expressão ${item.expression}`);
        editBtn.addEventListener('click', () => {
          haptic('digit');
          isError = false;
          tokens = item.tokens.slice();
          lastExpressionText = '';
          justEvaluated = false;
          lastRepeat = null;
          render();
          closeHistory();
        });
        actions.appendChild(editBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'history-mini-btn history-mini-btn--del';
      delBtn.setAttribute('aria-label', `Eliminar cálculo ${item.expression}`);
      delBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
      delBtn.addEventListener('click', () => {
        haptic('clear');
        history = history.filter((h) => h.id !== item.id);
        saveHistory();
        renderHistory();
      });
      actions.appendChild(delBtn);

      row.appendChild(mainBtn);
      row.appendChild(actions);
      fragment.appendChild(row);
    }

    historyList.appendChild(fragment);
  }

  function openHistory() {
    haptic('digit');
    clearConfirmBar.hidden = true;
    renderHistory();
    historyBackdrop.hidden = false;
    historySheet.setAttribute('aria-hidden', 'false');
    btnHistory.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => {
      historyBackdrop.classList.add('is-open');
      historySheet.classList.add('is-open');
    });
  }

  function closeHistory() {
    historyBackdrop.classList.remove('is-open');
    historySheet.classList.remove('is-open');
    historySheet.style.transform = '';
    historySheet.setAttribute('aria-hidden', 'true');
    btnHistory.setAttribute('aria-expanded', 'false');
    clearConfirmBar.hidden = true;
    setTimeout(() => {
      if (!historySheet.classList.contains('is-open')) {
        historyBackdrop.hidden = true;
      }
    }, 280);
  }

  // --- Render ---
  function adjustDisplayFontSize(text) {
    if (isError) {
      mainDisplay.classList.add('is-error');
      mainDisplay.style.fontSize = '';
      return;
    }
    mainDisplay.classList.remove('is-error');
    const len = text.replace(/\u202F/g, '').length;
    let size = 76;
    if (len > 6) size = 66;
    if (len > 8) size = 56;
    if (len > 10) size = 48;
    if (len > 12) size = 41;
    if (len > 15) size = 35;
    mainDisplay.style.fontSize = `${size}px`;
  }

  function render() {
    let displayText = '0';
    let exprText = '';

    if (isError) {
      displayText = 'Erro';
      exprText = lastExpressionText;
    } else if (justEvaluated) {
      displayText = formatNumberForDisplay(tokens[0] || '0');
      exprText = lastExpressionText;
    } else if (!tokens.length) {
      displayText = '0';
      exprText = '';
    } else if (tokens.length === 1 && !OPERATORS.has(tokens[0])) {
      displayText = formatNumberForDisplay(tokens[0]);
      exprText = '';
    } else {
      // Show live expression above and current operand or preview below (iOS 18 feel)
      const last = tokens[tokens.length - 1];
      if (OPERATORS.has(last)) {
        const preview = evaluateTokens(tokens);
        displayText = Number.isFinite(preview)
          ? formatNumberForDisplay(toCanonicalNumber(preview))
          : '0';
      } else {
        displayText = formatNumberForDisplay(last);
      }
      exprText = formatExpressionTokens(tokens);
    }

    mainDisplay.textContent = displayText;
    expressionDisplay.textContent = exprText;
    adjustDisplayFontSize(displayText);

    // Keep rightmost digits visible without forcing layout on short inputs
    if (displayText.length > 10) {
      resultScroll.scrollLeft = resultScroll.scrollWidth;
    }
    if (exprText.length > 14) {
      expressionDisplay.scrollLeft = expressionDisplay.scrollWidth;
    }

    // AC vs C label
    const showAC = isError || justEvaluated || !tokens.length || (tokens.length === 1 && tokens[0] === '0');
    btnClear.textContent = showAC ? 'AC' : 'C';
    btnClear.setAttribute('aria-label', showAC ? 'Limpar tudo' : 'Limpar entrada atual');

    // Show inline backspace while actively editing
    btnBackspace.hidden = isError || justEvaluated || !tokens.length;

    // Highlight active trailing operator
    const activeOp = !justEvaluated && !isError ? getActiveOperator() : null;
    for (const btn of opButtons) {
      btn.classList.toggle('is-selected', btn.dataset.op === activeOp);
    }
  }

  function updateHapticButton() {
    btnHaptic.setAttribute('aria-pressed', String(hapticEnabled));
    btnHaptic.classList.toggle('icon-btn--active', hapticEnabled);
    btnHaptic.querySelector('.haptic-on-icon').hidden = !hapticEnabled;
    btnHaptic.querySelector('.haptic-off-icon').hidden = hapticEnabled;
  }

  function dispatchKeyAction(btn) {
    if (btn.dataset.digit !== undefined) inputDigit(btn.dataset.digit);
    else if (btn.dataset.op) inputOperator(btn.dataset.op);
    else if (btn.dataset.action === 'decimal') inputDecimal();
    else if (btn.dataset.action === 'clear') handleClear();
    else if (btn.dataset.action === 'sign') toggleSign();
    else if (btn.dataset.action === 'percent') applyPercent();
    else if (btn.dataset.action === 'equals') handleEquals();
  }

  // --- Event wiring (instant response on pointerdown, zero click delay) ---
  const keypadEl = document.querySelector('.keypad');
  keypadEl.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('.key');
    if (!btn) return;
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    btn.classList.add('is-pressed');
    const clearPressed = () => btn.classList.remove('is-pressed');
    btn.addEventListener('pointerup', clearPressed, { once: true });
    btn.addEventListener('pointercancel', clearPressed, { once: true });
    btn.addEventListener('pointerleave', clearPressed, { once: true });

    if (btn.dataset.action === 'clear') {
      clearLongPressed = false;
      clearTimeout(clearHoldTimer);
      const wasClearEntry = btnClear.textContent === 'C';
      handleClear();
      if (wasClearEntry) {
        clearHoldTimer = setTimeout(() => {
          clearLongPressed = true;
          handleAllClear();
          showToast('Tudo limpo');
        }, 480);
      }
      return;
    }

    dispatchKeyAction(btn);
  });

  ['pointerup', 'pointercancel', 'pointerleave'].forEach((evt) => {
    btnClear.addEventListener(evt, () => clearTimeout(clearHoldTimer));
  });

  // Keyboard / screen-reader activation fallback (ignores pointer clicks already handled on pointerdown)
  keypadEl.addEventListener('click', (e) => {
    if (e.detail !== 0) return;
    const btn = e.target.closest('.key');
    if (!btn) return;
    dispatchKeyAction(btn);
  });

  btnBackspace.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    handleBackspace();
  });
  btnBackspace.addEventListener('click', (e) => {
    if (e.detail === 0) handleBackspace();
  });

  btnHaptic.addEventListener('click', () => {
    hapticEnabled = !hapticEnabled;
    saveHapticPreference(hapticEnabled);
    updateHapticButton();
    if (hapticEnabled) haptic('op');
    showToast(hapticEnabled ? 'Vibração ativa' : 'Vibração desativada');
  });

  btnHistory.addEventListener('click', openHistory);
  btnCloseHistory.addEventListener('click', closeHistory);
  historyBackdrop.addEventListener('click', closeHistory);

  btnClearHistory.addEventListener('click', () => {
    haptic('op');
    clearConfirmBar.hidden = false;
  });
  btnConfirmCancel.addEventListener('click', () => {
    clearConfirmBar.hidden = true;
  });
  btnConfirmClear.addEventListener('click', () => {
    haptic('clear');
    history = [];
    saveHistory();
    historySearch.value = '';
    clearConfirmBar.hidden = true;
    renderHistory();
    showToast('Histórico apagado');
  });

  historySearch.addEventListener('input', renderHistory);

  // Pull-down gesture on history sheet handle
  let sheetDragStartY = null;
  sheetHandle.addEventListener('pointerdown', (e) => {
    sheetDragStartY = e.clientY;
    historySheet.style.transition = 'none';
    sheetHandle.setPointerCapture(e.pointerId);
  });
  sheetHandle.addEventListener('pointermove', (e) => {
    if (sheetDragStartY === null) return;
    const dy = Math.max(0, e.clientY - sheetDragStartY);
    historySheet.style.transform = `translateY(${dy}px)`;
  });
  const endSheetDrag = (e) => {
    if (sheetDragStartY === null) return;
    const dy = Math.max(0, e.clientY - sheetDragStartY);
    sheetDragStartY = null;
    historySheet.style.transition = '';
    if (dy > 90) closeHistory();
    else historySheet.style.transform = '';
  };
  sheetHandle.addEventListener('pointerup', endSheetDrag);
  sheetHandle.addEventListener('pointercancel', endSheetDrag);

  // Swipe left-to-right or right-to-left on the entire display area to delete a digit (iOS gesture)
  let swipePointerId = null;
  let swipeStartX = null;
  let swipeStartY = null;
  let swipeTriggered = false;
  let didSwipe = false;

  function triggerSwipeDelete(direction) {
    if (isError || justEvaluated || !tokens.length) return;
    handleBackspace();
    mainDisplay.classList.remove('is-swipe-right', 'is-swipe-left');
    void mainDisplay.offsetWidth;
    mainDisplay.classList.add(direction > 0 ? 'is-swipe-right' : 'is-swipe-left');
    setTimeout(() => {
      mainDisplay.classList.remove('is-swipe-right', 'is-swipe-left');
    }, 180);
  }

  displayZone.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    swipePointerId = e.pointerId;
    swipeStartX = e.clientX;
    swipeStartY = e.clientY;
    swipeTriggered = false;
    didSwipe = false;
  });

  displayZone.addEventListener('pointermove', (e) => {
    if (swipePointerId !== e.pointerId || swipeStartX === null || swipeTriggered) return;
    const dx = e.clientX - swipeStartX;
    const dy = e.clientY - swipeStartY;
    if (Math.abs(dx) >= 28 && Math.abs(dx) > Math.abs(dy) * 1.25) {
      swipeTriggered = true;
      didSwipe = true;
      triggerSwipeDelete(dx);
    }
  });

  const endDisplaySwipe = (e) => {
    if (swipePointerId !== null && e.pointerId !== swipePointerId) return;
    swipePointerId = null;
    swipeStartX = null;
    swipeStartY = null;
    swipeTriggered = false;
    if (didSwipe) {
      setTimeout(() => {
        didSwipe = false;
      }, 280);
    }
  };
  displayZone.addEventListener('pointerup', endDisplaySwipe);
  displayZone.addEventListener('pointercancel', endDisplaySwipe);

  // Tap result to copy
  resultScroll.addEventListener('click', async () => {
    if (isError || didSwipe) return;
    const text = mainDisplay.textContent.replace(/\u202F/g, '');
    try {
      await navigator.clipboard.writeText(text);
      haptic('digit');
      showToast('Copiado');
    } catch {
      // Clipboard API may be restricted in non-HTTPS contexts
      showToast(text);
    }
  });

  // Keyboard support
  window.addEventListener('keydown', (e) => {
    if (historySheet.classList.contains('is-open')) {
      if (e.key === 'Escape') closeHistory();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault();
      inputDigit(e.key);
    } else if (e.key === ',' || e.key === '.') {
      e.preventDefault();
      inputDecimal();
    } else if (e.key === '+') {
      e.preventDefault();
      inputOperator('+');
    } else if (e.key === '-') {
      e.preventDefault();
      inputOperator('−');
    } else if (e.key === '*' || e.key === 'x' || e.key === 'X') {
      e.preventDefault();
      inputOperator('×');
    } else if (e.key === '/') {
      e.preventDefault();
      inputOperator('÷');
    } else if (e.key === '%') {
      e.preventDefault();
      applyPercent();
    } else if (e.key === 'Enter' || e.key === '=') {
      e.preventDefault();
      handleEquals();
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      handleBackspace();
    } else if (e.key === 'Escape' || e.key.toLowerCase() === 'c') {
      e.preventDefault();
      handleAllClear();
    } else if (e.key.toLowerCase() === 'h') {
      e.preventDefault();
      openHistory();
    }
  });

  // PWA install prompt for Android Chrome
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    btnInstall.hidden = false;
  });

  btnInstall.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    haptic('op');
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      btnInstall.hidden = true;
      showToast('A instalar aplicação…');
    }
    deferredInstallPrompt = null;
  });

  window.addEventListener('appinstalled', () => {
    btnInstall.hidden = true;
    showToast('Calculadora instalada!');
  });

  // Register Service Worker
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Silent fail when served without HTTPS/origin support
      });
    });
  }

  // Initial render
  updateHapticButton();
  updateHistoryIndicators();
  render();
})();
