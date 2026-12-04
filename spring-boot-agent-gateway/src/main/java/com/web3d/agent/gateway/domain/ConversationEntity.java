package com.web3d.agent.gateway.domain;

import java.time.Instant;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** 会话：与 CLI 的 Session v1 通过同一个 UUID 关联。 */
@Entity
@Table(name = "agent_conversation")
public class ConversationEntity {
    @Id
    private String id;

    @Column(nullable = false)
    private String projectId;

    @Column(nullable = false)
    private String title;

    @Column(nullable = false)
    private Instant updatedAt = Instant.now();

    protected ConversationEntity() { }

    public ConversationEntity(String id, String projectId, String title) {
        this.id = id;
        this.projectId = projectId;
        this.title = title;
    }

    public String getId() { return id; }
    public String getProjectId() { return projectId; }
    public String getTitle() { return title; }
    public Instant getUpdatedAt() { return updatedAt; }
}
