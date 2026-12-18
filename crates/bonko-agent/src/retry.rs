//! Retrying model calls that fail before the reply starts.
//!
//! A long run makes dozens of model calls; one dropped connection, 429 or
//! 5xx would otherwise end it. [`Retrying`] wraps a model's HTTP transport:
//! when a call fails with a retryable error (as
//! [`rig_core::ProviderError::is_retryable`] judges it) before the provider sent any
//! part of its reply, the same request is sent again after a pause, up to
//! [`RetryPolicy::attempts`] times in all. A reply that fails after it began
//! is not retried, since its first part has already been streamed.

use std::time::Duration;

use futures::StreamExt;
use rig_core::driver::{Exchange, Opening, Transport};
use rig_core::wire::{Body, Encoded, Wire};

/// How often and how patiently to retry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetryPolicy {
    /// Attempts in all, the first included. 1 never retries.
    pub attempts: u32,
    /// Pause before the first retry; doubled before each further one.
    pub first_delay: Duration,
    /// Longest pause, whatever the doubling gives.
    pub max_delay: Duration,
}

impl Default for RetryPolicy {
    /// Four attempts, waiting 2, 4 and 8 seconds between them.
    fn default() -> Self {
        Self {
            attempts: 4,
            first_delay: Duration::from_secs(2),
            max_delay: Duration::from_secs(30),
        }
    }
}

impl RetryPolicy {
    /// The pause before retry number `retry` (from 1).
    pub fn delay(&self, retry: u32) -> Duration {
        let factor = 2u32.saturating_pow(retry.saturating_sub(1));
        self.first_delay.saturating_mul(factor).min(self.max_delay)
    }
}

/// A transport that sends a failed request again; see the module docs.
#[derive(Clone)]
pub struct Retrying<T> {
    inner: T,
    policy: RetryPolicy,
}

impl<T> Retrying<T> {
    /// `inner` with `policy`.
    pub fn new(inner: T, policy: RetryPolicy) -> Self {
        Self { inner, policy }
    }
}

/// A copy of `payload` to send again, unless its body cannot be copied (a
/// multipart form, which completions never use).
fn copy(payload: &Encoded) -> Option<Encoded> {
    let body = match payload.request.body() {
        Body::Bytes(bytes) => Body::Bytes(bytes.clone()),
        Body::Multipart(_) => return None,
    };
    let mut request = http::Request::new(body);
    *request.method_mut() = payload.request.method().clone();
    *request.uri_mut() = payload.request.uri().clone();
    *request.version_mut() = payload.request.version();
    *request.headers_mut() = payload.request.headers().clone();
    let mut copy =
        Encoded::new(request, payload.framing).with_request_id_header(payload.request_id_header);
    if payload.relaxed_content_type {
        copy = copy.with_relaxed_content_type();
    }
    Some(copy)
}

impl<W, T> Transport<W> for Retrying<T>
where
    W: Wire<Payload = Encoded>,
    W::Frame: Send + 'static,
    T: Transport<W>,
{
    fn send(&self, payload: Encoded, exchange: Exchange) -> Opening<W::Frame> {
        let inner = self.inner.clone();
        let policy = self.policy;
        Opening::new(async move {
            let mut payload = payload;
            let mut attempt = 1;
            loop {
                let again = (attempt < policy.attempts)
                    .then(|| copy(&payload))
                    .flatten();
                let opened = inner.send(payload, exchange.clone()).await;
                let error = match opened {
                    Ok(opened) => {
                        // Look at the first frame: the HTTP transport reports
                        // a failed request (no connection, 429, 5xx) there.
                        let mut frames = None;
                        let opened = opened.map_frames(|f| {
                            frames = Some(f);
                            futures::stream::empty()
                        });
                        let mut frames = frames.expect("map_frames calls its closure");
                        match frames.next().await {
                            Some(Err(e)) if again.is_some() && e.is_retryable() => e,
                            first => {
                                return Ok(opened.map_frames(move |_| {
                                    futures::stream::iter(first).chain(frames)
                                }));
                            }
                        }
                    }
                    Err(e) if again.is_some() && e.is_retryable() => e,
                    Err(e) => return Err(e),
                };
                let delay = policy.delay(attempt);
                tracing::warn!(
                    "model call failed ({error}); attempt {} of {} in {delay:?}",
                    attempt + 1,
                    policy.attempts
                );
                tokio::time::sleep(delay).await;
                attempt += 1;
                payload = again.expect("checked above");
            }
        })
    }
}

/// Retries for a model built from a wire and a transport.
pub fn with_retries<W, T>(
    model: rig_core::Model<W, T>,
    policy: RetryPolicy,
) -> rig_core::Model<W, Retrying<T>> {
    rig_core::Model::new(model.wire, Retrying::new(model.transport, policy))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delays_double_up_to_the_cap() {
        let p = RetryPolicy::default();
        assert_eq!(p.delay(1), Duration::from_secs(2));
        assert_eq!(p.delay(2), Duration::from_secs(4));
        assert_eq!(p.delay(3), Duration::from_secs(8));
        assert_eq!(p.delay(10), Duration::from_secs(30));
    }

    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::http::StatusCode;
    use rig_core::providers::openai::OpenAIConfig;
    use rig_core::providers::xai;

    /// A stand-in for xAI that answers `statuses` in turn (the last one from
    /// then on); the number of requests it got.
    async fn provider(statuses: Vec<u16>) -> (String, Arc<AtomicUsize>) {
        let count = Arc::new(AtomicUsize::new(0));
        let seen = count.clone();
        let app = axum::Router::new().fallback(move || {
            let n = seen.fetch_add(1, Ordering::SeqCst);
            let status = statuses[n.min(statuses.len() - 1)];
            async move {
                (
                    StatusCode::from_u16(status).unwrap(),
                    [("content-type", "application/json")],
                    r#"{"error":"scripted"}"#,
                )
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{addr}"), count)
    }

    async fn run_against(url: &str) -> String {
        let policy = RetryPolicy {
            attempts: 4,
            first_delay: Duration::from_millis(5),
            max_delay: Duration::from_millis(20),
        };
        let client = OpenAIConfig::with_key(&xai::DIALECT, "test-key")
            .with_base_url(url)
            .client();
        let model = with_retries(client.completion("grok-test"), policy);
        let graph = bonko_graph::Graph::from_json(
            r#"{ "start": "a", "steps": { "a": { "title": "A", "instructions": "Answer." } } }"#,
        )
        .unwrap();
        let agent = crate::GraphAgent::builder(model, graph).build().unwrap();
        agent.run("hi").await.unwrap_err().to_string()
    }

    #[tokio::test]
    async fn retries_server_errors_then_stops_at_a_refusal() {
        let (url, count) = provider(vec![503, 429, 401]).await;
        let err = run_against(&url).await;
        assert_eq!(count.load(Ordering::SeqCst), 3, "{err}");
        assert!(err.contains("401"), "{err}");
    }

    #[tokio::test]
    async fn gives_up_after_the_last_attempt() {
        let (url, count) = provider(vec![503]).await;
        let err = run_against(&url).await;
        assert_eq!(count.load(Ordering::SeqCst), 4, "{err}");
    }

    #[tokio::test]
    async fn a_refusal_is_not_retried() {
        let (url, count) = provider(vec![400]).await;
        run_against(&url).await;
        assert_eq!(count.load(Ordering::SeqCst), 1);
    }
}
