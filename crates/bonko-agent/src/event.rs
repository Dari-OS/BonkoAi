//! Progress events of a streamed run.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Longest tool output an event carries, in bytes; longer output is cut.
pub const MAX_TOOL_OUTPUT: usize = 4096;

/// Something that happened during a run, in order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RunEvent {
    /// The run is now at step `id`: at the start, and after every
    /// `next_step` or `reenter_step` that moved it.
    Step {
        /// The step's id.
        id: String,
        /// The step's title.
        title: String,
        /// Every step visited, ending with this one.
        path: Vec<String>,
    },
    /// The model wrote text. Text of a turn that a `retry` follows was
    /// rejected and should be discarded.
    TextDelta {
        /// The new fragment.
        text: String,
    },
    /// A tool call starts.
    ToolStart {
        /// The call's id, repeated on its `tool_end`.
        id: String,
        /// The tool.
        name: String,
        /// The arguments the model gave.
        args: Value,
    },
    /// A tool call finished.
    ToolEnd {
        /// The call's id.
        id: String,
        /// The tool.
        name: String,
        /// `false` when the tool failed or refused; `output` says why.
        ok: bool,
        /// The output as text, cut to [`MAX_TOOL_OUTPUT`] bytes.
        output: String,
        /// Whether `output` was cut.
        truncated: bool,
    },
    /// The model's turn `turn` was sent back (for example, an answer before
    /// a final step); its text was provisional.
    Retry {
        /// One-based model-call index of the rejected turn.
        turn: usize,
    },
}

/// `text` cut to at most `max` bytes on a char boundary, and whether it was cut.
pub(crate) fn truncate(mut text: String, max: usize) -> (String, bool) {
    if text.len() <= max {
        return (text, false);
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    (text, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_with_type_tag() {
        let e = RunEvent::TextDelta { text: "hi".into() };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({ "type": "text_delta", "text": "hi" })
        );
    }

    #[test]
    fn truncates_on_char_boundary() {
        assert_eq!(truncate("äää".into(), 3), ("ä".into(), true));
        assert_eq!(truncate("abc".into(), 3), ("abc".into(), false));
    }
}
