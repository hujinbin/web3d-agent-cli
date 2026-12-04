package com.web3d.agent.gateway.repository;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import com.web3d.agent.gateway.domain.ConversationEntity;

public interface ConversationRepository extends JpaRepository<ConversationEntity, String> {
    List<ConversationEntity> findByProjectIdOrderByUpdatedAtDesc(String projectId);
}
