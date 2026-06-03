/* ═══════════════════════════════════════════════
   POCKETMONEY - Frontend Application
   ═══════════════════════════════════════════════ */

let state = {
  sessionId: null,
  files: [],
  transactions: [],
  clarifications: [],
  analysis: null,
  taxData: null,
  txPage: 0,
  txPageSize: 20,
};

// ── DOM helpers ──────────────────────────────────────────────────────────────

function $(id) { return document.getElementById(id); }
function showSection(name) {
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  $(name).classList.add('active');
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.querySelector(`[data-section="${name}"]`).classList.add('active');
}
function enableTab(id) {
  const el = $(id);
  el.classList.remove('disabled');
}
function setStatus(msg, isError = false) {
  const el = $('upload-status');
  el.textContent = msg;
  el.className = 'visible' + (isError ? ' error' : '');
}
function fmt(n) {
  return '$' + Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function fmtSigned(n) {
  return (n >= 0 ? '+' : '-') + fmt(n);
}

// ── Tab navigation ───────────────────────────────────────────────────────────

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', e => {
    e.preventDefault();
    if (tab.classList.contains('disabled')) return;
    showSection(tab.dataset.section);
  });
});

// ── File handling ────────────────────────────────────────────────────────────

const dropZone = $('drop-zone');
const fileInput = $('file-input');

dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  addFiles(e.dataTransfer.files);
});
fileInput.addEventListener('change', () => addFiles(fileInput.files));

function addFiles(fileList) {
  for (const f of fileList) {
    if (!state.files.find(x => x.name === f.name && x.size === f.size)) {
      state.files.push(f);
    }
  }
  renderFileList();
}

function renderFileList() {
  const list = $('file-list');
  list.innerHTML = '';
  state.files.forEach((f, i) => {
    const div = document.createElement('div');
    div.className = 'file-item';
    div.innerHTML = `<span>${f.name} <small>(${(f.size / 1024).toFixed(1)} KB)</small></span>
      <span class="remove" data-i="${i}">[X] Remove</span>`;
    list.appendChild(div);
  });
  list.querySelectorAll('.remove').forEach(btn => {
    btn.addEventListener('click', () => {
      state.files.splice(parseInt(btn.dataset.i), 1);
      renderFileList();
    });
  });
  $('upload-actions').style.display = state.files.length ? 'block' : 'none';
}

// ── Upload & extraction ──────────────────────────────────────────────────────

$('btn-upload').addEventListener('click', async () => {
  if (!state.files.length) return;

  const btn = $('btn-upload');
  btn.disabled = true;
  setStatus('[ Uploading and extracting transactions... this may take 30-60 seconds ]');

  const formData = new FormData();
  state.files.forEach(f => formData.append('statements', f));

  try {
    const res = await fetch('/api/upload', { method: 'POST', body: formData });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');

    state.sessionId = data.sessionId;
    state.transactions = data.transactions || [];
    state.clarifications = data.clarificationNeeded || [];

    setStatus(`[ Extracted ${state.transactions.length} transactions ]`);

    renderConfirmSection();
    enableTab('tab-confirm');
    showSection('confirm-section');
  } catch (err) {
    setStatus('ERROR: ' + err.message, true);
  } finally {
    btn.disabled = false;
  }
});

// ── Confirm section ──────────────────────────────────────────────────────────

function renderConfirmSection() {
  // Clarification questions
  const cl = $('clarifications-list');
  cl.innerHTML = '';

  if (state.clarifications.length === 0) {
    cl.innerHTML = '<p>No clarifications needed. Claude was able to categorise all transactions.</p>';
  } else {
    state.clarifications.forEach((q, i) => {
      const div = document.createElement('div');
      div.className = 'clarification-item';
      div.innerHTML = `<label>${i + 1}. ${escHtml(q)}</label>
        <input type="text" id="clarify-${i}" placeholder="Your answer (optional)">`;
      cl.appendChild(div);
    });
  }

  // Transaction table with pagination
  state.txPage = 0;
  renderTransactionTable();
}

