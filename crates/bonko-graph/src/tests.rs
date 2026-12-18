use super::*;
use serde_json::json;

fn load(value: serde_json::Value) -> Result<Graph, GraphError> {
    Graph::from_json(&value.to_string())
}

fn step(next: &[&str]) -> serde_json::Value {
    json!({
        "title": "T",
        "instructions": "Do it.",
        "next": next.iter().map(|to| json!({ "to": to, "when": "ready" })).collect::<Vec<_>>(),
    })
}

fn linear() -> Graph {
    load(json!({ "start": "a", "steps": { "a": step(&["b"]), "b": step(&["c", "a"]), "c": step(&[]) } }))
        .unwrap()
}

#[test]
fn loads_valid_graph() {
    let g = linear();
    assert_eq!(g.start(), "a");
    assert_eq!(g.steps().len(), 3);
    assert!(g.step("c").unwrap().is_terminal());
}

#[test]
fn rejects_unknown_fields() {
    let mut s = step(&[]);
    s["instruction"] = json!("typo");
    assert!(matches!(
        load(json!({ "start": "a", "steps": { "a": s } })),
        Err(GraphError::Json(_))
    ));
}

#[test]
fn rejects_empty_graph() {
    assert!(matches!(
        load(json!({ "start": "a", "steps": {} })),
        Err(GraphError::Empty)
    ));
}

#[test]
fn rejects_missing_start() {
    let err = load(json!({ "start": "x", "steps": { "a": step(&[]) } })).unwrap_err();
    assert!(matches!(err, GraphError::MissingStart(id) if id == "x"));
}

#[test]
fn rejects_bad_id() {
    let err = load(json!({ "start": "a b", "steps": { "a b": step(&[]) } })).unwrap_err();
    assert!(matches!(err, GraphError::InvalidId(_)));
}

#[test]
fn rejects_blank_instructions() {
    let mut s = step(&[]);
    s["instructions"] = json!("  ");
    let err = load(json!({ "start": "a", "steps": { "a": s } })).unwrap_err();
    assert!(matches!(
        err,
        GraphError::EmptyField {
            field: "instructions",
            ..
        }
    ));
}

#[test]
fn rejects_unknown_target() {
    let err = load(json!({ "start": "a", "steps": { "a": step(&["nope"]) } })).unwrap_err();
    assert!(matches!(err, GraphError::UnknownTarget { to, .. } if to == "nope"));
}

#[test]
fn rejects_duplicate_transition() {
    let err = load(json!({ "start": "a", "steps": { "a": step(&["b", "b"]), "b": step(&[]) } }))
        .unwrap_err();
    assert!(matches!(err, GraphError::DuplicateTransition { .. }));
}

#[test]
fn rejects_empty_trigger() {
    let mut s = step(&["b"]);
    s["next"][0]["when"] = json!("");
    let err = load(json!({ "start": "a", "steps": { "a": s, "b": step(&[]) } })).unwrap_err();
    assert!(matches!(err, GraphError::EmptyTrigger { .. }));
}

#[test]
fn rejects_zero_max_turns() {
    let mut s = step(&[]);
    s["max_turns"] = json!(0);
    let err = load(json!({ "start": "a", "steps": { "a": s } })).unwrap_err();
    assert!(matches!(err, GraphError::ZeroMaxTurns(_)));
}

#[test]
fn rejects_unreachable_steps() {
    let err = load(json!({ "start": "a", "steps": { "a": step(&[]), "orphan": step(&[]) } }))
        .unwrap_err();
    assert!(matches!(err, GraphError::Unreachable(ids) if ids == ["orphan"]));
}

#[test]
fn rejects_dead_end_loop() {
    // b and c only loop into each other, so a run entering them never ends.
    let err = load(json!({
        "start": "a",
        "steps": { "a": step(&["b", "done"]), "b": step(&["c"]), "c": step(&["b"]), "done": step(&[]) }
    }))
    .unwrap_err();
    assert!(matches!(err, GraphError::DeadEnd(ids) if ids == ["b", "c"]));
}

