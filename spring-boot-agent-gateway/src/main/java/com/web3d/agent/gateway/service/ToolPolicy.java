package com.web3d.agent.gateway.service;

import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;

/**
 * MCP 工具白名单与高危命令黑名单。
 * 当前 Node 服务的 agent-service/src/policy.ts 执行同样的策略；后续 MCP 工具统一经此处校验。
 */
@Component
public class ToolPolicy {
    private static final Set<String> ALLOWED = Set.of(
            "list_files", "read_file", "search_text", "write_file", "edit_file", "run_command", "check_project", "repo_map",
            "git_status", "git_diff", "git_commit", "git_branch", "git_pr", "git_review");
    private static final Set<String> DENIED_COMMAND_PARTS = Set.of(
            "rm -rf", "del /f", "format ", "mkfs", "shutdown", "reboot", "diskpart");
    private static final Set<String> DENIED_PATH_PARTS = Set.of(".ssh", ".aws", ".kube");

    public void check(String tool, Map<String, Object> input) {
        if (tool == null || !ALLOWED.contains(tool)) throw new IllegalArgumentException("工具不在白名单中：" + tool);
        Object command = input.get("command");
        Object args = input.get("args");
        String full = String.valueOf(command == null ? "" : command) + " " + (args instanceof Iterable<?> items
                ? String.join(" ", iterableOf(items)) : "");
        String lower = full.toLowerCase(Locale.ROOT);
        if (DENIED_COMMAND_PARTS.stream().anyMatch(lower::contains)) {
            throw new IllegalArgumentException("命令命中高危操作黑名单，已拦截");
        }
        // git_commit 的 files 与文件工具的 path/query 同为路径输入，受保护目录一律拦截。
        for (String path : pathValues(input)) {
            String normalized = path.replace('\\', '/');
            if (DENIED_PATH_PARTS.stream().anyMatch(part -> normalized.equals(part)
                    || normalized.startsWith(part + "/") || normalized.contains("/" + part + "/")
                    || normalized.endsWith("/" + part))) {
                throw new IllegalArgumentException("路径指向受保护目录，已拦截");
            }
        }
    }

    private static Iterable<String> pathValues(Map<String, Object> input) {
        java.util.List<String> result = new java.util.ArrayList<>();
        for (String key : new String[]{"path", "query"}) {
            Object value = input.get(key);
            if (value instanceof String text) result.add(text);
        }
        Object files = input.get("files");
        if (files instanceof Iterable<?> items) {
            for (Object item : items) if (item instanceof String text) result.add(text);
        }
        return result;
    }

    private static Iterable<String> iterableOf(Iterable<?> items) {
        java.util.List<String> result = new java.util.ArrayList<>();
        for (Object item : items) result.add(String.valueOf(item));
        return result;
    }
}
