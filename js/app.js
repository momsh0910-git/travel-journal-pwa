import {
  CATEGORY_META,
  EXPENSE_CATEGORIES,
  CITY_COLORS,
  getTodayStr,
  addDaysStr,
  escapeHtml,
  generateId,
  formatKRW,
  normalizeExternalUrl,
  buildMapUrls,
  renderSourceChipsHtml,
  buildDayLabel,
  normalizeTrip,
} from './seed.js?v=3';
import {
  loadSettings,
  saveSettings,
  loadLocalTrips,
  saveLocalTrip,
  deleteLocalTrip,
  saveMediaBlob,
  loadMediaBlob,
  deleteMediaBlob,
  restoreSeedTripsLocal,
  getStorageInfo,
  requestPersistentStorage,
  initOptionalFirebaseSync,
} from './storage.js?v=3';
import {
  callGeminiWithGrounding,
  buildLocalFallbackTopSpots,
  buildLocalFallbackTop50sFood,
  buildLocalFallbackCityJournal,
  buildLocalFallbackMoreItems,
  buildLocalFallbackDrivingRoute,
} from './ai.js?v=3';

const $ = (id) => document.getElementById(id);

// =========================================================================
// 1. APPLICATION STATE
// =========================================================================
const initialSettings = loadSettings();

const state = {
  trips: [],
  selectedTripId: initialSettings.selectedTripId,
  activeTab: initialSettings.activeTab || 'all',
  scheduleSubMode: 'list', // list | calendar
  viewMode: 'city', // city | globalCalendar
  searchQuery: '',
  // Calendar states
  cityCalYear: new Date().getFullYear(),
  cityCalMonth: new Date().getMonth(),
  cityCalSelectedDate: getTodayStr(),
  globalCalYear: new Date().getFullYear(),
  globalCalMonth: new Date().getMonth(),
  globalCalSelectedDate: getTodayStr(),
  // Panels & AI states
  drivingPanelOpen: false,
  drivePref: '빠른 길',
  lastAiDriveResult: null,
  loadingSpotsTripIds: new Set(),
  loadingTop50sTripIds: new Set(),
  detailEntryId: null,
  detailTripId: null,
  customApiKey: initialSettings.customApiKey || '',
  geminiModel: initialSettings.geminiModel || 'gemini-3.5-flash-lite',
  lastLiveSearchResult: null,
  // Media states
  mediaFilter: 'all',
  mediaAddMode: 'file',
  lightboxMediaId: null,
  localVideoUrls: new Map(),
  loadingVideoIds: new Set(),
  // Expense filters
  expFilterDate: 'all',
  expFilterCat: 'all',
  // Cloud sync handle (optional)
  cloudSync: null,
  isCloudMode: false,
  // PWA state
  deferredInstallPrompt: null,
  swRegistered: false,
  // Confirm callback
  confirmCallback: null,
};

function getSelectedTrip() {
  return state.trips.find((t) => t.id === state.selectedTripId) || null;
}

// =========================================================================
// 2. TOAST & MODAL UTILITIES (NO alert/confirm)
// =========================================================================
function showToast(message, type = 'success') {
  const el = document.createElement('div');
  const colors = {
    success: 'bg-navy text-white border-tealAccent',
    error: 'bg-rose-600 text-white border-rose-400',
    info: 'bg-indigo-600 text-white border-indigo-400',
  };
  el.className = `pointer-events-auto px-4 py-3 rounded-2xl border shadow-lg text-xs font-bold flex items-center gap-2 transition-all duration-200 ${colors[type] || colors.success}`;
  el.innerHTML = `<span>${type === 'error' ? '⚠️' : type === 'info' ? 'ℹ️' : '✅'}</span><span>${escapeHtml(message)}</span>`;
  $('toastContainer').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 220);
  }, 3200);
}

const MODAL_IDS = [
  'confirmModal',
  'lightboxModal',
  'mediaAddModal',
  'settingsModal',
  'liveSearchModal',
  'aiMoreModal',
  'aiCityModal',
  'expenseModal',
  'detailModal',
  'entryModal',
  'tripModal',
];

function openModal(id) {
  const m = $(id);
  if (!m) return;
  m.classList.remove('hidden');
  m.classList.add('flex');
}

function closeModal(id) {
  const m = $(id);
  if (!m) return;
  m.classList.add('hidden');
  m.classList.remove('flex');
  if (id === 'lightboxModal') {
    $('lightboxMediaContainer').innerHTML = '';
    state.lightboxMediaId = null;
  }
}

function openConfirmModal(title, message, onConfirm) {
  $('confirmModalTitle').textContent = title;
  $('confirmModalMessage').textContent = message;
  state.confirmCallback = onConfirm;
  openModal('confirmModal');
}

function openMobileSidebar() {
  $('sidebar').classList.remove('-translate-x-full');
  $('sidebarBackdrop').classList.remove('hidden');
}

function closeMobileSidebar() {
  $('sidebar').classList.add('-translate-x-full');
  $('sidebarBackdrop').classList.add('hidden');
}

// =========================================================================
// 3. STORAGE & SYNC ENGINE (INDEXEDDB + LOCALSTORAGE + OPTIONAL FIREBASE)
// =========================================================================
function updateSyncBadge(status, text) {
  const dot = $('syncStatusDot');
  const label = $('syncStatusText');
  if (!dot || !label) return;
  if (status === 'cloud') {
    dot.className = 'w-2 h-2 rounded-full bg-emerald-500';
  } else if (status === 'local') {
    dot.className = 'w-2 h-2 rounded-full bg-tealAccent';
  } else if (status === 'offline') {
    dot.className = 'w-2 h-2 rounded-full bg-amber-500';
  } else {
    dot.className = 'w-2 h-2 rounded-full bg-amber-400';
  }
  label.textContent = text;
}

function refreshOnlineBadge() {
  if (!navigator.onLine) {
    updateSyncBadge('offline', '오프라인 모드 (기기 자동 저장)');
  } else if (state.isCloudMode) {
    updateSyncBadge('cloud', '실시간 클라우드 + 기기 동기화');
  } else {
    updateSyncBadge('local', '기기 영구 저장 중 (오프라인 지원)');
  }
}

function syncCityCalendarToTrip(trip) {
  if (!trip) return;
  const base = trip.startDate || getTodayStr();
  const [y, m] = base.split('-').map(Number);
  if (y && m) {
    state.cityCalYear = y;
    state.cityCalMonth = m - 1;
    state.cityCalSelectedDate = base;
  }
}

function ensureValidSelection() {
  if (!state.trips.length) {
    state.selectedTripId = null;
    saveSettings({ selectedTripId: null });
    return;
  }
  if (!state.selectedTripId || !state.trips.some((t) => t.id === state.selectedTripId)) {
    state.selectedTripId = state.trips[0].id;
    saveSettings({ selectedTripId: state.selectedTripId });
    syncCityCalendarToTrip(state.trips[0]);
  }
}

async function persistTrip(tripData) {
  const normalized = normalizeTrip(tripData);
  const idx = state.trips.findIndex((t) => t.id === normalized.id);
  if (idx >= 0) {
    state.trips[idx] = normalized;
  } else {
    state.trips.push(normalized);
  }
  renderAll();

  try {
    await saveLocalTrip(normalized);
  } catch (err) {
    console.warn('Local save error:', err);
    showToast('기기 저장 공간이 부족합니다. JSON 백업을 권장합니다.', 'error');
  }

  if (state.isCloudMode && state.cloudSync) {
    try {
      await state.cloudSync.saveTrip(normalized);
    } catch (_) {
      showToast('클라우드 동기화가 지연되었습니다. 기기에는 안전하게 저장되었습니다.', 'info');
    }
  }
}

async function updateTripAtomic(tripId, updaterFn) {
  const latest = state.trips.find((t) => t.id === tripId);
  if (!latest) return null;
  const updated = updaterFn(latest);
  await persistTrip(updated);
  return updated;
}

async function removeTrip(tripId) {
  const target = state.trips.find((t) => t.id === tripId);
  if (target?.media?.length) {
    for (const m of target.media) {
      if (m.type === 'video') {
        const objUrl = state.localVideoUrls.get(m.id);
        if (objUrl) {
          URL.revokeObjectURL(objUrl);
          state.localVideoUrls.delete(m.id);
        }
        await deleteMediaBlob(m.id);
      }
    }
  }

  state.trips = state.trips.filter((t) => t.id !== tripId);
  if (state.selectedTripId === tripId) {
    state.selectedTripId = state.trips[0]?.id || null;
    saveSettings({ selectedTripId: state.selectedTripId });
    if (state.trips[0]) syncCityCalendarToTrip(state.trips[0]);
  }
  renderAll();

  await deleteLocalTrip(tripId);
  if (state.isCloudMode && state.cloudSync) {
    try {
      await state.cloudSync.deleteTrip(tripId);
    } catch (_) {
      showToast('클라우드 삭제 중 오류가 발생했습니다.', 'error');
    }
  }
}

async function hydrateVideoUrlsForTrip(trip) {
  if (!trip?.media?.length) return;
  let hydratedAny = false;
  for (const m of trip.media) {
    if (m.type === 'video' && !state.localVideoUrls.has(m.id) && !state.loadingVideoIds.has(m.id)) {
      state.loadingVideoIds.add(m.id);
      try {
        const blob = await loadMediaBlob(m.id);
        if (blob) {
          state.localVideoUrls.set(m.id, URL.createObjectURL(blob));
          hydratedAny = true;
        }
      } finally {
        state.loadingVideoIds.delete(m.id);
      }
    }
  }
  if (hydratedAny && state.activeTab === 'media' && state.selectedTripId === trip.id) {
    renderMediaTab(trip);
  }
}

async function initStorage() {
  try {
    state.trips = await loadLocalTrips();
    ensureValidSelection();
    const active = getSelectedTrip();
    if (active) {
      syncCityCalendarToTrip(active);
      // Sync global calendar to first trip start month if upcoming, otherwise current month
      const base = active.startDate || getTodayStr();
      const [y, m] = base.split('-').map(Number);
      if (y && m) {
        state.globalCalYear = y;
        state.globalCalMonth = m - 1;
        state.globalCalSelectedDate = base;
      }
    }
    refreshOnlineBadge();
    renderAll();

    // Ask browser for persistent storage quota (helps iPadOS/Safari keep IndexedDB safe)
    requestPersistentStorage();

    // Optional Firebase sync (only if configured)
    const cloud = await initOptionalFirebaseSync({
      onTripsSnapshot: (loaded) => {
        state.trips = loaded;
        ensureValidSelection();
        renderAll();
      },
      onStatusChange: (status, text) => {
        state.isCloudMode = status === 'cloud';
        updateSyncBadge(status, text);
      },
    });
    if (cloud) {
      state.cloudSync = cloud;
      state.isCloudMode = true;
    }
  } catch (err) {
    console.warn('Storage init warning:', err);
    updateSyncBadge('local', '기기 저장 모드');
    renderAll();
  }
}

// =========================================================================
// 4. PWA SETUP (SERVICE WORKER + IPAD INSTALL GUIDE)
// =========================================================================
function isStandaloneMode() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isAppleTouchDevice() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function initPwaSupport() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then((reg) => {
        state.swRegistered = true;
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              showToast('새 버전이 준비되었습니다. 새로고침하면 최신 기능이 반영됩니다.', 'info');
            }
          });
        });
      })
      .catch((err) => {
        console.warn('Service worker registration skipped:', err);
      });
  }

  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    state.deferredInstallPrompt = ev;
    renderPwaInstallBanner();
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    $('pwaInstallBanner')?.classList.add('hidden');
    showToast('홈 화면에 앱이 설치되었습니다!');
  });

  window.addEventListener('online', () => {
    refreshOnlineBadge();
    showToast('온라인에 다시 연결되었습니다.');
  });
  window.addEventListener('offline', () => {
    refreshOnlineBadge();
    showToast('오프라인 모드입니다. 모든 기록은 기기에 자동 저장됩니다.', 'info');
  });

  renderPwaInstallBanner();
}

