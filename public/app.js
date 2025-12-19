const $ = (id) => document.getElementById(id);

const STORAGE_KEY = "scrape_quote_calculator_v1";
const cloneProviders = () => JSON.parse(JSON.stringify(window.DEFAULT_PROVIDERS || []));
const DEFAULT_INPUTS = {
  currency: "USD",
  hourlyRate: 35,
  setupHours: 20,
  monthlyHours: 6,
  rows: 10000,
  reqPerRow: 2,
  avgKb: 250,
  retryPct: 20,
  blockRisk: 2,
  complexity: 2,
  infraMonthly: 25,
  marginPct: 30,
};

const DEFAULT_FACTORS = {
  riskPerBlock: 0.1,
  complexityPerPoint: 0.08,
  wastePerBlock: 0.06,
  monthlyBlockLift: 0.05,
  highRiskThreshold: 4,
  highRiskPenaltyShare: 0.1,
};

const FACTOR_FIELDS = {
  riskPerBlock: {
    id: "factorRiskBlock",
    toInput: (value) => (Number(value || 0) * 100).toString(),
    fromInput: (value) => Math.max(0, Number(value)) / 100,
  },
  complexityPerPoint: {
    id: "factorComplexity",
    toInput: (value) => (Number(value || 0) * 100).toString(),
    fromInput: (value) => Math.max(0, Number(value)) / 100,
  },
  wastePerBlock: {
    id: "factorWasteBlock",
    toInput: (value) => (Number(value || 0) * 100).toString(),
    fromInput: (value) => Math.max(0, Number(value)) / 100,
  },
  monthlyBlockLift: {
    id: "factorMonthlyBlock",
    toInput: (value) => (Number(value || 0) * 100).toString(),
    fromInput: (value) => Math.max(0, Number(value)) / 100,
  },
  highRiskThreshold: {
    id: "factorHighRiskThreshold",
    toInput: (value) => Number(value || 0).toString(),
    fromInput: (value) => clamp(Number(value), 0, 5),
  },
  highRiskPenaltyShare: {
    id: "factorHighRiskPenalty",
    toInput: (value) => (Number(value || 0) * 100).toString(),
    fromInput: (value) => Math.max(0, Number(value)) / 100,
  },
};

let state = {
  providers: cloneProviders(),
  inputs: { ...DEFAULT_INPUTS },
  factors: { ...DEFAULT_FACTORS },
  latestSnapshot: null,
};

const providerModal = {
  overlay: $("providerModal"),
  form: $("providerForm"),
  name: $("providerNameInput"),
  model: $("providerModelInput"),
  perGB: $("providerPerGBInput"),
  per1k: $("providerPer1kInput"),
  notes: $("providerNotesInput"),
  closeBtn: $("providerModalClose"),
  cancelBtn: $("providerModalCancel"),
};

const calcModal = {
  overlay: $("calcModal"),
  closeBtn: $("calcModalClose"),
};

const providerManagerModal = {
  overlay: $("providerManagerModal"),
  closeBtn: $("providerManagerClose"),
  cancelBtn: $("providerManagerCancel"),
};

function anyModalOpen() {
  return [providerModal.overlay, calcModal.overlay, providerManagerModal.overlay].some((overlay) =>
    overlay ? !overlay.classList.contains("hidden") : false
  );
}

function createProviderId(name) {
  return (
    name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) +
    "-" +
    Math.random().toString(16).slice(2, 6)
  );
}

function formatMoney(amount, currency) {
  const n = Number(amount || 0);
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString();
}

function safeNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function riskMultiplier(blockRisk, complexity, factors = state.factors) {
  const br = clamp(Number(blockRisk), 0, 5);
  const cx = clamp(Number(complexity), 0, 5);
  const riskWeight = safeNumber(factors?.riskPerBlock, DEFAULT_FACTORS.riskPerBlock);
  const complexityWeight = safeNumber(
    factors?.complexityPerPoint,
    DEFAULT_FACTORS.complexityPerPoint
  );
  return 1 + br * riskWeight + cx * complexityWeight;
}

