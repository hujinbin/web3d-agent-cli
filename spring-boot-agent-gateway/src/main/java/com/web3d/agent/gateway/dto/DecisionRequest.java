package com.web3d.agent.gateway.dto;

/** 人工审批动作，modify 时 comment 作为继续修改的反馈。 */
public record DecisionRequest(String decision, String comment) { }
