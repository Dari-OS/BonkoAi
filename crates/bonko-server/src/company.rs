//! Facts about a user's company: what the user enters in a form, or what the
//! agent saves while it works through a graph with them. Every conversation
//! shows the saved facts to the model, so it need not ask for them again.

use std::fmt::Write as _;

use rig_core::tool::{Tool, ToolContext, ToolErrorKind, ToolExecutionError};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::accounts::{AccountError, Accounts, UserId};

/// Name of the tool that saves company facts.
pub const UPDATE_COMPANY_PROFILE: &str = "update_company_profile";

/// Most bytes of a text field; `notes` may hold [`MAX_NOTES`].
pub const MAX_FIELD: usize = 300;

/// Most bytes of `notes`.
pub const MAX_NOTES: usize = 4000;

/// What is known about a user's company. Every field is optional; `null`
/// means unknown.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CompanyProfile {
    /// Business name (Firmenwortlaut).
    pub name: Option<String>,
    /// The owner's full name.
    pub owner: Option<String>,
    /// Legal form, such as `Einzelunternehmen`, `e.U.`, `OG` or `GmbH`.
    pub legal_form: Option<String>,
    /// Where the company stands.
    pub stage: Option<Stage>,
    /// What the business does.
    pub activity: Option<String>,
    /// Wording of the trade licence (Gewerbewortlaut).
    pub trade: Option<String>,
    /// Kind of activity: free or regulated trade, Neue Selbständige, a
    /// chamber profession.
    pub trade_kind: Option<String>,
    /// Industry or WKO Fachgruppe.
    pub industry: Option<String>,
    /// When the business started or will start, such as `2026-03-01`.
    pub founded_on: Option<String>,
    /// Business address (Standort).
    pub address: Option<String>,
    /// Federal state (Bundesland).
    pub state: Option<String>,
    /// Social insurance group at the SVS, such as `GSVG Gewerbe`.
    pub insurance: Option<String>,
    /// Tax number (Steuernummer).
    pub tax_number: Option<String>,
    /// VAT id (UID-Nummer).
    pub vat_id: Option<String>,
    /// Whether the small-business VAT exemption (Kleinunternehmerregelung)
    /// applies.
    pub small_business: Option<bool>,
    /// Company register number (Firmenbuchnummer).
    pub register_number: Option<String>,
    /// GISA number of the trade licence.
    pub gisa_number: Option<String>,
    /// Number of employees.
    pub employees: Option<u32>,
    /// Anything else worth knowing in later conversations.
    pub notes: Option<String>,
}

/// Where a company stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    /// Being founded.
    Planned,
    /// Operating.
    Active,
    /// Trade licence suspended (ruhend gemeldet).
    Dormant,
    /// Closed down.
    Closed,
}

/// A field's key, its label for the model, and its JSON schema type.
struct Field {
    key: &'static str,
    label: &'static str,
    schema: fn() -> Value,
}

fn text() -> Value {
    json!({ "type": ["string", "null"] })
}

const FIELDS: &[Field] = &[
    Field {
        key: "name",
        label: "Business name (Firmenwortlaut)",
        schema: text,
    },
    Field {
        key: "owner",
        label: "Owner",
        schema: text,
    },
    Field {
        key: "legal_form",
        label: "Legal form (e.g. Einzelunternehmen, e.U., OG, GmbH)",
        schema: text,
    },
    Field {
        key: "stage",
        label: "Stage",
        schema: || json!({ "enum": ["planned", "active", "dormant", "closed", null] }),
    },
    Field {
        key: "activity",
        label: "What the business does",
        schema: text,
    },
    Field {
        key: "trade",
        label: "Trade licence wording (Gewerbewortlaut)",
        schema: text,
    },
    Field {
        key: "trade_kind",
        label: "Kind (free or regulated trade, Neue Selbständige, chamber profession)",
        schema: text,
    },
    Field {
        key: "industry",
        label: "Industry / WKO Fachgruppe",
        schema: text,
    },
    Field {
        key: "founded_on",
        label: "Started or starts on",
        schema: text,
    },
    Field {
        key: "address",
        label: "Business address (Standort)",
        schema: text,
    },
    Field {
        key: "state",
        label: "Federal state (Bundesland)",
        schema: text,
    },
    Field {
        key: "insurance",
        label: "SVS insurance group",
        schema: text,
    },
    Field {
        key: "tax_number",
        label: "Tax number (Steuernummer)",
        schema: text,
    },
    Field {
        key: "vat_id",
        label: "VAT id (UID)",
        schema: text,
    },
    Field {
        key: "small_business",
        label: "Small-business VAT exemption (Kleinunternehmerregelung)",
        schema: || json!({ "type": ["boolean", "null"] }),
    },
    Field {
        key: "register_number",
        label: "Company register number (Firmenbuch)",
        schema: text,
    },
    Field {
        key: "gisa_number",
        label: "GISA number",
        schema: text,
    },
    Field {
        key: "employees",
        label: "Employees",
        schema: || json!({ "type": ["integer", "null"], "minimum": 0 }),
    },
    Field {
        key: "notes",
        label: "Notes",
        schema: text,
    },
];

