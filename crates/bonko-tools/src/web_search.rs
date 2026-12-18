//! `web_search`: search the web through a pluggable backend.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use rig_core::tool::{Tool, ToolContext, ToolErrorKind, ToolExecutionError};
use serde::{Deserialize, Serialize};
use serde_json::json;

/// One search hit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchResult {
    /// Page title.
    pub title: String,
    /// Page URL.
    pub url: String,
    /// Snippet or description.
    pub snippet: String,
}

/// Boxed future returned by [`SearchBackend::search`].
pub type SearchFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Vec<SearchResult>, WebSearchError>> + Send + 'a>>;

/// A web search provider. [`TavilySearch`] is the default; [`BraveSearch`] is also built in.
/// Implement it to use another provider.
pub trait SearchBackend: Send + Sync {
    /// Search for `query`, returning at most `count` results.
    fn search<'a>(&'a self, query: &'a str, count: usize) -> SearchFuture<'a>;
}

/// Why a search failed.
#[derive(Debug, thiserror::Error)]
pub enum WebSearchError {
    /// The API key environment variable is not set.
    #[error("environment variable {0} is not set")]
    MissingKey(&'static str),
    /// The request failed.
    #[error("search request failed: {0}")]
    Http(String),
    /// The provider answered with an error status.
    #[error("search provider returned HTTP {status}: {body}")]
    Status {
        /// HTTP status code.
        status: u16,
        /// Start of the response body.
        body: String,
    },
}

/// The Tavily Search API (<https://api.tavily.com>), the default backend.
#[derive(Clone)]
pub struct TavilySearch {
    api_key: String,
    client: reqwest::Client,
    endpoint: String,
}

impl std::fmt::Debug for TavilySearch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TavilySearch")
            .field("endpoint", &self.endpoint)
            .finish_non_exhaustive()
    }
}

impl TavilySearch {
    /// Environment variable [`from_env`](Self::from_env) reads.
    pub const KEY_ENV: &'static str = "TAVILY_API_KEY";

    /// A client with `api_key`.
    pub fn new(api_key: impl Into<String>) -> Self {
        Self {
            api_key: api_key.into(),
            client: reqwest::Client::new(),
            endpoint: "https://api.tavily.com/search".to_owned(),
        }
    }

    /// A client with the key from `TAVILY_API_KEY`.
    pub fn from_env() -> Result<Self, WebSearchError> {
        std::env::var(Self::KEY_ENV)
            .map(Self::new)
            .map_err(|_| WebSearchError::MissingKey(Self::KEY_ENV))
    }

    /// Send requests to another endpoint, for tests or a proxy.
    pub fn with_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.endpoint = endpoint.into();
        self
    }
}

#[derive(Deserialize)]
struct TavilyResponse {
    #[serde(default)]
    results: Vec<TavilyHit>,
}

#[derive(Deserialize)]
struct TavilyHit {
    title: String,
    url: String,
    #[serde(default)]
    content: String,
}

impl SearchBackend for TavilySearch {
    fn search<'a>(&'a self, query: &'a str, count: usize) -> SearchFuture<'a> {
        Box::pin(async move {
            let response = self
                .client
                .post(&self.endpoint)
                .bearer_auth(&self.api_key)
                .json(&json!({ "query": query, "max_results": count }))
                .send()
                .await
                .map_err(|e| WebSearchError::Http(e.to_string()))?;
            let status = response.status();
            if !status.is_success() {
                let body = response.text().await.unwrap_or_default();
                return Err(WebSearchError::Status {
                    status: status.as_u16(),
                    body: crate::truncate(body, 500),
                });
            }
            let parsed: TavilyResponse = response
                .json()
                .await
                .map_err(|e| WebSearchError::Http(e.to_string()))?;
            Ok(parsed
                .results
                .into_iter()
                .take(count)
                .map(|h| SearchResult {
                    title: h.title,
                    url: h.url,
                    snippet: h.content,
                })
                .collect())
        })
    }
}

/// The Brave Search API (<https://api.search.brave.com>).
#[derive(Clone)]
pub struct BraveSearch {
    api_key: String,
    client: reqwest::Client,
    endpoint: String,
}

impl std::fmt::Debug for BraveSearch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BraveSearch")
            .field("endpoint", &self.endpoint)
            .finish_non_exhaustive()
    }
}

impl BraveSearch {
    /// Environment variable [`from_env`](Self::from_env) reads.
    pub const KEY_ENV: &'static str = "BRAVE_SEARCH_API_KEY";

    /// A client with `api_key`.
    pub fn new(api_key: impl Into<String>) -> Self {
        Self {
            api_key: api_key.into(),
            client: reqwest::Client::new(),
            endpoint: "https://api.search.brave.com/res/v1/web/search".to_owned(),
        }
    }

    /// A client with the key from `BRAVE_SEARCH_API_KEY`.
    pub fn from_env() -> Result<Self, WebSearchError> {
        std::env::var(Self::KEY_ENV)
            .map(Self::new)
            .map_err(|_| WebSearchError::MissingKey(Self::KEY_ENV))
    }

    /// Send requests to another endpoint, for tests or a proxy.
    pub fn with_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.endpoint = endpoint.into();
        self
    }
}

#[derive(Deserialize)]
struct BraveResponse {
    #[serde(default)]
    web: Option<BraveWeb>,
}

#[derive(Deserialize)]
struct BraveWeb {
    #[serde(default)]
    results: Vec<BraveHit>,
}

#[derive(Deserialize)]
struct BraveHit {
    title: String,
    url: String,
    #[serde(default)]
    description: String,
}

