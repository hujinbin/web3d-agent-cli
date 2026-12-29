import type { RepoMapReport } from './repoMap.js';

function formatDependency(dependency: { name: string; version: string | null; dev: boolean; source: string }): string {
  const version = dependency.version ? `@${dependency.version}` : '';
  return `${dependency.name}${version}${dependency.dev ? '（开发依赖）' : ''} [${dependency.source}]`;
}

function formatEntry(entry: { path: string; reason: string }): string {
  return `\`${entry.path.replaceAll('`', "'")}\`（${entry.reason}）`;
}

function truncationNotes(report: RepoMapReport): string[] {
  const notes: string[] = [];
  if (report.coverage.listingTruncated) notes.push(`文件枚举超过深度 ${report.limits.maxDepth} 或 ${report.limits.maxListedFiles} 个文件上限，结果不完整。`);
  if (report.coverage.directoriesTruncated) notes.push(`目录超过展示上限 ${report.limits.maxDirectories} 个，仅展示文件数最多的目录。`);
  if (report.coverage.dependenciesTruncated) notes.push(`依赖超过展示上限 ${report.limits.maxDependencies} 个，仅展示运行依赖优先的靠前条目。`);
  if (report.coverage.entryFilesTruncated) notes.push(`入口文件超过展示上限 ${report.limits.maxEntryFiles} 个，仅展示优先候选。`);
  if (report.coverage.fileTypesTruncated) notes.push('文件类型仅展示数量最多的前几种。');
  if (report.coverage.manifestsTruncated || report.coverage.buildFilesTruncated || report.coverage.notesTruncated) notes.push('清单、构建配置或环境提示超过展示上限。');
  if (report.coverage.outputTrimmed) notes.push(`序列化结果超过 ${report.limits.maxOutputChars} 字符上限，已移除部分末尾明细。`);
  return notes;
}

// CLI 文本与系统提示共用同一报告，只在渲染时按需截断，避免两处重复计算地图。
export function renderRepoMapText(report: RepoMapReport): string {
  const lines: string[] = ['## 仓库地图', '', report.scope, ''];
  lines.push(`清单文件：${report.manifests.length ? report.manifests.join('、') : '未检测到常见依赖清单'}`, '');
  lines.push('### 技术栈', '', ...(report.ecosystem.length ? report.ecosystem.map(item => `- ${item}`) : ['- 尚未检测到明确技术栈']), '');
  if (report.notes.length) lines.push('### 环境提示', '', ...report.notes.map(note => `- ${note}`), '');
  lines.push(
    `### 依赖（共 ${report.summary.dependencies} 个，展示 ${report.dependencies.length} 个）`,
    '',
    ...(report.dependencies.length ? report.dependencies.map(dependency => `- ${formatDependency(dependency)}`) : ['- 未读取到依赖条目']),
    '',
  );
  lines.push('### 脚本', '', ...(report.scripts.length ? report.scripts.map(script => `- \`${script.name}\`：\`${script.command.replaceAll('`', "'")}\``) : ['- 未检测到脚本命令']), '');
  lines.push('### 构建与配置文件', '', ...(report.buildFiles.length ? report.buildFiles.map(file => `- ${file}`) : ['- 未检测到常见构建配置']), '');
  lines.push('### 入口文件', '', ...(report.entryFiles.length ? report.entryFiles.map(entry => `- ${formatEntry(entry)}`) : ['- 未识别到入口文件']), '');
  lines.push(
    '### 目录摘要',
    '',
    ...(report.directories.length
      ? report.directories.map(directory => `- \`${directory.path}\`：${directory.files} 个文件（源码 ${directory.codeFiles} 个）`)
      : ['- 根目录下没有子目录']),
    '',
  );
  lines.push('### 文件类型', '', ...(report.fileTypes.length ? report.fileTypes.map(type => `- \`.${type.extension}\` × ${type.files}`) : ['- 未统计到带扩展名的文件']), '');
  const warnings = truncationNotes(report);
  lines.push('### 扫描边界', '', '- 已跳过依赖目录、版本库内部、凭据文件与符号链接；不解析跨文件引用，不读取源码内容。');
  for (const warning of warnings) lines.push(`- 注意：${warning}`);
  if (!warnings.length) lines.push('- 本次扫描未触发数量或输出上限。');
  lines.push('');
  return lines.join('\n');
}

// 系统提示只放紧凑导航摘要，完整字段由模型按需调用 repo_map 获取。
export function renderRepoMapPrompt(report: RepoMapReport): string {
  const parts: string[] = [];
  parts.push(`清单：${report.manifests.length ? report.manifests.slice(0, 6).join('、') : '未检测到'}`);
  parts.push(`技术栈：${report.ecosystem.length ? report.ecosystem.slice(0, 8).join('、') : '未检测到'}`);
  if (report.scripts.length) {
    parts.push(`脚本：${report.scripts.slice(0, 6).map(script => `\`${script.name}\`=${script.command.replaceAll('`', "'")}`).join('；')}`);
  }
  if (report.entryFiles.length) parts.push(`入口：${report.entryFiles.slice(0, 6).map(entry => `\`${entry.path}\``).join('、')}`);
  if (report.directories.length) {
    parts.push(`目录：${report.directories.slice(0, 8).map(directory => `\`${directory.path}\`(${directory.files})`).join('、')}`);
  }
  if (report.dependencies.length) {
    parts.push(`依赖（共 ${report.summary.dependencies} 个）：${report.dependencies.slice(0, 12).map(dependency => dependency.version ? `${dependency.name}@${dependency.version}` : dependency.name).join('、')}`);
  }
  parts.push(`文件枚举：${report.summary.filesListed} 个${report.truncated ? '（存在截断，详见 repo_map）' : ''}`);
  parts.push('边界：未解析跨文件引用，不运行构建；修改前仍须读取具体文件，需要完整地图时调用 repo_map。');
  return parts.join('\n');
}