/// Why a profile or a change to it was refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct InvalidProfile(pub String);

impl CompanyProfile {
    /// Whether no field is known.
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// Trims text fields, turns empty ones into `null`, and checks lengths.
    pub fn normalized(mut self) -> Result<Self, InvalidProfile> {
        let texts: [(&str, &mut Option<String>); 16] = [
            ("name", &mut self.name),
            ("owner", &mut self.owner),
            ("legal_form", &mut self.legal_form),
            ("activity", &mut self.activity),
            ("trade", &mut self.trade),
            ("trade_kind", &mut self.trade_kind),
            ("industry", &mut self.industry),
            ("founded_on", &mut self.founded_on),
            ("address", &mut self.address),
            ("state", &mut self.state),
            ("insurance", &mut self.insurance),
            ("tax_number", &mut self.tax_number),
            ("vat_id", &mut self.vat_id),
            ("register_number", &mut self.register_number),
            ("gisa_number", &mut self.gisa_number),
            ("notes", &mut self.notes),
        ];
        for (key, value) in texts {
            let Some(v) = value.take() else { continue };
            let v = v.trim();
            let max = if key == "notes" { MAX_NOTES } else { MAX_FIELD };
            if v.len() > max {
                return Err(InvalidProfile(format!(
                    "`{key}` is longer than {max} bytes"
                )));
            }
            if !v.is_empty() {
                *value = Some(v.to_owned());
            }
        }
        Ok(self)
    }

    /// A whole profile from JSON, normalized.
    pub fn from_json(value: Value) -> Result<Self, InvalidProfile> {
        serde_json::from_value::<Self>(value)
            .map_err(|e| InvalidProfile(e.to_string()))?
            .normalized()
    }

    /// This profile with `patch` applied: each key sets that field, `null`
    /// clears it, and keys left out stay as they are.
    pub fn patched(&self, patch: &Map<String, Value>) -> Result<Self, InvalidProfile> {
        let Value::Object(mut fields) = serde_json::to_value(self).unwrap_or_default() else {
            return Err(InvalidProfile("the profile is unreadable".to_owned()));
        };
        for (key, value) in patch {
            if !fields.contains_key(key) {
                let known: Vec<&str> = FIELDS.iter().map(|f| f.key).collect();
                return Err(InvalidProfile(format!(
                    "unknown field `{key}`; fields: {}",
                    known.join(", ")
                )));
            }
            fields.insert(key.clone(), value.clone());
        }
        Self::from_json(Value::Object(fields))
    }

    /// This profile with `note` added to `notes` as a line of its own. A
    /// note already there (ignoring case and surrounding space) is not added
    /// again; notes that would grow past [`MAX_NOTES`] are refused.
    pub fn with_note(mut self, note: &str) -> Result<Self, InvalidProfile> {
        let note = note.trim().replace('\n', " ");
        if note.is_empty() {
            return Ok(self);
        }
        let notes = self.notes.take().unwrap_or_default();
        let known = notes
            .lines()
            .any(|line| line.trim().eq_ignore_ascii_case(&note));
        let notes = if known || notes.is_empty() {
            if notes.is_empty() { note } else { notes }
        } else {
            format!("{notes}\n{note}")
        };
        if notes.len() > MAX_NOTES {
            return Err(InvalidProfile(format!(
                "the notes are full ({MAX_NOTES} bytes); save a fact in its own field where \
                 one fits, and leave out what later conversations do not need"
            )));
        }
        self.notes = Some(notes);
        Ok(self)
    }

