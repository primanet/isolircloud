// Default Backend API endpoint for OneBilling Cloud
const DEFAULT_API_URL = 'https://api-main.onebilling.cloud';

// Get URL query params
const urlParams = new URLSearchParams(window.location.search);
const tenantIdParam = urlParams.get('tenantId') || urlParams.get('tenant') || null;
const apiBase = urlParams.get('api') || DEFAULT_API_URL;

let currentSettings = null;
let currentCompany = null;
let currentBanksList = [];
let currentCustomer = null;
let currentPrimaryInvoiceId = null;

// Payment Gateway State (mirrors portal_pelanggan CheckoutScreen - Cara A)
let currentChannels = [];
let currentPaymentType = null; // 'gateway' | 'manual' | null (selector)
let currentTransaction = null;
let currentReference = null;
let statusPollTimer = null;
let isPaid = false;
let toastTimer = null;

// Initialize Page
document.addEventListener('DOMContentLoaded', () => {
    const yearEl = document.getElementById('current-year');
    if (yearEl) yearEl.innerText = new Date().getFullYear();

    loadIsolirInfo();
    setupBillChecker();
    setupPaymentNavigation();
});

// 1. Load Data from Backend
async function loadIsolirInfo(customTenantId) {
    try {
        const tId = customTenantId || tenantIdParam;
        const queryStr = tId ? `?tenantId=${tId}&_t=${Date.now()}` : `?_t=${Date.now()}`;
        const res = await fetch(`${apiBase}/api/portal/isolir-info${queryStr}`);
        const data = await res.json();

        if (data.success) {
            currentCompany = data.company || {};
            currentSettings = data.settings || {};
            renderData(Boolean(tId));
        }
    } catch (err) {
        console.warn('[IsolirWeb] Gagal memuat data dari API, menggunakan tampilan standar:', err.message);
    }
}

// 2. Render Branding, Texts & ISOLIR_BANKS to UI
function renderData(isVerified = false) {
    // Branding
    if (currentCompany) {
        if (currentCompany.nama) {
            document.getElementById('isp-name').innerText = currentCompany.nama;
            document.getElementById('footer-isp').innerText = currentCompany.nama;
            document.title = `Pemberitahuan Isolir - ${currentCompany.nama}`;
        }
        const logoImg = document.getElementById('isp-logo');
        if (currentCompany.logo) {
            const logoUrl = currentCompany.logo.startsWith('http')
                ? currentCompany.logo
                : `${apiBase}${currentCompany.logo}`;
            logoImg.src = logoUrl;
            logoImg.style.display = 'block';
        } else {
            logoImg.style.display = 'none';
        }
    }

    // Texts & Theme
    if (currentSettings) {
        if (currentSettings.ISOLIR_TITLE) {
            document.getElementById('isolir-title').innerText = currentSettings.ISOLIR_TITLE;
        }
        if (currentSettings.ISOLIR_SUBTITLE) {
            document.getElementById('isolir-subtitle').innerText = currentSettings.ISOLIR_SUBTITLE;
        }
        document.getElementById('isolir-note').innerText =
            currentSettings.ISOLIR_NOTE ||
            'Setelah Anda menyelesaikan transfer, silakan klik tombol di bawah untuk mengirimkan bukti transfer via WhatsApp agar admin/sistem dapat memulihkan akses internet Anda segera.';

        // Multiple Banks Rendering (Tetap dari ISOLIR_BANKS)
        let banksList = currentSettings.ISOLIR_BANKS;
        if (!Array.isArray(banksList) || banksList.length === 0) {
            if (currentSettings.ISOLIR_BANK_NOREK) {
                banksList = [{
                    bank: currentSettings.ISOLIR_BANK_NAME || 'BANK BCA',
                    norek: currentSettings.ISOLIR_BANK_NOREK,
                    holder: currentSettings.ISOLIR_BANK_HOLDER || currentCompany?.nama || ''
                }];
            } else {
                banksList = [];
            }
        }
        currentBanksList = banksList;

        const banksContainer = document.getElementById('banks-container');
        if (banksContainer) {
            banksContainer.innerHTML = '';
            banksList.forEach(b => {
                const box = document.createElement('div');
                box.className = 'bank-box';
                box.innerHTML = `
                    <div class="bank-top">
                        <span class="bank-badge">${escapeHtml(b.bank || 'BANK')}</span>
                        <button type="button" class="btn-copy" onclick="copyRekening('${escapeHtml(b.norek)}')">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                            </svg>
                            <span>Salin No. Rek</span>
                        </button>
                    </div>
                    <div class="bank-number">${escapeHtml(b.norek || '-')}</div>
                    <div class="bank-holder">a.n <strong>${escapeHtml(b.holder || '-')}</strong></div>
                `;
                banksContainer.appendChild(box);
            });
        }

        // WhatsApp Button
        const waUrl = buildWhatsAppUrl(null);
        updateWhatsAppButtons(waUrl);

        // Theme Accent Color
        if (currentSettings.ISOLIR_THEME_COLOR) {
            document.documentElement.style.setProperty('--primary-alert', currentSettings.ISOLIR_THEME_COLOR);
            document.documentElement.style.setProperty('--border-accent', `${currentSettings.ISOLIR_THEME_COLOR}4D`);
        }

        // Reveal verified section saat URL tenant eksplisit (sebelum cek pelanggan)
        const verifiedSection = document.getElementById('verified-section');
        if (verifiedSection && !currentCustomer) {
            if (isVerified && banksList.length > 0) {
                verifiedSection.classList.remove('hidden');
                currentPaymentType = 'manual';
                renderPaymentViewState();
            } else if (!isVerified) {
                verifiedSection.classList.add('hidden');
            }
        }
    }
}