impl SearchBackend for BraveSearch {
    fn search<'a>(&'a self, query: &'a str, count: usize) -> SearchFuture<'a> {
        Box::pin(async move {
            let response = self
                .client
                .get(&self.endpoint)
                .header("X-Subscription-Token", &self.api_key)
                .header("Accept", "application/json")
                .query(&[("q", query), ("count", &count.to_string())])
                .send()
                .await
                .map_err(|e| WebSearchError::Http(e.to_string()))?;
            let status = response.status();
            if !status.is_success() {
                let body = response.text().await.unwrap_or_default();
                return Err(WebSearchError::Status {
                    status: status.as_u16(),
                    body: crate::truncate(body, 500),
                });
            }
            let parsed: BraveResponse = response
                .json()
                .await
                .map_err(|e| WebSearchError::Http(e.to_string()))?;
            Ok(parsed
                .web
                .map(|w| w.results)
                .unwrap_or_default()
                .into_iter()
                .take(count)
                .map(|h| SearchResult {
                    title: h.title,
                    url: h.url,
                    snippet: strip_tags(&h.description),
                })
                .collect())
        })
    }
}

/// Brave marks matches with `<strong>`; drop simple tags from snippets.
fn strip_tags(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_tag = false;
    for c in text.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out
}

/// The `web_search` tool over any [`SearchBackend`].
#[derive(Clone)]
pub struct WebSearch {
    backend: Arc<dyn SearchBackend>,
}

impl std::fmt::Debug for WebSearch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebSearch").finish_non_exhaustive()
    }
}

impl WebSearch {
    /// Most results one call may ask for.
    pub const MAX_RESULTS: usize = 20;

    /// The tool over `backend`.
    pub fn new(backend: impl SearchBackend + 'static) -> Self {
        Self {
            backend: Arc::new(backend),
        }
    }

    /// The tool over the default backend, Tavily, keyed from `TAVILY_API_KEY`.
    pub fn from_env() -> Result<Self, WebSearchError> {
        Self::tavily_from_env()
    }

    /// The tool over Tavily Search, keyed from `TAVILY_API_KEY`.
    pub fn tavily_from_env() -> Result<Self, WebSearchError> {
        Ok(Self::new(TavilySearch::from_env()?))
    }

    /// The tool over Brave Search, keyed from `BRAVE_SEARCH_API_KEY`.
    pub fn brave_from_env() -> Result<Self, WebSearchError> {
        Ok(Self::new(BraveSearch::from_env()?))
    }
}

/// Arguments of `web_search`.
#[derive(Debug, Deserialize)]
pub struct WebSearchArgs {
    /// The search query.
    pub query: String,
    /// How many results to return (1–20, default 5).
    #[serde(default)]
    pub count: Option<usize>,
}

impl Tool for WebSearch {
    const NAME: &'static str = "web_search";
    type Args = WebSearchArgs;
    type Output = Vec<SearchResult>;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Search the web. Returns titles, URLs and snippets. To read a page in full, open its URL \
         with the browser tool."
            .to_owned()
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "What to search for." },
                "count": { "type": "integer", "minimum": 1, "maximum": Self::MAX_RESULTS, "description": "Number of results (default 5)." }
            },
            "required": ["query"]
        })
    }

    fn annotations(&self) -> rig_core::completion::ToolAnnotations {
        let mut a = crate::read_only();
        a.open_world_hint = Some(true);
        a
    }

    async fn call(
        &self,
        _ctx: &mut ToolContext,
        args: Self::Args,
    ) -> Result<Vec<SearchResult>, ToolExecutionError> {
        let count = args.count.unwrap_or(5).clamp(1, Self::MAX_RESULTS);
        Ok(self.backend.search(&args.query, count).await?)
    }
}

impl From<WebSearchError> for ToolExecutionError {
    fn from(e: WebSearchError) -> Self {
        let kind = match &e {
            WebSearchError::MissingKey(_) => ToolErrorKind::Provider,
            WebSearchError::Http(_) => ToolErrorKind::Network,
            WebSearchError::Status { status: 429, .. } => ToolErrorKind::RateLimited,
            WebSearchError::Status { .. } => ToolErrorKind::Provider,
        };
        ToolExecutionError::new(kind, e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixed;

    impl SearchBackend for Fixed {
        fn search<'a>(&'a self, query: &'a str, count: usize) -> SearchFuture<'a> {
            Box::pin(async move {
                Ok((0..count)
                    .map(|i| SearchResult {
                        title: format!("{query} {i}"),
                        url: format!("https://e.x/{i}"),
                        snippet: String::new(),
                    })
                    .collect())
            })
        }
    }

    #[tokio::test]
    async fn clamps_count_and_uses_backend() {
        let tool = WebSearch::new(Fixed);
        let args = serde_json::from_value(json!({ "query": "rust", "count": 99 })).unwrap();
        let out = tool.call(&mut ToolContext::default(), args).await.unwrap();
        assert_eq!(out.len(), WebSearch::MAX_RESULTS);
        assert_eq!(out[0].title, "rust 0");
    }

    #[test]
    fn strips_highlight_tags() {
        assert_eq!(strip_tags("a <strong>b</strong> c"), "a b c");
    }

    #[tokio::test]
    #[ignore = "calls the Tavily API; needs TAVILY_API_KEY"]
    async fn tavily_live() {
        let out = TavilySearch::from_env()
            .unwrap()
            .search("rust programming language", 3)
            .await
            .unwrap();
        assert!(!out.is_empty() && out.len() <= 3);
    }

    #[tokio::test]
    #[ignore = "calls the Brave API; needs BRAVE_SEARCH_API_KEY"]
    async fn brave_live() {
        let out = BraveSearch::from_env()
            .unwrap()
            .search("rust programming language", 3)
            .await
            .unwrap();
        assert!(!out.is_empty());
    }
}
