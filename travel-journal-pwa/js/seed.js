export const CATEGORY_META = {
  schedule: { label: '시간·일정', icon: '🕒', badge: 'bg-sky-50 text-sky-700 border-sky-200' },
  spot: { label: '추천 여행지', icon: '📍', badge: 'bg-tealLight text-tealAccent border-tealAccent/30' },
  food: { label: '맛집·카페', icon: '🍽️', badge: 'bg-amber-50 text-amber-800 border-amber-200' },
  road: { label: '도로·이동', icon: '🛣️', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
};

export const EXPENSE_CATEGORIES = [
  { key: '숙박', icon: '🏨', bar: 'bg-indigo-500' },
  { key: '식비', icon: '🍽️', bar: 'bg-amber-500' },
  { key: '교통·주유', icon: '⛽', bar: 'bg-emerald-500' },
  { key: '관광·입장료', icon: '🎟️', bar: 'bg-tealAccent' },
  { key: '쇼핑·기념품', icon: '🛍️', bar: 'bg-rose-400' },
  { key: '기타', icon: '📦', bar: 'bg-slate-400' },
];

export const CITY_COLORS = [
  'bg-tealLight text-tealAccent',
  'bg-amber-100 text-amber-800',
  'bg-indigo-100 text-indigo-800',
  'bg-emerald-100 text-emerald-800',
  'bg-rose-100 text-rose-700',
  'bg-sky-100 text-sky-800',
];

export function formatDateObj(dateObj) {
  return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
}

export function getTodayStr() {
  return formatDateObj(new Date());
}

export function addDaysStr(dateStr, days) {
  const base = dateStr ? new Date(`${dateStr}T00:00:00`) : new Date();
  if (Number.isNaN(base.getTime())) return getTodayStr();
  return formatDateObj(new Date(base.getTime() + days * 86400000));
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function generateId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function formatKRW(amount) {
  const n = Number(amount || 0);
  return `${n.toLocaleString('ko-KR')}원`;
}

export function normalizeExternalUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function buildMapUrls(city, location, title) {
  const baseQuery = [city, title || location].filter(Boolean).join(' ').trim() || '여행';
  const q = encodeURIComponent(baseQuery);
  const qHours = encodeURIComponent(`${baseQuery} 영업시간 휴무일`);
  const qReviews = encodeURIComponent(`${baseQuery} 최근 후기 리뷰`);
  return {
    naver: `https://map.naver.com/p/search/${q}`,
    google: `https://www.google.com/maps/search/?api=1&query=${q}`,
    kakao: `https://map.kakao.com/link/search/${q}`,
    naverHours: `https://search.naver.com/search.naver?query=${qHours}`,
    googleReviews: `https://www.google.com/search?q=${qReviews}`,
  };
}

export function renderSourceChipsHtml(sources) {
  if (!Array.isArray(sources) || !sources.length) return '';
  return sources.slice(0, 6).map((s) => `
    <a href="${escapeHtml(normalizeExternalUrl(s.uri))}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white hover:bg-indigo-50 border border-indigo-200 text-[11px] font-semibold text-indigo-700 transition max-w-[220px] truncate" title="${escapeHtml(s.title)}">
      <span>🌐</span><span class="truncate">${escapeHtml(s.title)}</span>
    </a>
  `).join('');
}

export function buildDayLabel(trip, dateStr) {
  if (!trip?.startDate || !dateStr) return '';
  const d1 = new Date(`${trip.startDate}T00:00:00`);
  const d2 = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return '';
  const diff = Math.round((d2 - d1) / 86400000);
  return diff >= 0 ? `${diff + 1}일차` : '';
}

export function normalizeTrip(raw) {
  const t = raw && typeof raw === 'object' ? raw : {};
  return {
    id: t.id || generateId('trip'),
    city: String(t.city || '').trim() || '이름 없는 도시',
    isDomestic: t.isDomestic !== undefined ? Boolean(t.isDomestic) : true,
    startDate: t.startDate || '',
    endDate: t.endDate || '',
    theme: t.theme || '',
    companion: t.companion || '',
    stay: t.stay || '',
    budget: Number(t.budget || 0),
    createdAt: Number(t.createdAt || Date.now()),
    googlePhotosAlbumUrl: t.googlePhotosAlbumUrl || '',
    media: Array.isArray(t.media) ? t.media : [],
    topMustVisit: Array.isArray(t.topMustVisit) ? t.topMustVisit : [],
    top50sFood: Array.isArray(t.top50sFood) ? t.top50sFood : [],
    entries: Array.isArray(t.entries) ? t.entries : [],
    expenses: Array.isArray(t.expenses) ? t.expenses : [],
    summary: t.summary && typeof t.summary === 'object' ? t.summary : {},
  };
}

export function createSeedTrips() {
  return [
    {
      id: 'trip_busan_2026',
      city: '부산',
      isDomestic: true,
      startDate: '2026-11-28',
      endDate: '2026-11-30',
      theme: '해안 드라이브 & 미식 힐링',
      companion: '부부 동반',
      stay: '해운대 오션뷰 호텔',
      budget: 850000,
      createdAt: 1764000000000,
      googlePhotosAlbumUrl: '',
      media: [
        {
          id: 'bm_1',
          type: 'link',
          date: '2026-11-28',
          place: '청사포 다릿돌전망대',
          memo: '일몰 시간대 바다와 빨간 등대가 어우러진 구글 포토 공유 앨범 예시입니다.',
          url: 'https://photos.google.com/search/%EB%B6%80%EC%82%B0',
          createdAt: 1764000060000,
        },
      ],
      topMustVisit: [
        {
          name: '해운대 블루라인파크 & 청사포 다릿돌전망대',
          theme: '해안 산책 · 스카이캡슐',
          reason: '미포에서 송정까지 바다 바로 위를 달리는 스카이캡슐과 투명 유리 바닥의 청사포 다릿돌전망대가 부산 바다의 매력을 가장 잘 보여줍니다.',
          timeTip: '오후 3~5시 일몰 타임 추천 (소요 2시간)',
          locationTip: '해운대구 달맞이길62번길 / 미포 공영주차장 이용',
        },
        {
          name: '감천문화마을',
          theme: '파스텔 골목 · 포토스팟',
          reason: '산비탈을 따라 계단식으로 이어진 알록달록한 집들과 어린왕자 전망대에서 내려다보는 부산항 풍경이 독보적입니다.',
          timeTip: '오전 9시 30분~11시 여유롭게 관람 (소요 1시간 30분)',
          locationTip: '사하구 감내2로 203 / 감정초 공영주차장 추천',
        },
        {
          name: '해동용궁사',
          theme: '바다 위 사찰 · 해안 절경',
          reason: '파도가 치는 기암괴석 위에 세워진 국내 대표 해안 사찰로, 아침 햇살과 어우러진 동해 바다 전망이 장관입니다.',
          timeTip: '오전 8~10시 방문 시 정체·주차 스트레스 적음 (소요 1시간)',
          locationTip: '기장군 기장읍 용궁길 86 / 사찰 전용 주차장 완비',
        },
      ],
      top50sFood: [
        {
          name: '해운대 소문난암소갈비집',
          menuPrice: '생갈비 · 양념갈비 (1인 52,000원~), 감자사리',
          reason: '60년 전통의 한옥 분위기에서 즐기는 부드러운 한우 갈비와 달큰한 양념, 마무리 감자사리가 50대 여행객에게 꾸준한 1위 사랑을 받습니다.',
          locationTip: '해운대구 중동2로10번길 32-10 / 발렛·전용 주차 가능',
        },
        {
          name: '금수복국 해운대본점',
          menuPrice: '은복국 · 까치복국 (15,000~24,000원)',
          reason: '24시간 운영되어 아침 해장이나 든든한 한 끼로 제격이며, 깔끔하고 시원한 육수와 넓은 좌석·주차장 덕분에 중장년층 만족도가 높습니다.',
          locationTip: '해운대구 중동1로43번길 23 / 본점 대형 주차장 완비',
        },
        {
          name: '동래할매파전',
          menuPrice: '동래파전 (소 25,000원~), 동동주',
          reason: '4대째 이어온 부산 대표 향토음식으로, 해산물과 쪽파가 듬뿍 들어가 부드럽게 즐길 수 있어 부모님·50대 모임 코스로 인기가 높습니다.',
          locationTip: '동래구 명륜로94번길 43-10 / 인근 공영주차장 이용',
        },
      ],
      entries: [
        {
          id: 'b_1',
          category: 'schedule',
          date: '2026-11-28',
          day: '1일차',
          time: '10:30',
          title: '해동용궁사 아침 산책',
          location: '부산 기장군 기장읍 용궁길 86',
          duration: '1시간 20분',
          cost: '입장 무료 (주차 3,000원)',
          highlight: '오전 10시 이전 도착 시 진입로 정체 없이 쾌적',
          rating: 5,
          memo: '바다 바로 위 사찰 풍경이 인상적. 계단이 조금 있어 편한 운동화 필수.',
          source: 'user',
          createdAt: 1764000010000,
        },
        {
          id: 'b_2',
          category: 'food',
          date: '2026-11-28',
          day: '1일차',
          time: '12:30',
          title: '금수복국 해운대본점 점심',
          location: '부산 해운대구 중동1로43번길 23',
          duration: '1시간',
          cost: '2인 44,000원',
          highlight: '까치복 지리 + 복껍질무침 조합 추천',
          rating: 5,
          memo: '국물이 맑고 시원해 운전 피로가 싹 풀림. 전용 주차장 안내가 친절함.',
          source: 'user',
          createdAt: 1764000020000,
        },
        {
          id: 'b_3',
          category: 'spot',
          date: '2026-11-28',
          day: '1일차',
          time: '15:30',
          title: '해운대 블루라인파크 스카이캡슐',
          location: '부산 해운대구 달맞이길62번길 13',
          duration: '1시간 30분',
          cost: '2인 35,000원',
          highlight: '미포 → 청사포 방향이 바다 쪽 레일이라 뷰가 더 좋음',
          rating: 5,
          memo: '2주 전 사전 예약 완료. 청사포 하차 후 다릿돌전망대까지 걸으며 일몰 감상.',
          source: 'user',
          createdAt: 1764000030000,
        },
        {
          id: 'b_4',
          category: 'road',
          date: '2026-11-29',
          day: '2일차',
          time: '10:00',
          title: '광안대교 → 영도 흰여울 해안 드라이브',
          startPoint: '해운대 숙소',
          endPoint: '영도 흰여울문화마을',
          location: '광안대교 상층부 · 부산항대교 · 절영로',
          duration: '약 45분 (22km)',
          cost: '통행료 2,400원',
          highlight: '광안대교 상층부에서 바라보는 마린시티 전경이 최고',
          rating: 5,
          memo: '주말 오전 10시 이전 통과 추천. 영도 절영해안산책로 공영주차장 이용 편리.',
          source: 'user',
          createdAt: 1764000040000,
        },
        {
          id: 'b_5',
          category: 'food',
          date: '2026-11-29',
          day: '2일차',
          time: '18:00',
          title: '해운대 소문난암소갈비집 저녁',
          location: '부산 해운대구 중동2로10번길 32-10',
          duration: '1시간 30분',
          cost: '2인 132,000원',
          highlight: '감자사리는 꼭 추가 주문!',
          rating: 5,
          memo: '오후 5시 30분 도착해 웨이팅 최소화. 고기가 매우 부드럽고 양념이 과하지 않음.',
          source: 'user',
          createdAt: 1764000050000,
        },
      ],
      expenses: [
        { id: 'be_1', date: '2026-11-28', category: '숙박', title: '해운대 오션뷰 호텔 (2박)', amount: 360000, method: '신용카드', memo: '조식 2인 포함' },
        { id: 'be_2', date: '2026-11-28', category: '식비', title: '금수복국 점심', amount: 44000, method: '신용카드', memo: '까치복국 2인' },
        { id: 'be_3', date: '2026-11-28', category: '관광·입장료', title: '블루라인파크 스카이캡슐', amount: 35000, method: '신용카드', memo: '2인 편도' },
        { id: 'be_4', date: '2026-11-29', category: '교통·주유', title: '주유 및 광안대교·주차비', amount: 68000, method: '신용카드', memo: '하이패스 포함' },
        { id: 'be_5', date: '2026-11-29', category: '식비', title: '소문난암소갈비집 저녁', amount: 132000, method: '신용카드', memo: '갈비 + 감자사리' },
      ],
      summary: {
        bestSpot: '청사포 다릿돌전망대 일몰과 광안대교 드라이브',
        totalCost: '639,000원',
        oneLiner: '바다 풍경, 편안한 드라이브, 실패 없는 현지 맛집이 완벽했던 부산 2박 3일',
        revisit: '꼭 다시 방문',
        notes: '다음 방문 때는 기장 연화리 해산물 포장마차와 이기대 해안산책로도 꼭 걸어보기.',
      },
    },
    {
      id: 'trip_jeju_2026',
      city: '제주 서귀포',
      isDomestic: true,
      startDate: '2026-12-04',
      endDate: '2026-12-06',
      theme: '겨울 동백꽃 & 올레길 힐링',
      companion: '가족 여행',
      stay: '중문 리조트',
      budget: 1100000,
      createdAt: 1764000100000,
      googlePhotosAlbumUrl: '',
      media: [
        {
          id: 'jm_1',
          type: 'link',
          date: '2026-12-04',
          place: '대포 주상절리대',
          memo: '파도가 부서지는 겨울 서귀포 바다 사진 모음 (구글 포토 검색 바로가기)',
          url: 'https://photos.google.com/search/%EC%A0%9C%EC%A3%BC%20%EC%84%9C%EA%B7%80%ED%8F%AC',
          createdAt: 1764000160000,
        },
      ],
      topMustVisit: [
        {
          name: '대포 주상절리대',
          theme: '화산 지형 · 에메랄드 바다',
          reason: '육각형 돌기둥 절벽에 하얀 파도가 부딪히는 장관을 평탄한 데크 산책로에서 편안하게 감상할 수 있습니다.',
          timeTip: '오전 10~12시 햇빛이 바다에 비칠 때 가장 선명 (소요 1시간)',
          locationTip: '서귀포시 이어도로 36-24 / 대형 무료 주차장 완비',
        },
        {
          name: '외돌개 & 올레 7코스',
          theme: '해안 절경 · 힐링 트레킹',
          reason: '바다 위에 우뚝 솟은 외돌개와 황우지 해안, 돔베낭골로 이어지는 서귀포 최고의 해안 산책 구간입니다.',
          timeTip: '오후 2~4시 선선한 시간대 추천 (소요 1시간 30분)',
          locationTip: '서귀포시 서홍동 791 / 외돌개 공영주차장 이용',
        },
        {
          name: '천지연폭포 & 새연교',
          theme: '야간 산책 · 폭포',
          reason: '경사가 완만한 숲길을 10분만 걸으면 웅장한 폭포를 만날 수 있으며, 밤에는 조명이 켜진 새연교 야경과 함께 즐기기 좋습니다.',
          timeTip: '저녁 식사 후 오후 7~8시 야간 개장 산책 추천 (소요 1시간)',
          locationTip: '서귀포시 남성중로 2-15 / 천지연 주차장 넓음',
        },
      ],
      top50sFood: [
        {
          name: '네거리식당',
          menuPrice: '갈치국 · 갈치조림 · 옥돔구이 (18,000원~)',
          reason: '비린내 없이 깔끔한 제주 전통 갈치국과 두툼한 갈치구이로 50대 여행객과 현지 단골이 가장 많이 찾는 서귀포 대표 노포입니다.',
          locationTip: '서귀포시 서문로29번길 20 / 인근 공영주차장 이용',
        },
        {
          name: '덕승식당 모슬포본점',
          menuPrice: '갈치조림 · 우럭조림 · 한치물회 (16,000원~)',
          reason: '신선한 제주 생선 조림과 정갈한 밑반찬이 일품이며, 자극적이지 않은 깊은 양념 맛으로 중장년층 재방문율이 매우 높습니다.',
          locationTip: '서귀포시 대정읍 하모항구로 66 / 식당 앞 주차 가능',
        },
        {
          name: '천짓골식당',
          menuPrice: '돔베고기 (소 35,000원~), 몸국',
          reason: '도마 위에 썰어 나오는 야들야들한 제주 흑돼지 돔베고기와 구수한 몸국이 50대 이상 여행객에게 건강한 한 끼로 큰 호평을 받습니다.',
          locationTip: '서귀포시 중앙로42번길 7 / 아랑조을거리 공영주차장',
        },
      ],
      entries: [
        {
          id: 'j_1',
          category: 'road',
          date: '2026-12-04',
          day: '1일차',
          time: '11:00',
          title: '1135번 평화로 → 중문 해안 드라이브',
          startPoint: '제주국제공항 렌터카하우스',
          endPoint: '중문 대포 주상절리대',
          location: '평화로(1135번 지방도) · 일주서로',
          duration: '약 55분 (42km)',
          cost: '렌터카 주유 별도',
          highlight: '1100도로 결빙 우려 시 평화로 이용이 훨씬 안전하고 쾌적',
          rating: 5,
          memo: '겨울철 한라산 횡단 도로는 기상 확인 필수. 평화로 경유 시 4차선이라 운전 매우 편함.',
          source: 'user',
          createdAt: 1764000110000,
        },
        {
          id: 'j_2',
          category: 'spot',
          date: '2026-12-04',
          day: '1일차',
          time: '14:00',
          title: '대포 주상절리대 관람',
          location: '제주 서귀포시 이어도로 36-24',
          duration: '1시간',
          cost: '성인 2,000원',
          highlight: '바람이 부는 날 파도가 부서지는 모습이 더욱 역동적',
          rating: 5,
          memo: '데크 길이 잘 정비되어 있어 걷기 편함. 바람막이 외투 챙기기.',
          source: 'user',
          createdAt: 1764000120000,
        },
        {
          id: 'j_3',
          category: 'food',
          date: '2026-12-05',
          day: '2일차',
          time: '12:00',
          title: '네거리식당 갈치국 & 갈치구이',
          location: '제주 서귀포시 서문로29번길 20',
          duration: '1시간',
          cost: '2인 58,000원',
          highlight: '단호박과 배추가 들어간 맑은 갈치국이 별미',
          rating: 5,
          memo: '점심 피크 전 11시 40분 방문으로 바로 입장. 어른들 입맛에 딱 맞음.',
          source: 'user',
          createdAt: 1764000130000,
        },
        {
          id: 'j_4',
          category: 'schedule',
          date: '2026-12-05',
          day: '2일차',
          time: '19:30',
          title: '천지연폭포 야간 산책 & 새연교 야경',
          location: '제주 서귀포시 남성중로 2-15',
          duration: '1시간 15분',
          cost: '성인 2,000원',
          highlight: '야간 조명 켜진 폭포가 낮과는 또 다른 매력',
          rating: 5,
          memo: '저녁 식사 후 소화시키며 걷기 완벽한 코스.',
          source: 'user',
          createdAt: 1764000140000,
        },
      ],
      expenses: [
        { id: 'je_1', date: '2026-12-04', category: '숙박', title: '중문 리조트 (2박)', amount: 420000, method: '신용카드', memo: '오션뷰 스위트' },
        { id: 'je_2', date: '2026-12-04', category: '교통·주유', title: '렌터카 및 완전자차 보험', amount: 145000, method: '신용카드', memo: 'SUV 3일' },
        { id: 'je_3', date: '2026-12-05', category: '식비', title: '네거리식당 점심', amount: 58000, method: '신용카드', memo: '갈치국·갈치구이' },
        { id: 'je_4', date: '2026-12-05', category: '관광·입장료', title: '주상절리대·천지연폭포 입장료', amount: 8000, method: '신용카드', memo: '2인 합계' },
      ],
      summary: {
        bestSpot: '외돌개 올레 7코스 해안 산책로',
        totalCost: '631,000원',
        oneLiner: '겨울 바다와 따뜻한 갈치국, 평화로운 드라이브가 어우러진 서귀포 여행',
        revisit: '꼭 다시 방문',
        notes: '다음 겨울에는 위미 동백군락지와 휴애리 동백축제도 함께 일정에 넣기.',
      },
    },
  ];
}