function buildWhatsAppUrl(customer) {
    const waPhone = currentSettings?.ISOLIR_CS_PHONE || '';
    if (!waPhone) return '';

    let cleanPhone = waPhone.replace(/[^0-9]/g, '');
    if (cleanPhone.startsWith('0')) cleanPhone = '62' + cleanPhone.substring(1);
    else if (cleanPhone.startsWith('8')) cleanPhone = '62' + cleanPhone;
    if (cleanPhone.length < 8) return '';

    let text = `Halo Admin ${currentCompany?.nama || 'Internet'},\n\nSaya ingin konfirmasi pembayaran tagihan internet yang sedang terisolir. Mohon bantuannya untuk diproses dan diaktifkan kembali. Terima kasih.`;
    if (customer) {
        if (customer.totalTagihan > 0) {
            text = `Halo Admin ${currentCompany?.nama || 'Internet'},\n\nSaya atas nama *${customer.nama}* (User: ${customer.mikrotikUser || '-'}), ingin konfirmasi pembayaran tagihan internet terisolir sebesar *Rp ${customer.totalTagihan.toLocaleString('id-ID')}*.\n\nBerikut bukti transfernya:`;
        } else {
            text = `Halo Admin ${currentCompany?.nama || 'Internet'},\n\nSaya atas nama *${customer.nama}* (User: ${customer.mikrotikUser || '-'}), tagihan saya sudah berstatus lunas namun layanan internet masih belum aktif. Mohon bantuannya untuk dicek. Terima kasih.`;
        }
    }
    return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;
}

function updateWhatsAppButtons(waUrl) {
    const btnWa = document.getElementById('btn-wa');
    if (btnWa) {
        btnWa.href = waUrl || '#';
    }
    const btnWaSuccess = document.getElementById('btn-wa-success');
    if (btnWaSuccess) {
        if (waUrl) {
            btnWaSuccess.href = waUrl;
            btnWaSuccess.classList.remove('hidden');
        } else {
            btnWaSuccess.classList.add('hidden');
        }
    }
}

// 3. Copy Utility & Toast
function copyText(text, toastMessage) {
    if (!text) return;
    const msg = toastMessage || 'Berhasil disalin!';
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => showToast(msg)).catch(() => fallbackCopy(text, msg));
    } else {
        fallbackCopy(text, msg);
    }
}

function copyRekening(customNorek) {
    let norek = customNorek;
    if (!norek) {
        const firstEl = document.querySelector('.bank-number');
        norek = firstEl ? firstEl.innerText.trim() : '';
    }
    copyText(norek, 'Nomor rekening berhasil disalin!');
}

function fallbackCopy(text, toastMessage) {
    const tempInput = document.createElement('input');
    tempInput.value = text;
    document.body.appendChild(tempInput);
    tempInput.select();
    document.execCommand('copy');
    document.body.removeChild(tempInput);
    showToast(toastMessage || 'Berhasil disalin!');
}

function showToast(message) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.innerText = message || 'Nomor rekening berhasil disalin!';
    toast.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        toast.classList.add('hidden');
    }, 2500);
}

