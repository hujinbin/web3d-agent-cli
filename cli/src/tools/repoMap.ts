import type { ToolDefinition } from '../types.js';
import { inputKeys } from './workspace.js';
import { inspectRepoMap } from '../context/repoMap.js';

export const repoMapTool: ToolDefinition = {
  name: 'repo_map',
  kind: 'read',
  description: '输出工作区仓库地图：根目录依赖清单、脚本、构建配置、入口文件、目录与文件类型摘要。有界启发式扫描，不解析跨文件引用、不运行命令；需要准确细节时再读取具体文件。',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  async execute(input, context) {
    inputKeys(input, []);
    return await inspectRepoMap(context);
  },
};
