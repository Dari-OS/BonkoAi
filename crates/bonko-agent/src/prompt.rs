//! The text the model sees about the graph.

use bonko_graph::Walk;

use crate::NEXT_STEP;

/// Default system prompt placed before the step section.
pub const DEFAULT_PREAMBLE: &str = "\
You work through a task as a sequence of steps. The section `Current step` below tells you \
which step you are at and what to do there, and lists the steps that may follow it with the \
condition for taking each one. Do the current step's work with the tools available, then move \
on by calling the `next_step` tool as soon as one condition is met. Only the tools for the \
current step are available. When you reach a final step, finish its work and give your final \
answer as plain text.";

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
}