function renderPwaInstallBanner() {
  const banner = $('pwaInstallBanner');
  if (!banner) return;
  const settings = loadSettings();
  if (isStandaloneMode() || settings.pwaBannerDismissed) {
    banner.classList.add('hidden');
    return;
  }

  const installActionBtn = $('pwaBannerInstallBtn');
  const guideText = $('pwaBannerText');
  if (state.deferredInstallPrompt) {
    guideText.textContent = '이 여행 일지를 홈 화면에 설치해 오프라인에서도 나만의 앱처럼 사용해 보세요.';
    installActionBtn.classList.remove('hidden');
    banner.classList.remove('hidden');
  } else if (isAppleTouchDevice()) {
    guideText.textContent = '아이패드 Safari 공유 버튼(□↑) → "홈 화면에 추가"를 누르면 전체화면 앱처럼 쓸 수 있습니다.';
    installActionBtn.classList.add('hidden');
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

// =========================================================================
// 5. BACKGROUND AI RESEARCH: TOP 3 MUST-VISIT SPOTS & TOP 3 50s FOOD
// =========================================================================
async function callAi(userPrompt, systemPrompt, expectJson = true, useGrounding = true) {
  return callGeminiWithGrounding({
    apiKey: state.customApiKey,
    model: state.geminiModel,
    userPrompt,
    systemPrompt,
    expectJson,
    useGrounding,
  });
}

async function researchTopSpotsForTrip(tripId) {
  const trip = state.trips.find((t) => t.id === tripId);
  if (!trip) return;
  state.loadingSpotsTripIds.add(tripId);
  renderAll();
  try {
    const prompt = `"${trip.city}" 여행 시 꼭 방문해야 하는 대표 추천 명소 TOP 3를 조사해 순수 JSON으로만 응답하세요.
형식:
{
  "topMustVisit": [
    {
      "name": "명소명",
      "theme": "짧은 테마 태그 (예: 해안 절경 · 산책)",
      "reason": "꼭 방문해야 하는 이유 1~2문장",
      "timeTip": "추천 방문 시간 및 소요시간",
      "locationTip": "위치 및 주차/교통 팁"
    }
  ]
}`;
    const { data } = await callAi(
      prompt,
      '당신은 실제 최신 여행 정보를 조사하는 전문 여행 큐레이터입니다. 반드시 3개의 항목을 순수 JSON 객체로만 출력하세요.',
      true,
      true
    );
    if (Array.isArray(data?.topMustVisit) && data.topMustVisit.length) {
      await updateTripAtomic(tripId, (latest) => ({ ...latest, topMustVisit: data.topMustVisit.slice(0, 3) }));
      showToast(`${trip.city} 꼭 방문 추천 명소 TOP 3가 실시간 조사로 업데이트되었습니다!`);
    }
  } catch (err) {
    await updateTripAtomic(tripId, (latest) => ({ ...latest, topMustVisit: buildLocalFallbackTopSpots(latest.city) }));
    const msg = err?.code === 'NO_API_KEY'
      ? '기본 추천 명소 초안을 채워드렸습니다. 실시간 AI 조사는 ⚙️ 설정에서 API 키를 입력해 주세요.'
      : '네트워크/API 응답이 지연되어 기본 추천 명소 초안을 채워드렸습니다.';
    showToast(msg, 'info');
  } finally {
    state.loadingSpotsTripIds.delete(tripId);
    renderAll();
  }
}

async function researchTop50sFoodForTrip(tripId) {
  const trip = state.trips.find((t) => t.id === tripId);
  if (!trip) return;
  state.loadingTop50sTripIds.add(tripId);
  renderAll();
  try {
    const prompt = `"${trip.city}"에서 50대 여행객이 가장 많이 방문하고 만족도가 높은 현지 인기 식당 TOP 3를 조사해 순수 JSON으로만 응답하세요.
형식:
{
  "top50sFood": [
    {
      "name": "식당 상호명",
      "menuPrice": "대표 메뉴 및 대략적 가격대",
      "reason": "50대 여행객이 선호하는 이유 1~2문장",
      "locationTip": "위치 및 주차 편의 팁"
    }
  ]
}`;
    const { data } = await callAi(
      prompt,
      '당신은 중장년층 미식 여행 전문 큐레이터입니다. 실존하는 유명 식당 3곳을 순수 JSON 객체로만 출력하세요.',
      true,
      true
    );
    if (Array.isArray(data?.top50sFood) && data.top50sFood.length) {
      await updateTripAtomic(tripId, (latest) => ({ ...latest, top50sFood: data.top50sFood.slice(0, 3) }));
      showToast(`${trip.city} 50대 인기 식당 TOP 3가 실시간 조사로 업데이트되었습니다!`);
    }
  } catch (err) {
    await updateTripAtomic(tripId, (latest) => ({ ...latest, top50sFood: buildLocalFallbackTop50sFood(latest.city) }));
    const msg = err?.code === 'NO_API_KEY'
      ? '기본 50대 추천 식당 초안을 채워드렸습니다. 실시간 AI 조사는 ⚙️ 설정에서 API 키를 입력해 주세요.'
      : '실시간 조회가 지연되어 기본 50대 추천 식당 초안을 채워드렸습니다.';
    showToast(msg, 'info');
  } finally {
    state.loadingTop50sTripIds.delete(tripId);
    renderAll();
  }
}

// =========================================================================
// 6. RENDERING ENGINE
// =========================================================================
function renderAll() {
  renderSidebar();
  if (state.viewMode === 'globalCalendar') {
    $('globalCalendarSection').classList.remove('hidden');
    $('cityWorkspace').classList.add('hidden');
    $('emptyCityState').classList.add('hidden');
    renderGlobalCalendar();
  } else {
    $('globalCalendarSection').classList.add('hidden');
    const trip = getSelectedTrip();
    if (!trip) {
      $('cityWorkspace').classList.add('hidden');
      $('emptyCityState').classList.remove('hidden');
    } else {
      $('emptyCityState').classList.add('hidden');
      $('cityWorkspace').classList.remove('hidden');
      renderCityWorkspace(trip);
    }
  }
}

function matchesSearch(trip, q) {
  if (!q) return true;
  const lower = q.toLowerCase();
  if ([trip.city, trip.theme, trip.companion, trip.stay, trip.summary?.notes, trip.summary?.bestSpot].some((v) => String(v || '').toLowerCase().includes(lower))) return true;
  if ((trip.entries || []).some((e) => [e.title, e.location, e.highlight, e.memo, e.startPoint, e.endPoint].some((v) => String(v || '').toLowerCase().includes(lower)))) return true;
  if ((trip.topMustVisit || []).some((s) => [s.name, s.theme, s.reason].some((v) => String(v || '').toLowerCase().includes(lower)))) return true;
  if ((trip.top50sFood || []).some((f) => [f.name, f.menuPrice, f.reason].some((v) => String(v || '').toLowerCase().includes(lower)))) return true;
  return false;
}

function renderSidebar() {
  const q = state.searchQuery.trim();
  const filteredTrips = state.trips.filter((t) => matchesSearch(t, q));
  $('globalTripCountBadge').textContent = `${state.trips.length}개 도시`;
  $('cityListCount').textContent = `${filteredTrips.length}`;

  if (!filteredTrips.length) {
    $('cityListContainer').innerHTML = `<div class="rounded-2xl bg-ivory border border-sand p-4 text-center text-xs text-navy/55">${q ? '검색 결과와 일치하는 도시가 없습니다.' : '도시를 추가해 여행 일지를 시작해 보세요.'}</div>`;
    return;
  }

  $('cityListContainer').innerHTML = filteredTrips.map((t) => {
    const isActive = state.viewMode === 'city' && t.id === state.selectedTripId;
    const badge = t.isDomestic
      ? '<span class="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">🇰🇷 국내</span>'
      : '<span class="px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-bold">✈️ 해외</span>';
    const period = [t.startDate, t.endDate].filter(Boolean).join(' ~ ') || '기간 미정';
    const count = (t.entries || []).length;
    return `
      <button type="button" data-select-city="${escapeHtml(t.id)}" class="w-full text-left p-3 rounded-2xl border transition ${isActive ? 'bg-tealLight/70 border-tealAccent shadow-sm' : 'bg-white hover:bg-ivory border-sand'}">
        <div class="flex items-center justify-between gap-1.5">
          <span class="text-sm font-extrabold text-navy truncate">${escapeHtml(t.city)}</span>
          ${badge}
        </div>
        <p class="text-[11px] text-navy/60 mt-1 truncate">📅 ${escapeHtml(period)}</p>
        <div class="flex items-center justify-between mt-1.5 text-[10px] font-bold text-navy/50">
          <span class="truncate">${escapeHtml(t.theme || '여행 기록')}</span>
          <span class="shrink-0 text-tealAccent">기록 ${count}건</span>
        </div>
      </button>`;
  }).join('');

  $('cityListContainer').querySelectorAll('[data-select-city]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-select-city');
      state.selectedTripId = id;
      state.viewMode = 'city';
      state.drivingPanelOpen = false;
      state.lastAiDriveResult = null;
      $('aiDriveResultBox')?.classList.add('hidden');
      saveSettings({ selectedTripId: id });
      const trip = getSelectedTrip();
      if (trip) syncCityCalendarToTrip(trip);
      closeMobileSidebar();
      renderAll();
    });
  });
}

function renderCityWorkspace(trip) {
  $('cityTitleHeading').textContent = trip.city;
  const domBadge = $('cityDomesticBadge');
  if (trip.isDomestic) {
    domBadge.textContent = '🇰🇷 국내 여행';
    domBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200';
    $('headerDrivingBtn').classList.remove('hidden');
  } else {
    domBadge.textContent = '✈️ 해외 여행';
    domBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-sky-50 text-sky-700 border border-sky-200';
    $('headerDrivingBtn').classList.add('hidden');
  }

  $('cityPeriodBadge').textContent = [trip.startDate, trip.endDate].filter(Boolean).join(' ~ ') || '여행 기간 미정';
  if (trip.theme) {
    $('cityThemeBadge').textContent = `✨ ${trip.theme}`;
    $('cityThemeBadge').classList.remove('hidden');
  } else {
    $('cityThemeBadge').classList.add('hidden');
  }

  const metaParts = [];
  if (trip.companion) metaParts.push(`<span>👥 동행: <strong>${escapeHtml(trip.companion)}</strong></span>`);
  if (trip.stay) metaParts.push(`<span>🏨 숙소: <strong>${escapeHtml(trip.stay)}</strong></span>`);
  metaParts.push(`<span>🗂️ 기록 <strong>${(trip.entries || []).length}건</strong></span>`);
  $('cityMetaRow').innerHTML = metaParts.join('');

  if (state.searchQuery.trim()) {
    $('searchActiveTerm').textContent = state.searchQuery.trim();
    $('searchActiveBanner').classList.remove('hidden');
  } else {
    $('searchActiveBanner').classList.add('hidden');
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const tab = btn.getAttribute('data-tab');
    if (tab === state.activeTab) {
      btn.className = 'tab-btn shrink-0 px-3.5 py-2 rounded-xl text-xs font-extrabold transition bg-navy text-white shadow-sm';
    } else {
      btn.className = 'tab-btn shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold transition bg-ivory hover:bg-cream text-navy/75 border border-sand/60';
    }
  });

  const showDriving = trip.isDomestic && (state.drivingPanelOpen || state.activeTab === 'road');
  $('drivingPanelSection').classList.toggle('hidden', !showDriving);
  if (showDriving) {
    populateDrivingDestinations(trip);
  }

  const isScheduleTab = state.activeTab === 'schedule';
  $('scheduleModeToggleBar').classList.toggle('hidden', !isScheduleTab);
  if (isScheduleTab) {
    $('scheduleListModeBtn').className = state.scheduleSubMode === 'list'
      ? 'px-3 py-1 rounded-lg text-xs font-extrabold bg-navy text-white'
      : 'px-3 py-1 rounded-lg text-xs font-bold text-navy/65 hover:text-navy';
    $('scheduleCalModeBtn').className = state.scheduleSubMode === 'calendar'
      ? 'px-3 py-1 rounded-lg text-xs font-extrabold bg-navy text-white'
      : 'px-3 py-1 rounded-lg text-xs font-bold text-navy/65 hover:text-navy';
  }

  const showCal = state.activeTab === 'calendar' || (isScheduleTab && state.scheduleSubMode === 'calendar');
  const showTopSpots = state.activeTab === 'all' || state.activeTab === 'spot';
  const showTop50s = state.activeTab === 'all' || state.activeTab === 'food';
  const showExpense = state.activeTab === 'expense';
  const showMedia = state.activeTab === 'media';
  const showSummary = state.activeTab === 'summary';
  const showEntries = !showCal && !showExpense && !showMedia && !showSummary;

  $('cityCalendarSection').classList.toggle('hidden', !showCal);
  $('topMustVisitSection').classList.toggle('hidden', !showTopSpots);
  $('top50sSection').classList.toggle('hidden', !showTop50s);
  $('entriesSection').classList.toggle('hidden', !showEntries);
  $('expenseSection').classList.toggle('hidden', !showExpense);
  $('mediaSection').classList.toggle('hidden', !showMedia);
  $('summarySection').classList.toggle('hidden', !showSummary);

  if (showCal) renderCityCalendar(trip);
  if (showTopSpots) renderTopMustVisit(trip);
  if (showTop50s) renderTop50sFood(trip);
  if (showEntries) renderEntries(trip);
  if (showExpense) renderExpenseTab(trip);
  if (showMedia) {
    renderMediaTab(trip);
    hydrateVideoUrlsForTrip(trip);
  }
  if (showSummary) renderSummaryTab(trip);
}

function populateDrivingDestinations(trip) {
  const sel = $('driveSavedDestSelect');
  const prev = sel.value;
  const items = [
    ...(trip.entries || []).filter((e) => e.category === 'spot' || e.category === 'food').map((e) => e.title),
    ...(trip.topMustVisit || []).map((s) => s.name),
    ...(trip.top50sFood || []).map((f) => f.name),
  ];
  const unique = [...new Set(items.filter(Boolean))];
  sel.innerHTML = `<option value="">저장된 장소 선택...</option>` + unique.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
  if (unique.includes(prev)) sel.value = prev;
}

function renderSkeletonCards() {
  return [1, 2, 3].map(() => `
    <div class="rounded-2xl border border-sand bg-ivory/70 p-4 space-y-2.5 animate-pulse">
      <div class="h-4 w-20 bg-sand rounded-full"></div>
      <div class="h-5 w-3/4 bg-sand rounded-lg"></div>
      <div class="h-3 w-full bg-sand/70 rounded"></div>
      <div class="h-3 w-5/6 bg-sand/70 rounded"></div>
      <div class="h-8 w-full bg-sand/80 rounded-xl mt-2"></div>
    </div>
  `).join('');
}

function renderTopMustVisit(trip) {
  const grid = $('topMustVisitGrid');
  if (state.loadingSpotsTripIds.has(trip.id)) {
    grid.innerHTML = renderSkeletonCards();
    return;
  }
  const list = trip.topMustVisit || [];
  if (!list.length) {
    grid.innerHTML = `<div class="md:col-span-3 rounded-2xl bg-ivory border border-sand p-6 text-center text-xs text-navy/60">아직 조사된 꼭 방문 추천 명소 TOP 3가 없습니다. 우측 상단 <strong>✨ AI로 다시 조사하기</strong>를 눌러 자동으로 채워보세요.</div>`;
    return;
  }

  const ranks = ['🥇 1위', '🥈 2위', '🥉 3위'];
  grid.innerHTML = list.slice(0, 3).map((s, i) => {
    const urls = buildMapUrls(trip.city, s.locationTip, s.name);
    const alreadyAdded = (trip.entries || []).some((e) => e.category === 'spot' && e.title.trim() === s.name.trim());
    return `
      <article class="print-break-inside-avoid rounded-2xl border border-sand bg-ivory/50 p-4 flex flex-col justify-between gap-3 hover:border-tealAccent/50 transition">
        <div class="space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-1">
            <span class="px-2 py-0.5 rounded-full bg-tealAccent text-white text-[11px] font-extrabold">${ranks[i] || `${i + 1}위`}</span>
            ${s.theme ? `<span class="px-2 py-0.5 rounded-full bg-white border border-sand text-[10px] font-bold text-tealAccent">${escapeHtml(s.theme)}</span>` : ''}
          </div>
          <h4 class="text-sm sm:text-base font-extrabold text-navy leading-snug">${escapeHtml(s.name)}</h4>
          <p class="text-xs text-navy/75 leading-relaxed">${escapeHtml(s.reason || '')}</p>
          ${s.timeTip ? `<p class="text-[11px] font-semibold text-tealAccent">⏱️ ${escapeHtml(s.timeTip)}</p>` : ''}
          ${s.locationTip ? `<p class="text-[11px] text-navy/60">📍 ${escapeHtml(s.locationTip)}</p>` : ''}
        </div>
        <div class="no-print pt-3 border-t border-sand/80 space-y-2">
          <div class="grid grid-cols-2 gap-1.5">
            <a href="${urls.naver}" target="_blank" rel="noopener noreferrer" class="py-1.5 rounded-lg bg-[#03C75A]/10 hover:bg-[#03C75A]/20 text-[#028A3E] text-[11px] font-bold text-center">네이버 지도</a>
            <a href="${urls.google}" target="_blank" rel="noopener noreferrer" class="py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold text-center">구글 지도</a>
            <a href="${urls.naverHours}" target="_blank" rel="noopener noreferrer" class="py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold text-center">🕒 최신 영업시간</a>
            <a href="${urls.googleReviews}" target="_blank" rel="noopener noreferrer" class="py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold text-center">⭐ 최신 리뷰</a>
          </div>
          <button type="button" data-live-check-place="${escapeHtml(s.name)}" data-live-check-cat="spot" class="w-full py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-[11px] font-bold transition">🔍 AI 실시간 확인</button>
          <button type="button" data-add-topspot="${i}" class="w-full py-2 rounded-xl text-xs font-bold transition ${alreadyAdded ? 'bg-cream text-navy/65 border border-sand' : 'bg-tealAccent hover:bg-tealAccent/90 text-white shadow-sm'}">
            ${alreadyAdded ? '✓ 내 여행지 일지에 담김' : '+ 내 여행지 일지에 담기'}
          </button>
        </div>
      </article>`;
  }).join('');

  grid.querySelectorAll('[data-live-check-place]').forEach((btn) => {
    btn.addEventListener('click', () => triggerPlaceLiveCheck(trip.city, btn.getAttribute('data-live-check-place'), btn.getAttribute('data-live-check-cat')));
  });
  grid.querySelectorAll('[data-add-topspot]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const item = list[Number(btn.getAttribute('data-add-topspot'))];
      if (!item) return;
      const dup = (trip.entries || []).some((e) => e.category === 'spot' && e.title.trim() === item.name.trim());
      if (dup) {
        showToast(`"${item.name}"은(는) 이미 [추천 여행지] 일지에 담겨 있습니다.`, 'info');
        return;
      }
      const d = trip.startDate || getTodayStr();
      const newEntry = {
        id: generateId('spot'),
        category: 'spot',
        date: d,
        day: buildDayLabel(trip, d) || '1일차',
        time: '10:00',
        title: item.name,
        location: item.locationTip || trip.city,
        duration: item.timeTip || '',
        cost: '',
        highlight: item.theme ? `${item.theme} · 꼭 방문 추천 명소` : '꼭 방문 추천 명소',
        rating: 5,
        memo: item.reason || '',
        source: 'ai',
        createdAt: Date.now(),
      };
      await updateTripAtomic(trip.id, (latest) => ({ ...latest, entries: [...(latest.entries || []), newEntry] }));
      showToast(`"${item.name}"을(를) 내 여행지 일지에 담았습니다!`);
    });
  });
}

