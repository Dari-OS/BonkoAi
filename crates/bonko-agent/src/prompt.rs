//! The text the model sees about the graph.

use std::collections::{BTreeSet, VecDeque};

use bonko_graph::{Graph, Walk};

use crate::{ASK_USER, NEXT_STEP, REENTER_STEP};

/// Default system prompt placed before the step section.
pub const DEFAULT_PREAMBLE: &str = "\
You work through a task as a sequence of steps. The section `Current step` below tells you \
which step you are at and what to do there, and lists the steps that may follow it with the \
condition for taking each one. Do the current step's work with the tools available, then move \
on by calling the `next_step` tool as soon as one condition is met. Only the tools for the \
current step are available. When a step cannot go on without something only the user knows \
(a fact about them, a decision, a document), call `ask_user` with one clear question: the task \
pauses and continues at the same step with their answer. When you reach a final step, finish \
its work and give your final answer as plain text.";

/// The per-turn section describing where the run is in the graph.
pub fn render_step(walk: &Walk) -> String {
    let id = walk.current_id();
    let step = walk.current();
    let mut out = format!(
        "# Current step: `{id}` ({})\n\n{}\n",
        step.title,
        step.instructions.trim()
    );

    if step.is_terminal() {
        out.push_str(
            "\nThis is a final step: there is no next step. When its work is done, reply with \
             your final answer as plain text.\n",
        );
    } else {
        out.push_str("\n## Next steps\n\n");
        for t in &step.next {
            let title = walk
                .graph()
                .step(&t.to)
                .map(|s| s.title.as_str())
                .unwrap_or("");
            out.push_str(&format!(
                "- `{}` ({title}): take it when {}\n",
                t.to,
                t.when.trim()
            ));
        }
        out.push_str(&format!(
            "\nWhen a condition is met, call `{NEXT_STEP}` with `to` set to that step's id. Do not \
             give a final answer before you reach a final step.\n"
        ));
    }

    if walk.path().len() > 1 {
        out.push_str(&format!("\nSteps so far: {}\n", walk.path().join(" → ")));
    }
    out
}

/// The note added to the current step while the run continues from the
/// user's answer to `question`.
pub fn render_answer(question: &str) -> String {
    format!(
        "## The user's answer\n\nAt this step you asked the user (with `{ASK_USER}`):\n\n> {}\n\n\
         Their latest message is the answer. Use it and continue this step. If it does not \
         answer the question, work with what it does say, or ask again.\n",
        question.trim().replace('\n', "\n> ")
    )
}

/// The note shown once a step has used its `max` model calls.
pub fn render_overrun(max: usize, terminal: bool) -> String {
    if terminal {
        format!(
            "## Time to finish\n\nThis step has used its {max} model calls. Give your final answer \
             now, as plain text, with what you have.\n"
        )
    } else {
        format!(
            "## Time to move on\n\nThis step has used its {max} model calls. Stop researching: \
             call `{NEXT_STEP}` now with the step that fits best on what you know, noting any \
             open point for later. Only if the choice depends on something only the user can \
             say, call `{ASK_USER}` instead.\n"
        )
    }
}

/// The note shown at a step an earlier run stopped at before it was done.
pub fn render_resumed(reason: &str) -> String {
    format!(
        "## Continuing after an interruption\n\nAn earlier attempt at this step stopped before it \
         was done ({}). What it found is in the conversation above. Continue this step from where \
         it stopped, without repeating work already done, and take the user's latest message \
         into account.\n",
        reason.trim()
    )
}

/// The section shown instead of the current step while a follow-up rests at
/// the final step the earlier work ended at.
pub fn render_followup(walk: &Walk) -> String {
    let id = walk.current_id();
    let mut out = format!(
        "# Follow-up\n\n\
         The task was finished at step `{id}` ({}). Steps so far: {}.\n\n\
         The user has sent a follow-up message. Decide how to handle it:\n\
         - If you can answer it from the conversation so far (a question about the result, \
         a clarification, a rewording), answer it directly as plain text without calling a tool.\n\
         - If it changes facts the earlier work relied on, or asks for work that was not done, \
         call `{REENTER_STEP}` with the id of the earliest step that has to be redone. You then \
         work through the steps from there as before, until a final step.\n\n\
         ## Steps\n\n",
        walk.current().title,
        walk.path().join(" → ")
    );
    for step_id in steps_in_order(walk.graph()) {
        let title = walk
            .graph()
            .step(step_id)
            .map(|s| s.title.as_str())
            .unwrap_or("");
        out.push_str(&format!("- `{step_id}` ({title})\n"));
    }
    out
}

/// Step ids in the order a walk from the start meets them (breadth first).
fn steps_in_order(graph: &Graph) -> Vec<&str> {
    let mut seen = BTreeSet::from([graph.start()]);
    let mut queue = VecDeque::from([graph.start()]);
    let mut order = Vec::new();
    while let Some(id) = queue.pop_front() {
        order.push(id);
        for t in graph
            .step(id)
            .map(|s| s.next.as_slice())
            .unwrap_or_default()
        {
            if seen.insert(t.to.as_str()) {
                queue.push_back(t.to.as_str());
            }
        }
    }
    order
}

#[cfg(test)]
mod tests {
    use super::*;
    use bonko_graph::Graph;

    fn graph() -> Graph {
        Graph::from_json(
            r#"{ "start": "a", "steps": {
                "a": { "title": "Gather", "instructions": "Collect facts.",
                       "next": [{ "to": "b", "when": "you have three facts" }] },
                "b": { "title": "Answer", "instructions": "Write it up." } } }"#,
        )
        .unwrap()
    }

    #[test]
    fn lists_next_steps_with_triggers() {
        let text = render_step(&graph().walk());
        assert!(text.contains("# Current step: `a` (Gather)"));
        assert!(text.contains("Collect facts."));
        assert!(text.contains("- `b` (Answer): take it when you have three facts"));
        assert!(text.contains("call `next_step`"));
    }

    #[test]
    fn marks_final_step_and_path() {
        let mut walk = graph().walk();
        walk.advance("b").unwrap();
        let text = render_step(&walk);
        assert!(text.contains("This is a final step"));
        assert!(!text.contains("## Next steps"));
        assert!(text.contains("Steps so far: a → b"));
    }

    #[test]
    fn followup_lists_steps_in_walk_order() {
        let mut walk = graph().walk();
        walk.advance("b").unwrap();
        let text = render_followup(&walk);
        assert!(text.contains("finished at step `b` (Answer)"));
        assert!(text.contains("Steps so far: a → b"));
        assert!(text.contains("call `reenter_step`"));
        let a = text.find("- `a` (Gather)").unwrap();
        let b = text.find("- `b` (Answer)").unwrap();
        assert!(a < b);
    }
}
