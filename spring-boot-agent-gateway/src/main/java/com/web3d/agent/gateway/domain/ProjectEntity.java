package com.web3d.agent.gateway.domain;

import java.time.Instant;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** 项目：记录 Agent 可访问的工作区根目录。 */
@Entity
@Table(name = "agent_project")
public class ProjectEntity {
    @Id
    private String id;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false, unique = true)
    private String cwd;

    @Column(nullable = false)
    private Instant createdAt = Instant.now();

    protected ProjectEntity() { }

    public ProjectEntity(String id, String name, String cwd) {
        this.id = id;
        this.name = name;
        this.cwd = cwd;
    }

    public String getId() { return id; }
    public String getName() { return name; }
    public String getCwd() { return cwd; }
    public Instant getCreatedAt() { return createdAt; }
}