function renderTop50sFood(trip) {
  const grid = $('top50sGrid');
  if (state.loadingTop50sTripIds.has(trip.id)) {
    grid.innerHTML = renderSkeletonCards();
    return;
  }
  const list = trip.top50sFood || [];
  if (!list.length) {
    grid.innerHTML = `<div class="md:col-span-3 rounded-2xl bg-amber-50/40 border border-amber-200 p-6 text-center text-xs text-navy/60">아직 조사된 50대 인기 식당 TOP 3가 없습니다. 우측 상단 <strong>✨ AI로 다시 조사하기</strong>를 눌러보세요.</div>`;
    return;
  }

  const ranks = ['🥇 1위', '🥈 2위', '🥉 3위'];
  grid.innerHTML = list.slice(0, 3).map((r, i) => {
    const urls = buildMapUrls(trip.city, r.locationTip, r.name);
    const alreadyAdded = (trip.entries || []).some((e) => e.category === 'food' && e.title.trim() === r.name.trim());
    return `
      <article class="print-break-inside-avoid rounded-2xl border border-amber-200/80 bg-amber-50/25 p-4 flex flex-col justify-between gap-3 hover:border-amber-400 transition">
        <div class="space-y-2">
          <div class="flex items-center justify-between gap-1">
            <span class="px-2 py-0.5 rounded-full bg-amber-500 text-white text-[11px] font-extrabold">${ranks[i] || `${i + 1}위`}</span>
            <span class="text-[10px] font-bold text-amber-800">50대 최다 방문</span>
          </div>
          <h4 class="text-sm sm:text-base font-extrabold text-navy leading-snug">${escapeHtml(r.name)}</h4>
          ${r.menuPrice ? `<p class="text-[11px] font-bold text-terra bg-white rounded-lg px-2.5 py-1 border border-sand">🍲 ${escapeHtml(r.menuPrice)}</p>` : ''}
          <p class="text-xs text-navy/75 leading-relaxed">${escapeHtml(r.reason || '')}</p>
          ${r.locationTip ? `<p class="text-[11px] text-navy/60">📍 ${escapeHtml(r.locationTip)}</p>` : ''}
        </div>
        <div class="no-print pt-3 border-t border-sand/80 space-y-2">
          <div class="grid grid-cols-2 gap-1.5">
            <a href="${urls.naver}" target="_blank" rel="noopener noreferrer" class="py-1.5 rounded-lg bg-[#03C75A]/10 hover:bg-[#03C75A]/20 text-[#028A3E] text-[11px] font-bold text-center">네이버 지도</a>
            <a href="${urls.google}" target="_blank" rel="noopener noreferrer" class="py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold text-center">구글 지도</a>
            <a href="${urls.naverHours}" target="_blank" rel="noopener noreferrer" class="py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold text-center">🕒 최신 영업시간</a>
            <a href="${urls.googleReviews}" target="_blank" rel="noopener noreferrer" class="py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold text-center">⭐ 최신 리뷰</a>
          </div>
          <button type="button" data-live-check-place="${escapeHtml(r.name)}" data-live-check-cat="food" class="w-full py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-[11px] font-bold transition">🔍 AI 실시간 확인</button>
          <button type="button" data-add-top50="${i}" class="w-full py-2 rounded-xl text-xs font-bold transition ${alreadyAdded ? 'bg-cream text-navy/65 border border-sand' : 'bg-amber-500 hover:bg-amber-600 text-white shadow-sm'}">
            ${alreadyAdded ? '✓ 내 맛집 일지에 담김' : '+ 내 맛집 일지에 담기'}
          </button>
        </div>
      </article>`;
  }).join('');

  grid.querySelectorAll('[data-live-check-place]').forEach((btn) => {
    btn.addEventListener('click', () => triggerPlaceLiveCheck(trip.city, btn.getAttribute('data-live-check-place'), btn.getAttribute('data-live-check-cat')));
  });
  grid.querySelectorAll('[data-add-top50]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const item = list[Number(btn.getAttribute('data-add-top50'))];
      if (!item) return;
      const dup = (trip.entries || []).some((e) => e.category === 'food' && e.title.trim() === item.name.trim());
      if (dup) {
        showToast(`"${item.name}"은(는) 이미 [맛집·카페] 일지에 담겨 있습니다.`, 'info');
        return;
      }
      const d = trip.startDate || getTodayStr();
      const newEntry = {
        id: generateId('food'),
        category: 'food',
        date: d,
        day: buildDayLabel(trip, d) || '1일차',
        time: '12:00',
        title: item.name,
        location: item.locationTip || trip.city,
        duration: '1시간',
        cost: item.menuPrice || '',
        highlight: '🏅 50대 최다 방문 인기 식당 TOP 3',
        rating: 5,
        memo: item.reason || '',
        source: 'ai',
        createdAt: Date.now(),
      };
      await updateTripAtomic(trip.id, (latest) => ({ ...latest, entries: [...(latest.entries || []), newEntry] }));
      showToast(`"${item.name}"을(를) 내 맛집 일지에 담았습니다!`);
    });
  });
}

function renderEntries(trip) {
  const q = state.searchQuery.trim().toLowerCase();
  const tabTitles = {
    all: '전체 여행 기록',
    schedule: '🕒 시간·일정 기록',
    spot: '📍 추천 여행지 기록',
    food: '🍽️ 맛집·카페 기록',
    road: '🛣️ 도로·이동 기록',
  };
  $('entriesSectionTitle').textContent = tabTitles[state.activeTab] || '여행 기록';

  let list = [...(trip.entries || [])];
  if (state.activeTab !== 'all') {
    list = list.filter((e) => e.category === state.activeTab);
  }
  if (q) {
    list = list.filter((e) =>
      [e.title, e.location, e.highlight, e.memo, e.cost, e.startPoint, e.endPoint, e.day, e.date]
        .some((v) => String(v || '').toLowerCase().includes(q))
    );
  }

  list.sort((a, b) => {
    const ka = `${a.date || '9999-99-99'} ${a.time || '99:99'}`;
    const kb = `${b.date || '9999-99-99'} ${b.time || '99:99'}`;
    return ka.localeCompare(kb);
  });

  $('entriesCountBadge').textContent = `${list.length}건`;

  if (!list.length) {
    $('entriesGrid').className = 'grid grid-cols-1';
    $('entriesGrid').innerHTML = `
      <div class="bg-white rounded-3xl border border-sand p-8 text-center space-y-2">
        <p class="text-sm font-bold text-navy/70">표시할 여행 기록이 없습니다.</p>
        <p class="text-xs text-navy/50">상단의 <strong>+ 새 기록 추가</strong> 또는 <strong>✨ AI로 항목 더 추천받기</strong>를 눌러 기록을 채워보세요.</p>
      </div>`;
    return;
  }

  $('entriesGrid').className = 'grid grid-cols-1 md:grid-cols-2 gap-4';
  $('entriesGrid').innerHTML = list.map((e) => {
    const meta = CATEGORY_META[e.category] || CATEGORY_META.schedule;
    const urls = buildMapUrls(trip.city, e.location, e.title);
    const sourceBadge = e.source === 'ai'
      ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">✨ AI 초안</span>'
      : '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-cream text-navy/70 border border-sand">직접 기록</span>';
    const routeLine = e.category === 'road' && (e.startPoint || e.endPoint)
      ? `<p class="text-xs font-bold text-emerald-700">🚗 ${escapeHtml(e.startPoint || '출발')} → ${escapeHtml(e.endPoint || '도착')}</p>`
      : '';
    const stars = e.rating ? '★'.repeat(Number(e.rating)) + '☆'.repeat(5 - Number(e.rating)) : '';
    const roadLinks = trip.isDomestic && e.category === 'road'
      ? `<a href="${urls.kakao}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-[#FEE500]/50 hover:bg-[#FEE500]/80 text-navy text-[10px] font-bold">카카오맵</a>
         <a href="https://www.its.go.kr/map/traffic" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-800 text-[10px] font-bold">ITS 교통</a>`
      : '';

    return `
      <article data-open-detail="${escapeHtml(e.id)}" class="print-break-inside-avoid cursor-pointer bg-white rounded-2xl border border-sand p-4 sm:p-5 hover:border-tealAccent/60 hover:shadow-md transition flex flex-col justify-between gap-3">
        <div class="space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-1.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="px-2 py-0.5 rounded-full text-[11px] font-bold border ${meta.badge}">${meta.icon} ${meta.label}</span>
              ${sourceBadge}
            </div>
            <span class="text-[11px] font-semibold text-navy/55">${escapeHtml([e.day, e.date, e.time].filter(Boolean).join(' · '))}</span>
          </div>
          <h4 class="text-base font-extrabold text-navy leading-snug">${escapeHtml(e.title)}</h4>
          ${routeLine}
          ${e.location ? `<p class="text-xs text-navy/65 truncate">📍 ${escapeHtml(e.location)}</p>` : ''}
          ${e.highlight ? `<p class="text-xs font-semibold text-tealAccent bg-tealLight/50 rounded-xl px-2.5 py-1.5">💡 ${escapeHtml(e.highlight)}</p>` : ''}
          ${e.memo ? `<p class="text-xs text-navy/70 line-clamp-2 leading-relaxed">${escapeHtml(e.memo)}</p>` : ''}
        </div>
        <div class="space-y-2 pt-2.5 border-t border-sand/70">
          <div class="flex items-center justify-between text-[11px] text-navy/60">
            <div class="flex items-center gap-2.5">
              ${e.duration ? `<span>⏱️ ${escapeHtml(e.duration)}</span>` : ''}
              ${e.cost ? `<span>💳 ${escapeHtml(e.cost)}</span>` : ''}
            </div>
            <span class="text-amber-500 font-bold tracking-tighter">${stars}</span>
          </div>
          <div class="no-print flex flex-wrap items-center gap-1.5 pt-1" data-stop-card-click="true">
            <a href="${urls.naver}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-[#03C75A]/10 hover:bg-[#03C75A]/20 text-[#028A3E] text-[10px] font-bold">네이버 지도</a>
            <a href="${urls.google}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[10px] font-bold">구글 지도</a>
            <a href="${urls.naverHours}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 text-[10px] font-bold">🕒 영업시간</a>
            <a href="${urls.googleReviews}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-[10px] font-bold">⭐ 최신 리뷰</a>
            ${roadLinks}
            <button type="button" data-card-live-check="${escapeHtml(e.title)}" data-card-live-cat="${escapeHtml(e.category)}" class="px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10px] font-bold">🔍 AI 실시간 확인</button>
          </div>
        </div>
      </article>`;
  }).join('');

  $('entriesGrid').querySelectorAll('[data-stop-card-click]').forEach((bar) => {
    bar.addEventListener('click', (ev) => ev.stopPropagation());
  });
  $('entriesGrid').querySelectorAll('[data-card-live-check]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      triggerPlaceLiveCheck(trip.city, btn.getAttribute('data-card-live-check'), btn.getAttribute('data-card-live-cat'));
    });
  });
  $('entriesGrid').querySelectorAll('[data-open-detail]').forEach((card) => {
    card.addEventListener('click', () => openDetailModal(card.getAttribute('data-open-detail'), trip.id));
  });
}

// =========================================================================
// 7. CALENDAR RENDERING (CITY & GLOBAL)
// =========================================================================
function buildMonthDays(year, month) {
  const first = new Date(year, month, 1);
  const startDay = first.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < startDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    const str = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({ day: d, dateStr: str });
  }
  return cells;
}

function renderCityCalendar(trip) {
  if (!trip) return;
  const todayStr = getTodayStr();
  $('cityCalMonthLabel').textContent = `${state.cityCalYear}년 ${state.cityCalMonth + 1}월`;
  const cells = buildMonthDays(state.cityCalYear, state.cityCalMonth);
  const entriesByDate = {};
  (trip.entries || []).forEach((e) => {
    if (!e.date) return;
    if (!entriesByDate[e.date]) entriesByDate[e.date] = [];
    entriesByDate[e.date].push(e);
  });
  Object.values(entriesByDate).forEach((arr) => arr.sort((a, b) => (a.time || '').localeCompare(b.time || '')));

  $('cityCalGrid').innerHTML = cells.map((cell) => {
    if (!cell) return `<div class="min-h-[76px] sm:min-h-[92px] rounded-2xl bg-ivory/30"></div>`;
    const inRange = trip.startDate && trip.endDate && cell.dateStr >= trip.startDate && cell.dateStr <= trip.endDate;
    const isSelected = cell.dateStr === state.cityCalSelectedDate;
    const isToday = cell.dateStr === todayStr;
    const dayEntries = entriesByDate[cell.dateStr] || [];
    const visible = dayEntries.slice(0, 2);
    const moreCount = dayEntries.length - visible.length;

    return `
      <div data-cal-date="${cell.dateStr}" class="cursor-pointer min-h-[76px] sm:min-h-[92px] p-1.5 rounded-2xl border transition flex flex-col gap-1 ${isSelected ? 'border-tealAccent ring-2 ring-tealAccent/25 bg-tealLight/50' : inRange ? 'border-tealAccent/30 bg-tealLight/25 hover:bg-tealLight/40' : 'border-sand/70 bg-white hover:bg-ivory'}">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-extrabold ${isToday ? 'w-5 h-5 rounded-full bg-terra text-white flex items-center justify-center' : 'text-navy/80'}">${cell.day}</span>
          ${inRange ? '<span class="w-1.5 h-1.5 rounded-full bg-tealAccent"></span>' : ''}
        </div>
        <div class="space-y-0.5 overflow-hidden">
          ${visible.map((e) => {
            const m = CATEGORY_META[e.category] || CATEGORY_META.schedule;
            return `<button type="button" data-cal-entry="${escapeHtml(e.id)}" class="w-full text-left px-1.5 py-0.5 rounded-md text-[10px] font-bold truncate border ${m.badge}">${m.icon} ${escapeHtml(e.title)}</button>`;
          }).join('')}
          ${moreCount > 0 ? `<p class="text-[10px] font-bold text-tealAccent px-1">+${moreCount}개 더보기</p>` : ''}
        </div>
      </div>`;
  }).join('');

  $('cityCalGrid').querySelectorAll('[data-cal-date]').forEach((box) => {
    box.addEventListener('click', () => {
      state.cityCalSelectedDate = box.getAttribute('data-cal-date');
      renderCityCalendar(trip);
    });
  });
  $('cityCalGrid').querySelectorAll('[data-cal-entry]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openDetailModal(btn.getAttribute('data-cal-entry'), trip.id);
    });
  });

  const selDate = state.cityCalSelectedDate;
  const dayLbl = buildDayLabel(trip, selDate);
  $('cityCalSelectedDateLabel').textContent = selDate ? `${selDate}${dayLbl ? ` (${dayLbl})` : ''}` : '날짜를 선택하세요';
  const selectedEntries = entriesByDate[selDate] || [];

  if (!selectedEntries.length) {
    $('cityCalDayTimeline').innerHTML = `<div class="rounded-2xl bg-ivory border border-sand p-6 text-center text-xs text-navy/55">이 날짜에 등록된 일정이 없습니다.<br/>상단의 <strong>+ 이 날짜에 일정 추가</strong>를 눌러보세요.</div>`;
  } else {
    $('cityCalDayTimeline').innerHTML = selectedEntries.map((e) => {
      const m = CATEGORY_META[e.category] || CATEGORY_META.schedule;
      return `
        <button type="button" data-tl-entry="${escapeHtml(e.id)}" class="w-full text-left p-3 rounded-2xl bg-ivory/70 hover:bg-tealLight/50 border border-sand hover:border-tealAccent/50 transition space-y-1">
          <div class="flex items-center justify-between gap-2">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold border ${m.badge}">${m.icon} ${m.label}</span>
            <span class="text-[11px] font-extrabold text-tealAccent">${escapeHtml(e.time || '시간 미정')}</span>
          </div>
          <p class="text-xs sm:text-sm font-extrabold text-navy">${escapeHtml(e.title)}</p>
          ${e.location ? `<p class="text-[11px] text-navy/60 truncate">📍 ${escapeHtml(e.location)}</p>` : ''}
        </button>`;
    }).join('');
    $('cityCalDayTimeline').querySelectorAll('[data-tl-entry]').forEach((b) => {
      b.addEventListener('click', () => openDetailModal(b.getAttribute('data-tl-entry'), trip.id));
    });
  }
}

