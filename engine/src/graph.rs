//! Founding path graph and value parsing (ported from the Python MockEngine).

use crate::types::{OptionItem, Source, Step};
use serde_json::Value;
use std::collections::HashMap;

pub const FACT_ACTIVITY: &str = "activity";
pub const FACT_COMMITMENT: &str = "commitment";
pub const FACT_REVENUE: &str = "annual_revenue_eur";
pub const FACT_VAT_OPTION: &str = "vat_option";
pub const FACT_NAME: &str = "full_name";
pub const FACT_ADDRESS: &str = "business_address";

pub const KLEINUNTERNEHMER_LIMIT_EUR: f64 = 55_000.0;

pub const USP_KLEIN: &str = "https://www.usp.gv.at/themen/steuern-finanzen/umsatzsteuer-ueberblick/weitere-informationen-zur-umsatzsteuer/weitere-steuertatbestaende-und-befreiungen/kleinunternehmen.html";
pub const WKO_KLEIN: &str = "https://www.wko.at/steuern/kleinunternehmerregelung-umsatzsteuer";

pub const ROOT: &str = "ask_activity";

const REGULATED_HINTS: &[&str] = &[
    "arzt",
    "doctor",
    "physician",
    "zahnarzt",
    "dentist",
    "rechtsanwalt",
    "lawyer",
    "attorney",
    "notar",
    "notary",
    "steuerberater",
    "tax advisor",
    "installateur",
    "plumber",
    "elektriker",
    "electrician",
    "architekt",
    "architect",
    "ziviltechniker",
    "masseur",
    "massage",
    "immobilienmakler",
    "real estate",
    "gastgewerbe",
    "restaurant",
    "hotel",
    "apotheke",
    "pharmacy",
];

#[derive(Debug, Clone)]
pub struct Question {
    pub id: &'static str,
    pub title: &'static str,
    pub say: &'static str,
    pub fact: &'static str,
    pub value_type: &'static str,
    pub help: &'static str,
    pub sources: &'static [SourceStatic],
    pub options: Option<&'static [OptionStatic]>,
    pub next: Option<&'static str>,
}

#[derive(Debug, Clone)]
pub struct Branch {
    pub id: &'static str,
    pub title: &'static str,
    pub say: &'static str,
    pub when: fn(&HashMap<String, Value>) -> bool,
    pub next: Option<&'static str>,
}

#[derive(Debug, Clone)]
pub struct Decision {
    pub id: &'static str,
    pub branches: &'static [Branch],
}

#[derive(Debug, Clone)]
pub struct Info {
    pub id: &'static str,
    pub title: &'static str,
    pub say: &'static str,
    pub help: &'static str,
    pub sources: &'static [SourceStatic],
    pub next: Option<&'static str>,
}

#[derive(Debug, Clone, Copy)]
pub struct SourceStatic {
    pub title: &'static str,
    pub url: &'static str,
}

#[derive(Debug, Clone, Copy)]
pub struct OptionStatic {
    pub id: &'static str,
    pub label: &'static str,
}

#[derive(Debug, Clone)]
pub enum Node {
    Question(Question),
    Decision(Decision),
    Info(Info),
}

#[derive(Debug)]
pub struct EngineError {
    pub message: String,
}

impl EngineError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for EngineError {}

fn regulated(facts: &HashMap<String, Value>) -> bool {
    let text = facts
        .get(FACT_ACTIVITY)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();
    REGULATED_HINTS.iter().any(|hint| text.contains(hint))
}

fn revenue_is_klein(facts: &HashMap<String, Value>) -> bool {
    facts
        .get(FACT_REVENUE)
        .and_then(|v| v.as_f64())
        .map(|n| n <= KLEINUNTERNEHMER_LIMIT_EUR)
        .unwrap_or(false)
}

fn always_true(_facts: &HashMap<String, Value>) -> bool {
    true
}

