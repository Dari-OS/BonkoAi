//! Key cases mirrored from agent/tests/test_mock_engine.py

use bonkoai_engine::graph::{
    FACT_ACTIVITY, FACT_ADDRESS, FACT_COMMITMENT, FACT_NAME, FACT_REVENUE, FACT_VAT_OPTION,
};
use bonkoai_engine::http::{app, AppState};
use bonkoai_engine::types::SessionState;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

async fn open_session() -> (axum::Router, String) {
    let state = AppState::default();
    let router = app(state);
    let response = router
        .clone()
        .oneshot(
            axum::http::Request::builder()
                .method("POST")
                .uri("/v1/sessions")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(
                    json!({"room_name": "room"}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let body = body_json(response).await;
    let id = body["session_id"].as_str().unwrap().to_string();
    (router, id)
}

async fn answer(router: &axum::Router, id: &str, fact: &str, value: &str) -> (u16, Value) {
    let response = router
        .clone()
        .oneshot(
            axum::http::Request::builder()
                .method("POST")
                .uri(format!("/v1/sessions/{id}/answers"))
                .header("content-type", "application/json")
                .body(axum::body::Body::from(
                    json!({"fact": fact, "value": value}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status().as_u16();
    (status, body_json(response).await)
}

async fn go_back(router: &axum::Router, id: &str, node_id: &str) -> (u16, Value) {
    let response = router
        .clone()
        .oneshot(
            axum::http::Request::builder()
                .method("POST")
                .uri(format!("/v1/sessions/{id}/back"))
                .header("content-type", "application/json")
                .body(axum::body::Body::from(
                    json!({"node_id": node_id}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status().as_u16();
    (status, body_json(response).await)
}

async fn documents(router: &axum::Router, id: &str) -> (u16, Value) {
    let response = router
        .clone()
        .oneshot(
            axum::http::Request::builder()
                .method("POST")
                .uri(format!("/v1/sessions/{id}/documents"))
                .header("content-type", "application/json")
                .body(axum::body::Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status().as_u16();
    (status, body_json(response).await)
}

async fn body_json(response: axum::http::Response<axum::body::Body>) -> Value {
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

async fn answer_until_revenue(router: &axum::Router, id: &str, revenue: &str) -> Value {
    let (s, _) = answer(router, id, FACT_ACTIVITY, "web design").await;
    assert_eq!(s, 200);
    let (s, _) = answer(router, id, FACT_COMMITMENT, "full_time").await;
    assert_eq!(s, 200);
    let (s, state) = answer(router, id, FACT_REVENUE, revenue).await;
    assert_eq!(s, 200);
    state
}

#[tokio::test]
async fn web_design_full_time_20k_is_klein() {
    let (router, id) = open_session().await;
    let state = answer_until_revenue(&router, &id, "20000").await;

    let ids: Vec<&str> = state["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&"route_vat:klein"));
    assert_eq!(state["current"]["fact"], FACT_VAT_OPTION);
    assert_eq!(state["done"], false);

    let _: SessionState = serde_json::from_value(state).unwrap();
}

#[tokio::test]
async fn back_to_revenue_then_80k_switches_to_regular() {
    let (router, id) = open_session().await;
    answer_until_revenue(&router, &id, "20000").await;
    let (s, _) = go_back(&router, &id, "ask_revenue").await;
    assert_eq!(s, 200);
    let (s, state) = answer(&router, &id, FACT_REVENUE, "80000").await;
    assert_eq!(s, 200);

    let by_id: std::collections::HashMap<&str, &Value> = state["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| (n["id"].as_str().unwrap(), n))
        .collect();
    assert!(by_id.contains_key("route_vat:regular"));
    assert_eq!(by_id["explain_regular"]["kind"], "info");
    assert_eq!(by_id["explain_regular"]["status"], "answered");
    assert_eq!(state["current"]["fact"], FACT_NAME);
    assert_eq!(state["current"]["node_id"], "ask_name");
    assert_eq!(state["done"], false);

    let dormant: std::collections::HashMap<&str, &Value> = state["dormant"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| (n["id"].as_str().unwrap(), n))
        .collect();
    assert!(dormant.contains_key("route_vat:klein"));
    assert_eq!(dormant["route_vat:klein"]["status"], "dormant");
    assert_eq!(dormant["route_vat:klein"]["parent_id"], "ask_revenue");
    assert!(!dormant.contains_key("route_vat:regular"));
}

#[tokio::test]
async fn back_to_revenue_then_20k_restores_klein_from_memory() {
    let (router, id) = open_session().await;
    answer_until_revenue(&router, &id, "20000").await;
    go_back(&router, &id, "ask_revenue").await;
    answer(&router, &id, FACT_REVENUE, "80000").await;
    go_back(&router, &id, "ask_revenue").await;
    let (s, state) = answer(&router, &id, FACT_REVENUE, "20000").await;
    assert_eq!(s, 200);

    let ids: Vec<&str> = state["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&"route_vat:klein"));
    assert!(!ids.contains(&"route_vat:regular"));
    assert!(!ids.contains(&"explain_regular"));

    let commitment = state["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == "ask_commitment")
        .unwrap();
    assert_eq!(commitment["status"], "answered");
    assert_eq!(commitment["value"], "full_time");
    assert_eq!(state["current"]["fact"], FACT_VAT_OPTION);

    let dormant: std::collections::HashMap<&str, &Value> = state["dormant"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| (n["id"].as_str().unwrap(), n))
        .collect();
    assert_eq!(dormant["route_vat:regular"]["status"], "dormant");
    assert_eq!(dormant["route_vat:regular"]["parent_id"], "ask_revenue");
    assert_eq!(dormant["explain_regular"]["status"], "dormant");
    assert_eq!(dormant["explain_regular"]["parent_id"], "route_vat:regular");
}

#[tokio::test]
async fn documents_before_done_and_after_the_path() {
    let (router, id) = open_session().await;
    let (s, err) = documents(&router, &id).await;
    assert_eq!(s, 400);
    assert!(err["error"].as_str().unwrap().contains("Finish the questions"));

    answer_until_revenue(&router, &id, "20000").await;
    let (s, _) = documents(&router, &id).await;
    assert_eq!(s, 400);

    let (s, _) = answer(&router, &id, FACT_VAT_OPTION, "stay_exempt").await;
    assert_eq!(s, 200);
    let (s, _) = answer(&router, &id, FACT_NAME, "Ada Founder").await;
    assert_eq!(s, 200);
    let (s, reached) = answer(&router, &id, FACT_ADDRESS, "Street 1, Vienna").await;
    assert_eq!(s, 200);
    assert_eq!(reached["done"], true);
    assert_eq!(reached["current"]["node_id"], "checklist");
    assert_eq!(reached["documents"].as_array().unwrap().len(), 0);

    let (s, finished) = documents(&router, &id).await;
    assert_eq!(s, 200);
    assert_eq!(finished["done"], true);
    assert_eq!(finished["documents"].as_array().unwrap().len(), 1);
    assert_eq!(finished["documents"][0]["id"], "checklist");
    assert!(finished["documents"][0]["summary"]
        .as_str()
        .unwrap()
        .contains("GISA"));
}