function renderGlobalCalendar() {
  const todayStr = getTodayStr();
  $('globalCalMonthLabel').textContent = `${state.globalCalYear}년 ${state.globalCalMonth + 1}월`;
  const colorMap = {};
  state.trips.forEach((t, i) => { colorMap[t.id] = CITY_COLORS[i % CITY_COLORS.length]; });

  $('globalCityLegend').innerHTML = state.trips.map((t) => `
    <span class="px-2.5 py-1 rounded-full text-[11px] font-bold ${colorMap[t.id]}">${escapeHtml(t.city)}</span>
  `).join('');

  const entriesByDate = {};
  state.trips.forEach((t) => {
    (t.entries || []).forEach((e) => {
      if (!e.date) return;
      if (!entriesByDate[e.date]) entriesByDate[e.date] = [];
      entriesByDate[e.date].push({ ...e, _tripId: t.id, _city: t.city, _color: colorMap[t.id] });
    });
  });
  Object.values(entriesByDate).forEach((arr) => arr.sort((a, b) => (a.time || '').localeCompare(b.time || '')));

  const cells = buildMonthDays(state.globalCalYear, state.globalCalMonth);
  $('globalCalGrid').innerHTML = cells.map((cell) => {
    if (!cell) return `<div class="min-h-[76px] sm:min-h-[92px] rounded-2xl bg-ivory/30"></div>`;
    const activeTrips = state.trips.filter((t) => t.startDate && t.endDate && cell.dateStr >= t.startDate && cell.dateStr <= t.endDate);
    const isSelected = cell.dateStr === state.globalCalSelectedDate;
    const isToday = cell.dateStr === todayStr;
    const dayItems = entriesByDate[cell.dateStr] || [];
    const visible = dayItems.slice(0, 2);
    const more = dayItems.length - visible.length;

    return `
      <div data-gcal-date="${cell.dateStr}" class="cursor-pointer min-h-[76px] sm:min-h-[92px] p-1.5 rounded-2xl border transition flex flex-col gap-1 ${isSelected ? 'border-tealAccent ring-2 ring-tealAccent/25 bg-tealLight/40' : activeTrips.length ? 'border-tealAccent/30 bg-ivory' : 'border-sand/70 bg-white hover:bg-ivory'}">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-extrabold ${isToday ? 'w-5 h-5 rounded-full bg-terra text-white flex items-center justify-center' : 'text-navy/80'}">${cell.day}</span>
          ${activeTrips.length ? `<span class="text-[9px] font-bold text-tealAccent truncate max-w-[56px]">${escapeHtml(activeTrips[0].city)}</span>` : ''}
        </div>
        <div class="space-y-0.5 overflow-hidden">
          ${visible.map((item) => `
            <button type="button" data-gcal-entry="${escapeHtml(item.id)}" data-gcal-trip="${escapeHtml(item._tripId)}" class="w-full text-left px-1.5 py-0.5 rounded-md text-[10px] font-bold truncate ${item._color}">
              [${escapeHtml(item._city)}] ${escapeHtml(item.title)}
            </button>
          `).join('')}
          ${more > 0 ? `<p class="text-[10px] font-bold text-tealAccent px-1">+${more}개 더보기</p>` : ''}
        </div>
      </div>`;
  }).join('');

  $('globalCalGrid').querySelectorAll('[data-gcal-date]').forEach((box) => {
    box.addEventListener('click', () => {
      state.globalCalSelectedDate = box.getAttribute('data-gcal-date');
      renderGlobalCalendar();
    });
  });
  $('globalCalGrid').querySelectorAll('[data-gcal-entry]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openDetailModal(btn.getAttribute('data-gcal-entry'), btn.getAttribute('data-gcal-trip'));
    });
  });

  $('globalCalSelectedDateLabel').textContent = state.globalCalSelectedDate || '날짜를 선택하세요';
  const items = entriesByDate[state.globalCalSelectedDate] || [];
  if (!items.length) {
    $('globalCalDayTimeline').innerHTML = `<div class="rounded-2xl bg-ivory border border-sand p-6 text-center text-xs text-navy/55">선택한 날짜에 등록된 전체 여행 일정이 없습니다.</div>`;
  } else {
    $('globalCalDayTimeline').innerHTML = items.map((item) => `
      <div class="p-3 rounded-2xl bg-ivory/80 border border-sand space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${item._color}">${escapeHtml(item._city)}</span>
          <span class="text-[11px] font-extrabold text-tealAccent">${escapeHtml(item.time || '')}</span>
        </div>
        <p class="text-xs sm:text-sm font-extrabold text-navy">${escapeHtml(item.title)}</p>
        <div class="flex items-center gap-2 pt-1">
          <button type="button" data-gtl-detail="${escapeHtml(item.id)}" data-gtl-trip="${escapeHtml(item._tripId)}" class="px-2.5 py-1 rounded-lg bg-white border border-sand text-[11px] font-bold text-navy hover:bg-cream">상세 보기</button>
          <button type="button" data-gtl-go="${escapeHtml(item._tripId)}" class="px-2.5 py-1 rounded-lg bg-tealLight text-[11px] font-bold text-tealAccent hover:bg-tealAccent hover:text-white transition">도시로 이동</button>
        </div>
      </div>
    `).join('');
    $('globalCalDayTimeline').querySelectorAll('[data-gtl-detail]').forEach((b) => {
      b.addEventListener('click', () => openDetailModal(b.getAttribute('data-gtl-detail'), b.getAttribute('data-gtl-trip')));
    });
    $('globalCalDayTimeline').querySelectorAll('[data-gtl-go]').forEach((b) => {
      b.addEventListener('click', () => {
        state.selectedTripId = b.getAttribute('data-gtl-go');
        state.viewMode = 'city';
        saveSettings({ selectedTripId: state.selectedTripId });
        const t = getSelectedTrip();
        if (t) syncCityCalendarToTrip(t);
        renderAll();
      });
    });
  }
}

// =========================================================================
// 8. EXPENSE TAB & SUMMARY TAB RENDERING
// =========================================================================
function getTripExpenseTotal(trip) {
  return (trip?.expenses || []).reduce((sum, x) => sum + Number(x.amount || 0), 0);
}

function renderExpenseTab(trip) {
  const expenses = trip.expenses || [];
  const total = getTripExpenseTotal(trip);
  const budget = Number(trip.budget || 0);
  const remaining = budget - total;
  const pct = budget > 0 ? Math.round((total / budget) * 100) : 0;

  $('expTotalSpent').textContent = formatKRW(total);
  $('expTotalCount').textContent = `${expenses.length}건의 지출 내역`;
  $('expBudgetDisplayBtn').textContent = budget > 0 ? formatKRW(budget) : '예산 미설정 (클릭하여 입력)';
  $('expRemaining').textContent = budget > 0 ? `${remaining < 0 ? '-' : ''}${formatKRW(Math.abs(remaining))}` : '예산 설정 필요';
  $('expRemaining').className = `text-2xl font-extrabold mt-1 tabular-nums ${budget > 0 && remaining < 0 ? 'text-rose-600' : 'text-emerald-700'}`;

  const bar = $('expProgressBar');
  bar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
  bar.className = `h-full rounded-full transition-all duration-300 ${pct > 100 ? 'bg-rose-500' : pct >= 80 ? 'bg-amber-500' : 'bg-tealAccent'}`;
  $('expUsagePercent').textContent = budget > 0 ? `${pct}% 사용${pct > 100 ? ' (예산 초과!)' : ''}` : '목표 예산을 입력해 주세요';

  $('expCategoryChart').innerHTML = EXPENSE_CATEGORIES.map((c) => {
    const catSum = expenses.filter((e) => e.category === c.key).reduce((s, e) => s + Number(e.amount || 0), 0);
    const ratio = total > 0 ? Math.round((catSum / total) * 100) : 0;
    return `
      <div class="rounded-2xl bg-ivory/70 border border-sand p-3 space-y-1.5">
        <div class="flex items-center justify-between text-xs">
          <span class="font-bold text-navy">${c.icon} ${c.key}</span>
          <span class="font-extrabold text-navy tabular-nums">${formatKRW(catSum)}</span>
        </div>
        <div class="w-full h-2 rounded-full bg-cream overflow-hidden">
          <div class="h-full rounded-full ${c.bar}" style="width: ${ratio}%"></div>
        </div>
        <p class="text-[10px] font-bold text-navy/50 text-right">${ratio}%</p>
      </div>`;
  }).join('');

  const dates = [...new Set(expenses.map((e) => e.date).filter(Boolean))].sort();
  const dateSel = $('expFilterDateSelect');
  dateSel.innerHTML = `<option value="all">전체 날짜</option>` + dates.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('');
  if (dates.includes(state.expFilterDate)) dateSel.value = state.expFilterDate;
  else state.expFilterDate = 'all';
  $('expFilterCatSelect').value = state.expFilterCat;

  const filtered = expenses.filter((e) => {
    if (state.expFilterDate !== 'all' && e.date !== state.expFilterDate) return false;
    if (state.expFilterCat !== 'all' && e.category !== state.expFilterCat) return false;
    return true;
  });

  if (!filtered.length) {
    $('expGroupedList').innerHTML = `<div class="rounded-2xl bg-ivory border border-sand p-8 text-center text-xs text-navy/55">표시할 경비 내역이 없습니다. <strong>+ 경비 추가</strong> 버튼을 눌러 기록해 보세요.</div>`;
    return;
  }

  const grouped = {};
  filtered.forEach((e) => {
    const d = e.date || '날짜 미지정';
    if (!grouped[d]) grouped[d] = [];
    grouped[d].push(e);
  });

  $('expGroupedList').innerHTML = Object.keys(grouped).sort().map((d) => {
    const items = grouped[d];
    const daySum = items.reduce((s, x) => s + Number(x.amount || 0), 0);
    return `
      <div class="space-y-2">
        <div class="flex items-center justify-between px-2">
          <span class="text-xs font-extrabold text-tealAccent">📅 ${escapeHtml(d)} ${buildDayLabel(trip, d) ? `(${buildDayLabel(trip, d)})` : ''}</span>
          <span class="text-xs font-extrabold text-navy tabular-nums">소계 ${formatKRW(daySum)}</span>
        </div>
        <div class="space-y-1.5">
          ${items.map((item) => {
            const cMeta = EXPENSE_CATEGORIES.find((c) => c.key === item.category) || EXPENSE_CATEGORIES[5];
            return `
              <button type="button" data-edit-exp="${escapeHtml(item.id)}" class="w-full text-left p-3.5 rounded-2xl bg-ivory/60 hover:bg-cream/80 border border-sand transition flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="px-2 py-0.5 rounded-full bg-white border border-sand text-[10px] font-bold text-navy">${cMeta.icon} ${escapeHtml(item.category)}</span>
                    <span class="text-[10px] font-semibold text-navy/55">${escapeHtml(item.method || '')}</span>
                  </div>
                  <p class="text-xs sm:text-sm font-extrabold text-navy mt-1 truncate">${escapeHtml(item.title)}</p>
                  ${item.memo ? `<p class="text-[11px] text-navy/60 truncate">${escapeHtml(item.memo)}</p>` : ''}
                </div>
                <span class="text-sm sm:text-base font-extrabold text-navy tabular-nums shrink-0">${formatKRW(item.amount)}</span>
              </button>`;
          }).join('')}
        </div>
      </div>`;
  }).join('');

  $('expGroupedList').querySelectorAll('[data-edit-exp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = (trip.expenses || []).find((x) => x.id === btn.getAttribute('data-edit-exp'));
      if (item) openExpenseModal(item);
    });
  });
}

function renderSummaryTab(trip) {
  const s = trip.summary || {};
  const expTotal = getTripExpenseTotal(trip);
  $('summaryAutoExpTotal').textContent = formatKRW(expTotal);
  $('summaryBestSpotInput').value = s.bestSpot || '';
  $('summaryTotalCostInput').value = s.totalCost || '';
  $('summaryOneLinerInput').value = s.oneLiner || '';
  $('summaryRevisitSelect').value = s.revisit || '꼭 다시 방문';
  $('summaryNotesTextarea').value = s.notes || '';
}

// =========================================================================
// 9. MEDIA & GOOGLE PHOTOS TAB RENDERING + PERSISTENT VIDEO BLOB SUPPORT
// =========================================================================
function compressImageToDataUrl(file, maxDim = 1280, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('이미지 파일을 읽을 수 없습니다.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('이미지를 불러올 수 없습니다.'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function getYoutubeEmbedUrl(url) {
  const m = String(url || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/|embed\/))([A-Za-z0-9_-]{11})/);
  return m ? `https://www.youtube.com/embed/${m[1]}` : '';
}

function renderMediaTab(trip) {
  const albumUrl = trip.googlePhotosAlbumUrl || '';
  $('gpAlbumUrlInput').value = albumUrl;
  if (albumUrl) {
    $('openGpAlbumLink').href = normalizeExternalUrl(albumUrl);
    $('openGpAlbumLink').classList.remove('hidden');
  } else {
    $('openGpAlbumLink').classList.add('hidden');
  }
  $('gpSearchCityLink').href = `https://photos.google.com/search/${encodeURIComponent(trip.city)}`;

  $('mediaFilterChips').querySelectorAll('[data-media-filter]').forEach((btn) => {
    const active = btn.getAttribute('data-media-filter') === state.mediaFilter;
    btn.className = active
      ? 'media-filter-btn px-3 py-1.5 rounded-full text-xs font-bold border transition bg-navy text-white border-navy'
      : 'media-filter-btn px-3 py-1.5 rounded-full text-xs font-bold border transition bg-ivory text-navy/75 border-sand hover:border-tealAccent/50';
  });

  const allMedia = [...(trip.media || [])].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
  const filtered = state.mediaFilter === 'all' ? allMedia : allMedia.filter((m) => m.type === state.mediaFilter);
  $('mediaCountBadge').textContent = `${filtered.length}건`;

  if (!filtered.length) {
    $('mediaGalleryGrid').className = 'grid grid-cols-1';
    $('mediaGalleryGrid').innerHTML = `<div class="rounded-2xl bg-ivory border border-sand p-8 text-center text-xs text-navy/55">등록된 사진·영상이 없습니다. 상단의 <strong>+ 사진·영상 / 링크 올리기</strong> 버튼을 눌러 추억을 담아보세요.</div>`;
    return;
  }

  $('mediaGalleryGrid').className = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4';
  $('mediaGalleryGrid').innerHTML = filtered.map((m) => {
    const liveVideoSrc = m.type === 'video' ? (state.localVideoUrls.get(m.id) || '') : '';
    let previewHtml = '';
    if (m.type === 'photo' && m.dataUrl) {
      previewHtml = `<img src="${m.dataUrl}" alt="${escapeHtml(m.place || '여행 사진')}" class="w-full h-44 object-cover" loading="lazy" />`;
    } else if (m.type === 'video') {
      previewHtml = liveVideoSrc
        ? `<video src="${liveVideoSrc}" class="w-full h-44 object-cover bg-black" muted playsinline preload="metadata"></video>`
        : `<div class="w-full h-44 bg-slate-900 text-white/80 flex flex-col items-center justify-center gap-1.5 p-4 text-center"><span class="text-2xl">🎬</span><span class="text-[11px] font-bold">${m.storedInIdb ? '저장된 영상 불러오는 중...' : '로컬 영상 미리보기 없음'}</span><span class="text-[10px] text-white/55">클릭해 재생하거나 구글 포토 링크를 연결하세요</span></div>`;
    } else {
      const isYt = Boolean(getYoutubeEmbedUrl(m.url));
      previewHtml = `<div class="w-full h-44 bg-gradient-to-br ${isYt ? 'from-rose-50 to-amber-50' : 'from-indigo-50 to-tealLight'} flex flex-col items-center justify-center gap-2 p-4 text-center">
        <span class="text-3xl">${isYt ? '▶️' : '🌈'}</span>
        <span class="px-2.5 py-0.5 rounded-full bg-white border border-sand text-[10px] font-extrabold text-navy">${isYt ? '유튜브 영상 링크' : '구글 포토 공유 링크'}</span>
        <span class="text-[11px] text-navy/60 truncate max-w-full px-2">${escapeHtml(m.url || '')}</span>
      </div>`;
    }
    const typeBadge = m.type === 'photo' ? '📷 사진' : m.type === 'video' ? '🎬 영상' : '🔗 링크';
    return `
      <article data-open-lightbox="${escapeHtml(m.id)}" class="cursor-pointer rounded-2xl border border-sand bg-white overflow-hidden hover:border-tealAccent/60 hover:shadow-md transition flex flex-col">
        <div class="relative">${previewHtml}<span class="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-navy/75 text-white text-[10px] font-bold backdrop-blur-sm">${typeBadge}</span></div>
        <div class="p-3.5 space-y-1 flex-1 flex flex-col justify-between">
          <div>
            <p class="text-[11px] font-bold text-tealAccent">${escapeHtml(m.date || '날짜 미정')}</p>
            <h4 class="text-sm font-extrabold text-navy truncate">${escapeHtml(m.place || '여행 순간')}</h4>
            <p class="text-xs text-navy/70 line-clamp-2 mt-0.5">${escapeHtml(m.memo || '')}</p>
          </div>
        </div>
      </article>`;
  }).join('');

  $('mediaGalleryGrid').querySelectorAll('[data-open-lightbox]').forEach((card) => {
    card.addEventListener('click', () => openLightboxModal(card.getAttribute('data-open-lightbox')));
  });
}

