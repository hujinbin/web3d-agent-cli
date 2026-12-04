package com.web3d.agent.gateway.repository;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import com.web3d.agent.gateway.domain.ApprovalEntity;

public interface ApprovalRepository extends JpaRepository<ApprovalEntity, String> {
    List<ApprovalEntity> findByStatusOrderByCreatedAtDesc(String status);
}