const WKO_GRUENDER: SourceStatic = SourceStatic {
    title: "WKO Gründerservice",
    url: "https://www.wko.at/gruendung",
};
const USP_KLEIN_SRC: SourceStatic = SourceStatic {
    title: "USP Kleinunternehmen",
    url: USP_KLEIN,
};
const WKO_KLEIN_SRC: SourceStatic = SourceStatic {
    title: "WKO Kleinunternehmerregelung",
    url: WKO_KLEIN,
};
const USP_GRUENDUNG: SourceStatic = SourceStatic {
    title: "USP Unternehmensgründung",
    url: "https://www.usp.gv.at/gruendung",
};
const GISA_SRC: SourceStatic = SourceStatic {
    title: "GISA",
    url: "https://www.gisa.gv.at/",
};

const COMMITMENT_OPTIONS: &[OptionStatic] = &[
    OptionStatic {
        id: "full_time",
        label: "Full-time",
    },
    OptionStatic {
        id: "side",
        label: "On the side of a job",
    },
];

const VAT_OPTIONS: &[OptionStatic] = &[
    OptionStatic {
        id: "stay_exempt",
        label: "Stay VAT-exempt",
    },
    OptionStatic {
        id: "opt_in",
        label: "Opt into charging VAT",
    },
];

const ROUTE_TRADE_BRANCHES: &[Branch] = &[
    Branch {
        id: "regulated",
        title: "Regulated trade",
        say: "This sounds like a regulated trade, which needs a qualification we do not cover yet.",
        when: regulated,
        next: Some("regulated_stop"),
    },
    Branch {
        id: "free",
        title: "Free trade",
        say: "This can start as a free trade, with no qualification certificate.",
        when: always_true,
        next: Some("ask_commitment"),
    },
];

const ROUTE_VAT_BRANCHES: &[Branch] = &[
    Branch {
        id: "klein",
        title: "Small business (Kleinunternehmer)",
        say: "At or under EUR 55,000 gross they can start VAT-exempt as a Kleinunternehmer, with no VAT on invoices and no input-VAT deduction.",
        when: revenue_is_klein,
        next: Some("ask_vat_option"),
    },
    Branch {
        id: "regular",
        title: "Regular VAT",
        say: "Above EUR 55,000 gross the Kleinunternehmer exemption does not apply. They charge VAT and can deduct input VAT.",
        when: always_true,
        next: Some("explain_regular"),
    },
];