async function openLightboxModal(mediaId) {
  const trip = getSelectedTrip();
  const m = (trip?.media || []).find((x) => x.id === mediaId);
  if (!trip || !m) return;
  state.lightboxMediaId = mediaId;
  $('lightboxMeta').textContent = `${trip.city} · ${m.date || '날짜 미정'}`;
  $('lightboxTitle').textContent = m.place || '여행 사진·영상';
  $('lightboxMemoInput').value = m.memo || '';

  const container = $('lightboxMediaContainer');
  const extLink = $('lightboxExternalLink');
  extLink.classList.add('hidden');

  if (m.type === 'photo' && m.dataUrl) {
    container.innerHTML = `<img src="${m.dataUrl}" alt="${escapeHtml(m.place || '')}" class="max-h-[52vh] w-auto object-contain rounded-xl" />`;
  } else if (m.type === 'video') {
    let src = state.localVideoUrls.get(m.id);
    if (!src) {
      const blob = await loadMediaBlob(m.id);
      if (blob) {
        src = URL.createObjectURL(blob);
        state.localVideoUrls.set(m.id, src);
      }
    }
    container.innerHTML = src
      ? `<video src="${src}" controls playsinline class="max-h-[52vh] w-full rounded-xl bg-black"></video>`
      : `<div class="p-8 text-center text-white/80 text-xs space-y-2"><p class="text-3xl">🎬</p><p>저장된 로컬 영상 파일을 찾을 수 없습니다.<br/>구글 포토에 올려 공유 링크로 연결하면 다른 기기에서도 열어볼 수 있습니다.</p></div>`;
  } else {
    const safeUrl = normalizeExternalUrl(m.url);
    const ytEmbed = getYoutubeEmbedUrl(safeUrl);
    if (ytEmbed) {
      container.innerHTML = `<iframe src="${ytEmbed}" class="w-full h-[320px] rounded-xl" frameborder="0" allowfullscreen></iframe>`;
    } else {
      container.innerHTML = `<div class="p-8 text-center text-white space-y-2"><p class="text-4xl">🌈</p><p class="text-sm font-bold">구글 포토 / 외부 공유 링크</p><p class="text-xs text-white/70 break-all">${escapeHtml(safeUrl)}</p></div>`;
    }
    if (safeUrl) {
      extLink.href = safeUrl;
      extLink.classList.remove('hidden');
    }
  }
  openModal('lightboxModal');
}

// =========================================================================
// 10. MODALS (CITY, ENTRY, DETAIL, EXPENSE, LIVE SEARCH, SETTINGS)
// =========================================================================
function openTripModal(trip = null) {
  const todayStr = getTodayStr();
  $('tripModalTitle').textContent = trip ? '도시 여행 정보 수정' : '새 여행 도시 추가';
  $('tripEditId').value = trip?.id || '';
  $('tripCityInput').value = trip?.city || '';
  $('tripDomesticSelect').value = String(trip ? Boolean(trip.isDomestic) : true);
  $('tripStartInput').value = trip?.startDate || todayStr;
  $('tripEndInput').value = trip?.endDate || addDaysStr(todayStr, 2);
  $('tripThemeInput').value = trip?.theme || '';
  $('tripCompanionInput').value = trip?.companion || '';
  $('tripStayInput').value = trip?.stay || '';
  $('tripBudgetInput').value = trip?.budget || '';
  $('tripAutoResearchHint').classList.toggle('hidden', Boolean(trip));
  openModal('tripModal');
}

function toggleEntryRoadFields() {
  $('entryRoadFields').classList.toggle('hidden', $('entryCategorySelect').value !== 'road');
}

function openEntryModal(entry = null, presetDate = '') {
  const trip = getSelectedTrip();
  if (!trip) return;
  $('entryModalTitle').textContent = entry ? '여행 기록 수정' : '새 여행 기록 추가';
  $('entryEditId').value = entry?.id || '';
  const defaultCat = ['schedule', 'spot', 'food', 'road'].includes(state.activeTab) ? state.activeTab : 'schedule';
  $('entryCategorySelect').value = entry?.category || defaultCat;
  $('entryRatingSelect').value = String(entry?.rating || 5);
  $('entryTitleInput').value = entry?.title || '';
  const d = entry?.date || presetDate || trip.startDate || getTodayStr();
  $('entryDateInput').value = d;
  $('entryDayInput').value = entry?.day || buildDayLabel(trip, d) || '1일차';
  $('entryTimeInput').value = entry?.time || '10:00';
  $('entryStartPointInput').value = entry?.startPoint || '';
  $('entryEndPointInput').value = entry?.endPoint || '';
  $('entryLocationInput').value = entry?.location || '';
  $('entryDurationInput').value = entry?.duration || '';
  $('entryCostInput').value = entry?.cost || '';
  $('entryHighlightInput').value = entry?.highlight || '';
  $('entryMemoInput').value = entry?.memo || '';
  toggleEntryRoadFields();
  openModal('entryModal');
}

function openDetailModal(entryId, tripId = state.selectedTripId) {
  const trip = state.trips.find((t) => t.id === tripId);
  const e = (trip?.entries || []).find((x) => x.id === entryId);
  if (!trip || !e) return;

  state.detailEntryId = entryId;
  state.detailTripId = trip.id;

  const meta = CATEGORY_META[e.category] || CATEGORY_META.schedule;
  const sourceBadge = e.source === 'ai'
    ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">✨ AI 초안</span>'
    : '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-cream text-navy/70 border border-sand">직접 기록</span>';
  $('detailBadges').innerHTML = `
    <span class="px-2 py-0.5 rounded-full text-[11px] font-bold border ${meta.badge}">${meta.icon} ${meta.label}</span>
    ${sourceBadge}
    <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-ivory border border-sand text-navy/75">${escapeHtml(trip.city)}</span>
  `;
  $('detailTitle').textContent = e.title;
  $('detailDateTime').textContent = [e.day, e.date, e.time, e.rating ? '★'.repeat(Number(e.rating)) : ''].filter(Boolean).join(' · ');

  if (e.category === 'road' && (e.startPoint || e.endPoint)) {
    $('detailRouteBox').textContent = `🚗 이동 구간: ${e.startPoint || '출발지'} → ${e.endPoint || '도착지'}`;
    $('detailRouteBox').classList.remove('hidden');
  } else {
    $('detailRouteBox').classList.add('hidden');
  }

  const metaItems = [
    { label: '📍 위치 / 도로', val: e.location },
    { label: '⏱️ 소요 / 대기', val: e.duration },
    { label: '💳 비용 / 메뉴', val: e.cost },
  ].filter((x) => x.val);
  $('detailMetaGrid').innerHTML = metaItems.map((x) => `
    <div class="rounded-xl bg-ivory border border-sand p-2.5">
      <p class="text-[10px] font-bold text-navy/55">${x.label}</p>
      <p class="font-bold text-navy mt-0.5">${escapeHtml(x.val)}</p>
    </div>
  `).join('');

  if (e.highlight) {
    $('detailHighlightBox').textContent = `💡 ${e.highlight}`;
    $('detailHighlightBox').classList.remove('hidden');
  } else {
    $('detailHighlightBox').classList.add('hidden');
  }

  $('detailMemo').textContent = e.memo || '등록된 상세 메모가 없습니다.';

  const urls = buildMapUrls(trip.city, e.location, e.title);
  let linksHtml = `
    <a href="${urls.naver}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1.5 rounded-xl bg-[#03C75A]/15 hover:bg-[#03C75A]/25 text-[#027A37] text-xs font-bold">네이버 지도</a>
    <a href="${urls.google}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold">구글 지도</a>
    <a href="${urls.naverHours}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-bold">🕒 최신 영업시간</a>
    <a href="${urls.googleReviews}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold">⭐ 최신 리뷰</a>
    <button id="detailLiveCheckBtn" type="button" class="px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold">🔍 AI 실시간 확인</button>
  `;
  if (trip.isDomestic && e.category === 'road') {
    linksHtml += `
      <a href="${urls.kakao}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1.5 rounded-xl bg-[#FEE500]/50 hover:bg-[#FEE500]/80 text-navy text-xs font-bold">카카오맵 길찾기</a>
      <a href="https://www.its.go.kr/map/traffic" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-800 text-xs font-bold">ITS 실시간 교통</a>
    `;
  }
  $('detailMapLinks').innerHTML = linksHtml;

  $('detailLiveCheckBtn').addEventListener('click', () => {
    closeModal('detailModal');
    triggerPlaceLiveCheck(trip.city, e.title, e.category);
  });

  $('detailGoCityBtn').classList.toggle('hidden', state.viewMode !== 'globalCalendar');
  openModal('detailModal');
}

function openExpenseModal(exp = null) {
  const trip = getSelectedTrip();
  if (!trip) return;
  $('expenseModalTitle').textContent = exp ? '💰 경비 내역 수정' : '💰 여행 경비 추가';
  $('expenseEditId').value = exp?.id || '';
  $('expDateInput').value = exp?.date || trip.startDate || getTodayStr();
  $('expCatSelect').value = exp?.category || '식비';
  $('expTitleInput').value = exp?.title || '';
  $('expAmountInput').value = exp?.amount || '';
  $('expMethodSelect').value = exp?.method || '신용카드';
  $('expMemoInput').value = exp?.memo || '';
  $('expDeleteBtn').classList.toggle('hidden', !exp);
  openModal('expenseModal');
}

function openLiveSearchModal(initialQuery = '', autoRun = false, defaultTitle = '', defaultCategory = 'spot') {
  const trip = getSelectedTrip();
  $('liveSearchCityBadge').textContent = trip ? `현재 도시: ${trip.city}` : '전체 여행';
  $('liveSearchQueryInput').value = initialQuery;
  $('liveSearchErrorBox').classList.add('hidden');
  $('liveSearchResultBox').classList.add('hidden');
  $('liveSearchLoadingBox').classList.add('hidden');
  $('liveSaveTitleInput').value = defaultTitle || (trip ? `${trip.city} 실시간 검색 메모` : '실시간 검색 메모');
  $('liveSaveCategorySelect').value = ['spot', 'food', 'road', 'schedule', 'summary'].includes(defaultCategory) ? defaultCategory : 'spot';
  state.lastLiveSearchResult = null;
  openModal('liveSearchModal');
  if (autoRun && initialQuery.trim()) {
    runLiveWebSearch(initialQuery.trim(), defaultTitle);
  } else {
    setTimeout(() => $('liveSearchQueryInput').focus(), 50);
  }
}

function triggerPlaceLiveCheck(city, placeName, category = 'spot') {
  const q = `${city} ${placeName} 최신 영업시간 휴무일 브레이크타임 주차 최근 방문자 리뷰 팁`;
  openLiveSearchModal(q, true, placeName, category);
}

async function runLiveWebSearch(query, customTitle = '') {
  const trip = getSelectedTrip();
  $('liveSearchErrorBox').classList.add('hidden');
  $('liveSearchResultBox').classList.add('hidden');
  $('liveSearchLoadingBox').classList.remove('hidden');
  $('liveSearchSubmitBtn').disabled = true;

  try {
    const prompt = `다음 여행 질문에 대해 Google 실시간 웹 검색을 활용해 가장 최신의 정확한 정보를 한국어로 깔끔하게 정리해 주세요.
질문: ${query}
${trip ? `참고 여행 도시: ${trip.city}, 여행 기간: ${trip.startDate || ''} ~ ${trip.endDate || ''}` : ''}

가능하면 아래 항목을 알기 쉽게 구분해 정리해 주세요:
- 🕒 최신 영업시간 / 휴무일 / 브레이크타임
- 🅿️ 주차 / 교통 / 웨이팅 팁
- ⭐ 최근 방문자 후기 요약 및 추천 포인트
- ⚠️ 방문 전 꼭 확인할 주의사항`;

    const { data: answerText, sources } = await callAi(
      prompt,
      '당신은 실시간 Google 검색 결과를 바탕으로 최신 여행 정보(영업시간, 휴무일, 날씨, 축제, 리뷰, 주차)를 정확하고 간결하게 안내하는 한국인 여행 컨시어지입니다.',
      false,
      true
    );

    state.lastLiveSearchResult = { query, answerText, sources };
    $('liveSearchAnswerText').textContent = answerText;

    const hasSources = Array.isArray(sources) && sources.length > 0;
    $('liveSearchGroundedBadge').textContent = hasSources
      ? `🌐 실시간 웹 검색 기반 (출처 ${sources.length}건)`
      : '✨ AI 최신 정보 요약';

    const qEnc = encodeURIComponent(query);
    $('liveSearchExtBtns').innerHTML = `
      <a href="https://search.naver.com/search.naver?query=${qEnc}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 rounded-lg bg-[#03C75A]/15 hover:bg-[#03C75A]/25 text-[#027A37] text-[11px] font-bold">네이버 실시간 검색</a>
      <a href="https://www.google.com/search?q=${qEnc}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold">구글 실시간 검색</a>
    `;

    if (hasSources) {
      $('liveSearchSourcesList').innerHTML = renderSourceChipsHtml(sources);
      $('liveSearchSourcesWrap').classList.remove('hidden');
    } else {
      $('liveSearchSourcesWrap').classList.add('hidden');
    }

    if (!$('liveSaveTitleInput').value.trim() || customTitle) {
      $('liveSaveTitleInput').value = customTitle || query.slice(0, 32);
    }
    $('liveSearchResultBox').classList.remove('hidden');
  } catch (err) {
    const isNoKey = err?.code === 'NO_API_KEY';
    const fallbackText = isNoKey
      ? `현재 Google AI Studio API 키가 아직 설정되지 않았습니다.\n\n1) 아래 [네이버 실시간 검색] 또는 [구글 실시간 검색] 버튼으로 최신 영업시간·후기를 바로 확인하실 수 있습니다.\n2) AI 자동 요약을 사용하려면 사이드바 하단 [⚙️ 검색·권한 설정]에서 무료 Google AI Studio API 키를 1회만 입력해 주세요.`
      : `현재 실시간 AI 웹 검색 연결이 원활하지 않습니다 (${err.message}).\n\n아래 [네이버 실시간 검색] 또는 [구글 실시간 검색] 버튼을 눌러 최신 정보를 바로 확인하실 수 있습니다.`;
    state.lastLiveSearchResult = { query, answerText: fallbackText, sources: [] };
    $('liveSearchAnswerText').textContent = fallbackText;
    $('liveSearchGroundedBadge').textContent = isNoKey ? '🔑 API 키 미설정 (바로가기 검색 지원)' : 'ℹ️ 안내 모드 (바로가기 검색 지원)';
    const qEnc = encodeURIComponent(query);
    $('liveSearchExtBtns').innerHTML = `
      <a href="https://search.naver.com/search.naver?query=${qEnc}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 rounded-lg bg-[#03C75A]/15 hover:bg-[#03C75A]/25 text-[#027A37] text-[11px] font-bold">네이버 실시간 검색</a>
      <a href="https://www.google.com/search?q=${qEnc}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold">구글 실시간 검색</a>
    `;
    $('liveSearchSourcesWrap').classList.add('hidden');
    $('liveSearchResultBox').classList.remove('hidden');
  } finally {
    $('liveSearchLoadingBox').classList.add('hidden');
    $('liveSearchSubmitBtn').disabled = false;
  }
}

