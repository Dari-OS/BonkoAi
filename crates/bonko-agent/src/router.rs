//! Picks the graph that fits what the user asks.
//!
//! A [`GraphRouter`] knows every graph's id, title and description. Given the
//! user's message, and the last exchange of the conversation if there is
//! one, one model call chooses a graph, keeps the current conversation, or
//! replies directly when no graph fits.
//!
//! ```no_run
//! use bonko_agent::router::{GraphRouter, Route, RouteRequest};
//! use std::collections::BTreeMap;
//!
//! use bonko_graph::Graph;
//!
//! # async fn run() -> Result<(), Box<dyn std::error::Error>> {
//! let graphs = BTreeMap::from([("hiring".to_owned(), Graph::from_path("hiring.json")?)]);
//! let router = GraphRouter::new(bonko_agent::default_model()?, &graphs);
//! let routed = router.route(&RouteRequest::new("I want to hire someone")).await?;
//! if let Route::Graph { id, .. } = routed.route {
//!     println!("open {id}");
//! }
//! # Ok(())
//! # }
//! ```

use std::sync::Arc;

use bonko_graph::Graph;
use rig_agent::completion::{StructuredOutputError, Usage};
use rig_agent::extractor::{Extractor, ExtractorBuilder};
use rig_core::DynModel;
use rig_core::operation::Completion;
use schemars::JsonSchema;
use serde::Deserialize;

/// The choice that keeps the current conversation.
pub const STAY: &str = "stay";

/// The choice that answers without a graph.
pub const NONE: &str = "none";

/// Longest part of the last answer the router is shown, in characters.
const MAX_LAST_ANSWER: usize = 1500;

const PREAMBLE: &str = "\
You route a message from a user of Bonko, an assistant for sole proprietors \
(Einzelunternehmen) in Austria, to the guided workflow (graph) that fits it.

Rules:
- Choose the graph whose description fits what the user wants to get done. \
Go by their goal, not by single words: someone who asks about SVS contributions \
during maternity leave needs the leave graph, not the annual duties graph.
- If a current conversation is shown and the new message continues it (it answers \
or asks about the last answer, adds facts, or asks about a detail of the same \
matter), choose `stay`. Choose another graph only when the user turns to a \
different matter that graph covers. Choose the current graph's id only to start \
it over.
- Choose `none` when no graph fits: a greeting, small talk, a question outside \
running a sole proprietorship in Austria, or a message too vague to tell. Then \
`message` is your reply to the user: short, in the user's language, saying what \
Bonko can help with or asking the one question that would tell which graph fits.
- Otherwise `message` is one short sentence for the user, in their language, \
saying what you will go through with them.
- Never invent a graph id: use only the ids listed, `stay` or `none`.";

/// What the model submits.
#[derive(Debug, Deserialize, JsonSchema)]
struct Decision {
    /// A graph id from the list, `stay` to keep the current conversation, or
    /// `none` when no graph fits.
    choice: String,
    /// For `none`: the reply to the user. Otherwise one short sentence for
    /// the user on what comes next.
    message: String,
}

/// One graph the router may choose.
#[derive(Debug, Clone)]
struct Offered {
    id: String,
    title: String,
    description: Option<String>,
}

/// Picks a graph for a message. Cheap to clone.
#[derive(Clone)]
pub struct GraphRouter {
    extractor: Arc<Extractor<Decision>>,
    graphs: Arc<Vec<Offered>>,
}

impl std::fmt::Debug for GraphRouter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let ids: Vec<&str> = self.graphs.iter().map(|g| g.id.as_str()).collect();
        f.debug_struct("GraphRouter").field("graphs", &ids).finish()
    }
}

/// The last exchange of the conversation the message comes in.
#[derive(Debug, Clone, Copy)]
pub struct Current<'a> {
    /// The graph the conversation walks; `None` if the router answered
    /// without one.
    pub graph: Option<&'a str>,
    /// The user's last message.
    pub message: &'a str,
    /// The last answer the user got.
    pub answer: &'a str,
}

/// What to route.
#[derive(Debug, Clone, Copy)]
pub struct RouteRequest<'a> {
    /// The user's new message.
    pub message: &'a str,
    /// Names of the documents attached to it.
    pub documents: &'a [String],
    /// The conversation so far, if any.
    pub current: Option<Current<'a>>,
    /// Graph ids not to choose.
    pub exclude: &'a [&'a str],
}

impl<'a> RouteRequest<'a> {
    /// A first message with no documents.
    pub fn new(message: &'a str) -> Self {
        Self {
            message,
            documents: &[],
            current: None,
            exclude: &[],
        }
    }
}

