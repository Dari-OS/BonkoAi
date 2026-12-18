//! Step graphs for BonkoAi agents.
//!
//! A graph is a set of named steps. Each step says what the agent should do
//! (`instructions`), which tools it may use there (`tools`), and which steps
//! may follow it (`next`), each with a plain-language trigger (`when`) the
//! model reads to decide when to move on. A step with no `next` is terminal:
//! the run may end there.
//!
//! Graphs are written as JSON and checked when loaded:
//!
//! ```
//! use bonko_graph::Graph;
//!
//! let graph = Graph::from_json(r#"{
//!     "start": "research",
//!     "steps": {
//!         "research": {
//!             "title": "Research",
//!             "instructions": "Find three sources on the topic.",
//!             "tools": ["web_search"],
//!             "next": [{ "to": "write", "when": "You have three sources." }]
//!         },
//!         "write": {
//!             "title": "Write",
//!             "instructions": "Write the summary."
//!         }
//!     }
//! }"#).unwrap();
//!
//! let mut walk = graph.walk();
//! assert_eq!(walk.current_id(), "research");
//! walk.advance("write").unwrap();
//! assert!(walk.current().is_terminal());
//! ```

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::Path;

use serde::{Deserialize, Serialize};

/// A step graph as written in JSON. Load it with [`Graph::from_json`] or
/// [`Graph::from_path`], which validate it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GraphSpec {
    /// Short human-readable name of the whole graph.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// What the graph is for and when it fits, for picking a graph from
    /// what a user asks (see `bonko_agent::GraphRouter`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Id of the step the run starts at.
    pub start: String,
    /// Steps by id.
    pub steps: BTreeMap<String, Step>,
}

/// One step of the graph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    /// Short human-readable name.
    pub title: String,
    /// What the agent should do while at this step.
    pub instructions: String,
    /// Names of the tools the agent may use at this step. `None` allows all
    /// registered tools; an empty list allows none (besides moving on).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<String>>,
    /// Steps that may follow this one. Empty means the step is terminal.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub next: Vec<Transition>,
    /// Model calls the agent should need at this step. Past them it is told
    /// to move on and offered only the tools that leave the step; two calls
    /// later the run stops. `None` means no per-step limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_turns: Option<usize>,
}

impl Step {
    /// Whether the run may end at this step.
    pub fn is_terminal(&self) -> bool {
        self.next.is_empty()
    }

    /// The transition to `to`, if this step has one.
    pub fn transition_to(&self, to: &str) -> Option<&Transition> {
        self.next.iter().find(|t| t.to == to)
    }
}

/// An edge from one step to another.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Transition {
    /// Id of the step to move to.
    pub to: String,
    /// When to take this transition, in plain language for the model.
    pub when: String,
}

/// Why a graph failed to load.
#[derive(Debug, thiserror::Error)]
pub enum GraphError {
    /// The file could not be read.
    #[error("could not read graph file {path}: {source}")]
    Io {
        /// The file's path.
        path: String,
        /// The underlying error.
        source: std::io::Error,
    },
    /// The JSON is malformed or does not match the schema.
    #[error("invalid graph JSON: {0}")]
    Json(#[from] serde_json::Error),
    /// The graph has no steps.
    #[error("the graph has no steps")]
    Empty,
    /// `start` names a step that does not exist.
    #[error("start step `{0}` does not exist")]
    MissingStart(String),
    /// A step id is empty or contains whitespace.
    #[error("step id `{0}` must be non-empty and contain no whitespace")]
    InvalidId(String),
    /// A step's title or instructions are blank.
    #[error("step `{step}` has an empty {field}")]
    EmptyField {
        /// The step's id.
        step: String,
        /// `title` or `instructions`.
        field: &'static str,
    },
    /// A transition points to a step that does not exist.
    #[error("step `{step}` has a transition to unknown step `{to}`")]
    UnknownTarget {
        /// The step the transition leaves from.
        step: String,
        /// The missing target.
        to: String,
    },
    /// A step lists the same target twice.
    #[error("step `{step}` lists the transition to `{to}` more than once")]
    DuplicateTransition {
        /// The step the transitions leave from.
        step: String,
        /// The repeated target.
        to: String,
    },
    /// A transition has a blank `when`.
    #[error("step `{step}` has a transition to `{to}` with an empty `when`")]
    EmptyTrigger {
        /// The step the transition leaves from.
        step: String,
        /// The transition's target.
        to: String,
    },
    /// A step's `max_turns` is zero.
    #[error("step `{0}` has max_turns 0; omit it for no limit")]
    ZeroMaxTurns(String),
    /// Steps that cannot be reached from `start`.
    #[error("steps not reachable from the start step: {}", .0.join(", "))]
    Unreachable(Vec<String>),
    /// Steps from which no terminal step can be reached, so a run that
    /// enters them could never finish.
    #[error("steps that can never reach a terminal step: {}", .0.join(", "))]
    DeadEnd(Vec<String>),
}

/// A validated step graph.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Graph {
    spec: GraphSpec,
}