// 4. Interactive Bill Checker (Multi-Tenant Identifier)
function setupBillChecker() {
    const form = document.getElementById('check-bill-form');
    const input = document.getElementById('bill-query');
    const btn = document.getElementById('btn-check-bill');
    const resultBox = document.getElementById('bill-result');
    const errBox = document.getElementById('check-error');
    const errText = document.getElementById('check-error-text');
    const verifiedSection = document.getElementById('verified-section');

    if (!form) return;

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const query = input.value.trim();
        if (!query) return;

        btn.disabled = true;
        btn.querySelector('span').innerText = 'Memeriksa...';
        if (errBox) errBox.classList.add('hidden');

        resetPaymentFlow();

        try {
            const res = await fetch(`${apiBase}/api/portal/isolir-check`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: query,
                    tenantId: tenantIdParam ? parseInt(tenantIdParam) : undefined
                })
            });

            const data = await res.json();

            if (data.success && data.customer) {
                const c = data.customer;
                currentCustomer = c;
                currentPrimaryInvoiceId = (c.invoices && c.invoices.length > 0) ? c.invoices[0].id : null;

                // 1. Terapkan company & settings khusus milik ISP pelanggan ini (termasuk ISOLIR_BANKS)
                currentCompany = data.company || {};
                currentSettings = data.settings || {};
                renderData(true);

                // Reset status badge ke default isolir saat pencarian baru
                resetStatusBadge();

                // 2. Isi data rincian tagihan pelanggan
                document.getElementById('res-nama').innerText = c.nama;
                document.getElementById('res-paket').innerText = c.paket;
                const totalEl = document.getElementById('res-total');
                totalEl.innerText = `Rp ${c.totalTagihan.toLocaleString('id-ID')}`;
                totalEl.style.color = '';

                const listEl = document.getElementById('res-invoices-list');
                listEl.innerHTML = '';

                if (c.invoices && c.invoices.length > 0) {
                    c.invoices.forEach(inv => {
                        const li = document.createElement('li');
                        li.innerHTML = `<span>Bulan ${escapeHtml(inv.bulan)}</span> <strong>Rp ${inv.jumlah.toLocaleString('id-ID')}</strong>`;
                        listEl.appendChild(li);
                    });
                } else {
                    const li = document.createElement('li');
                    li.style.color = '#10b981';
                    li.style.borderColor = 'rgba(16, 185, 129, 0.3)';
                    li.style.background = 'rgba(16, 185, 129, 0.08)';
                    li.innerText = 'Tidak ada tagihan menunggak (Lunas).';
                    listEl.appendChild(li);
                }

                resultBox.classList.remove('hidden');
                if (verifiedSection) verifiedSection.classList.remove('hidden');

                // 3. Custom link WhatsApp khusus pelanggan & ISP terkait
                updateWhatsAppButtons(buildWhatsAppUrl(c));

                // 4. Muat channel Payment Gateway (sama persis dengan Portal Pelanggan) jika ada tagihan UNPAID
                if (currentPrimaryInvoiceId && c.totalTagihan >= 1000) {
                    await loadGatewayChannels(currentPrimaryInvoiceId);
                } else {
                    // Tagihan sudah lunas atau di bawah minimal: tampilkan info & kontak CS
                    currentChannels = [];
                    currentPaymentType = 'manual';
                    renderPaymentViewState();
                }

                // Smooth scroll ke rincian tagihan
                setTimeout(() => {
                    resultBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }, 100);
            } else {
                currentCustomer = null;
                currentPrimaryInvoiceId = null;
                if (errText) errText.innerText = data.message || 'Data pelanggan tidak ditemukan. Periksa kembali No. WhatsApp atau Username Anda.';
                if (errBox) errBox.classList.remove('hidden');
                resultBox.classList.add('hidden');
                if (verifiedSection) verifiedSection.classList.add('hidden');
            }
        } catch (err) {
            console.error(err);
            if (errText) errText.innerText = 'Gagal terhubung ke server billing. Pastikan koneksi internet perangkat Anda aktif.';
            if (errBox) errBox.classList.remove('hidden');
        } finally {
            btn.disabled = false;
            btn.querySelector('span').innerText = 'Periksa Tagihan';
        }
    });
}

