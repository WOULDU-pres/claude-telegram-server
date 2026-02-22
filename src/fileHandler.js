import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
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

export function resolveSafeWorkingPath(filePath, baseDir = config.workingDir) {
  if (typeof filePath !== 'string') return null;
  const normalizedPath = filePath.trim().replaceAll('\\', '/');
  if (!normalizedPath || normalizedPath.includes('\0') || isAbsolute(normalizedPath) || /^[a-zA-Z]:\//.test(normalizedPath)) {
    return null;
  }

  const root = resolve(baseDir);
  const fullPath = resolve(root, normalizedPath);
  const relPath = relative(root, fullPath);

  if (!relPath || relPath === '.' || relPath.startsWith('..') || isAbsolute(relPath)) {
    return null;
  }

  return fullPath;
}

// 파일 읽기 (workingDir 기준)
export async function readCreatedFile(filePath) {
  const fullPath = resolveSafeWorkingPath(filePath);
  if (!fullPath) return null;

  try {
    return await readFile(fullPath);
  } catch {
    return null;
  }
}
