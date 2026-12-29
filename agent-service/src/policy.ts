import type { ToolDefinition } from '../../cli/src/types.js';

// 桌面服务先做一层显式策略：CLI 自身的工作区边界和文件状态检查仍然保留。
const ALLOWED_TOOLS = new Set([
  'list_files', 'read_file', 'search_text', 'write_file', 'edit_file', 'run_command', 'check_project', 'repo_map',
  'git_status', 'git_diff', 'git_commit', 'git_branch', 'git_pr', 'git_review',
]);

const DANGEROUS_COMMAND = [
  /(?:^|[\s;&|])(?:rm|del|erase)\b.*(?:-rf|--recursive|\/s\b|\/f\b)/i,
  /\b(?:format|mkfs|diskpart|shutdown|halt|reboot)\b/i,
  /\b(?:curl|wget|iwr|invoke-webrequest)\b[^|]*\|\s*(?:sh|bash|powershell|pwsh)\b/i,
  /\b(?:reg\s+delete|takeown|icacls\b.*\/grant)/i,
  /(?:\.git|node_modules)[\\/].*(?:rm|del)\b/i,
];

const DANGEROUS_PATH = /(?:^|[\\/])(?:\.ssh|\.aws|\.kube|AppData[\\/]Local[\\/]Temp[\\/]workbuddy-clipboard-images)(?:[\\/]|$)/i;

export function policyError(name: string, input: Record<string, unknown>): string | null {
  if (!ALLOWED_TOOLS.has(name)) return `工具不在白名单中：${name}`;
  const command = typeof input.command === 'string' ? input.command : '';
  const args = Array.isArray(input.args) ? input.args.filter((item): item is string => typeof item === 'string') : [];
  const fullCommand = [command, ...args].join(' ');
  if (fullCommand && DANGEROUS_COMMAND.some(pattern => pattern.test(fullCommand))) return '命令命中高危操作黑名单，已拦截';
  // git_commit 的 files 数组同样属于用户路径输入，需要和 path/query 一样做受保护目录检查。
  const paths: string[] = [];
  for (const key of ['path', 'query']) {
    const value = input[key];
    if (typeof value === 'string') paths.push(value);
  }
  if (Array.isArray(input.files)) paths.push(...input.files.filter((item): item is string => typeof item === 'string'));
  if (paths.some(value => DANGEROUS_PATH.test(value))) return '路径指向受保护目录，已拦截';
  return null;
}

// 包装原有工具，让读操作也经过策略，而不修改 CLI 的工具实现。
export function applyPolicy(tools: ToolDefinition[]): ToolDefinition[] {
  return tools.map(tool => ({
    ...tool,
    async execute(input, context) {
      const denied = policyError(tool.name, input);
      if (denied) throw new Error(denied);
      return tool.execute(input, context);
    },
  }));
}
