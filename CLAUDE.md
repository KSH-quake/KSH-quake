# KSH QUAKE 작업 규칙

- 코드나 설정을 수정하면 같은 커밋에 `CHANGELOG.md` 맨 위(가장 최근 날짜 아래 또는 새 날짜 제목)에 변경 내용을 추가한다. 분류는 추가/변경/수정/정리를 쓴다. 푸시한 뒤에는 같은 내용으로 GitHub Release(태그 `vX.Y.Z`)도 만든다.
- 브라우저 스크립트는 번들러 없이 전역 스크립트로 로드된다. 새 스크립트를 추가하면 `index.html`의 로드 순서를 확인한다.
- 외부 기관에서 온 문자열을 `innerHTML`에 넣을 때는 반드시 `escapeHtml()`을 거친다.
- `index.html`과 `public/css/style.css`는 CRLF 줄바꿈이다. 편집 후에도 유지한다.
