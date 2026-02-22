# Bot Improvements v2 Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 5가지 핵심 개선사항을 구현하여 텔레그램 봇의 UX를 크게 향상

**Architecture:**
- Task 1 (스트리밍)이 `claude.js`의 sendMessage 인터페이스를 변경하므로 먼저 완료해야 함
- Task 2, 3, 4, 5는 Task 1 완료 후 병렬 진행 가능
- 모든 파일은 ES module 사용

**Tech Stack:** Node.js, node-telegram-bot-api, playwright, child_process.spawn

---

### Task 1: 실시간 스트리밍 응답 [선행 필수]

**Files:**
- Modify: `src/claude.js`
- Modify: `src/telegram.js`

**배경:**
현재 `execFile`은 전체 완료 후 반환. `spawn`을 사용하면 stdout 청크를 실시간으로 받을 수 있음.
텔레그램에서는 메시지를 편집(editMessageText)하여 점진적으로 표시.

**Step 1: claude.js의 sendMessage를 스트리밍으로 교체**

`src/claude.js`에서 `execFile` 관련 import 제거, `spawn` 추가:

```js
import { spawn } from 'node:child_process';
```

`sendMessage` 함수를 AsyncGenerator로 교체:

```js
export async function* sendMessageStream(sessionId, message) {
  const child = spawn(
    config.claudePath,
    ['-p', '--session-id', sessionId, '--output-format', 'text', '--dangerously-skip-permissions', message],
    {
      cwd: config.workingDir,
      env: { ...process.env, CLAUDECODE: undefined },
    }
  );

  let error = '';

  child.stderr.on('data', (chunk) => {
    error += chunk.toString();
  });

  for await (const chunk of child.stdout) {
    yield chunk.toString();
  }

  await new Promise((resolve, reject) => {
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(error || `Exit code ${code}`));
      else resolve();
    });
  });
}
```

기존 `sendMessage`도 유지 (내부적으로 sendMessageStream 사용):

```js
export async function sendMessage(sessionId, message) {
  try {
    let result = '';
    for await (const chunk of sendMessageStream(sessionId, message)) {
      result += chunk;
    }
    return result;
  } catch (err) {
    console.error('Claude error:', err.message);
    return `Error: ${err.message}`;
  }
}
```

**Step 2: telegram.js 메시지 핸들러를 스트리밍으로 교체**

`src/telegram.js`에 `sendMessageStream` import 추가:

```js
import { createSession, sendMessageStream, getSessionInfo } from './claude.js';
```

메시지 핸들러에서 스트리밍 구현:

```js
const workingMsg = await bot.sendMessage(chatId, '⏳ 작업 중...');
console.log(`[${new Date().toISOString()}] Message: ${msg.text}`);

try {
  let accumulated = '';
  let lastEdit = Date.now();
  const EDIT_INTERVAL = 1500; // 1.5초마다 편집

  const includeFull = fullResponseChats.has(chatId);
  fullResponseChats.delete(chatId);

  for await (const chunk of sendMessageStream(sessionInfo.sessionId, msg.text)) {
    accumulated += chunk;
    const now = Date.now();
    if (now - lastEdit > EDIT_INTERVAL && accumulated.trim()) {
      const preview = (includeFull ? accumulated : filterCodeBlocks(accumulated)).trim();
      if (preview) {
        await bot.editMessageText(`⏳ ${preview.slice(-3800)}`, {
          chat_id: chatId,
          message_id: workingMsg.message_id,
        }).catch(() => {});
        lastEdit = now;
      }
    }
  }

  sessionInfo.messageCount = (sessionInfo.messageCount || 0) + 1;
  const finalText = (includeFull ? accumulated : filterCodeBlocks(accumulated)).trim();

  await bot.deleteMessage(chatId, workingMsg.message_id).catch(() => {});

  if (!finalText) {
    await bot.sendMessage(chatId, '(코드만 있는 응답입니다. /full 로 전체 보기)');
  } else {
    const parts = splitMessage(finalText, config.maxMessageLength).filter(p => p.trim());
    for (const part of parts) {
      await bot.sendMessage(chatId, part);
    }
  }
} catch (err) {
  console.error('Error:', err.message);
  await bot.deleteMessage(chatId, workingMsg.message_id).catch(() => {});
  await bot.sendMessage(chatId, `❌ 오류: ${err.message}`);
}
```

**Step 3: 구문 검증**

Run: `node --check src/claude.js && node --check src/telegram.js && echo OK`
Expected: `OK`

**Step 4: Commit**

```bash
git add src/claude.js src/telegram.js
git commit -m "feat: streaming response with real-time Telegram message updates"
```

---

### Task 2: Playwright 자동 스크린샷 (프론트엔드 변경 감지)

**Files:**
- Modify: `src/telegram.js`
- Modify: `src/config.js`
- Modify: `.env`

**배경:** Claude가 .tsx/.vue/.css/.html 파일을 수정했다는 텍스트를 감지하면 자동으로 로컬 dev 서버 스크린샷 캡처.