/// Where a message goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    /// Open graph `id` and send the message there.
    Graph {
        /// The graph's id.
        id: String,
        /// One sentence for the user on what comes next.
        reason: String,
    },
    /// Send the message to the current conversation.
    Stay,
    /// No graph fits: answer the user with `text`.
    Reply {
        /// The reply.
        text: String,
    },
}

/// A route and what it cost.
#[derive(Debug, Clone)]
pub struct Routed {
    /// Where the message goes.
    pub route: Route,
    /// Token usage of the routing call(s).
    pub usage: Usage,
}

/// Routing failed.
#[derive(Debug, thiserror::Error)]
pub enum RouteError {
    /// The model call failed or gave no usable decision.
    #[error("the model gave no routing decision: {0}")]
    Model(Box<StructuredOutputError>),
    /// The model chose something that is not on offer, twice.
    #[error("the model chose `{0}`, which is not a graph on offer")]
    Unknown(String),
}

impl GraphRouter {
    /// A router over `graphs` (id and graph) on `model`.
    pub fn new<'g>(
        model: impl Into<DynModel<Completion>>,
        graphs: impl IntoIterator<Item = (&'g String, &'g Graph)>,
    ) -> Self {
        let graphs = graphs
            .into_iter()
            .map(|(id, g)| Offered {
                id: id.clone(),
                title: g.title().to_owned(),
                description: g.description().map(str::to_owned),
            })
            .collect();
        let extractor = ExtractorBuilder::<Decision>::new(model)
            .append_preamble(PREAMBLE)
            .retries(1)
            .build();
        Self {
            extractor: Arc::new(extractor),
            graphs: Arc::new(graphs),
        }
    }

    /// The ids of the graphs it knows.
    pub fn graph_ids(&self) -> impl Iterator<Item = &str> {
        self.graphs.iter().map(|g| g.id.as_str())
    }

    /// Decide where `request`'s message goes. A choice that is not on offer
    /// is asked again once.
    pub async fn route(&self, request: &RouteRequest<'_>) -> Result<Routed, RouteError> {
        let offered: Vec<&Offered> = self
            .graphs
            .iter()
            .filter(|g| !request.exclude.contains(&g.id.as_str()))
            .collect();
        let prompt = render_request(&offered, request);
        let current = request.current.and_then(|c| c.graph);
        let mut usage = Usage::new();
        let mut note = String::new();
        let mut last = String::new();
        for _ in 0..2 {
            let reply = self
                .extractor
                .extract(format!("{prompt}{note}"))
                .await
                .map_err(|e| RouteError::Model(Box::new(e)))?;
            usage += reply.usage;
            let Decision { choice, message } = reply.output;
            let choice = choice.trim().trim_matches('`').to_owned();
            let route = if choice == NONE {
                Some(Route::Reply { text: message })
            } else if choice == STAY && current.is_some() {
                Some(Route::Stay)
            } else if current == Some(choice.as_str()) || offered.iter().any(|g| g.id == choice) {
                Some(Route::Graph {
                    id: choice.clone(),
                    reason: message,
                })
            } else {
                None
            };
            if let Some(route) = route {
                return Ok(Routed { route, usage });
            }
            let stay = if current.is_some() {
                format!(", `{STAY}`")
            } else {
                String::new()
            };
            note = format!(
                "\n\n`{choice}` is not on offer. Choose one of the graph ids listed{stay} or `{NONE}`."
            );
            last = choice;
        }
        Err(RouteError::Unknown(last))
    }
}

/// The message the router's model call gets.
fn render_request(offered: &[&Offered], request: &RouteRequest<'_>) -> String {
    let mut out = String::from("# Graphs\n\n");
    for g in offered {
        out.push_str(&format!("- `{}`: {}", g.id, g.title));
        if let Some(d) = &g.description {
            out.push_str(&format!(". {d}"));
        }
        out.push('\n');
    }
    if let Some(current) = request.current {
        out.push_str("\n# Current conversation\n\n");
        match current.graph {
            Some(id) => {
                let title = offered
                    .iter()
                    .find(|g| g.id == id)
                    .map_or("", |g| g.title.as_str());
                out.push_str(&format!("It walks graph `{id}` ({title}).\n"));
            }
            None => out.push_str("No graph is open; you answered without one.\n"),
        }
        out.push_str(&format!(
            "\nThe user's last message:\n{}\n\nThe last answer they got:\n{}\n",
            current.message,
            shorten(current.answer, MAX_LAST_ANSWER)
        ));
    }
    out.push_str(&format!(
        "\n# The user's new message\n\n{}\n",
        request.message
    ));
    if !request.documents.is_empty() {
        out.push_str(&format!(
            "\nAttached documents: {}\n",
            request.documents.join(", ")
        ));
    }
    out
}

/// `text` cut to `max` characters, marked if cut.
fn shorten(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{} […]", &text[..at]),
        None => text.to_owned(),
    }
}
