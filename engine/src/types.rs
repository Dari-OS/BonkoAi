//! SessionState JSON contract shared with the voice agent and web UI.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionState {
    pub session_id: String,
    pub done: bool,
    pub facts: serde_json::Map<String, Value>,
    pub current: Option<Step>,
    pub nodes: Vec<TreeNode>,
    pub dormant: Vec<TreeNode>,
    pub documents: Vec<Document>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Step {
    pub node_id: String,
    pub kind: String,
    pub title: String,
    pub say: String,
    pub fact: Option<String>,
    pub value_type: Option<String>,
    pub options: Option<Vec<OptionItem>>,
    pub previous_value: Option<Value>,
    pub help: String,
    pub sources: Vec<Source>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OptionItem {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Source {
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeNode {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub status: String,
    pub parent_id: Option<String>,
    pub fact: Option<String>,
    pub value: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Document {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateSession {
    pub room_name: String,
}

#[derive(Debug, Deserialize)]
pub struct AnswerBody {
    pub fact: String,
    pub value: String,
}

#[derive(Debug, Deserialize)]
pub struct BackBody {
    pub node_id: String,
}

#[derive(Debug, Serialize)]
pub struct ErrorBody {
    pub error: String,
}
