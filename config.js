// ─────────────────────────────────────────────────────────────
//  AI 비서실 웹 설정 — 이 파일의 두 값만 채우면 됩니다.
//  ⚠️ 공용 키(RELAY_SHARED_KEY)·비밀번호 같은 비밀값은 절대 여기 넣지 마세요.
//     이 파일은 GitHub Pages 에 공개로 올라갑니다.
// ─────────────────────────────────────────────────────────────
window.AI_OFFICE_CONFIG = {
  // ① Google OAuth "웹 애플리케이션" 클라이언트 ID
  //    Google Cloud Console → API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID
  //    (승인된 JavaScript 원본에 이 대시보드 주소를 넣어야 합니다)
  GOOGLE_CLIENT_ID: "15655425558-2qi1u38ndk3cgqkcdo34igf0d3ntgscv.apps.googleusercontent.com",

  // ② Render 릴레이 서버 주소 (끝의 / 는 빼고)
  //    예: "https://ai-office-relay.onrender.com"
  RELAY_URL: "https://ai-office-relay-izil.onrender.com",
};
