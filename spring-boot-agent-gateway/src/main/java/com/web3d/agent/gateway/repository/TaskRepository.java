package com.web3d.agent.gateway.repository;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import com.web3d.agent.gateway.domain.TaskEntity;

public interface TaskRepository extends JpaRepository<TaskEntity, String> {
    List<TaskEntity> findBySessionIdOrderByCreatedAtDesc(String sessionId);
}
