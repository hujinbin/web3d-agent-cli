import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ToolContext } from '../types.js';
import { checkAbort, MAX_OUTPUT_CHARS, walkFiles, workspacePath, type WalkResult } from '../tools/workspace.js';
import { CODE_FILE_PATTERN } from './languages.js';
import { scanProjectManifests, type ProjectDependency } from './manifests.js';

export const REPO_MAP_MAX_DEPTH = 5;
export const REPO_MAP_MAX_FILES = 1500;
export const REPO_MAP_MAX_DEPENDENCIES = 40;
export const REPO_MAP_MAX_DIRECTORIES = 20;
export const REPO_MAP_MAX_ENTRY_FILES = 12;
export const REPO_MAP_MAX_FILE_TYPES = 8;
const MAX_MANIFESTS = 12;
const MAX_BUILD_FILES = 12;
const MAX_NOTES = 8;

export interface RepoMapEntry {
  path: string;
  reason: string;
}

export interface RepoMapDirectory {
  path: string;
  files: number;
  codeFiles: number;
}

export interface RepoMapFileType {
  extension: string;
  files: number;
}

export interface RepoMapCoverage {
  listingTruncated: boolean;
  directoriesTruncated: boolean;
  dependenciesTruncated: boolean;
  entryFilesTruncated: boolean;
  fileTypesTruncated: boolean;
  manifestsTruncated: boolean;
  buildFilesTruncated: boolean;
  notesTruncated: boolean;
  outputTrimmed: boolean;
}

export interface RepoMapReport {
  schemaVersion: 1;
  scope: string;
  ecosystem: string[];
  manifests: string[];
  notes: string[];
  dependencies: ProjectDependency[];
  scripts: { name: string; command: string }[];
  buildFiles: string[];
  entryFiles: RepoMapEntry[];
  directories: RepoMapDirectory[];
  fileTypes: RepoMapFileType[];
  summary: {
    filesListed: number;
    directories: number;
    dependencies: number;
    scripts: number;
    entryFiles: number;
  };
  limits: {
    maxDepth: number;
    maxListedFiles: number;
    maxDependencies: number;
    maxDirectories: number;
    maxEntryFiles: number;
    maxOutputChars: number;
  };
  coverage: RepoMapCoverage;
  truncated: boolean;
}

// 约定俗成的入口文件，仅按路径识别；仅在文件枚举结果中命中，避免凭空构造不存在路径。
const CONVENTIONAL_ENTRIES: readonly [RegExp, string][] = [
  [/^index\.html$/i, '前端入口页面'],
  // 自定义根组件按首字母大写识别，先于通用应用入口规则，避免被 app 泛匹配吞掉。
  [/^(?:src\/)?App\.(?:tsx?|jsx?|vue)$/, '前端根组件'],
  [/^(?:src\/)?(?:main|index|app)\.(?:tsx?|jsx?|mjs|cjs|vue|svelte)$/i, '前端应用入口'],
  [/^(?:app|main|server|manage|asgi|wsgi)\.py$/i, 'Python 入口'],
  [/^(?:cmd\/)?main\.go$/i, 'Go 入口'],
  [/(?:^|\/)Application\.java$/i, 'Java 应用入口'],
  [/^main\.rs$/i, 'Rust 入口'],
];