**Step 1: config.js에 devServerUrl 추가**

```js
devServerUrl: process.env.DEV_SERVER_URL || null,
```

**Step 2: frontend 변경 감지 함수 추가 (telegram.js)**

```js
function detectsFrontendChanges(text) {
  return /\.(tsx?|jsx?|vue|svelte|css|scss|html)/.test(text);
}
```

**Step 3: 응답 완료 후 자동 캡처 로직 추가**

스트리밍 완료 후 메시지 전송 직전에:

```js
if (config.devServerUrl && detectsFrontendChanges(accumulated)) {
  try {
    await bot.sendMessage(chatId, '📸 프론트엔드 변경 감지. 스크린샷 캡처 중...');
    const buffer = await captureScreenshot(config.devServerUrl);
    if (buffer) {
      await bot.sendPhoto(chatId, buffer, { caption: `${config.devServerUrl} - ${new Date().toLocaleTimeString()}` });
    }
  } catch (err) {
    console.error('Auto screenshot failed:', err.message);
  }
}
```

**Step 4: .env.example 업데이트**

```
DEV_SERVER_URL=http://localhost:3000
```

**Step 5: 구문 검증 & Commit**

```bash
node --check src/telegram.js && node --check src/config.js
git add src/telegram.js src/config.js .env.example
git commit -m "feat: auto screenshot on frontend file changes"
```

---

### Task 3: 다중 세션/프로젝트 관리

**Files:**
- Modify: `src/claude.js`
- Modify: `src/telegram.js`

**배경:** 세션에 이름을 붙이고, 여러 세션 간 전환 가능하게.

**Step 1: claude.js - 세션에 name 필드 추가**

`createSession`에 name 파라미터 추가:

```js
export async function createSession(chatId, name = '기본') {
  const sessionId = crypto.randomUUID();
  const sessionInfo = {
    sessionId,
    chatId,
    name,
    createdAt: new Date().toISOString(),
    messageCount: 0,
  };
  sessions.set(`${chatId}:active`, sessionInfo);
  sessions.set(`${chatId}:${name}`, sessionInfo);
  await saveSessions();
  return sessionInfo;
}
```

`listSessions(chatId)` 함수 추가:

```js
export function listSessions(chatId) {
  const result = [];
  for (const [key, info] of sessions.entries()) {
    if (key.startsWith(`${chatId}:`) && !key.endsWith(':active')) {
      result.push(info);
    }
  }
  return result;
}
```

`switchSession(chatId, name)` 함수 추가:

```js
export async function switchSession(chatId, name) {
  const session = sessions.get(`${chatId}:${name}`);
  if (!session) return null;
  sessions.set(`${chatId}:active`, session);
  await saveSessions();
  return session;
}
```

**Step 2: telegram.js - 새 명령어 추가**

```js
// /project list
bot.onText(/^\/project list$/, async (msg) => {
  const chatId = msg.chat.id;
  if (!isAllowed(chatId)) return;
  const list = listSessions(chatId);
  if (list.length === 0) {
    return bot.sendMessage(chatId, '저장된 세션이 없습니다. /new <이름> 으로 시작하세요.');
  }
  const active = getSessionInfo(chatId);
  const text = list.map(s =>
    `${s.sessionId === active?.sessionId ? '▶' : '  '} ${s.name} (메시지: ${s.messageCount})`
  ).join('\n');
  await bot.sendMessage(chatId, `세션 목록:\n${text}`);
});

// /project switch <name>
bot.onText(/^\/project switch (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAllowed(chatId)) return;
  const name = match[1].trim();
  const session = await switchSession(chatId, name);
  if (!session) return bot.sendMessage(chatId, `"${name}" 세션을 찾을 수 없습니다.`);
  await bot.sendMessage(chatId, `✅ "${name}" 세션으로 전환했습니다.`);
});

// /new <name> (이름 있는 새 세션)
bot.onText(/^\/new(.*)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAllowed(chatId)) return;
  const name = match[1].trim() || '기본';
  const session = await createSession(chatId, name);
  await bot.sendMessage(chatId, `✅ "${name}" 새 세션이 시작되었습니다.`);
});
```

**Step 3: 구문 검증 & Commit**

```bash
node --check src/claude.js && node --check src/telegram.js
git add src/claude.js src/telegram.js
git commit -m "feat: multi-session project management with /project commands"
```

---

### Task 4: 파일 전송 지원

**Files:**
- Modify: `src/telegram.js`
- Create: `src/fileHandler.js`

**배경:** 사용자가 파일을 보내면 Claude에게 전달. Claude 응답에서 파일 경로를 감지하면 해당 파일을 텔레그램으로 전송.

**Step 1: fileHandler.js 생성**

