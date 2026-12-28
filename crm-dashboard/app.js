// Usar ruta relativa si estamos en el mismo puerto que el servidor API (8484)
// De lo contrario, usar URL absoluta (ej. si se accede por el puerto 8485)
const API_URL = window.location.port === '8484' ? '' : `http://${window.location.hostname}:8484`;
const REFRESH_INTERVAL = 5000;

function formatPhoneClean(phone) {
    if (!phone) return '';
    let clean = String(phone).replace('@c.us', '').replace('@lid', '').replace(/\D/g, '');
    if (clean.startsWith('549')) {
        if (clean.length === 13) {
            return `+54 9 ${clean.substring(3, 5)} ${clean.substring(5, 9)}-${clean.substring(9)}`;
        }
        return `+54 9 ${clean.substring(3)}`;
    } else if (clean.startsWith('54')) {
        return `+54 ${clean.substring(2)}`;
    }
    return `+${clean}`;
}

// Wrapper para fetch que maneja el prefijo /api/, credenciales y redirección a login
async function fetchAPI(endpoint, options = {}) {
    // Asegurar que el endpoint empiece con /api/ si no lo tiene
    const path = endpoint.startsWith('http') ? endpoint : (endpoint.startsWith('/api/') ? endpoint : `/api${endpoint.startsWith('/') ? '' : '/'}${endpoint}`);
    const url = endpoint.startsWith('http') ? endpoint : `${API_URL}${path}`;

    // Forzar el envío de cookies de sesión
    options.credentials = 'include';

    try {
        console.log(`📡 Fetching API: ${url}`);
        const response = await fetch(url, options);

        // Si la respuesta es 401 o contiene loginRequired, redirigir al login
        if (response.status === 401) {
            console.warn("⚠️ Sesión expirada o no autorizada. Redirigiendo a login...");
            const redirectUrl = API_URL ? `${API_URL}/login.html` : '/login.html';
            window.location.href = redirectUrl;
            throw new Error("No autorizado");
        }

        if (!response.ok) {
            console.error(`❌ API Error [${response.status}]: ${response.statusText} en ${url}`);
        }

        // Clonar la respuesta para poder leer el cuerpo sin consumirlo
        const clonedResponse = response.clone();
        try {
            const data = await clonedResponse.json();
            console.log(`✅ [${path}] Response:`, data);
        } catch (parseError) {
            // No es JSON, ignorar el log del cuerpo
        }

        return response;
    } catch (error) {
        console.error(`🚨 Network Error at ${url}:`, error);
        throw error;
    }
}

// State
let currentState = {
    view: 'dashboard',
    conversations: {},
    activeChatPhone: null,
    leads: [],
    leadsPage: 1,
    leadsTotalPages: 1,
    leadsTotalCount: 0,
    filter: 'all',
    bots: new Map(),
    scrapers: [],
    templates: []
};

// UI Helpers
const ui = {
    modal: {
        show: (title, message, iconType = 'info', buttons = []) => {
            return new Promise((resolve) => {
                const modal = document.getElementById('genericModal');
                const titleEl = document.getElementById('genericModalTitle');
                const msgEl = document.getElementById('genericModalMessage');
                const iconEl = document.getElementById('genericModalIcon');
                const btnContainer = document.getElementById('genericModalButtons');

                titleEl.textContent = title;
                msgEl.textContent = message;

                // Icon
                let iconHtml = '';
                if (iconType === 'info') iconHtml = '<span class="material-icons" style="font-size: 48px; color: #2196f3;">info</span>';
                if (iconType === 'success') iconHtml = '<span class="material-icons" style="font-size: 48px; color: #25d366;">check_circle</span>';
                if (iconType === 'warning') iconHtml = '<span class="material-icons" style="font-size: 48px; color: #ff9800;">warning</span>';
                if (iconType === 'error') iconHtml = '<span class="material-icons" style="font-size: 48px; color: #f44336;">error</span>';
                iconEl.innerHTML = iconHtml;

                // Buttons
                btnContainer.innerHTML = '';
                buttons.forEach(btn => {
                    const button = document.createElement('button');
                    button.textContent = btn.text;
                    button.className = 'action-btn';
                    button.style.background = btn.color || '#202c33';
                    button.style.padding = '8px 20px';
                    button.onclick = () => {
                        modal.style.display = 'none';
                        resolve(btn.value);
                    };
                    btnContainer.appendChild(button);
                });

                modal.style.display = 'flex';
            });
        },
        alert: async (title, message, type = 'info') => {
            await ui.modal.show(title, message, type, [{ text: 'Entendido', value: true, color: '#00a884' }]);
        },
        confirm: async (title, message, type = 'warning') => {
            return await ui.modal.show(title, message, type, [
                { text: 'Cancelar', value: false, color: '#202c33' },
                { text: 'Confirmar', value: true, color: '#00a884' }
            ]);
        }
    }
};

// Real-time Connection
let socket;
function initSocket() {
    socket = io(API_URL);

    socket.on('connect', () => {
        console.log('📡 Dashboard conectado');
        socket.emit('identify', { type: 'dashboard' });
    });

    socket.on('bot_list_update', (botsArray) => {
        console.log('🔄 bot_list_update recibido:', botsArray);
        // botsArray viene del servidor como Array.from(botStatuses.entries()) = [['bot_1', {...}], ...]
        if (Array.isArray(botsArray) && botsArray.length > 0) {
            // Verificar formato: puede ser [[id, status], ...] o [{instanceId, status}, ...]
            if (Array.isArray(botsArray[0])) {
                // Formato Map entries: [['bot_1', {status:...}], ...]
                currentState.bots = new Map(botsArray);
            } else if (botsArray[0].instanceId) {
                // Formato objetos: [{instanceId: 'bot_1', status:...}, ...]
                botsArray.forEach(b => {
                    currentState.bots.set(b.instanceId, { status: b.status, wid: b.wid, qr: b.qr });
                });
            }
        }
        renderBotControls();
        updateBotFilters(); // Actualizar filtros de bots dinámicamente
    });

    socket.on('bot_status_update', (data) => {
        const { instanceId, status, wid, qr, battery, limits, statusInfo } = data;
        const current = currentState.bots.get(instanceId) || {};
        currentState.bots.set(instanceId, { 
            ...current, 
            status: status || current.status, 
            wid: wid !== undefined ? wid : current.wid, 
            qr: qr !== undefined ? qr : current.qr,
            battery: battery !== undefined ? battery : current.battery,
            limits: limits !== undefined ? limits : current.limits,
            statusInfo: statusInfo !== undefined ? statusInfo : current.statusInfo
        });
        renderBotControls();
    });

    socket.on('new_message', (data) => handleIncomingRealtimeMessage(data));
    socket.on('lead_updated', (payload) => {
        if (!payload) return;
        const lead = payload.lead || (payload.updates ? payload : payload);
        const leadId = payload.leadId || payload._id || lead._id;

        if (leadId && currentState.leads) {
            const idx = currentState.leads.findIndex(l => String(l._id) === String(leadId));
            if (idx !== -1) {
                if (payload.updates) {
                    currentState.leads[idx] = { ...currentState.leads[idx], ...payload.updates };
                } else if (payload.lead) {
                    currentState.leads[idx] = payload.lead;
                } else {
                    currentState.leads[idx] = { ...currentState.leads[idx], ...lead };
                }
            }
        }

        const effectiveLead = (currentState.leads && leadId) ? currentState.leads.find(l => String(l._id) === String(leadId)) : lead;
        if (!effectiveLead || !effectiveLead.phone) return;
        const cleanPhone = String(effectiveLead.phone).replace(/@c\.us/g, '').replace(/\D/g, '');
        
        // Find existing conversation matching this phone or suffix
        let targetPhone = cleanPhone;
        if (!currentState.conversations[cleanPhone]) {
            const match = Object.keys(currentState.conversations).find(p => p.endsWith(cleanPhone) || cleanPhone.endsWith(p));
            if (match) targetPhone = match;
        }

        if (currentState.conversations && currentState.conversations[targetPhone]) {
            currentState.conversations[targetPhone].lead = effectiveLead;
            if (effectiveLead.name && (!currentState.conversations[targetPhone].name || currentState.conversations[targetPhone].name === targetPhone)) {
                currentState.conversations[targetPhone].name = effectiveLead.name;
            }
        }

        if (currentState.activeChatPhone === targetPhone) {
            renderActiveChatControls(effectiveLead);
            renderLeadProfilePanel(effectiveLead, currentState.conversations[targetPhone]);
        }
        renderChatList();
    });
    socket.on('realtime_bot_log', (data) => appendConsoleLog(data));
    socket.on('scraper_status_update', (scrapers) => {
        currentState.scrapers = scrapers;
        updateScraperUI();
    });

    socket.on('error_notification', (data) => alert(`❌ Error: ${data.message}`));

    // 🚨 CRASH ALERT - Play sound and show notification when a bot crashes
    socket.on('bot_crash_alert', (data) => {
        console.log('🚨 BOT CRASH ALERT:', data);

        // Play alert sound
        playAlertSound();

        // Show notification
        const botNum = data.instanceId.replace('bot_', '');
        const msg = `🚨 ¡ALERTA! Bot ${botNum} se cayó\n\nRazón: ${data.reason}\nHora: ${new Date(data.timestamp).toLocaleTimeString()}`;

        // Browser notification if permitted
        if (Notification.permission === 'granted') {
            new Notification('Bot Caído', {
                body: `Bot ${botNum} se cayó: ${data.reason}`,
                icon: 'assets/logo.png'
            });
        } else if (Notification.permission !== 'denied') {
            Notification.requestPermission().then(permission => {
                if (permission === 'granted') {
                    new Notification('Bot Caído', {
                        body: `Bot ${botNum} se cayó: ${data.reason}`,
                        icon: 'assets/logo.png'
                    });
                }
            });
        }

        // Also show alert
        alert(msg);

        // Refresh bot controls
        renderBotControls();
    });
}

// Alert sound function
function playAlertSound() {
    try {
        // Create audio context for alert sound
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

        // Create oscillator for beep sound
        const oscillator = audioCtx.createOscillator();
        const gainNode = audioCtx.createGain();

        oscillator.connect(gainNode);
        gainNode.connect(audioCtx.destination);

        // Configure sound - urgent beep pattern
        oscillator.frequency.value = 800; // Higher pitch for urgency
        oscillator.type = 'square';
        gainNode.gain.value = 0.3;

        oscillator.start();

        // Beep pattern: 3 beeps
        setTimeout(() => { gainNode.gain.value = 0; }, 200);
        setTimeout(() => { gainNode.gain.value = 0.3; }, 300);
        setTimeout(() => { gainNode.gain.value = 0; }, 500);
        setTimeout(() => { gainNode.gain.value = 0.3; }, 600);
        setTimeout(() => { gainNode.gain.value = 0; }, 800);
        setTimeout(() => { oscillator.stop(); audioCtx.close(); }, 900);
    } catch (e) {
        console.warn('Could not play alert sound:', e);
    }
}

// DOM Elements Helpers
const getEl = (id) => document.getElementById(id);

document.addEventListener('DOMContentLoaded', () => init());

function init() {
    setupNavigation();
    setupChatListeners();
    setupLeadsListeners();
    setupSettingsListeners();

    fetchStats();
    fetchConversations();
    fetchLeads();
    fetchBotConfig();
    fetchTemplates();
    initSocket();
    setupTemplateListeners();
    fetchLogsHistory();

    // Fallback: Si no llegan bots por socket, intentar fetch manual
    fetchBotList();

    // Refresh stats every 15 seconds
    setInterval(() => {
        if (currentState.view === 'dashboard') fetchStats();
        if (currentState.view === 'stats') fetchCategoryStats();
        if (currentState.view === 'connection') {
            fetchBotList();
            renderBotControls();
        }
    }, 15000);

    // Initial setup
    setupDelegatedListeners();
    setupTemplateListeners();

    // Refresh realtime stats more frequently (every 10 seconds)
    setInterval(() => {
        if (currentState.view === 'dashboard') fetchRealtimeStats();
    }, 10000);
}

// --- NAVIGATION ---
function setupNavigation() {
    document.querySelectorAll('.nav-item[data-view]').forEach(item => {
        item.addEventListener('click', () => switchView(item.dataset.view));
    });

    const refreshStats = getEl('refreshStats');
    if (refreshStats) refreshStats.addEventListener('click', fetchStats);

    const refreshLeads = getEl('refreshLeads');
    if (refreshLeads) refreshLeads.addEventListener('click', fetchLeads);

    const refreshTemplates = getEl('refreshTemplates');
    if (refreshTemplates) refreshTemplates.addEventListener('click', fetchTemplates);
}

function switchView(viewId) {
    if (!viewId) return;
    currentState.view = viewId;
    
    document.querySelectorAll('.nav-item[data-view]').forEach(item => {
        item.classList.toggle('active', item.dataset.view === viewId);
    });
    document.querySelectorAll('.view-section').forEach(section => {
        section.classList.toggle('active', section.id === `view-${viewId}`);
    });

    if (viewId === 'dashboard') fetchStats();
    if (viewId === 'chats') fetchConversations();
    if (viewId === 'leads') fetchLeads();
    if (viewId === 'radar' && typeof window.loadRadarModule === 'function') window.loadRadarModule();
    if (viewId === 'stats') fetchAdvancedStats();
    if (viewId === 'settings') fetchGlobalConfig();
    if (viewId === 'connection') {
        fetchBotList();
        renderBotControls();
    }
}

// --- DASHBOARD & SCRAPER ---
async function fetchStats() {
    try {
        const response = await fetchAPI('/stats');
        const data = await response.json();
        if (data.success) {
            const scat = getEl('statContacted'); if (scat) scat.textContent = data.stats.contacted_leads || 0;
            const sint = getEl('statInterested'); if (sint) sint.textContent = data.stats.interested_leads || 0;
            const smsg = getEl('statMessages'); if (smsg) smsg.textContent = data.stats.total_messages || 0;
            renderActivityLog(data.stats);
        }
        // Also fetch bot stats and realtime stats
        fetchBotStats();
        fetchRealtimeStats();
        fetchQualificationStats();
        if (!window.currentTargetPlan) {
            fetchNextScrapingTarget();
        }
    } catch (e) { console.error(e); }
}

// --- REALTIME STATS ---
async function fetchRealtimeStats() {
    try {
        const response = await fetchAPI('/stats/realtime');
        const data = await response.json();
        if (data.success) {
            const stats = data.stats;

            // Update queue count
            const rtQueue = getEl('rtLeadsQueue');
            if (rtQueue) rtQueue.textContent = stats.queue.total;

            // Update messages today
            const rtToday = getEl('rtMessagesToday');
            if (rtToday) rtToday.textContent = stats.messages.today;

            // Update delivered/failed counts
            const rtDelivered = getEl('rtDelivered');
            if (rtDelivered) rtDelivered.textContent = stats.messages.deliveredToday || 0;

            const rtFailed = getEl('rtFailed');
            if (rtFailed) rtFailed.textContent = stats.messages.failedToday || 0;

            // Update contactados today
            const rtContactados = getEl('rtContactados');
            if (rtContactados) rtContactados.textContent = stats.leads.contactedToday || 0;
            const s = data.stats;
            if (getEl('rtLeadsQueue')) getEl('rtLeadsQueue').innerText = s.queue.total || 0;
            if (getEl('rtMessagesToday')) getEl('rtMessagesToday').innerText = s.messages.today || 0;
            if (getEl('rtDelivered')) getEl('rtDelivered').innerText = s.messages.deliveredToday || 0;
            if (getEl('rtFailed')) getEl('rtFailed').innerText = s.messages.failedToday || 0;
            if (getEl('rtContactados')) getEl('rtContactados').innerText = s.leads.contactedToday || 0;
            if (getEl('rtLeadsFailed')) getEl('rtLeadsFailed').innerText = s.leads.failedToday || 0;

            if (s.businessHours && getEl('statBizHours')) {
                getEl('statBizHours').innerText = `${s.businessHours.start} a ${s.businessHours.end}`;
            }

            if (s.lastMessage) {
                const last = s.lastMessage;
                if (getEl('rtLastMessage')) getEl('rtLastMessage').innerText = new Date(last.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                if (getEl('rtLastMessageInfo')) getEl('rtLastMessageInfo').innerText = `${last.instanceId} → ${last.leadName || 'Lead'}`;
            }

            // Renderizado dinámico de tarjetas de bots
            renderBotSessionCards(s.bots);

            // Actualizar historial histórico
            fetchBotHistory();
        }
    } catch (e) { console.error('Error fetching realtime stats:', e); }
}

// --- FETCH BOTS ---
async function renderBotSessionCards(bots) {
    const container = getEl('perBotStatsContainer');
    if (!container) return;

    const botColors = { 'bot_1': '#00a884', 'bot_2': '#7e57c2', 'bot_3': '#ff9800', 'bot_4': '#2196f3' };

    // Si no hay bots activos, mostrar placeholder
    if (!bots || bots.length === 0) {
        container.innerHTML = '<div style="color: #666; font-size: 13px; text-align: center; width: 100%; padding: 20px;">Esperando inicialización de bots...</div>';
        return;
    }

    const bot1 = bots.find(b => b.instanceId === 'bot_1') || bots[0];
    const secondaryBots = bots.filter(b => b.instanceId !== (bot1.instanceId));

    const isReady = bot1.status === 'ready';
    const statusColor = isReady ? '#25d366' : (bot1.status === 'qr_ready' ? '#ff9800' : '#f44336');
    const statusLabel = isReady ? '🟢 CONECTADO' : (bot1.status === 'qr_ready' ? '🟡 ESPERANDO QR' : `🔴 ${bot1.status.toUpperCase()}`);
    const processed = (bot1.limits && bot1.limits.processed) || 0;
    const maxDaily = (bot1.limits && bot1.limits.max) || 50;
    const leadsToday = bot1.sessionLeads || 0;
    const msgsToday = bot1.sessionMessages || 0;
    const startStr = bot1.startedAt ? new Date(bot1.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--:--';

    let html = `
        <div class="bot-hero-card" style="background: linear-gradient(135deg, #13222a 0%, #0d1b21 100%); border: 2px solid #00a884; border-radius: 14px; padding: 20px; box-shadow: 0 4px 20px rgba(0, 168, 132, 0.15);">
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 15px;">
                <div style="display: flex; align-items: center; gap: 14px;">
                    <div style="width: 48px; height: 48px; background: #00a88426; border-radius: 12px; display: flex; align-items: center; justify-content: center; font-size: 24px;">
                        🤖
                    </div>
                    <div>
                        <div style="display: flex; align-items: center; gap: 10px;">
                            <h3 style="margin: 0; font-size: 18px; color: #e9edef; font-weight: 700;">Bot 1: Prospección Activa</h3>
                            <span style="background: ${statusColor}22; color: ${statusColor}; border: 1px solid ${statusColor}55; padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: 700;">
                                ${statusLabel}
                            </span>
                        </div>
                        <div style="font-size: 12px; color: #8696a0; margin-top: 4px;">
                            Instancia principal de envíos no robóticos a clientes viables (Iniciado: ${startStr})
                        </div>
                    </div>
                </div>

                <div style="display: flex; align-items: center; gap: 10px;">
                    <button onclick="document.querySelector('[data-view=connection]')?.click()" style="background: #00a884; color: #111b21; border: none; font-weight: 700; padding: 10px 18px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; gap: 8px; font-size: 13px;">
                        <span class="material-icons" style="font-size: 18px;">qr_code_scanner</span> ${isReady ? 'Administrar Conexión' : 'Vincular WhatsApp (Ver QR)'}
                    </button>
                </div>
            </div>

            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-top: 18px; padding-top: 15px; border-top: 1px solid #202c33;">
                <div style="background: #111b21; padding: 12px; border-radius: 8px; border: 1px solid #202c33; text-align: center;">
                    <div style="font-size: 22px; font-weight: 700; color: #00a884; font-family: monospace;">${processed} / ${maxDaily}</div>
                    <div style="font-size: 11px; color: #8696a0; margin-top: 3px;">Límite Diario Seguro</div>
                </div>
                <div style="background: #111b21; padding: 12px; border-radius: 8px; border: 1px solid #202c33; text-align: center;">
                    <div style="font-size: 22px; font-weight: 700; color: #25d366; font-family: monospace;">${leadsToday}</div>
                    <div style="font-size: 11px; color: #8696a0; margin-top: 3px;">Contactados Hoy</div>
                </div>
                <div style="background: #111b21; padding: 12px; border-radius: 8px; border: 1px solid #202c33; text-align: center;">
                    <div style="font-size: 22px; font-weight: 700; color: #7e57c2; font-family: monospace;">${msgsToday}</div>
                    <div style="font-size: 11px; color: #8696a0; margin-top: 3px;">Mensajes Enviados</div>
                </div>
                <div style="background: #111b21; padding: 12px; border-radius: 8px; border: 1px solid #202c33; text-align: center;">
                    <div style="font-size: 22px; font-weight: 700; color: #ff9800; font-family: monospace;">${bot1.battery ? bot1.battery.level + '%' : '100%'}</div>
                    <div style="font-size: 11px; color: #8696a0; margin-top: 3px;">Batería Dispositivo</div>
                </div>
            </div>
        </div>
    `;

    if (secondaryBots.length > 0) {
        html += `
            <details style="background: #111b21; border: 1px solid #2f3b43; border-radius: 10px; padding: 12px 16px; margin-top: 15px;">
                <summary style="color: #8696a0; font-size: 13px; font-weight: 600; cursor: pointer; user-select: none;">
                    ⚙️ Flota Secundaria en Reserva (Bot 2, 3 y 4 en espera)
                </summary>
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; margin-top: 12px;">
                    ${secondaryBots.map(b => {
                        const col = botColors[b.instanceId] || '#7e57c2';
                        return `
                            <div style="background: #16242c; border: 1px solid #202c33; border-radius: 8px; padding: 12px; opacity: 0.8;">
                                <div style="display: flex; justify-content: space-between; align-items: center;">
                                    <span style="font-weight: 600; color: ${col}; font-size: 12px;">${b.instanceId.toUpperCase()}</span>
                                    <span style="font-size: 10px; color: #8696a0;">${b.status.toUpperCase()}</span>
                                </div>
                                <div style="font-size: 11px; color: #666; margin-top: 4px;">Instancia en pausa</div>
                            </div>
                        `;
                    }).join('')}
                </div>
            </details>
        `;
    }

    container.innerHTML = html;
}
async function fetchBotHistory() {
    try {
        const res = await fetchAPI('/api/stats/history');
        const data = await res.json();
        if (data.success) {
            const tbody = getEl('botHistoryTableBody');
            if (!tbody) return;

            if (!data.history || data.history.length === 0) {
                tbody.innerHTML = '<tr><td colspan="4" style="padding: 20px; text-align: center; color: #666;">Sin datos históricos aún.</td></tr>';
                return;
            }

            tbody.innerHTML = data.history.map(h => {
                const numbersStr = h.numbers.length > 0 ? h.numbers.join(', ') : '<span style="color:#666">Ninguno</span>';
                const lastSeen = h.lastSeenAt ? new Date(h.lastSeenAt).toLocaleString() : 'N/A';

                // Formatear logs de desconexión (mostrar los últimos 2 motivos)
                const logsStr = h.disconnectionLogs && h.disconnectionLogs.length > 0
                    ? h.disconnectionLogs.slice(-2).map(l => `<div style="font-size:10px; color:#ff9800;">• ${l.reason} (${new Date(l.timestamp).toLocaleDateString()})</div>`).join('')
                    : '<span style="color:#666; font-size:10px;">Sin registros</span>';

                return `
                    <tr style="border-top: 1px solid #2f3b43;">
                        <td style="padding: 15px; font-weight: bold; color: #00a884;">${h.instanceId.toUpperCase()}</td>
                        <td style="padding: 15px;">
                            <span style="background: ${h.logoutCount > 5 ? '#f44336' : '#202c33'}; padding: 4px 8px; border-radius: 4px;">
                                ${h.logoutCount}
                            </span>
                        </td>
                        <td style="padding: 15px; font-weight: bold;">${h.totalMessages || 0}</td>
                        <td style="padding: 15px; font-size: 11px; font-family: monospace; max-width: 200px; word-break: break-all;">
                            ${numbersStr}
                        </td>
                        <td style="padding: 15px;">${logsStr}</td>
                        <td style="padding: 15px; font-size: 11px; color: #8696a0;">${lastSeen}</td>
                    </tr>
                `;
            }).join('');
        }
    } catch (e) { console.error('Error fetching bot history:', e); }
}

async function fetchBotList() {
    try {
        const res = await fetchAPI('/bots/list');
        const data = await res.json();
        console.log('📋 fetchBotList response:', data);

        if (data.success && Array.isArray(data.bots) && data.bots.length > 0) {
            console.log('📋 Bots detectados:', data.bots.map(b => `${b.instanceId}:${b.status}`).join(', '));
            // Actualizar map
            data.bots.forEach(b => {
                if (b.instanceId) {
                    const current = currentState.bots.get(b.instanceId) || {};
                    currentState.bots.set(b.instanceId, { ...current, status: b.status, wid: b.wid, qr: b.qr });
                }
            });
            renderBotControls();
            updateBotFilters();
        } else {
            console.warn('⚠️ Respuesta de bots vacía o inválida, usando fallback');
            renderBotControls();
        }
    } catch (e) {
        console.error("❌ Error en fetchBotList:", e);
        renderBotControls();
    }
}

// --- BOT STATISTICS ---
let botStatsData = null;
let countdownInterval = null;

async function fetchBotStats() {
    try {
        const response = await fetchAPI('/stats/bots');
        const data = await response.json();
        if (data.success) {
            botStatsData = data.stats;
            renderBotStats();
            startCountdown();
        }
    } catch (e) { console.error('Error fetching bot stats:', e); }
}

function renderBotStats() {
    if (!botStatsData) return;

    // Update time counter
    updateTimeDisplay();

    // Update pending/queued/active counts
    const pending = getEl('pendingLeadsCount');
    const queued = getEl('queuedLeadsCount');
    const active = getEl('activeBotsCount');
    if (pending) pending.textContent = botStatsData.estimated.pendingLeads;
    if (queued) queued.textContent = botStatsData.estimated.queuedLeads;
    if (active) active.textContent = botStatsData.estimated.activeBots;

    // Render bot cards
    const grid = getEl('botStatsGrid');
    if (grid) {
        grid.innerHTML = '';

        // Get all bots from currentState.bots
        const allBots = Array.from(currentState.bots.keys()).sort();
        const botColors = { 'bot_1': '#00a884', 'bot_2': '#7e57c2', 'bot_3': '#ff9800' };

        allBots.forEach(botId => {
            const botData = botStatsData.bots.find(b => b.instanceId === botId) || { total: 0, today: 0, failed: 0 };
            const leadsData = botStatsData.leadsByBot.find(l => l.instanceId === botId) || { count: 0 };
            const color = botColors[botId] || '#00bcd4';
            const botStatus = currentState.bots.get(botId);
            const isActive = botStatus?.status === 'ready';

            grid.insertAdjacentHTML('beforeend', `
                <div class="bot-stat-card" style="background: #111b21; border: 1px solid ${color}40; border-radius: 12px; padding: 20px; position: relative; overflow: hidden;">
                    <div style="position: absolute; top: 0; right: 0; width: 80px; height: 80px; background: ${color}15; border-radius: 0 0 0 100%;"></div>
                    <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 15px;">
                        <div style="width: 10px; height: 10px; border-radius: 50%; background: ${isActive ? '#25d366' : '#888'}; box-shadow: ${isActive ? '0 0 8px #25d366' : 'none'};"></div>
                        <h4 style="color: ${color}; font-size: 16px; font-weight: 600; margin: 0;">${botId.toUpperCase().replace('_', ' ')}</h4>
                        <span style="font-size: 11px; color: #8696a0; margin-left: auto;">${isActive ? 'Activo' : 'Inactivo'}</span>
                    </div>
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 15px;">
                        <div>
                            <div style="font-size: 28px; font-weight: 700; color: #fff;">${botData.today}</div>
                            <div style="font-size: 11px; color: #8696a0;">Hoy <span id="${botId}TodayIndicator"></span></div>
                        </div>
                        <div>
                            <div style="font-size: 28px; font-weight: 700; color: #8696a0;">${botData.total}</div>
                            <div style="font-size: 11px; color: #8696a0;">Total</div>
                        </div>
                    </div>
                    <div style="margin-top: 12px; padding-top: 12px; border-top: 1px solid #2f3b43; display: flex; justify-content: space-between; font-size: 12px;">
                        <span style="color: #8696a0;">Leads contactados:</span>
                        <span style="color: ${color}; font-weight: 600;">${leadsData.count}</span>
                    </div>
                    ${botData.failed > 0 ? `<div style="margin-top: 8px; font-size: 11px; color: #f44336;">⚠ ${botData.failed} fallidos</div>` : ''}
                </div>
            `);
        });
    }

    // Render rejection stats
    const rej = botStatsData.rejections;
    const totalRej = getEl('totalRejections'); if (totalRej) totalRej.textContent = rej.total;
    const rejBounced = getEl('rejPhoneBounced'); if (rejBounced) rejBounced.textContent = rej.byType.phoneBounced;
    const rejInvalid = getEl('rejPhoneInvalid'); if (rejInvalid) rejInvalid.textContent = rej.byType.phoneInvalid;
    const rejNoWA = getEl('rejNoWhatsApp'); if (rejNoWA) rejNoWA.textContent = rej.byType.noWhatsApp;
    const rejWeb = getEl('rejWithWebsite'); if (rejWeb) rejWeb.textContent = rej.byType.withWebsite;

    // Render rejection reasons list
    const reasonsList = getEl('rejectionReasonsList');
    if (reasonsList && rej.reasons?.length > 0) {
        reasonsList.innerHTML = rej.reasons.slice(0, 5).map(r => `
            <div style="display: flex; justify-content: space-between; padding: 8px 12px; background: #1a2e38; border-radius: 6px; margin-bottom: 6px; font-size: 12px;">
                <span style="color: #8696a0;">${r.reason}</span>
                <span style="color: #fff; font-weight: 600;">${r.count}</span>
            </div>
        `).join('');
    }
}

function updateTimeDisplay() {
    if (!botStatsData) return;
    const counter = getEl('timeCounterDisplay');
    if (!counter) return;

    const est = botStatsData.estimated;
    const h = String(est.hours).padStart(2, '0');
    const m = String(est.minutes).padStart(2, '0');
    const s = String(est.seconds).padStart(2, '0');
    counter.textContent = `${h}:${m}:${s}`;
}

function startCountdown() {
    // Clear any existing interval
    if (countdownInterval) clearInterval(countdownInterval);

    // Update every second (visual countdown)
    countdownInterval = setInterval(() => {
        if (!botStatsData || !botStatsData.estimated) return;
        const est = botStatsData.estimated;

        // Decrease by 1 second
        if (est.totalSeconds > 0) {
            est.totalSeconds--;
            est.hours = Math.floor(est.totalSeconds / 3600);
            est.minutes = Math.floor((est.totalSeconds % 3600) / 60);
            est.seconds = est.totalSeconds % 60;
            updateTimeDisplay();
        }
    }, 1000);
}

function updateScraperUI() {
    const badge = getEl('scraperStatusBadge');
    const card = getEl('scraperStatusCard');
    const label = getEl('activeScraperLabel');
    const count = getEl('scraperCount');
    const lastKeyword = getEl('scraperLastKeyword');

    if (!currentState.scrapers || currentState.scrapers.length === 0) {
        if (badge) {
            badge.className = 'scraper-badge offline';
            badge.textContent = 'Scraper: Inactivo';
            badge.style.background = '#222';
            badge.style.color = '#fff';
        }
        if (card) card.style.borderColor = '#444';
        if (label) label.textContent = 'Scraper: Inactivo';
        if (count) count.textContent = '0 activos';
        return;
    }

    const first = currentState.scrapers[0][1];
    if (badge) {
        badge.className = 'scraper-badge online';
        badge.textContent = 'Scraper: ACTIVO';
        badge.style.background = '#00a884';
        badge.style.color = '#fff';
    }
    if (card) card.style.borderColor = '#00a884';
    if (label) label.textContent = 'Scraper: ACTIVO';
    if (count) count.textContent = `${currentState.scrapers.length} instancia(s)`;
    if (lastKeyword) lastKeyword.textContent = `Buscando: ${first.keyword || '...'}`;
}

function renderActivityLog(stats) {
    const activity = getEl('activityList');
    if (!activity) return;
    const time = new Date().toLocaleTimeString();
    activity.innerHTML = `
        <li style="padding:10px; border-bottom:1px solid #1f2c33; color: #d1d7db; font-size:13px;">
            <span style="color:#00a884; font-weight:bold;">${time}</span> - Salud del sistema: OK. ${stats.pending_leads} leads en cola.
        </li>
    `;
}

// (Console functions appendConsoleLog, toggleConsole, and clearAllConsoles removed here; defined at end of file)

// --- SETTINGS ---
async function fetchBotConfig() {
    try {
        const res = await fetchAPI('/bot/config');
        const data = await res.json();
        if (data.success && data.config) {
            const dMin = getEl('cfgDelayMin'); if (dMin) dMin.value = data.config.delays?.min || 45;
            const dMax = getEl('cfgDelayMax'); if (dMax) dMax.value = data.config.delays?.max || 90;
            const aMod = getEl('cfgAiModel'); if (aMod) aMod.value = data.config.ai?.model || 'gemini-1.5-flash';
            const sPro = getEl('cfgSystemPrompt'); if (sPro) sPro.value = data.config.ai?.systemPrompt || '';
            const mLea = getEl('cfgMaxLeads'); if (mLea) mLea.value = data.config.sequences?.maxMessagesPerDay || 200;
            const cOff = getEl('cfgCoolOff'); if (cOff) cOff.value = data.config.sequences?.coolOffPeriod || 15;
        }
    } catch (e) { console.error("Error al cargar config:", e); }
}

function setupSettingsListeners() {
    const saveBtn = getEl('saveConfigBtn');
    if (!saveBtn) return;

    saveBtn.addEventListener('click', async () => {
        const settings = {
            delays: {
                min: parseInt(getEl('cfgDelayMin').value),
                max: parseInt(getEl('cfgDelayMax').value)
            },
            ai: {
                model: getEl('cfgAiModel').value,
                systemPrompt: getEl('cfgSystemPrompt').value
            },
            sequences: {
                maxMessagesPerDay: parseInt(getEl('cfgMaxLeads').value),
                coolOffPeriod: parseInt(getEl('cfgCoolOff').value)
            }
        };

        try {
            const res = await fetchAPI('/bot/config', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ settings })
            });
            const data = await res.json();
            if (data.success) alert("🚀 Configuración guardada y enviada a toda la flota!");
        } catch (e) { alert("Error guardando settings"); }
    });
}

