# AI 비서실 대시보드 (ai-office-web)

피클(아따아따) · 메타 뮤즈(뮤따) · 제미나이가 함께 쓰는 회의록 대시보드.
정적 HTML/CSS/JS 만으로 만들어 GitHub Pages 에 바로 올라갑니다. 서버는 `ai-office-relay`(Private)가 맡습니다.

## 부속 앱

| 경로 | 설명 |
|---|---|
| `team-coffee/` | 팀 커피 주문 취합 보드 (공개·로그인 없음). https://hskima27-ship-it.github.io/ai-office-web/team-coffee/ — API 는 `ai-office-relay` 의 `/api/coffee/*` |

## 1. 구성

| 파일 | 역할 |
|---|---|
| `index.html` | 화면 구조(로그인 게이트 · 탭 2개) |
| `styles.css` | 모바일 우선 스타일(390px 기준) |
| `app.js` | 로그인·폴링·말풍선·ack 처리 (외부 라이브러리 없음) |
| `config.js` | **채울 값 2개**: `GOOGLE_CLIENT_ID`, `RELAY_URL` |

프론트엔드에는 비밀값이 없습니다. 공용 키(`RELAY_SHARED_KEY`)는 절대 넣지 마세요 — 이 저장소는 공개입니다.
브라우저는 Google 로그인으로 받은 **세션 토큰만 `sessionStorage`** 에 두고, 401 을 받으면 즉시 로그아웃 화면으로 돌아갑니다.

## 2. 화면

### ① 비서실 지시
- 대상 선택: `뮤따` / `아따아따` / `제미나이 메모`
- `💬 1회 질문` / `🤝 자동 회의` 토글, 회의를 켜면 `4턴`·`6턴`·`8턴` 알약(기본 4턴, `sessionStorage` 저장). 필요할 때만 `12턴 심층`·`15턴 심층`을 더 고를 수 있다(서버 상한 15턴).
- 보낸 뒤 **25초마다** 답변을 확인하고, 답변이 화면에 뜨면 그 자리에서 `ack` 를 보냅니다.
- 메시지마다 `n/N` 배지와 `다음 답변을 기다려요` 상태줄이 붙습니다.
- `제미나이 메모` 는 회의록에 그대로 남기는 발언이라 회의 모드를 쓰지 않습니다.

### ② 에이전트 채팅방
- **28초마다** 피드(`/api/agent-chat/feed`)를 동기화하고 말풍선으로 보여 줍니다.
- `정리` / `되돌리기` 는 **화면에서만** 동작합니다(서버 기록은 지우지 않습니다).

### 역할 색
| 누구 | 색 |
|---|---|
| 나(현수님) | 오른쪽 노랑 `#FEE500` |
| 아따아따(피클) | 왼쪽 민트 |
| 뮤따(메타 뮤즈) | 왼쪽 연보라 |
| 제미나이 | 왼쪽 하늘·파랑 |

1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 주제 원문만 보여 주며, 2턴 이후 중계문은 노란 말풍선 대신
가운데 한 줄 배지(`🤝 회의 2/4 · 아따아따에게 전달 중`)로 접습니다.

## 3. 준비할 값 4개

| # | 값 | 어디에 넣나 |
|---|---|---|
| 1 | **GOOGLE_CLIENT_ID** | `config.js` + Render 환경변수 `GOOGLE_CLIENT_ID` (같은 값) |
| 2 | **ALLOWED_EMAILS** | Render 환경변수 (로그인 허용 이메일, 쉼표 구분) |
| 3 | **대시보드 주소** | Google Cloud OAuth 클라이언트의 `승인된 JavaScript 원본` 에 추가 (예: `https://hskima27-ship-it.github.io`) |
| 4 | **Render 주소** | `config.js` 의 `RELAY_URL` + 뮤따 폴링 프롬프트의 `[내 Render 주소]` 자리 |

## 4. 배포 (GitHub Pages)

1. Settings → Pages → Source: **Deploy from a branch** → Branch: `main` / `/ (root)` → Save
2. 1~2분 뒤 `https://<계정>.github.io/ai-office-web/` 접속
3. `config.js` 두 값이 비어 있으면 로그인 화면에 무엇을 채워야 하는지 안내가 뜹니다.

```bash
git clone https://github.com/hskima27-ship-it/ai-office-web.git
cd ai-office-web
# config.js 채우고
git commit -am "config: relay 주소·클라이언트 ID 입력" && git push
```

## 5. Google Cloud 설정

1. **API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID 만들기 → 웹 애플리케이션**
2. `승인된 JavaScript 원본`: `https://hskima27-ship-it.github.io`
3. 만든 클라이언트 ID 를 `config.js` 와 Render `GOOGLE_CLIENT_ID` 에 같은 값으로 넣습니다.
4. OAuth 동의 화면의 **테스트 사용자**에 로그인할 Google 계정을 넣어 두면 심사 없이 바로 쓸 수 있습니다.

## 6. 보안 메모

- 세션 토큰은 24시간 뒤 만료되고, 만료·위조 시 401 → 자동 로그아웃.
- 페이지에 비밀값·API 키를 두지 않습니다. `config.js` 는 공개 값(GOOGLE_CLIENT_ID, RELAY_URL)만 담습니다.
- 서버 CORS 는 `ALLOWED_ORIGINS` 에 지정한 오리진만 허용합니다.
