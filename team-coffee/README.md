# ☕ 팀 커피 주문 (team-coffee)

카톡으로 링크만 공유하면 팀원 각자 폰에서 커피를 담고, **실시간으로 취합된 최종 메뉴본**을 함께 보는 공개 웹앱입니다.

- 앱: https://hskima27-ship-it.github.io/team-coffee/
- API: https://ai-office-relay-izil.onrender.com/api/coffee (AI 비서실 릴레이에 붙은 공개 라우터)

## 쓰는 법

1. 링크를 연다. (로그인 없음)
2. **내 이름**을 한 번 넣는다 → 이 기기(`localStorage: coffee_my_name`)에 저장돼 다음부터 자동 입력.
3. 메뉴를 고르고 옵션(ICE/HOT, 샷, 디카페인, 당도·시럽, 얼음·우유, 요청사항)을 정해 **담기**.
4. **취합본** 탭에서 메뉴별 합산 / 사람별 보기를 보고 **취합본 복사**로 카톡에 붙여넣는다.
5. 다음 차수는 **취합본 비우기**(확인 패널)로 시작한다. 메뉴 목록은 유지된다.

같은 이름으로 다시 담으면 새 주문이 아니라 수정입니다.

## 편의 기능

- **지난번 메뉴 1탭 담기** — `coffee_my_last_order`에 저장된 직전 주문을 그대로 다시 담는다. (불러와서 고치기 가능)
- **자주 시키는 메뉴** — 이 기기에서 담은 횟수(`coffee_menu_counts`) 상위 4개를 칩으로 보여 주고 1탭으로 담는다.
- **메뉴 직접 입력** — 공용 메뉴 목록(`/api/coffee/menus`)에 추가되어 팀 전체에 보인다.
- **실시간** — 5초 폴링 + 담기/수정/삭제/초기화 직후 즉시 반영.
- **카톡 인앱 브라우저 대응** — `navigator.clipboard` → `execCommand('copy')` → `<textarea readonly>` 수동 복사 순서로 폴백.
- **XSS 방지** — 사용자 입력은 전부 `textContent`로만 그린다(`innerHTML` 미사용).

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 구조 (주문하기 / 취합본 두 탭) |
| `styles.css` | 모바일 우선 스타일, 카톡 인앱 브라우저 포함 |
| `app.js` | API 연동, 폴링, localStorage, 취합·복사 로직 |

## API 요약

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| GET | `/api/coffee/state` | `{ok, round_id, orders[], menus[], updated_at}` |
| POST | `/api/coffee/order` | `{name, menu, temp, shot, caffeine, syrup, extra, memo}` — 이름 기준 upsert |
| DELETE | `/api/coffee/order/{name}` | 이름 기준 삭제 (없어도 200) |
| POST | `/api/coffee/menus` | `{name, onlyTemp?}` — 공용 메뉴 추가 |
| POST | `/api/coffee/reset` | 주문 비우고 `round_id` +1 (메뉴 유지) |

상한: 주문 50건 · 메뉴 50개 · 문자열 필드 40자. 요청 빈도는 릴레이의 RateLimiter(기본 분당 120회)를 그대로 탄다.

## 알아 둘 점

- 서버 상태는 Render 무료 플랜의 `/tmp`에 저장되므로 **재시작·재배포 시 현재 차수가 초기화**된다. 카톡에 붙여넣을 취합본은 그 전에 복사해 두는 편이 안전하다.
- 무료 플랜은 15분 이상 놀면 잠들고, 첫 접속에 30초쯤 걸릴 수 있다. 화면 오른쪽 위 상태 표시(`서버 깨우는 중`)가 그 구간을 알려 준다.
- 같은 사무실 Wi-Fi처럼 여러 명이 한 IP로 나가면 분당 120회 제한에 걸릴 수 있다. 화면은 429를 받으면 `잠시 대기 n초`로 물러섰다가 다시 붙는다.
