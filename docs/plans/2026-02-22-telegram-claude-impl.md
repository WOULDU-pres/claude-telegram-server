# Telegram Claude Remote Coding Bot - Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Telegram 봇을 통해 원격으로 Claude Code에 코딩 지시를 내리고 결과를 받는 서버 구현

**Architecture:** Node.js 서버가 Telegram Bot API로 메시지를 수신하고, `claude -p --resume`으로 Claude CLI를 호출하여 세션을 유지하며 결과를 필터링해서 텔레그램으로 전송. Playwright로 프론트엔드 변경사항 스크린샷 캡처 기능 포함.

**Tech Stack:** Node.js, node-telegram-bot-api, playwright, dotenv

**Security:** Claude CLI 호출 시 반드시 `execFile`을 사용 (exec 사용 금지 - shell injection 방지). 사용자 입력은 배열 인자로 전달.

---

### Task 1: Project Initialization

**Files:**
- Create: `package.json`
- Create: `.env`
- Create: `.gitignore`

**Step 1: Initialize npm project**

Run: `npm init -y`

**Step 2: Install dependencies**

Run: `npm install node-telegram-bot-api dotenv`
Run: `npm install playwright`

**Step 3: Create .env file**

```
BOT_TOKEN=your_telegram_bot_token_here
ALLOWED_CHAT_ID=your_chat_id_here
```

**Step 4: Create .gitignore**

```
node_modules/
.env
sessions.json
screenshots/
```

**Step 5: Commit**

```bash
git init
git add package.json package-lock.json .gitignore
git commit -m "chore: init project with dependencies"
```

---

### Task 2: Config Module

**Files:**
- Create: `src/config.js`

**Step 1: Write config.js**

```js
import 'dotenv/config';

export const config = {
  botToken: process.env.BOT_TOKEN,
  allowedChatId: Number(process.env.ALLOWED_CHAT_ID),
  claudePath: process.env.CLAUDE_PATH || 'claude',
  maxMessageLength: 4096,
};

if (!config.botToken) throw new Error('BOT_TOKEN is required in .env');
if (!config.allowedChatId) throw new Error('ALLOWED_CHAT_ID is required in .env');
```

**Step 2: Add "type": "module" to package.json**

package.json에 `"type": "module"` 추가.

**Step 3: Commit**

```bash
git add src/config.js package.json
git commit -m "feat: add config module with env validation"
```

---

### Task 3: Claude CLI Module

**Files:**
- Create: `src/claude.js`

**Step 1: Write claude.js**

핵심 로직:
- 반드시 `execFile`을 사용 (exec 사용 금지)하여 Claude CLI 호출
- 명령어: `execFile('claude', ['-p', '--resume', sessionId, '--output-format', 'text', message])`
- 세션 ID를 `crypto.randomUUID()`로 생성/관리
- 세션 정보를 Map + JSON 파일로 저장
- 프로세스 타임아웃 처리 (5분)

주요 함수:
- `createSession()` → 새 세션 ID 생성, 저장
- `sendMessage(sessionId, message)` → Claude CLI execFile 호출, 결과 반환
- `getSessionInfo(chatId)` → 현재 세션 정보 조회
- `loadSessions()` / `saveSessions()` → JSON 파일 persistence

**Step 2: Commit**

```bash
git add src/claude.js
git commit -m "feat: add Claude CLI session management module"
```

---

### Task 4: Telegram Message Handler

**Files:**
- Create: `src/telegram.js`

**Step 1: Write telegram.js**

핵심 로직:
- `node-telegram-bot-api` polling 모드로 초기화
- Chat ID 화이트리스트 체크
- "작업 중..." 메시지 전송 후 Claude 호출
- 응답에서 코드 블록 필터링 (``` 사이 제거)
- 4096자 단위로 분할 전송
- 완료 후 "작업 중..." 메시지 삭제

주요 함수:
- `filterCodeBlocks(text)` → 코드 블록 제거, 텍스트만 남김
- `splitMessage(text, maxLen)` → 4096자 단위 분할
- `sendTypingAndProcess(chatId, message)` → 상태 메시지 + Claude 호출 + 결과 전송

**Step 2: Commit**

```bash
git add src/telegram.js
git commit -m "feat: add Telegram message handler with code filtering"
```

---

### Task 5: Bot Commands

**Files:**
- Modify: `src/telegram.js`

**Step 1: 명령어 핸들러 추가**

- `/new` → 새 세션 생성, 확인 메시지 전송
- `/status` → 현재 세션 ID, 프로젝트 디렉토리, 메시지 수 표시
- `/full` → 다음 응답은 코드 포함 전체 전송 (플래그 설정)
- `/screenshot <url>` → Playwright로 URL 캡처 후 이미지 전송

**Step 2: Commit**

```bash
git add src/telegram.js
git commit -m "feat: add bot commands (/new, /status, /full, /screenshot)"
```

---

### Task 6: Playwright Screenshot Module

**Files:**
- Create: `src/screenshot.js`

**Step 1: Write screenshot.js**

핵심 로직:
- Playwright chromium 브라우저 사용
- URL을 받아 전체 페이지 스크린샷 캡처
- Buffer로 반환하여 Telegram에 이미지 전송

주요 함수:
- `captureScreenshot(url)` → 스크린샷 캡처, Buffer 반환
- viewport: 1280x720 기본

**Step 2: Install Playwright browsers**

Run: `npx playwright install chromium`

**Step 3: Commit**

```bash
git add src/screenshot.js
git commit -m "feat: add Playwright screenshot capture module"
```

---

### Task 7: Entry Point & Integration

**Files:**
- Create: `src/index.js`

**Step 1: Write index.js**

- config 로드
- 저장된 세션 복원
- Telegram 봇 초기화
- 메시지/명령어 핸들러 등록
- graceful shutdown (SIGINT/SIGTERM)

**Step 2: Add start script to package.json**

```json
"scripts": {
  "start": "node src/index.js"
}
```

**Step 3: 수동 테스트**

Run: `node src/index.js`
Telegram에서 메시지 전송하여 응답 확인.

**Step 4: Commit**

```bash
git add src/index.js package.json
git commit -m "feat: add entry point and wire up all modules"
```

---

### Task 8: End-to-End Test

**Step 1: 봇 시작 후 텔레그램에서 테스트**

1. 일반 메시지 전송 → Claude 응답 수신 확인
2. `/new` → 새 세션 시작 확인
3. `/status` → 세션 정보 표시 확인
4. `/full` + 메시지 → 코드 포함 응답 확인
5. `/screenshot http://localhost:3000` → 스크린샷 수신 확인
6. 긴 응답 → 분할 전송 확인
7. 권한 없는 Chat ID → 무시 확인

**Step 2: Final commit**

```bash
git add -A
git commit -m "feat: complete Telegram Claude remote coding bot v1"
```
