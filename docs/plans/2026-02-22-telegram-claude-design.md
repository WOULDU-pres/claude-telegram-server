# Telegram Claude Remote Coding Bot - Design

## Purpose
Telegram을 통해 원격으로 Claude Code에 코딩 지시를 내리고 결과를 받는 봇.
모바일에서도 Claude 세션을 유지하며 개발 작업을 진행할 수 있다.

## Architecture

```
[Telegram App] → [Bot Server (Node.js)] → [claude -p --resume]
                       ↓
                "작업 중..." 메시지
                       ↓
                응답 필터링 (코드 제거)
                       ↓
                [Telegram으로 결과 전송]
```

## Core Decisions

- **세션 유지**: `claude -p --resume <session-id>` 방식 (방식 A)
- **보안**: Chat ID 화이트리스트
- **응답 처리**: 코드 블록 필터링, 텍스트 요약만 전송
- **긴 응답**: 4096자 분할 전송
- **상태 메시지**: Claude 실행 중 "작업 중..." 표시
- **프로젝트 매니저**: "OO 프로젝트 진행하고 싶어" → Claude가 디렉토리 찾고 안내

## Features

### Telegram Commands
| Command | Action |
|---------|--------|
| 일반 메시지 | Claude에 전달, 결과 수신 |
| `/new` | 새 세션 시작 |
| `/status` | 현재 세션/프로젝트 정보 |
| `/full` | 다음 응답은 코드 포함 전체 전송 |
| `/screenshot <url>` | Playwright로 URL 스크린샷 캡처 후 전송 |

### Message Flow
1. Telegram 메시지 수신
2. Chat ID 확인 (화이트리스트)
3. "작업 중..." 메시지 전송
4. `claude -p --resume <session-id> --output-format text "메시지"` 실행
5. 출력에서 코드 블록 필터링
6. 4096자 분할 전송
7. "작업 중..." 메시지 삭제

## Tech Stack
- **Runtime**: Node.js
- **Telegram**: `node-telegram-bot-api`
- **Claude**: `child_process.execFile` (shell injection 방지를 위해 exec 대신 execFile 사용)
- **Config**: `.env` (BOT_TOKEN, ALLOWED_CHAT_ID)
- **Screenshot**: `playwright` (프론트엔드 변경사항 캡처)
- **Session store**: Memory (Map) + JSON file backup

## File Structure
```
claude-telegram-server/
├── src/
│   ├── index.js          # Entry point, bot init
│   ├── claude.js          # Claude CLI execution/session mgmt
│   ├── telegram.js        # Message receive/send/filter
│   ├── config.js          # Environment variable loading
│   └── screenshot.js      # Playwright screenshot capture
├── .env                   # BOT_TOKEN, ALLOWED_CHAT_ID
├── package.json
└── sessions.json          # Session ID persistence
```
