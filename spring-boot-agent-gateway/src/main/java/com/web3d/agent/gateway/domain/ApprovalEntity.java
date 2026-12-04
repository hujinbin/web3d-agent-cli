package com.web3d.agent.gateway.domain;

import java.time.Instant;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** 审批记录：网关侧镜像，与 Node 服务的审批 ID 一致。 */
@Entity
@Table(name = "agent_approval")
public class ApprovalEntity {
    @Id
    private String id;

    @Column(nullable = false)
    private String taskId;

    @Column(nullable = false)
    private String tool;

    @Column(nullable = false)
    private String kind;

    @Column(columnDefinition = "text")
    private String inputJson;

    @Column(nullable = false)
    private String status = "pending";

    @Column(columnDefinition = "text")
    private String comment;

    @Column(nullable = false)
    private Instant createdAt = Instant.now();

    private Instant resolvedAt;

    protected ApprovalEntity() { }

    public ApprovalEntity(String id, String taskId, String tool, String kind, String inputJson) {
        this.id = id;
        this.taskId = taskId;
        this.tool = tool;
        this.kind = kind;
        this.inputJson = inputJson;
    }

    public String getId() { return id; }
    public String getTaskId() { return taskId; }
    public String getTool() { return tool; }
    public String getKind() { return kind; }
    public String getInputJson() { return inputJson; }
    public String getStatus() { return status; }
    public String getComment() { return comment; }
    public void resolve(String decision, String comment) {
        this.status = decision;
        this.comment = comment;
        this.resolvedAt = Instant.now();
    }
}
