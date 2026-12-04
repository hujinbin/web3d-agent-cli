package com.web3d.agent.gateway.domain;

import java.time.Instant;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** 任务：状态以 Agent 服务为准，网关保存镜像用于审计和查询。 */
@Entity
@Table(name = "agent_task")
public class TaskEntity {
    @Id
    private String id;

    @Column(nullable = false)
    private String sessionId;

    @Column(nullable = false)
    private String prompt;

    @Column(nullable = false)
    private String status = "running";

    @Column(nullable = false)
    private Instant createdAt = Instant.now();

    protected TaskEntity() { }

    public TaskEntity(String id, String sessionId, String prompt) {
        this.id = id;
        this.sessionId = sessionId;
        this.prompt = prompt;
    }

    public String getId() { return id; }
    public String getSessionId() { return sessionId; }
    public String getPrompt() { return prompt; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
}
