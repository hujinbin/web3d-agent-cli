package com.web3d.agent.gateway.domain;

import java.time.Instant;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** 工具调用审计：每次工具执行和审批决策都留痕。 */
@Entity
@Table(name = "agent_tool_call_log")
public class ToolCallLogEntity {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private String taskId;

    @Column(nullable = false)
    private String tool;

    @Column(nullable = false)
    private String action;

    @Column(columnDefinition = "text")
    private String detail;

    @Column(nullable = false)
    private Instant createdAt = Instant.now();

    protected ToolCallLogEntity() { }

    public ToolCallLogEntity(String taskId, String tool, String action, String detail) {
        this.taskId = taskId;
        this.tool = tool;
        this.action = action;
        this.detail = detail;
    }

    public Long getId() { return id; }
    public String getTaskId() { return taskId; }
    public String getTool() { return tool; }
    public String getAction() { return action; }
    public String getDetail() { return detail; }
}
