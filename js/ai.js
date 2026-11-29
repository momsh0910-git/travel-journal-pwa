import { addDaysStr, buildDayLabel, getTodayStr } from './seed.js?v=3';

const FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-2.5-flash',
];

async function discoverAvailableFlashModel(apiKey) {
  try {
    const res = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { method: 'GET' },
      10000
    );
    if (!res.ok) return null;
    const json = await res.json();
    const models = (json?.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((name) => name.startsWith('gemini-') && !name.includes('tts') && !name.includes('image') && !name.includes('embedding'));
    const flashModels = models.filter((n) => n.includes('flash')).sort().reverse();
    return flashModels[0] || models.sort().reverse()[0] || null;
  } catch (_) {
    return null;
  }
}

export function extractGroundingSources(candidate) {
  const meta = candidate?.groundingMetadata;
  if (!meta) return [];
  const raw = [];
  if (Array.isArray(meta.groundingChunks)) {
    meta.groundingChunks.forEach((c) => {
      if (c?.web?.uri) raw.push({ uri: c.web.uri, title: c.web.title || c.web.uri });
    });
  }
  if (Array.isArray(meta.groundingAttributions)) {
    meta.groundingAttributions.forEach((a) => {
      if (a?.web?.uri) raw.push({ uri: a.web.uri, title: a.web.title || a.web.uri });
    });
  }
  const seen = new Set();
  return raw.filter((item) => {
    if (!item.uri || seen.has(item.uri)) return false;
    seen.add(item.uri);
    return true;
  });
}

export function safeParseJSON(text) {
  const cleaned = String(text || '')
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('JSON 형식을 해석할 수 없습니다.');
  }
}

