package com.web3d.agent.gateway.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/** 网关外部配置：Agent 服务地址与内置审批用户。 */
@ConfigurationProperties(prefix = "agent")
public class AgentProperties {
    private final Service service = new Service();
    private final Security security = new Security();

    public Service getService() { return service; }
    public Security getSecurity() { return security; }

    public static class Service {
        private String baseUrl = "http://127.0.0.1:8787";

        public String getBaseUrl() { return baseUrl; }
        public void setBaseUrl(String baseUrl) { this.baseUrl = baseUrl; }
    }

    public static class Security {
        private String username = "admin";
        private String password = "change-me";
        private String approverUsername = "approver";
        private String approverPassword = "change-me";

        public String getUsername() { return username; }
        public void setUsername(String username) { this.username = username; }
        public String getPassword() { return password; }
        public void setPassword(String password) { this.password = password; }
        public String getApproverUsername() { return approverUsername; }
        public void setApproverUsername(String approverUsername) { this.approverUsername = approverUsername; }
        public String getApproverPassword() { return approverPassword; }
        public void setApproverPassword(String approverPassword) { this.approverPassword = approverPassword; }
    }
}
