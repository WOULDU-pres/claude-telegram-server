import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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