impl Graph {
    /// Parse and validate a graph from JSON text.
    pub fn from_json(json: &str) -> Result<Self, GraphError> {
        Self::new(serde_json::from_str(json)?)
    }

    /// Read, parse and validate a graph from a JSON file.
    pub fn from_path(path: impl AsRef<Path>) -> Result<Self, GraphError> {
        let path = path.as_ref();
        let text = std::fs::read_to_string(path).map_err(|source| GraphError::Io {
            path: path.display().to_string(),
            source,
        })?;
        Self::from_json(&text)
    }

    /// Validate a graph built in code.
    pub fn new(spec: GraphSpec) -> Result<Self, GraphError> {
        validate(&spec)?;
        Ok(Self { spec })
    }

    /// The graph's title, or else its start step's title.
    pub fn title(&self) -> &str {
        match &self.spec.title {
            Some(title) => title,
            None => self.step(self.start()).map_or("", |s| s.title.as_str()),
        }
    }

    /// What the graph is for, if it says.
    pub fn description(&self) -> Option<&str> {
        self.spec.description.as_deref()
    }

    /// The id of the start step.
    pub fn start(&self) -> &str {
        &self.spec.start
    }

    /// The step with id `id`.
    pub fn step(&self, id: &str) -> Option<&Step> {
        self.spec.steps.get(id)
    }

    /// All steps by id.
    pub fn steps(&self) -> &BTreeMap<String, Step> {
        &self.spec.steps
    }

    /// The graph as written.
    pub fn spec(&self) -> &GraphSpec {
        &self.spec
    }

    /// Every tool name any step allows, for checking against the registered
    /// tools.
    pub fn referenced_tools(&self) -> BTreeSet<&str> {
        self.spec
            .steps
            .values()
            .filter_map(|s| s.tools.as_ref())
            .flatten()
            .map(String::as_str)
            .collect()
    }

    /// A fresh walk positioned at the start step.
    pub fn walk(&self) -> Walk {
        Walk {
            graph: self.clone(),
            current: self.spec.start.clone(),
            path: vec![self.spec.start.clone()],
            turns_in_step: 0,
        }
    }

    /// A walk that continues an earlier one: positioned at the last step of
    /// `path`, with `path` as the steps visited so far. An empty `path` gives
    /// a fresh walk. Fails if `path` names a step this graph does not have.
    pub fn resume(&self, path: &[String]) -> Result<Walk, TransitionError> {
        let Some(last) = path.last() else {
            return Ok(self.walk());
        };
        if let Some(unknown) = path.iter().find(|id| !self.spec.steps.contains_key(*id)) {
            return Err(self.unknown_step(unknown));
        }
        Ok(Walk {
            graph: self.clone(),
            current: last.clone(),
            path: path.to_vec(),
            turns_in_step: 0,
        })
    }

    fn unknown_step(&self, to: &str) -> TransitionError {
        TransitionError::UnknownStep {
            to: to.to_owned(),
            known: self.spec.steps.keys().cloned().collect(),
        }
    }
}

fn validate(spec: &GraphSpec) -> Result<(), GraphError> {
    if spec.steps.is_empty() {
        return Err(GraphError::Empty);
    }
    if !spec.steps.contains_key(&spec.start) {
        return Err(GraphError::MissingStart(spec.start.clone()));
    }

    for (id, step) in &spec.steps {
        if id.is_empty() || id.chars().any(char::is_whitespace) {
            return Err(GraphError::InvalidId(id.clone()));
        }
        if step.title.trim().is_empty() {
            return Err(GraphError::EmptyField {
                step: id.clone(),
                field: "title",
            });
        }
        if step.instructions.trim().is_empty() {
            return Err(GraphError::EmptyField {
                step: id.clone(),
                field: "instructions",
            });
        }
        if step.max_turns == Some(0) {
            return Err(GraphError::ZeroMaxTurns(id.clone()));
        }
        let mut seen = BTreeSet::new();
        for t in &step.next {
            if !spec.steps.contains_key(&t.to) {
                return Err(GraphError::UnknownTarget {
                    step: id.clone(),
                    to: t.to.clone(),
                });
            }
            if !seen.insert(t.to.as_str()) {
                return Err(GraphError::DuplicateTransition {
                    step: id.clone(),
                    to: t.to.clone(),
                });
            }
            if t.when.trim().is_empty() {
                return Err(GraphError::EmptyTrigger {
                    step: id.clone(),
                    to: t.to.clone(),
                });
            }
        }
    }

    // Forward reachability from the start.
    let reachable = reach(&spec.start, |id| {
        spec.steps[id].next.iter().map(|t| t.to.as_str()).collect()
    });
    let unreachable: Vec<String> = spec
        .steps
        .keys()
        .filter(|id| !reachable.contains(id.as_str()))
        .cloned()
        .collect();
    if !unreachable.is_empty() {
        return Err(GraphError::Unreachable(unreachable));
    }

    // Backward reachability from every terminal step: a step that no
    // terminal can be reached from would trap the run.
    let mut incoming: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for (id, step) in &spec.steps {
        for t in &step.next {
            incoming.entry(t.to.as_str()).or_default().push(id.as_str());
        }
    }
    let mut can_finish = BTreeSet::new();
    for (id, step) in &spec.steps {
        if step.is_terminal() {
            can_finish.extend(reach(id, |s| incoming.get(s).cloned().unwrap_or_default()));
        }
    }
    let dead: Vec<String> = spec
        .steps
        .keys()
        .filter(|id| !can_finish.contains(id.as_str()))
        .cloned()
        .collect();
    if !dead.is_empty() {
        return Err(GraphError::DeadEnd(dead));
    }
    Ok(())
}