async function fetchWithTimeout(url, options, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function callGeminiWithGrounding({
  apiKey,
  model = 'gemini-3.5-flash-lite',
  userPrompt,
  systemPrompt,
  expectJson = true,
  useGrounding = true,
  fastTest = false,
}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    const err = new Error('NO_API_KEY');
    err.code = 'NO_API_KEY';
    throw err;
  }

  if (!navigator.onLine) {
    const err = new Error('현재 오프라인 상태입니다.');
    err.code = 'OFFLINE';
    throw err;
  }

  const normalizedModel = model === 'gemini-2.0-flash' ? 'gemini-3.5-flash-lite' : (model || 'gemini-3.5-flash-lite');
  const candidateModels = fastTest
    ? [normalizedModel]
    : [normalizedModel, ...FALLBACK_MODELS.filter((m) => m !== normalizedModel)];

  const executeFetch = async (targetModel, withGrounding) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(key)}`;
    const generationConfig = {};

    // Never send tools:[{google_search:{}}] together with responseMimeType:'application/json' (prevents HTTP 400)
    if (!withGrounding && expectJson) {
      generationConfig.responseMimeType = 'application/json';
    }
    // Use LOW thinking level on Gemini 3.x models to avoid 20s+ thinking pauses on interactive travel queries
    if (/^gemini-3\./.test(targetModel)) {
      generationConfig.thinkingConfig = { thinkingLevel: 'LOW' };
    }
    if (fastTest) {
      generationConfig.maxOutputTokens = 32;
    }

    const payload = {
      contents: [{ parts: [{ text: userPrompt }] }],
      systemInstruction: { parts: [{ text: systemPrompt }] },
    };
    if (withGrounding) {
      payload.tools = [{ google_search: {} }];
    }
    if (Object.keys(generationConfig).length > 0) {
      payload.generationConfig = generationConfig;
    }

    const delays = fastTest ? [] : [800, 1600];
    const timeoutMs = fastTest ? 12000 : 25000;
    let lastError = null;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        const res = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          timeoutMs
        );

        if (!res.ok) {
          let detail = '';
          try {
            const errJson = await res.json();
            detail = errJson?.error?.message || '';
          } catch (_) {}

          const apiErr = new Error(detail ? `API 오류 (${res.status}): ${detail}` : `API 응답 오류 (${res.status})`);
          apiErr.status = res.status;

          if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
            throw apiErr;
          }
          throw apiErr;
        }

        const json = await res.json();
        const candidate = json?.candidates?.[0];
        const text = candidate?.content?.parts?.map((p) => p.text || '').join('\n').trim();
        if (!text) throw new Error('응답 내용이 비어 있습니다.');
        const sources = extractGroundingSources(candidate);
        const data = expectJson ? safeParseJSON(text) : text;
        return { data, sources, usedFallback: false, model: targetModel };
      } catch (err) {
        lastError = err?.name === 'AbortError' ? new Error('응답 시간 초과 (25초)') : err;
        if (err?.status === 400 || err?.status === 401 || err?.status === 403 || err?.status === 404) {
          throw lastError;
        }
        if (attempt < delays.length) {
          await new Promise((r) => setTimeout(r, delays[attempt]));
        }
      }
    }
    throw lastError || new Error('AI 요청에 실패했습니다.');
  };

  let lastErr = null;
  for (const targetModel of candidateModels) {
    if (useGrounding) {
      try {
        return await executeFetch(targetModel, true);
      } catch (err) {
        lastErr = err;
        // If grounding is unavailable on Free Tier (400/403/429) or fails, retry SAME model without grounding
        if (err?.status !== 404) {
          try {
            return await executeFetch(targetModel, false);
          } catch (err2) {
            lastErr = err2;
            if (err2?.status === 401 || err2?.status === 403) throw err2;
          }
        }
      }
    } else {
      try {
        return await executeFetch(targetModel, false);
      } catch (err) {
        lastErr = err;
        if (err?.status === 401 || err?.status === 403) throw err;
      }
    }
  }

  // Final safety net: dynamically discover available Flash model from user's API key if all presets returned 404
  if (lastErr?.status === 404) {
    const discovered = await discoverAvailableFlashModel(key);
    if (discovered && !candidateModels.includes(discovered)) {
      return await executeFetch(discovered, false);
    }
  }

  throw lastErr || new Error('AI 요청에 실패했습니다.');
}

// =========================================================================
// SMART LOCAL DRAFT GENERATORS (100% functional offline & before API key setup)
// =========================================================================
const DOMESTIC_HINTS = [
  '서울', '부산', '제주', '서귀포', '경주', '강릉', '속초', '여수', '전주', '통영',
  '거제', '남해', '포항', '대구', '대전', '광주', '인천', '춘천', '가평', '양양',
  '안동', '군산', '목포', '순천', '담양', '보령', '태안', '단양', '제천', '평창',
  '동해', '삼척', '울산', '창원', '진주', '김해', '수원', '파주', '강화', '울릉',
];

export function guessIsDomestic(city) {
  const c = String(city || '').trim();
  return DOMESTIC_HINTS.some((kw) => c.includes(kw));
}

export function buildLocalFallbackTopSpots(city) {
  return [
    {
      name: `${city} 대표 전망대 · 산책로`,
      theme: '랜드마크 · 풍경',
      reason: `${city}의 전경과 분위기를 가장 잘 느낄 수 있는 핵심 명소 초안입니다. (⚙️ 설정에서 Gemini API 키를 입력하면 실시간 웹 검색으로 실제 명소를 자동 조사합니다.)`,
      timeTip: '오전 10시 또는 일몰 전 추천 (소요 1시간 30분)',
      locationTip: `${city} 중심부 공영주차장 이용`,
    },
    {
      name: `${city} 역사·문화 거리`,
      theme: '도보 여행 · 문화',
      reason: '지역 고유의 건축물과 골목 감성을 천천히 걸으며 즐기기 좋은 기본 추천 코스입니다.',
      timeTip: '오후 2~4시 추천 (소요 1시간 30분)',
      locationTip: `${city} 문화거리 인근 주차장`,
    },
    {
      name: `${city} 자연 힐링 공원`,
      theme: '자연 · 여유',
      reason: '복잡한 도심을 벗어나 산책과 사진 촬영을 즐기기에 쾌적한 힐링 코스입니다.',
      timeTip: '오전 9~11시 추천 (소요 1시간)',
      locationTip: `${city} 공원 전용 주차장`,
    },
  ];
}

export function buildLocalFallbackTop50sFood(city) {
  return [
    {
      name: `${city} 전통 한정식 본점`,
      menuPrice: '지역 특선 정식 (18,000~28,000원)',
      reason: '자극적이지 않고 정갈한 반찬과 넓은 좌석 덕분에 50대 여행객 만족도가 높은 스타일의 기본 초안입니다.',
      locationTip: `${city} 시내 전용 주차장 완비`,
    },
    {
      name: `${city} 원조 국밥·탕 전문점`,
      menuPrice: '특선 국밥·탕류 (12,000~16,000원)',
      reason: '깊고 진한 국물 맛으로 아침 식사나 이동 중 든든한 한 끼로 인기가 많은 메뉴 구성입니다.',
      locationTip: `${city} 주요 도로변 주차 가능`,
    },
    {
      name: `${city} 로컬 제철 구이·조림 맛집`,
      menuPrice: '제철 구이·조림 (25,000원~)',
      reason: '신선한 지역 식재료를 사용해 가족·부부 단위 재방문율이 높은 대표 식당 초안입니다.',
      locationTip: `${city} 인근 공영주차장 이용`,
    },
  ];
}

export function buildLocalFallbackCityJournal(city, startDate, endDate, theme, extra) {
  const start = startDate || getTodayStr();
  const day2 = endDate && endDate > start ? addDaysStr(start, 1) : start;
  const isDomestic = guessIsDomestic(city);
  const tripRef = { startDate: start };

  return {
    isDomestic,
    stay: `${city} 중심부 · 주요 관광지 인근 숙소`,
    budget: isDomestic ? 750000 : 1800000,
    topMustVisit: buildLocalFallbackTopSpots(city),
    top50sFood: buildLocalFallbackTop50sFood(city),
    entries: [
      {
        category: 'road',
        date: start,
        day: buildDayLabel(tripRef, start) || '1일차',
        time: '09:30',
        title: `${city} 진입 추천 드라이브 · 이동 코스`,
        startPoint: isDomestic ? '출발지' : '공항/역',
        endPoint: `${city} 첫 번째 명소`,
        location: `${city} 주요 간선도로`,
        duration: '약 1시간',
        cost: '주유·통행료 별도',
        highlight: extra ? `요청 반영: ${extra}` : '오전 혼잡 시간대 피해 여유롭게 출발',
        rating: 5,
        memo: '기본 초안입니다. [수정하기]를 눌러 실제 경로와 주차 정보를 자유롭게 업데이트하세요.',
      },
      {
        category: 'spot',
        date: start,
        day: buildDayLabel(tripRef, start) || '1일차',
        time: '11:00',
        title: `${city} 대표 전망대 · 산책로`,
        location: `${city} 중심부`,
        duration: '1시간 30분',
        cost: '입장 무료~10,000원',
        highlight: '네이버 지도·최신 영업시간 버튼으로 방문 전 확인 추천',
        rating: 5,
        memo: `${theme || '핵심 명소'} 테마에 맞춘 첫날 추천 명소 초안입니다.`,
      },
      {
        category: 'food',
        date: start,
        day: buildDayLabel(tripRef, start) || '1일차',
        time: '13:00',
        title: `${city} 전통 한정식 점심`,
        location: `${city} 시내 맛집 거리`,
        duration: '1시간',
        cost: '2인 약 45,000원',
        highlight: '피크 타임 전 11시 40분~12시 방문 시 대기 최소화',
        rating: 5,
        memo: '주차 편의와 편안한 좌석을 기준으로 구성한 점심 초안입니다.',
      },
      {
        category: 'schedule',
        date: start,
        day: buildDayLabel(tripRef, start) || '1일차',
        time: '16:30',
        title: `${city} 일몰 산책 & 카페 휴식`,
        location: `${city} 전망 좋은 카페 거리`,
        duration: '1시간 30분',
        cost: '음료 2잔 약 14,000원',
        highlight: '일몰 30분 전 창가 자리 선점 추천',
        rating: 5,
        memo: '하루 일정을 여유롭게 마무리하며 사진 남기기 좋은 시간대입니다.',
      },
      {
        category: 'spot',
        date: day2,
        day: buildDayLabel(tripRef, day2) || '2일차',
        time: '10:00',
        title: `${city} 역사·문화 거리 투어`,
        location: `${city} 문화거리`,
        duration: '1시간 30분',
        cost: '소액 입장료',
        highlight: '오전 시간대 한적하게 산책·사진 촬영 추천',
        rating: 5,
        memo: '지역 특색이 잘 살아있는 2일차 오전 코스 초안입니다.',
      },
      {
        category: 'food',
        date: day2,
        day: buildDayLabel(tripRef, day2) || '2일차',
        time: '12:30',
        title: `${city} 로컬 제철 구이·국밥 맛집`,
        location: `${city} 인근 공영주차장`,
        duration: '1시간',
        cost: '2인 약 40,000원',
        highlight: '현지 단골이 자주 찾는 대표 향토 메뉴 추천',
        rating: 5,
        memo: '⚙️ 설정에서 Google AI Studio API 키를 등록하면 실제 상호명과 최신 리뷰까지 자동으로 채워집니다.',
      },
    ],
    summary: {
      bestSpot: `${city} 대표 전망대 & 일몰 산책로`,
      totalCost: isDomestic ? '약 750,000원 (예상)' : '약 1,800,000원 (예상)',
      oneLiner: `${theme || '여유와 미식'}을 담아낸 ${city} 여행 일지 초안`,
      revisit: '꼭 다시 방문',
      notes: extra ? `[여행 요청 메모] ${extra}` : '실제 다녀온 후 기억에 남는 장소와 팁을 자유롭게 기록해 보세요.',
    },
  };
}

export function buildLocalFallbackMoreItems(city, cat, startDate, existingTitles, note) {
  const date = startDate || getTodayStr();
  const suffix = note ? ` (${note})` : '';
  const templates = {
    spot: [
      {
        title: `${city} 숨은 전망 포인트${suffix}`,
        location: `${city} 외곽 힐링 코스`,
        duration: '1시간 20분',
        cost: '무료',
        highlight: '관광객이 적어 조용히 풍경을 감상하기 좋은 코스 초안',
        memo: '기본 추천 초안입니다. [AI 실시간 확인]이나 네이버 지도 버튼으로 실제 장소를 확정해 수정하세요.',
      },
      {
        title: `${city} 실내 전시·미술관 산책`,
        location: `${city} 문화예술 지구`,
        duration: '1시간 30분',
        cost: '1인 5,000~10,000원',
        highlight: '날씨에 구애받지 않고 편안하게 관람 가능',
        memo: '비 오는 날이나 더운 시간대 대안 코스로 좋습니다.',
      },
    ],
    food: [
      {
        title: `${city} 현지인 추천 브런치·전망 카페${suffix}`,
        location: `${city} 뷰 카페 거리`,
        duration: '1시간',
        cost: '2인 18,000원',
        highlight: '주차장 넓고 좌석 간격이 쾌적한 휴식 공간',
        memo: '오후 일정 사이 여유롭게 쉬어가기 좋은 카페 초안입니다.',
      },
      {
        title: `${city} 정갈한 저녁 식사 노포`,
        location: `${city} 구도심 맛집 골목`,
        duration: '1시간 20분',
        cost: '2인 55,000원',
        highlight: '예약 가능 여부와 브레이크타임을 미리 확인하세요',
        memo: '⚙️ 설정에서 Gemini API 키를 입력하면 실존 인기 식당으로 자동 추천됩니다.',
      },
    ],
    road: [
      {
        title: `${city} 경치 좋은 우회 드라이브 코스${suffix}`,
        startPoint: `${city} 중심부`,
        endPoint: `${city} 외곽 전망대`,
        location: `${city} 해안·외곽 국도`,
        duration: '약 40분',
        cost: '통행료 무료',
        highlight: '주말 정체 시간대 메인 도로 우회용 추천 코스',
        memo: '중간 전망대 쉼터에서 잠시 정차해 풍경을 감상하기 좋습니다.',
      },
      {
        title: `${city} 귀가길 휴게소·경유지 코스`,
        startPoint: `${city} 숙소`,
        endPoint: '고속도로 진입 IC',
        location: `${city} 외곽 순환도로`,
        duration: '약 35분',
        cost: '통행료 별도',
        highlight: '출발 전 주유 및 특산품 구매 경유 추천',
        memo: '체크아웃 후 여유 있게 이동하기 좋은 루트 초안입니다.',
      },
    ],
    schedule: [
      {
        title: `${city} 아침 산책 & 모닝 커피${suffix}`,
        location: `${city} 숙소 인근 산책로`,
        duration: '1시간',
        cost: '음료 10,000원',
        highlight: '붐비기 전 이른 아침 시간대 활용',
        memo: '상쾌하게 하루를 시작하는 여유 일정 초안입니다.',
      },
      {
        title: `${city} 전통시장·기념품 쇼핑`,
        location: `${city} 대표 시장`,
        duration: '1시간',
        cost: '자유 예산',
        highlight: '공영주차장 이용 후 도보 둘러보기 추천',
        memo: '지역 특산물과 간식을 즐길 수 있는 일정 초안입니다.',
      },
    ],
  };

  const base = templates[cat] || templates.spot;
  return base
    .filter((item) => !existingTitles.includes(item.title))
    .map((item, idx) => ({
      ...item,
      category: cat,
      date,
      day: '추천 일정',
      time: idx === 0 ? '14:00' : '16:30',
      rating: 5,
    }));
}

export function buildLocalFallbackDrivingRoute(city, origin, dest, pref) {
  return {
    routeName: `${origin} → ${dest} (${pref} 추천 초안)`,
    mainRoads: `${origin} 출발 → ${city} 주요 간선도로·국도 경유 → ${dest} 도착 (실시간 내비 연동 권장)`,
    durationDistance: '카카오맵 / 네이버 지도 버튼으로 실시간 소요시간 확인',
    congestionTip: `[${pref}] 옵션 기준: 오전 10시 이전 또는 오후 2~4시 이동 시 정체가 적습니다. 아래 ITS 교통 CCTV와 로드플러스에서 실시간 소통을 확인하세요.`,
    restStopsParking: `${dest} 인근 공영주차장 또는 전용 주차장을 우선 확인하고, 장거리 이동 시 출발 1시간 내 휴게소 경유를 권장합니다.`,
    cautions: '실시간 AI 도로 분석을 원하시면 ⚙️ 설정에서 무료 Google AI Studio API 키를 입력해 주세요. 현재는 기본 드라이브 가이드 초안으로 저장할 수 있습니다.',
  };
}