function renderTransactionTable() {
  const wrap = $('transactions-table-wrap');
  const txs = state.transactions;
  const total = txs.length;
  const pages = Math.ceil(total / state.txPageSize);
  const start = state.txPage * state.txPageSize;
  const slice = txs.slice(start, start + state.txPageSize);

  let html = `<p>Showing ${start + 1}–${Math.min(start + state.txPageSize, total)} of ${total} transactions</p>`;
  html += '<table><thead><tr><th>Date</th><th>Description</th><th>Category</th><th>Amount</th><th>Type</th></tr></thead><tbody>';
  slice.forEach(tx => {
    const amtClass = tx.type === 'credit' ? 'amount-credit' : 'amount-debit';
    const sign = tx.type === 'credit' ? '+' : '-';
    html += `<tr>
      <td>${escHtml(tx.date || '')}</td>
      <td>${escHtml(tx.description || '')}</td>
      <td>${escHtml(tx.category || '')}</td>
      <td class="${amtClass}">${sign}${fmt(tx.amount)}</td>
      <td>${escHtml(tx.type || '')}</td>
    </tr>`;
  });
  html += '</tbody></table>';

  // Pagination
  if (pages > 1) {
    html += '<div class="pagination">';
    if (state.txPage > 0) html += `<button id="pg-prev">[ PREV ]</button>`;
    html += ` Page ${state.txPage + 1} of ${pages} `;
    if (state.txPage < pages - 1) html += `<button id="pg-next">[ NEXT ]</button>`;
    html += '</div>';
  }

  wrap.innerHTML = html;

  const prev = $('pg-prev');
  const next = $('pg-next');
  if (prev) prev.addEventListener('click', () => { state.txPage--; renderTransactionTable(); });
  if (next) next.addEventListener('click', () => { state.txPage++; renderTransactionTable(); });
}

// ── Confirm & analyse ────────────────────────────────────────────────────────

