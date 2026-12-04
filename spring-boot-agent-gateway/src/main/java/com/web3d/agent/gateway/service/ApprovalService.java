package com.web3d.agent.gateway.service;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;

import com.fasterxml.jackson.databind.JsonNode;
import com.web3d.agent.gateway.domain.ApprovalEntity;
import com.web3d.agent.gateway.domain.ToolCallLogEntity;
import com.web3d.agent.gateway.repository.ApprovalRepository;
import com.web3d.agent.gateway.repository.ToolCallLogRepository;
import org.springframework.stereotype.Service;
import reactor.core.publisher.Mono;
import reactor.core.scheduler.Schedulers;

/** 审批镜像：把 Node 服务的待审批记录落到 PostgreSQL，并转发人工决策。 */
@Service
public class ApprovalService {
    private final ApprovalRepository approvals;
    private final ToolCallLogRepository logs;
    private final AgentClient client;

    public ApprovalService(ApprovalRepository approvals, ToolCallLogRepository logs, AgentClient client) {
        this.approvals = approvals;
        this.logs = logs;
        this.client = client;
    }

    /** 第一次看到待审批记录时写入镜像，重复拉取不会覆盖已有决策。 */
    public ApprovalEntity mirror(JsonNode node) {
        String id = node.path("id").asText();
        return approvals.findById(id).orElseGet(() -> approvals.save(new ApprovalEntity(
                id,
                node.path("taskId").asText(),
                node.path("tool").asText(),
                node.path("kind").asText(),
                node.path("input").toString())));
    }

    public Mono<ApprovalEntity> decide(String id, String decision, String comment) {
        if (!Set.of("approve", "reject", "modify").contains(decision)) {
            return Mono.error(new IllegalArgumentException("decision 必须是 approve、reject 或 modify"));
        }
        ApprovalEntity entity = approvals.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("审批记录不存在"));
        if (!"pending".equals(entity.getStatus())) {
            return Mono.error(new IllegalStateException("审批已经处理"));
        }
        entity.resolve(decision, comment);
        approvals.save(entity);
        logs.save(new ToolCallLogEntity(entity.getTaskId(), entity.getTool(), "approval." + decision, comment));

        Map<String, Object> body = new HashMap<>();
        body.put("decision", decision);
        if (comment != null && !comment.isBlank()) body.put("comment", comment);
        return client.post("/api/approvals/" + id + "/decide", body)
                .publishOn(Schedulers.boundedElastic())
                .then(Mono.fromSupplier(() -> entity));
    }
}