// --- UTILITIES FOR CHAT & PROFILES ---
function getInitials(name) {
    if (!name) return '??';
    const clean = name.replace(/[^a-zA-Z0-9\s]/g, '').trim();
    if (!clean) return name.slice(-2).toUpperCase() || 'WA';
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
        return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return clean.substring(0, 2).toUpperCase();
}

function getAvatarGradient(str) {
    const gradients = [
        'linear-gradient(135deg, #00bfa5 0%, #00796b 100%)',
        'linear-gradient(135deg, #8b5cf6 0%, #6d28d9 100%)',
        'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)',
        'linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%)',
        'linear-gradient(135deg, #ec4899 0%, #be185d 100%)',
        'linear-gradient(135deg, #10b981 0%, #047857 100%)',
        'linear-gradient(135deg, #06b6d4 0%, #0891b2 100%)',
        'linear-gradient(135deg, #f43f5e 0%, #e11d48 100%)'
    ];
    let hash = 0;
    const s = String(str || 'nexte');
    for (let i = 0; i < s.length; i++) {
        hash = s.charCodeAt(i) + ((hash << 5) - hash);
    }
    const index = Math.abs(hash) % gradients.length;
    return gradients[index];
}

function formatPhoneDisplay(phone) {
    if (!phone) return '';
    const clean = String(phone).replace(/\D/g, '');
    if (clean.startsWith('549') && clean.length >= 12) {
        return `+54 9 ${clean.slice(3, 5)} ${clean.slice(5, 9)}-${clean.slice(9)}`;
    }
    if (clean.startsWith('54') && clean.length >= 10) {
        return `+54 ${clean.slice(2, 4)} ${clean.slice(4, 8)}-${clean.slice(8)}`;
    }
    return `+${clean}`;
}

function isOutboundMsg(msg) {
    if (!msg) return false;
    if (msg.direction === 'inbound' || msg.type === 'client_reply') return false;
    if (msg.fromMe === true || msg.fromMe === 'true') return true;
    if (msg.from === 'me' || msg.sender === 'me' || msg.direction === 'outbound') return true;
    if (msg.metadata?.manual || msg.metadata?.fromMe === true) return true;
    if (msg.type === 'oferta_servicio' || msg.type === 'respuesta_automatica' || msg.type === 'mensaje_manual' || msg.type === 'verificacion') return true;
    if (msg.messageNumber && Number(msg.messageNumber) > 0) return true;
    if (msg.botInstance && msg.type !== 'chat' && msg.type !== 'client_reply' && msg.direction !== 'inbound') return true;
    return false;
}

// --- CHATS & BUSINESS INTELLIGENCE ---
async function fetchConversations() {
    try {
        // Corregir mensajes existentes con sentido invertido y LIDs de forma silenciosa
        fetchAPI('/fix-message-directions', { method: 'POST' }).catch(() => {});
        fetchAPI('/fix-lid-messages', { method: 'POST' }).catch(() => {});

        const response = await fetchAPI(`/conversations?limit=500`);
        const data = await response.json();
        if (data.success) {
            processConversations(data.data);
            renderChatList();
            if (currentState.activeChatPhone) {
                renderMessages(currentState.activeChatPhone);
                loadAndRenderActiveChatControls(currentState.activeChatPhone);
            }
        }
    } catch (e) { console.error('Error fetching conversations:', e); }
}

function processConversations(messages) {
    const newConvs = {};
    messages.forEach(msg => {
        let lead = (msg.leadId && typeof msg.leadId === 'object') ? msg.leadId : null;
        
        let rawPhone = String(msg.phone || '').replace('@c.us', '').replace(/\D/g, '');
        if (!rawPhone) return;

        // Si no vino leadId poblado, buscar en lista de leads por coincidencia de sufijo
        if (!lead && currentState.leads && Array.isArray(currentState.leads)) {
            const suffix = rawPhone.length >= 8 ? rawPhone.slice(-8) : rawPhone;
            lead = currentState.leads.find(l => {
                if (!l.phone) return false;
                const lDigits = String(l.phone).replace(/\D/g, '');
                return lDigits.endsWith(suffix) || rawPhone.endsWith(lDigits.slice(-8));
            }) || null;
        }

        // Teléfono canónico (preferir el del lead si está disponible)
        const canonicalPhone = (lead && lead.phone) ? String(lead.phone).replace(/\D/g, '') : rawPhone;

        // Nombre a mostrar (Negocio real si existe, o leadName válido no-numérico)
        let displayName = (lead && (lead.name || lead.businessName)) || (msg.leadName && !/^\+?\d{10,}$/.test(msg.leadName.trim()) ? msg.leadName : '');
        
        // Si no hay nombre y es un número largo LID, formatear o buscar por instancia
        if (!displayName || /^\+?\d{10,}$/.test(displayName.trim())) {
            if (lead && (lead.name || lead.businessName)) {
                displayName = lead.name || lead.businessName;
            } else {
                displayName = formatPhoneDisplay(canonicalPhone);
            }
        }

        if (!newConvs[canonicalPhone]) {
            newConvs[canonicalPhone] = { 
                phone: canonicalPhone,
                rawPhone: msg.phone,
                name: displayName, 
                messages: [], 
                lastMessage: '', 
                lastTime: null, 
                instanceId: msg.instanceId || 'bot_1',
                lead: lead
            };
        } else {
            if (!newConvs[canonicalPhone].lead && lead) {
                newConvs[canonicalPhone].lead = lead;
                newConvs[canonicalPhone].phone = canonicalPhone;
                if (lead.name || lead.businessName) newConvs[canonicalPhone].name = lead.name || lead.businessName;
            }
            if (lead && (lead.name || lead.businessName) && (!newConvs[canonicalPhone].name || /^\+?\d{10,}$/.test(newConvs[canonicalPhone].name))) {
                newConvs[canonicalPhone].name = lead.name || lead.businessName;
            }
        }
        newConvs[canonicalPhone].messages.push(msg);
    });

    Object.values(newConvs).forEach(chat => {
        chat.messages.sort((a, b) => new Date(a.sentAt || a.timestamp) - new Date(b.sentAt || b.timestamp));
        const last = chat.messages[chat.messages.length - 1];
        chat.lastMessage = last.content || '';
        chat.lastTime = last.sentAt || last.timestamp || new Date();
        chat.instanceId = last.instanceId || chat.instanceId;
    });

    currentState.conversations = newConvs;
}

function renderChatList() {
    const list = getEl('chatList'); if (!list) return;
    list.innerHTML = '';
    let chats = Object.values(currentState.conversations || {});
    
    if (currentState.filter && currentState.filter !== 'all') {
        chats = chats.filter(c => c.instanceId === currentState.filter);
    }

    if (currentState.statusFilter && currentState.statusFilter !== 'all') {
        const sf = currentState.statusFilter;
        if (sf === 'interested') {
            chats = chats.filter(c => c.lead?.status === 'interested' || c.lead?.aiIntent === 'interest' || c.lead?.aiIntent === 'question');
        } else if (sf === 'replied') {
            chats = chats.filter(c => c.messages.some(m => !isOutboundMsg(m)));
        } else if (sf === 'manual') {
            chats = chats.filter(c => c.lead?.botPaused === true || c.lead?.manualIntervention === true);
        }
    }

    const sInput = getEl('searchInput');
    if (sInput && sInput.value) {
        const term = sInput.value.toLowerCase().trim();
        chats = chats.filter(c => (c.name && c.name.toLowerCase().includes(term)) || (c.phone && c.phone.includes(term)));
    }

    if (chats.length === 0) {
        list.innerHTML = '<div style="padding: 30px; text-align: center; color: #8696a0; font-size: 13px;">No se encontraron conversaciones.</div>';
        return;
    }

    chats.sort((a, b) => new Date(b.lastTime) - new Date(a.lastTime));
    
    const botColors = { 'bot_1': '#00a884', 'bot_2': '#7e57c2', 'bot_3': '#ff9800', 'bot_4': '#2196f3' };

    chats.forEach(chat => {
        const isActive = currentState.activeChatPhone === chat.phone ? 'active' : '';
        const time = new Date(chat.lastTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const initials = getInitials(chat.name);
        const bgGradient = getAvatarGradient(chat.name || chat.phone);
        const botId = chat.instanceId || 'bot_1';
        const botColor = botColors[botId] || '#00a884';
        const shortBotName = botId.replace('bot_', 'B').toUpperCase();
        
        const lead = chat.lead;
        let aiBadge = '';
        let tagPills = '';
        
        if (lead) {
            aiBadge = getAiIntentBadge(lead);
            if (aiBadge) aiBadge = aiBadge.replace('margin-top: 4px;', 'margin-top: 0;');

            if (lead.botPaused || lead.manualIntervention) {
                tagPills += `<span style="background: rgba(255, 152, 0, 0.2); color: #ff9800; font-size: 9px; padding: 1px 4px; border-radius: 3px; font-weight: 700;">⏸️ Manual</span>`;
            }
            if (lead.tags && Array.isArray(lead.tags) && lead.tags.length > 0) {
                tagPills += `<span style="background: rgba(83, 189, 235, 0.15); color: #53bdeb; font-size: 9px; padding: 1px 4px; border-radius: 3px;" title="Etiquetas: ${lead.tags.join(', ')}">🏷️ ${lead.tags[0]}</span>`;
            }
        }

        list.insertAdjacentHTML('beforeend', `
            <div class="chat-item ${isActive}" data-phone="${chat.phone}">
                <div class="avatar-circle" style="background: ${bgGradient};">
                    ${initials}
                </div>
                <div class="chat-item-content">
                    <div class="chat-row-1">
                        <span class="chat-name" title="${chat.name}">${chat.name}</span>
                        <span class="chat-time">${time}</span>
                    </div>
                    <div class="chat-row-2">
                        <div style="display: flex; align-items: center; gap: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 80%;">
                            ${aiBadge}
                            ${tagPills}
                            <span class="chat-last-msg">${chat.lastMessage || 'Conversación iniciada'}</span>
                        </div>
                        <span class="bot-badge" style="background: ${botColor}; font-size: 9.5px; padding: 2px 6px; border-radius: 4px; flex-shrink: 0;">${shortBotName}</span>
                    </div>
                </div>
            </div>`);
    });

    document.querySelectorAll('.chat-item').forEach(item => {
        item.addEventListener('click', () => openChat(item.dataset.phone));
    });
}

async function openChat(phone) {
    currentState.activeChatPhone = phone; 
    renderChatList();
    
    const chat = currentState.conversations[phone];
    if (!chat) return;

    const es = getEl('emptyState');
    if (es) es.classList.add('hidden');
    
    const acc = getEl('activeChatContainer');
    if (acc) acc.classList.remove('hidden');

    // Header Setup
    const initialsEl = getEl('activeChatAvatarInitials');
    if (initialsEl) {
        initialsEl.textContent = getInitials(chat.name);
        getEl('activeChatAvatarWrapper').style.background = getAvatarGradient(chat.name || phone);
    }

    const cn = getEl('activeChatName');
    if (cn) cn.textContent = chat.name || 'Sin nombre';

    const cp = getEl('activeChatPhoneChip');
    if (cp) cp.textContent = formatPhoneDisplay(chat.phone);

    const botId = chat.instanceId || 'bot_1';
    const botColors = { 'bot_1': '#00a884', 'bot_2': '#7e57c2', 'bot_3': '#ff9800', 'bot_4': '#2196f3' };
    const badge = getEl('activeChatBotBadge');
    if (badge) {
        badge.textContent = botId.replace('_', ' ').toUpperCase();
        badge.style.background = botColors[botId] || '#00a884';
    }

    // Render messages & Controls
    renderMessages(phone);
    await loadAndRenderActiveChatControls(phone);
    loadCopilotSuggestion(false);
}

async function loadAndRenderActiveChatControls(phone) {
    let lead = currentState.conversations[phone]?.lead;
    try {
        const res = await fetchAPI(`/lead/by-phone/${encodeURIComponent(phone)}`);
        const data = await res.json();
        if (data.success && data.lead) {
            lead = data.lead;
            if (currentState.conversations[phone]) {
                currentState.conversations[phone].lead = lead;
                if (lead.name && (!currentState.conversations[phone].name || currentState.conversations[phone].name === phone)) {
                    currentState.conversations[phone].name = lead.name;
                    if (getEl('activeChatName')) getEl('activeChatName').textContent = lead.name;
                }
            }
        }
    } catch (e) {
        console.warn('Error fetching lead data for active chat:', e);
    }

    renderActiveChatControls(lead);
    renderLeadProfilePanel(lead, currentState.conversations[phone]);
}

function renderActiveChatControls(lead) {
    const isPaused = lead ? (lead.botPaused === true || lead.manualIntervention === true) : false;
    const btnToggle = getEl('btnToggleBotIA');
    const txtToggle = getEl('toggleBotIAText');
    const banner = getEl('chatManualNoticeBanner');
    const catChip = getEl('activeChatCategoryText');
    const statusChip = getEl('activeChatStatusChip');

    if (btnToggle && txtToggle) {
        if (isPaused) {
            btnToggle.style.background = '#ff9800';
            btnToggle.style.color = '#111';
            txtToggle.textContent = 'IA: PAUSADA';
        } else {
            btnToggle.style.background = '#00a884';
            btnToggle.style.color = '#fff';
            txtToggle.textContent = 'IA: ACTIVA';
        }
    }

    if (banner) {
        banner.style.display = isPaused ? 'flex' : 'none';
    }

    if (catChip) {
        catChip.textContent = (lead && (lead.category || lead.keyword)) ? (lead.category || lead.keyword) : 'Lead de Prospección';
    }

    if (statusChip && lead) {
        const statusMap = {
            'pending': { label: 'Pendiente', color: '#8696a0' },
            'queued': { label: 'En Cola', color: '#ff9800' },
            'contacted': { label: 'Contactado', color: '#00a884' },
            'interested': { label: 'Interesado ⭐', color: '#25d366' },
            'not_interested': { label: 'No Interesado', color: '#ef5350' }
        };
        const st = statusMap[lead.status] || { label: lead.status || 'Contactado', color: '#00a884' };
        statusChip.textContent = st.label;
        statusChip.style.color = st.color;
        statusChip.style.background = `${st.color}20`;
    }
}

// 🏢 RENDER BUSINESS PROFILE & CAMPAIGN STATS PANEL (RIGHT DRAWER)
function renderLeadProfilePanel(lead, chat) {
    const container = getEl('profilePanelContent');
    if (!container) return;

    if (!lead && !chat) {
        container.innerHTML = '<div class="profile-placeholder">Selecciona un chat para ver los detalles.</div>';
        return;
    }

    const businessName = lead?.name || lead?.businessName || chat?.name || 'Negocio';
    const phone = lead?.phone || chat?.phone || '';
    const formattedPhone = formatPhoneDisplay(phone);
    const category = lead?.category || lead?.keyword || 'Sin rubro específico';
    const address = lead?.address || lead?.location || 'Ubicación no especificada';
    const rating = lead?.rating ? `⭐ <b>${lead.rating}</b> (${lead.reviewCount || 0} opiniones)` : 'Sin opiniones registradas';
    const botId = (lead?.assignedToInstance || chat?.instanceId || 'bot_1').replace('_', ' ').toUpperCase();
    
    // Total messages & Sequence progress
    const messagesCount = (chat?.messages && chat.messages.length) || lead?.messagesSent || 0;
    const sequenceSentCount = Math.min(messagesCount, 4);
    const sequencePct = Math.round((sequenceSentCount / 4) * 100);

    // AI Generated Flag
    const isAiGenerated = lead?.customSequencePrompt || lead?.aiMessageVariants ? '✨ Sí (ChatGPT 4o-mini)' : '✨ Sí (ChatGPT Prospección)';

    // Web Audit Data
    let webAuditHtml = '<div style="color: #8696a0; font-size: 12px;">Sin sitio web detectado</div>';
    if (lead?.website) {
        const url = lead.website.startsWith('http') ? lead.website : 'https://' + lead.website;
        const audit = lead.webAudit || {};
        webAuditHtml = `
            <div style="margin-bottom: 8px;">
                <a href="${url}" target="_blank" style="color: #53bdeb; font-weight: 600; text-decoration: none; font-size: 13px; display: inline-flex; align-items: center; gap: 4px;">
                    <span class="material-icons" style="font-size: 14px;">open_in_new</span> ${lead.website}
                </a>
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px;">
                <span style="font-size: 10px; padding: 2px 6px; border-radius: 4px; background: ${audit.cms ? '#7e57c225' : '#333'}; color: ${audit.cms ? '#b39ddb' : '#888'};">CMS: ${audit.cms || 'Desconocido'}</span>
                <span style="font-size: 10px; padding: 2px 6px; border-radius: 4px; background: ${audit.hasGA4 ? '#25d36625' : '#ef535025'}; color: ${audit.hasGA4 ? '#25d366' : '#ef5350'};">GA4: ${audit.hasGA4 ? 'SÍ' : 'NO'}</span>
                <span style="font-size: 10px; padding: 2px 6px; border-radius: 4px; background: ${audit.hasMetaPixel ? '#25d36625' : '#ef535025'}; color: ${audit.hasMetaPixel ? '#25d366' : '#ef5350'};">Meta Pixel: ${audit.hasMetaPixel ? 'SÍ' : 'NO'}</span>
                <span style="font-size: 10px; padding: 2px 6px; border-radius: 4px; background: ${audit.hasWhatsAppWidget ? '#25d36625' : '#ff980025'}; color: ${audit.hasWhatsAppWidget ? '#25d366' : '#ff9800'};">Botón WA: ${audit.hasWhatsAppWidget ? 'SÍ' : 'NO'}</span>
            </div>
        `;
    }

    // Customer Response Box (Filtrar solo respuestas REALES del cliente)
    let responseHtml = '<div style="color: #8696a0; font-size: 12px; font-style: italic;">Sin respuesta del cliente aún.</div>';
    const incomingMsgs = (chat?.messages || []).filter(m => !isOutboundMsg(m));

    if (lead?.whatsappResponse && lead.whatsappResponse.trim() && !lead.whatsappResponse.includes('En Nexte nos adaptamos') && !lead.whatsappResponse.includes('OPCIÓN A') && !lead.whatsappResponse.includes('OPCIÓN B')) {
        responseHtml = `<div class="profile-quote-box">"${lead.whatsappResponse}"</div>`;
    } else if (incomingMsgs.length > 0) {
        const lastInbound = incomingMsgs[incomingMsgs.length - 1];
        responseHtml = `<div class="profile-quote-box">"${lastInbound.content}"</div>`;
    }

    // CRM Tags pills
    const tags = (lead?.tags && Array.isArray(lead.tags)) ? lead.tags : [];
    let tagsHtml = tags.map(t => `
        <span style="background: rgba(83, 189, 235, 0.15); color: #53bdeb; border: 1px solid rgba(83, 189, 235, 0.3); padding: 2px 8px; border-radius: 12px; font-size: 11px; display: inline-flex; align-items: center; gap: 4px;">
            🏷️ ${t}
            <button onclick="removeTagFromActiveChat('${t}')" style="background:none; border:none; color:#ef5350; cursor:pointer; font-size:12px;" title="Quitar">&times;</button>
        </span>
    `).join('');

    const cleanPhoneDigits = String(phone || '').replace(/\D/g, '');
    const mapsLink = lead?.mapsUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(businessName + ' ' + address)}`;

    container.innerHTML = `
        <!-- 1. CARD: DATOS DEL NEGOCIO -->
        <div class="profile-card">
            <div class="profile-card-header">
                <h4><span class="material-icons" style="font-size: 14px;">storefront</span> Información Comercial</h4>
            </div>
            <div class="profile-info-row">
                <span class="profile-info-label">Nombre del Negocio</span>
                <div class="profile-info-value" style="font-weight: 700; font-size: 15px; color: #fff;">${businessName}</div>
            </div>
            <div class="profile-info-row">
                <span class="profile-info-label">Teléfono / WhatsApp</span>
                <div class="profile-info-value" style="font-family: 'JetBrains Mono', monospace; color: #00bfa5;">${formattedPhone}</div>
            </div>
            <div class="profile-info-row">
                <span class="profile-info-label">Rubro / Categoría</span>
                <div class="profile-info-value">${category}</div>
            </div>
            <div class="profile-info-row">
                <span class="profile-info-label">Dirección & Zona</span>
                <div class="profile-info-value">${address}</div>
            </div>
            <div class="profile-info-row">
                <span class="profile-info-label">Reputación Google Maps</span>
                <div class="profile-info-value">${rating}</div>
            </div>
        </div>

        <!-- 2. CARD: ESTADÍSTICAS DE ENVÍO & IA -->
        <div class="profile-card">
            <div class="profile-card-header">
                <h4><span class="material-icons" style="font-size: 14px;">auto_awesome</span> Prospección & IA</h4>
            </div>
            <div class="profile-stat-grid">
                <div class="profile-stat-box">
                    <div class="profile-stat-val" style="color: #00a884;">${botId}</div>
                    <div class="profile-stat-lbl">Bot Asignado</div>
                </div>
                <div class="profile-stat-box">
                    <div class="profile-stat-val" style="color: #38bdf8;">${sequenceSentCount}/4</div>
                    <div class="profile-stat-lbl">Msjs Secuencia</div>
                </div>
            </div>
            <div style="margin-top: 10px;">
                <div style="display:flex; justify-content:space-between; font-size:10px; color:#8696a0; margin-bottom:3px;">
                    <span>Progreso Secuencia:</span>
                    <span>${sequencePct}%</span>
                </div>
                <div style="background: #111b21; height: 6px; border-radius: 3px; overflow: hidden;">
                    <div style="background: #00a884; width: ${sequencePct}%; height: 100%;"></div>
                </div>
            </div>
            <div class="profile-info-row" style="margin-top: 10px;">
                <span class="profile-info-label">Generación de Mensajes</span>
                <div class="profile-info-value" style="color: #25d366; font-weight: 600;">${isAiGenerated}</div>
            </div>
            <div class="profile-info-row">
                <span class="profile-info-label">Última Respuesta del Cliente</span>
                ${responseHtml}
            </div>
            ${lead?.aiIntent ? `
            <div class="profile-info-row">
                <span class="profile-info-label">Intención Detectada por IA</span>
                <div style="display: flex; align-items: center; gap: 6px; margin-top: 4px;">
                    ${getAiIntentBadge(lead)}
                    ${lead.aiConfidence ? `<span style="font-size: 11px; color: #8696a0;">(${(lead.aiConfidence*100).toFixed(0)}% certeza)</span>` : ''}
                </div>
            </div>
            ` : ''}
        </div>

        <!-- CARD: DOSSIER ESTRATÉGICO (AGENTES 2 & 3) -->
        <div class="profile-card" style="border-left: 3px solid #00bfa5;">
            <div class="profile-card-header">
                <h4><span class="material-icons" style="font-size: 14px; color: #00bfa5;">psychology</span> Dossier Estratégico</h4>
                ${lead?._id ? `
                    <button onclick="analyzeSingleLeadDossier('${lead._id}')" style="background:#7e57c225; border:1px solid #7e57c2; color:#b39ddb; font-size:10px; font-weight:600; padding:2px 6px; border-radius:4px; cursor:pointer;" title="Re-analizar dolores y propuesta con IA">
                        ⚡ Actualizar
                    </button>
                ` : ''}
            </div>
            ${lead?.dossier && lead.dossier.primaryPain ? `
                <div class="profile-info-row">
                    <span class="profile-info-label">Solución Recomendada</span>
                    <div class="profile-info-value" style="color: #00bfa5; font-weight: 700;">
                        ${lead.dossier.targetServiceLabel || lead.dossier.targetService}
                    </div>
                </div>
                <div class="profile-info-row">
                    <span class="profile-info-label">Dolor / Fricción Detectada</span>
                    <div class="profile-info-value" style="color: #fff; font-size: 12px;">
                        ⚠️ ${lead.dossier.primaryPain}
                    </div>
                </div>
                <div class="profile-info-row">
                    <span class="profile-info-label">Gancho de Apertura</span>
                    <div style="color: #e9edef; font-size: 11px; font-style: italic; background: rgba(0,0,0,0.2); padding: 6px; border-radius: 4px; border-left: 2px solid #00bfa5; margin-top: 3px;">
                        "${lead.dossier.consultativeHook}"
                    </div>
                </div>
                ${lead.dossier.suggestedOffer ? `
                <div class="profile-info-row">
                    <span class="profile-info-label">Oferta Sugerida</span>
                    <div class="profile-info-value" style="color: #25d366; font-size: 12px; font-weight: 600;">
                        ${lead.dossier.suggestedOffer}
                    </div>
                </div>
                ` : ''}
                ${lead?._id ? `
                <button onclick="openSequencePreview('${lead._id}')" class="profile-action-btn" style="margin-top: 8px; background: linear-gradient(90deg, rgba(0,168,132,0.3), rgba(126,87,194,0.3)); border: 1px solid rgba(0,168,132,0.4); color: #fff;">
                    <span class="material-icons" style="font-size: 14px;">auto_awesome</span> Previsualizar Secuencia IA
                </button>
                ` : ''}
            ` : `
                <div style="color: #8696a0; font-size: 12px; font-style: italic; text-align: center; padding: 6px;">
                    Sin diagnóstico previo.
                    ${lead?._id ? `
                    <div style="margin-top: 6px;">
                        <button onclick="analyzeSingleLeadDossier('${lead._id}')" style="background:#00a884; border:none; color:#fff; border-radius:4px; padding:3px 10px; font-size:11px; cursor:pointer;">
                            ⚡ Analizar con IA
                        </button>
                    </div>
                    ` : ''}
                </div>
            `}
        </div>

        <!-- 3. CARD: AUDITORÍA WEB -->
        <div class="profile-card">
            <div class="profile-card-header">
                <h4><span class="material-icons" style="font-size: 14px;">language</span> Auditoría Técnica Web</h4>
                <button onclick="triggerBulkWebAudit()" style="background:#202c33; border:1px solid #2f3b43; color:#53bdeb; font-size:10px; font-weight:600; padding:2px 6px; border-radius:4px; cursor:pointer;" title="Re-auditar todos los sitios web en base de datos">Re-auditar Todos</button>
            </div>
            ${webAuditHtml}
            ${lead?._id ? `
                <button onclick="triggerManualWebAudit('${lead._id}')" class="profile-action-btn" id="btnAuditWebActiveChat" style="margin-top: 10px;">
                    <span class="material-icons" style="font-size: 14px;">search</span> Re-auditar Código Web
                </button>
            ` : ''}
        </div>

        <!-- 4. CARD: ETIQUETAS & CONTROL -->
        <div class="profile-card">
            <div class="profile-card-header">
                <h4><span class="material-icons" style="font-size: 14px;">label</span> Etiquetas CRM</h4>
                <button onclick="promptAddTagToActiveChat()" style="background:#202c33; border:1px solid #2f3b43; color:#00a884; font-size:11px; font-weight:700; padding:2px 8px; border-radius:4px; cursor:pointer;">+ Agregar</button>
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 5px; min-height: 24px;">
                ${tagsHtml || '<span style="color: #666; font-size: 11px;">Sin etiquetas asignadas.</span>'}
            </div>
        </div>

        <!-- 5. ACCIONES RÁPIDAS OPERADOR -->
        <div style="margin-top: 4px; display: flex; flex-direction: column; gap: 8px;">
            <button onclick="toggleActiveChatBotIA()" class="profile-action-btn" style="${(lead?.botPaused || lead?.manualIntervention) ? 'background: rgba(255, 152, 0, 0.15); color: #ff9800; border-color: rgba(255, 152, 0, 0.4); font-weight: 700;' : 'background: rgba(0, 168, 132, 0.15); color: #00a884; border-color: rgba(0, 168, 132, 0.4); font-weight: 700;'}">
                <span class="material-icons" style="font-size: 16px;">${(lead?.botPaused || lead?.manualIntervention) ? 'play_circle' : 'pause_circle'}</span> ${(lead?.botPaused || lead?.manualIntervention) ? 'Reactivar IA para este Chat' : 'Pausar IA para este Chat'}
            </button>
            ${cleanPhoneDigits ? `
                <a href="https://web.whatsapp.com/send?phone=${cleanPhoneDigits}" target="_blank" class="profile-action-btn whatsapp">
                    <span class="material-icons" style="font-size: 16px;">chat</span> Abrir en WhatsApp Web
                </a>
            ` : ''}
            <a href="${mapsLink}" target="_blank" class="profile-action-btn">
                <span class="material-icons" style="font-size: 16px;">place</span> Ver en Google Maps
            </a>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
                <button onclick="updateLeadStatusFromChat('interested')" class="profile-action-btn" style="color: #25d366; border-color: rgba(37, 211, 102, 0.3);">
                    👍 Interesado
                </button>
                <button onclick="updateLeadStatusFromChat('not_interested')" class="profile-action-btn" style="color: #ef5350; border-color: rgba(239, 83, 80, 0.3);">
                    👎 No Interesado
                </button>
            </div>
        </div>
    `;
}

function toggleLeadProfilePanel(forceState) {
    const panel = getEl('chatProfilePanel');
    const btn = getEl('btnToggleProfilePanel');
    if (!panel) return;

    if (forceState !== undefined) {
        if (forceState) {
            panel.classList.remove('collapsed');
            if (btn) btn.classList.add('active');
        } else {
            panel.classList.add('collapsed');
            if (btn) btn.classList.remove('active');
        }
    } else {
        panel.classList.toggle('collapsed');
        if (btn) btn.classList.toggle('active');
    }
}

async function updateLeadStatusFromChat(newStatus) {
    const phone = currentState.activeChatPhone;
    if (!phone) return;
    try {
        const res = await fetchAPI(`/lead/by-phone/${encodeURIComponent(phone)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: newStatus })
        });
        const data = await res.json();
        if (data.success && data.lead) {
            if (currentState.conversations[phone]) {
                currentState.conversations[phone].lead = data.lead;
            }
            renderActiveChatControls(data.lead);
            renderLeadProfilePanel(data.lead, currentState.conversations[phone]);
            renderChatList();
        }
    } catch (e) {
        console.error('Error updating lead status:', e);
    }
}