function wasteMultiplier(retryPct, blockRisk, factors = state.factors) {
  const r = clamp(Number(retryPct), 0, 300) / 100;
  const br = clamp(Number(blockRisk), 0, 5);
  const blockLift = safeNumber(factors?.wastePerBlock, DEFAULT_FACTORS.wastePerBlock);
  return 1 + r + br * blockLift;
}

function estimateTotals(inputs, factors = state.factors) {
  const rows = Math.max(1, Number(inputs.rows));
  const reqPerRow = Math.max(1, Number(inputs.reqPerRow));
  const avgKb = Math.max(1, Number(inputs.avgKb));

  const baseRequests = rows * reqPerRow;
  const waste = wasteMultiplier(inputs.retryPct, inputs.blockRisk, factors);
  const requests = Math.ceil(baseRequests * waste);

  const totalKB = requests * avgKb;
  const gb = totalKB / (1024 * 1024);

  return { requests, gb };
}

function calcProxyCost(provider, totals) {
  const model = provider.pricingModel;
  const gb = totals.gb;
  const req = totals.requests;

  const perGB = Number(provider.costPerGB || 0);
  const per1k = Number(provider.costPer1kRequests || 0);

  if (model === "perGB") return gb * perGB;
  if (model === "per1kRequests") return (req / 1000) * per1k;

  const costA = gb * perGB;
  const costB = (req / 1000) * per1k;
  return Math.max(costA, costB);
}

function recommendProvider(providers, totals, inputs, factors = state.factors) {
  const threshold = safeNumber(
    factors?.highRiskThreshold,
    DEFAULT_FACTORS.highRiskThreshold
  );
  const penaltyShare = safeNumber(
    factors?.highRiskPenaltyShare,
    DEFAULT_FACTORS.highRiskPenaltyShare
  );
  const highRisk = Number(inputs.blockRisk) >= threshold;
  const enabled = providers.filter((p) => p.enabled);
  const scored = enabled
    .map((p) => {
      const proxyCost = calcProxyCost(p, totals);
      const qualityPenalty = highRisk ? proxyCost * penaltyShare : 0;
      return { p, proxyCost, score: proxyCost + qualityPenalty };
    })
    .sort((a, b) => a.score - b.score);

  return scored[0]?.p?.id || null;
}

function resetProviderForm() {
  if (!providerModal.form) return;
  providerModal.form.reset();
  if (providerModal.name) providerModal.name.classList.remove("inputError");
}

function openProviderModal() {
  if (!providerModal.overlay) return;
  resetProviderForm();
  providerModal.overlay.classList.remove("hidden");
  providerModal.overlay.setAttribute("aria-hidden", "false");
  document.body.classList.add("modalOpen");
  setTimeout(() => providerModal.name?.focus(), 50);
}

function closeProviderModal() {
  if (!providerModal.overlay) return;
  providerModal.overlay.classList.add("hidden");
  providerModal.overlay.setAttribute("aria-hidden", "true");
  if (!anyModalOpen()) {
    document.body.classList.remove("modalOpen");
  }
  resetProviderForm();
}

function isModalOpen(overlay) {
  return !!(overlay && !overlay.classList.contains("hidden"));
}

function openCalcModal() {
  if (!calcModal.overlay) return;
  calcModal.overlay.classList.remove("hidden");
  calcModal.overlay.setAttribute("aria-hidden", "false");
  document.body.classList.add("modalOpen");
}

function closeCalcModal() {
  if (!calcModal.overlay) return;
  calcModal.overlay.classList.add("hidden");
  calcModal.overlay.setAttribute("aria-hidden", "true");
  if (!anyModalOpen()) {
    document.body.classList.remove("modalOpen");
  }
}

function openProviderManager() {
  if (!providerManagerModal.overlay) return;
  providerManagerModal.overlay.classList.remove("hidden");
  providerManagerModal.overlay.setAttribute("aria-hidden", "false");
  document.body.classList.add("modalOpen");
}

function closeProviderManager() {
  if (!providerManagerModal.overlay) return;
  providerManagerModal.overlay.classList.add("hidden");
  providerManagerModal.overlay.setAttribute("aria-hidden", "true");
  if (!anyModalOpen()) {
    document.body.classList.remove("modalOpen");
  }
}

