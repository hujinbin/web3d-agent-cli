export const CODE_FILE_PATTERN = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|java|go|rs|vue|svelte|php|rb|kt|swift|c|cc|cpp|h|hpp|cs)$/i;

// 按扩展名归并受影响语言，供评审建议与仓库地图摘要共用，避免各自维护一份映射。
export function codeLanguageLabels(files: Iterable<string>): string[] {
  const labels = new Set<string>();
  for (const file of files) {
    const extension = /\.([^./]+)$/.exec(file)?.[1]?.toLowerCase();
    if (!extension) continue;
    if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte'].includes(extension)) labels.add('Node/前端');
    else if (extension === 'py') labels.add('Python');
    else if (extension === 'java') labels.add('Java');
    else if (extension === 'go') labels.add('Go');
    else if (extension === 'rs') labels.add('Rust');
  }
  return [...labels];
}