// 5. Payment Gateway Integration (Reusing /api/tripay/* - Zero Backend Changes)
function setupPaymentNavigation() {
    const btnChooseGateway = document.getElementById('btn-choose-gateway');
    const btnChooseManual = document.getElementById('btn-choose-manual');
    const btnBackFromChannels = document.getElementById('btn-back-from-channels');
    const btnSwitchToManual = document.getElementById('btn-switch-to-manual');
    const btnBackFromManual = document.getElementById('btn-back-from-manual');
    const btnSwitchToGateway = document.getElementById('btn-switch-to-gateway');
    const btnBackFromDetail = document.getElementById('btn-back-from-detail');
    const btnCheckStatus = document.getElementById('btn-check-status');
    const btnCopyPaycode = document.getElementById('btn-copy-paycode');
    const btnDownloadQr = document.getElementById('btn-download-qr');

    if (btnChooseGateway) {
        btnChooseGateway.addEventListener('click', () => {
            currentPaymentType = 'gateway';
            hideGatewayError();
            renderPaymentViewState();
            scrollToEl('gateway-channels-view');
        });
    }

    if (btnChooseManual) {
        btnChooseManual.addEventListener('click', () => {
            currentPaymentType = 'manual';
            renderPaymentViewState();
            scrollToEl('manual-transfer-view');
        });
    }

    if (btnBackFromChannels) {
        btnBackFromChannels.addEventListener('click', () => {
            currentPaymentType = null;
            hideGatewayError();
            renderPaymentViewState();
        });
    }

    if (btnSwitchToManual) {
        btnSwitchToManual.addEventListener('click', () => {
            currentPaymentType = 'manual';
            hideGatewayError();
            renderPaymentViewState();
            scrollToEl('manual-transfer-view');
        });
    }

    if (btnBackFromManual) {
        btnBackFromManual.addEventListener('click', () => {
            currentPaymentType = null;
            renderPaymentViewState();
        });
    }

    if (btnSwitchToGateway) {
        btnSwitchToGateway.addEventListener('click', () => {
            currentPaymentType = 'gateway';
            hideGatewayError();
            renderPaymentViewState();
            scrollToEl('gateway-channels-view');
        });
    }

    if (btnBackFromDetail) {
        btnBackFromDetail.addEventListener('click', () => {
            stopStatusPolling();
            currentTransaction = null;
            currentReference = null;
            currentPaymentType = 'gateway';
            renderPaymentViewState();
        });
    }

    if (btnCheckStatus) {
        btnCheckStatus.addEventListener('click', () => {
            if (currentReference) checkTransactionStatus(currentReference, true);
        });
    }

    if (btnCopyPaycode) {
        btnCopyPaycode.addEventListener('click', () => {
            const code = currentTransaction?.pay_code ? String(currentTransaction.pay_code).trim() : '';
            copyText(code, 'Kode pembayaran berhasil disalin!');
        });
    }

    if (btnDownloadQr) {
        btnDownloadQr.addEventListener('click', () => {
            const canvas = document.getElementById('tx-qris-canvas');
            if (!canvas || canvas.classList.contains('hidden')) return;
            try {
                const link = document.createElement('a');
                link.download = `QRIS-${currentReference || 'pembayaran'}.png`;
                link.href = canvas.toDataURL('image/png');
                link.click();
                showToast('Gambar QRIS berhasil disimpan!');
            } catch (err) {
                console.warn('[IsolirWeb] Gagal mengunduh QR:', err);
            }
        });
    }
}

function resetPaymentFlow() {
    stopStatusPolling();
    currentChannels = [];
    currentPaymentType = null;
    currentTransaction = null;
    currentReference = null;
    isPaid = false;
    hideGatewayError();
}

function resetStatusBadge() {
    const badge = document.getElementById('status-badge');
    const badgeText = document.getElementById('status-badge-text');
    if (badge) badge.classList.remove('status-paid');
    if (badgeText) badgeText.innerText = 'AKSES DIISOLIR';
}

async function loadGatewayChannels(invoiceId) {
    const loadingCard = document.getElementById('payment-loading-card');
    hideAllPaymentViews();
    if (loadingCard) loadingCard.classList.remove('hidden');

    try {
        const res = await fetch(`${apiBase}/api/tripay/checkout/${invoiceId}?_t=${Date.now()}`);
        const data = await res.json();

        if (res.ok && data.success && Array.isArray(data.channels)) {
            currentChannels = data.channels.filter(ch => ch && ch.active === true);
        } else {
            currentChannels = [];
        }
    } catch (err) {
        console.warn('[IsolirWeb] Gagal memuat channel Payment Gateway, fallback ke transfer manual:', err.message);
        currentChannels = [];
    } finally {
        if (loadingCard) loadingCard.classList.add('hidden');
    }

    const hasChannels = currentChannels.length > 0;
    const hasBanks = currentBanksList.length > 0;

    // Logika Cara A (sama persis dengan portal_pelanggan CheckoutScreen)
    if (hasChannels && hasBanks) {
        currentPaymentType = null; // Tampilkan 2 kartu pilihan (Otomatis vs Transfer Bank Manual)
    } else if (hasChannels && !hasBanks) {
        currentPaymentType = 'gateway';
    } else {
        currentPaymentType = 'manual';
    }

    renderChannelsList();
    renderPaymentViewState();
}