function handleProviderFormSubmit(event) {
  event.preventDefault();
  if (!providerModal.name) return;
  const name = providerModal.name.value.trim();
  if (!name) {
    providerModal.name.classList.add("inputError");
    providerModal.name.focus();
    return;
  }

  const provider = {
    id: createProviderId(name),
    name,
    pricingModel: providerModal.model?.value || "perGB",
    costPerGB: Number(providerModal.perGB?.value) || 0,
    costPer1kRequests: Number(providerModal.per1k?.value) || 0,
    notes: (providerModal.notes?.value || "").trim() || "Custom provider",
    enabled: true,
  };

  state.providers.push(provider);
  renderProviders();
  recalc();
  closeProviderModal();
}

function initProviderModal() {
  providerModal.form?.addEventListener("submit", handleProviderFormSubmit);
  providerModal.closeBtn?.addEventListener("click", closeProviderModal);
  providerModal.cancelBtn?.addEventListener("click", closeProviderModal);
  providerModal.overlay?.addEventListener("click", (event) => {
    if (event.target === providerModal.overlay) closeProviderModal();
  });
  providerModal.name?.addEventListener("input", () => {
    providerModal.name.classList.remove("inputError");
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (isModalOpen(providerModal.overlay)) {
      closeProviderModal();
    } else if (isModalOpen(providerManagerModal.overlay)) {
      closeProviderManager();
    } else if (isModalOpen(calcModal.overlay)) {
      closeCalcModal();
    }
  });
}

function initCalcModal() {
  calcModal.closeBtn?.addEventListener("click", closeCalcModal);
  calcModal.overlay?.addEventListener("click", (event) => {
    if (event.target === calcModal.overlay) closeCalcModal();
  });
}

function initProviderManagerModal() {
  providerManagerModal.closeBtn?.addEventListener("click", closeProviderManager);
  providerManagerModal.cancelBtn?.addEventListener("click", closeProviderManager);
  providerManagerModal.overlay?.addEventListener("click", (event) => {
    if (event.target === providerManagerModal.overlay) closeProviderManager();
  });
}

function loadPreset() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  try {
    const saved = JSON.parse(raw);
    if (saved?.providers) state.providers = saved.providers;
    if (saved?.inputs) state.inputs = saved.inputs;
    if (saved?.factors) state.factors = { ...state.factors, ...saved.factors };
  } catch {
    // ignore corrupted presets
  }
}

function savePreset() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ providers: state.providers, inputs: state.inputs, factors: state.factors })
  );
}

function syncInputsToUI() {
  Object.entries(state.inputs).forEach(([key, value]) => {
    const el = $(key);
    if (el) el.value = value;
  });
}

function syncFactorsToUI() {
  Object.entries(FACTOR_FIELDS).forEach(([key, meta]) => {
    const el = $(meta.id);
    if (!el) return;
    const rawValue = state.factors[key];
    const displayValue = meta.toInput ? meta.toInput(rawValue) : rawValue;
    if (displayValue !== undefined && el.value !== String(displayValue)) {
      el.value = displayValue;
    }
  });
}

function attachInputListeners() {
  Object.keys(DEFAULT_INPUTS).forEach((key) => {
    const el = $(key);
    if (!el || el.dataset.bound === "true") return;
    const handler = () => {
      state.inputs[key] = el.type === "number" ? Number(el.value) : el.value;
      recalc();
    };
    el.addEventListener("input", handler);
    el.addEventListener("change", handler);
    el.dataset.bound = "true";
  });
}

function attachFactorListeners() {
  Object.entries(FACTOR_FIELDS).forEach(([key, meta]) => {
    const el = $(meta.id);
    if (!el || el.dataset.bound === "true") return;
    const handler = () => {
      const parsed = meta.fromInput ? meta.fromInput(el.value) : safeNumber(el.value);
      if (!Number.isFinite(parsed)) return;
      state.factors[key] = parsed;
      recalc();
    };
    el.addEventListener("input", handler);
    el.addEventListener("change", handler);
    el.dataset.bound = "true";
  });
}