async function toggleActiveChatBotIA(forceEnable = false) {
    const phone = currentState.activeChatPhone;
    if (!phone) return;

    let lead = currentState.conversations[phone]?.lead;
    const currentlyPaused = lead ? (lead.botPaused === true || lead.manualIntervention === true) : false;
    const newPaused = forceEnable ? false : !currentlyPaused;

    try {
        const res = await fetchAPI(`/lead/by-phone/${encodeURIComponent(phone)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                botPaused: newPaused,
                manualIntervention: newPaused ? true : false
            })
        });
        const data = await res.json();
        if (data.success && data.lead) {
            if (currentState.conversations[phone]) {
                currentState.conversations[phone].lead = data.lead;
            }
            renderActiveChatControls(data.lead);
            renderLeadProfilePanel(data.lead, currentState.conversations[phone]);
            renderChatList();
        }
    } catch (e) {
        console.error('Error toggling bot IA:', e);
    }
}

async function promptAddTagToActiveChat() {
    const phone = currentState.activeChatPhone;
    if (!phone) return;

    const tag = prompt('Ingresá una etiqueta (Ej: Cliente, En Seguimiento, No Responder, Cotizado):');
    if (!tag || !tag.trim()) return;

    const cleanTag = tag.trim();
    let lead = currentState.conversations[phone]?.lead;
    const currentTags = (lead && Array.isArray(lead.tags)) ? [...lead.tags] : [];

    if (!currentTags.includes(cleanTag)) {
        currentTags.push(cleanTag);
        try {
            const res = await fetchAPI(`/lead/by-phone/${encodeURIComponent(phone)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tags: currentTags })
            });
            const data = await res.json();
            if (data.success && data.lead) {
                if (currentState.conversations[phone]) {
                    currentState.conversations[phone].lead = data.lead;
                }
                renderActiveChatControls(data.lead);
                renderLeadProfilePanel(data.lead, currentState.conversations[phone]);
                renderChatList();
            }
        } catch (e) {
            console.error('Error adding tag:', e);
        }
    }
}

async function removeTagFromActiveChat(tagToRemove) {
    const phone = currentState.activeChatPhone;
    if (!phone) return;

    let lead = currentState.conversations[phone]?.lead;
    const currentTags = (lead && Array.isArray(lead.tags)) ? [...lead.tags] : [];
    const updatedTags = currentTags.filter(t => t !== tagToRemove);

    try {
        const res = await fetchAPI(`/lead/by-phone/${encodeURIComponent(phone)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tags: updatedTags })
        });
        const data = await res.json();
        if (data.success && data.lead) {
            if (currentState.conversations[phone]) {
                currentState.conversations[phone].lead = data.lead;
            }
            renderActiveChatControls(data.lead);
            renderLeadProfilePanel(data.lead, currentState.conversations[phone]);
            renderChatList();
        }
    } catch (e) {
        console.error('Error removing tag:', e);
    }
}

function renderMessages(phone) {
    const container = getEl('messagesContainer'); if (!container) return;
    const chat = currentState.conversations[phone]; if (!chat) return;
    container.innerHTML = '';

    chat.messages.forEach(msg => {
        const isOutbound = isOutboundMsg(msg);
        const time = new Date(msg.sentAt || msg.timestamp || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

        let ticksHtml = '';
        if (isOutbound) {
            const status = msg.status || 'sent';
            if (status === 'sent') {
                ticksHtml = '<span class="material-icons" style="font-size:13px; color:#8696a0;">done</span>';
            } else if (status === 'delivered') {
                ticksHtml = '<span class="material-icons" style="font-size:13px; color:#8696a0;">done_all</span>';
            } else if (status === 'read') {
                ticksHtml = '<span class="material-icons" style="font-size:13px; color:#53bdeb;">done_all</span>';
            } else if (status === 'failed') {
                ticksHtml = '<span class="material-icons" style="font-size:13px; color:#ef5350;">error_outline</span>';
            }
        }

        container.insertAdjacentHTML('beforeend', `
            <div class="message-bubble ${isOutbound ? 'out' : 'in'}">
                <span class="msg-text">${msg.content}</span>
                <div class="msg-meta">
                    <span class="msg-time">${time}</span>
                    ${ticksHtml}
                </div>
            </div>
        `);
    });
    container.scrollTop = container.scrollHeight;
}

function setupChatListeners() {
    const sInput = getEl('searchInput'); if (sInput) sInput.addEventListener('input', renderChatList);
    const chatInput = getEl('chatInput');
    const sendBtn = getEl('sendMessageBtn');

    const handleSend = async () => {
        if (!chatInput) return;
        const text = chatInput.value.trim(); if (!text || !currentState.activeChatPhone) return;
        const phone = currentState.activeChatPhone;
        const chat = currentState.conversations[phone];

        socket.emit('command_bot', { 
            instanceId: chat?.instanceId || 'bot_1', 
            command: 'send_whatsapp_message', 
            payload: { phone: phone, message: text } 
        });

        // Auto-pause AI on manual message
        try {
            await fetchAPI(`/lead/by-phone/${encodeURIComponent(phone)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    botPaused: true,
                    manualIntervention: true
                })
            });
            if (chat && chat.lead) {
                chat.lead.botPaused = true;
                chat.lead.manualIntervention = true;
                renderActiveChatControls(chat.lead);
                renderLeadProfilePanel(chat.lead, chat);
                renderChatList();
            }
        } catch (e) {
            console.error('Error auto-pausing bot on manual message:', e);
        }

        chatInput.value = '';
    };

    if (sendBtn) sendBtn.addEventListener('click', handleSend);
    if (chatInput) chatInput.addEventListener('keypress', (e) => { if (e.key === 'Enter') handleSend(); });

    document.querySelectorAll('#chatBotFilters .filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#chatBotFilters .filter-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active'); 
            currentState.filter = btn.dataset.filter; 
            renderChatList();
        });
    });

    document.querySelectorAll('#chatStatusFilters .filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#chatStatusFilters .filter-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentState.statusFilter = btn.dataset.statusFilter;
            renderChatList();
        });
    });
}

function insertChatSnippet(snippetType) {
    const input = getEl('chatInput');
    if (!input) return;

    const snippets = {
        natoh_portfolio: "Te comparto el portfolio oficial de NatoH Systems donde podés ver nuestros desarrollos de software a medida, sistemas de gestión, turneros y agentes de IA en funcionamiento: https://natohsystems.com y https://nextemarketing.com. ¿Querés que te muestre cómo lo adaptamos a tu negocio?",
        erp_custom: "En NatoH Systems (https://natohsystems.com) desarrollamos Sistemas de Gestión a Medida (Stock, Pedidos Mayoristas, Cotizadores, Logística y CRM) junto con Agentes IA en WhatsApp que cotizan las 24 hs. El sistema llave en mano está en promo a $350.000 en 2 pagos (50% al iniciar y 50% contra entrega). ¿Hacemos una breve llamada de 5 minutos para ver qué módulos necesitan?",
        demo_web: "Te comparto ejemplos reales de sitios web corporativos y sistemas de alta conversión que desarrollamos en NatoH Systems & Nexte: https://natohsystems.com y https://nextemarketing.com. ¿Querés que armemos un modelo para tu marca?",
        demo_bot: "Nuestro Agente de IA NatoH atiende 24/7 en WhatsApp, responde consultas al instante, cotiza, toma turnos y filtra clientes listos para comprar. El valor en promo es de $180.000 (precio regular $350.000) en 2 pagos. ¿Te gustaría probar una demo en vivo?",
        tarifario: "Te resumo nuestras soluciones NatoH Systems (https://natohsystems.com) en promo 2026:\n⚙️ Sistema a Medida (ERP / Stock / Turnero / Carta QR): $350.000\n🤖 Agente IA WhatsApp 24/7: $180.000\n🌐 Web Corporativa / E-Commerce: $250.000\n📍 SEO Google Maps: $150.000\n🎁 Combo Integral: $690.000 (Se abona 50% al iniciar y 50% contra entrega).\n¿Cuál se adapta mejor a lo que buscás?",
        llamada: "¿Te parece que coordinemos una breve llamada de 5 minutos o videollamada para mostrarte el sistema en pantalla sin compromiso? Decime qué día y horario te queda cómodo.",
        turnero: "El Sistema de Gestión & Turnos Online de NatoH Systems permite administrar agendas por profesional, enviar recordatorios automáticos por WhatsApp y reducir un 40% las inasistencias. Está en promo a $350.000 en 2 pagos. ¿Querés ver cómo funciona?",
        gastro: "Para gastronomía implementamos Carta Digital QR + Sistema de Pedidos directos a WhatsApp con 0% de comisión. El cliente arma su pedido y te llega listo con el total calculado. Está en promo a $350.000 (pago único en 2 veces). ¿Te muestro una demo interactiva?"
    };

    const text = snippets[snippetType];
    if (text) {
        input.value = text;
        input.focus();
    }
}

function playInterestedLeadSound() {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
        osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15); // A5
        gain.gain.setValueAtTime(0.15, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.3);
    } catch (e) {}
}

function showInterestedLeadNotification(leadName, messageText) {
    if ("Notification" in window) {
        if (Notification.permission === "granted") {
            new Notification(`⭐ LEAD INTERESADO: ${leadName}`, {
                body: messageText || "Un cliente ha mostrado interés en la propuesta.",
                icon: "favicon.ico"
            });
        } else if (Notification.permission !== "denied") {
            Notification.requestPermission();
        }
    }
}

function updateBotFilters() {
    const container = getEl('chatBotFilters');
    if (!container) return;

    const currentFilter = currentState.filter || 'all';
    let html = `<button class="filter-btn ${currentFilter === 'all' ? 'active' : ''}" data-filter="all">Todos</button>`;
    const botIds = Array.from(currentState.bots.keys()).sort();

    botIds.forEach(id => {
        const shortId = id.includes('_') ? id.split('_')[1].toUpperCase() : id.toUpperCase();
        html += `<button class="filter-btn ${currentFilter === id ? 'active' : ''}" data-filter="${id}">B${shortId}</button>`;
    });

    container.innerHTML = html;

    container.querySelectorAll('.filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            container.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentState.filter = btn.dataset.filter;
            renderChatList();
        });
    });
}

function handleIncomingRealtimeMessage(data) {
    const { from, to, body, content, sentAt, timestamp, instanceId, fromMe, leadName } = data;
    const msgContent = body || content || '';
    const msgTime = sentAt || timestamp || new Date();

    let phone;
    if (fromMe === true || from === 'me') {
        phone = (to || '').split('@')[0].replace(/\D/g, '');
    } else {
        phone = (from || '').split('@')[0].replace(/\D/g, '');
    }

    if (!phone) return;

    if (!currentState.conversations[phone]) {
        fetchConversations();
        return;
    }

    const chat = currentState.conversations[phone];
    const isDuplicate = chat.messages.some(m =>
        m.content === msgContent &&
        Math.abs(new Date(m.sentAt) - new Date(msgTime)) < 2000
    );

    if (isDuplicate) return;

    chat.messages.push({
        phone,
        content: msgContent,
        sentAt: msgTime,
        fromMe: fromMe === true || from === 'me',
        instanceId: instanceId || chat.instanceId,
        leadName: leadName || chat.name
    });

    chat.lastMessage = msgContent;
    chat.lastTime = msgTime;
    if (instanceId) chat.instanceId = instanceId;

    // Alerta sonora y push si es mensaje entrante del cliente con interés
    if (fromMe !== true && from !== 'me') {
        const isInterest = chat.lead?.status === 'interested' || data.aiIntent === 'interest' || data.aiIntent === 'question';
        if (isInterest) {
            playInterestedLeadSound();
            showInterestedLeadNotification(chat.name || leadName || 'Cliente', msgContent);
        }
    }

    if (currentState.activeChatPhone === phone) {
        renderMessages(phone);
        loadAndRenderActiveChatControls(phone);
        if (fromMe !== true && from !== 'me') {
            loadCopilotSuggestion(true);
        }
    }
    renderChatList();
}