async function refreshSettingsModalStatus() {
  // Populate saved API key, model & optional Firebase config synchronously (no flash/delay)
  $('settingsApiKeyInput').value = state.customApiKey || '';
  $('settingsModelSelect').value = state.geminiModel || 'gemini-3.5-flash-lite';
  $('settingsApiKeyStatus').textContent = state.customApiKey ? '✅ 개인 키 기기 저장됨' : '미설정 (초안 모드 동작)';
  const settings = loadSettings();
  if ($('settingsFirebaseInput')) {
    $('settingsFirebaseInput').value = settings.firebaseConfigJson || '';
  }

  // PWA status badge (sync)
  const pwaBadge = $('settingsPwaStatusBadge');
  if (pwaBadge) {
    if (isStandaloneMode()) {
      pwaBadge.textContent = '📱 홈 화면 앱 실행 중';
      pwaBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700';
    } else if (state.swRegistered) {
      pwaBadge.textContent = '🌐 설치 가능 (오프라인 준비됨)';
      pwaBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-tealLight text-tealAccent';
    } else {
      pwaBadge.textContent = '브라우저 모드';
      pwaBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cream text-navy/70';
    }
  }

  // GPS Status (async)
  const badge = $('settingsGpsStatusBadge');
  if (!navigator.geolocation) {
    badge.textContent = '미지원 브라우저';
    badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700';
  } else if (navigator.permissions && navigator.permissions.query) {
    try {
      const perm = await navigator.permissions.query({ name: 'geolocation' });
      if (perm.state === 'granted') {
        badge.textContent = '허용됨';
        badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700';
      } else if (perm.state === 'denied') {
        badge.textContent = '차단됨';
        badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700';
      } else {
        badge.textContent = '요청 시 확인';
        badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800';
      }
    } catch (_) {
      badge.textContent = '요청 시 확인';
      badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800';
    }
  } else {
    badge.textContent = '요청 시 확인';
    badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800';
  }

  // Storage estimate (async)
  const storageEl = $('settingsStorageStatusText');
  if (storageEl) {
    const info = await getStorageInfo();
    const usageText = info.usageMB !== null ? `${info.usageMB} MB 사용 중` : '정상 동작 중';
    storageEl.textContent = `저장소: ${info.engine} (${usageText}) · 기록 도시 ${state.trips.length}개`;
  }
}

// =========================================================================
// 11. EVENT LISTENERS
// =========================================================================
$('mobileMenuBtn').addEventListener('click', openMobileSidebar);
$('closeSidebarBtn').addEventListener('click', closeMobileSidebar);
$('sidebarBackdrop').addEventListener('click', closeMobileSidebar);

// PWA Install Banner Controls
$('pwaBannerDismissBtn')?.addEventListener('click', () => {
  saveSettings({ pwaBannerDismissed: true });
  $('pwaInstallBanner').classList.add('hidden');
});
$('pwaBannerInstallBtn')?.addEventListener('click', async () => {
  if (!state.deferredInstallPrompt) return;
  state.deferredInstallPrompt.prompt();
  await state.deferredInstallPrompt.userChoice;
  state.deferredInstallPrompt = null;
  $('pwaInstallBanner').classList.add('hidden');
});

// Close modal buttons, backdrop clicks, & Escape key
document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
});
MODAL_IDS.forEach((id) => {
  $(id)?.addEventListener('click', (ev) => {
    if (ev.target === $(id)) closeModal(id);
  });
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    for (const id of MODAL_IDS) {
      const el = $(id);
      if (el && !el.classList.contains('hidden')) {
        closeModal(id);
        break;
      }
    }
  }
});

// Confirm Modal
$('confirmCancelBtn').addEventListener('click', () => closeModal('confirmModal'));
$('confirmOkBtn').addEventListener('click', async () => {
  closeModal('confirmModal');
  if (typeof state.confirmCallback === 'function') {
    const cb = state.confirmCallback;
    state.confirmCallback = null;
    await cb();
  }
});

// Global Calendar Switching
const openGlobalCal = () => {
  state.viewMode = 'globalCalendar';
  closeMobileSidebar();
  renderAll();
};
$('globalCalendarBtn').addEventListener('click', openGlobalCal);
$('mobileGlobalCalBtn').addEventListener('click', openGlobalCal);
$('exitGlobalCalBtn').addEventListener('click', () => {
  state.viewMode = 'city';
  renderAll();
});

// Global Calendar Nav
$('globalCalPrevBtn').addEventListener('click', () => {
  state.globalCalMonth--;
  if (state.globalCalMonth < 0) { state.globalCalMonth = 11; state.globalCalYear--; }
  renderGlobalCalendar();
});
$('globalCalNextBtn').addEventListener('click', () => {
  state.globalCalMonth++;
  if (state.globalCalMonth > 11) { state.globalCalMonth = 0; state.globalCalYear++; }
  renderGlobalCalendar();
});
$('globalCalTodayBtn').addEventListener('click', () => {
  const now = new Date();
  state.globalCalYear = now.getFullYear();
  state.globalCalMonth = now.getMonth();
  state.globalCalSelectedDate = getTodayStr();
  renderGlobalCalendar();
});

// City Calendar Nav
$('cityCalPrevBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  state.cityCalMonth--;
  if (state.cityCalMonth < 0) { state.cityCalMonth = 11; state.cityCalYear--; }
  renderCityCalendar(trip);
});
$('cityCalNextBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  state.cityCalMonth++;
  if (state.cityCalMonth > 11) { state.cityCalMonth = 0; state.cityCalYear++; }
  renderCityCalendar(trip);
});
$('cityCalTodayBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  const now = new Date();
  state.cityCalYear = now.getFullYear();
  state.cityCalMonth = now.getMonth();
  state.cityCalSelectedDate = getTodayStr();
  renderCityCalendar(trip);
});
$('cityCalTripStartBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (trip) {
    syncCityCalendarToTrip(trip);
    renderCityCalendar(trip);
  }
});
$('addEntryOnSelectedDateBtn').addEventListener('click', () => openEntryModal(null, state.cityCalSelectedDate));

// Unified Search
$('globalSearchInput').addEventListener('input', (ev) => {
  state.searchQuery = ev.target.value;
  $('clearSearchBtn').classList.toggle('hidden', !state.searchQuery);
  renderAll();
});
const clearSearch = () => {
  state.searchQuery = '';
  $('globalSearchInput').value = '';
  $('clearSearchBtn').classList.add('hidden');
  renderAll();
};
$('clearSearchBtn').addEventListener('click', clearSearch);
$('clearSearchBannerBtn').addEventListener('click', clearSearch);

// Tabs
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.activeTab = btn.getAttribute('data-tab');
    saveSettings({ activeTab: state.activeTab });
    renderAll();
  });
});
$('scheduleListModeBtn').addEventListener('click', () => {
  state.scheduleSubMode = 'list';
  renderAll();
});
$('scheduleCalModeBtn').addEventListener('click', () => {
  state.scheduleSubMode = 'calendar';
  renderAll();
});

// Date auto-clamp helpers
$('tripStartInput').addEventListener('change', () => {
  const s = $('tripStartInput').value;
  const e = $('tripEndInput').value;
  if (s && e && e < s) $('tripEndInput').value = s;
});
$('aiStartDateInput').addEventListener('change', () => {
  const s = $('aiStartDateInput').value;
  const e = $('aiEndDateInput').value;
  if (s && e && e < s) $('aiEndDateInput').value = s;
});

// City CRUD
const openAiCreate = () => {
  const todayStr = getTodayStr();
  $('aiStartDateInput').value = todayStr;
  $('aiEndDateInput').value = addDaysStr(todayStr, 2);
  $('aiCityErrorBox').classList.add('hidden');
  closeMobileSidebar();
  openModal('aiCityModal');
};
$('openAiCityModalBtn').addEventListener('click', openAiCreate);
$('mobileAiCityBtn').addEventListener('click', openAiCreate);
$('emptyAiCreateBtn').addEventListener('click', openAiCreate);

$('openNewCityModalBtn').addEventListener('click', () => { closeMobileSidebar(); openTripModal(null); });
$('emptyManualCreateBtn').addEventListener('click', () => openTripModal(null));
$('editCityBtn').addEventListener('click', () => openTripModal(getSelectedTrip()));
$('deleteCityBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  openConfirmModal('도시 일지 삭제', `"${trip.city}" 여행 일지와 모든 기록·경비·사진을 삭제하시겠습니까?`, async () => {
    await removeTrip(trip.id);
    showToast(`"${trip.city}" 일지가 삭제되었습니다.`, 'info');
  });
});

$('tripForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const editId = $('tripEditId').value;
  const existing = state.trips.find((t) => t.id === editId);
  const isNew = !existing;
  const startDate = $('tripStartInput').value;
  let endDate = $('tripEndInput').value;
  if (startDate && endDate && endDate < startDate) endDate = startDate;

  const tripData = normalizeTrip({
    ...(existing || {}),
    id: editId || generateId('trip'),
    city: $('tripCityInput').value.trim(),
    isDomestic: $('tripDomesticSelect').value === 'true',
    startDate,
    endDate,
    theme: $('tripThemeInput').value.trim(),
    companion: $('tripCompanionInput').value.trim(),
    stay: $('tripStayInput').value.trim(),
    budget: Number($('tripBudgetInput').value || 0),
    createdAt: existing?.createdAt || Date.now(),
  });
  await persistTrip(tripData);
  state.selectedTripId = tripData.id;
  state.viewMode = 'city';
  saveSettings({ selectedTripId: tripData.id });
  syncCityCalendarToTrip(tripData);
  closeModal('tripModal');
  renderAll();
  showToast(isNew ? `"${tripData.city}" 도시가 추가되었습니다! TOP 3 명소·맛집을 자동 조사합니다.` : `"${tripData.city}" 정보가 수정되었습니다.`);

  if (isNew) {
    researchTopSpotsForTrip(tripData.id);
    researchTop50sFoodForTrip(tripData.id);
  }
});

// Entry CRUD
$('headerAddEntryBtn').addEventListener('click', () => openEntryModal(null));
$('entryCategorySelect').addEventListener('change', toggleEntryRoadFields);
$('entryDateInput').addEventListener('change', () => {
  const trip = getSelectedTrip();
  const d = $('entryDateInput').value;
  if (trip && d) $('entryDayInput').value = buildDayLabel(trip, d) || $('entryDayInput').value;
});

$('entryForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const trip = getSelectedTrip();
  if (!trip) return;
  const editId = $('entryEditId').value;
  const newEntry = {
    id: editId || generateId('entry'),
    category: $('entryCategorySelect').value,
    rating: Number($('entryRatingSelect').value || 5),
    title: $('entryTitleInput').value.trim(),
    date: $('entryDateInput').value,
    day: $('entryDayInput').value.trim(),
    time: $('entryTimeInput').value,
    startPoint: $('entryStartPointInput').value.trim(),
    endPoint: $('entryEndPointInput').value.trim(),
    location: $('entryLocationInput').value.trim(),
    duration: $('entryDurationInput').value.trim(),
    cost: $('entryCostInput').value.trim(),
    highlight: $('entryHighlightInput').value.trim(),
    memo: $('entryMemoInput').value.trim(),
    source: 'user',
    createdAt: Date.now(),
  };
  await updateTripAtomic(trip.id, (latest) => {
    const entries = [...(latest.entries || [])];
    const idx = entries.findIndex((x) => x.id === editId);
    if (idx >= 0) entries[idx] = { ...entries[idx], ...newEntry };
    else entries.push(newEntry);
    return { ...latest, entries };
  });
  closeModal('entryModal');
  showToast(editId ? '기록이 수정되어 [직접 기록]으로 저장되었습니다.' : '새 여행 기록이 추가되었습니다!');
});

// Detail Modal Actions
$('detailEditBtn').addEventListener('click', () => {
  const trip = state.trips.find((t) => t.id === state.detailTripId);
  const e = (trip?.entries || []).find((x) => x.id === state.detailEntryId);
  if (!trip || !e) return;
  state.selectedTripId = trip.id;
  saveSettings({ selectedTripId: trip.id });
  closeModal('detailModal');
  openEntryModal(e);
});
$('detailDeleteBtn').addEventListener('click', () => {
  const trip = state.trips.find((t) => t.id === state.detailTripId);
  if (!trip) return;
  openConfirmModal('기록 삭제', '이 여행 기록을 삭제하시겠습니까?', async () => {
    const targetEntryId = state.detailEntryId;
    await updateTripAtomic(trip.id, (latest) => ({
      ...latest,
      entries: (latest.entries || []).filter((x) => x.id !== targetEntryId),
    }));
    closeModal('detailModal');
    showToast('기록이 삭제되었습니다.', 'info');
  });
});
$('detailGoCityBtn').addEventListener('click', () => {
  state.selectedTripId = state.detailTripId;
  state.viewMode = 'city';
  saveSettings({ selectedTripId: state.selectedTripId });
  const trip = getSelectedTrip();
  if (trip) syncCityCalendarToTrip(trip);
  closeModal('detailModal');
  renderAll();
});

// TOP 3 Refresh Buttons
$('refreshTopSpotsBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (trip) researchTopSpotsForTrip(trip.id);
});
$('refreshTop50sBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (trip) researchTop50sFoodForTrip(trip.id);
});

// Expense Tab & Modal
$('expBudgetDisplayBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  $('expBudgetInlineInput').value = trip.budget || '';
  $('expBudgetDisplayWrap').classList.add('hidden');
  $('expBudgetEditWrap').classList.remove('hidden');
  $('expBudgetInlineInput').focus();
});
const saveInlineBudget = async () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  const val = Math.max(0, Number($('expBudgetInlineInput').value || 0));
  $('expBudgetEditWrap').classList.add('hidden');
  $('expBudgetDisplayWrap').classList.remove('hidden');
  await updateTripAtomic(trip.id, (latest) => ({ ...latest, budget: val }));
  showToast('목표 예산이 업데이트되었습니다.');
};
$('expBudgetSaveBtn').addEventListener('click', saveInlineBudget);
$('expBudgetInlineInput').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    saveInlineBudget();
  } else if (ev.key === 'Escape') {
    $('expBudgetEditWrap').classList.add('hidden');
    $('expBudgetDisplayWrap').classList.remove('hidden');
  }
});

$('openAddExpenseBtn').addEventListener('click', () => openExpenseModal(null));
$('expFilterDateSelect').addEventListener('change', (ev) => { state.expFilterDate = ev.target.value; renderAll(); });
$('expFilterCatSelect').addEventListener('change', (ev) => { state.expFilterCat = ev.target.value; renderAll(); });

$('expenseForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const trip = getSelectedTrip();
  if (!trip) return;
  const editId = $('expenseEditId').value;
  const item = {
    id: editId || generateId('exp'),
    date: $('expDateInput').value,
    category: $('expCatSelect').value,
    title: $('expTitleInput').value.trim(),
    amount: Math.max(0, Number($('expAmountInput').value || 0)),
    method: $('expMethodSelect').value,
    memo: $('expMemoInput').value.trim(),
  };
  await updateTripAtomic(trip.id, (latest) => {
    const expenses = [...(latest.expenses || [])];
    const idx = expenses.findIndex((x) => x.id === editId);
    if (idx >= 0) expenses[idx] = item;
    else expenses.push(item);
    return { ...latest, expenses };
  });
  closeModal('expenseModal');
  showToast(editId ? '경비 내역이 수정되었습니다.' : '경비 내역이 추가되었습니다!');
});

