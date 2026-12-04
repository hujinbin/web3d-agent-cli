package com.web3d.agent.gateway.dto;

/** 下发任务请求；demo 为 true 时使用 CLI 的离线脚本提供器。 */
public record TaskRequest(String sessionId, String projectId, String prompt, String mode, boolean demo) { }