function renderProviders() {
  const wrap = $("providers");
  if (!wrap) return;

  if (!state.providers.length) {
    wrap.innerHTML = `<div class="emptyState">No providers yet. Click “+ Add provider” to compare pricing.</div>`;
    return;
  }

  wrap.innerHTML = state.providers
    .map((p, idx) => `
      <article class="providerCard">
        <div class="providerHeader">
          <div>
            <p class="providerName">${p.name}</p>
            <p class="providerNote">${p.notes || ""}</p>
          </div>
          <div class="providerControls">
            <label class="badge ${p.enabled ? "ok" : ""}">
              <input type="checkbox" ${p.enabled ? "checked" : ""} data-act="toggle" data-idx="${idx}" />
              Enabled
            </label>
            <button class="btn ghost" data-act="remove" data-idx="${idx}">Remove</button>
          </div>
        </div>
        <div class="providerFields">
          <label class="field">
            <span>Pricing model</span>
            <select data-act="model" data-idx="${idx}">
              <option value="perGB" ${p.pricingModel === "perGB" ? "selected" : ""}>per GB</option>
              <option value="per1kRequests" ${p.pricingModel === "per1kRequests" ? "selected" : ""}>per 1k requests</option>
              <option value="hybrid" ${p.pricingModel === "hybrid" ? "selected" : ""}>hybrid (max)</option>
            </select>
          </label>
          <label class="field">
            <span>Cost / GB</span>
            <input type="number" min="0" step="0.01" value="${Number(p.costPerGB || 0)}" data-act="perGB" data-idx="${idx}" />
          </label>
          <label class="field">
            <span>Cost / 1k req</span>
            <input type="number" min="0" step="0.01" value="${Number(p.costPer1kRequests || 0)}" data-act="per1k" data-idx="${idx}" />
          </label>
        </div>
      </article>
    `)
    .join("");

  renderProviderChips();
}

function renderProviderChips() {
  const wrap = $("providerChips");
  if (!wrap) return;

  if (!state.providers.length) {
    wrap.innerHTML = '<span class="chip off">No providers configured</span>';
    return;
  }

  wrap.innerHTML = state.providers
    .map((p) => {
      const status = p.enabled ? "Enabled" : "Disabled";
      const statusClass = p.enabled ? "" : " off";
      return `<span class="chip${statusClass}">${escapeHtml(p.name)}<small>${status}</small></span>`;
    })
    .join("");
}

function handleProviderClick(e) {
  const act = e.target?.dataset?.act;
  if (act !== "remove") return;
  const idx = Number(e.target.dataset.idx);
  if (Number.isNaN(idx)) return;
  state.providers.splice(idx, 1);
  renderProviders();
  recalc();
}

function handleProviderChange(e) {
  const act = e.target?.dataset?.act;
  if (!act) return;
  const idx = Number(e.target.dataset.idx);
  const provider = state.providers[idx];
  if (!provider) return;

  if (act === "toggle") {
    provider.enabled = e.target.checked;
    renderProviders();
  } else if (act === "model") {
    provider.pricingModel = e.target.value;
  } else if (act === "perGB") {
    provider.costPerGB = Number(e.target.value);
  } else if (act === "per1k") {
    provider.costPer1kRequests = Number(e.target.value);
  }

  recalc();
}

function initProviderEvents() {
  const wrap = $("providers");
  if (!wrap) return;
  wrap.addEventListener("click", handleProviderClick);
  wrap.addEventListener("input", handleProviderChange);
  wrap.addEventListener("change", handleProviderChange);
}

