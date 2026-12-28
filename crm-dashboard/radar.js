/**
 * 📡 NATOH RADAR — CONTROLADOR FRONTEND DEL MÓDULO COMERCIAL INDEPENDIENTE
 *
 * Reutiliza `fetchAPI` y la autenticación de sesión existente del CRM (`app.js`),
 * manteniendo la gestión comercial, mensajes y seguimiento de NatoH Radar 100%
 * aislados de las campañas y mensajes de NatoH Systems.
 */

(function () {
  const radarState = {
    activeSubTab: 'explorer',
    page: 1,
    limit: 50,
    leads: [],
    metrics: null,
    library: null,
    activeLead: null,
    activePreview: null,
    debounceTimer: null,
    baPage: 1,
    baLeads: [],
    baSummary: null,
    baDebounceTimer: null
  };

  const STATUS_META = {
    pendiente: { label: 'Pendiente', color: '#8696a0', bg: 'rgba(134,150,160,0.16)' },
    revisado: { label: 'Revisado', color: '#53bdeb', bg: 'rgba(83,189,235,0.16)' },
    interesado: { label: 'Interesado', color: '#c084fc', bg: 'rgba(192,132,252,0.18)' },
    demo_agendada: { label: 'Demo agendada', color: '#fbbf24', bg: 'rgba(251,191,36,0.18)' },
    muestra_entregada: { label: 'Muestra entregada', color: '#38bdf8', bg: 'rgba(56,189,248,0.18)' },
    cliente: { label: 'Cliente', color: '#00a884', bg: 'rgba(0,168,132,0.2)' },
    no_interesado: { label: 'No interesado', color: '#f87171', bg: 'rgba(248,113,113,0.18)' }
  };

  const CLASS_META = {
    RADAR: { label: 'RADAR', color: '#d8b4fe', bg: 'rgba(155,48,255,0.22)', border: 'rgba(155,48,255,0.55)' },
    BOTH: { label: 'BOTH', color: '#fde68a', bg: 'rgba(245,158,11,0.2)', border: 'rgba(245,158,11,0.55)' },
    SYSTEMS: { label: 'SYSTEMS', color: '#6ee7b7', bg: 'rgba(0,168,132,0.18)', border: 'rgba(0,168,132,0.5)' },
    UNKNOWN: { label: 'UNKNOWN', color: '#cbd5e1', bg: 'rgba(148,163,184,0.18)', border: 'rgba(148,163,184,0.45)' },
    UNCLASSIFIED: { label: 'SIN CLASIFICAR', color: '#94a3b8', bg: 'rgba(100,116,139,0.16)', border: 'rgba(100,116,139,0.4)' }
  };

  const ROLE_LABELS = {
    B2B_SUPPLIER: 'Proveedor B2B',
    END_BUYER: 'Comprador final (no Radar)',
    DUAL: 'Proveedor B2B + Brecha digital',
    UNKNOWN: 'Requiere revisión'
  };

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function radarFetch(path, options = {}) {
    if (typeof window.fetchAPI === 'function') {
      const resp = await window.fetchAPI(`/radar${path}`, options);
      return await resp.json();
    }
    const base = window.location.port === '8484' ? '' : `http://${window.location.hostname}:8484`;
    const resp = await fetch(`${base}/api/radar${path}`, {
      credentials: 'include',
      ...options
    });
    return await resp.json();
  }

  function showRadarToast(msg) {
    const el = document.getElementById('radarBatchStatusMsg');
    if (el) el.textContent = msg;
  }

  async function loadRadarMetrics() {
    try {
      const data = await radarFetch('/metrics');
      if (!data?.success || !data.metrics) return;
      radarState.metrics = data.metrics;
      renderRadarMetrics(data.metrics);
    } catch (err) {
      console.error('Error cargando métricas NatoH Radar:', err);
    }
  }

  function renderRadarMetrics(m) {
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };
    const bc = m.byClassification || {};
    const bs = m.byCommercialStatus || {};

    set('radarKpiCandidates', m.radarCandidatesTotal || 0);
    set('radarKpiCandidatesSub', `${bc.RADAR || 0} RADAR · ${bc.BOTH || 0} BOTH`);
    set('radarKpiPending', (bs.pendiente || 0) + (bs.revisado || 0));
    set('radarKpiPendingSub', `${bs.pendiente || 0} pend. · ${bs.revisado || 0} rev.`);
    set('radarKpiInterested', bs.interesado || 0);
    set('radarKpiDemos', bs.demo_agendada || 0);
    set('radarKpiSamples', bs.muestra_entregada || 0);
    set('radarKpiClients', bs.cliente || 0);
    set('radarKpiNoIntSub', `${bs.no_interesado || 0} no interesados`);
    set('radarKpiUnknown', bc.UNKNOWN || 0);
    set('radarKpiSystemsSub', `${bc.SYSTEMS || 0} SYSTEMS · ${bc.UNCLASSIFIED || 0} sin clasif.`);

    const grid = document.getElementById('radarNicheMetricsGrid');
    if (!grid) return;

    const niches = Array.isArray(m.byNiche) ? m.byNiche : [];
    grid.innerHTML = niches.map(n => `
      <div style="background:#182229; border:1px solid #2a3942; border-radius:10px; padding:11px 13px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:6px;">
          <strong style="font-size:12px; color:#e9edef;">${esc(n.nicheLabel)}</strong>
          <span style="font-size:11px; font-weight:700; color:#c084fc;">${n.total} emp.</span>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; font-size:11px; color:#aebac1;">
          <span>🟣 Int: <strong>${n.interesado}</strong></span>
          <span>📅 Demos: <strong>${n.demo_agendada}</strong></span>
          <span>📄 Muestras: <strong>${n.muestra_entregada}</strong></span>
          <span style="color:#00a884;">✅ Clientes: <strong>${n.cliente}</strong></span>
        </div>
        <div style="font-size:10.5px; color:#8696a0; margin-top:6px;">
          Interés/Avance: <strong style="color:#d8b4fe;">${n.interestRatePct}%</strong> · Conv. Cliente: <strong style="color:#00a884;">${n.clientConversionPct}%</strong> · Conf. prom: ${n.avgConfidence}%
        </div>
      </div>
    `).join('');
  }

  async function loadRadarLeads(page = 1) {
    radarState.page = page;
    const tbody = document.getElementById('radarLeadsTableBody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="6" style="padding:26px; text-align:center; color:#8696a0;">Cargando empresas para revisión...</td></tr>';
    }

    const params = new URLSearchParams({
      page: String(page),
      limit: String(radarState.limit),
      classification: document.getElementById('radarFilterClass')?.value || 'radar_candidates',
      niche: document.getElementById('radarFilterNiche')?.value || 'all',
      confidenceBand: document.getElementById('radarFilterConfidence')?.value || '',
      commercialStatus: document.getElementById('radarFilterStatus')?.value || 'all',
      location: (document.getElementById('radarFilterLocation')?.value || '').trim(),
      search: (document.getElementById('radarFilterSearch')?.value || '').trim()
    });

    try {
      const data = await radarFetch(`/leads?${params.toString()}`);
      if (!data?.success) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="padding:22px; text-align:center; color:#f87171;">Error: ${esc(data?.error || 'No se pudo cargar')}</td></tr>`;
        return;
      }
      radarState.leads = data.leads || [];
      renderRadarTable(radarState.leads, data.pagination);
    } catch (err) {
      console.error('Error cargando leads Radar:', err);
      if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="padding:22px; text-align:center; color:#f87171;">Error de conexión con /api/radar/leads</td></tr>`;
    }
  }

  function renderRadarTable(leads, pagination) {
    const tbody = document.getElementById('radarLeadsTableBody');
    const counter = document.getElementById('radarResultsCounter');
    const pagEl = document.getElementById('radarPagination');
    if (!tbody) return;

    if (counter) {
      counter.textContent = `${pagination?.total || 0} empresas (página ${pagination?.page || 1} de ${pagination?.totalPages || 1})`;
    }

    if (pagEl && pagination) {
      const p = pagination.page || 1;
      const tp = pagination.totalPages || 1;
      pagEl.innerHTML = `
        <button ${p <= 1 ? 'disabled' : ''} onclick="loadRadarLeads(${p - 1})" style="background:#202c33; border:1px solid #2f3b43; color:#e9edef; padding:4px 10px; border-radius:6px; font-size:11px; cursor:pointer;">‹ Anterior</button>
        <button ${p >= tp ? 'disabled' : ''} onclick="loadRadarLeads(${p + 1})" style="background:#202c33; border:1px solid #2f3b43; color:#e9edef; padding:4px 10px; border-radius:6px; font-size:11px; cursor:pointer;">Siguiente ›</button>
      `;
    }

    if (!leads || leads.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="padding:32px; text-align:center; color:#8696a0;">
            No hay empresas con estos filtros.<br>
            <span style="font-size:11.5px;">Si todavía no clasificaste la base existente, usá el botón <strong>"Clasificar Base (Reglas + IA)"</strong> arriba.</span>
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = leads.map(lead => {
      const r = lead.radar || {};
      const cls = r.classification || 'UNCLASSIFIED';
      const cMeta = CLASS_META[cls] || CLASS_META.UNCLASSIFIED;
      const st = r.commercialStatus || 'pendiente';
      const sMeta = STATUS_META[st] || STATUS_META.pendiente;
      const products = Array.isArray(r.productsSold) && r.productsSold.length > 0
        ? r.productsSold.slice(0, 3).map(p => `<span style="display:inline-block; background:#202c33; border:1px solid #2f3b43; color:#d1d7db; padding:1px 6px; border-radius:5px; font-size:10.5px; margin:2px 3px 0 0;">${esc(p)}</span>`).join('')
        : '<span style="color:#667781; font-size:11px;">Sin productos confirmados</span>';

      const locText = [lead.location, lead.province].filter(Boolean).join(', ') || lead.address || 'Ubicación no informada';
      const excludedBadge = lead.radarEligibility?.excluded
        ? '<span style="display:inline-block; margin-left:6px; background:rgba(239,68,68,0.2); color:#fca5a5; border:1px solid rgba(239,68,68,0.45); padding:1px 6px; border-radius:6px; font-size:10px; font-weight:700;">🚫 EXCLUIDO</span>'
        : '';
      const bothPrefBadge = cls === 'BOTH'
        ? `<div style="margin-top:4px; font-size:10.5px; color:${r.preferredProduct ? '#34d399' : '#fbbf24'};">${r.preferredProduct ? `Prioridad elegida: <strong>${esc(r.preferredProduct)}</strong>` : '⚠️ Elegir producto primero'}</div>`
        : '';

      const statusOptions = Object.entries(STATUS_META).map(([k, v]) =>
        `<option value="${k}" ${st === k ? 'selected' : ''}>${v.label}</option>`
      ).join('');

      return `
        <tr style="border-bottom:1px solid #1c2830;">
          <td style="padding:12px 14px; vertical-align:top; min-width:210px;">
            <div style="font-weight:700; color:#e9edef; font-size:13px;">${esc(lead.name)}${excludedBadge}</div>
            <div style="font-size:11px; color:#8696a0; margin-top:3px;">📍 ${esc(locText)}</div>
            <div style="font-size:11px; color:#667781; margin-top:2px;">
              ${lead.phone ? `📞 ${esc(lead.phone)}` : 'Sin tel.'}
              ${lead.website ? ` · <a href="${esc(lead.website.startsWith('http') ? lead.website : 'https://' + lead.website)}" target="_blank" rel="noopener" style="color:#53bdeb; text-decoration:none;">Web ↗</a>` : ''}
            </div>
          </td>
          <td style="padding:12px 14px; vertical-align:top; min-width:200px;">
            <div style="font-size:12px; color:#e9edef; font-weight:600;">${esc(r.rubro || lead.category || 'Sin rubro')}</div>
            <div style="margin-top:4px;">${products}</div>
            <div style="font-size:10px; color:#667781; margin-top:4px;">Evidencia: ${esc((r.evidenceSources || []).join(', ') || 'ninguna')}</div>
          </td>
          <td style="padding:12px 14px; vertical-align:top; min-width:155px;">
            <span style="display:inline-block; padding:3px 9px; border-radius:99px; font-size:11px; font-weight:700; background:${cMeta.bg}; color:${cMeta.color}; border:1px solid ${cMeta.border};">
              ${cMeta.label} ${typeof r.confidence === 'number' ? `· ${r.confidence}%` : ''}
            </span>
            <div style="font-size:11px; color:#aebac1; margin-top:5px;">${esc(r.nicheLabel || '')}</div>
            <div style="font-size:10.5px; color:#8696a0; margin-top:2px;">${esc(ROLE_LABELS[r.businessRole] || '')}</div>
            ${bothPrefBadge}
          </td>
          <td style="padding:12px 14px; vertical-align:top; max-width:300px;">
            <div style="font-size:11.5px; color:#d1d7db; line-height:1.45;">${esc(r.reason || 'Aún no analizada para NatoH Radar.')}</div>
          </td>
          <td style="padding:12px 14px; vertical-align:top; min-width:155px;">
            <select onchange="quickUpdateRadarStatus('${lead._id}', this.value)" style="width:100%; background:${sMeta.bg}; color:${sMeta.color}; border:1px solid ${sMeta.color}66; padding:6px 8px; border-radius:7px; font-size:11.5px; font-weight:700; cursor:pointer;">
              ${statusOptions}
            </select>
            ${r.radarContactCount > 0 ? `<div style="font-size:10px; color:#53bdeb; margin-top:4px;">Contactos Radar: ${r.radarContactCount}</div>` : ''}
          </td>
          <td style="padding:12px 14px; vertical-align:top; text-align:right; white-space:nowrap;">
            <button onclick="openRadarReviewModal('${lead._id}')" style="background:linear-gradient(135deg,#9B30FF,#7c3aed); color:#fff; border:none; padding:7px 11px; border-radius:7px; font-size:11.5px; font-weight:700; cursor:pointer; margin-bottom:4px;">
              👁️ Revisar y Mensaje
            </button>
            <button onclick="reclassifyRadarRow('${lead._id}')" title="Re-clasificar con Reglas + IA" style="background:#202c33; color:#aebac1; border:1px solid #2f3b43; padding:7px 8px; border-radius:7px; font-size:11.5px; cursor:pointer; margin-left:4px;">
              🔄
            </button>
          </td>
        </tr>
      `;
    }).join('');
  }

  async function quickUpdateRadarStatus(leadId, nextStatus) {
    try {
      const data = await radarFetch(`/leads/${encodeURIComponent(leadId)}/tracking`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commercialStatus: nextStatus })
      });
      if (data?.success) {
        showRadarToast(`✅ Estado actualizado a "${STATUS_META[nextStatus]?.label || nextStatus}"`);
        loadRadarMetrics();
        loadRadarLeads(radarState.page);
      }
    } catch (err) {
      alert(`Error actualizando estado: ${err.message}`);
    }
  }

  async function runRadarBatchClassification() {
    const btn = document.getElementById('radarBtnClassifyBatch');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Clasificando base...';
    }
    showRadarToast('Analizando empresas existentes con reglas verificables + IA...');
    try {
      const data = await radarFetch('/classify-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 300, onlyUnclassified: true, useAiOnAmbiguous: true, maxAiCalls: 15 })
      });
      if (data?.success && data.summary) {
        const c = data.summary.counts || {};
        showRadarToast(`✅ Clasificadas ${data.summary.processed} empresas: ${c.RADAR || 0} RADAR · ${c.BOTH || 0} BOTH · ${c.SYSTEMS || 0} SYSTEMS · ${c.UNKNOWN || 0} UNKNOWN (IA: ${data.summary.aiCallsUsed})`);
        await loadRadarModule();
      } else {
        showRadarToast(`⚠️ ${data?.error || 'No se pudo completar la clasificación'}`);
      }
    } catch (err) {
      showRadarToast(`❌ Error: ${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<span class="material-icons" style="font-size:17px;">auto_awesome</span> Clasificar Base (Reglas + IA)';
      }
    }
  }

  async function reclassifyRadarRow(leadId) {
    showRadarToast('Re-clasificando empresa...');
    try {
      const data = await radarFetch(`/classify/${encodeURIComponent(leadId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useAi: true, forceAi: true })
      });
      if (data?.success) {
        showRadarToast(`✅ Re-clasificada como ${data.classification.classification} (${data.classification.confidence}%)`);
        await loadRadarModule();
      }
    } catch (err) {
      showRadarToast(`❌ Error re-clasificando: ${err.message}`);
    }
  }

  async function openRadarReviewModal(leadId) {
    const lead = radarState.leads.find(l => l._id === leadId) || radarState.baLeads.find(l => l._id === leadId);
    if (!lead) return;
    radarState.activeLead = lead;

    const modal = document.getElementById('radarReviewModal');
    if (modal) modal.style.display = 'flex';

    renderRadarModalLeadInfo(lead);
    await refreshRadarMessagePreview(false);
  }

  function renderRadarModalLeadInfo(lead) {
    const r = lead.radar || {};
    const cls = r.classification || 'UNCLASSIFIED';
    const cMeta = CLASS_META[cls] || CLASS_META.UNCLASSIFIED;

    document.getElementById('radarModalCompanyName').textContent = lead.name || 'Sin nombre';
    const badge = document.getElementById('radarModalClassBadge');
    badge.textContent = `${cMeta.label}${typeof r.confidence === 'number' ? ` · ${r.confidence}%` : ''}`;
    badge.style.background = cMeta.bg;
    badge.style.color = cMeta.color;
    badge.style.border = `1px solid ${cMeta.border}`;

    const loc = [lead.location, lead.province].filter(Boolean).join(', ') || lead.address || 'Ubicación no informada';
    document.getElementById('radarModalSubinfo').textContent = `${loc} · ${lead.phone || 'Sin teléfono'} · ${lead.website || 'Sin sitio web'}`;

    const facts = Array.isArray(r.evidenceFacts) && r.evidenceFacts.length > 0
      ? r.evidenceFacts.map(f => `<div>• ${esc(f)}</div>`).join('')
      : '<div>• Sin evidencia estructurada aún. Ejecutá "Re-analizar con IA".</div>';
    const prods = Array.isArray(r.productsSold) && r.productsSold.length > 0
      ? `<div style="margin-top:6px; color:#d8b4fe;"><strong>Qué vende:</strong> ${esc(r.productsSold.join(', '))}</div>`
      : '';
    document.getElementById('radarModalEvidence').innerHTML = `${facts}${prods}`;

    document.getElementById('radarModalReason').textContent = r.reason || 'Sin análisis aún.';
    document.getElementById('radarModalManualClass').value = CLASS_META[cls] && cls !== 'UNCLASSIFIED' ? cls : 'UNKNOWN';
    document.getElementById('radarModalManualNiche').value = r.niche || 'otro';
    document.getElementById('radarModalStatus').value = r.commercialStatus || 'pendiente';
    document.getElementById('radarModalChannel').value = r.authorizedChannel || '';
    document.getElementById('radarModalAuthorized').checked = Boolean(r.contactAuthorized);
    document.getElementById('radarModalOptOut').checked = Boolean(r.contactOptOut);
    document.getElementById('radarModalNotes').value = r.commercialNotes || '';

    const bothBox = document.getElementById('radarModalBothBox');
    if (cls === 'BOTH') {
      bothBox.style.display = 'block';
      document.querySelectorAll('input[name="radarBothChoice"]').forEach(radio => {
        radio.checked = radio.value === (r.preferredProduct || '');
      });
      document.getElementById('radarModalSystemsPreviewNote').textContent =
        r.systemsFitReason || lead.dossier?.primaryPain || 'Propuesta existente de NatoH Systems (Web / IA / Sistema).';
    } else {
      bothBox.style.display = 'none';
    }

    document.getElementById('radarModalFooterMeta').textContent =
      `Contactos Radar previos: ${r.radarContactCount || 0} · Estado Systems intacto: ${lead.status || 'pending'}`;

    updateRadarSendButtonState();
  }

  async function refreshRadarMessagePreview(useAiPersonalization = false) {
    const lead = radarState.activeLead;
    if (!lead) return;
    const variantId = document.getElementById('radarModalVariantSelect')?.value || '';
    const msgBox = document.getElementById('radarModalMessageText');
    if (msgBox) msgBox.value = useAiPersonalization ? 'Personalizando borrador con IA sobre datos verificables...' : 'Cargando borrador...';

    try {
      const data = await radarFetch(`/preview-message/${encodeURIComponent(lead._id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          variantId,
          useAiPersonalization,
          niche: document.getElementById('radarModalManualNiche')?.value || ''
        })
      });
      if (!data?.success || !data.preview) return;
      radarState.activePreview = data.preview;

      const sel = document.getElementById('radarModalVariantSelect');
      if (sel && Array.isArray(data.preview.radarDraft?.availableVariants)) {
        const curVal = data.preview.radarDraft.variantId;
        sel.innerHTML = data.preview.radarDraft.availableVariants.map(v =>
          `<option value="${esc(v.id)}" ${v.id === curVal ? 'selected' : ''}>${esc(v.title)}</option>`
        ).join('');
      }

      if (msgBox) msgBox.value = data.preview.radarDraft?.text || '';

      const sysRef = document.getElementById('radarModalSystemsRef');
      if (sysRef) {
        if (data.preview.systemsOption) {
          sysRef.style.display = 'block';
          sysRef.innerHTML = `<strong>Opción paralela NatoH Systems (${esc(data.preview.systemsOption.targetServiceLabel)}):</strong> ${esc(data.preview.systemsOption.suggestedHook)}<br><span style="font-size:11px; color:#8696a0;">${esc(data.preview.systemsOption.note)}</span>`;
        } else {
          sysRef.style.display = 'none';
        }
      }

      renderRadarModalAlerts(data.preview.eligibility);
      updateRadarSendButtonState();
    } catch (err) {
      if (msgBox) msgBox.value = `Error generando vista previa: ${err.message}`;
    }
  }

  function renderRadarModalAlerts(elig) {
    const box = document.getElementById('radarModalAlerts');
    if (!box || !elig) return;
    const lines = [];
    if (Array.isArray(elig.blockers) && elig.blockers.length > 0) {
      elig.blockers.forEach(b => lines.push(`<div>🚫 <strong>Bloqueo:</strong> ${esc(b)}</div>`));
    }
    if (Array.isArray(elig.warnings) && elig.warnings.length > 0) {
      elig.warnings.forEach(w => lines.push(`<div>⚠️ <strong>Aviso:</strong> ${esc(w)}</div>`));
    }
    if (lines.length === 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.style.background = elig.excluded ? 'rgba(239,68,68,0.16)' : 'rgba(245,158,11,0.14)';
    box.style.border = elig.excluded ? '1px solid rgba(239,68,68,0.5)' : '1px solid rgba(245,158,11,0.45)';
    box.style.color = elig.excluded ? '#fecaca' : '#fde68a';
    box.innerHTML = lines.join('');
  }

  function updateRadarSendButtonState() {
    const auth = document.getElementById('radarModalAuthorized')?.checked;
    const optOut = document.getElementById('radarModalOptOut')?.checked;
    const channel = document.getElementById('radarModalChannel')?.value;
    const sendWaBtn = document.getElementById('radarBtnSendWa');
    const logBtn = document.getElementById('radarBtnLogManual');

    if (logBtn) {
      logBtn.disabled = Boolean(optOut || !auth);
      logBtn.style.opacity = logBtn.disabled ? '0.5' : '1';
    }
    if (sendWaBtn) {
      const canSendWa = Boolean(!optOut && auth && channel === 'whatsapp');
      sendWaBtn.disabled = !canSendWa;
      sendWaBtn.style.opacity = canSendWa ? '1' : '0.45';
    }
  }

  async function onRadarBothChoiceChange(choice) {
    if (!radarState.activeLead) return;
    await saveRadarTrackingFromModal(choice);
  }

  async function reclassifySingleRadarLead(forceAi) {
    if (!radarState.activeLead) return;
    const data = await radarFetch(`/classify/${encodeURIComponent(radarState.activeLead._id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ useAi: true, forceAi: Boolean(forceAi) })
    });
    if (data?.success && data.lead) {
      radarState.activeLead = data.lead;
      renderRadarModalLeadInfo(data.lead);
      await refreshRadarMessagePreview(false);
      loadRadarMetrics();
      loadRadarLeads(radarState.page);
    }
  }

  async function saveRadarTrackingFromModal(overridePreferredProduct) {
    if (!radarState.activeLead) return null;
    const selectedBoth = overridePreferredProduct !== undefined
      ? overridePreferredProduct
      : (document.querySelector('input[name="radarBothChoice"]:checked')?.value || '');

    const payload = {
      commercialStatus: document.getElementById('radarModalStatus')?.value,
      preferredProduct: selectedBoth,
      contactOptOut: Boolean(document.getElementById('radarModalOptOut')?.checked),
      contactAuthorized: Boolean(document.getElementById('radarModalAuthorized')?.checked),
      authorizedChannel: document.getElementById('radarModalChannel')?.value || '',
      commercialNotes: document.getElementById('radarModalNotes')?.value || '',
      manualClassification: document.getElementById('radarModalManualClass')?.value,
      manualNiche: document.getElementById('radarModalManualNiche')?.value
    };

    const data = await radarFetch(`/leads/${encodeURIComponent(radarState.activeLead._id)}/tracking`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (data?.success && data.lead) {
      radarState.activeLead = data.lead;
      renderRadarModalLeadInfo(data.lead);
      renderRadarModalAlerts(data.lead.radarEligibility);
      showRadarToast('✅ Seguimiento NatoH Radar guardado.');
      loadRadarMetrics();
      loadRadarLeads(radarState.page);
      return data.lead;
    }
    alert(`No se pudo guardar: ${data?.error || 'Error desconocido'}`);
    return null;
  }

  async function submitRadarIndividualContact(mode) {
    const saved = await saveRadarTrackingFromModal();
    if (!saved) return;

    const message = (document.getElementById('radarModalMessageText')?.value || '').trim();
    const channel = document.getElementById('radarModalChannel')?.value || 'manual_copy';
    const preferredProduct = document.querySelector('input[name="radarBothChoice"]:checked')?.value || saved.radar?.preferredProduct || '';

    if (mode === 'send_authorized_whatsapp') {
      const ok = window.confirm(
        `Confirmar envío INDIVIDUAL autorizado por WhatsApp a "${saved.name}" (${saved.phone || 'sin tel.'}).\n\n` +
        `Este envío NO dispara campañas automáticas y pausará el bot de NatoH Systems para este contacto.\n\n¿Confirmás que contás con autorización para contactar por WhatsApp?`
      );
      if (!ok) return;
    }

    const allowFollowUp = (saved.radar?.radarContactCount || 0) > 0
      ? window.confirm('Esta empresa ya tiene un contacto previo en NatoH Radar. ¿Confirmás registrar un seguimiento?')
      : false;
    if ((saved.radar?.radarContactCount || 0) > 0 && !allowFollowUp) return;

    const data = await radarFetch(`/leads/${encodeURIComponent(saved._id)}/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode,
        channel,
        message,
        preferredProduct,
        allowFollowUp,
        confirmAuthorizedIndividualSend: mode === 'send_authorized_whatsapp'
      })
    });

    if (data?.success) {
      radarState.activeLead = data.lead;
      renderRadarModalLeadInfo(data.lead);
      alert(data.dispatchedViaWhatsApp
        ? '✅ Mensaje individual autorizado enviado por WhatsApp y registrado en NatoH Radar.'
        : '✅ Contacto individual registrado en NatoH Radar.');
      loadRadarMetrics();
      loadRadarLeads(radarState.page);
    } else {
      alert(`⚠️ ${data?.error || 'No se pudo completar el contacto'}`);
    }
  }

  function copyRadarDraftText() {
    const text = document.getElementById('radarModalMessageText')?.value || '';
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      showRadarToast('📋 Borrador de NatoH Radar copiado al portapapeles.');
    }).catch(() => {});
  }

  function closeRadarReviewModal() {
    const modal = document.getElementById('radarReviewModal');
    if (modal) modal.style.display = 'none';
    radarState.activeLead = null;
  }

  async function openRadarLibraryModal() {
    const modal = document.getElementById('radarLibraryModal');
    const body = document.getElementById('radarLibraryContent');
    if (modal) modal.style.display = 'flex';
    if (body) body.innerHTML = '<div style="color:#8696a0;">Cargando biblioteca de mensajes...</div>';

    try {
      const data = await radarFetch('/library');
      if (!data?.success || !Array.isArray(data.library)) return;
      radarState.library = data.library;
      body.innerHTML = data.library.map(group => `
        <div style="background:#182229; border:1px solid #2a3942; border-radius:12px; padding:14px;">
          <div style="font-size:14px; font-weight:700; color:#d8b4fe; margin-bottom:10px;">${esc(group.nicheLabel)}</div>
          <div style="display:flex; flex-direction:column; gap:10px;">
            ${group.variants.map(v => `
              <div style="background:#0b141a; border:1px solid #243647; border-radius:9px; padding:10px 12px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:5px;">
                  <strong style="font-size:12px; color:#e9edef;">${esc(v.title)}</strong>
                  <button onclick="navigator.clipboard.writeText(this.dataset.text)" data-text="${esc(v.sample)}" style="background:#202c33; color:#00a884; border:1px solid #00a88455; padding:4px 9px; border-radius:6px; font-size:11px; cursor:pointer;">📋 Copiar</button>
                </div>
                <div style="font-size:11px; color:#8696a0; margin-bottom:6px;">${esc(v.goal)}</div>
                <div style="font-size:12.5px; color:#d1d7db; line-height:1.45;">"${esc(v.sample)}"</div>
              </div>
            `).join('')}
          </div>
        </div>
      `).join('');
    } catch (err) {
      if (body) body.innerHTML = `<div style="color:#f87171;">Error cargando biblioteca: ${esc(err.message)}</div>`;
    }
  }

  function debounceRadarLoad() {
    clearTimeout(radarState.debounceTimer);
    radarState.debounceTimer = setTimeout(() => loadRadarLeads(1), 300);
  }

  async function loadRadarModule() {
    if (radarState.activeSubTab === 'buenos_aires') {
      await loadRadarBuenosAiresPanel();
    } else {
      await Promise.all([loadRadarMetrics(), loadRadarLeads(radarState.page || 1)]);
    }
  }

  // =========================================================================
  // 🗺️ SEGMENTACIÓN INDEPENDIENTE: «Radar Buenos Aires»
  // =========================================================================

  function switchRadarSubTab(tab) {
    radarState.activeSubTab = tab === 'buenos_aires' ? 'buenos_aires' : 'explorer';
    const expPanel = document.getElementById('radarPanelExplorer');
    const baPanel = document.getElementById('radarPanelBuenosAires');
    const expBtn = document.getElementById('radarSubTabExplorer');
    const baBtn = document.getElementById('radarSubTabBuenosAires');

    const isBa = radarState.activeSubTab === 'buenos_aires';
    if (expPanel) expPanel.style.display = isBa ? 'none' : 'block';
    if (baPanel) baPanel.style.display = isBa ? 'block' : 'none';
    if (expBtn) {
      expBtn.style.background = isBa ? '#202c33' : '#9B30FF';
      expBtn.style.color = isBa ? '#d8b4fe' : '#fff';
      expBtn.style.border = isBa ? '1px solid rgba(155,48,255,0.45)' : 'none';
    }
    if (baBtn) {
      baBtn.style.background = isBa ? '#9B30FF' : '#202c33';
      baBtn.style.color = isBa ? '#fff' : '#d8b4fe';
      baBtn.style.border = isBa ? 'none' : '1px solid rgba(155,48,255,0.45)';
    }

    if (isBa) loadRadarBuenosAiresPanel();
    else loadRadarModule();
  }

  async function loadRadarBuenosAiresPanel() {
    await Promise.all([loadRadarBuenosAiresSummary(), loadRadarBuenosAiresLeads(radarState.baPage || 1)]);
  }

  async function loadRadarBuenosAiresSummary() {
    try {
      const data = await radarFetch('/segments/buenos-aires/summary');
      if (!data?.success || !data.summary) return;
      radarState.baSummary = data.summary;
      renderRadarBuenosAiresSummary(data.summary);
    } catch (err) {
      console.error('Error cargando resumen Radar Buenos Aires:', err);
    }
  }

  function renderRadarBuenosAiresSummary(s) {
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = String(val); };
    set('baKpiQualified', s.qualifiedTotal || 0);
    set('baKpiDupSub', `${s.duplicatesSkipped || 0} duplicados omitidos`);
    set('baKpiReview', s.reviewTotal || 0);
    set('baKpiReviewSub', `${s.reviewBreakdown?.locationNeedsReview || 0} ubic. · ${s.reviewBreakdown?.activityNeedsReview || 0} activ.`);
    set('baKpiBuyers', s.buyerOpportunitiesTotal || 0);

    const niches = Array.isArray(s.byNiche) ? s.byNiche : [];
    const findN = (id) => niches.find(n => n.niche === id)?.totalQualified || 0;
    set('baKpiInox', findN('acero_inoxidable'));
    set('baKpiRefrig', findN('refrigeracion'));
    set('baKpiGastro', findN('equipamiento_gastronomico'));

    const tbody = document.getElementById('radarBaMatrixBody');
    if (!tbody) return;

    const zoneKeys = ['CABA', 'GBA_NORTE', 'GBA_OESTE', 'GBA_SUR', 'LA_PLATA', 'INTERIOR_PBA'];
    const zoneTotals = Object.fromEntries(zoneKeys.map(z => [z, 0]));

    const rowsHtml = niches.map(n => {
      const cells = zoneKeys.map(z => {
        const val = n.byZone?.[z] || 0;
        zoneTotals[z] += val;
        return `<td style="padding:9px 10px;"><button onclick="filterRadarBaByCell('${n.niche}','${z}')" style="background:${val > 0 ? 'rgba(155,48,255,0.2)' : 'transparent'}; color:${val > 0 ? '#e9d5ff' : '#667781'}; border:1px solid ${val > 0 ? 'rgba(155,48,255,0.45)' : 'transparent'}; padding:3px 10px; border-radius:7px; font-weight:${val > 0 ? '700' : '400'}; cursor:pointer;">${val}</button></td>`;
      }).join('');
      return `
        <tr style="border-bottom:1px solid #1c2830;">
          <td style="padding:9px 12px; text-align:left; font-weight:700; color:#e9edef;">${esc(n.nicheLabel)}</td>
          ${cells}
          <td style="padding:9px 12px; font-weight:800; color:#c084fc;">${n.totalQualified || 0}</td>
        </tr>
      `;
    }).join('');

    const totalRowCells = zoneKeys.map(z =>
      `<td style="padding:9px 10px; font-weight:800; color:#7dd3fc;"><button onclick="filterRadarBaByCell('all','${z}')" style="background:rgba(56,189,248,0.12); color:#7dd3fc; border:1px solid rgba(56,189,248,0.35); padding:3px 10px; border-radius:7px; font-weight:800; cursor:pointer;">${zoneTotals[z]}</button></td>`
    ).join('');

    tbody.innerHTML = rowsHtml + `
      <tr style="background:#0d161b; border-top:1px solid #2a3942;">
        <td style="padding:9px 12px; text-align:left; font-weight:800; color:#fff;">Total por Zona</td>
        ${totalRowCells}
        <td style="padding:9px 12px; font-weight:800; color:#00a884;">${s.qualifiedTotal || 0}</td>
      </tr>
    `;
  }

  function filterRadarBaByCell(niche, zone) {
    const stEl = document.getElementById('baFilterStatus');
    const nEl = document.getElementById('baFilterNiche');
    const zEl = document.getElementById('baFilterZone');
    if (stEl) stEl.value = 'CALIFICADO_PROVEEDOR';
    if (nEl) nEl.value = niche || 'all';
    if (zEl) zEl.value = zone || 'all';
    loadRadarBuenosAiresLeads(1);
  }

  async function buildRadarBuenosAiresSegment() {
    const btn = document.getElementById('radarBaBtnBuild');
    const statusEl = document.getElementById('radarBaBuildStatus');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Construyendo segmento...'; }
    if (statusEl) statusEl.textContent = 'Normalizando localidades, clasificando proveedores vs compradores y eliminando duplicados (sin tocar campañas ni enviar mensajes)...';

    try {
      const data = await radarFetch('/segments/buenos-aires/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 25000, onlyUnevaluated: false, useAiOnAmbiguous: false })
      });
      if (data?.success && data.summary) {
        const s = data.summary;
        if (statusEl) {
          statusEl.innerHTML = `✅ Segmentación «Radar Buenos Aires» actualizada (${data.processedRecords} registros evaluados): <strong>${s.qualifiedTotal} proveedores calificados</strong> · <strong>${s.reviewTotal} para revisión</strong> · <strong>${s.buyerOpportunitiesTotal} compradores potenciales</strong> · ${s.duplicatesSkipped} duplicados omitidos.`;
        }
        renderRadarBuenosAiresSummary(s);
        await loadRadarBuenosAiresLeads(1);
      } else if (statusEl) {
        statusEl.textContent = `⚠️ ${data?.error || 'No se pudo construir la segmentación'}`;
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = `❌ Error: ${err.message}`;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🧭 Construir / Actualizar Segmento'; }
    }
  }

  async function loadRadarBuenosAiresLeads(page = 1) {
    radarState.baPage = page;
    const tbody = document.getElementById('radarBaTableBody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="5" style="padding:24px; text-align:center; color:#8696a0;">Cargando «Radar Buenos Aires»...</td></tr>';

    const params = new URLSearchParams({
      page: String(page),
      limit: '50',
      segmentStatus: document.getElementById('baFilterStatus')?.value || 'CALIFICADO_PROVEEDOR',
      niche: document.getElementById('baFilterNiche')?.value || 'all',
      zone: document.getElementById('baFilterZone')?.value || 'all',
      search: (document.getElementById('baFilterSearch')?.value || '').trim()
    });

    try {
      const data = await radarFetch(`/segments/buenos-aires/leads?${params.toString()}`);
      if (!data?.success) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="5" style="padding:20px; text-align:center; color:#f87171;">Error: ${esc(data?.error || 'No se pudo cargar')}</td></tr>`;
        return;
      }
      radarState.baLeads = data.leads || [];
      renderRadarBuenosAiresTable(radarState.baLeads, data.pagination, data.duplicatesSkipped || 0);
    } catch (err) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="5" style="padding:20px; text-align:center; color:#f87171;">Error cargando segmento</td></tr>`;
    }
  }

  function renderRadarBuenosAiresTable(leads, pagination, duplicatesSkipped) {
    const tbody = document.getElementById('radarBaTableBody');
    const counter = document.getElementById('radarBaResultsCounter');
    const pagEl = document.getElementById('radarBaPagination');
    if (!tbody) return;

    if (counter) {
      counter.textContent = `${pagination?.total || 0} empresas únicas (pág. ${pagination?.page || 1}/${pagination?.totalPages || 1}${duplicatesSkipped ? ` · ${duplicatesSkipped} duplicados omitidos` : ''})`;
    }
    if (pagEl && pagination) {
      const p = pagination.page || 1;
      const tp = pagination.totalPages || 1;
      pagEl.innerHTML = `
        <button ${p <= 1 ? 'disabled' : ''} onclick="loadRadarBuenosAiresLeads(${p - 1})" style="background:#202c33; border:1px solid #2f3b43; color:#e9edef; padding:4px 10px; border-radius:6px; font-size:11px; cursor:pointer;">‹ Anterior</button>
        <button ${p >= tp ? 'disabled' : ''} onclick="loadRadarBuenosAiresLeads(${p + 1})" style="background:#202c33; border:1px solid #2f3b43; color:#e9edef; padding:4px 10px; border-radius:6px; font-size:11px; cursor:pointer;">Siguiente ›</button>
      `;
    }

    if (!leads || leads.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="padding:28px; text-align:center; color:#8696a0;">No hay registros en este filtro. Si aún no generaste el segmento, tocá <strong>"Construir / Actualizar Segmento"</strong>.</td></tr>`;
      return;
    }

    const BA_STATUS_BADGE = {
      CALIFICADO_PROVEEDOR: { label: 'Proveedor Radar', bg: 'rgba(155,48,255,0.22)', color: '#d8b4fe', border: 'rgba(155,48,255,0.55)' },
      EN_REVISION: { label: 'Para Revisión', bg: 'rgba(245,158,11,0.2)', color: '#fde68a', border: 'rgba(245,158,11,0.55)' },
      COMPRADOR_OPORTUNIDAD: { label: 'Comprador (Oportunidad)', bg: 'rgba(0,168,132,0.18)', color: '#6ee7b7', border: 'rgba(0,168,132,0.5)' },
      NO_APLICA: { label: 'No Aplica / Fuera BA', bg: 'rgba(148,163,184,0.16)', color: '#cbd5e1', border: 'rgba(148,163,184,0.4)' }
    };

    const ZONE_OPTIONS = [
      ['CABA', 'CABA'],
      ['GBA_NORTE', 'GBA Norte'],
      ['GBA_OESTE', 'GBA Oeste'],
      ['GBA_SUR', 'GBA Sur'],
      ['LA_PLATA', 'La Plata'],
      ['INTERIOR_PBA', 'Interior Bonaerense'],
      ['POR_REVISAR', 'Por revisar'],
      ['FUERA_DE_ALCANCE', 'Fuera de Buenos Aires']
    ];

    tbody.innerHTML = leads.map(lead => {
      const r = lead.radar || {};
      const seg = r.buenosAiresSegment || {};
      const stMeta = BA_STATUS_BADGE[seg.status] || BA_STATUS_BADGE.NO_APLICA;
      const reasons = Array.isArray(seg.reviewReasons) && seg.reviewReasons.length > 0
        ? seg.reviewReasons.join(' · ')
        : (r.reason || '');

      const zoneOptsHtml = ZONE_OPTIONS.map(([id, lbl]) =>
        `<option value="${id}" ${seg.zone === id ? 'selected' : ''}>${lbl}</option>`
      ).join('');

      return `
        <tr style="border-bottom:1px solid #1c2830;">
          <td style="padding:11px 14px; vertical-align:top; min-width:210px;">
            <div style="font-weight:700; color:#e9edef;">${esc(lead.name)}</div>
            <div style="font-size:11px; color:#8696a0; margin-top:2px;">${esc(lead.category || r.rubro || '')}</div>
            <div style="font-size:11px; color:#667781; margin-top:2px;">
              ${lead.phone ? `📞 ${esc(lead.phone)}` : 'Sin tel.'}
              ${lead.website ? ` · <a href="${esc(lead.website.startsWith('http') ? lead.website : 'https://' + lead.website)}" target="_blank" rel="noopener" style="color:#53bdeb; text-decoration:none;">Web ↗</a>` : ''}
            </div>
          </td>
          <td style="padding:11px 14px; vertical-align:top; min-width:190px;">
            <div style="font-weight:600; color:#e9edef; font-size:12px;">📍 ${esc(seg.normalizedLocality || 'Sin localidad determinada')}</div>
            <select onchange="updateRadarBaLeadZone('${lead._id}', this.value)" style="margin-top:5px; background:#202c33; border:1px solid #3b4a54; color:#7dd3fc; padding:4px 7px; border-radius:6px; font-size:11px; font-weight:600; cursor:pointer;">
              ${zoneOptsHtml}
            </select>
            ${lead.address ? `<div style="font-size:10px; color:#667781; margin-top:3px;">${esc(lead.address.slice(0, 65))}</div>` : ''}
          </td>
          <td style="padding:11px 14px; vertical-align:top; min-width:170px;">
            <span style="display:inline-block; padding:3px 9px; border-radius:99px; font-size:11px; font-weight:700; background:${stMeta.bg}; color:${stMeta.color}; border:1px solid ${stMeta.border};">${stMeta.label}</span>
            <div style="font-size:11.5px; color:#d8b4fe; margin-top:5px; font-weight:600;">${esc(seg.nicheLabel || (seg.roleType === 'COMPRADOR_POTENCIAL' ? 'Oportunidad para clientes Radar' : 'Sin nicho Radar'))}</div>
            <div style="font-size:10.5px; color:#8696a0; margin-top:2px;">IA: ${esc(r.classification || '')} ${typeof r.confidence === 'number' ? `(${r.confidence}%)` : ''}</div>
          </td>
          <td style="padding:11px 14px; vertical-align:top; max-width:300px; font-size:11.5px; color:#d1d7db; line-height:1.45;">
            ${esc(reasons)}
          </td>
          <td style="padding:11px 14px; vertical-align:top; text-align:right; white-space:nowrap;">
            ${seg.status === 'EN_REVISION' ? `<button onclick="approveRadarBaSupplier('${lead._id}')" style="background:#00a884; color:#0b141a; border:none; padding:6px 9px; border-radius:7px; font-size:11px; font-weight:700; cursor:pointer; margin-right:4px;" title="Confirmar como Proveedor Calificado">✓ Aprobar</button>` : ''}
            <button onclick="openRadarReviewModal('${lead._id}')" style="background:linear-gradient(135deg,#9B30FF,#7c3aed); color:#fff; border:none; padding:6px 10px; border-radius:7px; font-size:11px; font-weight:700; cursor:pointer;">👁️ Revisar</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  async function updateRadarBaLeadZone(leadId, newZone) {
    try {
      const data = await radarFetch(`/segments/buenos-aires/leads/${encodeURIComponent(leadId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ zone: newZone })
      });
      if (data?.success) {
        await loadRadarBuenosAiresPanel();
      }
    } catch (err) {
      alert(`Error actualizando zona: ${err.message}`);
    }
  }

  async function approveRadarBaSupplier(leadId) {
    try {
      const data = await radarFetch(`/segments/buenos-aires/leads/${encodeURIComponent(leadId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'CALIFICADO_PROVEEDOR' })
      });
      if (data?.success) {
        await loadRadarBuenosAiresPanel();
      }
    } catch (err) {
      alert(`Error aprobando empresa: ${err.message}`);
    }
  }

  function exportRadarBuenosAires(format) {
    const params = new URLSearchParams({
      format: format === 'json' ? 'json' : 'csv',
      segmentStatus: document.getElementById('baFilterStatus')?.value || 'CALIFICADO_PROVEEDOR',
      niche: document.getElementById('baFilterNiche')?.value || 'all',
      zone: document.getElementById('baFilterZone')?.value || 'all',
      search: (document.getElementById('baFilterSearch')?.value || '').trim()
    });
    const base = window.location.port === '8484' ? '' : `http://${window.location.hostname}:8484`;
    window.open(`${base}/api/radar/segments/buenos-aires/export?${params.toString()}`, '_blank');
  }

  function debounceRadarBaLoad() {
    clearTimeout(radarState.baDebounceTimer);
    radarState.baDebounceTimer = setTimeout(() => loadRadarBuenosAiresLeads(1), 300);
  }

  function openRadarBuenosAiresScraper() {
    if (typeof window.switchView === 'function') {
      window.switchView('dashboard');
    }
    const citySel = document.getElementById('agent1CityFilter');
    const rubroSel = document.getElementById('agent1RubroFilter');
    if (citySel) citySel.value = 'buenos_aires_radar';
    if (rubroSel) rubroSel.value = 'radar_all';
    if (typeof window.fetchNextScrapingTarget === 'function') {
      window.fetchNextScrapingTarget(false);
    }
    const card = document.querySelector('.gps-target-planner-card');
    if (card && typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  // Exponer únicamente las funciones necesarias para los handlers de la vista NatoH Radar
  window.loadRadarModule = loadRadarModule;
  window.switchRadarSubTab = switchRadarSubTab;
  window.buildRadarBuenosAiresSegment = buildRadarBuenosAiresSegment;
  window.loadRadarBuenosAiresLeads = loadRadarBuenosAiresLeads;
  window.filterRadarBaByCell = filterRadarBaByCell;
  window.updateRadarBaLeadZone = updateRadarBaLeadZone;
  window.approveRadarBaSupplier = approveRadarBaSupplier;
  window.exportRadarBuenosAires = exportRadarBuenosAires;
  window.debounceRadarBaLoad = debounceRadarBaLoad;
  window.openRadarBuenosAiresScraper = openRadarBuenosAiresScraper;
  window.loadRadarLeads = loadRadarLeads;
  window.debounceRadarLoad = debounceRadarLoad;
  window.quickUpdateRadarStatus = quickUpdateRadarStatus;
  window.runRadarBatchClassification = runRadarBatchClassification;
  window.reclassifyRadarRow = reclassifyRadarRow;
  window.openRadarReviewModal = openRadarReviewModal;
  window.closeRadarReviewModal = closeRadarReviewModal;
  window.refreshRadarMessagePreview = refreshRadarMessagePreview;
  window.onRadarBothChoiceChange = onRadarBothChoiceChange;
  window.reclassifySingleRadarLead = reclassifySingleRadarLead;
  window.saveRadarTrackingFromModal = saveRadarTrackingFromModal;
  window.submitRadarIndividualContact = submitRadarIndividualContact;
  window.copyRadarDraftText = copyRadarDraftText;
  window.updateRadarSendButtonState = updateRadarSendButtonState;
  window.openRadarLibraryModal = openRadarLibraryModal;
})();