pub fn graph() -> HashMap<&'static str, Node> {
    let mut g = HashMap::new();
    g.insert(
        "ask_activity",
        Node::Question(Question {
            id: "ask_activity",
            title: "What you will do",
            say: "Ask what the business will actually sell or do, in one short phrase. An example you can offer: web design for local shops.",
            fact: FACT_ACTIVITY,
            value_type: "text",
            help: "Free-text description of the activity. Used only to spot trades that need a licence.",
            sources: &[],
            options: None,
            next: Some("route_trade"),
        }),
    );
    g.insert(
        "route_trade",
        Node::Decision(Decision {
            id: "route_trade",
            branches: ROUTE_TRADE_BRANCHES,
        }),
    );
    g.insert(
        "regulated_stop",
        Node::Info(Info {
            id: "regulated_stop",
            title: "Needs a qualification",
            say: "Explain that this activity looks like a regulated trade in Austria, so it needs a Befähigungsnachweis before registration. This demo continues with free trades only. Point them at the WKO Gründerservice to check the exact trade.",
            help: "End of the demo path for regulated trades.",
            sources: &[WKO_GRUENDER],
            next: None,
        }),
    );
    g.insert(
        "ask_commitment",
        Node::Question(Question {
            id: "ask_commitment",
            title: "Full-time or on the side",
            say: "Ask whether they will run this full-time or keep a job beside it.",
            fact: FACT_COMMITMENT,
            value_type: "choice",
            help: "Changes the social-insurance hint, not the registration path.",
            sources: &[],
            options: Some(COMMITMENT_OPTIONS),
            next: Some("ask_revenue"),
        }),
    );
    g.insert(
        "ask_revenue",
        Node::Question(Question {
            id: "ask_revenue",
            title: "Expected revenue",
            say: "Ask how much revenue they expect in the first year, in euros, as a rough total of what customers will pay them.",
            fact: FACT_REVENUE,
            value_type: "number",
            help: "Compared with the Kleinunternehmer limit of EUR 55,000 gross.",
            sources: &[USP_KLEIN_SRC, WKO_KLEIN_SRC],
            options: None,
            next: Some("route_vat"),
        }),
    );
    g.insert(
        "route_vat",
        Node::Decision(Decision {
            id: "route_vat",
            branches: ROUTE_VAT_BRANCHES,
        }),
    );
    g.insert(
        "ask_vat_option",
        Node::Question(Question {
            id: "ask_vat_option",
            title: "Stay exempt or charge VAT",
            say: "Explain in one sentence that they may stay VAT-exempt or opt into charging VAT. Then ask which they want. Opting in is useful when their customers are businesses that can deduct the VAT.",
            fact: FACT_VAT_OPTION,
            value_type: "choice",
            help: "The exemption applies automatically. Opting in is a choice.",
            sources: &[USP_KLEIN_SRC],
            options: Some(VAT_OPTIONS),
            next: Some("ask_name"),
        }),
    );
    g.insert(
        "explain_regular",
        Node::Info(Info {
            id: "explain_regular",
            title: "VAT registration",
            say: "Tell them they will need a VAT number (UID) and will file VAT returns. Keep it to two sentences, then move on to their name.",
            help: "Joined back into the shared tail of the path.",
            sources: &[USP_KLEIN_SRC],
            next: Some("ask_name"),
        }),
    );
    g.insert(
        "ask_name",
        Node::Question(Question {
            id: "ask_name",
            title: "Your name",
            say: "Ask for the full name the business will be registered under.",
            fact: FACT_NAME,
            value_type: "text",
            help: "Used on the draft checklist.",
            sources: &[],
            options: None,
            next: Some("ask_address"),
        }),
    );
    g.insert(
        "ask_address",
        Node::Question(Question {
            id: "ask_address",
            title: "Business address",
            say: "Ask for the address the business will be registered at. Suggest they hold their Meldezettel up to the camera if they have it.",
            fact: FACT_ADDRESS,
            value_type: "text",
            help: "Seat of the sole proprietorship.",
            sources: &[],
            options: None,
            next: Some("checklist"),
        }),
    );
    g.insert(
        "checklist",
        Node::Info(Info {
            id: "checklist",
            title: "Founding checklist",
            say: "Give a short checklist, one item per sentence: register the free trade in GISA, file the NeuFöG form so the fees are waived, apply for a tax number with the Verf24 questionnaire in FinanzOnline, and register with the SVS social insurance. Then offer to prepare the draft documents.",
            help: "Demo ends here. The user files everything themselves.",
            sources: &[USP_GRUENDUNG, GISA_SRC],
            next: None,
        }),
    );
    g
}

pub fn parse_value(step: &Question, raw: &str) -> Result<Value, EngineError> {
    let text = raw.trim();
    if text.is_empty() {
        return Err(EngineError::new("The answer was empty."));
    }
    match step.value_type {
        "choice" => {
            let options = step.options.unwrap_or(&[]);
            let key = text.to_lowercase();
            for option in options {
                if option.id.to_lowercase() == key {
                    return Ok(Value::String(option.id.to_string()));
                }
            }
            for option in options {
                if option.label.to_lowercase() == key {
                    return Ok(Value::String(option.id.to_string()));
                }
            }
            let ids: Vec<&str> = options.iter().map(|o| o.id).collect();
            Err(EngineError::new(format!(
                "Use one of these option ids: {}.",
                ids.join(", ")
            )))
        }
        "number" => Ok(Value::from(parse_eur(text)?)),
        _ => Ok(Value::String(text.to_string())),
    }
}

fn parse_eur(text: &str) -> Result<f64, EngineError> {
    let mut cleaned = text
        .to_lowercase()
        .replace("eur", "")
        .replace('€', "")
        .replace(' ', "");

    if is_dotted_thousands(&cleaned) {
        cleaned = cleaned.replace('.', "");
    } else if is_comma_thousands(&cleaned) {
        cleaned = cleaned.replace(',', "");
    } else {
        cleaned = cleaned.replace(',', ".");
    }

    let value: f64 = cleaned
        .parse()
        .map_err(|_| EngineError::new("Send the amount as digits, for example 20000."))?;
    if value < 0.0 {
        return Err(EngineError::new("Revenue cannot be negative."));
    }
    Ok(value)
}