function hideAllPaymentViews() {
    const ids = [
        'payment-loading-card',
        'payment-type-selector',
        'gateway-channels-view',
        'gateway-detail-view',
        'gateway-success-view',
        'manual-transfer-view'
    ];
    ids.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
    });
}

function renderPaymentViewState() {
    hideAllPaymentViews();

    const hasUnpaid = Boolean(currentCustomer && currentCustomer.invoices && currentCustomer.invoices.length > 0 && currentCustomer.totalTagihan > 0);
    const hasChannels = currentChannels.length > 0;
    const hasBanks = currentBanksList.length > 0;
    const hasBoth = hasChannels && hasBanks;

    // Jika pembayaran sudah sukses lunas
    if (isPaid) {
        const successView = document.getElementById('gateway-success-view');
        if (successView) successView.classList.remove('hidden');
        return;
    }

    // Jika sedang membuka detail transaksi Tripay
    if (currentTransaction) {
        const detailView = document.getElementById('gateway-detail-view');
        if (detailView) detailView.classList.remove('hidden');
        return;
    }

    // Jika pelanggan sudah dicek tetapi TIDAK punya tunggakan (Lunas)
    if (currentCustomer && !hasUnpaid) {
        const manualView = document.getElementById('manual-transfer-view');
        const paymentCard = document.getElementById('payment-card');
        const actionCard = document.getElementById('action-card');
        const isolirNote = document.getElementById('isolir-note');

        if (manualView) manualView.classList.remove('hidden');
        if (paymentCard) paymentCard.classList.add('hidden');
        if (actionCard) actionCard.classList.remove('hidden');
        if (isolirNote) {
            isolirNote.innerText = 'Tagihan Anda saat ini sudah lunas. Jika layanan internet masih belum aktif, silakan hubungi Admin melalui tombol WhatsApp di bawah.';
        }
        return;
    }

    // Cara A: Pilihan 2 metode jika Payment Gateway & Rekening Manual sama-sama tersedia
    if (hasBoth && currentPaymentType === null) {
        const selector = document.getElementById('payment-type-selector');
        if (selector) selector.classList.remove('hidden');
        return;
    }

    // Daftar Channel Payment Gateway
    if (currentPaymentType === 'gateway' && hasChannels) {
        const channelsView = document.getElementById('gateway-channels-view');
        const btnBack = document.getElementById('btn-back-from-channels');
        const btnSwitchManual = document.getElementById('btn-switch-to-manual');

        if (channelsView) channelsView.classList.remove('hidden');
        if (btnBack) btnBack.classList.toggle('hidden', !hasBoth);
        if (btnSwitchManual) btnSwitchManual.classList.toggle('hidden', !hasBanks);
        return;
    }

    // Transfer Bank Manual (ISOLIR_BANKS + WA Confirmation)
    const manualView = document.getElementById('manual-transfer-view');
    const paymentCard = document.getElementById('payment-card');
    const actionCard = document.getElementById('action-card');
    const btnBackManual = document.getElementById('btn-back-from-manual');
    const btnSwitchGateway = document.getElementById('btn-switch-to-gateway');

    if (manualView) manualView.classList.remove('hidden');
    if (paymentCard) paymentCard.classList.toggle('hidden', !hasBanks);
    if (actionCard) actionCard.classList.remove('hidden');
    if (btnBackManual) btnBackManual.classList.toggle('hidden', !hasBoth);
    if (btnSwitchGateway) btnSwitchGateway.classList.toggle('hidden', !hasChannels);
}

function formatChannelFee(channel) {
    const flat = Number(channel?.fee_customer?.flat || 0);
    const percent = Number(channel?.fee_customer?.percent || 0);
    if (flat <= 0 && percent <= 0) return 'Biaya Admin: Gratis';
    const parts = [];
    if (flat > 0) parts.push(`Rp ${flat.toLocaleString('id-ID')}`);
    if (percent > 0) parts.push(`${percent}%`);
    return `Biaya: ${parts.join(' + ')}`;
}