function renderBotControls() {
    const grid = getEl('botControlGrid'); if (!grid) return;
    grid.innerHTML = '';

    // Obtener todos los bots de currentState.bots
    let botIds = Array.from(currentState.bots.keys()).sort();

    // FALLBACK: Si la lista está vacía, usar los predefinidos (para que no desaparezcan)
    if (botIds.length === 0) {
        botIds = ['bot_1', 'bot_2', 'bot_3'];
        // Rellenar estado dummy para que no falle
        botIds.forEach(id => {
            if (!currentState.bots.has(id)) {
                currentState.bots.set(id, { status: 'not_running' });
            }
        });
    }

    const botColors = { 'bot': '#00a884', 'bot_1': '#00a884', 'bot_2': '#7e57c2', 'bot_3': '#ff9800' };

    botIds.forEach(id => {
        const bot = currentState.bots.get(id) || { status: 'not_running' };
        const color = botColors[id] || '#00bcd4';
        const card = document.createElement('div');
        card.className = `qr-card bot-${bot.status}`;
        card.style.borderColor = color + '40';
        card.style.position = 'relative';
        
        if (bot.status === 'not_running' || !bot.status) {
            card.style.opacity = '0.55';
            card.style.transition = 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)';
            card.setAttribute('onmouseover', "this.style.opacity='1';");
            card.setAttribute('onmouseout', "this.style.opacity='0.55';");
        }

        // Manejar alias: bot -> Bot 1
        const displayName = id === 'bot' ? 'Bot 1' : `Bot ${id.replace('bot_', '')}`;

        let statusHtml = '', actionHtml = '', statusColor = '#888';

        // Lógica de estados mejorada
        if (bot.status === 'not_running' || !bot.status) {
            statusColor = '#888';
            statusHtml = `<span class="status-dot" style="background:${statusColor}"></span> Inactivo`;
            actionHtml = `
                <button class="action-btn start-btn" onclick="startBotProcess('${id}')" style="background: ${color}; color: white; border: none; width: 100%; padding: 10px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px;">
                    <span class="material-icons">play_arrow</span> INICIAR INSTANCIA
                </button>
            `;
        } else if (bot.status === 'offline') {
            statusColor = '#f44336';
            statusHtml = `<span class="status-dot" style="background:${statusColor}"></span> Fuera de línea`;
            actionHtml = `
                <button class="action-btn start-btn" onclick="startBotProcess('${id}')">REINICIAR</button>
                <button class="action-btn stop-btn" style="margin-top: 8px;" onclick="stopBotProcess('${id}')">DETENER PM2</button>
            `;
        } else if (bot.status === 'starting') {
            statusColor = '#2196f3';
            statusHtml = `<span class="status-dot" style="background:${statusColor}; animation: pulse 1s infinite;"></span> Iniciando...`;
            actionHtml = `
                <div style="text-align: center; color: #888; padding: 15px;">
                    <span class="material-icons rotating" style="font-size: 32px; color: ${color};">sync</span>
                    <p style="margin-top: 10px;">Esperando conexión del bot...</p>
                    <p style="font-size: 11px; opacity: 0.7;">El QR aparecerá cuando el bot se conecte</p>
                </div>
                <button class="action-btn stop-btn" style="margin-top: 8px;" onclick="stopBotProcess('${id}')">CANCELAR</button>
            `;
        } else if (bot.status === 'online') {
            statusColor = '#ff9800';
            statusHtml = `<span class="status-dot" style="background:${statusColor}"></span> Listo (Sin sesión)`;
            actionHtml = `
                <button id="btn_gen_qr_${id}" class="action-btn start-btn" onclick="requestBotQR('${id}')" style="background: ${color}; color: white; border: none; width: 100%; padding: 10px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px; font-weight: 600;">
                    <span class="material-icons">qr_code_scanner</span> GENERAR CÓDIGO QR
                </button>
                <button class="action-btn stop-btn" style="margin-top: 8px; width: 100%;" onclick="stopBotProcess('${id}')">DETENER</button>
            `;
        } else if (bot.status === 'qr_required') {
            statusColor = '#ff9800';
            statusHtml = `<span class="status-dot" style="background:${statusColor}"></span> Escanea el QR`;
            actionHtml = `
                <div class="qr-display-card" style="background: #ffffff; padding: 15px; border-radius: 12px; margin-bottom: 12px; display: flex; flex-direction: column; align-items: center; justify-content: center;">
                    <div id="qr_canvas_${id}" style="display: flex; justify-content: center; margin-bottom: 8px;"></div>
                    <img id="qr_img_${id}" src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(bot.qr || '')}" style="width: 180px; height: 180px; display: none;" alt="Código QR WhatsApp">
                    <p style="color: #202c33; font-size: 11px; font-weight: 600; margin-top: 6px; text-align: center;">Escaneá desde WhatsApp > Dispositivos vinculados</p>
                </div>
                <div style="display: flex; gap: 8px;">
                    <button class="action-btn" onclick="requestBotQR('${id}')" style="background: #202c33; border: 1px solid #2f3b43; color: #53bdeb; font-size: 11px; padding: 8px; flex: 1; border-radius: 6px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;">
                        <span class="material-icons" style="font-size: 14px;">sync</span> Regenerar
                    </button>
                    <button class="action-btn stop-btn" onclick="sendCommand('${id}', 'stop_bot')" style="flex: 1; padding: 8px; font-size: 11px;">
                        CANCELAR
                    </button>
                </div>
            `;
            setTimeout(() => {
                const canvasEl = document.getElementById(`qr_canvas_${id}`);
                const imgEl = document.getElementById(`qr_img_${id}`);
                if (canvasEl && bot.qr) {
                    canvasEl.innerHTML = '';
                    if (typeof QRCode !== 'undefined') {
                        try {
                            new QRCode(canvasEl, {
                                text: bot.qr,
                                width: 180,
                                height: 180,
                                colorDark: '#000000',
                                colorLight: '#ffffff',
                                correctLevel: QRCode.CorrectLevel.M
                            });
                        } catch (e) {
                            if (imgEl) imgEl.style.display = 'block';
                        }
                    } else if (imgEl) {
                        imgEl.style.display = 'block';
                    }
                }
            }, 60);
        } else if (bot.status === 'authenticated') {
            statusColor = '#25d366';
            statusHtml = `<span class="status-dot" style="background:${statusColor}"></span> QR Escaneado (Sincronizando...)`;
            actionHtml = `
                <div class="qr-waiting" style="text-align: center; padding: 20px; color: #25d366;">
                    <span class="material-icons rotating" style="font-size: 32px; color: #25d366;">verified</span>
                    <p style="margin-top: 10px; font-weight: 600;">¡Código QR vinculado!</p>
                    <p style="font-size: 11px; opacity: 0.8; color: #8696a0;">Cargando chats de WhatsApp Web (5-15 seg)...</p>
                </div>
            `;
        } else if (bot.status === 'ready') {
            statusColor = '#25d366';
            statusHtml = `<span class="status-dot" style="background:${statusColor}; box-shadow: 0 0 8px ${statusColor};"></span> Operativo`;
            
            const limits = bot.limits || { processed: 0, max: 50 };
            const limitPct = Math.round((limits.processed / limits.max) * 100);

            let sleepText = 'Activo';
            let sleepColor = '#25d366';
            if (bot.statusInfo) {
                if (bot.statusInfo.outsideHours) {
                    sleepText = '🌙 Fuera de horario';
                    sleepColor = '#ff9800';
                } else if (bot.statusInfo.sleepMode) {
                    sleepText = '💤 Suspendido temporal';
                    sleepColor = '#2196f3';
                }
            }

            let batteryHtml = '';
            if (bot.battery) {
                const battIcon = bot.battery.plugged ? 'battery_charging_full' : (bot.battery.level > 80 ? 'battery_full' : (bot.battery.level > 30 ? 'battery_3_bar' : 'battery_alert'));
                const battColor = bot.battery.level > 20 ? '#25d366' : '#f44336';
                batteryHtml = `
                    <div style="display: flex; align-items: center; justify-content: space-between; font-size: 11px; color: #8696a0; margin-top: 4px;">
                        <span style="display: flex; align-items: center; gap: 4px;">
                            <span class="material-icons" style="font-size: 14px; color: ${battColor};">${battIcon}</span>
                            Batería:
                        </span>
                        <span style="font-weight: 600; color: #fff;">${bot.battery.level}% ${bot.battery.plugged ? '⚡' : ''}</span>
                    </div>
                `;
            }

            let lastSentHtml = '';
            if (bot.lastSentInfo) {
                const cleanPhone = formatPhoneClean(bot.lastSentInfo.phone);
                const displayLeadName = bot.lastSentInfo.leadName || cleanPhone;
                lastSentHtml = `
                    <div style="display: flex; justify-content: space-between; font-size: 11px; color: #8696a0; margin-top: 6px; border-top: 1px solid #2f3b43; padding-top: 6px;">
                        <span>Último Envío:</span>
                        <span style="font-weight: 600; color: #53bdeb; text-align: right; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${displayLeadName} (${cleanPhone})">
                            ${displayLeadName} (${bot.lastSentInfo.time})
                        </span>
                    </div>
                `;
            } else {
                lastSentHtml = `
                    <div style="display: flex; justify-content: space-between; font-size: 11px; color: #8696a0; margin-top: 6px; border-top: 1px solid #2f3b43; padding-top: 6px;">
                        <span>Último Envío:</span>
                        <span style="font-weight: 400; color: #667781; text-align: right;">Pendiente</span>
                    </div>
                `;
            }

            let metricsHtml = `
                <div style="margin-top: 10px; text-align: left; background: #202c33; padding: 10px; border-radius: 6px; border: 1px solid #2f3b43; margin-bottom: 10px;">
                    <div style="display: flex; justify-content: space-between; font-size: 11px; color: #8696a0; margin-bottom: 4px;">
                        <span>Progreso Leads Hoy:</span>
                        <span style="font-weight: 600; color: #fff;">${limits.processed}/${limits.max}</span>
                    </div>
                    <div style="width: 100%; background: #111b21; height: 6px; border-radius: 3px; overflow: hidden; margin-bottom: 8px;">
                        <div style="background: #00a884; width: ${Math.min(limitPct, 100)}%; height: 100%;"></div>
                    </div>
                    ${batteryHtml}
                    <div style="display: flex; justify-content: space-between; font-size: 11px; color: #8696a0; margin-top: 4px;">
                        <span>Estado de Espera:</span>
                        <span style="font-weight: 600; color: ${sleepColor};">${sleepText}</span>
                    </div>
                    ${lastSentHtml}
                </div>
            `;

            actionHtml = `
                <div style="font-size:12px; color:#25d366; margin-bottom: 10px; text-align: center;">📱 ${bot.wid || 'Conectado'}</div>
                ${metricsHtml}
                <button class="action-btn stop-btn" style="width: 100%;" onclick="stopBotProcess('${id}')">DESCONECTAR & CERRAR</button>
            `;
        }

        // Botón de eliminar (esquina superior)
        const deleteBtn = (id !== 'bot_1') ? `
            <button onclick="event.stopPropagation(); deleteBotInstance('${id}')" style="position: absolute; top: 10px; right: 10px; background: none; border: none; color: #f44336; cursor: pointer; opacity: 0.6;" title="Eliminar bot">
                <span class="material-icons" style="font-size: 18px;">delete</span>
            </button>
        ` : '';

        card.innerHTML = `
            ${deleteBtn}
            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 15px;">
                <h3 style="margin: 0; color: ${color}; text-transform: uppercase;">${id.replace('_', ' ')}</h3>
                <div style="width: 8px; height: 8px; border-radius: 50%; background: ${statusColor};"></div>
            </div>
            <div class="qr-status" style="margin-bottom: 15px; text-align: center; font-weight: 600;">${statusHtml}</div>
            <div class="qr-actions" style="margin-top: auto;">${actionHtml}</div>
        `;
        grid.appendChild(card);
    });
}

async function startBotProcess(id, event) {
    if (event) event.preventDefault();

    // UI Modal para confirmar inicio
    const confirmed = await ui.modal.confirm(
        '¿Iniciar Bot?',
        `¿Deseas iniciar el proceso de ${id}? Esto conectará al sistema de leads.`,
        'info'
    );
    if (!confirmed) return;

    console.log(`🚀 [UI] Iniciando bot ${id}...`);

    try {
        const res = await fetchAPI(`/bot/${id}/start`, {
            method: 'POST'
        });
        const data = await res.json();
        console.log(`📬 [UI] Respuesta start ${id}:`, data);

        if (data.success) {
            console.log(`✅ [UI] Bot ${id} proceso iniciado - esperando conexión socket...`);
            // El estado se actualizará vía socket cuando el bot se conecte
            // Actualizar UI local inmediatamente con estado 'starting'
            const current = currentState.bots.get(id) || {};
            currentState.bots.set(id, { ...current, status: 'starting' });
            renderBotControls();

            // Mostrar alerta informativa pequeña o toast si existiera (opcional, por ahora modal success)
            // ui.modal.alert('Iniciando', `El ${id} se está iniciando. Por favor espera a que cambie a "Conectado".`, 'success');
        } else {
            console.error(`❌ [UI] Error iniciando ${id}:`, data.error || data.message);
            // Mostrar error en la UI en lugar de alert
            const current = currentState.bots.get(id) || {};
            currentState.bots.set(id, { ...current, status: 'not_running' });
            renderBotControls();
            ui.modal.alert('Error', `No se pudo iniciar el bot: ${data.message}`, 'error');
        }
    } catch (e) {
        console.error(`🚨 [UI] Error de red iniciando ${id}:`, e);
        ui.modal.alert('Error de Conexión', 'Fallo al conectar con el servidor', 'error');
    }
}

async function stopBotProcess(id, event) {
    if (event) event.preventDefault();

    const confirmed = await ui.modal.confirm(
        '¿Detener Bot?',
        `¿Estás seguro de que deseas detener el proceso de ${id}? El bot dejará de responder mensajes.`,
        'warning'
    );

    if (!confirmed) return;

    console.log(`⏹️ [UI] Deteniendo bot ${id}...`);

    try {
        const res = await fetchAPI(`/bot/${id}/stop`, {
            method: 'POST'
        });
        const data = await res.json();
        console.log(`📬 [UI] Respuesta stop ${id}:`, data);

        if (data.success) {
            ui.modal.alert('Bot Detenido', `El bot ${id} ha sido detenido correctamente.`, 'success');
            // Actualizar estado local
            const current = currentState.bots.get(id) || {};
            currentState.bots.set(id, { ...current, status: 'not_running' });
            renderBotControls();
        } else {
            console.error(`❌ [UI] Error deteniendo ${id}:`, data.error || data.message);
            ui.modal.alert('Error', `No se pudo detener el bot: ${data.message}`, 'error');
        }
    } catch (e) {
        console.error(`🚨 [UI] Error de red deteniendo ${id}:`, e);
        ui.modal.alert('Error de Conexión', 'No se pudo comunicar con el servidor', 'error');
    }
}

async function deleteBotInstance(id) {
    const confirmed = await ui.modal.confirm(
        '¿Eliminar Bot?',
        `⚠️ PELIGRO: Esto eliminará permanentemente la instancia ${id}, sus sesiones y archivos de configuración. ¿Continuar?`,
        'error'
    );

    if (!confirmed) return;

    console.log(`🗑️ [UI] Eliminando bot ${id}...`);
    try {
        const res = await fetchAPI(`/bot/${id}`, { method: 'DELETE' });
        const data = await res.json();
        console.log(`📬 [UI] Respuesta delete ${id}:`, data);
        if (data.success) {
            currentState.bots.delete(id);
            renderBotControls();
            updateBotFilters();
            ui.modal.alert('Eliminado', `La instancia ${id} fue eliminada.`, 'success');
        } else {
            console.error(`❌ [UI] Error eliminando ${id}:`, data.message);
            ui.modal.alert('Error', `No se pudo eliminar: ${data.message}`, 'error');
        }
    } catch (e) {
        console.error(`🚨 [UI] Error de red eliminando ${id}:`, e);
        ui.modal.alert('Error de Conexión', 'Fallo al conectar con el servidor', 'error');
    }
}

async function generateNewBot() {
    const btn = event?.currentTarget;
    const originalText = btn?.innerHTML || '';
    const confirmed = await ui.modal.confirm(
        '¿Generar Nueva Instancia?',
        'Esto creará una nueva carpeta de bot (ej. bot_4) y la preparará para conectar. ¿Deseas continuar?',
        'info'
    );

    if (!confirmed) return;

    console.log('🏗️ [UI] Generando nueva instancia de bot...');

    try {
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<span class="material-icons rotating" style="font-size:18px;">sync</span> Generando...`;
        }

        const response = await fetch(`${API_URL}/api/bot/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({})
        });

        const data = await response.json();
        console.log('📬 [UI] Respuesta generate bot:', data);

        if (data.success) {
            console.log(`✅ [UI] Nueva instancia '${data.bot?.instanceId || data.instanceId}' creada`);
            // Actualizar lista de bots inmediatamente
            await fetchBotList();
        } else {
            console.error(`❌ [UI] Error generando bot:`, data.message || data.error);
            ui.modal.alert('Error', `No se pudo generar el bot: ${data.message}`, 'error');
        }
    } catch (e) {
        console.error('🚨 [UI] Error de red generando bot:', e);
        ui.modal.alert('Error Fatal', 'Falló la solicitud al servidor', 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalText;
        }
    }
}

function sendCommand(instanceId, command, payload = {}) { 
    socket.emit('command_bot', { instanceId, command, payload }); 
}

async function requestBotQR(instanceId) {
    const btn = getEl(`btn_gen_qr_${instanceId}`);
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="material-icons rotating" style="font-size: 16px;">sync</span> Generando QR...';
    }

    // Actualizar estado local a 'starting' para que la UI responda de inmediato
    if (currentState.bots.has(instanceId)) {
        const bot = currentState.bots.get(instanceId);
        bot.status = 'starting';
        renderBotControls();
    }

    // Solicitar vía REST API (el backend envía un único comando start_bot al socket o levanta PM2 si está apagado)
    try {
        const res = await fetchAPI(`/api/bot/${instanceId}/generate-qr`, { method: 'POST' });
        const data = await res.json();
        if (data && data.qr) {
            const bot = currentState.bots.get(instanceId) || { id: instanceId };
            bot.status = 'qr_required';
            bot.qr = data.qr;
            currentState.bots.set(instanceId, bot);
            renderBotControls();
        }
    } catch (e) {
        console.warn('Fallback Socket request QR:', e);
        sendCommand(instanceId, 'start_bot');
    }
}
window.requestBotQR = requestBotQR;

async function triggerTestSequence() {
    const confirmed = await ui.modal.confirm(
        '🧪 Probar Secuencia IA',
        'Se generará un negocio aleatorio de prueba (como si fuese scrapeado de Google Maps) y se enviará la secuencia de 4 mensajes con ChatGPT al número de admin 5491126642674. ¿Deseas enviarla?',
        'info'
    );
    if (!confirmed) return;

    try {
        console.log('🧪 Enviando secuencia de prueba con IA...');
        const res = await fetchAPI('/bot/test-sequence', {
            method: 'POST',
            body: JSON.stringify({ targetPhone: '5491126642674' })
        });
        const data = await res.json();
        if (data.success) {
            ui.modal.alert('Prueba Lanzada', 'La secuencia de 4 mensajes de prueba con IA ha sido lanzada al número 5491126642674. Revisá tu WhatsApp en unos instantes.', 'success');
        } else {
            ui.modal.alert('Error', data.message || 'No se pudo iniciar la prueba', 'error');
        }
    } catch (e) {
        console.error('Error enviando secuencia de prueba:', e);
        ui.modal.alert('Error de Conexión', 'Fallo al conectar con el servidor', 'error');
    }
}

async function triggerManualWebAudit(leadId) {
    if (!leadId) {
        alert('No se encontró el ID del lead para auditar.');
        return;
    }
    try {
        const btn = getEl('btnAuditWebActiveChat') || getEl(`btnAuditWeb_${leadId}`);
        if (btn) btn.innerHTML = '<span class="material-icons rotating" style="font-size: 14px;">sync</span> Auditando...';

        const res = await fetchAPI(`/api/lead/${leadId}/audit-web`, { method: 'POST' });
        const data = await res.json();

        if (data.success && data.webAudit) {
            const phone = currentState.activeChatPhone;
            if (phone && currentState.conversations[phone]) {
                if (currentState.conversations[phone].lead) {
                    currentState.conversations[phone].lead.webAudit = data.webAudit;
                }
                renderLeadProfilePanel(currentState.conversations[phone].lead, currentState.conversations[phone]);
            }
            alert(`✅ Auditoría Web Completada:\n\n• CMS: ${data.webAudit.cms}\n• Botón WhatsApp: ${data.webAudit.hasWhatsAppWidget ? 'SÍ' : 'NO'}\n• GA4: ${data.webAudit.hasGA4 ? 'SÍ' : 'NO'}\n• Meta Pixel: ${data.webAudit.hasMetaPixel ? 'SÍ' : 'NO'}\n\nObservaciones:\n${(data.webAudit.insights || []).join('\n')}`);
            if (btn) btn.innerHTML = '<span class="material-icons" style="font-size: 14px;">search</span> Re-auditar Código Web';
        } else {
            alert('Error al auditar web: ' + (data.error || 'Desconocido'));
            if (btn) btn.innerHTML = '<span class="material-icons" style="font-size: 14px;">search</span> Re-auditar Código Web';
        }
    } catch (e) {
        console.error('Error auditando web:', e);
        alert('Fallo al conectar con el servidor para la auditoría web.');
    }
}

