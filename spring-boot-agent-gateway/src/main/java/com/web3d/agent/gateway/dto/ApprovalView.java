package com.web3d.agent.gateway.dto;

/** 前端审批卡片视图。 */
public record ApprovalView(String id, String taskId, String tool, String kind,
                           String status, String inputJson, String comment) { }