$('expDeleteBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  const editId = $('expenseEditId').value;
  if (!trip || !editId) return;
  openConfirmModal('경비 삭제', '이 경비 내역을 삭제하시겠습니까?', async () => {
    await updateTripAtomic(trip.id, (latest) => ({
      ...latest,
      expenses: (latest.expenses || []).filter((x) => x.id !== editId),
    }));
    closeModal('expenseModal');
    showToast('경비 내역이 삭제되었습니다.', 'info');
  });
});

// Summary Tab (manual save + silent debounced autosave so edits are never lost)
let summaryAutosaveTimer = null;
const collectSummaryFromDom = () => ({
  bestSpot: $('summaryBestSpotInput').value.trim(),
  totalCost: $('summaryTotalCostInput').value.trim(),
  oneLiner: $('summaryOneLinerInput').value.trim(),
  revisit: $('summaryRevisitSelect').value,
  notes: $('summaryNotesTextarea').value.trim(),
});

const scheduleSummaryAutosave = () => {
  clearTimeout(summaryAutosaveTimer);
  summaryAutosaveTimer = setTimeout(async () => {
    const trip = getSelectedTrip();
    if (!trip || state.activeTab !== 'summary') return;
    const nextSummary = collectSummaryFromDom();
    const normalized = normalizeTrip({ ...trip, summary: nextSummary });
    const idx = state.trips.findIndex((t) => t.id === normalized.id);
    if (idx >= 0) state.trips[idx] = normalized;
    await saveLocalTrip(normalized);
    if (state.isCloudMode && state.cloudSync) {
      state.cloudSync.saveTrip(normalized).catch(() => {});
    }
  }, 900);
};
['summaryBestSpotInput', 'summaryTotalCostInput', 'summaryOneLinerInput', 'summaryRevisitSelect', 'summaryNotesTextarea'].forEach((id) => {
  $(id).addEventListener('input', scheduleSummaryAutosave);
  $(id).addEventListener('change', scheduleSummaryAutosave);
});

$('applyExpenseToSummaryBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  $('summaryTotalCostInput').value = formatKRW(getTripExpenseTotal(trip));
  scheduleSummaryAutosave();
  showToast('경비 탭 합계가 총 지출 경비란에 반영되었습니다.');
});
$('saveSummaryBtn').addEventListener('click', async () => {
  clearTimeout(summaryAutosaveTimer);
  const trip = getSelectedTrip();
  if (!trip) return;
  await updateTripAtomic(trip.id, (latest) => ({
    ...latest,
    summary: collectSummaryFromDom(),
  }));
  showToast('여행 총평이 저장되었습니다!');
});

// Live Web Search Modal
$('headerLiveSearchBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  openLiveSearchModal(trip ? `${trip.city} ` : '', false, trip ? `${trip.city} 실시간 검색 정보` : '');
});
$('liveSearchForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const q = $('liveSearchQueryInput').value.trim();
  if (q) runLiveWebSearch(q);
});
$('liveSearchQuickChips').querySelectorAll('[data-live-chip]').forEach((chip) => {
  chip.addEventListener('click', () => {
    const trip = getSelectedTrip();
    const suffix = chip.getAttribute('data-live-chip');
    const q = trip ? `${trip.city} ${suffix}` : suffix;
    $('liveSearchQueryInput').value = q;
    runLiveWebSearch(q, trip ? `${trip.city} ${chip.textContent.replace(/^[^\s]+\s*/, '')}` : suffix);
  });
});
$('liveSaveToJournalBtn').addEventListener('click', async () => {
  const trip = getSelectedTrip();
  const res = state.lastLiveSearchResult;
  if (!trip || !res) return;
  const cat = $('liveSaveCategorySelect').value;
  const title = $('liveSaveTitleInput').value.trim() || res.query.slice(0, 32);
  const sourceNote = (res.sources || []).length
    ? `\n\n[참고 출처]\n${res.sources.slice(0, 4).map((s) => `- ${s.title}: ${s.uri}`).join('\n')}`
    : '';

  if (cat === 'summary') {
    await updateTripAtomic(trip.id, (latest) => {
      const prevNotes = latest.summary?.notes ? `${latest.summary.notes}\n\n` : '';
      return {
        ...latest,
        summary: {
          ...(latest.summary || {}),
          notes: `${prevNotes}[🌐 실시간 검색: ${title}]\n${res.answerText}${sourceNote}`,
        },
      };
    });
    closeModal('liveSearchModal');
    showToast('실시간 검색 결과가 [총평·메모]에 추가되었습니다!');
    return;
  }

  const d = trip.startDate || getTodayStr();
  const newEntry = {
    id: generateId(`live_${cat}`),
    category: cat,
    date: d,
    day: buildDayLabel(trip, d) || '실시간 검색',
    time: '10:00',
    title,
    location: trip.city,
    duration: '',
    cost: '',
    highlight: '🌐 실시간 웹 검색으로 확인된 정보',
    rating: 5,
    memo: `${res.answerText}${sourceNote}`,
    source: 'user',
    createdAt: Date.now(),
  };
  await updateTripAtomic(trip.id, (latest) => ({ ...latest, entries: [...(latest.entries || []), newEntry] }));
  closeModal('liveSearchModal');
  showToast(`"${title}"이(가) [${CATEGORY_META[cat]?.label || '일지'}]에 저장되었습니다!`);
});

// Domestic Driving Panel
$('headerDrivingBtn').addEventListener('click', () => {
  state.drivingPanelOpen = !state.drivingPanelOpen;
  renderAll();
  if (state.drivingPanelOpen) $('drivingPanelSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('closeDrivingPanelBtn').addEventListener('click', () => {
  state.drivingPanelOpen = false;
  if (state.activeTab === 'road') {
    state.activeTab = 'all';
    saveSettings({ activeTab: 'all' });
  }
  renderAll();
});
$('driveSavedDestSelect').addEventListener('change', (ev) => {
  if (ev.target.value) $('driveDestInput').value = ev.target.value;
});
$('drivePrefChips').querySelectorAll('[data-drive-pref]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.drivePref = btn.getAttribute('data-drive-pref');
    $('drivePrefChips').querySelectorAll('[data-drive-pref]').forEach((b) => {
      const active = b.getAttribute('data-drive-pref') === state.drivePref;
      b.className = active
        ? 'drive-pref-btn px-3 py-1.5 rounded-full text-xs font-bold border transition bg-emerald-600 text-white border-emerald-600'
        : 'drive-pref-btn px-3 py-1.5 rounded-full text-xs font-bold border transition bg-ivory text-navy/75 border-sand hover:border-emerald-300';
    });
  });
});

$('detectGpsBtn').addEventListener('click', () => {
  if (!navigator.geolocation) {
    showToast('이 브라우저는 위치 정보를 지원하지 않습니다.', 'error');
    return;
  }
  $('detectGpsBtn').textContent = '감지 중...';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude.toFixed(5);
      const lng = pos.coords.longitude.toFixed(5);
      $('driveOriginInput').value = `현재 위치 (${lat}, ${lng})`;
      $('detectGpsBtn').textContent = '📍 현재 위치';
      showToast('현재 GPS 위치가 출발지로 설정되었습니다!');
    },
    () => {
      $('detectGpsBtn').textContent = '📍 현재 위치';
      showToast('위치 권한이 거부되었거나 응답이 없습니다. 출발지를 직접 입력해 주세요.', 'error');
    },
    { timeout: 8000 }
  );
});

$('openKakaoRouteBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  const origin = $('driveOriginInput').value.trim();
  const dest = $('driveDestInput').value.trim() || trip?.city || '';
  if (origin && dest && !origin.startsWith('현재 위치')) {
    window.open(
      `https://map.kakao.com/?sName=${encodeURIComponent(origin)}&eName=${encodeURIComponent(dest)}`,
      '_blank',
      'noopener,noreferrer'
    );
  } else {
    window.open(`https://map.kakao.com/link/search/${encodeURIComponent(dest)}`, '_blank', 'noopener,noreferrer');
  }
});
$('openNaverRouteBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  const dest = $('driveDestInput').value.trim() || trip?.city || '';
  window.open(`https://map.naver.com/p/search/${encodeURIComponent(dest)}`, '_blank', 'noopener,noreferrer');
});

function renderAiDriveResult(data, origin, dest, sources) {
  state.lastAiDriveResult = { ...data, origin, dest, sources };
  $('aiDriveResultTitle').textContent = data.routeName || `${origin} → ${dest} 추천 경로`;
  $('aiDriveResultContent').innerHTML = [
    { label: '🛣️ 주요 도로 · 노선', val: data.mainRoads },
    { label: '⏱️ 예상 소요 · 거리', val: data.durationDistance },
    { label: '🚦 정체 · 우회 팁', val: data.congestionTip },
    { label: '🅿️ 휴게소 · 주차 정보', val: data.restStopsParking },
    { label: '⚠️ 운전 주의사항', val: data.cautions },
  ].filter((x) => x.val).map((x) => `
    <div class="rounded-xl bg-white border border-sand p-3">
      <p class="text-[11px] font-bold text-emerald-700 mb-1">${x.label}</p>
      <p class="text-xs text-navy/85 leading-relaxed">${escapeHtml(x.val)}</p>
    </div>
  `).join('');

  if (sources && sources.length) {
    $('aiDriveSourcesBox').innerHTML = `<p class="text-[11px] font-bold text-emerald-800">🌐 실시간 웹 검색 참고 출처</p><div class="flex flex-wrap gap-1.5">${renderSourceChipsHtml(sources)}</div>`;
    $('aiDriveSourcesBox').classList.remove('hidden');
  } else {
    $('aiDriveSourcesBox').classList.add('hidden');
  }
  $('aiDriveResultBox').classList.remove('hidden');
}

$('runAiDriveBtn').addEventListener('click', async () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  const origin = $('driveOriginInput').value.trim() || `${trip.city} 시내`;
  const dest = $('driveDestInput').value.trim() || `${trip.city} 주요 명소`;
  $('aiDriveLoadingBox').classList.remove('hidden');
  $('aiDriveResultBox').classList.add('hidden');
  $('runAiDriveBtn').disabled = true;

  try {
    const prompt = `대한민국 자가운전 여행 경로를 Google 실시간 웹 검색을 참고하여 추천해 주세요. 순수 JSON으로만 응답하세요.
출발지: ${origin}
도착지: ${dest} (${trip.city})
운전 선호: ${state.drivePref}

JSON 형식:
{
  "routeName": "추천 코스 제목",
  "mainRoads": "실제 고속도로·국도·해안도로명 및 경유 노선",
  "durationDistance": "예상 소요시간 및 거리",
  "congestionTip": "시간대별 정체 구간 및 우회도로 팁",
  "restStopsParking": "추천 휴게소, 전망대, 목적지 주차장 정보",
  "cautions": "통행료, 단속, 급커브 등 운전 주의사항"
}`;
    const { data, sources } = await callAi(
      prompt,
      '당신은 대한민국 도로 사정에 정통한 베테랑 드라이브 가이드입니다. 실시간 교통·공사·도로 정보를 반영해 순수 JSON만 출력하세요.',
      true,
      true
    );
    renderAiDriveResult(data, origin, dest, sources);
  } catch (err) {
    const fallback = buildLocalFallbackDrivingRoute(trip.city, origin, dest, state.drivePref);
    renderAiDriveResult(fallback, origin, dest, []);
    showToast(
      err?.code === 'NO_API_KEY'
        ? '기본 도로 추천 초안을 표시했습니다. 실시간 AI 분석은 ⚙️ 설정에서 API 키를 입력해 주세요.'
        : '실시간 연결이 지연되어 기본 도로 가이드를 표시했습니다.',
      'info'
    );
  } finally {
    $('aiDriveLoadingBox').classList.add('hidden');
    $('runAiDriveBtn').disabled = false;
  }
});

$('saveAiDriveToRoadBtn').addEventListener('click', async () => {
  const trip = getSelectedTrip();
  const r = state.lastAiDriveResult;
  if (!trip || !r) return;
  const d = trip.startDate || getTodayStr();
  const newEntry = {
    id: generateId('road'),
    category: 'road',
    date: d,
    day: buildDayLabel(trip, d) || '1일차',
    time: '09:30',
    title: r.routeName || `${r.origin} → ${r.dest}`,
    startPoint: r.origin,
    endPoint: r.dest,
    location: r.mainRoads || trip.city,
    duration: r.durationDistance || '',
    cost: '',
    highlight: r.congestionTip || `선호 옵션: ${state.drivePref}`,
    rating: 5,
    memo: [r.restStopsParking ? `[휴게소·주차] ${r.restStopsParking}` : '', r.cautions ? `[주의사항] ${r.cautions}` : ''].filter(Boolean).join('\n'),
    source: 'ai',
    createdAt: Date.now(),
  };
  await updateTripAtomic(trip.id, (latest) => ({ ...latest, entries: [...(latest.entries || []), newEntry] }));
  showToast('추천 도로가 [도로·이동] 일지에 저장되었습니다!');
});

// AI Create Full City Journal
$('aiCityForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const city = $('aiCityNameInput').value.trim();
  const startDate = $('aiStartDateInput').value;
  let endDate = $('aiEndDateInput').value;
  if (startDate && endDate && endDate < startDate) endDate = startDate;
  const theme = $('aiThemeInput').value.trim() || '핵심 명소 & 현지 맛집 여행';
  const extra = $('aiExtraPromptInput').value.trim();

  $('aiCityLoadingBox').classList.remove('hidden');
  $('aiCityErrorBox').classList.add('hidden');
  $('aiCitySubmitBtn').disabled = true;

  let data = null;
  let usedLocalDraft = false;

  try {
    const prompt = `"${city}" 여행 일지 기본 초안을 Google 실시간 웹 검색을 참고해 순수 JSON으로 생성해 주세요.
여행 기간: ${startDate} ~ ${endDate}
테마: ${theme}
추가 요청: ${extra || '없음'}

JSON 형식:
{
  "isDomestic": true 또는 false (대한민국 도시이면 true),
  "stay": "추천 숙소 지역",
  "budget": 추천 예산 숫자(원 단위, 예: 750000),
  "topMustVisit": [
    { "name": "명소명", "theme": "테마", "reason": "추천 이유", "timeTip": "추천 시간·소요", "locationTip": "위치·주차" }
  ],
  "top50sFood": [
    { "name": "식당명", "menuPrice": "대표메뉴·가격", "reason": "50대 선호 이유", "locationTip": "위치·주차" }
  ],
  "entries": [
    {
      "category": "schedule" | "spot" | "food" | "road",
      "date": "${startDate}~${endDate} 사이의 YYYY-MM-DD",
      "day": "1일차 등",
      "time": "HH:MM",
      "title": "장소/일정명",
      "startPoint": "(road인 경우 출발지)",
      "endPoint": "(road인 경우 도착지)",
      "location": "위치 또는 도로명",
      "duration": "소요시간",
      "cost": "예상 비용",
      "highlight": "핵심 방문 팁",
      "rating": 5,
      "memo": "상세 설명"
    }
  ],
  "summary": {
    "bestSpot": "기대되는 대표 장소",
    "totalCost": "예상 총 경비",
    "oneLiner": "여행 요약 한 줄",
    "revisit": "꼭 다시 방문",
    "notes": "여행 준비 팁 및 참고 메모"
  }
}
entries는 schedule, spot, food, road를 고루 포함해 6~8개, topMustVisit는 3개, top50sFood는 3개로 작성하세요.`;

    const result = await callAi(
      prompt,
      '당신은 한국인 여행객을 위한 전문 여행 플래너입니다. 실제 존재하는 명소, 맛집, 도로명을 사용해 정확한 순수 JSON 객체만 출력하세요.',
      true,
      true
    );
    data = result.data;
  } catch (err) {
    data = buildLocalFallbackCityJournal(city, startDate, endDate, theme, extra);
    usedLocalDraft = true;
  } finally {
    $('aiCityLoadingBox').classList.add('hidden');
    $('aiCitySubmitBtn').disabled = false;
  }

  const newTrip = normalizeTrip({
    id: generateId('trip'),
    city,
    isDomestic: Boolean(data.isDomestic),
    startDate,
    endDate,
    theme,
    companion: '',
    stay: data.stay || '',
    budget: Number(data.budget || 700000),
    createdAt: Date.now(),
    googlePhotosAlbumUrl: '',
    media: [],
    topMustVisit: Array.isArray(data.topMustVisit) ? data.topMustVisit.slice(0, 3) : [],
    top50sFood: Array.isArray(data.top50sFood) ? data.top50sFood.slice(0, 3) : [],
    entries: (Array.isArray(data.entries) ? data.entries : []).map((e) => ({
      ...e,
      id: generateId(e.category || 'entry'),
      source: 'ai',
      createdAt: Date.now(),
    })),
    expenses: [],
    summary: data.summary || {},
  });

  await persistTrip(newTrip);
  state.selectedTripId = newTrip.id;
  state.viewMode = 'city';
  state.activeTab = 'all';
  saveSettings({ selectedTripId: newTrip.id, activeTab: 'all' });
  syncCityCalendarToTrip(newTrip);
  closeModal('aiCityModal');
  $('aiCityForm').reset();
  renderAll();
  showToast(
    usedLocalDraft
      ? `"${city}" 기본 일지 초안이 생성되었습니다! (⚙️ 설정에 API 키를 입력하면 실시간 AI 조사로 생성됩니다.)`
      : `"${city}" 여행 일지가 AI 실시간 조사로 생성되었습니다!`,
    usedLocalDraft ? 'info' : 'success'
  );
});