async function triggerBulkWebAudit() {
    if (!confirm('¿Deseas iniciar una re-auditoría automática en segundo plano para TODOS los negocios con sitio web?')) return;
    try {
        const res = await fetchAPI('/api/leads/re-audit-all', { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            alert(`🚀 ${data.message}`);
        } else {
            alert('Error: ' + (data.error || 'No se pudo iniciar'));
        }
    } catch (e) {
        alert('Error de conexión al iniciar re-auditoría masiva.');
    }
}

// --- LEADS PAGE ---
let currentLeadId = null;

async function fetchLeads() {
    try {
        const searchInput = getEl('leadSearchInput');
        const statusFilter = getEl('leadStatusFilter');
        const serviceFilter = getEl('leadServiceFilter');
        const priorityFilter = getEl('leadPriorityFilter');
        const sortFilter = getEl('leadSortFilter');

        const term = searchInput ? searchInput.value.trim() : '';
        const status = statusFilter ? statusFilter.value : '';
        const targetService = serviceFilter ? serviceFilter.value : '';
        const priorityTier = priorityFilter ? priorityFilter.value : '';
        const sortBy = sortFilter ? sortFilter.value : 'recent';

        const page = currentState.leadsPage || 1;
        const limit = 500;

        let url;
        try {
            const baseUrl = API_URL || window.location.origin;
            url = new URL('/api/json/leads', baseUrl.startsWith('http') ? baseUrl : window.location.origin + baseUrl);
        } catch (e) {
            console.error("Error construyendo URL:", e);
            url = new URL(window.location.origin + '/api/json/leads');
        }

        url.searchParams.append('page', page);
        url.searchParams.append('limit', limit);
        if (status) url.searchParams.append('status', status);
        if (targetService) url.searchParams.append('targetService', targetService);
        if (priorityTier) url.searchParams.append('priorityTier', priorityTier);
        if (sortBy) url.searchParams.append('sortBy', sortBy);
        if (term) url.searchParams.append('search', term);

        const response = await fetchAPI(url.toString());
        const data = await response.json();

        if (data.success) {
            currentState.leads = data.leads;
            currentState.leadsTotalCount = data.pagination.total;
            currentState.leadsTotalPages = data.pagination.totalPages;
            renderLeadsTable();
        }
    } catch (e) { console.error(e); }
}

function getAiIntentBadge(lead) {
    let intent = lead.aiIntent;
    if (!intent) {
        if (lead.status === 'interested') intent = 'interest';
        else if (lead.status === 'not_interested') intent = 'rejection';
        else if (lead.status === 'discarded') intent = 'anger';
        else if (lead.status === 'manual_review') intent = 'neutral';
    }

    if (!intent || lead.status === 'pending' || lead.status === 'queued') {
        return '';
    }

    const configs = {
        'interest': { bg: 'rgba(37, 211, 102, 0.15)', color: '#25d366', text: 'Interesado', icon: 'thumb_up' },
        'question': { bg: 'rgba(66, 165, 245, 0.15)', color: '#42a5f5', text: 'Consulta', icon: 'help_outline' },
        'neutral': { bg: 'rgba(134, 150, 160, 0.15)', color: '#8696a0', text: 'Neutro', icon: 'remove' },
        'rejection': { bg: 'rgba(244, 67, 54, 0.12)', color: '#ef5350', text: 'Rechazo', icon: 'thumb_down' },
        'anger': { bg: 'rgba(239, 83, 80, 0.25)', color: '#ef5350', text: 'Enojado', icon: 'warning' },
        'auto_reply': { bg: 'rgba(255, 152, 0, 0.15)', color: '#ff9800', text: 'Auto-Respuesta', icon: 'smart_toy' }
    };

    const conf = configs[intent] || configs['neutral'];
    return `
        <span class="ai-intent-badge" style="background: ${conf.bg}; color: ${conf.color}; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; border: 1px solid ${conf.color}25; margin-top: 4px;" title="${lead.aiReason || conf.text}">
            <span class="material-icons" style="font-size: 12px;">${conf.icon}</span> ${conf.text}
        </span>
    `;
}

function getLeadScoreBadge(lead) {
    const score = typeof lead.leadScore === 'number' ? lead.leadScore : 50;
    const tier = lead.priorityTier || (score >= 75 ? 'hot' : (score >= 50 ? 'warm' : 'cold'));
    const breakdownTitle = Array.isArray(lead.scoreBreakdown) && lead.scoreBreakdown.length > 0
        ? lead.scoreBreakdown.join(' | ')
        : `Score B2B NatoH Systems: ${score}/100`;

    if (tier === 'hot') {
        return `<span style="background: rgba(255, 152, 0, 0.2); color: #ffb74d; border: 1px solid rgba(255, 152, 0, 0.45); padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; display: inline-flex; align-items: center; gap: 2px;" title="${escapeHtml(breakdownTitle)}">🔥 ${score} pts</span>`;
    }
    if (tier === 'warm') {
        return `<span style="background: rgba(83, 189, 235, 0.15); color: #53bdeb; border: 1px solid rgba(83, 189, 235, 0.35); padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 600; display: inline-flex; align-items: center; gap: 2px;" title="${escapeHtml(breakdownTitle)}">⚡ ${score} pts</span>`;
    }
    return `<span style="background: rgba(134, 150, 160, 0.15); color: #8696a0; border: 1px solid rgba(134, 150, 160, 0.3); padding: 1px 6px; border-radius: 4px; font-size: 10px; display: inline-flex; align-items: center; gap: 2px;" title="${escapeHtml(breakdownTitle)}">${score} pts</span>`;
}

function getDossierBadge(lead) {
    const scoreBadge = getLeadScoreBadge(lead);
    if (!lead || !lead.dossier || !lead.dossier.targetService) {
        return `<div style="margin-top: 3px; display: flex; gap: 4px; align-items: center; flex-wrap: wrap;">${scoreBadge}</div>`;
    }
    const configs = {
        'software_custom_erp': { bg: 'rgba(171, 71, 188, 0.22)', color: '#ce93d8', text: '⚙️ ERP / Sistema a Medida' },
        'software_turnero': { bg: 'rgba(126, 87, 194, 0.2)', color: '#b39ddb', text: '📅 Turnos / Agenda' },
        'gastronomia_pedidos': { bg: 'rgba(255, 112, 67, 0.2)', color: '#ff8a65', text: '🍽️ Carta QR + Pedidos' },
        'web_express': { bg: 'rgba(37, 211, 102, 0.15)', color: '#25d366', text: '🌐 Web Express' },
        'rediseño_web': { bg: 'rgba(255, 152, 0, 0.15)', color: '#ff9800', text: '🎨 Rediseño Web' },
        'ecommerce': { bg: 'rgba(33, 150, 243, 0.15)', color: '#2196f3', text: '🛒 E-Commerce' },
        'ia_natoh': { bg: 'rgba(0, 168, 132, 0.15)', color: '#00a884', text: '🤖 Agente IA 24/7' }
    };
    const c = configs[lead.dossier.targetService] || { bg: 'rgba(255,255,255,0.08)', color: '#a0aec0', text: lead.dossier.targetServiceLabel || 'Dossier IA' };
    return `
        <div style="margin-top: 3px; display: flex; gap: 4px; align-items: center; flex-wrap: wrap;">
            ${scoreBadge}
            <span class="dossier-badge" style="background: ${c.bg}; color: ${c.color}; border: 1px solid ${c.color}35; padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 600; display: inline-flex; align-items: center; gap: 3px;" title="Dolor auditado: ${escapeHtml(lead.dossier.primaryPain || '')}">
                ${c.text}
            </span>
        </div>
    `;
}

function renderLeadsTable() {
    const body = getEl('leadsTableBody'); if (!body) return;
    const leads = currentState.leads || [];

    body.innerHTML = '';

    const statusColors = {
        'pending': { bg: '#2f3b43', color: '#8696a0', text: 'Pendiente' },
        'queued': { bg: '#ff980025', color: '#ff9800', text: 'En cola' },
        'contacted': { bg: '#00a88425', color: '#00a884', text: 'Contactado' },
        'interested': { bg: '#25d36625', color: '#25d366', text: 'Interesado' },
        'not_interested': { bg: '#f4433625', color: '#f44336', text: 'No interesado' },
        'completed': { bg: '#7e57c225', color: '#7e57c2', text: 'Completado' },
        'discarded': { bg: '#ef535020', color: '#ef5350', text: 'Descartado' }
    };

    leads.forEach(lead => {
        const st = statusColors[lead.status] || statusColors['pending'];
        const extPlat = lead.externalPlatform || lead.webAudit?.externalPlatform || '';
        const isSocialOnly = Boolean(lead.webAudit?.isSocialOnly || ['instagram', 'facebook', 'linktree', 'pedidosya', 'whatsapp_link'].includes(extPlat));
        const hasWeb = (lead.hasWebsite || lead.website) && !isSocialOnly;
        
        let webContent = '';
        if (isSocialOnly && lead.website) {
            const platLabels = {
                instagram: { icon: '📸', label: 'Solo IG', color: '#e1306c' },
                facebook: { icon: '👤', label: 'Solo FB', color: '#1877f2' },
                linktree: { icon: '🌳', label: 'Linktree', color: '#43e660' },
                pedidosya: { icon: '🛵', label: 'PedidosYa', color: '#ff3b5c' },
                whatsapp_link: { icon: '💬', label: 'Solo WA', color: '#25d366' }
            };
            const p = platLabels[extPlat] || { icon: '🔗', label: 'Red Social', color: '#ff9800' };
            webContent = `
                <div style="display: flex; flex-direction: column; gap: 3px; align-items: center;">
                    <a href="${lead.website.startsWith('http') ? lead.website : 'https://' + lead.website}" target="_blank" style="color:${p.color}; text-decoration:none; font-size:11px; font-weight:700;" onclick="event.stopPropagation();" title="No tiene web propia, redirige a ${p.label}">
                        ${p.icon} ${p.label}
                    </a>
                    <span style="font-size:9px; color:#ffb74d;">Sin Web Propia</span>
                </div>
            `;
        } else if (hasWeb && lead.website) {
            const hasFB = lead.pixelFacebook === true || lead.webAudit?.hasMetaPixel === true;
            const hasGG = lead.pixelGoogle === true || lead.webAudit?.hasGA4 === true;
            const hasWA = lead.webAudit?.hasWhatsAppWidget === true;
            const isAudited = lead.websiteValid !== undefined || Boolean(lead.webAudit?.auditedAt);
            
            const fbBadge = isAudited ? 
                `<span class="audit-pill ${hasFB ? 'has' : 'none'}" style="font-size: 9px; padding: 1px 4px; border-radius: 3px;" title="${hasFB ? 'Pixel de Facebook activo' : 'Sin Pixel de Facebook'}">FB</span>` :
                `<span class="audit-pill" style="font-size: 9px; padding: 1px 4px; border-radius: 3px; background: rgba(255,255,255,0.05); color:#666; border: 1px dashed rgba(255,255,255,0.1);" title="Auditoría pendiente">FB</span>`;
                
            const ggBadge = isAudited ?
                `<span class="audit-pill ${hasGG ? 'has' : 'none'}" style="font-size: 9px; padding: 1px 4px; border-radius: 3px;" title="${hasGG ? 'Google Analytics activo' : 'Sin Google Analytics'}">GG</span>` :
                `<span class="audit-pill" style="font-size: 9px; padding: 1px 4px; border-radius: 3px; background: rgba(255,255,255,0.05); color:#666; border: 1px dashed rgba(255,255,255,0.1);" title="Auditoría pendiente">GG</span>`;

            const waBadge = isAudited ?
                `<span class="audit-pill ${hasWA ? 'has' : 'none'}" style="font-size: 9px; padding: 1px 4px; border-radius: 3px;" title="${hasWA ? 'Botón WhatsApp en web' : 'Sin botón WhatsApp en web'}">WA</span>` : '';
            
            webContent = `
                <div style="display: flex; flex-direction: column; gap: 4px; align-items: center;">
                    <a href="${lead.website.startsWith('http') ? lead.website : 'http://' + lead.website}" target="_blank" style="color:#53bdeb; text-decoration:none; font-size:12px; display:flex; align-items:center; gap:2px;" onclick="event.stopPropagation();">
                        <span class="material-icons" style="font-size:13px;">language</span> Web
                    </a>
                    <div style="display: flex; gap: 3px;">
                        ${fbBadge}
                        ${ggBadge}
                        ${waBadge}
                    </div>
                </div>
            `;
        } else {
            webContent = `<span style="color:#25d366; font-size:11px; font-weight:600;">🎯 Sin Web</span>`;
        }

        const aiIntentBadge = getAiIntentBadge(lead);

        body.insertAdjacentHTML('beforeend', `
            <tr data-lead-id="${lead._id}" style="cursor: pointer; transition: background 0.2s;" onmouseover="this.style.background='#1a2e38'" onmouseout="this.style.background=''">
                <td style="font-weight:600; color:#fff;">
                    ${lead.name || 'Sin nombre'}
                    ${getDossierBadge(lead)}
                    ${lead.address ? `<div style="font-size:11px; color:#8696a0; margin-top:2px;">${lead.address.substring(0, 40)}${lead.address.length > 40 ? '...' : ''}</div>` : ''}
                </td>
                <td>${lead.phone || '-'}</td>
                <td style="color:#8696a0; font-size:12px;">${lead.location || '-'}</td>
                <td style="color:#8696a0; font-size:12px;">${lead.keyword || lead.category || '-'}</td>
                <td>
                    <div style="display: flex; flex-direction: column; gap: 4px; align-items: flex-start;">
                        <span style="background:${st.bg}; color:${st.color}; padding:3px 8px; border-radius:4px; font-size:11px; font-weight:600;">${st.text}</span>
                        ${aiIntentBadge}
                    </div>
                </td>
                <td style="text-align:center;">${webContent}</td>
                <td style="text-align:center; color:#8696a0;">${lead.messagesSent || 0}</td>
                <td>
                    <button onclick="event.stopPropagation(); prioritizeLeadInQueue('${lead._id}');" style="background:none; border:none; cursor:pointer;" title="⚡ Priorizar en Cola (Score 100)">
                        <span class="material-icons" style="color:#ff9800; font-size:18px;">bolt</span>
                    </button>
                    <button class="view-lead-btn" data-id="${lead._id}" style="background:none; border:none; cursor:pointer; margin-left:4px;" title="Ver Detalle">
                        <span class="material-icons" style="color:#8696a0; font-size:18px;">visibility</span>
                    </button>
                    <button class="preview-sequence-btn" data-id="${lead._id}" onclick="event.stopPropagation(); openSequencePreview('${lead._id}');" style="background:none; border:none; cursor:pointer; margin-left:4px;" title="Previsualizar 4 Mensajes IA">
                        <span class="material-icons" style="color:#00bfa5; font-size:18px;">auto_awesome</span>
                    </button>
                    <button class="delete-lead-btn" data-id="${lead._id}" style="background:none; border:none; cursor:pointer; margin-left:4px;" title="Eliminar">
                        <span class="material-icons" style="color:#f44336; font-size:18px;">delete</span>
                    </button>
                </td>
            </tr>
        `);
    });

    // Update count and pagination UI
    const countEl = getEl('leadsCount');
    if (countEl) countEl.textContent = `${currentState.leadsTotalCount} leads encontrados`;

    const prevPage = getEl('prevPage');
    const nextPage = getEl('nextPage');
    const pageInfo = getEl('pageInfo');

    if (prevPage) prevPage.disabled = currentState.leadsPage <= 1;
    if (nextPage) nextPage.disabled = currentState.leadsPage >= currentState.leadsTotalPages;
    if (pageInfo) pageInfo.textContent = `Página ${currentState.leadsPage} de ${currentState.leadsTotalPages || 1}`;
}

function setupLeadsListeners() {
    const lsi = getEl('leadSearchInput');
    const lsf = getEl('leadStatusFilter');
    const lsvf = getEl('leadServiceFilter');
    const lpf = getEl('leadPriorityFilter');
    const lsort = getEl('leadSortFilter');

    if (lsi) lsi.addEventListener('input', debounce(() => {
        currentState.leadsPage = 1;
        fetchLeads();
    }, 500));

    [lsf, lsvf, lpf, lsort].forEach(sel => {
        if (sel) sel.addEventListener('change', () => {
            currentState.leadsPage = 1;
            fetchLeads();
        });
    });
}

async function prioritizeLeadInQueue(leadId) {
    if (!leadId) return;
    try {
        const res = await fetchAPI(`/leads/${leadId}/prioritize`, { method: 'POST' });
        const data = await res.json();
        if (data.success && data.lead) {
            if (currentState.leads) {
                const idx = currentState.leads.findIndex(l => String(l._id) === String(leadId));
                if (idx !== -1) currentState.leads[idx] = data.lead;
            }
            renderLeadsTable();
            ui.modal.show(
                '⚡ Lead Priorizado al Tope',
                `El negocio "${data.lead.name}" ahora tiene Score 100 (🔥 HOT) y será contactado con máxima prioridad por el próximo bot disponible.`,
                'success',
                [{ text: 'Excelente', value: true, color: '#00a884' }]
            );
        }
    } catch (e) {
        console.error('Error priorizando lead:', e);
    }
}

function prioritizeCurrentModalLead() {
    if (currentLeadId) {
        prioritizeLeadInQueue(currentLeadId);
    }
}

function changePage(delta) {
    currentState.leadsPage += delta;
    if (currentState.leadsPage < 1) currentState.leadsPage = 1;
    if (currentState.leadsPage > currentState.leadsTotalPages) currentState.leadsPage = currentState.leadsTotalPages;
    fetchLeads();
}

async function deleteLeadFromList(leadId) {
    if (!confirm('¿Estás seguro de eliminar este lead?')) return;
    try {
        await fetch(`${API_URL}/api/lead/${leadId}`, { method: 'DELETE' });
        fetchLeads();
    } catch (e) { alert('Error: ' + e.message); }
}

function downloadLeadsJSON() {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(currentState.leads, null, 2));
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute("href", dataStr);
    downloadAnchorNode.setAttribute("download", `leads_page_${currentState.leadsPage}.json`);
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
}

function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

function openLeadModal(leadId) {
    // Asegurar que comparamos strings
    const lead = currentState.leads.find(l => String(l._id) === String(leadId));
    if (!lead) {
        console.error('Lead no encontrado para modal:', leadId);
        return;
    }

    currentLeadId = leadId;
    const modal = getEl('leadDetailModal');
    const nameEl = getEl('modalLeadName');
    const contentEl = getEl('modalLeadContent');

    if (nameEl) nameEl.textContent = lead.name || 'Sin nombre';

    const statusColors = {
        'pending': '#8696a0', 'queued': '#ff9800', 'contacted': '#00a884',
        'interested': '#25d366', 'not_interested': '#f44336', 'completed': '#7e57c2',
        'failed': '#f44336'
    };

    if (contentEl) {
        // Formatear reviews para mostrar texto si es array o string
        let reviewsHtml = '<span style="color:#666; font-style:italic;">Sin reseñas registradas</span>';
        if (lead.reviews) {
            if (Array.isArray(lead.reviews) && lead.reviews.length > 0) {
                reviewsHtml = `<ul style="padding-left:15px; margin:0;">${lead.reviews.map(r => `<li>"${r}"</li>`).join('')}</ul>`;
            } else if (typeof lead.reviews === 'string' && lead.reviews.length > 0) {
                reviewsHtml = lead.reviews;
            }
        }

        contentEl.innerHTML = `
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 20px;">
                <!-- COLUMNA 1: INFO PRINCIPAL -->
                <div>
                    <h4 style="color:#00a884; font-size:12px; margin-bottom:8px; border-bottom: 1px solid #2f3b43; padding-bottom:5px;">📋 INFORMACIÓN DEL NEGOCIO</h4>
                    <div style="background:#1a2e38; padding:15px; border-radius:8px; margin-bottom:20px;">
                        <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Teléfono</label>
                            <div style="color:#fff; font-size:16px; font-weight:600;">
                                ${lead.phone || '<span style="color:#f44336">No disponible</span>'}
                                ${lead.phoneValidated ? '✅' : ''}
                            </div>
                        </div>
                         <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Categoría / Keyword</label>
                            <div style="color:#fff; font-size:14px;">${lead.category || lead.keyword || '-'}</div>
                        </div>
                        <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Dirección</label>
                            <div style="color:#fff; font-size:14px;">${lead.address || '-'}</div>
                        </div>
                        <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Ubicación (Zona)</label>
                            <div style="color:#fff; font-size:14px;">${lead.location || '-'}</div>
                        </div>
                         <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Sitio Web</label>
                            <div style="font-size:14px; margin-top:2px;">
                                ${lead.website ? `
                                    <div style="margin-bottom: 6px;">
                                        <a href="${lead.website.startsWith('http') ? lead.website : 'http://' + lead.website}" target="_blank" style="color:#53bdeb; text-decoration:none; font-weight:600;">🔗 ${lead.website}</a>
                                        <button id="btnAuditWeb_${lead._id}" onclick="triggerManualWebAudit('${lead._id}')" style="margin-left: 8px; background: #7e57c2; border: none; color: white; border-radius: 4px; padding: 2px 8px; font-size: 10px; cursor: pointer;">🔍 Auditar Código</button>
                                    </div>
                                    <div style="display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px;">
                                        <span style="font-size: 9px; padding: 2px 5px; border-radius: 3px; background: ${lead.webAudit?.cms ? '#7e57c2' : '#333'}; color: white;">CMS: ${lead.webAudit?.cms || 'Desconocido'}</span>
                                        <span style="font-size: 9px; padding: 2px 5px; border-radius: 3px; background: ${lead.webAudit?.hasGA4 ? '#25d366' : '#f44336'}; color: white;">GA4: ${lead.webAudit?.hasGA4 ? 'SI' : 'NO'}</span>
                                        <span style="font-size: 9px; padding: 2px 5px; border-radius: 3px; background: ${lead.webAudit?.hasMetaPixel ? '#25d366' : '#f44336'}; color: white;">Meta Pixel: ${lead.webAudit?.hasMetaPixel ? 'SI' : 'NO'}</span>
                                        <span style="font-size: 9px; padding: 2px 5px; border-radius: 3px; background: ${lead.webAudit?.hasWhatsAppWidget ? '#25d366' : '#ff9800'}; color: white;">Botón WA: ${lead.webAudit?.hasWhatsAppWidget ? 'SI' : 'NO'}</span>
                                    </div>
                                    ${lead.webAudit?.insights?.length ? `
                                        <div style="font-size: 10px; color: #8696a0; margin-top: 6px; background: #111b21; padding: 6px; border-radius: 4px;">
                                            📌 <b>Hallazgos para ChatGPT:</b><br>${lead.webAudit.insights.map(i => `• ${i}`).join('<br>')}
                                        </div>
                                    ` : ''}
                                ` : '<span style="color:#25d366">Sin sitio web</span>'}
                            </div>
                        </div>
                        ${(lead.instagramUrl || lead.facebookUrl) ? `
                        <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Redes Sociales Detectadas</label>
                            <div style="display: flex; gap: 8px; margin-top: 4px;">
                                ${lead.instagramUrl ? `
                                    <a href="${lead.instagramUrl}" target="_blank" style="background: linear-gradient(45deg, #f09433 0%, #e6683c 25%, #dc2743 50%, #cc2366 75%, #bc1888 100%); color: white; padding: 4px 10px; border-radius: 4px; font-size: 11px; font-weight: 600; text-decoration: none; display: flex; align-items: center; gap: 4px;" onclick="event.stopPropagation();">
                                        📸 Instagram
                                    </a>
                                ` : ''}
                                ${lead.facebookUrl ? `
                                    <a href="${lead.facebookUrl}" target="_blank" style="background: #1877f2; color: white; padding: 4px 10px; border-radius: 4px; font-size: 11px; font-weight: 600; text-decoration: none; display: flex; align-items: center; gap: 4px;" onclick="event.stopPropagation();">
                                        👤 Facebook
                                    </a>
                                ` : ''}
                            </div>
                        </div>
                        ` : ''}
                    </div>

                    <h4 style="color:#00a884; font-size:12px; margin-bottom:8px; border-bottom: 1px solid #2f3b43; padding-bottom:5px;">⭐ REPUTACIÓN</h4>
                    <div style="background:#1a2e38; padding:15px; border-radius:8px;">
                        <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Rating Google Maps</label>
                            <div style="color:#ff9800; font-size:14px;">
                                ${lead.rating ? `⭐ <b>${lead.rating}</b> (${lead.reviewCount || 0} opiniones)` : 'Sin calificación'}
                            </div>
                        </div>
                        <div>
                            <label style="color:#8696a0; font-size:11px;">Reseñas Destacadas</label>
                            <div style="color:#d1d7db; font-size:12px; margin-top:5px; background:#111b21; padding:8px; border-radius:4px;">
                                ${reviewsHtml}
                            </div>
                        </div>
                    </div>
                </div>

                <!-- COLUMNA 2: DOSSIER ESTRATÉGICO & ESTADO CRM -->
                <div>
                    <h4 style="color:#00bfa5; font-size:12px; margin-bottom:8px; border-bottom: 1px solid #2f3b43; padding-bottom:5px; display:flex; justify-content:space-between; align-items:center;">
                        <span>🎯 DOSSIER ESTRATÉGICO (AGENTES 2 & 3)</span>
                        <button id="btnReanalyzeDossier_${lead._id}" onclick="analyzeSingleLeadDossier('${lead._id}')" style="background:#7e57c2; border:none; color:#fff; border-radius:4px; padding:2px 8px; font-size:10px; cursor:pointer; display:flex; align-items:center; gap:3px;">
                            <span class="material-icons" style="font-size:12px;">psychology</span> Analizar / Regenerar
                        </button>
                    </h4>
                    <div style="background:#13222a; padding:15px; border-radius:8px; margin-bottom:20px; border: 1px solid rgba(0, 191, 165, 0.25);">
                        ${lead.dossier && lead.dossier.primaryPain ? `
                            <div style="margin-bottom:10px;">
                                <label style="color:#8696a0; font-size:11px;">Solución Recomendada Nexte</label>
                                <div style="margin-top:2px;">
                                    <span style="background:rgba(0,191,165,0.2); color:#00bfa5; border:1px solid #00bfa5; padding:3px 8px; border-radius:4px; font-size:12px; font-weight:700;">
                                        ${lead.dossier.targetServiceLabel || lead.dossier.targetService}
                                    </span>
                                </div>
                            </div>
                            <div style="margin-bottom:10px;">
                                <label style="color:#8696a0; font-size:11px;">Dolor / Cuello de Botella Detectado</label>
                                <div style="color:#fff; font-size:13px; font-weight:600; margin-top:2px;">
                                    ⚠️ ${lead.dossier.primaryPain}
                                </div>
                            </div>
                            <div style="margin-bottom:10px;">
                                <label style="color:#8696a0; font-size:11px;">Gancho Consultivo (Mensaje 1)</label>
                                <div style="color:#e9edef; font-size:12px; font-style:italic; background:#111b21; padding:8px 10px; border-radius:4px; border-left:3px solid #00bfa5; margin-top:3px;">
                                    "${lead.dossier.consultativeHook}"
                                </div>
                            </div>
                            ${lead.dossier.suggestedOffer ? `
                            <div style="margin-bottom:10px;">
                                <label style="color:#8696a0; font-size:11px;">Oferta y Precios Sugeridos</label>
                                <div style="color:#25d366; font-size:12px; font-weight:600; margin-top:2px;">
                                    💰 ${lead.dossier.suggestedOffer}
                                </div>
                            </div>
                            ` : ''}
                            <button onclick="openSequencePreview('${lead._id}')" class="action-btn" style="width:100%; margin-top:8px; background:linear-gradient(90deg, #00a884, #7e57c2); border:none; color:#fff; padding:6px 12px; border-radius:6px; font-size:12px; font-weight:600; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px;">
                                <span class="material-icons" style="font-size:16px;">auto_awesome</span> Previsualizar 4 Mensajes IA
                            </button>
                        ` : `
                            <div style="text-align:center; color:#8696a0; font-size:12px; padding:10px;">
                                Este lead aún no tiene un Dossier generado.
                                <div style="margin-top:8px;">
                                    <button onclick="analyzeSingleLeadDossier('${lead._id}')" style="background:#00a884; border:none; color:#fff; border-radius:6px; padding:6px 14px; font-size:12px; font-weight:600; cursor:pointer;">
                                        ⚡ Generar Dossier con IA
                                    </button>
                                </div>
                            </div>
                        `}
                    </div>

                    <h4 style="color:#7e57c2; font-size:12px; margin-bottom:8px; border-bottom: 1px solid #2f3b43; padding-bottom:5px;">🤖 ESTADO EN CRM</h4>
                    <div style="background:#1a2e38; padding:15px; border-radius:8px; margin-bottom:20px;">
                        <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Estado Actual</label>
                            <div><span style="background:${statusColors[lead.status] || '#888'}25; color:${statusColors[lead.status] || '#888'}; padding:4px 10px; border-radius:4px; font-size:12px; font-weight:600; text-transform:uppercase;">${lead.status}</span></div>
                        </div>
                        <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Bot Asignado</label>
                            <div style="color:#fff; font-size:14px;">${lead.assignedToInstance ? lead.assignedToInstance.replace('_', ' ').toUpperCase() : 'Ninguno'}</div>
                        </div>
                        <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Mensajes Enviados</label>
                            <div style="color:#fff; font-size:14px;">${lead.messagesSent || 0}</div>
                        </div>
                        <div style="margin-bottom:12px;">
                            <label style="color:#8696a0; font-size:11px;">Última Actividad</label>
                            <div style="color:#fff; font-size:14px;">${lead.lastMessageAt ? new Date(lead.lastMessageAt).toLocaleString() : 'Nunca'}</div>
                        </div>
                        ${lead.aiIntent ? `
                        <div style="margin-top:12px; border-top: 1px solid #2f3b4350; padding-top: 10px;">
                            <label style="color:#8696a0; font-size:11px;">Intención de IA</label>
                            <div style="margin-top: 4px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                                ${getAiIntentBadge(lead)}
                                ${lead.aiConfidence ? `<span style="font-size:11px; color:#8696a0;">(${(lead.aiConfidence*100).toFixed(0)}% confianza)</span>` : ''}
                            </div>
                            ${lead.aiReason ? `<div style="font-size:11px; color:#8696a0; font-style:italic; margin-top:5px; background: rgba(0,0,0,0.15); padding: 5px; border-radius: 4px; border-left: 2px solid #8696a0;">${lead.aiReason}</div>` : ''}
                        </div>
                        ` : ''}
                    </div>

                    ${lead.whatsappResponse ? `
                    <h4 style="color:#25d366; font-size:12px; margin-bottom:8px; border-bottom: 1px solid #2f3b43; padding-bottom:5px;">💬 RESPUESTA DEL CLIENTE</h4>
                    <div style="background:#005c4b; padding:15px; border-radius:8px; color:#fff; font-size:14px; border-left: 4px solid #25d366;">
                        "${lead.whatsappResponse}"
                    </div>
                    ` : ''}

                    <div style="margin-top:20px;">
                        <a href="${lead.mapsUrl}" target="_blank" class="action-btn" style="width:100%; display:block; text-align:center; background:#202c33; text-decoration:none; margin-bottom:10px;">
                            🗺️ Ver en Google Maps
                        </a>
                        ${lead.phone ? `
                            <a href="https://wa.me/${lead.phone}" target="_blank" class="action-btn" style="width:100%; display:block; text-align:center; background:#25d366; text-decoration:none;">
                                💬 Abrir WhatsApp Web
                            </a>
                        ` : ''}
                    </div>
                </div>
            </div>
            
            <!-- DEBUG INFO (Occulto por defecto o pequeño) -->
            <div style="margin-top:30px; border-top:1px solid #2f3b43; padding-top:10px;">
                <details>
                    <summary style="color:#666; font-size:11px; cursor:pointer;">Ver JSON crudo (Debug)</summary>
                    <pre style="background:#000; color:#0f0; padding:10px; font-size:10px; overflow:auto; max-height:150px;">${JSON.stringify(lead, null, 2)}</pre>
                </details>
            </div>
        `;
    }

    if (modal) modal.style.display = 'flex';
}

function closeLeadModal() {
    const modal = getEl('leadDetailModal');
    if (modal) modal.style.display = 'none';
    currentLeadId = null;
}

async function reQueueLead() {
    if (!currentLeadId) return;
    try {
        await fetch(`${API_URL}/lead/${currentLeadId}/status`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'pending' })
        });
        alert('Lead vuelto a la cola');
        closeLeadModal();
        fetchLeads();
    } catch (e) { alert('Error: ' + e.message); }
}

async function remarkLead() {
    if (!currentLeadId) return;
    try {
        await fetch(`${API_URL}/lead/${currentLeadId}/status`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'pending', notes: 'REMARKETING' })
        });
        alert('Lead agregado a remarketing');
        closeLeadModal();
        fetchLeads();
    } catch (e) { alert('Error: ' + e.message); }
}

async function deleteLead() {
    if (!currentLeadId) return;
    if (!confirm('¿Estás seguro de eliminar este lead?')) return;
    try {
        await fetch(`${API_URL}/api/lead/${currentLeadId}`, { method: 'DELETE' });
        alert('Lead eliminado');
        closeLeadModal();
        fetchLeads();
    } catch (e) { alert('Error: ' + e.message); }
}

// --- ADVANCED STATS (CHARTS) ---
let chartInstances = {};

async function fetchAdvancedStats() {
    try {
        const response = await fetchAPI('/stats/advanced');
        const data = await response.json();
        if (data.success) {
            renderCharts(data);
            fetchCategoryStats(); // Keep table updated too
            fetchABTestStats(); // Fetch A/B testing statistics
        }
    } catch (e) { console.error("Error stats advanced:", e); }
}

async function fetchABTestStats() {
    try {
        const response = await fetchAPI('/stats/ab-testing');
        const data = await response.json();
        if (data.success) {
            renderABChart(data.stats);
        }
    } catch (e) { console.error("Error fetching A/B testing stats:", e); }
}

