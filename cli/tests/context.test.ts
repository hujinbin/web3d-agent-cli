import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  REPO_MAP_MAX_DEPENDENCIES, REPO_MAP_MAX_DIRECTORIES, inspectRepoMap,
} from '../src/context/repoMap.js';
import { renderRepoMapPrompt, renderRepoMapText } from '../src/context/render.js';
import { detectProjectProfile, scanProjectManifests } from '../src/context/manifests.js';
import { createTools } from '../src/tools/index.js';
import { inspectProject } from '../src/tools/project.js';
import type { ToolContext } from '../src/types.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

async function workspace(): Promise<ToolContext> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'web3d-context-'));
  directories.push(cwd);
  return { cwd, signal: new AbortController().signal, readState: new Map() };
}

test('仓库地图复用清单扫描汇总依赖、脚本、入口与目录，并跳过受保护路径', async () => {
  const context = await workspace();
  await writeFile(path.join(context.cwd, 'package.json'), JSON.stringify({
    name: 'demo',
    main: 'src/main.ts',
    scripts: { dev: 'vite', build: 'vite build', test: 'node --test' },
    dependencies: { three: '^0.170.0', react: '^18.0.0' },
    devDependencies: { typescript: '^5.6.0', vite: '^6.0.0' },
    engines: { node: '>=22' },
  }));
  await writeFile(path.join(context.cwd, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  await writeFile(path.join(context.cwd, 'tsconfig.json'), '{}');
  await writeFile(path.join(context.cwd, 'vite.config.ts'), 'export default {};\n');
  await writeFile(path.join(context.cwd, 'requirements.txt'), 'fastapi==0.115.0\n# 忽略注释\npyyaml>=6\n');
  await writeFile(path.join(context.cwd, 'README.md'), '# demo\n');
  await writeFile(path.join(context.cwd, '.env'), 'API_KEY=not-for-map\n');
  await mkdir(path.join(context.cwd, 'node_modules'));
  await writeFile(path.join(context.cwd, 'node_modules', 'hidden.ts'), 'ignored');
  await mkdir(path.join(context.cwd, 'src', 'tools'), { recursive: true });
  await writeFile(path.join(context.cwd, 'src', 'main.ts'), 'export {};\n');
  await writeFile(path.join(context.cwd, 'src', 'App.tsx'), 'export {};\n');
  await writeFile(path.join(context.cwd, 'src', 'styles.css'), 'body {}\n');
  await writeFile(path.join(context.cwd, 'src', 'tools', 'run.ts'), 'export {};\n');

  const report = await inspectRepoMap(context);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.summary.filesListed, 10);
  assert.ok(report.ecosystem.includes('Node.js'));
  assert.ok(report.ecosystem.includes('Three.js ^0.170.0'));
  assert.ok(report.ecosystem.includes('React ^18.0.0'));
  assert.ok(report.ecosystem.includes('Python'));
  assert.ok(report.ecosystem.includes('FastAPI'));
  assert.deepEqual(report.manifests, ['package.json', 'pnpm-lock.yaml', 'requirements.txt']);
  assert.ok(report.notes.some(note => /pnpm-lock\.yaml/.test(note)));
  assert.ok(report.buildFiles.includes('tsconfig.json'));
  assert.ok(report.buildFiles.includes('vite.config.ts'));
  assert.deepEqual(report.scripts.map(script => script.name), ['dev', 'build', 'test']);
  assert.deepEqual(report.dependencies.map(dependency => [dependency.name, dependency.dev, dependency.source]), [
    ['react', false, 'package.json'],
    ['three', false, 'package.json'],
    ['typescript', true, 'package.json'],
    ['vite', true, 'package.json'],
    ['fastapi', false, 'requirements.txt'],
    ['pyyaml', false, 'requirements.txt'],
  ]);
  assert.ok(report.entryFiles.some(entry => entry.path === 'src/main.ts' && /package\.json main/.test(entry.reason)));
  assert.ok(report.entryFiles.some(entry => entry.path === 'src/App.tsx' && entry.reason === '前端根组件'));
  const src = report.directories.find(directory => directory.path === 'src');
  assert.deepEqual(src, { path: 'src', files: 4, codeFiles: 3 });
  assert.deepEqual(report.directories.find(directory => directory.path === 'src/tools'), { path: 'src/tools', files: 1, codeFiles: 1 });
  assert.equal(report.fileTypes[0]?.extension, 'ts');
  assert.equal(report.fileTypes[0]?.files, 3);
  assert.equal(report.truncated, false);
  assert.equal(Object.values(report.coverage).some(Boolean), false);
  assert.ok(JSON.stringify(report).length <= 24_000);

  const text = renderRepoMapText(report);
  assert.match(text, /## 仓库地图/);
  assert.match(text, /### 入口文件/);
  assert.match(text, /`src\/main\.ts`/);
  assert.match(text, /react@\^18\.0\.0/);
  const prompt = renderRepoMapPrompt(report);
  assert.match(prompt, /技术栈：/);
  assert.match(prompt, /依赖（共 6 个）/);
  assert.match(prompt, /调用 repo_map/);

  // 初始化清单扫描与仓库地图共用同一实现，避免两处解析结论不一致。
  const scan = await scanProjectManifests(context.cwd);
  const profile = await detectProjectProfile(context.cwd);
  assert.deepEqual(profile, scan.profile);
  assert.ok(scan.dependencies.some(dependency => dependency.name === 'three'));

  const check = await inspectProject(context);
  assert.equal(check.repoMap.summary.filesListed, report.summary.filesListed);
  assert.deepEqual(check.repoMap.ecosystem, report.ecosystem);
  assert.ok(JSON.stringify(check).length <= 24_000);

  const tool = createTools().find(item => item.name === 'repo_map');
  assert.ok(tool);
  assert.equal(tool.kind, 'read');
  assert.deepEqual(await tool.execute({}, context), report);
  await assert.rejects(tool.execute({ path: 'src' }, context), /未知参数/);
});

test('仓库地图按上限截断目录与依赖并给出可核对统计', async () => {
  const context = await workspace();
  const dependencies: Record<string, string> = {};
  for (let index = 0; index < 45; index += 1) dependencies[`dep-${String(index).padStart(2, '0')}`] = '^1.0.0';
  await writeFile(path.join(context.cwd, 'package.json'), JSON.stringify({ dependencies }));
  for (let index = 0; index < 25; index += 1) {
    const directory = `module-${String(index).padStart(2, '0')}`;
    await mkdir(path.join(context.cwd, directory));
    await writeFile(path.join(context.cwd, directory, 'index.ts'), 'export {};\n');
  }

  const report = await inspectRepoMap(context);
  assert.equal(report.coverage.dependenciesTruncated, true);
  assert.equal(report.dependencies.length, REPO_MAP_MAX_DEPENDENCIES);
  assert.equal(report.summary.dependencies, 45);
  assert.equal(report.coverage.directoriesTruncated, true);
  assert.equal(report.directories.length, REPO_MAP_MAX_DIRECTORIES);
  assert.equal(report.summary.directories, 25);
  assert.equal(report.truncated, true);
  assert.ok(JSON.stringify(report).length <= 24_000);
  const text = renderRepoMapText(report);
  assert.match(text, /依赖超过展示上限 40 个/);
  assert.match(text, /目录超过展示上限 20 个/);
});

test('清单损坏时降级为提示，取消信号与非法参数生效', async () => {
  const context = await workspace();
  await writeFile(path.join(context.cwd, 'package.json'), '{oops');
  await writeFile(path.join(context.cwd, '.env'), 'API_KEY=not-for-map\n');
  const report = await inspectRepoMap(context);
  assert.deepEqual(report.ecosystem, ['Node.js']);
  assert.ok(report.notes.some(note => /package\.json 无法解析/.test(note)));
  assert.equal(report.summary.filesListed, 1);
  assert.equal(report.dependencies.length, 0);
  assert.equal(report.entryFiles.length, 0);

  const controller = new AbortController();
  controller.abort(new Error('取消地图'));
  await assert.rejects(inspectRepoMap({ ...context, signal: controller.signal }), /取消地图/);
});