function renderChannelsList() {
    const container = document.getElementById('channels-container');
    if (!container) return;
    container.innerHTML = '';

    if (currentChannels.length === 0) return;

    // Kelompokkan channel berdasarkan group (Virtual Account, E-Wallet, Convenience Store, dll.)
    const grouped = {};
    currentChannels.forEach(ch => {
        const grp = ch.group || 'Metode Pembayaran';
        if (!grouped[grp]) grouped[grp] = [];
        grouped[grp].push(ch);
    });

    Object.keys(grouped).forEach(groupName => {
        const groupEl = document.createElement('div');
        groupEl.className = 'channel-group';

        const titleEl = document.createElement('div');
        titleEl.className = 'channel-group-title';
        titleEl.innerText = groupName;
        groupEl.appendChild(titleEl);

        const listEl = document.createElement('div');
        listEl.className = 'channel-group-list';

        grouped[groupName].forEach(ch => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'channel-item';

            const codeBadge = escapeHtml((ch.code || 'PAY').slice(0, 8));
            const iconHtml = ch.icon_url
                ? `<img src="${escapeHtml(ch.icon_url)}" alt="${escapeHtml(ch.name)}" loading="lazy" onerror="this.style.display='none'; this.nextElementSibling.classList.remove('hidden');"><span class="channel-logo-fallback hidden">${codeBadge}</span>`
                : `<span class="channel-logo-fallback">${codeBadge}</span>`;

            btn.innerHTML = `
                <div class="channel-logo-box">${iconHtml}</div>
                <div class="channel-info">
                    <div class="channel-name">${escapeHtml(ch.name || ch.code)}</div>
                    <div class="channel-fee">${escapeHtml(formatChannelFee(ch))}</div>
                </div>
                <svg class="method-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                    <polyline points="9 18 15 12 9 6"></polyline>
                </svg>
            `;

            btn.addEventListener('click', () => createTripayTransaction(ch));
            listEl.appendChild(btn);
        });

        groupEl.appendChild(listEl);
        container.appendChild(groupEl);
    });
}

function showGatewayError(msg) {
    const box = document.getElementById('gateway-error');
    const text = document.getElementById('gateway-error-text');
    if (text) text.innerText = msg;
    if (box) box.classList.remove('hidden');
}

function hideGatewayError() {
    const box = document.getElementById('gateway-error');
    if (box) box.classList.add('hidden');
}

async function createTripayTransaction(channel) {
    if (!currentCustomer || !currentPrimaryInvoiceId) return;
    hideGatewayError();

    const amount = Number(currentCustomer.totalTagihan || 0);
    const code = String(channel.code || '').toUpperCase();
    const min10kMethods = ['ALFAMART', 'INDOMARET', 'BRIVA'];
    const channelMin = Number(channel.minimum_amount || 0);

    // Validasi nominal minimal (sama seperti portal_pelanggan CheckoutScreen)
    if (amount < 10000 && min10kMethods.includes(code)) {
        showGatewayError(`Mohon maaf, pembayaran melalui ${channel.name || code} minimal adalah Rp 10.000. Silakan pilih metode pembayaran lain seperti QRIS.`);
        return;
    }
    if (channelMin > 0 && amount < channelMin) {
        showGatewayError(`Mohon maaf, pembayaran melalui ${channel.name || code} minimal adalah Rp ${channelMin.toLocaleString('id-ID')}. Silakan pilih saluran pembayaran lain.`);
        return;
    }

    const creatingEl = document.getElementById('gateway-creating');
    const channelsContainer = document.getElementById('channels-container');
    if (creatingEl) creatingEl.classList.remove('hidden');
    if (channelsContainer) channelsContainer.classList.add('hidden');

    try {
        const res = await fetch(`${apiBase}/api/tripay/create-link`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                invoiceId: currentPrimaryInvoiceId,
                tenantId: currentCustomer.tenantId,
                method: channel.code
            })
        });

        const data = await res.json();

        if (res.ok && data.success && data.paymentData) {
            currentTransaction = data.paymentData;
            currentReference = data.reference || data.paymentData.reference;
            renderTransactionDetail(currentTransaction);
            renderPaymentViewState();
            if (currentReference) {
                startStatusPolling(currentReference);
            }
            scrollToEl('gateway-detail-view');
        } else {
            showGatewayError(data.message || 'Gagal membuat transaksi pembayaran. Silakan coba saluran lain.');
        }
    } catch (err) {
        console.error('[IsolirWeb] Create Transaction Error:', err);
        showGatewayError('Gagal terhubung ke server pembayaran. Periksa koneksi Anda lalu coba lagi.');
    } finally {
        if (creatingEl) creatingEl.classList.add('hidden');
        if (channelsContainer) channelsContainer.classList.remove('hidden');
    }
}