    /// The known fields as `- Label: value` lines.
    pub fn lines(&self) -> String {
        let Value::Object(fields) = serde_json::to_value(self).unwrap_or_default() else {
            return String::new();
        };
        let mut out = String::new();
        for f in FIELDS {
            let value = match fields.get(f.key) {
                None | Some(Value::Null) => continue,
                Some(Value::String(s)) => s.clone(),
                Some(Value::Bool(true)) => "yes".to_owned(),
                Some(Value::Bool(false)) => "no".to_owned(),
                Some(v) => v.to_string(),
            };
            let _ = writeln!(out, "- {} (`{}`): {value}", f.label, f.key);
        }
        out
    }
}

/// The section about the user's company shown to the model before every
/// call. `creating` is set in the graph that founds the company.
pub fn render_context(profile: &CompanyProfile, creating: bool) -> String {
    let mut out = String::from("# The user's company\n\n");
    if profile.is_empty() {
        out.push_str("No facts about the user's company are saved yet.\n");
    } else {
        out.push_str(
            "Saved facts about the user's company, entered by the user or saved in earlier \
             conversations:\n\n",
        );
        out.push_str(&profile.lines());
        out.push_str(
            "\nUse these facts instead of asking for them again. Ask only for what is missing, \
             or to confirm a fact that seems out of date.\n",
        );
    }
    out.push_str(&format!(
        "\nWhen the user tells you a fact about their company that is new or has changed, or \
         decides one (such as the business name, the location or the Kleinunternehmer option), \
         save it with `{UPDATE_COMPANY_PROFILE}`, once. Save only what the user stated or \
         decided: never your assumptions or defaults, research results, deadlines or plans; \
         those belong in your answer. A stated fact with no field of its own goes in `add_note` \
         as one short line.\n"
    ));
    if creating {
        out.push_str(
            "\nThis conversation founds the company. Save each fact as soon as it is settled, \
             with `stage` set to `planned` until the business has started.\n",
        );
    }
    out
}

/// Saves facts about the user's company. Offered at every step of every
/// graph.
#[derive(Clone)]
pub struct UpdateCompanyProfile {
    accounts: Accounts,
    user: UserId,
}

impl UpdateCompanyProfile {
    /// The tool for `user`'s company.
    pub fn new(accounts: Accounts, user: UserId) -> Self {
        Self { accounts, user }
    }
}

