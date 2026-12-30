import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';

export const PROFILE_FILE_MAX_BYTES = 256 * 1024;
const MAX_PROFILE_SCRIPTS = 12;
const MAX_PACKAGE_DEPENDENCIES = 200;

export interface ProjectProfile {
  stack: string[];
  commands: { name: string; command: string }[];
  notes: string[];
}

export interface ProjectDependency {
  name: string;
  version: string | null;
  dev: boolean;
  source: string;
}

export interface ProjectEntryCandidate {
  path: string;
  reason: string;
}

export interface ProjectManifestScan {
  profile: ProjectProfile;
  manifests: string[];
  buildFiles: string[];
  dependencies: ProjectDependency[];
  entryCandidates: ProjectEntryCandidate[];
}

// 只读取工作区根目录的常见清单文件，跳过链接与超大文件，避免初始化与地图生成越界或拖慢启动。
async function readProjectFile(root: string, relative: string): Promise<string | null> {
  const target = path.join(root, relative);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile() || info.size > PROFILE_FILE_MAX_BYTES) return null;
    const handle = await open(target, constants.O_RDONLY);
    try {
      const buffer = Buffer.alloc(PROFILE_FILE_MAX_BYTES + 1);
      const read = await handle.read(buffer, 0, buffer.length, 0);
      if (read.bytesRead > PROFILE_FILE_MAX_BYTES) return null;
      return buffer.subarray(0, read.bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function profileFileExists(root: string, relative: string): Promise<boolean> {
  try {
    const info = await lstat(path.join(root, relative));
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

// 项目内路径仅接受工作区内的相对路径，拒绝绝对路径、跳转与受保护文件名；仓库地图与计划文档共用。
export function normalizeProjectPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replaceAll('\\', '/').replace(/^\.\//, '');
  if (!cleaned || cleaned.length > 200 || cleaned.includes('\0')) return null;
  if (cleaned.startsWith('/') || /^[a-z]:/i.test(cleaned) || cleaned.split('/').includes('..')) return null;
  if (/(?:^|\/)(?:\.git|\.env(?:\..*)?|id_rsa|id_ed25519|credentials)(?:\/|$)/i.test(cleaned)) return null;
  return cleaned;
}

function parseRequirements(text: string, dependencies: ProjectDependency[]): void {
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('-')) continue;
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$/.exec(line);
    if (!match) continue;
    const version = match[2]?.replace(/\s+#.*$/, '').trim().slice(0, 80) || null;
    dependencies.push({ name: match[1]!, version: version?.startsWith('==') ? version.slice(2) : version, dev: false, source: 'requirements.txt' });
  }
}

function parseGoMod(text: string, dependencies: ProjectDependency[]): void {
  for (const raw of text.split('\n')) {
    const match = /^\s*(?:require\s+)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+)\s+(v[0-9][^\s]*)/.exec(raw);
    if (!match) continue;
    // 跳过 require 块结束与间接依赖标记，只保留模块路径和版本。
    dependencies.push({ name: match[1]!, version: match[2]!.slice(0, 80), dev: false, source: 'go.mod' });
  }
}

const BUILD_FILE_CANDIDATES: readonly string[] = [
  'tsconfig.json', 'vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cjs',
  'webpack.config.js', 'webpack.config.ts', 'rollup.config.js', 'rollup.config.ts',
  'next.config.js', 'next.config.mjs', 'next.config.ts', 'Dockerfile', 'docker-compose.yml',
  'docker-compose.yaml', 'Makefile',
];

// 一次读取根目录清单，供 AGENTS.md 初始化与仓库地图共用，避免两处解析规则漂移。
export async function scanProjectManifests(cwd: string): Promise<ProjectManifestScan> {
  const root = await realpath(cwd);
  const profile: ProjectProfile = { stack: [], commands: [], notes: [] };
  const manifests: string[] = [];
  const dependencies: ProjectDependency[] = [];
  const entryCandidates: ProjectEntryCandidate[] = [];
  const seenEntries = new Set<string>();
  const addEntry = (value: unknown, reason: string): void => {
    const entry = normalizeProjectPath(value);
    if (!entry || seenEntries.has(entry)) return;
    seenEntries.add(entry);
    entryCandidates.push({ path: entry, reason });
  };

  const packageText = await readProjectFile(root, 'package.json');
  if (packageText !== null) {
    profile.stack.push('Node.js');
    manifests.push('package.json');
    try {
      const manifest = JSON.parse(packageText) as {
        scripts?: Record<string, unknown>;
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
        engines?: { node?: unknown };
        packageManager?: unknown;
        main?: unknown;
        module?: unknown;
        bin?: unknown;
      };
      const runtime = manifest.dependencies && typeof manifest.dependencies === 'object' ? manifest.dependencies : {};
      const dev = manifest.devDependencies && typeof manifest.devDependencies === 'object' ? manifest.devDependencies : {};
      const dependenciesMap = { ...runtime, ...dev };
      const known: readonly [string, string][] = [
        ['three', 'Three.js'], ['@react-three/fiber', 'React Three Fiber'], ['@react-three/drei', 'three 辅助库'],
        ['react', 'React'], ['vue', 'Vue'], ['vite', 'Vite'], ['next', 'Next.js'], ['typescript', 'TypeScript'],
        ['electron', 'Electron'], ['express', 'Express'], ['fastify', 'Fastify'],
      ];
      for (const [dependency, label] of known) {
        const version = dependenciesMap[dependency] ?? dependenciesMap[`@types/${dependency}`];
        if (typeof version === 'string') profile.stack.push(`${label} ${version}`);
        else if (dependency in dependenciesMap) profile.stack.push(label);
      }
      for (const [name, version] of Object.entries(runtime).sort(([left], [right]) => left.localeCompare(right, 'en'))) {
        if (typeof version !== 'string' || dependencies.length >= MAX_PACKAGE_DEPENDENCIES) continue;
        dependencies.push({ name, version: version.trim().slice(0, 80) || null, dev: false, source: 'package.json' });
      }
      for (const [name, version] of Object.entries(dev).sort(([left], [right]) => left.localeCompare(right, 'en'))) {
        if (typeof version !== 'string' || name in runtime || dependencies.length >= MAX_PACKAGE_DEPENDENCIES) continue;
        dependencies.push({ name, version: version.trim().slice(0, 80) || null, dev: true, source: 'package.json' });
      }
      if (manifest.scripts && typeof manifest.scripts === 'object') {
        for (const [name, value] of Object.entries(manifest.scripts).slice(0, MAX_PROFILE_SCRIPTS)) {
          if (typeof value !== 'string' || !name.trim()) continue;
          profile.commands.push({ name: name.slice(0, 60), command: value.replace(/\s+/g, ' ').trim().slice(0, 200) });
        }
      }
      addEntry(manifest.main, 'package.json main');
      addEntry(manifest.module, 'package.json module');
      if (typeof manifest.bin === 'string') addEntry(manifest.bin, 'package.json bin');
      else if (manifest.bin && typeof manifest.bin === 'object') {
        for (const value of Object.values(manifest.bin as Record<string, unknown>)) addEntry(value, 'package.json bin');
      }
      if (typeof manifest.engines?.node === 'string') profile.notes.push(`package.json engines.node：${manifest.engines.node}`);
      if (typeof manifest.packageManager === 'string') profile.notes.push(`package.json packageManager：${manifest.packageManager}`);
    } catch {
      profile.notes.push('package.json 无法解析，请手动补充依赖与脚本约定。');
    }
    for (const [lock, manager] of [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['package-lock.json', 'npm']] as const) {
      if (await profileFileExists(root, lock)) {
        manifests.push(lock);
        profile.notes.push(`依赖锁文件 ${lock}，包管理器为 ${manager}`);
        break;
      }
    }
  }

  const pythonSources: { label: string; text: string }[] = [];
  for (const file of ['pyproject.toml', 'requirements.txt', 'Pipfile']) {
    const text = await readProjectFile(root, file);
    if (text === null) continue;
    pythonSources.push({ label: file, text });
    manifests.push(file);
    if (file === 'requirements.txt') parseRequirements(text, dependencies);
  }
  const isPython = pythonSources.length > 0 || await profileFileExists(root, 'manage.py');
  if (isPython) {
    profile.stack.push('Python');
    const combined = pythonSources.map(source => source.text).join('\n').toLowerCase();
    const frameworks: readonly [RegExp, string][] = [
      [/fastapi/, 'FastAPI'], [/flask/, 'Flask'], [/django/, 'Django'], [/uvicorn/, 'Uvicorn'],
      [/sqlalchemy/, 'SQLAlchemy'], [/pytest/, 'pytest'], [/pydantic/, 'Pydantic'],
    ];
    for (const [pattern, label] of frameworks) if (pattern.test(combined)) profile.stack.push(label);
    if (pythonSources.length) profile.notes.push(`Python 依赖文件：${pythonSources.map(source => source.label).join('、')}`);
    if (await profileFileExists(root, 'manage.py')) profile.notes.push('检测到 Django manage.py，可用 python manage.py 运行管理命令');
  }

  const goMod = await readProjectFile(root, 'go.mod');
  if (goMod !== null) {
    profile.stack.push('Go（go.mod）');
    manifests.push('go.mod');
    parseGoMod(goMod, dependencies);
  }
  for (const file of ['pom.xml', 'build.gradle', 'build.gradle.kts']) {
    if (await profileFileExists(root, file)) {
      profile.stack.push(`Java（${file}）`);
      manifests.push(file);
      break;
    }
  }
  if (await profileFileExists(root, 'Cargo.toml')) {
    profile.stack.push('Rust（Cargo.toml）');
    manifests.push('Cargo.toml');
  }

  const buildFiles: string[] = [];
  for (const candidate of BUILD_FILE_CANDIDATES) {
    if (await profileFileExists(root, candidate)) buildFiles.push(candidate);
  }

  return { profile, manifests, buildFiles, dependencies, entryCandidates };
}

// 根据根目录清单归纳技术栈与可验证命令，仅作为生成初稿与仓库地图的线索，不代替人工确认。
export async function detectProjectProfile(cwd: string): Promise<ProjectProfile> {
  return (await scanProjectManifests(cwd)).profile;
}