function renderTransactionDetail(t) {
    const methodNameEl = document.getElementById('tx-method-name');
    const amountEl = document.getElementById('tx-amount');
    const feeInfoEl = document.getElementById('tx-fee-info');
    const refEl = document.getElementById('tx-reference');
    const expiryEl = document.getElementById('tx-expiry');
    const statusPill = document.getElementById('tx-status-pill');
    const statusText = document.getElementById('tx-status-text');

    const qrisBox = document.getElementById('tx-qris-box');
    const qrisCanvas = document.getElementById('tx-qris-canvas');
    const qrisImg = document.getElementById('tx-qris-img');
    const btnDownloadQr = document.getElementById('btn-download-qr');

    const paycodeBox = document.getElementById('tx-paycode-box');
    const paycodeLabel = document.getElementById('tx-paycode-label');
    const paycodeVal = document.getElementById('tx-paycode-value');

    const ewalletBox = document.getElementById('tx-ewallet-box');
    const btnEwallet = document.getElementById('btn-tx-ewallet');
    const btnFallback = document.getElementById('btn-tx-checkout-fallback');

    const instWrap = document.getElementById('tx-instructions-wrap');
    const instList = document.getElementById('tx-instructions-list');

    if (methodNameEl) methodNameEl.innerText = t.payment_name || t.payment_method || 'Detail Pembayaran';

    const displayAmount = Number(t.amount || t.amount_received || 0);
    if (amountEl) amountEl.innerText = `Rp ${displayAmount.toLocaleString('id-ID')}`;

    const customerFee = Number(t.fee_customer || 0);
    if (feeInfoEl) {
        if (customerFee > 0) {
            feeInfoEl.innerText = `Termasuk biaya layanan Rp ${customerFee.toLocaleString('id-ID')}`;
            feeInfoEl.classList.remove('hidden');
        } else {
            feeInfoEl.classList.add('hidden');
        }
    }

    if (refEl) refEl.innerText = t.reference || currentReference || '-';

    if (statusPill) statusPill.classList.remove('status-expired');
    if (statusText) statusText.innerText = 'Menunggu Pembayaran';

    // Reset semua box pembayaran
    [qrisBox, paycodeBox, ewalletBox, btnFallback, qrisCanvas, qrisImg, btnDownloadQr].forEach(el => {
        if (el) el.classList.add('hidden');
    });

    const qrString = t.qr_string ? String(t.qr_string).trim() : '';
    const qrUrl = t.qr_url ? String(t.qr_url).trim() : '';
    const payCode = t.pay_code ? String(t.pay_code).trim() : '';
    const checkoutUrl = (t.checkout_url || t.pay_url || '').trim();

    const isQRIS = Boolean(qrString || qrUrl);
    const isEWallet = !isQRIS && !payCode && Boolean(checkoutUrl);

    if (isQRIS) {
        if (qrisBox) qrisBox.classList.remove('hidden');
        let renderedLocally = false;

        // Prioritas 1: Render lokal dari qr_string (tetap tampil meski domain gambar Tripay diblokir MikroTik)
        if (qrString && qrisCanvas && window.IsolirQR && typeof window.IsolirQR.renderToCanvas === 'function') {
            try {
                window.IsolirQR.renderToCanvas(qrisCanvas, qrString, { size: 240, ecl: 'M' });
                qrisCanvas.classList.remove('hidden');
                if (btnDownloadQr) btnDownloadQr.classList.remove('hidden');
                renderedLocally = true;
            } catch (qrErr) {
                console.warn('[IsolirWeb] Gagal render QR lokal, fallback ke qr_url:', qrErr);
            }
        }

        // Prioritas 2 (Fallback): Tampilkan gambar qr_url dari Tripay
        if (!renderedLocally && qrUrl && qrisImg) {
            qrisImg.src = qrUrl;
            qrisImg.classList.remove('hidden');
        }
    } else if (isEWallet) {
        if (ewalletBox) ewalletBox.classList.remove('hidden');
        if (btnEwallet) {
            btnEwallet.href = checkoutUrl;
            const span = btnEwallet.querySelector('span');
            if (span) span.innerText = `Buka Aplikasi ${t.payment_name || 'Pembayaran'}`;
        }
    } else if (payCode) {
        if (paycodeBox) paycodeBox.classList.remove('hidden');
        const methodUpper = String(t.payment_method || '').toUpperCase();
        const isRetail = methodUpper.includes('ALFA') || methodUpper.includes('INDO');
        if (paycodeLabel) {
            paycodeLabel.innerText = isRetail ? 'Kode Pembayaran Kasir' : 'Nomor Virtual Account';
        }
        if (paycodeVal) paycodeVal.innerText = payCode;
    }

    // Link cadangan halaman checkout resmi Tripay
    if (checkoutUrl && !isEWallet && btnFallback) {
        btnFallback.href = checkoutUrl;
        btnFallback.classList.remove('hidden');
    }

    // Batas waktu pembayaran
    const expiryTs = Number(t.expired_time || t.expiry_time || 0);
    if (expiryEl) {
        if (expiryTs > 0) {
            const expDate = new Date(expiryTs * 1000);
            const formatted = new Intl.DateTimeFormat('id-ID', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
            }).format(expDate);
            expiryEl.innerText = `${formatted} WIB`;
        } else {
            expiryEl.innerText = '-';
        }
    }

    // Instruksi Pembayaran
    const instructions = Array.isArray(t.instructions) ? t.instructions : [];
    if (instWrap && instList) {
        instList.innerHTML = '';
        if (instructions.length > 0) {
            instructions.forEach((group, idx) => {
                const details = document.createElement('details');
                details.className = 'instruction-accordion';
                if (idx === 0) details.open = true;

                const summary = document.createElement('summary');
                summary.innerText = group.title || 'Langkah Pembayaran';
                details.appendChild(summary);

                const ol = document.createElement('ol');
                ol.className = 'instruction-steps';
                const steps = Array.isArray(group.steps) ? group.steps : [];
                steps.forEach((stepText, stepIdx) => {
                    const li = document.createElement('li');
                    const cleanStep = stripHtmlTags(String(stepText || ''));
                    li.innerHTML = `<span class="step-num">${stepIdx + 1}</span><span>${escapeHtml(cleanStep)}</span>`;
                    ol.appendChild(li);
                });

                details.appendChild(ol);
                instList.appendChild(details);
            });
            instWrap.classList.remove('hidden');
        } else {
            instWrap.classList.add('hidden');
        }
    }
}