#[test]
fn allows_loops_that_can_finish() {
    linear(); // b -> a is a loop, but b -> c finishes.
}

#[test]
fn walk_follows_edges_and_records_path() {
    let g = linear();
    let mut w = g.walk();
    w.record_turn();
    w.advance("b").unwrap();
    assert_eq!(
        w.turns_in_step(),
        0,
        "entering a step resets its turn count"
    );
    w.advance("a").unwrap();
    w.advance("b").unwrap();
    w.advance("c").unwrap();
    assert_eq!(w.path(), ["a", "b", "a", "b", "c"]);
}

#[test]
fn walk_refuses_non_edges() {
    let g = linear();
    let mut w = g.walk();
    let err = w.advance("c").unwrap_err();
    assert_eq!(
        err,
        TransitionError::NotAllowed {
            from: "a".into(),
            to: "c".into(),
            allowed: vec!["b".into()]
        }
    );
    assert_eq!(
        w.current_id(),
        "a",
        "a refused move leaves the walk in place"
    );
}

#[test]
fn walk_refuses_leaving_terminal() {
    let g = linear();
    let mut w = g.walk();
    w.advance("b").unwrap();
    w.advance("c").unwrap();
    assert!(matches!(
        w.advance("a"),
        Err(TransitionError::Terminal { .. })
    ));
}

#[test]
fn referenced_tools_collects_allow_lists() {
    let mut a = step(&["b"]);
    a["tools"] = json!(["web_search", "read_file"]);
    let mut b = step(&[]);
    b["tools"] = json!(["run_js"]);
    let g = load(json!({ "start": "a", "steps": { "a": a, "b": b } })).unwrap();
    assert_eq!(
        g.referenced_tools().into_iter().collect::<Vec<_>>(),
        ["read_file", "run_js", "web_search"]
    );
}

#[test]
fn spec_round_trips() {
    let g = linear();
    let again = Graph::from_json(&serde_json::to_string(g.spec()).unwrap()).unwrap();
    assert_eq!(g, again);
}

#[test]
fn reenter_jumps_to_any_step() {
    let g = linear();
    let mut w = g.walk();
    w.advance("b").unwrap();
    w.advance("c").unwrap();
    w.record_turn();
    w.reenter("a").unwrap();
    assert_eq!(w.current_id(), "a");
    assert_eq!(w.path(), ["a", "b", "c", "a"]);
    assert_eq!(w.turns_in_step(), 0);
}

#[test]
fn reenter_refuses_unknown_step() {
    let g = linear();
    let mut w = g.walk();
    let err = w.reenter("zzz").unwrap_err();
    assert_eq!(
        err.to_string(),
        "`zzz` is not a step of this graph. Steps: a, b, c"
    );
    assert_eq!(w.path(), ["a"]);
}

#[test]
fn resume_continues_a_path() {
    let g = linear();
    let path = ["a", "b", "c"].map(String::from);
    let w = g.resume(&path).unwrap();
    assert_eq!(w.current_id(), "c");
    assert_eq!(w.path(), path);
    assert_eq!(g.resume(&[]).unwrap().path(), ["a"]);
    assert!(matches!(
        g.resume(&["a".to_owned(), "nope".to_owned()]),
        Err(TransitionError::UnknownStep { .. })
    ));
}

#[test]
fn title_and_description_are_optional() {
    let step = r#""steps": { "s": { "title": "Start here", "instructions": "Go." } }"#;
    let plain = Graph::from_json(&format!(r#"{{ "start": "s", {step} }}"#)).unwrap();
    assert_eq!(plain.title(), "Start here");
    assert_eq!(plain.description(), None);
    let described = Graph::from_json(&format!(
        r#"{{ "title": "Hiring", "description": "The first employee.", "start": "s", {step} }}"#
    ))
    .unwrap();
    assert_eq!(described.title(), "Hiring");
    assert_eq!(described.description(), Some("The first employee."));
    // Written back as read; absent fields stay absent.
    let json = serde_json::to_value(plain.spec()).unwrap();
    assert!(json.get("title").is_none() && json.get("description").is_none());
}