```js
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { config } from './config.js';

// Claude 응답에서 파일 경로 감지
export function detectCreatedFiles(text) {
  const patterns = [
    /Created?[:\s]+`([^`]+)`/gi,
    /Wrote?[:\s]+`([^`]+)`/gi,
    /저장[:\s]+`([^`]+)`/gi,
    /생성[:\s]+`([^`]+)`/gi,
  ];
  const files = new Set();
  for (const pattern of patterns) {
    let m;
    while ((m = pattern.exec(text)) !== null) {
      files.add(m[1]);
    }
  }
  return [...files];
}

// 파일 읽기 (workingDir 기준)
export async function readCreatedFile(filePath) {
  const fullPath = resolve(config.workingDir, filePath);
  try {
    return await readFile(fullPath);
  } catch {
    return null;
  }
}
```

**Step 2: telegram.js - 파일 수신 핸들러 추가**

```js
import { detectCreatedFiles, readCreatedFile } from './fileHandler.js';

bot.on('document', async (msg) => {
  const chatId = msg.chat.id;
  if (!isAllowed(chatId)) return;

  const file = await bot.getFile(msg.document.file_id);
  const url = `https://api.telegram.org/file/bot${config.botToken}/${file.file_path}`;
  const res = await fetch(url);
  const content = await res.text();
  const filename = msg.document.file_name;

  let sessionInfo = getSessionInfo(chatId);
  if (!sessionInfo) sessionInfo = await createSession(chatId);

  const prompt = `다음 파일을 받았습니다 (${filename}):\n\n${content}`;
  const workingMsg = await bot.sendMessage(chatId, `📎 ${filename} 처리 중...`);

  try {
    const response = await sendMessage(sessionInfo.sessionId, prompt);
    await bot.deleteMessage(chatId, workingMsg.message_id).catch(() => {});
    const text = filterCodeBlocks(response).trim();
    await bot.sendMessage(chatId, text || '파일을 처리했습니다.');
  } catch (err) {
    await bot.deleteMessage(chatId, workingMsg.message_id).catch(() => {});
    await bot.sendMessage(chatId, `❌ 오류: ${err.message}`);
  }
});
```

**Step 3: 응답에서 파일 감지 후 자동 전송**

스트리밍 완료 후 메시지 전송 직전:

```js
const createdFiles = detectCreatedFiles(accumulated);
for (const filePath of createdFiles.slice(0, 3)) { // 최대 3개
  const buf = await readCreatedFile(filePath);
  if (buf) {
    await bot.sendDocument(chatId, buf, {}, { filename: filePath.split('/').pop() });
  }
}
```

**Step 4: 구문 검증 & Commit**

```bash
node --check src/fileHandler.js && node --check src/telegram.js
git add src/fileHandler.js src/telegram.js
git commit -m "feat: file transfer support (send/receive files via Telegram)"
```

---

### Task 5: 에러 핸들링 & 자동 재시도

**Files:**
- Modify: `src/claude.js`

**배경:** 타임아웃이나 일시적 오류 시 한 번 자동 재시도. 재시도 실패 시 명확한 에러 메시지.

**Step 1: claude.js에 재시도 로직 추가**

```js
const MAX_RETRIES = 1;
const TIMEOUT_MS = 5 * 60 * 1000;

export async function* sendMessageStream(sessionId, message, retryCount = 0) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  const child = spawn(
    config.claudePath,
    ['-p', '--session-id', sessionId, '--output-format', 'text', '--dangerously-skip-permissions', message],
    {
      cwd: config.workingDir,
      env: { ...process.env, CLAUDECODE: undefined },
      signal: controller.signal,
    }
  );

  let error = '';
  child.stderr.on('data', (chunk) => { error += chunk.toString(); });

  try {
    for await (const chunk of child.stdout) {
      yield chunk.toString();
    }

    await new Promise((resolve, reject) => {
      child.on('close', (code) => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error(error || `Exit code ${code}`));
        else resolve();
      });
    });
  } catch (err) {
    clearTimeout(timeout);
    if (retryCount < MAX_RETRIES) {
      console.log(`Retrying... (attempt ${retryCount + 1})`);
      yield '\n⚠️ 오류 발생, 재시도 중...\n';
      yield* sendMessageStream(sessionId, message, retryCount + 1);
    } else {
      throw err;
    }
  }
}
```

**Step 2: 구문 검증 & Commit**

```bash
node --check src/claude.js
git add src/claude.js
git commit -m "feat: auto-retry with timeout on Claude CLI errors"
```

---

## 실행 순서 (멀티 에이전트)

```
[Task 1: 스트리밍] ← 먼저 완료 필요
         ↓
[Task 2] [Task 3] [Task 4] [Task 5] ← 병렬 진행
```

Agent 배분:
- **Agent A**: Task 1 (스트리밍) - 가장 중요, 단독 진행
- **Agent B**: Task 2 (자동 스크린샷) - Task 1 후
- **Agent C**: Task 3 (다중 세션) - Task 1 후
- **Agent D**: Task 4 (파일 전송) - Task 1 후
- **Agent E**: Task 5 (에러 핸들링) - Task 1 후, claude.js 수정이므로 C와 조율 필요