impl Tool for UpdateCompanyProfile {
    const NAME: &'static str = UPDATE_COMPANY_PROFILE;
    type Args = Map<String, Value>;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Save facts about the user's company that the user stated or decided, so later \
         conversations know them. Pass only the fields that are new or changed; `null` clears a \
         field. A stated fact with no field of its own goes in `add_note`. Never save \
         assumptions, research results or plans. Returns the saved profile."
            .to_owned()
    }

    fn parameters(&self) -> Value {
        let mut properties: Map<String, Value> = FIELDS
            .iter()
            .filter(|f| f.key != "notes")
            .map(|f| {
                let mut schema = (f.schema)();
                schema["description"] = f.label.into();
                (f.key.to_owned(), schema)
            })
            .collect();
        properties.insert(
            "add_note".to_owned(),
            json!({
                "type": "string",
                "description": "One short line with a fact the user stated that has no field of \
                    its own, such as \"works 20 hours a week as an employee besides\". Added to \
                    the notes; the notes are never rewritten."
            }),
        );
        json!({
            "type": "object",
            "properties": properties,
            "additionalProperties": false
        })
    }

    async fn call(
        &self,
        _ctx: &mut ToolContext,
        mut patch: Self::Args,
    ) -> Result<String, ToolExecutionError> {
        let refuse = |why: &str| ToolExecutionError::new(ToolErrorKind::InvalidArgs, why);
        if patch.contains_key("notes") {
            return Err(refuse(
                "`notes` cannot be set here; pass one new fact as `add_note`",
            ));
        }
        let note = match patch.remove("add_note") {
            None | Some(Value::Null) => None,
            Some(Value::String(note)) => Some(note),
            Some(_) => return Err(refuse("`add_note` is one line of text")),
        };
        if patch.is_empty() && note.is_none() {
            return Err(refuse("pass at least one field, or `add_note`"));
        }
        let accounts = self.accounts.clone();
        let user = self.user;
        let saved = tokio::task::spawn_blocking(move || {
            accounts.update_company_and_note(user, &patch, note.as_deref())
        })
        .await
        .map_err(|e| ToolExecutionError::new(ToolErrorKind::Other, e.to_string()))?;
        match saved {
            Ok((_, false)) => Ok(
                "Nothing new: the profile already holds these facts. Do not save them again."
                    .to_owned(),
            ),
            Ok((profile, true)) => Ok(format!(
                "Saved. The company profile now reads:\n\n{}",
                profile.lines()
            )),
            Err(AccountError::InvalidProfile(e)) => Err(ToolExecutionError::new(
                ToolErrorKind::InvalidArgs,
                e.to_string(),
            )),
            Err(e) => Err(ToolExecutionError::new(ToolErrorKind::Other, e.to_string())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_sets_clears_and_keeps() {
        let profile = CompanyProfile {
            name: Some("Alpha".into()),
            state: Some("Wien".into()),
            ..Default::default()
        };
        let patch = json!({ "state": null, "employees": 2, "activity": "  Webdesign  " });
        let next = profile.patched(patch.as_object().unwrap()).unwrap();
        assert_eq!(next.name.as_deref(), Some("Alpha"));
        assert_eq!(next.state, None);
        assert_eq!(next.employees, Some(2));
        assert_eq!(next.activity.as_deref(), Some("Webdesign"));
    }

    #[test]
    fn bad_patches_are_refused() {
        let p = CompanyProfile::default();
        for bad in [
            json!({ "colour": "red" }),
            json!({ "employees": -1 }),
            json!({ "stage": "booming" }),
            json!({ "name": "x".repeat(MAX_FIELD + 1) }),
        ] {
            assert!(p.patched(bad.as_object().unwrap()).is_err(), "{bad}");
        }
        assert!(
            p.patched(
                json!({ "notes": "x".repeat(MAX_NOTES) })
                    .as_object()
                    .unwrap()
            )
            .is_ok()
        );
    }

    #[test]
    fn empty_text_is_unknown() {
        let p = CompanyProfile::from_json(json!({ "name": "  ", "owner": "Ada" })).unwrap();
        assert_eq!(p.name, None);
        assert_eq!(p.owner.as_deref(), Some("Ada"));
        assert!(CompanyProfile::from_json(json!({})).unwrap().is_empty());
    }

    #[test]
    fn every_field_has_a_label() {
        let Value::Object(all) = serde_json::to_value(CompanyProfile::default()).unwrap() else {
            panic!()
        };
        let keys: Vec<&str> = FIELDS.iter().map(|f| f.key).collect();
        assert_eq!(all.len(), keys.len());
        for key in all.keys() {
            assert!(keys.contains(&key.as_str()), "{key}");
        }
    }

    #[test]
    fn notes_grow_by_lines_once() {
        let p = CompanyProfile::default()
            .with_note("Works 20 h a week besides")
            .unwrap()
            .with_note("  works 20 H a week besides ")
            .unwrap()
            .with_note("Has ID Austria")
            .unwrap();
        assert_eq!(
            p.notes.as_deref(),
            Some("Works 20 h a week besides\nHas ID Austria")
        );
        let full = CompanyProfile {
            notes: Some("x".repeat(MAX_NOTES - 5)),
            ..Default::default()
        };
        assert!(full.with_note("one more fact").is_err());
    }

    #[test]
    fn the_tool_cannot_rewrite_notes() {
        let tool = UpdateCompanyProfile::new(Accounts::in_memory().unwrap(), 1);
        let schema = tool.parameters();
        assert!(schema["properties"].get("notes").is_none());
        assert!(schema["properties"].get("add_note").is_some());
    }

    #[test]
    fn context_lists_known_facts() {
        let empty = render_context(&CompanyProfile::default(), false);
        assert!(empty.contains("No facts"));
        assert!(empty.contains(UPDATE_COMPANY_PROFILE));
        let p = CompanyProfile {
            name: Some("Alpha".into()),
            small_business: Some(true),
            stage: Some(Stage::Planned),
            ..Default::default()
        };
        let text = render_context(&p, true);
        assert!(text.contains("- Business name (Firmenwortlaut) (`name`): Alpha"));
        assert!(text.contains("(`small_business`): yes"));
        assert!(text.contains("(`stage`): planned"));
        assert!(text.contains("founds the company"));
        assert!(!text.contains("employees"));
    }
}