function recalc() {
  const inputs = state.inputs;
  const totals = estimateTotals(inputs, state.factors);
  const currency = inputs.currency;
  const hourlyRate = Number(inputs.hourlyRate || 0);

  const engMult = riskMultiplier(inputs.blockRisk, inputs.complexity, state.factors);
  const setupHoursAdj = Number(inputs.setupHours || 0) * engMult;
  const monthlyBlockLift = safeNumber(
    state.factors?.monthlyBlockLift,
    DEFAULT_FACTORS.monthlyBlockLift
  );
  const monthlyHoursAdj =
    Number(inputs.monthlyHours || 0) * (1 + Number(inputs.blockRisk || 0) * monthlyBlockLift);

  const setupEngCost = setupHoursAdj * hourlyRate;
  const monthlyEngCost = monthlyHoursAdj * hourlyRate;
  const infraMonthly = Number(inputs.infraMonthly || 0);

  const rowsEl = $("providerRows");
  rowsEl.innerHTML = "";

  const recommendedId = recommendProvider(state.providers, totals, inputs, state.factors);
  const enabledProviders = state.providers.filter((p) => p.enabled);
  const providerEstimates = [];

  let minCost = Infinity;
  if (!enabledProviders.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.textContent = "No active providers selected.";
    td.style.color = "var(--muted)";
    tr.appendChild(td);
    rowsEl.appendChild(tr);
    minCost = 0;
  } else {
    enabledProviders.forEach((p) => {
      const proxyCost = calcProxyCost(p, totals);
      minCost = Math.min(minCost, proxyCost);
      providerEstimates.push({
        id: p.id,
        name: p.name,
        model: p.pricingModel,
        proxyCost,
        recommended: p.id === recommendedId,
      });

      const tr = document.createElement("tr");
      const recBadge = p.id === recommendedId ? '<span class="badge ok">Yes</span>' : '<span class="badge">—</span>';
      tr.innerHTML = `
        <td>${p.name}</td>
        <td>${p.pricingModel}</td>
        <td>${formatMoney(proxyCost, currency)}</td>
        <td>${recBadge}</td>
      `;
      rowsEl.appendChild(tr);
    });
  }

  if (!isFinite(minCost)) minCost = 0;

  const margin = clamp(Number(inputs.marginPct || 0), 0, 300) / 100;
  const setupTotal = setupEngCost * (1 + margin);
  const monthlyTotal = (monthlyEngCost + infraMonthly + minCost) * (1 + margin);

  $("kpiRequests").textContent = totals.requests.toLocaleString();
  $("kpiTraffic").textContent = `${totals.gb.toFixed(3)} GB`;
  $("kpiSetup").textContent = formatMoney(setupEngCost, currency);
  $("totalSetup").textContent = formatMoney(setupTotal, currency);
  $("totalMonthly").textContent = formatMoney(monthlyTotal, currency);

  state.latestSnapshot = {
    generatedAt: new Date().toISOString(),
    currency,
    totals,
    setupHoursAdj,
    monthlyHoursAdj,
    setupEngCost,
    monthlyEngCost,
    infraMonthly,
    marginPct: inputs.marginPct,
    setupTotal,
    monthlyTotal,
    providerEstimates,
    recommendedId,
    inputs: { ...inputs },
    factors: { ...state.factors },
  };
}

function buildQuoteText(snap) {
  const lines = [
    "ScrapeIT Quote Summary",
    `Generated: ${new Date(snap.generatedAt).toLocaleString()}`,
    "",
    "Inputs:",
    `  Currency: ${snap.currency}`,
    `  Hourly rate: ${snap.inputs.hourlyRate}`,
    `  Setup hours (base): ${snap.inputs.setupHours}`,
    `  Monthly hours (base): ${snap.inputs.monthlyHours}`,
    `  Expected rows: ${formatNumber(snap.inputs.rows)} (req/row: ${snap.inputs.reqPerRow})`,
    `  Avg KB: ${snap.inputs.avgKb}`,
    `  Retry factor: ${snap.inputs.retryPct}%`,
    `  Block risk: ${snap.inputs.blockRisk}`,
    `  Complexity: ${snap.inputs.complexity}`,
    `  Infra monthly: ${formatMoney(snap.infraMonthly, snap.currency)}`,
    `  Margin: ${snap.marginPct}%`,
    "",
    "Proxy estimates:",
  ];

  if (!snap.providerEstimates.length) {
    lines.push("  (no active providers)");
  } else {
    snap.providerEstimates.forEach((p) => {
      const rec = p.recommended ? " ✅ recommended" : "";
      lines.push(`  • ${p.name}: ${formatMoney(p.proxyCost, snap.currency)} (${p.model})${rec}`);
    });
  }

  lines.push(
    "",
    "Totals:",
    `  Setup (with margin): ${formatMoney(snap.setupTotal, snap.currency)}`,
    `  Monthly (with margin): ${formatMoney(snap.monthlyTotal, snap.currency)}`,
    `  Estimated requests: ${formatNumber(snap.totals.requests)}`,
    `  Estimated traffic: ${snap.totals.gb.toFixed(3)} GB`
  );

  return lines.join("\n");
}