function startStatusPolling(reference) {
    stopStatusPolling();
    statusPollTimer = setInterval(() => {
        checkTransactionStatus(reference, false);
    }, 5000);
}

function stopStatusPolling() {
    if (statusPollTimer) {
        clearInterval(statusPollTimer);
        statusPollTimer = null;
    }
}

async function checkTransactionStatus(reference, isManualClick) {
    const btnCheck = document.getElementById('btn-check-status');
    if (isManualClick && btnCheck) {
        btnCheck.disabled = true;
        btnCheck.innerText = 'Mengecek...';
    }

    try {
        const res = await fetch(`${apiBase}/api/tripay/status/${encodeURIComponent(reference)}?_t=${Date.now()}`);
        const data = await res.json();
        const status = String(data.status || '').toUpperCase();

        if (status === 'PAID') {
            handlePaymentSuccess();
        } else if (status === 'EXPIRED' || status === 'FAILED') {
            stopStatusPolling();
            const statusPill = document.getElementById('tx-status-pill');
            const statusText = document.getElementById('tx-status-text');
            if (statusPill) statusPill.classList.add('status-expired');
            if (statusText) statusText.innerText = status === 'EXPIRED' ? 'Transaksi Kedaluwarsa' : 'Transaksi Gagal';
            if (isManualClick) showToast('Transaksi sudah kedaluwarsa/gagal. Silakan buat ulang.');
        } else if (isManualClick) {
            showToast('Pembayaran belum diterima. Coba lagi sesaat setelah transfer.');
        }
    } catch (err) {
        console.warn('[IsolirWeb] Cek status gagal:', err.message);
        if (isManualClick) showToast('Gagal memeriksa status pembayaran.');
    } finally {
        if (isManualClick && btnCheck) {
            btnCheck.disabled = false;
            btnCheck.innerText = 'Cek Status';
        }
    }
}

function handlePaymentSuccess() {
    stopStatusPolling();
    isPaid = true;

    const badge = document.getElementById('status-badge');
    const badgeText = document.getElementById('status-badge-text');
    if (badge) badge.classList.add('status-paid');
    if (badgeText) badgeText.innerText = 'TAGIHAN LUNAS';

    const totalEl = document.getElementById('res-total');
    if (totalEl) {
        totalEl.innerText = 'Rp 0 (Lunas)';
        totalEl.style.color = '#34d399';
    }

    renderPaymentViewState();
    scrollToEl('gateway-success-view');
}

function scrollToEl(elementId) {
    const el = document.getElementById(elementId);
    if (!el) return;
    setTimeout(() => {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 80);
}

function stripHtmlTags(str) {
    return str
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .trim();
}

// Utility: escape HTML
function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