fn is_dotted_thousands(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    if parts.len() < 2 {
        return false;
    }
    if !parts[0].chars().all(|c| c.is_ascii_digit()) || !(1..=3).contains(&parts[0].len()) {
        return false;
    }
    parts[1..]
        .iter()
        .all(|p| p.len() == 3 && p.chars().all(|c| c.is_ascii_digit()))
}

fn is_comma_thousands(s: &str) -> bool {
    let parts: Vec<&str> = s.split(',').collect();
    if parts.len() < 2 {
        return false;
    }
    if !parts[0].chars().all(|c| c.is_ascii_digit()) || !(1..=3).contains(&parts[0].len()) {
        return false;
    }
    parts[1..]
        .iter()
        .all(|p| p.len() == 3 && p.chars().all(|c| c.is_ascii_digit()))
}

pub fn sources_to_owned(sources: &[SourceStatic]) -> Vec<Source> {
    sources
        .iter()
        .map(|s| Source {
            title: s.title.to_string(),
            url: s.url.to_string(),
        })
        .collect()
}

pub fn options_to_owned(options: Option<&[OptionStatic]>) -> Option<Vec<OptionItem>> {
    options.map(|opts| {
        opts.iter()
            .map(|o| OptionItem {
                id: o.id.to_string(),
                label: o.label.to_string(),
            })
            .collect()
    })
}

pub fn step_payload(node: &Node, memory: Option<&HashMap<String, Value>>) -> Step {
    match node {
        Node::Info(info) => Step {
            node_id: info.id.to_string(),
            kind: "info".to_string(),
            title: info.title.to_string(),
            say: info.say.to_string(),
            fact: None,
            value_type: None,
            options: None,
            previous_value: None,
            help: info.help.to_string(),
            sources: sources_to_owned(info.sources),
        },
        Node::Question(q) => {
            let previous = memory.and_then(|m| m.get(q.fact).cloned());
            Step {
                node_id: q.id.to_string(),
                kind: "question".to_string(),
                title: q.title.to_string(),
                say: q.say.to_string(),
                fact: Some(q.fact.to_string()),
                value_type: Some(q.value_type.to_string()),
                options: options_to_owned(q.options),
                previous_value: previous,
                help: q.help.to_string(),
                sources: sources_to_owned(q.sources),
            }
        }
        Node::Decision(_) => unreachable!("decisions are never the current step"),
    }
}

pub fn draft_documents(facts: &serde_json::Map<String, Value>) -> Vec<crate::types::Document> {
    let name = facts
        .get(FACT_NAME)
        .and_then(|v| v.as_str())
        .unwrap_or("the founder");
    let activity = facts
        .get(FACT_ACTIVITY)
        .and_then(|v| v.as_str())
        .unwrap_or("the business");
    let address = facts
        .get(FACT_ADDRESS)
        .and_then(|v| v.as_str())
        .unwrap_or("the registered address");

    let vat = facts.get(FACT_VAT_OPTION).and_then(|v| v.as_str());
    let revenue = facts.get(FACT_REVENUE).and_then(|v| v.as_f64());

    let vat_line = if vat == Some("stay_exempt") {
        "Start VAT-exempt as a Kleinunternehmer. Do not charge VAT.".to_string()
    } else if vat == Some("opt_in") {
        "Kleinunternehmer who opts into regular VAT. Apply for a UID number.".to_string()
    } else if revenue.is_some_and(|r| r > KLEINUNTERNEHMER_LIMIT_EUR) {
        "Regular VAT. Apply for a UID number and plan on VAT returns.".to_string()
    } else {
        "VAT treatment still open.".to_string()
    };

    let commitment = facts.get(FACT_COMMITMENT).and_then(|v| v.as_str());
    let svs = if commitment == Some("side") {
        "SVS: on the side of employment, flag this so the insurance fund can split the contributions."
    } else {
        "SVS: register the sole proprietorship and budget for the quarterly contributions."
    };

    vec![crate::types::Document {
        id: "checklist".to_string(),
        title: "Founding checklist".to_string(),
        summary: format!(
            "{name} — {activity}, at {address}. \
             1) Register the free trade in GISA. \
             2) File NeuFöG to waive the founding fees. \
             3) Submit Verf24 in FinanzOnline for a tax number. \
             4) {vat_line} \
             5) {svs} \
             Draft only. The founder files these personally."
        ),
        url: None,
    }]
}