function renderABChart(stats) {
    const canvas = document.getElementById('abTestChart');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (chartInstances.abTest) chartInstances.abTest.destroy();

    chartInstances.abTest = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: stats.map(s => `Var ${s.variant}`),
            datasets: [
                {
                    label: 'Enviados',
                    data: stats.map(s => s.sent),
                    backgroundColor: 'rgba(134, 150, 160, 0.4)',
                    borderColor: '#8696a0',
                    borderWidth: 1,
                    borderRadius: 4
                },
                {
                    label: 'Respuestas',
                    data: stats.map(s => s.responses),
                    backgroundColor: 'rgba(0, 168, 132, 0.6)',
                    borderColor: '#00a884',
                    borderWidth: 1,
                    borderRadius: 4
                },
                {
                    label: 'Interesados',
                    data: stats.map(s => s.interested),
                    backgroundColor: 'rgba(255, 152, 0, 0.6)',
                    borderColor: '#ff9800',
                    borderWidth: 1,
                    borderRadius: 4
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { color: '#e9edef' } },
                tooltip: {
                    callbacks: {
                        afterBody: (context) => {
                            const index = context[0].dataIndex;
                            const rate = stats[index].conversionRate;
                            return `Tasa Conversión: ${rate}%`;
                        }
                    }
                }
            },
            scales: {
                y: { beginAtZero: true, grid: { color: '#2f3b43' }, ticks: { color: '#8696a0' } },
                x: { grid: { display: false }, ticks: { color: '#8696a0' } }
            }
        }
    });
}

function renderCharts(data) {
    // 1. Timeline Chart
    const ctxTimeline = document.getElementById('timelineChart').getContext('2d');
    if (chartInstances.timeline) chartInstances.timeline.destroy();

    chartInstances.timeline = new Chart(ctxTimeline, {
        type: 'line',
        data: {
            labels: data.timeline.leads.map(d => d._id),
            datasets: [
                {
                    label: 'Nuevos Leads',
                    data: data.timeline.leads.map(d => d.count),
                    borderColor: '#00a884',
                    backgroundColor: 'rgba(0, 168, 132, 0.1)',
                    tension: 0.4,
                    fill: true
                },
                {
                    label: 'Mensajes Enviados',
                    data: data.timeline.messages.map(d => d.count),
                    borderColor: '#25d366',
                    backgroundColor: 'rgba(37, 211, 102, 0.05)',
                    borderDash: [5, 5],
                    tension: 0.4,
                    fill: false
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { color: '#e9edef' } }
            },
            scales: {
                y: { beginAtZero: true, grid: { color: '#2f3b43' }, ticks: { color: '#8696a0' } },
                x: { grid: { display: false }, ticks: { color: '#8696a0' } }
            }
        }
    });

    // 2. Funnel Chart (Horizontal Bar)
    const ctxFunnel = document.getElementById('funnelChart').getContext('2d');
    if (chartInstances.funnel) chartInstances.funnel.destroy();

    // Calcular porcentajes
    const rates = {
        valid: data.funnel.total > 0 ? Math.round((data.funnel.valid / data.funnel.total) * 100) : 0,
        contacted: data.funnel.valid > 0 ? Math.round((data.funnel.contacted / data.funnel.valid) * 100) : 0,
        replied: data.funnel.contacted > 0 ? Math.round((data.funnel.replied / data.funnel.contacted) * 100) : 0,
        interested: data.funnel.replied > 0 ? Math.round((data.funnel.interested / data.funnel.replied) * 100) : 0
    };

    chartInstances.funnel = new Chart(ctxFunnel, {
        type: 'bar',
        data: {
            labels: ['Total Leads', 'Nros Válidos', 'Contactados', 'Respondieron', 'Interesados'],
            datasets: [{
                label: 'Conversion Funnel',
                data: [data.funnel.total, data.funnel.valid, data.funnel.contacted, data.funnel.replied, data.funnel.interested],
                backgroundColor: [
                    '#202c33',
                    '#8696a0',
                    '#00a884',
                    '#25d366',
                    '#ffd700'
                ],
                borderRadius: 5
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { grid: { color: '#2f3b43' }, ticks: { color: '#8696a0' } },
                y: { grid: { display: false }, ticks: { color: '#e9edef' } }
            }
        }
    });

    // Update text stats
    const statsDiv = document.getElementById('funnelStats');
    if (statsDiv) {
        statsDiv.innerHTML = `
            <div style="display:flex; justify-content:space-around; width:100%;">
                <span>📞 Válidos: <b>${rates.valid}%</b></span>
                <span>💬 Contacto: <b>${rates.contacted}%</b></span>
                <span>↩️ Respuesta: <b>${rates.replied}%</b></span>
                <span>⭐ Interés: <b>${rates.interested}%</b></span>
            </div>
        `;
    }

    // 3. Categories Chart (Doughnut)
    const ctxCat = document.getElementById('categoriesChart').getContext('2d');
    if (chartInstances.categories) chartInstances.categories.destroy();

    chartInstances.categories = new Chart(ctxCat, {
        type: 'doughnut',
        data: {
            labels: data.categories.map(c => c._id || 'Otros'),
            datasets: [{
                data: data.categories.map(c => c.count),
                backgroundColor: ['#00a884', '#25d366', '#128c7e', '#075e54', '#34b7f1', '#536dfe'],
                borderWidth: 0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'right', labels: { color: '#e9edef' } }
            }
        }
    });

    // 4. Sentiment Chart (Pie)
    const ctxSent = document.getElementById('sentimentChart').getContext('2d');
    if (chartInstances.sentiment) chartInstances.sentiment.destroy();

    // Map status to colors
    const sentData = {
        'pending': data.sentiments.pending || 0,
        'contacted': data.sentiments.contacted || 0,
        'replied': (data.sentiments.interested || 0) + (data.sentiments.not_interested || 0), // Aprox
        'interested': data.sentiments.interested || 0
    };

    chartInstances.sentiment = new Chart(ctxSent, {
        type: 'pie',
        data: {
            labels: ['Pendientes', 'Contactados', 'Interesados', 'Otros'],
            datasets: [{
                data: [sentData.pending, sentData.contacted, sentData.interested, (data.funnel.total - sentData.pending - sentData.contacted - sentData.interested)],
                backgroundColor: ['#8696a0', '#00a884', '#ffd700', '#202c33'],
                borderWidth: 0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom', labels: { color: '#e9edef', boxWidth: 10 } }
            }
        }
    });

    // 5. Locations Chart (Bar)
    const ctxLoc = document.getElementById('locationsChart').getContext('2d');
    if (chartInstances.locations) chartInstances.locations.destroy();

    chartInstances.locations = new Chart(ctxLoc, {
        type: 'bar',
        data: {
            labels: data.locations.map(l => l._id),
            datasets: [{
                label: 'Leads por Zona',
                data: data.locations.map(l => l.count),
                backgroundColor: '#34b7f1',
                borderRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { grid: { display: false }, ticks: { color: '#8696a0', font: { size: 10 } } },
                y: { display: false }
            }
        }
    });
}


// --- CATEGORY STATS (LEGACY TABLE) ---
async function fetchCategoryStats() {
    // Legacy support: kept but called by fetchAdvancedStats now
    try {
        const response = await fetchAPI('/leads/categories');
        const data = await response.json();
        if (data.success) renderCategoryStats(data.categories);
    } catch (e) { console.error(e); }
}

function renderCategoryStats(categories) {
    const tableBody = getEl('categoryTableBody');
    if (!tableBody) return;
    tableBody.innerHTML = '';
    // Grid removed in favor of charts, only updating table
    categories.forEach(cat => {
        tableBody.insertAdjacentHTML('beforeend', `
            <tr><td style="font-weight:600; color:#fff;">${cat.keyword || 'Desconocido'}</td><td>${cat.count}</td><td style="color:#8696a0;">${cat.pending}</td><td style="color:#00a884;">${cat.contacted}</td><td style="color:#25d366;">${cat.interested}</td></tr>
        `);
    });
}

// --- MESSAGE TEMPLATES ---
async function fetchTemplates() {
    try {
        const response = await fetchAPI('/templates');
        const data = await response.json();
        if (data.success) {
            currentState.templates = data.templates;
            renderTemplates();
            const status = getEl('templatesStatus');
            if (status) status.textContent = `Actualizado: ${new Date().toLocaleTimeString()}`;
        }
    } catch (e) {
        console.error("Error al cargar plantillas:", e);
        const container = getEl('messagesAccordion');
        if (container) container.innerHTML = `<div style="color:var(--danger); text-align:center; padding:20px;">Error al cargar plantillas.</div>`;
    }
}

function renderTemplates() {
    const container = getEl('messagesAccordion');
    if (!container) return;

    if (!currentState.templates || currentState.templates.length === 0) {
        container.innerHTML = `<div style="text-align: center; padding: 50px; color: #8696a0;">No hay categorías de mensajes disponibles.</div>`;
        return;
    }

    container.innerHTML = '';

    const categoryNames = {
        'saludos': '👋 Saludos Iniciales',
        'introsNegocio': '🏢 Intros de Negocio',
        'hooksNoWeb': '⚠️ Hooks (Sin Web)',
        'hooksConWeb': '🌐 Hooks (Con Web)',
        'presentaciones': '✨ Presentaciones Nexte',
        'propuestas': '🚀 Propuestas Estratégicas',
        'respuestasBotAutomatico': '🤖 Respuestas Bot Automático',
        'serviciosCompletos': '📋 Servicios Completos',
        'ctasReunion': '📞 CTAs Reu/Llamada'
    };

    currentState.templates.forEach(cat => {
        const title = categoryNames[cat.category] || cat.category;
        const item = document.createElement('div');
        item.className = 'accordion-item';

        const variantsHtml = cat.variants.map((v, idx) => `
            <div class="variant-card">
                <div class="variant-header">
                    <span class="variant-title">VARIANTE ${idx + 1}</span>
                    <label style="display: flex; align-items: center; gap: 5px; font-size: 11px; color: #8696a0; cursor: pointer;">
                        <input type="checkbox" class="variant-toggle" data-category="${cat.category}" data-index="${idx}" ${v.isActive ? 'checked' : ''}> Activa
                    </label>
                </div>
                <textarea class="variant-editor" id="editor-${cat.category}-${idx}">${v.content}</textarea>
                <div class="variant-actions">
                    <button class="save-variant-btn" data-category="${cat.category}" data-index="${idx}">
                        <span class="material-icons" style="font-size: 14px;">save</span> Guardar
                    </button>
                </div>
            </div>
        `).join('');

        item.innerHTML = `
            <div class="accordion-header">
                <h3>${title} <span style="font-size: 11px; background: #202c33; padding: 2px 8px; border-radius: 10px; color: #8696a0;">${cat.variants.length}</span></h3>
                <span class="material-icons">expand_more</span>
            </div>
            <div class="accordion-content">
                ${variantsHtml}
                <div style="text-align: center; margin-top: 10px;">
                    <button class="action-btn add-variant-btn" data-category="${cat.category}" style="width: auto; padding: 8px 20px; font-size: 12px; border-color: var(--accent); color: var(--accent);">
                        + Agregar Nueva Variante
                    </button>
                </div>
            </div>
        `;
        container.appendChild(item);
    });
}

async function saveVariant(category, index) {
    const textarea = document.getElementById(`editor-${category}-${index}`);
    const content = textarea.value.trim();
    if (!content) return alert("El mensaje no puede estar vacío");

    const categoryData = currentState.templates.find(c => c.category === category);
    if (!categoryData) return;

    const btn = event.currentTarget;
    const originalContent = btn.innerHTML;
    btn.classList.add('loading');
    btn.innerHTML = `<span class="material-icons rotating" style="font-size: 14px;">sync</span> Guardando...`;

    categoryData.variants[index].content = content;

    try {
        const response = await fetchAPI(`/templates/${category}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ variants: categoryData.variants })
        });

        const data = await response.json();
        if (data.success) {
            btn.style.background = '#00a884';
            btn.innerHTML = `<span class="material-icons" style="font-size: 14px;">check</span> Guardado`;
            setTimeout(() => {
                btn.style.background = '';
                btn.innerHTML = originalContent;
                btn.classList.remove('loading');
            }, 2000);
        }
    } catch (e) {
        alert("Error al guardar variante");
        btn.classList.remove('loading');
        btn.innerHTML = originalContent;
    }
}

async function toggleVariant(category, index) {
    const categoryData = currentState.templates.find(c => c.category === category);
    if (!categoryData) return;

    categoryData.variants[index].isActive = event.target.checked;

    try {
        await fetchAPI(`/templates/${category}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ variants: categoryData.variants })
        });
    } catch (e) {
        console.error("Error toggling variant:", e);
    }
}

function addVariant(category) {
    const categoryData = currentState.templates.find(c => c.category === category);
    if (!categoryData) return;

    categoryData.variants.push({ content: 'Nueva variante...', isActive: true });
    renderTemplates();
}

function setupTemplateListeners() {
    const jsonInput = getEl('jsonUploadInput');
    if (jsonInput) {
        // Remover listeners anteriores para evitar duplicados si se llama multiples veces
        const newJsonInput = jsonInput.cloneNode(true);
        jsonInput.parentNode.replaceChild(newJsonInput, jsonInput);

        newJsonInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (!file) return;
            importTemplatesJSON(file);
            e.target.value = ''; // Reset
        });
    }
}

