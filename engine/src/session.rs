//! In-memory session engine with walk, backtracking, and dormant branches.

use crate::graph::{
    draft_documents, graph, parse_value, step_payload, EngineError, Node, Question, ROOT,
};
use crate::types::{Document, SessionState, TreeNode};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

pub struct Session {
    pub session_id: String,
    pub room_name: String,
    memory: HashMap<String, Value>,
    resume_at: Option<String>,
    last_active: Vec<TreeNode>,
    dormant: Vec<TreeNode>,
    documents: Vec<Document>,
    graph: HashMap<&'static str, Node>,
}

impl Session {
    pub fn open(room_name: String) -> Self {
        let session_id = format!("s_{}", &Uuid::new_v4().simple().to_string()[..8]);
        Self {
            session_id,
            room_name,
            memory: HashMap::new(),
            resume_at: None,
            last_active: Vec::new(),
            dormant: Vec::new(),
            documents: Vec::new(),
            graph: graph(),
        }
    }

    pub fn answer(&mut self, fact: &str, value: &str) -> Result<SessionState, EngineError> {
        let step = self.current_question();
        match step {
            Some(q) if q.fact == fact => {
                let parsed = parse_value(&q, value)?;
                self.memory.insert(fact.to_string(), parsed);
                if self.resume_at.as_deref() == Some(q.id) {
                    self.resume_at = None;
                }
                self.documents.clear();
                Ok(self.snapshot())
            }
            other => {
                let expected = other
                    .as_ref()
                    .map(|q| q.fact)
                    .unwrap_or("nothing");
                Err(EngineError::new(format!(
                    "The current question records fact '{expected}', not '{fact}'."
                )))
            }
        }
    }

    pub fn go_back(&mut self, node_id: &str) -> Result<SessionState, EngineError> {
        let questions: Vec<String> = self
            .last_active
            .iter()
            .filter(|n| n.kind == "question")
            .map(|n| n.id.clone())
            .collect();
        if !questions.iter().any(|id| id == node_id) {
            let listed = if questions.is_empty() {
                "(none yet)".to_string()
            } else {
                questions.join(", ")
            };
            return Err(EngineError::new(format!(
                "You can step back to one of: {listed}."
            )));
        }
        self.resume_at = Some(node_id.to_string());
        self.documents.clear();
        Ok(self.snapshot())
    }

    pub fn documents(&mut self) -> Result<SessionState, EngineError> {
        let state = self.snapshot();
        if !state.done {
            return Err(EngineError::new(
                "Finish the questions before preparing documents.",
            ));
        }
        self.documents = draft_documents(&state.facts);
        Ok(self.snapshot())
    }

    pub fn snapshot(&mut self) -> SessionState {
        let (active, current) = self.walk();
        let active_ids: HashSet<String> = active.iter().map(|n| n.id.clone()).collect();

        let mut dormant: Vec<TreeNode> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for node in self.last_active.iter().chain(self.dormant.iter()) {
            if active_ids.contains(&node.id) || seen.contains(&node.id) {
                continue;
            }
            let mut parked = node.clone();
            parked.status = "dormant".to_string();
            seen.insert(parked.id.clone());
            dormant.push(parked);
        }
        self.last_active = active.clone();
        self.dormant = dormant.clone();

        let (step, done) = match &current {
            None => (None, true),
            Some(node) => {
                let memory = match node {
                    Node::Question(_) => Some(&self.memory),
                    _ => None,
                };
                let step = step_payload(node, memory);
                let done = matches!(node, Node::Info(info) if info.next.is_none());
                (Some(step), done)
            }
        };

        let mut facts = serde_json::Map::new();
        for node in &active {
            if node.status == "answered" {
                if let (Some(fact), Some(value)) = (&node.fact, &node.value) {
                    facts.insert(fact.clone(), value.clone());
                }
            }
        }

        SessionState {
            session_id: self.session_id.clone(),
            done,
            facts,
            current: step,
            nodes: active,
            dormant,
            documents: self.documents.clone(),
        }
    }

    fn current_question(&self) -> Option<Question> {
        let (_active, current) = self.walk();
        match current {
            Some(Node::Question(q)) => Some(q),
            _ => None,
        }
    }

    fn walk(&self) -> (Vec<TreeNode>, Option<Node>) {
        let mut nodes: Vec<TreeNode> = Vec::new();
        let mut current_id: Option<&str> = Some(ROOT);
        let mut parent: Option<String> = None;

        while let Some(id) = current_id {
            let node = self
                .graph
                .get(id)
                .unwrap_or_else(|| panic!("unknown graph node {id}"));

            match node {
                Node::Decision(decision) => {
                    let facts = facts_so_far(&nodes);
                    let branch = decision
                        .branches
                        .iter()
                        .find(|b| (b.when)(&facts))
                        .expect("decision must have a matching branch");
                    let taken_id = format!("{}:{}", decision.id, branch.id);
                    nodes.push(TreeNode {
                        id: taken_id.clone(),
                        title: branch.title.to_string(),
                        kind: "decision".to_string(),
                        status: "answered".to_string(),
                        parent_id: parent.clone(),
                        fact: None,
                        value: Some(Value::String(branch.say.to_string())),
                    });
                    parent = Some(taken_id);
                    current_id = branch.next;
                }
                Node::Question(q) => {
                    let answered =
                        self.memory.contains_key(q.fact) && self.resume_at.as_deref() != Some(q.id);
                    let view = TreeNode {
                        id: q.id.to_string(),
                        title: q.title.to_string(),
                        kind: "question".to_string(),
                        status: if answered {
                            "answered".to_string()
                        } else {
                            "current".to_string()
                        },
                        parent_id: parent.clone(),
                        fact: Some(q.fact.to_string()),
                        value: self.memory.get(q.fact).cloned(),
                    };
                    nodes.push(view);
                    if !answered {
                        return (nodes, Some(Node::Question(q.clone())));
                    }
                    parent = Some(q.id.to_string());
                    current_id = q.next;
                }
                Node::Info(info) => {
                    let terminal = info.next.is_none();
                    let view = TreeNode {
                        id: info.id.to_string(),
                        title: info.title.to_string(),
                        kind: "info".to_string(),
                        status: if terminal {
                            "current".to_string()
                        } else {
                            "answered".to_string()
                        },
                        parent_id: parent.clone(),
                        fact: None,
                        value: None,
                    };
                    nodes.push(view);
                    if terminal {
                        return (nodes, Some(Node::Info(info.clone())));
                    }
                    parent = Some(info.id.to_string());
                    current_id = info.next;
                }
            }
        }
        (nodes, None)
    }
}

fn facts_so_far(nodes: &[TreeNode]) -> HashMap<String, Value> {
    let mut facts = HashMap::new();
    for node in nodes {
        if node.status == "answered" {
            if let (Some(fact), Some(value)) = (&node.fact, &node.value) {
                facts.insert(fact.clone(), value.clone());
            }
        }
    }
    facts
}
