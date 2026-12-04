package com.web3d.agent.gateway.repository;

import org.springframework.data.jpa.repository.JpaRepository;
import com.web3d.agent.gateway.domain.ProjectEntity;

public interface ProjectRepository extends JpaRepository<ProjectEntity, String> {
}