function downloadQuoteText(text, fileStem) {
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const fallbackName = `scrapeit-quote-${Date.now()}`;
  a.download = `${fileStem || fallbackName}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderPrintableQuote(snap, docTitle = "ScrapeIT Quote Summary") {
  const friendlyDate = new Date(snap.generatedAt).toLocaleString();
  const cheapestProxy = snap.providerEstimates.length
    ? snap.providerEstimates.reduce((min, p) => Math.min(min, p.proxyCost), Infinity)
    : 0;
  const recommended = snap.providerEstimates.find((p) => p.recommended) || null;
  const otherProviders = snap.providerEstimates.filter((p) => !p.recommended);

  const styles = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: 'Space Grotesk', 'Segoe UI', sans-serif; background: #f5f7fb; color: #101525; }
    .wrapper { max-width: 900px; margin: 0 auto; padding: 40px 32px 60px; }
    .docHeader { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; }
    .docHeader h1 { margin: 6px 0 4px; font-size: 2rem; }
    .eyebrow { text-transform: uppercase; letter-spacing: 0.3em; font-size: 0.75rem; color: #6b7285; margin: 0; }
    .logo { width: 160px; height: auto; display: block; }
    .muted { color: #6b7285; margin: 0; }
    .stamp { border: 1px solid #e1e5ee; border-radius: 14px; padding: 12px 16px; background: #fff; text-align: right; }
    .stamp span { display: block; font-size: 0.8rem; color: #6b7285; }
    .stamp strong { display: block; font-size: 0.95rem; margin-top: 4px; }
    .tagRow { display: flex; flex-wrap: wrap; gap: 8px; margin: 24px 0; }
    .tag { border: 1px solid #e1e5ee; border-radius: 999px; padding: 6px 14px; font-size: 0.85rem; background: #fff; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 18px; }
    .card { background: #fff; border: 1px solid #e1e5ee; border-radius: 18px; padding: 20px; }
    .card h2 { margin: 0 0 12px; font-size: 1.05rem; }
    .list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
    .list li { display: flex; justify-content: space-between; font-size: 0.95rem; }
    .list span { color: #6b7285; }
    .list strong { font-weight: 600; }
    .recommendation { margin: 32px 0 12px; padding: 20px; border: 1px solid #e1e5ee; border-radius: 18px; background: #fff; }
    .recommendation h2 { margin-top: 0; }
    .recommendation p { margin: 6px 0; }
    .otherProviders { margin-top: 12px; font-size: 0.9rem; color: #6b7285; }
    .footerNote { margin-top: 24px; color: #6b7285; font-size: 0.85rem; }
    @media print { body { background: #fff; } .wrapper { padding: 24px; } }
  `;

  return `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <title>${escapeHtml(docTitle)}</title>
      <style>${styles}</style>
    </head>
    <body>
      <div class="wrapper">
        <header class="docHeader">
          <div>
            <img class="logo" src="https://scrape-it.com/wp-content/uploads/2024/11/Logo_no-pay-off-padding-top-and-bottom.png" alt="ScrapeIT" />
            <h1>Quote Summary</h1>
            <p class="muted">Auto-generated from the ScrapeIT quote calculator.</p>
          </div>
          <div class="stamp">
            <span>Generated</span>
            <strong>${escapeHtml(friendlyDate)}</strong>
          </div>
        </header>

        <div class="tagRow">
          <span class="tag">Currency: ${escapeHtml(snap.currency)}</span>
          <span class="tag">Margin: ${snap.marginPct}%</span>
          <span class="tag">Block risk: ${snap.inputs.blockRisk}</span>
          <span class="tag">Complexity: ${snap.inputs.complexity}</span>
          <span class="tag">Retry: ${snap.inputs.retryPct}%</span>
        </div>

        <section class="grid">
          <article class="card">
            <h2>Scale & load</h2>
            <ul class="list">
              <li><span>Estimated requests</span><strong>${formatNumber(snap.totals.requests)}</strong></li>
              <li><span>Estimated traffic</span><strong>${snap.totals.gb.toFixed(3)} GB</strong></li>
              <li><span>Rows</span><strong>${formatNumber(snap.inputs.rows)}</strong></li>
              <li><span>Requests / row</span><strong>${snap.inputs.reqPerRow}</strong></li>
            </ul>
          </article>
          <article class="card">
            <h2>Engineering</h2>
            <ul class="list">
              <li><span>Hourly rate</span><strong>${formatMoney(snap.inputs.hourlyRate, snap.currency)}</strong></li>
              <li><span>Setup hours (adjusted)</span><strong>${snap.setupHoursAdj.toFixed(1)} h</strong></li>
              <li><span>Monthly hours (adjusted)</span><strong>${snap.monthlyHoursAdj.toFixed(1)} h</strong></li>
              <li><span>Infra monthly</span><strong>${formatMoney(snap.infraMonthly, snap.currency)}</strong></li>
            </ul>
          </article>
          <article class="card">
            <h2>Totals w/ margin</h2>
            <ul class="list">
              <li><span>Setup</span><strong>${formatMoney(snap.setupTotal, snap.currency)}</strong></li>
              <li><span>Monthly</span><strong>${formatMoney(snap.monthlyTotal, snap.currency)}</strong></li>
              <li><span>Margin</span><strong>${snap.marginPct}%</strong></li>
              <li><span>Infra + proxy baseline</span><strong>${formatMoney(snap.infraMonthly + cheapestProxy, snap.currency)}</strong></li>
            </ul>
          </article>
        </section>

        <section class="recommendation">
          <h2>Proxy recommendation</h2>
          ${recommended
            ? `
              <p><strong>${escapeHtml(recommended.name)}</strong> (${escapeHtml(recommended.model)})</p>
              <p>Estimated monthly cost: ${formatMoney(recommended.proxyCost, snap.currency)}</p>
            `
            : '<p>No providers enabled.</p>'}
          ${otherProviders.length
            ? `<p class="otherProviders">Other options considered: ${otherProviders
                .map((p) => `${escapeHtml(p.name)} (${formatMoney(p.proxyCost, snap.currency)})`)
                .join(", ")}</p>`
            : ""}
        </section>

        <p class="footerNote">
          Generated for ScrapeIT planning purposes. Validate ToS compliance and target permissions before launching.
        </p>
      </div>
      <script>window.onload = function(){ window.focus(); setTimeout(function(){ window.print(); }, 200); }<\/script>
    </body>
  </html>`;
}

