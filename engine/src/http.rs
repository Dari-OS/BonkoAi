//! Axum HTTP routes for the founding session engine.

use crate::graph::EngineError;
use crate::session::Session;
use crate::types::{AnswerBody, BackBody, CreateSession, ErrorBody, SessionState};
use axum::extract::{Path, State};
use axum::http::{HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tower_http::cors::{AllowOrigin, CorsLayer};

#[derive(Clone, Default)]
pub struct AppState {
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

pub fn app(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list([
            HeaderValue::from_static("http://localhost:5173"),
            HeaderValue::from_static("http://127.0.0.1:5173"),
        ]))
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers(tower_http::cors::Any);

    Router::new()
        .route("/v1/sessions", post(create_session))
        .route("/v1/sessions/{id}", get(get_session))
        .route("/v1/sessions/{id}/answers", post(post_answer))
        .route("/v1/sessions/{id}/back", post(post_back))
        .route("/v1/sessions/{id}/documents", post(post_documents))
        .layer(cors)
        .with_state(state)
}

async fn create_session(
    State(state): State<AppState>,
    Json(body): Json<CreateSession>,
) -> Json<SessionState> {
    let mut session = Session::open(body.room_name);
    let snapshot = session.snapshot();
    let id = session.session_id.clone();
    state
        .sessions
        .lock()
        .expect("session lock")
        .insert(id, session);
    Json(snapshot)
}

async fn get_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SessionState>, ApiError> {
    let mut sessions = state.sessions.lock().expect("session lock");
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| ApiError::not_found(&id))?;
    Ok(Json(session.snapshot()))
}

async fn post_answer(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<AnswerBody>,
) -> Result<Json<SessionState>, ApiError> {
    let mut sessions = state.sessions.lock().expect("session lock");
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| ApiError::not_found(&id))?;
    session
        .answer(&body.fact, &body.value)
        .map(Json)
        .map_err(ApiError::from)
}

async fn post_back(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<BackBody>,
) -> Result<Json<SessionState>, ApiError> {
    let mut sessions = state.sessions.lock().expect("session lock");
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| ApiError::not_found(&id))?;
    session
        .go_back(&body.node_id)
        .map(Json)
        .map_err(ApiError::from)
}

async fn post_documents(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SessionState>, ApiError> {
    let mut sessions = state.sessions.lock().expect("session lock");
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| ApiError::not_found(&id))?;
    session.documents().map(Json).map_err(ApiError::from)
}

pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn not_found(id: &str) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: format!("Unknown session '{id}'."),
        }
    }
}

impl From<EngineError> for ApiError {
    fn from(err: EngineError) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: err.message,
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(ErrorBody {
                error: self.message,
            }),
        )
            .into_response()
    }
}