// --- TEMPLATE JSON IMPORT/EXPORT ---
function exportTemplatesJSON() {
    if (!currentState.templates || currentState.templates.length === 0) {
        alert("No hay plantillas para exportar.");
        return;
    }
    try {
        const blob = new Blob([JSON.stringify(currentState.templates, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = "mensajes_bot_nexte.json";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    } catch (e) {
        alert("Error al exportar JSON: " + e.message);
    }
}

function importTemplatesJSON(file) {
    const reader = new FileReader();
    reader.onload = async function (e) {
        try {
            const json = JSON.parse(e.target.result);
            if (!Array.isArray(json)) throw new Error("Formato inválido: Se esperaba un array");

            // Validar estructura básica
            const valid = json.every(cat => cat.category && Array.isArray(cat.variants));
            if (!valid) throw new Error("Estructura JSON inválida. Requiere 'category' y array 'variants'.");

            // Subir cada categoría al servidor
            let successCount = 0;
            const statusEl = getEl('templatesStatus');
            if (statusEl) statusEl.textContent = "⏳ Importando...";

            for (const cat of json) {
                try {
                    await fetchAPI(`/templates/${cat.category}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ variants: cat.variants })
                    });
                    successCount++;
                } catch (err) {
                    console.error(`Error importando ${cat.category}:`, err);
                }
            }

            alert(`✅ Importación completada: ${successCount} categorías actualizadas.`);
            fetchTemplates();

        } catch (error) {
            alert("Error al leer el archivo JSON: " + error.message);
        }
    };
    reader.readAsText(file);
}

// --- GLOBAL EXPORTS ---
window.openLeadModal = openLeadModal;
window.exportTemplatesJSON = exportTemplatesJSON;
window.importTemplatesJSON = importTemplatesJSON;
window.deleteLeadFromList = deleteLeadFromList;
window.downloadLeadsJSON = downloadLeadsJSON;
window.startBotProcess = startBotProcess;
window.stopBotProcess = stopBotProcess;
window.deleteBotInstance = deleteBotInstance;
window.generateNewBot = generateNewBot;
window.changePage = changePage;
window.clearAllConsoles = clearAllConsoles;
window.toggleConsole = toggleConsole;
window.saveVariant = saveVariant;
window.toggleVariant = toggleVariant;
window.addVariant = addVariant;
window.closeLeadModal = closeLeadModal;
window.saveGlobalConfig = saveGlobalConfig;
window.fetchGlobalConfig = fetchGlobalConfig;




function setupDelegatedListeners() {
    document.addEventListener('click', (e) => {
        // 1. Accordion Toggle
        const header = e.target.closest('.accordion-header');
        if (header) {
            const item = header.parentElement;
            if (item) item.classList.toggle('active');
            return;
        }

        // 2. Leads Table Actions
        const leadRow = e.target.closest('tr[data-lead-id]');
        if (leadRow) {
            // Check if delete button was clicked
            if (e.target.closest('.delete-lead-btn')) {
                const leadId = e.target.closest('.delete-lead-btn').dataset.id;
                deleteLeadFromList(leadId);
                return;
            }
            // Click anywhere else on the row opens the modal
            const leadId = leadRow.dataset.leadId;
            openLeadModal(leadId);
            return;
        }

        // 3. Variant Actions
        if (e.target.closest('.save-variant-btn')) {
            const btn = e.target.closest('.save-variant-btn');
            const cat = btn.dataset.category;
            const idx = parseInt(btn.dataset.index);
            saveVariant(cat, idx, btn);
            return;
        }

        if (e.target.closest('.add-variant-btn')) {
            const btn = e.target.closest('.add-variant-btn');
            addVariant(btn.dataset.category);
            return;
        }
    });

    // Variant Toggles (Checkbox change)
    document.addEventListener('change', (e) => {
        if (e.target.matches('.variant-toggle')) {
            const cat = e.target.dataset.category;
            const idx = parseInt(e.target.dataset.index);
            toggleVariant(cat, idx, e.target.checked);
        }
    });
}

// --- CONSOLE HANDLING ---
function toggleConsole(botId) {
    const el = document.getElementById(`console-${botId}`);
    const toggle = document.getElementById(`toggle-${botId}`);
    if (!el) return;

    if (el.classList.contains('collapsed')) {
        el.classList.remove('collapsed');
        el.style.height = '200px';
        el.style.padding = '15px';
        if (toggle) toggle.innerText = 'expand_more';
    } else {
        el.classList.add('collapsed');
        el.style.height = '0';
        el.style.padding = '0 15px';
        if (toggle) toggle.innerText = 'expand_less';
    }
}

function clearAllConsoles() {
    const outputs = [
        'consoleOutput',
        'consoleScraperOutput',
        'consoleServerOutput',
        'consoleBot1Output',
        'consoleBot2Output',
        'consoleBot3Output',
        'consoleBot4Output'
    ];
    // También buscar consolas de bots dinámicas
    const botOutputs = document.querySelectorAll('[id^="consoleBotOutput-"]');

    outputs.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = '<div class="console-line system" style="color: #666;">-- Consola limpiada --</div>';
    });

    botOutputs.forEach(el => {
        el.innerHTML = '<div class="console-line system" style="color: #666;">-- Consola limpiada --</div>';
    });
}

function appendConsoleLog(data) {
    const { instanceId, level, message, timestamp } = data;
    const time = timestamp ? new Date(timestamp).toLocaleTimeString() : new Date().toLocaleTimeString();

    const line = document.createElement('div');
    line.className = `console-line ${level || 'info'}`;
    line.style.marginBottom = '4px';

    // Color según nivel
    let color = '#d1d7db'; // info
    if (level === 'warn') color = '#ff9800';
    else if (level === 'error') color = '#f44336';
    else if (level === 'success') color = '#25d366';
    else if (level === 'system') color = '#8696a0';

    line.innerHTML = `<span style="color: #666;">[${time}]</span> <span style="color: #00a884; font-weight: bold;">[${instanceId.toUpperCase()}]</span> <span style="color: ${color};">${message}</span>`;

    // 1. Agregar a la consola principal
    const mainConsole = document.getElementById('consoleOutput');
    if (mainConsole) {
        mainConsole.appendChild(line.cloneNode(true));
        mainConsole.scrollTop = mainConsole.scrollHeight;

        // Limitar a los últimos 300 logs para no saturar el DOM
        if (mainConsole.children.length > 300) mainConsole.removeChild(mainConsole.firstChild);
    }

    // 2. Agregar a la consola específica
    let targetConsoleId = null;
    if (instanceId === 'scraper') targetConsoleId = 'consoleScraperOutput';
    else if (instanceId === 'server' || instanceId === 'backend') targetConsoleId = 'consoleServerOutput';
    else {
        // Mapear bot_1 -> consoleBot1Output
        const botNum = instanceId.replace(/\D/g, ''); // Extraer números (ej: 'bot_1' -> '1')
        if (botNum && !instanceId.includes('scraper') && !instanceId.includes('server')) {
            targetConsoleId = `consoleBot${botNum}Output`;
        } else {
            targetConsoleId = `consoleBotOutput-${instanceId}`; // fallback
        }
    }

    const targetConsole = document.getElementById(targetConsoleId);
    if (targetConsole) {
        targetConsole.appendChild(line);
        targetConsole.scrollTop = targetConsole.scrollHeight;
        if (targetConsole.children.length > 200) targetConsole.removeChild(targetConsole.firstChild);
    }
}

// --- BOT CONTROL FUNCTIONS ---
async function startBotProcess(instanceId) {
    if (!confirm(`¿Iniciar ${instanceId}?`)) return;
    try {
        const response = await fetchAPI(`/bot/${instanceId}/start`, { method: 'POST' });
        const data = await response.json();
        if (data.success) {
            alert(data.message);
            // Recargar lista de bots para actualizar estado
            setTimeout(() => location.reload(), 1000);
        } else {
            alert('Error: ' + data.error);
        }
    } catch (e) {
        alert('Error de red al iniciar bot');
        console.error(e);
    }
}

async function stopBotProcess(instanceId) {
    if (!confirm(`¿Detener ${instanceId}?`)) return;
    try {
        const response = await fetchAPI(`/bot/${instanceId}/stop`, { method: 'POST' });
        const data = await response.json();
        if (data.success) {
            alert(data.message);
            setTimeout(() => location.reload(), 1000);
        } else {
            alert('Error: ' + data.error);
        }
    } catch (e) {
        alert('Error de red al detener bot');
        console.error(e);
    }
}

async function deleteBotInstance(instanceId) {
    if (!confirm(`¿ELIMINAR ${instanceId}? Esto borrará sus archivos.`)) return;
    try {
        const response = await fetchAPI(`/bot/${instanceId}`, { method: 'DELETE' });
        const data = await response.json();
        if (data.success) {
            alert(data.message);
            location.reload();
        } else {
            alert('Error: ' + data.error);
        }
    } catch (e) {
        alert('Error de red al eliminar bot');
        console.error(e);
    }
}

async function fetchLogsHistory() {
    console.log('📜 Recuperando historial de logs...');
    try {
        const response = await fetchAPI(`/log-history?limit=100`);
        const data = await response.json();
        if (data.success && data.logs) {
            data.logs.forEach(log => {
                appendConsoleLog({
                    instanceId: log.instanceId || log.component || 'server',
                    level: log.level,
                    message: log.message,
                    timestamp: log.timestamp
                });
            });
        }
    } catch (e) {
        console.error('Error fetching logs history:', e);
    }
}


// --- CONFIGURACIÓN GLOBAL (Scheduler & Limits) ---
async function fetchGlobalConfig() {
    try {
        const response = await fetchAPI('/config');
        const data = await response.json();

        if (data.success && data.config) {
            const cfg = data.config;
            const sched = cfg.schedule || { enabled: false, startTime: '09:00', endTime: '18:00', timezone: 'America/Argentina/Buenos_Aires', randomness: 15, days: [1, 2, 3, 4, 5] };
            const seq = cfg.sequences || { maxMessagesPerDay: 200, coolOffPeriod: 15 };
            const human = cfg.humanBehavior || { typingSpeed: 1.0 };

            // Hydrate Scheduler
            const tgl = getEl('schedEnabled'); if (tgl) tgl.checked = sched.enabled;
            const start = getEl('schedStartTime'); if (start) start.value = sched.startTime;
            const end = getEl('schedEndTime'); if (end) end.value = sched.endTime;
            const tz = getEl('schedTimezone'); if (tz) tz.value = sched.timezone;
            const rnd = getEl('schedRandomness'); if (rnd) { rnd.value = sched.randomness; }
            const rndVal = getEl('schedRandomVal'); if (rndVal) rndVal.innerText = sched.randomness;

            // Hydrate Limits
            const max = getEl('limitMaxDaily'); if (max) max.value = seq.maxMessagesPerDay;
            const maxVal = getEl('limitMaxDailyVal'); if (maxVal) maxVal.innerText = seq.maxMessagesPerDay;

            const cool = getEl('limitCooloff'); if (cool) cool.value = seq.coolOffPeriod;
            const coolVal = getEl('limitCooloffVal'); if (coolVal) coolVal.innerText = seq.coolOffPeriod;

            const type = getEl('humanTypingSpeed'); if (type) type.value = human.typingSpeed;
            const typeVal = getEl('humanTypingVal'); if (typeVal) typeVal.innerText = human.typingSpeed;
        }
    } catch (e) {
        console.error("Error fetching config:", e);
        alert("Error cargando configuración.");
    }
}

async function saveGlobalConfig() {
    const newSettings = {
        schedule: {
            enabled: tgl ? tgl.checked : false,
            startTime: start ? start.value : '09:00',
            endTime: end ? end.value : '18:00',
            timezone: tz ? tz.value : 'America/Argentina/Buenos_Aires',
            randomness: rnd ? parseInt(rnd.value) : 15,
            days: [1, 2, 3, 4, 5] // Default Mon-Fri for now
        },
        sequences: {
            maxMessagesPerDay: max ? parseInt(max.value) : 200,
            coolOffPeriod: cool ? parseInt(cool.value) : 15
        },
        humanBehavior: {
            typingSpeed: type ? parseFloat(type.value) : 1.0,
            readingSpeed: 1.0
        }
    };

    try {
        const response = await fetchAPI('/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ settings: newSettings })
        });
        const data = await response.json();
        if (data.success) {
            alert("Configuración guardada y sincronizada con la flota.");
        } else {
            alert("Error guardando configuración: " + (data.error || 'Desconocido'));
        }
    } catch (e) {
        alert("Error de red al guardar.");
    }
}

// ============================================================================
// 🤖 MULTI-AGENTE IA: COPILOTO, DOSSIERS & PREVIEW DE SECUENCIAS (FASES 2 A 5)
// ============================================================================

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

let currentCopilotPhone = null;

async function loadCopilotSuggestion(forceRefresh = false) {
    const box = getEl('closerCopilotBox');
    if (!box) return;

    const phone = currentState.activeChatPhone;
    if (!phone) {
        box.style.display = 'none';
        return;
    }

    if (!forceRefresh && currentCopilotPhone === phone && box.dataset.loaded === 'true') {
        box.style.display = 'block';
        return;
    }

    currentCopilotPhone = phone;
    box.style.display = 'block';
    box.dataset.loaded = 'false';

    const replyEl = getEl('copilotReplyText');
    const badgeEl = getEl('copilotIntentBadge');
    const btnApply = getEl('btnApplyCopilot');
    const btnSend = getEl('btnSendCopilotDirect');

    if (replyEl) replyEl.innerHTML = '<span style="color:#8696a0;">🧠 Analizando conversación con IA y formulando respuesta óptima...</span>';
    if (badgeEl) {
        badgeEl.textContent = '⏳ Analizando...';
        badgeEl.style.background = 'rgba(134, 150, 160, 0.2)';
        badgeEl.style.color = '#8696a0';
    }
    if (btnApply) btnApply.disabled = true;
    if (btnSend) btnSend.disabled = true;

    try {
        const res = await fetchAPI(`/conversations/${encodeURIComponent(phone)}/copilot-suggestion`);
        const data = await res.json();

        if (data.success && data.suggestion) {
            const sug = data.suggestion;
            box.dataset.loaded = 'true';
            box.dataset.replyText = sug.replyText;

            const intentColors = {
                'interes_alto': { bg: 'rgba(37, 211, 102, 0.25)', color: '#25d366', text: '🎯 Interés Alto' },
                'pregunta_precio': { bg: 'rgba(255, 193, 7, 0.25)', color: '#ffc107', text: '💰 Pregunta Precio' },
                'pide_portfolio': { bg: 'rgba(83, 189, 235, 0.25)', color: '#53bdeb', text: '🌐 Pide Portfolio' },
                'duda_tecnica': { bg: 'rgba(126, 87, 194, 0.25)', color: '#b39ddb', text: '⚙️ Duda Técnica' },
                'agendar_llamada': { bg: 'rgba(0, 191, 165, 0.25)', color: '#00bfa5', text: '📞 Agendar Llamada' },
                'objecion': { bg: 'rgba(255, 152, 0, 0.25)', color: '#ff9800', text: '🛡️ Objeción' },
                'rechazo': { bg: 'rgba(244, 67, 54, 0.25)', color: '#f44336', text: '🛑 Rechazo' },
                'saludo': { bg: 'rgba(134, 150, 160, 0.25)', color: '#8696a0', text: '👋 Saludo' }
            };

            const cfg = intentColors[sug.intent] || { bg: 'rgba(0, 168, 132, 0.25)', color: '#00a884', text: sug.intentLabel || 'Sugerencia Copiloto' };
            if (badgeEl) {
                badgeEl.textContent = cfg.text;
                badgeEl.style.background = cfg.bg;
                badgeEl.style.color = cfg.color;
            }

            if (replyEl) {
                replyEl.textContent = sug.replyText;
            }

            if (btnApply) btnApply.disabled = false;
            if (btnSend) btnSend.disabled = false;
        } else {
            if (replyEl) replyEl.innerHTML = '<span style="color:#8696a0;">No hay sugerencia disponible para este chat aún.</span>';
        }
    } catch (e) {
        console.warn('Error cargando sugerencia de copiloto:', e);
        if (replyEl) replyEl.innerHTML = '<span style="color:#f44336;">Error de red al consultar el copiloto.</span>';
    }
}

function applyCopilotReply() {
    const box = getEl('closerCopilotBox');
    const text = box?.dataset.replyText || getEl('copilotReplyText')?.innerText?.trim();
    if (!text) return;

    const input = getEl('chatInput');
    if (input) {
        input.value = text;
        input.focus();
    }
}

function sendCopilotDirect() {
    const box = getEl('closerCopilotBox');
    const text = box?.dataset.replyText || getEl('copilotReplyText')?.innerText?.trim();
    if (!text) return;

    const input = getEl('chatInput');
    if (input) {
        input.value = text;
        const sendBtn = getEl('sendMessageBtn');
        if (sendBtn) sendBtn.click();
    }
}

function dismissCopilotBox() {
    const box = getEl('closerCopilotBox');
    if (box) box.style.display = 'none';
}

async function openSequencePreview(leadId) {
    const modal = getEl('sequencePreviewModal');
    if (!modal) return;

    const titleEl = getEl('previewModalTitle');
    const bodyEl = getEl('previewModalBody');
    const metaEl = getEl('previewModalMeta');

    modal.style.display = 'flex';
    if (titleEl) titleEl.textContent = 'Previsualización de Secuencia IA';
    if (metaEl) metaEl.textContent = 'Generando mensajes 100% personalizados con IA...';
    if (bodyEl) {
        bodyEl.innerHTML = `
            <div style="text-align: center; color: #8696a0; padding: 40px 20px;">
                <div class="material-icons rotating" style="font-size: 36px; color: #00bfa5; margin-bottom: 12px;">sync</div>
                <div style="font-size: 14px; font-weight: 600; color: #fff;">Formulando secuencia de 4 mensajes con IA...</div>
                <div style="font-size: 12px; margin-top: 6px;">Analizando nicho, web y dolor detectado por el Agente 2 & 3</div>
            </div>
        `;
    }

    try {
        const res = await fetchAPI(`/leads/${leadId}/preview-sequence`, { method: 'POST' });
        const data = await res.json();

        if (data.success && data.messages && data.messages.length > 0) {
            const lead = data.lead;
            if (titleEl) titleEl.textContent = `Secuencia IA para: ${lead.name || 'Lead'}`;
            if (metaEl) metaEl.textContent = `Categoría: ${lead.category || 'General'} | Enfoque: ${lead.dossier?.targetServiceLabel || 'Software / Web'}`;

            const msgLabels = [
                { title: 'Mensaje 1: Gancho Consultivo', sub: 'Rompehielo contextual basado en su dolor auditado', badge: '🎣 Gancho', color: '#00bfa5' },
                { title: 'Mensaje 2: Solución Nexte', sub: 'Presentación de software / web / IA resolviendo su cuello de botella', badge: '⚙️ Solución', color: '#7e57c2' },
                { title: 'Mensaje 3: Propuesta & Precios Promo', sub: 'Tarifario Otoño 2026 con anclaje de descuento', badge: '💰 Oferta Promo', color: '#25d366' },
                { title: 'Mensaje 4: Cierre & Portfolio', sub: 'Llamada de 5 min o envío de links reales para concretar', badge: '🤝 Cierre Suave', color: '#53bdeb' }
            ];

            let html = '';
            data.messages.forEach((msg, idx) => {
                const info = msgLabels[idx] || { title: `Mensaje ${idx + 1}`, badge: 'Mensaje', color: '#00a884' };
                html += `
                    <div style="background: #1a2730; border: 1px solid #2f3b43; border-radius: 8px; padding: 12px 14px; margin-bottom: 12px; position: relative;">
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                            <div style="display: flex; align-items: center; gap: 8px;">
                                <span style="background: ${info.color}25; color: ${info.color}; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 4px; border: 1px solid ${info.color}40;">
                                    ${info.badge}
                                </span>
                                <span style="font-size: 13px; font-weight: 600; color: #fff;">${info.title}</span>
                            </div>
                            <button onclick="copySequenceText(this, ${idx})" data-text="${encodeURIComponent(msg)}" style="background: #202c33; border: 1px solid #2f3b43; color: #8696a0; border-radius: 4px; padding: 3px 8px; font-size: 11px; cursor: pointer; display: flex; align-items: center; gap: 4px;" title="Copiar mensaje">
                                <span class="material-icons" style="font-size: 13px;">content_copy</span> Copiar
                            </button>
                        </div>
                        <div style="font-size: 13px; color: #e9edef; white-space: pre-wrap; line-height: 1.5; background: #111b21; padding: 10px 12px; border-radius: 6px; border-left: 3px solid ${info.color}; font-family: inherit;">${escapeHtml(msg)}</div>
                        ${info.sub ? `<div style="font-size: 11px; color: #8696a0; margin-top: 6px;">💡 ${info.sub}</div>` : ''}
                    </div>
                `;
            });

            if (bodyEl) bodyEl.innerHTML = html;
        } else {
            if (bodyEl) {
                bodyEl.innerHTML = `
                    <div style="text-align: center; color: #f44336; padding: 30px;">
                        <div class="material-icons" style="font-size: 36px; margin-bottom: 8px;">error_outline</div>
                        <div>No se pudo generar la secuencia: ${data.error || 'Respuesta vacía'}</div>
                    </div>
                `;
            }
        }
    } catch (e) {
        console.error('Error previsualizando secuencia:', e);
        if (bodyEl) {
            bodyEl.innerHTML = `
                <div style="text-align: center; color: #f44336; padding: 30px;">
                    <div class="material-icons" style="font-size: 36px; margin-bottom: 8px;">wifi_off</div>
                    <div>Error de conexión al generar la secuencia.</div>
                </div>
            `;
        }
    }
}

function copySequenceText(btn, idx) {
    const rawText = decodeURIComponent(btn.dataset.text || '');
    if (!rawText) return;

    navigator.clipboard.writeText(rawText).then(() => {
        const origHTML = btn.innerHTML;
        btn.innerHTML = '<span class="material-icons" style="font-size: 13px; color: #25d366;">check</span> ¡Copiado!';
        btn.style.borderColor = '#25d366';
        setTimeout(() => {
            btn.innerHTML = origHTML;
            btn.style.borderColor = '#2f3b43';
        }, 2000);
    }).catch(err => {
        console.warn('Error copiando:', err);
    });
}

function closeSequencePreviewModal() {
    const modal = getEl('sequencePreviewModal');
    if (modal) modal.style.display = 'none';
}

async function analyzeSingleLeadDossier(leadId) {
    const btn = getEl(`btnReanalyzeDossier_${leadId}`);
    const origHTML = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="material-icons rotating" style="font-size: 12px;">sync</span> Analizando...';
    }

    try {
        const res = await fetchAPI(`/leads/${leadId}/analyze-dossier`, { method: 'POST' });
        const data = await res.json();

        if (data.success && data.lead) {
            if (currentState.leads) {
                const idx = currentState.leads.findIndex(l => String(l._id) === String(leadId));
                if (idx !== -1) {
                    currentState.leads[idx] = data.lead;
                }
            }
            renderLeadsTable();

            if (typeof currentLeadId !== 'undefined' && String(currentLeadId) === String(leadId)) {
                openLeadModal(leadId);
            }

            ui.modal.show(
                'Dossier Generado con Éxito',
                `Negocio: ${data.lead.name}\n\n🎯 Dolor Detectado: ${data.lead.dossier?.primaryPain || 'General'}\n💡 Solución Propuesta: ${data.lead.dossier?.targetServiceLabel || 'Software / Web'}\n🎣 Gancho Consultivo: "${data.lead.dossier?.consultativeHook || ''}"`,
                'success',
                [{ text: 'Aceptar', value: true, color: '#00a884' }]
            );
        } else {
            alert(`No se pudo generar el dossier: ${data.error || 'Error desconocido'}`);
        }
    } catch (e) {
        console.error('Error analizando dossier:', e);
        alert('Error de conexión al analizar dossier.');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = origHTML;
        }
    }
}

async function batchAnalyzePendingDossiers() {
    const ok = await ui.modal.show(
        'Analizar Dossiers con IA',
        'Se auditarán los dolores y necesidades de hasta 20 leads pendientes en Google Maps para generar sus ganchos consultivos y propuestas personalizadas con IA.\n\n¿Deseas iniciar?',
        'info',
        [
            { text: 'Cancelar', value: false, color: '#202c33' },
            { text: 'Iniciar Análisis', value: true, color: '#7e57c2' }
        ]
    );
    if (!ok) return;

    const btn = getEl('btnBatchDossier');
    const origHTML = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="material-icons rotating" style="font-size: 18px;">sync</span> Analizando...';
    }

    try {
        const res = await fetchAPI('/leads/batch-analyze-dossier', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ limit: 20 })
        });
        const data = await res.json();

        if (data.success) {
            await ui.modal.show(
                'Lote Completado',
                `Se formularon ${data.processed} dossiers estratégicos con IA de un total de ${data.totalFound} leads pendientes encontrados.`,
                'success',
                [{ text: 'Aceptar', value: true, color: '#00a884' }]
            );
            await fetchLeads();
        } else {
            alert(`Error procesando lote: ${data.error || 'Error desconocido'}`);
        }
    } catch (e) {
        console.error('Error en batch dossier:', e);
        alert('Error de red al procesar el lote de dossiers.');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = origHTML;
        }
    }
}

// --- CALIFICACIÓN & AGENTE 1 GEO-PLANNER (NATOH SYSTEMS) ---
let currentTargetPlan = null;
const SOLUTION_LABELS = {
    'software_custom_erp': '⚙️ Sistema ERP, Stock & Gestión a Medida (NatoH)',
    'software_turnero': '📅 Sistema de Turnos & Agenda Online',
    'web_express': '🌐 Sitio Web Corporativo Express',
    'rediseño_web': '🎨 Modernización Web & Automatización WhatsApp',
    'gastronomia_pedidos': '🍽️ Carta Digital QR + Pedidos 0% Comisión',
    'ecommerce': '🛒 Catálogo / Tienda E-Commerce + IA',
    'ecommerce_tienda': '🛒 Catálogo / Tienda E-Commerce + IA',
    'ia_natoh': '🤖 Agente de IA Conversacional 24/7',
    'natoh_radar': '📡 NatoH Radar B2B (Revisión Humana · Sin Bot Auto)'
};

async function fetchQualificationStats() {
    try {
        const res = await fetchAPI('/leads/qualification-stats');
        const data = await res.json();
        if (data && data.success && data.stats) {
            const s = data.stats;
            const rateEl = getEl('rtQualifiedRate');
            if (rateEl) rateEl.textContent = `${s.qualificationRate || 0}%`;
            const qCountEl = getEl('rtQualifiedCount');
            if (qCountEl) qCountEl.textContent = (s.qualified || 0).toLocaleString();
            const dCountEl = getEl('rtDiscardedCount');
            if (dCountEl) dCountEl.textContent = (s.discarded || 0).toLocaleString();

            if (s.total > 0 && s.qualified === 0 && s.discarded === 0 && !window._autoQualifyRan) {
                window._autoQualifyRan = true;
                console.log("⚙️ Ejecutando auditoría y calificación de leads en cola...");
                fetchAPI('/leads/auto-qualify-all', { method: 'POST' })
                    .then(r => r.json())
                    .then(() => fetchQualificationStats())
                    .catch(() => {});
            }
        }
    } catch (e) {
        console.error('Error fetching qualification stats:', e);
    }
}

window._skippedTargetKeys = [];

async function fetchNextScrapingTarget(forceShuffle = false) {
    const reasonEl = getEl('targetReason');
    if (reasonEl) reasonEl.textContent = 'Consultando memoria de zonas NatoH Systems y calculando próximo objetivo sin solapamiento...';

    try {
        const citySel = getEl('agent1CityFilter')?.value || '';
        const rubroSel = getEl('agent1RubroFilter')?.value || '';
        if (forceShuffle && window.currentTargetPlan?.zone?.id && window.currentTargetPlan?.rubro?.id) {
            const curKey = `${window.currentTargetPlan.zone.id}::${window.currentTargetPlan.rubro.id}`;
            if (!window._skippedTargetKeys.includes(curKey)) window._skippedTargetKeys.push(curKey);
            if (window._skippedTargetKeys.length > 25) window._skippedTargetKeys.shift();
        } else if (!forceShuffle) {
            window._skippedTargetKeys = [];
        }

        const params = new URLSearchParams();
        if (citySel) params.set('city', citySel);
        if (rubroSel) params.set('rubro', rubroSel);
        if (window._skippedTargetKeys.length > 0) params.set('exclude', window._skippedTargetKeys.join(','));
        const qs = params.toString() ? `?${params.toString()}` : '';

        const res = await fetchAPI(`/scraper/next-target${qs}`);
        const data = await res.json();

        if (data && data.success) {
            window.currentTargetPlan = data;
            renderScraperTargetWidget(data);
        } else {
            if (reasonEl) reasonEl.textContent = 'No se pudo obtener la próxima recomendación.';
        }
    } catch (e) {
        console.error('Error fetching next target:', e);
        if (reasonEl) reasonEl.textContent = 'Error de conexión con el Agente 1.';
    }
}

window._zmHistoryData = [];
window._zmCatalogData = null;
window._zmPendingData = [];

async function openZonesHistoryModal(initialTab = 'history') {
    const modal = document.getElementById('zonesManagerModal');
    if (!modal) return;
    modal.style.display = 'flex';
    switchZonesModalTab(initialTab);
    await refreshZonesManagerModalData();
}

function closeZonesManagerModal() {
    const modal = document.getElementById('zonesManagerModal');
    if (modal) modal.style.display = 'none';
}

function switchZonesModalTab(tab = 'history') {
    const panels = {
        history: document.getElementById('zmPanelHistory'),
        config: document.getElementById('zmPanelConfig'),
        pending: document.getElementById('zmPanelPending')
    };
    const btns = {
        history: document.getElementById('zmTabBtnHistory'),
        config: document.getElementById('zmTabBtnConfig'),
        pending: document.getElementById('zmTabBtnPending')
    };
    Object.entries(panels).forEach(([k, el]) => {
        if (el) el.style.display = k === tab ? 'block' : 'none';
    });
    Object.entries(btns).forEach(([k, btn]) => {
        if (!btn) return;
        if (k === tab) {
            btn.style.background = '#00a884';
            btn.style.color = '#0b141a';
            btn.style.border = 'none';
            btn.style.fontWeight = '700';
        } else {
            btn.style.background = '#202c33';
            btn.style.color = '#aebac1';
            btn.style.border = '1px solid #2f3b43';
            btn.style.fontWeight = '600';
        }
    });
}

async function refreshZonesManagerModalData() {
    try {
        const [histRes, catRes, pendRes] = await Promise.all([
            fetchAPI('/scraper/zones-history?limit=300'),
            fetchAPI('/scraper/catalog'),
            fetchAPI('/scraper/pending-targets?limit=40')
        ]);
        const [histData, catData, pendData] = await Promise.all([histRes.json(), catRes.json(), pendRes.json()]);

        if (histData?.success) {
            window._zmHistoryData = histData.records || [];
            const cEl = document.getElementById('zmCountHistory');
            if (cEl) cEl.textContent = String(histData.totalScannedCombinations || window._zmHistoryData.length);
            const covPill = document.getElementById('zmCoveragePill');
            if (covPill) covPill.textContent = `Cobertura: ${histData.coveragePercent || 0}% (${histData.totalScannedCombinations || 0}/${histData.totalPossibleCombinations || 0})`;
            renderScannedZonesTable();
        }
        if (catData?.success) {
            window._zmCatalogData = catData;
            renderScraperConfigTab();
            syncCrmCustomRubroFilter(catData);
        }
        if (pendData?.success) {
            window._zmPendingData = pendData.pending || [];
            const pEl = document.getElementById('zmCountPending');
            if (pEl) pEl.textContent = String(pendData.totalVirgin || window._zmPendingData.length);
            renderPendingZonesTable();
        }
    } catch (e) {
        console.error('Error refrescando Gestor de Zonas:', e);
    }
}

function syncCrmCustomRubroFilter(catData) {
    const sel = document.getElementById('agent1RubroFilter');
    if (!sel || !catData?.rubros) return;
    const existingValues = new Set(Array.from(sel.options).map(o => o.value));
    catData.rubros.filter(r => r.isCustom).forEach(r => {
        if (!existingValues.has(r.id)) {
            const opt = document.createElement('option');
            opt.value = r.id;
            opt.textContent = `⭐ ${r.label} (Personalizado)`;
            sel.insertBefore(opt, sel.options[1] || null);
        }
    });
}

function renderScannedZonesTable() {
    const container = document.getElementById('zmHistoryList');
    if (!container) return;
    const q = (document.getElementById('zmHistorySearch')?.value || '').toLowerCase().trim();
    const list = (window._zmHistoryData || []).filter(r => {
        if (!q) return true;
        return `${r.zoneName || ''} ${r.zoneId || ''} ${r.keywordLabel || ''} ${r.keyword || ''} ${r.searchQuery || ''}`.toLowerCase().includes(q);
    });

    if (list.length === 0) {
        container.innerHTML = `<div style="text-align:center; padding: 28px; color:#8696a0; background:#182229; border-radius:10px; border:1px dashed #2f3b43;">
            ${q ? 'No hay lugares escaneados que coincidan con ese filtro.' : 'Aún no hay lugares guardados en el historial. Al raspar desde la extensión o marcar una zona acá, aparecerán automáticamente y nunca se repetirán.'}
        </div>`;
        return;
    }

    container.innerHTML = list.map(r => {
        const dt = r.lastScannedAt || r.scannedAt || r.updatedAt;
        const dtStr = dt ? new Date(dt).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-';
        const srcBadge = r.source === 'extension_auto' ? '🤖 Auto GPS' : r.source === 'extension_manual' ? '📍 Extensión' : r.source === 'crm_manual' ? '🖥️ CRM' : '📥 Ingesta';
        const mapsBtn = r.googleMapsUrl
            ? `<a href="${escapeHtml(r.googleMapsUrl)}" target="_blank" style="background:#202c33; color:#53bdeb; border:1px solid #53bdeb44; padding:5px 9px; border-radius:6px; font-size:11px; text-decoration:none; font-weight:600;">🗺️ Maps</a>`
            : '';
        return `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; background:#182229; border:1px solid #2a3942; border-radius:10px; padding:11px 14px; flex-wrap:wrap;">
            <div style="min-width: 240px; flex: 1;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <strong style="color:#e9edef; font-size:13px;">📍 ${escapeHtml(r.zoneName || r.zoneId)}</strong>
                    <span style="background:#00a88422; color:#00a884; padding:2px 8px; border-radius:99px; font-size:11px; font-weight:600;">🏢 ${escapeHtml(r.keywordLabel || r.keyword)}</span>
                    <span style="background:#202c33; color:#8696a0; padding:2px 7px; border-radius:6px; font-size:10px;">${srcBadge}</span>
                </div>
                <div style="font-size:11px; color:#8696a0; margin-top:4px;">
                    ✅ <strong style="color:#25d366;">${r.validLeadsIngested || 0}</strong> calificados · 📋 ${r.totalLeadsFound || 0} vistos · 🔄 ${r.duplicatesSkipped || 0} dup. · 🕒 ${dtStr}
                </div>
            </div>
            <div style="display:flex; align-items:center; gap:6px;">
                ${mapsBtn}
                <button onclick="deleteScannedZoneRecord('${escapeHtml(String(r._id))}')" title="Quitar del historial para permitir volver a raspar este lugar" style="background:#ef535020; color:#ff8a80; border:1px solid #ef535055; padding:5px 10px; border-radius:6px; font-size:11px; font-weight:600; cursor:pointer;">🔄 Liberar</button>
            </div>
        </div>`;
    }).join('');
}

async function deleteScannedZoneRecord(id) {
    if (!confirm('¿Liberar este lugar del historial? Volverá a estar disponible para raspar.')) return;
    try {
        const res = await fetchAPI(`/scraper/zones-history/${encodeURIComponent(id)}`, { method: 'DELETE' });
        const data = await res.json();
        if (data?.success) {
            await refreshZonesManagerModalData();
            await fetchNextScrapingTarget(false);
        }
    } catch (e) {
        alert('Error liberando zona: ' + e.message);
    }
}

function renderScraperConfigTab() {
    const cat = window._zmCatalogData;
    if (!cat) return;
    const cfg = cat.config || {};

    const dirEl = document.getElementById('zmCfgDirection');
    const spdEl = document.getElementById('zmCfgSpeed');
    const skipExEl = document.getElementById('zmCfgSkipExisting');
    const skipZEl = document.getElementById('zmCfgSkipZones');
    if (dirEl) dirEl.value = cfg.defaultDirection || 'bottom-up';
    if (spdEl) spdEl.value = cfg.speedPreset || 'balanced';
    if (skipExEl) skipExEl.checked = cfg.skipExistingLeads !== false;
    if (skipZEl) skipZEl.checked = cfg.skipScannedZones !== false;

    const customZonesEl = document.getElementById('zmCustomZonesList');
    if (customZonesEl) {
        const cz = cfg.customZones || [];
        customZonesEl.innerHTML = cz.length
            ? cz.map(z => `<span style="display:inline-flex; align-items:center; gap:6px; background:#0f2836; border:1px solid #53bdeb55; color:#e9edef; padding:4px 9px; border-radius:99px; font-size:11px;">📍 ${escapeHtml(z.name)} <button onclick="removeCustomZoneFromCrm('${escapeHtml(z.id)}')" style="background:none; border:none; color:#ff8a80; cursor:pointer; font-weight:700; padding:0;">✕</button></span>`).join('')
            : '<span style="font-size:11px; color:#8696a0;">Todavía no agregaste lugares propios.</span>';
    }

    const customRubrosEl = document.getElementById('zmCustomRubrosList');
    if (customRubrosEl) {
        const cr = cfg.customRubros || [];
        customRubrosEl.innerHTML = cr.length
            ? cr.map(r => `<span style="display:inline-flex; align-items:center; gap:6px; background:#251636; border:1px solid #c084fc55; color:#e9edef; padding:4px 9px; border-radius:99px; font-size:11px;">🏢 ${escapeHtml(r.label)} <button onclick="removeCustomRubroFromCrm('${escapeHtml(r.id)}')" style="background:none; border:none; color:#ff8a80; cursor:pointer; font-weight:700; padding:0;">✕</button></span>`).join('')
            : '<span style="font-size:11px; color:#8696a0;">Todavía no agregaste rubros propios.</span>';
    }

    const citiesEl = document.getElementById('zmCitiesToggleGrid');
    if (citiesEl) {
        citiesEl.innerHTML = (cat.cities || []).map(c => {
            const on = c.enabled !== false;
            return `<button onclick="toggleCityEnabledCrm('${escapeHtml(c.id)}')" style="padding:6px 11px; border-radius:99px; font-size:11px; font-weight:600; cursor:pointer; border:1px solid ${on ? '#00a88488' : '#3b4a54'}; background:${on ? '#00a88422' : '#111b21'}; color:${on ? '#00e6b8' : '#667781'}; text-decoration:${on ? 'none' : 'line-through'};">${on ? '✅' : '🚫'} ${escapeHtml(c.name)}</button>`;
        }).join('');
    }

    const rubrosEl = document.getElementById('zmRubrosToggleGrid');
    if (rubrosEl) {
        rubrosEl.innerHTML = (cat.rubros || []).map(r => {
            const on = r.enabled !== false;
            return `<button onclick="toggleRubroEnabledCrm('${escapeHtml(r.id)}')" style="padding:5px 10px; border-radius:99px; font-size:11px; font-weight:600; cursor:pointer; border:1px solid ${on ? '#53bdeb66' : '#3b4a54'}; background:${on ? '#53bdeb1c' : '#111b21'}; color:${on ? '#e9edef' : '#667781'}; text-decoration:${on ? 'none' : 'line-through'};">${on ? '✓' : '✕'} ${escapeHtml(r.label)}</button>`;
        }).join('');
    }
}

async function saveScraperConfigPatch(patch) {
    const res = await fetchAPI('/scraper/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
    });
    const data = await res.json();
    if (data?.success) {
        await refreshZonesManagerModalData();
        await fetchNextScrapingTarget(false);
    }
    return data;
}

async function saveScraperPrefsFromCrm() {
    await saveScraperConfigPatch({
        defaultDirection: document.getElementById('zmCfgDirection')?.value || 'bottom-up',
        speedPreset: document.getElementById('zmCfgSpeed')?.value || 'balanced',
        skipExistingLeads: Boolean(document.getElementById('zmCfgSkipExisting')?.checked),
        skipScannedZones: Boolean(document.getElementById('zmCfgSkipZones')?.checked)
    });
    ui.modal.show('Guardado', 'Preferencias del scraper guardadas y sincronizadas con la Extensión de Chrome.', 'success', [{ text: 'OK', value: true, color: '#00a884' }]);
}

async function addCustomZoneFromCrm() {
    const nameInp = document.getElementById('zmNewZoneName');
    const cityInp = document.getElementById('zmNewZoneCity');
    const name = (nameInp?.value || '').trim();
    if (!name) return alert('Escribí el nombre del lugar o localidad (ej: Quilmes Oeste).');
    const current = window._zmCatalogData?.config?.customZones || [];
    await saveScraperConfigPatch({
        customZones: [...current, { name, city: cityInp?.value || 'custom', enabled: true }]
    });
    if (nameInp) nameInp.value = '';
}

async function removeCustomZoneFromCrm(id) {
    const current = window._zmCatalogData?.config?.customZones || [];
    await saveScraperConfigPatch({
        customZones: current.filter(z => z.id !== id)
    });
}

async function addCustomRubroFromCrm() {
    const labelInp = document.getElementById('zmNewRubroLabel');
    const queryInp = document.getElementById('zmNewRubroQuery');
    const solInp = document.getElementById('zmNewRubroSol');
    const label = (labelInp?.value || '').trim();
    const query = (queryInp?.value || '').trim() || label;
    if (!label) return alert('Escribí el nombre del rubro.');
    const current = window._zmCatalogData?.config?.customRubros || [];
    await saveScraperConfigPatch({
        customRubros: [...current, { label, query, targetSolution: solInp?.value || 'ia_natoh', priority: 10, enabled: true }]
    });
    if (labelInp) labelInp.value = '';
    if (queryInp) queryInp.value = '';
}

async function removeCustomRubroFromCrm(id) {
    const current = window._zmCatalogData?.config?.customRubros || [];
    await saveScraperConfigPatch({
        customRubros: current.filter(r => r.id !== id)
    });
}

async function toggleCityEnabledCrm(cityId) {
    const disabled = new Set(window._zmCatalogData?.config?.disabledCities || []);
    if (disabled.has(cityId)) disabled.delete(cityId); else disabled.add(cityId);
    await saveScraperConfigPatch({ disabledCities: Array.from(disabled) });
}

async function toggleRubroEnabledCrm(rubroId) {
    const disabled = new Set(window._zmCatalogData?.config?.disabledRubroIds || []);
    if (disabled.has(rubroId)) disabled.delete(rubroId); else disabled.add(rubroId);
    await saveScraperConfigPatch({ disabledRubroIds: Array.from(disabled) });
}

function renderPendingZonesTable() {
    const container = document.getElementById('zmPendingList');
    if (!container) return;
    const list = window._zmPendingData || [];
    if (list.length === 0) {
        container.innerHTML = '<div style="padding:24px; text-align:center; color:#8696a0;">¡Ya escaneaste todas las combinaciones habilitadas! Agregá lugares nuevos en la pestaña Configurar.</div>';
        return;
    }
    container.innerHTML = list.map((item, idx) => `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; background:#182229; border:1px solid #2a3942; border-radius:10px; padding:10px 14px; flex-wrap:wrap;">
            <div>
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <span style="color:#8696a0; font-size:11px;">#${idx + 1}</span>
                    <strong style="color:#e9edef; font-size:13px;">📍 ${escapeHtml(item.zone.name)}</strong>
                    ${item.zone.isCustom ? '<span style="background:#53bdeb22; color:#53bdeb; padding:1px 6px; border-radius:6px; font-size:10px;">Personalizado</span>' : ''}
                    <span style="background:#7e57c225; color:#d1b3ff; padding:2px 8px; border-radius:99px; font-size:11px;">🏢 ${escapeHtml(item.rubro.label)}</span>
                </div>
                <div style="font-size:11px; color:#8696a0; margin-top:3px;">Búsqueda: "${escapeHtml(item.searchQuery)}"</div>
            </div>
            <div style="display:flex; gap:6px;">
                <a href="${escapeHtml(item.googleMapsUrl)}" target="_blank" style="background:#00a884; color:#0b141a; padding:6px 11px; border-radius:7px; font-size:11px; font-weight:700; text-decoration:none;">🗺️ Abrir en Maps</a>
                <button onclick="markSpecificZoneScanned('${escapeHtml(item.zone.id)}','${escapeHtml(item.zone.name)}','${escapeHtml(item.zone.city)}','${escapeHtml(item.rubro.id)}','${escapeHtml(item.rubro.label)}')" style="background:#202c33; color:#e9edef; border:1px solid #3b4a54; padding:6px 10px; border-radius:7px; font-size:11px; cursor:pointer;">✅ Marcar Hecho</button>
            </div>
        </div>
    `).join('');
}

async function markSpecificZoneScanned(zoneId, zoneName, city, keyword, keywordLabel) {
    await fetchAPI('/scraper/mark-scanned', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ zoneId, zoneName, city, keyword, keywordLabel, source: 'crm_manual', notes: 'Marcado desde Gestor de Zonas CRM' })
    });
    await refreshZonesManagerModalData();
    await fetchNextScrapingTarget(false);
}

function renderScraperTargetWidget(target) {
    if (!target) return;

    const zName = getEl('targetZoneName');
    const zCity = getEl('targetZoneCity');
    const rLabel = getEl('targetRubroLabel');
    const sQuery = getEl('targetSearchQuery');
    const solLabel = getEl('targetSolutionLabel');
    const reasonEl = getEl('targetReason');
    const badgeEl = getEl('targetStatusBadge');
    const covEl = getEl('targetCoverageStats');
    const histEl = getEl('targetHistoryCount');

    if (zName) zName.textContent = target.zone ? target.zone.name : '-';
    if (zCity) zCity.textContent = target.zone ? `${target.zone.city} (zoom ${target.zone.zoom || 15}z)` : 'Argentina';
    if (rLabel) rLabel.textContent = target.rubro ? target.rubro.label : '-';
    if (sQuery) sQuery.textContent = target.searchQuery ? `"${target.searchQuery}"` : '-';
    
    if (solLabel) {
        const rawSol = target.rubro ? target.rubro.targetSolution : '';
        solLabel.textContent = SOLUTION_LABELS[rawSol] || rawSol || 'Propuesta a Medida';
    }
    if (reasonEl) reasonEl.textContent = target.reason || 'Objetivo óptimo para minería de prospectos.';

    if (badgeEl) {
        if (target.isNewTarget) {
            badgeEl.textContent = 'Nueva Zona';
            badgeEl.style.background = '#00a88426';
            badgeEl.style.color = '#00a884';
        } else {
            badgeEl.textContent = 'Re-escaneo Ciclo';
            badgeEl.style.background = '#ff980026';
            badgeEl.style.color = '#ff9800';
        }
    }

    // Fetch history metrics for coverage display
    fetchAPI('/scraper/zones-history?limit=1')
        .then(r => r.json())
        .then(histData => {
            if (histData && histData.success) {
                if (covEl) covEl.textContent = `${histData.coveragePercent || 0}% Cobertura`;
                const maxCombos = histData.totalPossibleCombinations || 390;
                if (histEl) histEl.textContent = `${histData.totalScannedCombinations || 0} de ${maxCombos} cuadrículas`;
            }
        })
        .catch(() => {});
}

function openTargetInGoogleMaps() {
    if (!window.currentTargetPlan || !window.currentTargetPlan.googleMapsUrl) {
        alert('Cargando próximo objetivo...');
        return;
    }
    window.open(window.currentTargetPlan.googleMapsUrl, '_blank');
}

function copyTargetSearchQuery() {
    if (!window.currentTargetPlan || !window.currentTargetPlan.searchQuery) {
        alert('Cargando próximo objetivo...');
        return;
    }
    navigator.clipboard.writeText(window.currentTargetPlan.searchQuery).then(() => {
        ui.modal.show('Copiado', `Búsqueda copiada al portapapeles:\n\n"${window.currentTargetPlan.searchQuery}"`, 'success', [{ text: 'OK', value: true, color: '#00a884' }]);
    }).catch(() => {
        prompt('Copia manualmente:', window.currentTargetPlan.searchQuery);
    });
}

async function markCurrentTargetScanned() {
    if (!window.currentTargetPlan || !window.currentTargetPlan.zone || !window.currentTargetPlan.rubro) {
        alert('No hay objetivo activo para marcar.');
        return;
    }

    const { zone, rubro } = window.currentTargetPlan;
    try {
        const res = await fetchAPI('/scraper/mark-scanned', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                zoneId: zone.id,
                zoneName: zone.name,
                city: zone.city,
                keyword: rubro.id,
                keywordLabel: rubro.label,
                center: zone.center,
                zoom: zone.zoom,
                notes: 'Marcado manualmente desde Dashboard CRM'
            })
        });
        const data = await res.json();
        if (data && data.success) {
            await ui.modal.show(
                'Zona Registrada',
                `Se guardó la cuadrícula [${zone.name} - ${rubro.label}] en la memoria persistente.\nCalculando siguiente zona no explorada...`,
                'success',
                [{ text: 'Continuar', value: true, color: '#00a884' }]
            );
            await fetchNextScrapingTarget(true);
        } else {
            alert(`Error registrando zona: ${data.error || 'Error desconocido'}`);
        }
    } catch (e) {
        console.error('Error marking zone scanned:', e);
        alert('Error de conexión al marcar la zona.');
    }
}

// Global exports multi-agente
async function fetchNotInterestedStudy(force = false) {
    const container = document.getElementById('notInterestedStudyContainer');
    const btn = document.getElementById('btnRunNotIntStudy');
    if (btn && force) {
        btn.disabled = true;
        btn.innerHTML = '<span class="material-icons rotating" style="font-size: 16px;">sync</span> Estudiando con ChatGPT...';
    }
    try {
        const endpoint = force ? '/leads/study-not-interested' : '/leads/not-interested-study';
        const res = await fetchAPI(endpoint, { method: force ? 'POST' : 'GET' });
        const data = await res.json();
        if (data && data.success && data.study) {
            renderNotInterestedStudy(data.study);
        }
    } catch (e) {
        console.warn('Error fetching not interested study:', e);
        if (container) container.innerHTML = '<p style="color:#8696a0;">No se pudo cargar el estudio en este momento.</p>';
    } finally {
        if (btn && force) {
            btn.disabled = false;
            btn.innerHTML = '<span class="material-icons" style="font-size: 16px;">auto_awesome</span> Analizar con ChatGPT Ahora';
        }
    }
}

function renderNotInterestedStudy(study) {
    const container = document.getElementById('notInterestedStudyContainer');
    const humanBadge = document.getElementById('notIntHumanBadge');
    const botsBadge = document.getElementById('notIntFilteredBotsBadge');

    if (humanBadge) humanBadge.textContent = `👤 Humanos No Interesados: ${study.totalHumanNotInterested || 0}`;
    if (botsBadge) botsBadge.textContent = `🤖 Auto-Replies / Otros Bots Ignorados: ${study.totalAutomatedOrBotsFilteredOut || 0}`;
    if (!container) return;

    const ai = study.aiStudy || {};
    const cats = Array.isArray(study.breakdownByCategory) ? study.breakdownByCategory : [];
    const hiddenObj = Array.isArray(ai.hiddenObjections) ? ai.hiddenObjections : [];
    const leads = Array.isArray(study.leads) ? study.leads : [];

    const catsHtml = cats.map(c => `
        <div style="background: #111b21; padding: 10px 14px; border-radius: 8px; border: 1px solid #202c33;">
            <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 6px;">
                <span style="color: #e9edef; font-weight: 600;">${escapeHtml(c.label)}</span>
                <span style="color: #ff9800; font-weight: 700;">${c.count} (${c.percentage}%)</span>
            </div>
            <div style="height: 6px; background: #202c33; border-radius: 3px; overflow: hidden;">
                <div style="height: 100%; width: ${Math.max(4, c.percentage)}%; background: #ff9800;"></div>
            </div>
        </div>
    `).join('');

    const objectionsHtml = hiddenObj.map(o => `
        <div style="background: #111b21; padding: 12px 14px; border-radius: 10px; border-left: 3px solid #00a884;">
            <div style="font-size: 13px; font-weight: 700; color: #e9edef; margin-bottom: 4px;">${escapeHtml(o.pattern || '')}</div>
            <div style="font-size: 12px; color: #8696a0; margin-bottom: 4px;">💬 <i>"${escapeHtml(o.whatTheySay || '')}"</i></div>
            <div style="font-size: 12px; color: #aebac1; margin-bottom: 4px;">🧠 <b>Qué piensan realmente:</b> ${escapeHtml(o.realMeaning || '')}</div>
            <div style="font-size: 12px; color: #25d366;">🎯 <b>Ajuste de Venta / Rebote:</b> ${escapeHtml(o.howToFixInPitch || '')}</div>
        </div>
    `).join('');

    const leadsRowsHtml = leads.slice(0, 15).map(l => `
        <div style="background: #111b21; padding: 12px 14px; border-radius: 8px; border: 1px solid #202c33; display: flex; flex-direction: column; gap: 5px;">
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                <div>
                    <strong style="color: #e9edef; font-size: 13px;">${escapeHtml(l.name)}</strong>
                    <span style="color: #8696a0; font-size: 11px; margin-left: 6px;">(${escapeHtml(l.category || 'Comercio')})</span>
                </div>
                <div style="display: flex; gap: 6px; align-items: center;">
                    <span style="background: rgba(255, 152, 0, 0.14); color: #ffb74d; padding: 2px 8px; border-radius: 12px; font-size: 11px; font-weight: 600;">
                        ⏱️ ${escapeHtml(l.responseDelayFormatted || 'Diferido')} (Msg ${l.respondedAtMessageNumber || 4}/4)
                    </span>
                    <span style="background: rgba(239, 83, 80, 0.14); color: #ef5350; padding: 2px 8px; border-radius: 12px; font-size: 11px;">
                        ${escapeHtml(l.rejectionCategoryLabel || l.rejectionCategory)}
                    </span>
                </div>
            </div>
            <div style="color: #fff; font-size: 12.5px; background: #182229; padding: 7px 10px; border-radius: 6px;">
                💬 "${escapeHtml(l.whatsappResponse)}"
            </div>
            ${l.rejectionStudy ? `<div style="color: #aebac1; font-size: 11.5px;">🧠 <b>Estudio ChatGPT:</b> ${escapeHtml(l.rejectionStudy)}</div>` : ''}
            ${l.rejectionImprovementTip ? `<div style="color: #00a884; font-size: 11.5px;">💡 <b>Acción sugerida:</b> ${escapeHtml(l.rejectionImprovementTip)}</div>` : ''}
        </div>
    `).join('');

    container.innerHTML = `
        <div style="background: #182229; border: 1px solid #2a3942; border-radius: 10px; padding: 14px; margin-bottom: 16px;">
            <div style="font-size: 13px; font-weight: 700; color: #ffb74d; margin-bottom: 6px;">📊 Diagnóstico Estratégico de ChatGPT</div>
            <div style="font-size: 13px; color: #e9edef; line-height: 1.5;">${escapeHtml(ai.executiveSummary || '')}</div>
            ${ai.timingAndStepAnalysis ? `<div style="font-size: 12px; color: #8696a0; margin-top: 8px;">⏱️ <b>Análisis de Tiempo de Respuesta:</b> ${escapeHtml(ai.timingAndStepAnalysis)}</div>` : ''}
        </div>

        ${catsHtml ? `
        <div style="margin-bottom: 16px;">
            <div style="font-size: 12px; font-weight: 700; color: #8696a0; text-transform: uppercase; margin-bottom: 8px;">Motivos Reales de "No Interesado" (Humanos Posteriores)</div>
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px;">
                ${catsHtml}
            </div>
        </div>` : ''}

        ${objectionsHtml ? `
        <div style="margin-bottom: 16px;">
            <div style="font-size: 12px; font-weight: 700; color: #8696a0; text-transform: uppercase; margin-bottom: 8px;">Patrones Detectados por ChatGPT y Cómo Destrabarlos</div>
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px;">
                ${objectionsHtml}
            </div>
        </div>` : ''}

        <div>
            <div style="font-size: 12px; font-weight: 700; color: #8696a0; text-transform: uppercase; margin-bottom: 8px;">Respuestas Humanas de "No Interesados" Estudiadas (${leads.length})</div>
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 10px; max-height: 420px; overflow-y: auto; padding-right: 4px;">
                ${leadsRowsHtml || '<p style="color:#8696a0;">No hay respuestas humanas de rechazo registradas.</p>'}
            </div>
        </div>
    `;
}

async function fetchAiRoutePlan(force = false) {
    const bodyEl = document.getElementById('aiGeoRouteBody');
    if (bodyEl && force) {
        bodyEl.innerHTML = '<div style="padding:14px;color:#c4b5fd;">🧠 ChatGPT está analizando tus 5.000+ leads, provincias vírgenes y tasa de calificación para armar tu Ruta Nacional...</div>';
    }
    try {
        const endpoint = force ? '/scraper/ai-plan-route' : '/scraper/ai-route-plan';
        const res = await fetchAPI(endpoint, {
            method: force ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json' },
            ...(force ? { body: JSON.stringify({ focus: 'national' }) } : {})
        });
        const data = await res.json();
        if (data?.success && data.plan) {
            renderAiRoutePlan(data.plan);
        }
    } catch (e) {
        if (bodyEl) bodyEl.innerHTML = `<span style="color:#ef5350;">Error cargando Ruta IA: ${escapeHtml(e.message)}</span>`;
    }
}

function renderAiRoutePlan(plan) {
    const bodyEl = document.getElementById('aiGeoRouteBody');
    if (!bodyEl || !plan) return;

    const provs = (plan.provinceScorecard || []).map(p => {
        const satColor = p.saturation === 'saturado' ? '#ff8a80' : p.saturation === 'parcial' ? '#ffd54f' : '#34d399';
        const satBg = p.saturation === 'saturado' ? '#ef53501f' : p.saturation === 'parcial' ? '#f59e0b1f' : '#10b9811f';
        const icon = p.saturation === 'saturado' ? '🔴' : p.saturation === 'parcial' ? '🟡' : '🟢';
        return `<span style="display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:99px;font-size:11px;background:${satBg};border:1px solid ${satColor}55;color:${satColor};font-weight:600;" title="${p.leadsTotal} leads | ${p.scannedZonesCount}/${p.totalSubZones} subzonas escaneadas">
            ${icon} ${escapeHtml(p.province)}: <strong style="color:#fff;">${p.leadsTotal}</strong>
        </span>`;
    }).join('');

    const routeCards = (plan.recommendedRoute || []).map((step, i) => {
        const done = Boolean(step.alreadyScanned);
        return `
        <div style="background:${done ? '#0e191e' : '#111b21'}; border:1px solid ${done ? '#25d36655' : (step.isInteriorProvince ? '#7c3aed66' : '#2a3942')}; border-radius:10px; padding:11px 13px; display:flex; flex-direction:column; justify-content:space-between; gap:8px; opacity:${done ? '0.68' : '1'};">
            <div>
                <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:5px;">
                    <span style="font-size:10px; font-weight:800; padding:2px 7px; border-radius:99px; background:${step.isInteriorProvince ? '#7c3aed33' : '#0284c733'}; color:${step.isInteriorProvince ? '#d8b4fe' : '#7dd3fc'};">
                        #${i + 1} · 🇦🇷 ${escapeHtml(step.province)}
                    </span>
                    <span style="font-size:10px; font-weight:700; color:${done ? '#25d366' : '#ffb74d'};">
                        ${done ? '✅ Escaneada' : `⭐ ${step.priorityScore || 90}/100`}
                    </span>
                </div>
                <div style="font-size:13px; font-weight:700; color:#e9edef;">📍 ${escapeHtml(step.zoneName)}</div>
                <div style="font-size:11.5px; font-weight:600; color:#00d4a1; margin-top:2px;">🏢 ${escapeHtml(step.rubroLabel)}</div>
                <div style="font-size:11px; color:#aebac1; margin-top:5px; line-height:1.4;">${escapeHtml(step.whyGoHere || '')}</div>
                ${step.bestOfferAngle ? `<div style="font-size:10.5px; color:#ffd54f; margin-top:4px;">💡 ${escapeHtml(step.bestOfferAngle)}</div>` : ''}
            </div>
            <div style="display:flex; gap:6px; margin-top:4px;">
                <a href="${escapeHtml(step.googleMapsUrl)}" target="_blank" style="flex:1; text-align:center; background:#00a884; color:#0b141a; font-weight:700; font-size:11px; padding:6px 8px; border-radius:7px; text-decoration:none;">🗺️ Abrir en Maps</a>
                ${!done ? `<button onclick="markSpecificZoneScanned('${escapeHtml(step.zoneId)}','${escapeHtml(step.zoneName)}','${escapeHtml(step.city)}','${escapeHtml(step.rubroId)}','${escapeHtml(step.rubroLabel)}')" style="background:#202c33; color:#e9edef; border:1px solid #3b4a54; padding:6px 9px; border-radius:7px; font-size:11px; cursor:pointer;">✓ Hecho</button>` : ''}
            </div>
        </div>`;
    }).join('');

    bodyEl.innerHTML = `
        <div style="background:#111b21; border:1px solid #7c3aed44; border-left:3px solid #8b5cf6; border-radius:9px; padding:11px 14px; margin-bottom:12px;">
            <div style="font-size:12.5px; color:#e9edef; line-height:1.45;"><strong>Diagnóstico IA de toda la base:</strong> ${escapeHtml(plan.executiveDiagnosis || '')}</div>
            <div style="font-size:11.5px; color:#aebac1; margin-top:5px; line-height:1.4;">🇦🇷 <strong>Estrategia Federal:</strong> ${escapeHtml(plan.provinceStrategy || '')}</div>
        </div>

        <div style="margin-bottom:12px;">
            <div style="font-size:11px; color:#8696a0; text-transform:uppercase; font-weight:700; margin-bottom:6px;">Mapa de Saturación por Provincia / Región (🟢 Virgen · 🟡 Parcial · 🔴 Saturado)</div>
            <div style="display:flex; flex-wrap:wrap; gap:6px;">${provs}</div>
        </div>

        <div style="font-size:11px; color:#8696a0; text-transform:uppercase; font-weight:700; margin-bottom:8px;">Próximos ${plan.recommendedRoute?.length || 0} Destinos Recomendados por ChatGPT (la Extensión sigue esta ruta automáticamente)</div>
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap:10px;">
            ${routeCards}
        </div>
    `;
}

async function runFullDatabaseAnalysisFromCrm() {
    const btn = document.getElementById('btnAnalyzeAllGeo');
    const orig = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="material-icons rotating" style="font-size:16px;">sync</span> Analizando toda la base + Ruta IA...';
    }
    try {
        const res = await fetchAPI('/scraper/analyze-all', { method: 'POST' });
        const data = await res.json();
        if (data?.success) {
            if (data.aiRoutePlan) renderAiRoutePlan(data.aiRoutePlan);
            await Promise.all([
                fetchNextScrapingTarget(false),
                fetchQualificationStats()
            ]);
            ui.modal.show(
                '🧠 Análisis Completo Finalizado',
                `Se analizó toda la base de datos en ${(data.durationMs / 1000).toFixed(1)}s:\n\n• 🗺️ Zonas históricas sincronizadas (anti-repetición): ${data.zonesSyncedFromHistory}\n• 🎯 Leads analizados (Dossier + Score): ${data.dossiersAndScoresAnalyzed}\n• 🌐 Sitios web auditados en cola: ${data.pendingWebsAudited}\n• 🚫 Descartados sin móvil: ${data.discardedUnqualified}\n• 🧠 Destinos en nueva Ruta IA Nacional: ${data.aiRoutePlan?.recommendedRoute?.length || 0}`,
                'success',
                [{ text: '¡Excelente!', value: true, color: '#00a884' }]
            );
        } else {
            alert('Error analizando base: ' + (data.error || 'Error desconocido'));
        }
    } catch (e) {
        alert('Error de red al analizar la base: ' + e.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = orig;
        }
    }
}

setTimeout(() => {
    fetchNotInterestedStudy(false);
    fetchAiRoutePlan(false);
}, 2500);

window.fetchAiRoutePlan = fetchAiRoutePlan;
window.renderAiRoutePlan = renderAiRoutePlan;
window.runFullDatabaseAnalysisFromCrm = runFullDatabaseAnalysisFromCrm;
window.fetchNotInterestedStudy = fetchNotInterestedStudy;
window.renderNotInterestedStudy = renderNotInterestedStudy;
window.escapeHtml = escapeHtml;
window.loadCopilotSuggestion = loadCopilotSuggestion;
window.applyCopilotReply = applyCopilotReply;
window.sendCopilotDirect = sendCopilotDirect;
window.dismissCopilotBox = dismissCopilotBox;
window.openSequencePreview = openSequencePreview;
window.copySequenceText = copySequenceText;
window.closeSequencePreviewModal = closeSequencePreviewModal;
window.analyzeSingleLeadDossier = analyzeSingleLeadDossier;
window.batchAnalyzePendingDossiers = batchAnalyzePendingDossiers;
window.fetchNextScrapingTarget = fetchNextScrapingTarget;
window.renderScraperTargetWidget = renderScraperTargetWidget;
window.openTargetInGoogleMaps = openTargetInGoogleMaps;
window.copyTargetSearchQuery = copyTargetSearchQuery;
window.markCurrentTargetScanned = markCurrentTargetScanned;
window.fetchQualificationStats = fetchQualificationStats;
window.prioritizeLeadInQueue = prioritizeLeadInQueue;
window.prioritizeCurrentModalLead = prioritizeCurrentModalLead;
window.openZonesHistoryModal = openZonesHistoryModal;
window.closeZonesManagerModal = closeZonesManagerModal;
window.switchZonesModalTab = switchZonesModalTab;
window.renderScannedZonesTable = renderScannedZonesTable;
window.deleteScannedZoneRecord = deleteScannedZoneRecord;
window.saveScraperPrefsFromCrm = saveScraperPrefsFromCrm;
window.addCustomZoneFromCrm = addCustomZoneFromCrm;
window.removeCustomZoneFromCrm = removeCustomZoneFromCrm;
window.addCustomRubroFromCrm = addCustomRubroFromCrm;
window.removeCustomRubroFromCrm = removeCustomRubroFromCrm;
window.toggleCityEnabledCrm = toggleCityEnabledCrm;
window.toggleRubroEnabledCrm = toggleRubroEnabledCrm;
window.markSpecificZoneScanned = markSpecificZoneScanned;