function exportQuote() {
  if (!state.latestSnapshot) {
    alert("Calculate a quote first.");
    return;
  }

  const snap = state.latestSnapshot;
  const timestamp = new Date().toISOString();
  const safeStamp = timestamp.replace(/[\/:.]/g, "-").replace("T", "-").replace("Z", "");
  const docTitle = `ScrapeIT-Quote-${safeStamp}`;
  const markup = renderPrintableQuote(snap, docTitle);
  
  const blob = new Blob([markup], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const printable = window.open(url, "_blank");

  if (!printable) {
    downloadQuoteText(buildQuoteText(snap), docTitle);
    alert("Popup blocked. Downloaded plain text version instead.");
    return;
  }
}

function bindButtons() {
  $("btnAddProvider").addEventListener("click", openProviderModal);
  $("btnManageProviders")?.addEventListener("click", openProviderManager);
  $("btnSave").addEventListener("click", () => {
    savePreset();
    alert("Saved locally ✅");
  });
  $("btnReset").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY);
    state.providers = cloneProviders();
    state.inputs = { ...DEFAULT_INPUTS };
    state.factors = { ...DEFAULT_FACTORS };
    state.latestSnapshot = null;
    syncInputsToUI();
    syncFactorsToUI();
    renderProviders();
    recalc();
  });
  $("btnExport").addEventListener("click", exportQuote);
  $("btnCalcDetails")?.addEventListener("click", openCalcModal);
}

loadPreset();
syncInputsToUI();
syncFactorsToUI();
attachInputListeners();
attachFactorListeners();
initProviderModal();
initCalcModal();
initProviderManagerModal();
initProviderEvents();
renderProviders();
bindButtons();
recalc();
