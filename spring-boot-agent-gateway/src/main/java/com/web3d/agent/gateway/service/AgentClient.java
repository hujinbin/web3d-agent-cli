package com.web3d.agent.gateway.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.web3d.agent.gateway.config.AgentProperties;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/** 与 Node Agent 服务通信：HTTP 下发指令，SSE 接收流式事件。 */
@Component
public class AgentClient {
    private final WebClient client;

    public AgentClient(WebClient.Builder builder, AgentProperties properties) {
        this.client = builder.baseUrl(properties.getService().getBaseUrl()).build();
    }

    public Mono<JsonNode> post(String path, Object body) {
        return client.post().uri(path).contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body).retrieve().bodyToMono(JsonNode.class);
    }

    public Mono<JsonNode> get(String path) {
        return client.get().uri(path).retrieve().bodyToMono(JsonNode.class);
    }

    /** Node 服务返回 {items:[...]}，这里展开为逐项事件流。 */
    public Flux<JsonNode> getList(String path, String key) {
        return get(path).flatMapMany(node -> Flux.fromIterable(node.path(key)));
    }

    public Flux<org.springframework.http.server.reactive.ServerSentEvent<String>> events(String taskId) {
        return client.get().uri("/api/tasks/{id}/events", taskId)
                .accept(MediaType.TEXT_EVENT_STREAM)
                .retrieve()
                .bodyToFlux(new ParameterizedTypeReference<org.springframework.http.server.reactive.ServerSentEvent<String>>() { });
    }
}