$('btn-confirm').addEventListener('click', async () => {
  const confirmations = {};
  state.clarifications.forEach((q, i) => {
    const ans = $(`clarify-${i}`)?.value?.trim();
    if (ans) confirmations[q] = ans;
  });

  const btn = $('btn-confirm');
  btn.disabled = true;
  btn.textContent = '[ Saving... ]';

  try {
    await fetch('/api/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId, confirmations }),
    });

    // Trigger analysis
    enableTab('tab-analysis');
    showSection('analysis-section');
    $('analysis-loading').style.display = 'block';
    $('analysis-content').innerHTML = '';

    const res = await fetch('/api/analyse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    state.analysis = data;
    $('analysis-loading').style.display = 'none';
    renderAnalysis(data);
    enableTab('tab-tax');
  } catch (err) {
    $('analysis-loading').style.display = 'none';
    $('analysis-content').innerHTML = `<p class="error">ERROR: ${escHtml(err.message)}</p>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '[ CONFIRM & CONTINUE ]';
  }
});

// ── Render analysis ──────────────────────────────────────────────────────────

function renderAnalysis(data) {
  const fp = data.financialProfile || {};
  const breakdown = data.spendingBreakdown || [];
  const subs = data.subscriptions || [];
  const recs = data.actionableRecommendations || [];
  const income = data.incomeOpportunities || [];

  let html = '';

  // Profile summary
  html += `<div class="card">
    <div class="card-header">FINANCIAL PROFILE</div>
    <div class="profile-grid">
      <div class="profile-stat"><div class="stat-value">${fmt(fp.monthlyIncome || 0)}</div><div class="stat-label">MONTHLY INCOME</div></div>
      <div class="profile-stat"><div class="stat-value">${fmt(fp.monthlyExpenses || 0)}</div><div class="stat-label">MONTHLY EXPENSES</div></div>
      <div class="profile-stat"><div class="stat-value">${fmt((fp.monthlyIncome || 0) - (fp.monthlyExpenses || 0))}</div><div class="stat-label">NET MONTHLY</div></div>
      <div class="profile-stat"><div class="stat-value">${(fp.savingsRate || 0).toFixed(1)}%</div><div class="stat-label">SAVINGS RATE</div></div>
    </div>
    <p><strong>Income:</strong> ${escHtml(fp.topIncomeSource || '')} (${escHtml(fp.incomeFrequency || '')})</p>
    <p>${escHtml(fp.summary || '')}</p>
  </div>`;

  // Spending breakdown
  if (breakdown.length) {
    const maxAmt = Math.max(...breakdown.map(b => b.monthlyTotal || 0));
    html += `<div class="card"><div class="card-header">SPENDING BREAKDOWN</div>`;
    html += '<table><thead><tr><th>Category</th><th>Monthly</th><th>% Income</th><th>Transactions</th><th>Benchmark</th><th>Status</th></tr></thead><tbody>';
    breakdown.forEach(b => {
      const statusClass = `status-${b.status || 'good'}`;
      html += `<tr>
        <td>${escHtml(b.category)}</td>
        <td>${fmt(b.monthlyTotal || 0)}</td>
        <td>${(b.percentOfIncome || 0).toFixed(1)}%</td>
        <td>${b.transactions || 0}</td>
        <td><small>${escHtml(b.benchmark || '')}</small></td>
        <td class="${statusClass}">${(b.status || '').toUpperCase()}</td>
      </tr>`;
    });
    html += '</tbody></table>';

    // Bar chart
    html += '<h3>SPENDING CHART</h3>';
    breakdown.forEach(b => {
      const pct = maxAmt > 0 ? (b.monthlyTotal / maxAmt) * 100 : 0;
      html += `<div class="bar-container">
        <span class="bar-label" title="${escHtml(b.category)}">${escHtml(b.category)}</span>
        <span class="bar-track"><span class="bar-fill" style="width:${pct}%"></span></span>
        <span class="bar-value">${fmt(b.monthlyTotal || 0)}</span>
      </div>`;
    });
    html += '</div>';
  }

  // Subscriptions
  if (subs.length) {
    html += `<div class="card"><div class="card-header">SUBSCRIPTIONS & RECURRING CHARGES</div>`;
    const annualTotal = subs.reduce((s, x) => s + (x.annualCost || 0), 0);
    html += `<p>Total annual cost of subscriptions: <strong>${fmt(annualTotal)}</strong></p>`;
    html += '<div>';
    subs.forEach(s => {
      html += `<div class="sub-item">
        <span>${escHtml(s.name)}</span>
        <span>${fmt(s.monthlyAmount || 0)}/mo &nbsp; <small>${fmt(s.annualCost || 0)}/yr</small></span>
      </div>`;
    });
    html += '</div></div>';
  }

  // Recommendations
  if (recs.length) {
    html += `<div class="card"><div class="card-header">RECOMMENDATIONS</div>`;
    const totalSaving = recs.reduce((s, r) => s + (r.potentialMonthlySaving || 0), 0);
    html += `<p>Potential monthly savings: <strong>${fmt(totalSaving)}</strong> (${fmt(totalSaving * 12)}/year)</p>`;
    recs.sort((a, b) => (a.priority || 99) - (b.priority || 99)).forEach(r => {
      html += `<div class="rec-item">
        <div class="rec-priority">#${r.priority} — ${escHtml(r.category)}</div>
        <div class="rec-issue">${escHtml(r.issue)}</div>
        <div class="rec-action">&gt;&gt; ${escHtml(r.action)}</div>`;
      if (r.alternatives && r.alternatives.length) {
        html += `<div class="alternatives">Alternatives: ${r.alternatives.map(a => escHtml(a)).join(' | ')}</div>`;
      }
      html += `<div class="rec-saving">Potential saving: <strong>${fmt(r.potentialMonthlySaving || 0)}/month</strong></div>
      </div>`;
    });
    html += '</div>';
  }

  // Income opportunities
  if (income.length) {
    html += `<div class="card"><div class="card-header">INCOME OPPORTUNITIES</div>`;
    income.forEach(op => {
      html += `<div class="rec-item">
        <div>${escHtml(op.suggestion)}</div>
        <div><small>Potential increase: <strong>${fmt(op.potentialMonthlyIncrease || 0)}/month</strong> | Effort: ${escHtml(op.effort || '')}</small></div>
      </div>`;
    });
    html += '</div>';
  }

  $('analysis-content').innerHTML = html;
}

// ── Tax section ──────────────────────────────────────────────────────────────

$('btn-tax').addEventListener('click', async () => {
  const btn = $('btn-tax');
  btn.disabled = true;
  $('tax-loading').style.display = 'block';

  try {
    const res = await fetch('/api/tax', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    state.taxData = data;
    $('tax-loading').style.display = 'none';
    renderTax(data);
  } catch (err) {
    $('tax-loading').style.display = 'none';
    $('tax-content').innerHTML = `<p class="error">ERROR: ${escHtml(err.message)}</p>`;
  }
});

function renderTax(data) {
  const ti = data.taxableIncome || {};
  const deductions = data.deductions || [];
  const super_ = data.superStrategies || [];
  const offsets = data.offsets || [];
  const actions = data.actionItems || [];

  const totalDeductions = deductions.reduce((s, d) => s + (d.estimatedAmount || 0), 0);

  let html = '';

  // Tax summary
  html += `<div class="card"><div class="card-header">YOUR TAX POSITION</div>
    <div class="profile-grid">
      <div class="profile-stat"><div class="stat-value">${fmt(ti.estimatedAnnualIncome || 0)}</div><div class="stat-label">EST. ANNUAL INCOME</div></div>
      <div class="profile-stat"><div class="stat-value">${escHtml(ti.estimatedTaxBracket || '')}</div><div class="stat-label">TAX BRACKET</div></div>
      <div class="profile-stat"><div class="stat-value">${fmt(ti.estimatedTaxPayable || 0)}</div><div class="stat-label">EST. TAX PAYABLE</div></div>
      <div class="profile-stat"><div class="stat-value">${fmt(ti.estimatedMedicare || 0)}</div><div class="stat-label">MEDICARE LEVY</div></div>
    </div>
  </div>`;

  // Deductions
  if (deductions.length) {
    html += `<div class="card"><div class="card-header">POTENTIAL DEDUCTIONS</div>
      <p>Total potential deductions identified: <strong>${fmt(totalDeductions)}</strong></p>`;
    deductions.forEach(d => {
      html += `<div class="tax-deduction">
        <h4>${escHtml(d.category)} ${d.foundInStatements ? '<span class="found-badge">FOUND IN STATEMENTS</span>' : ''}</h4>
        <p>${escHtml(d.description)}</p>
        <p><strong>Estimated amount: ${fmt(d.estimatedAmount || 0)}</strong></p>
        <div class="tax-meta">
          <p>Evidence required: ${escHtml(d.evidenceRequired || '')}</p>
          <p>ATO Reference: ${escHtml(d.atoReference || '')}</p>
        </div>
      </div>`;
    });
    html += '</div>';
  }

  // Super strategies
  if (super_.length) {
    html += `<div class="card"><div class="card-header">SUPERANNUATION STRATEGIES</div>`;
    super_.forEach(s => {
      html += `<div class="rec-item">
        <div class="rec-priority">${escHtml(s.strategy)}</div>
        <div>${escHtml(s.description)}</div>
        <div><small>Potential tax saving: <strong>${fmt(s.potentialTaxSaving || 0)}</strong> | Eligibility: ${escHtml(s.eligibility || '')}</small></div>
      </div>`;
    });
    html += '</div>';
  }

  // Offsets
  if (offsets.length) {
    html += `<div class="card"><div class="card-header">TAX OFFSETS</div>`;
    offsets.forEach(o => {
      html += `<div class="rec-item">
        <div class="rec-priority">${escHtml(o.name)}</div>
        <div>${escHtml(o.description)}</div>
        <div><small>Estimated value: <strong>${fmt(o.estimatedValue || 0)}</strong></small></div>
      </div>`;
    });
    html += '</div>';
  }

  // Action items
  if (actions.length) {
    html += `<div class="card"><div class="card-header">PRE-30 JUNE ACTION CHECKLIST</div>
      <ul class="action-list">`;
    actions.forEach(a => { html += `<li>${escHtml(a)}</li>`; });
    html += '</ul></div>';
  }

  // Disclaimer
  html += `<div class="disclaimer"><strong>DISCLAIMER:</strong> ${escHtml(data.disclaimer || 'This information is general in nature and does not constitute financial or tax advice. Please consult a registered tax agent or financial adviser for personalised advice.')}</div>`;

  $('tax-content').innerHTML = html;
}

// ── Basiq open banking ───────────────────────────────────────────────────────

let basiqPollInterval = null;
let basiqPollCount = 0;
const BASIQ_POLL_INTERVAL_MS = 3000;
const BASIQ_POLL_MAX = 60; // 3 minutes

function setBasiqStatus(msg, isError = false) {
  const el = $('basiq-status');
  el.textContent = msg;
  el.className = 'visible' + (isError ? ' error' : '');
}

$('btn-connect-bank').addEventListener('click', async () => {
  const email = $('basiq-email').value.trim();
  if (!email) {
    setBasiqStatus('ERROR: Please enter your email address.', true);
    return;
  }

  const btn = $('btn-connect-bank');
  btn.disabled = true;
  setBasiqStatus('[ Contacting Basiq... ]');

  try {
    const res = await fetch('/api/basiq/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (data.error && data.error.includes('BASIQ_API_KEY')) {
        setBasiqStatus('[ BASIQ_API_KEY not configured — open banking unavailable ]', true);
      } else {
        throw new Error(data.error || 'Connect failed');
      }
      btn.disabled = false;
      return;
    }

    // Open the consent URL in a new tab
    window.open(data.authLink, '_blank');

    // Show waiting UI
    $('basiq-connect-form').style.display = 'none';
    $('basiq-waiting').style.display = 'block';
    setBasiqStatus('[ Auth link opened in new tab — complete bank authorisation then return here ]');

    // Start polling
    basiqPollCount = 0;
    basiqPollInterval = setInterval(() => startBasiqPoll(data.userId), BASIQ_POLL_INTERVAL_MS);
  } catch (err) {
    setBasiqStatus('ERROR: ' + err.message, true);
    btn.disabled = false;
  }
});

async function startBasiqPoll(userId) {
  basiqPollCount++;
  if (basiqPollCount > BASIQ_POLL_MAX) {
    clearInterval(basiqPollInterval);
    basiqPollInterval = null;
    $('basiq-waiting').style.display = 'none';
    $('basiq-connect-form').style.display = 'block';
    $('btn-connect-bank').disabled = false;
    setBasiqStatus('ERROR: Timed out waiting for bank connection. Please try again.', true);
    return;
  }

  $('basiq-waiting-msg').textContent = `[ Waiting for bank connection... (${basiqPollCount}/${BASIQ_POLL_MAX}) ]`;

  try {
    const res = await fetch(`/api/basiq/poll/${userId}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Poll failed');

    if (!data.ready) return; // keep polling

    // Connected! Cancel polling and proceed
    clearInterval(basiqPollInterval);
    basiqPollInterval = null;

    state.sessionId = data.sessionId;
    state.transactions = data.transactions || [];
    state.clarifications = data.clarificationNeeded || [];

    setBasiqStatus(`[ Connected! Fetched ${state.transactions.length} transactions ]`);
    $('basiq-waiting').style.display = 'none';

    renderConfirmSection();
    enableTab('tab-confirm');
    showSection('confirm-section');
  } catch (err) {
    // Don't stop polling on a single error — just log it
    console.warn('Basiq poll error:', err.message);
  }
}

$('btn-cancel-basiq').addEventListener('click', () => {
  if (basiqPollInterval) {
    clearInterval(basiqPollInterval);
    basiqPollInterval = null;
  }
  $('basiq-waiting').style.display = 'none';
  $('basiq-connect-form').style.display = 'block';
  $('btn-connect-bank').disabled = false;
  setBasiqStatus('');
});

// ── Utility ──────────────────────────────────────────────────────────────────

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
