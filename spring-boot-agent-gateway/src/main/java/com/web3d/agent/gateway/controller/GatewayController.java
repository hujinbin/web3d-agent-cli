package com.web3d.agent.gateway.controller;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Map;

import com.fasterxml.jackson.databind.JsonNode;
import com.web3d.agent.gateway.domain.ConversationEntity;
import com.web3d.agent.gateway.domain.ProjectEntity;
import com.web3d.agent.gateway.domain.TaskEntity;
import com.web3d.agent.gateway.dto.ApprovalView;
import com.web3d.agent.gateway.dto.ConversationRequest;
import com.web3d.agent.gateway.dto.DecisionRequest;
import com.web3d.agent.gateway.dto.ProjectRequest;
import com.web3d.agent.gateway.dto.TaskRequest;
import com.web3d.agent.gateway.repository.ConversationRepository;
import com.web3d.agent.gateway.repository.ProjectRepository;
import com.web3d.agent.gateway.repository.TaskRepository;
import com.web3d.agent.gateway.service.AgentClient;
import com.web3d.agent.gateway.service.ApprovalService;
import com.web3d.agent.gateway.service.ToolPolicy;
import org.springframework.http.server.reactive.ServerSentEvent;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import reactor.core.scheduler.Schedulers;

/** 业务网关：持久化项目/会话/任务镜像，转发 Agent 指令与流式事件。 */
@RestController
@RequestMapping("/api")
public class GatewayController {
    private final AgentClient client;
    private final ProjectRepository projects;
    private final ConversationRepository conversations;
    private final TaskRepository tasks;
    private final ApprovalService approvalService;
    private final ToolPolicy toolPolicy;

    public GatewayController(AgentClient client, ProjectRepository projects, ConversationRepository conversations,
                             TaskRepository tasks, ApprovalService approvalService, ToolPolicy toolPolicy) {
        this.client = client;
        this.projects = projects;
        this.conversations = conversations;
        this.tasks = tasks;
        this.approvalService = approvalService;
        this.toolPolicy = toolPolicy;
    }

    @GetMapping("/projects")
    public Flux<ProjectEntity> projects() {
        return Mono.fromCallable(projects::findAll)
                .flatMapMany(Flux::fromIterable)
                .subscribeOn(Schedulers.boundedElastic());
    }

    @PostMapping("/projects")
    public Mono<ProjectEntity> createProject(@RequestBody ProjectRequest request) {
        return client.post("/api/projects", Map.of("name", request.name(), "cwd", request.cwd()))
                .flatMap(node -> Mono.fromCallable(() -> projects.save(
                        new ProjectEntity(node.path("id").asText(), request.name(), request.cwd())))
                        .subscribeOn(Schedulers.boundedElastic()));
    }

    @GetMapping("/sessions")
    public Flux<JsonNode> conversations(@RequestParam(required = false) String projectId) {
        String path = projectId == null ? "/api/sessions"
                : "/api/sessions?projectId=" + URLEncoder.encode(projectId, StandardCharsets.UTF_8);
        return client.getList(path, "sessions");
    }

    @PostMapping("/sessions")
    public Mono<JsonNode> createConversation(@RequestBody ConversationRequest request) {
        return client.post("/api/sessions", Map.of("projectId", request.projectId(), "title", request.title()))
                .flatMap(node -> Mono.fromCallable(() -> conversations.save(
                        new ConversationEntity(node.path("id").asText(), request.projectId(), request.title())))
                        .subscribeOn(Schedulers.boundedElastic())
                        .thenReturn(node));
    }

    @GetMapping("/sessions/{id}/messages")
    public Mono<JsonNode> messages(@PathVariable String id) {
        return client.get("/api/sessions/" + id + "/messages");
    }

    @GetMapping("/tasks")
    public Flux<JsonNode> tasks(@RequestParam(required = false) String sessionId) {
        String path = sessionId == null ? "/api/tasks"
                : "/api/tasks?sessionId=" + URLEncoder.encode(sessionId, StandardCharsets.UTF_8);
        return client.getList(path, "tasks");
    }

    @PostMapping("/tasks")
    public Mono<JsonNode> createTask(@RequestBody TaskRequest request) {
        Map<String, Object> body = Map.of(
                "sessionId", request.sessionId(),
                "projectId", request.projectId(),
                "prompt", request.prompt(),
                "mode", request.mode(),
                "demo", request.demo());
        return client.post("/api/tasks", body)
                .flatMap(node -> Mono.fromCallable(() -> tasks.save(
                        new TaskEntity(node.path("taskId").asText(), request.sessionId(), request.prompt())))
                        .subscribeOn(Schedulers.boundedElastic())
                        .thenReturn(node));
    }

    /** 把 Node 服务的任务 SSE 原样推送给桌面端，期间可落审计日志。 */
    @GetMapping(value = "/tasks/{id}/events", produces = "text/event-stream")
    public Flux<ServerSentEvent<String>> events(@PathVariable String id) {
        return client.events(id);
    }

    @PostMapping("/tasks/{id}/cancel")
    public Mono<JsonNode> cancelTask(@PathVariable String id) {
        return client.post("/api/tasks/" + id + "/cancel", Map.of());
    }

    @GetMapping("/approvals")
    public Flux<ApprovalView> pendingApprovals() {
        return client.getList("/api/approvals?status=pending", "approvals")
                .map(approvalService::mirror)
                .map(entity -> new ApprovalView(entity.getId(), entity.getTaskId(), entity.getTool(),
                        entity.getKind(), entity.getStatus(), entity.getInputJson(), entity.getComment()));
    }

    @PostMapping("/approvals/{id}/decide")
    public Mono<ApprovalView> decide(@PathVariable String id, @RequestBody DecisionRequest request) {
        return approvalService.decide(id, request.decision(), request.comment())
                .map(entity -> new ApprovalView(entity.getId(), entity.getTaskId(), entity.getTool(),
                        entity.getKind(), entity.getStatus(), entity.getInputJson(), entity.getComment()));
    }

    /** MCP 工具调用的预留校验入口；实际执行仍由 CLI 工作区工具完成。 */
    @PostMapping("/tools/validate")
    public Mono<Map<String, Object>> validateTool(@RequestBody Map<String, Object> body) {
        String tool = String.valueOf(body.get("tool"));
        @SuppressWarnings("unchecked")
        Map<String, Object> input = body.get("input") instanceof Map<?, ?> value
                ? (Map<String, Object>) value : Map.of();
        toolPolicy.check(tool, input);
        return Mono.just(Map.of("ok", true));
    }
}