async function entryExists(root: string, relative: string): Promise<boolean> {
  if (!relative || relative.includes('\0') || path.isAbsolute(relative) || relative.split('/').includes('..')) return false;
  try {
    const info = await lstat(path.join(root, relative));
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

function syncTruncated(report: RepoMapReport): void {
  report.truncated = Object.values(report.coverage).some(Boolean);
}

// 在预算内裁剪输出；优先保留地图骨架，从超出上限的末尾明细开始移除并标记 outputTrimmed。
function enforceBudget(report: RepoMapReport): void {
  while (JSON.stringify(report).length > MAX_OUTPUT_CHARS) {
    if (report.notes.length) report.notes.pop();
    else if (report.fileTypes.length) report.fileTypes.pop();
    else if (report.entryFiles.length) report.entryFiles.pop();
    else if (report.directories.length) report.directories.pop();
    else if (report.dependencies.length) report.dependencies.pop();
    else if (report.buildFiles.length) report.buildFiles.pop();
    else if (report.manifests.length) report.manifests.pop();
    else throw new Error('仓库地图超过输出预算');
    report.coverage.outputTrimmed = true;
    syncTruncated(report);
  }
}

// 可复用的地图构建：check_project 传入自己的文件枚举，避免同一轮诊断重复遍历工作区。
export async function buildRepoMap(context: ToolContext, listing?: WalkResult): Promise<RepoMapReport> {
  checkAbort(context);
  const root = await realpath(context.cwd);
  const walked = listing ?? await walkFiles(context, await workspacePath(context, '.'), REPO_MAP_MAX_DEPTH, REPO_MAP_MAX_FILES);
  checkAbort(context);
  const scan = await scanProjectManifests(root);
  checkAbort(context);

  const directoryMap = new Map<string, { files: number; codeFiles: number }>();
  const extensionMap = new Map<string, number>();
  for (const file of walked.files) {
    const segments = file.split('/');
    const isCode = CODE_FILE_PATTERN.test(file);
    // 统计深度 1 与 2 的目录，目录文件数包含其所有子目录中的文件。
    for (let depth = 1; depth < segments.length && depth <= 2; depth += 1) {
      const directory = segments.slice(0, depth).join('/');
      const current = directoryMap.get(directory) ?? { files: 0, codeFiles: 0 };
      current.files += 1;
      if (isCode) current.codeFiles += 1;
      directoryMap.set(directory, current);
    }
    const extension = path.posix.extname(file).replace(/^\./, '').toLowerCase();
    if (extension) extensionMap.set(extension, (extensionMap.get(extension) ?? 0) + 1);
  }

  const allDirectories = [...directoryMap.entries()]
    .map(([directory, stats]) => ({ path: directory, ...stats }))
    .sort((left, right) => right.files - left.files || left.path.localeCompare(right.path, 'en'));
  const allFileTypes = [...extensionMap.entries()]
    .map(([extension, files]) => ({ extension, files }))
    .sort((left, right) => right.files - left.files || left.extension.localeCompare(right.extension, 'en'));

  const allEntries: RepoMapEntry[] = [];
  const seenEntries = new Set<string>();
  const addEntry = (entry: RepoMapEntry): void => {
    if (seenEntries.has(entry.path)) return;
    seenEntries.add(entry.path);
    allEntries.push(entry);
  };
  for (const candidate of scan.entryCandidates) {
    if (await entryExists(root, candidate.path)) addEntry(candidate);
  }
  for (const [pattern, reason] of CONVENTIONAL_ENTRIES) {
    for (const file of walked.files) {
      if (pattern.test(file)) addEntry({ path: file, reason });
    }
  }

  const coverage: RepoMapCoverage = {
    listingTruncated: walked.truncated,
    directoriesTruncated: allDirectories.length > REPO_MAP_MAX_DIRECTORIES,
    dependenciesTruncated: scan.dependencies.length > REPO_MAP_MAX_DEPENDENCIES,
    entryFilesTruncated: allEntries.length > REPO_MAP_MAX_ENTRY_FILES,
    fileTypesTruncated: allFileTypes.length > REPO_MAP_MAX_FILE_TYPES,
    manifestsTruncated: scan.manifests.length > MAX_MANIFESTS,
    buildFilesTruncated: scan.buildFiles.length > MAX_BUILD_FILES,
    notesTruncated: scan.profile.notes.length > MAX_NOTES,
    outputTrimmed: false,
  };

  const report: RepoMapReport = {
    schemaVersion: 1,
    scope: '工作区根目录有界启发式地图：仅读取目录枚举与根目录清单/构建配置，不解析跨文件引用，不运行构建或网络查询。',
    ecosystem: scan.profile.stack,
    manifests: scan.manifests.slice(0, MAX_MANIFESTS),
    notes: scan.profile.notes.slice(0, MAX_NOTES),
    dependencies: scan.dependencies.slice(0, REPO_MAP_MAX_DEPENDENCIES),
    scripts: scan.profile.commands,
    buildFiles: scan.buildFiles.slice(0, MAX_BUILD_FILES),
    entryFiles: allEntries.slice(0, REPO_MAP_MAX_ENTRY_FILES),
    directories: allDirectories.slice(0, REPO_MAP_MAX_DIRECTORIES),
    fileTypes: allFileTypes.slice(0, REPO_MAP_MAX_FILE_TYPES),
    summary: {
      filesListed: walked.files.length,
      directories: allDirectories.length,
      dependencies: scan.dependencies.length,
      scripts: scan.profile.commands.length,
      entryFiles: allEntries.length,
    },
    limits: {
      maxDepth: REPO_MAP_MAX_DEPTH,
      maxListedFiles: REPO_MAP_MAX_FILES,
      maxDependencies: REPO_MAP_MAX_DEPENDENCIES,
      maxDirectories: REPO_MAP_MAX_DIRECTORIES,
      maxEntryFiles: REPO_MAP_MAX_ENTRY_FILES,
      maxOutputChars: MAX_OUTPUT_CHARS,
    },
    coverage,
    truncated: false,
  };
  syncTruncated(report);
  enforceBudget(report);
  return report;
}

export async function inspectRepoMap(context: ToolContext): Promise<RepoMapReport> {
  return await buildRepoMap(context);
}