/// Every node reachable from `from` (including it) along `edges`.
fn reach<'a>(from: &'a str, edges: impl Fn(&'a str) -> Vec<&'a str>) -> BTreeSet<&'a str> {
    let mut seen = BTreeSet::from([from]);
    let mut queue = VecDeque::from([from]);
    while let Some(id) = queue.pop_front() {
        for next in edges(id) {
            if seen.insert(next) {
                queue.push_back(next);
            }
        }
    }
    seen
}

/// Why a move was refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TransitionError {
    /// The current step is terminal: there is nowhere to go.
    #[error("step `{from}` is a final step; it has no next steps. Give your final answer instead.")]
    Terminal {
        /// The current step.
        from: String,
    },
    /// `to` is not one of the current step's next steps.
    #[error("`{to}` is not a next step of `{from}`. Valid next steps: {}", .allowed.join(", "))]
    NotAllowed {
        /// The current step.
        from: String,
        /// The requested step.
        to: String,
        /// The current step's next steps.
        allowed: Vec<String>,
    },
    /// `to` is not a step of the graph.
    #[error("`{to}` is not a step of this graph. Steps: {}", .known.join(", "))]
    UnknownStep {
        /// The requested step.
        to: String,
        /// Every step id of the graph.
        known: Vec<String>,
    },
}

/// A run's position in a graph: the current step and the steps visited.
/// Revisiting a step is allowed whenever the graph has an edge back to it.
#[derive(Debug, Clone)]
pub struct Walk {
    graph: Graph,
    current: String,
    path: Vec<String>,
    turns_in_step: usize,
}

impl Walk {
    /// The graph being walked.
    pub fn graph(&self) -> &Graph {
        &self.graph
    }

    /// The current step's id.
    pub fn current_id(&self) -> &str {
        &self.current
    }

    /// The current step.
    pub fn current(&self) -> &Step {
        // Validation guarantees every id the walk can hold exists.
        &self.graph.spec.steps[&self.current]
    }

    /// Every step visited so far, in order, starting with the start step.
    pub fn path(&self) -> &[String] {
        &self.path
    }

    /// Model calls spent at the current step so far.
    pub fn turns_in_step(&self) -> usize {
        self.turns_in_step
    }

    /// Record one model call at the current step and return the new count.
    pub fn record_turn(&mut self) -> usize {
        self.turns_in_step += 1;
        self.turns_in_step
    }

    /// Move to `to` if the current step allows it.
    pub fn advance(&mut self, to: &str) -> Result<&Step, TransitionError> {
        let step = self.current();
        if step.is_terminal() {
            return Err(TransitionError::Terminal {
                from: self.current.clone(),
            });
        }
        if step.transition_to(to).is_none() {
            return Err(TransitionError::NotAllowed {
                from: self.current.clone(),
                to: to.to_owned(),
                allowed: step.next.iter().map(|t| t.to.clone()).collect(),
            });
        }
        self.current = to.to_owned();
        self.path.push(self.current.clone());
        self.turns_in_step = 0;
        Ok(self.current())
    }

    /// Jump to any step of the graph, whether or not an edge leads there.
    /// Used to take a finished run back into the graph for a follow-up.
    pub fn reenter(&mut self, to: &str) -> Result<&Step, TransitionError> {
        if self.graph.step(to).is_none() {
            return Err(self.graph.unknown_step(to));
        }
        self.current = to.to_owned();
        self.path.push(self.current.clone());
        self.turns_in_step = 0;
        Ok(self.current())
    }
}

#[cfg(test)]
mod tests;
