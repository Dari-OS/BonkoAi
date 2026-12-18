use bonkoai_engine::{app, AppState};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() {
    let listener = TcpListener::bind("127.0.0.1:8787")
        .await
        .expect("bind 127.0.0.1:8787");
    eprintln!("bonkoai-engine listening on http://127.0.0.1:8787");
    axum::serve(listener, app(AppState::default()))
        .await
        .expect("serve");
}
