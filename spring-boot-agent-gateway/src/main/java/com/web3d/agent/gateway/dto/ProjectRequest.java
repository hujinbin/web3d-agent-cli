package com.web3d.agent.gateway.dto;

/** 新建项目请求：cwd 必须是桌面端可见的绝对路径。 */
public record ProjectRequest(String name, String cwd) { }