// AI Recommend More Items
$('headerAiMoreBtn').addEventListener('click', () => openModal('aiMoreModal'));
$('aiMoreForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const trip = getSelectedTrip();
  if (!trip) return;
  const cat = $('aiMoreCategorySelect').value;
  const note = $('aiMoreNoteInput').value.trim();
  const existingTitles = (trip.entries || []).map((e) => e.title);

  $('aiMoreLoadingBox').classList.remove('hidden');
  $('aiMoreSubmitBtn').disabled = true;

  let rawEntries = [];
  let usedLocalDraft = false;

  try {
    const d = trip.startDate || getTodayStr();
    const prompt = `"${trip.city}" 여행 일지에 추가할 ${CATEGORY_META[cat].label} 항목 2개를 추천해 주세요.
기존 항목(${existingTitles.join(', ') || '없음'})과 겹치지 않게 작성하세요.
추가 조건: ${note || '없음'}
여행 기간: ${d} ~ ${trip.endDate || d}

순수 JSON 형식:
{
  "entries": [
    {
      "category": "${cat}",
      "date": "${d}",
      "day": "1일차",
      "time": "14:00",
      "title": "장소/일정명",
      "startPoint": "(road일 때만)",
      "endPoint": "(road일 때만)",
      "location": "위치/도로명",
      "duration": "소요시간",
      "cost": "예상 비용",
      "highlight": "핵심 팁",
      "rating": 5,
      "memo": "상세 설명"
    }
  ]
}`;
    const { data } = await callAi(prompt, '실존하는 여행 장소와 정보를 바탕으로 순수 JSON 객체만 출력하세요.', true, true);
    rawEntries = Array.isArray(data?.entries) ? data.entries : [];
  } catch (_) {
    rawEntries = buildLocalFallbackMoreItems(trip.city, cat, trip.startDate, existingTitles, note);
    usedLocalDraft = true;
  } finally {
    $('aiMoreLoadingBox').classList.add('hidden');
    $('aiMoreSubmitBtn').disabled = false;
  }

  const added = rawEntries.map((e) => ({
    ...e,
    id: generateId(cat),
    category: cat,
    source: 'ai',
    createdAt: Date.now(),
  }));

  if (added.length) {
    await updateTripAtomic(trip.id, (latest) => ({ ...latest, entries: [...(latest.entries || []), ...added] }));
    closeModal('aiMoreModal');
    $('aiMoreNoteInput').value = '';
    showToast(
      usedLocalDraft
        ? `${added.length}개의 추천 초안이 추가되었습니다! (실시간 추천은 ⚙️ 설정에 API 키 입력)`
        : `${added.length}개의 AI 추천 항목이 일지에 추가되었습니다!`,
      usedLocalDraft ? 'info' : 'success'
    );
  } else {
    showToast('이미 모든 기본 초안 항목이 추가되어 있습니다.', 'info');
  }
});

// Settings Modal
$('openSettingsModalBtn').addEventListener('click', () => {
  closeMobileSidebar();
  refreshSettingsModalStatus();
  openModal('settingsModal');
});
$('settingsTestApiBtn').addEventListener('click', async () => {
  const badge = $('settingsApiConnBadge');
  const candidateKey = $('settingsApiKeyInput').value.trim() || state.customApiKey;
  const candidateModel = $('settingsModelSelect').value || state.geminiModel;
  badge.textContent = '점검 중...';
  badge.className = 'text-[11px] font-bold text-amber-700';
  try {
    const res = await callGeminiWithGrounding({
      apiKey: candidateKey,
      model: candidateModel,
      userPrompt: '간단히 "연결 성공"이라고만 답하세요.',
      systemPrompt: '짧게 답하세요.',
      expectJson: false,
      useGrounding: false,
      fastTest: true,
    });
    badge.textContent = `✅ 정상 연결됨 (${res.model})`;
    badge.className = 'text-[11px] font-bold text-emerald-700';
    showToast('Gemini API 연결이 정상적으로 확인되었습니다!');
  } catch (err) {
    const msg = err?.code === 'NO_API_KEY' ? 'API 키를 먼저 입력해 주세요' : err.message;
    badge.textContent = `⚠️ ${msg}`;
    badge.className = 'text-[11px] font-bold text-rose-600';
    showToast('API 연결 점검 실패: 키를 확인해 주세요.', 'info');
  }
});
$('settingsTestGpsBtn').addEventListener('click', () => {
  if (!navigator.geolocation) {
    showToast('이 브라우저는 위치 정보를 지원하지 않습니다.', 'error');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    () => { refreshSettingsModalStatus(); showToast('위치 정보(GPS) 권한이 정상 허용되었습니다!'); },
    () => { refreshSettingsModalStatus(); showToast('위치 권한이 차단되었습니다. 브라우저/아이패드 설정을 확인해 주세요.', 'error'); },
    { timeout: 8000 }
  );
});
$('settingsSaveApiKeyBtn').addEventListener('click', () => {
  state.customApiKey = $('settingsApiKeyInput').value.trim();
  state.geminiModel = $('settingsModelSelect').value || 'gemini-3.5-flash-lite';
  saveSettings({ customApiKey: state.customApiKey, geminiModel: state.geminiModel });
  refreshSettingsModalStatus();
  showToast(state.customApiKey ? 'API 키와 모델 설정이 기기에 영구 저장되었습니다!' : 'API 키가 해제되었습니다.');
});
$('settingsResetApiKeyBtn').addEventListener('click', () => {
  state.customApiKey = '';
  state.geminiModel = 'gemini-3.5-flash-lite';
  saveSettings({ customApiKey: '', geminiModel: 'gemini-3.5-flash-lite' });
  refreshSettingsModalStatus();
  showToast('API 키 설정이 초기화되었습니다.', 'info');
});
$('settingsSaveFirebaseBtn')?.addEventListener('click', async () => {
  const raw = $('settingsFirebaseInput').value.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed.apiKey || !parsed.projectId) throw new Error('apiKey와 projectId가 필요합니다.');
    } catch (err) {
      showToast(`Firebase JSON 형식 오류: ${err.message}`, 'error');
      return;
    }
  }
  saveSettings({ firebaseConfigJson: raw });
  showToast(raw ? 'Firebase 설정이 저장되었습니다. 새로고침 시 클라우드 동기화가 연결됩니다.' : 'Firebase 클라우드 연동이 해제되었습니다.', 'info');
});
$('settingsRestoreSeedBtn')?.addEventListener('click', () => {
  openConfirmModal('샘플 여행 복원', '기본 샘플 도시(부산·제주 서귀포)를 다시 추가하시겠습니까? 기존에 작성한 다른 도시는 유지됩니다.', async () => {
    state.trips = await restoreSeedTripsLocal();
    ensureValidSelection();
    renderAll();
    refreshSettingsModalStatus();
    showToast('기본 샘플 도시(부산·제주 서귀포)가 복원되었습니다!');
  });
});

// Media & Google Photos Event Listeners
$('saveGpAlbumBtn').addEventListener('click', async () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  const raw = $('gpAlbumUrlInput').value.trim();
  const url = raw ? normalizeExternalUrl(raw) : '';
  await updateTripAtomic(trip.id, (latest) => ({ ...latest, googlePhotosAlbumUrl: url }));
  showToast(url ? '구글 포토 공유 앨범 링크가 저장되었습니다!' : '앨범 링크가 해제되었습니다.');
});

$('mediaFilterChips').querySelectorAll('[data-media-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.mediaFilter = btn.getAttribute('data-media-filter');
    const trip = getSelectedTrip();
    if (trip) renderMediaTab(trip);
  });
});

const setMediaAddMode = (mode) => {
  state.mediaAddMode = mode;
  const isFile = mode === 'file';
  $('mediaModeFileBtn').className = isFile ? 'py-2 rounded-xl text-xs font-extrabold bg-navy text-white transition' : 'py-2 rounded-xl text-xs font-bold text-navy/70 hover:text-navy transition';
  $('mediaModeLinkBtn').className = !isFile ? 'py-2 rounded-xl text-xs font-extrabold bg-navy text-white transition' : 'py-2 rounded-xl text-xs font-bold text-navy/70 hover:text-navy transition';
  $('mediaFileInputWrap').classList.toggle('hidden', !isFile);
  $('mediaLinkInputWrap').classList.toggle('hidden', isFile);
};
$('mediaModeFileBtn').addEventListener('click', () => setMediaAddMode('file'));
$('mediaModeLinkBtn').addEventListener('click', () => setMediaAddMode('link'));

$('openAddMediaBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  if (!trip) return;
  $('mediaAddForm').reset();
  $('mediaDateInput').value = trip.startDate || getTodayStr();
  setMediaAddMode('file');
  openModal('mediaAddModal');
});

$('mediaAddForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const trip = getSelectedTrip();
  if (!trip) return;
  const date = $('mediaDateInput').value || trip.startDate || getTodayStr();
  const place = $('mediaPlaceInput').value.trim() || trip.city;
  const memo = $('mediaMemoInput').value.trim();

  if (state.mediaAddMode === 'link') {
    const rawUrl = $('mediaLinkUrlInput').value.trim();
    if (!rawUrl) { showToast('구글 포토 또는 유튜브 링크를 입력해 주세요.', 'error'); return; }
    const url = normalizeExternalUrl(rawUrl);
    const item = { id: generateId('media'), type: 'link', date, place, memo, url, createdAt: Date.now() };
    await updateTripAtomic(trip.id, (latest) => ({ ...latest, media: [...(latest.media || []), item] }));
    closeModal('mediaAddModal');
    showToast('공유 링크가 갤러리에 추가되었습니다!');
    return;
  }

  const file = $('mediaFileInput').files?.[0];
  if (!file) { showToast('사진 또는 영상 파일을 선택해 주세요.', 'error'); return; }

  $('mediaSubmitBtn').disabled = true;
  $('mediaSubmitBtn').textContent = '처리 중...';
  try {
    if (file.type.startsWith('image/')) {
      const dataUrl = await compressImageToDataUrl(file);
      const item = { id: generateId('photo'), type: 'photo', date, place, memo, dataUrl, createdAt: Date.now() };
      await updateTripAtomic(trip.id, (latest) => ({ ...latest, media: [...(latest.media || []), item] }));
      closeModal('mediaAddModal');
      showToast('사진이 자동 압축되어 기기에 영구 저장되었습니다!');
    } else if (file.type.startsWith('video/')) {
      const id = generateId('video');
      const objUrl = URL.createObjectURL(file);
      state.localVideoUrls.set(id, objUrl);
      const savedBlob = await saveMediaBlob(id, file);
      const item = { id, type: 'video', date, place, memo: memo || file.name, storedInIdb: savedBlob, createdAt: Date.now() };
      await updateTripAtomic(trip.id, (latest) => ({ ...latest, media: [...(latest.media || []), item] }));
      closeModal('mediaAddModal');
      showToast(savedBlob ? '영상이 기기에 영구 저장되었습니다! 새로고침 후에도 재생됩니다.' : '영상이 현재 세션에 추가되었습니다.');
    } else {
      showToast('지원하지 않는 파일 형식입니다.', 'error');
    }
  } catch (err) {
    showToast(`파일 처리 실패: ${err.message}`, 'error');
  } finally {
    $('mediaSubmitBtn').disabled = false;
    $('mediaSubmitBtn').textContent = '갤러리에 저장';
  }
});

$('lightboxSaveMemoBtn').addEventListener('click', async () => {
  const trip = getSelectedTrip();
  const targetId = state.lightboxMediaId;
  if (!trip || !targetId) return;
  const newMemo = $('lightboxMemoInput').value.trim();
  await updateTripAtomic(trip.id, (latest) => ({
    ...latest,
    media: (latest.media || []).map((m) => (m.id === targetId ? { ...m, memo: newMemo } : m)),
  }));
  showToast('메모가 저장되었습니다!');
});

$('lightboxDeleteBtn').addEventListener('click', () => {
  const trip = getSelectedTrip();
  const targetId = state.lightboxMediaId;
  if (!trip || !targetId) return;
  openConfirmModal('사진·영상 삭제', '이 항목을 갤러리에서 삭제하시겠습니까?', async () => {
    const objUrl = state.localVideoUrls.get(targetId);
    if (objUrl) {
      URL.revokeObjectURL(objUrl);
      state.localVideoUrls.delete(targetId);
    }
    await deleteMediaBlob(targetId);
    await updateTripAtomic(trip.id, (latest) => ({
      ...latest,
      media: (latest.media || []).filter((m) => m.id !== targetId),
    }));
    closeModal('lightboxModal');
    showToast('갤러리에서 삭제되었습니다.', 'info');
  });
});

// Export / Import JSON & Print (iPadOS-safe delayed revoke)
$('exportJsonBtn').addEventListener('click', async () => {
  const filename = `travel_journal_backup_${getTodayStr()}.json`;
  const jsonText = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), trips: state.trips }, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json' });

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  showToast('여행 일지 백업 파일(JSON)이 저장되었습니다!');
});

$('importJsonBtn').addEventListener('click', () => $('importJsonFileInput').click());
$('importJsonFileInput').addEventListener('change', (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(String(reader.result || '{}'));
      const imported = Array.isArray(parsed) ? parsed : parsed.trips;
      if (!Array.isArray(imported) || !imported.length) throw new Error('유효한 여행 일지 데이터가 없습니다.');
      let count = 0;
      for (const raw of imported) {
        if (raw && raw.city) {
          await persistTrip(normalizeTrip({ ...raw, id: raw.id || generateId('trip') }));
          count++;
        }
      }
      ensureValidSelection();
      renderAll();
      showToast(`${count}개 도시의 백업 데이터를 불러왔습니다!`);
    } catch (err) {
      showToast(`불러오기 실패: ${err.message}`, 'error');
    } finally {
      ev.target.value = '';
    }
  };
  reader.readAsText(file);
});

$('printPageBtn').addEventListener('click', () => {
  closeMobileSidebar();
  window.print();
});

// =========================================================================
// 12. BOOTSTRAP
// =========================================================================
initPwaSupport();
initStorage();
